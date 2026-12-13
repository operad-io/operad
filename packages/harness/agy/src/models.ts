/**
 * The model choices Antigravity lists for a session. The list is read from the
 * agent's own config options in a short-lived child, so it never calls a model
 * and never holds `serve` open; the synchronous answer reads the cache and
 * starts a refresh when it is stale.
 */

import { fileURLToPath } from "node:url";
import { hiddenWindowOptions } from "@operad-io/engine/platform";
import { isRecord, type HarnessModelInfo, type HarnessModels } from "@operad-io/engine";

const PROBE_TIMEOUT_MS = 8_000;
const PROBE_BACKSTOP_MS = 30_000;

/** How long a non-empty model list is kept: minutes, not a poll. */
export const MODELS_CACHE_MS = 5 * 60_000;

/** How soon an empty model list is tried again. */
export const MODELS_EMPTY_RETRY_MS = 2 * 60_000;

const MODELS_PROBE = fileURLToPath(new URL("./models-probe.ts", import.meta.url));

interface ModelsCache {
  readonly at: number;
  readonly value: HarnessModels;
}

const modelsCache = new Map<string, ModelsCache>();
const modelsLoading = new Map<string, Promise<HarnessModels>>();

function emptyModels(): HarnessModels {
  return { list: [], default: null };
}

interface ProbeChoice {
  readonly id: string;
  readonly name?: string | undefined;
}

function parse(stdout: string): readonly ProbeChoice[] {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!isRecord(value) || !Array.isArray(value["list"])) return [];
  const choices: ProbeChoice[] = [];
  for (const entry of value["list"]) {
    if (!isRecord(entry)) continue;
    const id = entry["id"];
    if (typeof id !== "string" || id.length === 0) continue;
    const name = entry["name"];
    choices.push({ id, ...(typeof name === "string" && name.length > 0 ? { name } : {}) });
  }
  return choices;
}

function defaultOf(stdout: string, choices: readonly ProbeChoice[]): string | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return choices[0]?.id ?? null;
  }
  const chosen = isRecord(value) ? value["default"] : undefined;
  return typeof chosen === "string" && choices.some((choice) => choice.id === chosen)
    ? chosen
    : (choices[0]?.id ?? null);
}

async function probeModels(command: readonly string[], timeoutMs: number): Promise<HarnessModels> {
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([process.execPath, MODELS_PROBE, "--timeout-ms", String(timeoutMs), ...command], {
      stdin: "ignore",
      env: { ...process.env },
      stdout: "pipe",
      stderr: "ignore",
      ...hiddenWindowOptions(),
    });
  } catch {
    return emptyModels();
  }
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, Math.max(timeoutMs + PROBE_TIMEOUT_MS, PROBE_BACKSTOP_MS));
  try {
    const stream = child.stdout;
    if (!(stream instanceof ReadableStream)) {
      await child.exited;
      return emptyModels();
    }
    const [stdout, exitCode] = await Promise.all([new Response(stream).text(), child.exited]);
    if (exitCode !== 0) return emptyModels();
    const choices = parse(stdout);
    const list = choices.map((choice) => choice.id);
    const fallback = defaultOf(stdout, choices);
    const info: Record<string, HarnessModelInfo> = {};
    for (const choice of choices) {
      if (choice.name !== undefined) info[choice.id] = { id: choice.id, name: choice.name };
    }
    return {
      list,
      default: fallback,
      ...(Object.keys(info).length === 0 ? {} : { info }),
    };
  } catch {
    return emptyModels();
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

/**
 * Refreshes the model choices from the agent's own session config. Concurrent
 * reads share one probe, so a polled list starts no process per poll.
 */
export function refreshAgyModels(
  command: readonly string[],
  at: number = Date.now(),
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<HarnessModels> {
  const key = command.join("\u0000");
  const pending = modelsLoading.get(key);
  if (pending !== undefined) return pending;
  const loading = probeModels(command, timeoutMs)
    .then((value) => {
      modelsCache.set(key, { at, value });
      return value;
    })
    .finally(() => {
      modelsLoading.delete(key);
    });
  modelsLoading.set(key, loading);
  return loading;
}

function fresh(kept: ModelsCache, now: number): boolean {
  const ttl = kept.value.list.length === 0 ? MODELS_EMPTY_RETRY_MS : MODELS_CACHE_MS;
  return now - kept.at < ttl;
}

/** The choices a chat may pick, from the cache; a stale cache refreshes in the background. */
export function agyModels(command: readonly string[], now: number = Date.now()): HarnessModels {
  const key = command.join("\u0000");
  const kept = modelsCache.get(key);
  if (kept !== undefined && fresh(kept, now)) return kept.value;
  void refreshAgyModels(command, now).catch(() => undefined);
  return kept?.value ?? emptyModels();
}
