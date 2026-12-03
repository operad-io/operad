import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SqlitePluginStore } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

/** Adds a table and a trigger that keep every row written to the stale marks. */
function logStaleMarks(file: string): void {
  const database = new Database(file);
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS stale_marks (object_id TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS log_stale_marks
        AFTER INSERT ON stale_index_objects
      BEGIN
        INSERT INTO stale_marks (object_id) VALUES (NEW.object_id);
      END;
    `);
  } finally {
    database.close();
  }
}

/** The objects a write marked for the next declaring store to refresh, in order. */
function staleMarks(file: string): string[] {
  const database = new Database(file, { readonly: true });
  try {
    return database
      .query<{ object_id: string }, []>("SELECT object_id FROM stale_marks ORDER BY rowid")
      .all()
      .map((row) => row.object_id);
  } finally {
    database.close();
  }
}

/** The columns a store's `objects` table has. */
function objectColumns(file: string): string[] {
  const database = new Database(file, { readonly: true });
  try {
    return database
      .query<{ name: string }, []>("PRAGMA table_info(objects)")
      .all()
      .map((column) => column.name);
  } finally {
    database.close();
  }
}

/** Writes an object row alone, as a process that opened the store before the index did. */
function writeWithoutIndex(
  file: string,
  type: string,
  id: string,
  data: Record<string, unknown>,
  version: number,
): void {
  const database = new Database(file);
  try {
    database
      .query(
        "UPDATE objects SET data = ?, version = ?, cause = ? WHERE type = ? AND id = ?",
      )
      .run(JSON.stringify(data), version, "old:write", type, id);
  } finally {
    database.close();
  }
}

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
    const queries: string[] = [];
    const store = new SqlitePluginStore({
      root: join(root, "plugins"),
      follow: false,
      onQuery: (sql) => queries.push(sql),
    });
    store.put("task", "t-0001", { n: 1 }, "test");
    queries.length = 0;
    store.list("task", { limit: 10 });
    store.close();

    // The plan is made for the statement list() ran, not for a copy of it the
    // test keeps, so a change to that statement cannot leave the test
    // explaining the query it used to run.
    const sql = queries[0];
    if (sql === undefined) throw new Error("list ran no query");
    const database = new Database(file);
    try {
      const plan = database
        .query<{ readonly detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`)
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

  test("a listener that lists during a put sees that put", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    try {
      store.put("task", "t-1", { n: 1 }, "test");
      expect(store.list("task", { limit: 100 }).objects).toHaveLength(1);
      const seen: string[][] = [];
      const stop = store.subscribe(() => {
        seen.push(store.list("task", { limit: 100 }).objects.map((object) => object.id));
      });
      store.put("task", "t-2", { n: 2 }, "test");
      stop();
      expect(seen).toEqual([["t-1", "t-2"]]);
    } finally {
      store.close();
    }
  });

  test("a put that rolls back leaves no cached list behind", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    try {
      store.put("task", "t-1", { n: 1 }, "test");
      expect(store.list("task", { limit: 100 }).objects.map((object) => object.id)).toEqual([
        "t-1",
      ]);
      const stop = store.subscribe(() => {
        // The listener caches the list in the middle of the transaction, then
        // fails it: those rows must not outlive the rollback.
        store.list("task", { limit: 100 });
        throw new Error("the listener failed");
      });
      expect(() => store.put("task", "t-2", { n: 2 }, "test")).toThrow("the listener failed");
      stop();
      expect(store.get("task", "t-2")).toBeUndefined();
      expect(store.list("task", { limit: 100 }).objects.map((object) => object.id)).toEqual([
        "t-1",
      ]);
    } finally {
      store.close();
    }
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

describe("listing through an index", () => {
  test("a filter reads only the objects that match, however many others exist", async () => {
    const root = await tempRoot();
    const queries: string[] = [];
    const store = new SqlitePluginStore({
      root: join(root, "plugins"),
      follow: false,
      onQuery: (sql) => queries.push(sql),
    });
    try {
      store.declare("task", ["open", "phase"]);
      for (let index = 0; index < 2_000; index += 1) {
        store.put(
          "task",
          `done-${String(index).padStart(4, "0")}`,
          { open: false, phase: "merged", title: `Done ${index}` },
          "seed",
        );
      }
      for (let index = 0; index < 5; index += 1) {
        store.put(
          "task",
          `open-${String(index)}`,
          { open: true, phase: "ready", title: `Open ${index}` },
          "seed",
        );
      }

      queries.length = 0;
      const first = store.list("task", { where: { open: true }, limit: 100 });
      expect(first.objects.map((object) => object.id)).toEqual([
        "open-0", "open-1", "open-2", "open-3", "open-4",
      ]);
      expect(
        queries.filter((sql) => sql.startsWith("SELECT type, id, data")).length,
      ).toBeLessThanOrEqual(5);
      expect(
        queries.filter((sql) => sql.includes("JOIN objects o")),
      ).toHaveLength(1);

      queries.length = 0;
      const second = store.list("task", { where: { open: true }, limit: 100 });
      expect(second.objects).toHaveLength(5);
      expect(second.objects.every((object, index) => object === first.objects[index])).toBe(true);
      expect(queries).toEqual([]);

      store.put(
        "task",
        "open-2",
        { open: true, phase: "ready", title: "Changed" },
        "edit",
      );
      queries.length = 0;
      const third = store.list("task", { where: { open: true }, limit: 100 });
      expect(third.objects).toHaveLength(5);
      expect(
        queries.filter((sql) => sql.startsWith("SELECT type, id, data")).length,
      ).toBeLessThanOrEqual(1);
      expect(third.objects.find((object) => object.id === "open-2")?.data.title).toBe("Changed");
    } finally {
      store.close();
    }
  });

  test("a declared value computed from other fields is indexed and moves with the object", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "plugins"), follow: false });
    try {
      store.declare("task", ["finished"], undefined, {
        finished: (data) => data.phase === "merged" || data.phase === "cancelled",
      });
      store.put("task", "a", { phase: "merged" }, "seed");
      store.put("task", "b", { phase: "ready" }, "seed");
      expect(store.list("task", { where: { finished: true } }).objects.map((object) => object.id)).toEqual(["a"]);
      expect(store.list("task", { where: { finished: false } }).objects.map((object) => object.id)).toEqual(["b"]);

      store.put("task", "b", { phase: "cancelled" }, "cancel");
      expect(store.list("task", { where: { finished: false } }).objects).toEqual([]);
      expect(store.list("task", { where: { finished: true } }).objects.map((object) => object.id)).toEqual(["a", "b"]);
    } finally {
      store.close();
    }
  });

  test("a store without a declaration keeps the built marker and only refreshes what it changed", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const values = {
      finished: (data: Record<string, unknown>) => data.phase === "merged" || data.phase === "cancelled",
    };
    const first = new SqlitePluginStore({ root: directory, follow: false });
    first.declare("task", ["finished", "phase"], undefined, values);
    first.put("task", "a", { phase: "ready", title: "One" }, "seed");
    first.put("task", "b", { phase: "merged", title: "Two" }, "seed");
    first.close();

    // A step worker opens the store without the plugin declaration.
    const bare = new SqlitePluginStore({ root: directory, follow: false });
    try {
      bare.put("task", "a", { phase: "merged", title: "Changed" }, "step");
      expect(
        bare.list("task", { where: { finished: false } }).objects.map((object) => object.id),
      ).toEqual(["a"]);
    } finally {
      bare.close();
    }

    // The marker is not dropped: it names the objects the next declaration
    // refreshes instead of the whole type's index.
    const database = new Database(join(directory, "plugins.sqlite"), { readonly: true });
    try {
      expect(
        database
          .query<{ fields: string }, [string]>("SELECT fields FROM indexed_types WHERE type = ?")
          .get("task")?.fields,
      ).toBe(`stale:${JSON.stringify(["finished", "phase"])}`);
    } finally {
      database.close();
    }

    const declared = new SqlitePluginStore({ root: directory, follow: false });
    try {
      declared.declare("task", ["finished", "phase"], undefined, values);
      expect(
        declared.list("task", { where: { finished: false } }).objects.map((object) => object.id),
      ).toEqual([]);
      expect(
        declared.list("task", { where: { finished: true } }).objects.map((object) => object.id),
      ).toEqual(["a", "b"]);
    } finally {
      declared.close();
    }

    const after = new Database(join(directory, "plugins.sqlite"), { readonly: true });
    try {
      expect(
        after
          .query<{ fields: string }, [string]>("SELECT fields FROM indexed_types WHERE type = ?")
          .get("task")?.fields,
      ).toBe(JSON.stringify(["finished", "phase"]));
    } finally {
      after.close();
    }
  });

  test("a store opened without its object index builds it from the objects once", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const file = join(directory, "plugins.sqlite");
    const first = new SqlitePluginStore({ root: directory, follow: false });
    first.declare("task", ["state"]);
    first.put("task", "a", { state: "open" }, "seed");
    first.put("task", "b", { state: "done" }, "seed");
    first.close();

    const old = new Database(file);
    try {
      old.exec("DROP TABLE object_index");
    } finally {
      old.close();
    }

    const reopened = new SqlitePluginStore({ root: directory, follow: false });
    try {
      expect(reopened.list("task", { where: { state: "open" } }).objects.map((object) => object.id)).toEqual(["a"]);
      expect(reopened.list("task", { where: { state: "done" } }).objects.map((object) => object.id)).toEqual(["b"]);
    } finally {
      reopened.close();
    }
  });

  test("a declared put writes no stale mark for the store to take back", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const file = join(directory, "plugins.sqlite");
    const store = new SqlitePluginStore({ root: directory, follow: false });
    try {
      store.declare("task", ["phase"]);
      logStaleMarks(file);

      store.put("task", "a", { phase: "proposed" }, "seed");
      store.put("task", "a", { phase: "cancelled" }, "cancel");
      expect(staleMarks(file)).toEqual([]);

      // The row a write from a store older than the index leaves behind is
      // still marked, so the next declaring store refreshes it.
      writeWithoutIndex(file, "task", "a", { phase: "proposed" }, 9);
      expect(staleMarks(file)).toEqual(["a"]);
    } finally {
      store.close();
    }
  });

  test("a store kept without the indexed version column gains it and the new triggers", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const file = join(directory, "plugins.sqlite");
    const first = new SqlitePluginStore({ root: directory, follow: false });
    first.declare("task", ["phase"]);
    first.put("task", "a", { phase: "proposed" }, "seed");
    first.close();

    // The shape a build before the indexed version column wrote: it marks every
    // write of a declared type, because its rows cannot say the index moved.
    const old = new Database(file);
    try {
      old.exec("DROP TRIGGER IF EXISTS objects_index_stale_insert");
      old.exec("DROP TRIGGER IF EXISTS objects_index_stale_update");
      old.exec(`
        CREATE TRIGGER objects_index_stale_insert
          AFTER INSERT ON objects
          WHEN EXISTS (SELECT 1 FROM declared_index WHERE type = NEW.type)
        BEGIN
          INSERT INTO stale_index_objects (object_type, object_id)
            VALUES (NEW.type, NEW.id)
            ON CONFLICT (object_type, object_id) DO NOTHING;
        END;
        CREATE TRIGGER objects_index_stale_update
          AFTER UPDATE ON objects
          WHEN EXISTS (SELECT 1 FROM declared_index WHERE type = NEW.type)
        BEGIN
          INSERT INTO stale_index_objects (object_type, object_id)
            VALUES (NEW.type, NEW.id)
            ON CONFLICT (object_type, object_id) DO NOTHING;
        END;
      `);
      old.exec("ALTER TABLE objects DROP COLUMN indexed_version");
    } finally {
      old.close();
    }
    logStaleMarks(file);

    const reopened = new SqlitePluginStore({ root: directory, follow: false });
    try {
      reopened.declare("task", ["phase"]);
      reopened.put("task", "a", { phase: "cancelled" }, "cancel");
      expect(
        reopened.list("task", { where: { phase: "cancelled" } }).objects.map((object) => object.id),
      ).toEqual(["a"]);
    } finally {
      reopened.close();
    }

    expect(objectColumns(file)).toContain("indexed_version");
    // The triggers name the column now, so a put that indexed its object is
    // left alone; a row written without its index rows is still marked.
    expect(staleMarks(file)).toEqual([]);
    writeWithoutIndex(file, "task", "a", { phase: "proposed" }, 9);
    expect(staleMarks(file)).toEqual(["a"]);
  });

  test("a write that skips the index marks its object for the next list", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const store = new SqlitePluginStore({ root: directory, follow: false });
    try {
      store.declare("task", ["phase"]);
      store.put("task", "a", { phase: "proposed" }, "seed");
      expect(
        store.list("task", { where: { phase: "proposed" } }).objects.map((object) => object.id),
      ).toEqual(["a"]);

      // A process that opened the store before the index writes the object row
      // alone, as one holding the old build did.
      const old = new Database(join(directory, "plugins.sqlite"));
      try {
        old
          .query(
            "UPDATE objects SET data = ?, version = version + 1, cause = ? WHERE type = ? AND id = ?",
          )
          .run(JSON.stringify({ phase: "cancelled" }), "old:write", "task", "a");
      } finally {
        old.close();
      }

      expect(store.list("task", { where: { phase: "proposed" } }).objects).toEqual([]);
      expect(
        store.list("task", { where: { phase: "cancelled" } }).objects.map((object) => object.id),
      ).toEqual(["a"]);
    } finally {
      store.close();
    }
  });

  test("an index an older build left stale is rebuilt when this build opens the store", async () => {
    const root = await tempRoot();
    const directory = join(root, "plugins");
    const file = join(directory, "plugins.sqlite");
    const first = new SqlitePluginStore({ root: directory, follow: false });
    first.declare("task", ["phase"]);
    first.put("task", "a", { phase: "proposed" }, "seed");
    first.close();

    const old = new Database(file);
    try {
      old.exec("DROP TRIGGER IF EXISTS objects_index_stale_insert");
      old.exec("DROP TRIGGER IF EXISTS objects_index_stale_update");
      old
        .query(
          "UPDATE objects SET data = ?, version = version + 1, cause = ? WHERE type = ? AND id = ?",
        )
        .run(JSON.stringify({ phase: "cancelled" }), "old:write", "task", "a");
    } finally {
      old.close();
    }

    const reopened = new SqlitePluginStore({ root: directory, follow: false });
    try {
      reopened.declare("task", ["phase"]);
      expect(reopened.list("task", { where: { phase: "proposed" } }).objects).toEqual([]);
      expect(
        reopened.list("task", { where: { phase: "cancelled" } }).objects.map((object) => object.id),
      ).toEqual(["a"]);
    } finally {
      reopened.close();
    }
  });
});
