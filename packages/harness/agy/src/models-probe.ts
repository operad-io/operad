/**
 * Reads the model choices from an `agy acp` session and prints them as JSON:
 * `{ list: [{ id, name? }], default }`. Run by `refreshAgyModels` in a short-lived
 * child in the background; the synchronous `models` answer only reads the
 * cache. It opens a session and reads its config options, so it never calls a
 * model. Not imported by the plugin.
 */

import { spawn } from "node:child_process";

import { hiddenWindowOptions } from "@operad-io/engine/platform";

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

const child = spawn(program, [...args.slice(1), "acp", "--disable-telemetry"], {
  stdio: ["pipe", "pipe", "ignore"],
  ...hiddenWindowOptions(),
});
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
}

/** The model choices and default from one `session/new` result. */
export function modelChoicesFrom(result: unknown): { readonly list: readonly Choice[]; readonly default: string | null } {
  if (typeof result !== "object" || result === null) return { list: [], default: null };
  const options = Reflect.get(result, "configOptions");
  if (!Array.isArray(options)) return { list: [], default: null };
  const model = options.find(
    (entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null && Reflect.get(entry, "id") === "model",
  );
  if (model === undefined) return { list: [], default: null };
  const values = Reflect.get(model, "options");
  if (!Array.isArray(values)) return { list: [], default: null };
  const list: Choice[] = [];
  for (const entry of values) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = Reflect.get(entry, "value");
    if (typeof id !== "string" || id.length === 0) continue;
    const name = Reflect.get(entry, "name");
    list.push({ id, ...(typeof name === "string" && name.length > 0 ? { name } : {}) });
  }
  const current = Reflect.get(model, "currentValue");
  const chosen = typeof current === "string" && list.some((choice) => choice.id === current) ? current : list[0]?.id ?? null;
  return { list, default: chosen };
}

function handle(message: Record<string, unknown>): void {
  if (message["id"] === 1) {
    send({
      id: 2,
      method: "session/new",
      params: { cwd: process.cwd(), mcpServers: [] },
    });
    return;
  }
  if (message["id"] !== 2) return;
  const result = message["result"];
  finish(modelChoicesFrom(result));
}

child.stdout.on("data", (chunk: Buffer) => {
  buffered += chunk.toString("utf8");
  for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    if (line.trim().length === 0) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null) handle(value as Record<string, unknown>);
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
