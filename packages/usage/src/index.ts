/**
 * The usage plugin: one object per model subscription set up on this machine,
 * showing how much of each metered window is spent and when it resets.
 *
 * A subscription is read where its own tool publishes the numbers: `agy usage`
 * for Antigravity, `codex app-server` for a ChatGPT plan, and OpenCode's usage
 * address for an OpenCode Go plan (with the key pi already holds). No model is
 * called and no credential is stored.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { definePlugin, isRecord, messageOf, type ActionArgsSchema, type ActionTypeDefinition, type JsonValue, type ObjectStore, type StoredObject } from "@operad-io/engine";
import pkg from "../package.json" with { type: "json" };
import type { Snapshot, Source, SourceEnv, UsageWindow } from "./model.ts";
import { USAGE_HEADER, noteOf, stateOf, usageBlock, usageMarkdown } from "./render.ts";
import { agy } from "./sources/agy.ts";
import { claude } from "./sources/claude.ts";
import { codex } from "./sources/codex.ts";
import { grok } from "./sources/grok.ts";
import { opencodeGo } from "./sources/opencode-go.ts";

export const SUBSCRIPTION_TYPE = "subscription";
export const USAGE_SECTION = "usage";
export const SOURCES: readonly Source[] = [agy, codex, grok, opencodeGo, claude];

/** The name `/usage` is typed by. */
export const USAGE_COMMAND = "usage";

/** What `/usage` says when this machine has no subscription at all. */
export const NO_SUBSCRIPTION = "No model subscription is set up on this machine.";

/** A reading made less than this long ago is shown again instead of read again. */
const FRESH_MS = 60_000;
/** An unchanged reading is stored again once the stored one is this old, so its time stays near. */
const TOUCH_MS = 15 * 60_000;

export const USAGE_SETTINGS: ActionArgsSchema = {
  type: "object",
  properties: {
    refreshMinutes: {
      type: "integer",
      title: "Refresh every (minutes)",
      minimum: 0,
      default: 15,
      editable: true,
      description: "How often the list is brought up to date while operad runs. 0 reads only when a subscription's page is opened.",
    },
    agyCommand: { type: "string", title: "agy command", minLength: 1, default: "agy", editable: true, personOnly: true },
    codexCommand: { type: "string", title: "codex command", minLength: 1, default: "codex", editable: true, personOnly: true },
    grokCommand: { type: "string", title: "grok command", minLength: 1, default: "grok", editable: true, personOnly: true },
    claudeCommand: { type: "string", title: "claude command", minLength: 1, default: "claude", editable: true, personOnly: true },
    piAuthFile: {
      type: "string",
      title: "pi credentials file",
      minLength: 1,
      default: "~/.pi/agent/auth.json",
      editable: true,
      personOnly: true,
      description: "Where pi keeps its provider keys; the OpenCode Go key is read from it for each request and kept nowhere else.",
    },
  },
  additionalProperties: false,
};

function text(settings: Readonly<Record<string, JsonValue>>, name: string, fallback: string): string {
  const value = settings[name];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** The machine as the settings describe it, in the home whose claude plugin holds the SDK. */
export function envOf(settings: Readonly<Record<string, JsonValue>>, home?: string): SourceEnv {
  const authFile = text(settings, "piAuthFile", "~/.pi/agent/auth.json");
  return {
    agyCommand: text(settings, "agyCommand", "agy"),
    codexCommand: text(settings, "codexCommand", "codex"),
    grokCommand: text(settings, "grokCommand", "grok"),
    claudeCommand: text(settings, "claudeCommand", "claude"),
    claudeSdkHome: home,
    piAuthFile: authFile.startsWith("~/") ? join(homedir(), authFile.slice(2)) : authFile,
    opencodeGoUrl: "https://opencode.ai/zen/go/v1/usage",
    fetch,
    timeoutMs: 20_000,
  };
}

function windowsOf(value: unknown): readonly UsageWindow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is UsageWindow => isRecord(item) && typeof item.label === "string" && typeof item.usedPercent === "number",
  );
}

/** The snapshot an object holds, or undefined before its first reading. */
export function snapshotOf(object: StoredObject): Snapshot | undefined {
  const { read, plan, error } = object.data;
  if (read !== true) return undefined;
  return {
    ...(typeof plan === "string" ? { plan } : {}),
    windows: windowsOf(object.data.windows),
    ...(typeof error === "string" ? { error } : {}),
  };
}

function dataOf(source: Source, snapshot: Snapshot | undefined, checkedAt?: number): Record<string, unknown> {
  if (snapshot === undefined) return { title: source.title, read: false };
  return { title: source.titleOf?.(snapshot) ?? source.title, read: true, ...snapshot, checkedAt };
}

/** A reading without the time it was made, to tell whether it says something new. */
function sayingOf(data: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ ...data, checkedAt: undefined });
}

/** When each subscription was last read by this process, and what it said. */
const lastRead = new Map<string, { readonly at: number; readonly snapshot: Snapshot }>();

/**
 * The readings this process started and has not finished. A list and a page
 * opened together share one reading, so they start one claude session, not two.
 */
const inFlight = new Map<string, Promise<Snapshot>>();

/** Forgets what this process read; a test starts from nothing. */
export function forgetReadings(): void {
  lastRead.clear();
  inFlight.clear();
}

/**
 * Reads one subscription unless a reading younger than `maxAgeMs` is known,
 * by this process or in the store. A reading is stored when it says something
 * new, or when the stored one is a quarter of an hour old (or `maxAgeMs` when
 * that is longer), so an unchanged reading adds few versions.
 */
export async function refreshSource(
  store: ObjectStore,
  source: Source,
  env: SourceEnv,
  now: number,
  maxAgeMs: number = FRESH_MS,
): Promise<Snapshot> {
  const known = lastRead.get(source.id);
  if (known !== undefined && now - known.at < FRESH_MS) return known.snapshot;
  const stored = await store.get(SUBSCRIPTION_TYPE, source.id);
  const storedAt = typeof stored?.data.checkedAt === "number" ? stored.data.checkedAt : undefined;
  const storedSnapshot = stored === undefined ? undefined : snapshotOf(stored);
  if (storedSnapshot !== undefined && storedAt !== undefined && now - storedAt < maxAgeMs) return storedSnapshot;
  const running = inFlight.get(source.id);
  if (running !== undefined) return running;
  const started = (async (): Promise<Snapshot> => {
    const snapshot = await source.read(env);
    lastRead.set(source.id, { at: now, snapshot });
    const data = dataOf(source, snapshot, now);
    const stale = storedAt === undefined || now - storedAt >= Math.max(maxAgeMs, TOUCH_MS);
    if (stored === undefined || stale || sayingOf(stored.data) !== sayingOf(data)) {
      await store.put(SUBSCRIPTION_TYPE, source.id, data, "usage/read");
    }
    return snapshot;
  })();
  inFlight.set(source.id, started);
  try {
    return await started;
  } finally {
    inFlight.delete(source.id);
  }
}

/**
 * Makes an object for every subscription this machine has and drops the one of
 * a subscription that is gone. Reads no usage.
 */
export async function syncSubscriptions(
  store: ObjectStore,
  env: SourceEnv,
  sources: readonly Source[] = SOURCES,
): Promise<readonly Source[]> {
  const present: Source[] = [];
  for (const source of sources) {
    const stored = await store.get(SUBSCRIPTION_TYPE, source.id);
    if (await source.available(env)) {
      present.push(source);
      if (stored === undefined) await store.put(SUBSCRIPTION_TYPE, source.id, dataOf(source, undefined), "usage/found");
    } else if (stored !== undefined) {
      await store.remove(SUBSCRIPTION_TYPE, source.id);
      // The next object of this id starts unread, so what this process read
      // before must not stand in for it.
      lastRead.delete(source.id);
    }
  }
  return present;
}

/** Brings every subscription this machine has up to date, unless its reading is younger than `maxAgeMs`. */
export async function refreshAll(
  store: ObjectStore,
  env: SourceEnv,
  now: number,
  sources: readonly Source[] = SOURCES,
  maxAgeMs: number = FRESH_MS,
): Promise<void> {
  const present = await syncSubscriptions(store, env, sources);
  await Promise.all(present.map((source) => refreshSource(store, source, env, now, maxAgeMs)));
}

/** The refresh interval of the settings in milliseconds; 0 when it is off. */
function intervalOf(settings: Readonly<Record<string, JsonValue>>): number {
  const minutes = settings.refreshMinutes;
  return typeof minutes === "number" ? Math.max(0, minutes) * 60_000 : 15 * 60_000;
}

/**
 * What `/usage` says: one block per subscription, in the order the Usage section
 * lists them, each read again when its reading is older than the reuse window.
 * A source that cannot be read shows its reason and fails no other block.
 */
export async function usageReport(
  store: ObjectStore,
  env: SourceEnv,
  now: number,
  sources: readonly Source[] = SOURCES,
): Promise<string> {
  // As opening the list does: find what this machine has before reading it.
  const present = await syncSubscriptions(store, env, sources);
  const readings = new Map<string, Snapshot>();
  await Promise.all(
    present.map(async (source) => {
      const snapshot = await refreshSource(store, source, env, now).catch(
        (error: unknown): Snapshot => ({ windows: [], error: messageOf(error) }),
      );
      readings.set(source.id, snapshot);
    }),
  );
  const page = await store.list(SUBSCRIPTION_TYPE);
  const blocks = page.objects.map((object) => {
    const title = typeof object.data.title === "string" ? object.data.title : object.id;
    return usageBlock(title, readings.get(object.id) ?? snapshotOf(object), now);
  });
  return blocks.length === 0 ? NO_SUBSCRIPTION : `${USAGE_HEADER}\n${blocks.join("\n")}`;
}

/**
 * The `/usage` command, declared on every chat: the clients' input, the TUI,
 * Telegram's menu and MCP all run it through `chat:send` (ADR 0037 D1 to D4).
 * It reads no model and leaves the one transcript line `chat:send` writes.
 */
function usageAction(
  sources: readonly Source[],
  env: (settings: Readonly<Record<string, JsonValue>>, home: string | undefined) => SourceEnv,
  now: () => number,
): ActionTypeDefinition {
  return {
    name: USAGE_COMMAND,
    // The chat plugin's type; this plugin reads its `closed` flag only.
    on: "chat",
    command: "Show how much of each model subscription on this machine is left.",
    when: (state) => state["closed"] !== true,
    why: (object) =>
      object.data["closed"] === true ? `${object.id} is closed; it takes no commands` : undefined,
    async run(ctx) {
      return usageReport(ctx.store, env(ctx.settings, ctx.home), now(), sources);
    },
  };
}

/** Builds the plugin; a test gives its own sources, machine and clock. */
export function createUsagePlugin(
  options: {
    readonly sources?: readonly Source[];
    readonly env?: (settings: Readonly<Record<string, JsonValue>>, home: string | undefined) => SourceEnv;
    readonly now?: () => number;
  } = {},
) {
  const sources = options.sources ?? SOURCES;
  const env = options.env ?? envOf;
  const now = options.now ?? Date.now;
  let lastTick: number | undefined;
  let running: Promise<void> | undefined;

  return definePlugin({
    name: "usage",
    kind: "domain",
    version: pkg.version,
    // `/usage` is an action on a chat, so a home without chat cannot load this
    // plugin; enabling usage turns chat on first.
    requires: { plugins: { chat: "~0.6.0" } },
    settings: USAGE_SETTINGS,
    actions: [usageAction(sources, env, now)],
    objects: [
      {
        name: SUBSCRIPTION_TYPE,
        // A list is at most one interval old even when no `serve` runs: the
        // first read of a command brings the old readings up to date. With the
        // interval off, only a subscription never read is read here.
        prepare: async ({ store, settings, home }) => {
          const every = intervalOf(settings);
          await refreshAll(store, env(settings, home), now(), sources, every > 0 ? every : Number.POSITIVE_INFINITY);
        },
      },
    ],
    // The list stays current while operad runs. The tick only starts the
    // reading: it never waits for a provider.
    onTick: (ctx) => {
      const every = intervalOf(ctx.settings);
      const at = now();
      if (every <= 0 || running !== undefined || (lastTick !== undefined && at - lastTick < every)) return;
      lastTick = at;
      running = refreshAll(ctx.store, env(ctx.settings, ctx.home), at, sources, every)
        .catch((error: unknown) => {
          void ctx.logger
            .write(`usage: refresh failed: ${error instanceof Error ? error.message : String(error)}`)
            .catch(() => undefined);
        })
        .finally(() => {
          running = undefined;
        });
    },
    views: {
      [SUBSCRIPTION_TYPE]: {
        row: (object) => {
          const snapshot = snapshotOf(object);
          const note = noteOf(snapshot);
          return {
            id: object.id,
            title: typeof object.data.title === "string" ? object.data.title : object.id,
            state: stateOf(snapshot),
            ...(note === undefined ? {} : { note }),
          };
        },
        sections: () => [{ id: USAGE_SECTION, title: "Usage" }],
        // Opening the page reads the provider now, so the numbers are current.
        load: async (ctx, object) => {
          const source = sources.find((candidate) => candidate.id === object.id);
          const title = typeof object.data.title === "string" ? object.data.title : object.id;
          if (source === undefined) return { markdown: usageMarkdown(title, snapshotOf(object), now()) };
          const snapshot = await refreshSource(ctx.store, source, env(ctx.settings, ctx.home), now());
          return { markdown: usageMarkdown(title, snapshot, now()) };
        },
      },
    },
  });
}

export default createUsagePlugin();

export * from "./model.ts";
export * from "./render.ts";
export { parseAgyUsage } from "./sources/agy.ts";
export { createClaudeSource, parseClaudeUsage } from "./sources/claude.ts";
export { ClaudeAskError, CLAUDE_SDK_PACKAGE, CLAUDE_SESSION_MARKER, askClaudeUsage, claudeSdkEntry, createClaudeAsk, spawnClaudeInJob, startClaudeSession, stopClaudeSession, type ClaudeAskFailure, type ClaudeQuery, type ClaudeSession, type ClaudeSpawned, type ClaudeSpawnEnvironment, type ClaudeStart, type ClaudeUsageAsk } from "./sources/claude-sdk.ts";
export { parseCodexRateLimits } from "./sources/codex.ts";
export { parseGrokUsage } from "./sources/grok.ts";
export { opencodeGoKey, parseOpencodeGoUsage } from "./sources/opencode-go.ts";
