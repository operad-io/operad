import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineFlow, PluginRegistry } from "@operad-io/engine";
import { createChatPlugin } from "@operad-io/chat";
import { appendTargetGrant, readTargetGrants } from "@operad-io/access-match";
import plugin from "../../src/index.ts";
import { integrationQueueDirectory } from "../../src/integration-queue.ts";
import { addPlan, addRepository, addTask, cancelTask, getPlan, getTask, setConcurrency } from "../../src/service.ts";
import { planData, planState, taskData } from "../../src/model.ts";
import { isWorkQuestionWait } from "../../src/waits.ts";
import { planViews } from "../../src/views.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot, setTaskPhase } from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

const ACTOR = { via: "test", id: "tester" } as const;

/** Gives a waiting task the verified commit a merge needs. */
async function verifiedHead(
  store: ReturnType<typeof storeAt>,
  id: string,
): Promise<void> {
  const current = taskData((await getTask(store, id)).data);
  await store.put(
    "task",
    id,
    { ...current, attempt: { number: 1, run: "run-1", verified: "abc123" } },
    "test:verified",
  );
}

async function setup(
  onCancelRun?: (runId: string) => void,
  onAnswer?: (
    runId: string,
    choice: string,
    note: string | undefined,
  ) => void,
) {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = storeAt(root);
  const registry = new PluginRegistry([createChatPlugin(), plugin], {
    store,
    storeRoot: store.root,
    home: root,
    ...(onCancelRun === undefined ? {} : { onCancelRun }),
    ...(onAnswer === undefined
      ? {}
      : {
          onAnswer: async (runId, choice, note) => {
            onAnswer(runId, choice, note);
          },
        }),
  });
  const repository = await addRepository(store, { path: repositoryPath });
  return { root, store, registry, repository };
}

describe("dev actions", () => {
  test("allow lists the always-allowed outward targets and removes one", async () => {
    const { root, store, registry, repository } = await setup();
    const flow = defineFlow({
      name: "daily:send",
      entry: "send",
      steps: [
        {
          id: "send",
          kind: "plugin",
          params: { use: "shell/command", params: {} },
          replay: "safe",
          next: { pass: "done" },
        },
        { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
      ],
    });
    await appendTargetGrant(
      root,
      flow,
      { kind: "channel", target: "telegram:999" },
      { via: "ios", id: "owner" },
      1_700_000_000_000,
    );
    const object = await store.get("repo", repository.name);
    if (object === undefined) throw new Error("the repository was not stored");

    const listed = await registry.runAction("dev/allow", {}, { object, actor: ACTOR });
    expect(String(listed.value)).toContain("daily:send");
    expect(String(listed.value)).toContain("telegram:999");
    expect(String(listed.value)).toContain("ios:owner");

    const removed = await registry.runAction("dev/allow", { target: "telegram:999" }, { object, actor: ACTOR });
    expect(removed.value).toBe('removed 1 always-allowed target for "telegram:999"');
    expect((await readTargetGrants(root)).file.grants).toEqual([]);
  });

  test("confirm is one name on a plan and on a task", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });

    await registry.runAction("dev/confirm", {}, { object: await getPlan(store, plan.id), actor: ACTOR });
    expect(planData((await getPlan(store, plan.id)).data).status).toBe(
      "confirmed",
    );
    expect(taskData((await getTask(store, task.id)).data).phase).toBe("ready");
  });

  test("the same action name runs on its own object type", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await expect(
      registry.runAction("dev/confirm", {}, { object: await getTask(store, task.id), actor: ACTOR }),
    ).rejects.toMatchObject({
      // The line itself: no field name in front of it.
      message:
        "T-0001-one is in draft plan P-0001-work; confirm the plan first (dev:confirm P-0001-work)",
    });
    await registry.runAction("dev/confirm", {}, { object: await getPlan(store, plan.id), actor: ACTOR });
    await setTaskPhase(store, task.id, "ready");
    // Already true: the action succeeds and changes nothing.
    const before = (await getTask(store, task.id)).version;
    await registry.runAction("dev/confirm", {}, { object: await getTask(store, task.id), actor: ACTOR });
    expect((await getTask(store, task.id)).version).toBe(before);
  });

  test("pending offers the plan's available actions with the default keys", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    const pending = await registry.pending([
      { runId: "r1", object: { type: "plan", id: plan.id } },
    ]);
    const names = pending[0]?.actions.map((action) => action.action) ?? [];
    expect(names).toContain("confirm");
    expect(names).toContain("cancel");
    expect(names).toContain("auto");
    expect(names).toContain("priority");
    expect(names).not.toContain("auto-off");
    expect(names).not.toContain("auto-run");
    expect(names).not.toContain("auto-merge");
    expect(names).not.toContain("priority-up");
    expect(names).not.toContain("priority-down");

    const keys = new Map(
      registry.keyBindings().map((binding) => [binding.name, binding.key]),
    );
    expect(keys.get("dev:confirm")).toBe("c");
    expect(keys.get("dev:cancel")).toBe("x");

    const cancel = registry
      .actions()
      .find((action) => action.name === "dev:cancel" && action.on === "plan");
    expect(cancel?.confirm).toBe(true);
  });

  test("auto and priority actions move the plan", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const object = async () => getPlan(store, plan.id);

    for (const level of ["off", "run", "merge"] as const) {
      await registry.runAction("dev/auto", { level }, { object: await object(), actor: ACTOR });
      expect(planData((await object()).data).auto).toBe(level);
    }

    for (const level of ["P0", "P1", "P2", "P3", "P4", "P5"] as const) {
      await registry.runAction("dev/priority", { level }, { object: await object(), actor: ACTOR });
      expect(planData((await object()).data).priority).toBe(level);
    }
  });

  test("auto and priority refuse a bad value with the allowed ones", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const object = await getPlan(store, plan.id);

    await expect(
      registry.runAction("dev/auto", { level: "sometimes" }, { object, actor: ACTOR }),
    ).rejects.toThrow(/"off", "run", "merge"/);
    await expect(
      registry.runAction("dev/priority", { level: "P9" }, { object, actor: ACTOR }),
    ).rejects.toThrow(/"P0", "P1", "P2", "P3", "P4", "P5"/);
  });

  test("auto and priority need their level argument", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const object = await getPlan(store, plan.id);

    await expect(
      registry.runAction("dev/auto", {}, { object, actor: ACTOR }),
    ).rejects.toThrow(/args\.level: is required/);
    await expect(
      registry.runAction("dev/priority", {}, { object, actor: ACTOR }),
    ).rejects.toThrow(/args\.level: is required/);
  });

  test("the old auto and priority action names are unknown", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const object = await getPlan(store, plan.id);

    for (const name of [
      "dev/auto-off",
      "dev/auto-run",
      "dev/auto-merge",
      "dev/priority-up",
      "dev/priority-down",
    ]) {
      await expect(
        registry.runAction(name, {}, { object, actor: ACTOR }),
      ).rejects.toThrow(/no loaded plugin declares it/);
    }
  });

  test("cancel of a plan asks the kernel to cancel a running task's run", async () => {
    const cancelled: string[] = [];
    const { store, registry, repository } = await setup((runId) => {
      cancelled.push(runId);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "running", { run: "run-3" });
    await registry.runAction("dev/cancel", {}, { object: await getPlan(store, plan.id), actor: ACTOR });
    expect(cancelled).toEqual(["run-3"]);
    expect(taskData((await getTask(store, task.id)).data).phase).toBe(
      "cancelled",
    );
  });

  test("merge answers the task's wait and is offered only while it waits", async () => {
    const answers: [string, string | undefined][] = [];
    const { store, registry, repository } = await setup(undefined, (_runId, choice, note) => {
      answers.push([choice, note]);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting");
    await verifiedHead(store, task.id);

    const pending = await registry.pending([
      { runId: "run-1", object: { type: "task", id: task.id } },
    ]);
    const names = pending[0]?.actions.map((action) => action.action) ?? [];
    expect(names).toContain("merge");
    expect(names).toContain("reject");

    const run = await registry.runAction("dev/merge", {}, {
      object: await getTask(store, task.id),
      runId: "run-1",
      actor: ACTOR,
    });
    expect(answers).toEqual([["merge", undefined]]);
    expect(run.value).toContain("merge started for T-0001-one");
    expect(run.value).toContain("integration started in the background");
    expect(run.value).toContain("operad running");
    expect(run.value).toContain("channel notice when it ends");
  });

  test("merge refuses a task whose head was never verified, and says why", async () => {
    const answers: string[] = [];
    const { store, registry, repository } = await setup(undefined, (_runId, choice) => {
      answers.push(choice);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting");
    const before = await getTask(store, task.id);
    await expect(
      registry.runAction("dev/merge", {}, {
        object: before,
        runId: "run-1",
        actor: ACTOR,
      }),
    ).rejects.toThrow(/has no verified commit; run operad dev:reverify T-0001-one first/);
    expect(answers).toEqual([]);
    expect((await getTask(store, task.id)).version).toBe(before.version);
  });

  test("a refused action says where the task is and when it works", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "ready");
    const why = (name: string, object: Awaited<ReturnType<typeof getTask>>) =>
      registry
        .actionDefinition("dev", name, object.type)
        ?.why?.(object, { store });
    expect(await why("merge", await getTask(store, task.id))).toBe(
      "T-0001-one is ready; dev:merge works once it has run and waits for you",
    );
  });

  test("priority on a plan whose auto level is off says the scheduler will not start it", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work", auto: "off" });
    const run = await registry.runAction("dev/priority", { level: "P1" }, {
      object: await getPlan(store, plan.id),
      actor: ACTOR,
    });
    expect(run.value).toBe(
      "P-0001-work has auto off: the scheduler does not start its tasks; run operad dev:auto P-0001-work --level run",
    );
    await registry.runAction("dev/auto", { level: "merge" }, {
      object: await getPlan(store, plan.id),
      actor: ACTOR,
    });
    const quiet = await registry.runAction("dev/priority", { level: "P2" }, {
      object: await getPlan(store, plan.id),
      actor: ACTOR,
    });
    expect(quiet.value).toBeUndefined();
  });

  test("reject appends the owner's rework before answering", async () => {
    const answers: [string, string | undefined][] = [];
    const { store, registry, repository } = await setup(undefined, (_runId, choice, note) => {
      answers.push([choice, note]);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting");

    await registry.runAction(
      "dev/reject",
      { note: "cover the concurrent writers" },
      {
        object: await getTask(store, task.id),
        runId: "run-1",
        actor: ACTOR,
      },
    );
    expect(answers).toEqual([["reject", "cover the concurrent writers"]]);
    const after = taskData((await getTask(store, task.id)).data);
    expect(after.brief).toContain("## Rework 1 (owner)");
    expect(after.brief).toContain("cover the concurrent writers");
  });

  test("rework answers the wait with the choice rework and the note", async () => {
    const answers: [string, string | undefined][] = [];
    const { store, registry, repository } = await setup(undefined, (_runId, choice, note) => {
      answers.push([choice, note]);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting");

    await registry.runAction(
      "dev/rework",
      { note: "cover the concurrent writers" },
      { object: await getTask(store, task.id), runId: "run-1", actor: ACTOR },
    );
    expect(answers).toEqual([["rework", "cover the concurrent writers"]]);
  });

  test("every person wait of the dev flow accepts rework and routes it like reject", async () => {
    const flow = (await import("../../flows/dev.flow.ts")).default as unknown;
    const waits = JSON.parse(JSON.stringify(flow)) as {
      steps: { id: string; kind: string; choices?: string[]; params?: { choices?: string[] }; next?: Record<string, string> }[];
    };
    const people = waits.steps.filter(
      (node) => node.kind === "wait_person" && !isWorkQuestionWait(node.id),
    );
    expect(people.length).toBeGreaterThan(0);
    for (const node of people) {
      expect(node.choices ?? node.params?.choices).toContain("rework");
      expect(node.next?.rework).toBe(node.next?.reject);
    }
  });

  test("merge and reject refuse a running task", async () => {
    const answers: string[] = [];
    const { store, registry, repository } = await setup(undefined, (_runId, choice) => {
      answers.push(choice);
    });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "running");
    const object = await getTask(store, task.id);

    const pending = await registry.pending([
      { runId: "run-1", object: { type: "task", id: task.id } },
    ]);
    const names = pending[0]?.actions.map((action) => action.action) ?? [];
    expect(names).not.toContain("merge");
    expect(names).not.toContain("reject");

    await expect(
      registry.runAction("dev/merge", {}, { object, runId: "run-1", actor: ACTOR }),
    ).rejects.toThrow("T-0001-one is running; dev:merge works once it waits for you");
    await expect(
      registry.runAction(
        "dev/reject",
        { note: "no" },
        { object, runId: "run-1", actor: ACTOR },
      ),
    ).rejects.toThrow("T-0001-one is running; dev:reject works once it waits for you");
    expect(answers).toEqual([]);
  });

  test("merge and reject refuse an unknown task and a wait without a run", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting");
    const object = await getTask(store, task.id);

    await expect(
      registry.runAction("dev/merge", {}, { object, actor: ACTOR }),
    ).rejects.toThrow(/T-0001-one is not waiting for an answer now/);
    await expect(
      registry.runAction(
        "dev/reject",
        { note: "no" },
        { object, actor: ACTOR },
      ),
    ).rejects.toThrow(/T-0001-one is not waiting for an answer now/);
    await expect(
      registry.runAction("dev/merge", {}, {
        object: { type: "task", id: "T-9999-nope", data: {} },
        runId: "run-1",
        actor: ACTOR,
      }),
    ).rejects.toThrow(/no task/);
  });

  test("concurrency sets the plan's count and the view shows it", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    for (const count of [1, 2, 16]) {
      await registry.runAction(
        "dev/concurrency",
        { count },
        { object: await getPlan(store, plan.id), actor: ACTOR },
      );
      expect(planData((await getPlan(store, plan.id)).data).concurrency).toBe(count);
    }
    expect(planViews.row(await getPlan(store, plan.id)).note).toContain("// 16");
  });

  test("concurrency refuses 0, 17, a fraction and a string and leaves the plan alone", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const object = await getPlan(store, plan.id);
    await expect(
      registry.runAction("dev/concurrency", { count: 0 }, { object, actor: ACTOR }),
    ).rejects.toThrow(/count: must be at least 1/);
    await expect(
      registry.runAction("dev/concurrency", { count: 17 }, { object, actor: ACTOR }),
    ).rejects.toThrow(/count: must be at most 16/);
    await expect(
      registry.runAction("dev/concurrency", { count: 1.5 }, { object, actor: ACTOR }),
    ).rejects.toThrow(/count/);
    await expect(
      registry.runAction("dev/concurrency", { count: "3" }, { object, actor: ACTOR }),
    ).rejects.toThrow(/count/);
    await expect(
      registry.runAction("dev/concurrency", {}, { object, actor: ACTOR }),
    ).rejects.toThrow(/args\.count: is required/);
    expect(planData((await getPlan(store, plan.id)).data).concurrency).toBe(1);
    const action = registry
      .actions()
      .find((candidate) => candidate.name === "dev:concurrency");
    expect(JSON.stringify(action?.args)).toContain("16");
  });

  test("concurrency is refused on a cancelled plan", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    await registry.runAction("dev/cancel", {}, { object: await getPlan(store, plan.id), actor: ACTOR });
    const object = await getPlan(store, plan.id);
    await expect(
      registry.runAction("dev/concurrency", { count: 2 }, { object, actor: ACTOR }),
    ).rejects.toThrow(/cancelled|not cancelled/);
    expect(planData((await getPlan(store, plan.id)).data).concurrency).toBe(1);
  });

  test("concurrency is refused on a finished plan", async () => {
    const { store, registry, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const current = await getPlan(store, plan.id);
    await store.put(
      current.type,
      current.id,
      { ...current.data, status: "confirmed", taskCount: 2, mergedCount: 1, cancelledCount: 1 },
      "test:finish",
    );
    const object = await getPlan(store, plan.id);
    expect(planState(planData(object.data))).toBe("finished");
    await expect(
      registry.runAction("dev/concurrency", { count: 2 }, { object, actor: ACTOR }),
    ).rejects.toThrow(/finished/);
    await expect(setConcurrency(store, plan.id, 2)).rejects.toThrow(/finished/);
    expect(planData((await getPlan(store, plan.id)).data).concurrency).toBe(1);
  });

  test("addPlan takes a concurrency and refuses one out of range", async () => {
    const { store, repository } = await setup();
    const plan = await addPlan(store, { repository, slug: "wide", title: "Wide", concurrency: 4 });
    expect(planData(plan.data).concurrency).toBe(4);
    await expect(
      addPlan(store, { repository, slug: "bad", title: "Bad", concurrency: 17 }),
    ).rejects.toThrow(/1 to 16/);
  });

  /**
   * Leaves two queued tasks and the result of a batch whose leader already
   * pushed, as a cancel finds them. Returns the task ids.
   */
  async function pushedBatch() {
    const root = await tempRoot();
    const repositoryPath = await makeGitRepository(root);
    const store = storeAt(root);
    const registry = new PluginRegistry([createChatPlugin(), plugin], { store, storeRoot: store.root, home: root });
    const repository = await addRepository(store, { path: repositoryPath });
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const one = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    const two = await addTask(store, { plan: plan.id, slug: "two", title: "Two" });
    await registry.runAction("dev/confirm", {}, { object: await getPlan(store, plan.id), actor: ACTOR });
    const name = taskData((await getTask(store, one.id)).data).repository;
    const directory = integrationQueueDirectory(root, {
      name,
      path: realpathSync(repositoryPath),
    });
    mkdirSync(directory, { recursive: true });
    const ids = [one.id, two.id].map((id) => id.slice(id.indexOf("/") + 1));
    ids.forEach((task, index) => {
      writeFileSync(
        join(directory, `t-${task}.json`),
        JSON.stringify({
          seq: index + 1,
          task,
          run: `run-${index}`,
          pid: process.pid,
          verified: "abc",
          message: "m",
        }),
      );
    });
    const [leader, follower] = ids;
    writeFileSync(
      join(directory, `c-${leader}.json`),
      JSON.stringify({ leader, members: [follower] }),
    );
    writeFileSync(
      join(directory, `r-${leader}.json`),
      JSON.stringify({
        base: "b",
        head: "h",
        state: "pushed",
        members: ids.map((task) => ({ task, sha: "s" })),
      }),
    );
    return { store, registry, plan, one, two, ids, root };
  }

  test("cancel of a plan says which tasks a batch had already pushed (T-0440)", async () => {
    const { store, registry, plan, ids } = await pushedBatch();
    const run = await registry.runAction("dev/cancel", {}, {
      object: await getPlan(store, plan.id),
      actor: ACTOR,
    });
    expect(run.value).toBe(`${ids.join(", ")} merged before the cancel and stays merged`);
  });

  test("a cancel called without the home does not look at the integration queue (T-0440)", async () => {
    const { store, one } = await pushedBatch();
    // The store sits at <home>/store, as the default one does; no guess is made.
    const cancelled = await cancelTask(store, one.id);
    expect(cancelled.alreadyMerged).toBeUndefined();
    expect(taskData((await getTask(store, one.id)).data).phase).toBe("cancelled");
  });
});
