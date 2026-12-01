import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WINDOWS_NO_JOB_NOTICE,
  type JobHandle,
  type JobKernel,
} from "@operad-io/engine/platform";
import { findCommand, runAgent } from "../src/index.ts";
import { alive, cleanupTempRoots, manualClock, tempRoot, waitForPid, waitUntil } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

/** A kernel32 stand-in that can still end the real launcher process it is given. */
class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { terminated: boolean; closed: boolean }>();
  readonly taskkills: number[] = [];
  readonly opened: string[] = [];
  readonly #openEveryName: boolean;

  constructor(options: { readonly openEveryName?: boolean } = {}) {
    this.#openEveryName = options.openEveryName === true;
  }

  create(name: string): JobHandle {
    this.jobs.set(name, { terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    this.opened.push(name);
    if (!this.jobs.has(name) && this.#openEveryName) {
      this.jobs.set(name, { terminated: false, closed: false });
    }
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

test("a Windows agent that is a script entry starts on Bun instead of a .cmd shim", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const marker = join(root, "ran");
  const script = join(root, "agent.js");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "yes");\nprocess.exit(0);\n`,
  );
  const outcome = await runAgent({
    command: script,
    args: [],
    cwd: root,
    wallMs: 30_000,
    stallMs: 30_000,
    signal: new AbortController().signal,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    onLine() {},
  });
  expect(outcome.spawnError).toBeUndefined();
  expect(outcome.exitCode).toBe(0);
  expect(readFileSync(marker, "utf8")).toBe("yes");
}, 20_000);

test("a Windows stop asks over stdin before the job is ended", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const marker = join(root, "stopped");
  const script = [
    'const { writeFileSync } = require("node:fs");',
    "const reader = Bun.stdin.stream().getReader();",
    "let text = '';",
    "const next = async () => { for (;;) { const i = text.indexOf('\\n'); if (i !== -1) { const l = text.slice(0, i); text = text.slice(i + 1); return l; } const c = await reader.read(); if (c.done) return null; text += new TextDecoder().decode(c.value); } };",
    "await next();",
    "console.log(JSON.stringify({ ready: true }));",
    "const line = await next();",
    `writeFileSync(${JSON.stringify(marker)}, line ?? "none");`,
    "process.exit(0);",
  ].join("\n");
  const controller = new AbortController();
  const outcome = await runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: ["-e", script],
    cwd: root,
    stdin: "the prompt",
    stopLine: true,
    wallMs: 30_000,
    stallMs: 30_000,
    signal: controller.signal,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    onLine(line) {
      if (line.includes("ready")) controller.abort();
    },
  });
  expect(outcome.cancelled).toBe(true);
  expect(readFileSync(marker, "utf8").trim()).toBe("stop");
  expect([...kernel.jobs.values()][0]?.terminated).toBe(true);
}, 20_000);

test("a Windows program with no stop line gets EOF after its prompt instead of hanging", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const marker = join(root, "prompt");
  const script = [
    'const { writeFileSync } = require("node:fs");',
    "const text = await Bun.stdin.text();",
    `writeFileSync(${JSON.stringify(marker)}, text);`,
    "process.exit(0);",
  ].join("\n");
  const outcome = await runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: ["-e", script],
    cwd: root,
    stdin: "the prompt",
    wallMs: 30_000,
    stallMs: 0,
    signal: new AbortController().signal,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    onLine() {},
  });
  expect(outcome.wall).toBe(false);
  expect(outcome.exitCode).toBe(0);
  expect(readFileSync(marker, "utf8")).toBe("the prompt");
}, 20_000);

test("a Windows kept worker's first reply is stopped by a stop line and its job opened by token name", async () => {
  const kernel = new FakeKernel({ openEveryName: true });
  const root = await tempRoot();
  const ready = join(root, "ready");
  const stopped = join(root, "stopped");
  const script = join(root, "kept-worker.js");
  writeFileSync(
    script,
    [
      'const { writeFileSync } = require("node:fs");',
      "const reader = Bun.stdin.stream().getReader();",
      "let text = '';",
      "const next = async () => { for (;;) { const i = text.indexOf('\\n'); if (i !== -1) { const l = text.slice(0, i); text = text.slice(i + 1); return l; } const c = await reader.read(); if (c.done) return null; text += new TextDecoder().decode(c.value); } };",
      "await next();",
      `writeFileSync(${JSON.stringify(ready)}, "1");`,
      "const line = await next();",
      `writeFileSync(${JSON.stringify(stopped)}, line ?? "none");`,
      'console.log(JSON.stringify({ type: "result", result: "cancelled" }));',
      "process.exit(143);",
    ].join("\n"),
  );
  const controller = new AbortController();
  const running = runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: [script],
    cwd: root,
    stdin: JSON.stringify({ prompt: "hello" }),
    keep: { home: join(root, "home"), name: "pi", scope: "chat:C", key: "k" },
    wallMs: 30_000,
    stallMs: 0,
    signal: controller.signal,
    clock: manualClock(),
    platform: "win32",
    jobKernel: kernel,
    onLine() {},
  });
  await waitUntil(() => existsSync(ready), 10_000);
  controller.abort();
  const outcome = await running;
  expect(outcome.cancelled).toBe(true);
  expect(readFileSync(stopped, "utf8").trim()).toBe("stop");
  expect(kernel.opened.some((name) => name.startsWith("Global\\operad-kept-"))).toBe(true);
  expect([...kernel.jobs.values()].some((job) => job.terminated)).toBe(true);
}, 20_000);

test("a Windows stop-line run still answers a worker question through stdin", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const marker = join(root, "answer");
  const script = [
    'const { writeFileSync } = require("node:fs");',
    "const reader = Bun.stdin.stream().getReader();",
    "let text = '';",
    "const next = async () => { for (;;) { const i = text.indexOf('\\n'); if (i !== -1) { const l = text.slice(0, i); text = text.slice(i + 1); return l; } const c = await reader.read(); if (c.done) return null; text += new TextDecoder().decode(c.value); } };",
    "await next();",
    'console.log("need-answer");',
    "const line = await next();",
    `writeFileSync(${JSON.stringify(marker)}, line ?? "none");`,
    "process.exit(0);",
  ].join("\n");
  const outcome = await runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: ["-e", script],
    cwd: root,
    stdin: "the prompt",
    stopLine: true,
    wallMs: 30_000,
    stallMs: 30_000,
    signal: new AbortController().signal,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    onLine(line, reply) {
      if (line === "need-answer") reply("the answer");
    },
  });
  expect(outcome.exitCode).toBe(0);
  expect(readFileSync(marker, "utf8").trim()).toBe("the answer");
}, 20_000);

test("a first kept worker with no job is ended through its child handle", async () => {
  const kernel = new FakeKernel();
  const root = await tempRoot();
  const ready = join(root, "ready");
  const script = join(root, "ignoring-worker.js");
  writeFileSync(
    script,
    [
      'const { writeFileSync } = require("node:fs");',
      "const reader = Bun.stdin.stream().getReader();",
      "let text = '';",
      "const next = async () => { for (;;) { const i = text.indexOf('\\n'); if (i !== -1) { const l = text.slice(0, i); text = text.slice(i + 1); return l; } const c = await reader.read(); if (c.done) return null; text += new TextDecoder().decode(c.value); } };",
      "await next();",
      `writeFileSync(${JSON.stringify(ready)}, "1");`,
      // The stop line is ignored: only the host's own kill can end it.
      "for (;;) await Bun.sleep(1_000);",
    ].join("\n"),
  );
  const controller = new AbortController();
  const running = runAgent({
    command: process.execPath.replaceAll("\\", "/"),
    args: [script],
    cwd: root,
    stdin: JSON.stringify({ prompt: "hello" }),
    keep: { home: join(root, "home"), name: "pi", scope: "chat:C", key: "k" },
    wallMs: 30_000,
    stallMs: 0,
    signal: controller.signal,
    clock: manualClock(),
    platform: "win32",
    jobKernel: kernel,
    onLine() {},
  });
  await waitUntil(() => existsSync(ready), 10_000);
  controller.abort();
  const outcome = await running;
  expect(outcome.cancelled).toBe(true);
}, 20_000);

const windowsOnly = test.skipIf(process.platform !== "win32");

windowsOnly(
  "findCommand follows PATHEXT and an npm .cmd shim to the script entry",
  async () => {
    const root = await tempRoot();
    const script = join(root, "agent.js");
    writeFileSync(script, "process.exit(0);");
    writeFileSync(
      join(root, "agent.cmd"),
      `@ECHO off\r\n"${process.execPath}" "%~dp0\\agent.js" %*\r\n`,
    );
    expect(
      await findCommand("agent", {
        platform: "win32",
        path: root,
        env: { PATHEXT: ".CMD" },
        scriptRunner: process.execPath,
      }),
    ).toBe(script);
    expect(
      await findCommand(join(root, "agent"), {
        platform: "win32",
        env: { PATHEXT: ".CMD" },
        scriptRunner: process.execPath,
      }),
    ).toBe(script);
  },
  20_000,
);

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
