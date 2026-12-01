import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createGroupStop,
  jobTreeOf,
  killWindowsTree,
  reapStale,
  reapStep,
  forgetJobTree,
  rememberJobTree,
  runLine,
  shellCandidates,
  startWindowsLine,
  trackRoot,
  withStepMarker,
  type JobHandle,
  type JobKernel,
  type StepMarker,
} from "../../src/platform/index.ts";
import type { PluginLogger } from "../../src/plugin/types.ts";
import {
  alive,
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForPid,
  waitUntil,
} from "../../src/testing/index.ts";

afterAll(cleanupTempRoots);

const used = new Set<number>();

afterEach(() => {
  // A failed test must not leave a fake tree in the registry for the next.
  for (const pid of used) forgetJobTree(pid);
  used.clear();
});

class FakeJob {
  readonly members = new Map<number, string | undefined>();
  terminated = false;
  closed = false;
}

/** A kernel32 stand-in: jobs, their members and which pids are alive. */
class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, FakeJob>();
  readonly live = new Set<number>();
  readonly taskkills: number[] = [];
  readonly #realProcesses: boolean;

  constructor(options: { readonly realProcesses?: boolean } = {}) {
    this.#realProcesses = options.realProcesses === true;
  }

  create(name: string): JobHandle {
    this.jobs.set(name, new FakeJob());
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    const found = this.jobs.get(job.name);
    if (found === undefined) throw new Error("no job");
    found.members.set(pid, undefined);
    this.live.add(pid);
  }

  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found === undefined) return false;
    found.terminated = true;
    for (const pid of found.members.keys()) this.live.delete(pid);
    return true;
  }

  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    const found = this.jobs.get(job.name);
    if (found === undefined || found.terminated) return [];
    return [...found.members].map(([pid, image]) => ({ pid, image }));
  }

  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(pid: number): boolean {
    if (this.live.has(pid)) return true;
    if (!this.#realProcesses) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  taskkillTree(pid: number): boolean {
    this.taskkills.push(pid);
    const wasLive = this.live.delete(pid);
    if (!this.#realProcesses) return wasLive;
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return wasLive;
    }
  }

  setImage(pid: number, image: string): void {
    for (const job of this.jobs.values()) {
      if (job.members.has(pid)) job.members.set(pid, image);
    }
  }
}

function jobFor(kernel: FakeKernel, pid: number, members: readonly number[]): JobHandle {
  const name = `Global\\operad-test-${pid}`;
  const job = kernel.create(name);
  for (const member of members) kernel.assign(job, member);
  rememberJobTree({ name, pid, job });
  used.add(pid);
  return job;
}

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../fixtures/windows-launcher-fake.ts", import.meta.url),
);

describe("a Windows tree", () => {
  test("SIGKILL ends its job; every other signal sends nothing and only reports liveness", () => {
    const kernel = new FakeKernel();
    const job = jobFor(kernel, 400, [400, 401]);
    kernel.setImage(401, "C:\\Program Files\\Git\\bin\\sleep.exe");

    expect(killWindowsTree(kernel, 400, "SIGTERM")).toBe(true);
    expect(killWindowsTree(kernel, 400, 0)).toBe(true);
    expect(kernel.jobs.get(job.name)?.terminated).toBe(false);
    expect(kernel.live.has(401)).toBe(true);

    expect(killWindowsTree(kernel, 400, "SIGKILL")).toBe(true);
    expect(kernel.jobs.get(job.name)?.terminated).toBe(true);
    expect(kernel.jobs.get(job.name)?.closed).toBe(true);
    expect(kernel.live.has(401)).toBe(false);
    expect(jobTreeOf(400)).toBeUndefined();
    expect(killWindowsTree(kernel, 400, "SIGKILL")).toBe(false);
  });

  test("a tree with no job is ended with taskkill, and only by SIGKILL", () => {
    const kernel = new FakeKernel();
    kernel.live.add(500);
    rememberJobTree({ name: "", pid: 500, job: undefined });
    used.add(500);

    expect(killWindowsTree(kernel, 500, "SIGTERM")).toBe(true);
    expect(kernel.taskkills).toEqual([]);
    expect(killWindowsTree(kernel, 500, "SIGKILL")).toBe(true);
    expect(kernel.taskkills).toEqual([500]);
    expect(kernel.live.has(500)).toBe(false);
    expect(jobTreeOf(500)).toBeUndefined();
  });

  test("runLine's Windows branch starts the launcher and reads its control lines", async () => {
    const kernel = new FakeKernel({ realProcesses: true });
    const root = await tempRoot();
    const outcome = await runLine({
      line: "echo hi; exit 3",
      cwd: root,
      signal: new AbortController().signal,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      shell: "/bin/sh",
    });
    expect(outcome.spawnError).toBeUndefined();
    expect(outcome.exitCode).toBe(3);
    expect(outcome.tail).toContain("hi");
    expect(kernel.jobs.size).toBe(1);
    expect([...kernel.jobs.values()][0]?.closed).toBe(true);
  }, 20_000);

  test("a pid this process did not start names no tree", () => {
    const kernel = new FakeKernel();
    kernel.live.add(600);
    expect(killWindowsTree(kernel, 600, "SIGKILL")).toBe(false);
    expect(kernel.live.has(600)).toBe(true);
  });
});

describe("a Windows stop", () => {
  test("ends the tree at once with SIGKILL, with no TERM and no grace", async () => {
    const signals: (string | number)[] = [];
    const clock = manualClock();
    await createGroupStop({
      clock,
      killGroup: (_pid, signal) => {
        signals.push(signal);
        return true;
      },
      pid: () => 700,
      sentinelExited: () => false,
      readySeen: () => true,
      ready: Promise.resolve(),
      platform: "win32",
    })();
    expect(signals).toEqual(["SIGKILL"]);
    expect(clock.sleeps).toBe(0);
  });
});

describe("a Windows step", () => {
  const marker: StepMarker = {
    runId: "run-windows-step",
    step: "leaver/run",
    home: "/operad-windows-step",
  };

  test("ends the jobs it started and logs their processes without a process table", async () => {
    const kernel = new FakeKernel();
    jobFor(kernel, 800, [800, 801]);
    kernel.setImage(801, "C:\\Windows\\System32\\sleep.exe");
    withStepMarker(marker, () => trackRoot(800));

    const lines: string[] = [];
    const logger: PluginLogger = {
      path: "/log",
      write: async (text) => {
        lines.push(text);
        return text;
      },
    };
    let tabled = 0;
    const found = await reapStep(marker, logger, {
      platform: "win32",
      jobKernel: kernel,
      treeWaitMs: 0,
      table: async () => {
        tabled += 1;
        return [];
      },
    });

    expect(tabled).toBe(0);
    expect(found.map((one) => one.pid).sort()).toEqual([800, 801]);
    expect(found.find((one) => one.pid === 801)?.command).toContain("sleep.exe");
    expect(kernel.jobs.get("Global\\operad-test-800")?.terminated).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("stopping 2 processes it left running");
    expect(lines[0]).toContain("801: C:\\Windows\\System32\\sleep.exe");
  });

  test("a step whose trees already ended writes nothing", async () => {
    const kernel = new FakeKernel();
    jobFor(kernel, 810, [810]);
    withStepMarker(marker, () => trackRoot(810));
    killWindowsTree(kernel, 810, "SIGKILL");

    const found = await reapStep(marker, undefined, {
      platform: "win32",
      jobKernel: kernel,
      treeWaitMs: 0,
    });
    expect(found).toEqual([]);
  });

  test("serve start looks for nothing on Windows", async () => {
    let read = 0;
    const found = await reapStale({
      home: marker.home,
      activeRunIds: [],
      log: () => undefined,
      platform: "win32",
      list: async () => {
        read += 1;
        return [];
      },
      table: async () => {
        read += 1;
        return [];
      },
    });
    expect(found).toEqual([]);
    expect(read).toBe(0);
  });
});

describe("Git for Windows' sh", () => {
  test("is found beside the installation's git", () => {
    expect(shellCandidates("C:\\Program Files\\Git\\cmd\\git.exe")).toContain(
      "C:\\Program Files\\Git\\bin\\sh.exe",
    );
  });
});

const windowsOnly = describe.skipIf(process.platform !== "win32");

windowsOnly("on Windows", () => {
  const slash = (path: string): string => path.replaceAll("\\", "/");

  test("a shell line runs through Git's sh and its background process is ended with the tree", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sleep.pid");
    const outcome = await runLine({
      line: `(sleep 60 >/dev/null 2>&1 & echo $! > '${slash(pidFile)}')`,
      cwd: root,
      signal: new AbortController().signal,
    });
    expect(outcome.exitCode).toBe(0);
    const pid = await waitForPid(pidFile);
    await waitUntil(() => !alive(pid), 5_000);
  }, 20_000);

  test("a step ends a job that is still open when the step ends", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "step.pid");
    const step: StepMarker = { runId: "run-win-job", step: "leaver/run", home: join(root, "home") };
    let startedPid = 0;
    withStepMarker(step, () => {
      const started = startWindowsLine({
        line: `(sleep 60 >/dev/null 2>&1 & echo $! > '${slash(pidFile)}')`,
        cwd: root,
        env: { ...process.env },
      });
      startedPid = started.child.pid ?? 0;
      trackRoot(started.child.pid);
    });
    expect(startedPid).toBeGreaterThan(0);
    const pid = await waitForPid(pidFile);
    expect(alive(pid)).toBe(true);
    const found = await reapStep(step, undefined, { treeWaitMs: 5_000 });
    expect(found.some((one) => one.pid === pid)).toBe(true);
    await waitUntil(() => !alive(pid), 5_000);
  }, 20_000);
});
