import { describe, expect, test } from "bun:test";
import type { ObjectData } from "@operad-io/engine";
import {
  ANSWER_FACT,
  applyBriefSplice,
  BRIEF_FACT,
  briefSplice,
  REVIEW_FACT,
  taskContentFacts,
} from "../src/content-facts.ts";
import { appendChange, appendRework, editBrief } from "../src/model.ts";

function task(fields: Record<string, unknown> = {}): ObjectData {
  return { repository: "r", plan: "p", title: "One", brief: "Do it.", phase: "running", ...fields };
}

describe("brief splice", () => {
  const cases: readonly [string, string, string][] = [
    ["an append", "body", "body\n\n## Changes\n- one"],
    ["an insert in the middle", "head\n## Changes\n- one", "head\n## Rework 1\n\nfix\n## Changes\n- one"],
    ["a removal", "abcdef", "abef"],
    ["a whole new text", "", "fresh"],
    ["everything removed", "gone", ""],
    ["a repeated character", "aaa", "aaaa"],
  ];
  for (const [name, before, after] of cases) {
    test(`${name} is one replacement that rebuilds the new text`, () => {
      const splice = briefSplice(before, after);
      if (splice === undefined) throw new Error("no splice");
      expect(applyBriefSplice(before, splice)).toBe(after);
      expect(splice.text.length).toBeLessThanOrEqual(after.length);
    });
  }

  test("an append records only the appended text", () => {
    expect(briefSplice("body", "body\n- two")).toEqual({ from: 4, removed: 0, text: "\n- two" });
  });

  test("equal texts record nothing", () => {
    expect(briefSplice("same", "same")).toBeUndefined();
  });

  test("a character of two UTF-16 units is never cut in half", () => {
    // Both emoji share their first unit; only the second differs.
    const splice = briefSplice("a😀b", "a😁b");
    expect(splice).toEqual({ from: 1, removed: 2, text: "😁" });
    const end = briefSplice("x😀", "y😀");
    expect(end).toEqual({ from: 0, removed: 1, text: "y" });
  });
});

describe("task content facts", () => {
  test("a new task records its whole brief", () => {
    expect(taskContentFacts(undefined, task())).toEqual([
      { type: BRIEF_FACT, data: { from: 0, removed: 0, text: "Do it." } },
    ]);
  });

  test("the brief's own changes rebuild every version: append, rework, edit", () => {
    let brief = "Do it.";
    let rebuilt = "";
    const versions = [
      brief,
      (brief = appendChange(brief, "created")),
      (brief = appendRework(brief, "owner", "cover the writers")),
      (brief = editBrief(brief, "Do it well.")),
      (brief = appendChange(brief, "ready")),
    ];
    let previous: ObjectData | undefined;
    for (const version of versions) {
      const next = task({ brief: version });
      for (const fact of taskContentFacts(previous, next)) {
        if (fact.type !== BRIEF_FACT) continue;
        const data = fact.data as { from: number; removed: number; text: string };
        rebuilt = applyBriefSplice(rebuilt, data);
      }
      expect(rebuilt).toBe(version);
      previous = next;
    }
  });

  test("a write that leaves the brief alone records no brief fact", () => {
    expect(taskContentFacts(task(), task({ phase: "waiting" }))).toEqual([]);
  });

  test("an answer is recorded once, cleared once, and again for a new attempt", () => {
    const one = task({ attempt: { number: 1, run: "r1" } });
    const answered = task({ attempt: { number: 1, run: "r1", finalMessage: "Done." } });
    const later = task({ attempt: { number: 1, run: "r1", finalMessage: "Done.", cost: 2 } });
    const cleared = task({ attempt: { number: 1, run: "r1", finalMessage: null } });
    const second = task({ attempt: { number: 2, run: "r2", finalMessage: "Done." } });
    expect(taskContentFacts(one, answered)).toEqual([
      { type: ANSWER_FACT, data: { attempt: 1, finalMessage: "Done." } },
    ]);
    expect(taskContentFacts(answered, later)).toEqual([]);
    expect(taskContentFacts(later, cleared)).toEqual([
      { type: ANSWER_FACT, data: { attempt: 1, finalMessage: null } },
    ]);
    expect(taskContentFacts(cleared, cleared)).toEqual([]);
    expect(taskContentFacts(answered, second)).toEqual([
      { type: ANSWER_FACT, data: { attempt: 2, finalMessage: "Done." } },
    ]);
  });

  test("an empty or missing answer records nothing", () => {
    const one = task({ attempt: { number: 1 } });
    expect(taskContentFacts(one, task({ attempt: { number: 1, finalMessage: "" } }))).toEqual([]);
    expect(taskContentFacts(undefined, one).filter((fact) => fact.type === ANSWER_FACT)).toEqual([]);
  });

  test("a review round is recorded when its record changes, keyed by attempt and round", () => {
    const pending = { result: "unavailable", round: 1 };
    const passed = { result: "passed", decision: "passed", round: 1, model: "m" };
    const second = { result: "findings", decision: "findings", round: 2, findings: [] };
    const base = task({ attempt: { number: 1 } });
    const first = task({ attempt: { number: 1, review: pending } });
    const done = task({ attempt: { number: 1, review: passed } });
    const again = task({ attempt: { number: 1, review: passed, reviews: 1 } });
    const next = task({ attempt: { number: 1, review: second } });
    const noRound = task({ attempt: { number: 3, review: { result: "pass" } } });
    expect(taskContentFacts(base, first)).toEqual([
      { type: REVIEW_FACT, data: { attempt: 1, round: 1, record: pending } },
    ]);
    expect(taskContentFacts(first, done)).toEqual([
      { type: REVIEW_FACT, data: { attempt: 1, round: 1, record: passed } },
    ]);
    expect(taskContentFacts(done, again)).toEqual([]);
    expect(taskContentFacts(again, next)).toEqual([
      { type: REVIEW_FACT, data: { attempt: 1, round: 2, record: second } },
    ]);
    expect(taskContentFacts(next, noRound)).toEqual([
      { type: REVIEW_FACT, data: { attempt: 3, round: 1, record: { result: "pass" } } },
    ]);
    expect(taskContentFacts(done, task({ attempt: { number: 1, review: null } }))).toEqual([]);
  });

  test("one write that changes the brief, the answer and the review records all three, in that order", () => {
    const before = task({ attempt: { number: 1 } });
    const after = task({
      brief: "Do it.\n- more",
      attempt: { number: 1, finalMessage: "ok", review: { result: "passed", round: 1 } },
    });
    expect(taskContentFacts(before, after).map((fact) => fact.type)).toEqual([
      BRIEF_FACT,
      ANSWER_FACT,
      REVIEW_FACT,
    ]);
  });
});
