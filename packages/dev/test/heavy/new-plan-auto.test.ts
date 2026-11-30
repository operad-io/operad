// The auto level a new plan starts at (ADR 0002 D4).

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createChatPlugin } from "@operad-io/chat";
import { PluginRegistry } from "@operad-io/engine";
import poolPlugin from "@operad-io/pool";
import { createShellPlugin } from "@operad-io/shell";
import { createPlan } from "../../src/commands.ts";
import plugin from "../../src/index.ts";
import { planData } from "../../src/model.ts";
import { addPlan, addRepository, addTask, confirmPlan, getPlan } from "../../src/service.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

async function setup() {
  const root = await tempRoot();
  const path = await makeGitRepository(root);
  const store = storeAt(root);
  const registry = new PluginRegistry([createChatPlugin(), plugin, poolPlugin, createShellPlugin()], {
    home: root,
    cwd: path,
    store,
    storeRoot: store.root,
  });
  const repository = await addRepository(store, { path });
  const setDevJson = (settings: Readonly<Record<string, unknown>>): void => {
    writeFileSync(join(path, ".operad", "dev.json"), `${JSON.stringify({ name: repository.name, ...settings })}\n`);
  };
  /** Adds a task, confirms the plan and answers what one tick starts. */
  const confirmAndTick = async (plan: string) => {
    const task = await addTask(store, { plan, slug: "task", title: "Task" });
    await confirmPlan(store, plan);
    await registry.tick();
    return { task: task.id, started: registry.takeStartedRuns().map((run) => run.object?.id) };
  };
  const autoOf = async (plan: string) => planData((await getPlan(store, plan)).data).auto;
  return { store, repository, setDevJson, confirmAndTick, autoOf };
}

describe("a new plan's auto level", () => {
  test("is run, and confirming the plan starts its task", async () => {
    const s = await setup();
    const plan = await createPlan(s.store, { repository: s.repository, title: "New" });
    expect(await s.autoOf(plan.id)).toBe("run");
    const { task, started } = await s.confirmAndTick(plan.id);
    expect(started).toEqual([task]);
  });

  test("is off in a repository whose dev.json says so, and confirming starts nothing", async () => {
    const s = await setup();
    s.setDevJson({ autoDefault: "off" });
    const plan = await createPlan(s.store, { repository: s.repository, title: "New" });
    expect(await s.autoOf(plan.id)).toBe("off");
    expect((await s.confirmAndTick(plan.id)).started).toEqual([]);
  });

  test("a plan already made keeps its level", async () => {
    const s = await setup();
    const plan = await addPlan(s.store, { repository: s.repository, slug: "old", title: "Old", auto: "off" });
    s.setDevJson({ autoDefault: "run" });
    expect((await s.confirmAndTick(plan.id)).started).toEqual([]);
    expect(await s.autoOf(plan.id)).toBe("off");
  });
});
