import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createViews,
  listPending,
  openLog,
  PluginRegistry,
  type PendingItem,
  type StepContext,
} from "@operad-io/engine";
import { createChatPlugin } from "@operad-io/chat";
import plugin from "../../src/index.ts";
import { saveTaskGuarded } from "../../src/steps.ts";
import { trackFlakyTests } from "../../src/flaky.ts";
import { repositoryMark } from "../../src/marks.ts";
import { idOfKey, listAll, planData, repositoryData, taskData } from "../../src/model.ts";
import { addPlan, addRepository, addTask, cancelPlan, cancelTask, confirmPlan, confirmTask } from "../../src/service.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot, setTaskPhase } from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

const TEST = "widget > keeps its shape";
const FILE = "packages/widget/test/shape.test.ts";

async function setup() {
  const root = await tempRoot();
  const path = await makeGitRepository(root);
  const store = storeAt(root);
  const repository = await addRepository(store, { path, name: "demo" });
  const plan = await addPlan(store, { repository, slug: "main", title: "Main" });
  await addTask(store, { plan: plan.id, slug: "first", title: "First" });
  await confirmPlan(store, plan.id);
  const registry = new PluginRegistry([createChatPlugin(), plugin], {
    home: root,
    cwd: path,
    store,
    storeRoot: store.root,
  });
  const log = openLog({ path: join(store.root, "log", "log.sqlite") });
  const views = createViews({ registry, store, log, cwd: path });
  const items = (): Promise<readonly PendingItem[]> => listPending(log, registry, undefined, views);
  const proposed = async () =>
    (await items()).filter((item) => item.kind === "standing" && item.object?.startsWith("task:"));
  const planRow = async () => (await views.get(`plan:${plan.id}`)).row;
  closers.push(async () => {
    views.close();
    await log.close();
    store.close();
  });
  return { root, path, store, repository, plan, registry, log, views, items, proposed, planRow };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/**
 * Writes an object row as a process that opened the store before the index did:
 * the object changes and its index rows stay where they were. A store open
 * across the index's first build does this (T-0954).
 */
function writeWithoutIndex(
  s: Setup,
  type: string,
  id: string,
  data: Record<string, unknown>,
  version: number,
): void {
  const database = new Database(join(s.store.root, "plugins.sqlite"));
  try {
    database
      .query(
        "UPDATE objects SET data = ?, version = ?, cause = ?, at = ? WHERE type = ? AND id = ?",
      )
      .run(JSON.stringify(data), version, "dev:task-cancel", Date.now(), type, id);
  } finally {
    database.close();
  }
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function flakyTask(s: Setup): Promise<string> {
  const logPath = join(s.root, "flaky.log");
  writeFileSync(
    logPath,
    [`${FILE}:`, `(fail) ${TEST} [3.20ms]`, `===== rerun of failed test: ${TEST} =====`, `${FILE}:`, `(pass) ${TEST} [1.00ms]`, ""].join("\n"),
  );
  await trackFlakyTests({
    store: s.store,
    repository: s.repository,
    taskId: "T-0001-a",
    names: [TEST],
    log: logPath,
    threshold: 1,
    secrets: [],
    flakyPlan: undefined,
  });
  const found = (await listAll(s.store, "task")).filter((object) =>
    taskData(object.data).title.startsWith("Fix the flaky test"),
  );
  expect(found).toHaveLength(1);
  return found[0]?.id ?? "";
}

describe("a proposed task is pending", () => {
  test("a task added by `task add` is pending with confirm and cancel, drawn waiting, and leaves on confirm", async () => {
    const s = await setup();
    expect(await s.proposed()).toEqual([]);
    expect((await s.planRow()).mark).toBe("todo");

    const task = await addTask(s.store, { plan: s.plan.id, slug: "second", title: "Second" });
    const items = await s.proposed();
    expect(items).toHaveLength(1);
    expect(items[0]?.object).toBe(`task:${task.id}`);
    expect(items[0]?.actions).toEqual([
      { plugin: "dev", action: "confirm" },
      { plugin: "dev", action: "cancel" },
    ]);
    // The lead added it, so no channel block is due for it.
    expect(items[0]?.announce).toBe(false);
    expect(items[0]?.row?.mark).toBe("proposed");
    expect(items[0]?.row?.waiting).toBe(true);
    const row = (await s.views.get(`task:${task.id}`)).row;
    expect(row.waiting).toBe(true);
    expect(row.mark).toBe("proposed");

    const plan = await s.planRow();
    expect(plan.mark).toBe("waiting");
    expect(plan.note).toContain("1 waiting");

    await confirmTask(s.store, task.id);
    expect(await s.proposed()).toEqual([]);
    const after = await s.planRow();
    expect(after.mark).toBe("todo");
    expect(after.note).not.toContain("waiting");
    expect(planData((await s.store.get("plan", s.plan.id))?.data ?? {}).waitingCount).toBe(0);
  });

  test("a task cancelled by a store opened before the index leaves pending on the next read", async () => {
    const s = await setup();
    const task = await addTask(s.store, { plan: s.plan.id, slug: "second", title: "Second" });
    expect(await s.proposed()).toHaveLength(1);

    const current = await s.store.get("task", task.id);
    if (current === undefined) throw new Error("the task was not stored");
    const data: Record<string, unknown> = {
      ...current.data,
      phase: "cancelled",
      run: null,
      claim: null,
    };
    delete data.state;
    writeWithoutIndex(s, "task", task.id, data, current.version + 1);

    expect(await s.proposed()).toEqual([]);
    expect(
      (await listAll(s.store, "task", { phase: "cancelled" })).map((object) => object.id),
    ).toContain(task.id);
  });

  test("a draft plan leaves pending when it is cancelled", async () => {
    const s = await setup();
    const draft = await addPlan(s.store, { repository: s.repository, slug: "draft", title: "Draft" });
    await addTask(s.store, { plan: draft.id, slug: "one", title: "One" });
    const shown = async () =>
      (await s.items()).filter((item) => item.object === `plan:${draft.id}`);
    expect(await shown()).toHaveLength(1);

    await cancelPlan(s.store, draft.id);
    expect(await shown()).toEqual([]);
  });

  test("a task leaves its old phase filter when cancelled from ready or paused", async () => {
    const s = await setup();
    const task = (await listAll(s.store, "task"))[0];
    if (task === undefined) throw new Error("no task");
    for (const phase of ["ready", "paused"] as const) {
      await setTaskPhase(s.store, task.id, phase);
      expect(
        (await listAll(s.store, "task", { phase })).map((object) => object.id),
      ).toContain(task.id);
      await cancelTask(s.store, task.id);
      expect(await listAll(s.store, "task", { phase })).toEqual([]);
      expect(
        (await listAll(s.store, "task", { phase: "cancelled" })).map((object) => object.id),
      ).toContain(task.id);
    }
  });

  test("a task opened by the flaky detector is pending and leaves on cancel", async () => {
    const s = await setup();
    const id = await flakyTask(s);
    const items = await s.proposed();
    expect(items.map((item) => item.object)).toEqual([`task:${id}`]);
    expect(items[0]?.actions).toEqual([
      { plugin: "dev", action: "confirm" },
      { plugin: "dev", action: "cancel" },
    ]);
    expect(items[0]?.prompt).toContain("proposed by dev");
    // dev opened it, so the channel tells the lead.
    expect(items[0]?.announce).toBeUndefined();
    const flakyPlan = (await s.views.get(`plan:${taskData((await s.store.get("task", id))?.data ?? {}).repository}/${taskData((await s.store.get("task", id))?.data ?? {}).plan}`)).row;
    expect(flakyPlan.mark).toBe("waiting");
    await cancelTask(s.store, id);
    expect(await s.proposed()).toEqual([]);
    expect((await s.views.get(`plan:${taskData((await s.store.get("task", id))?.data ?? {}).repository}/${taskData((await s.store.get("task", id))?.data ?? {}).plan}`)).row.waiting).toBe(false);
  });

  test("a task waiting at a stop also turns the plan row waiting", async () => {
    const s = await setup();
    const first = (await listAll(s.store, "task"))[0];
    await setTaskPhase(s.store, first?.id ?? "", "waiting");
    expect((await s.planRow()).mark).toBe("waiting");
    await setTaskPhase(s.store, first?.id ?? "", "running");
    expect((await s.planRow()).mark).toBe("running");
  });

  test("a draft plan keeps its own mark and note", async () => {
    const s = await setup();
    const draft = await addPlan(s.store, { repository: s.repository, slug: "draft", title: "Draft" });
    await addTask(s.store, { plan: draft.id, slug: "one", title: "One" });
    const row = (await s.views.get(`plan:${draft.id}`)).row;
    expect(row.mark).toBe("proposed");
    expect(row.note).not.toContain("waiting");
    // Its tasks wait with it: one item for the plan, which confirm and cancel act on.
    const items = await s.proposed();
    expect(items).toHaveLength(0);
    const planItems = (await s.items()).filter((item) => item.object === `plan:${draft.id}`);
    expect(planItems).toHaveLength(1);
    expect(planItems[0]?.actions).toContainEqual({ plugin: "dev", action: "confirm" });
    expect(planItems[0]?.actions).toContainEqual({ plugin: "dev", action: "cancel" });
    expect(planItems[0]?.covers).toHaveLength(1);
    await confirmPlan(s.store, draft.id);
    expect((await s.items()).filter((item) => item.object === `plan:${draft.id}`)).toEqual([]);
    expect(idOfKey(draft.id)).toBeTruthy();
  });
});

describe("an integrating task counts as running, not as waiting for a person", () => {
  async function rows(s: Setup) {
    // The scheduler's own tick recounts the plan; the plan write refreshes the repository.
    await s.registry.tick();
    return {
      plan: (await s.views.get(`plan:${s.plan.id}`)).row,
      repository: {
        mark: repositoryMark(repositoryData((await s.store.get("repo", "demo"))?.data ?? {})),
      },
    };
  }

  async function waitingTask(s: Setup, integrating: boolean): Promise<void> {
    const task = (await listAll(s.store, "task"))[0];
    if (task === undefined) throw new Error("no task");
    const data = taskData(task.data);
    const ctx = { store: s.store, runId: "run-1", params: null, home: s.root } as unknown as StepContext;
    // The write the integrate step makes, with its claim check and repository lock.
    const written = await saveTaskGuarded(
      ctx,
      task.id,
      {
        ...data,
        phase: "waiting",
        run: integrating ? "run-1" : null,
        attempt: {
          number: 1,
          review: { result: "passed" },
          ...(integrating ? { integrating: "run-1" } : {}),
        },
      },
      "dev:integrate",
    );
    if (!written) throw new Error("the guarded write was refused");
  }

  test("integrating: running marks and no waiting note", async () => {
    const s = await setup();
    await waitingTask(s, true);
    const { plan, repository } = await rows(s);
    expect(plan.mark).toBe("running");
    expect(plan.note ?? "").not.toContain("waiting");
    expect(repository.mark).toBe("running");
  });

  test("ready to merge with auto off: the plan waits", async () => {
    const s = await setup();
    await waitingTask(s, false);
    const { plan, repository } = await rows(s);
    expect(plan.mark).toBe("waiting");
    expect(plan.note).toContain("1 waiting");
    expect(repository.mark).not.toBe("running");
  });
});
