/**
 * A stand-in for `agy`: speaks ACP over stdio and acts by `FAKE_AGY_MODE`. It
 * never starts Antigravity and never reaches a model.
 *
 * Environment: `FAKE_AGY_MODE`; `FAKE_AGY_RECORD` (every message the client
 * sends, and what the fake answers, as JSON lines); `FAKE_AGY_MARKER` (the pid
 * is written there once the prompt starts); `FAKE_AGY_RELEASE` (a path the
 * gated modes wait for); `FAKE_AGY_VERSION`; `FAKE_AGY_LOGIN` (`out`:
 * `models` says to sign in and exits 1; `broken`: it fails with no sign-in
 * answer); `FAKE_AGY_SESSION`, `FAKE_AGY_LOAD_SESSION`, `FAKE_AGY_TEXT`,
 * `FAKE_AGY_COMMAND`, `FAKE_AGY_CONFIG_ERROR`.
 *
 * Modes: `done`, `permission`, `edit-permission`, `path-permission`,
 * `unknown-tool`, `tool-detail`, `gated`, `cancel`, `stall`, `wall`, `no-load`,
 * `signed-out`, `config-error`.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE ?? "done";
const recordPath = process.env.FAKE_AGY_RECORD;
const marker = process.env.FAKE_AGY_MARKER;
const release = process.env.FAKE_AGY_RELEASE;

if (argv.includes("--version")) {
  console.log(process.env.FAKE_AGY_VERSION ?? "1.5.30");
  process.exit(0);
}

if (argv.includes("models")) {
  if (process.env.FAKE_AGY_LOGIN === "out") {
    console.error("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.");
    process.exit(1);
  }
  if (process.env.FAKE_AGY_LOGIN === "broken") {
    console.error("error: could not read the settings file");
    process.exit(1);
  }
  console.log("gemini-4-neon-high\tGemini 4 Neon (High)");
  process.exit(0);
}

const SESSION = process.env.FAKE_AGY_SESSION ?? "fake-agy-session";
const TEXT = process.env.FAKE_AGY_TEXT ?? "agy says hello";

function record(value: Record<string, unknown>): void {
  if (recordPath !== undefined) appendFileSync(recordPath, `${JSON.stringify(value)}\n`);
}

function after(name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}
const geminiDir = after("--gemini-dir");
let permissions: unknown;
if (geminiDir !== undefined) {
  try {
    const settings = JSON.parse(readFileSync(`${geminiDir}/antigravity-cli/settings.json`, "utf8")) as Record<string, unknown>;
    permissions = settings["permissions"];
  } catch {
    // The step did not make a settings file.
  }
}
record({ type: "start", argv, cwd: process.cwd(), geminiDir: geminiDir ?? null, permissions: permissions ?? null });

let nextId = 1;
const pending = new Map<number, (message: Record<string, unknown>) => void>();
let promptId: number | null = null;
let promptSession: string | null = null;
let cancelResolve: (() => void) | null = null;

function send(value: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function result(id: unknown, value: unknown): void {
  send({ jsonrpc: "2.0", id, result: value });
}

function error(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function update(value: Record<string, unknown>): void {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: promptSession ?? SESSION, update: value },
  });
}

function configOptions(): readonly Record<string, unknown>[] {
  return [
    {
      id: "model",
      name: "Model",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
    { id: "mode", name: "Mode", currentValue: "default", options: [{ value: "default", name: "Default" }] },
  ];
}

function finish(id: number, stopReason: string): void {
  if (promptId === id) promptId = null;
  result(id, {
    stopReason,
    usage: {
      inputTokens: 11,
      outputTokens: 7,
      cachedReadTokens: 3,
      cachedWriteTokens: 0,
      thoughtTokens: 2,
      totalTokens: 23,
    },
  });
}

function promptText(prompt: unknown): string {
  return Array.isArray(prompt)
    ? prompt
        .map((block) => {
          if (typeof block !== "object" || block === null) return "";
          const text = Reflect.get(block, "text");
          return typeof text === "string" ? text : "";
        })
        .join("")
    : "";
}

function ask(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++;
  record({ type: "request", id, method, params });
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve) => pending.set(id, resolve));
}

function selected(message: Record<string, unknown>): string | undefined {
  const result = message["result"];
  if (typeof result !== "object" || result === null) return undefined;
  const outcome = Reflect.get(result, "outcome");
  if (typeof outcome !== "object" || outcome === null) return undefined;
  return Reflect.get(outcome, "outcome") === "selected" ? String(Reflect.get(outcome, "optionId")) : undefined;
}

async function permission(toolCall: Record<string, unknown>): Promise<boolean> {
  update({ sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
  update({ sessionUpdate: "tool_call_update", ...toolCall, status: "pending" });
  const options = [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ];
  const answer = await ask("session/request_permission", {
    sessionId: promptSession,
    toolCall: { ...toolCall, status: "pending" },
    options,
  });
  const choice = selected(answer);
  record({ type: "decision", choice: choice ?? null });
  const allowed = choice === "allow";
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall["toolCallId"],
    name: toolCall["name"],
    title: toolCall["title"],
    status: allowed ? "completed" : "failed",
    ...(allowed
      ? { rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nok", exit_code: 0 } }
      : { rawOutput: { output: "the user rejected this call" } }),
  });
  return allowed;
}

async function gated(): Promise<void> {
  if (marker !== undefined) writeFileSync(marker, String(process.pid));
  while (release !== undefined && !existsSync(release)) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function prompted(id: number, params: Record<string, unknown>): Promise<void> {
  promptId = id;
  promptSession = typeof params["sessionId"] === "string" ? params["sessionId"] : null;
  record({ type: "prompt", prompt: promptText(params["prompt"]), sessionId: promptSession });

  if (mode === "stall" || mode === "wall") {
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    return;
  }
  if (mode === "gated") {
    await gated();
  }
  if (mode === "cancel") {
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    await new Promise<void>((resolve) => {
      cancelResolve = resolve;
    });
    finish(id, "cancelled");
    return;
  }
  if (mode === "signed-out") {
    error(id, -32000, "Authentication required");
    return;
  }

  update({ sessionUpdate: "session_info_update", title: "A fake Antigravity turn" });
  update({ sessionUpdate: "usage_update", used: 4, size: 1048576 });
  update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "thinking about it" },
  });

  if (mode === "permission") {
    const command = process.env.FAKE_AGY_COMMAND ?? "make test";
    await permission({
      toolCallId: "c1",
      name: "run_command",
      kind: "execute",
      title: command,
      rawInput: { CommandLine: command, WaitMsBeforeAsync: 5000 },
    });
  }
  if (mode === "edit-permission") {
    const path = process.env.FAKE_AGY_COMMAND ?? "/w/file.txt";
    await permission({
      toolCallId: "e1",
      name: "write_file",
      kind: "edit",
      title: path,
      rawInput: { Path: path, Content: "hi", Overwrite: true },
    });
  }
  if (mode === "path-permission") {
    const path = process.env.FAKE_AGY_COMMAND ?? "/w/notes.txt";
    // Each of Antigravity's own tools names its path under its own key.
    const key = process.env.FAKE_AGY_PATH_KEY ?? "Path";
    await permission({
      toolCallId: "p1",
      name: process.env.FAKE_AGY_TOOL ?? "view_file",
      kind: "read",
      title: path,
      rawInput: { [key]: path },
    });
  }
  if (mode === "unknown-tool") {
    await permission({
      toolCallId: "u1",
      kind: "other",
      title: "mystery",
      rawInput: {},
    });
  }
  if (mode === "mcp-permission") {
    const server = process.env.FAKE_AGY_MCP_SERVER ?? "notes";
    const tool = process.env.FAKE_AGY_MCP_TOOL ?? "echo";
    await permission({
      toolCallId: "mcp-1",
      name: "call_mcp_tool",
      kind: "execute",
      title: `MCP Tool ${tool}`,
      rawInput: { ServerName: server, ToolName: tool, Arguments: { text: "hello" } },
    });
  }
  if (mode === "tool-detail") {
    update({
      sessionUpdate: "tool_call",
      toolCallId: "r1",
      name: "read_file",
      kind: "read",
      title: "read a file",
      rawInput: { Path: "/w/notes.txt" },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "r1",
      name: "read_file",
      status: "completed",
      rawOutput: "file contents that must not enter the log",
    });
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      name: "run_command",
      kind: "execute",
      title: "token=supersecret make test",
      rawInput: { CommandLine: "token=supersecret make test" },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      name: "run_command",
      status: "failed",
      rawOutput: { output: "boom\nSECRET OUTPUT" },
    });
  }

  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: TEXT } });
  update({ sessionUpdate: "usage_update", used: 18, size: 1048576 });
  finish(id, "end_turn");
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null) return;
    message = parsed as Record<string, unknown>;
  } catch {
    return;
  }
  const id = message["id"];
  const method = message["method"];
  if (id !== undefined && method === undefined && typeof id === "number" && pending.has(id)) {
    const resolve = pending.get(id);
    pending.delete(id);
    resolve?.(message);
    return;
  }
  if (typeof method !== "string") return;
  record({ type: "method", method, params: message["params"] });
  switch (method) {
    case "initialize":
      result(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          mcpCapabilities: { http: true },
          _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true, turnUsage: true } },
        },
        agentInfo: { name: "Antigravity ACP Server", version: process.env.FAKE_AGY_VERSION ?? "1.5.30" },
      });
      break;
    case "session/new":
      result(id, {
        sessionId: SESSION,
        models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }] },
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
        configOptions: configOptions(),
      });
      break;
    case "session/load": {
      if (process.env.FAKE_AGY_MODE === "no-load") {
        error(id, -32603, "session not found");
        break;
      }
      const loaded = process.env.FAKE_AGY_LOAD_SESSION;
      const requested = (message["params"] as Record<string, unknown> | undefined)?.["sessionId"];
      result(id, { sessionId: loaded ?? (typeof requested === "string" ? requested : SESSION) });
      break;
    }
    case "session/set_config_option":
      if (process.env.FAKE_AGY_CONFIG_ERROR !== undefined) {
        error(id, -32602, process.env.FAKE_AGY_CONFIG_ERROR);
      } else {
        result(id, {});
      }
      break;
    case "session/prompt":
      void prompted(id as number, (message["params"] ?? {}) as Record<string, unknown>);
      break;
    case "session/cancel":
      record({ type: "cancel" });
      if (cancelResolve !== null) {
        const done = cancelResolve;
        cancelResolve = null;
        done();
      } else if (promptId !== null) {
        finish(promptId, "cancelled");
      }
      break;
    default:
      error(id, -32601, `method not supported: ${method}`);
      break;
  }
});
