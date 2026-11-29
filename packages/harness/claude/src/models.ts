/**
 * The models a claude chat may pick (ADR 0022 D11): the aliases, each named by
 * the model it stands for today, then the full model ids claude itself offers.
 * The names come from claude's own list, which `models-probe.ts` reads in a
 * child and keeps as a file under the operad home; `CLAUDE_MODELS` answers while
 * no list is kept.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, type HarnessModelInfo, type HarnessModels } from "@operad-io/engine";
import { CLAUDE_CONTEXT_WINDOWS, claudeContextWindow } from "./protocol.ts";

/** How old the kept list may get before a read starts a background refresh. */
export const CLAUDE_LIST_CACHE_MS = 10 * 60_000;

/** How soon a failed refresh is tried again. */
export const CLAUDE_LIST_RETRY_MS = 60_000;

/** How long claude may take to list its models. */
export const CLAUDE_LIST_TIMEOUT_MS = 10_000;

/** How long past its own timeout a child that is waited for may take to end. */
const KILL_GRACE_MS = 5_000;

const PROBE_PATH = fileURLToPath(new URL("./models-probe.ts", import.meta.url));

/** The program that lists claude's models, before its own arguments. */
export const CLAUDE_MODELS_PROBE: readonly string[] = [process.execPath, PROBE_PATH];

const ALIASES = ["opus", "sonnet", "haiku", "opus[1m]", "sonnet[1m]"] as const;
type Alias = (typeof ALIASES)[number];

/** The name of each alias when claude cannot say what it stands for. */
const FALLBACK_NAMES: Readonly<Record<Alias, string>> = {
  opus: "Claude Opus 5.5",
  sonnet: "Claude Sonnet 5.5",
  haiku: "Claude Haiku 5.5",
  "opus[1m]": "Claude Opus 5.5 · 1M context",
  "sonnet[1m]": "Claude Sonnet 5.5 · 1M context",
};

const LONG_CONTEXT = "[1m]";

/** One model of claude's own list. */
export interface ClaudeModelRow {
  /** What `--model` takes: an alias or a full model id. */
  readonly value: string;
  /** The full model id the value stands for. */
  readonly resolvedModel?: string | undefined;
}

/**
 * The product name a full model id spells, such as `Claude Opus 5.5` for
 * `claude-opus-5-5`; undefined for an id of another shape.
 */
export function claudeModelName(id: string): string | undefined {
  const found = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(id);
  const [, family, major, minor] = found ?? [];
  if (family === undefined || major === undefined) return undefined;
  const version = minor === undefined ? major : `${major}.${minor}`;
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`;
}

/** A name with its context, for an id that names the 1M one. */
function withContext(id: string, name: string | undefined): string | undefined {
  return name !== undefined && id.endsWith(LONG_CONTEXT) ? `${name} · 1M context` : name;
}

/**
 * The name of an alias: from its own row, or for a 1M alias from the row of the
 * model it widens. The table answers only when claude says nothing of either;
 * a model id of an unknown shape leaves the alias unnamed.
 */
function aliasName(alias: Alias, rows: readonly ClaudeModelRow[]): string | undefined {
  const base = alias.replace(LONG_CONTEXT, "");
  const resolved = (
    rows.find((row) => row.value === alias && row.resolvedModel !== undefined) ??
    rows.find((row) => row.value === base && row.resolvedModel !== undefined)
  )?.resolvedModel;
  return resolved === undefined ? FALLBACK_NAMES[alias] : withContext(alias, claudeModelName(resolved));
}

function described(id: string, name: string | undefined): HarnessModelInfo {
  const window = claudeContextWindow(id);
  return {
    id,
    ...(name === undefined ? {} : { name }),
    provider: "Anthropic",
    ...(window === undefined ? {} : { window }),
    capabilities: ["vision", "reasoning", "tools"],
  };
}

/** What the harness declares for claude's list; no rows gives the aliases with the table's names. */
export function claudeModelsOf(rows: readonly ClaudeModelRow[]) {
  const full = [...new Set(rows.map((row) => row.value).filter((value) => value.startsWith("claude-")))];
  const windows: Record<string, number> = { ...CLAUDE_CONTEXT_WINDOWS };
  const info: Record<string, HarnessModelInfo> = {};
  for (const alias of ALIASES) info[alias] = described(alias, aliasName(alias, rows));
  for (const id of full) {
    info[id] = described(id, withContext(id, claudeModelName(id)));
    const window = claudeContextWindow(id);
    if (window !== undefined) windows[id] = window;
  }
  return { list: [...ALIASES, ...full], default: "sonnet", windows, info } satisfies HarnessModels;
}

/** The models declared while no list of claude's is kept. */
export const CLAUDE_MODELS = claudeModelsOf([]);

/** The file under the operad home that keeps claude's model list. */
export function claudeModelListPath(home: string): string {
  return join(home, "harness", "claude", "model-list.json");
}

/** What that file holds. */
export interface KeptClaudeModels {
  /** When claude was asked. */
  readonly at: number;
  /** The `command` setting it was asked with; null when unset. */
  readonly command: string | null;
  readonly rows: readonly ClaudeModelRow[];
}

/** The rows of a kept list; undefined when it holds no model. */
function rowsOf(value: unknown): readonly ClaudeModelRow[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: ClaudeModelRow[] = [];
  for (const entry of value as readonly unknown[]) {
    if (!isRecord(entry) || typeof entry.value !== "string") continue;
    const resolved = entry.resolvedModel;
    rows.push({ value: entry.value, ...(typeof resolved === "string" ? { resolvedModel: resolved } : {}) });
  }
  return rows.length === 0 ? undefined : rows;
}

export interface ClaudeModelListOptions {
  /** The time now in milliseconds; it ages the kept list. */
  readonly now: () => number;
  /** The program that lists the models; undefined asks nothing. */
  readonly probe: readonly string[] | undefined;
  /** How long claude may take; defaults to `CLAUDE_LIST_TIMEOUT_MS`. */
  readonly timeoutMs?: number | undefined;
}

/** The list the home keeps for this command, or undefined when there is none. */
function readKept(home: string, command: string | undefined): KeptClaudeModels | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(claudeModelListPath(home), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.at !== "number" || value.command !== (command ?? null)) return undefined;
  const rows = rowsOf(value.rows);
  return rows === undefined ? undefined : { at: value.at, command: command ?? null, rows };
}

interface Asked {
  /** When this process last saw an ask fail. */
  failedAt: number;
  running?: { readonly child: Bun.Subprocess; readonly done: Promise<void> } | undefined;
}

/**
 * The model list of each home and claude command. A read never waits: a missing
 * or old list starts one child that asks claude and keeps the answer, and that
 * does not hold this process open. A failed ask leaves the kept list and is not
 * tried again by this process until `CLAUDE_LIST_RETRY_MS` passes.
 */
export function createClaudeModelList(options: ClaudeModelListOptions) {
  const timeoutMs = options.timeoutMs ?? CLAUDE_LIST_TIMEOUT_MS;
  const asks = new Map<string, Asked>();

  function start(probe: readonly string[], home: string, command: string | undefined, asked: Asked): void {
    const argv = [
      ...probe,
      "--timeout-ms",
      String(timeoutMs),
      "--at",
      String(options.now()),
      "--out",
      claudeModelListPath(home),
      ...(command === undefined ? [] : [command]),
    ];
    try {
      // No pipe and no spawn timeout: either would keep a short command alive.
      const child = Bun.spawn(argv, {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        env: { ...process.env },
      });
      child.unref();
      const done = child.exited.then((code) => {
        if (code !== 0) asked.failedAt = options.now();
        asked.running = undefined;
      });
      asked.running = { child, done };
    } catch {
      asked.failedAt = options.now();
    }
  }

  /** The kept list and the running ask, with a refresh started when one is due. */
  function look(home: string, command: string | undefined) {
    const { probe } = options;
    if (probe === undefined) return { kept: undefined, running: undefined };
    const key = `${home}\u0000${command ?? ""}`;
    const asked: Asked = asks.get(key) ?? { failedAt: Number.NEGATIVE_INFINITY };
    asks.set(key, asked);
    const kept = readKept(home, command);
    const now = options.now();
    const old = kept === undefined || now - kept.at >= CLAUDE_LIST_CACHE_MS;
    if (old && asked.running === undefined && now - asked.failedAt >= CLAUDE_LIST_RETRY_MS) {
      start(probe, home, command, asked);
    }
    return { kept, running: asked.running };
  }

  function modelsOf(kept: KeptClaudeModels | undefined): HarnessModels {
    return kept === undefined ? CLAUDE_MODELS : claudeModelsOf(kept.rows);
  }

  return {
    /** The list as it is kept now; it never waits. */
    read(home: string, command: string | undefined): HarnessModels {
      return modelsOf(look(home, command).kept);
    },
    /** As `read`, after waiting for the running ask when no list is kept. */
    async ready(home: string, command: string | undefined): Promise<HarnessModels> {
      const { kept, running } = look(home, command);
      if (kept !== undefined || running === undefined) return modelsOf(kept);
      // Someone waits now, so this timer holds the process while the child runs.
      const backstop = setTimeout(() => running.child.kill("SIGKILL"), timeoutMs + KILL_GRACE_MS);
      try {
        await running.done;
      } finally {
        clearTimeout(backstop);
      }
      return modelsOf(readKept(home, command));
    },
  };
}
