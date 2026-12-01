import { afterAll, afterEach, expect, test } from "bun:test";
import type { ObjectRef } from "@operad-io/engine";
import { gitStateOf, gitStateTestHooks } from "../../src/git-state.ts";
import { addPlan, addRepository, addTask, cancelPlan, cancelTask, confirmPlan, confirmTask, editTaskBrief, getPlan, refreshPlanCounts, setAuto, setFlowNote, setPriority, updateTask } from "../../src/service.ts";
import {
  PRIORITIES,
  allFactsOf,
  idOfKey,
  listAll,
  type AutoMode,
  type TaskPhase,
} from "../../src/model.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot, setTaskPhase, addRework, rebuildObjects, liveObjects } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(() => {
  gitStateTestHooks.readyFolder = undefined;
});
guardLockHandles();

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const PHASES: readonly TaskPhase[] = [
  "proposed",
  "ready",
  "running",
  "review",
  "waiting",
  "merged",
  "cancelled",
];
const AUTOS: readonly AutoMode[] = ["off", "run", "merge"];
const SLUGS = ["alpha", "beta", "gamma", "delta", "epsilon"];

test("a flow hold that cleared leaves no waiting note in the rebuilt history", async () => {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = storeAt(root);
  const repository = await addRepository(store, { path: repositoryPath });
  const plan = await addPlan(store, { repository, slug: "alpha", title: "Alpha", request: "" });
  const task = await addTask(store, { plan: plan.id, slug: "beta", title: "Beta", brief: "do it" });
  await confirmPlan(store, plan.id);
  const rebuilt = (key: string) => rebuildObjects(store.facts()).get(key);

  await setFlowNote(store, task.id, { held: "no flow \"fast\"" });
  await refreshPlanCounts(store, await getPlan(store, plan.id));
  expect(rebuilt(`plan:${plan.id}`)).toHaveProperty("flowHeld", "no flow \"fast\"");

  await setFlowNote(store, task.id, {});
  await refreshPlanCounts(store, await getPlan(store, plan.id));
  expect(rebuilt(`plan:${plan.id}`)?.flowHeld).toBeUndefined();
  expect(rebuilt(`task:${task.id}`)?.flowHeld).toBeUndefined();
  expect(rebuildObjects(store.facts())).toEqual(await liveObjects(store));
});

test("2 000 random operations rebuild from history every time", async () => {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = storeAt(root);
  // The objects this process wrote since the last check.
  const written = new Map<string, ObjectRef>();
  store.subscribe((object) => written.set(`${object.type}:${object.id}`, object));
  const rebuilt = new Map<string, Record<string, unknown>>();
  const repository = await addRepository(store, { path: repositoryPath });
  // Git is asked once. Each plan and task would start it again, which is most
  // of this test's time and none of what it checks.
  expect(gitStateOf(repository.path).state).toBe("ready");
  gitStateTestHooks.readyFolder = repository.path;
  const randomOf = random(0x5eed);
  const pick = <T,>(items: readonly T[]): T | undefined =>
    items[Math.floor(randomOf() * items.length)];
  const plans: string[] = [];
  const tasks: string[] = [];

  for (let step = 0; step < 2000; step += 1) {
    const operation = Math.floor(randomOf() * 14);
    try {
      if (operation === 0) {
        const plan = await addPlan(store, {
          repository,
          slug: pick(SLUGS) ?? "alpha",
          title: `Plan ${step}`,
          request: `request ${step}`,
        });
        plans.push(plan.id);
      } else if (operation === 1 && plans.length > 0) {
        const plan = pick(plans);
        if (plan !== undefined) {
          const task = await addTask(store, {
            plan,
            slug: pick(SLUGS) ?? "alpha",
            title: `Task ${step}`,
            brief: `brief ${step}`,
          });
          tasks.push(task.id);
        }
      } else if (operation === 2 && tasks.length > 0) {
        const id = pick(tasks);
        if (id !== undefined) {
          await updateTask(store, id, { title: `Title ${step}` }).catch(() => undefined);
        }
      } else if (operation === 3 && tasks.length > 0) {
        const id = pick(tasks);
        if (id !== undefined) {
          await addRework(store, id, "review", `rework ${step}`).catch(
            () => undefined,
          );
        }
      } else if (operation === 4 && plans.length > 0) {
        const id = pick(plans);
        if (id !== undefined) {
          await confirmPlan(store, id).catch(() => undefined);
        }
      } else if (operation === 5 && tasks.length > 0) {
        const id = pick(tasks);
        if (id !== undefined) {
          await confirmTask(store, id).catch(() => undefined);
        }
      } else if (operation === 6 && plans.length > 0) {
        const id = pick(plans);
        const auto = pick(AUTOS);
        if (id !== undefined && auto !== undefined) {
          await setAuto(store, id, auto).catch(() => undefined);
        }
      } else if (operation === 7 && plans.length > 0) {
        const id = pick(plans);
        const priority = pick(PRIORITIES);
        if (id !== undefined && priority !== undefined) {
          await setPriority(store, id, priority).catch(() => undefined);
        }
      } else if (operation === 8 && tasks.length > 0) {
        const id = pick(tasks);
        const phase = pick(PHASES);
        if (id !== undefined && phase !== undefined) {
          await setTaskPhase(store, id, phase).catch(() => undefined);
        }
      } else if (operation === 9 && tasks.length > 0) {
        const id = pick(tasks);
        if (id !== undefined) {
          await cancelTask(store, id).catch(() => undefined);
        }
      } else if (operation === 10 && plans.length > 0) {
        const id = pick(plans);
        if (id !== undefined) {
          await cancelPlan(store, id).catch(() => undefined);
        }
      } else if (operation === 11 && tasks.length > 0) {
        const id = pick(tasks);
        if (id !== undefined) {
          await editTaskBrief(store, id, `body ${step}`).catch(() => undefined);
        }
      } else if (operation === 12 && tasks.length > 0) {
        const target = pick(tasks);
        const after = pick(tasks);
        if (target !== undefined && after !== undefined) {
          await updateTask(store, target, { after: [idOfKey(after)] }).catch(
            () => undefined,
          );
        }
      } else if (operation === 13 && plans.length > 0) {
        await listAll(store, "plan");
      }
    } catch {
      // A refused operation leaves the objects as they were.
    }

    // An object nothing wrote has the history it had at the last check, so
    // only the written ones are rebuilt; every object is still compared.
    for (const object of written.values()) {
      for (const [key, value] of rebuildObjects(await allFactsOf(store, object))) {
        rebuilt.set(key, value);
      }
    }
    written.clear();
    expect(rebuilt).toEqual(await liveObjects(store));
  }

  // The whole history in append order, with no help from the notices above.
  expect(rebuildObjects(store.facts())).toEqual(await liveObjects(store));

  expect(plans.length).toBeGreaterThan(0);
  expect(tasks.length).toBeGreaterThan(0);
});
