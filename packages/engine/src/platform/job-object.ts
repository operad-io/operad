/**
 * Windows Job Objects: the process tree of one command, harness run, terminal
 * or kept worker. On Windows a process group cannot be ended as one, so every
 * tree gets a named job that ends with `TerminateJobObject` and has
 * `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, which ends it too when its owner dies.
 *
 * The system calls sit behind `JobKernel`, so everything that decides what to
 * end can be exercised on a system without kernel32. The real one is loaded
 * only when Windows code asks for it; nothing on macOS or Linux touches it.
 */

import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { randomBytes } from "node:crypto";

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
/** The largest count a job's process list may grow to for one query. */
const MOST_JOB_PIDS = 1_000_000;
/** `ERROR_MORE_DATA`: the query's buffer was too small for every member. */
export const ERROR_MORE_DATA = 234;

/** How long ending a tree may take to leave no live process. */
export const TREE_END_WAIT_MS = 2_000;

/** One process in a job. */
export interface JobMember {
  readonly pid: number;
  /** The program file, or undefined when Windows will not say. */
  readonly image: string | undefined;
}

/** An opaque handle; only the kernel that made it reads it. */
export interface JobHandle {
  readonly name: string;
}

/** The kernel32 calls the job layer needs. A test supplies its own. */
export interface JobKernel {
  /** Makes a named job that ends its processes when its last handle closes. */
  create(name: string): JobHandle;
  /** Opens an existing job by name; undefined when there is none. */
  open(name: string): JobHandle | undefined;
  /** Puts one process in a job. Throws when Windows refuses. */
  assign(job: JobHandle, pid: number): void;
  /** Ends every process in the job. */
  terminate(job: JobHandle): boolean;
  /** The live processes the job holds. */
  members(job: JobHandle): readonly JobMember[];
  /** Closes one handle; the last one ends the job when it kills on close. */
  close(job: JobHandle): void;
  /** True when the pid names a live process. */
  isProcessLive(pid: number): boolean;
  /** `taskkill /T /F` on a process: the fallback when there is no job. */
  taskkillTree(pid: number): boolean;
}

interface RealHandle extends JobHandle {
  readonly pointer: Pointer;
}

interface KernelSymbols {
  CreateJobObjectW(attributes: unknown, name: unknown): Pointer | null;
  OpenJobObjectW(access: number, inherit: number, name: unknown): Pointer | null;
  SetInformationJobObject(job: Pointer, kind: number, info: unknown, size: number): number;
  QueryInformationJobObject(
    job: Pointer,
    kind: number,
    info: unknown,
    size: number,
    returned: unknown,
  ): number;
  OpenProcess(access: number, inherit: number, pid: number): Pointer | null;
  AssignProcessToJobObject(job: Pointer, process: Pointer): number;
  TerminateJobObject(job: Pointer, status: number): number;
  CloseHandle(handle: Pointer): number;
  QueryFullProcessImageNameW(
    process: Pointer,
    flags: number,
    path: unknown,
    length: unknown,
  ): number;
  GetLastError(): number;
  SetConsoleCtrlHandler(handler: unknown, add: number): number;
}

function loadSymbols(): KernelSymbols {
  return dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    OpenJobObjectW: { args: [FFIType.u32, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    SetInformationJobObject: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    QueryInformationJobObject: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    QueryFullProcessImageNameW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetLastError: { args: [], returns: FFIType.u32 },
    SetConsoleCtrlHandler: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  }).symbols as unknown as KernelSymbols;
}

function wide(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf16le");
}

function real(handle: JobHandle): RealHandle {
  const pointer = Reflect.get(handle, "pointer");
  if (typeof pointer !== "number") throw new Error("a job handle from another kernel");
  return { name: handle.name, pointer: pointer as Pointer };
}

function must<T>(value: T | null | 0, what: string, symbols: KernelSymbols): T {
  if (value === null || value === 0) {
    throw new Error(`${what} failed, error ${symbols.GetLastError()}`);
  }
  return value;
}

/**
 * Reads a job's members, growing the buffer until Windows lists them all. A
 * query that fails with `ERROR_MORE_DATA` wrote the full count in the list's
 * header, so the next call asks for room for every one; a job of more than
 * 256 processes must not look empty to an end wait.
 */
export function readJobMembers(
  query: (list: Uint8Array) => number,
  lastError: () => number,
  image: (pid: number) => string | undefined,
): readonly JobMember[] {
  let capacity = MOST_PIDS;
  for (;;) {
    const list = new Uint8Array(8 + 8 * capacity);
    if (query(list) !== 0) {
      const view = new DataView(list.buffer);
      const listed = Math.min(view.getUint32(4, true), capacity);
      return Array.from({ length: listed }, (_, index) => {
        const pid = Number(view.getBigUint64(8 + 8 * index, true));
        return { pid, image: image(pid) };
      });
    }
    if (lastError() !== ERROR_MORE_DATA) return [];
    const assigned = new DataView(list.buffer).getUint32(0, true);
    const next = Math.max(assigned, capacity * 2);
    if (next <= capacity || next > MOST_JOB_PIDS) return [];
    capacity = next;
  }
}

function kernel32(): JobKernel {
  const symbols = loadSymbols();

  const image = (pid: number): string | undefined => {
    const process = symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (process === null) return undefined;
    try {
      const path = Buffer.alloc(2 * MOST_PATH);
      // In: the room in characters. Out: the length of the path.
      const length = new Uint32Array([MOST_PATH]);
      if (symbols.QueryFullProcessImageNameW(process, 0, ptr(path), ptr(length)) === 0) {
        return undefined;
      }
      return path.toString("utf16le", 0, 2 * (length[0] ?? 0));
    } finally {
      symbols.CloseHandle(process);
    }
  };

  return {
    create(name) {
      const job = must(symbols.CreateJobObjectW(null, ptr(wide(name))), "CreateJobObjectW", symbols);
      try {
        const limits = new Uint8Array(EXTENDED_LIMIT_SIZE);
        new DataView(limits.buffer).setUint32(LIMIT_FLAGS_AT, KILL_ON_JOB_CLOSE, true);
        must(
          symbols.SetInformationJobObject(
            job,
            EXTENDED_LIMIT_INFORMATION,
            ptr(limits),
            limits.byteLength,
          ),
          "SetInformationJobObject",
          symbols,
        );
      } catch (error) {
        symbols.CloseHandle(job);
        throw error;
      }
      return { name, pointer: job };
    },
    open(name) {
      const job = symbols.OpenJobObjectW(ASSIGN_PROCESS | QUERY | TERMINATE, 0, ptr(wide(name)));
      return job === null ? undefined : { name, pointer: job };
    },
    assign(job, pid) {
      const handle = real(job);
      const process = must(
        symbols.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid),
        "OpenProcess",
        symbols,
      );
      try {
        must(
          symbols.AssignProcessToJobObject(handle.pointer, process),
          "AssignProcessToJobObject",
          symbols,
        );
      } finally {
        symbols.CloseHandle(process);
      }
    },
    terminate(job) {
      return symbols.TerminateJobObject(real(job).pointer, 1) !== 0;
    },
    members(job) {
      const handle = real(job);
      return readJobMembers(
        (list) =>
          symbols.QueryInformationJobObject(
            handle.pointer,
            BASIC_PROCESS_ID_LIST,
            ptr(list),
            list.byteLength,
            null,
          ),
        () => symbols.GetLastError(),
        image,
      );
    },
    close(job) {
      symbols.CloseHandle(real(job).pointer);
    },
    isProcessLive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    taskkillTree(pid) {
      try {
        const result = Bun.spawnSync({
          cmd: ["taskkill", "/T", "/F", "/PID", String(pid)],
          env: process.env,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        });
        return result.exitCode === 0;
      } catch {
        return false;
      }
    },
  };
}

let realKernel: JobKernel | undefined;

/** The kernel32 implementation, made and loaded on first use. */
export function realJobKernel(): JobKernel {
  realKernel ??= kernel32();
  return realKernel;
}

/**
 * Makes the launcher ignore the console's interrupt and break events. `NULL,
 * TRUE` is the system call that ignores Ctrl+C without a callback; a callback
 * cannot be used here, because a threadsafe one answers its native caller only
 * later with 0, which is FALSE. The JS listeners let libuv answer Ctrl+Break,
 * so it does not end the launcher before the program. A console close is not
 * listened for: libuv's own handler returns late, which would keep a closing
 * console alive until Windows' timeout, while the shared job's kill-on-close
 * already ends what the launcher leaves.
 *
 * The ignore attribute is inherited by a child started afterwards, so a plain
 * launcher clears it with `restoreConsoleEvents` before it starts the program.
 */
export interface ConsoleControlSymbols {
  SetConsoleCtrlHandler(handler: unknown, add: number): number;
}

export interface IgnoreConsoleOptions {
  readonly symbols?: ConsoleControlSymbols | undefined;
  readonly listen?: ((signal: NodeJS.Signals, handler: () => void) => void) | undefined;
}

export function ignoreConsoleEvents(options: IgnoreConsoleOptions = {}): void {
  const symbols = options.symbols ?? loadSymbols();
  symbols.SetConsoleCtrlHandler(null, 1);
  const listen =
    options.listen ?? ((signal: NodeJS.Signals, handler: () => void): void => {
      process.on(signal, handler);
    });
  for (const signal of ["SIGINT", "SIGBREAK"] as const) {
    listen(signal, () => undefined);
  }
}

/**
 * Stops ignoring the console's events before a plain launcher starts the
 * program: Windows passes the ignore attribute to the child, so a terminal's
 * program would never see Ctrl+C otherwise. The launcher's JS listeners stay,
 * so Ctrl+C still does not end the launcher before the program.
 */
export function restoreConsoleEvents(options: IgnoreConsoleOptions = {}): void {
  const symbols = options.symbols ?? loadSymbols();
  symbols.SetConsoleCtrlHandler(null, 0);
}

/** A name no other tree shares: another process of this user may open it. */
export function newJobName(): string {
  return `Global\\operad-${randomBytes(16).toString("hex")}`;
}

/** One tree this process started, by the pid of its launcher. */
export interface JobTree {
  readonly name: string;
  readonly pid: number;
  /** Undefined when the job could not be made and the fallback is used. */
  readonly job: JobHandle | undefined;
  /**
   * Whether the launcher process is still the one this tree started. A plain
   * launcher exits with its program, and Windows may hand its pid to another
   * process; ending that one would be wrong. Defaults to true.
   */
  readonly launcherLive?: (() => boolean) | undefined;
}

const openTrees = new Map<number, JobTree>();

/** Remembers a tree so `killProcessGroup` and the step sweep can end it. */
export function rememberJobTree(tree: JobTree): void {
  openTrees.set(tree.pid, tree);
}

/** Forgets a tree; it was ended, or the system ended it with its owner. */
export function forgetJobTree(pid: number): void {
  openTrees.delete(pid);
}

/** The tree a launcher pid started, if this process started it. */
export function jobTreeOf(pid: number): JobTree | undefined {
  return openTrees.get(pid);
}

export interface EndTreeOptions {
  /** How long to wait for the job to hold no live process. */
  readonly waitMs?: number | undefined;
  /** How time passes between two looks; a test replaces it. */
  readonly pause?: ((ms: number) => void) | undefined;
  readonly now?: (() => number) | undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function treeHasLiveProcess(kernel: JobKernel, tree: JobTree): boolean {
  const launcherLive = tree.launcherLive?.() ?? true;
  // The launcher may have failed to join its job: the pid is then outside it,
  // and the fallback still has to end it.
  if (tree.job === undefined) return launcherLive && kernel.isProcessLive(tree.pid);
  return (
    (launcherLive && kernel.isProcessLive(tree.pid)) ||
    kernel.members(tree.job).some((member) => kernel.isProcessLive(member.pid))
  );
}

export function waitForJobEnd(kernel: JobKernel, job: JobHandle, options: EndTreeOptions): void {
  const waitMs = options.waitMs ?? TREE_END_WAIT_MS;
  const pause = options.pause ?? sleepSync;
  const now = options.now ?? Date.now;
  const deadline = now() + waitMs;
  while (kernel.members(job).some((member) => kernel.isProcessLive(member.pid))) {
    if (now() >= deadline) return;
    pause(2);
  }
}

/** Ends one opened job and closes the handle: `TerminateJobObject`, a bounded wait, close. */
export function endJob(kernel: JobKernel, job: JobHandle, options: EndTreeOptions = {}): void {
  kernel.terminate(job);
  waitForJobEnd(kernel, job, options);
  kernel.close(job);
}

export interface EndJobOptions extends EndTreeOptions {
  readonly kernel?: JobKernel | undefined;
}

/**
 * Ends a job another process named, as a folder hold does (ADR 0041 D9): open
 * it, terminate it, wait until it holds no live process, close it. False when
 * the name does not open, which means the tree is gone.
 */
export function endJobByName(name: string, options: EndJobOptions = {}): boolean {
  const kernel = options.kernel ?? realJobKernel();
  const job = kernel.open(name);
  if (job === undefined) return false;
  endJob(kernel, job, options);
  return true;
}

/**
 * `killProcessGroup` on Windows. Only `SIGKILL` ends the tree, through its job
 * or `taskkill /T /F` when it has none. Every other signal, `0` included,
 * sends nothing and answers whether the tree has a live process. A pid this
 * process did not start names no tree and answers false.
 */
export function killWindowsTree(
  kernel: JobKernel,
  pid: number,
  signal: NodeJS.Signals | 0,
  options: EndTreeOptions = {},
): boolean {
  const tree = openTrees.get(pid);
  if (tree === undefined) return false;
  if (signal !== "SIGKILL") return treeHasLiveProcess(kernel, tree);
  const hadLive = treeHasLiveProcess(kernel, tree);
  const launcherLive = tree.launcherLive?.() ?? true;
  if (tree.job === undefined) {
    if (launcherLive) kernel.taskkillTree(pid);
  } else {
    endJob(kernel, tree.job, options);
    // A launcher that could not join the job is not in it; taskkill follows
    // the parent links from the launcher while it lives (ADR 0041 D12). A
    // launcher that already exited may have left its pid to another process.
    if (launcherLive && kernel.isProcessLive(pid)) kernel.taskkillTree(pid);
  }
  openTrees.delete(pid);
  return hadLive;
}
