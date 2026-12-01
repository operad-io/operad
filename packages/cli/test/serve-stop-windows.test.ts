import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome, cleanupTempRoots } from "@operad-io/engine/testing";
import {
  clearServeStopRequest,
  readServeStopRequest,
  serveStopRequestPath,
} from "@operad-io/engine/platform";
import {
  recordReloadSupervisor,
  recordSupervisor,
  serveStop,
} from "../src/serve-stop.ts";

afterAll(cleanupTempRoots);

function writeLock(home: string, pid: number): void {
  writeFileSync(join(home, "serve.lock"), `${JSON.stringify({ pid, at: 1 })}\n`);
}

async function makeStopHome(): Promise<string> {
  return (await makeHome()).home;
}

describe("a serve about to supervise its reload", () => {
  test("records itself before the lock is released, but only when it reloads", async () => {
    const home = await makeStopHome();
    recordReloadSupervisor(home, false, "reload", 4321);
    expect(JSON.parse(readFileSync(join(home, "serve-supervisor.json"), "utf8"))).toEqual({
      pid: 4321,
    });

    rmSync(join(home, "serve-supervisor.json"), { force: true });
    recordReloadSupervisor(home, false, "stopped", 4321);
    expect(existsSync(join(home, "serve-supervisor.json"))).toBe(false);

    recordReloadSupervisor(home, true, "reload", 4321);
    expect(existsSync(join(home, "serve-supervisor.json"))).toBe(false);
  });
});

describe("operad serve stop on Windows", () => {
  test("no pipe answers: no serve runs, and no request is written", async () => {
    const home = await makeStopHome();
    const out: string[] = [];
    await serveStop({
      home,
      timeoutSecs: 1,
      platform: "win32",
      write: (text) => out.push(text),
      pipeAnswers: async () => false,
    });
    expect(out.join("")).toBe(`no operad serve runs for ${home}\n`);
    expect(existsSync(serveStopRequestPath(home))).toBe(false);
  });

  test("a stale supervisor record is removed when its pipe does not answer", async () => {
    const home = await makeStopHome();
    recordSupervisor(home, 200);
    await serveStop({
      home,
      timeoutSecs: 1,
      platform: "win32",
      write: () => undefined,
      pipeAnswers: async () => false,
    });
    expect(existsSync(join(home, "serve-supervisor.json"))).toBe(false);
  });

  test("the request names the lock holder and the supervisor that answered", async () => {
    const home = await makeStopHome();
    writeLock(home, 100);
    recordSupervisor(home, 200);
    const alive = new Set([100, 200]);
    const out: string[] = [];
    const requests: number[][] = [];
    let now = 0;

    await serveStop({
      home,
      timeoutSecs: 5,
      platform: "win32",
      write: (text) => out.push(text),
      pipeAnswers: async (_forHome, pid) => alive.has(pid),
      clock: () => now,
      sleep: async () => {
        requests.push([...(readServeStopRequest(home) ?? [])]);
        alive.clear();
        now += 10;
      },
    });

    expect(requests).toEqual([[100, 200]]);
    expect(out.join("")).toBe("stopping operad serve (pid 100, 200)\nstopped\n");
    expect(existsSync(serveStopRequestPath(home))).toBe(false);
    expect(existsSync(join(home, "serve-supervisor.json"))).toBe(false);
  });

  test("the supervisor is named when it is the only one that answers", async () => {
    const home = await makeStopHome();
    recordSupervisor(home, 300);
    const alive = new Set([300]);
    const requests: number[][] = [];
    let now = 0;
    await serveStop({
      home,
      timeoutSecs: 5,
      platform: "win32",
      write: () => undefined,
      pipeAnswers: async (_forHome, pid) => alive.has(pid),
      clock: () => now,
      sleep: async () => {
        requests.push([...(readServeStopRequest(home) ?? [])]);
        alive.clear();
        now += 10;
      },
    });
    expect(requests).toEqual([[300]]);
    expect(existsSync(serveStopRequestPath(home))).toBe(false);
  });

  test("a timeout removes the request rather than stopping the next serve later", async () => {
    const home = await makeStopHome();
    writeLock(home, 400);
    let now = 0;
    try {
      await expect(
        serveStop({
          home,
          timeoutSecs: 1,
          platform: "win32",
          write: () => undefined,
          pipeAnswers: async () => true,
          clock: () => now,
          sleep: async () => {
            now += 500;
          },
        }),
      ).rejects.toThrow("did not stop within 1 seconds");
      expect(existsSync(serveStopRequestPath(home))).toBe(false);
    } finally {
      clearServeStopRequest(home);
      rmSync(join(home, "serve.lock"), { force: true });
    }
  });
});
