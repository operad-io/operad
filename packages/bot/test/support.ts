import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChatPlugin } from "@operad-io/chat";
import {
  MemoryPluginStore,
  openPluginStore,
  PluginRegistry,
  definePlugin,
  type PluginRegistryOptions,
  type JsonValue,
  type PluginStepResult,
  type StepContext,
  type TriggerEvent,
} from "@operad-io/engine";
import { createBotPlugin, syncBots } from "../src/index.ts";

const roots: string[] = [];

export async function cleanupRoots(): Promise<void> {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

/** Has `cleanupRoots` remove a directory that another process's rig made. */
export function keepRoot(root: string): void {
  if (root !== "") roots.push(root);
}

export interface Call {
  readonly params: Record<string, unknown>;
  readonly access: JsonValue;
  readonly cwd: string | undefined;
}

function fakeHarness(name: string, calls: Call[]) {
  return definePlugin({
    name,
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
    models:
      name === "radian"
        ? { list: [], default: null }
        : {
            list: [`${name}-a`, `${name}-b`],
            default: `${name}-a`,
            info: {
              [`${name}-a`]: {
                id: `${name}-a`,
                name: `${name} A`,
                provider: "fake",
                window: 100_000,
                capabilities: ["vision", "tools"],
              },
              [`${name}-b`]: {
                id: `${name}-b`,
                name: `${name} B`,
                provider: "fake",
                capabilities: ["reasoning", "web"],
              },
            },
          },
    efforts: name === "radian" ? { list: [], default: null } : { list: [`${name}-low`, `${name}-high`], default: `${name}-low`, flag: "--effort" },
    steps: [
      {
        name: "agent",
        resumable: true,
        results: ["done", "failed", "interrupted", "waiting"],
        run(ctx: StepContext, params): PluginStepResult {
          calls.push({ params: params as Record<string, unknown>, access: ctx.access, cwd: ctx.cwd });
          return { result: "done", data: { finalMessage: "ok", sessionId: "s-1" } };
        },
      },
    ],
  });
}

/** Writes the `bot` section the way a person editing config.json would. */
export function writeBotConfig(home: string, bots: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({ plugins: { bot: { settings: { bots } } } }, null, 2),
  );
}

/** Writes the whole `config.json`, for a test that also enables another plugin. */
export function writePlugins(home: string, plugins: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ plugins }, null, 2));
}

/** A `dev` that ships the real Setup Dev guide and reports one missing item. */
export function standInDev() {
  return definePlugin({
    name: "dev",
    kind: "domain",
    version: "0.0.0",
    guide: join(import.meta.dir, "../../dev/skills/setup/SKILL.md"),
    check: () => ({
      note: "no repositories registered",
      missing: [{ name: "repository", description: "no repository is registered with dev" }],
    }),
  });
}

export async function rig(
  bots: Record<string, unknown> = {},
  harnesses = ["claude", "pi"],
  onEvent?: (event: TriggerEvent) => void,
  extraPlugins: readonly unknown[] = [],
  /** `sqlite` keeps the store on disk; `root` reuses a directory an earlier rig (maybe in another process) made. */
  disk: { readonly sqlite?: boolean; readonly root?: string } = {},
  options: Partial<PluginRegistryOptions> = {},
) {
  const root = disk.root ?? (await mkdtemp(join(tmpdir(), "bot-test-")));
  if (disk.root === undefined) roots.push(root);
  const home = join(root, "home");
  writeBotConfig(home, bots);
  const calls: Call[] = [];
  const store =
    disk.sqlite === true
      ? openPluginStore({ root: join(root, "store") })
      : new MemoryPluginStore({ root: join(root, "store") });
  const registry = new PluginRegistry(
    [createChatPlugin(), createBotPlugin(), standInDev(), ...harnesses.map((name) => fakeHarness(name, calls)), ...extraPlugins],
    {
      home,
      cwd: root,
      store,
      settings: { bot: { bots } },
      onLog: () => undefined,
      ...(onEvent === undefined ? {} : { onEvent }),
      ...options,
    },
  );
  await syncBots(store, home, { bots: bots as Record<string, JsonValue> });
  let runs = 0;
  return {
    root,
    home,
    store,
    registry,
    calls,
    async open(bot: string, args: Record<string, unknown> = {}): Promise<string> {
      const object = await store.get("bot", bot);
      if (object === undefined) throw new Error(`no bot ${bot}`);
      const run = await registry.runAction("bot/chat", args, {
        object: { type: "bot", id: bot, data: object.data },
        actor: { via: "cli", id: "me" },
      });
      const id = /C-\d+/.exec(String(run.value))?.[0];
      if (id === undefined) throw new Error(`no chat id in ${String(run.value)}`);
      return id;
    },
    async say(chat: string, text: string): Promise<void> {
      await store.append({
        type: "chat.message",
        object: { type: "chat", id: chat },
        cause: "test",
        data: {
          id: `m-${++runs}`,
          role: "user",
          from: { via: "cli", id: "me" },
          text,
          attachments: [],
          source: { kind: "cli", ref: null },
        },
      });
    },
    async reply(chat: string): Promise<PluginStepResult> {
      const object = await store.get("chat", chat);
      if (object === undefined) throw new Error("no chat");
      runs += 1;
      return registry.runStep("chat/reply", {}, {
        runId: `run-${runs}`,
        object: { type: "chat", id: chat, data: object.data },
        params: null,
      });
    },
    /** `caller` is the object whose agent runs the command; without it a person does. */
    async command(plugin: string, verb: string, args: readonly string[], input = "", caller?: string): Promise<unknown> {
      const run = await registry.runCommand([plugin, verb, ...args], {
        cwd: root,
        input,
        ...(caller === undefined ? {} : { caller }),
      });
      if (run === undefined) throw new Error(`no command ${plugin} ${verb}`);
      return run.value;
    },
    async act(type: string, id: string, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
      const object = await store.get(type, id);
      if (object === undefined) throw new Error(`no ${type} ${id}`);
      const run = await registry.runAction(name, args, {
        object: { type, id, data: object.data },
        actor: { via: "cli", id: "me" },
      });
      return run.value;
    },
  };
}
