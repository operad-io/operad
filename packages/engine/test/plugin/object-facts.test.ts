/**
 * A change fact holds small changes: a field that is an object in both
 * versions is recorded one level down, and a value whose JSON is over 1 KB is
 * recorded by name only (ADR 0005 D2).
 */

import { describe, expect, test } from "bun:test";
import {
  applyObjectChange,
  diffObject,
  foldObjectFacts,
  isOmitted,
  MemoryPluginStore,
  OBJECT_CHANGE_FACT,
  OMIT_LIMIT_BYTES,
  OMITTED,
  type ObjectData,
  type PluginFact,
} from "../../src/index.ts";

const LARGE = "x".repeat(OMIT_LIMIT_BYTES + 1);

describe("a change fact", () => {
  test("a one-value change inside a field records that value alone", () => {
    const before = { phase: "running", attempt: { number: 2, run: "r", cost: 1, worker: "w", finalMessage: LARGE } };
    const after = { phase: "running", attempt: { ...before.attempt, cost: 3 } };
    expect(diffObject(before, after)).toEqual({
      changed: {},
      removed: [],
      inner: { attempt: { changed: { cost: 3 }, removed: [] } },
    });
  });

  test("a key removed one level down is named", () => {
    const change = diffObject({ attempt: { number: 1, review: { result: "passed" } } }, { attempt: { number: 1 } });
    expect(change).toEqual({ changed: {}, removed: [], inner: { attempt: { changed: {}, removed: ["review"] } } });
  });

  test("a value over 1 KB is recorded by name only, at the top or one level down", () => {
    const change = diffObject({ brief: "a", attempt: { number: 1 } }, { brief: LARGE, attempt: { number: 1, finalMessage: LARGE } });
    expect(change).toEqual({
      changed: {},
      removed: [],
      omitted: ["brief", ["attempt", "finalMessage"]],
    });
    expect(JSON.stringify(change)).not.toContain(LARGE);
  });

  test("a value of exactly 1 KB of JSON is still recorded", () => {
    const value = "y".repeat(OMIT_LIMIT_BYTES - 2);
    expect(JSON.stringify(value).length).toBe(OMIT_LIMIT_BYTES);
    expect(diffObject({}, { note: value })).toEqual({ changed: { note: value }, removed: [] });
  });

  test("a large new object keeps its small keys", () => {
    const change = diffObject({ attempt: null }, { attempt: { number: 1, run: "r", finalMessage: LARGE } });
    expect(change).toEqual({
      changed: { attempt: {} },
      removed: [],
      inner: { attempt: { changed: { number: 1, run: "r" }, removed: [] } },
      omitted: [["attempt", "finalMessage"]],
    });
    expect(applyObjectChange({ attempt: null }, change ?? { changed: {}, removed: [] })).toEqual({
      attempt: { number: 1, run: "r", finalMessage: OMITTED },
    });
  });

  test("applying a change one level down leaves the previous value alone", () => {
    const previous = { attempt: { number: 1, cost: 1 } };
    const next = applyObjectChange(previous, { changed: {}, removed: [], inner: { attempt: { changed: { cost: 2 }, removed: [] } } });
    expect(next).toEqual({ attempt: { number: 1, cost: 2 } });
    expect(previous).toEqual({ attempt: { number: 1, cost: 1 } });
  });

  test("a value recorded by name folds to OMITTED", () => {
    const next = applyObjectChange({ brief: "a" }, { changed: {}, removed: [], omitted: ["brief"] });
    expect(isOmitted(next.brief)).toBe(true);
    expect(isOmitted({ omitted: true })).toBe(false);
  });
});

describe("folding change facts", () => {
  function fact(sequence: number, data: ObjectData): PluginFact {
    return { sequence, type: OBJECT_CHANGE_FACT, object: { type: "task", id: "t" }, cause: "c", at: sequence, data };
  }

  test("whole-field and small changes fold to the object table's value", () => {
    const store = new MemoryPluginStore({ root: "unused" });
    const versions: ObjectData[] = [
      { phase: "running", attempt: { number: 1, run: "r1" } },
      { phase: "running", attempt: { number: 1, run: "r1", cost: 2, verify: { result: "pass" } } },
      { phase: "waiting", attempt: { number: 1, run: "r1", cost: 2 } },
      { phase: "merged", attempt: { number: 2, run: "r2" }, merged: true },
    ];
    for (const data of versions) store.put("task", "t", data, "c");
    const small = store.facts({ type: "task", id: "t" }).facts;
    // The same history as whole fields, the shape before schema version 3.
    const whole = [
      fact(1, { changed: versions[0] ?? {}, removed: [] }),
      fact(2, { changed: { attempt: versions[1]?.attempt }, removed: [] }),
      fact(3, { changed: { phase: "waiting", attempt: versions[2]?.attempt }, removed: [] }),
      fact(4, { changed: { phase: "merged", attempt: versions[3]?.attempt, merged: true }, removed: [] }),
    ];
    const table = store.get("task", "t")?.data;
    expect([...foldObjectFacts(small)].map((version) => version.data)).toEqual(versions);
    expect([...foldObjectFacts(whole)].map((version) => version.data)).toEqual(versions);
    expect([...foldObjectFacts(small)].at(-1)?.data).toEqual(table ?? {});
    // Small and whole changes mixed in one history fold the same.
    expect([...foldObjectFacts([...whole.slice(0, 2), ...small.slice(2)])].at(-1)?.data).toEqual(table ?? {});
  });

  test("a fact that is not a change, or not one this version can read, is passed over", () => {
    const facts = [
      fact(1, { changed: { a: 1 }, removed: [] }),
      fact(2, { changed: { a: 2 }, removed: [], inner: { b: { changed: 1 } } }),
      fact(3, { changed: { a: 3 }, removed: [], omitted: [["b"]] }),
      { ...fact(4, { a: 4 }), type: "task" },
    ];
    expect([...foldObjectFacts(facts)].map((version) => version.data)).toEqual([{ a: 1 }]);
  });
});
