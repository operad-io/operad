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

describe("a view can read an object row's scope", () => {
  test("scopeOf reads it without adding it to the object a get returns", async () => {
    const { store, views } = setup();
    store.put("task", "operad/T-0001-one", { repo: "operad" }, "seed");
    store.put("task", "T-0002-two", {}, "seed");
    expect(await views.scopeOf("task", "operad/T-0001-one")).toBe("operad");
    const scoped = await views.get("task:operad/T-0001-one");
    expect(scoped).not.toHaveProperty("scope");
    expect(scoped.row.scope).toBeUndefined();
    expect(await views.scopeOf("task", "T-0002-two")).toBeUndefined();
  });
});
