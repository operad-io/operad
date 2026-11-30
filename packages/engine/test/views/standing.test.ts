import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MemoryPluginStore,
  PluginError,
  PluginRegistry,
  Runner,
  defineFlow,
  definePlugin,
  listPending,
  openLog,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

let problem: string | undefined = "disk is full";

const noticing = definePlugin({
  name: "noticing",
  kind: "domain",
  version: "0.0.1",
  standing: (ctx) =>
    problem === undefined
      ? []
      : [{ id: "disk", prompt: `${problem} (${ctx.loaded.join(",")})` }],
});

const broken = definePlugin({
  name: "broken",
  kind: "domain",
  version: "0.0.1",
  standing: () => {
    throw new Error("cannot look");
  },
});

describe("standing pending items", () => {
  test("a plugin's items join the pending view, wait on no run and go when the plugin stops reporting them", async () => {
    const root = await tempRoot();
    const logs: string[] = [];
    const registry = new PluginRegistry([noticing, broken], {
      store: new MemoryPluginStore({ root: join(root, "plugins") }),
      onLog: (message) => logs.push(message),
    });
    const log = openLog({ path: join(root, "store", "log.sqlite") });

    const items = await listPending(log, registry);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      runId: "noticing:disk",
      flow: "noticing",
      kind: "standing",
      prompt: "disk is full (noticing,broken)",
      choices: [],
      actions: [],
    });
    // The plugin that cannot look is logged and hides nothing else.
    expect(logs.some((line) => line.includes('"broken": standing failed: cannot look'))).toBe(true);

    problem = undefined;
    expect(await listPending(log, registry)).toEqual([]);
    problem = "disk is full";
  });

  test("an item that names its actions offers those of them that hold, and the object keeps all", async () => {
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    const action = (name: string, holds: boolean) => ({ name, on: "note", when: () => holds, run: () => name });
    const noting = definePlugin({
      name: "noting",
      kind: "domain",
      version: "0.0.1",
      objects: [{ name: "note" }],
      actions: [action("open", true), action("close", true), action("hidden", false)],
      standing: () => [
        { id: "all", prompt: "all", object: { type: "note", id: "a" } },
        { id: "some", prompt: "some", object: { type: "note", id: "a" }, actions: ["noting:open", "noting:hidden"] },
      ],
    });
    const registry = new PluginRegistry([noting], { store, onLog: () => undefined });
    await store.put("note", "a", {}, "made");

    const items = await registry.standing();
    expect(items.map((item) => [item.id, item.actions.map((offered) => offered.action).sort()])).toEqual([
      ["all", ["close", "open"]],
      ["some", ["open"]],
    ]);
  });

  test("a standing hook that is not a function is refused", () => {
    expect(
      () =>
        new PluginRegistry(
          [{ ...noticing, standing: "nope" } as unknown as typeof noticing],
          { store: new MemoryPluginStore({ root: "/tmp/x" }) },
        ),
    ).toThrow(PluginError);
  });
});

describe("what a waiting run's item covers", () => {
  const naming = (name: string, ids: readonly string[]) =>
    definePlugin({
      name,
      kind: "domain",
      version: "0.0.1",
      waitCovers: (_ctx, wait) => (wait.flow === "asking" ? ids.map((id) => ({ type: "chat", id })) : []),
    });

  test("is what every plugin names, once each; a hook that throws is logged and names none", async () => {
    const root = await tempRoot();
    const logs: string[] = [];
    const failing = definePlugin({
      name: "failing",
      kind: "domain",
      version: "0.0.1",
      waitCovers: () => {
        throw new Error("cannot look");
      },
    });
    const registry = new PluginRegistry([naming("first", ["a", "b"]), failing, naming("second", ["b", "c"])], {
      store: new MemoryPluginStore({ root: join(root, "plugins") }),
      onLog: (message) => logs.push(message),
    });

    const object = { type: "bot", id: "default" };
    expect(await registry.waitCovers({ flow: "asking", object })).toEqual(["chat:a", "chat:b", "chat:c"]);
    expect(await registry.waitCovers({ flow: "other", object })).toEqual([]);
    expect(logs.some((line) => line.includes('"failing": waitCovers failed: cannot look'))).toBe(true);
  });

  test("is carried on the item of a flow's wait for a person", async () => {
    const root = await tempRoot();
    const asking = defineFlow({
      name: "asking",
      entry: "gate",
      steps: [
        {
          id: "gate",
          kind: "wait_person",
          params: { prompt: "Go on?", choices: ["yes"] },
          replay: "safe",
          next: { yes: "done", interrupted: "done" },
        },
        { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
      ],
    });
    const registry = new PluginRegistry([{ ...naming("first", ["a"]), flows: [asking] }], {
      store: new MemoryPluginStore({ root: join(root, "plugins") }),
      onLog: () => undefined,
    });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const info = await log.startRun("asking", "bot:default");
    const ran = await new Runner({ log, flow: asking, runId: info.runId, registry, params: null }).run();
    expect(ran).toBe("waiting");

    const items = await listPending(log, registry);
    expect(items.map((item) => [item.prompt, item.covers])).toEqual([["Go on?", ["chat:a"]]]);
    await log.close();
  });

  test("a hook that is not a function is refused", () => {
    expect(
      () =>
        new PluginRegistry([{ ...naming("bad", []), waitCovers: "nope" } as unknown as ReturnType<typeof naming>], {
          store: new MemoryPluginStore({ root: "/tmp/x" }),
        }),
    ).toThrow(PluginError);
  });
});
