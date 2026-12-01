/**
 * Answer, Review, Metrics and the repository's throughput read a task's
 * answers and review records from its content facts when it has them, and
 * fold its changes as before when it has none (ADR 0005 D4). The fixture's
 * expected sections were rendered by the readers before they read content
 * facts.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TASK_PUT_OPTIONS, ANSWER_FACT, REVIEW_FACT } from "../../src/content-facts.ts";
import { taskData } from "../../src/model.ts";
import { getTask } from "../../src/service.ts";
import { metrics, taskViews } from "../../src/views.ts";
import { FIXTURE_NOW, renderFixture, writeFixture } from "../content-facts-fixture.ts";
import { cleanupTempRoots } from "../support.ts";

afterAll(cleanupTempRoots);

const EXPECTED: Record<string, unknown> = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "content-facts-sections.json"), "utf8"),
);

describe("the sections that read a task's history", () => {
  test("a task with only changes renders as before", async () => {
    expect(await renderFixture(await writeFixture(() => false))).toEqual(EXPECTED);
  });

  test("a task with content facts renders the same", async () => {
    expect(await renderFixture(await writeFixture(() => true))).toEqual(EXPECTED);
  });

  test("a task whose earlier writes have no content facts and later ones do renders the same", async () => {
    expect(await renderFixture(await writeFixture((index) => index >= 7))).toEqual(EXPECTED);
  });

  test("an answer and a review come from the content facts, not the change", async () => {
    const written = await writeFixture(() => true);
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
        },
      },
      "dev:review",
      {
        facts: () => [
          { type: ANSWER_FACT, data: { attempt: 3, finalMessage: "from the fact" } },
          { type: REVIEW_FACT, data: { attempt: 3, round: 3, record: fromFact } },
        ],
      },
    );
    // The next attempt begins; the object's own data no longer holds attempt 3,
    // which only the history tells.
    const after = taskData((await getTask(store, key)).data);
    store.put("task", key, { ...after, phase: "merged", attempt: { number: 4, run: "run-1", finalMessage: null } }, "dev:worktree", TASK_PUT_OPTIONS);
    const object = await getTask(store, key);
    const answer = (await taskViews.load(written.ctx, object, "answer", {})) as { markdown: string };
    expect(answer.markdown).toBe("from the fact");
    const review = (await taskViews.load(written.ctx, object, "review", {})) as { markdown: string };
    expect(review.markdown).toContain("### Attempt 3, round 3");
    expect(review.markdown).toContain("From the fact.");
    expect(review.markdown).not.toContain("change-model");
    const text = await metrics(written.ctx, object, FIXTURE_NOW);
    expect(text.split("\n").find((line) => line.startsWith("| 3 |"))).toEndWith("| review: 1 finding |");
    // The stop for a person reads the round's decision from the fact as well.
    const rendered = await renderFixture(written);
    expect(rendered.throughput).toContain("| review: findings | 1 |");
    expect(rendered.throughput).not.toContain("review passed");
  });
});
