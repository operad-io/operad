import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  cleanup,
  cleanupTempRoots,
  memoryStore,
  tempRootSync,
  tempRoots,
} from "@operad-io/engine/testing";

afterEach(async () => {
  await cleanup();
  await cleanupTempRoots();
});

describe("the testing helpers' temporary directories", () => {
  test("tempRootSync registers its directory for cleanupTempRoots", async () => {
    const root = tempRootSync("operad-sync-root-");
    expect(existsSync(root)).toBe(true);
    expect(tempRoots()).toContain(root);

    await cleanupTempRoots();

    expect(existsSync(root)).toBe(false);
  });

  test("cleanup removes the directory a memory store's step logs go in", async () => {
    const store = memoryStore();
    const log = join(store.root, "logs", "probe", "run.log");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "a step line\n");
    expect(existsSync(store.root)).toBe(true);

    await cleanup();

    expect(existsSync(store.root)).toBe(false);
  });

  test("two memory stores do not share a directory", () => {
    expect(memoryStore().root).not.toBe(memoryStore().root);
  });
});
