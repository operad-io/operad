/**
 * Every dev write of a task records its content (the brief's change, an
 * attempt's answer, a review round's record) as facts written with the task in
 * one transaction (ADR 0005 D3). These tests run real write paths and check
 * each change against what it should have recorded.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { PluginRegistry } from "@operad-io/engine";
import { createChatPlugin } from "@operad-io/chat";
import plugin from "../../src/index.ts";
import { ANSWER_FACT, REVIEW_FACT } from "../../src/content-facts.ts";
import { taskData } from "../../src/model.ts";
import {
  addPlan,
  addRepository,
  addTask,
  cancelTask,
  getTask,
  putTaskKeepingPlanCost,
} from "../../src/service.ts";
import { briefFromFacts, expectContentFacts } from "../content-facts-check.ts";
import {
  addRework,
  cleanupTempRoots,
  guardLockHandles,
  makeGitRepository,
  setTaskPhase,
  storeAt,
  tempRoot,
} from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

const ACTOR = { via: "test", id: "tester" } as const;

async function setup() {
  const root = await tempRoot();
  const store = storeAt(root);
  const repository = await addRepository(store, { path: await makeGitRepository(root) });
  const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
  const task = await addTask(store, { plan: plan.id, slug: "one", title: "One", brief: "Do it." });
  return { root, store, repository, plan, task };
}

describe("content facts of a task's writes", () => {
  test("creating, moving, reworking and cancelling a task record each brief change once", async () => {
    const { store, task } = await setup();
    await setTaskPhase(store, task.id, "running", { run: "run-1" });
    await setTaskPhase(store, task.id, "waiting");
    await addRework(store, task.id, "owner", "cover the concurrent writers");
    await cancelTask(store, task.id);

    const content = expectContentFacts(store, task.id);
    const brief = taskData((await getTask(store, task.id)).data).brief;
    expect(brief).toContain("## Rework 1 (owner)");
    expect(briefFromFacts(content)).toBe(brief);
    // One brief fact for the creation and one for each change the brief records.
    expect(content.length).toBeGreaterThanOrEqual(4);
  });

  test("the reject action's rework is recorded with the task's write", async () => {
    const { root, store, plan } = await setup();
    const registry = new PluginRegistry([createChatPlugin(), plugin], {
      store,
      storeRoot: store.root,
      home: root,
      onAnswer: async () => {},
    });
    const task = await addTask(store, { plan: plan.id, slug: "two", title: "Two" });
    await setTaskPhase(store, task.id, "waiting");
    await registry.runAction(
      "dev/reject",
      { note: "cover the concurrent writers" },
      { object: await getTask(store, task.id), runId: "run-1", actor: ACTOR },
    );
    const content = expectContentFacts(store, task.id);
    const brief = taskData((await getTask(store, task.id)).data).brief;
    expect(brief).toContain("cover the concurrent writers");
    expect(briefFromFacts(content)).toBe(brief);
  });

  test("an answer and a review round are each recorded once, after the change that wrote them", async () => {
    const { store, task } = await setup();
    const write = async (cause: string, attempt: Record<string, unknown>): Promise<void> => {
      const current = taskData((await getTask(store, task.id)).data);
      await putTaskKeepingPlanCost(store, task.id, { ...current, attempt: { number: 1, ...attempt } }, cause);
    };
    const review = { result: "passed", decision: "passed", round: 1, model: "m" };
    await write("dev:worktree", { run: "run-1" });
    await write("dev:work", { run: "run-1", finalMessage: "All done." });
    await write("dev:verify", { run: "run-1", finalMessage: "All done.", verify: { result: "pass" } });
    await write("dev:review", { run: "run-1", finalMessage: "All done.", review });
    await write("dev:review", { run: "run-1", finalMessage: "All done.", review, reviews: 1 });

    const content = expectContentFacts(store, task.id);
    expect(content.filter((fact) => fact.type === ANSWER_FACT).map((fact) => [fact.cause, fact.data])).toEqual([
      ["dev:work", { attempt: 1, finalMessage: "All done.", change: expect.any(Number) }],
    ]);
    expect(content.filter((fact) => fact.type === REVIEW_FACT).map((fact) => [fact.cause, fact.data])).toEqual([
      ["dev:review", { attempt: 1, round: 1, record: review, change: expect.any(Number) }],
    ]);
  });

  test("a write the store refuses records no content fact", async () => {
    const { store, task } = await setup();
    const current = taskData((await getTask(store, task.id)).data);
    const before = store.facts({ type: "task", id: task.id }).facts.length;
    // JSON cannot hold a bigint: the task's write fails inside its transaction.
    await expect(
      putTaskKeepingPlanCost(
        store,
        task.id,
        { ...current, brief: `${current.brief}\n- more`, attempt: { number: 1, finalMessage: "x", big: 1n } },
        "dev:work",
      ),
    ).rejects.toThrow();
    expect(store.facts({ type: "task", id: task.id }).facts.length).toBe(before);
    expect(taskData((await getTask(store, task.id)).data).brief).toBe(current.brief);
  });
});
