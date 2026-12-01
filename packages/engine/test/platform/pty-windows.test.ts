import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  findGitShell,
  reapStep,
  spawnPty,
  WINDOWS_NO_JOB_NOTICE,
  withStepMarker,
  type Clock,
  type JobHandle,
  type JobKernel,
  type Pty,
} from "../../src/platform/index.ts";

const directories: string[] = [];
const started: Pty[] = [];

afterAll(async () => {
  for (const pty of started.splice(0)) {
    await pty.hangUp();
    await pty.exited;
  }
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../fixtures/windows-launcher-fake.ts", import.meta.url),
);

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "operad-pty-windows-"));
  directories.push(path);
  return path;
}

interface FakeJob {
  readonly members: Set<number>;
  terminated: boolean;
  closed: boolean;
}

class PtyJobKernel implements JobKernel {
  readonly jobs = new Map<string, FakeJob>();
  readonly live = new Set<number>();
  readonly created: string[] = [];
  readonly taskkills: number[] = [];
  readonly createFails: boolean;

  constructor(options: { readonly createFails?: boolean } = {}) {
    this.createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    if (this.createFails) throw new Error("no job");
    this.created.push(name);
    this.jobs.set(name, { members: new Set(), terminated: false, closed: false });
    return { name };
  }
  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }
  assign(job: JobHandle, pid: number): void {
    this.jobs.get(job.name)?.members.add(pid);
    this.live.add(pid);
  }
  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found === undefined) return false;
    found.terminated = true;
    for (const pid of found.members) this.live.delete(pid);
    return true;
  }
  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [...(this.jobs.get(job.name)?.members ?? [])].map((pid) => ({
      pid,
      image: undefined,
    }));
  }
  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }
  isProcessLive(pid: number): boolean {
    return this.live.has(pid);
  }
  taskkillTree(pid: number): boolean {
    this.taskkills.push(pid);
    return this.live.delete(pid);
  }
}

function instantClock(): Clock {
  return {
    setTimeout: (handler) => {
      handler();
      return 0;
    },
    clearTimeout: () => undefined,
    sleep: () => Promise.resolve(),
  };
}

/** Strips the CSI and OSC sequences a Windows pseudo console adds. */
function plain(text: string): string {
  return text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

function start(kernel: PtyJobKernel, line: string, shell?: string) {
  let output = "";
  const decoder = new TextDecoder();
  const pty = spawnPty({
    argv: ["/bin/sh", "-c", line],
    cwd: directory(),
    cols: 80,
    rows: 24,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    ...(shell === undefined ? {} : { shell }),
    clock: instantClock(),
    onData: (bytes) => {
      output += decoder.decode(bytes, { stream: true });
    },
  });
  started.push(pty);
  return { pty, output: () => output };
}

describe("a terminal on Windows", () => {
  test("runs the program through the launcher on the pseudo console, in a job", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf hello");
    expect(run.pty.jobName).toBeDefined();
    expect(kernel.created).toEqual([run.pty.jobName ?? ""]);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(run.output())).toBe("hello");
    // Nothing was left, so the empty job is closed with the terminal.
    const job = kernel.jobs.get(run.pty.jobName ?? "");
    expect(job?.terminated).toBe(true);
    expect(job?.closed).toBe(true);
  });

  test("a POSIX shell name runs through the resolved Git shell", async () => {
    const kernel = new PtyJobKernel();
    // On Windows the resolved shell is the one beside Git; on POSIX a shell
    // that exists there. The program name is what the argv rewrite checks.
    const shell = process.platform === "win32" ? findGitShell() : "/bin/bash";
    const run = start(kernel, 'printf %s "$0"', shell);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    // Git's sh may spell $0 differently on Windows; the exit code already
    // proves /bin/sh was not started there.
    if (process.platform !== "win32") expect(run.output()).toBe("/bin/bash");
  });

  test("the program's exit leaves the job and what it started running", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf left");
    const jobName = run.pty.jobName ?? "";
    // As the launcher joined: the leftover process of the program.
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);
    expect(kernel.jobs.get(jobName)?.closed).toBe(false);
    expect(await run.pty.alive()).toBe(true);
  });

  test("closing the terminal closes the console, waits the grace and ends the job", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    await run.pty.hangUp();
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
    expect(kernel.jobs.get(jobName)?.closed).toBe(true);
    expect(await run.pty.alive()).toBe(false);
  });

  test("the terminal's environment keeps Git's login shell in its folder", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, 'printf %s "$CHERE_INVOKING:$OPERAD_PTY"');
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(run.output())).toBe(`1:${run.pty.marker}`);
  });

  test("says once when the launcher cannot join the job, before the program ends", async () => {
    const kernel = new PtyJobKernel();
    const warnings: string[] = [];
    const pty = spawnPty({
      argv: ["/bin/sh", "-c", "printf joined"],
      cwd: directory(),
      env: { FAKE_LAUNCHER_FALLBACK: "1" },
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: instantClock(),
      warn: (message) => warnings.push(message),
      onData: () => undefined,
    });
    started.push(pty);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  });

  test("a launcher outside its job is found by taskkill when the terminal closes", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    // The launcher itself never joined: it is outside the job and still live.
    kernel.live.add(run.pty.pid);
    await run.pty.hangUp();
    expect(kernel.taskkills).toContain(run.pty.pid);
  });

  test("an exited launcher's reused pid is not taskkilled when the terminal closes", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf left");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);
    // The launcher is gone, and the pid now belongs to another process.
    kernel.live.add(run.pty.pid);
    await run.pty.hangUp();
    expect(kernel.taskkills).toEqual([]);
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
  });

  test("a step's terminal tree is swept when the step ends", async () => {
    const kernel = new PtyJobKernel();
    const marker = {
      runId: "pty-windows-step",
      step: "terminal",
      home: directory(),
    };
    const run = withStepMarker(marker, () => start(kernel, "printf left"));
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);

    const found = await reapStep(marker, undefined, {
      platform: "win32",
      jobKernel: kernel,
      treeWaitMs: 0,
    });
    expect(found.map((one) => one.pid)).toContain(9999);
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
  });

  test("a POSIX shell name finds Git's shell when none was given", async () => {
    if (process.platform === "win32") {
      const shell = findGitShell();
      if (shell === undefined) throw new Error("this test needs Git for Windows' sh");
      const kernel = new PtyJobKernel();
      let output = "";
      const pty = spawnPty({
        argv: ["sh", "-c", 'printf %s "$0"'],
        cwd: directory(),
        cols: 80,
        rows: 24,
        platform: "win32",
        jobKernel: kernel,
        launcherPath: FAKE_LAUNCHER,
        clock: instantClock(),
        onData: (bytes) => {
          output += new TextDecoder().decode(bytes, { stream: true });
        },
      });
      started.push(pty);
      expect(await pty.exited).toEqual({ code: 0, signal: null });
      expect(plain(output)).toBe(shell);
      return;
    }
    // Off Windows a fake Git shell under a backslash name proves the fallback
    // is used; on Windows the real Git shell above does the same.
    const cwd = directory();
    const shell = "Git\\bin\\sh.exe";
    const path = join(cwd, shell);
    writeFileSync(path, '#!/bin/sh\nprintf %s "$0"\n');
    chmodSync(path, 0o755);
    const kernel = new PtyJobKernel();
    let output = "";
    const pty = spawnPty({
      argv: ["sh", "-c", 'printf %s "$0"'],
      cwd,
      env: { PATH: cwd },
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: instantClock(),
      gitHost: {
        platform: "win32",
        env: { PATH: "Git\\cmd" },
        which: (command) => (command === "git" ? "Git\\cmd\\git.exe" : null),
        exists: (candidate) => candidate === shell,
        run: () => ({ code: 1, out: "" }),
      },
      onData: (bytes) => {
        output += new TextDecoder().decode(bytes, { stream: true });
      },
    });
    started.push(pty);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(output)).toBe(join(cwd, shell));
  });

  test.skipIf(process.platform !== "win32")(
    "runs a real program through the real launcher on the real pseudo console",
    async () => {
      let output = "";
      const pty = spawnPty({
        argv: [process.execPath, "-e", "console.log(\"real terminal\")"],
        cwd: directory(),
        cols: 80,
        rows: 24,
        platform: "win32",
        onData: (bytes) => {
          output += new TextDecoder().decode(bytes, { stream: true });
        },
      });
      started.push(pty);
      expect(pty.jobName).toStartWith("Global\\operad-");
      expect(await pty.exited).toEqual({ code: 0, signal: null });
      expect(output).toContain("real terminal");
    },
    30_000,
  );

  test("without a job the program still runs, and the fallback ends its tree", async () => {
    const notices: string[] = [];
    const kernel = new PtyJobKernel({ createFails: true });
    let output = "";
    const pty = spawnPty({
      argv: ["/bin/sh", "-c", "printf fallback"],
      cwd: directory(),
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: instantClock(),
      warn: (message) => notices.push(message),
      onData: (bytes) => {
        output += new TextDecoder().decode(bytes, { stream: true });
      },
    });
    started.push(pty);
    expect(pty.jobName).toBeUndefined();
    expect(notices).toEqual([WINDOWS_NO_JOB_NOTICE]);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(output)).toBe("fallback");
  });
});
