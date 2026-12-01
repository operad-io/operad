import { describe, expect, test } from "bun:test";
import {
  isPutFact,
  MemoryPluginStore,
  OMIT_LIMIT_BYTES,
  type ObjectData,
  type ObjectFactsFunction,
  type PluginFact,
} from "@operad-io/engine";
import {
  ANSWER_FACT,
  applyBriefSplice,
  BRIEF_FACT,
  briefSplice,
  foldTaskFacts,
  OUTCOME_FACT,
  REVIEW_FACT,
  taskAnswers,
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

  test("an attempt's verify and integration results are recorded when they change", () => {
    const base = task({ attempt: { number: 1 } });
    const verified = task({ attempt: { number: 1, verify: { result: "pass", command: "bun test" } } });
    const again = task({ attempt: { number: 1, verify: { result: "pass", command: "other" } } });
    const merged = task({ attempt: { number: 1, verify: { result: "pass" }, integration: { result: "merged", candidate: "c" } } });
    const next = task({ attempt: { number: 2 } });
    expect(taskContentFacts(base, verified)).toEqual([
      { type: OUTCOME_FACT, data: { attempt: 1, verify: "pass", integration: null } },
    ]);
    expect(taskContentFacts(verified, again)).toEqual([]);
    expect(taskContentFacts(again, merged)).toEqual([
      { type: OUTCOME_FACT, data: { attempt: 1, verify: "pass", integration: "merged" } },
    ]);
    expect(taskContentFacts(merged, next)).toEqual([]);
  });

  test("one write that changes the brief, the answer, the review and a result records all four, in that order", () => {
    const before = task({ attempt: { number: 1 } });
    const after = task({
      brief: "Do it.\n- more",
      attempt: { number: 1, finalMessage: "ok", review: { result: "passed", round: 1 }, verify: { result: "pass" } },
    });
    expect(taskContentFacts(before, after).map((fact) => fact.type)).toEqual([
      BRIEF_FACT,
      ANSWER_FACT,
      REVIEW_FACT,
      OUTCOME_FACT,
    ]);
  });
});

describe("folding a task's facts", () => {
  function store(facts: ObjectFactsFunction = taskContentFacts): MemoryPluginStore {
    const target = new MemoryPluginStore({ root: "unused" });
    target.declare("task", [], facts);
    return target;
  }

  function attempts(facts: readonly PluginFact[]): readonly unknown[] {
    return [...foldTaskFacts(facts)].map((version) => version.data.attempt);
  }

  function factsOf(target: MemoryPluginStore): readonly PluginFact[] {
    return target.facts({ type: "task", id: "t" }).facts;
  }

  test("a version takes its attempt's answer, review and results from the facts placed at its change", () => {
    const target = store(() => [
      { type: ANSWER_FACT, data: { attempt: 1, finalMessage: "fact" } },
      { type: REVIEW_FACT, data: { attempt: 1, round: 1, record: { result: "findings", round: 1 } } },
      { type: OUTCOME_FACT, data: { attempt: 1, verify: "fail", integration: "merged" } },
    ]);
    const attempt = { number: 1, finalMessage: "change", review: { result: "passed", round: 1 }, verify: { result: "pass", command: "c" }, integration: { result: "conflict" } };
    target.put("task", "t", task({ attempt }), "dev:work");
    // A later version that does not write them again keeps them.
    target.declare("task", [], () => []);
    target.put("task", "t", task({ phase: "waiting", attempt }), "dev:note");
    const laid = { number: 1, finalMessage: "fact", review: { result: "findings", round: 1 }, verify: { result: "fail", command: "c" }, integration: { result: "merged" } };
    expect(attempts(factsOf(target))).toEqual([laid, laid]);
  });

  test("a content fact is placed by its change, wherever it sits in the history", () => {
    // Facts that differ from the change, so the version shows where each was placed.
    const target = store((_previous, data) => {
      const attempt = data.attempt as { finalMessage?: string };
      return [{ type: ANSWER_FACT, data: { attempt: 1, finalMessage: `fact ${attempt.finalMessage ?? ""}` } }];
    });
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "one" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "two" } }), "dev:work");
    const facts = factsOf(target);
    const changes = facts.filter((fact) => !isPutFact(fact));
    const content = facts.filter(isPutFact);
    // As a migration writes them: after every change.
    expect(attempts([...changes, ...content])).toEqual(attempts(facts));
    expect(attempts(facts)).toEqual([
      { number: 1, finalMessage: "fact one" },
      { number: 1, finalMessage: "fact two" },
    ]);
  });

  test("the answers are each attempt's last, and a cleared one is gone", () => {
    const target = store();
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "one" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 2, finalMessage: "two" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 2, finalMessage: "two again" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 3, finalMessage: "three" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 3, finalMessage: null } }), "dev:worktree");
    expect([...taskAnswers(factsOf(target))]).toEqual([
      [1, "one"],
      [2, "two again"],
    ]);
  });

  test("a content fact without its change is placed at the change before it", () => {
    const target = store(() => []);
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "change" } }), "dev:work");
    const [change] = factsOf(target);
    if (change === undefined) throw new Error("no change");
    const old: PluginFact = { ...change, sequence: change.sequence + 1, type: ANSWER_FACT, data: { attempt: 1, finalMessage: "old fact" } };
    expect(attempts([change, old])).toEqual([{ number: 1, finalMessage: "old fact" }]);
  });

  test("an attempt with no answer or review keeps none, and another attempt's facts do not apply", () => {
    const target = store();
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "one" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: null } }), "dev:worktree");
    target.put("task", "t", task({ attempt: { number: 2, finalMessage: "two" } }), "dev:work");
    target.put("task", "t", task({ attempt: { number: 2 } }), "dev:worktree");
    expect(attempts(factsOf(target))).toEqual([
      { number: 1, finalMessage: "one" },
      { number: 1, finalMessage: null },
      { number: 2, finalMessage: "two" },
      { number: 2 },
    ]);
  });

  test("an answer recorded by name only in the change is read whole from its fact", () => {
    const long = "y".repeat(OMIT_LIMIT_BYTES + 10);
    const target = store();
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: null } }), "dev:worktree");
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: long } }), "dev:work");
    const change = factsOf(target).filter((fact) => !isPutFact(fact)).at(-1);
    expect(JSON.stringify(change?.data)).not.toContain(long);
    expect(attempts(factsOf(target)).at(-1)).toEqual({ number: 1, finalMessage: long });
  });

  test("a content fact that cannot be read is passed over", () => {
    const target = store(() => [
      { type: ANSWER_FACT, data: { attempt: "1", finalMessage: "bad" } },
      { type: REVIEW_FACT, data: { attempt: 1, round: 1, record: { result: 3 } } },
      { type: OUTCOME_FACT, data: { attempt: 1, verify: 3, integration: null } },
    ]);
    target.put("task", "t", task({ attempt: { number: 1, finalMessage: "change", review: { result: "passed" }, verify: { result: "pass" } } }), "dev:work");
    expect(attempts(factsOf(target))).toEqual([{ number: 1, finalMessage: "change", review: { result: "passed" }, verify: { result: "pass" } }]);
  });
});
