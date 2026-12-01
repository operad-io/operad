// The dev settings that say what is reached are the person's alone.

import { expect, test } from "bun:test";
import { createDevPlugin } from "../src/index.ts";

test("the test host is personOnly", () => {
  expect(createDevPlugin().settings?.properties?.testHost?.personOnly).toBe(true);
});
