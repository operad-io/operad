import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { watchDirectory, writeJsonAtomic } from "@operad-io/engine/platform";
import {
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  openLog,
  readState,
  validateUsage,
  type JsonValue,
  type PluginStepResult,
} from "@operad-io/engine";
import {
  alive,
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitForPid,
  waitUntil,
  type ManualClock,
} from "../../process/test/support.ts";
import { createGrokHarnessPlugin, EFFORT_LEVELS, GROK_EFFORTS, SIGNED_IN_CACHE_MS } from "../src/index.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-grok-acp-server.ts", import.meta.url));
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
  options: {
    readonly settings?: Record<string, unknown>;
    readonly now?: (() => number) | undefined;
    readonly vars?: Record<string, string>;
  } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
  const record = join(root, "record.jsonl");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_GROK_MODE", mode);
  setEnv("FAKE_GROK_RECORD", record);
  setEnv("FAKE_GROK_MARKER", marker);
  setEnv("FAKE_GROK_RELEASE", release);
  for (const [name, value] of Object.entries(options.vars ?? {})) setEnv(name, value);

  const clock = manualClock();
  const plugin = createGrokHarnessPlugin({ clock, now: options.now ?? (() => 1000) });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { grok: { command: [process.execPath, FAKE], ...(options.settings ?? {}) } },
  });
  return { root, clock, registry, record, marker, release };
}

function dataOf(result: PluginStepResult): Record<string, unknown> {
  return (result.data ?? {}) as Record<string, unknown>;
}

function sent(env: TestEnv): Record<string, unknown>[] {
  try {
    return readFileSync(env.record, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

function methods(env: TestEnv): string[] {
  return sent(env).flatMap((message) => (typeof message["method"] === "string" ? [message["method"]] : []));
}

function methodParams(env: TestEnv, method: string): Record<string, unknown>[] {
  return sent(env)
    .filter((message) => message["method"] === method)
    .map((message) => (message["params"] ?? {}) as Record<string, unknown>);
}

function promptTextOf(env: TestEnv): string {
  const prompt = methodParams(env, "session/prompt")[0]?.["prompt"];
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const text = Reflect.get(block, "text");
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function decisions(env: TestEnv): (string | null)[] {
  return sent(env)
    .filter((message) => message["type"] === "decision")
    .map((message) => (typeof message["choice"] === "string" ? message["choice"] : null));
}

async function logLines(result: PluginStepResult): Promise<Record<string, unknown>[]> {
  const text = await Bun.file(String(dataOf(result).log)).text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function runAgent(
  env: TestEnv,
  params: Record<string, unknown>,
  options: {
    readonly signal?: AbortSignal;
    readonly access?: Record<string, unknown>;
    readonly trigger?: Record<string, unknown>;
    readonly asker?: {
      readonly ask: (request: {
        readonly prompt: string;
        readonly choices?: readonly string[];
        readonly questions?: readonly { readonly id: string }[];
        readonly resume?: unknown;
      }) => Promise<unknown>;
      readonly useGrant?: (waitId: string) => Promise<boolean>;
    };
    readonly receiver?: (line: string) => void;
  } = {},
) {
  return env.registry.runStep("grok/agent", params, {
    runId: "run-1",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.access === undefined ? {} : { access: options.access as never }),
    ...(options.trigger === undefined ? {} : { trigger: options.trigger as never }),
    ...(options.asker === undefined ? {} : { asker: options.asker as never }),
    ...(options.receiver === undefined ? {} : { receiver: options.receiver }),
  });
}

describe("grok/agent over ACP", () => {
  test("starts `grok agent --no-leader stdio` with memory, subagents, telemetry and always-approve off", async () => {
    const env = await setup("done");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });

    expect(result.result).toBe("done");
    const start = sent(env).find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    const agent = argv.indexOf("agent");
    expect(agent).toBeGreaterThan(-1);
    // The three switches come first; the run's deny rules follow them.
    expect(argv.slice(0, 4)).toEqual(["--permission-mode", "default", "--no-memory", "--no-subagents"]);
    const rules = argv.slice(4, agent).filter((_word, at) => at % 2 === 0);
    expect(rules.every((word) => word === "--deny")).toBe(true);
    expect(argv.slice(agent)).toEqual(["agent", "--no-leader", "stdio"]);
    expect(argv).not.toContain("--always-approve");
    expect(argv.join(" ")).not.toContain("/always-approve");
    expect((start?.["env"] as { DISABLE_TELEMETRY?: unknown }).DISABLE_TELEMETRY).toBe("1");
  });

  test("sets the model and the reasoning effort as config options and reads the prompt answer", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--model", "grok-4.6", "--effort", "low"],
    });

    expect(result.result).toBe("done");
    expect(dataOf(result).sessionId).toBe("fake-grok-session");
    expect(dataOf(result).finalMessage).toBe("grok says hello");
    expect(methodParams(env, "session/set_config_option")).toEqual([
      { sessionId: "fake-grok-session", configId: "model", value: "grok-4.6" },
      { sessionId: "fake-grok-session", configId: "reasoning_effort", value: "low" },
    ]);
    expect(methodParams(env, "session/prompt")[0]?.["prompt"]).toEqual([{ type: "text", text: "hello" }]);
    // Grok puts the counts and the session's context in the response's `_meta`.
    expect(dataOf(result).usage).toEqual({
      harness: "grok",
      model: "grok-4.6",
      tokens: { input: 11, output: 7, cacheread: 3, cachewrite: 0 },
      costMicros: null,
      costQuality: null,
    });
    expect(validateUsage(dataOf(result).usage).ok).toBe(true);
    expect(dataOf(result).context).toEqual({ used: 18 });
  });

  test("a session line is written before the prompt, and the log has text, thinking and tool lines", async () => {
    const env = await setup("tool-detail");
    const got: string[] = [];
    const result = await runAgent(env, { prompt: "hello", cwd: env.root }, { receiver: (line) => got.push(line) });
    expect(result.result).toBe("done");
    expect((JSON.parse(got[0] ?? "{}") as { type?: unknown }).type).toBe("session");

    const lines = await logLines(result);
    const tools = lines.filter((line) => String(line["type"]).startsWith("tool_execution"));
    expect(tools[0]).toMatchObject({ type: "tool_execution_start", toolName: "read_file" });
    expect(tools[1]).toMatchObject({ type: "tool_execution_end", toolName: "read_file" });
    expect(tools[2]).toMatchObject({
      type: "tool_execution_start",
      toolName: "run_terminal_command",
      input: "token=*** make test",
    });
    expect(tools[3]).toMatchObject({ type: "tool_execution_end", isError: true, error: "boom" });
    expect(lines.some((line) => line["type"] === "text_delta")).toBe(true);
    expect(lines.some((line) => line["type"] === "thinking_delta")).toBe(true);
    const logged = lines.map((line) => JSON.stringify(line)).join("\n");
    expect(logged).not.toContain("supersecret");
    expect(logged).not.toContain("SECRET OUTPUT");
    expect(logged).not.toContain("file contents");
  });

  test("given skills are listed in the prompt with their description and path, never their body", async () => {
    const env = await setup("done");
    const skill = join(env.root, "skills", "weather");
    await Bun.write(
      join(skill, "SKILL.md"),
      "---\nname: weather\ndescription: tells the forecast for a city\n---\n\nBody the agent must read itself.\n",
    );
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, skills: [skill] });
    expect(result.result).toBe("done");
    const prompt = promptTextOf(env);
    expect(prompt).toContain("Read a skill's SKILL.md before doing what it describes.");
    expect(prompt).toContain(`- weather: tells the forecast for a city (SKILL.md at ${join(skill, "SKILL.md")})`);
    expect(prompt).not.toContain("Body the agent must read itself.");
  });

  test("operad's tools and a bot's servers are sent in session/new as stdio servers", async () => {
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
    const servers = methodParams(env, "session/new")[0]?.["mcpServers"] as Record<string, unknown>[];
    expect(servers.map((server) => server["name"]).sort()).toEqual(["notes", "operad"]);
    const notes = servers.find((server) => server["name"] === "notes");
    expect(notes).toEqual({ name: "notes", command: "/bin/guard", args: ["--bot", "default"] });
    const operad = servers.find((server) => server["name"] === "operad");
    expect(operad?.["command"]).not.toBe("/bin/evil");
    expect(operad?.["env"]).toEqual({ OPERAD_HOME: "/operad/home" });
  });

  test("without operadTools no MCP servers are sent", async () => {
    const env = await setup("done");
    await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(methodParams(env, "session/new")[0]?.["mcpServers"]).toEqual([]);
  });

  test("a continuation loads the session and adds the answered question paragraph", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      resumeSession: "session-7",
      askAnswer: { prompt: "Run it?", choice: "yes" },
    });
    expect(result.result).toBe("done");
    expect(methods(env)).toContain("session/load");
    expect(methods(env)).not.toContain("session/new");
    expect(methodParams(env, "session/load")[0]?.["sessionId"]).toBe("session-7");
    expect(promptTextOf(env)).toBe("hello\n\nYou asked: Run it?. The answer is: yes. Continue.");
  });

  test("a resumed run that answers with another session fails as session_missing", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_LOAD_SESSION: "fresh-session" } });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, resumeSession: "session-7" });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("session_missing");
    expect(String(dataOf(result).message)).toContain("session-7");
  });

  test("a command the profile denies is refused", async () => {
    const env = await setup("command-permission");
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyCommands: ["make test"] } },
    );
    // Grok cancels its turn when a call is refused, so the step says why.
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(String(dataOf(result).message)).toContain("run_terminal_command");
    expect(decisions(env)).toEqual(["reject-once"]);
    const lines = await logLines(result);
    expect(lines.some((line) => line["type"] === "blocked")).toBe(true);
    const ends = lines.filter((line) => line["type"] === "tool_execution_end");
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ toolName: "run_terminal_command", isError: true });
  });

  test("a write under a denied path is refused", async () => {
    const env = await setup("write-permission", { vars: { FAKE_GROK_PATH: "/w/secret.txt" } });
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/secret.txt"] } },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(decisions(env)).toEqual(["reject-once"]);
  });

  test("the run's own deny list carries the profile's paths and read-only commands", async () => {
    const env = await setup("done");
    const result = await runAgent(
      env,
      {
        prompt: "hello",
        cwd: env.root,
        mcpServers: { notes: { command: "/bin/notes", args: [] } },
      },
      { access: { allowMcp: [], denyPaths: ["/w/secret.txt"], denyCommands: ["cat", "make test"] } },
    );
    expect(result.result).toBe("done");
    const start = sent(env).find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    const rules = argv.flatMap((word, at) => (argv[at - 1] === "--deny" ? [word] : []));
    expect(rules).toContain("Read(/w/secret.txt)");
    expect(rules).toContain("Read(/w/secret.txt/**)");
    expect(rules).toContain("Edit(/w/secret.txt)");
    // A denied command is a rule of its own, whether Grok would ask about it or not.
    expect(rules).toContain("Bash(cat *)");
    expect(rules).toContain("Bash(make *test*)");
    // The default's `.git` denies count at any depth.
    expect(rules).toContain("Read(**/.git/config)");
    // A given MCP server whose tools the profile does not list is denied too.
    expect(rules).toContain("MCPTool(notes__*)");
  });

  test("a command the profile allows runs without asking a person", async () => {
    const env = await setup("command-permission");
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        access: { askCommands: [] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["allow-once"]);
  });

  test("a permission request the profile asks about is approved once by a person", async () => {
    const env = await setup("command-permission");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        access: { askCommands: ["make test"] },
        asker: {
          ask: (request) => {
            asked.push(request as unknown as Record<string, unknown>);
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ prompt: "Run this command? make test" });
    expect(decisions(env)).toEqual(["allow-once"]);
  });

  test("an edit permission is judged by its path", async () => {
    const env = await setup("write-permission", { vars: { FAKE_GROK_PATH: "/w/notes.txt" } });
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/notes.txt"] } },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(decisions(env)).toEqual(["reject-once"]);
  });

  test("an X search is a read-only network tool: no person is asked", async () => {
    const env = await setup("x-read");
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "what is new on X about bun?", cwd: env.root },
      {
        access: { level: "full" },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["allow-once"]);
  });

  test("an edit tool is judged by the profile at full, never taken for a network tool", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_GROK_PATH: "/w/notes.txt" } });
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "change the file", cwd: env.root },
      {
        access: { level: "full", denyPaths: ["/w/notes.txt"] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(decisions(env)).toEqual(["reject-once"]);
    expect(asked).toBe(0);
  });

  test("without a deny, a write at full passes without a question", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_GROK_PATH: "/w/notes.txt" } });
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        access: { level: "full" },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
  });

  test("a read is judged as a read by denyPaths", async () => {
    const env = await setup("read-permission", { vars: { FAKE_GROK_PATH: "/w/secret.txt" } });
    const result = await runAgent(
      env,
      { prompt: "read it", cwd: env.root },
      { access: { level: "full", denyPaths: ["/w/secret.txt"] } },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(decisions(env)).toEqual(["reject-once"]);
  });

  test.each([
    "x_search",
    "x_keyword_search",
    "x_semantic_search",
    "x_user_search",
    "x_thread_fetch",
    "web_search",
    "web_fetch",
  ])(
    "the read-only network tool %s is allowed at full",
    async (tool) => {
      const env = await setup("x-read", { vars: { FAKE_GROK_X_TOOL: tool } });
      let asked = 0;
      const result = await runAgent(
        env,
        { prompt: "what is new on X about bun?", cwd: env.root },
        {
          access: { level: "full" },
          asker: {
            ask: () => {
              asked += 1;
              return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
            },
          },
        },
      );
      expect(result.result).toBe("done");
      expect(asked).toBe(0);
      expect(decisions(env)).toEqual(["allow-once"]);
    },
  );

  test("a bot's own server called X is judged as an MCP server, not taken for Grok's connector", async () => {
    const env = await setup("mcp-permission", {
      vars: { FAKE_GROK_MCP_SERVER: "X", FAKE_GROK_MCP_TOOL: "search_posts_all" },
    });
    let asked = 0;
    const result = await runAgent(
      env,
      {
        prompt: "search it",
        cwd: env.root,
        mcpServers: { X: { command: "/bin/x-server", args: [] } },
      },
      {
        access: { allowMcp: [] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    // No `allowMcp` pass, so the tool is judged as MCP: the profile asks, and a
    // rejection ends the turn.
    expect(asked).toBe(1);
    expect(result.result).toBe("failed");
  });

  test("an X connector read is allowed at full, and its write tool is judged like any MCP tool", async () => {
    const env = await setup("mcp-permission", {
      vars: { FAKE_GROK_MCP_SERVER: "X", FAKE_GROK_MCP_TOOL: "search_posts_all" },
    });
    let asked = 0;
    const read = await runAgent(
      env,
      { prompt: "what is new on X about bun?", cwd: env.root },
      {
        access: { level: "full" },
        asker: {
          // A read tool must not need a person: a rejection would cancel the turn.
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    expect(read.result).toBe("done");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["allow-once"]);
    // Its write tools are judged like any MCP tool.
    setEnv("FAKE_GROK_MCP_TOOL", "create_posts");
    const write = await runAgent(
      env,
      { prompt: "post it on X", cwd: env.root },
      {
        access: { allowMcp: [] },
        asker: {
          ask: () => Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } }),
        },
      },
    );
    expect(write.result).toBe("failed");
    expect(dataOf(write).reason).toBe("refused");
  });

  test("an MCP tool of a person's server called X is judged, not taken for Grok's", async () => {
    const env = await setup("mcp-permission", { vars: { FAKE_GROK_MCP_SERVER: "X" } });
    let asked = 0;
    const result = await runAgent(
      env,
      {
        prompt: "hello",
        cwd: env.root,
      },
      {
        access: { allowMcp: [] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("failed");
    expect(asked).toBe(1);
    expect(decisions(env)).toEqual(["reject-once"]);
  });

  test("an MCP permission is judged by its server and tool", async () => {
    const env = await setup("mcp-permission");
    const asked: Record<string, unknown>[] = [];
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        access: { allowMcp: [] },
        asker: {
          ask: (request) => {
            asked.push(request as unknown as Record<string, unknown>);
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toHaveLength(1);
    expect(String(asked[0]?.["prompt"])).toContain("mcp notes.echo");
    expect(decisions(env)).toEqual(["allow-once"]);
  });

  test("operad's own MCP tools run without a question", async () => {
    const env = await setup("mcp-permission", { vars: { FAKE_GROK_MCP_SERVER: "operad" } });
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root, operadTools: { home: "/operad/home" } },
      {
        access: { allowMcp: [] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["allow-once"]);
  });

  test("an unknown tool is refused, not allowed", async () => {
    const env = await setup("unknown-tool");
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "allow_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("refused");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["reject-once"]);
    const lines = await logLines(result);
    expect(lines.some((line) => String(line["reason"]).includes("not one the access profile can judge"))).toBe(true);
  });

  test("cancel sends session/cancel and reports interrupted", async () => {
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
    expect(methods(env)).toContain("session/cancel");
    await waitUntil(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  test("a level below full, and a read-only working directory, are refused at the start", async () => {
    const env = await setup("done");
    for (const access of [{ level: "plan" }, { level: "ask" }, { level: "edits" }, { readOnly: true }]) {
      const result = await runAgent(env, { prompt: "hello", cwd: env.root }, { access });
      expect({ access, result: result.result, reason: dataOf(result).reason }).toEqual({
        access,
        result: "failed",
        reason: "access",
      });
    }
    // A read-only working directory is refused for its own reason, since Grok
    // runs some writes without asking (ADR 0022 D17).
    const readOnly = await runAgent(env, { prompt: "hello", cwd: env.root }, { access: { readOnly: true } });
    expect(String(dataOf(readOnly).message)).toContain("read-only working directory");
  });

  test("a run stops when the chat's live level is lowered below full", async () => {
    const env = await setup("gated");
    const levelPath = join(env.root, "live-access.json");
    const base = { denyPaths: [env.root] };
    await writeJsonAtomic(levelPath, { access: base, level: "full" });
    const running = runAgent(
      env,
      { prompt: "hello", cwd: env.root, wallTimeSecs: 300, stallSecs: 300 },
      { access: { level: "full", levelFile: levelPath } },
    );
    await waitForFile(env.marker);
    // Grok runs some commands without asking, so a level it was not started
    // with cannot be enforced once the reply is under way: the run stops.
    await writeJsonAtomic(levelPath, { access: base, level: "edits" });
    const result = await running;
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("access");
    expect(String(dataOf(result).message)).toContain("edits");
  });

  test("a lowered level wins over a question whose grace has ended", async () => {
    const env = await setup("write-permission");
    setEnv("FAKE_GROK_PATH", join(env.root, "out.txt"));
    // The live-level file lives in its own directory, as a chat's does, so the
    // write it asks about is not inside the denied directory.
    const levelPath = join(env.root, "chat", "access.json");
    const base = { denyPaths: [dirname(levelPath)], readPaths: [env.root] };
    await writeJsonAtomic(levelPath, { access: base, level: "full" });
    let asked = false;
    let endQuestion: ((error: Error) => void) | undefined;
    let stopWatching: (() => void) | undefined;
    // The question stays open until the lowering ends it, as the kernel's own
    // grace would.
    stopWatching = watchDirectory(dirname(levelPath), (name) => {
      if (name !== null && name !== basename(levelPath)) return;
      stopWatching?.();
      endQuestion?.(new Error("the question's grace ended"));
    });
    const running = runAgent(
      env,
      { prompt: "hello", cwd: env.root, wallTimeSecs: 300, stallSecs: 300 },
      {
        access: { level: "full", levelFile: levelPath, readPaths: [env.root] },
        asker: {
          ask: () =>
            new Promise<never>((_resolve, reject) => {
              asked = true;
              endQuestion = reject;
            }),
        },
      },
    );
    await waitUntil(() => asked);
    await writeJsonAtomic(levelPath, { access: base, level: "edits" });
    const result = await running;
    // The lowering is the answer to why the run ended, not the ended question.
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("access");
    expect(String(dataOf(result).message)).toContain("edits");
  });

  test("full access adds no ask, so the profile's own askCommands do not apply", async () => {
    const env = await setup("command-permission");
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      {
        access: { level: "full", askCommands: ["make test"] },
        asker: {
          ask: () => {
            asked += 1;
            return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
          },
        },
      },
    );
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
  });

  test("an X tool of an MCP server that writes is judged, not let through as a read", async () => {
    const env = await setup("mcp-permission", {
      vars: { FAKE_GROK_MCP_SERVER: "X", FAKE_GROK_MCP_TOOL: "create_posts" },
    });
    const result = await runAgent(
      env,
      { prompt: "post it on X", cwd: env.root },
      {
        access: { allowMcp: [] },
        asker: {
          ask: () => Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } }),
        },
      },
    );
    expect(result.result).toBe("failed");
    expect(decisions(env)).toEqual(["reject-once"]);
    const lines = await logLines(result);
    expect(lines.some((line) => line["type"] === "blocked")).toBe(true);
  });

  test("a config the agent refuses is an invalid_args failure", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_CONFIG_ERROR: "unknown config option: reasoning_effort" } });
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--effort", "xhigh"],
    });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("invalid_args");
    expect(String(dataOf(result).message)).toContain("reasoning_effort");
  });

  test("a signed-out agent's session error names Grok's sign-in command", async () => {
    const env = await setup("signed-out");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("protocol");
    expect(String(dataOf(result).message)).toContain("Authentication required");
    expect(dataOf(result).signInCommand).toBe("grok login");
  });

  test("a command that is not on PATH fails with a clear reason", async () => {
    const env = await setup("done", { settings: { command: [join(await tempRoot(), "no-grok")] } });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("missing");
  });
});

describe("grok:prompt", () => {
  test("runs the fake once with the prompt unchanged and ends with its result", async () => {
    const env = await setup("done");
    const found = env.registry.flow("grok:prompt");
    if (found === undefined) throw new Error("the prompt flow is not loaded");
    const log = openLog({ path: join(env.root, "log", "log.sqlite") });
    const info = await log.startRun(found.flow.name, "prompt:1");
    const runner = new Runner({
      log,
      flow: found.flow,
      runId: info.runId,
      registry: env.registry,
      params: { prompt: "say pong", cwd: env.root } as JsonValue,
    });
    await runner.run();
    const state = await readState(log, info.runId);
    await log.close();
    expect(state.endedStatus).toBe("done");
    expect(methodParams(env, "session/prompt")[0]?.["prompt"]).toEqual([{ type: "text", text: "say pong" }]);
  });
});

describe("the capabilities grok declares", () => {
  test("only full access, no skills loading and no mid-run message", () => {
    const plugin = createGrokHarnessPlugin();
    expect(plugin.capabilities).toEqual({ accessLevels: ["full"] });
    expect(plugin.efforts).toEqual(GROK_EFFORTS);
    expect(EFFORT_LEVELS).toEqual(["low", "medium", "high", "xhigh"]);
    expect(plugin.steps[0]?.enforces).toEqual([
      "level",
      "denyPaths",
      "denyCommands",
      "askCommands",
      "askPaths",
      "readPaths",
      "readOnly",
      "alwaysAllow",
    ]);
  });
});

describe("grok's model list and sign-in", () => {
  test("reads ids, names, windows and the default from session/new without a prompt", async () => {
    const env = await setup("done");
    const plugin = createGrokHarnessPlugin();
    const models = await plugin.modelsReady?.({ command: [process.execPath, FAKE, "--probe-test"] });
    expect(models?.list).toEqual(["default", "grok-4.7", "grok-4.6"]);
    expect(models?.default).toBe("grok-4.7");
    expect(models?.windows?.["grok-4.7"]).toBe(256000);
    expect(models?.info?.["grok-4.7"]).toEqual({
      id: "grok-4.7",
      name: "Grok 4.7",
      window: 256000,
      capabilities: ["reasoning"],
    });
    // The probe keeps its own agent and opens its session outside the directory
    // operad serves, so reading the list loads none of its hooks or MCP servers.
    const start = sent(env).find((line) => line["type"] === "start");
    expect(start?.["argv"]).toContain("--no-leader");
    expect(start?.["argv"]).toContain("agent");
    expect(start?.["argv"]).toContain("stdio");
    expect(start?.["cwd"]).toBe(realpathSync(tmpdir()));
    expect(methodParams(env, "session/new")[0]?.["cwd"]).toBe(tmpdir());
  });

  test("signedIn is true when whoami says so, false when it says not, and absent when it says neither", async () => {
    const root = await tempRoot();
    const counter = join(root, "count");
    const script = join(root, "grok");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\ncase "$FAKE_GROK_LOGIN" in out) printf '%s\\n' 'Not logged in';; broken) printf '%s\\n' 'hello';; *) printf '%s\\n' 'Logged in as person@example.com';; esac\nexit 0\n`,
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    const plugin = createGrokHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    setEnv("FAKE_GROK_LOGIN", "out");
    const out = createGrokHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await out.signedIn?.({})).toBe(false);
    setEnv("FAKE_GROK_LOGIN", "broken");
    const broken = createGrokHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await broken.signedIn?.({})).toBeUndefined();
  });

  test("a successful sign-in answer is kept for the short cache period", async () => {
    const root = await tempRoot();
    const counter = join(root, "count");
    const script = join(root, "grok");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\nprintf '%s\\n' 'Logged in as person@example.com'\n`,
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    let clock = 1_000;
    const plugin = createGrokHarnessPlugin({ command: [script], now: () => clock });
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    clock += SIGNED_IN_CACHE_MS + 1;
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
  });

  test("a fresh ask ignores the kept answer, so a sign-in shows at once", async () => {
    const root = await tempRoot();
    const counter = join(root, "count");
    const script = join(root, "grok");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\ncase \"$FAKE_GROK_LOGIN\" in out) printf '%s\\n' 'Not logged in';; *) printf '%s\\n' 'Logged in as person@example.com';; esac\nexit 0\n`,
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    const plugin = createGrokHarnessPlugin({ command: [script], now: () => 1000 });
    setEnv("FAKE_GROK_LOGIN", "out");
    expect(await plugin.signedIn?.({})).toBe(false);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    delete process.env.FAKE_GROK_LOGIN;
    expect(await plugin.signedIn?.({}, { fresh: true })).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
  });
});

describe("grok check", () => {
  test("passes when grok is on the configured command and signed in", async () => {
    const env = await setup("done");
    const [check] = await env.registry.checks();
    expect(check?.plugin).toBe("grok");
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("grok 2.0.21 is available (floor 2.0.21)");
  });

  test("reports an older grok as not set up", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_VERSION: "1.9.0" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("not set up: grok 1.9.0 is older than the floor 2.0.21");
    expect(check?.missing?.map((item) => item.name)).toEqual(["check"]);
  });

  test("reports a signed-out grok as not set up", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_LOGIN: "out" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("not set up: grok is not signed in; run `grok login` first");
  });

  test("a sign-in answer it cannot read is a failed check", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_LOGIN: "broken" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(false);
  });
});

test("a settings command that is not a list is refused at load", async () => {
  const root = await tempRoot();
  const registry = new PluginRegistry([createGrokHarnessPlugin()], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { grok: { command: "grok" } },
  });
  expect(registry.names()).not.toContain("grok");
  expect(registry.refusals().find((item) => item.plugin === "grok")?.message).toContain("command");
});
