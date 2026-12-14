// The agent of a bot that names none (ADR 0030 D20): claude while it is signed
// in, and the login item follows the agent the bot's new chats would use.

import { afterAll, describe, expect, test } from "bun:test";
import { definePlugin, createViews, type PluginStepResult } from "@operad-io/engine";
import { CHAT_TYPE, chatData } from "@operad-io/chat";
import { cleanupRoots, rig } from "./support.ts";
import { newChatAgent } from "../src/index.ts";

afterAll(cleanupRoots);

const LEVELS = ["plan", "ask", "edits", "full"];

/** pi signed out, with a login step, loaded first; claude after it, as in a home that got it later. */
async function agents(bots: Record<string, unknown>, claude: { signedIn: boolean | undefined; levels?: string[] }) {
  const done = (): PluginStepResult => ({ result: "done" });
  const harness = (name: string, signedIn: () => boolean | undefined, login: boolean, levels: string[]) =>
    definePlugin({
      name,
      kind: "harness",
      version: "0.0.0",
      capabilities: { accessLevels: levels },
      models: { list: [`${name}/model`], default: `${name}/model` },
      efforts: { list: [`${name}-effort`], default: `${name}-effort` },
      signedIn: async () => signedIn(),
      steps: [
        { name: "agent", results: ["done"], run: done },
        ...(login ? [{ name: "login", results: ["done"], run: done }] : []),
      ],
    });
  const r = await rig(bots, [], () => undefined, [
    harness("pi", () => false, true, LEVELS),
    harness("claude", () => claude.signedIn, false, claude.levels ?? LEVELS),
  ]);
  const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
  return {
    ...r,
    items: async () => (await r.registry.standing()).map((item) => item.id),
    agentOf: async (id: string) => chatData((await r.store.get(CHAT_TYPE, id))?.data ?? {}).harness,
    /** The agent an action of the bot offers when a person picks none. */
    offered: async (bot: string, name = "bot:chat") => {
      const action = (await views.get(`bot:${bot}`)).actions.find((item) => item.name === name);
      return action?.args?.properties?.["agent"]?.default;
    },
  };
}

describe("a bot that names no agent", () => {
  test("uses claude once it is signed in, offers it and has no login item; an old chat keeps its agent", async () => {
    const claude = { signedIn: false as boolean | undefined };
    const r = await agents({ default: {} }, claude);
    expect(await r.items()).toEqual(["login:default"]);
    expect(await r.offered("default")).toBe("pi");
    const old = await r.open("default");
    claude.signedIn = true;
    expect(await r.items()).toEqual([]);
    expect(await r.offered("default")).toBe("claude");
    expect(await r.agentOf(await r.open("default"))).toBe("claude");
    expect(await r.agentOf(old)).toBe("pi");
  });

  test.each([false, undefined])("is not taken over by a claude whose sign-in answers %p", async (signedIn) => {
    const r = await agents({ default: {} }, { signedIn });
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
    expect(await r.items()).toEqual(["login:default"]);
  });

  test("keeps pi when it names a pi model", async () => {
    const r = await agents({ default: { model: "pi/model" } }, { signedIn: true });
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
    expect(await r.offered("default")).toBe("pi");
    expect(await r.items()).toEqual(["login:default"]);
  });

  test("uses claude for a model claude lists", async () => {
    const r = await agents({ default: { model: "claude/model" } }, { signedIn: true });
    expect(await r.agentOf(await r.open("default"))).toBe("claude");
    expect(await r.items()).toEqual([]);
  });

  test("a full model id no agent lists stays on a claude that can carry the chat", async () => {
    const choice = await newChatAgent({
      harnesses: ["claude", "pi"],
      level: "edits",
      model: "claude-sonnet-4-5-20250929",
      capabilities: () => ({ accessLevels: LEVELS }),
      models: (name) => ({ list: [`${name}/model`], default: `${name}/model` }),
      efforts: (name) => ({ list: [`${name}-effort`], default: null }),
      signedIn: () => true,
    });
    expect(choice).toBe("claude");
  });

  test("a model given for one chat decides that chat's agent", async () => {
    const r = await agents({ default: {} }, { signedIn: true });
    expect(await r.agentOf(await r.open("default", { model: "pi/model" }))).toBe("pi");
  });

  test("a signed-out claude that is first gives way when the effort is not its own", async () => {
    const choice = await newChatAgent({
      harnesses: ["claude", "pi"],
      level: "edits",
      effort: "pi-effort",
      capabilities: () => ({ accessLevels: LEVELS }),
      efforts: (name) => ({ list: [`${name}-effort`], default: null }),
      signedIn: (name) => name === "pi",
    });
    expect(choice).toBe("pi");
  });

  test("stays off claude for an effort claude does not list", async () => {
    const r = await agents({ default: { effort: "pi-effort" } }, { signedIn: true });
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
  });

  test("stays off a claude that cannot carry the bot's access level", async () => {
    const r = await agents({ default: {} }, { signedIn: true, levels: ["full"] });
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
  });

  test.each([
    { harnesses: ["agy", "claude"], agent: "claude" },
    { harnesses: ["agy", "pi"], agent: "pi" },
    { harnesses: ["agy", "codex"], agent: "codex" },
    { harnesses: ["grok", "claude"], agent: "claude" },
    { harnesses: ["grok", "pi"], agent: "pi" },
    { harnesses: ["grok", "codex"], agent: "codex" },
    { harnesses: ["agy", "grok", "codex"], agent: "codex" },
  ])("never chooses a named-only agent ahead of $agent", async ({ harnesses, agent }) => {
    const choice = await newChatAgent({
      harnesses,
      level: "edits",
      capabilities: () => ({ accessLevels: LEVELS }),
      models: (name) => ({ list: [`${name}/model`], default: `${name}/model` }),
      efforts: (name) => ({ list: [`${name}-effort`], default: null }),
      signedIn: () => true,
    });
    expect(choice).toBe(agent);
  });

  interface NoAgyCase {
    readonly name: string;
    readonly harnesses: readonly string[];
    readonly level: string;
    readonly capabilities: (name: string) => { readonly accessLevels: readonly string[] };
    readonly signedIn: (name: string) => boolean;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
    readonly agent: string;
  }
  const only = (levels: Readonly<Record<string, readonly string[]>>) => (name: string) => ({
    accessLevels: levels[name] ?? [],
  });
  const modelsOf = (name: string) => ({ list: [`${name}/model`], default: `${name}/model` });
  const effortsOf = (name: string) => ({ list: [`${name}-effort`], default: null });
  const noAgyCases: NoAgyCase[] = [
    {
      name: "a signed-out claude at full, with codex and agy loaded",
      harnesses: ["claude", "codex", "agy"],
      level: "full",
      capabilities: only({ claude: LEVELS, agy: LEVELS }),
      signedIn: (name) => name !== "claude",
      agent: "claude",
    },
    {
      name: "a signed-out claude and pi at full, with agy loaded",
      harnesses: ["claude", "pi", "agy"],
      level: "full",
      capabilities: only({ claude: LEVELS, pi: LEVELS, agy: LEVELS }),
      signedIn: (name) => name === "agy",
      agent: "claude",
    },
    {
      name: "a level only agy carries",
      harnesses: ["agy", "codex"],
      level: "full",
      capabilities: only({ agy: LEVELS }),
      signedIn: () => true,
      agent: "codex",
    },
    {
      name: "a model only agy lists",
      harnesses: ["claude", "pi", "agy"],
      level: "edits",
      capabilities: only({ claude: LEVELS, pi: LEVELS, agy: LEVELS }),
      signedIn: () => true,
      model: "agy/model",
      agent: "claude",
    },
    {
      name: "an effort only agy lists",
      harnesses: ["agy", "claude"],
      level: "edits",
      capabilities: only({ claude: LEVELS, agy: LEVELS }),
      signedIn: () => true,
      effort: "agy-effort",
      agent: "claude",
    },
  ];
  test.each(noAgyCases)("does not fall back to agy for $name", async ({ harnesses, level, capabilities, signedIn, model, effort, agent }) => {
    const choice = await newChatAgent({
      harnesses,
      level,
      capabilities,
      models: modelsOf,
      efforts: effortsOf,
      signedIn,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    });
    expect(choice).toBe(agent);
  });

  test("has no default agent when agy is the only one loaded", async () => {
    const choice = await newChatAgent({
      harnesses: ["agy"],
      level: "edits",
      capabilities: () => ({ accessLevels: LEVELS }),
      models: modelsOf,
      efforts: effortsOf,
      signedIn: () => true,
    });
    expect(choice).toBeUndefined();
  });

  test("has no default agent when grok is the only one loaded", async () => {
    const choice = await newChatAgent({
      harnesses: ["grok"],
      level: "edits",
      capabilities: () => ({ accessLevels: LEVELS }),
      models: modelsOf,
      efforts: effortsOf,
      signedIn: () => true,
    });
    expect(choice).toBeUndefined();
  });

  test("does not fall back to grok for a model only grok lists", async () => {
    const choice = await newChatAgent({
      harnesses: ["claude", "pi", "grok"],
      level: "edits",
      capabilities: only({ claude: LEVELS, pi: LEVELS, grok: LEVELS }),
      models: (name) => ({ list: name === "grok" ? ["grok/model"] : [`${name}/model`], default: null }),
      efforts: effortsOf,
      signedIn: () => true,
      model: "grok/model",
    });
    expect(choice).toBe("claude");
  });

  test("a fallback never picks grok, even when it can carry the chat", async () => {
    const choice = await newChatAgent({
      harnesses: ["claude", "grok"],
      level: "edits",
      capabilities: () => ({ accessLevels: LEVELS }),
      models: modelsOf,
      efforts: effortsOf,
      signedIn: () => true,
    });
    expect(choice).toBe("claude");
  });

  test.each([
    { signedIn: true, agent: "claude" },
    { signedIn: false, agent: "pi" },
  ])("the form for a new bot offers $agent when claude's sign-in answers $signedIn", async ({ signedIn, agent }) => {
    const r = await agents({ default: {} }, { signedIn });
    expect(await r.offered("default", "bot:create")).toBe(agent);
  });

  test.each([
    { action: "bot/setup-dev", args: (root: string) => ({ path: root }) },
    { action: "bot/setup", args: () => ({ plugin: "dev" }) },
  ])("$action opens its chat on a signed-in claude", async ({ action, args }) => {
    const r = await agents({ default: {} }, { signedIn: true });
    const object = await r.store.get("bot", "default");
    const run = await r.registry.runAction(action, args(r.root), {
      object: { type: "bot", id: "default", data: object?.data ?? {} },
      actor: { via: "cli", id: "me" },
    });
    const id = /C-\d+/.exec(JSON.stringify(run.value))?.[0] ?? "";
    expect(await r.agentOf(id)).toBe("claude");
  });

  test("a bot that names an agent keeps it, and its login item", async () => {
    const r = await agents({ default: { harness: "pi" } }, { signedIn: true });
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
    expect(await r.items()).toEqual(["login:default"]);
  });
});
