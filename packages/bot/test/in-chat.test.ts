/**
 * A proposal and a login item show in the chat that caused them (ADR 0030 D4
 * and D14, ADR 0026 D24): the pending item covers the chat, the transcript
 * names it, and answering it anywhere is the same action.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chatViews } from "@operad-io/chat";
import {
  Runner,
  createViews,
  definePlugin,
  listPending,
  openLog,
  type LogBackend,
  type PendingItem,
  type PluginStepResult,
  type StepContext,
  type ViewContext,
} from "@operad-io/engine";
import { ingestReports, reportPath } from "../src/index.ts";
import { cleanupRoots, rig, writeBotConfig } from "./support.ts";

afterAll(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

const SKILL = JSON.stringify({ skill_md: "---\nname: brain\n---\nWrite notes.\n" });

/** What the chat's agent runs through operad's `command` tool. */
async function agentRuns(r: Rig, chat: string, verb: string, args: readonly string[], input = ""): Promise<void> {
  const run = await r.registry.runCommand(["bot", verb, ...args], { cwd: r.root, input, caller: `chat:${chat}` });
  if (run === undefined) throw new Error(`no command bot ${verb}`);
}

/** A chat whose first reply gave its agent the tools of this chat. */
async function chatting(r: Rig): Promise<string> {
  const chat = await r.open("default");
  await r.say(chat, "set it up");
  await r.reply(chat);
  expect(r.calls.at(-1)?.params.operadTools).toEqual({ home: r.home, caller: `chat:${chat}` });
  return chat;
}

interface Shown {
  readonly tail: string | undefined;
  readonly pending: readonly { readonly object: string; readonly title: string; readonly actions: readonly string[] }[];
}

/** What the chat's transcript shows as waiting. */
async function shown(r: Rig, chat: string, delta = false): Promise<Shown> {
  const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
  try {
    const read = await views.section(`chat:${chat}`, "transcript");
    // With `delta`, a second read that only asks for what is new.
    const section = delta ? await views.section(`chat:${chat}`, "transcript", undefined, { after: read.mark ?? "" }) : read;
    return { tail: section.tail, pending: (section.data?.pending ?? []) as unknown as Shown["pending"] };
  } finally {
    views.close();
  }
}

/** What the chat pushes to a client that renders from the event stream. */
async function pushed(r: Rig, chat: string): Promise<Shown | undefined> {
  const object = await r.store.get("chat", chat);
  if (object === undefined) throw new Error("no chat");
  const ctx = {
    plugin: "chat",
    home: r.home,
    cwd: r.root,
    store: r.store,
    settings: {},
    secrets: { names: async () => [], get: async () => undefined, values: async () => [] },
  } as unknown as ViewContext;
  const live = await chatViews.tail?.(ctx, object);
  return live === undefined
    ? undefined
    : { tail: live.tail, pending: (live.data?.pending ?? []) as unknown as Shown["pending"] };
}

/** The pending items a client shows in the chat: those that are on it or cover it. */
async function inChat(r: Rig, chat: string) {
  return (await r.registry.standing()).filter((item) => item.covers?.includes(`chat:${chat}`) === true);
}

/** Runs an action by its name on an object, as any client's answer does. */
async function actOn(r: Rig, action: string, object: string): Promise<void> {
  const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
  try {
    await views.act(action, object, { actor: { via: "ios", id: "me" } });
  } finally {
    views.close();
  }
}

function chatFactCount(r: Rig, chat: string): number {
  return r.store.facts({ type: "chat", id: chat }, { limit: 500 }).facts.length;
}

describe("a proposal from a chat", () => {
  test("shows in that chat with its actions, and in no other chat", async () => {
    const r = await rig();
    const chat = await chatting(r);
    const other = await r.open("default");
    await agentRuns(r, chat, "skill", ["default", "brain"], SKILL);

    const items = await inChat(r, chat);
    expect(items).toHaveLength(1);
    expect(items[0]?.actions.map((action) => action.action)).toEqual(["approve", "reject", "review"]);
    const object = `bot-proposal:${items[0]?.object?.id}`;
    const id = items[0]?.object?.id ?? "";

    const view = await shown(r, chat);
    expect(view.pending).toEqual([
      { object, title: "Skill brain", actions: ["bot:approve", "bot:reject", "bot:review"] },
    ]);
    expect(view.tail).toBe(
      `**Pending:** Skill brain\n\n\`operad bot:approve ${id}\` · \`operad bot:reject ${id}\` · \`operad bot:review ${id}\``,
    );
    // A read that only asks what is new still carries it, and so does the push.
    expect(await shown(r, chat, true)).toEqual(view);
    expect(await pushed(r, chat)).toEqual(view);

    expect(await inChat(r, other)).toEqual([]);
    expect(await shown(r, other)).toEqual({ tail: undefined, pending: [] });
  });

  test("approving it from the chat applies it and removes it from Pending and the chat", async () => {
    const r = await rig();
    const chat = await chatting(r);
    await agentRuns(r, chat, "setting", ["default"], JSON.stringify({ speaker: "Ada" }));
    const [item] = (await shown(r, chat)).pending;
    if (item === undefined) throw new Error("the chat shows nothing");
    const facts = chatFactCount(r, chat);

    await actOn(r, item.actions[0] ?? "", item.object);

    expect((await r.registry.standing()).filter((entry) => entry.object?.type === "bot-proposal")).toEqual([]);
    expect(await shown(r, chat)).toEqual({ tail: undefined, pending: [] });
    expect(await pushed(r, chat)).toBeUndefined();
    // The chat itself changed, so a client that follows it reads it again.
    expect(chatFactCount(r, chat)).toBe(facts + 1);
    const proposal = await r.store.get("bot-proposal", item.object.slice("bot-proposal:".length));
    expect(proposal?.data.state).toBe("applied");
  });

  test("answering it in Pending removes it from the chat", async () => {
    const r = await rig();
    const chat = await chatting(r);
    await agentRuns(r, chat, "schedule", [
      "default",
      "add",
      "news",
      "--words",
      "every morning",
      "--schedule",
      "0 8 * * *",
      "--prompt",
      "Read the news.",
    ]);
    const [item] = await inChat(r, chat);
    if (item?.object === undefined) throw new Error("no item");
    const facts = chatFactCount(r, chat);

    await actOn(r, "bot:reject", `${item.object.type}:${item.object.id}`);

    expect(await inChat(r, chat)).toEqual([]);
    expect(await shown(r, chat)).toEqual({ tail: undefined, pending: [] });
    expect(chatFactCount(r, chat)).toBe(facts + 1);
  });

  test("Setup Dev's result and Set up git here show in the chat too", async () => {
    const r = await rig();
    const chat = await chatting(r);
    const repo = join(r.root, "repo");
    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["-C", repo, "init", "-q"], { stdio: "ignore" });
    await agentRuns(r, chat, "setup-dev", ["default", repo], JSON.stringify({ name: "repo" }));
    const folder = join(r.root, "folder");
    mkdirSync(folder, { recursive: true });
    await agentRuns(r, chat, "setup-git", ["default", folder], JSON.stringify({ gitignore: ".env*\n*.key\nid_rsa*\n*.pem\n" }));

    expect((await shown(r, chat)).pending.map((item) => item.title)).toEqual(["Setup Dev: repo", "Set up git here"]);
    expect(await inChat(r, chat)).toHaveLength(2);
  });

  test("an MCP server the chat's agent proposes shows in the chat", async () => {
    const r = await rig();
    const chat = await chatting(r);
    const tools = join(r.root, "tools.json");
    await Bun.write(tools, JSON.stringify([{ name: "read", description: "Reads." }]));
    await agentRuns(r, chat, "mcp", ["default", "notes", process.execPath, join(import.meta.dir, "fake-mcp.ts"), tools]);

    const [item] = await inChat(r, chat);
    const object = `bot-proposal:${item?.object?.id}`;
    expect((await shown(r, chat)).pending).toEqual([
      { object, title: "MCP server notes", actions: ["bot:approve", "bot:reject", "bot:review"] },
    ]);
  });

  test("one no chat caused shows in no chat", async () => {
    const r = await rig({ default: { mcpServers: { files: { command: "files", tools: [], digest: "old" } } } });
    const chat = await chatting(r);
    // A person's own command, and a change a server's guard saw.
    await r.command("bot", "skill", ["default", "brain"], SKILL);
    mkdirSync(join(reportPath(r.home, "default", "files"), ".."), { recursive: true });
    await Bun.write(
      reportPath(r.home, "default", "files"),
      JSON.stringify({ bot: "default", server: "files", digest: "new", tools: [{ name: "read", description: "Reads." }] }),
    );
    await ingestReports(r.store, r.home);

    const items = await r.registry.standing();
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.covers)).toEqual([undefined, undefined]);
    expect(await shown(r, chat)).toEqual({ tail: undefined, pending: [] });
  });

  test("one a run of a routine proposes shows in no chat", async () => {
    const r = await rig();
    const chat = await chatting(r);
    const stored = await r.store.get("chat", chat);
    await r.store.put("chat", chat, { ...stored?.data, run: true }, "test");
    await agentRuns(r, chat, "skill", ["default", "brain"], SKILL);

    expect((await r.registry.standing()).map((item) => item.covers)).toEqual([undefined]);
    expect((await shown(r, chat)).pending).toEqual([]);
  });
});

/** An agent that can log in; `signedIn` is what it reports now. */
function loginHarness(state: { signedIn: boolean }) {
  return definePlugin({
    name: "login",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
    signedIn: async () => state.signedIn,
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
}

describe("a message to a bot that is not logged in", () => {
  test("puts the login item in that chat, offering the login alone, until the agent is signed in", async () => {
    const state = { signedIn: false };
    const r = await rig({ default: { harness: "login" } }, ["claude"], undefined, [loginHarness(state)]);
    const chat = await r.open("default");
    const quiet = await r.open("default");
    const elsewhere = await r.open("default", { agent: "claude" });
    expect(await inChat(r, chat)).toEqual([]);

    await r.say(chat, "hello");
    await r.say(elsewhere, "hello");
    // Before any reply, and still after the reply failed.
    for (const round of ["sent", "failed"]) {
      if (round === "failed") await r.reply(chat);
      const items = await inChat(r, chat);
      expect(items.map((item) => item.id)).toEqual(["login:default"]);
      expect(items[0]?.object).toEqual({ type: "bot", id: "default" });
      expect(items[0]?.actions).toEqual([{ plugin: "bot", action: "login" }]);
    }
    expect(await inChat(r, quiet)).toEqual([]);
    expect(await inChat(r, elsewhere)).toEqual([]);

    state.signedIn = true;
    expect(await r.registry.standing()).toEqual([]);
  });

  test("a closed chat is not covered", async () => {
    const r = await rig({}, ["claude"], undefined, [loginHarness({ signedIn: false })]);
    writeBotConfig(r.home, { default: { harness: "login" } });
    const chat = await r.open("default", { agent: "login" });
    await r.say(chat, "hello");
    const stored = await r.store.get("chat", chat);
    await r.store.put("chat", chat, { ...stored?.data, closed: true }, "test");
    expect(await inChat(r, chat)).toEqual([]);
    expect((await r.registry.standing()).map((item) => [item.id, item.covers])).toEqual([["login:default", undefined]]);
  });
});

const KEY = "sk-secret-value-0885";

interface Got {
  provider?: string | undefined;
  key?: string | undefined;
}

/** A login that asks for a provider and then for its key, as pi's does. */
function askingHarness(got: Got) {
  return definePlugin({
    name: "login",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
    signedIn: async () => false,
    steps: [
      {
        name: "login",
        results: ["done", "failed"],
        async run(ctx: StepContext): Promise<PluginStepResult> {
          const provider = await ctx.ask({
            prompt: "Choose a provider",
            choices: ["one", "two"],
            graceSecs: 600,
            onTimeout: "reject_once",
          });
          got.provider = provider.choice;
          const key = await ctx.ask({
            prompt: "Give the key",
            questions: [{ id: "value", text: "Key", freeText: true, secret: true }],
            graceSecs: 600,
            onTimeout: "reject_once",
          });
          got.key = key.answers?.[0]?.text;
          return { result: "done", data: { model: "login/a" } };
        },
      },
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
}

/** The pending item that asks `prompt`; waits for the log to say so, not for time. */
function asked(r: Rig, log: LogBackend, prompt: string): Promise<PendingItem> {
  return new Promise((resolve, reject) => {
    let found = false;
    let unsubscribe: () => void = () => undefined;
    const look = async (): Promise<void> => {
      const item = (await listPending(log, r.registry)).find((entry) => entry.prompt === prompt);
      if (found || item === undefined) return;
      found = true;
      unsubscribe();
      resolve(item);
    };
    const check = (): void => void look().catch(reject);
    unsubscribe = log.subscribe?.(check) ?? (() => undefined);
    check();
  });
}

/** A running `bot:login` of the default bot, with the ways a client sees and answers it. */
async function loggingIn(r: Rig) {
  const found = r.registry.flow("bot:login");
  if (found === undefined) throw new Error("the login flow is not loaded");
  const log = openLog({ path: join(r.root, "log", "log.sqlite") });
  const views = createViews({ registry: r.registry, store: r.store, log, onLog: () => undefined });
  const info = await log.startRun("bot:login", "bot:default");
  const ended = new Runner({
    log,
    flow: found.flow,
    runId: info.runId,
    registry: r.registry,
    params: null,
    object: { type: "bot", id: "default" },
  }).run();
  return {
    log,
    runId: info.runId,
    ended,
    asked: (prompt: string) => asked(r, log, prompt),
    answer: (item: PendingItem, given: { readonly choice?: string; readonly key?: string }) =>
      views.answer({
        runId: item.runId,
        waitId: item.waitId ?? "",
        choice: given.choice,
        ...(given.key === undefined ? {} : { answers: [{ id: "value", text: given.key }] }),
        actor: { via: "ios", id: "me" },
      }),
    async close(): Promise<void> {
      views.close();
      await log.close();
    },
  };
}

describe("the questions a login asks", () => {
  test("cover the chats that wait for it, and an answer continues the login without showing the key", async () => {
    const got: Got = {};
    const r = await rig({ default: { harness: "login" } }, ["claude"], undefined, [askingHarness(got)]);
    const chat = await r.open("default");
    await r.open("default");
    const elsewhere = await r.open("default", { agent: "claude" });
    await r.say(chat, "hello");
    await r.say(elsewhere, "hello");
    await r.reply(chat);
    const login = await loggingIn(r);
    try {
      const provider = await login.asked("Choose a provider");
      expect(provider.object).toBe("bot:default");
      expect(provider.covers).toEqual([`chat:${chat}`]);
      // A login already waits, so its questions offer no second one; the bot's page still does.
      expect(provider.actions).not.toContainEqual({ plugin: "bot", action: "login" });
      expect(provider.actions).toContainEqual({ plugin: "bot", action: "chat" });
      const page = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
      expect((await page.get("bot:default")).actions.map((action) => action.name)).toContain("bot:login");
      page.close();

      // A chat that starts to wait while the login runs gets the next question.
      const late = await r.open("default");
      await r.say(late, "me too");
      await login.answer(provider, { choice: "two" });

      const key = await login.asked("Give the key");
      expect([...(key.covers ?? [])].sort()).toEqual([`chat:${chat}`, `chat:${late}`].sort());
      expect(key.actions).not.toContainEqual({ plugin: "bot", action: "login" });
      const seen: unknown[] = [key];
      await login.answer(key, { key: KEY });
      expect(await login.ended).toBe("ended");
      expect(got).toEqual({ provider: "two", key: KEY });

      const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
      for (const id of [chat, late]) {
        seen.push(await views.section(`chat:${id}`, "transcript"), await pushed(r, id));
        seen.push(r.store.facts({ type: "chat", id }, { limit: 500 }).facts);
      }
      views.close();
      seen.push(await listPending(login.log, r.registry));
      seen.push(r.store.facts({ type: "bot", id: "default" }, { limit: 500 }).facts);
      for await (const fact of login.log.read(login.runId)) seen.push(fact);
      expect(JSON.stringify(seen)).not.toContain(KEY);
    } finally {
      await login.close();
    }
  });

  test("cover no chat when none waits, as a login from Pending", async () => {
    const got: Got = {};
    const r = await rig({ default: { harness: "login" } }, ["claude"], undefined, [askingHarness(got)]);
    await r.open("default");
    const login = await loggingIn(r);
    try {
      const provider = await login.asked("Choose a provider");
      expect(provider).not.toHaveProperty("covers");
      await login.answer(provider, { choice: "one" });
      const key = await login.asked("Give the key");
      expect(key).not.toHaveProperty("covers");
      await login.answer(key, { key: KEY });
      expect(await login.ended).toBe("ended");
      expect(got.provider).toBe("one");
    } finally {
      await login.close();
    }
  });

  test("are the only ones of the bot's runs that cover its waiting chats", async () => {
    const r = await rig({ default: { harness: "login" } }, ["claude"], undefined, [askingHarness({})]);
    const chat = await r.open("default");
    await r.say(chat, "hello");
    const object = { type: "bot", id: "default" };
    expect(await r.registry.waitCovers({ flow: "bot:login", object })).toEqual([`chat:${chat}`]);
    expect(await r.registry.waitCovers({ flow: "bot:tidy", object })).toEqual([]);
    expect(await r.registry.waitCovers({ flow: "bot:login", object: { type: "bot", id: "other" } })).toEqual([]);
  });
});
