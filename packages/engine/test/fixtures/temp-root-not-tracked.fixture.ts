import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tempRoot } from "../../src/testing/index.ts";

test("leaves a root its owner does not track", async () => {
  const root = await tempRoot("operad-untracked-", { track: false });
  const file = process.env["OPERAD_TEMP_ROOT_FILE"];
  if (file === undefined) throw new Error("OPERAD_TEMP_ROOT_FILE is not set");
  writeFileSync(file, root);
});
