/**
 * Checks, on Windows, what ADR 0041 takes for granted: a Job Object made
 * through `bun:ffi` holds a spawned tree and ends it. Run it in an ordinary
 * Windows session:
 *
 *   bun scripts/windows-job-spike.ts
 *
 * Git's `sh` is looked for beside the `git` on `PATH`. One `ok` or `FAIL` line
 * per fact; exit 1 when any fails. It ends only processes it started.
 *
 * The same file is every process of the tree: the first argument names a role.
 * The `leaf` that is spawned detached matters most: Bun's own kill-on-close job
 * holds ordinary children but not detached ones, so only a job made here can
 * be what ends it.
 */

import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { win32 } from "node:path";
import { createInterface } from "node:readline";

const KILL_ON_JOB_CLOSE = 0x2000;
const EXTENDED_LIMIT_INFORMATION = 9;
const EXTENDED_LIMIT_SIZE = 144;
/** The offset of `BasicLimitInformation.LimitFlags` on x64 and ARM64. */
const LIMIT_FLAGS_AT = 16;
const BASIC_PROCESS_ID_LIST = 3;
const ASSIGN_PROCESS = 0x1;
const QUERY = 0x4;
const TERMINATE = 0x8;
const PROCESS_TERMINATE = 0x1;
const PROCESS_SET_QUOTA = 0x100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const MOST_PATH = 32_768;
const MOST_PIDS = 256;
const WAIT_MS = 5000;
const SELF = import.meta.path;

function loadKernel() {
  return dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    OpenJobObjectW: { args: [FFIType.u32, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    QueryInformationJobObject: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    QueryFullProcessImageNameW: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
  }).symbols;
}

type Kernel = ReturnType<typeof loadKernel>;

function wide(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf16le");
}

function must<T>(value: T | null | 0, what: string, kernel: Kernel): T {
  if (value === null || value === 0) throw new Error(`${what} failed, error ${kernel.GetLastError()}`);
  return value;
}

/** A named job that ends its processes when its last handle closes. */
function createJob(kernel: Kernel, name: string): Pointer {
  const job = must(kernel.CreateJobObjectW(null, ptr(wide(name))), "CreateJobObjectW", kernel);
  const limits = new Uint8Array(EXTENDED_LIMIT_SIZE);
  new DataView(limits.buffer).setUint32(LIMIT_FLAGS_AT, KILL_ON_JOB_CLOSE, true);
  must(
    kernel.SetInformationJobObject(job, EXTENDED_LIMIT_INFORMATION, ptr(limits), limits.byteLength),
    "SetInformationJobObject",
    kernel,
  );
  return job;
}

function openJob(kernel: Kernel, name: string): Pointer | null {
  return kernel.OpenJobObjectW(ASSIGN_PROCESS | QUERY | TERMINATE, 0, ptr(wide(name)));
}

function assign(kernel: Kernel, job: Pointer, pid: number): void {
  const handle = must(kernel.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid), "OpenProcess", kernel);
  try {
    must(kernel.AssignProcessToJobObject(job, handle), "AssignProcessToJobObject", kernel);
  } finally {
    kernel.CloseHandle(handle);
  }
}

/** The pids in a job, from `JOBOBJECT_BASIC_PROCESS_ID_LIST`. */
function members(kernel: Kernel, job: Pointer): readonly number[] {
  const list = new Uint8Array(8 + 8 * MOST_PIDS);
  must(
    kernel.QueryInformationJobObject(job, BASIC_PROCESS_ID_LIST, ptr(list), list.byteLength, null),
    "QueryInformationJobObject",
    kernel,
  );
  const view = new DataView(list.buffer);
  const count = view.getUint32(4, true);
  return Array.from({ length: count }, (_, index) => Number(view.getBigUint64(8 + 8 * index, true)));
}

/** The program file of a process, or undefined when Windows does not say. */
function image(kernel: Kernel, pid: number): string | undefined {
  const handle = kernel.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (handle === null) return undefined;
  try {
    const path = Buffer.alloc(2 * MOST_PATH);
    // In: the room in characters. Out: the length of the path.
    const length = new Uint32Array([MOST_PATH]);
    if (kernel.QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(length)) === 0) return undefined;
    return path.toString("utf16le", 0, 2 * (length[0] ?? 0));
  } finally {
    kernel.CloseHandle(handle);
  }
}

function isLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(condition: () => boolean): Promise<boolean> {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() >= deadline) return false;
    await Bun.sleep(20);
  }
  return true;
}

function role(args: readonly string[], detached = false): ChildProcess {
  return spawn(process.execPath, [SELF, ...args], {
    env: process.env,
    detached,
    windowsHide: true,
    stdio: detached ? "ignore" : ["ignore", "pipe", "inherit"],
  });
}

/** The pids a tree reports on its first stdout line. */
function report(child: ChildProcess): Promise<Record<string, number>> {
  return new Promise((resolve, reject) => {
    const stdout = child.stdout;
    if (stdout === null) {
      reject(new Error("no stdout"));
      return;
    }
    const timer = setTimeout(() => reject(new Error("the tree reported nothing")), WAIT_MS);
    createInterface({ input: stdout }).once("line", (line) => {
      clearTimeout(timer);
      resolve(JSON.parse(line) as Record<string, number>);
    });
    child.once("exit", (code) => {
      // A line already written still arrives; this only ends the wait of a crash.
      if (code !== 0) reject(new Error(`the tree exited ${code}`));
    });
  });
}

function stayAlive(): void {
  setInterval(() => undefined, 60_000);
}

/** Joins the job before it starts anything, then stays, as the sentinel does. */
function launcher(name: string, command: readonly string[]): void {
  const kernel = loadKernel();
  const job = must(openJob(kernel, name), "OpenJobObjectW", kernel);
  assign(kernel, job, process.pid);
  // Only the owner keeps a handle, or kill-on-close would not fire.
  kernel.CloseHandle(job);
  const [program, ...args] = command;
  if (program === undefined) throw new Error("no command");
  spawn(program, args, { env: process.env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
  stayAlive();
}

function parent(then: "stay" | "exit"): void {
  const plain = role(["leaf"]);
  const detached = role(["leaf"], true);
  detached.unref();
  const line = JSON.stringify({ parent: process.pid, plain: plain.pid, detached: detached.pid });
  process.stdout.write(`${line}\n`, () => {
    if (then === "exit") process.exit(0);
  });
  stayAlive();
}

/** Runs a program and writes one line when it has exited. */
function reporter(command: readonly string[]): void {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("no command");
  const child = spawn(program, args, { env: process.env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
  child.once("exit", () => process.stdout.write("{}\n"));
}

/** Owns a job and a tree in it, so the host can kill the owner alone. */
async function owner(name: string): Promise<void> {
  createJob(loadKernel(), name);
  const child = role(["launcher", name, process.execPath, SELF, "parent", "stay"]);
  process.stdout.write(`${JSON.stringify({ ...(await report(child)), launcher: child.pid })}\n`);
  stayAlive();
}

let failures = 0;
const started = new Set<number>();

function check(fact: string, held: boolean, detail = ""): void {
  if (!held) failures += 1;
  console.log(`${held ? "ok  " : "FAIL"} ${fact}${detail === "" ? "" : ` (${detail})`}`);
}

function remember(pids: Record<string, number>): number[] {
  const list = Object.values(pids);
  for (const pid of list) started.add(pid);
  return list;
}

function gone(pids: readonly number[]): Promise<boolean> {
  return until(() => pids.every((pid) => !isLive(pid)));
}

/** A launcher-started tree in a new job, with every pid it holds. */
async function tree(kernel: Kernel, then: "stay" | "exit") {
  const name = `Global\\operad-spike-${randomUUID()}`;
  const job = createJob(kernel, name);
  const child = role(["launcher", name, process.execPath, SELF, "parent", then]);
  if (child.pid !== undefined) started.add(child.pid);
  const pids = await report(child);
  remember(pids);
  return { name, job, launcher: child.pid ?? 0, pids };
}

function taskkill(args: readonly string[]): number {
  return Bun.spawnSync({ cmd: ["taskkill", ...args], env: process.env, stdout: "ignore", stderr: "ignore" }).exitCode;
}

async function terminates(kernel: Kernel): Promise<void> {
  const one = await tree(kernel, "stay");
  const expected = [one.launcher, ...Object.values(one.pids)];
  const inside = members(kernel, one.job);
  check(
    "the launcher, its child and both grandchildren (one detached) are in the job",
    expected.every((pid) => inside.includes(pid)),
    `job ${inside.join(",")}; expected ${expected.join(",")}`,
  );
  kernel.TerminateJobObject(one.job, 1);
  check("TerminateJobObject ends the whole tree", await gone(expected));
  kernel.CloseHandle(one.job);
}

async function findsOrphans(kernel: Kernel): Promise<void> {
  const one = await tree(kernel, "exit");
  const { parent: middle = 0, detached = 0 } = one.pids;
  const exited = await gone([middle]);
  check(
    "a detached grandchild whose parent exited is alive and still in the job",
    exited && isLive(detached) && members(kernel, one.job).includes(detached),
  );
  kernel.CloseHandle(one.job);
  check("closing the only handle ends the orphan and the launcher", await gone([detached, one.launcher]));
}

async function terminatesByName(kernel: Kernel): Promise<void> {
  const one = await tree(kernel, "stay");
  const other = role(["terminator", one.name]);
  const code = await new Promise<number | null>((resolve) => other.once("exit", resolve));
  check("another process opens the job by name and ends it", code === 0 && (await gone(Object.values(one.pids))));
  kernel.CloseHandle(one.job);
  check("the name is gone with the job", await until(() => openJob(kernel, one.name) === null));
}

async function assignsAfterSpawn(kernel: Kernel): Promise<void> {
  const job = createJob(kernel, `Global\\operad-spike-${randomUUID()}`);
  const child = role(["leaf"]);
  const pid = child.pid ?? 0;
  started.add(pid);
  assign(kernel, job, pid);
  check("a child Bun spawned (already in Bun's job) can be assigned to ours", members(kernel, job).includes(pid));
  kernel.TerminateJobObject(job, 1);
  check("and is ended with it", await gone([pid]));
  kernel.CloseHandle(job);
}

async function ownerDies(): Promise<void> {
  const child = role(["owner", `Global\\operad-spike-${randomUUID()}`]);
  started.add(child.pid ?? 0);
  const pids = remember(await report(child));
  taskkill(["/F", "/PID", String(child.pid)]);
  check("killing the owner alone ends its tree, the detached one too", await gone(pids));
}

/**
 * Where `sh.exe` may be for a `git.exe`: in the installation's `bin`.
 * `git.exe` sits in the installation's `cmd` or `bin`, or one level deeper, as
 * in `mingw64\bin`.
 */
export function shellCandidates(git: string): readonly string[] {
  const directory = win32.dirname(git);
  const beside = win32.join(directory, "..", "bin", "sh.exe");
  const system = win32.basename(win32.dirname(directory));
  if (!/^(mingw32|mingw64|clangarm64)$/i.test(system)) return [beside];
  return [beside, win32.join(directory, "..", "..", "bin", "sh.exe")];
}

/** The job a shell ran in, as the check of what it left behind sees it. */
export interface ShellJob {
  readonly launcher: number;
  /** Settles when the shell has exited. */
  readonly shellExited: Promise<unknown>;
  readonly members: () => readonly number[];
  readonly image: (pid: number) => string | undefined;
  readonly until: (condition: () => boolean) => Promise<boolean>;
  readonly check: (fact: string, held: boolean, detail: string) => void;
}

/**
 * Checks that the `sleep` an exited shell left in the background is in the job,
 * and answers every member besides the launcher.
 */
export async function checkSleepStays(job: ShellJob): Promise<readonly number[]> {
  await job.shellExited;
  const isSleep = (pid: number): boolean => job.image(pid)?.toLowerCase().endsWith("\\sleep.exe") === true;
  // The background `sleep` may still be starting.
  const held = await job.until(() => job.members().some(isSleep));
  const left = job.members().filter((pid) => pid !== job.launcher);
  job.check(
    "the sleep that Git's sh leaves in the background stays in the job",
    held,
    left.map((pid) => `${pid} ${job.image(pid) ?? "unknown"}`).join(", "),
  );
  return left;
}

async function gitShell(kernel: Kernel): Promise<void> {
  const git = Bun.which("git");
  const candidates = git === null ? [] : shellCandidates(git);
  const sh = candidates.find((candidate) => existsSync(candidate));
  if (sh === undefined) {
    check("Git's sh was found", false, git === null ? "no git on PATH" : candidates.join(", "));
    return;
  }
  const name = `Global\\operad-spike-${randomUUID()}`;
  const job = createJob(kernel, name);
  const script = "(sleep 60 >/dev/null 2>&1 &)";
  const child = role(["launcher", name, process.execPath, SELF, "reporter", sh, "-c", script]);
  const first = child.pid ?? 0;
  started.add(first);
  const left = await checkSleepStays({
    launcher: first,
    shellExited: report(child),
    members: () => members(kernel, job),
    image: (pid) => image(kernel, pid),
    until,
    check,
  });
  for (const pid of left) started.add(pid);
  kernel.TerminateJobObject(job, 1);
  check("and is ended with it", await gone([first, ...left]));
  kernel.CloseHandle(job);
}

async function fallback(): Promise<void> {
  const whole = role(["parent", "stay"]);
  const pids = remember(await report(whole));
  const code = taskkill(["/T", "/F", "/PID", String(whole.pid)]);
  check("without a job, taskkill /T /F ends a tree whose parents live", code === 0 && (await gone(pids)));
  const broken = role(["parent", "exit"]);
  const left = await report(broken);
  remember(left);
  const { parent: middle = 0, detached = 0 } = left;
  await gone([middle]);
  taskkill(["/T", "/F", "/PID", String(middle)]);
  check("without a job, taskkill misses the orphan of a parent that exited", isLive(detached));
}

async function host(): Promise<void> {
  if (process.platform !== "win32") {
    console.error("this spike runs on Windows only");
    process.exit(2);
  }
  const kernel = loadKernel();
  try {
    for (const run of [terminates, findsOrphans, terminatesByName, assignsAfterSpawn, ownerDies, gitShell, fallback]) {
      try {
        await run(kernel);
      } catch (error) {
        check(run.name, false, error instanceof Error ? error.message : String(error));
      }
    }
  } finally {
    for (const pid of started) if (pid > 0 && isLive(pid)) taskkill(["/F", "/PID", String(pid)]);
  }
  process.exit(failures === 0 ? 0 : 1);
}

async function main(): Promise<void> {
  const [name, first = "", ...rest] = process.argv.slice(2);
  if (name === undefined) await host();
  else if (name === "launcher") launcher(first, rest);
  else if (name === "reporter") reporter([first, ...rest]);
  else if (name === "parent") parent(first === "exit" ? "exit" : "stay");
  else if (name === "leaf") stayAlive();
  else if (name === "owner") await owner(first);
  else if (name === "terminator") {
    const kernel = loadKernel();
    const job = must(openJob(kernel, first), "OpenJobObjectW", kernel);
    kernel.TerminateJobObject(job, 1);
    kernel.CloseHandle(job);
    process.exit(0);
  } else throw new Error(`unknown role ${name}`);
}

if (import.meta.main) await main();
