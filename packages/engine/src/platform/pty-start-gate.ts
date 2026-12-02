/**
 * The shell a terminal's start gate runs, and the temporary release file that
 * opens it. Kept out of the platform module: only the terminal that starts it
 * and its test use it.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PtyOptions } from "./pty.ts";

/**
 * Bun before 1.4.4 on macOS can block in a synchronous `wait4` inside
 * `Bun.spawn` when an inline terminal's child writes and exits before the spawn
 * returns: the child cannot finish exiting until its terminal output is
 * drained, and the loop that drains it is the one blocked in `wait4`
 * (oven-sh/bun#45300). The gate starts the program only after the parent has the
 * child and its exit watch; it then `exec`s the program, so its pid, session and
 * terminal stay the same. A program that is not found is left to Bun, so spawn
 * still reports it. A gate whose parent is gone, or that waits too long, removes
 * its own temporary directory instead of polling for ever.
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
