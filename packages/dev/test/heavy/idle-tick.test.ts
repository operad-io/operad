import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { PluginRegistry, SqlitePluginStore } from "@operad-io/engine";
import { createChatPlugin } from "@operad-io/chat";
import poolPlugin from "@operad-io/pool";
import { createShellPlugin } from "@operad-io/shell";
import plugin, {
  addPlan,
  addRepository,
  formatId,
  idOfKey,
  storeKey,
} from "../../src/index.ts";
import {
  cleanupTempRoots,
  guardLockHandles,
  makeGitRepository,
  tempRoot,
} from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

const LIST_SCAN =
  "SELECT type, id, version, cause, at FROM objects WHERE type = ? ORDER BY id";

/** A brief of 10-50 KB, so every task row has overflow pages after its data. */
function briefFor(index: number): string {
  const size = 10_240 + ((index * 7919) % 40_960);
  return `# Task ${index}\n\n${"idle fixture line\n".repeat(Math.ceil(size / 18)).slice(0, size)}`;
}

test("an idle tick of the dev plugin issues no object list scan", async () => {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const queries: string[] = [];
  const store = new SqlitePluginStore({
    root: join(root, "store"),
    follow: false,
    onQuery: (sql) => queries.push(sql),
  });
  try {
    const registry = new PluginRegistry(
      [createChatPlugin(), plugin, poolPlugin, createShellPlugin()],
      { home: root, cwd: repositoryPath, store, storeRoot: store.root },
    );
    const repository = await addRepository(store, { path: repositoryPath });
    const plan = await addPlan(store, {
      repository,
      slug: "idle-fixture",
      title: "Idle fixture",
    });
    for (let index = 1; index <= 1_500; index += 1) {
      const id = formatId("task", index, `idle-${String(index)}`);
      store.put(
        "task",
        storeKey(repository.name, id),
        {
          repository: repository.name,
          plan: idOfKey(plan.id),
          title: `Idle task ${index}`,
          brief: briefFor(index),
          after: [],
          phase: "merged",
          attempts: 0,
          run: null,
        },
        "bench seed",
      );
    }

    // Settle the plan counts and the first reads; the next tick is idle.
    await registry.tick();
    await registry.tick();
    queries.length = 0;
    await registry.tick();

    expect(queries.filter((sql) => sql === LIST_SCAN)).toEqual([]);
  } finally {
    store.close();
  }
});
