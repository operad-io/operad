// Runs scripts/stress.sh in a process group of its own and kills the group
// when the test ends, however it ends: normally, by a failure, by a timeout
// that reaches the finally block, or by SIGINT / SIGTERM to the runner.
// SIGKILL of the runner cannot be caught, and the group is not the runner's, so
// the signal does not reach it; stress.sh stops on its own when its parent is
// gone, and its helpers stop when stress.sh is gone.
import { killProcessGroup } from "@operad-io/engine/platform";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const root = join(import.meta.dir, "..", "..");
export const script = join(root, "scripts", "stress.sh");

const groups = new Set<number>();
/** One directory for each run, for its lock and the log stress.sh keeps. */
const scratches: string[] = [];
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

// Handlers exist only while a group runs: the runner is shared with other
// tests, and a permanent SIGINT handler would change how they end.
function onSignal(signal: keyof typeof EXIT_CODES): void {
  killAll();
  process.exit(EXIT_CODES[signal]);
}
const handlers = (Object.keys(EXIT_CODES) as (keyof typeof EXIT_CODES)[]).map(
  (signal) => [signal, () => onSignal(signal)] as const,
);

function arm(): void {
  process.on("exit", killAll);
  for (const [signal, handler] of handlers) process.on(signal, handler);
}

function disarm(): void {
  process.off("exit", killAll);
  for (const [signal, handler] of handlers) process.off(signal, handler);
}

/**
 * Kills every group still running and removes every run's directory; a test
 * calls it in afterEach, which runs after a timeout too.
 */
export function killAll(): void {
  for (const pgid of groups) killProcessGroup(pgid, "SIGKILL");
  groups.clear();
  for (const scratch of scratches.splice(0)) rmSync(scratch, { recursive: true, force: true });
  disarm();
}

export interface StressChild {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
}

export interface Stress {
  readonly child: StressChild;
  readonly pid: number;
  /** Kills the whole group and forgets it. */
  readonly kill: () => void;
}

/** Starts stress.sh as the leader of a new process group. */
export function spawnStress(args: string[], env: Record<string, string> = {}): Stress {
  if (groups.size === 0 && scratches.length === 0) arm();
  const scratch = mkdtempSync(join(tmpdir(), "stress-lock-"));
  scratches.push(scratch);
  // Bun.spawn accepts `detached` at runtime; bun-types does not declare it yet, so
  // Object.assign adds it after the checked literal.
  const options = Object.assign(
    {
      cwd: root,
      // Each run gets a lock of its own unless the test names one: a developer's stress run must not stall the tests.
      env: { ...process.env, TMPDIR: scratch, STRESS_LOCK: join(scratch, "lock"), ...env },
      stdin: "ignore" as const,
      stdout: "pipe" as const,
      stderr: "pipe" as const,
    },
    { detached: true },
  );
  const child = Bun.spawn(["bash", script, ...args], options);
  groups.add(child.pid);
  return {
    child: { stdout: child.stdout, stderr: child.stderr, exited: child.exited },
    pid: child.pid,
    kill: () => {
      killProcessGroup(child.pid, "SIGKILL");
      groups.delete(child.pid);
    },
  };
}

/** Runs stress.sh to its end and returns its output; the group is killed afterwards. */
export async function runStress(args: string[], env: Record<string, string> = {}) {
  const run = spawnStress(args, env);
  try {
    const [out, err, code] = await Promise.all([
      new Response(run.child.stdout).text(),
      new Response(run.child.stderr).text(),
      run.child.exited,
    ]);
    return { out, err, code };
  } finally {
    run.kill();
  }
}
