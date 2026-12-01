// The pi models file can hold provider keys and URLs, so only the person changes it.

import { expect, test } from "bun:test";
import { createPiHarnessPlugin } from "../src/index.ts";

test("the models file is personOnly", () => {
  expect(createPiHarnessPlugin().settings?.properties?.modelsPath?.personOnly).toBe(true);
});
