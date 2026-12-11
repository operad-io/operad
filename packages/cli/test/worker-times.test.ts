import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MemoryPluginStore,
  type PluginRegistry,
} from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "@operad-io/engine/testing";
import { listWorkerTimeLimits, workerTimeSourceText } from "../src/worker-times.ts";

afterAll(cleanupTempRoots);

test("a time a harness setting gives is reported as the harness's, not the default", async () => {
  const root = await tempRoot("worker-times-");
  const repository = join(root, "repository");
  mkdirSync(join(repository, ".operad"), { recursive: true });
  writeFileSync(
    join(repository, ".operad", "dev.json"),
    JSON.stringify({
      name: "repository",
      worker: { use: "slow/agent", args: [] },
    }),
  );
  const store = new MemoryPluginStore({ root: join(root, "store") });
  await store.put(
    "repository",
    "repository",
    { name: "repository", path: repository, removed: false },
    "test",
  );
  const registry = {
    settingsDeclarations: () => [
      {
        plugin: "slow",
        schema: {
          type: "object",
          properties: {
            wallTimeSecs: { type: "number", default: 600 },
            stallSecs: { type: "number", default: 60 },
          },
        },
      },
    ],
    settingsFor: (plugin: string) =>
      plugin === "slow" ? { wallTimeSecs: 900 } : {},
  } as unknown as PluginRegistry;

  const rows = await listWorkerTimeLimits({ store, registry });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    worker: "slow",
    wallTimeSecs: 900,
    wallTimeSource: "harness",
    defaultWallTimeSecs: 600,
    stallSecs: 60,
    stallTimeSource: "default",
  });
  expect(workerTimeSourceText(rows[0]?.wallTimeSource ?? "default", "slow")).toBe(
    "set in the slow settings",
  );
});
