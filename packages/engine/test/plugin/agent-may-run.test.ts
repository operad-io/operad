// A command says whether an agent may run it; the kernel checks the shape of
// what it says.

import { expect, test } from "bun:test";
import { MemoryPluginStore, PluginRegistry } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";
import { afterAll } from "bun:test";

afterAll(cleanupTempRoots);

async function load(agentMayRun: unknown): Promise<PluginRegistry> {
  const root = await tempRoot();
  const plugin = {
    operadPlugin: 1,
    name: "opening",
    kind: "domain",
    version: "1.0.0",
    commands: [{ name: "look", args: "", agentMayRun, run: () => "seen" }],
  };
  return new PluginRegistry([plugin], { home: root, storeRoot: root, store: new MemoryPluginStore({ root }) });
}

test("a command's agentMayRun is a boolean or a function, and nothing else loads", async () => {
  for (const declared of [true, false, () => true, undefined]) await load(declared);
  await expect(load("yes")).rejects.toThrow("agentMayRun: must be a boolean or a function");
});
