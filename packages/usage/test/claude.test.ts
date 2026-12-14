/**
 * Claude: the experimental Agent SDK usage answer becomes the plan and the
 * plan's windows, any other shape is one `unknown` row with a reason, and a
 * reading closes the session it started so no claude is left behind.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findProgram, listEnvCarriers, type JobHandle, type JobKernel } from "@operad-io/engine/platform";
import { isRecord } from "@operad-io/engine";
import { alive, cleanup, memoryStore, waitForGone, waitForPid } from "@operad-io/engine/testing";
import {
  CLAUDE_SESSION_MARKER,
  ClaudeAskError,
  SOURCES,
  SUBSCRIPTION_TYPE,
  USAGE_COMMAND,
  askClaudeUsage,
  claudeSdkEntry,
  createClaudeAsk,
  createClaudeSource,
  createUsagePlugin,
  parseClaudeUsage,
  startClaudeSession,
  stopClaudeSession,
  USAGE_HEADER,
  usageBlock,
  usageReport,
  type ClaudeSession,
  type Snapshot,
  type Source,
  type SourceEnv,
} from "../src/index.ts";
import { claude } from "../src/sources/claude.ts";

const scratch = mkdtempSync(join(tmpdir(), "usage-claude-test-"));
const fakeClaude = join(scratch, "claude");
writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
chmodSync(fakeClaude, 0o755);

/** The launcher from the engine's fixtures, for a Windows test on another system. */
const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

afterAll(async () => {
  rmSync(scratch, { recursive: true, force: true });
  await cleanup();
});

/** Lets the promises a tick started settle, without waiting on a clock. */
const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function envWith(overrides: Partial<SourceEnv> = {}): SourceEnv {
  return {
    agyCommand: join(scratch, "missing"),
    codexCommand: join(scratch, "missing"),
    grokCommand: join(scratch, "missing"),
    claudeCommand: fakeClaude,
    claudeSdkHome: undefined,
    piAuthFile: join(scratch, "auth.json"),
    opencodeGoUrl: "https://example.invalid/usage",
    fetch: (() => Promise.reject(new Error("no network in a test"))) as unknown as typeof fetch,
    timeoutMs: 10_000,
    ...overrides,
  };
}

/** A real-shaped answer: a plan, the named windows and one per-model window. */
const ANSWER = {
  session: { total_cost_usd: 0, model_usage: {} },
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 5, resets_at: "2026-12-14T03:29:59.955902+00:00" },
    seven_day: { utilization: 57, resets_at: "2026-12-15T00:59:59.955920+00:00" },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 20, resets_at: "2026-12-15T00:59:59.955920+00:00" },
    model_scoped: [{ display_name: "Fable", utilization: 49, resets_at: "2026-12-15T00:59:59.956044+00:00" }],
    extra_usage: { is_enabled: false },
  },
  behaviors: null,
};

describe("the answer becomes the plan and its windows", () => {
  test("the plugin reads Claude among its subscriptions", () => {
    expect(SOURCES.find((source) => source.id === "claude")?.title).toBe("Claude");
  });

  test("the Claude title names the plan the answer gives, and nothing more", () => {
    expect(claude.titleOf?.(parseClaudeUsage(ANSWER))).toBe("Claude max");
    expect(claude.titleOf?.(parseClaudeUsage({ subscription_type: "pro", rate_limits_available: false }))).toBe(
      "Claude pro",
    );
    expect(claude.titleOf?.(parseClaudeUsage({ rate_limits_available: false }))).toBe("Claude");
  });
  test("the plan and each window, with what is left and when it resets", () => {
    expect(parseClaudeUsage(ANSWER)).toEqual({
      plan: "max",
      windows: [
        { label: "5h", usedPercent: 5, resetsAt: Date.parse("2026-12-14T03:29:59.955902+00:00") },
        { label: "7d", usedPercent: 57, resetsAt: Date.parse("2026-12-15T00:59:59.955920+00:00") },
        {
          label: "7d",
          group: "Sonnet",
          usedPercent: 20,
          resetsAt: Date.parse("2026-12-15T00:59:59.955920+00:00"),
        },
        {
          label: "7d",
          group: "Fable",
          usedPercent: 49,
          resetsAt: Date.parse("2026-12-15T00:59:59.956044+00:00"),
        },
      ],
    });
    expect(usageBlock("Claude", parseClaudeUsage(ANSWER), 0)).toBe(
      ["**Claude**", "5h 95% · 7d 43%", "Sonnet · 7d 80%", "Fable · 7d 51%"].join("\n"),
    );
  });

  test("an Opus weekly window gets its own group line in the reply", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 5 },
        seven_day: { utilization: 57 },
        seven_day_opus: { utilization: 100 },
      },
    });
    expect(usageBlock("Claude max", snapshot, 0)).toBe("**Claude max**\n5h 95% · 7d 43%\nOpus · 7d 0%");
  });

  test("a model's window is not repeated when its named key gave it too", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        seven_day_opus: { utilization: 12 },
        seven_day_sonnet: { utilization: 20 },
        model_scoped: [
          { display_name: "Opus", utilization: 12 },
          { display_name: "opus", utilization: 12 },
          { display_name: "Sonnet", utilization: 20 },
          { display_name: "Fable", utilization: 49 },
        ],
      },
    });
    expect(snapshot.windows).toEqual([
      { label: "7d", group: "Opus", usedPercent: 12 },
      { label: "7d", group: "Sonnet", usedPercent: 20 },
      { label: "7d", group: "Fable", usedPercent: 49 },
    ]);
  });

  test("a null or malformed window is left out, not guessed at", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "pro",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: null, resets_at: null },
        seven_day: { utilization: "57" },
        seven_day_opus: { utilization: 12 },
        seven_day_sonnet: null,
        model_scoped: [{ utilization: 3 }, { display_name: "Fable", utilization: 4 }],
      },
    });
    expect(snapshot).toEqual({
      plan: "pro",
      windows: [
        { label: "7d", group: "Opus", usedPercent: 12 },
        { label: "7d", group: "Fable", usedPercent: 4 },
      ],
    });
  });

  test("unused windows are no window; a used-up one is limited", () => {
    expect(
      parseClaudeUsage({ subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: null } }),
    ).toEqual({ plan: "max", windows: [], error: "claude gave no rate limit windows" });
    const usedUp = parseClaudeUsage({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 100 } },
    });
    expect(usageBlock("Claude", usedUp, 0)).toBe("**Claude**\n5h 0%");
  });
});

describe("a shape this plugin does not know is one unknown row with a reason", () => {
  test("rate_limits_available false says plan limits do not apply", () => {
    expect(parseClaudeUsage({ subscription_type: "pro", rate_limits_available: false, rate_limits: null })).toEqual({
      plan: "pro",
      windows: [],
      error: "plan limits do not apply to this Claude Code login",
    });
  });

  test("a missing or changed field is a shape this plugin does not know", () => {
    const shape = "claude gave usage in a shape this plugin does not know";
    expect(parseClaudeUsage(null)).toEqual({ windows: [], error: shape });
    expect(parseClaudeUsage({ subscription_type: "max" })).toEqual({ plan: "max", windows: [], error: shape });
    expect(parseClaudeUsage({ rate_limits_available: true })).toEqual({
      windows: [],
      error: "claude gave no rate limits",
    });
  });

  test("an ask that fails reports its reason and never throws", async () => {
    const timeout = createClaudeSource(() => Promise.reject(new ClaudeAskError("timeout", "slow")));
    expect(await timeout.read(envWith())).toEqual({ windows: [], error: "claude did not answer in time" });
    const broken = createClaudeSource(() => Promise.reject(new Error("boom")));
    expect(await broken.read(envWith())).toEqual({
      windows: [],
      error: "claude's usage answer could not be read",
    });
    const missing = createClaudeSource(() => {
      throw new ClaudeAskError("start", "missing");
    });
    expect(await missing.read(envWith())).toEqual({ windows: [], error: "claude could not be started" });
    const noReader = createClaudeSource(() => Promise.reject(new ClaudeAskError("sdk", "missing")));
    expect(await noReader.read(envWith())).toEqual({
      windows: [],
      error: "claude's usage reader is not installed",
    });
  });

  test("a reading whose answer changed under it is unknown, not a failed tick", async () => {
    const source = createClaudeSource(() => Promise.resolve({ something_else: true }));
    expect(usageBlock("Claude", await source.read(envWith()), 0)).toBe(
      "**Claude**\nclaude gave usage in a shape this plugin does not know",
    );
  });
});

/** A session that answers `answer`, counts its asks, and records its close. */
function fakeSession(
  answer: () => Promise<unknown>,
  counts: { asks: number; closes: number },
): ClaudeSession {
  return {
    askUsage: () => {
      counts.asks += 1;
      return answer();
    },
    close: () => {
      counts.closes += 1;
      return Promise.resolve();
    },
  };
}

describe("the session is started once and closed", () => {
  test("one ask, one close, on a good answer", async () => {
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() => Promise.resolve(fakeSession(() => Promise.resolve(ANSWER), counts)));
    expect(parseClaudeUsage(await ask(fakeClaude, 1_000, undefined))).toMatchObject({ plan: "max" });
    expect(counts).toEqual({ asks: 1, closes: 1 });
  });

  test("a session that does not answer is closed and its reading says so", async () => {
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() => Promise.resolve(fakeSession(() => new Promise<never>(() => undefined), counts)));
    const error = await ask(fakeClaude, 5, undefined).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("timeout");
    expect(counts).toEqual({ asks: 1, closes: 1 });
  });

  test("a session whose ask throws is closed too", async () => {
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() =>
      Promise.resolve(fakeSession(() => Promise.reject(new Error("no answer")), counts)),
    );
    await expect(ask(fakeClaude, 1_000, undefined)).rejects.toBeInstanceOf(ClaudeAskError);
    expect(counts.closes).toBe(1);
  });

  test("a claude that fails to start is a start failure, not an unread answer", async () => {
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() =>
      Promise.resolve({
        ...fakeSession(() => Promise.resolve(ANSWER), counts),
        started: () => Promise.reject(new Error("spawn claude ENOENT")),
      }),
    );
    const error = await ask(fakeClaude, 1_000, undefined).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("start");
    expect(counts).toEqual({ asks: 0, closes: 1 });
    expect(
      await createClaudeSource(() => Promise.reject(new ClaudeAskError("start", "missing"))).read(envWith()),
    ).toEqual({ windows: [], error: "claude could not be started" });
  });

  test("a claude that does not start in time is a timeout, and is closed", async () => {
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() =>
      Promise.resolve({
        ...fakeSession(() => Promise.resolve(ANSWER), counts),
        started: () => new Promise<never>(() => undefined),
      }),
    );
    const error = await ask(fakeClaude, 5, undefined).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("timeout");
    expect(counts).toEqual({ asks: 0, closes: 1 });
  });

  test("a command that is not on the machine is not a subscription", async () => {
    expect(await claude.available(envWith({ claudeCommand: join(scratch, "missing") }))).toBe(false);
    expect(await claude.available(envWith())).toBe(true);
    let starts = 0;
    const ask = createClaudeAsk(async () => {
      starts += 1;
      return fakeSession(() => Promise.resolve(ANSWER), { asks: 0, closes: 0 });
    });
    await expect(ask(join(scratch, "missing"), 1_000, undefined)).rejects.toMatchObject({ kind: "start" });
    expect(starts).toBe(0);
  });

  test("a tick starts one session at most, and none before its interval", async () => {
    const store = memoryStore();
    const counts = { starts: 0, asks: 0, closes: 0 };
    const source = createClaudeSource(
      createClaudeAsk(async () => {
        counts.starts += 1;
        return fakeSession(() => Promise.resolve(ANSWER), counts);
      }),
    );
    let now = 0;
    const plugin = createUsagePlugin({ sources: [source], env: () => envWith(), now: () => now });
    const tick = plugin.onTick;
    if (tick === undefined) throw new Error("the plugin declares a tick");
    const ctx = { store, settings: { refreshMinutes: 15 }, logger: { write: () => undefined } } as never;
    await tick(ctx);
    await drain();
    expect(counts.starts).toBe(1);
    now = 14 * 60_000;
    await tick(ctx);
    await drain();
    expect(counts.starts).toBe(1);
    now = 15 * 60_000;
    await tick(ctx);
    await drain();
    expect(counts.starts).toBe(2);
    expect(counts.closes).toBe(2);
    const stored = await store.get(SUBSCRIPTION_TYPE, "claude");
    expect(stored?.data).toMatchObject({ title: "Claude max", plan: "max" });
    expect(await usageReport(store, envWith(), now, [source])).toBe(
      `${USAGE_HEADER}\n**Claude max**\n5h 95% · 7d 43%\nSonnet · 7d 80%\nFable · 7d 51%`,
    );
  });

  test("the home's claude install is the SDK loaded, with no prompt and skipBehaviors", async () => {
    const home = join(scratch, "home");
    const project = join(home, "plugins");
    const packageDirectory = join(project, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "operad-plugins", private: true }));
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "0.3.319",
        type: "module",
        exports: { ".": "./index.js" },
      }),
    );
    // A fake SDK whose close leaves the claude it started running, so the
    // reading's own stop is what ends it.
    writeFileSync(
      join(packageDirectory, "index.js"),
      [
        'import { spawn } from "node:child_process";',
        "export const calls = [];",
        "export let promptFirst;",
        "export function query(params) {",
        "  const child = spawn(process.execPath, [\"-e\", \"await Bun.sleep(30_000)\"], {",
        "    env: params.options.env,",
        '    stdio: "ignore",',
        "  });",
        "  promptFirst =",
        '    typeof params.prompt === "string"',
        '      ? Promise.resolve({ type: "user", content: params.prompt })',
        "      : params.prompt[Symbol.asyncIterator]().next();",
        "  calls.push({",
        "    prompt: typeof params.prompt,",
        "    options: params.options,",
        '    marker: params.options.env.OPERAD_USAGE_CLAUDE,',
        "    child: child.pid,",
        "  });",
        "  return {",
        "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (opts) => {",
        "      calls.push({ skipBehaviors: opts.skipBehaviors });",
        '      return { subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: { utilization: 5 } } };',
        "    },",
        "    close: () => calls.push({ closed: true }),",
        "  };",
        "}",
      ].join("\n"),
    );
    const entry = join(packageDirectory, "index.js");
    expect(claudeSdkEntry(home)).toBe(entry);
    const answer = await askClaudeUsage(fakeClaude, 5_000, home);
    expect(parseClaudeUsage(answer)).toEqual({
      plan: "max",
      windows: [{ label: "5h", usedPercent: 5 }],
    });
    const loaded = (await import(pathToFileURL(entry).href)) as {
      calls: {
        prompt?: string;
        options?: Record<string, unknown>;
        marker?: string;
        child?: number;
        skipBehaviors?: boolean;
        closed?: boolean;
      }[];
      promptFirst?: Promise<unknown>;
    };
    const start = loaded.calls[0];
    expect(start?.prompt).toBe("object");
    expect(start?.options?.["persistSession"]).toBe(false);
    expect(start?.options?.["tools"]).toEqual([]);
    // The prompt is an async iterable that never yields: a sentinel that is
    // ready at once wins the race when nothing was sent to a model.
    expect(loaded.promptFirst).toBeDefined();
    expect(await Promise.race([loaded.promptFirst, Promise.resolve("no prompt")])).toBe("no prompt");
    expect(loaded.calls.slice(1)).toEqual([{ skipBehaviors: true }, { closed: true }]);
    expect(start?.marker).toBeString();
    try {
      expect(await listEnvCarriers(CLAUDE_SESSION_MARKER, start?.marker ?? "")).toEqual([]);
      if (start?.child !== undefined) await waitForGone(start.child, 5_000);
    } finally {
      if (start?.child !== undefined && alive(start.child)) process.kill(start.child, "SIGKILL");
    }
  });

  test("a claude that outlives its close is stopped, so no reading leaves one", async () => {
    // A copy of this runtime, not a shell: macOS withholds the environment of
    // Apple's own binaries, and the marker is found by reading it.
    const marker = `usage-test-${process.pid}-${Date.now()}`;
    const child = Bun.spawn({
      cmd: [process.execPath, "-e", "await Bun.sleep(30_000)"],
      env: { ...process.env, [CLAUDE_SESSION_MARKER]: marker },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error("the slow claude did not start");
    try {
      const deadline = Date.now() + 5_000;
      while ((await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length === 0) {
        if (Date.now() >= deadline) throw new Error("the slow claude never carried the marker");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await stopClaudeSession(marker);
      expect(await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).toEqual([]);
      await waitForGone(pid, 5_000);
    } finally {
      if (alive(pid)) child.kill("SIGKILL");
    }
  });

  test("each plugin entry point gives the source the home the SDK is installed in", async () => {
    const home = join(scratch, "sdk-home");
    const seen: (string | undefined)[] = [];
    const snapshot: Snapshot = { windows: [{ label: "5h", usedPercent: 10 }] };
    const source: Source = {
      id: "claude",
      title: "Claude",
      available: () => Promise.resolve(true),
      read: () => Promise.resolve(snapshot),
    };
    const plugin = createUsagePlugin({
      sources: [source],
      env: (_settings, given) => {
        seen.push(given);
        return envWith();
      },
      now: () => 1_000,
    });
    const store = memoryStore();
    const prepare = plugin.objects?.[0]?.prepare;
    if (prepare === undefined) throw new Error("the plugin declares prepare");
    await prepare({ store, home, settings: { refreshMinutes: 15 } } as never);
    const tick = plugin.onTick;
    if (tick === undefined) throw new Error("the plugin declares a tick");
    await tick({ store, home, settings: { refreshMinutes: 15 }, logger: { write: () => undefined } } as never);
    await drain();
    const object = await store.get(SUBSCRIPTION_TYPE, "claude");
    if (object === undefined) throw new Error("the tick stored the subscription");
    const views = plugin.views?.[SUBSCRIPTION_TYPE];
    if (views === undefined) throw new Error("the plugin declares views");
    await views.load({ store, home, settings: {} } as never, object);
    const action = plugin.actions?.find((candidate) => candidate.name === USAGE_COMMAND);
    if (action === undefined) throw new Error("the plugin declares /usage");
    await action.run({ store, home, settings: {} } as never, {});
    expect(seen).toEqual([home, home, home, home]);
  });
});

/** A job kernel that records what was asked of it, for a Windows test on another system. */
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

test("on Windows the reading starts claude in a job and its close ends that job", async () => {
  const script = join(scratch, "windows-claude.js");
  const pidFile = join(scratch, "windows-claude.pid");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
      "setInterval(() => undefined, 1000);\n",
  );
  // A fake SDK that starts claude with the spawn it was handed, records which
  // one that was, and answers one usage request.
  const sdkEntry = join(scratch, "fake-sdk-windows.mjs");
  writeFileSync(
    sdkEntry,
    [
      "export const calls = [];",
      "export function query(params) {",
      "  calls.push({ spawn: typeof params.options.spawnClaudeCodeProcess });",
      "  const child = params.options.spawnClaudeCodeProcess?.({",
      `    command: ${JSON.stringify(process.execPath)},`,
      `    args: [${JSON.stringify(script)}],`,
      "    cwd: process.cwd(),",
      "    env: { ...process.env },",
      "    signal: new AbortController().signal,",
      "  });",
      "  return {",
      "    initializationResult: async () => ({}),",
      "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({",
      '      subscription_type: "max",',
      "      rate_limits_available: true,",
      "      rate_limits: { five_hour: { utilization: 5 } },",
      "    }),",
      "    close: () => child?.stdin?.end(),",
      "  };",
      "}",
    ].join("\n"),
  );
  const kernel = new FakeKernel();
  const session = await startClaudeSession(
    { sdkEntry, executable: "claude" },
    { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
  );
  const pid = await waitForPid(pidFile);
  expect(parseClaudeUsage(await session.askUsage())).toEqual({
    plan: "max",
    windows: [{ label: "5h", usedPercent: 5 }],
  });
  try {
    await session.close();
    // The job is the handle: the close ended it rather than looking up a marker.
    expect([...kernel.jobs.values()].map(({ terminated, closed }) => ({ terminated, closed }))).toEqual([
      { terminated: true, closed: true },
    ]);
  } finally {
    // The fake kernel ends no real process; the test's own child leaves here.
    if (alive(pid)) process.kill(pid, "SIGKILL");
    await waitForGone(pid, 5_000);
  }
});

test("a session whose claude never came up fails as a start, not as an unread answer", async () => {
  // A fake SDK whose claude exits before its first-connect answer.
  const sdkEntry = join(scratch, "fake-sdk-no-start.mjs");
  writeFileSync(
    sdkEntry,
    [
      "export function query() {",
      "  return {",
      '    initializationResult: async () => { throw new Error("the claude exited"); },',
      "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({}),",
      "    close: () => undefined,",
      "  };",
      "}",
    ].join("\n"),
  );
  const session = await startClaudeSession({ sdkEntry, executable: "claude" }, { platform: "darwin" });
  const ask = createClaudeAsk(() => Promise.resolve(session));
  const error = await ask(fakeClaude, 1_000, undefined).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(ClaudeAskError);
  expect((error as ClaudeAskError).kind).toBe("start");
});

// ── the real claude ───────────────────────────────────────────────────────

/** Whether the machine has a claude on `PATH` that is logged in: the real test's gate. */
function realClaude(): string | undefined {
  const found = findProgram("claude");
  if (found === undefined) return undefined;
  const status = Bun.spawnSync(["claude", "auth", "status"], {
    env: process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 20_000,
  });
  try {
    const parsed: unknown = JSON.parse(status.stdout.toString());
    return typeof parsed === "object" && parsed !== null && Reflect.get(parsed, "loggedIn") === true
      ? found.path
      : undefined;
  } catch {
    return undefined;
  }
}

/** This process's live descendant claudes, as `pid stat command`; a zombie is dead already. */
function claudeDescendants(): string[] {
  const ps = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,stat=,comm="], {
    env: process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const rows: { pid: number; ppid: number; stat: string; comm: string }[] = [];
  for (const line of ps.stdout.toString().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), stat: match[3] ?? "", comm: match[4] ?? "" });
  }
  const found: string[] = [];
  const walk = (parent: number): void => {
    for (const row of rows) {
      if (row.ppid !== parent) continue;
      if (!row.stat.startsWith("Z") && row.comm.toLowerCase().includes("claude")) {
        found.push(`${row.pid} ppid=${row.ppid} ${row.stat} ${row.comm}`);
      }
      walk(row.pid);
    }
  };
  walk(process.pid);
  return found;
}

/** Waits, on a short bound, until this process has no claude descendant. */
async function waitForNoClaude(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = claudeDescendants();
    if (left.length === 0) return;
    if (Date.now() >= deadline) throw new Error(`claude is still running after the reading: ${left.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const realCommand = realClaude();

test.skipIf(realCommand === undefined)("a real claude answers its usage, spends nothing, and leaves no claude behind", async () => {
  const command = realCommand ?? "claude";
  const answer = await askClaudeUsage(command, 20_000, undefined);
  if (!isRecord(answer) || !isRecord(answer["session"])) throw new Error("the real claude gave no session totals");
  // A reading that sent a prompt would report the model's work here.
  expect(answer["session"]["total_cost_usd"]).toBe(0);
  expect(answer["session"]["model_usage"]).toEqual({});
  const snapshot = parseClaudeUsage(answer);
  expect(snapshot.error).toBeUndefined();
  expect(snapshot.plan).toBeDefined();
  expect(snapshot.windows.length).toBeGreaterThan(0);
  await waitForNoClaude(10_000);
});
