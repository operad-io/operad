/**
 * Preloaded into a real login child: appends the delay of every timer of a
 * minute or more to the file `OPERAD_TEST_TIMERS` names, then arms it as asked.
 */

import { appendFileSync } from "node:fs";

const file = process.env["OPERAD_TEST_TIMERS"];
const arm = globalThis.setTimeout;

globalThis.setTimeout = Object.assign(
  (...args: Parameters<typeof arm>) => {
    const ms = args[1];
    if (file !== undefined && typeof ms === "number" && ms >= 60_000) appendFileSync(file, `${ms}\n`);
    return arm(...args);
  },
  arm,
);
