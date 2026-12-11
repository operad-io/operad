import { readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { waitForChange } from "@operad-io/engine/platform";
import { tempRoot as sharedTempRoot } from "@operad-io/engine/testing";

export { tempRoots } from "@operad-io/engine/testing";

let current: string[] = [];

/** A scratch directory, also remembered for this test file's process stop. */
export async function testRoot(): Promise<string> {
  const root = await sharedTempRoot();
  current.push(root);
  return root;
}

interface LiveProcess {
  readonly pid: number;
  readonly pgid: number;
  readonly command: string;
}

function liveProcesses(): readonly LiveProcess[] {
  const result = Bun.spawnSync({
    cmd: ["ps", "-axo", "pid=,pgid=,command="],
    stdout: "pipe",
    stderr: "pipe",
  });
  const found: LiveProcess[] = [];
  for (const line of result.stdout.toString().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const pgid = Number(match[2]);
    const command = match[3] ?? "";
    if (pid > 0 && command.length > 0) found.push({ pid, pgid, command });
  }
  return found;
}

/** Every live process whose command line names one of `paths`. */
export function processesUnder(paths: readonly string[]): readonly number[] {
  return liveProcesses()
    .filter(
      (process) =>
        process.pid !== globalThis.process.pid &&
        paths.some((path) => process.command.includes(path)),
    )
    .map((process) => process.pid);
}

function signalProcessGroup(process: LiveProcess): void {
  try {
    // Only the sentinel is its own group leader. A process in the test's own
    // group (a directly spawned child) must be signalled by pid, never by
    // `-pgid`: that group is the test runner.
    if (process.pid === process.pgid) globalThis.process.kill(-process.pgid, "SIGKILL");
    else globalThis.process.kill(process.pid, "SIGKILL");
  } catch {
    try {
      globalThis.process.kill(process.pid, "SIGKILL");
    } catch {
      // The process ended between the scan and the signal.
    }
  }
}

/** Resolves once no live process names one of `paths`, or after `limitMs`. */
async function waitForPathsGone(
  paths: readonly string[],
  limitMs = 2000,
): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (processesUnder(paths).length > 0) {
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
  }
}

/**
 * Stops every process the current test started under its scratch directory.
 * A test that fails before its own stop runs must not leave the sentinel and
 * its fake radian behind.
 */
export async function stopTestProcesses(): Promise<void> {
  const paths = current;
  current = [];
  if (paths.length === 0) return;
  const matches = liveProcesses().filter((process) =>
    paths.some((path) => process.command.includes(path)),
  );
  for (const process of matches) signalProcessGroup(process);
  await waitForPathsGone(paths);
}

/**
 * Resolves with the JSON a fake worker wrote to `path`, once the file holds it.
 * The file exists, empty, between its creation and its write, so existence is
 * not enough: a read can see "" and `JSON.parse` rejects it. A watch can miss
 * an event, so a look every 100 ms backs it.
 */
export async function waitForJson(path: string): Promise<unknown> {
  for (;;) {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // Not there yet, or not written in full.
    }
    await waitForChange(dirname(path), basename(path), 100);
  }
}

/** The fake `radian acp`, written as an executable on PATH for one test. */
export const FAKE_RADIAN = String.raw`#!/usr/bin/env bun
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_RADIAN_MODE ?? "done";
const recordPath = process.env.FAKE_RADIAN_RECORD;
const marker = process.env.FAKE_RADIAN_MARKER;
const calls = process.env.FAKE_RADIAN_CALLS;
const release = process.env.FAKE_RADIAN_RELEASE;

function after(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

if (argv.includes("--version")) {
  console.log("radian " + (process.env.FAKE_RADIAN_VERSION ?? "0.5.1"));
  process.exit(0);
}

if (calls) appendFileSync(calls, String(process.pid) + "\n");

const record = {
  argv,
  cwd: process.cwd(),
  workspace: after("--workspace"),
  requests: [],
  decisions: [],
  methods: [],
  prompt: null,
  steers: [],
  cancelled: false,
};
function save() {
  if (recordPath) writeFileSync(recordPath, JSON.stringify(record));
}
save();

if (mode === "too-old" && argv.includes("--tools")) {
  console.error("error: unexpected argument '--tools' found");
  process.exit(2);
}

let nextId = 1;
const pending = new Map();
let promptSession = null;
let activePrompt = null;
let cancelResolve = null;

function send(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}
function update(sessionId, value) {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
}
function cost() {
  const kind = process.env.FAKE_RADIAN_COST ?? mode;
  if (kind === "none" || kind === "no-cost") return null;
  return { micros: kind === "incomplete" || kind === "estimated" ? 900 : 1234, incomplete: kind === "incomplete", estimated: kind === "estimated" };
}
function finish(id, stopReason, extra = {}) {
  if (activePrompt === id) activePrompt = null;
  const text = process.env.FAKE_RADIAN_TEXT ?? "fake final message";
  const radian = {
    cost: cost(),
    text,
    metrics: {
      requests: 1,
      compaction_requests: 0,
      input_uncached: 11,
      cache_read: 0,
      cache_write: 0,
      output: 7,
      reasoning: null,
      fee_micros: 1234,
      fee_incomplete: false,
      peak_context: 18,
      context_window: 200000,
      compactions: 0,
      model_errors: 0,
      retries: 0,
    },
    ...extra,
  };
  result(id, { stopReason, _meta: { radian } });
}
async function permission(toolCall, options) {
  const id = nextId++;
  record.requests.push({ method: "session/request_permission", id, toolCall, options });
  save();
  send({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: promptSession, toolCall, options } });
  return await new Promise((resolve) => pending.set(id, resolve));
}
function optionSelected(response) {
  const outcome = response?.result?.outcome;
  return outcome?.outcome === "selected" ? outcome.optionId : undefined;
}

function promptText(prompt) {
  return Array.isArray(prompt)
    ? prompt.map((block) => (block && block.type === "text" ? block.text : "")).join("")
    : "";
}

async function prompted(id, params) {
  activePrompt = id;
  promptSession = params.sessionId;
  record.prompt = promptText(params.prompt);
  save();
  if (mode === "stall" || mode === "wall") {
    if (marker) writeFileSync(marker, String(process.pid));
    return;
  }
  if (mode === "gated") {
    if (marker) writeFileSync(marker, String(process.pid));
    while (release && !existsSync(release)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  if (mode === "cancel") {
    if (marker) writeFileSync(marker, String(process.pid));
    await new Promise((resolve) => {
      cancelResolve = resolve;
    });
    finish(id, "cancelled");
    return;
  }
  if (mode === "exit1") {
    process.exit(1);
  }
  if (mode === "no-result") {
    process.exit(0);
  }
  if (mode === "refusal") {
    finish(id, "refusal", { error: "usage limit exceeded; retry after 30s" });
    return;
  }
  if (mode === "permission") {
    const command = process.env.FAKE_RADIAN_COMMAND ?? "make test";
    const toolCall = {
      toolCallId: "c1",
      title: "shell: " + command,
      kind: "execute",
      status: "pending",
      locations: [],
      rawInput: { command },
    };
    update(promptSession, { sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
    const options = [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      { optionId: "allow_always", name: "Allow for this session", kind: "allow_always" },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" },
    ];
    const response = await permission(toolCall, options);
    const selected = optionSelected(response);
    record.decisions.push(selected ?? null);
    save();
    const allowed = selected === "allow_once" || selected === "allow_always";
    update(promptSession, {
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      title: "shell",
      status: allowed ? "completed" : "failed",
      ...(allowed ? {} : { rawOutput: { text: "the user rejected this call" } }),
    });
    update(promptSession, { sessionUpdate: "usage_update", used: 18, size: 200000 });
    finish(id, "end_turn");
    return;
  }
  if (mode === "ask_user") {
    const rawInput = {
      id: "tier",
      prompt: "Which tier?",
      kind: "single",
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      required: true,
    };
    const toolCall = {
      toolCallId: "ask-1",
      title: "Which tier?",
      kind: "other",
      status: "pending",
      locations: [],
      rawInput,
    };
    const options = [
      { optionId: "tier:a", name: "A", kind: "allow_once" },
      { optionId: "tier:b", name: "B", kind: "allow_once" },
      { optionId: "tier:__decline", name: "Decline", kind: "reject_once" },
    ];
    const response = await permission(toolCall, options);
    record.decisions.push(optionSelected(response) ?? null);
    save();
    finish(id, "end_turn");
    return;
  }
  if (mode === "ask_user_text") {
    const rawInput = {
      id: "detail",
      prompt: "How should the view look?",
      kind: "single",
      options: [
        { id: "built-in", label: "Built-in" },
        { id: "giallo", label: "Giallo" },
      ],
      allow_other: true,
      required: true,
    };
    const toolCall = {
      toolCallId: "ask-text-1",
      title: "How should the view look?",
      kind: "other",
      status: "pending",
      locations: [],
      rawInput,
    };
    const options = [
      { optionId: "detail:built-in", name: "Built-in", kind: "allow_once" },
      { optionId: "detail:giallo", name: "Giallo", kind: "allow_once" },
      { optionId: "detail:__decline", name: "Decline", kind: "reject_once" },
    ];
    const response = await permission(toolCall, options);
    record.decisions.push(optionSelected(response) ?? null);
    save();
    finish(id, "end_turn");
    return;
  }
  if (mode === "mcp" || mode === "unknown-tool" || mode === "unknown-tool-path") {
    const toolCall = mode === "mcp"
      ? {
          toolCallId: "mcp-1",
          title: "notes__echo",
          kind: "other",
          status: "pending",
          locations: [],
          rawInput: { text: "hello" },
        }
      : mode === "unknown-tool-path"
        ? {
            toolCallId: "unknown-path-1",
            title: "mystery",
            kind: "other",
            status: "pending",
            locations: [],
            rawInput: { path: "notes.txt" },
          }
        : {
            toolCallId: "unknown-1",
            title: "mystery",
            kind: "other",
            status: "pending",
            locations: [],
            rawInput: {},
          };
    update(promptSession, { sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
    const options = [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      { optionId: "allow_always", name: "Allow for this session", kind: "allow_always" },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" },
    ];
    const response = await permission(toolCall, options);
    record.decisions.push(optionSelected(response) ?? null);
    save();
    finish(id, "end_turn");
    return;
  }
  if (mode === "tool-detail") {
    update(promptSession, {
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "shell: token=supersecret make test",
      kind: "execute",
      status: "in_progress",
      locations: [],
      rawInput: { command: "token=supersecret make test" },
    });
    update(promptSession, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      title: "shell",
      status: "failed",
      rawOutput: { text: "boom\nSECRET OUTPUT" },
    });
    update(promptSession, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "fake final message" } });
    update(promptSession, { sessionUpdate: "usage_update", used: 18, size: 200000 });
    finish(id, "end_turn");
    return;
  }
  update(promptSession, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: process.env.FAKE_RADIAN_TEXT ?? "fake final message" } });
  update(promptSession, { sessionUpdate: "usage_update", used: 18, size: 200000 });
  finish(id, "end_turn");
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id !== undefined && message.method === undefined && pending.has(message.id)) {
    const resolve = pending.get(message.id);
    pending.delete(message.id);
    resolve(message);
    return;
  }
  if (message.method) {
    record.methods.push(message.method);
    save();
  }
  switch (message.method) {
    case "initialize":
      result(message.id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          ...(process.env.FAKE_RADIAN_NO_STEER === "1" ? {} : { _meta: { radian: { steer: true } } }),
        },
        authMethods: [],
        agentInfo: { name: "radian", version: "0.5.1" },
      });
      break;
    case "session/new":
      result(message.id, { sessionId: process.env.FAKE_RADIAN_SESSION ?? "fake-session" });
      break;
    case "session/load": {
      record.loadedSession = message.params.sessionId;
      save();
      const loaded = process.env.FAKE_RADIAN_LOAD_SESSION;
      result(message.id, loaded ? { sessionId: loaded } : {});
      break;
    }
    case "session/set_config_option":
      result(message.id, {});
      break;
    case "_radian/steer": {
      const session = message.params?.sessionId;
      const text = promptText(message.params?.prompt);
      const taken =
        session === promptSession &&
        activePrompt !== null &&
        process.env.FAKE_RADIAN_STEER_TAKEN !== "false";
      record.steers.push({ sessionId: session, text });
      save();
      result(message.id, { taken });
      break;
    }
    case "session/prompt":
      void prompted(message.id, message.params);
      break;
    case "session/cancel":
      record.cancelled = true;
      save();
      if (cancelResolve) cancelResolve();
      else if (activePrompt !== null) {
        const id = activePrompt;
        activePrompt = null;
        finish(id, "cancelled");
      }
      break;
    default:
      break;
  }
});
`;

/** Writes the fake radian and returns its directory. */
export async function fakeRadian(root: string): Promise<string> {
  const directory = join(root, "bin");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "radian");
  await writeFile(path, FAKE_RADIAN);
  await chmod(path, 0o755);
  return directory;
}

/** Writes the fake radian under another name, for a settings override. */
export async function fakeRadianNamed(
  root: string,
  name: string,
): Promise<string> {
  const directory = await fakeRadian(root);
  const path = join(directory, name);
  await writeFile(path, FAKE_RADIAN);
  await chmod(path, 0o755);
  return directory;
}

/** Writes a one-line command, for the environment of a child process. */
export function writeText(path: string, text: string): void {
  writeFileSync(path, text);
}
