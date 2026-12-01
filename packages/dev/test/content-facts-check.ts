/** Checks that each dev write of a task recorded its content facts with it; a test helper. */

import { expect } from "bun:test";
import {
  isPutFact,
  OBJECT_CHANGE_FACT,
  objectValueAfter,
  type ObjectData,
  type ObjectStore,
  type PluginFact,
} from "@operad-io/engine";
import {
  applyBriefSplice,
  BRIEF_FACT,
  taskContentFacts,
  type BriefFactData,
} from "../src/content-facts.ts";

function allFacts(store: ObjectStore, key: string): readonly PluginFact[] {
  const facts: PluginFact[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.facts({ type: "task", id: key }, cursor === undefined ? {} : { cursor });
    facts.push(...page.facts);
    if (page.next === undefined) return facts;
    cursor = page.next;
  }
}

/**
 * Walks a task's facts and checks that every change fact is followed, at the
 * next sequences, by exactly the content facts its write should have recorded
 * (with the same cause, placed at that change), and that no content fact
 * stands anywhere else. A
 * change a test wrote itself (cause `test:`) records none. Returns the
 * content facts in order.
 */
export function expectContentFacts(store: ObjectStore, key: string): readonly PluginFact[] {
  const facts = allFacts(store, key);
  const content: PluginFact[] = [];
  let previous: ObjectData | undefined;
  let index = 0;
  while (index < facts.length) {
    const fact = facts[index];
    index += 1;
    if (fact === undefined) break;
    expect(isPutFact(fact)).toBe(false);
    if (fact.type !== OBJECT_CHANGE_FACT) continue;
    const next = objectValueAfter(fact, previous ?? {});
    if (next === undefined) throw new Error(`fact ${fact.sequence} is not a readable change`);
    const expected = fact.cause.startsWith("test:") ? [] : taskContentFacts(previous, next);
    const written: PluginFact[] = [];
    while (index < facts.length) {
      const following = facts[index];
      if (following === undefined || !isPutFact(following)) break;
      written.push(following);
      index += 1;
    }
    // A change that holds a large value by name only cannot rebuild the
    // version its facts were made from; those facts are still placed at it.
    if (Array.isArray(fact.data.omitted)) {
      for (const item of written) expect(item.data.change).toBe(fact.sequence);
    } else {
      expect(written.map((item) => ({ type: item.type, data: item.data }))).toEqual(
        expected.map((item) => ({ type: item.type, data: { ...item.data, change: fact.sequence } })),
      );
    }
    written.forEach((item, at) => {
      expect(item.cause).toBe(fact.cause);
      expect(item.sequence).toBe(fact.sequence + at + 1);
    });
    content.push(...written);
    previous = next;
  }
  return content;
}

/** The brief rebuilt from a task's brief facts alone. */
export function briefFromFacts(content: readonly PluginFact[]): string {
  let brief = "";
  for (const fact of content) {
    if (fact.type !== BRIEF_FACT) continue;
    brief = applyBriefSplice(brief, fact.data as BriefFactData);
  }
  return brief;
}
