import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  alive,
  cleanup,
  cleanupTempRoots,
  endEnvCarriers,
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

  test("a root its file never tracked is gone when the file ends", async () => {
    const parent = tempRootSync("operad-hook-test-");
    const marker = join(parent, "root");
    const fixture = fileURLToPath(new URL("./fixtures/temp-root-untracked.fixture.ts", import.meta.url));
    const child = Bun.spawn([process.execPath, "test", fixture], {
      env: { ...process.env, TMPDIR: parent, OPERAD_TEMP_ROOT_FILE: marker },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await child.exited;
    const root = readFileSync(marker, "utf8").trim();
    expect({ code, exists: existsSync(root) }).toEqual({ code: 0, exists: false });
  }, 30_000);

  test("cleanup removes the directory a memory store's step logs go in", async () => {
    const store = memoryStore();
    const log = join(store.root, "logs", "probe", "run.log");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, "a step line\n");
    expect(existsSync(store.root)).toBe(true);

    await cleanup();

    expect(existsSync(store.root)).toBe(false);
  });

  test("endEnvCarriers ends a process in a group of its own before it returns", async () => {
    const root = tempRootSync("operad-carrier-");
    // As a kept worker: detached, and reached only through its environment. A
    // stop of the test run does not reach it either, so it ends by itself.
    const child = Bun.spawn(
      Object.assign(
        {
          cmd: [process.execPath, "-e", "setTimeout(() => {}, 60_000)"],
          env: { ...process.env, OPERAD_TEST_CARRIER: root },
          stdin: "ignore" as const,
          stdout: "ignore" as const,
          stderr: "ignore" as const,
        },
        { detached: true },
      ),
    );
    try {
      await endEnvCarriers("OPERAD_TEST_CARRIER", root);

      expect(alive(child.pid)).toBe(false);
      expect(child.signalCode).toBe("SIGKILL");
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  });

  test("two memory stores do not share a directory", () => {
    expect(memoryStore().root).not.toBe(memoryStore().root);
  });
});
