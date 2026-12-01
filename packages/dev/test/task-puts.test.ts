/**
 * The task type declares its content facts, so every write of a task records
 * them, whichever code writes it (ADR 0005 D3, D4).
 */

import { expect, test } from "bun:test";
import { taskContentFacts } from "../src/content-facts.ts";
import { createDevPlugin } from "../src/index.ts";

test("the task type declares taskContentFacts", () => {
  const plugin = createDevPlugin();
  expect(plugin.objects?.find((object) => object.name === "task")?.facts).toBe(taskContentFacts);
});
