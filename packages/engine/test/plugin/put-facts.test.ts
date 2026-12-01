/**
 * A put writes the facts its object type declares with the object: in the
 * same transaction, after the change fact, with the put's object and cause,
 * each placed at its change by `change` (ADR 0005 D3).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  createViews,
  definePlugin,
  isPutFact,
  MemoryPluginStore,
  OBJECT_CHANGE_FACT,
  PluginRegistry,
  SqlitePluginStore,
  type ObjectData,
  type ObjectFactsFunction,
  type PluginStore,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

const STORES = ["memory", "sqlite"] as const;

async function open(kind: (typeof STORES)[number]): Promise<PluginStore> {
  const root = await tempRoot();
  return kind === "memory"
    ? new MemoryPluginStore({ root })
    : new SqlitePluginStore({ root, follow: false });
}

/** Declares the type with these facts, then puts. */
function putWith(
  store: PluginStore,
  data: ObjectData,
  cause: string,
  facts: ObjectFactsFunction,
): unknown {
  store.declare?.("note", [], facts);
  return store.put("note", "n1", data, cause);
}

function close(store: PluginStore): void {
  if (store instanceof SqlitePluginStore) store.close();
}

describe("facts written with a put", () => {
  for (const kind of STORES) {
    test(`follow the change in order, with the put's object and cause (${kind})`, async () => {
      const store = await open(kind);
      try {
        await store.put("note", "n1", { text: "a" }, "seed");
        const seen: (ObjectData | undefined)[] = [];
        await putWith(store, { text: "ab" }, "grow", (previous, data) => {
            seen.push(previous, data);
            return [
              { type: "object.test.first", data: { n: 1 } },
              { type: "object.test.second", data: { n: 2 } },
            ];
        });
        expect(seen).toEqual([{ text: "a" }, { text: "ab" }]);
        const facts = store.facts({ type: "note", id: "n1" }).facts;
        expect(facts.map((fact) => [fact.type, fact.cause, fact.data])).toEqual([
          [OBJECT_CHANGE_FACT, "seed", { changed: { text: "a" }, removed: [] }],
          [OBJECT_CHANGE_FACT, "grow", { changed: { text: "ab" }, removed: [] }],
          ["object.test.first", "grow", { n: 1, change: facts[1]?.sequence }],
          ["object.test.second", "grow", { n: 2, change: facts[1]?.sequence }],
        ]);
        const sequences = facts.slice(1).map((fact) => fact.sequence);
        expect(sequences).toEqual([sequences[0] ?? 0, (sequences[0] ?? 0) + 1, (sequences[0] ?? 0) + 2]);
        expect(facts.every((fact) => fact.object?.type === "note" && fact.object.id === "n1")).toBe(true);
        expect(facts.map(isPutFact)).toEqual([false, false, true, true]);
      } finally {
        close(store);
      }
    });

    test(`a new object's facts see no previous value (${kind})`, async () => {
      const store = await open(kind);
      try {
        let previous: ObjectData | undefined = { marker: true };
        await putWith(store, { text: "a" }, "seed", (before) => {
            previous = before;
            return [];
        });
        expect(previous).toBeUndefined();
        expect(store.facts({ type: "note", id: "n1" }).facts).toHaveLength(1);
      } finally {
        close(store);
      }
    });

    test(`a throw while making the facts writes nothing (${kind})`, async () => {
      const store = await open(kind);
      try {
        await store.put("note", "n1", { text: "a" }, "seed");
        expect(() =>
          putWith(store, { text: "b" }, "grow", () => {
              throw new Error("no facts");
          }),
        ).toThrow("no facts");
        expect((await store.get("note", "n1"))?.data).toEqual({ text: "a" });
        expect(store.facts({ type: "note", id: "n1" }).facts).toHaveLength(1);
      } finally {
        close(store);
      }
    });

    test(`a fact type outside the store's prefix is refused and writes nothing (${kind})`, async () => {
      const store = await open(kind);
      try {
        await store.put("note", "n1", { text: "a" }, "seed");
        for (const type of ["test.answer", OBJECT_CHANGE_FACT]) {
          expect(() =>
            putWith(store, { text: "b" }, "grow", () => [{ type, data: {} }]),
          ).toThrow("must begin with");
        }
        expect((await store.get("note", "n1"))?.data).toEqual({ text: "a" });
        expect(store.facts({ type: "note", id: "n1" }).facts).toHaveLength(1);
      } finally {
        close(store);
      }
    });

    test(`a fact that sets "change" itself is refused (${kind})`, async () => {
      const store = await open(kind);
      try {
        expect(() => putWith(store, { text: "a" }, "seed", () => [{ type: "object.test.x", data: { change: 1 } }])).toThrow(
          '"change" is the store\'s field',
        );
        expect(store.facts({ type: "note", id: "n1" }).facts).toHaveLength(0);
      } finally {
        close(store);
      }
    });

    test(`a type declared without facts writes none (${kind})`, async () => {
      const store = await open(kind);
      try {
        putWith(store, { text: "a" }, "seed", () => [{ type: "object.test.x", data: {} }]);
        store.declare?.("note", []);
        await store.put("note", "n1", { text: "b" }, "grow");
        expect(store.facts({ type: "note", id: "n1" }).facts.map((fact) => fact.type)).toEqual([
          OBJECT_CHANGE_FACT,
          "object.test.x",
          OBJECT_CHANGE_FACT,
        ]);
      } finally {
        close(store);
      }
    });

    test(`append refuses a type the store keeps for put facts (${kind})`, async () => {
      const store = await open(kind);
      try {
        expect(() =>
          store.append({ type: "object.test.first", object: { type: "note", id: "n1" }, data: {}, cause: "x" }),
        ).toThrow("which the store keeps for its own facts");
        expect(() =>
          store.append({ type: OBJECT_CHANGE_FACT, object: { type: "note", id: "n1" }, data: {}, cause: "x" }),
        ).toThrow("which the store keeps for its own facts");
        expect(store.facts({ type: "note", id: "n1" }).facts).toHaveLength(0);
      } finally {
        close(store);
      }
    });
  }

  test("a fact that fails to store rolls back the object and its change (sqlite)", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root, follow: false });
    try {
      store.put("note", "n1", { text: "a" }, "seed");
      // JSON cannot hold a bigint: the fact's insert throws after the object row
      // and the change fact were written inside the transaction.
      expect(() =>
        putWith(store, { text: "b" }, "grow", () => [{ type: "object.test.big", data: { n: 1n } }]),
      ).toThrow();
      const reopened = new SqlitePluginStore({ root, follow: false });
      try {
        expect(reopened.get("note", "n1")?.data).toEqual({ text: "a" });
        expect(reopened.get("note", "n1")?.version).toBe(1);
        expect(reopened.facts({ type: "note", id: "n1" }).facts).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      store.close();
    }
  });

  test("the registry gives the store each object type's declared facts", async () => {
    const plugin = definePlugin({
      name: "notes",
      kind: "domain",
      version: "0.0.1",
      objects: [{ name: "note", index: [], facts: () => [{ type: "object.notes.seen", data: {} }] }],
    });
    const store = new MemoryPluginStore({ root: await tempRoot() });
    new PluginRegistry([plugin], { store });
    store.put("note", "n1", { text: "a" }, "seed");
    expect(store.facts({ type: "note", id: "n1" }).facts.map((fact) => fact.type)).toEqual([
      OBJECT_CHANGE_FACT,
      "object.notes.seen",
    ]);
  });

  test("an object type's facts must be a function", () => {
    expect(() =>
      new PluginRegistry([
        definePlugin({ name: "notes", kind: "domain", version: "0.0.1", objects: [{ name: "note", facts: "no" as unknown as undefined }] }),
      ]),
    ).toThrow("facts: must be a function");
  });

  test("an object's history leaves out the facts written with a put", async () => {
    const plugin = definePlugin({
      name: "notes",
      kind: "domain",
      version: "0.0.1",
      objects: [{ name: "note", index: [] }],
      views: {
        note: {
          row: (object) => ({ id: object.id, title: "note", state: "open" }),
          sections: () => [],
          load: () => ({ markdown: "" }),
        },
      },
    });
    const root = await tempRoot();
    let now = Date.UTC(2026, 11, 1, 10, 0, 0);
    const store = new MemoryPluginStore({ root, clock: () => now });
    const views = createViews({ registry: new PluginRegistry([plugin], { store }), store });
    try {
      putWith(store, { text: "a" }, "seed", () => [{ type: "object.notes.text", data: { text: "a" } }]);
      now += 60_000;
      store.append({ type: "notes.other", object: { type: "note", id: "n1" }, data: {}, cause: "seed" });
      expect(await views.objectHistory("note:n1")).toEqual([
        "2026-12-01T10:00:00.000Z  changed by seed",
        "2026-12-01T10:01:00.000Z  changed by seed",
      ]);
    } finally {
      views.close();
    }
  });
});
