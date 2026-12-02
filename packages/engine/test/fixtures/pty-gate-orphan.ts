/**
 * Starts a terminal start gate and stays its parent without opening the gate.
 * The test kills this process, so the gate is left with no parent to release it.
 */

import { dirname } from "node:path";
import { startGateFor } from "../../src/platform/pty-start-gate.ts";

const gate = startGateFor({
  argv: ["true"],
  cwd: process.cwd(),
  cols: 80,
  rows: 24,
  onData: () => undefined,
  platform: "darwin",
  bunVersion: "1.4.3",
});
if (gate === undefined) throw new Error("the start gate was not made");

const child = Bun.spawn(gate.argv, {
  cwd: "/",
  env: { ...process.env },
  stdin: "ignore",
  stdout: "ignore",
  stderr: "ignore",
});
process.stdout.write(`${JSON.stringify({ pid: child.pid, directory: dirname(gate.release) })}\n`);
// The parent stays alive until the test kills it, with the gate still closed.
setInterval(() => undefined, 60_000);
