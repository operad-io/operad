import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  alive,
  cleanup,
  cleanupTempRoots,
  endEnvCarriers,
  memoryStore,
  tempRoot,
  tempRootSync,
  tempRoots,
  waitUntil,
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

  test("cleanupTempRoots removes a root its caller did not track", async () => {
    const root = await tempRoot("operad-untracked-", { track: false });
    expect(existsSync(root)).toBe(true);
    expect(tempRoots()).not.toContain(root);

    await cleanupTempRoots();

    expect(existsSync(root)).toBe(false);
  });

  test("cleanupTempRoots removes a root a late write recreates", async () => {
    const root = await tempRoot("operad-late-");
    const marker = join(process.env["TMPDIR"] ?? "/tmp", "operad-late-written");
    // A child that ended with its command can write once more after the root goes.
    const timer = setTimeout(() => {
      if (!existsSync(root)) mkdirSync(root);
      writeFileSync(marker, "");
    }, 20);
    try {
      await cleanupTempRoots();
      await waitUntil(() => existsSync(marker));
      await waitUntil(() => !existsSync(root));
      expect(existsSync(root)).toBe(false);
    } finally {
      clearTimeout(timer);
      rmSync(marker, { force: true });
    }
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
