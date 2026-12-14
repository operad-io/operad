/**
 * Claude (a Claude Code subscription): a Claude Agent SDK session answers the
 * plan's metered windows through the experimental `get_usage` control request,
 * without a prompt, and is closed again. The login stays Claude Code's own; no
 * credential, Keychain entry or `~/.claude` file is read here.
 *
 * The call is experimental, so `createClaudeSource` takes the ask as a value: a
 * change in the SDK's shape is one `unknown` row with a reason, never a failed
 * tick. `claude` is that source with the real ask.
 */

import { isRecord } from "@operad-io/engine";
import { clampPercent, type Snapshot, type Source, type UsageWindow } from "../model.ts";
import { ClaudeAskError, askClaudeUsage, type ClaudeUsageAsk } from "./claude-sdk.ts";
import { commandExists } from "./process.ts";

/** The window keys this plugin reads, in the order the row shows them. */
const NAMED_WINDOWS: readonly (readonly [key: string, label: string, group: string | undefined])[] = [
  ["five_hour", "5h", undefined],
  ["seven_day", "7d", undefined],
  ["seven_day_opus", "7d", "Opus"],
  ["seven_day_sonnet", "7d", "Sonnet"],
  ["seven_day_oauth_apps", "7d", "OAuth apps"],
];

/** What a row says when the answer is not the shape this plugin knows. */
const SHAPE = "claude gave usage in a shape this plugin does not know";

/** The label of a per-model window, which Claude always reports weekly. */
const MODEL_WINDOW = "7d";

/** What tells one window from another: its group's name and its label. */
function placeOf(label: string, group: string | undefined): string {
  return `${(group ?? "").toLowerCase()}\u0000${label.toLowerCase()}`;
}

function windowOf(value: unknown, label: string, group: string | undefined): UsageWindow | undefined {
  if (!isRecord(value)) return undefined;
  const utilization = value.utilization;
  if (typeof utilization !== "number" || !Number.isFinite(utilization)) return undefined;
  const resetsAt = typeof value.resets_at === "string" ? Date.parse(value.resets_at) : Number.NaN;
  return {
    label,
    ...(group === undefined ? {} : { group }),
    usedPercent: clampPercent(utilization),
    ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
  };
}

/** The snapshot in a `get_usage` answer; any other shape is a reading with a reason. */
export function parseClaudeUsage(answer: unknown): Snapshot {
  if (!isRecord(answer)) return { windows: [], error: SHAPE };
  const plan =
    typeof answer.subscription_type === "string" && answer.subscription_type.length > 0
      ? answer.subscription_type
      : undefined;
  const planPart = plan === undefined ? {} : { plan };
  if (typeof answer.rate_limits_available !== "boolean") return { windows: [], error: SHAPE, ...planPart };
  if (!answer.rate_limits_available) {
    return { windows: [], error: "plan limits do not apply to this Claude Code login", ...planPart };
  }
  const limits = answer.rate_limits;
  if (!isRecord(limits)) return { windows: [], error: "claude gave no rate limits", ...planPart };
  const windows: UsageWindow[] = [];
  for (const [key, label, group] of NAMED_WINDOWS) {
    const window = windowOf(limits[key], label, group);
    if (window !== undefined) windows.push(window);
  }
  // A model's own window may be reported both under its named key and under
  // `model_scoped`; the group's name and the label are what tell them apart.
  const taken = new Set(windows.map((window) => placeOf(window.label, window.group)));
  if (Array.isArray(limits.model_scoped)) {
    for (const item of limits.model_scoped) {
      // A window without the model's own name cannot be told from another.
      const group = isRecord(item) && typeof item.display_name === "string" ? item.display_name : undefined;
      if (group === undefined) continue;
      const place = placeOf(MODEL_WINDOW, group);
      if (taken.has(place)) continue;
      const window = windowOf(item, MODEL_WINDOW, group);
      if (window === undefined) continue;
      taken.add(place);
      windows.push(window);
    }
  }
  return windows.length === 0
    ? { windows: [], error: "claude gave no rate limit windows", ...planPart }
    : { windows, ...planPart };
}

/** Why an ask failed, in one line a person reads. */
function reasonOf(error: unknown): string {
  const kind = error instanceof ClaudeAskError ? error.kind : "answer";
  if (kind === "start") return "claude could not be started";
  if (kind === "sdk") return "claude's usage reader is not installed";
  if (kind === "timeout") return "claude did not answer in time";
  return "claude's usage answer could not be read";
}

/** The Claude source, with the one SDK call it makes given as a value. */
export function createClaudeSource(ask: ClaudeUsageAsk): Source {
  return {
    id: "claude",
    title: "Claude",
    // The plan is part of the row a person reads, as with no other source.
    titleOf: (snapshot) => (snapshot.plan === undefined ? "Claude" : `Claude ${snapshot.plan}`),
    available: (env) => Promise.resolve(commandExists(env.claudeCommand)),
    read: async (env) => {
      try {
        return parseClaudeUsage(await ask(env.claudeCommand, env.timeoutMs, env.claudeSdkHome));
      } catch (error) {
        return { windows: [], error: reasonOf(error) };
      }
    },
  };
}

export const claude: Source = createClaudeSource(askClaudeUsage);
