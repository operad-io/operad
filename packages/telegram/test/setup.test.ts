/**
 * Setup Telegram (ADR 0033 D9) with the real kernel, runner, chat and bot
 * plugins and a fake Bot API: the token goes from a hidden question to the
 * plugin's secret, the running source takes it up, and an account that wrote to
 * the bot is allowed through a proposal in the chat.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotPlugin } from "@operad-io/bot";
import { CHAT_TYPE, allMessages } from "@operad-io/chat";
import { Runner, Secret, type SetupGuide } from "@operad-io/engine";
import {
  BotApiError,
  CONNECT_EVENT,
  CONNECT_TYPE,
  SENDER_TYPE,
  TELEGRAM_SETUP_GUIDE,
  TOKEN_ATTEMPTS,
  createBotApi,
  createTelegramPlugin,
  readOffset,
  sendConnectRequests,
  writeOffset,
  type BotApi,
  type GetUpdatesRequest,
  type TelegramUpdate,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const TOKEN = "123456:made-up-token-0887";

interface Waiter {
  readonly found: () => boolean;
  readonly resolve: () => void;
}

/** Telegram as one token sees it: a long poll that ends when an update arrives. */
class Telegram extends FakeApi {
  private readonly queue: TelegramUpdate[] = [];
  private readonly wake: (() => void)[] = [];
  private readonly waiters: Waiter[] = [];
  /** The offsets asked for, oldest first. */
  readonly offsets: number[] = [];
  /** The polls that were aborted. */
  aborted = 0;

  deliver(...updates: TelegramUpdate[]): void {
    this.queue.push(...updates);
    for (const wake of this.wake.splice(0)) wake();
  }

  override async getUpdates(request: GetUpdatesRequest): Promise<readonly TelegramUpdate[]> {
    this.offsets.push(request.offset);
    this.announce();
    for (;;) {
      const fresh = this.queue.filter((item) => item.update_id >= request.offset);
      if (fresh.length > 0) return fresh;
      if (request.signal?.aborted === true) {
        this.aborted += 1;
        return [];
      }
      await new Promise<void>((resolve) => {
        this.wake.push(resolve);
        request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }

  private announce(): void {
    for (const waiter of [...this.waiters]) {
      if (!waiter.found()) continue;
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  }

  /** Resolves once a poll asks for this offset or a later one: everything before it was handled. */
  async polled(offset: number): Promise<void> {
    const found = (): boolean => this.offsets.some((asked) => asked >= offset);
    if (found()) return;
    await new Promise<void>((resolve) => this.waiters.push({ found, resolve }));
  }
}

/** The source's looks, run one at a time by the test. */
function manualWatch() {
  let release: (() => void) | undefined;
  let arrived: (() => void) | undefined;
  const waiting = (): Promise<void> =>
    release !== undefined
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          arrived = resolve;
        });
  return {
    watch: (signal: AbortSignal): Promise<void> =>
      new Promise<void>((resolve) => {
        release = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
        arrived?.();
      }),
    /** One more look, over when the source waits again. */
    async look(): Promise<void> {
      await waiting();
      const go = release;
      release = undefined;
      go?.();
      await waiting();
    },
  };
}

async function setup(options: { users?: readonly number[]; apiFor?: (token: Secret<string>) => BotApi } = {}) {
  const root = await mkdtemp(join(tmpdir(), "telegram-setup-"));
  roots.push(root);
  const apis = new Map<string, Telegram>();
  const telegramOf = (token: string): Telegram => {
    const found = apis.get(token) ?? new Telegram();
    apis.set(token, found);
    return found;
  };
  const looks = manualWatch();
  const plugin = createTelegramPlugin({
    apiFor: options.apiFor ?? ((token) => telegramOf(token.reveal())),
    watch: looks.watch,
    wait: (_ms, signal) =>
      new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
  });
  const w: TelegramWorld = await createTelegramWorld({ root, users: options.users ?? [], plugins: [plugin] });
  await w.ctx.secrets.delete("token");
  const start = plugin.start;
  if (start === undefined) throw new Error("the plugin does not start");
  const opened = await w.views.act("bot:chat", "bot:default", { args: {}, actor: { via: "ios", id: "me" } });
  const chat = opened.opens?.slice(`${CHAT_TYPE}:`.length);
  if (chat === undefined) throw new Error("no chat was opened");
  const command = async (plugin: string, verb: string, ...args: string[]): Promise<string> => {
    const run = await w.registry.runCommand([plugin, verb, ...args], { cwd: root, caller: `chat:${chat}` });
    return String(run?.value);
  };
  const runners: Promise<unknown>[] = [];
  /** Runs the connect run the kernel recorded, and waits for its question. */
  const asked = async (): Promise<{ runId: string; waitId: string }> => {
    const run = (await w.log.runs()).find((item) => item.flow === "telegram:connect");
    if (run?.object === undefined) throw new Error("no connect run");
    const found = w.registry.flow(run.flow);
    if (found === undefined) throw new Error("no flow");
    const [type = "", id = ""] = run.object.split(":");
    const question = nextQuestion(w, run.runId);
    runners.push(
      new Runner({
        log: w.log,
        flow: found.flow,
        runId: run.runId,
        registry: w.registry,
        lockRoot: join(root, "locks"),
        object: { type, id },
      }).run(),
    );
    return { runId: run.runId, waitId: await question };
  };
  const answer = (runId: string, waitId: string, text: string): Promise<void> =>
    w.views.answer({ runId, waitId, choice: undefined, answers: [{ id: "token", text }], actor: { via: "ios", id: "me" } });
  const guide = async (): Promise<SetupGuide> => {
    const found = await w.registry.setupReader().get("telegram");
    if (found === undefined) throw new Error("no guide");
    return found;
  };
  return { root, w, chat, looks, telegramOf, start, command, asked, answer, runners, guide };
}

/** The wait id of the next question the run opens that is not answered yet. */
function nextQuestion(w: TelegramWorld, runId: string, after: readonly string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false;
    let unsubscribe: () => void = () => undefined;
    const look = async (): Promise<void> => {
      for await (const fact of w.log.read(runId)) {
        if (done || fact.kind !== "ask_opened") continue;
        const payload = fact.payload as { readonly waitId: string };
        if (after.includes(payload.waitId)) continue;
        done = true;
        unsubscribe();
        resolve(payload.waitId);
      }
    };
    const subscribe = w.log.subscribe?.bind(w.log);
    if (subscribe === undefined) {
      reject(new Error("the log cannot be watched"));
      return;
    }
    unsubscribe = subscribe(() => void look().catch(reject));
    void look().catch(reject);
  });
}

/** Every file under a folder whose bytes hold the text. */
function filesHolding(folder: string, text: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).includes(text));
}

describe("Setup Telegram", () => {
  test("every command the guide has the agent call is declared open to agents", () => {
    const open = (commands: readonly object[] | undefined): string[] =>
      (commands ?? []).flatMap((command) =>
        "agentMayRun" in command && command.agentMayRun === true && "name" in command ? [String(command.name)] : [],
      );
    expect(open(createTelegramPlugin().commands)).toEqual(["connect", "senders"]);
    expect(open(createBotPlugin().commands)).toContain("telegram-user");
  });

  test("a request made while the one before is being sent is sent too", async () => {
    const s = await setup();
    await s.command("telegram", "connect");
    const keys: string[] = [];
    const ctx = {
      store: s.w.store,
      emit: async (event: { readonly key: string }) => {
        keys.push(event.key);
        if (keys.length === 1) await s.command("telegram", "connect");
      },
    };
    await sendConnectRequests(ctx);
    await sendConnectRequests(ctx);
    await sendConnectRequests(ctx);
    expect(new Set(keys).size).toBe(2);
    expect(keys).toHaveLength(2);
    await s.w.close();
  });

  test("the plugin has a guide, and its check names the token and the users", async () => {
    const s = await setup();
    const guide = await s.guide();
    expect(guide.missing.map((item) => item.name)).toEqual(["token", "users"]);
    expect(guide.text).toContain("verb `connect`");
    expect(guide.text).toContain("verb `senders`");
    expect(guide.text).toContain("verb `telegram-user`");
    expect(readFileSync(TELEGRAM_SETUP_GUIDE, "utf8")).toStartWith("---\nname: setup-telegram\n");
    await s.w.close();
  });

  test("from the hidden field to an allowed account, with no restart and the token nowhere but the secret", async () => {
    const s = await setup();
    const handle = await s.start(s.w.ctx);

    expect(await s.command("telegram", "connect")).toContain("hidden field");
    await s.looks.look();
    const { runId, waitId } = await s.asked();

    // The question shows in the chat that asked, as a hidden field.
    const item = (await s.w.views.pending()).find((pending) => pending.waitId === waitId);
    expect(item?.covers).toEqual([`chat:${s.chat}`]);
    expect(item?.questions).toMatchObject([{ id: "token", secret: true, freeText: true }]);

    await s.answer(runId, waitId, TOKEN);
    await s.runners[0];
    expect((await s.w.ctx.secrets.get("token"))?.reveal()).toBe(TOKEN);
    expect((await s.guide()).missing.map((entry) => entry.name)).toEqual(["users"]);

    // The running source takes the new token at its next look.
    const api = s.telegramOf(TOKEN);
    expect(api.offsets).toEqual([]);
    await s.looks.look();
    await api.polled(0);
    const first = update(500, 77, 77, "hello bot");
    if (first.message === undefined) throw new Error("no message");
    api.deliver({
      ...first,
      message: { ...first.message, from: { id: 77, first_name: "Ada\n‮Lovelace", username: "ada" } },
    });
    await api.polled(501);
    const senders = await s.command("telegram", "senders");
    expect(senders).toContain("@test_bot");
    expect(senders).toContain('id 77: "Ada Lovelace" (@ada)');
    // An unlisted sender starts nothing.
    expect(allMessages(s.w.store, s.chat)).toEqual([]);

    await expect(s.command("bot", "telegram-user", "default", "78")).rejects.toThrow("has written");
    await s.command("bot", "telegram-user", "default", "77");
    const proposal = (await s.w.views.pending()).find((pending) => pending.object?.startsWith("bot-proposal:"));
    expect(proposal?.covers).toEqual([`chat:${s.chat}`]);
    const id = proposal?.object?.slice("bot-proposal:".length) ?? "";
    const review = await s.w.views.act("bot:review", `bot-proposal:${id}`, { actor: { via: "ios", id: "me" } });
    expect(JSON.stringify(review)).toContain("Ada Lovelace");
    await s.w.views.act("bot:approve", `bot-proposal:${id}`, { actor: { via: "ios", id: "me" }, yes: true });
    const config = JSON.parse(readFileSync(join(s.w.home, "config.json"), "utf8")) as {
      plugins: { telegram: { settings: { users: number[] } } };
    };
    expect(config.plugins.telegram.settings.users).toEqual([77]);

    await handle.stop();
    // The chat's view, the facts, the logs and every file but the secret's.
    const view = await s.w.views.get(`chat:${s.chat}`);
    expect(JSON.stringify([view, await s.w.views.pending(), s.w.store.facts(), s.w.logs])).not.toContain(TOKEN);
    for await (const fact of s.w.log.read(runId)) expect(JSON.stringify(fact)).not.toContain(TOKEN);
    expect(filesHolding(s.root, TOKEN)).toEqual([join(s.w.home, "secrets", "telegram.json")]);
    await s.w.close();
  }, 30_000);

  test("a token Telegram refuses is asked again and is not stored", async () => {
    const refusing = new FakeApi();
    refusing.getMe = async () => {
      throw new BotApiError("Telegram refused the token: Unauthorized", { retryable: false });
    };
    const s = await setup({ apiFor: () => refusing });
    const handle = await s.start(s.w.ctx);
    await s.command("telegram", "connect");
    await s.looks.look();
    const { runId, waitId } = await s.asked();
    const seen = [waitId];
    const texts = ["not a token", TOKEN, TOKEN];
    expect(texts).toHaveLength(TOKEN_ATTEMPTS);
    for (const [index, text] of texts.entries()) {
      const next = index + 1 < texts.length ? nextQuestion(s.w, runId, seen) : undefined;
      await s.answer(runId, seen[index] ?? "", text);
      if (next === undefined) continue;
      seen.push(await next);
      const item = (await s.w.views.pending()).find((pending) => pending.waitId === seen.at(-1));
      expect(item?.prompt).toContain(index === 0 ? "not a bot token" : "refused the token");
    }
    await s.runners[0];
    expect(await s.w.ctx.secrets.get("token")).toBeUndefined();
    await handle.stop();
    await s.w.close();
  }, 30_000);

  test("a new token stops the old bot's reading and starts the new one from its beginning", async () => {
    const s = await setup({ users: [] });
    await s.w.ctx.secrets.set("token", "1:first");
    const handle = await s.start(s.w.ctx);
    const old = s.telegramOf("1:first");
    old.deliver(update(900, 5, 5, "hi"));
    await old.polled(901);
    // An account that wrote to the first bot is not an account of the second.
    expect((await s.w.store.list(SENDER_TYPE)).objects).toHaveLength(1);
    await s.w.ctx.secrets.set("token", "2:second");
    await s.looks.look();
    expect(old.aborted).toBe(1);
    expect((await s.w.store.list(SENDER_TYPE)).objects).toEqual([]);
    const next = s.telegramOf("2:second");
    await next.polled(0);
    expect(next.offsets[0]).toBe(0);
    await handle.stop();
    expect(next.aborted).toBe(1);
    await s.w.close();
  });

  test("a connect request that cannot be sent does not stop a new token", async () => {
    const s = await setup();
    await s.w.store.put(CONNECT_TYPE, "home", { request: "r1" }, "test");
    const ctx = {
      ...s.w.ctx,
      emit: async (event: { readonly type: string }) => {
        if (event.type === CONNECT_EVENT) throw new Error("offline");
        return s.w.ctx.emit(event as never);
      },
    };
    await s.w.ctx.secrets.set("token", "1:first");
    const handle = await s.start(ctx);
    const api = s.telegramOf("1:first");
    await api.polled(0);
    expect(api.offsets.length).toBeGreaterThan(0);
    await handle.stop();
    await s.w.close();
  });

  test("an offset written before the bot was recorded stays with the token that finds it", async () => {
    const s = await setup({ users: [42] });
    writeOffset(s.w.home, 300, 1);
    await s.w.ctx.secrets.set("token", "1:first");
    const handle = await s.start(s.w.ctx);
    await s.telegramOf("1:first").polled(300);
    expect(readOffset(s.w.home, "1")).toBe(300);
    expect(readOffset(s.w.home, "2")).toBe(0);
    await handle.stop();
    await s.w.close();
  });

  test("no sender is kept once an account is allowed", async () => {
    const s = await setup({ users: [42] });
    await s.w.ctx.secrets.set("token", "1:first");
    const handle = await s.start(s.w.ctx);
    const api = s.telegramOf("1:first");
    api.deliver(update(10, 77, 77, "hello"));
    await api.polled(11);
    expect((await s.w.store.list(SENDER_TYPE)).objects).toEqual([]);
    await handle.stop();
    await s.w.close();
  });

  test("getMe names the bot, and its refusal hides the token", async () => {
    const answers = [
      new Response(JSON.stringify({ ok: true, result: { id: 1, username: "my_bot" } })),
      new Response(JSON.stringify({ ok: false, description: `Unauthorized ${TOKEN}` }), { status: 401 }),
    ];
    const api = createBotApi({
      token: new Secret(TOKEN),
      fetch: async () => answers.shift() ?? new Response("{}"),
    });
    expect(await api.getMe()).toEqual({ username: "my_bot" });
    const error = await api.getMe().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ retryable: false });
    expect(String(error)).not.toContain(TOKEN);
  });
});
