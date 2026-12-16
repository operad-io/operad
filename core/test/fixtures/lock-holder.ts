/** A child that takes a lock file and holds it until the test acknowledges it. */

import { appendFileSync, writeSync } from "node:fs";
import { lockTestHooks, withLockFile } from "../../src/platform/index.ts";

const [lockPath, result, mode] = process.argv.slice(2);
if (lockPath === undefined || result === undefined) {
  console.error("usage: lock-holder <lock path> <result> [without-proc]");
  process.exit(2);
}
lockTestHooks.withoutProc = mode === "without-proc";

/** The test writes a line on stdin after it has seen our `start` line. */
await withLockFile(lockPath, async () => {
  appendFileSync(result, `start ${process.pid}\n`);
  // The parent reads this pipe line instead of watching the result file, so a
  // write cannot land between its check and its watcher being ready.
  writeSync(1, `start ${process.pid}\n`);
  for await (const _line of console) break;
  appendFileSync(result, `end ${process.pid}\n`);
});
