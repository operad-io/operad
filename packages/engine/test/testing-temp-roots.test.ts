import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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


  test("the hook bun test runs removes every root, including one its owner did not track", async () => {
    const parent = tempRootSync("operad-hook-test-");
    const marker = join(parent, "root");
    const fixture = fileURLToPath(
      new URL("./fixtures/temp-root-not-tracked.fixture.ts", import.meta.url),
    );
    const child = Bun.spawn([process.execPath, "test", fixture], {
      env: { ...process.env, TMPDIR: parent, OPERAD_TEMP_ROOT_FILE: marker },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await child.exited;
    const root = readFileSync(marker, "utf8");
    expect({ code, exists: existsSync(root) }).toEqual({ code: 0, exists: false });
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
