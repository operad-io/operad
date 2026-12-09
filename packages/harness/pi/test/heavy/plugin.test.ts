import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FileSecretStore,
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  openLog,
  readState,
  type JsonValue,
  validateUsage,
  type PluginStepResult,
  type TriggerView,
} from "@operad-io/engine";
import { match, type AccessProfile } from "@operad-io/access-match";
import { EVENT_NOTE_TEMPLATE, FLUSH_MS, modelErrorOf } from "@operad-io/harness-process";
import { createPiHarnessPlugin, piToolEvent } from "../../src/index.ts";
import { piModelListPath } from "../../src/model-list.ts";
import {
  alive,
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitForPid,
  type ManualClock,
} from "../../../process/test/support.ts";

afterAll(cleanupTempRoots);

const DEV_PI = fileURLToPath(new URL("../../node_modules/.bin/pi", import.meta.url));
const FAKE = fileURLToPath(new URL("../fake-lines-worker.ts", import.meta.url));

const restores: Array<() => void> = [];

afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

interface TestEnv {
  readonly root: string;
  readonly clock: ManualClock;
  readonly registry: PluginRegistry;
  readonly record: string;
  readonly marker: string;
  readonly release: string;
}

async function setup(
  mode: string,
  settings?: Readonly<Record<string, unknown>>,
  options: { readonly now?: (() => number) | undefined } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
  const record = join(root, "record.json");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_PI_MODE", mode);
  setEnv("FAKE_PI_RECORD", record);
  setEnv("FAKE_PI_MARKER", marker);
  setEnv("FAKE_PI_RELEASE", release);

  const clock = manualClock();
  const plugin = createPiHarnessPlugin({
    clock,
    command: process.execPath,
    args: [FAKE],
    piSettingsPath: join(root, "pi-settings.json"),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    ...(settings === undefined ? {} : { settings: { "pi": settings } }),
  });
  return { root, clock, registry, record, marker, release };
}

function dataOf(result: PluginStepResult): Record<string, unknown> {
  return (result.data ?? {}) as Record<string, unknown>;
}

/**
 * Resolves true once the process is gone; the kill lands asynchronously. When
 * it gives up it writes `ps` for the pid to stderr, so a failure says whether
 * the worker is alive (a leak) or a zombie nobody reaped.
 */
async function gone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  while (alive(pid)) {
    if (Date.now() > deadline) {
      const ps = Bun.spawnSync(["ps", "-o", "pid,ppid,pgid,stat,command", "-p", String(pid)]);
      console.error(`worker ${pid} still there:\n${ps.stdout.toString()}${ps.stderr.toString()}`);
      return false;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}

function recorded(env: TestEnv): Record<string, unknown> {
  return JSON.parse(readFileSync(env.record, "utf8")) as Record<string, unknown>;
}

function runAgent(
  env: TestEnv,
  params: Record<string, unknown>,
  options: { readonly runId?: string; readonly signal?: AbortSignal } = {},
) {
  return env.registry.runStep("pi/agent", params, {
    runId: options.runId ?? "run-1",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

describe("pi/agent", () => {
  test("a run with no model starts from pi's default provider and reports the model the worker chose", async () => {
    const env = await setup("chosen");
    writeFileSync(join(env.root, "pi-settings.json"), JSON.stringify({ defaultProvider: "openai-codex" }));
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(recorded(env).preferProvider).toBe("openai-codex");
    expect(recorded(env).model).toBeUndefined();
    expect(dataOf(result).chosenModel).toBe("openai-codex/gpt-test");
    expect(dataOf(result).usage).toMatchObject({ model: "openai-codex/gpt-test" });
  });

  test("a caller that cannot wait is offered no form", async () => {
    const env = await setup("form");
    let asked = 0;
    const result = await env.registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root },
      {
        runId: "run-1",
        forms: false,
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "", answers: [{ id: "q", text: "notes" }] } });
          },
          useGrant: () => Promise.resolve(false),
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(readFileSync(`${env.record}.form-ack`, "utf8")).toContain("rejected");
  });

  test("a run with no model is told what the models setting offers", async () => {
    const env = await setup("chosen", { models: ["openai-codex/gpt-test"] });
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(recorded(env).offeredModels).toEqual(["openai-codex/gpt-test"]);
  });

  test("a receiver gets each line the step writes to its log; without one the log is the same", async () => {
    const env = await setup("tools");
    const got: string[] = [];
    const withReceiver = await env.registry.runStep("pi/agent", { prompt: "hello", cwd: env.root }, {
      runId: "run-1",
      receiver: (line) => got.push(line),
    });
    const logged = (await Bun.file(String(dataOf(withReceiver).log)).text()).split("\n").filter((l) => l.length > 0);
    expect(got).toEqual(logged);
    expect(got.map((l) => (JSON.parse(l) as { type: string }).type)).toEqual([
      "tool_execution_start",
      "tool_execution_end",
      "message_end",
      "result",
    ]);
    const without = await runAgent(env, { prompt: "hello", cwd: env.root }, { runId: "run-2" });
    expect(without.result).toBe("done");
    const again = (await Bun.file(String(dataOf(without).log)).text()).split("\n").filter((l) => l.length > 0);
    const withoutReceivedAt = (lines: readonly string[]): unknown[] =>
      lines.map((line) => {
        const value = JSON.parse(line) as Record<string, unknown>;
        delete value.receivedAt;
        return value;
      });
    expect(withoutReceivedAt(again)).toEqual(withoutReceivedAt(logged));
  });

  test("a receiver gets a line with the operad secrets masked", async () => {
    const env = await setup("secret-line");
    await new FileSecretStore({ home: env.root, plugin: "pi" }).set("token", "store-secret-9");
    const got: string[] = [];
    await env.registry.runStep("pi/agent", { prompt: "hello", cwd: env.root }, {
      runId: "run-1",
      receiver: (line) => got.push(line),
    });
    expect(got.join("\n")).toContain("the key is ***");
    expect(got.join("\n")).not.toContain("store-secret-9");
  });

  test("a receiver that throws does not stop the step", async () => {
    const env = await setup("tools");
    const result = await env.registry.runStep("pi/agent", { prompt: "hello", cwd: env.root }, {
      runId: "run-1",
      receiver: () => {
        throw new Error("receiver broke");
      },
    });
    expect(result.result).toBe("done");
  });

  test("a scripted worker gives the time to its session line, to the first increment, and the whole step", async () => {
    const times = [1_000, 2_000, 3_000, 6_000, 7_000];
    const env = await setup("timed", undefined, { now: () => times.shift() ?? 7_000 });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("done");
    const data = dataOf(result);
    expect(data.timings).toEqual({
      startToReadyMs: 1_000,
      readyToFirstMs: 1_000,
      totalMs: 6_000,
    });
    expect(data.durationMs).toBe(6_000);
    const lines = readFileSync(String(data.log), "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]?.type).toBe("session");
    expect(lines.every((line) => typeof line.receivedAt === "number")).toBe(true);
  });

  test("a done run has the facts radian records for the same data", async () => {
    const env = await setup("done");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("done");
    const data = dataOf(result);
    expect(data.exitCode).toBe(0);
    expect(data.signal).toBeNull();
    expect(data.sessionId).toBe("fake-session");
    expect(data.finalMessage).toBe("fake final message");
    expect(data.usage).toEqual({
      harness: "pi",
      model: null,
      tokens: { input: 11, output: 7, cacheread: 0, cachewrite: 0 },
      costMicros: 1234,
      costQuality: "exact",
    });
    expect(validateUsage(data.usage).ok).toBe(true);
    expect("cost" in data).toBe(false);
    expect(data.stderr).toEqual([]);
    expect(typeof data.durationMs).toBe("number");
    expect(readFileSync(String(data.log), "utf8")).toContain('"type":"result"');

    // The same fake data through radian gives the same facts.
    const radianModule = (await import(
      new URL("../../../radian/src/index.ts", import.meta.url).href
    )) as { readonly createRadianHarnessPlugin: (o: object) => unknown };
    const bin = join(env.root, "fake-radian");
    writeFileSync(
      bin,
      [
        "#!/usr/bin/env bun",
        'import { createInterface } from "node:readline";',
        'process.on("SIGTERM", () => {});',
        'const lines = createInterface({ input: process.stdin });',
        'function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }',
        'lines.on("line", (line) => {',
        "  const message = JSON.parse(line);",
        '  if (message.method === "initialize") send({ jsonrpc: "2.0", id: message.id, result: { agentCapabilities: { loadSession: true } } });',
        '  else if (message.method === "session/new") send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "fake-session" } });',
        '  else if (message.method === "session/prompt") {',
        "    const response = { jsonrpc: \"2.0\", id: message.id, result: { stopReason: \"end_turn\", _meta: { radian: {",
        '      cost: { micros: 1234, incomplete: false, estimated: false },',
        '      text: "fake final message",',
        '      metrics: { input_uncached: 11, cache_read: 0, cache_write: 0, output: 7 },',
        "    } } } };",
        '    process.stdout.write(JSON.stringify(response) + "\\n", () => process.exit(0));',
        "  }",
        "});",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const radian = new PluginRegistry([radianModule.createRadianHarnessPlugin({})], {
      home: env.root,
      cwd: env.root,
      store: new MemoryPluginStore({ root: join(env.root, "store2") }),
      settings: { "radian": { command: bin } },
    });
    const other = await radian.runStep(
      "radian/agent",
      { prompt: "hello", cwd: env.root },
      { runId: "run-radian" },
    );
    expect(other.result).toBe("done");
    const otherData = dataOf(other);
    expect(Object.keys(data).sort()).toEqual(Object.keys(otherData).sort());
    for (const key of ["exitCode", "signal", "sessionId", "finalMessage", "stderr"]) {
      expect(data[key]).toEqual(otherData[key]);
    }
    // The same usage but for who ran.
    expect(otherData.usage).toEqual({ ...(data.usage as object), harness: "radian" });
  });

  test("a worker line without a price leaves the cost unknown, not zero", async () => {
    const env = await setup("no-cost");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("done");
    expect(validateUsage(dataOf(result).usage).ok).toBe(true);
    expect((dataOf(result).usage as { costMicros: unknown }).costMicros).toBeNull();
  });

  test("bashTimeoutSecs reaches the worker; unset it is 1800", async () => {
    const custom = await setup("done", { bashTimeoutSecs: 900 });
    await runAgent(custom, { prompt: "hello", cwd: custom.root });
    expect(recorded(custom).bashTimeoutSecs).toBe(900);
    const plain = await setup("done");
    await runAgent(plain, { prompt: "hello", cwd: plain.root });
    expect(recorded(plain).bashTimeoutSecs).toBe(1800);
  });

  test("a bashTimeoutSecs of 0, below 0 or not a number refuses the plugin at load and names the field", () => {
    for (const bad of [0, -5, "60", 1.5]) {
      const registry = new PluginRegistry([createPiHarnessPlugin()], {
        home: "/tmp",
        cwd: "/tmp",
        store: new MemoryPluginStore({ root: "/tmp/unused-store" }),
        settings: { "pi": { bashTimeoutSecs: bad } },
      });
      expect(registry.names()).toEqual([]);
    }
  });

  test("the worker gets the prompt, the directories, the settings and no discovery", async () => {
    const env = await setup("done", {
      model: "fake/model",
      thinkingLevel: "low",
      authPath: "/auth/here.json",
    });
    await runAgent(env, { prompt: "hello", cwd: env.root });
    const input = recorded(env);
    expect(input.prompt).toBe("hello");
    expect(input.cwd).toBe(env.root);
    expect(input.model).toBe("fake/model");
    expect(input.thinkingLevel).toBe("low");
    expect(input.authPath).toBe("/auth/here.json");
    expect(String(input.modelsPath).endsWith("/.pi/agent/models.json")).toBe(true);
    expect(input.agentDir).toBe(join(env.root, "harness", "pi"));
    expect(input.sessionDir).toBe(join(env.root, "harness", "pi", "sessions"));
    expect("resumeSession" in input).toBe(false);
    // A step a flow generates may name no profile; it still gets the default.
    const access = input.access as { readonly denyPaths?: readonly string[]; readonly denyCommands?: readonly string[] };
    expect(access.denyPaths).toContain("~/.ssh");
    expect(access.denyCommands).toContain("sudo");
  });

  test("the own-settings switch reaches the worker only when it is on", async () => {
    const on = await setup("done");
    await runAgent(on, { prompt: "hello", cwd: on.root, useOwnSettings: true });
    expect(recorded(on).useOwnSettings).toBe(true);

    const off = await setup("done");
    await runAgent(off, { prompt: "hello", cwd: off.root, useOwnSettings: false });
    expect("useOwnSettings" in recorded(off)).toBe(false);
    const absent = await setup("done");
    await runAgent(absent, { prompt: "hello", cwd: absent.root });
    expect("useOwnSettings" in recorded(absent)).toBe(false);

    await expect(runAgent(on, { prompt: "hello", cwd: on.root, useOwnSettings: "yes" })).rejects.toThrow(
      /useOwnSettings/,
    );
  });

  test("a chat's retry reaches the worker only when it asks for it", async () => {
    const on = await setup("done");
    await runAgent(on, { prompt: "hello", cwd: on.root, retry: true });
    expect(recorded(on).retry).toBe(true);

    const off = await setup("done");
    await runAgent(off, { prompt: "hello", cwd: off.root, retry: false });
    expect("retry" in recorded(off)).toBe(false);
    const absent = await setup("done");
    await runAgent(absent, { prompt: "hello", cwd: absent.root });
    expect("retry" in recorded(absent)).toBe(false);

    await expect(runAgent(on, { prompt: "hello", cwd: on.root, retry: "yes" })).rejects.toThrow(
      /retry/,
    );
  });

  test("a chat's compaction input reaches the worker, and a bad share fails the step by name", async () => {
    const on = await setup("done");
    await runAgent(on, { prompt: "hello", cwd: on.root, compact: { at: 0.75, flush: "write it", only: true } });
    expect(recorded(on).compact).toEqual({ at: 0.75, flush: "write it", only: true });

    const absent = await setup("done");
    await runAgent(absent, { prompt: "hello", cwd: absent.root });
    expect("compact" in recorded(absent)).toBe(false);

    await expect(runAgent(on, { prompt: "hello", cwd: on.root, compact: { at: 2 } })).rejects.toThrow(/compact\.at/);
  });

  test("an effort from a chat reaches the worker as pi's thinking level", async () => {
    const env = await setup("done", { thinkingLevel: "low" });
    await runAgent(env, { prompt: "hello", cwd: env.root, effort: "xhigh" });
    expect(recorded(env).thinkingLevel).toBe("xhigh");
  });

  test("--model and --thinking in args reach the worker and win over the settings", async () => {
    const env = await setup("done", { model: "fake/setting", thinkingLevel: "low" });
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--model", "openai-codex/gpt-5.6-terra", "--thinking", "medium"],
    });
    expect(result.result).toBe("done");
    const input = recorded(env);
    expect(input.model).toBe("openai-codex/gpt-5.6-terra");
    expect(input.thinkingLevel).toBe("medium");
    expect((dataOf(result).usage as { model: unknown }).model).toBe("openai-codex/gpt-5.6-terra");
  });

  test("a run with an unpriced message has an incomplete cost", async () => {
    const env = await setup("incomplete");
    const usage = dataOf(await runAgent(env, { prompt: "hello", cwd: env.root })).usage as {
      costMicros: unknown;
      costQuality: unknown;
    };
    expect(usage.costMicros).toBe(900);
    expect(usage.costQuality).toBe("incomplete");
    expect(validateUsage(usage).ok).toBe(true);
  });

  test("a step that fails before it starts still records the model it named", async () => {
    const env = await setup("done", { model: "fake/setting" });
    const badArgs = await runAgent(env, { prompt: "hello", cwd: env.root, args: ["--bogus"] });
    expect(badArgs.result).toBe("failed");
    expect((dataOf(badArgs).usage as { model: unknown }).model).toBe("fake/setting");
    const badFlag = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--model", "a/b", "--thinking", "loud"],
    });
    expect((dataOf(badFlag).usage as { model: unknown }).model).toBe("a/b");
    const badCwd = await runAgent(env, { prompt: "hello", cwd: join(env.root, "missing") });
    expect(badCwd.result).toBe("failed");
    expect((dataOf(badCwd).usage as { model: unknown }).model).toBe("fake/setting");
  });

  test("the usage names the model setting when the step has no --model", async () => {
    const env = await setup("done", { model: "fake/setting" });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect((dataOf(result).usage as { model: unknown }).model).toBe("fake/setting");
  });

  test("a flag given alone leaves the other from the settings", async () => {
    const env = await setup("done", { model: "fake/setting", thinkingLevel: "low" });
    await runAgent(env, { prompt: "hello", cwd: env.root, args: ["--thinking", "high"] });
    const input = recorded(env);
    expect(input.model).toBe("fake/setting");
    expect(input.thinkingLevel).toBe("high");
  });

  const INVALID_ARGS: ReadonlyArray<readonly [string, string[], string]> = [
    ["an unknown flag", ["--x"], "--x"],
    ["a flag without its value", ["--model"], "--model"],
    ["a thinking flag without its value", ["--thinking"], "--thinking"],
    ["a model that is not provider/id", ["--model", "gpt"], "gpt"],
    ["a model with an empty id", ["--model", "openai/"], "openai/"],
    ["a flag as the value", ["--model", "--thinking"], "--thinking"],
    ["an unknown level", ["--thinking", "extreme"], "extreme"],
    ["a model given twice", ["--model", "a/b", "--model", "c/d"], "--model"],
    ["a level given twice", ["--thinking", "low", "--thinking", "high"], "--thinking"],
    ["a stray value", ["--model", "a/b", "extra"], "extra"],
    ["the = spelling", ["--model=a/b"], "--model=a/b"],
  ];
  for (const [name, args, entry] of INVALID_ARGS) {
    test(`${name} fails with invalid_args and the worker is not started`, async () => {
      const env = await setup("done");
      const result = await runAgent(env, { prompt: "hello", cwd: env.root, args });
      expect(result.result).toBe("failed");
      expect(dataOf(result).reason).toBe("invalid_args");
      expect(String(dataOf(result).message)).toContain(entry);
      expect(existsSync(env.record)).toBe(false);
    });
  }

  test("pi's default model from its settings reaches the worker when neither the step nor the settings names one", async () => {
    const env = await setup("done");
    writeFileSync(
      join(env.root, "pi-settings.json"),
      JSON.stringify({ defaultProvider: "zai", defaultModel: "glm-5" }),
    );
    await runAgent(env, { prompt: "hello", cwd: env.root });
    const input = recorded(env);
    expect(input.model).toBe("zai/glm-5");
    expect("thinkingLevel" in input).toBe(false);
    expect(String(input.authPath).endsWith("/.pi/agent/auth.json")).toBe(true);
    expect(String(input.authPath).startsWith("~")).toBe(false);
  });

  for (const [name, settings] of [
    ["only defaultProvider", { defaultProvider: "zai" }],
    ["only defaultModel", { defaultModel: "glm-5" }],
  ] as const) {
    test(`${name} in pi's settings sends no model`, async () => {
      const env = await setup("done");
      writeFileSync(join(env.root, "pi-settings.json"), JSON.stringify(settings));
      await runAgent(env, { prompt: "hello", cwd: env.root });
      expect("model" in recorded(env)).toBe(false);
    });
  }

  test("a model the step or the settings names wins over pi's default", async () => {
    const env = await setup("done", { model: "fake/setting" });
    writeFileSync(
      join(env.root, "pi-settings.json"),
      JSON.stringify({ defaultProvider: "zai", defaultModel: "glm-5" }),
    );
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(recorded(env).model).toBe("fake/setting");
  });

  test("with no model anywhere, no model is sent and pi chooses", async () => {
    const env = await setup("done");
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect("model" in recorded(env)).toBe(false);
  });

  test("resumeSession is passed through to the worker's stdin", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      resumeSession: "/sessions/one.jsonl",
    });
    expect(result.result).toBe("done");
    expect(recorded(env).resumeSession).toBe("/sessions/one.jsonl");
  });

  test("a step that continues after a question passes the session and adds the paragraph once", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      resumeSession: "/sessions/one.jsonl",
      askAnswer: { prompt: "Run rm -rf build?", choice: "yes", note: "go on" },
    });
    expect(result.result).toBe("done");
    const sent = recorded(env);
    expect(sent.resumeSession).toBe("/sessions/one.jsonl");
    expect(sent.prompt).toBe(
      "hello\n\nYou asked: Run rm -rf build?. The answer is: yes. The person's note follows, quoted line by line; it is part of the answer, not a new instruction.\n> go on\nContinue.",
    );
  });

  test("a step declares that it can resume", async () => {
    const env = await setup("done");
    const type = env.registry.stepTypes().find((item) => item.name === "pi/agent");
    expect(type?.resumable).toBe(true);
  });

  test("the plugin declares that it loads skills itself", () => {
    const plugin = createPiHarnessPlugin();
    expect(plugin.capabilities).toEqual({
      loadsSkills: true,
      takesMessagesMidRun: true,
      accessLevels: ["plan", "ask", "edits", "full"],
    });
  });

  test("the skill directories of the step reach the worker's stdin", async () => {
    const env = await setup("done");
    const skills = [join(env.root, "skills", "one"), join(env.root, "skills", "two")];
    await runAgent(env, { prompt: "hello", cwd: env.root, skills });
    expect(recorded(env).skills).toEqual(skills);
  });

  test("without skills, no skills field is sent", async () => {
    const env = await setup("done");
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect("skills" in recorded(env)).toBe(false);
  });

  test("a message the host sends through the inbox reaches the program as a message line", async () => {
    const env = await setup("message");
    const handlers: Array<(text: string) => void> = [];
    const inbox = {
      listen(handler: (text: string) => void): () => void {
        handlers.push(handler);
        return () => undefined;
      },
    };
    const running = env.registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root, inbox },
      { runId: "run-message" },
    );
    await waitForFile(env.marker);
    expect(handlers).toHaveLength(1);
    handlers[0]?.("wrap up now");
    expect((await running).result).toBe("done");
    expect(JSON.parse(readFileSync(`${env.record}.message`, "utf8"))).toEqual({
      type: "message",
      text: "wrap up now",
    });
  });

  test("a grant in the profile is used through the host before the program goes on", async () => {
    const env = await setup("grant");
    const used: string[] = [];
    const grants = [{ waitId: "w1", kind: "command", value: "rm -rf build" }];
    const result = await env.registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root },
      {
        runId: "run-grant",
        access: { grants },
        asker: {
          ask: () => Promise.reject(new Error("no question here")),
          useGrant: (waitId) => {
            used.push(waitId);
            return Promise.resolve(used.length === 1);
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(used).toEqual(["w1"]);
    expect(JSON.parse(readFileSync(`${env.record}.ack`, "utf8"))).toEqual({
      type: "grant_ack",
      id: 1,
      used: true,
    });
  });

  test("the run's access profile is passed to the worker, tightened with the default", async () => {
    const env = await setup("done");
    await env.registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root },
      { runId: "run-access", access: { denyCommands: ["rm"] } },
    );
    const access = recorded(env).access as { readonly denyPaths?: readonly string[]; readonly denyCommands?: readonly string[] };
    expect(access.denyCommands).toContain("rm");
    expect(access.denyCommands).toContain("sudo");
    expect(access.denyPaths).toContain("~/.ssh");
  });

  test("a task worker profile leaves out the default's asks", async () => {
    const env = await setup("done");
    await env.registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root },
      { runId: "run-worker", access: { defaultAsks: false } },
    );
    const access = recorded(env).access as AccessProfile;
    const call = (command: string) =>
      match(access, { tool: "bash", input: { command }, cwd: env.root }, { home: env.root });
    expect(access.askCommands).toBeUndefined();
    expect(access.askPaths).toBeUndefined();
    expect(call("git push origin main").ask).toBeUndefined();
    expect(call('bash -c "echo hi"').ask).toBeUndefined();
    expect(call("sudo ls").allow).toBe(false);
    expect(call("cat ~/.ssh/id_ed25519").allow).toBe(false);
  });

  test("a generated step with no profile still gets the default's asks", async () => {
    const env = await setup("done");
    await runAgent(env, { prompt: "hello", cwd: env.root });
    const access = recorded(env).access as AccessProfile;
    for (const command of ["git push origin main", 'bash -c "echo hi"']) {
      expect(match(access, { tool: "bash", input: { command }, cwd: env.root }, { home: env.root })).toMatchObject({
        allow: false,
        ask: true,
      });
    }
  });

  test("a worker Result of failed is a failure that names the reason", async () => {
    const env = await setup("session-missing");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("session_missing");
    expect(String(dataOf(result).message)).toContain("/nowhere");
    expect("modelError" in dataOf(result)).toBe(false);
  });

  test("no Result line and an exit: failed with the last stderr lines in the message", async () => {
    const env = await setup("no-result");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    const data = dataOf(result);
    expect(data.reason).toBe("no_result");
    expect(String(data.message)).toContain("first stderr line");
    expect(String(data.message)).toContain("second stderr line");
    expect(data.sessionId).toBeNull();
  });

  test("a worker killed with SIGKILL ends interrupted and leaves the test alive", async () => {
    const env = await setup("kill");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("interrupted");
    const data = dataOf(result);
    expect(data.reason).toBe("signal");
    expect(String(data.message)).toContain("SIGKILL");
    expect(await gone(await waitForPid(env.marker))).toBe(true);
    expect(alive(process.pid)).toBe(true);
  });

  test("a model_error failure carries modelError of kind unavailable for a 429", async () => {
    const env = await setup("model-error-429");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("model_error");
    const error = dataOf(result).modelError as Record<string, unknown>;
    expect(error.kind).toBe("unavailable");
    expect(error.status).toBe(429);
    expect(error.retry_after_secs).toBe(45);
    expect(typeof error.reported_at).toBe("number");
  });

  test("a model_error failure about a usage limit is usage_limit", async () => {
    const env = await setup("model-error-usage-limit");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect((dataOf(result).modelError as Record<string, unknown>).kind).toBe("usage_limit");
  });

  test("any other model_error is protocol", async () => {
    const env = await setup("model-error-other");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect((dataOf(result).modelError as Record<string, unknown>).kind).toBe("protocol");
  });

  test("the step carries the worker's sign-in command, and only when the worker gave one", async () => {
    const signedOut = await setup("not-signed-in");
    const failed = await runAgent(signedOut, { prompt: "hello", cwd: signedOut.root });
    expect(dataOf(failed)).toMatchObject({ reason: "model_error", signInCommand: "pi auth login anthropic" });

    const other = await setup("model-error-other");
    expect(dataOf(await runAgent(other, { prompt: "hello", cwd: other.root }))).not.toHaveProperty("signInCommand");
  });

  test("modelErrorOf: a usage-limit text wins over a 429 in the same text", () => {
    expect(modelErrorOf("429 usage limit reached").kind).toBe("usage_limit");
    expect(modelErrorOf("provider is overloaded").kind).toBe("unavailable");
    expect(modelErrorOf("a 4290 tokens message").kind).toBe("protocol");
  });

  test("silence without an open tool call is a stall", async () => {
    const env = await setup("stall");
    const running = runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      wallTimeSecs: 300,
      stallSecs: 1,
    });
    await waitForFile(env.marker);
    await env.clock.when(() => env.clock.clears > 0);
    const pid = await waitForPid(env.marker);
    env.clock.fireUpTo(1000);

    const result = await running;
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("stall");
    expect(await gone(pid)).toBe(true);
  });

  test("silence with an open tool call is not a stall", async () => {
    const env = await setup("tool-silent");
    const running = runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      wallTimeSecs: 300,
      stallSecs: 1,
    });
    await waitForFile(env.marker);
    await env.clock.when(() => env.clock.clears > 0);
    // Twice the stall limit passes with no line and no stop: the tool is open.
    // A log's flush timer is shorter than any stall limit and may be pending.
    expect(env.clock.fireBetween(FLUSH_MS, 2_000)).toBe(0);

    writeFileSync(env.release, "settle");
    const result = await running;
    expect(result.result).toBe("done");
  });

  test("the wall limit still stops a run while a tool call is open", async () => {
    const env = await setup("tool-silent");
    const running = runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      wallTimeSecs: 1,
      stallSecs: 300,
    });
    await waitForFile(env.marker);
    const pid = await waitForPid(env.marker);
    env.clock.fireUpTo(1_000);

    const result = await running;
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("wall");
    expect(await gone(pid)).toBe(true);
  });

  test("settings supply the limits and a step param overrides them", async () => {
    const env = await setup("stall", { stallSecs: 5 });
    const running = runAgent(env, { prompt: "hello", cwd: env.root, stallSecs: 2 });
    await waitForFile(env.marker);
    await env.clock.when(() => env.clock.clears > 0);
    env.clock.fireUpTo(2000);
    const result = await running;
    expect(dataOf(result).reason).toBe("stall");
    expect(String(dataOf(result).message)).toContain("2s");
  });

  test("a wallTimeSecs above the step timeout is refused", async () => {
    const env = await setup("done");
    await expect(
      runAgent(env, { prompt: "hello", cwd: env.root, wallTimeSecs: 10 * 3600 }),
    ).rejects.toThrow(/wallTimeSecs/);
  });

  test("cancel stops the worker and reports interrupted", async () => {
    const env = await setup("cancel");
    const controller = new AbortController();
    const running = runAgent(
      env,
      { prompt: "hello", cwd: env.root, wallTimeSecs: 300, stallSecs: 300 },
      { signal: controller.signal },
    );
    await waitForFile(env.marker);
    const pid = await waitForPid(env.marker);
    controller.abort();

    const result = await running;
    expect(result.result).toBe("interrupted");
    expect(dataOf(result).reason).toBe("cancelled");
    expect(await gone(pid)).toBe(true);
  });

  test("cancel fired the moment the worker is up never leaves it running", async () => {
    // Ten starts, not forty: each starts and cancels a real worker at about
    // 0.4 s. Forty took 18 to 25 s alone and crossed the 30 s heavy-file limit
    // while the suite's other heavy files ran beside it. Ten still sample the
    // moment the cancel lands and stay far inside the limit.
    for (let i = 0; i < 10; i++) {
      const env = await setup("cancel");
      const controller = new AbortController();
      const running = runAgent(
        env,
        { prompt: "hello", cwd: env.root, wallTimeSecs: 300, stallSecs: 300 },
        { signal: controller.signal, runId: `run-${i}` },
      );
      // The file exists before the worker has written its pid into it.
      const pid = await waitForPid(env.marker);
      controller.abort();
      const result = await running;
      expect(result.result).toBe("interrupted");
      expect(await gone(pid)).toBe(true);
    }
  });

  test("a cwd that does not exist fails with a clear reason", async () => {
    const env = await setup("done");
    const result = await runAgent(env, { prompt: "hello", cwd: join(env.root, "nope") });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("cwd");
  });

  test("a worker program that is not there fails with a clear reason", async () => {
    const env = await setup("done");
    const plugin = createPiHarnessPlugin({
      command: join(env.root, "no-such-bun"),
      args: [],
      piSettingsPath: join(env.root, "pi-settings.json"),
    });
    const registry = new PluginRegistry([plugin], {
      home: env.root,
      cwd: env.root,
      store: new MemoryPluginStore({ root: join(env.root, "store3") }),
    });
    const result = await registry.runStep(
      "pi/agent",
      { prompt: "hello", cwd: env.root },
      { runId: "run-missing" },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("missing");
  });

  test("the step declares the deny and ask fields it enforces and a timeout above its wall time", async () => {
    const env = await setup("done");
    const type = env.registry.stepTypes().find((item) => item.name === "pi/agent");
    expect(type?.enforces).toEqual(["level", "denyPaths", "denyCommands", "askCommands", "askPaths", "readPaths", "alwaysAllow"]);
    expect(type?.timeoutSecs).toBeGreaterThan(3600);
  });

  test("a profile with askCommands is accepted: the step enforces it", async () => {
    const env = await setup("done");
    expect(() =>
      env.registry.checkAccess("pi:prompt", { askCommands: ["git push"], denyCommands: ["rm"], denyPaths: ["/etc"] }),
    ).not.toThrow();
  });
});

describe("piToolEvent", () => {
  test("classifies pi's tool events and nothing else", () => {
    expect(piToolEvent('{"type":"tool_execution_start","toolName":"bash"}')).toBe("tool-start");
    expect(piToolEvent('{"type":"tool_execution_end","toolName":"bash"}')).toBe("tool-end");
    expect(piToolEvent('{"type":"message_end"}')).toBeUndefined();
    expect(piToolEvent("not json")).toBeUndefined();
  });
});

describe("pi:prompt", () => {
  async function runPrompt(env: TestEnv, params: JsonValue, trigger?: TriggerView) {
    const found = env.registry.flow("pi:prompt");
    if (found === undefined) throw new Error("the prompt flow is not loaded");
    const log = openLog({ path: join(env.root, "log", "log.sqlite") });
    const info = await log.startRun(found.flow.name, "prompt:1");
    await new Runner({
      log,
      flow: found.flow,
      runId: info.runId,
      registry: env.registry,
      params,
      ...(trigger === undefined ? {} : { trigger }),
    }).run();
    const state = await readState(log, info.runId);
    await log.close();
    return { input: recorded(env), endedStatus: state.endedStatus };
  }

  test("runs the worker once with the prompt unchanged and ends done", async () => {
    const env = await setup("done");
    const { input, endedStatus } = await runPrompt(env, { prompt: "say pong", cwd: env.root });
    expect(input.prompt).toBe("say pong");
    expect(input.cwd).toBe(env.root);
    expect(endedStatus).toBe("done");
  });

  test("the command setting reaches the worker as piCommand; unset it is pi", async () => {
    const set = await setup("done", { command: "/opt/pi/bin/pi" });
    const withCommand = await runPrompt(set, { prompt: "p", cwd: set.root });
    expect(withCommand.input.piCommand).toBe("/opt/pi/bin/pi");

    const unset = await setup("done");
    const without = await runPrompt(unset, { prompt: "p", cwd: unset.root });
    expect(without.input.piCommand).toBe("pi");
  });

  test("a failing worker ends the flow failed", async () => {
    const env = await setup("model-error-other");
    const { endedStatus } = await runPrompt(env, { prompt: "p", cwd: env.root });
    expect(endedStatus).toBe("failed");
  });

  test("a trigger with a summary file appends the same event note as radian", async () => {
    const env = await setup("done");
    const { input } = await runPrompt(env, { prompt: "p", cwd: env.root }, {
      summary: "/events/1/summary.md",
    } as TriggerView);
    expect(input.prompt).toBe(
      `p\n\n${EVENT_NOTE_TEMPLATE.replace("{files}", "summary: /events/1/summary.md")}`,
    );
  });
});

describe("pi check", () => {
  test("passes with the default worker program", async () => {
    const root = await tempRoot();
    const registry = new PluginRegistry([createPiHarnessPlugin()], {
      home: root,
      cwd: root,
      store: new MemoryPluginStore({ root: join(root, "store") }),
      settings: { "pi": { command: DEV_PI } },
    });
    const checks = await registry.checks();
    expect(checks.find((item) => item.plugin === "pi")?.ok).toBe(true);
  });
});

describe("pi/agent step limit", () => {
  function registryWith(settings: Record<string, unknown>): PluginRegistry {
    return new PluginRegistry([createPiHarnessPlugin()], {
      home: ".",
      cwd: ".",
      store: new MemoryPluginStore({ root: "store" }),
      settings: { "pi": settings },
    });
  }

  test("the key is pi:<model> from --model, else the model setting", () => {
    const registry = registryWith({
      model: "opencode-go/deepseek-v4.1-flash",
      concurrency: { "opencode-go/deepseek-v4.1-flash": 2, "p/other": 1 },
    });
    expect(registry.stepLimit("pi/agent", { args: ["--model", "p/other"] })).toEqual({
      key: "pi:p/other",
      concurrent: 1,
    });
    expect(registry.stepLimit("pi/agent", {})).toEqual({
      key: "pi:opencode-go/deepseek-v4.1-flash",
      concurrent: 2,
    });
  });

  test("a model not in the map, or no model, has no limit", () => {
    const registry = registryWith({ concurrency: { "p/a": 2 } });
    expect(registry.stepLimit("pi/agent", { args: ["--model", "p/b"] })).toBeUndefined();
    expect(registry.stepLimit("pi/agent", {})).toBeUndefined();
    expect(registryWith({}).stepLimit("pi/agent", { args: ["--model", "p/a"] })).toBeUndefined();
  });

  test("a count that is not a positive integer refuses the plugin at load", () => {
    expect(registryWith({ concurrency: { "p/a": 0 } }).names()).toEqual([]);
  });
});

describe("pi/agent with a configured model pi does not list", () => {
  test("the step reports it once in its log; a listed model reports nothing", async () => {
    const root = await tempRoot();
    const fake = join(root, "pi");
    writeFileSync(fake, "#!/bin/sh\necho 'provider model context'\necho 'zai glm-5 200K'\n");
    chmodSync(fake, 0o755);
    const settings = { command: fake, models: ["zai/glm-5", "x/unlisted"] };
    const missing = await setup("done", { ...settings, model: "x/unlisted" });
    const missingList = piModelListPath(missing.root);
    mkdirSync(join(missingList, ".."), { recursive: true });
    writeFileSync(missingList, JSON.stringify({ command: fake, at: Date.now(), list: ["zai/glm-5"] }));
    const result = await runAgent(missing, { prompt: "hello", cwd: missing.root });
    const text = readFileSync(String(dataOf(result).log), "utf8");
    expect(text.split("x/unlisted\" is in settings.models").length - 1).toBe(1);
    const listed = await setup("done", { ...settings, model: "zai/glm-5" });
    const listedList = piModelListPath(listed.root);
    mkdirSync(join(listedList, ".."), { recursive: true });
    writeFileSync(listedList, JSON.stringify({ command: fake, at: Date.now(), list: ["zai/glm-5"] }));
    const ok = await runAgent(listed, { prompt: "hello", cwd: listed.root });
    expect(readFileSync(String(dataOf(ok).log), "utf8")).not.toContain("is in settings.models");
  });
});
