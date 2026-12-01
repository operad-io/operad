import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createGroupStop,
  jobTreeOf,
  joinKeptWorkerJob,
  keptWorkerJobName,
  LAUNCHER_FLAGS,
  killWindowsTree,
  reapStale,
  reapStep,
  findGitShell,
  forgetJobTree,
  ignoreConsoleEvents,
  readJobMembers,
  rememberJobTree,
  restoreConsoleEvents,
  runLine,
  shellCandidates,
  windowsShellArgv,
  startWindowsLine,
  startWindowsProgram,
  stopKeptWorker,
  WINDOWS_NO_JOB_NOTICE,
  trackRoot,
  withStepMarker,
  type JobHandle,
  type JobKernel,
  type StepMarker,
} from "../../src/platform/index.ts";
import type { PluginLogger } from "../../src/plugin/types.ts";
import {
  joinBeforeStart,
  main,
  parseLauncherArgs,
  runLauncher,
  runLauncherProgram,
  watchOwner,
} from "../../src/platform/windows-launcher.ts";
import type { spawn } from "node:child_process";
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
  readonly #createFails: boolean;
  readonly calls: string[] = [];

  constructor(options: { readonly realProcesses?: boolean; readonly createFails?: boolean } = {}) {
    this.#realProcesses = options.realProcesses === true;
    this.#createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    if (this.#createFails) throw new Error("no job");
    this.jobs.set(name, new FakeJob());
    return { name };
  }

  open(name: string): JobHandle | undefined {
    this.calls.push("open");
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    this.calls.push("assign");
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
    this.calls.push("close");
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

function lineKernel(options: { readonly createFails?: boolean } = {}): FakeKernel {
  return new FakeKernel({ realProcesses: true, ...options });
}

/** A shell the fake launcher can run on this system too. */
function testShell(): string {
  if (process.platform !== "win32") return "/bin/sh";
  const shell = findGitShell();
  if (shell === undefined) throw new Error("this test needs Git for Windows' sh");
  return shell;
}

test("a job with more members than the first buffer is read whole", () => {
  const pids = Array.from({ length: 300 }, (_, index) => 1_000 + index);
  let calls = 0;
  const members = readJobMembers(
    (list) => {
      calls += 1;
      const view = new DataView(list.buffer);
      const capacity = (list.byteLength - 8) / 8;
      const listed = Math.min(capacity, pids.length);
      view.setUint32(0, pids.length, true);
      view.setUint32(4, listed, true);
      for (let index = 0; index < listed; index += 1) {
        view.setBigUint64(8 + 8 * index, BigInt(pids[index] ?? 0), true);
      }
      return capacity >= pids.length ? 1 : 0;
    },
    () => 234,
    (pid) => `p${pid}`,
  );
  expect(calls).toBe(2);
  expect(members).toHaveLength(300);
  expect(members[299]).toEqual({ pid: 1_299, image: "p1299" });
});

describe("a Windows launcher", () => {
  test("does not read the folder's .env or bunfig.toml", async () => {
    const root = await tempRoot();
    const marker = join(root, "preloaded");
    writeFileSync(join(root, ".env"), "OPERAD_LAUNCHER_LEAK=from-env\n");
    writeFileSync(join(root, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    writeFileSync(
      join(root, "preload.ts"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "yes");\n`,
    );
    const outcome = await runLine({
      line: `printf '%s' "$OPERAD_LAUNCHER_LEAK"`,
      cwd: root,
      signal: new AbortController().signal,
      platform: "win32",
      jobKernel: lineKernel(),
      launcherPath: FAKE_LAUNCHER,
      shell: testShell(),
      warn: () => undefined,
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.tail.join("\n")).not.toContain("from-env");
    expect(existsSync(marker)).toBe(false);
  }, 20_000);

  test("reads the fallback argument before the payload", () => {
    expect(parseLauncherArgs(["job", "line", "9", "", "fallback", "sh", "echo hi"])).toEqual({
      name: "job",
      mode: "line",
      owner: 9,
      noticePath: "",
      fallback: true,
      payload: ["sh", "echo hi"],
    });
  });

  test("joins the job before it starts anything, and reports a join failure", () => {
    const kernel = new FakeKernel();
    kernel.create("job");
    const order: string[] = [];
    joinBeforeStart(
      kernel,
      "job",
      () => order.push("start"),
      () => order.push("fallback"),
    );
    expect(order).toEqual(["start"]);
    expect(kernel.calls).toEqual(["open", "assign", "close"]);

    const missing = new FakeKernel();
    const missed: string[] = [];
    joinBeforeStart(
      missing,
      "gone",
      () => missed.push("start"),
      () => missed.push("fallback"),
    );
    expect(missed).toEqual(["fallback", "start"]);
  });

  test("writes a plain join failure to its notice file, not the control pipe", () => {
    const notices: string[] = [];
    const control: string[] = [];
    const started: string[] = [];
    const watched: number[] = [];
    runLauncher(
      parseLauncherArgs(["gone", "plain", "9", "C:\\notice.txt", "program", "arg"]),
      new FakeKernel(),
      {
        writeControl: (line) => control.push(line),
        writeNotice: (path, text) => notices.push(`${path}:${text.trim()}`),
        run: () => started.push("plain"),
        watch: (_kernel, owner) => watched.push(owner),
      },
    );
    expect(started).toEqual(["plain"]);
    expect(notices).toEqual(["C:\\notice.txt:fallback"]);
    expect(control).toEqual([]);
    expect(watched).toEqual([9]);

    const lineControl: string[] = [];
    runLauncher(
      parseLauncherArgs(["gone", "line", "9", "", "sh", "true"]),
      new FakeKernel(),
      {
        writeControl: (line) => lineControl.push(line),
        writeNotice: () => undefined,
        run: () => undefined,
        watch: () => undefined,
      },
    );
    expect(lineControl).toEqual(["fallback"]);
  });

  test("watches its owner and ends its own tree when the owner is gone", () => {
    const kernel = new FakeKernel();
    kernel.live.add(50);
    let tick = (): void => {};
    const killed: number[] = [];
    const exits: number[] = [];
    watchOwner(kernel, 50, {
      setInterval: (handler) => {
        tick = handler;
        return 1;
      },
      taskkill: (pid) => {
        killed.push(pid);
        return true;
      },
      exit: (code) => exits.push(code),
    });
    tick();
    expect(killed).toEqual([]);
    kernel.live.delete(50);
    tick();
    expect(killed).toEqual([process.pid]);
    expect(exits).toEqual([]);
  });

  test("says once when the job cannot be made, and the fallback ends by pid", async () => {
    const root = await tempRoot();
    const kernel = lineKernel({ createFails: true });
    const warnings: string[] = [];
    const started = startWindowsLine({
      line: "true",
      cwd: root,
      env: { ...process.env },
      kernel,
      launcherPath: FAKE_LAUNCHER,
      shell: testShell(),
      warn: (message) => warnings.push(message),
    });
    const pid = started.child.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    const exited = new Promise<void>((resolve) => started.child.once("exit", () => resolve()));
    expect(killWindowsTree(kernel, pid, "SIGKILL")).toBe(true);
    await exited;
    expect(kernel.taskkills).toContain(pid);
  }, 20_000);

  test("says once when the launcher cannot join a job that exists", async () => {
    const root = await tempRoot();
    const warnings: string[] = [];
    const outcome = await runLine({
      line: "true",
      cwd: root,
      env: { FAKE_LAUNCHER_FALLBACK: "1" },
      signal: new AbortController().signal,
      platform: "win32",
      jobKernel: lineKernel(),
      launcherPath: FAKE_LAUNCHER,
      shell: testShell(),
      warn: (message) => warnings.push(message),
    });
    expect(outcome.exitCode).toBe(0);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  }, 20_000);
  test("says once when a plain launcher cannot join a job, without writing to the server's stderr", async () => {
    const root = await tempRoot();
    const kernel = lineKernel();
    const warnings: string[] = [];
    let stderr = "";
    const release = join(root, "release");
    const started = startWindowsProgram({
      program: process.execPath,
      args: [
        "-e",
        `const { existsSync } = require("node:fs"); while (!existsSync(${JSON.stringify(release)})) await Bun.sleep(10);`,
      ],
      cwd: root,
      env: { ...process.env, FAKE_LAUNCHER_FALLBACK: "1" },
      kernel,
      launcherPath: FAKE_LAUNCHER,
      warn: (message) => warnings.push(message),
    });
    started.child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    // The warning arrives while the program still runs, not when its pipes close.
    await waitUntil(() => warnings.length > 0, 5_000);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    expect(stderr).not.toContain("fallback");
    expect(started.child.exitCode).toBeNull();
    const closed = new Promise<void>((resolve) => started.child.once("close", () => resolve()));
    writeFileSync(release, "go\n");
    await closed;
    killWindowsTree(kernel, started.child.pid ?? 0, "SIGKILL");
  }, 20_000);

  test("removes the launcher's directory when the launcher exits, not only on close", async () => {
    const root = await tempRoot();
    const launcher = join(root, "launcher.ts");
    // A grandchild keeps the inherited stderr open, so close arrives later.
    writeFileSync(
      launcher,
      `Bun.spawn([process.execPath, "-e", "await Bun.sleep(1_000)"], { stdio: ["ignore", "ignore", "inherit"] }); process.exit(0);\n`,
    );
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = root;
    try {
      const started = startWindowsProgram({
        program: process.execPath,
        args: ["-e", ""],
        cwd: root,
        env: { ...process.env },
        kernel: new FakeKernel(),
        launcherPath: launcher,
        warn: () => undefined,
      });
      await new Promise<void>((resolve) => started.child.once("exit", () => resolve()));
      expect(readdirSync(root).filter((name) => name.startsWith("operad-launcher-"))).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
  }, 20_000);
});

test("the launcher's entry point ignores console events and reports a join failure", () => {
  let ignored = 0;
  const control: string[] = [];
  const watched: number[] = [];
  main({
    argv: ["gone", "line", "9", "", "sh", "true"],
    kernel: new FakeKernel(),
    ignore: () => {
      ignored += 1;
    },
    writeControl: (line) => control.push(line),
    writeNotice: () => undefined,
    run: (_args, line) => line("started"),
    watch: (_kernel, owner) => watched.push(owner),
  });
  expect(ignored).toBe(1);
  expect(control).toContain("fallback");
  expect(watched).toEqual([9]);
});

test("a plain launcher restores the console before it starts its program", () => {
  let restored = 0;
  const started: string[] = [];
  const fakeSpawn = ((program: string) => {
    started.push(program);
    return { once: () => undefined };
  }) as unknown as typeof spawn;
  runLauncherProgram(
    parseLauncherArgs(["", "plain", "0", "", "program"]),
    () => undefined,
    {
      restoreConsole: () => {
        restored += 1;
      },
      spawn: fakeSpawn,
    },
  );
  expect(restored).toBe(1);
  expect(started).toEqual(["program"]);
});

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

  test("an exited launcher's reused pid is not taskkilled", () => {
    const kernel = new FakeKernel();
    const job = jobFor(kernel, 840, [840]);
    rememberJobTree({
      name: job.name,
      pid: 840,
      job,
      launcherLive: () => false,
    });
    // The launcher left the job, and the pid now belongs to another process.
    kernel.jobs.get(job.name)?.members.delete(840);
    kernel.live.add(840);
    expect(killWindowsTree(kernel, 840, "SIGKILL")).toBe(false);
    expect(kernel.jobs.get(job.name)?.terminated).toBe(true);
    expect(kernel.taskkills).toEqual([]);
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
      shell: testShell(),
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

test("a launcher that exited on its own still has its job ended", async () => {
  const signals: (string | number)[] = [];
  await createGroupStop({
    clock: manualClock(),
    killGroup: (_pid, signal) => {
      signals.push(signal);
      return true;
    },
    pid: () => 701,
    sentinelExited: () => true,
    readySeen: () => true,
    ready: Promise.resolve(),
    platform: "win32",
  })();
  expect(signals).toEqual(["SIGKILL"]);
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

  test("a reused launcher pid does not end another step's tree", async () => {
    const kernel = new FakeKernel();
    const first: StepMarker = { runId: "run-first", step: "first", home: "/home-first" };
    const second: StepMarker = { runId: "run-second", step: "second", home: "/home-second" };
    jobFor(kernel, 830, [830]);
    withStepMarker(first, () => trackRoot(830));
    killWindowsTree(kernel, 830, "SIGKILL");
    jobFor(kernel, 830, [831]);
    withStepMarker(second, () => trackRoot(830));

    const found = await reapStep(first, undefined, {
      platform: "win32",
      jobKernel: kernel,
      treeWaitMs: 0,
    });
    expect(found).toEqual([]);
    expect(jobTreeOf(830)).toBeDefined();
    expect(kernel.live.has(831)).toBe(true);
    await reapStep(second, undefined, { platform: "win32", jobKernel: kernel, treeWaitMs: 0 });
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

describe("a kept worker's job", () => {
  test("is named from its token and joined before the first reply starts", () => {
    const kernel = new FakeKernel();
    const job = joinKeptWorkerJob("abc123", { kernel, pid: 900 });
    expect(job?.name).toBe("Global\\operad-kept-abc123");
    expect(keptWorkerJobName("abc123")).toBe(job?.name ?? "");
    expect(kernel.calls).toEqual(["assign"]);
    expect(kernel.jobs.get("Global\\operad-kept-abc123")?.members.has(900)).toBe(true);
    job?.close();
    expect(kernel.calls).toEqual(["assign", "close"]);
    expect(kernel.jobs.get("Global\\operad-kept-abc123")?.closed).toBe(true);

    const refused = joinKeptWorkerJob("nope", {
      pid: 901,
      kernel: new FakeKernel({ createFails: true }),
    });
    expect(refused).toBeUndefined();
  });

  test("a stop finds the job by its token and ends the tree without a pid or a command line", async () => {
    const kernel = new FakeKernel();
    const token = "stop123";
    const name = keptWorkerJobName(token);
    const job = kernel.create(name);
    kernel.assign(job, 910);
    kernel.assign(job, 911);
    const root = await tempRoot();
    const record = {
      pid: 910,
      token,
      scope: "chat:C",
      key: "k",
      socket: join(root, "missing.sock"),
      meta: join(root, "missing.json"),
      session: null,
      startedAt: 0,
      lastUsedAt: 0,
    };
    await stopKeptWorker(record, { clock: manualClock(), platform: "win32", jobKernel: kernel, treeWaitMs: 0 });
    expect(kernel.jobs.get(name)?.terminated).toBe(true);
    expect(kernel.jobs.get(name)?.closed).toBe(true);
    expect(kernel.live.has(911)).toBe(false);
    expect(kernel.taskkills).toEqual([]);
  });

  test("a stop whose job name does not open signals nothing", async () => {
    const kernel = new FakeKernel();
    kernel.live.add(920);
    const root = await tempRoot();
    await stopKeptWorker(
      {
        pid: 920,
        token: "gone",
        scope: "chat:C",
        key: "k",
        socket: join(root, "missing.sock"),
        meta: join(root, "missing.json"),
        session: null,
        startedAt: 0,
        lastUsedAt: 0,
      },
      { clock: manualClock(), platform: "win32", jobKernel: kernel, treeWaitMs: 0 },
    );
    expect(kernel.live.has(920)).toBe(true);
    expect(kernel.taskkills).toEqual([]);
  });
});

describe("Git for Windows' sh", () => {
  test("is found beside the installation's git", () => {
    expect(shellCandidates("C:\\Program Files\\Git\\cmd\\git.exe")).toContain(
      "C:\\Program Files\\Git\\bin\\sh.exe",
    );
  });

  test("a terminal's POSIX shell name is run through that sh", () => {
    const sh = "C:\\Program Files\\Git\\bin\\sh.exe";
    expect(windowsShellArgv(["/bin/sh", "-ilc", "printf x"], sh)).toEqual([
      sh,
      "-ilc",
      "printf x",
    ]);
    expect(windowsShellArgv(["sh", "-il"], sh)).toEqual([sh, "-il"]);
    expect(windowsShellArgv(["/bin/sh", "-c", "x"], undefined)).toEqual([
      "/bin/sh",
      "-c",
      "x",
    ]);
    expect(windowsShellArgv(["/usr/bin/vim", "x"], sh)).toEqual(["/usr/bin/vim", "x"]);
    expect(windowsShellArgv(["C:\\Git\\bin\\sh.exe", "-il"], sh)).toEqual([
      "C:\\Git\\bin\\sh.exe",
      "-il",
    ]);
  });

  test("is resolved from the installed git, not a bare name on PATH", () => {
    const sh = "C:\\Program Files\\Git\\bin\\sh.exe";
    const found = findGitShell({
      platform: "win32",
      env: { PATH: "C:\\bin", ProgramFiles: "C:\\Program Files" },
      which: (command) => (command === "git" ? "C:\\Program Files\\Git\\cmd\\git.exe" : null),
      exists: (path) => path === sh,
      run: () => ({ code: 1, out: "" }),
    });
    expect(found).toBe(sh);
  });
});

describe("the console control handler", () => {
  test("calls SetConsoleCtrlHandler with NULL, TRUE and registers the signal listeners", () => {
    let handler: unknown = "not called";
    let add: number | undefined;
    const signals: NodeJS.Signals[] = [];
    ignoreConsoleEvents({
      symbols: {
        SetConsoleCtrlHandler: (value, adding) => {
          handler = value;
          add = adding;
          return 1;
        },
      },
      listen: (signal) => {
        signals.push(signal);
      },
    });
    expect(handler).toBeNull();
    expect(add).toBe(1);
    expect(signals).toEqual(["SIGINT", "SIGBREAK"]);
  });

  test("a plain launcher stops ignoring the console before it starts its program", () => {
    let handler: unknown = "not called";
    let add: number | undefined;
    restoreConsoleEvents({
      symbols: {
        SetConsoleCtrlHandler: (value, adding) => {
          handler = value;
          add = adding;
          return 1;
        },
      },
    });
    expect(handler).toBeNull();
    expect(add).toBe(0);
  });
});

const windowsOnly = describe.skipIf(process.platform !== "win32");

windowsOnly("on Windows", () => {
  const slash = (path: string): string => path.replaceAll("\\", "/");

  test("Bun accepts the launcher's config path", () => {
    const result = Bun.spawnSync({
      cmd: [process.execPath, ...LAUNCHER_FLAGS, "-e", "process.exit(0)"],
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect({ code: result.exitCode, stderr: result.stderr.toString() }).toEqual({
      code: 0,
      stderr: "",
    });
  });

  test("a shell line runs through Git's sh and its background process is ended with the tree", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sleep.pid");
    const outcome = await runLine({
      line: `(sleep 60 >/dev/null 2>&1 & cat /proc/$!/winpid > '${slash(pidFile)}')`,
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
        line: `(sleep 60 >/dev/null 2>&1 & cat /proc/$!/winpid > '${slash(pidFile)}')`,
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
