import { afterEach, describe, expect, test } from "bun:test";
import {
  createViews,
  definePlugin,
  MemoryPluginStore,
  PluginRegistry,
  type Views,
} from "../../src/index.ts";

const opened: Views[] = [];
afterEach(() => {
  for (const views of opened.splice(0)) views.close();
});

const plugin = definePlugin({
  name: "scoped",
  kind: "domain",
  version: "0.0.1",
  objects: [{ name: "task" }],
  views: {
    task: {
      row: (object) => ({
        id: object.id,
        title: object.id,
        state: "open",
        ...(typeof object.data.repo === "string" ? { scope: object.data.repo } : {}),
      }),
      sections: () => [],
      load: () => ({ markdown: "" }),
    },
  },
});

function setup() {
  const store = new MemoryPluginStore({ root: "unused" });
  const registry = new PluginRegistry([plugin], { store });
  const views = createViews({ registry, store, onLog: () => undefined });
  opened.push(views);
  return { store, views };
}

describe("a get carries the row's scope", () => {
  test("a row's scope is on the object, and absent when the row has none", async () => {
    const { store, views } = setup();
    store.put("task", "operad/T-0001-one", { repo: "operad" }, "seed");
    store.put("task", "T-0002-two", {}, "seed");
    const scoped = await views.get("task:operad/T-0001-one");
    expect(scoped.scope).toBe("operad");
    expect(scoped.row.scope).toBeUndefined();
    expect((await views.get("task:T-0002-two")).scope).toBeUndefined();
  });
});
