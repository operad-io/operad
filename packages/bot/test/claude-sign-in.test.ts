// A signed-out claude (ADR 0030 D20 and D21): the agent a bot with none set
// takes instead, the sign-in item of a bot that waits for claude, and `done`.

import { afterAll, describe, expect, test } from "bun:test";
import { createViews, definePlugin, type PluginStepResult, type SignInAsk } from "@operad-io/engine";
import { CHAT_TYPE, chatData } from "@operad-io/chat";
import { cleanupRoots, rig } from "./support.ts";

afterAll(cleanupRoots);

const LEVELS = ["plan", "ask", "edits", "full"];

interface Agent {
  readonly name: string;
  /** What the agent answers now. */
  now: boolean | undefined;
  /** What it answered before and still keeps; asked fresh, it answers `now`. */
  kept?: boolean | undefined;
}

/** The agents in the home's order; only `pi` has a login step. */
async function home(bots: Record<string, unknown>, agents: readonly Agent[]) {
  const done = (): PluginStepResult => ({ result: "done" });
  const plugins = agents.map((agent) =>
    definePlugin({
      name: agent.name,
      kind: "harness",
      version: "0.0.0",
      capabilities: { accessLevels: LEVELS },
      models: { list: [`${agent.name}/model`], default: `${agent.name}/model` },
      efforts: { list: ["low", `${agent.name}-effort`], default: "low" },
      signedIn: async (_settings: unknown, ask?: SignInAsk) =>
        ask?.fresh === true || !("kept" in agent) ? agent.now : agent.kept,
      steps: [
        { name: "agent", results: ["done"], run: done },
        ...(agent.name === "pi" ? [{ name: "login", results: ["done"], run: done }] : []),
      ],
    }),
  );
  const r = await rig(bots, [], () => undefined, plugins);
  const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
  return {
    ...r,
    standing: () => r.registry.standing(),
    ids: async () => (await r.registry.standing()).map((item) => item.id),
    agentOf: async (id: string) => chatData((await r.store.get(CHAT_TYPE, id))?.data ?? {}).harness,
    offered: async (bot: string) => (await views.get(`bot:${bot}`)).actions.map((action) => action.name),
    // The way a client runs it: what is already true first, then whether it is offered.
    done: async (bot: string) => (await views.act("bot:done", `bot:${bot}`, { actor: { via: "cli", id: "me" } })).value,
  };
}

const claude = (now: boolean | undefined): Agent => ({ name: "claude", now });
const pi = (now: boolean | undefined): Agent => ({ name: "pi", now });

describe("a bot that names no agent, with claude first and signed out", () => {
  test("uses a signed-in pi, and has no sign-in or login item", async () => {
    const r = await home({ default: {} }, [claude(false), pi(true)]);
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
    expect(await r.ids()).toEqual([]);
  });

  test("takes pi before another signed-in agent that is loaded ahead of it", async () => {
    const r = await home({ default: {} }, [claude(false), { name: "codex", now: true }, pi(true)]);
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
  });

  test("takes another signed-in agent when pi is signed out", async () => {
    const r = await home({ default: {} }, [claude(false), pi(false), { name: "codex", now: true }]);
    expect(await r.agentOf(await r.open("default"))).toBe("codex");
    expect(await r.ids()).toEqual([]);
  });

  test("stays on claude when claude cannot say, and has no item", async () => {
    const r = await home({ default: {} }, [claude(undefined), pi(true)]);
    expect(await r.agentOf(await r.open("default"))).toBe("claude");
    expect(await r.ids()).toEqual([]);
  });

  test.each([{ model: "claude/model" }, { effort: "claude-effort" }])(
    "stays on claude when the other agent cannot take %p",
    async (set) => {
      const r = await home({ default: set }, [claude(false), pi(true)]);
      expect(await r.agentOf(await r.open("default"))).toBe("claude");
      expect(await r.ids()).toEqual(["claude-sign-in:default"]);
    },
  );

  test("has one item for claude, none for pi, when both are signed out", async () => {
    const r = await home({ default: {} }, [claude(false), pi(false)]);
    const first = await r.open("default");
    await r.say(first, "hello");
    const quiet = await r.open("default");
    const items = await r.standing();
    expect(items.map((item) => item.id)).toEqual(["claude-sign-in:default"]);
    expect(items[0]?.prompt).toBe(
      'bot "default": Claude Code is installed but not signed in. Sign in in the Claude Code app, or run `claude auth login` in a terminal, then choose Done.',
    );
    expect(items[0]?.object).toEqual({ type: "bot", id: "default" });
    expect(items[0]?.actions).toEqual([{ plugin: "bot", action: "done" }]);
    expect(items[0]?.covers).toEqual([`chat:${first}`]);
    expect(quiet).not.toBe(first);
    expect(await r.offered("default")).toContain("bot:done");
  });
});

describe("the claude sign-in item", () => {
  test("is there for a bot that names claude, and not for one that names pi", async () => {
    const r = await home({ default: { harness: "pi" }, work: { harness: "claude" } }, [pi(true), claude(false)]);
    expect(await r.ids()).toEqual(["claude-sign-in:work"]);
    expect(await r.offered("work")).toContain("bot:done");
    expect(await r.offered("default")).not.toContain("bot:done");
    await expect(r.done("default")).rejects.toThrow("does not wait for a Claude Code sign-in");
  });

  test("stays while a claude chat waits, after the bot's new chats moved to pi", async () => {
    const agent = claude(true);
    const r = await home({ default: {} }, [agent, pi(true)]);
    const old = await r.open("default");
    await r.say(old, "hello");
    agent.now = false;
    expect(await r.agentOf(await r.open("default"))).toBe("pi");
    const items = await r.standing();
    expect(items.map((item) => item.id)).toEqual(["claude-sign-in:default"]);
    expect(items[0]?.covers).toEqual([`chat:${old}`]);
    expect(await r.offered("default")).toContain("bot:done");
  });

  test("done asks claude again past the kept answer, and the item goes once it is signed in", async () => {
    const agent: Agent = { name: "claude", now: false, kept: false };
    const r = await home({ default: {} }, [agent]);
    expect(await r.done("default")).toBe(
      "Claude Code is still not signed in. Sign in in the Claude Code app, or run `claude auth login` in a terminal, then choose Done.",
    );
    // The kept answer still says signed out; only a fresh one tells.
    agent.now = true;
    expect(await r.done("default")).toBe("Claude Code is signed in");
    delete agent.kept;
    expect(await r.ids()).toEqual([]);
  });

  test("done says so when claude cannot answer", async () => {
    const agent: Agent = { name: "claude", now: undefined, kept: false };
    const r = await home({ default: {} }, [agent]);
    expect(String(await r.done("default"))).toStartWith("Claude Code could not say whether it is signed in.");
  });

  test("done on an item answered elsewhere says claude is signed in", async () => {
    const r = await home({ default: {} }, [claude(true)]);
    expect(await r.done("default")).toBe("Claude Code is signed in");
    expect(await r.ids()).toEqual([]);
  });
});

describe("a pi chat that waits for a pi login", () => {
  test("keeps its login item after the bot's new chats moved to claude", async () => {
    const agent = claude(false);
    const r = await home({ default: {} }, [pi(false), agent]);
    const old = await r.open("default");
    await r.say(old, "hello");
    agent.now = true;
    expect(await r.agentOf(await r.open("default"))).toBe("claude");
    const items = await r.standing();
    expect(items.map((item) => item.id)).toEqual(["login:default"]);
    expect(items[0]?.covers).toEqual([`chat:${old}`]);
    expect(items[0]?.actions).toEqual([{ plugin: "bot", action: "login" }]);
  });

  test("puts the item on the bot that logs in, when the chat's own bot names claude", async () => {
    const r = await home({ default: {}, work: { harness: "claude" } }, [pi(false), claude(true)]);
    const chat = await r.open("work", { agent: "pi" });
    expect(await r.ids()).toEqual([]);
    await r.say(chat, "hello");
    const items = await r.standing();
    expect(items.map((item) => item.id)).toEqual(["login:default"]);
    expect(items[0]?.covers).toEqual([`chat:${chat}`]);
  });
});
