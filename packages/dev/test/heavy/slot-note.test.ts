import { createShellPlugin } from "@operad-io/shell";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PluginRegistry } from "@operad-io/engine";
import poolPlugin from "@operad-io/pool";
import { createChatPlugin } from "@operad-io/chat";
import plugin from "../../src/index.ts";
import { addPlan, addRepository, addTask, confirmPlan, getPlan, getTask, setAuto } from "../../src/service.ts";
import { taskViews } from "../../src/views.ts";
import { idOfKey, planData, storeKey } from "../../src/model.ts";
import { schedulerTestHooks } from "../../src/schedule.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot, setTaskPhase } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(() => {
  schedulerTestHooks.write = undefined;
});
guardLockHandles();

async function setup(
  concurrency: number,
  withPool = true,
  extra: Readonly<Record<string, unknown>> = {},
) {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = storeAt(root);
  const registry = new PluginRegistry(
    withPool ? [createChatPlugin(), plugin, poolPlugin, createShellPlugin()] : [createChatPlugin(), plugin, createShellPlugin()],
    { home: root, cwd: repositoryPath, store, storeRoot: store.root },
  );
  const repository = await addRepository(store, { path: repositoryPath });
  writeFileSync(
    join(repositoryPath, ".operad", "dev.json"),
    `${JSON.stringify({ name: repository.name, concurrency, ...extra })}\n`,
  );
  schedulerTestHooks.write = () => undefined;
  return { store, registry, repository };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function plan(fixture: Fixture, slug: string, concurrency: number, tasks: readonly string[]) {
  const made = await addPlan(fixture.store, {
    repository: fixture.repository,
    slug,
    title: slug,
  });
  await setAuto(fixture.store, made.id, "run");
  const data = planData((await getPlan(fixture.store, made.id)).data);
  await fixture.store.put("plan", made.id, { ...data, concurrency }, "test");
  const keys: string[] = [];
  for (const task of tasks) {
    keys.push((await addTask(fixture.store, { plan: made.id, slug: task, title: task })).id);
  }
  await confirmPlan(fixture.store, made.id);
  return Object.assign(keys, { planKey: made.id });
}

async function note(fixture: Fixture, key: string): Promise<string> {
  return taskViews.row(await getTask(fixture.store, key)).note ?? "";
}

describe("a ready task says what holds it back", () => {
  test("the plan's slot names the running task and then how many more", async () => {
    const fixture = await setup(5);
    const [first, second, third] = await plan(fixture, "p", 1, ["a", "b", "c"]);
    if (first === undefined || second === undefined || third === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, second)).toBe(
      `$0.00 · waiting for the plan's slot (${idOfKey(first)})`,
    );
    expect(await note(fixture, first)).not.toContain("slot");

    await setTaskPhase(fixture.store, first, "merged");
    await fixture.registry.tick();
    expect(await note(fixture, third)).toBe(
      `$0.00 · waiting for the plan's slot (${idOfKey(second)})`,
    );
    expect(await note(fixture, second)).not.toContain("slot");
  });

  test("several holders: the first, then and N more", async () => {
    const fixture = await setup(5);
    const [a, b, c] = await plan(fixture, "p", 2, ["a", "b", "c"]);
    if (a === undefined || b === undefined || c === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, c)).toBe(
      `$0.00 · waiting for the plan's slot (${idOfKey(a)} and 1 more)`,
    );
  });

  test("the repository's slot is named when the plan has room", async () => {
    const fixture = await setup(1);
    const [first] = await plan(fixture, "one", 3, ["a"]);
    const [second] = await plan(fixture, "two", 3, ["b"]);
    if (first === undefined || second === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    const waiting = (await note(fixture, first)).includes("slot") ? first : second;
    const holder = waiting === first ? second : first;
    expect(await note(fixture, waiting)).toBe(
      `$0.00 · waiting for the repository's slot (${idOfKey(holder)})`,
    );
    expect(await note(fixture, holder)).not.toContain("slot");
  });

  test("the workers are named as the limit when the concurrency would allow more", async () => {
    const fixture = await setup(2, true, {
      workers: { pi: { use: "pi/agent", count: 1 } },
      pools: { default: ["pi"] },
    });
    const [first, second] = await plan(fixture, "p", 3, ["a", "b"]);
    if (first === undefined || second === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, second)).toBe(
      `$0.00 · waiting for the default pool's slot (worker count 1; ${idOfKey(first)})`,
    );
    const pending = await fixture.registry.standing();
    const workers = pending.find((item) => item.id === `workers:${fixture.repository.name}`);
    expect(workers?.prompt).toContain(`waiting for the default pool's slot (worker count 1; ${idOfKey(first)})`);
  });

  test("an unset concurrency does not make the workers a second limit to report", async () => {
    const fixture = await setup(2, true, {
      workers: { pi: { use: "pi/agent", count: 1 } },
      pools: { default: ["pi"] },
    });
    writeFileSync(
      join(fixture.repository.path, ".operad", "dev.json"),
      JSON.stringify({
        name: fixture.repository.name,
        workers: { pi: { use: "pi/agent", count: 1 } },
        pools: { default: ["pi"] },
      }),
    );
    const [first, second] = await plan(fixture, "p", 3, ["a", "b"]);
    if (first === undefined || second === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, second)).toBe(
      `$0.00 · waiting for the repository's slot (${idOfKey(first)})`,
    );
    const pending = await fixture.registry.standing();
    expect(pending.find((item) => item.id === `workers:${fixture.repository.name}`)).toBeUndefined();
  });

  test("a pool concurrency below its worker count names the pool, not the repository", async () => {
    const fixture = await setup(2, true, {
      workers: { pi: { use: "pi/agent", count: 3 } },
      pools: { default: { workers: ["pi"], concurrency: 1 } },
    });
    writeFileSync(
      join(fixture.repository.path, ".operad", "dev.json"),
      JSON.stringify({
        name: fixture.repository.name,
        workers: { pi: { use: "pi/agent", count: 3 } },
        pools: { default: { workers: ["pi"], concurrency: 1 } },
      }),
    );
    const [first, second] = await plan(fixture, "p", 3, ["a", "b"]);
    if (first === undefined || second === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, second)).toBe(
      `$0.00 · waiting for the default pool's slot (${idOfKey(first)})`,
    );
  });

  test("pending finds worker-limited tasks by their record, not by the note's words", async () => {
    const fixture = await setup(1);
    await fixture.store.put(
      "task",
      storeKey(fixture.repository.name, "T-0042-fake"),
      {
        repository: fixture.repository.name,
        plan: storeKey(fixture.repository.name, "P-0001-fake"),
        title: "Fake",
        brief: "",
        after: [],
        phase: "ready",
        attempts: 0,
        run: null,
        slotHeld: "waiting for the default pool's slot (worker count 9; T-0001)",
      },
      "test",
    );
    const pending = await fixture.registry.standing();
    expect(pending.find((item) => item.id === `workers:${fixture.repository.name}`)).toBeUndefined();
  });

  test("a ready task of a paused plan says the plan is paused", async () => {
    const fixture = await setup(2);
    const keys = await plan(fixture, "p", 2, ["a"]);
    const task = keys[0];
    if (task === undefined) throw new Error("tasks");
    const stored = await getPlan(fixture.store, keys.planKey);
    await fixture.store.put("plan", stored.id, { ...planData(stored.data), status: "paused" }, "test");
    await fixture.registry.tick();
    expect(await note(fixture, task)).toBe("$0.00 · waiting for the plan to resume");
  });

  test("a missing plugin is named", async () => {
    const fixture = await setup(2, false);
    const [task] = await plan(fixture, "p", 2, ["a"]);
    if (task === undefined) throw new Error("tasks");
    await fixture.registry.tick();
    expect(await note(fixture, task)).toBe("$0.00 · waiting for plugin pool");
  });
});
