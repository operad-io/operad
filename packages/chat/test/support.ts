import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MemoryPluginStore,
  PluginRegistry,
  definePlugin,
  type HarnessCapabilities,
  type HarnessModels,
  type JsonValue,
  type PluginStepResult,
  type StepContext,
  type StepEvent,
  type TriggerEvent,
} from "@operad-io/engine";
import { ACCESS_LEVELS, type AccessLevel } from "@operad-io/access-match";
import { chatRef, createChat, MESSAGE_FACT, newMessageId, createChatPlugin, syncQueued, attachInstruction } from "../src/index.ts";

const roots: string[] = [];

/** The time the test store stamps facts with; a test moves it instead of waiting. */
export const clock = { now: (): number => Date.now() };

export async function cleanupRoots(): Promise<void> {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

/** One call the fake harness received. */
export interface Call {
  readonly params: Record<string, unknown>;
  readonly access: JsonValue;
}

/** What a fake harness does with one call. */
export type Script = (ctx: StepContext, call: Call) => Promise<PluginStepResult> | PluginStepResult;

type Models = HarnessModels;
type Levels = { readonly list: readonly string[]; readonly default: string | null; readonly windows?: Readonly<Record<string, number>> | undefined };

/** A harness plugin whose answers the test writes. */
export function fakeHarness(
  name: string,
  script: Script,
  calls: Call[],
  models?: Models,
  efforts?: Levels & { readonly flag?: string },
  capabilities?: HarnessCapabilities,
  modelsReady?: (() => Promise<Models>) | undefined,
) {
  const caps: HarnessCapabilities = {
    accessLevels: [...ACCESS_LEVELS],
    ...(capabilities ?? {}),
  };
  return definePlugin({
    name,
    kind: "harness",
    version: "0.0.0",
    ...(models === undefined ? {} : { models }),
    ...(modelsReady === undefined ? {} : { modelsReady }),
    ...(efforts === undefined ? {} : { efforts }),
    capabilities: caps,
    steps: [
      {
        name: "agent",
        resumable: true,
        results: ["done", "failed", "interrupted", "waiting"],
        run(ctx, params) {
          const call: Call = { params: params as Record<string, unknown>, access: ctx.access as JsonValue };
          calls.push(call);
          return script(ctx, call);
        },
      },
    ],
  });
}

/** The prompt a chat's first session carries before the person's text, with the attach line. */
export function firstPrompt(chat: string, text: string): string {
  return `${attachInstruction(chat)}\n\n${text}`;
}

/** A reply the fake harness gives. */
export function reply(text: string, sessionId = "s-1"): PluginStepResult {
  return { result: "done", data: { finalMessage: text, sessionId } };
}

export interface Rig {
  readonly registry: PluginRegistry;
  readonly store: MemoryPluginStore;
  readonly root: string;
  readonly calls: Call[];
  readonly events: TriggerEvent[];
  /** A chat that uses the fake harness. */
  chat(extra?: {
    readonly access?: Record<string, JsonValue>;
    readonly accessLevel?: AccessLevel;
    readonly accessDefault?: AccessLevel;
    readonly parent?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly effortDefault?: string;
    readonly refresh?: string;
    readonly cwd?: string;
    readonly channels?: readonly string[];
  }): Promise<string>;
  /** A person's message as a fact, without the event. */
  say(chat: string, text: string, attachments?: readonly unknown[]): Promise<string>;
  /** Runs one round of the reply step. */
  round(
    chat: string,
    params?: Record<string, unknown>,
    asker?: Parameters<PluginRegistry["runStep"]>[2]["asker"],
    onEmit?: (event: StepEvent) => void,
  ): Promise<PluginStepResult>;
}

/**
 * The harness the test uses is either `levelOrHarness` (a name) or `harness`;
 * the efforts are `efforts`, or `levelOrHarness` when it is an object.
 */
export async function rig(
  script: Script,
  models?: Models,
  levelOrHarness?: (Levels & { readonly flag?: string }) | string,
  harness = "fake",
  extraPlugins: readonly unknown[] = [],
  capabilities?: HarnessCapabilities,
  modelsReady?: (() => Promise<Models>) | undefined,
): Promise<Rig> {
  const efforts = typeof levelOrHarness === "string" ? undefined : levelOrHarness;
  const name = typeof levelOrHarness === "string" ? levelOrHarness : harness;
  const root = await mkdtemp(join(tmpdir(), "chat-test-"));
  roots.push(root);
  const calls: Call[] = [];
  const events: TriggerEvent[] = [];
  const store = new MemoryPluginStore({ root: join(root, "store"), clock: () => clock.now() });
  /** The round a stop can cancel, with the signal its step waits on. */
  let active: { readonly runId: string; readonly controller: AbortController } | undefined;
  const registry = new PluginRegistry([createChatPlugin(), fakeHarness(name, script, calls, models, efforts, capabilities, modelsReady), ...extraPlugins], {
    home: join(root, "home"),
    cwd: root,
    store,
    onLog: () => undefined,
    onEvent: (event) => {
      events.push(event);
    },
    onCancelRun: (runId) => {
      if (active?.runId !== runId) return false;
      active.controller.abort();
      return true;
    },
    onRunActive: (runId) => active?.runId === runId,
  });
  let runs = 0;
  return {
    registry,
    store,
    root,
    calls,
    events,
    async chat(extra) {
      return createChat(
        store,
        {
          harness: name,
          cwd: extra?.cwd ?? root,
          title: "Test",
          ...(extra?.access === undefined ? {} : { access: extra.access }),
          ...(extra?.accessLevel === undefined ? {} : { accessLevel: extra.accessLevel }),
          ...(extra?.accessDefault === undefined ? {} : { accessDefault: extra.accessDefault }),
          ...(extra?.parent === undefined ? {} : { parent: extra.parent }),
          ...(extra?.model === undefined ? {} : { model: extra.model }),
          ...(extra?.effort === undefined ? {} : { effort: extra.effort }),
          ...(extra?.effortDefault === undefined ? {} : { effortDefault: extra.effortDefault }),
          ...(extra?.refresh === undefined ? {} : { refresh: extra.refresh }),
          ...(extra?.channels === undefined ? {} : { channels: extra.channels }),
        },
        "test",
      );
    },
    async say(chat, text, attachments = []) {
      const id = newMessageId();
      await store.append({
        type: MESSAGE_FACT,
        object: chatRef(chat),
        cause: "test",
        data: {
          id,
          role: "user",
          from: { via: "cli", id: "tester" },
          text,
          attachments,
          source: { kind: "cli", ref: null },
        },
      });
      await syncQueued(store, join(root, "home"), chat, "test");
      return id;
    },
    async round(chat, params = {}, asker, onEmit) {
      const object = await store.get("chat", chat);
      if (object === undefined) throw new Error("no chat");
      runs += 1;
      const runId = `run-${runs}`;
      const controller = new AbortController();
      active = { runId, controller };
      try {
        return await registry.runStep("chat/reply", params, {
          runId,
          object: { type: "chat", id: chat, data: object.data },
          params: null,
          signal: controller.signal,
          ...(asker === undefined ? {} : { asker }),
          ...(onEmit === undefined ? {} : { emit: (_plugin: string, event: StepEvent) => onEmit(event) }),
        });
      } finally {
        if (active?.runId === runId) active = undefined;
      }
    },
  };
}
