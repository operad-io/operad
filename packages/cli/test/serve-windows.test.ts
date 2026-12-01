import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, makeHome, waitUntil } from "@operad-io/engine/testing";
import { pidAlive, serveLockPath } from "@operad-io/engine";
import {
  main,
  reloadAfterStop,
  spawnChild,
  startServeReplacement,
  type CliIo,
} from "../src/main.ts";
import { realServeRuntime, type ServeRuntime } from "../src/serve-runtime.ts";
import { readServeStopRequest } from "@operad-io/engine/platform";

afterAll(cleanupTempRoots);

const DETACHED_STARTER = fileURLToPath(
  new URL("./fixtures/detached-starter.ts", import.meta.url),
);

function collector(): CliIo & { readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    write: (text) => {
      out.push(text);
    },
    error: (text) => {
      err.push(text);
    },
  };
}

describe("serve on Windows", () => {
  test("a stop during the reload teardown keeps the reload from starting again", () => {
    expect(reloadAfterStop(false, "reload")).toBe("reload");
    expect(reloadAfterStop(true, "reload")).toBe("stopped");
    expect(reloadAfterStop(true, "stopped")).toBe("stopped");
  });

  test("listens before the lock, watches the request, removes a foreign one and closes the pipe", async () => {
    const { home } = await makeHome({ extra: { http: { enabled: false } } });
    const io = collector();
    let lockAtListen: boolean | undefined;
    let closed = false;
    let released = false;
    let cleared = 0;
    let watched = 0;
    const runtime: ServeRuntime = {
      platform: "win32",
      listen: async () => {
        lockAtListen = existsSync(serveLockPath(home));
        return {
          path: join(home, "pipe"),
          close: () => {
            closed = true;
          },
        };
      },
      watch: (_home, onRequest) => {
        watched += 1;
        setTimeout(() => {
          // An older request that names nobody here is removed; the next one
          // names this process and stops the serve.
          onRequest([999_999]);
          onRequest([process.pid]);
        }, 0);
        return () => {
          released = true;
        };
      },
      clearRequest: () => {
        cleared += 1;
      },
      startDetached: () => undefined,
    };

    expect(await main(["serve"], { home, io, isTTY: false, serveRuntime: runtime })).toBe(0);
    expect(lockAtListen).toBe(false);
    expect(watched).toBe(1);
    expect(cleared).toBe(1);
    expect(closed).toBe(true);
    expect(released).toBe(true);
    expect(io.err).toEqual([]);
  }, 30_000);

  test("a stop request during the reload teardown stops instead of reloading", async () => {
    const engine = fileURLToPath(new URL("../../engine/src/index.ts", import.meta.url));
    const { home } = await makeHome({
      extra: { http: { enabled: false } },
      plugins: [],
    });
    const plugin = join(home, "reloadstop.ts");
    const source = (mark: string): string =>
      `// ${mark}\nimport { definePlugin } from ${JSON.stringify(engine)};\nexport default definePlugin({ name: "reloadstop", kind: "domain", version: "0.0.1" });\n`;
    writeFileSync(plugin, source("v1"));
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: [plugin],
        store: { backend: "sqlite", path: join(home, "store", "log.sqlite") },
        http: { enabled: false },
      }),
    );

    const poll = process.env.OPERAD_RELOAD_POLL_MS;
    const quiet = process.env.OPERAD_RELOAD_QUIET_MS;
    process.env.OPERAD_RELOAD_POLL_MS = "50";
    process.env.OPERAD_RELOAD_QUIET_MS = "50";
    const out: string[] = [];
    const err: string[] = [];
    let onRequest: ((pids: readonly number[]) => void) | undefined;
    let supervised = false;
    const io: CliIo = {
      write: (text) => {
        out.push(text);
        if (!text.includes("reloading:")) return;
        // The reload has been decided but the serve is still tearing down.
        // A stop request now must win over it.
        queueMicrotask(() => onRequest?.([process.pid]));
      },
      error: (text) => {
        err.push(text);
      },
    };
    const runtime: ServeRuntime = {
      platform: "darwin",
      listen: async () => undefined,
      watch: (_home, callback) => {
        onRequest = callback;
        return () => undefined;
      },
      clearRequest: () => undefined,
      startDetached: () => undefined,
    };
    try {
      const serving = main(["serve"], {
        home,
        io,
        isTTY: false,
        serveRuntime: runtime,
        supervise: async () => {
          supervised = true;
          return 0;
        },
      });
      await waitUntil(() => out.join("").includes("serving "), 10_000);
      writeFileSync(plugin, source("v2"));
      expect(await serving).toBe(0);
      expect(supervised).toBe(false);
      expect(err.join("")).toBe("");
    } finally {
      if (poll === undefined) delete process.env.OPERAD_RELOAD_POLL_MS;
      else process.env.OPERAD_RELOAD_POLL_MS = poll;
      if (quiet === undefined) delete process.env.OPERAD_RELOAD_QUIET_MS;
      else process.env.OPERAD_RELOAD_QUIET_MS = quiet;
    }
  }, 30_000);

  test("a second serve that cannot take the lock still closes its pipe", async () => {
    const { home } = await makeHome({ extra: { http: { enabled: false } } });
    // A lock whose holder is this live process cannot be taken.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(serveLockPath(home), `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
    let closed = false;
    const runtime: ServeRuntime = {
      platform: "win32",
      listen: async () => ({
        path: join(home, "pipe"),
        close: () => {
          closed = true;
        },
      }),
      watch: () => undefined,
      clearRequest: () => undefined,
      startDetached: () => undefined,
    };
    const result = await main(["serve"], {
      home,
      io: collector(),
      isTTY: false,
      serveRuntime: runtime,
    });
    expect(result).not.toBe(0);
    expect(closed).toBe(true);
    expect(readServeStopRequest(home)).toBeUndefined();
  }, 30_000);
});

describe("the supervisor main starts after a reload", () => {
  test("is given the home whose stop request it watches", async () => {
    const engine = fileURLToPath(new URL("../../engine/src/index.ts", import.meta.url));
    const { home } = await makeHome({
      extra: { http: { enabled: false } },
      plugins: [],
    });
    const plugin = join(home, "reloadwire.ts");
    const source = (mark: string): string =>
      `// ${mark}\nimport { definePlugin } from ${JSON.stringify(engine)};\nexport default definePlugin({ name: "reloadwire", kind: "domain", version: "0.0.1" });\n`;
    writeFileSync(plugin, source("v1"));
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: [plugin],
        store: { backend: "sqlite", path: join(home, "store", "log.sqlite") },
        http: { enabled: false },
      }),
    );

    const poll = process.env.OPERAD_RELOAD_POLL_MS;
    const quiet = process.env.OPERAD_RELOAD_QUIET_MS;
    process.env.OPERAD_RELOAD_POLL_MS = "50";
    process.env.OPERAD_RELOAD_QUIET_MS = "50";
    const io = collector();
    let called = false;
    let supervised: { readonly home?: string | undefined } | undefined;
    const runtime: ServeRuntime = {
      platform: "win32",
      listen: async () => undefined,
      watch: () => undefined,
      clearRequest: () => undefined,
      startDetached: () => undefined,
    };
    try {
      const serving = main(["serve"], {
        home,
        io,
        isTTY: false,
        serveRuntime: runtime,
        supervise: async (_restore, _log, options) => {
          called = true;
          supervised = options;
          return 0;
        },
      });
      await waitUntil(() => io.out.join("").includes("serving "), 10_000);
      writeFileSync(plugin, source("v2"));
      await waitUntil(() => called, 10_000);
      expect(await serving).toBe(0);
      expect(supervised?.home).toBe(home);
    } finally {
      if (poll === undefined) delete process.env.OPERAD_RELOAD_POLL_MS;
      else process.env.OPERAD_RELOAD_POLL_MS = poll;
      if (quiet === undefined) delete process.env.OPERAD_RELOAD_QUIET_MS;
      else process.env.OPERAD_RELOAD_QUIET_MS = quiet;
    }
  }, 30_000);
});

describe("a process serve starts that must outlive it", () => {
  test("a run and a replacement both go through the runtime's detached start", async () => {
    const { home, storeRoot } = await makeHome();
    const calls: Parameters<ServeRuntime["startDetached"]>[0][] = [];
    const startDetached: ServeRuntime["startDetached"] = (options) => {
      calls.push(options);
    };

    const startRun = spawnChild(home, storeRoot, startDetached);
    await startRun("run-1", { recover: false });
    expect(calls).toHaveLength(1);
    const run = calls[0];
    expect(run?.command).toBe(process.execPath);
    expect(run?.args[0]).toContain("operad.ts");
    expect(run?.args.slice(1)).toEqual(["run-internal", "run-1"]);
    expect(run?.cwd).toBe(home);

    const runtime: ServeRuntime = {
      platform: "win32",
      listen: async () => undefined,
      watch: () => undefined,
      clearRequest: () => undefined,
      startDetached,
    };
    startServeReplacement(runtime, [process.execPath, "serve", "--home", "/tmp/replacement-home"]);
    expect(calls).toHaveLength(2);
    const replacement = calls[1];
    expect(replacement?.command).toBe(process.execPath);
    expect(replacement?.args).toEqual(["serve", "--home", "/tmp/replacement-home"]);
    expect(replacement?.stdio).toEqual(["ignore", "inherit", "inherit"]);
  });

  test.skipIf(process.platform !== "win32")(
    "a real detached child is still alive after the starter ended",
    async () => {
      const { root } = await makeHome();
      const mark = join(root, "detached-child.pid");
      const starter = Bun.spawn({
        cmd: [process.execPath, DETACHED_STARTER, mark],
        cwd: root,
        env: { ...process.env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await starter.exited).toBe(0);
      await waitUntil(() => existsSync(mark), 10_000);
      const pid = Number(readFileSync(mark, "utf8"));
      expect(pid).toBeGreaterThan(0);
      try {
        expect(pidAlive(pid)).toBe(true);
      } finally {
        process.kill(pid, "SIGKILL");
      }
      await waitUntil(() => !pidAlive(pid), 10_000);
    },
    30_000,
  );
});
