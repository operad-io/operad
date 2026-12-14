/**
 * Reads the model choices from a `grok agent stdio` session and prints them as
 * JSON: `{ list: [{ id, name?, window?, reasoning? }], default }`. Run by
 * `refreshGrokModels` in a short-lived child in the background; the synchronous
 * `models` answer only reads the cache. It opens a session and reads its config
 * options, so it never calls a model. Not imported by the plugin.
 */

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import { isRecord } from "@operad-io/engine";

const args = process.argv.slice(2);

/** How long the agent has to answer `session/new`. */
const DEFAULT_TIMEOUT_MS = 8_000;

function timeoutFrom(value: string | undefined): number {
  const found = Number(value);
  return Number.isFinite(found) && found > 0 ? found : DEFAULT_TIMEOUT_MS;
}

let timeoutMs = DEFAULT_TIMEOUT_MS;
if (args[0] === "--timeout-ms") {
  timeoutMs = timeoutFrom(args[1]);
  args.splice(0, 2);
}

const program = args[0];
if (program === undefined) {
  process.stdout.write('{"list":[],"default":null}\n');
  process.exit(2);
}

// The probe opens a session and reads its options: no prompt, no memory, no
// subagents, no telemetry and no shared leader, as a run of the harness has. It
// starts in a temporary directory and opens its session there, so reading the
// model list never loads the hooks or MCP servers of the directory operad
// serves.
const probeDir = tmpdir();
const child = spawn(
  program,
  [...args.slice(1), "--no-memory", "--no-subagents", "agent", "--no-leader", "stdio"],
  {
    cwd: probeDir,
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, DISABLE_TELEMETRY: "1" },
  },
);
let buffered = "";
let finished = false;

function finish(value: unknown): void {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  process.stdout.write(`${JSON.stringify(value)}\n`, () => {
    child.kill("SIGKILL");
    process.exit(0);
  });
}

const timer = setTimeout(() => finish({ list: [], default: null }), timeoutMs);

function send(message: Record<string, unknown>): void {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

interface Choice {
  readonly id: string;
  readonly name?: string | undefined;
  readonly window?: number | undefined;
  readonly reasoning?: boolean | undefined;
}

/** The number a value is, when it is a positive whole one. */
function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

/** The metadata Grok puts beside each available model: its window and effort support. */
function metadataOf(result: Record<string, unknown>): ReadonlyMap<string, { window?: number; reasoning?: boolean }> {
  const found = new Map<string, { window?: number; reasoning?: boolean }>();
  const models = result["models"];
  const available = isRecord(models) ? models["availableModels"] : undefined;
  if (!Array.isArray(available)) return found;
  for (const entry of available) {
    if (!isRecord(entry)) continue;
    const id = entry["modelId"];
    if (typeof id !== "string" || id.length === 0) continue;
    const meta = entry["_meta"];
    const windows = isRecord(meta) ? meta["contextWindows"] : undefined;
    const listed = Array.isArray(windows) ? windows.map(positive).find((size) => size !== undefined) : undefined;
    const total = isRecord(meta) ? positive(meta["totalContextTokens"]) : undefined;
    const window = listed ?? total;
    const reasoning = isRecord(meta) && meta["supportsReasoningEffort"] === true;
    found.set(id, {
      ...(window === undefined ? {} : { window }),
      ...(reasoning ? { reasoning: true } : {}),
    });
  }
  return found;
}

/** The model choices and default from one `session/new` result. */
export function modelChoicesFrom(result: unknown): { readonly list: readonly Choice[]; readonly default: string | null } {
  if (!isRecord(result)) return { list: [], default: null };
  const meta = metadataOf(result);
  const options = result["configOptions"];
  if (!Array.isArray(options)) return { list: [], default: null };
  const model = options.find((entry) => isRecord(entry) && entry["id"] === "model");
  if (!isRecord(model)) return { list: [], default: null };
  const values = model["options"];
  if (!Array.isArray(values)) return { list: [], default: null };
  const list: Choice[] = [];
  for (const entry of values) {
    if (!isRecord(entry)) continue;
    const id = entry["value"];
    if (typeof id !== "string" || id.length === 0) continue;
    const name = entry["name"];
    const known = meta.get(id);
    list.push({
      id,
      ...(typeof name === "string" && name.length > 0 ? { name } : {}),
      ...(known?.window === undefined ? {} : { window: known.window }),
      ...(known?.reasoning === true ? { reasoning: true } : {}),
    });
  }
  const current = model["currentValue"];
  const chosen = typeof current === "string" && list.some((choice) => choice.id === current) ? current : list[0]?.id ?? null;
  return { list, default: chosen };
}

function handle(message: Record<string, unknown>): void {
  if (message["id"] === 1) {
    send({
      id: 2,
      method: "session/new",
      params: { cwd: probeDir, mcpServers: [] },
    });
    return;
  }
  if (message["id"] !== 2) return;
  finish(modelChoicesFrom(message["result"]));
}

child.stdout.on("data", (chunk: Buffer) => {
  buffered += chunk.toString("utf8");
  for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    if (line.trim().length === 0) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (isRecord(value)) handle(value);
    } catch {
      // The agent may print a warning; only JSON lines matter.
    }
  }
});
child.on("error", () => finish({ list: [], default: null }));
child.on("exit", () => finish({ list: [], default: null }));

send({
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "operad-models", version: "0.0.0" },
  },
});
