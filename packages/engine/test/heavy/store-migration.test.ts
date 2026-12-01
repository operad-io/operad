/**
 * An older plugin store is migrated once to schema version 3 (ADR 0005 D5):
 * copied aside, then each object type's history rewritten when a plugin
 * declares the type, with the facts the type writes with each change.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  foldObjectFacts,
  OBJECT_CHANGE_FACT,
  OMIT_LIMIT_BYTES,
  PLUGIN_STORE_SCHEMA_VERSION,
  SqlitePluginStore,
  type ObjectData,
  type ObjectFactsFunction,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const LARGE = "x".repeat(OMIT_LIMIT_BYTES + 1);

/** Three versions of one task, as a version 2 store recorded them: each changed field whole. */
const VERSIONS: readonly ObjectData[] = [
  { phase: "running", brief: LARGE, attempt: { number: 1, run: "r1" } },
  { phase: "running", brief: LARGE, attempt: { number: 1, run: "r1", finalMessage: LARGE, cost: 1 } },
  { phase: "waiting", brief: `${LARGE}!`, attempt: { number: 1, run: "r1", finalMessage: LARGE, cost: 2 } },
];

/** Writes a version 2 store at `root` holding VERSIONS of task t1 and one note. */
async function versionTwoStore(): Promise<{ root: string; file: string }> {
  const root = join(await tempRoot(), "store");
  const file = join(root, "plugins.sqlite");
  // The current store makes the tables; the rows and version are then set by hand.
  new SqlitePluginStore({ root, follow: false }).close();
  const database = new Database(file);
  try {
    database.exec("DROP TABLE waiting_types");
    const insert = database.query(
      "INSERT INTO facts (type, object_type, object_id, cause, at, data) VALUES (?, ?, ?, ?, ?, ?)",
    );
    let previous: ObjectData = {};
    VERSIONS.forEach((data, index) => {
      const changed: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(data)) {
        if (JSON.stringify(previous[name]) !== JSON.stringify(value)) changed[name] = value;
      }
      insert.run(OBJECT_CHANGE_FACT, "task", "t1", `dev:step${index}`, 10 + index, JSON.stringify({ changed, removed: [] }));
      previous = data;
    });
    insert.run("dev.note", "task", "t1", "dev:note", 20, JSON.stringify({ text: "kept" }));
    insert.run(OBJECT_CHANGE_FACT, "note", "n1", "seed", 30, JSON.stringify({ changed: { text: "a" }, removed: [] }));
    database
      .query("INSERT INTO objects (type, id, data, version, cause, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("task", "t1", JSON.stringify(VERSIONS.at(-1)), 3, "dev:step2", 12);
    database
      .query("INSERT INTO objects (type, id, data, version, cause, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("note", "n1", JSON.stringify({ text: "a" }), 1, "seed", 30);
    database.run("UPDATE schema_version SET version = 2 WHERE id = 1");
  } finally {
    database.close();
  }
  return { root, file };
}

function versionOf(file: string): number | undefined {
  const database = new Database(file, { readonly: true });
  try {
    return database.query<{ version: number }, []>("SELECT version FROM schema_version WHERE id = 1").get()?.version;
  } finally {
    database.close();
  }
}

/** Records each answer the way a plugin's facts function would. */
const answers: ObjectFactsFunction = (previous, data) => {
  const before = previous?.attempt;
  const after = data.attempt;
  const message = (value: unknown): unknown =>
    typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>).finalMessage : undefined;
  const answer = message(after);
  if (typeof answer !== "string" || answer === message(before)) return [];
  return [{ type: "object.test.answer", data: { answer } }];
};

describe("migrating a version 2 store", () => {
  test("opening copies the store aside, says where, and waits for the type to be declared", async () => {
    const { root, file } = await versionTwoStore();
    const log: string[] = [];
    const store = new SqlitePluginStore({ root, follow: false, onLog: (line) => log.push(line) });
    try {
      expect(versionOf(file)).toBe(PLUGIN_STORE_SCHEMA_VERSION);
      expect(PLUGIN_STORE_SCHEMA_VERSION).toBe(3);
      expect(existsSync(`${file}.v2-backup`)).toBe(true);
      expect(versionOf(`${file}.v2-backup`)).toBe(2);
      expect(log).toEqual([`plugin store: copied ${file} to ${file}.v2-backup before migrating to schema version 3`]);
      // Until the type is declared its history and its new changes keep whole fields.
      const before = store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts;
      expect(before[1]?.data).toEqual({ changed: { attempt: VERSIONS[1]?.attempt }, removed: [] });
      const attempt = { number: 1, run: "r1", finalMessage: LARGE, cost: 3 };
      store.put("task", "t1", { ...VERSIONS[2], attempt }, "dev:merge");
      const whole = store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts.at(-1);
      expect(whole?.data).toEqual({ changed: { attempt }, removed: [] });
    } finally {
      store.close();
    }
  });

  test("declaring the type rewrites its changes small and writes its facts, each at its change", async () => {
    const { root } = await versionTwoStore();
    const log: string[] = [];
    const store = new SqlitePluginStore({ root, follow: false, onLog: (line) => log.push(line) });
    try {
      store.declare("task", ["repository"], answers);
      const facts = store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts;
      const changes = facts.filter((fact) => fact.type === OBJECT_CHANGE_FACT);
      expect(changes.map((fact) => fact.data)).toEqual([
        { changed: { phase: "running", attempt: { number: 1, run: "r1" } }, removed: [], omitted: ["brief"] },
        { changed: {}, removed: [], inner: { attempt: { changed: { cost: 1 }, removed: [] } }, omitted: [["attempt", "finalMessage"]] },
        { changed: { phase: "waiting" }, removed: [], inner: { attempt: { changed: { cost: 2 }, removed: [] } }, omitted: ["brief"] },
      ]);
      // Sequence, cause and time stay; the plugin's appended fact stays.
      expect(changes.map((fact) => [fact.cause, fact.at])).toEqual([["dev:step0", 10], ["dev:step1", 11], ["dev:step2", 12]]);
      expect(facts.find((fact) => fact.type === "dev.note")?.data).toEqual({ text: "kept" });
      const answer = facts.filter((fact) => fact.type === "object.test.answer");
      expect(answer.map((fact) => [fact.data, fact.cause, fact.at])).toEqual([
        [{ answer: LARGE, change: changes[1]?.sequence }, "dev:step1", 11],
      ]);
      // The folded changes end at the object table's value, but for what was recorded by name.
      const last = [...foldObjectFacts(facts)].at(-1)?.data;
      expect(Object.keys(last ?? {}).sort()).toEqual(Object.keys(store.get("task", "t1")?.data ?? {}).sort());
      expect(log.at(-1)).toMatch(/^plugin store: migrated 1 task object\(s\) to schema version 3 in \d+ ms$/);
      // A new put now writes small changes and the type's facts.
      store.put("task", "t1", { ...VERSIONS[2], attempt: { number: 2, run: "r2", finalMessage: "two" } }, "dev:work");
      const tail = store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts.slice(-2);
      expect(tail.map((fact) => fact.type)).toEqual([OBJECT_CHANGE_FACT, "object.test.answer"]);
      expect(tail[1]?.data).toEqual({ answer: "two", change: tail[0]?.sequence });
    } finally {
      store.close();
    }
  });

  test("a type is migrated once; reopening and declaring again changes nothing", async () => {
    const { root, file } = await versionTwoStore();
    const first = new SqlitePluginStore({ root, follow: false, onLog: () => {} });
    first.declare("task", [], answers);
    const migrated = first.facts({ type: "task", id: "t1" }, { limit: 100 }).facts;
    first.close();
    const log: string[] = [];
    const again = new SqlitePluginStore({ root, follow: false, onLog: (line) => log.push(line) });
    try {
      again.declare("task", [], answers);
      expect(again.facts({ type: "task", id: "t1" }, { limit: 100 }).facts).toEqual(migrated);
      expect(log).toEqual([]);
      expect(versionOf(`${file}.v2-backup`)).toBe(2);
    } finally {
      again.close();
    }
  });

  test("a type declared by another process is migrated there, and this one writes small changes after", async () => {
    const { root } = await versionTwoStore();
    const mine = new SqlitePluginStore({ root, follow: false, onLog: () => {} });
    const other = new SqlitePluginStore({ root, follow: false, onLog: () => {} });
    try {
      other.declare("task", [], answers);
      mine.put("task", "t1", { ...VERSIONS[2], attempt: { number: 1, run: "r1", finalMessage: LARGE, cost: 5 } }, "dev:x");
      const last = mine.facts({ type: "task", id: "t1" }, { limit: 100 }).facts.at(-1);
      expect(last?.data).toEqual({ changed: {}, removed: [], inner: { attempt: { changed: { cost: 5 }, removed: [] } } });
    } finally {
      mine.close();
      other.close();
    }
  });

  test("a facts function that throws leaves the type as it was, to migrate on a later declare", async () => {
    const { root } = await versionTwoStore();
    const store = new SqlitePluginStore({ root, follow: false, onLog: () => {} });
    try {
      const before = store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts;
      expect(() =>
        store.declare("task", [], () => {
          throw new Error("no facts");
        }),
      ).toThrow("no facts");
      expect(store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts).toEqual(before);
      store.declare("task", [], answers);
      expect(store.facts({ type: "task", id: "t1" }, { limit: 100 }).facts).not.toEqual(before);
    } finally {
      store.close();
    }
  });

  test("a failure while migrating the store leaves version 2 as it was", async () => {
    const { root, file } = await versionTwoStore();
    const database = new Database(file);
    try {
      database.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON schema_version BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      // A full snapshot an older version wrote, which the migration rewrites first.
      database
        .query("INSERT INTO facts (type, object_type, object_id, cause, at, data) VALUES (?, ?, ?, ?, ?, ?)")
        .run("note", "note", "n1", "old", 40, JSON.stringify({ text: "b" }));
    } finally {
      database.close();
    }
    const facts = (path: string): unknown[] => {
      const reader = new Database(path, { readonly: true });
      try {
        return reader.query("SELECT * FROM facts ORDER BY sequence").all();
      } finally {
        reader.close();
      }
    };
    const before = facts(file);
    expect(() => new SqlitePluginStore({ root, follow: false, onLog: () => {} })).toThrow("refused");
    expect(versionOf(file)).toBe(2);
    expect(facts(file)).toEqual(before);
    const tables = new Database(file, { readonly: true });
    try {
      expect(tables.query("SELECT type FROM waiting_types").all()).toEqual([]);
    } finally {
      tables.close();
    }
  });

  test("an existing copy is kept, not overwritten", async () => {
    const { root, file } = await versionTwoStore();
    await Bun.write(`${file}.v2-backup`, "an earlier copy");
    const log: string[] = [];
    new SqlitePluginStore({ root, follow: false, onLog: (line) => log.push(line) }).close();
    expect(await Bun.file(`${file}.v2-backup`).text()).toBe("an earlier copy");
    expect(log).toEqual([`plugin store: ${file}.v2-backup is already there; kept it as the copy from before schema version 3`]);
  });

  test("a new store starts at version 3 with nothing to migrate and no copy", async () => {
    const root = join(await tempRoot(), "store");
    const log: string[] = [];
    const store = new SqlitePluginStore({ root, follow: false, onLog: (line) => log.push(line) });
    try {
      store.declare("task", [], answers);
      expect(versionOf(join(root, "plugins.sqlite"))).toBe(3);
      expect(existsSync(join(root, "plugins.sqlite.v2-backup"))).toBe(false);
      expect(log).toEqual([]);
    } finally {
      store.close();
    }
  });
});
