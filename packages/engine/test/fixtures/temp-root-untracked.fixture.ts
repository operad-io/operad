// A test file that makes a root its own cleanup never knows about, as a late
// write or a file that forgets its hook leaves one: only the safety net at the
// end of the process can remove it.

import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tempRoot } from "../../src/testing/index.ts";

test("makes a root its file does not track", async () => {
  const file = process.env["OPERAD_TEMP_ROOT_FILE"];
  if (file === undefined) throw new Error("OPERAD_TEMP_ROOT_FILE is not set");
  writeFileSync(file, await tempRoot("operad-untracked-", { track: false }));
});
