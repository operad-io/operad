/**
 * A bot without a model login (ADR 0030 D14): one standing item, a `login`
 * action, the `bot:login` flow, and the model the agent returns written to the
 * bot's own `model` setting.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Runner,
  definePlugin,
  createViews,
  openLog,
  type PluginStepResult,
  type RunLookup,
} from "@operad-io/engine";
import { loginBotFor } from "../src/login.ts";
import { cleanupRoots, rig, writeBotConfig } from "./support.ts";

afterAll(cleanupRoots);

function loginHarness(options: { readonly signedIn: boolean } = { signedIn: false }) {
  return definePlugin({
    name: "login",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["ask", "full"] },
    models: { list: ["login/a"], default: "login/a" },
    efforts: { list: [], default: null },
    signedIn: async () => options.signedIn,
    steps: [
      {
        name: "login",
        results: ["done", "failed"],
        run: (): PluginStepResult => ({
          result: "done",
          data: { provider: "login", model: "login/a" },
        }),
      },
    ],
  });
}

function botConfig(home: string): Record<string, unknown> {
  const parsed = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as {
    plugins: { bot: { settings: { bots: Record<string, unknown> } } };
  };
  return parsed.plugins.bot.settings.bots;
}

describe("a bot without a model login", () => {
  test("is one standing item for the bot, and its login action starts the login", async () => {
    const events: unknown[] = [];
    const r = await rig(
      { default: { harness: "login" } },
      ["claude", "pi"],
      (event) => events.push(event),
      [loginHarness()],
    );
    const items = await r.registry.standing();
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe("login:default");
    expect(items[0]?.prompt).toBe('bot "default" is not logged in to a model');
    expect(items[0]?.object).toEqual({ type: "bot", id: "default" });
    expect(items[0]?.actions).toEqual([{ plugin: "bot", action: "login" }]);
    // Only the item is limited: the bot itself keeps its other actions.
    const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
    const offered = (await views.get("bot:default")).actions.map((action) => action.name);
    expect(offered).toContain("bot:login");
    expect(offered).toContain("bot:chat");

    const said = await r.act("bot", "default", "login");
    expect(String(said)).toContain("logging in");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: "bot",
      type: "login",
      object: "bot:default",
    });
  });

  test("the flow calls the agent's login step and writes the model into the bot's settings", async () => {
    const r = await rig(
      { default: {} },
      ["claude", "pi"],
      undefined,
      [loginHarness()],
    );
    const found = r.registry.flow("bot:login");
    if (found === undefined) throw new Error("the login flow is not loaded");
    const log = openLog({ path: join(r.root, "log", "log.sqlite") });
    try {
      const info = await log.startRun("bot:login", "bot:default");
      const run = new Runner({
        log,
        flow: found.flow,
        runId: info.runId,
        registry: r.registry,
        params: null,
        object: { type: "bot", id: "default" },
      }).run();
      expect(await run).toBe("ended");
      const bot = botConfig(r.home)["default"] as Record<string, unknown>;
      expect(bot["model"]).toBe("login/a");
      expect(bot["harness"]).toBe("login");
    } finally {
      await log.close();
    }
  });

  test("a failed login leaves the item, and the bot's last run says why", async () => {
    const timedOut = definePlugin({
      name: "login",
      kind: "harness",
      version: "0.0.0",
      capabilities: { accessLevels: ["ask", "full"] },
      signedIn: async () => false,
      steps: [
        {
          name: "login",
          results: ["done", "failed"],
          run: (): PluginStepResult => ({ result: "failed", data: { message: "the login timed out" } }),
        },
      ],
    });
    const r = await rig({ default: { harness: "login" } }, ["claude", "pi"], undefined, [timedOut]);
    const found = r.registry.flow("bot:login");
    if (found === undefined) throw new Error("the login flow is not loaded");
    const log = openLog({ path: join(r.root, "log", "log.sqlite") });
    const views = createViews({ registry: r.registry, store: r.store, log, onLog: () => undefined });
    try {
      const info = await log.startRun("bot:login", "bot:default");
      const run = new Runner({
        log,
        flow: found.flow,
        runId: info.runId,
        registry: r.registry,
        params: null,
        object: { type: "bot", id: "default" },
      }).run();
      expect(await run).toBe("ended");
      expect((await views.get("bot:default")).lastRun).toMatchObject({
        outcome: "failed",
        reason: "the login timed out",
      });
      expect((await r.registry.standing()).map((item) => item.id)).toEqual(["login:default"]);
    } finally {
      views.close();
      await log.close();
    }
  });

  test("an agent with no login step is not offered one, and the step says why", async () => {
    const r = await rig({ default: { harness: "claude" } });
    const items = await r.registry.standing();
    expect(items).toEqual([]);

    const object = await r.store.get("bot", "default");
    if (object === undefined) throw new Error("no default bot");
    const result = await r.registry.runStep("bot/login", {}, {
      runId: "run-1",
      object: { type: "bot", id: "default", data: object.data },
      cwd: r.root,
      signal: new AbortController().signal,
    });
    expect(result.result).toBe("failed");
    expect(JSON.stringify(result.data)).toContain("no agent of this bot has a login here");
  });

  test("a login run that is still live hides the standing item", async () => {
    const r = await rig(
      { default: { harness: "login" } },
      ["claude", "pi"],
      undefined,
      [loginHarness()],
    );
    const lookup = {
      active: async () => [{ runId: "run-1", flow: "bot:login", object: "bot:default" }],
      state: async () => undefined,
      lastStep: async () => null,
    } as unknown as RunLookup;
    expect((await r.registry.standing(lookup)).map((item) => item.id)).toEqual([]);
    expect((await r.registry.standing()).map((item) => item.id)).toEqual(["login:default"]);
  });

  test("a signed-in agent has no item", async () => {
    const r = await rig(
      { default: { harness: "login" } },
      ["claude", "pi"],
      undefined,
      [loginHarness({ signedIn: true })],
    );
    expect(await r.registry.standing()).toEqual([]);
  });

  test("a bot that names no agent has the item when its new chats use the agent that can log in", async () => {
    const r = await rig({ default: {} }, [], undefined, [loginHarness()]);
    const items = await r.registry.standing();
    expect(items.map((item) => item.id)).toEqual(["login:default"]);
  });
});

describe("the bot a chat that is not signed in logs in to", () => {
  /** An agent that can log in and whose reply fails for want of a sign-in. */
  const signedOut = definePlugin({
    name: "login",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
    steps: [
      { name: "login", results: ["done"], run: (): PluginStepResult => ({ result: "done" }) },
      {
        name: "agent",
        resumable: true,
        results: ["done", "failed"],
        run: (): PluginStepResult => ({
          result: "failed",
          data: { reason: "model_error", message: "no key", signInCommand: "login auth" },
        }),
      },
    ],
  });

  /** A rig whose settings get `bots` after the bot objects were made, so no object has them. */
  async function later(bots: Record<string, unknown>) {
    const r = await rig({}, ["claude", "pi"], undefined, [signedOut]);
    writeBotConfig(r.home, bots);
    return r;
  }

  async function target(r: Awaited<ReturnType<typeof rig>>, params: Record<string, unknown>) {
    return r.registry.runStep("bot/login-target", params, { runId: "run-target", object: undefined });
  }

  test("is the chat's own, then default, then the first by name, as the settings name them", async () => {
    const named = { harness: "login" };
    const r = await later({ zed: named, amy: named, default: named });
    expect((await target(r, { agent: "login", bot: "zed" })).data).toEqual({ bot: "zed" });
    expect((await target(r, { agent: "login" })).data).toEqual({ bot: "default" });

    writeBotConfig(r.home, { zed: named, amy: named, default: { harness: "claude" } });
    expect((await target(r, { agent: "login", bot: "gone" })).data).toEqual({ bot: "amy" });
  });

  test("takes a bot that names no agent, and none for an agent with no login", async () => {
    const r = await later({ default: { harness: "claude" }, zed: {} });
    expect((await target(r, { agent: "login" })).data).toEqual({ bot: "zed" });
    expect((await target(r, { agent: "claude" })).data).toEqual({});
  });

  test("fails with the reason when the settings cannot be read", async () => {
    const r = await later({});
    writeFileSync(join(r.home, "config.json"), "{");
    const outcome = await target(r, { agent: "login" });
    expect(outcome.result).toBe("failed");
    expect(String(outcome.data?.message)).toContain("cannot read the bot settings");
  });

  test("is named in the chat's failure for a bot no list has read yet", async () => {
    const r = await rig({ default: { harness: "claude" } }, ["claude", "pi"], undefined, [signedOut]);
    const chat = await r.open("default", { agent: "login" });
    writeBotConfig(r.home, { default: { harness: "claude" }, zed: { harness: "login" } });
    await r.say(chat, "hello");
    const outcome = await r.reply(chat);

    expect(outcome.data?.message).toBe(
      'The reply failed: bot "default" is not signed in to a model. Log in with `operad bot:login zed`.',
    );
  });
});

describe("loginBotFor", () => {
  const able = (name: string) => name === "claude" || name === "pi";

  test("default comes first, then the others by name; a named agent is the one that logs in", () => {
    const bots = { zed: { harness: "pi" }, amy: { harness: "pi" }, default: { harness: "pi" } };
    expect(loginBotFor("pi", bots, ["claude", "pi"], able)).toBe("default");
    expect(loginBotFor("pi", { zed: bots.zed, amy: bots.amy }, ["claude", "pi"], able)).toBe("amy");
    expect(loginBotFor("claude", bots, ["claude", "pi"], able)).toBeUndefined();
  });

  test("a bot naming no agent uses the one agent that can log in, and none when there are several", () => {
    expect(loginBotFor("pi", { default: {} }, ["pi", "codex"], able)).toBe("default");
    expect(loginBotFor("pi", { default: {} }, ["claude", "pi"], able)).toBeUndefined();
  });
});
