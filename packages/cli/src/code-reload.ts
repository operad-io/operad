/**
 * Keeping `serve` and each run's process on the code that is on disk.
 *
 * A process records a fingerprint of the code it loaded. When the files change,
 * a fresh process is started to load them (`check-load`) before anything is
 * given up: code that does not load leaves the old process running and its
 * problems on the error stream, and the next change tries again.
 */

import { messageOf } from "@operad-io/engine";
import {
  DEFAULT_RETRY_MS,
  RuntimeMissingError,
  describeChange,
  diffFingerprints,
  fingerprintCode,
  newHashCache,
  codeRoots,
  pluginFile,
  secondsOf,
  waitForCodeChange,
} from "@operad-io/engine";
import type { CodeFingerprint, CodeRoot } from "@operad-io/engine";
import {
  hiddenWindowOptions,
  requestNames,
  systemClock,
  watchServeStopRequest,
} from "@operad-io/engine/platform";
import type { Clock } from "@operad-io/engine/platform";
import { existsSync } from "node:fs";
import { basename, extname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_ENTRY = fileURLToPath(new URL("../bin/operad.ts", import.meta.url));

/** The cli package: its sources and schemas are code every process loads. */
export const CLI_CODE_ROOT: CodeRoot = {
  label: "cli",
  path: fileURLToPath(new URL("../", import.meta.url)),
};

/** The files of the home a process reads at each use; a failed load tries again when they change. */
export function settingsRoots(home: string): CodeRoot[] {
  return ["config.json", "triggers.json", "keys.json"].map((name) => ({
    label: "settings",
    path: join(home, name),
  }));
}

/** The code a process loaded, and where to read it again. */
export interface CodeSnapshot {
  readonly roots: readonly CodeRoot[];
  readonly baseline: CodeFingerprint;
  readonly cache: ReturnType<typeof newHashCache>;
  /**
   * The entry files of the plugins given as a path: the loader imports each with
   * a fresh instance, so a restored serve runs the disk's copy of these files.
   * Every other plugin file comes from the module cache once it was loaded.
   */
  readonly entries?: ReadonlySet<string> | undefined;
  /**
   * The files on disk when a restart was already tried and fell back: the
   * restored serve does not try that same change again.
   */
  readonly tried?: CodeFingerprint | undefined;
}

export function takeCodeSnapshot(
  home: string,
  plugins: readonly { readonly name: string | undefined; readonly module: string; readonly enabled: boolean }[],
): CodeSnapshot {
  const roots = codeRoots({
    home,
    extra: [CLI_CODE_ROOT],
    plugins: plugins
      .filter((plugin) => plugin.enabled)
      .map((plugin) => ({ name: plugin.name ?? basename(plugin.module, extname(plugin.module)), module: plugin.module })),
  });
  // config.json holds each plugin's settings, which a plugin is given when it
  // loads: a change to it (by hand or through `settings set`) is taken up the
  // way changed code is.
  roots.push({ label: "settings", path: join(home, "config.json") });
  const cache = newHashCache();
  const entries = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin.enabled || !/^(file:|~|\.|\/)/.test(plugin.module)) continue;
    const file = pluginFile(plugin.module, home);
    if (file !== undefined) entries.add(file);
  }
  return { roots, baseline: fingerprintCode(roots, cache), cache, entries };
}

/**
 * Keeps the snapshot a process took when it first served. A serve restored in
 * the same process after a restart could not listen runs the engine and cli
 * modules that process loaded at its first start (Bun keeps them in its
 * module cache) and the plugin files that were cached; it imports again only
 * what `restoredBaseline` names. The watch then sees a change to a cached
 * file that caused the failed restart and the older-code item shows; the
 * files on disk now count as already tried, so the same change is not tried again in a loop. The next
 * different change goes through the normal load check.
 */
export function serveSnapshots(): (fresh: CodeSnapshot, restored: boolean) => CodeSnapshot {
  let first: CodeSnapshot | undefined;
  return (fresh, restored) => {
    first ??= fresh;
    return restored
      ? { ...fresh, baseline: restoredBaseline(first, fresh), tried: fresh.baseline }
      : fresh;
  };
}

/**
 * What a restored serve runs: the modules of the first start (the module cache
 * keeps them) except what is loaded again: the settings, the entry file of a
 * plugin given as a path, and every file of a plugin that was not loaded at
 * the first start. A plugin given by package name, and the other files of a
 * path plugin, stay as the first start had them.
 */
function restoredBaseline(first: CodeSnapshot, fresh: CodeSnapshot): CodeFingerprint {
  const firstLabels = new Set(first.baseline.labels.values());
  const freshLabels = new Set(fresh.baseline.labels.values());
  const again = (file: string, label: string | undefined, fromFirst: boolean): boolean =>
    label === "settings" ||
    (first.entries?.has(file) ?? false) ||
    (fresh.entries?.has(file) ?? false) ||
    (!fromFirst && label !== undefined && !firstLabels.has(label));
  const hashes = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const [source, fromFirst] of [
    [first.baseline, true],
    [fresh.baseline, false],
  ] as const) {
    for (const [file, hash] of source.hashes) {
      const label = source.labels.get(file);
      // A plugin the restored serve no longer loads has no files in its baseline.
      if (fromFirst && label !== undefined && !freshLabels.has(label)) continue;
      if (again(file, label, fromFirst) === fromFirst) continue;
      hashes.set(file, hash);
      if (label !== undefined) labels.set(file, label);
    }
  }
  return {
    hashes,
    labels,
    directories: new Set([...first.baseline.directories, ...fresh.baseline.directories]),
  };
}

/**
 * A problem line, without the counter the loader adds to every import. Two
 * lines are the same problem only when they say the same thing: a plugin that
 * fails in another way (an import that no longer works, after its tick failed)
 * is a new problem.
 */
export function problemKey(line: string): string {
  return line
    .replace(/[?&]operad-plugin-load=\d+/g, "")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/**
 * New code may be taken up when it loads, or when its only problems are ones
 * the process already had.
 */
export function loadsAsWellAs(
  problems: readonly string[],
  known: readonly string[],
): boolean {
  const keys = new Set(known.map(problemKey));
  return problems.every((line) => keys.has(problemKey(line)));
}

/**
 * What a load check found: the problems that did not load, or that the check
 * itself did not finish, in which case the code was not judged at all.
 */
export interface LoadProbe {
  readonly problems: readonly string[];
  /** False when the check did not finish: its problems say why. */
  readonly finished: boolean;
}

/** How long a load check may run before the old code is kept. */
export const PROBE_TIMEOUT_MS = 60_000;

export interface ProbeLoadOptions {
  /** The command that loads the code; a test gives one that does not end. */
  readonly command?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
  /** The timers of the limit; tests inject theirs. */
  readonly clock?: Clock | undefined;
}

/** Whether the file a command runs is there: a path from `cwd`, or a name on PATH. */
function programExists(program: string | undefined, cwd: string): boolean {
  if (program === undefined) return true;
  return program.includes("/") ? existsSync(resolvePath(cwd, program)) : Bun.which(program) !== null;
}

/**
 * Starts a fresh process that loads the code on disk and reports what did not
 * load, one line each. It throws when the process cannot start, and
 * `RuntimeMissingError` when that is because its program is not there.
 * A process that does not end is ended: a check that hangs has no verdict, and
 * the watch that waits for it must not wait for good.
 */
export async function probeLoad(
  home: string,
  options: ProbeLoadOptions = {},
): Promise<LoadProbe> {
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const cmd =
    options.command === undefined ? [process.execPath, CLI_ENTRY, "check-load"] : [...options.command];
  const spawn = () => {
    // Looked for on both sides of the start: a runtime that comes back right
    // after a start failed was still missing for it.
    const there = programExists(cmd[0], home);
    try {
      return Bun.spawn({
        cmd,
        cwd: home,
        env: { ...process.env, OPERAD_HOME: home },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        ...hiddenWindowOptions(),
      });
    } catch (error) {
      if (there && programExists(cmd[0], home)) throw error;
      throw new RuntimeMissingError(messageOf(error), { cause: error });
    }
  };
  const child = spawn();
  const read = (async (): Promise<{ code: number; out: string; err: string }> => {
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, out, err };
  })();
  let timer: unknown;
  const limit = new Promise<"timeout">((resolve) => {
    timer = clock.setTimeout(() => resolve("timeout"), timeoutMs);
  });
  let outcome: { code: number; out: string; err: string } | "timeout";
  try {
    outcome = await Promise.race([read, limit]);
  } finally {
    clock.clearTimeout(timer);
  }
  if (outcome === "timeout") {
    // This process started the child, so it may end it. A descendant that keeps
    // the pipes open is not waited for either: the check has no verdict.
    child.kill("SIGKILL");
    void read.catch(() => undefined);
    await child.exited.catch(() => undefined);
    return {
      problems: [`the load check did not finish within ${secondsOf(timeoutMs)}`],
      finished: false,
    };
  }
  const { code, out, err } = outcome;
  if (code !== 0) {
    const last = err
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(-3)
      .join(" ");
    return {
      problems: [`operad does not start: ${last.length > 0 ? last : `exit ${code}`}`],
      finished: true,
    };
  }
  return { problems: out.split("\n").filter((line) => line.length > 0), finished: true };
}

export interface CodeCheckOptions {
  readonly home: string;
  readonly snapshot: CodeSnapshot;
  /** The problems this process had when it loaded. */
  readonly known: readonly string[];
  readonly onProblem: (message: string) => void;
  /** How long the fresh process may take; defaults to `PROBE_TIMEOUT_MS`. */
  readonly probeTimeoutMs?: number | undefined;
  /**
   * When set, a change that does not load is waited out instead of skipped:
   * the check does not return until the files load or match what the process
   * loaded again. A run's process needs this, because the next step's code is
   * read from disk. A check whose runtime is missing is tried again at this
   * interval too, on the files as they are then, and throws only once `retryMs`
   * has passed.
   */
  readonly waitPollMs?: number | undefined;
  /**
   * How long a process that waits in place waits for a missing runtime;
   * defaults to `DEFAULT_RETRY_MS`.
   */
  readonly retryMs?: number | undefined;
  /** The command that loads the code; a test gives its own. */
  readonly command?: readonly string[] | undefined;
  /** The timers of the wait for a missing runtime; tests inject theirs. */
  readonly clock?: Clock | undefined;
}

/** A period of time that starts now; `end` gives up its timer. */
function startPeriod(clock: Clock, ms: number): { over(): boolean; end(): void } {
  let over = false;
  const timer = clock.setTimeout(() => {
    over = true;
  }, ms);
  return { over: () => over, end: () => clock.clearTimeout(timer) };
}

/**
 * Compares the code on disk with what the process loaded. Returns what changed
 * when the new code loads, and undefined when nothing changed or the change
 * does not load. With `waitPollMs` a change that does not load is waited out.
 */
export function codeChecker(
  options: CodeCheckOptions,
): () => Promise<string | undefined> {
  const clock = options.clock ?? systemClock;
  return async () => {
    let current = fingerprintCode(options.snapshot.roots, options.snapshot.cache);
    /** The retry period, from a try that found no runtime to one that finds it. */
    let missing: ReturnType<typeof startPeriod> | undefined;
    try {
      for (;;) {
        // What the wait compares with is read before the load is tried, so a fix
        // that lands during the try is not missed.
        const watched = [...options.snapshot.roots, ...settingsRoots(options.home)];
        const seen = fingerprintCode(watched, options.snapshot.cache);
        const change = diffFingerprints(options.snapshot.baseline, current);
        if (change === undefined) return undefined;
        let probe: LoadProbe;
        try {
          probe = await probeLoad(options.home, {
            command: options.command,
            timeoutMs: options.probeTimeoutMs,
            clock: options.clock,
          });
        } catch (error) {
          // The watch of a serve waits for a missing runtime itself; a process
          // that waits in place has to do it here.
          const waits = options.waitPollMs !== undefined && error instanceof RuntimeMissingError;
          if (!waits || missing?.over()) throw error;
          missing ??= startPeriod(clock, options.retryMs ?? DEFAULT_RETRY_MS);
          await clock.sleep(options.waitPollMs);
          current = fingerprintCode(options.snapshot.roots, options.snapshot.cache);
          continue;
        }
        missing?.end();
        missing = undefined;
        if (probe.finished && loadsAsWellAs(probe.problems, options.known)) {
          return describeChange(change);
        }
        options.onProblem(
          probe.finished
            ? `code changed (${describeChange(change)}) but does not load; the old code keeps running: ${probe.problems.join("; ")}`
            : `code changed (${describeChange(change)}) but the load check did not finish; the old code keeps running: ${probe.problems.join("; ")}`,
        );
        if (options.waitPollMs === undefined) return undefined;
        // A settings file that did not read may be fixed, so it wakes the wait
        // too; the code is judged again either way.
        await waitForCodeChange({
          roots: watched,
          since: seen,
          cache: options.snapshot.cache,
          pollMs: options.waitPollMs,
        });
        current = fingerprintCode(options.snapshot.roots, options.snapshot.cache);
      }
    } finally {
      missing?.end();
    }
  };
}

/** Set in the environment of a serve that a supervisor started. */
export const SUPERVISED_ENV = "OPERAD_SERVE_SUPERVISED";

/**
 * True when a supervisor started this serve. Removes the flag from `env`, so
 * no process the serve starts (run processes, steps, their commands) sees it.
 */
export function takeSupervisedFlag(env: NodeJS.ProcessEnv = process.env): boolean {
  const supervised = env[SUPERVISED_ENV] === "1";
  delete env[SUPERVISED_ENV];
  return supervised;
}

/** The exit code of a serve that stopped only to load new code. */
export const RELOAD_EXIT = 75;

/**
 * The exit code of a supervised serve that could not listen on every address
 * in time: the supervisor then serves with the code it already has.
 */
export const BIND_FAILED_EXIT = 76;

/** The part of a started serve the supervisor uses; a test supplies its own. */
export interface SupervisedChild {
  readonly exited: Promise<number>;
  kill(signal: NodeJS.Signals): void;
}

export interface SupervisorSignals {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  removeListener(signal: NodeJS.Signals, listener: () => void): unknown;
}

export interface SuperviseServeOptions {
  /** The home whose stop request file the supervisor watches. */
  readonly home?: string | undefined;
  /** The system this supervisor runs on; a test can ask for the Windows path. */
  readonly platform?: NodeJS.Platform | undefined;
  readonly spawn?: ((env: NodeJS.ProcessEnv) => SupervisedChild) | undefined;
  readonly watchStopRequest?: typeof watchServeStopRequest | undefined;
  /** The signal handlers; a test supplies its own. */
  readonly signals?: SupervisorSignals | undefined;
}

/**
 * Starts the same command line again, in place: the process the user (or a
 * supervisor) started stays, with its terminal and its process group, and runs
 * the serve as a child with the same arguments and environment. It starts the
 * child again each time the child stops for new code, passes a stop signal on,
 * and ends with the child's exit code. On Windows a stop request that names
 * the supervisor starts no further serve and waits for the one it has (D11).
 */
export async function superviseServe(
  restore?: () => Promise<"stopped" | "reload">,
  log: (message: string) => void = () => undefined,
  options: SuperviseServeOptions = {},
): Promise<number> {
  let stopping: NodeJS.Signals | undefined;
  let requested = false;
  let child: SupervisedChild | undefined;
  const platform = options.platform ?? process.platform;
  const signals = options.signals ?? process;
  const pass = (signal: NodeJS.Signals) => (): void => {
    stopping = signal;
    // On Windows the console reaches the child itself, and a kill would end
    // it at once without its handlers (ADR 0041 D11).
    if (platform !== "win32") child?.kill(signal);
  };
  const interrupt = pass("SIGINT");
  const terminate = pass("SIGTERM");
  const attach = (): void => {
    signals.on("SIGINT", interrupt);
    signals.on("SIGTERM", terminate);
  };
  const detach = (): void => {
    signals.removeListener("SIGINT", interrupt);
    signals.removeListener("SIGTERM", terminate);
  };
  const releaseRequest =
    platform === "win32" && options.home !== undefined
      ? (options.watchStopRequest ?? watchServeStopRequest)(options.home, (pids) => {
          // The child reads the same file and stops itself; the supervisor only
          // stops starting new ones and waits for the serve it has.
          if (requestNames(pids, process.pid)) requested = true;
        })
      : undefined;
  const spawnChild =
    options.spawn ??
    ((env: NodeJS.ProcessEnv): SupervisedChild =>
      Bun.spawn({
        cmd: [process.execPath, ...process.argv.slice(1)],
        cwd: process.cwd(),
        env,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
        ...hiddenWindowOptions(platform),
      }));
  attach();
  try {
    for (;;) {
      if (requested) return 0;
      child = spawnChild({ ...process.env, [SUPERVISED_ENV]: "1" });
      // On Windows the console reaches the child itself; a kill would end it
      // at once without its handlers (ADR 0041 D11).
      if (stopping !== undefined && platform !== "win32") child.kill(stopping);
      const code = await child.exited;
      // A stop that reached the supervisor while the child left for new code is still a stop.
      if (stopping !== undefined) return code === RELOAD_EXIT ? 0 : code;
      if (requested) return code === RELOAD_EXIT ? 0 : code;
      if (code === BIND_FAILED_EXIT && restore !== undefined) {
        // The new code could not take the addresses. The code this process
        // runs served them before: it serves again, and takes its own signals.
        child = undefined;
        detach();
        let outcome: "stopped" | "reload";
        try {
          outcome = await restore();
        } catch (error) {
          // The old code is gone too: say so rather than leave the one line
          // that promised its addresses standing as the last word.
          log(
            `reload: the old code could not listen either (${messageOf(error)}); this serve ends\n`,
          );
          throw error;
        } finally {
          attach();
        }
        if (outcome === "stopped") return 0;
        continue;
      }
      if (code !== RELOAD_EXIT) return code;
    }
  } finally {
    releaseRequest?.();
    detach();
  }
}

/**
 * Calls `stop` on SIGINT and SIGTERM and returns what to call when the serve's
 * stop is done. Under a supervisor a stop signal can arrive twice (the
 * terminal sends it to the whole group and the supervisor passes it on,
 * asynchronously), so the handlers stay for good: one arriving after the stop
 * is done and before the process ends must not reach the default action, which
 * would end it with 130. Without a supervisor the first signal is the only
 * one, and the handlers are removed.
 */
export function listenForStop(supervised: boolean, stop: () => void): () => void {
  const listen = supervised ? process.on.bind(process) : process.once.bind(process);
  listen("SIGINT", stop);
  listen("SIGTERM", stop);
  return () => {
    if (supervised) return;
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  };
}
