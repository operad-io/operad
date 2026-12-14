/** Scratch directories, file and process waits, and a free port, for a test only. */

import { afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { listEnvCarriers, waitForChange } from "../platform/index.ts";

/** Every root one process made, and the ones `cleanupTempRoots` removes. */
interface TempRootBook {
  readonly all: Set<string>;
  readonly tracked: string[];
}

/** `bun test --isolate` loads this module again for every file in one process. */
const BOOK = Symbol.for("operad.testing.tempRoots");

function isBook(value: unknown): value is TempRootBook {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "all") instanceof Set &&
    Array.isArray(Reflect.get(value, "tracked"))
  );
}

/** Removes every root this process made, whether its file tracked it or not. */
async function cleanupAllTempRoots(): Promise<void> {
  const made = book();
  for (const root of made.all) {
    try {
      await removeRoot(root);
    } catch {
      // A file that failed can leave a locked directory; the run reports it.
    }
  }
}

/** Whether this module registry, as Bun isolates one per file, added the hook. */
let hooked = false;

/**
 * The roots of this process, held across the module registries a test run
 * resets. A file's own cleanup removes what it tracked; the hook this module
 * adds the first time a root is made also removes every root the process
 * made, so one a test forgot does not outlive the file (T-1004).
 */
function book(): TempRootBook {
  const found: unknown = Reflect.get(globalThis, BOOK);
  const made = isBook(found) ? found : { all: new Set<string>(), tracked: [] };
  if (!isBook(found)) Reflect.set(globalThis, BOOK, made);
  if (!hooked) {
    hooked = true;
    try {
      // Asked for while a test runs, so it belongs to that file's end. A
      // fixture the test runner did not start has no file whose end this is.
      afterAll(cleanupAllTempRoots);
    } catch {
      // Not a test run.
    }
  }
  return made;
}

/** Whether a scratch directory is removed by `cleanupTempRoots`. */
export interface TempRootOptions {
  /** Register it for cleanup; true by default. A test that removes its own root sets false. */
  readonly track?: boolean | undefined;
}

/**
 * A scratch directory under the OS temporary directory, removed by
 * `cleanupTempRoots`. It is outside the repository, so a file a test leaves
 * behind is never in a tree that tools search.
 */
export async function tempRoot(
  prefix = "operad-test-",
  options: TempRootOptions = {},
): Promise<string> {
  const root = await mkdtemp(`${realpathSync(tmpdir())}/${prefix}`);
  const made = book();
  made.all.add(root);
  if (options.track !== false) made.tracked.push(root);
  return root;
}

/**
 * `tempRoot` for a test that cannot await: the directory is registered for
 * `cleanupTempRoots` too, so a file that calls it has `afterAll(cleanupTempRoots)`.
 */
export function tempRootSync(prefix = "operad-test-"): string {
  const root = mkdtempSync(`${realpathSync(tmpdir())}/${prefix}`);
  const made = book();
  made.all.add(root);
  made.tracked.push(root);
  return root;
}

/** A second name for a scratch directory under the OS temporary directory. */
export function osTempRoot(prefix = "operad-test-"): Promise<string> {
  return tempRoot(prefix);
}

/** Every scratch directory this test process made and has not cleaned. */
export function tempRoots(): readonly string[] {
  return [...book().tracked];
}

async function unlock(path: string): Promise<void> {
  try {
    await chmod(path, 0o700);
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) await unlock(`${path}/${entry.name}`);
    }
  } catch {
    // The path may already be gone, or not be a directory.
  }
}

/** Removes one root, unlocking a directory a timed-out test left read-only. */
async function removeRoot(root: string): Promise<void> {
  try {
    await rm(root, { recursive: true, force: true });
  } catch {
    // A test that timed out can leave a directory it locked; unlock and retry.
    await unlock(root);
    await rm(root, { recursive: true, force: true });
  }
}

/** Removes every scratch directory made by `tempRoot`. */
export async function cleanupTempRoots(): Promise<void> {
  const made = book();
  for (const root of made.tracked.splice(0)) await removeRoot(root);
}

/**
 * Resolves when the file exists. A directory watch is the fast path; a look
 * every 100 ms besides covers an event a watch missed while it was starting.
 * With a deadline, throws once the time is past instead of waiting forever.
 */
export async function waitForFile(
  path: string,
  deadline?: number,
): Promise<void> {
  while (!existsSync(path)) {
    if (deadline !== undefined && Date.now() > deadline) {
      throw new Error(`timed out waiting for ${path}`);
    }
    await waitForChange(dirname(path), basename(path), 100);
  }
}

/** True for a pid a test may signal: a finite integer above 1 (never 0, 1 or a group). */
export function signalable(pid: number | undefined): pid is number {
  return pid !== undefined && Number.isInteger(pid) && pid > 1;
}

/** The pid a file holds, when it holds one a test may signal. */
export function pidValue(text: string): number | undefined {
  const pid = Number(text.trim());
  return signalable(pid) ? pid : undefined;
}

/**
 * Resolves with the pid a process wrote to `path`, once the file holds one.
 * The file may exist empty before its write, so existence is not enough.
 */
export async function waitForPid(path: string): Promise<number> {
  for (;;) {
    try {
      const pid = pidValue(readFileSync(path, "utf8"));
      if (pid !== undefined) return pid;
    } catch {
      // Not there yet.
    }
    await waitForChange(dirname(path), basename(path), 100);
  }
}

/** True while `kill -0` finds the pid: a zombie its parent has not reaped still counts. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves when the pid is gone. There is no pid event to wait on, so this
 * looks on a short bound. On timeout it throws with `ps -o stat,ppid`, so a
 * zombie is told from a live process.
 */
export async function waitForGone(pid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() >= deadline) {
      const ps = Bun.spawnSync(["ps", "-o", "stat,ppid", "-p", String(pid)], { env: process.env });
      throw new Error(
        `pid ${pid} still present after ${timeoutMs} ms; ps -o stat,ppid: ${ps.stdout.toString().trim()}`,
      );
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 10));
  }
}

/**
 * Kills every process whose environment holds `name=value` and resolves when
 * none is left. A test calls it before it removes a folder its children write
 * in: what a child started in a group of its own, such as a kept worker, is
 * not reached by that child's group kill. A process started during one round is
 * found by the next. The value has no space; see `listEnvCarriers`.
 */
export async function endEnvCarriers(name: string, value: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pids = (await listEnvCarriers(name, value)).filter(signalable);
    if (pids.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(`processes with ${name}=${value} still run after ${timeoutMs} ms: ${pids.join(", ")}`);
    }
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended after the listing.
      }
    }
    for (const pid of pids) await waitForGone(pid, Math.max(1, deadline - Date.now()));
  }
}

/**
 * Resolves when `predicate` holds, without waiting out a fixed sleep. The
 * timer only bounds the wait; it never decides when to look again.
 */
export async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 2000,
  stepMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("timed out waiting for a condition");
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, stepMs));
  }
}

/** Makes a directory and every parent, for a test that writes a file next. */
export async function makeDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}
