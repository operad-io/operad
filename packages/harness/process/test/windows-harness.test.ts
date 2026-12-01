import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WINDOWS_NO_JOB_NOTICE,
  type JobHandle,
  type JobKernel,
} from "@operad-io/engine/platform";
import { runAgent } from "../src/index.ts";
import { alive, cleanupTempRoots, tempRoot, waitForPid, waitUntil } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

/** A kernel32 stand-in that can still end the real launcher process it is given. */
class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { terminated: boolean; closed: boolean }>();
  readonly taskkills: number[] = [];

  create(name: string): JobHandle {
    this.jobs.set(name, { terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(_job: JobHandle, _pid: number): void {}

  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.terminated = true;
    return found !== undefined;
  }

  members(_job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [];
  }

  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  taskkillTree(pid: number): boolean {
    this.taskkills.push(pid);
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  }
}

test("runAgent's Windows branch starts the harness through the launcher and reads its control lines", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const outcome = await runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: ["-e", "console.log(JSON.stringify({ready:true})); process.exit(4)"],
    cwd: root,
    wallMs: 30_000,
    stallMs: 30_000,
    signal: new AbortController().signal,
    onLine() {},
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
  });
  expect(outcome.spawnError).toBeUndefined();
  expect(outcome.exitCode).toBe(4);
  expect(kernel.jobs.size).toBe(1);
  expect([...kernel.jobs.values()][0]?.closed).toBe(true);
}, 20_000);

test("a Windows harness program keeps its own exit number and names no signal", async () => {
  const kernel = new FakeKernel();
  const outcome = await runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: ["-e", "process.exit(130)"],
    cwd: process.cwd(),
    wallMs: 30_000,
    stallMs: 30_000,
    signal: new AbortController().signal,
    onLine() {},
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
  });
  expect(outcome.exitCode).toBe(130);
  expect(outcome.signal).toBeNull();
}, 20_000);

test("a Windows harness run says once when the launcher cannot join its job", async () => {
  process.env.FAKE_LAUNCHER_FALLBACK = "1";
  const warnings: string[] = [];
  try {
    const outcome = await runAgent({
      command: process.execPath.replaceAll("\\", "/"),
      args: ["-e", "process.exit(0)"],
      cwd: process.cwd(),
      wallMs: 30_000,
      stallMs: 30_000,
      signal: new AbortController().signal,
      onLine() {},
      platform: "win32",
      jobKernel: new FakeKernel(),
      launcherPath: FAKE_LAUNCHER,
      warn: (message) => warnings.push(message),
    });
    expect(outcome.exitCode).toBe(0);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    delete process.env.FAKE_LAUNCHER_FALLBACK;
  }
}, 20_000);

const windowsOnly = test.skipIf(process.platform !== "win32");

windowsOnly(
  "a harness run through the launcher reports ready and ends its whole job",
  async () => {
    const root = await tempRoot();
    const pidFile = join(root, "child.pid");
    const script = [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      `const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });`,
      "child.unref();",
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'console.log(JSON.stringify({ ready: true }));',
      "process.exit(0);",
    ].join("\n");
    const outcome = await runAgent({
      // A path with `/` is a path even before `findCommand` learns `PATHEXT`.
      command: process.execPath.replaceAll("\\", "/"),
      args: ["-e", script],
      cwd: root,
      wallMs: 30_000,
      stallMs: 30_000,
      signal: new AbortController().signal,
      onLine() {},
    });
    expect(outcome.exitCode).toBe(0);
    const child = await waitForPid(pidFile);
    await waitUntil(() => !alive(child), 5_000);
  },
  20_000,
);
