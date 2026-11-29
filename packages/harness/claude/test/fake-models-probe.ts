/**
 * A stand-in for `models-probe.ts`. Its first argument is a folder; the probe's
 * own arguments follow. It appends them to `asked` there, waits for `release`
 * when `hold` is there, then keeps the rows of `answer`, or fails without them.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [dir = "", ...args] = process.argv.slice(2);
const [, timeout, , at, , out = "", command] = args;

appendFileSync(join(dir, "asked"), `${["--timeout-ms", timeout, command].filter(Boolean).join(" ")}\n`);
while (existsSync(join(dir, "hold")) && !existsSync(join(dir, "release"))) await Bun.sleep(5);

let rows: unknown;
try {
  rows = JSON.parse(readFileSync(join(dir, "answer"), "utf8"));
} catch {
  process.exit(1);
}
if (!Array.isArray(rows) || rows.length === 0) process.exit(1);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ at: Number(at), command: command ?? null, rows }));
