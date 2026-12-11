import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  createViews,
  definePlugin,
  MemoryPluginStore,
  openLog,
  PluginRegistry,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const plugin = definePlugin({
  name: "sections",
  kind: "domain",
  version: "0.0.1",
  objects: [{ name: "thing" }],
  views: {
    thing: {
      row: (object) => ({ id: object.id, title: object.id, state: "open" }),
      sections: () => [
        { id: "main", title: "Main" },
        { id: "other", title: "Other" },
      ],
      sectionAlias: (_object, section) =>
        section === "old" || section === "gone"
          ? { section: "main", ...(section === "old" ? { cursor: "old cursor" } : {}) }
          : undefined,
      load: (_ctx, _object, section, options) => ({
        markdown: `${section}:${options.cursor ?? ""}${options.after === undefined ? "" : `:after ${options.after}`}`,
        mark: "made",
      }),
    },
  },
});

const duplicate = definePlugin({
  name: "duplicate-sections",
  kind: "domain",
  version: "0.0.1",
  objects: [{ name: "thing" }],
  views: {
    thing: {
      row: (object) => ({ id: object.id, title: object.id, state: "open" }),
      sections: () => [
        { id: "main", title: "Main" },
        { id: "MAIN", title: "Upper" },
      ],
      load: (_ctx, _object, section) => ({ markdown: `read ${section}` }),
    },
  },
});

describe("the name of a section", () => {
  test("is matched without regard to case, and the plugin sees its own id", async () => {
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    store.put("thing", "one", {}, "seed");
    const registry = new PluginRegistry([plugin], { store, storeRoot: store.root });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const views = createViews({ registry, store, log });
    try {
      expect((await views.section("thing:one", "MAIN")).markdown).toBe("main:");
      expect((await views.section("thing:one", "Main")).markdown).toBe("main:");
      expect((await views.section("thing:one", "HISTORY")).markdown).toContain(
        "No history yet",
      );
      await expect(views.section("thing:one", "NOPE")).rejects.toThrow(
        'has no section "NOPE"',
      );
    } finally {
      views.close();
      await log.close();
    }
  });

  test("an exact id wins when two sections differ only in case", async () => {
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    store.put("thing", "one", {}, "seed");
    const registry = new PluginRegistry([duplicate], { store, storeRoot: store.root });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const views = createViews({ registry, store, log });
    try {
      expect((await views.section("thing:one", "main")).markdown).toBe("read main");
      expect((await views.section("thing:one", "MAIN")).markdown).toBe("read MAIN");
      expect((await views.section("thing:one", "Main")).markdown).toBe("read main");
    } finally {
      views.close();
      await log.close();
    }
  });

  test("an old id reads the section its type names, at the cursor it gives", async () => {
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    store.put("thing", "one", {}, "seed");
    const registry = new PluginRegistry([plugin], { store, storeRoot: store.root });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const views = createViews({ registry, store, log });
    try {
      expect((await views.section("thing:one", "old")).markdown).toBe("main:old cursor");
      expect((await views.section("thing:one", "gone")).markdown).toBe("main:");
    } finally {
      views.close();
      await log.close();
    }
  });

  test("an alias drops an after mark made for the old section", async () => {
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    store.put("thing", "one", {}, "seed");
    const registry = new PluginRegistry([plugin], { store, storeRoot: store.root });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const views = createViews({ registry, store, log });
    try {
      const other = await views.section("thing:one", "other");
      if (other.mark === undefined) throw new Error("other section has no mark");
      // A mark made for "other" is not valid for "main"; reading "old" drops it instead of refusing.
      expect((await views.section("thing:one", "old", undefined, { after: other.mark })).markdown).toBe(
        "main:old cursor",
      );
    } finally {
      views.close();
      await log.close();
    }
  });
});
