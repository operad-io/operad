/**
 * Starting one process tree on Windows: a Job Object, the launcher that joins
 * it before anything starts, and the command the launcher runs. A shell line
 * uses the `sh` of the installed Git for Windows, so a line has one grammar on
 * every system. A harness run starts its program directly, with its own error
 * file, as the `sh` sentinel does on macOS and Linux.
 *
 * The launcher is a Bun program of the platform module. It speaks the same
 * `ready` and `end <status>` lines as the sentinel; only the process around
 * them differs. This file never loads kernel32 until a Windows start asks for
 * it, and a test supplies its own kernel and launcher.
 */

import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { basename, dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  findGit,
  realGitFinderHost,
  type GitFinderHost,
} from "./git-program.ts";
import {
  newJobName,
  realJobKernel,
  rememberJobTree,
  type JobHandle,
  type JobKernel,
} from "./job-object.ts";
import { watchDirectory } from "./watch.ts";

/** The launcher that joins the job before it starts the program. */
export const WINDOWS_LAUNCHER = fileURLToPath(
  new URL("./windows-launcher.ts", import.meta.url),
);

/** Bun flags that keep the launcher from reading the folder's `.env` or `bunfig.toml`. */
export const LAUNCHER_FLAGS: readonly string[] = ["--no-env-file", `--config=${devNull}`];

/** ADR 0041 D12: what a run with no job says once, because processes may be left. */
export const WINDOWS_NO_JOB_NOTICE =
  "the Windows job could not be made; processes it started may be left running";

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

/** The `sh` of Git for Windows, found from the git installation, not by name on PATH. */
export function findGitShell(host: GitFinderHost = realGitFinderHost()): string | undefined {
  const git = findGit(host);
  if (git === undefined || host.platform !== "win32") return undefined;
  return shellCandidates(git).find((candidate) => host.exists(candidate));
}

/**
 * The program a terminal starts on Windows. A terminal's login shell is named
 * `/bin/sh` on POSIX; Windows has no such file, so the same shell is the one
 * installed beside Git for Windows. Any other program is left as it was.
 */
export function windowsShellArgv(
  argv: readonly string[],
  shell: string | undefined,
): readonly string[] {
  const [program, ...rest] = argv;
  if (program === undefined || shell === undefined) return argv;
  // An already-resolved Windows path is not a POSIX shell name.
  if (program.includes("\\") || /^[A-Za-z]:/.test(program)) return argv;
  const name = posix.basename(program).toLowerCase();
  if (name !== "sh" && name !== "sh.exe" && name !== "bash" && name !== "bash.exe") {
    return argv;
  }
  return [shell, ...rest];
}

export interface WindowsTree {
  readonly child: ChildProcess;
  readonly name: string;
  /** Undefined when the job could not be made; the `taskkill` fallback is used. */
  readonly job: JobHandle | undefined;
}

interface LauncherOptions {
  readonly mode: "line" | "harness" | "plain";
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdio: StdioOptions;
  readonly payload: readonly string[];
  readonly kernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
  /** Where a plain-mode launcher writes that it could not join its job. */
  readonly noticePath?: string | undefined;
}

function startLauncher(options: LauncherOptions): WindowsTree {
  const kernel = options.kernel ?? realJobKernel();
  const warn = options.warn ?? ((message: string): void => console.error(message));
  const name = newJobName();
  let job: JobHandle | undefined;
  try {
    job = kernel.create(name);
  } catch {
    // ADR 0041 D12: without a job the launcher still runs, and the owner ends
    // its tree with taskkill while the launcher lives.
    job = undefined;
    warn(WINDOWS_NO_JOB_NOTICE);
  }
  const args = [
    ...LAUNCHER_FLAGS,
    options.launcherPath ?? WINDOWS_LAUNCHER,
    job === undefined ? "" : name,
    options.mode,
    String(process.pid),
    options.noticePath ?? "",
    ...(job === undefined ? ["fallback"] : []),
    ...options.payload,
  ];
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: options.stdio,
      windowsHide: true,
    });
  } catch (error) {
    if (job !== undefined) kernel.close(job);
    throw error;
  }
  if (child.pid === undefined) {
    if (job !== undefined) kernel.close(job);
    throw new Error("the launcher did not start");
  }
  rememberJobTree({
    name: job === undefined ? "" : name,
    pid: child.pid,
    job,
    // A plain launcher exits with its program; its pid may then be another's.
    launcherLive: () => child.exitCode === null && child.signalCode === null,
  });
  return { child, name, job };
}

export interface WindowsLineOptions {
  readonly line: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly kernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  /** The Git for Windows `sh`; found when not given. */
  readonly shell?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** Starts one shell line in a job of its own, with its control lines on stderr. */
export function startWindowsLine(options: WindowsLineOptions): WindowsTree {
  const shell = options.shell ?? findGitShell();
  if (shell === undefined) throw new Error("Git for Windows' sh was not found");
  return startLauncher({
    mode: "line",
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    payload: [shell, options.line],
    kernel: options.kernel,
    launcherPath: options.launcherPath,
    warn: options.warn,
  });
}

export interface WindowsHarnessOptions {
  readonly program: string;
  readonly args: readonly string[];
  readonly errorPath: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly kernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** Starts one harness program in a job of its own, with its stderr in a file. */
export function startWindowsHarness(options: WindowsHarnessOptions): WindowsTree {
  return startLauncher({
    mode: "harness",
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    payload: [options.errorPath, options.program, ...options.args],
    kernel: options.kernel,
    launcherPath: options.launcherPath,
    warn: options.warn,
  });
}

export interface WindowsProgramOptions {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly kernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** Starts a program whose stdin, stdout and stderr the caller owns, as an MCP server's. */
export function startWindowsProgram(options: WindowsProgramOptions): WindowsTree {
  const dir = mkdtempSync(join(tmpdir(), "operad-launcher-"));
  const noticePath = join(dir, "fallback");
  const warn = options.warn ?? ((message: string): void => console.error(message));
  let tree: WindowsTree;
  try {
    tree = startLauncher({
      mode: "plain",
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      payload: [options.program, ...options.args],
      kernel: options.kernel,
      launcherPath: options.launcherPath,
      warn,
      noticePath,
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  const stopNotice = watchLauncherNotice(noticePath, warn);
  // An exiting launcher is gone even if the caller keeps its stdio open; clean
  // then too, so the temporary directory does not wait for a later close event.
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    stopNotice();
    rmSync(dir, { recursive: true, force: true });
  };
  tree.child.once("close", finish);
  tree.child.once("exit", finish);
  return tree;
}

/**
 * Warns once if a plain launcher could not join its job. The notice is a file
 * the launcher writes before it starts the program; reading it only when the
 * program's pipes close would delay the warning for the program's whole life
 * and lose it if the owner ends first. Returns what stops the watch.
 */
export function watchLauncherNotice(
  noticePath: string,
  warn: (message: string) => void,
): () => void {
  let seen = false;
  const look = (): void => {
    if (seen) return;
    try {
      if (readFileSync(noticePath, "utf8").trim() !== "fallback") return;
    } catch {
      // No notice yet: the launcher may still be joining its job.
      return;
    }
    seen = true;
    warn(WINDOWS_NO_JOB_NOTICE);
  };
  const unwatch = watchDirectory(dirname(noticePath), (name) => {
    if (name === null || name === basename(noticePath)) look();
  });
  look();
  return () => {
    // One last look, so a notice written just before the program ended is not
    // lost to the watch stopping first.
    look();
    unwatch();
  };
}
