/**
 * A command on a pseudo terminal, from Bun's own `terminal` spawn option; there
 * is no native module. On macOS and Linux the terminal's child leads a process
 * group of its own; on Windows it runs through the launcher on a pseudo console
 * in a job (ADR 0041 D9).
 *
 * On POSIX Bun starts the child as the leader of a new session, so it also leads
 * a process group of its own, and the terminal is its controlling terminal. Its
 * three stdio entries are that terminal: there is no fourth entry.
 *
 * `runLine`'s sentinel cannot lead this group, since it reports on a pipe of
 * its own and everything here is the one terminal. The group id stays reserved
 * as long as the group has a member, so the group is signaled only while it has
 * one, and it is stopped as soon as the leader exits. A process that moved to
 * another group (a job of an interactive shell) is not part of that stop;
 * `hangUp` stops those too, also after the leader exited, by the marker each
 * process inherits in its environment. On Windows the marker is inherited too,
 * but the job is what ends the tree.
 */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { GitFinderHost } from "./git-program.ts";

import {
  createGroupStop,
  DRAIN_GRACE_MS,
  KILL_GRACE_MS,
  killProcessGroup,
  systemClock,
  type Clock,
  type Exit,
} from "./process-group.ts";
import {
  forgetJobTree,
  newJobName,
  realJobKernel,
  rememberJobTree,
  waitForJobEnd,
  type JobHandle,
  type JobKernel,
} from "./job-object.ts";
import { markedRows, mergeRows, processTree, PTY_MARKER_ENV, signalRows } from "./process-tree.ts";
import { markerEnv, readProcessTable, trackRoot, type ProcessTable } from "./step-reap.ts";
import {
  findGitShell,
  LAUNCHER_FLAGS,
  WINDOWS_LAUNCHER,
  WINDOWS_NO_JOB_NOTICE,
  watchLauncherNotice,
  windowsShellArgv,
} from "./windows-run.ts";

export interface PtyOptions {
  /** The program and its arguments; no shell reads them. */
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  /** Added over this process's environment. */
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly cols: number;
  readonly rows: number;
  /** Receives the output bytes as they come. */
  readonly onData: (bytes: Uint8Array) => void;
  readonly clock?: Clock | undefined;
  /** Replaces the process table in a test. */
  readonly table?: ProcessTable | undefined;
  /** The system this terminal is for; a test can ask for the Windows path. */
  readonly platform?: NodeJS.Platform | undefined;
  /** The Bun version the start gate checks; a test supplies its own. */
  readonly bunVersion?: string | undefined;
  /** The kernel32 calls a Windows terminal uses; a test supplies a fake. */
  readonly jobKernel?: JobKernel | undefined;
  /** The launcher a Windows terminal starts; a test supplies its own. */
  readonly launcherPath?: string | undefined;
  /** The Git for Windows shell a POSIX shell name becomes; found when not given. */
  readonly shell?: string | undefined;
  /** The machine the Git shell is found on; a test supplies its own. */
  readonly gitHost?: GitFinderHost | undefined;
  /** Where a warning goes when Windows cannot make the terminal's job. */
  readonly warn?: ((message: string) => void) | undefined;
}

export interface Pty {
  /** The child's pid, which is also its process group id. */
  readonly pid: number;
  /**
   * Settles once the child exited, what was left of its group was stopped and
   * the output was delivered. A child that a signal ended has the code 128 plus
   * the signal number, and the signal's name.
   */
  readonly exited: Promise<Exit>;
  /** Writes input. Does nothing once the terminal is closed. */
  write(data: string | Uint8Array): void;
  /** Sets the size. Does nothing once the terminal is closed. */
  resize(cols: number, rows: number): void;
  /** Stops the whole process group: SIGTERM, then SIGKILL after the grace. */
  kill(): Promise<void>;
  /**
   * Closes the terminal on everything the child started, whatever group it
   * moved to: SIGHUP to each, the group stop of `kill`, and after one more
   * grace SIGKILL to what is left. It works after the child exited too. When it
   * rejects, because the processes could not be read, the group was still
   * stopped and the next call tries again.
   */
  hangUp(): Promise<void>;
  /** The value every process of this terminal inherits as `OPERAD_PTY`. */
  readonly marker: string;
  /** On Windows, the job that holds the terminal's tree and outlives its program. */
  readonly jobName?: string | undefined;
  /** Whether a process this terminal started still runs. */
  alive(): Promise<boolean>;
}

/** The part of `Bun.Terminal` used here; the pinned Bun types predate it. */
interface TerminalDevice {
  readonly closed: boolean;
  write(data: string | Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}

interface TerminalSpawnOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly terminal: {
    readonly cols: number;
    readonly rows: number;
    readonly data: (terminal: TerminalDevice, bytes: Uint8Array) => void;
    /** The terminal reached its end: no more output comes. */
    readonly exit: () => void;
  };
}

interface TerminalProcess {
  readonly pid: number;
  readonly exited: Promise<number>;
  readonly signalCode: string | null;
  readonly terminal?: TerminalDevice | undefined;
  kill(signal: NodeJS.Signals): void;
}

interface TerminalRuntime {
  spawn(argv: string[], options: TerminalSpawnOptions): TerminalProcess;
}

/**
 * Bun before 1.4.4 on macOS can block in a synchronous `wait4` inside
 * `Bun.spawn` when an inline terminal's child writes and exits before the spawn
 * returns: the child cannot finish exiting until its terminal output is
 * drained, and the loop that drains it is the one blocked in `wait4`
 * (oven-sh/bun#45300). The gate starts the program only after the parent has the
 * child and its exit watch; it then `exec`s the program, so its pid, session and
 * terminal stay the same. A program that is not found is left to Bun, so spawn
 * still reports it. This gate can be removed once operad requires Bun 1.4.4 or
 * newer.
 */
const START_GATE =
  'release=$1; parent=$2; deadline=$3; shift 3; ' +
  'stop() { rm -rf "$(dirname "$release")"; exit 1; }; ' +
  'n=0; ' +
  'while [ ! -e "$release" ]; do ' +
  'kill -0 "$parent" 2>/dev/null || stop; ' +
  'n=$((n + 1)); ' +
  'if [ "$n" -ge 100 ]; then n=0; [ "$(date +%s)" -lt "$deadline" ] || stop; fi; ' +
  'sleep 0.001; ' +
  'done; ' +
  'rm -rf "$(dirname "$release")"; ' +
  'exec "$@"';

/** How long the gate waits for its parent to open it before it gives up. */
const START_GATE_SECS = 5;

export interface StartGate {
  readonly argv: string[];
  readonly release: string;
  open(): void;
  close(): void;
}

export function startGateFor(options: PtyOptions): StartGate | undefined {
  const platform = options.platform ?? process.platform;
  const bunVersion = options.bunVersion ?? Bun.version;
  if (platform !== "darwin" || Bun.semver.order(bunVersion, "1.4.4") >= 0) return undefined;
  const path = options.env?.["PATH"] ?? process.env["PATH"] ?? "";
  const program = options.argv[0];
  // A relative path is resolved from the terminal's directory by the spawn;
  // Bun.which would otherwise look for it from this process's directory.
  const lookup = !isAbsolute(program) && program.includes("/") ? resolve(options.cwd, program) : program;
  if (Bun.which(lookup, { PATH: path }) === null) return undefined;
  const directory = mkdtempSync(join(tmpdir(), "operad-pty-start-"));
  const release = join(directory, "go");
  const deadline = Math.floor(Date.now() / 1000) + START_GATE_SECS;
  return {
    argv: ["sh", "-c", START_GATE, "sh", release, String(process.pid), String(deadline), ...options.argv],
    release,
    open: () => writeFileSync(release, ""),
    close: () => rmSync(dirname(release), { recursive: true, force: true }),
  };
}

/**
 * Starts `argv` on a new pseudo terminal. Throws when the program or the
 * directory does not exist, or when this Bun has no pseudo terminal.
 */
export function spawnPty(options: PtyOptions): Pty {
  if ((options.platform ?? process.platform) === "win32") return spawnWindowsPty(options);
  const clock = options.clock ?? systemClock;
  let endOutput = (): void => {};
  const outputEnded = new Promise<void>((resolve) => {
    endOutput = resolve;
  });

  const table = options.table ?? readProcessTable;
  const marker = randomUUID();
  const runtime = Bun as unknown as TerminalRuntime;
  const gate = startGateFor(options);
  let child: TerminalProcess;
  try {
    child = runtime.spawn(gate?.argv ?? [...options.argv], {
      cwd: options.cwd,
      env: { ...process.env, ...markerEnv(), ...options.env, [PTY_MARKER_ENV]: marker },
      terminal: {
        cols: options.cols,
        rows: options.rows,
        data: (_terminal, bytes) => options.onData(bytes),
        exit: () => endOutput(),
      },
    });
  } catch (error) {
    gate?.close();
    throw error;
  }
  const device = child.terminal;
  if (device === undefined) {
    // An older Bun ignores the option and starts the child without a terminal.
    child.kill("SIGKILL");
    gate?.close();
    throw new Error(`Bun ${Bun.version} has no pseudo terminal`);
  }
  try {
    gate?.open();
  } catch (error) {
    child.kill("SIGKILL");
    gate?.close();
    throw error;
  }
  trackRoot(child.pid);

  let leaderExited = false;
  const stop = createGroupStop({
    clock,
    killGroup: killProcessGroup,
    pid: () => child.pid,
    // "Gone" means nothing of the group is left to signal, not only the leader.
    sentinelExited: () => leaderExited && !killProcessGroup(child.pid, 0),
    // There is no sentinel whose TERM trap a signal would have to wait for.
    readySeen: () => true,
    ready: Promise.resolve(),
  });

  const exited = (async (): Promise<Exit> => {
    const code = await child.exited;
    leaderExited = true;
    await stop();
    // A process that left the group can hold the terminal open; do not wait on it.
    let drainTimer: unknown;
    const drainLimit = new Promise<void>((resolve) => {
      drainTimer = clock.setTimeout(resolve, DRAIN_GRACE_MS);
    });
    await Promise.race([outputEnded, drainLimit]);
    clock.clearTimeout(drainTimer);
    device.close();
    gate?.close();
    return { code, signal: child.signalCode };
  })();

  /** What the terminal started that still runs. */
  const running = async () => {
    // Read before any signal: a child whose parent ended cannot be found.
    const rows = await table();
    // A leader that was reaped may have given its pid to another process.
    const below = leaderExited ? [] : processTree(rows, child.pid);
    return mergeRows(below, await markedRows(rows, marker));
  };

  const hangUp = async (): Promise<void> => {
    let found: Awaited<ReturnType<typeof running>>;
    try {
      found = await running();
    } catch (error) {
      // The group needs no table.
      await stop();
      throw error;
    }
    signalRows(found, "SIGHUP");
    await stop();
    const survivors = async () => {
      const live = new Set((await table()).map((row) => `${row.pid}@${row.startSec}`));
      return found.filter((row) => live.has(`${row.pid}@${row.startSec}`));
    };
    if ((await survivors()).length === 0) return;
    await clock.sleep(KILL_GRACE_MS);
    signalRows(await survivors(), "SIGKILL");
  };

  let hangingUp: Promise<void> | undefined;

  return {
    pid: child.pid,
    exited,
    write: (data) => {
      if (!device.closed) device.write(data);
    },
    resize: (cols, rows) => {
      if (!device.closed) device.resize(cols, rows);
    },
    kill: stop,
    hangUp: () =>
      (hangingUp ??= hangUp().catch((error: unknown) => {
        hangingUp = undefined;
        throw error;
      })),
    marker,
    alive: async () => (await running()).length > 0,
  };
}

/**
 * A terminal on Windows: the program runs through the launcher on the pseudo
 * console, in a job this process (serve) owns (ADR 0041 D9). The job is not
 * recorded in the hold by its pid: the hold names the job, so a release opens
 * it by name. The program's exit ends the terminal but not the job: a process
 * it left running stays, and the terminal has a live process while its job
 * does. Closing the terminal closes the pseudo console, waits the grace and
 * ends the job.
 */
function spawnWindowsPty(options: PtyOptions): Pty {
  const clock = options.clock ?? systemClock;
  const kernel = options.jobKernel ?? realJobKernel();
  const warn = options.warn ?? ((message: string): void => console.error(message));
  const name = newJobName();
  const marker = randomUUID();
  const noticeDirectory = mkdtempSync(join(tmpdir(), "operad-pty-notice-"));
  const noticePath = join(noticeDirectory, "fallback");
  let job: JobHandle | undefined;
  try {
    job = kernel.create(name);
  } catch {
    job = undefined;
    warn(WINDOWS_NO_JOB_NOTICE);
  }

  let endOutput = (): void => {};
  const outputEnded = new Promise<void>((resolve) => {
    endOutput = resolve;
  });

  const runtime = Bun as unknown as TerminalRuntime;
  const args = [
    ...LAUNCHER_FLAGS,
    options.launcherPath ?? WINDOWS_LAUNCHER,
    job === undefined ? "" : name,
    "plain",
    String(process.pid),
    noticePath,
    ...(job === undefined ? ["fallback"] : []),
    ...windowsShellArgv(
      options.argv,
      options.shell ?? findGitShell(options.gitHost),
    ),
  ];
  const child = runtime.spawn([process.execPath, ...args], {
    cwd: options.cwd,
    env: {
      ...process.env,
      ...markerEnv(),
      ...options.env,
      [PTY_MARKER_ENV]: marker,
      // Git's login shell stays in the terminal's folder instead of HOME.
      CHERE_INVOKING: "1",
    },
    terminal: {
      cols: options.cols,
      rows: options.rows,
      data: (_terminal, bytes) => options.onData(bytes),
      exit: () => endOutput(),
    },
  });
  const device = child.terminal;
  if (device === undefined) {
    child.kill("SIGKILL");
    if (job !== undefined) kernel.close(job);
    rmSync(noticeDirectory, { recursive: true, force: true });
    throw new Error(`Bun ${Bun.version} has no pseudo terminal`);
  }
  let launcherExited = false;
  // Remembered before `trackRoot`, so a step sees the tree it just started.
  rememberJobTree({
    name: job === undefined ? "" : name,
    pid: child.pid,
    job,
    launcherLive: () => !launcherExited && child.signalCode === null,
  });
  trackRoot(child.pid);
  const stopNotice = watchLauncherNotice(noticePath, warn);

  let jobClosed = false;
  const inJob = (): readonly { readonly pid: number; readonly image: string | undefined }[] =>
    job === undefined || jobClosed ? [] : kernel.members(job);

  const running = (): readonly number[] => {
    const members = inJob()
      .filter((member) => kernel.isProcessLive(member.pid))
      .map((member) => member.pid);
    if (kernel.isProcessLive(child.pid) && !members.includes(child.pid)) {
      return [...members, child.pid];
    }
    return members;
  };

  const closeJob = (): void => {
    if (job === undefined || jobClosed) return;
    // A launcher that could not join the job is outside it; taskkill follows
    // its parent links while it lives (ADR 0041 D12).
    const launcherInJob = kernel
      .members(job)
      .some((member) => member.pid === child.pid);
    kernel.terminate(job);
    waitForJobEnd(kernel, job, {});
    kernel.close(job);
    jobClosed = true;
    forgetJobTree(child.pid);
    if (
      !launcherInJob &&
      !launcherExited &&
      child.signalCode === null &&
      kernel.isProcessLive(child.pid)
    ) {
      kernel.taskkillTree(child.pid);
    }
  };

  const exited = (async (): Promise<Exit> => {
    const code = await child.exited;
    launcherExited = true;
    let drainTimer: unknown;
    const drainLimit = new Promise<void>((resolve) => {
      drainTimer = clock.setTimeout(resolve, DRAIN_GRACE_MS);
    });
    await Promise.race([outputEnded, drainLimit]);
    clock.clearTimeout(drainTimer);
    // What the program left running keeps the job, the hold and the console.
    if (running().length === 0) {
      closeJob();
      if (!device.closed) device.close();
    }
    stopNotice();
    rmSync(noticeDirectory, { recursive: true, force: true });
    return { code, signal: child.signalCode };
  })();

  let closing: Promise<void> | undefined;
  const hangUp = async (): Promise<void> => {
    if (!device.closed) device.close();
    await clock.sleep(KILL_GRACE_MS);
    if (job === undefined) {
      if (kernel.isProcessLive(child.pid)) kernel.taskkillTree(child.pid);
      forgetJobTree(child.pid);
    } else {
      closeJob();
    }
    await child.exited;
  };

  return {
    pid: child.pid,
    exited,
    write: (data) => {
      if (!device.closed) device.write(data);
    },
    resize: (cols, rows) => {
      if (!device.closed) device.resize(cols, rows);
    },
    kill: () =>
      (closing ??= hangUp().catch((error: unknown) => {
        closing = undefined;
        throw error;
      })),
    hangUp: () =>
      (closing ??= hangUp().catch((error: unknown) => {
        closing = undefined;
        throw error;
      })),
    marker,
    ...(job === undefined ? {} : { jobName: name }),
    alive: async () => running().length > 0,
  };
}
