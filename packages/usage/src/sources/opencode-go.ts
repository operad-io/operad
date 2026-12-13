/**
 * OpenCode Go: `GET /zen/go/v1/usage` with the plan's API key answers three
 * windows (`rolling`, `weekly`, `monthly`), each with the share spent and when
 * it resets. The key is the one pi keeps for its `opencode-go` provider; it is
 * read for the request and is never stored, logged or put in an error.
 */

import { readFile } from "node:fs/promises";
import { isRecord } from "@operad-io/engine";
import { clampPercent, type Snapshot, type Source, type UsageWindow } from "../model.ts";

const WINDOWS: readonly (readonly [string, string])[] = [
  ["rolling", "5h"],
  ["weekly", "7d"],
  ["monthly", "30d"],
];

/** The OpenCode Go key in pi's credentials file, or undefined when there is none. */
export async function opencodeGoKey(piAuthFile: string): Promise<string | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(piAuthFile, "utf8"));
  } catch {
    return undefined;
  }
  const entry = isRecord(parsed) ? parsed["opencode-go"] : undefined;
  const key = isRecord(entry) ? entry.key : undefined;
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

/** The snapshot in a usage response body. */
export function parseOpencodeGoUsage(body: unknown): Snapshot {
  const usage = isRecord(body) && isRecord(body.usage) ? body.usage : undefined;
  if (usage === undefined) return { windows: [], error: "OpenCode Go answered in a shape this plugin does not know" };
  const windows: UsageWindow[] = [];
  for (const [name, label] of WINDOWS) {
    const window = usage[name];
    if (!isRecord(window) || typeof window.percent !== "number") continue;
    const resetsAt = typeof window.resetsAt === "string" ? Date.parse(window.resetsAt) : Number.NaN;
    windows.push({
      label,
      usedPercent: clampPercent(window.percent),
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
      ...(window.status === "rate-limited" ? { limited: true } : {}),
    });
  }
  return { windows, ...(windows.length === 0 ? { error: "OpenCode Go answered no usage windows" } : {}) };
}

export const opencodeGo: Source = {
  id: "opencode-go",
  title: "OpenCode Go",
  available: async (env) => (await opencodeGoKey(env.piAuthFile)) !== undefined,
  read: async (env): Promise<Snapshot> => {
    const key = await opencodeGoKey(env.piAuthFile);
    if (key === undefined) return { windows: [], error: "pi holds no OpenCode Go key" };
    let response: Response;
    try {
      response = await env.fetch(env.opencodeGoUrl, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(env.timeoutMs),
      });
    } catch {
      // The cause may quote the request; say only that it failed.
      return { windows: [], error: "OpenCode Go could not be reached" };
    }
    if (response.status === 401) return { windows: [], error: "OpenCode Go refused the key pi holds" };
    if (response.status === 403) return { windows: [], error: "this OpenCode key has no Go plan" };
    if (!response.ok) return { windows: [], error: `OpenCode Go answered ${response.status}` };
    try {
      return parseOpencodeGoUsage(await response.json());
    } catch {
      return { windows: [], error: "OpenCode Go answered something that is not JSON" };
    }
  },
};
