/**
 * This repository's committed `.operad/dev.json` with `worker.use` switched to
 * `pi/agent` (or `claude/agent`), as the worker sections of `docs/user/dev.md`
 * describe. The committed file is not changed. No model is called and no pi login is read.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { createChatPlugin } from "@operad-io/chat";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PluginRegistry } from "@operad-io/engine";
import { createShellPlugin } from "@operad-io/shell";
import { createDevPlugin, validateDevSettings } from "../src/index.ts";
import { cleanupTempRoots, storeAt, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

const CONFIG = fileURLToPath(new URL("../../../.operad/dev.json", import.meta.url));

function file(): Record<string, unknown> {
  return JSON.parse(readFileSync(CONFIG, "utf8")) as Record<string, unknown>;
}

/**
 * The committed file without its `workers`, `pools` and the `flows` that name
 * those pools, so a test can switch to the old single `worker` form (a file may
 * not hold both).
 */
function committed(): Record<string, unknown> {
  const { workers: _workers, pools: _pools, flows: _flows, ...rest } = file();
  return rest;
}

describe("this repository's committed dev.json", () => {
  test("validates as it is, with a default pool and every worker in a pool", () => {
    const settings = validateDevSettings(file());
    const names = settings.workers?.workers.map((worker) => worker.name) ?? [];
    expect(names.length).toBeGreaterThan(0);
    const pools = settings.workers?.pools ?? {};
    expect(pools.default?.length ?? 0).toBeGreaterThan(0);
    // A worker may sit in a pool of its own that only a named flow uses (the
    // claude pool for tasks the default worker cannot finish).
    const pooled = new Set(Object.values(pools).flat());
    expect(names.filter((name) => !pooled.has(name))).toEqual([]);
  });
});

async function plugin(path: string): Promise<{ readonly default: unknown }> {
  return (await import(new URL(path, import.meta.url).href)) as { readonly default: unknown };
}

describe("this repository's dev.json with the pi worker", () => {
  test("worker.use pi/agent validates and the dev flow resolves it", async () => {
    const settings = validateDevSettings({
      ...committed(),
      worker: { use: "pi/agent", args: [] },
    });
    expect(settings.worker.use).toBe("pi/agent");

    const root = await tempRoot();
    const registry = new PluginRegistry(
      [
        createChatPlugin(), createDevPlugin(),
        createShellPlugin(),
        (await plugin("../../harness/pi/src/index.ts")).default,
      ],
      { home: root, cwd: root, store: storeAt(root) },
    );
    expect(registry.refusals()).toEqual([]);
    expect(registry.flow("dev")).toBeDefined();
    // The step the switch names exists and reports what radian's step reports:
    // a question about a call that ran out of grace waits for a late answer.
    const results = registry.stepResults(settings.worker.use);
    expect(results).toBeDefined();
    const radian = (await plugin("../../harness/radian/src/index.ts")).default;
    const withRadian = new PluginRegistry([radian], {
      home: root,
      cwd: root,
      store: storeAt(root),
    });
    const radianResults = withRadian.stepResults("radian/agent") ?? [];
    expect(radianResults).toContain("waiting");
    expect(results).toEqual(radianResults);
  });

  test("without the plugin enabled the same step name does not resolve", async () => {
    const root = await tempRoot();
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin(), createShellPlugin()], {
      home: root,
      cwd: root,
      store: storeAt(root),
    });
    expect(registry.stepResults("pi/agent")).toBeUndefined();
  });
});

describe("this repository's dev.json with the claude worker", () => {
  test("worker.use claude/agent with --model and --effort validates and the dev flow resolves it", async () => {
    const settings = validateDevSettings({
      ...committed(),
      worker: { use: "claude/agent", args: ["--model", "sonnet"] },
      reviewer: {
        ...(committed().reviewer as Record<string, unknown>),
        use: "claude/agent",
        args: ["--model", "opus", "--effort", "medium"],
      },
    });
    expect(settings.worker.use).toBe("claude/agent");
    expect(settings.reviewer.use).toBe("claude/agent");

    const root = await tempRoot();
    const registry = new PluginRegistry(
      [
        createChatPlugin(), createDevPlugin(),
        createShellPlugin(),
        (await plugin("../../harness/claude/src/index.ts")).default,
      ],
      { home: root, cwd: root, store: storeAt(root) },
    );
    expect(registry.refusals()).toEqual([]);
    expect(registry.flow("dev")).toBeDefined();
    // The step reports what radian's step reports, `waiting` included.
    const radian = (await plugin("../../harness/radian/src/index.ts")).default;
    const withRadian = new PluginRegistry([radian], { home: root, cwd: root, store: storeAt(root) });
    const radianResults = withRadian.stepResults("radian/agent") ?? [];
    expect(radianResults).toContain("waiting");
    expect(registry.stepResults(settings.worker.use)).toEqual(radianResults);
  });
});
