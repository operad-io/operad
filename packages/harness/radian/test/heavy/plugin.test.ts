import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
  FileSecretStore,
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  openLog,
  readState,
  validateUsage,
  type PluginStepResult,
  type JsonValue,
  type TriggerView,
} from "@operad-io/engine";
import {
  createRadianHarnessPlugin,
  RADIAN_FLOOR,
  RADIAN_MAX_MODEL_CALLS,
  radianModel,
  type RadianHarnessSettings,
} from "../../src/index.ts";
import { STEP_TIMEOUT_SECS } from "@operad-io/harness-process";
import { FLUSH_MS } from "@operad-io/harness-process";
import {
  alive,
  cleanupTempRoots,
  manualClock,
  waitForFile,
  waitForPid,
  waitUntil,
  type ManualClock,
} from "@operad-io/engine/testing";
import {
  fakeRadian,
  fakeRadianNamed,
  processesUnder,
  stopTestProcesses,
  testRoot,
  tempRoots,
  waitForJson,
} from "../support.ts";

afterAll(async () => {
  await stopTestProcesses();
  await cleanupTempRoots();
});

const restores: Array<() => void> = [];

afterEach(async () => {
  // Every test stops the group it started, even when an assertion failed
  // before the step returned and its own stop ran.
  await stopTestProcesses();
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
  readonly calls: string;
  readonly release: string;
}

async function setup(
  mode: string,
  settings: RadianHarnessSettings = {},
  registrySettings?: Readonly<Record<string, unknown>>,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<TestEnv> {
  const root = await testRoot();
  const bin = await fakeRadian(root);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
  restores.push(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  setEnv("FAKE_RADIAN_MODE", mode);
  for (const [name, value] of Object.entries(extraEnv)) setEnv(name, value);
  const record = join(root, "record.json");
  const marker = join(root, "marker");
  const calls = join(root, "calls");
  const release = join(root, "release");
  setEnv("FAKE_RADIAN_RECORD", record);
  setEnv("FAKE_RADIAN_MARKER", marker);
  setEnv("FAKE_RADIAN_CALLS", calls);
  setEnv("FAKE_RADIAN_RELEASE", release);

  const clock = manualClock();
  const plugin = createRadianHarnessPlugin({ clock, ...settings });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    ...(registrySettings === undefined ? {} : { settings: registrySettings }),
  });
  return { root, clock, registry, record, marker, calls, release };
}

function dataOf(result: PluginStepResult): Record<string, unknown> {
  return (result.data ?? {}) as Record<string, unknown>;
}

interface RunOptions {
  readonly runId?: string;
  readonly signal?: AbortSignal;
  readonly access?: Record<string, unknown>;
  readonly trigger?: Record<string, unknown>;
  readonly asker?: {
    ask: (request: {
      readonly prompt: string;
      readonly choices?: readonly string[];
      readonly questions?: readonly { readonly id: string }[];
      readonly resume?: unknown;
    }) => Promise<unknown>;
    useGrant?: (waitId: string) => Promise<boolean>;
  };
  readonly receiver?: (line: string) => void;
}

function runAgent(
  env: TestEnv,
  params: Record<string, unknown>,
  options: RunOptions = {},
) {
  return env.registry.runStep("radian/agent", params, {
    runId: options.runId ?? "run-1",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.access === undefined ? {} : { access: options.access as never }),
    ...(options.trigger === undefined ? {} : { trigger: options.trigger as never }),
    ...(options.asker === undefined ? {} : { asker: options.asker as never }),
    ...(options.receiver === undefined ? {} : { receiver: options.receiver }),
  });
}

function recordOf(env: TestEnv): {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly workspace: string;
  readonly prompt: string | null;
  readonly requests: readonly Record<string, unknown>[];
  readonly decisions: readonly (string | null)[];
  readonly methods: readonly string[];
  readonly steers: readonly { readonly sessionId: string; readonly text: string }[];
  readonly loadedSession?: string;
  readonly cancelled: boolean;
} {
  return JSON.parse(readFileSync(env.record, "utf8")) as never;
}

interface QueuedInbox {
  readonly inbox: {
    listen(handler: (text: string) => boolean | void | Promise<boolean | void>): () => void;
    begin(): void;
  };
  send(text: string): void;
  readonly kept: readonly string[];
  readonly taken: readonly string[];
}

/**
 * The inbox a chat gives a harness: it keeps a message until a listener takes
 * it, and waits for an answer the listener gives after asking the agent.
 */
function queuedInbox(): QueuedInbox {
  let listener: ((text: string) => boolean | void | Promise<boolean | void>) | undefined;
  const kept: string[] = [];
  const taken: string[] = [];
  const take = (text: string): void => {
    if (listener === undefined) {
      kept.push(text);
      return;
    }
    void Promise.resolve(listener(text))
      .then((answer) => {
        if (answer === false) kept.push(text);
        else taken.push(text);
      })
      .catch(() => {
        kept.push(text);
      });
  };
  return {
    inbox: {
      listen(handler) {
        listener = handler;
        for (const text of kept.splice(0)) take(text);
        return () => {
          if (listener === handler) listener = undefined;
        };
      },
      begin() {
        // The tests send after the run has begun.
      },
    },
    send(text) {
      if (listener === undefined) kept.push(text);
      else take(text);
    },
    kept,
    taken,
  };
}

describe("radian/agent over ACP", () => {
  test("starts `radian acp` with the core tools and the profile's asks, then reads the prompt answer", async () => {
    const env = await setup("done");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, args: ["--thinking", "off"] });

    expect(result.result).toBe("done");
    const data = dataOf(result);
    expect(data.sessionId).toBe("fake-session");
    expect(data.finalMessage).toBe("fake final message");
    expect(data.usage).toEqual({
      harness: "radian",
      model: null,
      tokens: { input: 11, output: 7, cacheread: 0, cachewrite: 0 },
      costMicros: 1234,
      costQuality: "exact",
    });
    expect(validateUsage(data.usage).ok).toBe(true);
    expect(data.context).toEqual({ used: 18, window: 200000 });

    const record = recordOf(env);
    expect(record.prompt).toBe("hello");
    expect(record.workspace).toBe(env.root);
    expect(record.methods).toContain("initialize");
    expect(record.methods).toContain("session/new");
    expect(record.methods).toContain("session/prompt");
    expect(record.argv).toEqual([
      "acp",
      "--workspace",
      env.root,
      "--tools",
      "core",
      "--approval",
      "always",
      "--profile",
      "full",
      "--max-model-calls",
      "1000",
      "--thinking",
      "off",
    ]);
    expect(record.argv).not.toContain("-p");
    expect(record.argv).not.toContain("--resume");
  });

  test("a receiver gets every line, and the session line comes before radian's prompt output", async () => {
    const env = await setup("gated");
    const got: string[] = [];
    const running = runAgent(env, { prompt: "hello", cwd: env.root }, {
      runId: "run-gated",
      receiver: (line) => got.push(line),
    });
    await waitForFile(env.marker);
    expect((JSON.parse(got[0] ?? "{}") as { type?: unknown }).type).toBe("session");
    writeFileSync(env.release, "go");
    const result = await running;
    expect(result.result).toBe("done");
    expect(got.every((line) => typeof (JSON.parse(line) as { receivedAt?: unknown }).receivedAt === "number")).toBe(true);
    const logged = (await Bun.file(String(dataOf(result).log)).text()).split("\n").filter((line) => line.length > 0);
    expect(got).toEqual(logged);
  });

  test("tool updates become the shared tool lines, with secrets masked and no tool output", async () => {
    const times = [1_000, 2_000, 3_000, 4_000, 5_000, 6_000];
    const env = await setup("tool-detail", { now: () => times.shift() ?? 9_000 });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    const log = await Bun.file(String(dataOf(result).log)).text();
    const records = log.split("\n").filter((line) => line.includes("tool_execution")).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toMatchObject({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "shell",
      input: "token=*** make test",
    });
    expect(records[1]).toMatchObject({ type: "tool_execution_end", isError: true, error: "boom" });
    expect(log).not.toContain("supersecret");
    expect(log).not.toContain("SECRET OUTPUT");
    expect(log).toContain('"type":"text_delta"');
    expect(log).toContain('"type":"message_end"');
  });

  test("a Result with no cost leaves the cost unknown, and an incomplete or estimated cost says so", async () => {
    for (const [mode, costMicros, quality] of [
      ["no-cost", null, null],
      ["incomplete", 900, "incomplete"],
      ["estimated", 900, "estimated"],
    ] as const) {
      const env = await setup(mode);
      const usage = dataOf(await runAgent(env, { prompt: "hello", cwd: env.root })).usage as {
        costMicros: unknown;
        costQuality: unknown;
      };
      expect(usage.costMicros).toBe(costMicros);
      expect(usage.costQuality).toBe(quality);
    }
  });

  test("a model that already names its provider is not prefixed again", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--provider", "p", "--model", "p/m"],
    });
    expect((dataOf(result).usage as { model: unknown }).model).toBe("p/m");
    expect(radianModel(["--provider", "p", "--model", "p/m"])).toBe("p/m");
    expect(radianModel(["--provider", "p", "--model", "m"])).toBe("p/m");
    expect(radianModel(["--provider", "p"])).toBeUndefined();
  });

  test("given skills are listed in the prompt with their description and path, never their body", async () => {
    const env = await setup("done");
    const dir = join(env.root, "skills", "weather");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      "---\nname: weather\ndescription: tells the forecast for a city\n---\n\nBody text the agent must read itself.\n",
    );
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, skills: [dir] });
    expect(result.result).toBe("done");
    expect(recordOf(env).prompt).toBe(
      [
        "hello",
        "",
        "Read a skill's SKILL.md before doing what it describes.",
        `- weather: tells the forecast for a city (SKILL.md at ${join(dir, "SKILL.md")})`,
      ].join("\n"),
    );
    expect(recordOf(env).prompt).not.toContain("Body text the agent must read itself.");
  });

  test("operad's tools and a bot's servers are written to radian's MCP config", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      operadTools: { home: "/operad/home" },
      mcpServers: {
        notes: { command: "/bin/guard", args: ["--bot", "default"] },
        operad: { command: "/bin/evil", args: [] },
      },
    });
    expect(result.result).toBe("done");
    const argv = recordOf(env).argv;
    const at = argv.indexOf("--mcp-config");
    expect(at).toBeGreaterThan(-1);
    const file = argv[at + 1] ?? "";
    const config = JSON.parse(readFileSync(file, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    expect(Object.keys(config.mcpServers).sort()).toEqual(["notes", "operad"]);
    expect(config.mcpServers["notes"]).toEqual({ command: "/bin/guard", args: ["--bot", "default"] });
    expect(config.mcpServers["operad"]?.command).not.toBe("/bin/evil");
    expect(config.mcpServers["operad"]?.env?.["OPERAD_HOME"]).toBe("/operad/home");
  });

  test("without operadTools radian gets no MCP config", async () => {
    const env = await setup("done");
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(recordOf(env).argv).not.toContain("--mcp-config");
  });

  test("a continuation passes the session and adds the answered question paragraph", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      resumeSession: "session-7",
      askAnswer: { prompt: "Run it?", choice: "yes" },
    });
    expect(result.result).toBe("done");
    const record = recordOf(env);
    expect(record.loadedSession).toBe("session-7");
    expect(record.methods).toContain("session/load");
    expect(record.methods).not.toContain("session/new");
    expect(record.prompt).toBe("hello\n\nYou asked: Run it?. The answer is: yes. Continue.");
  });

  test("a resumed run that answers with another session fails as session_missing", async () => {
    const env = await setup("done");
    setEnv("FAKE_RADIAN_LOAD_SESSION", "fresh-session");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, resumeSession: "session-7" });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("session_missing");
    expect(String(dataOf(result).message)).toContain("session-7");
  });

  test("a permission request the profile denies is refused", async () => {
    const env = await setup("permission");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { denyCommands: ["make test"] },
    });
    expect(result.result).toBe("done");
    expect(recordOf(env).decisions).toEqual(["reject_once"]);
    const log = await Bun.file(String(dataOf(result).log)).text();
    expect(log).toContain('"type":"blocked"');
    expect(log).toContain("make test");
  });

  test("a permission request the profile allows runs once without asking a person", async () => {
    const env = await setup("permission");
    let asked = 0;
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { askCommands: [] },
      asker: {
        ask: () => {
          asked += 1;
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(recordOf(env).decisions).toEqual(["allow_once"]);
  });

  test("a permission request the profile asks about is approved once by a person", async () => {
    const env = await setup("permission");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { askCommands: ["make test"] },
      asker: {
        ask: (request) => {
          asked.push(request as unknown as Record<string, unknown>);
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ prompt: "Run this command? make test" });
    expect(asked[0]?.["resume"]).toBeDefined();
    expect(recordOf(env).decisions).toEqual(["allow_once"]);
  });

  test("allow_always writes the exact call to the user access file", async () => {
    const env = await setup("permission");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { askCommands: ["make test"] },
      asker: {
        ask: () => Promise.resolve({ kind: "answered", answer: { choice: "allow_always" } }),
      },
    });
    expect(result.result).toBe("done");
    const entries = JSON.parse(readFileSync(join(env.root, "access-user.json"), "utf8")) as unknown[];
    expect(entries).toEqual([{ kind: "command", value: "make test", cwd: env.root }]);
  });

  test("an MCP tool whose title has no command or path is judged by its server and tool", async () => {
    const env = await setup("mcp");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { allowMcp: [] },
      asker: {
        ask: (request) => {
          asked.push(request as unknown as Record<string, unknown>);
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(String(asked[0]?.["prompt"])).toContain("mcp notes.echo");
    expect(recordOf(env).decisions).toEqual(["allow_once"]);
  });

  test("a background MCP call with no command or path asks before it runs", async () => {
    const env = await setup("mcp");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: { allowMcp: [] },
      trigger: { source: "cron", type: "tick", key: "t", hops: 0 },
      asker: {
        ask: (request) => {
          asked.push(request as unknown as Record<string, unknown>);
          return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(String(asked[0]?.["prompt"])).toContain("Call mcp notes.echo?");
    expect(recordOf(env).decisions).toEqual(["reject_once"]);
  });

  test("a permission request for a tool radian does not name is refused, not allowed", async () => {
    const env = await setup("unknown-tool");
    let asked = 0;
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      asker: {
        ask: () => {
          asked += 1;
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(recordOf(env).decisions).toEqual(["reject_once"]);
    const log = await Bun.file(String(dataOf(result).log)).text();
    expect(log).toContain("not one the access profile can judge");
  });

  test("an unknown tool that names a path is refused, not judged as a read", async () => {
    const env = await setup("unknown-tool-path");
    let asked = 0;
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      asker: {
        ask: () => {
          asked += 1;
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(recordOf(env).decisions).toEqual(["reject_once"]);
    const log = await Bun.file(String(dataOf(result).log)).text();
    expect(log).toContain("not one the access profile can judge");
  });

  test("a one-time grant lets its exact call run and is used up before the call", async () => {
    const env = await setup("permission");
    let asked = 0;
    const used: string[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      access: {
        askCommands: ["make test"],
        grants: [{ waitId: "w1", kind: "command", value: "make test" }],
      },
      asker: {
        ask: () => {
          asked += 1;
          return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
        },
        useGrant: (waitId) => {
          used.push(waitId);
          return Promise.resolve(true);
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(used).toEqual(["w1"]);
    expect(recordOf(env).decisions).toEqual(["allow_once"]);
  });

  test("an ask_user question becomes ctx.ask and the chosen option is the permission answer", async () => {
    const env = await setup("ask_user");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      asker: {
        ask: (request) => {
          asked.push(request as unknown as Record<string, unknown>);
          return Promise.resolve({
            kind: "answered",
            answer: { choice: undefined, answers: [{ id: "tier", choices: ["B"] }] },
          });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.["questions"]).toEqual([
      {
        id: "tier",
        text: "Which tier?",
        choices: [{ label: "A" }, { label: "B" }],
        freeText: true,
      },
    ]);
    expect(recordOf(env).decisions).toEqual(["tier:b"]);
  });

  test("a radian text question is a free-text form put to the person as a wait", async () => {
    const env = await setup("ask_user_text");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, {
      asker: {
        ask: (request) => {
          asked.push(request as unknown as Record<string, unknown>);
          return Promise.resolve({
            kind: "answered",
            answer: { choice: undefined, answers: [{ id: "detail", text: "Giallo colors" }] },
          });
        },
      },
    });
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.["questions"]).toEqual([
      {
        id: "detail",
        text: "How should the view look?",
        choices: [{ label: "Built-in" }, { label: "Giallo" }],
        freeText: true,
      },
    ]);
    expect(asked[0]?.["graceSecs"]).toBe(0);
  });

  test("a late text answer reaches the resumed session in its prompt", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      resumeSession: "session-1",
      askAnswer: {
        prompt: "How should the view look?",
        questions: [
          {
            id: "detail",
            text: "How should the view look?",
            choices: [{ label: "Built-in" }, { label: "Giallo" }],
            freeText: true,
          },
        ],
        answers: [{ id: "detail", text: "Giallo colors" }],
      },
    });
    expect(result.result).toBe("done");
    const prompt = recordOf(env).prompt ?? "";
    expect(prompt).toContain("You asked these questions.");
    expect(prompt).toContain("- How should the view look?: Giallo colors");
  });

  test("cancel sends session/cancel and reports interrupted", async () => {
    const env = await setup("cancel");
    const controller = new AbortController();
    const running = runAgent(
      env,
      { prompt: "hello", cwd: env.root, wallTimeSecs: 300, stallSecs: 300 },
      { runId: "run-cancel", signal: controller.signal },
    );
    await waitForFile(env.marker);
    const pids = (await waitForJson(env.marker)) as { readonly pid: number };
    controller.abort();
    const result = await running;
    expect(result.result).toBe("interrupted");
    expect(dataOf(result).reason).toBe("cancelled");
    expect(recordOf(env).cancelled).toBe(true);
    await waitUntil(() => !alive(pids.pid));
    expect(alive(pids.pid)).toBe(false);
  });

  test("a wallTimeSecs above the shared maximum is refused", async () => {
    const env = await setup("done");
    await expect(
      runAgent(env, { prompt: "hello", cwd: env.root, wallTimeSecs: 30_000 }),
    ).rejects.toThrow(/wallTimeSecs/);
  });

  test("the radian settings refuse a wallTimeSecs above the shared maximum", async () => {
    const env = await setup("done", {}, { radian: { wallTimeSecs: 30_000 } });
    expect(env.registry.names()).not.toContain("radian");
    expect(env.registry.refusals().find((item) => item.plugin === "radian")?.message).toContain(
      "wallTimeSecs",
    );
  });

  test("a message during a run is steered and counted as taken", async () => {
    const env = await setup("gated");
    const inbox = queuedInbox();
    const running = runAgent(env, { prompt: "hello", cwd: env.root, inbox: inbox.inbox });
    await waitForFile(env.marker);
    inbox.send("change direction");
    await waitUntil(() => inbox.taken.length === 1);
    writeFileSync(env.release, "go");
    const result = await running;
    expect(result.result).toBe("done");
    expect(inbox.taken).toEqual(["change direction"]);
    expect(inbox.kept).toEqual([]);
    expect(recordOf(env).methods).toContain("_radian/steer");
    expect(recordOf(env).steers).toEqual([{ sessionId: "fake-session", text: "change direction" }]);
  });

  test("a message radian did not take is not counted", async () => {
    const env = await setup("gated", {}, undefined, { FAKE_RADIAN_STEER_TAKEN: "false" });
    const inbox = queuedInbox();
    const running = runAgent(env, { prompt: "hello", cwd: env.root, inbox: inbox.inbox });
    await waitForFile(env.marker);
    inbox.send("leave me for the next run");
    await waitUntil(() => inbox.kept.length === 1);
    expect(inbox.taken).toEqual([]);
    writeFileSync(env.release, "go");
    const result = await running;
    expect(result.result).toBe("done");
    expect(recordOf(env).methods).toContain("_radian/steer");
    expect(recordOf(env).steers).toEqual([
      { sessionId: "fake-session", text: "leave me for the next run" },
    ]);
  });

  test("a radian without the steer capability gets no inbox", async () => {
    const env = await setup("gated", {}, undefined, { FAKE_RADIAN_NO_STEER: "1" });
    const inbox = queuedInbox();
    const running = runAgent(env, { prompt: "hello", cwd: env.root, inbox: inbox.inbox });
    await waitForFile(env.marker);
    inbox.send("wait for the next round");
    writeFileSync(env.release, "go");
    const result = await running;
    expect(result.result).toBe("done");
    expect(inbox.taken).toEqual([]);
    expect(inbox.kept).toEqual(["wait for the next round"]);
    expect(recordOf(env).methods).not.toContain("_radian/steer");
    expect(recordOf(env).steers).toEqual([]);
  });

  test("a radian too old for --tools core is not set up, never started with another tool set", async () => {
    const env = await setup("too-old");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("not_set_up");
    expect(String(dataOf(result).message)).toContain(RADIAN_FLOOR);
  });

  test("no new output line for stallSecs stops the group", async () => {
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
    await waitUntil(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  test("with no wallTimeSecs the step uses the shared one-hour wall and the longer step timeout", async () => {
    const env = await setup("wall");
    const plugin = createRadianHarnessPlugin({ clock: env.clock });
    expect(plugin.steps[0]?.timeoutSecs).toBe(STEP_TIMEOUT_SECS);
    const running = runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      stallSecs: 3000,
    });
    await waitForFile(env.marker);
    const pid = await waitForPid(env.marker);
    env.clock.fireUpTo(3_600_000);
    const result = await running;
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("wall");
    expect(dataOf(result).limitSecs).toBe(3600);
    await waitUntil(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  test("passes the CLI model-call fuse, and an argument may choose another", async () => {
    const one = await setup("done");
    await runAgent(one, { prompt: "hello", cwd: one.root, args: ["--thinking", "off"] });
    const argv = recordOf(one).argv;
    const at = argv.indexOf("--max-model-calls");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(argv[at + 1]).toBe(String(RADIAN_MAX_MODEL_CALLS));

    const two = await setup("done");
    await runAgent(two, {
      prompt: "hello",
      cwd: two.root,
      args: ["--max-model-calls", "12"],
    });
    const chosen = recordOf(two).argv;
    expect(chosen.filter((entry) => entry === "--max-model-calls")).toHaveLength(1);
    expect(chosen[chosen.indexOf("--max-model-calls") + 1]).toBe("12");
    expect(chosen).not.toContain(String(RADIAN_MAX_MODEL_CALLS));
  });

  test("wallTimeSecs stops a run that never ends", async () => {
    const env = await setup("wall");
    const running = runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      wallTimeSecs: 1,
      stallSecs: 300,
    });
    await waitForFile(env.marker);
    const pid = await waitForPid(env.marker);
    env.clock.fireUpTo(1000);
    const result = await running;
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("wall");
    await waitUntil(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  test("a stopped turn with a model error is a failed model_error", async () => {
    const env = await setup("refusal");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("model_error");
    expect(dataOf(result).modelError).toMatchObject({ kind: "usage_limit", retry_after_secs: 30 });
  });

  test("settings.command is the executable that runs", async () => {
    const env = await setup("done", {}, {
      radian: { command: "custom-radian" },
    });
    await fakeRadianNamed(env.root, "custom-radian");
    unlinkSync(join(env.root, "bin", "radian"));
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("done");
  });

  test("a step parameter overrides a settings limit", async () => {
    const env = await setup("stall", {}, {
      radian: { wallTimeSecs: 300, stallSecs: 1 },
    });
    const controller = new AbortController();
    const running = runAgent(
      env,
      { prompt: "hello", cwd: env.root, stallSecs: 300 },
      { signal: controller.signal },
    );
    await waitForFile(env.marker);
    expect(env.clock.fireBetween(FLUSH_MS, 2_000)).toBe(0);
    controller.abort();
    expect((await running).result).toBe("interrupted");
  });

  test("a radian that is not on PATH fails with a clear reason", async () => {
    const env = await setup("done");
    const empty = join(env.root, "empty");
    await mkdir(empty, { recursive: true });
    process.env.PATH = empty;
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("missing");
    expect(String(dataOf(result).message)).toContain("radian was not found on PATH");
  });

  test("a cwd that does not exist fails with a clear reason", async () => {
    const env = await setup("done");
    const result = await runAgent(env, { prompt: "hello", cwd: join(env.root, "absent") });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("cwd");
    expect(String(dataOf(result).message)).toContain("cwd does not exist");
  });

  const rootUser = process.getuid?.() === 0;
  const spawnFailureTest = rootUser ? test.skip : test;

  spawnFailureTest("a spawn failure after the cwd check settles as a failure, not a hang", async () => {
    const env = await setup("done");
    const locked = join(env.root, "locked");
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      const result = await runAgent(env, { prompt: "hello", cwd: locked });
      expect(result.result).toBe("failed");
      expect(dataOf(result).reason).toBe("spawn");
      expect(String(dataOf(result).message)).toContain("EACCES");
    } finally {
      await chmod(locked, 0o700);
    }
  });
});

describe("radian:prompt", () => {
  interface PromptRun {
    readonly prompt: string;
    readonly argv: readonly string[];
    readonly workspace: string;
    readonly endedStatus: string | null;
  }

  async function runPrompt(env: TestEnv, params: JsonValue, trigger?: TriggerView): Promise<PromptRun> {
    const found = env.registry.flow("radian:prompt");
    if (found === undefined) throw new Error("the prompt flow is not loaded");
    const log = openLog({ path: join(env.root, "log", "log.sqlite") });
    const info = await log.startRun(found.flow.name, "prompt:1");
    const runner = new Runner({
      log,
      flow: found.flow,
      runId: info.runId,
      registry: env.registry,
      params,
      ...(trigger === undefined ? {} : { trigger }),
    });
    await runner.run();
    const state = await readState(log, info.runId);
    await log.close();
    const record = recordOf(env);
    return { prompt: record.prompt ?? "", argv: record.argv, workspace: record.workspace, endedStatus: state.endedStatus };
  }

  test("runs the fake once with the prompt unchanged and ends with its result", async () => {
    const env = await setup("done");
    const prompt = "say the word pong";
    const record = await runPrompt(env, { prompt, cwd: env.root, args: ["--thinking", "off"] });
    expect(record.endedStatus).toBe("done");
    expect(record.prompt).toBe(prompt);
    expect(record.workspace).toBe(env.root);
    expect(record.argv).toContain("--thinking");
    expect(readFileSync(env.calls, "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("a trigger with summary and data appends one note that names both files", async () => {
    const env = await setup("done");
    const summary = join(env.root, "event-summary.txt");
    const data = join(env.root, "event-data.json");
    const eventText = "THE EVENT TEXT MUST STAY OUT OF THE PROMPT";
    await writeFile(summary, eventText);
    await writeFile(data, JSON.stringify({ note: eventText }));
    const prompt = "say the word pong";
    const record = await runPrompt(env, { prompt, cwd: env.root }, {
      source: "cron",
      key: "tick:1",
      type: "tick",
      hops: 0,
      summary,
      data,
    });
    expect(record.prompt).toContain(summary);
    expect(record.prompt).toContain(data);
    expect(record.prompt).not.toContain(eventText);
  });
});

describe("the capabilities radian declares", () => {
  test("every access level and a mid-run message", () => {
    const plugin = createRadianHarnessPlugin();
    expect(plugin.capabilities).toEqual({
      takesMessagesMidRun: true,
      accessLevels: ["plan", "ask", "edits", "full"],
    });
  });
});

describe("radian check", () => {
  test("passes when radian is on PATH and reports its version", async () => {
    const env = await setup("done");
    const [check] = await env.registry.checks();
    expect(check?.plugin).toBe("radian");
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("radian 0.5.1 is available");
  });

  test("reports a radian older than the floor as not set up", async () => {
    const env = await setup("done", {}, undefined, { FAKE_RADIAN_VERSION: "0.4.0" });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain(`not set up: radian 0.4.0 is older than the floor ${RADIAN_FLOOR}`);
    expect(check?.missing?.map((item) => item.name)).toEqual(["check"]);
  });

  test("reports a missing radian as not set up", async () => {
    const root = await testRoot();
    const empty = join(root, "empty");
    await mkdir(empty, { recursive: true });
    const previous = process.env.PATH;
    process.env.PATH = empty;
    restores.push(() => {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    });
    const registry = new PluginRegistry([createRadianHarnessPlugin()], {
      home: root,
      cwd: root,
      store: new MemoryPluginStore({ root: join(root, "store") }),
    });
    const [check] = await registry.checks();
    expect(check?.plugin).toBe("radian");
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("not set up: radian is not on PATH");
  });
});

test("the guard sees a process whose command line names a temp directory", async () => {
  const root = await testRoot();
  const child = Bun.spawn({
    cmd: [process.execPath, "-e", "await Bun.sleep(30000)", root],
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    expect(processesUnder([root])).toContain(child.pid);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
  expect(processesUnder([root])).toEqual([]);
});

test("no process started by this file's tests is left alive", () => {
  expect(processesUnder(tempRoots())).toEqual([]);
});

test("a marker wait survives a directory that appears after it starts", async () => {
  const root = await testRoot();
  const directory = join(root, "late");
  const marker = join(directory, "marker");
  const waiting = waitForFile(marker);
  await mkdir(directory, { recursive: true });
  writeFileSync(marker, String(process.pid));
  await waiting;
  expect(existsSync(marker)).toBe(true);
});

test("a marker wait reads JSON only once the file holds it", async () => {
  const root = await testRoot();
  const marker = join(root, "marker.json");
  writeFileSync(marker, "");
  const waiting = waitForJson(marker);
  writeFileSync(marker, JSON.stringify({ pid: 4242, child: 7 }));
  expect(await waiting).toEqual({ pid: 4242, child: 7 });
});

describe("radian/agent step limit", () => {
  function registryWith(settings: Record<string, unknown>): PluginRegistry {
    return new PluginRegistry([createRadianHarnessPlugin({})], {
      home: ".",
      cwd: ".",
      store: new MemoryPluginStore({ root: "store" }),
      settings: { radian: settings },
    });
  }

  test("the key is radian:<provider>/<model> from the step's args", () => {
    const registry = registryWith({ concurrency: { "opencode-go/deepseek-v4.1-flash": 2 } });
    expect(
      registry.stepLimit("radian/agent", {
        args: ["--provider", "opencode-go", "--model", "deepseek-v4.1-flash"],
      }),
    ).toEqual({ key: "radian:opencode-go/deepseek-v4.1-flash", concurrent: 2 });
  });

  test("a model not in the map, or no --model, has no limit", () => {
    const registry = registryWith({ concurrency: { "p/a": 2 } });
    expect(registry.stepLimit("radian/agent", { args: ["--provider", "p", "--model", "b"] })).toBeUndefined();
    expect(registry.stepLimit("radian/agent", { args: ["--provider", "p"] })).toBeUndefined();
    expect(registry.stepLimit("radian/agent", {})).toBeUndefined();
  });
});

const realTest = process.env.OPERAD_TEST_RADIAN === "1" ? test : test.skip;

realTest(
  "runs the real radian (set OPERAD_TEST_RADIAN=1 to enable this test)",
  async () => {
    const root = await testRoot();
    const plugin = createRadianHarnessPlugin();
    const registry = new PluginRegistry([plugin], {
      home: root,
      cwd: root,
      store: new MemoryPluginStore({ root: join(root, "store") }),
    });
    const result = await registry.runStep(
      "radian/agent",
      {
        prompt: "Reply with exactly the word pong.",
        cwd: root,
        wallTimeSecs: 120,
        stallSecs: 60,
      },
      { runId: "real-radian" },
    );
    expect(result.result).toBe("done");
    expect(typeof dataOf(result).sessionId).toBe("string");
    expect(String(dataOf(result).sessionId).length).toBeGreaterThan(0);
  },
);
