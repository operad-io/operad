/**
 * A stand-in for `grok`: speaks ACP over stdio and acts by `FAKE_GROK_MODE`. It
 * never starts Grok and never reaches a model.
 *
 * Environment: `FAKE_GROK_MODE`; `FAKE_GROK_RECORD` (every message the client
 * sends, and what the fake answers, as JSON lines); `FAKE_GROK_MARKER` (the pid
 * is written there once the prompt starts); `FAKE_GROK_RELEASE` (a path the
 * gated modes wait for); `FAKE_GROK_VERSION`; `FAKE_GROK_LOGIN` (`out`: `whoami`
 * says the person is signed out; `broken`: it answers neither way);
 * `FAKE_GROK_SESSION`, `FAKE_GROK_LOAD_SESSION`, `FAKE_GROK_TEXT`,
 * `FAKE_GROK_PATH`, `FAKE_GROK_COMMAND`, `FAKE_GROK_MCP_SERVER`,
 * `FAKE_GROK_MCP_TOOL`, `FAKE_GROK_X_TOOL`, `FAKE_GROK_CONFIG_ERROR`.
 *
 * Modes: `done`, `write-permission`, `command-permission`, `x-read`,
 * `edit-permission`, `read-permission`,
 * `mcp-permission`, `unknown-tool`, `tool-detail`, `gated`, `cancel`, `stall`,
 * `wall`, `no-load`, `signed-out`, `config-error`.
 */

import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_GROK_MODE ?? "done";
const recordPath = process.env.FAKE_GROK_RECORD;
const marker = process.env.FAKE_GROK_MARKER;
const release = process.env.FAKE_GROK_RELEASE;

if (argv.includes("--version")) {
  console.log(`grok ${process.env.FAKE_GROK_VERSION ?? "2.0.21"} (fake) [unified]`);
  process.exit(0);
}

if (argv.includes("whoami")) {
  if (process.env.FAKE_GROK_LOGIN === "out") {
    console.log("Not logged in");
    process.exit(0);
  }
  if (process.env.FAKE_GROK_LOGIN === "broken") {
    console.log("hello");
    process.exit(0);
  }
  console.log("✓ Logged in as person@example.com");
  process.exit(0);
}

const SESSION = process.env.FAKE_GROK_SESSION ?? "fake-grok-session";
const TEXT = process.env.FAKE_GROK_TEXT ?? "grok says hello";

function record(value: Record<string, unknown>): void {
  if (recordPath !== undefined) appendFileSync(recordPath, `${JSON.stringify(value)}\n`);
}

record({ type: "start", argv, cwd: process.cwd(), env: { DISABLE_TELEMETRY: process.env.DISABLE_TELEMETRY ?? null } });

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

/** Grok's own config options: the model, its reasoning effort and its speed. */
function configOptions(current = "grok-4.7"): readonly Record<string, unknown>[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: current,
      options: [
        { value: "default", name: "Auto" },
        { value: "grok-4.7", name: "Grok 4.7" },
        { value: "grok-4.6", name: "Grok 4.6" },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra High" },
      ],
    },
    { id: "fast", name: "Speed", type: "select", currentValue: "false", options: [{ value: "false", name: "Standard" }] },
  ];
}

/** The models Grok says it has, with the window and effort support it puts in `_meta`. */
function availableModels(): readonly Record<string, unknown>[] {
  return [
    { modelId: "default", name: "Auto", _meta: { totalContextTokens: 256000 } },
    {
      modelId: "grok-4.7",
      name: "Grok 4.7",
      _meta: { totalContextTokens: 256000, contextWindows: [256000, 500000], supportsReasoningEffort: true },
    },
    { modelId: "grok-4.6", name: "Grok 4.6", _meta: { totalContextTokens: 256000, supportsReasoningEffort: true } },
  ];
}

/** A prompt answer as Grok writes it: the counts and the usage are in `_meta`. */
function finish(id: number, stopReason: string, extra: Record<string, unknown> = {}): void {
  if (promptId === id) promptId = null;
  result(id, {
    stopReason,
    _meta: {
      sessionId: promptSession ?? SESSION,
      totalTokens: 18,
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        totalTokens: 23,
        cachedReadTokens: 3,
        cacheCreationTokens: 0,
        reasoningTokens: 2,
      },
      ...extra,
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
  const resultValue = message["result"];
  if (typeof resultValue !== "object" || resultValue === null) return undefined;
  const outcome = Reflect.get(resultValue, "outcome");
  if (typeof outcome !== "object" || outcome === null) return undefined;
  return Reflect.get(outcome, "outcome") === "selected" ? String(Reflect.get(outcome, "optionId")) : undefined;
}

/** One permission request in Grok's shape: the tool in `_meta`, the input in `rawInput`. */
async function permission(toolCall: Record<string, unknown>): Promise<boolean> {
  update({ sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
  const options = [
    { optionId: "always-allow", name: "always allow", kind: "allow_always" },
    { optionId: "allow-once", name: "allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "reject once", kind: "reject_once" },
  ];
  const answer = await ask("session/request_permission", {
    sessionId: promptSession ?? SESSION,
    toolCall: { ...toolCall, status: "pending" },
    options,
  });
  const choice = selected(answer);
  record({ type: "decision", choice: choice ?? null });
  const allowed = choice === "allow-once";
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall["toolCallId"],
    status: allowed ? "completed" : "failed",
    ...(allowed ? { rawOutput: { output: "ok" } } : { rawOutput: { output: "the user rejected this call" } }),
  });
  if (!allowed) {
    // Real Grok cancels its turn when a call is refused.
    finish(promptId ?? 0, "cancelled", {
      cancellationCategory: "PermissionRejected",
      cancellationContext: { tool_name: String(toolCall["name"] ?? "tool"), reason: "User rejected the execution" },
    });
  }
  return allowed;
}

/** One tool call as Grok writes it, with the tool table in `_meta`. */
function toolCall(
  id: string,
  name: string,
  kind: string,
  title: string,
  rawInput: Record<string, unknown>,
  path?: string,
): Record<string, unknown> {
  return {
    toolCallId: id,
    name,
    kind,
    title,
    rawInput,
    _meta: {
      "x.ai/tool": {
        version: 1,
        name,
        kind,
        namespace: "grok_build",
        label: title,
        read_only: kind === "read",
        ...(path === undefined ? {} : { input: { path } }),
      },
    },
  };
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
    finish(id, "cancelled", { cancellationCategory: "MidTurnAbort" });
    return;
  }
  if (mode === "signed-out") {
    error(id, -32000, "Authentication required");
    return;
  }

  update({ sessionUpdate: "session_info_update", title: "A fake Grok turn" });
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking about it" } });

  if (mode === "write-permission" || mode === "command-permission") {
    const path = process.env.FAKE_GROK_PATH ?? "/w/file.txt";
    const call =
      mode === "write-permission"
        ? toolCall("p1", "write", "write", `Write \`${path}\``, {
            variant: "Write",
            file_path: path,
            content: "hi\n",
          }, path)
        : toolCall("p1", "run_terminal_command", "execute", "Execute `make test`", {
            variant: "Bash",
            command: process.env.FAKE_GROK_COMMAND ?? "make test",
          });
    await permission(call);
  }
  if (mode === "x-read") {
    // Grok's built-in read-only network tools: they name no path, so the
    // profile lets them run without a person.
    await permission(
      toolCall("x1", process.env.FAKE_GROK_X_TOOL ?? "x_search", "other", "x_search", { query: "bun" }),
    );
  }
  if (mode === "edit-permission" || mode === "read-permission") {
    const path = process.env.FAKE_GROK_PATH ?? "/w/notes.txt";
    await permission(
      mode === "edit-permission"
        ? toolCall("e1", "search_replace", "edit", `Edit \`${path}\``, {
            variant: "SearchReplace",
            file_path: path,
            old_string: "old",
            new_string: "new",
          }, path)
        : toolCall("r1", "read_file", "read", "read_file", { target_file: path }, path),
    );
  }
  if (mode === "mcp-permission") {
    const server = process.env.FAKE_GROK_MCP_SERVER ?? "notes";
    const tool = process.env.FAKE_GROK_MCP_TOOL ?? "echo";
    await permission(
      toolCall(
        "m1",
        "use_tool",
        "other",
        `${server}__${tool}`,
        { variant: "MCPTool", tool_name: `${server}__${tool}`, tool_input: { query: "bun" } },
      ),
    );
  }
  if (mode === "unknown-tool") {
    await permission({ toolCallId: "u1", kind: "other", title: "mystery", rawInput: { scratch: true } });
  }
  if (mode === "tool-detail") {
    update({
      sessionUpdate: "tool_call",
      toolCallId: "r1",
      name: "read_file",
      kind: "read",
      title: "read_file",
      rawInput: { target_file: "/w/notes.txt" },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "r1",
      status: "completed",
      rawOutput: "file contents that must not enter the log",
    });
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      name: "run_terminal_command",
      kind: "execute",
      title: "run_terminal_command",
      rawInput: { command: "token=supersecret make test" },
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "failed",
      rawOutput: { output: "boom\nSECRET OUTPUT" },
    });
  }

  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: TEXT } });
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
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          mcpCapabilities: { http: true, sse: true },
          auth: {},
        },
        authMethods: [
          { id: "cached_token", name: "cached_token", description: "Cached token" },
          { id: "grok.com", name: "Grok", description: "Sign in with Grok" },
        ],
        agentInfo: { name: "Grok Build", version: process.env.FAKE_GROK_VERSION ?? "2.0.21" },
      });
      break;
    case "session/new":
      result(id, {
        sessionId: SESSION,
        models: { currentModelId: "grok-4.7", availableModels: availableModels() },
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Agent" }] },
        configOptions: configOptions(),
      });
      break;
    case "session/load": {
      if (mode === "no-load") {
        error(id, -32603, "session not found");
        break;
      }
      const loaded = process.env.FAKE_GROK_LOAD_SESSION;
      const requested = (message["params"] as Record<string, unknown> | undefined)?.["sessionId"];
      result(id, {
        sessionId: loaded ?? (typeof requested === "string" ? requested : SESSION),
        configOptions: configOptions(),
      });
      break;
    }
    case "session/set_config_option":
      if (process.env.FAKE_GROK_CONFIG_ERROR !== undefined) {
        error(id, -32602, process.env.FAKE_GROK_CONFIG_ERROR);
      } else {
        result(id, { configOptions: configOptions() });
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
        finish(promptId, "cancelled", { cancellationCategory: "MidTurnAbort" });
      }
      break;
    default:
      error(id, -32601, `method not supported: ${method}`);
      break;
  }
});
