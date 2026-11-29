/**
 * Waiting for a file that a `serve` process writes, with a way out when it
 * will not come: a wait that only the test's own limit ends leaves the test's
 * `finally`, which kills serve, unreached.
 */

import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { waitForChange } from "@operad-io/engine/platform";

/** What the wait reads of a child process: both are null while it runs. */
export interface Running {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}

/** Resolves when `path` exists; throws once `serve` has ended or `deadline` is past. */
export async function waitForServeFile(
  path: string,
  serve: Running,
  deadline: number,
  now: () => number = Date.now,
): Promise<void> {
  while (!existsSync(path)) {
    const ended = serve.signalCode ?? serve.exitCode;
    if (ended !== null) throw new Error(`serve ended (${String(ended)}) and wrote no ${path}`);
    if (now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await waitForChange(dirname(path), basename(path), 100);
  }
}
