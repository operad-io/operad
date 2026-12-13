/**
 * Inbound files: a photo, document, video, audio or voice file becomes an
 * attachment of the bound chat, and an album becomes one message. The fake Bot
 * API does not open a URL, so a token cannot reach a fact, a log or a line.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_TYPE, allMessages, chatData } from "@operad-io/chat";
import { MAX_UPLOAD_BYTES, Secret, type Uploads } from "@operad-io/engine";
import {
  ALBUM_QUIET_MS,
  BotApiError,
  TelegramSource,
  TopicBindings,
  createBotApi,
  telegramChannel,
  downloadMedia,
  readAlbums,
  readOffset,
  type CommandResponder,
  type PendingResponder,
  type TelegramDocument,
  type TelegramPhotoSize,
  type TelegramUpdate,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, tap, type TelegramWorld } from "./support.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function world(options: { users?: readonly number[]; token?: string } = {}): Promise<TelegramWorld> {
  const root = await mkdtemp(join(tmpdir(), "telegram-files-"));
  roots.push(root);
  return createTelegramWorld({ root, ...options });
}

function source(
  w: TelegramWorld,
  api: FakeApi,
  wait?: (ms: number, signal: AbortSignal) => Promise<void>,
): TelegramSource {
  return new TelegramSource(w.ctx, {
    api,
    clock: () => 1_700_000_000_000,
    ...(wait === undefined ? {} : { wait }),
  });
}

function messageUpdate(
  updateId: number,
  fields: Record<string, unknown>,
  chatId = 555,
  userId = 42,
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "private" },
      from: { id: userId },
      ...fields,
    },
  };
}

function photo(fileId: string, width: number, height: number, fileSize?: number): TelegramPhotoSize {
  return { file_id: fileId, width, height, ...(fileSize === undefined ? {} : { file_size: fileSize }) };
}

function document(fileId: string, fileName: string, fileSize?: number): TelegramDocument {
  return { file_id: fileId, file_name: fileName, ...(fileSize === undefined ? {} : { file_size: fileSize }) };
}

function store(api: FakeApi, fileId: string, path: string, text: string, size?: number): void {
  const bytes = new TextEncoder().encode(text);
  api.files.set(fileId, { path, bytes, ...(size === undefined ? {} : { size }) });
}

async function onlyChat(w: TelegramWorld): Promise<string> {
  const chats = (await w.store.list(CHAT_TYPE)).objects;
  expect(chats).toHaveLength(1);
  const chat = chats[0];
  if (chat === undefined) throw new Error("no chat was opened");
  return chat.id;
}

describe("a file in a private message", () => {
  test("a photo's largest size is downloaded into the chat's attachment directory and its caption is the message", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "the largest one",
        photo: [photo("small", 90, 90, 10), photo("large", 800, 600, 1_000)],
      }),
    ];
    store(api, "small", "photos/small.jpg", "small");
    store(api, "large", "photos/large.jpg", "the larger photo");

    await source(w, api).poll();

    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("the largest one");
    expect(message.source).toEqual({ kind: "telegram", ref: "100" });
    expect(message.attachments).toHaveLength(1);
    const file = message.attachments[0];
    if (file === undefined) throw new Error("no attachment was recorded");
    expect(file.path.startsWith(join(w.home, "attachments", CHAT_TYPE, chatId))).toBe(true);
    expect(file.name).toBe("large.jpg");
    expect(readFileSync(file.path, "utf8")).toBe("the larger photo");
    expect(api.getFileCalls.map((call) => call.fileId)).toEqual(["large"]);
    expect(api.downloadCalls.map((call) => call.filePath)).toEqual(["photos/large.jpg"]);
    expect(api.reactions).toHaveLength(1);
    expect(await w.log.runs()).toHaveLength(1);
    await w.close();
  });

  test("an album is one message with every item in message id order and the caption of the item that has one", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(101, { media_group_id: "album-1", document: document("second", "second.pdf") }),
      messageUpdate(100, {
        caption: "both of them",
        media_group_id: "album-1",
        document: document("first", "first.pdf"),
      }),
    ];
    store(api, "first", "documents/first.pdf", "first");
    store(api, "second", "documents/second.pdf", "second");
    const waits: number[] = [];
    await source(w, api, async (ms) => {
      waits.push(ms);
    }).poll();

    expect(waits).toEqual([ALBUM_QUIET_MS]);
    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("both of them");
    expect(message.source.ref).toBe("101");
    expect(message.attachments.map((file) => file.name)).toEqual(["first.pdf", "second.pdf"]);
    expect(message.attachments.map((file) => readFileSync(file.path, "utf8"))).toEqual(["first", "second"]);
    expect(api.reactions.map((reaction) => reaction.messageId)).toEqual([100, 101]);
    expect(readFileSync(join(w.home, "telegram", "state.json"), "utf8")).toContain("102");
    // Without a thread the album keeps the key shape it had before topics.
    expect(readAlbums(w.home)["555:42:album-1"]?.max).toBe(101);
    await w.close();
  });

  test("two topics keep albums with the same media group apart", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        media_group_id: "same-group",
        message_thread_id: 7,
        document: document("ideas", "ideas.pdf"),
      }),
      messageUpdate(101, {
        media_group_id: "same-group",
        message_thread_id: 8,
        document: document("work", "work.pdf"),
      }),
    ];
    store(api, "ideas", "documents/ideas.pdf", "ideas");
    store(api, "work", "documents/work.pdf", "work");
    await source(w, api, async () => undefined).poll();

    const chats = (await w.store.list(CHAT_TYPE)).objects;
    expect(chats).toHaveLength(2);
    expect(chats.map((chat) => chatData(chat.data).channels[0]).sort()).toEqual([
      telegramChannel(555, 7),
      telegramChannel(555, 8),
    ]);
    for (const chat of chats) {
      const messages = allMessages(w.store, chat.id);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.attachments.map((file) => file.name)).toEqual([
        chatData(chat.data).channels[0] === telegramChannel(555, 7) ? "ideas.pdf" : "work.pdf",
      ]);
    }
    await w.close();
  });

  test("an album split across two reads becomes one message", async () => {
    const w = await world();
    const api = new FakeApi();
    const first = messageUpdate(100, {
      media_group_id: "split",
      document: document("first", "first.pdf"),
    });
    const second = messageUpdate(101, {
      caption: "the caption of the second",
      media_group_id: "split",
      document: document("second", "second.pdf"),
    });
    store(api, "first", "documents/first.pdf", "first");
    store(api, "second", "documents/second.pdf", "second");
    let reads = 0;
    api.getUpdates = async () => {
      reads += 1;
      return reads === 1 ? [first] : [first, second];
    };
    const waits: number[] = [];
    await source(w, api, async (ms) => {
      waits.push(ms);
    }).poll();

    expect(waits).toEqual([ALBUM_QUIET_MS, ALBUM_QUIET_MS]);
    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("the caption of the second");
    expect(message.attachments.map((file) => file.name)).toEqual(["first.pdf", "second.pdf"]);
    expect(readOffset(w.home)).toBe(102);
    await w.close();
  });

  test("a stop during an album's reactions leaves the offset and the next read writes no second message", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [
      messageUpdate(100, { media_group_id: "stopped-after", document: document("one", "one.pdf") }),
      messageUpdate(101, { media_group_id: "stopped-after", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    api.setMessageReaction = async (request) => {
      api.reactions.push(request);
      stop.abort();
    };
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000 },
    );
    await telegram.poll();

    const chatId = await onlyChat(w);
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(readOffset(w.home)).toBe(0);

    const again = new FakeApi();
    again.updates = api.updates;
    await source(w, again, async () => undefined).poll();
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(again.getFileCalls).toHaveLength(0);
    expect(again.downloadCalls).toHaveLength(0);
    expect(readOffset(w.home)).toBe(102);
    await w.close();
  });

  test("a stop after an album's items are recorded advances the offset past them, and the next read writes no second message", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [
      messageUpdate(100, { media_group_id: "recorded-after", document: document("one", "one.pdf") }),
      messageUpdate(101, { media_group_id: "recorded-after", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    const commands = {
      refresh: async () => {
        stop.abort();
      },
    } as unknown as CommandResponder;
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000, commands },
    );
    await telegram.poll();

    const chatId = await onlyChat(w);
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(readOffset(w.home)).toBe(102);

    const again = new FakeApi();
    again.updates = api.updates;
    await source(w, again, async () => undefined).poll();
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(again.getFileCalls).toHaveLength(0);
    expect(again.downloadCalls).toHaveLength(0);
    expect(readOffset(w.home)).toBe(102);
    await w.close();
  });

  test("a stop after a command before its album confirms the command, so it is not run again", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    const said: string[] = [];
    const commands = {
      greet: async () => false,
      command: async (_chatId: string, name: string) =>
        name === "help"
          ? {
              name,
              info: {
                plugin: "chat",
                action: "help",
                name: "chat:help",
                on: CHAT_TYPE,
                noteRequired: false,
                confirm: false,
                command: "Show help",
              },
            }
          : undefined,
      offer: async () => false,
      say: async (_target: number, outcome: string) => {
        said.push(outcome);
      },
      handleCallback: async () => false,
      refresh: async () => {
        if (!stop.signal.aborted) stop.abort();
      },
    } as unknown as CommandResponder;
    api.updates = [
      messageUpdate(100, { text: "/help" }),
      messageUpdate(101, { media_group_id: "after-command", document: document("one", "one.pdf") }),
      messageUpdate(102, { media_group_id: "after-command", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000, commands, wait: async () => undefined },
    );
    await telegram.poll();

    expect(said).toHaveLength(1);
    // The command's update is confirmed; the album's first item is not.
    expect(readOffset(w.home)).toBe(101);

    const again = new FakeApi();
    again.ignoreOffset = false;
    again.updates = api.updates;
    for (const [fileId, file] of api.files) again.files.set(fileId, file);
    await source(w, again, async () => undefined).poll();

    // The command is not run again, and the album is one message.
    expect(said).toHaveLength(1);
    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.attachments.map((file) => file.name)).toEqual(["one.pdf", "two.pdf"]);
    expect(readOffset(w.home)).toBe(103);
    await w.close();
  });

  test("an update between an album's items survives a stop, and the album is not written again", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [
      messageUpdate(100, { media_group_id: "interleaved", document: document("one", "one.pdf") }),
      messageUpdate(101, { text: "between the items" }),
      messageUpdate(102, { media_group_id: "interleaved", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    const commands = {
      refresh: async () => {
        if (!stop.signal.aborted) stop.abort();
      },
    } as unknown as CommandResponder;
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000, commands, wait: async () => undefined },
    );
    await telegram.poll();

    const chatId = await onlyChat(w);
    // The album's one message is written; the update between its items waits.
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(readOffset(w.home)).toBe(101);

    const again = new FakeApi();
    again.ignoreOffset = false;
    again.updates = api.updates;
    for (const [fileId, file] of api.files) again.files.set(fileId, file);
    await source(w, again, async () => undefined).poll();

    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(2);
    expect(messages.filter((message) => message.text === "between the items")).toHaveLength(1);
    const album = messages.find((message) => message.attachments.length > 0);
    expect(album?.attachments.map((file) => file.name)).toEqual(["one.pdf", "two.pdf"]);
    expect(again.getFileCalls).toHaveLength(0);
    expect(readOffset(w.home)).toBe(103);
    await w.close();
  });

  test("an update between an album's items that fails is read again, and the album is not written again", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { media_group_id: "interleaved-fail", document: document("one", "one.pdf") }),
      tap(101, 42, 555, 9_001, "o:0"),
      messageUpdate(102, { media_group_id: "interleaved-fail", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    let taps = 0;
    const pending = {
      handleReply: async () => false,
      handleCallback: async () => {
        taps += 1;
        if (taps === 1) throw new Error("the tap failed");
        return true;
      },
      show: async () => undefined,
    } as unknown as PendingResponder;
    const telegram = new TelegramSource(w.ctx, {
      api,
      clock: () => 1_700_000_000_000,
      pending,
      wait: async () => undefined,
    });
    await telegram.poll();

    expect(taps).toBe(1);
    // The album's message is written; the failed tap is not confirmed.
    expect(readOffset(w.home)).toBe(101);

    const again = new FakeApi();
    again.ignoreOffset = false;
    again.updates = api.updates;
    for (const [fileId, file] of api.files) again.files.set(fileId, file);
    const restarted = new TelegramSource(w.ctx, {
      api: again,
      clock: () => 1_700_000_000_000,
      pending,
      wait: async () => undefined,
    });
    await restarted.poll();

    expect(taps).toBe(2);
    const chatId = await onlyChat(w);
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(again.getFileCalls).toHaveLength(0);
    expect(readOffset(w.home)).toBe(103);
    await w.close();
  });

  test("a stop during a download records nothing and leaves the offset", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [messageUpdate(100, { document: document("one", "one.pdf") })];
    let reached: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    api.getFile = async (request) =>
      new Promise((_, reject) => {
        request.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        reached?.();
      });
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000 },
    );
    const polling = telegram.poll();
    await started;
    stop.abort();
    await polling;

    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(readOffset(w.home)).toBe(0);
    expect(api.getFileCalls).toHaveLength(0);
    await w.close();
  });

  test("a stop during the album quiet downloads nothing and records nothing", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [
      messageUpdate(100, { media_group_id: "stopped", document: document("one", "one.pdf") }),
    ];
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      {
        api,
        clock: () => 1_700_000_000_000,
        wait: async () => {
          stop.abort();
        },
      },
    );
    await telegram.poll();

    expect(api.getFileCalls).toHaveLength(0);
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(readOffset(w.home)).toBe(0);
    await w.close();
  });

  test("a stop during getFile rejects instead of reporting a failed file", async () => {
    const api = new FakeApi();
    const stop = new AbortController();
    api.getFile = async () => {
      stop.abort();
      throw new Error("aborted");
    };
    const uploads = {} as unknown as Uploads;
    await expect(
      downloadMedia({
        api,
        uploads,
        media: { fileId: "a", name: "notes.txt", kind: "document" },
        messageId: 1,
        signal: stop.signal,
      }),
    ).rejects.toThrow("stopped");
  });

  test("a file name is cleaned before it reaches the upload store", async () => {
    const api = new FakeApi();
    store(api, "a", "documents/a.txt", "first");
    const names: string[] = [];
    const uploads = {
      save: async (_stream: ReadableStream<Uint8Array>, name: string, type: string) => {
        names.push(name);
        return { ref: "up-1", name, type, size: 5 };
      },
    } as unknown as Uploads;
    const outcome = await downloadMedia({
      api,
      uploads,
      media: { fileId: "a", name: "../../secrets/notes.txt", kind: "document" },
      messageId: 1,
      signal: new AbortController().signal,
    });

    expect(names).toEqual(["notes.txt"]);
    expect(outcome.ok && outcome.name).toBe("notes.txt");
  });

  test("a file over the limit is not downloaded, and a line names it while the caption and other file still go through", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "one fits",
        media_group_id: "album-big",
        document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1),
      }),
      messageUpdate(101, {
        media_group_id: "album-big",
        document: document("small", "small.txt"),
      }),
    ];
    store(api, "small", "documents/small.txt", "small enough");

    await source(w, api, async () => undefined).poll();

    expect(api.getFileCalls.map((call) => call.fileId)).toEqual(["small"]);
    expect(api.downloadCalls.map((call) => call.filePath)).toEqual(["documents/small.txt"]);
    const line = api.sent.find((sent) => sent.text.includes("huge.zip"));
    expect(line?.text).toContain("20 MB");
    expect(line?.text).toContain("huge.zip");
    const chatId = await onlyChat(w);
    const message = allMessages(w.store, chatId)[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("one fits");
    expect(message.attachments.map((file) => file.name)).toEqual(["small.txt"]);
    await w.close();
  });

  test("a topic's file-failure line stays in its topic", async () => {    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "one fits",
        message_thread_id: 7,
        document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1),
      }),
    ];

    await source(w, api).poll();

    const line = api.sent.find((sent) => sent.text.includes("huge.zip"));
    expect(line).toMatchObject({ chatId: 555, messageThreadId: 7 });
    await w.close();
  });

  test("a thread-not-found file line drops the topic binding instead of only logging", async () => {
    const w = await world();
    const api = new FakeApi();
    const telegram = source(w, api);
    api.updates = [messageUpdate(100, { text: "hello", message_thread_id: 7, is_topic_message: true })];
    await telegram.poll();
    const chat = (await w.store.list(CHAT_TYPE)).objects[0];
    if (chat === undefined) throw new Error("no topic chat was opened");

    api.beforeSend = () => {
      throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
    };
    api.updates = [
      messageUpdate(101, {
        message_thread_id: 7,
        is_topic_message: true,
        document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1),
      }),
    ];
    await telegram.poll();

    const after = await w.store.get(CHAT_TYPE, chat.id);
    if (after === undefined) throw new Error("the chat is gone");
    expect(chatData(after.data).channels).toEqual([]);
    expect(chatData(after.data).topicLost).toBe(true);
    const log = await Bun.file(w.ctx.logger.path).text();
    expect(log.match(/is gone; its binding is dropped/g)).toHaveLength(1);
    await w.close();
  });

  test("a file line is not attempted into a topic already known gone", async () => {
    const w = await world();
    const api = new FakeApi();
    const topics = new TopicBindings(w.ctx);
    const telegram = new TelegramSource(w.ctx, { api, clock: () => 1_700_000_000_000, topics });
    api.updates = [messageUpdate(100, { text: "hello", message_thread_id: 7, is_topic_message: true })];
    await telegram.poll();
    await topics.drop({ chatId: 555, threadId: 7 });

    let attempts = 0;
    api.beforeSend = () => {
      attempts += 1;
    };
    api.updates = [
      messageUpdate(101, {
        message_thread_id: 7,
        is_topic_message: true,
        document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1),
      }),
    ];
    await telegram.poll();

    expect(attempts).toBe(0);
    await w.close();
  });

  test("a line about a file is not sent again when a stop makes the update be read again", async () => {
    const w = await world();
    const api = new FakeApi();
    const stop = new AbortController();
    api.updates = [
      messageUpdate(100, {
        caption: "one fits",
        media_group_id: "retried-line",
        document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1),
      }),
      messageUpdate(101, {
        media_group_id: "retried-line",
        document: document("small", "small.txt"),
      }),
    ];
    store(api, "small", "documents/small.txt", "small enough");
    const send = api.sendMessage.bind(api);
    api.sendMessage = async (request) => {
      const id = await send(request);
      if (request.text.includes("huge.zip")) stop.abort();
      return id;
    };
    const telegram = new TelegramSource(
      { ...w.ctx, signal: stop.signal },
      { api, clock: () => 1_700_000_000_000, wait: async () => undefined },
    );
    await telegram.poll();

    const chatId = await onlyChat(w);
    expect(allMessages(w.store, chatId)).toHaveLength(1);

    const again = new FakeApi();
    again.updates = api.updates;
    again.files.set("small", { path: "documents/small.txt", bytes: new TextEncoder().encode("small enough") });
    await source(w, again).poll();

    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(again.getFileCalls).toHaveLength(0);
    expect(again.sent.filter((sent) => sent.text.includes("huge.zip"))).toHaveLength(0);
    await w.close();
  });

  test("a getFile or download that fails is logged with why", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { document: document("missing", "missing.pdf") }),
      messageUpdate(101, { document: document("broken", "broken.pdf") }),
    ];
    store(api, "broken", "documents/broken.pdf", "broken");
    api.beforeDownload = (request) => {
      if (request.filePath === "documents/broken.pdf") throw new Error("the connection ended");
    };

    await source(w, api).poll();

    const log = readFileSync(join(w.storeRoot, "logs", "telegram", "source.log"), "utf8");
    expect(log).toContain("could not name the file missing.pdf: Telegram has no such file");
    expect(log).toContain("could not download the file broken.pdf: the connection ended");
    await w.close();
  });

  test("the album wait does not end on another chat's update alone", async () => {
    const w = await world();
    const api = new FakeApi();
    const first = messageUpdate(100, { media_group_id: "still-coming", document: document("one", "one.pdf") });
    const between = messageUpdate(101, { text: "between" });
    const second = messageUpdate(102, { media_group_id: "still-coming", document: document("two", "two.pdf") });
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    const reads = [[first], [first, between], [first, between, second], [first, between, second]];
    api.getUpdates = async () => reads.shift() ?? [];
    const waits: number[] = [];
    await source(w, api, async (ms) => {
      waits.push(ms);
    }).poll();

    expect(waits).toEqual([ALBUM_QUIET_MS, ALBUM_QUIET_MS, ALBUM_QUIET_MS]);
    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    const album = messages.find((message) => message.attachments.length > 0);
    expect(album?.attachments.map((file) => file.name)).toEqual(["one.pdf", "two.pdf"]);
    expect(messages.some((message) => message.text === "between")).toBe(true);
    await w.close();
  });

  test("a later read of some of an album's items writes no second message when its chat is closed", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [messageUpdate(100, { text: "hello" })];
    await source(w, api).poll();
    const chatId = await onlyChat(w);

    api.updates = [
      messageUpdate(101, { media_group_id: "closed-chat", document: document("one", "one.pdf") }),
      messageUpdate(102, { media_group_id: "closed-chat", document: document("two", "two.pdf") }),
    ];
    store(api, "one", "documents/one.pdf", "one");
    store(api, "two", "documents/two.pdf", "two");
    await source(w, api).poll();
    expect(allMessages(w.store, chatId).filter((message) => message.attachments.length > 0)).toHaveLength(1);

    const stored = await w.store.get(CHAT_TYPE, chatId);
    if (stored === undefined) throw new Error("the chat is gone");
    await w.store.put(CHAT_TYPE, chatId, { ...stored.data, closed: true }, "test");

    // A restart has no recent chat, and only the album's later item is read again.
    const again = new FakeApi();
    again.updates = [
      messageUpdate(101, { media_group_id: "closed-chat", document: document("one", "one.pdf") }),
      messageUpdate(102, { media_group_id: "closed-chat", document: document("two", "two.pdf") }),
    ];
    again.files.set("one", { path: "documents/one.pdf", bytes: new TextEncoder().encode("one") });
    again.files.set("two", { path: "documents/two.pdf", bytes: new TextEncoder().encode("two") });
    await source(w, again).poll();

    expect(allMessages(w.store, chatId).filter((message) => message.attachments.length > 0)).toHaveLength(1);
    expect(again.getFileCalls).toHaveLength(0);
    await w.close();
  });

  test("a download that fails gets one line and loses only that file", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "what arrived",
        media_group_id: "album-fail",
        document: document("bad", "bad.pdf"),
      }),
      messageUpdate(101, {
        media_group_id: "album-fail",
        document: document("good", "good.pdf"),
      }),
    ];
    store(api, "bad", "documents/bad.pdf", "bad");
    store(api, "good", "documents/good.pdf", "good");
    api.beforeDownload = (request) => {
      if (request.filePath === "documents/bad.pdf") throw new Error("the download stopped");
    };

    await source(w, api, async () => undefined).poll();

    const line = api.sent.find((sent) => sent.text.includes("bad.pdf"));
    expect(line?.text).toBe("bad.pdf could not be downloaded.");
    const chatId = await onlyChat(w);
    const message = allMessages(w.store, chatId)[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("what arrived");
    expect(message.attachments.map((file) => file.name)).toEqual(["good.pdf"]);
    expect(readFileSync(message.attachments[0]?.path ?? "", "utf8")).toBe("good");
    await w.close();
  });

  test("a video, an audio file and a voice file are attachments too", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { media_group_id: "kinds", video: document("video", "clip.mp4") }),
      messageUpdate(101, { media_group_id: "kinds", audio: document("audio", "song.mp3") }),
      messageUpdate(102, { media_group_id: "kinds", voice: document("voice", "voice.oga") }),
    ];
    store(api, "video", "videos/clip.mp4", "video");
    store(api, "audio", "music/song.mp3", "audio");
    store(api, "voice", "voice/voice.oga", "voice");

    await source(w, api, async () => undefined).poll();

    const chatId = await onlyChat(w);
    const message = allMessages(w.store, chatId)[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("");
    expect(message.attachments.map((file) => file.name)).toEqual(["clip.mp4", "song.mp3", "voice.oga"]);
    expect(message.attachments.map((file) => readFileSync(file.path, "utf8"))).toEqual([
      "video",
      "audio",
      "voice",
    ]);
    await w.close();
  });

  test("a resent update with a file is not downloaded or written again", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [messageUpdate(100, { document: document("one", "one.pdf") })];
    store(api, "one", "documents/one.pdf", "one");
    const telegram = source(w, api);
    await telegram.poll();
    await telegram.poll();

    const chatId = await onlyChat(w);
    expect(allMessages(w.store, chatId)).toHaveLength(1);
    expect(api.getFileCalls).toHaveLength(1);
    expect(api.downloadCalls).toHaveLength(1);
    expect(await w.log.runs()).toHaveLength(1);
    await w.close();
  });

  test("a file over the limit with no caption opens no chat", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { document: document("big", "huge.zip", MAX_UPLOAD_BYTES + 1) }),
    ];

    await source(w, api).poll();

    expect(api.getFileCalls).toHaveLength(0);
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(api.sent.map((sent) => sent.text)).toEqual([
      "huge.zip is larger than the 20 MB limit; it was not downloaded.",
    ]);
    await w.close();
  });

  test("a file from someone not listed is not downloaded", async () => {
    const w = await world({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { document: document("stranger", "stranger.pdf") }, 555, 7),
      messageUpdate(101, { media_group_id: "strangers", document: document("stranger2", "two.pdf") }, 555, 7),
      messageUpdate(102, { media_group_id: "strangers", document: document("stranger3", "three.pdf") }, 555, 7),
    ];
    store(api, "stranger", "documents/stranger.pdf", "stranger");
    store(api, "stranger2", "documents/two.pdf", "two");
    store(api, "stranger3", "documents/three.pdf", "three");

    await source(w, api).poll();

    expect(api.getFileCalls).toHaveLength(0);
    expect(api.downloadCalls).toHaveLength(0);
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(await w.log.runs()).toHaveLength(0);
    await w.close();
  });

  test("a name Telegram gives is a plain base name, and a file of the same name does not overwrite it", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { media_group_id: "same-name", document: document("a", "../../secrets/notes.txt") }),
      messageUpdate(101, { media_group_id: "same-name", document: document("b", "notes.txt") }),
    ];
    store(api, "a", "documents/a.txt", "first notes");
    store(api, "b", "documents/b.txt", "second notes");

    await source(w, api, async () => undefined).poll();

    const chatId = await onlyChat(w);
    const messages = allMessages(w.store, chatId);
    expect(messages).toHaveLength(1);
    const first = messages[0]?.attachments[0];
    const second = messages[0]?.attachments[1];
    if (first === undefined || second === undefined) throw new Error("an attachment is missing");
    expect(first.name).toBe("notes.txt");
    expect(second.name).toBe("notes.txt");
    expect(first.path).not.toBe(second.path);
    expect(first.path.startsWith(join(w.home, "attachments", CHAT_TYPE, chatId))).toBe(true);
    expect(second.path.startsWith(join(w.home, "attachments", CHAT_TYPE, chatId))).toBe(true);
    expect(first.path.split("/")).not.toContain("..");
    expect(readFileSync(first.path, "utf8")).toBe("first notes");
    expect(readFileSync(second.path, "utf8")).toBe("second notes");
    await w.close();
  });

  test("a sticker, location, contact or poll starts nothing, as before", async () => {
    const w = await world();
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { sticker: { file_id: "sticker" } }),
      messageUpdate(101, { location: { latitude: 1, longitude: 2 } }),
      messageUpdate(102, { contact: { phone_number: "1", first_name: "A" } }),
      messageUpdate(103, { poll: { id: "p", question: "?" } }),
    ];

    await source(w, api).poll();

    expect(api.getFileCalls).toHaveLength(0);
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(0);
    expect(await w.log.runs()).toHaveLength(0);
    await w.close();
  });
});

describe("the Bot API file URL", () => {
  test("a failed getFile and a failed download hide the token", async () => {
    const token = "super-secret-file-token";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url: string) => {
        throw new Error(`cannot reach ${url}`);
      },
    });
    const getFileError = await api.getFile({ fileId: "one" }).catch((caught: unknown) => caught);
    const downloadError = await api
      .downloadFile({ filePath: "documents/one.pdf" })
      .catch((caught: unknown) => caught);
    expect(String(getFileError)).not.toContain(token);
    expect(String(getFileError)).toContain("[redacted]");
    expect(String(downloadError)).not.toContain(token);
    expect(String(downloadError)).toContain("[redacted]");
  });

  test("a file path that is not one file is refused", async () => {
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async () => new Response("never", { status: 200 }),
    });
    const error = await api.downloadFile({ filePath: "../outside" }).catch((caught: unknown) => caught);
    expect(String(error)).toContain("not one file");
  });
});

