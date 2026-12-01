import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import {
  PluginRegistry,
  SqlitePluginStore,
  type ListOptions,
  type ListPage,
} from "@operad-io/engine";
import { createChatPlugin } from "@operad-io/chat";
import poolPlugin from "@operad-io/pool";
import { createShellPlugin } from "@operad-io/shell";
import plugin, {
  addPlan,
  addRepository,
  formatId,
  idOfKey,
  listAll,
  storeKey,
  taskData,
} from "../../src/index.ts";
import {
  cleanupTempRoots,
  guardLockHandles,
  makeGitRepository,
  tempRoot,
} from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

interface Listing {
  readonly type: string;
  readonly where: Readonly<Record<string, unknown>> | undefined;
  readonly ids: readonly string[];
}

class CountingStore extends SqlitePluginStore {
  readonly listings: Listing[] = [];

  override list(type: string, options: ListOptions = {}): ListPage {
    const page = super.list(type, options);
    this.listings.push({
      type,
      where: options.where,
      ids: page.objects.map((object) => object.id),
    });
    return page;
  }

  reset(): void {
    this.listings.length = 0;
  }

  taskRows(): number {
    return this.listings
      .filter((listing) => listing.type === "task")
      .reduce((sum, listing) => sum + listing.ids.length, 0);
  }
}

async function fixture(): Promise<{
  readonly root: string;
  readonly store: CountingStore;
  readonly registry: PluginRegistry;
  readonly planId: string;
  readonly openIds: readonly string[];
}> {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = new CountingStore({ root: join(root, "store") });
  const registry = new PluginRegistry(
    [createChatPlugin(), plugin, poolPlugin, createShellPlugin()],
    { home: root, cwd: repositoryPath, store, storeRoot: store.root },
  );
  const repository = await addRepository(store, { path: repositoryPath });
  const plan = await addPlan(store, {
    repository,
    slug: "pass-fixture",
    title: "Pass fixture",
  });
  const planId = idOfKey(plan.id);
  const openIds: string[] = [];
  for (let index = 1; index <= 2_000; index += 1) {
    const id = formatId("task", index, `done-${String(index)}`);
    store.put(
      "task",
      storeKey(repository.name, id),
      {
        repository: repository.name,
        plan: planId,
        title: `Done ${index}`,
        brief: "done",
        after: [],
        phase: index % 2 === 0 ? "merged" : "cancelled",
        attempts: 0,
        run: null,
      },
      "seed",
    );
  }
  for (let index = 2_001; index <= 2_005; index += 1) {
    const id = formatId("task", index, `open-${String(index)}`);
    openIds.push(storeKey(repository.name, id));
    store.put(
      "task",
      storeKey(repository.name, id),
      {
        repository: repository.name,
        plan: planId,
        title: `Open ${index}`,
        brief: "open",
        after: [],
        phase: "proposed",
        attempts: 0,
        run: null,
      },
      "seed",
    );
  }
  const planData = plan.data as { readonly [key: string]: unknown };
  store.put(
    "plan",
    plan.id,
    {
      ...planData,
      taskCount: 2_005,
      mergedCount: 1_000,
      cancelledCount: 1_000,
    },
    "seed",
  );
  return { root, store, registry, planId, openIds };
}

test("an idle pass and a pass after one write read only the open tasks", async () => {
  const f = await fixture();
  try {
    // The first pass settles the plan counts; the next one is idle.
    await f.registry.tick();
    await f.registry.tick();

    f.store.reset();
    await f.registry.tick();
    expect(f.store.taskRows()).toBeLessThanOrEqual(f.openIds.length);
    expect(
      f.store.listings.filter(
        (listing) => listing.type === "task" && listing.where?.finished === false,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      f.store.listings.some(
        (listing) => listing.type === "task" && listing.where === undefined,
      ),
    ).toBe(false);

    const changed = f.openIds[2];
    if (changed === undefined) throw new Error("no open task");
    const object = f.store.get("task", changed);
    if (object === undefined) throw new Error("no open task");
    f.store.put("task", changed, { ...taskData(object.data), title: "Changed" }, "test");

    f.store.reset();
    await f.registry.tick();
    expect(f.store.taskRows()).toBeLessThanOrEqual(f.openIds.length);
    expect(f.store.listings.some((listing) => listing.type === "task" && listing.where === undefined)).toBe(false);
  } finally {
    f.store.close();
  }
});

test("every final task phase is excluded and a reopened task comes back", async () => {
  const f = await fixture();
  try {
    const merged = await listAll(f.store, "task", { finished: true, phase: "merged" });
    const cancelled = await listAll(f.store, "task", { finished: true, phase: "cancelled" });
    expect(merged).toHaveLength(1_000);
    expect(cancelled).toHaveLength(1_000);
    expect(await listAll(f.store, "task", { finished: false })).toHaveLength(5);

    const first = merged[0];
    if (first === undefined) throw new Error("no merged task");
    f.store.put("task", first.id, { ...taskData(first.data), phase: "ready" }, "test");
    expect(await listAll(f.store, "task", { finished: true })).toHaveLength(1_999);
    const open = await listAll(f.store, "task", { finished: false });
    expect(open.map((object) => object.id)).toContain(first.id);
  } finally {
    f.store.close();
  }
});
