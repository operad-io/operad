import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHAT_TYPE, allMessages, chatData } from "@operad-io/chat";
import {
  SQLITE_FILE_NAME,
  Secret,
  openLog,
  prepareSettings,
  type InputRecord,
} from "@operad-io/engine";
import { SqlitePluginStore } from "@operad-io/engine";
import {
  BotApiError,
  RECEIVED_REACTION,
  TELEGRAM_SETTINGS,
  TOKEN_SECRET,
  TelegramSource,
  createBotApi,
  createTelegramPlugin,
  readOffset,
  telegramChannel,
  type TelegramUpdate,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function world(options: { users?: readonly number[]; token?: string; clock?: () => number } = {}): Promise<TelegramWorld> {
  const root = await mkdtemp(join(tmpdir(), "telegram-test-"));
  roots.push(root);
  return createTelegramWorld({ root, ...options });
}

function source(w: TelegramWorld, api: FakeApi): TelegramSource {
  return new TelegramSource(w.ctx, { api, clock: () => 1_700_000_000_000 });
}

async function inputs(w: TelegramWorld): Promise<readonly InputRecord[]> {
  const found: InputRecord[] = [];
  for await (const input of w.log.readInputs()) found.push(input);
  return found;
}

function updateInputs(found: readonly InputRecord[], key: string): InputRecord[] {
  return found.filter((input) => input.source === "telegram" && input.sourceKey === key);
}

describe("the telegram source", () => {
  test("a private message from a listed user becomes one user message on a bound chat", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello from telegram")];
    await source(w, api).poll();

    const chats = await w.store.list(CHAT_TYPE);
    expect(chats.objects).toHaveLength(1);
    const chat = chats.objects[0];
    if (chat === undefined) throw new Error("no chat was opened");
    expect(chatData(chat.data).channels).toEqual([telegramChannel(555)]);

    const messages = allMessages(w.store, chat.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: "user",
      from: { via: "telegram", id: "42" },
      text: "hello from telegram",
      source: { kind: "telegram", ref: "100" },
    });

    // The update is one recorded event; the message event starts the reply.
    expect(updateInputs(await inputs(w), "100")).toHaveLength(1);
    const runs = await w.log.runs();
    expect(runs.map((run) => run.flow)).toEqual(["chat:reply"]);
    expect(runs[0]?.object).toBe(`chat:${chat.id}`);
    expect(readOffset(w.home)).toBe(101);
    await w.close();
  });

  test("a chat opens on the bot even when another type holds an object of the same id", async () => {
    const w = await world({ users: [42] });
    // The bot plugin's nightly tidy stores one object per bot under the bot's id.
    await w.store.put("bot-tidy", "default", {}, "test");
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    await source(w, api).poll();

    const chats = await w.store.list(CHAT_TYPE);
    expect(chats.objects).toHaveLength(1);
    expect(readOffset(w.home)).toBe(101);
    await w.close();
  });

  test("a later message sends on the typed chat id even when another type holds the same id", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    const telegram = source(w, api);
    await telegram.poll();
    const chat = (await w.store.list(CHAT_TYPE)).objects[0];
    if (chat === undefined) throw new Error("no chat was opened");
    // Another type may hold an object under the chat's bare id.
    await w.store.put("bot-tidy", chat.id, {}, "test");

    api.updates = [update(101, 42, 555, "again")];
    await telegram.poll();
    expect(allMessages(w.store, chat.id).map((message) => message.text)).toEqual(["hello", "again"]);
    expect(readOffset(w.home)).toBe(102);
    await w.close();
  });

  test("an accepted message gets the eyes reaction on its Telegram message", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    await source(w, api).poll();

    expect(api.reactions).toHaveLength(1);
    expect(api.reactions[0]).toMatchObject({ chatId: 555, messageId: 100, reaction: RECEIVED_REACTION });
    expect(RECEIVED_REACTION).toBe("👀");
    await w.close();
  });

  test("a refused reaction is logged once and changes nothing else", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.beforeReaction = () => {
      throw new BotApiError("Bad Request: message can't be reacted to", { retryable: false });
    };
    api.updates = [update(100, 42, 555, "hello")];
    await source(w, api).poll();

    expect(api.reactionAttempts).toBe(1);
    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(1);
    const chat = chats[0];
    if (chat === undefined) throw new Error("no chat was opened");
    expect(allMessages(w.store, chat.id)).toHaveLength(1);
    expect(await w.log.runs()).toHaveLength(1);
    expect(updateInputs(await inputs(w), "100")).toHaveLength(1);
    expect(readOffset(w.home)).toBe(101);
    const log = readFileSync(join(w.storeRoot, "logs", "telegram", "source.log"), "utf8");
    expect(log.match(/could not react to message 100/g)).toHaveLength(1);
    await w.close();
  });

  test("a resent update writes no second message and starts no second reply", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    const telegram = source(w, api);
    await telegram.poll();
    await telegram.poll();

    const chats = await w.store.list(CHAT_TYPE);
    const chat = chats.objects[0];
    if (chat === undefined) throw new Error("no chat was opened");
    expect(allMessages(w.store, chat.id)).toHaveLength(1);
    expect(await w.log.runs()).toHaveLength(1);
    expect(updateInputs(await inputs(w), "100")).toHaveLength(1);
    await w.close();
  });

  test("an unlisted sender and a group message are recorded and start nothing", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      update(100, 7, 555, "a stranger writes"),
      update(101, 42, 900, "a group writes", "group"),
    ];
    await source(w, api).poll();

    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(await w.log.runs()).toHaveLength(0);
    const found = await inputs(w);
    expect(updateInputs(found, "100")).toHaveLength(1);
    expect(updateInputs(found, "101")).toHaveLength(1);
    await w.close();
  });

  test("each listed user has a chat of their own", async () => {
    const w = await world({ users: [42, 43] });
    const api = new FakeApi();
    api.updates = [
      update(100, 42, 555, "from 42"),
      update(101, 43, 666, "from 43"),
    ];
    await source(w, api).poll();

    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(2);
    const channels = chats.map((chat) => chatData(chat.data).channels[0]).sort();
    expect(channels).toEqual([telegramChannel(555), telegramChannel(666)]);
    for (const chat of chats) {
      const messages = allMessages(w.store, chat.id);
      expect(messages).toHaveLength(1);
    }
    await w.close();
  });

  test("a closed chat is replaced by a new one on the next message", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "first")];
    const telegram = source(w, api);
    await telegram.poll();

    const first = (await w.store.list(CHAT_TYPE)).objects[0];
    if (first === undefined) throw new Error("no chat was opened");
    await w.views.act("chat:close", first.id, {
      yes: true,
      actor: { via: "telegram", id: "42" },
    });

    api.updates = [update(101, 42, 555, "second")];
    await telegram.poll();

    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(2);
    expect(chatData(first.data).closed).toBe(false);
    const closed = await w.store.get(CHAT_TYPE, first.id);
    expect(closed === undefined ? undefined : chatData(closed.data).closed).toBe(true);
    const replacement = chats.find((chat) => chat.id !== first.id);
    if (replacement === undefined) throw new Error("no replacement chat");
    expect(chatData(replacement.data).closed).toBe(false);
    expect(chatData(replacement.data).channels).toEqual([telegramChannel(555)]);
    expect(allMessages(w.store, replacement.id).map((message) => message.source.ref)).toEqual(["101"]);
    await w.close();
  });

  test("a message already held by a closed chat is not written again", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "first")];
    const telegram = source(w, api);
    await telegram.poll();

    const first = (await w.store.list(CHAT_TYPE)).objects[0];
    if (first === undefined) throw new Error("no chat was opened");
    await w.views.act("chat:close", first.id, {
      yes: true,
      actor: { via: "telegram", id: "42" },
    });
    await telegram.poll();

    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(1);
    expect(allMessages(w.store, first.id)).toHaveLength(1);
    await w.close();
  });

  test("a resent update is found on an earlier chat of the same user", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "first")];
    const telegram = source(w, api);
    await telegram.poll();

    const first = (await w.store.list(CHAT_TYPE)).objects[0];
    if (first === undefined) throw new Error("no chat was opened");
    await w.views.act("chat:close", first.id, {
      yes: true,
      actor: { via: "telegram", id: "42" },
    });
    api.updates = [update(101, 42, 555, "second")];
    await telegram.poll();
    const replacement = (await w.store.list(CHAT_TYPE)).objects.find((chat) => chat.id !== first.id);
    if (replacement === undefined) throw new Error("no replacement chat");

    api.updates = [update(100, 42, 555, "first"), update(101, 42, 555, "second")];
    await telegram.poll();

    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(2);
    expect(allMessages(w.store, first.id).map((message) => message.source.ref)).toEqual(["100"]);
    expect(allMessages(w.store, replacement.id).map((message) => message.source.ref)).toEqual(["101"]);
    await w.close();
  });

  test("dedupe reads an old closed chat only while it is recently changed", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "first")];
    const telegram = source(w, api);
    await telegram.poll();
    const first = (await w.store.list(CHAT_TYPE)).objects[0];
    if (first === undefined) throw new Error("no chat was opened");
    await w.views.act("chat:close", first.id, {
      yes: true,
      actor: { via: "telegram", id: "42" },
    });
    api.updates = [update(101, 42, 555, "second")];
    await telegram.poll();

    // A new source has no recent chats yet; the old closed chat is not read.
    const reads: string[] = [];
    const original = w.store.facts.bind(w.store);
    w.store.facts = ((object: Parameters<typeof original>[0], options?: Parameters<typeof original>[1]) => {
      if (object?.type === CHAT_TYPE) reads.push(object.id);
      return original(object, options);
    }) as typeof w.store.facts;
    api.updates = [update(100, 42, 555, "first")];
    await source(w, api).poll();
    w.store.facts = original as typeof w.store.facts;
    expect(reads).not.toContain(first.id);
    await w.close();
  });

  test("an update that cannot be handled does not stop the later ones, and is retried", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "first")];
    await source(w, api).poll();

    const missing = prepareSettings(
      TELEGRAM_SETTINGS,
      { users: [42, 43], bot: "missing" },
      "telegram",
    );
    api.updates = [
      update(101, 43, 666, "first from 43"),
      update(102, 42, 555, "second"),
    ];
    await new TelegramSource(
      { ...w.ctx, settings: missing },
      { api, clock: () => 1_700_000_000_000 },
    ).poll();

    // The bad update is logged; the chat of user 42 still takes its message.
    expect(readFileSync(w.ctx.logger.path, "utf8")).toContain("update 101");
    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(1);
    const chat = chats[0];
    if (chat === undefined) throw new Error("no chat was opened");
    expect(allMessages(w.store, chat.id).map((message) => message.source.ref)).toEqual([
      "100",
      "102",
    ]);
    // Only the update before the failure is confirmed, so the failed one is read again.
    expect(readOffset(w.home)).toBe(101);

    // Once the bot is usable, the same update is handled and nothing is duplicated.
    const fixed = prepareSettings(
      TELEGRAM_SETTINGS,
      { users: [42, 43], bot: "default" },
      "telegram",
    );
    api.updates = [
      update(101, 43, 666, "first from 43"),
      update(102, 42, 555, "second"),
    ];
    await new TelegramSource(
      { ...w.ctx, settings: fixed },
      { api, clock: () => 1_700_000_000_000 },
    ).poll();

    const after = (await w.store.list(CHAT_TYPE)).objects;
    expect(after).toHaveLength(2);
    const other = after.find((item) => chatData(item.data).channels.includes(telegramChannel(666)));
    if (other === undefined) throw new Error("no chat was opened for the second user");
    expect(allMessages(w.store, other.id).map((message) => message.source.ref)).toEqual(["101"]);
    expect(allMessages(w.store, chat.id)).toHaveLength(2);
    expect(readOffset(w.home)).toBe(103);
    await w.close();
  });

  test("the token reaches no fact, log line or error", async () => {
    const token = "super-secret-token-0406";
    const w = await world({ users: [42], token });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    await source(w, api).poll();

    expect(JSON.stringify(w.store.facts())).not.toContain(token);
    expect(w.logs.join("\n")).not.toContain(token);
    expect(readFileSync(join(w.home, "telegram", "state.json"), "utf8")).not.toContain(token);

    const failing = createBotApi({
      token: new Secret(token),
      fetch: async () => {
        throw new Error(`cannot reach https://api.telegram.org/bot${token}/getUpdates`);
      },
    });
    const error = await failing.getUpdates({ offset: 0, timeoutSecs: 1 }).catch((caught: unknown) => caught);
    expect(String(error)).not.toContain(token);
    expect(String(error)).toContain("[redacted]");
    await w.close();
  });

  test("without a token the plugin starts quietly and says once how to set it", async () => {
    const w = await world({ users: [42] });
    await w.ctx.secrets.delete(TOKEN_SECRET);
    const api = new FakeApi();
    let polls = 0;
    api.getUpdates = async () => {
      polls += 1;
      return [];
    };
    const plugin = createTelegramPlugin({ api });
    const start = plugin.start;
    if (start === undefined) throw new Error("the plugin does not start");
    const handle = await start(w.ctx);
    await handle.stop();
    expect(polls).toBe(0);
    const lines = readFileSync(w.ctx.logger.path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("not set up");
    expect(lines[0]).toContain("operad secret set telegram token");
    expect(lines[0]).not.toContain("restart");
    expect(w.logs).toEqual([]);
    await w.close();
  });

  test("the check reports the token and the users as missing, and nothing once both are set", async () => {
    const w = await world({ users: [] });
    const check = createTelegramPlugin().check;
    if (check === undefined) throw new Error("the plugin has no check");
    expect(await check(w.ctx)).toMatchObject({ missing: [{ name: "users" }] });
    await w.ctx.secrets.delete(TOKEN_SECRET);
    const both = await check(w.ctx);
    expect(both).toMatchObject({ missing: [{ name: "token" }, { name: "users" }] });
    // The descriptions reach a bot and a client's page, which name no command.
    if (typeof both !== "object") throw new Error("the check returned no list");
    expect(both.missing.map((item) => item.description).join(" ")).not.toContain("operad ");
    await w.ctx.secrets.set(TOKEN_SECRET, "1:token");
    expect(await check({ ...w.ctx, settings: { users: [42] } })).toEqual({ note: "the token is set", missing: [] });
    await w.close();
  });

  test("a poll that returned is followed at once, and only a failed poll waits", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    const updates = [update(100, 42, 555, "first"), update(101, 42, 555, "second")];
    let calls = 0;
    api.getUpdates = async () => {
      calls += 1;
      const next = updates.shift();
      if (next === undefined) throw new Error("Telegram is unreachable");
      return [next];
    };
    const waits: number[] = [];
    let stop = (): void => {};
    let waited: (() => void) | undefined;
    const reachedWait = new Promise<void>((resolve) => {
      waited = resolve;
    });
    const telegram = new TelegramSource(w.ctx, {
      api,
      wait: async (ms) => {
        waits.push(ms);
        waited?.();
        stop();
      },
    });
    const handle = telegram.start();
    stop = () => handle.stop();
    await reachedWait;
    await handle.stop();

    // Both updates came from successful polls, so the third call is the one
    // that failed and the only one that waited.
    expect(calls).toBe(3);
    expect(waits).toEqual([1_000]);
    const chats = (await w.store.list(CHAT_TYPE)).objects;
    const chat = chats[0];
    if (chat === undefined) throw new Error("no chat was opened");
    expect(allMessages(w.store, chat.id).map((message) => message.source.ref)).toEqual(["100", "101"]);
    await w.close();
  });

  test("start polls and stop ends the loop", async () => {
    const w = await world({ users: [42] });
    let polls = 0;
    let announce: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const api = {
      async getMe(): Promise<{ readonly username: string }> {
        return { username: "test_bot" };
      },
      async getUpdates(): Promise<readonly []> {
        polls += 1;
        announce?.();
        return [];
      },
      async getFile(): Promise<{ readonly filePath: string }> {
        return { filePath: "files/one" };
      },
      async downloadFile(): Promise<Uint8Array> {
        return new Uint8Array();
      },
      async sendMessage(): Promise<number> {
        return 1;
      },
      async sendPhoto(): Promise<number> {
        return 1;
      },
      async sendDocument(): Promise<number> {
        return 1;
      },
      async setMessageReaction(): Promise<void> {},
      async editMessage(): Promise<void> {},
      async deleteMessage(): Promise<void> {},
      async answerCallback(): Promise<void> {},
      async sendChatAction(): Promise<void> {},
      async setMyCommands(): Promise<void> {},
    };
    const telegram = new TelegramSource(w.ctx, {
      api,
      wait: (_ms, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    });
    const handle = telegram.start();
    await first;
    expect(polls).toBe(1);
    await handle.stop();
    await w.close();
  });
});

describe("the Bot API reaction", () => {
  test("sets one emoji reaction on the named message", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });
    await api.setMessageReaction({ chatId: 555, messageId: 77, reaction: "👀" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.endsWith("/setMessageReaction")).toBe(true);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      chat_id: 555,
      message_id: 77,
      reaction: [{ type: "emoji", emoji: "👀" }],
    });
  });
});

describe("the Bot API reads and sends topic ids", () => {
  test("keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const updates = [
      {
        update_id: 1,
        message: {
          message_id: 10,
          date: 1,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          text: "hello",
          message_thread_id: 7,
          is_topic_message: true,
          forum_topic_created: { name: "Ideas" },
        },
      },
      {
        update_id: 2,
        message: {
          message_id: 11,
          date: 1,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          message_thread_id: 8,
          is_topic_message: true,
          forum_topic_edited: { name: "Work" },
        },
      },
      {
        update_id: 3,
        message: {
          message_id: 12,
          date: 1,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          message_thread_id: 9,
          forum_topic_closed: {},
        },
      },
      {
        update_id: 4,
        message: {
          message_id: 13,
          date: 1,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          message_thread_id: 10,
          forum_topic_reopened: {},
        },
      },
      {
        update_id: 5,
        callback_query: {
          id: "cb",
          from: { id: 42 },
          message: { message_id: 14, chat: { id: 555, type: "private" }, message_thread_id: 7 },
          data: "o:0",
        },
      },
    ];
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        if (url.includes("/getUpdates")) {
          return new Response(JSON.stringify({ ok: true, result: updates }), { status: 200 });
        }
        if (url.includes("/sendChatAction")) {
          return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 20 } }), { status: 200 });
      },
    });

    const read = await api.getUpdates({ offset: 0, timeoutSecs: 0 });
    expect(read[0]?.message).toMatchObject({
      message_thread_id: 7,
      is_topic_message: true,
      forum_topic_created: { name: "Ideas" },
    });
    expect(read[1]?.message).toMatchObject({ message_thread_id: 8, forum_topic_edited: { name: "Work" } });
    expect(read[2]?.message).toMatchObject({ message_thread_id: 9, forum_topic_closed: {} });
    expect(read[3]?.message).toMatchObject({ message_thread_id: 10, forum_topic_reopened: {} });
    expect(read[4]?.callback_query?.message?.message_thread_id).toBe(7);

    await api.sendMessage({ chatId: 555, text: "text", messageThreadId: 7 });
    const message = calls.find((call) => call.url.endsWith("/sendMessage"));
    expect(JSON.parse(String(message?.init?.body))).toMatchObject({ chat_id: 555, message_thread_id: 7 });

    await api.sendChatAction({ chatId: 555, action: "typing", messageThreadId: 7 });
    const action = calls.find((call) => call.url.endsWith("/sendChatAction"));
    expect(JSON.parse(String(action?.init?.body))).toMatchObject({ chat_id: 555, action: "typing", message_thread_id: 7 });

    await api.sendPhoto({
      chatId: 555,
      name: "a.png",
      bytes: new Uint8Array([1]),
      type: "image/png",
      messageThreadId: 7,
    });
    const photoCall = calls.find((call) => call.url.endsWith("/sendPhoto"));
    const photoForm = photoCall?.init?.body;
    if (!(photoForm instanceof FormData)) throw new Error("the photo body is not multipart");
    expect(photoForm.get("message_thread_id")).toBe("7");

    await api.sendDocument({
      chatId: 555,
      name: "a.txt",
      bytes: new Uint8Array([1]),
      type: "text/plain",
      messageThreadId: 7,
    });
    const documentCall = calls.find((call) => call.url.endsWith("/sendDocument"));
    const documentForm = documentCall?.init?.body;
    if (!(documentForm instanceof FormData)) throw new Error("the document body is not multipart");
    expect(documentForm.get("message_thread_id")).toBe("7");
  });
});

describe("the Bot API file sends", () => {
  test("sendPhoto and sendDocument post the file, its name and its caption as a multipart body", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 });
      },
    });
    const id = await api.sendPhoto({
      chatId: 555,
      name: "a.png",
      bytes: new Uint8Array([1, 2]),
      type: "image/png",
      caption: "hi",
    });
    expect(id).toBe(7);
    expect(calls[0]?.url.endsWith("/sendPhoto")).toBe(true);
    const form = calls[0]?.init?.body;
    if (!(form instanceof FormData)) throw new Error("the body is not multipart");
    expect(form.get("chat_id")).toBe("555");
    expect(form.get("caption")).toBe("hi");
    const photo = form.get("photo");
    if (!(photo instanceof File)) throw new Error("no photo part");
    expect(photo.name).toBe("a.png");
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(new Uint8Array([1, 2]));

    await api.sendDocument({ chatId: 1, name: "b.txt", bytes: new Uint8Array([3]), type: "text/plain" });
    expect(calls[1]?.url.endsWith("/sendDocument")).toBe(true);
    const other = calls[1]?.init?.body;
    if (!(other instanceof FormData)) throw new Error("the body is not multipart");
    expect(other.get("caption")).toBeNull();
    const document = other.get("document");
    if (!(document instanceof File)) throw new Error("no document part");
    expect(document.name).toBe("b.txt");
  });

  test("a file transfer has its own time limit, and an upload that ended by it is not retried", async () => {
    const seen: number[] = [];
    const uploadLimit = new AbortController();
    const api = createBotApi({
      token: new Secret("1:T"),
      timeoutSignal: (ms) => {
        seen.push(ms);
        return ms === 30_000 ? new AbortController().signal : uploadLimit.signal;
      },
      fetch: async (url, init) => {
        if (url.endsWith("/sendDocument")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            uploadLimit.abort();
          });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 });
      },
    });
    const error = await api
      .sendDocument({ chatId: 1, name: "x.txt", bytes: new Uint8Array(), type: "text/plain" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.retryable).toBe(false);
    expect(error.message).toContain("upload took too long");

    await api.sendMessage({ chatId: 1, text: "hi" });
    await api.downloadFile({ filePath: "documents/a.txt" });
    expect(seen).toEqual([300_000, 30_000, 300_000]);
  });

  test("a refused file send never puts the token into its error, and carries the status", async () => {
    const token = "999:FILE-SECRET";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url) =>
        new Response(JSON.stringify({ ok: false, description: `no ${url}` }), { status: 400 }),
    });
    const error = await api
      .sendDocument({ chatId: 1, name: "x.txt", bytes: new Uint8Array(), type: "text/plain" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.message).not.toContain("FILE-SECRET");
    expect(error.status).toBe(400);
    expect(error.retryable).toBe(false);
  });
});

describe("the telegram settings", () => {
  test("the defaults are the approved ones", () => {
    expect(prepareSettings(TELEGRAM_SETTINGS, {}, "telegram")).toEqual({
      users: [],
      bot: "default",
      pending: [],
    });
  });

  test("the schema file in the package says what the plugin's settings schema says", () => {
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : typeof value === "object" && value !== null
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strip(item)]))
          : value;
    const file = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "telegram.schema.json"), "utf8"),
    ) as Record<string, unknown>;
    const { $schema, $id, title, description, ...schema } = file;
    expect([typeof $schema, typeof $id, typeof title, typeof description]).toEqual([
      "string",
      "string",
      "string",
      "string",
    ]);
    expect(schema).toEqual(strip(TELEGRAM_SETTINGS) as Record<string, unknown>);
    // Who may write to the bots, which bot they use and what reaches them is
    // the person's alone, so no proposal changes it (ADR 0030 D24).
    expect(TELEGRAM_SETTINGS.properties?.users?.personOnly).toBe(true);
    expect(TELEGRAM_SETTINGS.properties?.bot?.personOnly).toBe(true);
    expect(TELEGRAM_SETTINGS.properties?.pending?.personOnly).toBe(true);
  });
});

const FIXTURE = fileURLToPath(new URL("./fixtures/serve.ts", import.meta.url));

function startChild(root: string, updatesPath: string, extraEnv: Record<string, string> = {}): Bun.Subprocess {
  return Bun.spawn({
    cmd: [process.execPath, FIXTURE],
    cwd: root,
    env: {
      ...process.env,
      TELEGRAM_ROOT: root,
      TELEGRAM_UPDATES: updatesPath,
      TELEGRAM_USERS: "42",
      ...extraEnv,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** Resolves with the first line that matches, or rejects when the child ends. */
async function matchingLine(child: Bun.Subprocess, pattern: RegExp, what: string): Promise<string> {
  const stdout = child.stdout;
  const stderr = child.stderr;
  if (stdout === undefined || stderr === undefined || typeof stdout === "number" || typeof stderr === "number") {
    throw new Error("the child was not started with pipes");
  }
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  for (;;) {
    const read = await reader.read();
    if (read.done) {
      const err = await new Response(stderr).text();
      throw new Error(`the child ended without ${what}: ${seen}\n${err}`);
    }
    seen += decoder.decode(read.value, { stream: true });
    const line = pattern.exec(seen);
    if (line !== null) return line[0];
  }
}

function processedLine(child: Bun.Subprocess): Promise<string> {
  return matchingLine(child, /processed[^\n]*\n/, "handling the updates");
}

function withDeadline<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen within 30s`)), 30_000);
  });
  return Promise.race([work, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

describe("restart", () => {
  test("a killed process leaves no message unanswered and no message written twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "telegram-restart-"));
    roots.push(root);
    const updatesPath = join(root, "updates.json");
    const first = update(100, 42, 555, "first");
    const second = update(101, 42, 555, "second");

    await writeFile(updatesPath, JSON.stringify([first]));
    const one = startChild(root, updatesPath);
    try {
      expect(await withDeadline(processedLine(one), "the first process")).toContain("processed 100");
    } finally {
      one.kill("SIGKILL");
      await one.exited;
    }

    await writeFile(updatesPath, JSON.stringify([first, second]));
    const two = startChild(root, updatesPath);
    try {
      expect(await withDeadline(processedLine(two), "the second process")).toContain("processed 100,101");
    } finally {
      two.kill("SIGKILL");
      await two.exited;
    }

    const storeRoot = join(root, "store");
    const home = join(root, "home");
    const store = new SqlitePluginStore({ root: storeRoot });
    const log = openLog({ path: join(storeRoot, SQLITE_FILE_NAME), follow: false });
    try {
      const chats = await store.list(CHAT_TYPE);
      expect(chats.objects).toHaveLength(1);
      const chat = chats.objects[0];
      if (chat === undefined) throw new Error("no chat was opened");
      const messages = allMessages(store, chat.id);
      expect(messages.map((message) => message.source.ref)).toEqual(["100", "101"]);

      const found: InputRecord[] = [];
      for await (const input of log.readInputs()) found.push(input);
      expect(updateInputs(found, "100")).toHaveLength(1);
      expect(updateInputs(found, "101")).toHaveLength(1);
      expect(readOffset(home)).toBe(102);
    } finally {
      await log.close();
      store.close();
    }
  }, 60_000);

  test("a crash between a file's download and its message loses and doubles nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "telegram-file-restart-"));
    roots.push(root);
    const updatesPath = join(root, "updates.json");
    const media: TelegramUpdate = {
      update_id: 100,
      message: {
        message_id: 100,
        date: 1_700_000_000,
        chat: { id: 555, type: "private" },
        from: { id: 42 },
        caption: "the document",
        document: { file_id: "doc-1", file_name: "notes.txt" },
      },
    };
    const later = update(101, 42, 555, "after the crash");

    await writeFile(updatesPath, JSON.stringify([media]));
    const one = startChild(root, updatesPath, { TELEGRAM_STOP_AFTER_DOWNLOAD: "1" });
    try {
      expect(await withDeadline(matchingLine(one, /downloaded [^\n]*\n/, "downloading the file"), "the first process"))
        .toContain("downloaded 100");
    } finally {
      one.kill("SIGKILL");
      await one.exited;
    }

    await writeFile(updatesPath, JSON.stringify([media, later]));
    const two = startChild(root, updatesPath);
    try {
      expect(await withDeadline(processedLine(two), "the second process")).toContain("processed 100,101");
    } finally {
      two.kill("SIGKILL");
      await two.exited;
    }

    const storeRoot = join(root, "store");
    const home = join(root, "home");
    const store = new SqlitePluginStore({ root: storeRoot });
    const log = openLog({ path: join(storeRoot, SQLITE_FILE_NAME), follow: false });
    try {
      const chats = await store.list(CHAT_TYPE);
      expect(chats.objects).toHaveLength(1);
      const chat = chats.objects[0];
      if (chat === undefined) throw new Error("no chat was opened");
      const messages = allMessages(store, chat.id);
      expect(messages.map((message) => message.source.ref)).toEqual(["100", "101"]);
      expect(messages[0]?.text).toBe("the document");
      expect(messages[0]?.attachments).toHaveLength(1);
      expect(readFileSync(messages[0]?.attachments[0]?.path ?? "", "utf8")).toBe("bytes of doc-1");
      expect(messages[1]?.text).toBe("after the crash");

      const found: InputRecord[] = [];
      for await (const input of log.readInputs()) found.push(input);
      expect(updateInputs(found, "100")).toHaveLength(1);
      expect(updateInputs(found, "101")).toHaveLength(1);
      expect(readOffset(home)).toBe(102);
    } finally {
      await log.close();
      store.close();
    }
  }, 60_000);
});
