import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, makeHome } from "@operad-io/engine/testing";
import { serveLockPath } from "@operad-io/engine";
import {
  main,
  type CliIo,
} from "../src/main.ts";
import type { ServeRuntime } from "../src/serve-runtime.ts";
import { readServeStopRequest } from "@operad-io/engine/platform";

afterAll(cleanupTempRoots);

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
