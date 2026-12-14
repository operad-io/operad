/**
 * Grok (a Grok Build plan): `grok usage --json` prints the plan's allowance
 * without a model call. The login stays Grok's own; no credential, and no
 * `~/.grok/auth.json`, is read here.
 */

import { isRecord } from "@operad-io/engine";
import { clampPercent, type Snapshot, type Source, type UsageWindow } from "../model.ts";
import { commandExists, runCommand } from "./process.ts";

/** What a row says when the answer is not the shape this plugin knows. */
const SHAPE = "grok gave usage in a shape this plugin does not know";

/** What a row says when `grok usage` printed no JSON allowance at all. */
const NO_LIMITS = "grok usage printed no limits; is grok signed in?";

/** What a row says when the answer holds only part of the plan's usage. */
const PARTIAL = "grok gave only part of the plan's usage";

/** The labels this plugin knows for a period; any other period keeps its own words. */
const PERIODS: readonly (readonly [RegExp, string])[] = [
  [/^five.?hour$/i, "5h"],
  [/^daily$/i, "1d"],
  [/^weekly$/i, "7d"],
  [/^monthly$/i, "30d"],
];

function labelOf(period: string): string {
  for (const [pattern, label] of PERIODS) if (pattern.test(period)) return label;
  return period.trim();
}

/**
 * The snapshot in `grok usage --json`'s answer. Grok reports what is used; this
 * plugin stores what is used too. An answer that read only part of the plan is
 * no reading, so it gives the reason and no numbers. `payAsYouGo` has no place
 * in the model, so it is left out.
 */
export function parseGrokUsage(text: string): Snapshot {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { windows: [], error: NO_LIMITS };
  }
  if (!isRecord(value) || value.status !== "ok") return { windows: [], error: NO_LIMITS };
  // A partly read plan is not a reading: its share is not the whole picture.
  if (value.partialFailure !== null && value.partialFailure !== undefined) return { windows: [], error: PARTIAL };
  const { plan, period, usedPercent, resetsAt } = value;
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) return { windows: [], error: SHAPE };
  if (typeof period !== "string" || period.trim().length === 0) return { windows: [], error: SHAPE };
  const resets = typeof resetsAt === "string" ? Date.parse(resetsAt) : Number.NaN;
  const window: UsageWindow = {
    label: labelOf(period),
    usedPercent: clampPercent(usedPercent),
    ...(Number.isFinite(resets) ? { resetsAt: resets } : {}),
  };
  return {
    ...(typeof plan === "string" && plan.length > 0 ? { plan } : {}),
    windows: [window],
  };
}

export const grok: Source = {
  id: "grok",
  title: "Grok",
  // Grok names its plan, and the plan is part of the row a person reads.
  titleOf: (snapshot) => (snapshot.plan === undefined ? "Grok" : `Grok ${snapshot.plan}`),
  available: (env) => Promise.resolve(commandExists(env.grokCommand)),
  read: async (env): Promise<Snapshot> => {
    const ran = await runCommand([env.grokCommand, "usage", "--json"], env.timeoutMs);
    if (!ran.ok) return { windows: [], error: `grok usage: ${ran.reason}` };
    return parseGrokUsage(ran.stdout);
  },
};
