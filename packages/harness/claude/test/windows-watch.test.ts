import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JobHandle, JobKernel } from "@operad-io/engine/platform";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../../process/test/support.ts";
import { spawnWatched } from "../src/worker.ts";

afterAll(cleanupTempRoots);

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { readonly members: Set<number>; terminated: boolean; closed: boolean }>();

  create(name: string): JobHandle {
    this.jobs.set(name, { members: new Set(), terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    this.jobs.get(job.name)?.members.add(pid);
  }

  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.terminated = true;
    return found !== undefined;
  }

  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [...(this.jobs.get(job.name)?.members ?? [])].map((pid) => ({ pid, image: undefined }));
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
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  }
}

test("claude on Windows starts through the launcher in a job and the job closes when claude exits", async () => {
  const root = await tempRoot();
  const marker = join(root, "started");
  const script = join(root, "claude.js");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "yes");\nprocess.exit(0);\n`,
  );
  const kernel = new FakeKernel();
  const proc = spawnWatched(
    {
      command: script,
      args: [],
      cwd: root,
      env: { ...process.env },
      signal: new AbortController().signal,
    },
    { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
  );
  const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  await waitForFile(marker);
  await exited;
  expect(kernel.jobs.size).toBe(1);
  expect([...kernel.jobs.values()][0]?.closed).toBe(true);
}, 20_000);

test("a kill asked of the process claude was handed ends its job", async () => {
  const root = await tempRoot();
  const marker = join(root, "running");
  const die = join(root, "die");
  const script = join(root, "claude.js");
  writeFileSync(
    script,
    `const fs = require("node:fs");\n` +
      `fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));\n` +
      `setInterval(() => { if (fs.existsSync(${JSON.stringify(die)})) process.exit(0); }, 10);\n`,
  );
  const kernel = new FakeKernel();
  const proc = spawnWatched(
    {
      command: script,
      args: [],
      cwd: root,
      env: { ...process.env },
      signal: new AbortController().signal,
    },
    { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
  );
  const child = proc as ChildProcess;
  const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  let scriptPid: number | undefined;
  try {
    scriptPid = await waitForPid(marker);
    expect(proc.kill("SIGKILL")).toBe(true);
    expect([...kernel.jobs.values()][0]?.terminated).toBe(true);
    expect([...kernel.jobs.values()][0]?.closed).toBe(true);
  } finally {
    // The fake kernel does not end a real process; let the script leave.
    writeFileSync(die, "go");
    await exited;
    if (child.pid !== undefined) {
      try {
        process.kill(child.pid, "SIGKILL");
      } catch {
        // The launcher already ended.
      }
    }
    // The script is not the launcher: it must have read `die` and left before
    // the root, `die` with it, is removed.
    if (scriptPid !== undefined) await waitForGone(scriptPid);
  }
}, 20_000);
