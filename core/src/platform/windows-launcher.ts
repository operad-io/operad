/**
 * The Windows launcher: the first process of a tree. It joins the tree's job
 * before it starts anything, so no child can be born outside it. For a command
 * line and a harness run it speaks the `sh` sentinel's `ready` and `end
 * <status>` lines on stderr and stays until the tree is ended; for a program
 * that owns its own output it writes nothing of its own and exits with it.
 *
 * It is a Bun program of the platform module and is started by `windows-run.ts`;
 * the parts that decide what to do are exported so a test can check the order
 * without kernel32.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import {
  ignoreConsoleEvents,
  realJobKernel,
  restoreConsoleEvents,
  type JobKernel,
} from "./job-object.ts";

export interface LauncherArgs {
  readonly name: string;
  readonly mode: string;
  readonly owner: number;
  /** A plain-mode launcher writes its join failure here instead of to stderr. */
  readonly noticePath: string;
  /** True when the launcher was started after the job could not be made. */
  readonly fallback: boolean;
  readonly payload: readonly string[];
}

/** Reads the arguments `windows-run.ts` gives the launcher. */
export function parseLauncherArgs(argv: readonly string[]): LauncherArgs {
  const [name = "", mode = "line", ownerText = "0", noticePath = ""] = argv;
  const rest = argv.slice(4);
  const fallback = rest[0] === "fallback";
  return {
    name,
    mode,
    owner: Number(ownerText),
    noticePath,
    fallback,
    payload: fallback ? rest.slice(1) : rest,
  };
}

function signalNumber(signal: NodeJS.Signals | null): number {
  if (signal === null) return 1;
  return osConstants.signals[signal] ?? 1;
}

function statusOf(code: number | null, signal: NodeJS.Signals | null): number {
  return code ?? 128 + signalNumber(signal);
}

function stay(): void {
  setInterval(() => undefined, 60_000);
}

export interface OwnerWatchOptions {
  readonly taskkill?: ((pid: number) => boolean) | undefined;
  readonly exit?: ((code: number) => void) | undefined;
  readonly everyMs?: number | undefined;
  readonly setInterval?: ((handler: () => void, ms: number) => unknown) | undefined;
}

/** Ends the launcher's tree when its owner is gone; returns the timer, if one set. */
export function watchOwner(
  kernel: JobKernel,
  owner: number,
  options: OwnerWatchOptions = {},
): unknown {
  if (owner <= 0) return undefined;
  const taskkill = options.taskkill ?? ((pid: number): boolean => kernel.taskkillTree(pid));
  const exit = options.exit ?? ((code: number): void => process.exit(code));
  const everyMs = options.everyMs ?? 1_000;
  const schedule = options.setInterval ?? ((handler, ms) => setInterval(handler, ms));
  return schedule(() => {
    if (kernel.isProcessLive(owner)) return;
    if (!taskkill(process.pid)) exit(1);
  }, everyMs);
}

/** Opens the named job, puts this process in it and closes this side's handle. */
export function joinJob(kernel: JobKernel, name: string, pid: number = process.pid): boolean {
  if (name === "") return false;
  try {
    const job = kernel.open(name);
    if (job === undefined) return false;
    try {
      kernel.assign(job, pid);
    } finally {
      kernel.close(job);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Joins the job before `start` runs. A launcher that cannot join runs the
 * program anyway, but tells the owner and watches the owner itself (D12).
 */
export function joinBeforeStart(
  kernel: JobKernel,
  name: string,
  start: () => void,
  fallback: () => void,
): void {
  if (!joinJob(kernel, name)) fallback();
  start();
}

/** What `runLauncherProgram` may replace in a test. */
export interface RunDeps {
  readonly restoreConsole?: (() => void) | undefined;
  readonly spawn?: typeof spawn | undefined;
}

/** Runs what the launcher was told to run; exported so its wiring has a test. */
export function runLauncherProgram(
  args: LauncherArgs,
  writeControl: (line: string) => void,
  deps: RunDeps = {},
): void {
  if (args.mode === "plain") {
    const [program, ...rest] = args.payload;
    if (program === undefined) throw new Error("the launcher has no program");
    // The ignore attribute is inherited: restore it for the program, which
    // must see the console's Ctrl+C as it would without a launcher.
    (deps.restoreConsole ?? restoreConsoleEvents)();
    const spawnProgram = deps.spawn ?? spawn;
    const child = spawnProgram(program, rest, {
      stdio: ["inherit", "inherit", "inherit"],
      windowsHide: true,
    });
    child.once("exit", (code, signal) => process.exit(statusOf(code, signal)));
    child.once("error", () => process.exit(127));
    return;
  }

  if (args.mode === "line") {
    const [shell, line] = args.payload;
    if (shell === undefined || line === undefined) throw new Error("the launcher has no line");
    writeControl("ready");
    const child = spawn(shell, ["-c", line], {
      // A line's standard error goes to its standard output; the control pipe
      // on the launcher's stderr stays the sentinel's.
      stdio: ["ignore", "inherit", 1],
      windowsHide: true,
    });
    child.once("exit", (code, signal) => {
      writeControl(`end ${statusOf(code, signal)}`);
      stay();
    });
    child.once("error", () => {
      writeControl("end 127");
      stay();
    });
    return;
  }

  const [errorPath, program, ...rest] = args.payload;
  if (errorPath === undefined || program === undefined) {
    throw new Error("the launcher has no harness program");
  }
  writeControl("ready");
  const errorFile = openSync(errorPath, "w");
  let child: ChildProcess;
  try {
    child = spawn(program, rest, {
      stdio: ["inherit", "inherit", errorFile],
      windowsHide: true,
    });
  } finally {
    closeSync(errorFile);
  }
  child.once("exit", (code, signal) => {
    writeControl(`end ${statusOf(code, signal)}`);
    stay();
  });
  child.once("error", () => {
    writeControl("end 127");
    stay();
  });
}

export interface LauncherRun {
  readonly writeControl: (line: string) => void;
  readonly writeNotice?: ((path: string, text: string) => void) | undefined;
  readonly run?: ((args: LauncherArgs, writeControl: (line: string) => void) => void) | undefined;
  readonly watch?: ((kernel: JobKernel, owner: number) => unknown) | undefined;
}

/**
 * Starts the tree after the job is joined, and reports a join failure. A
 * plain-mode launcher leaves stderr to the program, so its notice goes to the
 * file the owner reads when the program ends; the others use the control pipe.
 */
export function runLauncher(args: LauncherArgs, kernel: JobKernel, deps: LauncherRun): void {
  const writeControl = deps.writeControl;
  const watch = deps.watch ?? ((jobKernel: JobKernel, owner: number): unknown => watchOwner(jobKernel, owner));
  const start =
    deps.run ??
    ((value: LauncherArgs, line: (text: string) => void): void =>
      runLauncherProgram(value, line));
  const notice = deps.writeNotice ?? ((path: string, text: string): void => writeFileSync(path, text));
  joinBeforeStart(
    kernel,
    args.name,
    () => start(args, writeControl),
    () => {
      // The owner already knows when it could not make the job; only a join
      // failure of a job that exists is news to it.
      if (args.name !== "") {
        if (args.mode === "plain") {
          if (args.noticePath !== "") notice(args.noticePath, "fallback\n");
        } else {
          writeControl("fallback");
        }
      }
      watch(kernel, args.owner);
    },
  );
}

/** What the launcher's entry point may replace in a test. */
export interface LauncherMainDeps {
  readonly argv?: readonly string[] | undefined;
  readonly kernel?: JobKernel | undefined;
  readonly ignore?: (() => void) | undefined;
  readonly run?: LauncherRun["run"] | undefined;
  readonly watch?: LauncherRun["watch"] | undefined;
  readonly writeControl?: ((line: string) => void) | undefined;
  readonly writeNotice?: ((path: string, text: string) => void) | undefined;
}

/** The launcher's entry point: read the arguments, ignore console events, run. */
export function main(deps: LauncherMainDeps = {}): void {
  const args = parseLauncherArgs(deps.argv ?? process.argv.slice(2));
  const kernel = deps.kernel ?? realJobKernel();
  (deps.ignore ?? ignoreConsoleEvents)();
  runLauncher(args, kernel, {
    writeControl: deps.writeControl ?? ((line) => process.stderr.write(`${line}\n`)),
    writeNotice: deps.writeNotice ?? ((path, text) => writeFileSync(path, text)),
    ...(deps.run === undefined ? {} : { run: deps.run }),
    ...(deps.watch === undefined ? {} : { watch: deps.watch }),
  });
}

if (import.meta.main) main();
