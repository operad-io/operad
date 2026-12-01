/**
 * Answer, Review, Metrics and the repository's throughput read a task's
 * answers, review records and results from its content facts (ADR 0005 D4),
 * and a task written into a schema version 2 store renders the same after
 * its migration (D5). The fixture's expected sections were rendered by the
 * readers before content facts existed, from version 2 changes.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { changeOfPutFact, isPutFact, OBJECT_CHANGE_FACT } from "@operad-io/engine";
import { ANSWER_FACT, OUTCOME_FACT, REVIEW_FACT, taskContentFacts } from "../../src/content-facts.ts";
import { TASK_INDEX_VALUES, taskData } from "../../src/model.ts";
import { getTask } from "../../src/service.ts";
import { metrics, taskViews } from "../../src/views.ts";
import { changeBytes, FIXTURE_NOW, openFixture, renderFixture, writeFixture, type Written } from "../content-facts-fixture.ts";
import { cleanupTempRoots } from "../support.ts";

afterAll(cleanupTempRoots);

const EXPECTED: Record<string, unknown> = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "content-facts-sections.json"), "utf8"),
);

/** Every content fact is placed at a change fact of the task. */
function expectPlaced(written: Written): void {
  const facts = written.store.facts({ type: "task", id: written.key }, { limit: 1000 }).facts;
  const changes = new Set(facts.filter((fact) => fact.type === OBJECT_CHANGE_FACT).map((fact) => fact.sequence));
  const content = facts.filter(isPutFact);
  expect(content.length).toBeGreaterThan(0);
  for (const fact of content) expect(changes.has(changeOfPutFact(fact) ?? -1)).toBe(true);
}

describe("the sections that read a task's history", () => {
  test("a task written now renders as the readers rendered it before content facts", async () => {
    const written = await writeFixture();
    expect(await renderFixture(written)).toEqual(EXPECTED);
    expectPlaced(written);
    written.store.close();
  });

  for (const [name, oldFacts] of [
    ["no content facts", () => false],
    ["content facts from step 1 on its later writes", (index: number) => index >= 7],
    ["content facts from step 1 on every write", () => true],
  ] as const) {
    test(`a version 2 task with ${name} renders the same after its migration`, async () => {
      const old = await writeFixture({ version2: { oldFacts } });
      const log: string[] = [];
      const migrated = openFixture(old, (line) => log.push(line));
      try {
        expect(await renderFixture(migrated)).toEqual(EXPECTED);
        expectPlaced(migrated);
        // The facts written before are replaced, not doubled.
        const facts = migrated.store.facts({ type: "task", id: migrated.key }, { limit: 1000 }).facts;
        const fresh = await writeFixture();
        const freshFacts = fresh.store.facts({ type: "task", id: fresh.key }, { limit: 1000 }).facts;
        expect(facts.filter(isPutFact).map((fact) => [fact.type, fact.cause])).toEqual(
          freshFacts.filter(isPutFact).map((fact) => [fact.type, fact.cause]),
        );
        fresh.store.close();
        expect(existsSync(join(old.root, "plugins.sqlite.v2-backup"))).toBe(true);
        expect(log[0]).toContain("plugins.sqlite.v2-backup");
        expect(log.at(-1)).toMatch(/migrated 1 task object\(s\)/);
      } finally {
        migrated.store.close();
      }
    });
  }

  test("the migrated history is the history a task written now has, and much smaller than version 2's", async () => {
    const old = await writeFixture({ version2: { oldFacts: () => false } });
    const raw = new Database(join(old.root, "plugins.sqlite"), { readonly: true });
    const before =
      raw
        .query<{ bytes: number }, []>(
          `SELECT sum(length(data)) AS bytes FROM facts WHERE type = '${OBJECT_CHANGE_FACT}' AND object_type = 'task'`,
        )
        .get()?.bytes ?? 0;
    raw.close();
    const migrated = openFixture(old, () => {});
    const fresh = await writeFixture();
    try {
      // Each change followed by the content facts placed at it; the brief's
      // "created" line holds the time the fixture was written.
      const data = (written: Written): string => {
        const facts = written.store.facts({ type: "task", id: written.key }, { limit: 1000 }).facts;
        const placed = facts.filter((fact) => fact.type === OBJECT_CHANGE_FACT).flatMap((change) => [
          [change.type, change.cause, change.at, change.data],
          ...facts
            .filter((fact) => isPutFact(fact) && changeOfPutFact(fact) === change.sequence)
            .map((fact) => [fact.type, fact.cause, fact.at, { ...fact.data, change: "placed" }]),
        ]);
        return JSON.stringify(placed).replace(/\[\d{4}-\d\d-\d\dT[\d:.]+Z\]/g, "[time]");
      };
      expect(data(migrated)).toBe(data(fresh));
      // Size guard: the 19 writes of three attempts record their changes in
      // under 4 KB (3.6 KB when written); version 2 wrote the attempt and the
      // brief whole each time it changed (7.3 KB).
      const after = changeBytes(migrated);
      expect(after).toBeLessThan(4096);
      expect(after).toBeLessThan(before * 0.6);
    } finally {
      migrated.store.close();
      fresh.store.close();
    }
  });

  test("an answer, a review and a result come from the content facts, not the change", async () => {
    const written = await writeFixture();
    const { store, key } = written;
    const current = taskData((await getTask(store, key)).data);
    // A write whose change holds one thing and whose facts hold another: the
    // facts are what the sections show.
    const fromFact = {
      result: "findings",
      decision: "findings",
      round: 3,
      model: "fact-model",
      findings: [{ file: "src/c.ts", line: 1, severity: "major", summary: "From the fact.", trigger: "t" }],
    };
    store.declare(
      "task",
      ["repository", "finished", "phase", "plan", "followupPending", "mergeReportPending"],
      () => [
        { type: ANSWER_FACT, data: { attempt: 3, finalMessage: "from the fact" } },
        { type: REVIEW_FACT, data: { attempt: 3, round: 3, record: fromFact } },
        { type: OUTCOME_FACT, data: { attempt: 3, verify: "fail", integration: null } },
      ],
      TASK_INDEX_VALUES,
    );
    store.put(
      "task",
      key,
      {
        ...current,
        phase: "waiting",
        attempt: {
          ...current.attempt,
          number: 3,
          finalMessage: "from the change",
          review: { result: "passed", decision: "passed", round: 3, model: "change-model" },
          verify: { result: "pass" },
        },
      },
      "dev:verify",
    );
    store.declare(
      "task",
      ["repository", "finished", "phase", "plan", "followupPending", "mergeReportPending"],
      taskContentFacts,
      TASK_INDEX_VALUES,
    );
    // The next attempt begins; the object's own data no longer holds attempt 3,
    // which only the history tells.
    const after = taskData((await getTask(store, key)).data);
    store.put("task", key, { ...after, phase: "merged", attempt: { number: 4, run: "run-1", finalMessage: null } }, "dev:worktree");
    const object = await getTask(store, key);
    const answer = (await taskViews.load(written.ctx, object, "answer", {})) as { markdown: string };
    expect(answer.markdown).toBe("from the fact");
    const review = (await taskViews.load(written.ctx, object, "review", {})) as { markdown: string };
    expect(review.markdown).toContain("### Attempt 3, round 3");
    expect(review.markdown).toContain("From the fact.");
    expect(review.markdown).not.toContain("change-model");
    const text = await metrics(written.ctx, object, FIXTURE_NOW);
    expect(text.split("\n").find((line) => line.startsWith("| 3 |"))).toEndWith("| verify failed |");
    // The stop for a person reads the verify result from the fact as well.
    const rendered = await renderFixture(written);
    expect(rendered.throughput).toContain("| verify failed | 1 |");
    expect(rendered.throughput).not.toContain("| verify | 1 |");
    store.close();
  });
});
