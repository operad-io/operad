import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqlitePluginStore } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

describe("listing objects of a large type", () => {
  test("an object that did not change is not read or parsed again", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    for (let index = 0; index < 500; index += 1) {
      store.put("task", `t-${String(index).padStart(4, "0")}`, { n: index }, "test");
    }

    const first = store.list("task", { limit: 1000 });
    const second = store.list("task", { limit: 1000 });
    expect(second.objects).toHaveLength(500);
    // The same remembered copies come back: nothing was read from the data.
    expect(second.objects.every((object, i) => object === first.objects[i])).toBe(true);

    store.put("task", "t-0007", { n: -7 }, "test");
    const third = store.list("task", { limit: 1000 });
    const changed = third.objects.filter((object, i) => object !== first.objects[i]);
    expect(changed.map((object) => object.id)).toEqual(["t-0007"]);
    expect(changed[0]?.data).toEqual({ n: -7 });
  });

  test("a page stops at its limit instead of reading the rest of the type", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    for (let index = 0; index < 50; index += 1) {
      store.put("task", `t-${String(index).padStart(3, "0")}`, { n: index }, "test");
    }
    const page = store.list("task", { limit: 5 });
    expect(page.objects.map((object) => object.id)).toEqual([
      "t-000", "t-001", "t-002", "t-003", "t-004",
    ]);
    const next = store.list("task", { limit: 5, ...(page.next === undefined ? {} : { cursor: page.next }) });
    expect(next.objects[0]?.id).toBe("t-005");
  });
});

describe("object metadata", () => {
  test("the list query is planned from the covering index", async () => {
    const root = await tempRoot();
    const file = join(root, "plugins", "plugins.sqlite");
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    store.put("task", "t-0001", { n: 1 }, "test");
    store.close();

    const database = new Database(file);
    try {
      const plan = database
        .query<{ readonly detail: string }, []>(
          "EXPLAIN QUERY PLAN SELECT type, id, version, cause, at FROM objects WHERE type = ? ORDER BY id",
        )
        .all()
        .map((row) => row.detail)
        .join("\n");
      expect(plan).toContain("COVERING INDEX objects_meta");
    } finally {
      database.close();
    }
  });

  test("a store without the metadata index gains it on open", async () => {
    const root = await tempRoot();
    const file = join(root, "plugins", "plugins.sqlite");
    new SqlitePluginStore({ root: join(root, "plugins"), follow: false }).close();
    const old = new Database(file);
    try {
      old.exec("DROP INDEX objects_meta");
    } finally {
      old.close();
    }
    new SqlitePluginStore({ root: join(root, "plugins"), follow: false }).close();

    const database = new Database(file);
    try {
      expect(
        database
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'objects_meta'",
          )
          .get(),
      ).not.toBeNull();
    } finally {
      database.close();
    }
  });

  test("an idle list does not scan the object table again", async () => {
    const root = await tempRoot();
    const queries: string[] = [];
    const store = new SqlitePluginStore({
      root: join(root, "plugins"),
      follow: false,
      onQuery: (sql) => queries.push(sql),
    });
    for (let index = 0; index < 5; index += 1) {
      store.put("task", `t-${String(index)}`, { n: index }, "test");
    }
    expect(store.list("task", { limit: 1000 }).objects).toHaveLength(5);

    queries.length = 0;
    expect(store.list("task", { limit: 1000 }).objects).toHaveLength(5);
    expect(queries).toEqual([]);
  });

  test("a write through this store invalidates that type's list cache", async () => {
    const root = await tempRoot();
    const queries: string[] = [];
    const store = new SqlitePluginStore({
      root: join(root, "plugins"),
      follow: false,
      onQuery: (sql) => queries.push(sql),
    });
    store.put("task", "t-1", { n: 1 }, "test");
    expect(store.list("task", { limit: 100 }).objects).toHaveLength(1);

    store.put("task", "t-2", { n: 2 }, "test");
    queries.length = 0;
    expect(store.list("task", { limit: 100 }).objects.map((object) => object.id)).toEqual([
      "t-1",
      "t-2",
    ]);
    expect(
      queries.filter((sql) => sql.includes("SELECT type, id, version, cause, at FROM objects")),
    ).toHaveLength(1);
    expect(queries.filter((sql) => sql.includes("WHERE type = ? AND id = ?"))).toHaveLength(1);
  });

  test("another connection's commit invalidates the list cache", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const reader = new SqlitePluginStore({ root: directory, follow: false });
    const writer = new SqlitePluginStore({ root: directory, follow: false });
    try {
      writer.put("task", "t-1", { n: 1 }, "test");
      expect(reader.list("task", { limit: 100 }).objects.map((object) => object.id)).toEqual([
        "t-1",
      ]);
      writer.put("task", "t-2", { n: 2 }, "test");
      expect(reader.list("task", { limit: 100 }).objects.map((object) => object.id)).toEqual([
        "t-1",
        "t-2",
      ]);
    } finally {
      reader.close();
      writer.close();
    }
  });
});
