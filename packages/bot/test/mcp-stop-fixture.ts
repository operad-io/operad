/**
 * An MCP server that records how it was asked to stop: a SIGTERM writes
 * `term`, the end of its standard input writes `end`. It keeps running until
 * one of them arrives, and ignores the signal so the test can see which came.
 */

import { writeFileSync } from "node:fs";

const marker = process.argv[2] ?? "";
let stopped = false;
const stop = (how: string): void => {
  if (stopped) return;
  stopped = true;
  writeFileSync(marker, how);
  process.exit(0);
};
process.on("SIGTERM", () => stop("term"));
process.stdin.once("end", () => stop("end"));
process.stdin.resume();
setInterval(() => undefined, 1_000);
