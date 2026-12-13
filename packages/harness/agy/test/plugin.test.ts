import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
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
import {
  AGY_EFFORTS,
  createAgyHarnessPlugin,
  EFFORT_LEVELS,
  SIGNED_IN_CACHE_MS,
} from "../src/index.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-agy-acp-server.ts", import.meta.url));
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
  setEnv("FAKE_AGY_MODE", mode);
  setEnv("FAKE_AGY_RECORD", record);
  setEnv("FAKE_AGY_MARKER", marker);
  setEnv("FAKE_AGY_RELEASE", release);
  for (const [name, value] of Object.entries(options.vars ?? {})) setEnv(name, value);

  const clock = manualClock();
  const plugin = createAgyHarnessPlugin({
    clock,
    now: options.now ?? (() => 1000),
    geminiDir: join(root, "gemini-home"),
  });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { agy: { command: [process.execPath, FAKE], ...(options.settings ?? {}) } },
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
  return env.registry.runStep("agy/agent", params, {
    runId: "run-1",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.access === undefined ? {} : { access: options.access as never }),
    ...(options.trigger === undefined ? {} : { trigger: options.trigger as never }),
    ...(options.asker === undefined ? {} : { asker: options.asker as never }),
    ...(options.receiver === undefined ? {} : { receiver: options.receiver }),
  });
}

describe("agy/agent over ACP", () => {
  test("starts `agy acp --disable-telemetry`, sets model and thought level, and reads the prompt answer", async () => {
    const env = await setup("done");
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--model", "claude-sonnet-5-5", "--effort", "low"],
    });

    expect(result.result).toBe("done");
    const data = dataOf(result);
    expect(data.sessionId).toBe("fake-agy-session");
    expect(data.finalMessage).toBe("agy says hello");
    expect(data.usage).toEqual({
      harness: "agy",
      model: "claude-sonnet-5-5",
      tokens: { input: 11, output: 7, cacheread: 3, cachewrite: 0 },
      costMicros: null,
      costQuality: null,
    });
    expect(validateUsage(data.usage).ok).toBe(true);
    expect(data.context).toEqual({ used: 18, window: 1048576 });

    const start = sent(env).find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    expect(argv.slice(0, 2)).toEqual(["acp", "--disable-telemetry"]);
    expect(argv).toContain("--gemini-dir");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(methodParams(env, "session/set_config_option")).toEqual([
      { sessionId: "fake-agy-session", configId: "model", value: "claude-sonnet-5-5" },
      { sessionId: "fake-agy-session", configId: "thought_level", value: "low" },
    ]);
    expect(methodParams(env, "session/prompt")[0]?.["prompt"]).toEqual([{ type: "text", text: "hello" }]);
  });

  test("a session line is written before the prompt, and the log has text, thinking and tool lines", async () => {
    const env = await setup("tool-detail");
    const got: string[] = [];
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { receiver: (line) => got.push(line) },
    );
    expect(result.result).toBe("done");
    expect((JSON.parse(got[0] ?? "{}") as { type?: unknown }).type).toBe("session");

    const lines = await logLines(result);
    const tools = lines.filter((line) => String(line["type"]).startsWith("tool_execution"));
    expect(tools[0]).toMatchObject({ type: "tool_execution_start", toolName: "read_file" });
    expect(tools[1]).toMatchObject({ type: "tool_execution_end", toolName: "read_file" });
    expect(tools[2]).toMatchObject({
      type: "tool_execution_start",
      toolName: "run_command",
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
    const env = await setup("done", { vars: { FAKE_AGY_LOAD_SESSION: "fresh-session" } });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root, resumeSession: "session-7" });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("session_missing");
    expect(String(dataOf(result).message)).toContain("session-7");
  });

  test("a permission request the profile denies is refused", async () => {
    const env = await setup("permission");
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyCommands: ["make test"] } },
    );
    expect(result.result).toBe("done");
    expect(decisions(env)).toEqual(["deny"]);
    const lines = await logLines(result);
    expect(lines.some((line) => line["type"] === "blocked")).toBe(true);
    const ends = lines.filter((line) => line["type"] === "tool_execution_end");
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ toolName: "run_command", isError: true });
  });

  test("the run's settings carry the profile's path denies and asks", async () => {
    const env = await setup("done");
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/secret.txt"], askPaths: ["/w/.zshrc"] } },
    );
    expect(result.result).toBe("done");
    const start = sent(env).find((line) => line["type"] === "start");
    const permissions = start?.["permissions"] as { deny?: string[]; ask?: string[] };
    expect(permissions.deny).toContain("read_file(/w/secret.txt)");
    expect(permissions.deny).toContain("write_file(/w/secret.txt)");
    expect(permissions.ask).toContain("write_file(/w/.zshrc)");
  });

  test("a read path through a deny is accepted and keeps the write deny", async () => {
    const env = await setup("done");
    const readable = join(env.root, "skills");
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: [readable], readPaths: [readable] } },
    );
    expect(result.result).toBe("done");
    const start = sent(env).find((line) => line["type"] === "start");
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).not.toContain(`read_file(${readable})`);
    expect(permissions.deny).toContain(`write_file(${readable})`);
  });

  test("a lower level or a read-only working directory is refused at the start", async () => {
    const env = await setup("done");
    const level = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { level: "edits" } },
    );
    expect(level.result).toBe("failed");
    expect(dataOf(level).reason).toBe("access");
    const readOnly = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { readOnly: true } },
    );
    expect(readOnly.result).toBe("failed");
    expect(dataOf(readOnly).reason).toBe("access");
  });

  test("a permission request the profile allows runs without asking a person", async () => {
    const env = await setup("permission");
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
    expect(decisions(env)).toEqual(["allow"]);
  });

  test("a permission request the profile asks about is approved once by a person", async () => {
    const env = await setup("permission");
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
    expect(decisions(env)).toEqual(["allow"]);
  });

  test("an edit permission is judged by its path", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_AGY_COMMAND: "/w/notes.txt" } });
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/notes.txt"] } },
    );
    expect(result.result).toBe("done");
    expect(decisions(env)).toEqual(["deny"]);
  });

  test("a listing permission is judged against denyPaths, not allowed unseen", async () => {
    const env = await setup("path-permission", {
      vars: { FAKE_AGY_TOOL: "list_directory", FAKE_AGY_COMMAND: "/w/secret" },
    });
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/secret"] } },
    );
    expect(result.result).toBe("done");
    expect(decisions(env)).toEqual(["deny"]);
    const lines = await logLines(result);
    expect(lines.some((line) => line["type"] === "blocked")).toBe(true);
  });

  test("each tool's own path key is read, so a deny still refuses it", async () => {
    const keyed = [
      ["view_file", "AbsolutePath"],
      ["list_dir", "DirectoryPath"],
      ["grep_search", "SearchPath"],
      ["find_by_name", "SearchDirectory"],
      ["write_to_file", "AbsolutePath"],
    ] as const;
    for (const [tool, key] of keyed) {
      const env = await setup("path-permission", {
        vars: { FAKE_AGY_TOOL: tool, FAKE_AGY_PATH_KEY: key, FAKE_AGY_COMMAND: "/w/secret" },
      });
      const result = await runAgent(
        env,
        { prompt: "hello", cwd: env.root },
        { access: { denyPaths: ["/w/secret"] } },
      );
      expect(result.result).toBe("done");
      expect(decisions(env)).toEqual(["deny"]);
    }
  });

  test("a search permission is judged against denyPaths, not allowed unseen", async () => {
    const env = await setup("path-permission", {
      vars: { FAKE_AGY_TOOL: "grep_search", FAKE_AGY_COMMAND: "/w/secret" },
    });
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
      { access: { denyPaths: ["/w/secret"] } },
    );
    expect(result.result).toBe("done");
    expect(decisions(env)).toEqual(["deny"]);
  });

  test("Antigravity's own tool names are mapped, so a clear path runs", async () => {
    for (const tool of ["view_file", "write_to_file", "find_by_name", "read_url_content", "search_web"]) {
      const env = await setup("path-permission", {
        vars: { FAKE_AGY_TOOL: tool, FAKE_AGY_COMMAND: "/w/notes.txt" },
      });
      const result = await runAgent(
        env,
        { prompt: "hello", cwd: env.root },
        { access: { denyPaths: ["/w/secret"] } },
      );
      expect(result.result).toBe("done");
      expect(decisions(env)).toEqual(["allow"]);
    }
  });

  test("an Antigravity tool name is still denied by a matching denyPath", async () => {
    for (const tool of ["view_file", "write_to_file", "find_by_name"]) {
      const env = await setup("path-permission", {
        vars: { FAKE_AGY_TOOL: tool, FAKE_AGY_COMMAND: "/w/secret/notes.txt" },
      });
      const result = await runAgent(
        env,
        { prompt: "hello", cwd: env.root },
        { access: { denyPaths: ["/w/secret"] } },
      );
      expect(result.result).toBe("done");
      expect(decisions(env)).toEqual(["deny"]);
    }
  });

  test("a bot's own server called Operad is not taken for operad's", async () => {
    const env = await setup("mcp-permission", { vars: { FAKE_AGY_MCP_SERVER: "Operad" } });
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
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
    expect(asked).toBe(1);
    expect(decisions(env)).toEqual(["deny"]);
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
    expect(decisions(env)).toEqual(["allow"]);
  });

  test("operad's own MCP tools run without a question", async () => {
    const env = await setup("mcp-permission", { vars: { FAKE_AGY_MCP_SERVER: "operad" } });
    let asked = 0;
    const result = await runAgent(
      env,
      { prompt: "hello", cwd: env.root },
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
    expect(decisions(env)).toEqual(["allow"]);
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
    expect(result.result).toBe("done");
    expect(asked).toBe(0);
    expect(decisions(env)).toEqual(["deny"]);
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

  test("a config the agent refuses is an invalid_args failure", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_CONFIG_ERROR: "Thinking level xhigh is not offered" } });
    const result = await runAgent(env, {
      prompt: "hello",
      cwd: env.root,
      args: ["--effort", "xhigh"],
    });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("invalid_args");
    expect(String(dataOf(result).message)).toContain("thought_level");
  });

  test("a signed-out agent's session error is a protocol failure, not a done run", async () => {
    const env = await setup("signed-out");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("protocol");
    expect(String(dataOf(result).message)).toContain("Authentication required");
  });

  test("a signed-out agent's session error names Antigravity's sign-in command", async () => {
    const env = await setup("signed-out");
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).signInCommand).toBe("agy login");
  });

  test("a command that is not on PATH fails with a clear reason", async () => {
    const env = await setup("done", { settings: { command: [join(await tempRoot(), "no-agy")] } });
    const result = await runAgent(env, { prompt: "hello", cwd: env.root });
    expect(result.result).toBe("failed");
    expect(dataOf(result).reason).toBe("missing");
  });
});

describe("agy:prompt", () => {
  test("runs the fake once with the prompt unchanged and ends with its result", async () => {
    const env = await setup("done");
    const found = env.registry.flow("agy:prompt");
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

describe("the capabilities agy declares", () => {
  test("only full access, no skills loading and no mid-run message", () => {
    const plugin = createAgyHarnessPlugin();
    expect(plugin.capabilities).toEqual({ accessLevels: ["full"] });
    expect(plugin.efforts).toEqual(AGY_EFFORTS);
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

describe("agy's model list and sign-in", () => {
  test("reads ids, names and the default from session/new without a prompt", async () => {
    await setup("done");
    const plugin = createAgyHarnessPlugin();
    const models = await plugin.modelsReady?.({ command: [process.execPath, FAKE] });
    expect(models?.list).toEqual(["gemini-4-neon", "claude-sonnet-5-5"]);
    expect(models?.default).toBe("gemini-4-neon");
    expect(models?.info?.["claude-sonnet-5-5"]).toEqual({ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" });
  });

  test("signedIn is true when models answers, false when it says to sign in, and absent when it cannot tell", async () => {
    const root = await tempRoot();
    const counter = join(root, "count");
    const script = join(root, "agy");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\ncase "$FAKE_AGY_LOGIN" in out) printf '%s\\n' 'Please sign in to view available models.' >&2; exit 1;; broken) printf '%s\\n' 'error: cannot read config' >&2; exit 1;; esac\nexit 0\n`,
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    const plugin = createAgyHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    setEnv("FAKE_AGY_LOGIN", "out");
    const out = createAgyHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await out.signedIn?.({})).toBe(false);
    setEnv("FAKE_AGY_LOGIN", "broken");
    const broken = createAgyHarnessPlugin({ command: [script], now: () => 1000 });
    expect(await broken.signedIn?.({})).toBeUndefined();
  });

  test("a successful sign-in answer is kept for the short cache period", async () => {
    const root = await tempRoot();
    const counter = join(root, "count");
    const script = join(root, "agy");
    writeFileSync(script, `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\nexit 0\n`);
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    let clock = 1_000;
    const plugin = createAgyHarnessPlugin({ command: [script], now: () => clock });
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
    const script = join(root, "agy");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf x >> ${JSON.stringify(counter)}\ncase \"$FAKE_AGY_LOGIN\" in out) printf '%s\\n' 'Please sign in to view available models.' >&2; exit 1;; esac\nexit 0\n`,
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(script, 0o755);
    const plugin = createAgyHarnessPlugin({ command: [script], now: () => 1000 });
    setEnv("FAKE_AGY_LOGIN", "out");
    expect(await plugin.signedIn?.({})).toBe(false);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    // A client asking afresh after a sign-in is not given the kept "no".
    delete process.env.FAKE_AGY_LOGIN;
    expect(await plugin.signedIn?.({}, { fresh: true })).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
    // The new answer is the one kept now.
    expect(await plugin.signedIn?.({})).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
  });
});

describe("agy check", () => {
  test("passes when agy is on the configured command and signed in", async () => {
    const env = await setup("done");
    const [check] = await env.registry.checks();
    expect(check?.plugin).toBe("agy");
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("agy 1.5.30 is available (floor 1.5.30)");
  });

  test("reports an older agy as not set up", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_VERSION: "1.4.0" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("not set up: agy 1.4.0 is older than the floor 1.5.30");
    expect(check?.missing?.map((item) => item.name)).toEqual(["check"]);
  });

  test("reports a signed-out agy as not set up", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_LOGIN: "out" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(true);
    expect(check?.message).toContain("not set up: agy is not signed in");
  });

  test("a sign-in answer it cannot read is a failed check", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_LOGIN: "broken" } });
    const [check] = await env.registry.checks();
    expect(check?.ok).toBe(false);
  });
});

test("a settings command that is not a list is refused at load", async () => {
  const root = await tempRoot();
  const registry = new PluginRegistry([createAgyHarnessPlugin()], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { agy: { command: "agy" } },
  });
  expect(registry.names()).not.toContain("agy");
  expect(registry.refusals().find((item) => item.plugin === "agy")?.message).toContain("command");
});

test("the fake is found on a PATH with the agy name", async () => {
  const root = await tempRoot();
  const bin = join(root, "bin");
  const path = join(bin, "agy");
  await Bun.write(path, `#!/bin/sh\nexit 0\n`);
  const { chmodSync } = await import("node:fs");
  chmodSync(path, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previous ?? ""}`;
  restores.push(() => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  });
  expect(createAgyHarnessPlugin().agentMissing?.({})).toBeUndefined();
});
