/**
 * The models a claude chat may pick (ADR 0022 D11): the aliases, each named by
 * the model it stands for today, then the full model ids claude itself offers.
 * The names come from claude's own list, read by `models-probe.ts` in a child
 * and kept for a while; `CLAUDE_MODELS` answers while claude has given none.
 */

import { fileURLToPath } from "node:url";
import { isRecord, type HarnessModelInfo, type HarnessModels } from "@operad-io/engine";
import { CLAUDE_CONTEXT_WINDOWS, claudeContextWindow } from "./protocol.ts";

/** How old the kept list may get before a read starts a background refresh. */
export const CLAUDE_LIST_CACHE_MS = 10 * 60_000;

/** How soon a failed refresh is tried again. */
export const CLAUDE_LIST_RETRY_MS = 60_000;

/** How long claude may take to list its models. */
export const CLAUDE_LIST_TIMEOUT_MS = 10_000;

/** How long past its own timeout the child may take to end before it is killed. */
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

/** The models declared while claude has not listed its own. */
export const CLAUDE_MODELS = claudeModelsOf([]);

/** The rows the probe printed; undefined when it printed no model. */
function rowsOf(stdout: string): readonly ClaudeModelRow[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return undefined;
  }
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

interface Kept {
  /** When the last ask ended. */
  at: number;
  /** Whether that ask got no list. */
  failed: boolean;
  /** The last list claude gave. */
  models?: HarnessModels | undefined;
  asking?: Promise<void> | undefined;
}

async function ask(argv: readonly string[], timeoutMs: number): Promise<readonly ClaudeModelRow[] | undefined> {
  try {
    const child = Bun.spawn([...argv], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env },
      timeout: timeoutMs + KILL_GRACE_MS,
      killSignal: "SIGKILL",
    });
    // A refresh from a short command must not keep that command alive.
    child.unref();
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return exitCode === 0 ? rowsOf(stdout) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The kept model list of each claude command. Asking never blocks the event
 * loop and concurrent readers share one ask. A failed ask keeps the last list
 * claude gave and is not tried again until `CLAUDE_LIST_RETRY_MS` passes.
 */
export function createClaudeModelList(options: ClaudeModelListOptions) {
  const timeoutMs = options.timeoutMs ?? CLAUDE_LIST_TIMEOUT_MS;
  const kept = new Map<string, Kept>();

  /** What is kept for a command, with a refresh started when one is due. */
  function entry(command: string | undefined): Kept | undefined {
    const { probe } = options;
    if (probe === undefined) return undefined;
    const key = command ?? "";
    const found: Kept = kept.get(key) ?? { at: Number.NEGATIVE_INFINITY, failed: false };
    kept.set(key, found);
    const ttl = found.failed ? CLAUDE_LIST_RETRY_MS : CLAUDE_LIST_CACHE_MS;
    if (found.asking === undefined && options.now() - found.at >= ttl) {
      const argv = [...probe, "--timeout-ms", String(timeoutMs), ...(command === undefined ? [] : [command])];
      found.asking = ask(argv, timeoutMs).then((rows) => {
        found.at = options.now();
        found.failed = rows === undefined;
        if (rows !== undefined) found.models = claudeModelsOf(rows);
        found.asking = undefined;
      });
    }
    return found;
  }

  return {
    /** The list as it is known now; it never waits. */
    read(command: string | undefined): HarnessModels {
      return entry(command)?.models ?? CLAUDE_MODELS;
    },
    /** As `read`, after waiting for the running ask when claude has given no list yet. */
    async ready(command: string | undefined): Promise<HarnessModels> {
      const found = entry(command);
      if (found !== undefined && found.models === undefined) await found.asking;
      return found?.models ?? CLAUDE_MODELS;
    },
  };
}
