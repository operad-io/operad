import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_TYPE, MESSAGE_FACT, allMessages, chatData, chatRef, mainChatOf } from "@operad-io/chat";
import {
  BotApiError,
  ReplySender,
  TelegramSource,
  TopicBindings,
  readTopicName,
  readTopics,
  RECENT_TOPICS_MAX,
  telegramChannel,
  telegramTargetsOf,
  writeTopicName,
  type TelegramUpdate,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, topicService, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function world(users: readonly number[] = [42]): Promise<TelegramWorld> {
  const root = await mkdtemp(join(tmpdir(), "telegram-topics-"));
  roots.push(root);
  return createTelegramWorld({ root, users });
}

async function source(w: TelegramWorld, api: FakeApi): Promise<TelegramSource> {
  return new TelegramSource(w.ctx, { api, clock: () => 1_700_000_000_000 });
}

async function chatWith(w: TelegramWorld, channel: string) {
  const page = await w.store.list(CHAT_TYPE);
  return page.objects.find((object) => chatData(object.data).channels.includes(channel));
}

async function reply(w: TelegramWorld, chat: string, id: string, text: string): Promise<void> {
  await w.ctx.facts.append({
    type: MESSAGE_FACT,
    object: chatRef(chat),
    data: {
      id,
      role: "assistant",
      from: { via: "agent", id: "default" },
      text,
      attachments: [],
      source: { kind: "agent", ref: null },
      runId: `run-${id}`,
    },
  });
}

describe("a private chat with topics", () => {
  test("each topic opens one chat named by its service message, and the service messages open none", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      topicService(100, 42, 555, 7, "created", "Ideas"),
      update(101, 42, 555, "idea one", "private", 7),
      update(102, 42, 555, "idea two", "private", 7),
      topicService(103, 42, 555, 8, "created", "Work"),
      update(104, 42, 555, "task one", "private", 8),
      update(105, 42, 555, "main one"),
      topicService(106, 42, 555, 8, "edited", "Projects"),
    ];
    await (await source(w, api)).poll();

    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(3);
    const ideas = await chatWith(w, telegramChannel(555, 7));
    const work = await chatWith(w, telegramChannel(555, 8));
    const main = await chatWith(w, telegramChannel(555));
    if (ideas === undefined || work === undefined || main === undefined) throw new Error("a chat is missing");
    expect(chatData(ideas.data).title).toBe("Ideas");
    expect(chatData(work.data).title).toBe("Work");
    expect(allMessages(w.store, ideas.id).map((message) => message.text)).toEqual(["idea one", "idea two"]);
    expect(allMessages(w.store, work.id).map((message) => message.text)).toEqual(["task one"]);
    expect(allMessages(w.store, main.id).map((message) => message.text)).toEqual(["main one"]);
    expect(readTopicName(w.home, 555, 8)).toBe("Projects");
    // The service messages started no run; the real messages got their reaction.
    expect(api.reactions.map((reaction) => reaction.messageId)).toEqual([101, 102, 104, 105]);
    expect(await w.log.runs()).toHaveLength(3);
    await w.close();
  });

  test("a topic service message with words still opens no chat and starts no reply", async () => {
    const w = await world();
    const api = new FakeApi();
    const created = topicService(100, 42, 555, 7, "created", "Ideas");
    if (created.message === undefined) throw new Error("the service update has no message");
    api.updates = [{ ...created, message: { ...created.message, text: "a service line" } }];
    await (await source(w, api)).poll();

    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(await w.log.runs()).toHaveLength(0);
    expect(api.reactions).toHaveLength(0);
    await w.close();
  });

  test("a closed topic chat is replaced on the next message of that topic, and only that topic", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      update(100, 42, 555, "first", "private", 7),
      update(101, 42, 555, "other", "private", 8),
    ];
    const telegram = await source(w, api);
    await telegram.poll();
    const first = await chatWith(w, telegramChannel(555, 7));
    if (first === undefined) throw new Error("no topic chat");
    await w.views.act("chat:close", first.id, { yes: true, actor: { via: "telegram", id: "42" } });

    api.updates = [update(102, 42, 555, "second", "private", 7)];
    await telegram.poll();

    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(3);
    const closed = await w.store.get(CHAT_TYPE, first.id);
    expect(closed === undefined ? undefined : chatData(closed.data).closed).toBe(true);
    const topicChats = chats.filter((chat) => chatData(chat.data).channels.includes(telegramChannel(555, 7)));
    expect(topicChats).toHaveLength(2);
    const replacement = topicChats.find((chat) => chat.id !== first.id);
    if (replacement === undefined) throw new Error("no replacement");
    expect(allMessages(w.store, replacement.id).map((message) => message.source.ref)).toEqual(["102"]);
    expect(await chatWith(w, telegramChannel(555, 8))).toBeDefined();
    await w.close();
  });

  test("two topics keep their own bindings across a restart", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      update(100, 42, 555, "a one", "private", 7),
      update(101, 42, 555, "b one", "private", 8),
    ];
    await (await source(w, api)).poll();
    const before = (await w.store.list(CHAT_TYPE)).objects;
    const ideas = await chatWith(w, telegramChannel(555, 7));
    const work = await chatWith(w, telegramChannel(555, 8));
    if (ideas === undefined || work === undefined) throw new Error("a topic chat is missing");

    api.updates = [
      update(200, 42, 555, "a two", "private", 7),
      update(201, 42, 555, "b two", "private", 8),
    ];
    await (await source(w, api)).poll();

    const after = (await w.store.list(CHAT_TYPE)).objects;
    expect(after).toHaveLength(before.length);
    expect(allMessages(w.store, ideas.id).map((message) => message.text)).toEqual(["a one", "a two"]);
    expect(allMessages(w.store, work.id).map((message) => message.text)).toEqual(["b one", "b two"]);
    await w.close();
  });

  test("two topics reply at the same time into their own thread", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      update(100, 42, 555, "a", "private", 7),
      update(101, 42, 555, "b", "private", 8),
    ];
    await (await source(w, api)).poll();
    const ideas = await chatWith(w, telegramChannel(555, 7));
    const work = await chatWith(w, telegramChannel(555, 8));
    if (ideas === undefined || work === undefined) throw new Error("a topic chat is missing");
    await reply(w, ideas.id, "m-a", "answer for A");
    await reply(w, work.id, "m-b", "answer for B");

    const topics = new TopicBindings(w.ctx);
    const sender = new ReplySender(w.ctx, { api, wait: async () => undefined, topics });
    await Promise.all([sender.sweepChat(ideas.id), sender.sweepChat(work.id)]);

    expect(api.sent).toHaveLength(2);
    const a = api.sent.find((request) => request.text === "answer for A");
    const b = api.sent.find((request) => request.text === "answer for B");
    expect(a).toMatchObject({ chatId: 555, messageThreadId: 7 });
    expect(b).toMatchObject({ chatId: 555, messageThreadId: 8 });
    await w.close();
  });

  test("a topic Telegram reports gone loses its binding, stays open, and its next message opens a new chat", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello", "private", 7)];
    const telegram = await source(w, api);
    await telegram.poll();
    const chat = await chatWith(w, telegramChannel(555, 7));
    if (chat === undefined) throw new Error("no topic chat");
    await reply(w, chat.id, "m-gone", "the answer");

    api.beforeSend = (request) => {
      if (request.messageThreadId === 7) {
        throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
      }
    };
    const sender = new ReplySender(w.ctx, {
      api,
      wait: async () => undefined,
      topics: new TopicBindings(w.ctx),
    });
    await sender.sweepChat(chat.id);
    expect(api.sent).toHaveLength(0);
    const after = await w.store.get(CHAT_TYPE, chat.id);
    if (after === undefined) throw new Error("the chat is gone");
    expect(chatData(after.data).closed).toBe(false);
    expect(chatData(after.data).channels).toEqual([]);
    expect(chatData(after.data).topicLost).toBe(true);
    // The chat stays open in the apps, but it is no longer a candidate for the main chat.
    expect(await mainChatOf(w.store, "bot:default")).toBeUndefined();
    const log = await Bun.file(w.ctx.logger.path).text();
    expect(log.match(/is gone; its binding is dropped/g)).toHaveLength(1);

    api.beforeSend = undefined;
    api.updates = [update(101, 42, 555, "again", "private", 7)];
    await telegram.poll();
    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(2);
    const fresh = chats.find((object) => object.id !== chat.id);
    if (fresh === undefined) throw new Error("no replacement chat");
    expect(chatData(fresh.data).channels).toEqual([telegramChannel(555, 7)]);
    await w.close();
  });

  test("a new chat on a gone topic takes replies again in its thread", async () => {
    const w = await world();
    const api = new FakeApi();
    const shared = new TopicBindings(w.ctx);
    const telegram = new TelegramSource(w.ctx, { api, clock: () => 1_700_000_000_000, topics: shared });
    api.updates = [update(100, 42, 555, "hello", "private", 7)];
    await telegram.poll();
    const gone = await chatWith(w, telegramChannel(555, 7));
    if (gone === undefined) throw new Error("no topic chat");
    await reply(w, gone.id, "m-gone", "the answer");
    const sender = new ReplySender(w.ctx, { api, wait: async () => undefined, topics: shared });
    api.beforeSend = (request) => {
      if (request.messageThreadId === 7) {
        throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
      }
    };
    await sender.sweepChat(gone.id);
    expect(shared.isGone({ chatId: 555, threadId: 7 })).toBe(true);
    expect(api.sent).toHaveLength(0);

    api.beforeSend = undefined;
    api.updates = [update(101, 42, 555, "again", "private", 7)];
    await telegram.poll();
    // The new chat makes the same topic usable again in this run, not only after a restart.
    expect(shared.isGone({ chatId: 555, threadId: 7 })).toBe(false);
    const fresh = await chatWith(w, telegramChannel(555, 7));
    if (fresh === undefined) throw new Error("no replacement chat");
    expect(fresh.id).not.toBe(gone.id);
    await reply(w, fresh.id, "m-fresh", "answer after the gone topic");
    await sender.sweepChat(fresh.id);
    expect(api.sent.at(-1)).toMatchObject({
      chatId: 555,
      messageThreadId: 7,
      text: "answer after the gone topic",
    });
    await w.close();
  });

  test("an unlisted account's topic service message stores no name, and the names stay bounded", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [topicService(100, 77, 555, 7, "created", "Not for us")];
    await (await source(w, api)).poll();
    expect(readTopicName(w.home, 555, 7)).toBeUndefined();

    for (let index = 0; index < RECENT_TOPICS_MAX + 4; index += 1) {
      writeTopicName(w.home, 555, index + 1, `Topic ${index}`, index);
    }
    const kept = readTopics(w.home);
    expect(Object.keys(kept)).toHaveLength(RECENT_TOPICS_MAX);
    expect(readTopicName(w.home, 555, RECENT_TOPICS_MAX + 4)).toBe(`Topic ${RECENT_TOPICS_MAX + 3}`);
    expect(readTopicName(w.home, 555, 1)).toBeUndefined();
    await w.close();
  });

  test("a group's forum topic is not served", async () => {
    const w = await world();
    const api = new FakeApi();
    const group: TelegramUpdate = update(100, 42, -555, "a group topic", "supergroup", 7);
    api.updates = [group];
    await (await source(w, api)).poll();
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    await w.close();
  });

  test("the main chat is the one with no thread, never a topic", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "main one")];
    await (await source(w, api)).poll();
    const main = await chatWith(w, telegramChannel(555));
    if (main === undefined) throw new Error("no main chat");
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "in a topic", "private", 7),
    ];
    await (await source(w, api)).poll();
    expect(await mainChatOf(w.store, "bot:default")).toBe(main.id);
    await w.views.act("chat:close", main.id, { yes: true, actor: { via: "telegram", id: "42" } });
    expect(await mainChatOf(w.store, "bot:default")).toBeUndefined();
    await w.close();
  });

  test("the topic channel names its chat and thread", () => {
    expect(telegramChannel(555, 7)).toBe("telegram:555:7");
    expect(telegramTargetsOf(["telegram:555", "telegram:555:7"])).toEqual([
      { chatId: 555 },
      { chatId: 555, threadId: 7 },
    ]);
  });
  test("a reply's files go into the topic too", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "a", "private", 7)];
    await (await source(w, api)).poll();
    const chat = await chatWith(w, telegramChannel(555, 7));
    if (chat === undefined) throw new Error("no topic chat");
    const path = join(w.root, "note.txt");
    await Bun.write(path, "hello");
    await w.ctx.facts.append({
      type: MESSAGE_FACT,
      object: chatRef(chat.id),
      data: {
        id: "m-file",
        role: "assistant",
        from: { via: "agent", id: "default" },
        text: "",
        attachments: [{ path, name: "note.txt", type: "text/plain", size: 5 }],
        source: { kind: "agent", ref: null },
        runId: "run-file",
      },
    });
    const sender = new ReplySender(w.ctx, {
      api,
      wait: async () => undefined,
      topics: new TopicBindings(w.ctx),
    });
    await sender.sweepChat(chat.id);
    expect(api.sentFiles[0]?.request).toMatchObject({ chatId: 555, messageThreadId: 7, name: "note.txt" });
    await w.close();
  });

});
