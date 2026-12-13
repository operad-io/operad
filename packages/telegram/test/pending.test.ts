import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_TYPE, allMessages, chatData, type ChatCommand } from "@operad-io/chat";
import {
  ViewError,
  type ClientApi,
  type PendingItem,
  type SourceContext,
  type ViewAction,
  type ViewEvent,
} from "@operad-io/engine";
import {
  BotApiError,
  PENDING_STATE_MAX,
  PendingSender,
  TelegramSource,
  TopicBindings,
  createTelegramPlugin,
  prunePending,
  readPending,
  telegramChannel,
  telegramPendingPath,
  writePending,
  type CommandResponder,
  type PendingResponder,
  type PendingState,
  type SentItem,
  type TelegramUpdate,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, replyUpdate, tap, topicService, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const ACT_REJECT = { plugin: "dev", action: "reject" };
const ACT_MERGE = { plugin: "dev", action: "merge" };

/** A file and its caption as a reply to a pending item's card. */
function fileReply(updateId: number, card: number, caption: string, threadId?: number): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: 555, type: "private" },
      from: { id: 42 },
      caption,
      document: { file_id: `file-${updateId}`, file_name: "log.txt" },
      reply_to_message: { message_id: card },
      ...(threadId === undefined ? {} : { message_thread_id: threadId, is_topic_message: true as const }),
    },
  };
}

function actionInfo(plugin: string, action: string, noteRequired: boolean): ViewAction {
  return { plugin, action, on: "task", name: `${plugin}:${action}`, noteRequired, confirm: false };
}

/** A client the test drives: the items waiting, what was answered, and a way to wake the watcher. */
class StubClient {
  items: PendingItem[] = [];
  readonly acts: { name: string; id: string | undefined; note?: string | undefined; actor: unknown }[] = [];
  readonly answers: { runId: string; waitId: string; choice: string | undefined; note?: string | undefined; answers?: unknown; actor: unknown }[] = [];
  /** Refuse every act and answer, as the client does for an item already answered. */
  refuse = false;
  /** An action whose effect lands later: the item is still listed when it answers. */
  actKeepsItem = false;
  /** What a test action returns. */
  actValue: unknown = null;
  /** What the history section of a chat reads. */
  history = "";
  /** How often the pending items were read. */
  pendingReads = 0;
  private wake: ((result: IteratorResult<ViewEvent>) => void) | undefined;
  private readonly woken: ViewEvent[] = [];

  announce(): void {
    this.announceEvent({ id: "x" });
  }

  announceEvent(event: ViewEvent): void {
    if (this.wake !== undefined) this.wake({ done: false, value: event });
    else this.woken.push(event);
  }

  asClient(w: TelegramWorld): ClientApi {
    return {
      list: (type, options) => w.views.list(type, options),
      get: async (id) => {
        return {
          id,
          type: id.split(":")[0] ?? "",
          link: "",
          row: { id, title: id, state: "open", waiting: false, running: false },
          sections: [],
          actions: [actionInfo("dev", "merge", false), actionInfo("dev", "reject", true)],
        };
      },
      section: async (id, sectionId, cursor, options) =>
        sectionId === "history" ? { markdown: this.history } : w.views.section(id, sectionId, cursor, options),
      events: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<ViewEvent>>((resolve) => {
              const queued = this.woken.shift();
              if (queued !== undefined) resolve({ done: false, value: queued });
              else this.wake = resolve;
            }),
          return: async () => {
            // Ending the watch releases a wait that is still open.
            this.wake?.({ done: true, value: undefined });
            return { done: true, value: undefined };
          },
        }),
      }),
      pending: async () => {
        this.pendingReads += 1;
        return this.items;
      },
      act: async (name, id, options) => {
        // What the source does for a chat is the real client's work.
        if (name.startsWith("chat:") || name.startsWith("bot:")) return w.views.act(name, id, options);
        if (this.refuse) throw new ViewError("not-available", "already answered");
        this.acts.push({ name, id, note: options.note, actor: options.actor });
        // A review answers nothing: the item stays. A test may make its effect land later.
        if (name.endsWith(":review")) return { plugin: "dev", action: name, name, value: "## What would change" };
        if (!this.actKeepsItem) this.items = this.items.filter((item) => item.object !== id);
        return { plugin: "dev", action: name, name, value: this.actValue };
      },
      answer: async (options) => {
        if (this.refuse) throw new ViewError("not-available", "already answered");
        this.answers.push({
          runId: options.runId,
          waitId: options.waitId,
          choice: options.choice,
          note: options.note,
          answers: options.answers,
          actor: options.actor,
        });
        this.items = this.items.filter((item) => item.waitId !== options.waitId);
      },
    };
  }
}

function item(fields: Partial<PendingItem> & { runId: string }): PendingItem {
  return { flow: "dev", step: null, prompt: "Merge?", choices: [], actions: [], ...fields };
}

/** A wait a test moves itself: every deadline waits until `fire` or its own abort. */
function holdWaits(): { readonly wait: (ms: number, signal: AbortSignal) => Promise<void>; fire: () => void; calls: () => number } {
  const waiting = new Set<() => void>();
  let calls = 0;
  return {
    wait: (_ms, signal) => {
      calls += 1;
      return new Promise<void>((resolve) => {
        const finish = (): void => {
          waiting.delete(finish);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        waiting.add(finish);
        signal.addEventListener("abort", finish, { once: true });
      });
    },
    calls: () => calls,
    fire: () => {
      for (const finish of [...waiting]) finish();
    },
  };
}

/** Lets work already woken by the test run before the next assertion. */
function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

async function setup(options: { pending?: readonly string[]; bind?: boolean; wait?: (ms: number, signal: AbortSignal) => Promise<void>; state?: PendingState } = {}) {
  const root = await mkdtemp(join(tmpdir(), "telegram-pending-"));
  roots.push(root);
  const w = await createTelegramWorld({ root, users: [42], ...(options.pending === undefined ? {} : { pending: options.pending }) });
  const api = new FakeApi();
  let chat: string | undefined;
  if (options.bind !== false) {
    api.updates = [update(100, 42, 555, "hello")];
    await new TelegramSource(w.ctx, { api }).poll();
    chat = (await w.store.list(CHAT_TYPE)).objects[0]?.id;
    api.updates = [];
    api.sent.length = 0;
  }
  if (options.state !== undefined) writePending(w.home, options.state);
  const client = new StubClient();
  const ctx: SourceContext = { ...w.ctx, client: client.asClient(w) };
  const topics = new TopicBindings(ctx);
  const sender = new PendingSender(ctx, { api, topics, ...(options.wait === undefined ? {} : { wait: options.wait }) });
  const source = new TelegramSource(ctx, { api, pending: sender, topics });
  return { w, api, chat, client, ctx, sender, source, topics };
}

describe("pending items go to Telegram", () => {
  test("an item that covers a bound chat goes to that chat, and a review there shows its text and keeps the buttons", async () => {
    const { w, api, chat, client, sender, source } = await setup({ wait: async () => undefined });
    const proposal = item({
      runId: "bot:p-1",
      flow: "bot",
      kind: "standing",
      prompt: "Skill brain for bot default is waiting for your review",
      object: "bot-proposal:p-1",
      actions: [ACT_MERGE, { plugin: "dev", action: "review" }],
      covers: [`chat:${chat}`],
    });
    client.items = [proposal, item({ runId: "bot:p-2", object: "bot-proposal:p-2", actions: [ACT_MERGE], kind: "standing" })];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([555]);
    expect(api.sent[0]?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["merge"], ["review"]]);
    const card = 9_000 + api.sent.length;

    api.updates = [tap(201, 42, 555, card, "o:1")];
    await source.poll();
    expect(api.sent.at(-1)).toMatchObject({ chatId: 555, text: "## What would change" });
    expect(api.edits).toEqual([]);

    // The buttons still answer it.
    api.updates = [tap(202, 42, 555, card, "o:0")];
    await source.poll();
    expect(client.acts.map((act) => act.name)).toEqual(["dev:review", "dev:merge"]);
    expect(api.edits[0]?.text).toEndWith("answered: merge");
    await w.close();
  });

  test("an action whose effect lands after it answers settles the item instead of keeping its buttons", async () => {
    let held: StubClient | undefined;
    const { w, api, chat, client, sender, source } = await setup({
      wait: async () => {
        if (held !== undefined) held.items = [];
      },
    });
    held = client;
    const login = item({
      runId: "fake:login",
      flow: "fake",
      kind: "standing",
      prompt: "Log in",
      object: "fake:login",
      actions: [{ plugin: "fake", action: "login" }],
      covers: [`chat:${chat}`],
    });
    client.items = [login];
    await sender.sync();
    const card = 9_001;
    client.actKeepsItem = true;
    api.updates = [tap(200, 42, 555, card, "o:0")];
    await source.poll();
    expect(api.sent).toHaveLength(1);
    expect(api.edits.at(-1)?.text).toEndWith("answered: login");
    await w.close();
  });

  test("an action that leaves the item pending sends its text and keeps the buttons", async () => {
    const { w, api, chat, client, sender, source } = await setup({ wait: async () => undefined });
    client.items = [
      item({
        runId: "fake:done",
        flow: "fake",
        kind: "standing",
        prompt: "Sign in",
        object: "fake:done",
        actions: [{ plugin: "fake", action: "done" }],
        covers: [`chat:${chat}`],
      }),
    ];
    await sender.sync();
    const card = 9_001;
    client.actKeepsItem = true;
    client.actValue = "still not signed in";
    api.updates = [tap(200, 42, 555, card, "o:0")];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("still not signed in");
    expect(api.edits).toEqual([]);
    await w.close();
  });

  test("a login's provider question that covers a bound chat goes there as buttons, and a tap answers it", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r-login",
        waitId: "w-provider",
        flow: "bot:login",
        kind: "run",
        prompt: "Choose a provider",
        choices: ["one", "two"],
        object: "bot:default",
        covers: [`chat:${chat}`],
      }),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([555]);
    expect(api.sent[0]?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["one"], ["two"]]);
    api.updates = [tap(201, 42, 555, 9_000 + api.sent.length, "o:1")];
    await source.poll();
    expect(client.answers).toMatchObject([{ runId: "r-login", waitId: "w-provider", choice: "two" }]);
    await w.close();
  });

  test("a secret question has no button, and a reply to it reaches no answer, chat or record", async () => {
    const { w, api, chat, client, ctx } = await setup();
    const events: unknown[] = [];
    const watched: SourceContext = {
      ...ctx,
      emit: async (event) => {
        events.push(event);
        await ctx.emit(event);
      },
    };
    const sender = new PendingSender(watched, { api });
    const source = new TelegramSource(watched, { api, pending: sender, wait: async () => undefined });
    client.items = [
      item({
        runId: "r-login",
        waitId: "w-key",
        flow: "bot:login",
        kind: "run",
        prompt: "Give the key",
        questions: [{ id: "value", text: "Key", freeText: true, secret: true, url: "https://example.com/keys" }],
        object: "bot:default",
        actions: [ACT_MERGE],
        covers: [`chat:${chat}`],
      }),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([555]);
    expect(api.sent[0]?.keyboard).toBeUndefined();
    expect(api.sent[0]?.text).toBe(
      "Give the key\n\nhttps://example.com/keys\n\nAnswer this in the app. Do not send it here.",
    );
    const card = 9_000 + api.sent.length;
    const chatFacts = (): string => JSON.stringify(w.store.facts({ type: "chat", id: chat ?? "" }, { limit: 500 }).facts);
    const before = chatFacts();

    const dropped = async (id: number): Promise<void> => {
      api.updates = [replyUpdate(id, 42, 555, "sk-secret-0885", card)];
      await source.poll();
      expect(api.sent.at(-1)?.text).toBe("That was not passed on. Answer this in the app, and delete your message here.");
    };
    await dropped(301);
    // A file's caption is the reply's words, so a secret question withholds it too.
    api.updates = [
      {
        update_id: 303,
        message: {
          message_id: 303,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          caption: "sk-secret-0885",
          document: { file_id: "shot-1", file_name: "shot.png" },
          reply_to_message: { message_id: card },
        },
      },
    ];
    await source.poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(api.sent.at(-1)?.text).toBe("That was not passed on. Answer this in the app, and delete your message here.");

    // Two screenshots in one album are the same reply, and their caption is withheld.
    api.updates = [
      {
        update_id: 304,
        message: {
          message_id: 304,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          caption: "sk-secret-0885",
          media_group_id: "screenshots",
          document: { file_id: "shot-2", file_name: "shot-2.png" },
          reply_to_message: { message_id: card },
        },
      },
      {
        update_id: 305,
        message: {
          message_id: 305,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          media_group_id: "screenshots",
          document: { file_id: "shot-3", file_name: "shot-3.png" },
          reply_to_message: { message_id: card },
        },
      },
    ];
    await source.poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(chatFacts()).toBe(before);
    expect(api.sent.at(-1)?.text).toBe("That was not passed on. Answer this in the app, and delete your message here.");

    // A file with no caption still answers the question, so it is withheld too.
    api.updates = [
      {
        update_id: 306,
        message: {
          message_id: 306,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          document: { file_id: "shot-4", file_name: "shot-4.png" },
          reply_to_message: { message_id: card },
        },
      },
    ];
    await source.poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(chatFacts()).toBe(before);
    expect(api.sent.at(-1)?.text).toBe("That was not passed on. Answer this in the app, and delete your message here.");

    // An album with no caption is the same reply.
    api.updates = [
      {
        update_id: 307,
        message: {
          message_id: 307,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          media_group_id: "uncaptioned",
          document: { file_id: "shot-5", file_name: "shot-5.png" },
          reply_to_message: { message_id: card },
        },
      },
      {
        update_id: 308,
        message: {
          message_id: 308,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          media_group_id: "uncaptioned",
          document: { file_id: "shot-6", file_name: "shot-6.png" },
          reply_to_message: { message_id: card },
        },
      },
    ];
    await source.poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(chatFacts()).toBe(before);
    expect(api.sent.at(-1)?.text).toBe("That was not passed on. Answer this in the app, and delete your message here.");
    // The question closed, and a new process reads what was sent: still dropped.
    client.items = [];
    await sender.sync();
    expect(readPending(w.home)["r-login/w-key/555"]?.secret).toBe(true);
    const later = new PendingSender(watched, { api });
    const reply = replyUpdate(302, 42, 555, "sk-secret-0885", card).message;
    expect(reply === undefined ? false : await later.handleReply(reply)).toBe("withheld");

    expect(client.answers).toEqual([]);
    expect(client.acts).toEqual([]);
    expect(chatFacts()).toBe(before);
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("sk-secret-0885");
    await w.close();
  });

  test("an item of a bound chat goes to that chat, one button per choice; nothing else goes", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Run rm?", choices: ["allow", "deny"], object: `chat:${chat}` }),
      item({ runId: "r2", waitId: "w2", prompt: "Other plugin's question", choices: ["ok"], object: "task:t1", actions: [ACT_MERGE] }),
    ];
    await sender.sync();
    expect(api.sent).toHaveLength(1);
    const sent = api.sent[0];
    expect(sent?.chatId).toBe(555);
    expect(sent?.text).toContain("Run rm?");
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["allow"], ["deny"]]);
    // A second pass sends nothing again.
    await sender.sync();
    expect(api.sent).toHaveLength(1);
    await w.close();
  });

  test("an item of a listed plugin goes to every listed user", async () => {
    const { w, api, client, sender } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([42]);
    expect(api.sent[0]?.keyboard?.[0]?.[0]?.text).toBe("merge");
    await w.close();
  });

  test("an item of a listed plugin that covers a topic goes only to the main chat", async () => {
    const { w, api, client, sender, source } = await setup({
      pending: ["dev"],
      bind: false,
      wait: async () => undefined,
    });
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "hello topic", "private", 7),
    ];
    await source.poll();
    api.sent.length = 0;
    const topic = (await w.store.list(CHAT_TYPE)).objects.find((object) =>
      chatData(object.data).channels.includes(telegramChannel(555, 7)),
    );
    if (topic === undefined) throw new Error("no topic chat was opened");

    client.items = [
      item({
        runId: "d1",
        object: "task:t1",
        actions: [ACT_MERGE],
        flow: "dev",
        covers: [`chat:${topic.id}`],
      }),
    ];
    await sender.sync();
    expect(api.sent.map((request) => [request.chatId, request.messageThreadId])).toEqual([[42, undefined]]);
    await w.close();
  });

  test("dev's items are not sent by default", async () => {
    const { w, api, client, sender } = await setup({ bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    expect(api.sent).toHaveLength(0);
    await w.close();
  });

  test("a tap acts as the telegram user, then the buttons go and the message reads answered: X", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    const messageId = 9_001;
    api.updates = [tap(200, 42, 42, messageId, "o:0")];
    await source.poll();
    expect(client.acts).toEqual([{ name: "dev:merge", id: "task:t1", note: undefined, actor: { via: "telegram", id: "42" } }]);
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toEndWith("answered: merge");
    expect(api.callbacks.map((callback) => callback.callbackId)).toEqual(["cb-200"]);

    // A second tap on the same button says so and changes nothing.
    api.updates = [tap(201, 42, 42, messageId, "o:0")];
    await source.poll();
    expect(client.acts).toHaveLength(1);
    expect(api.edits).toHaveLength(1);
    expect(api.callbacks.at(-1)?.text).toBe("already answered: merge");
    await w.close();
  });

  test("a tap from an unlisted user counts for nothing", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    api.updates = [tap(200, 77, 42, 9_001, "o:0")];
    await source.poll();
    expect(client.acts).toHaveLength(0);
    expect(api.edits).toHaveLength(0);
    expect(api.callbacks.at(-1)?.text).toBeUndefined();
    await w.close();
  });

  test("a tap on a message the plugin does not know is still answered, so no spinner stays", async () => {
    const { w, api, source } = await setup({ pending: ["dev"], bind: false });
    api.updates = [tap(200, 42, 42, 4_444, "o:0")];
    await source.poll();
    expect(api.callbacks.map((callback) => callback.callbackId)).toEqual(["cb-200"]);
    await w.close();
  });

  test("a reply from an unlisted user to an item's message answers nothing", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE, ACT_REJECT] })];
    await sender.sync();
    api.updates = [replyUpdate(300, 77, 42, "not ready", 9_001)];
    await source.poll();
    // The pending side refuses it on its own, whatever the source lets through.
    const second = replyUpdate(301, 77, 42, "not ready", 9_001).message;
    expect(second === undefined ? true : await sender.handleReply(second)).toBe(false);
    expect(client.acts).toHaveLength(0);
    expect(api.edits).toHaveLength(0);
    await w.close();
  });

  test("a tap the client refuses reports it and does not claim an answer", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    client.refuse = true;
    api.updates = [tap(200, 42, 42, 9_001, "o:0")];
    await source.poll();
    expect(api.callbacks.at(-1)?.text).toContain("already answered");
    expect(api.edits.some((edit) => edit.text.includes("answered: merge"))).toBe(false);
    await w.close();
  });

  test("an action that needs a note has no button; replying to the message gives the note", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE, ACT_REJECT] })];
    await sender.sync();
    const sent = api.sent[0];
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["merge"]]);
    expect(sent?.text).toContain("Reply to this message to reject");

    // A tap carrying the note action's position is not an answer: it has no note.
    api.updates = [tap(299, 42, 42, 9_001, "o:1")];
    await source.poll();
    expect(client.acts).toHaveLength(0);

    api.updates = [replyUpdate(300, 42, 42, "not ready: tests fail", 9_001)];
    await source.poll();
    expect(client.acts).toEqual([
      { name: "dev:reject", id: "task:t1", note: "not ready: tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    expect(api.edits[0]?.text).toEndWith("answered: reject");
    await w.close();
  });

  test("a file's caption replies to an item that needs a note, and the file is not downloaded", async () => {
    const { w, api, client, sender, source } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE, ACT_REJECT] })];
    await sender.sync();
    api.updates = [
      {
        update_id: 304,
        message: {
          message_id: 304,
          date: 1_700_000_000,
          chat: { id: 42, type: "private" },
          from: { id: 42 },
          caption: "not ready: tests fail",
          media_group_id: "note-shots",
          document: { file_id: "shot-2", file_name: "shot-2.png" },
          reply_to_message: { message_id: 9_001 },
        },
      },
      {
        update_id: 305,
        message: {
          message_id: 305,
          date: 1_700_000_000,
          chat: { id: 42, type: "private" },
          from: { id: 42 },
          media_group_id: "note-shots",
          document: { file_id: "shot-3", file_name: "shot-3.png" },
          reply_to_message: { message_id: 9_001 },
        },
      },
    ];
    await source.poll();

    expect(client.acts).toEqual([
      { name: "dev:reject", id: "task:t1", note: "not ready: tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    expect(api.getFileCalls).toHaveLength(0);
    await w.close();
  });

  test("a reply to a button-only item is an ordinary chat message, not an answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Run?", choices: ["allow", "deny"], object: `chat:${chat}` })];
    await sender.sync();
    api.updates = [replyUpdate(300, 42, 555, "what does it do?", 9_001)];
    await source.poll();
    expect(client.answers).toHaveLength(0);
    expect(api.edits).toHaveLength(0);
    expect(allMessages(w.ctx.store, chat ?? "").map((message) => message.text)).toEqual(["hello", "what does it do?"]);
    await w.close();
  });

  test("a waiting question gets no action of its object, even when the object has some", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Which branch?",
        object: `chat:${chat}`,
        actions: [ACT_MERGE],
      }),
    ];
    await sender.sync();
    expect(buttons(api.sent[0])).toBeUndefined();
    expect(api.sent[0]?.text).toContain("Reply to this message with your answer.");
    api.updates = [replyUpdate(300, 42, 555, "main", 9_001)];
    await source.poll();
    expect(client.answers).toEqual([{ runId: "r1", waitId: "w1", choice: "main", actor: { via: "telegram", id: "42" } }]);
    await w.close();
  });

  test("a question with no action and no choices is answered by a reply, through answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Which branch?", object: `chat:${chat}` })];
    await sender.sync();
    expect(api.sent[0]?.keyboard).toBeUndefined();
    api.updates = [replyUpdate(300, 42, 555, "main", 9_001)];
    await source.poll();
    expect(client.answers).toEqual([{ runId: "r1", waitId: "w1", choice: "main", actor: { via: "telegram", id: "42" } }]);
    expect(api.edits[0]?.text).toEndWith("answered: main");
    await w.close();
  });

  test("a question's command is a paragraph of its own under the prompt", async () => {
    const { w, api, chat, client, sender } = await setup();
    const command = "'/home/a b/.bin/tool' auth login some-provider";
    client.items = [
      item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Log in?", command, choices: ["ok"], object: `chat:${chat}` }),
    ];
    await sender.sync();
    expect(api.sent[0]?.text).toBe(`Log in?\n\n${command}`);
    await w.close();
  });

  test("an item answered elsewhere loses its buttons and says which action answered it", async () => {
    const { w, api, client, sender, ctx } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    await ctx.facts.append({
      type: "action_invoked",
      object: { type: "task", id: "t1" },
      data: { action: "dev/merge", actor: { via: "cli", id: "me" } },
    });
    client.items = [];
    await sender.sync();
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toEndWith("answered: merge");
    // Settled once: another pass changes nothing.
    await sender.sync();
    expect(api.edits).toHaveLength(1);
    await w.close();
  });

  test("an item whose object is typed with an empty id still finds its answer", async () => {
    const { w, api, client, sender, ctx } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:", actions: [ACT_MERGE] })];
    await sender.sync();
    await ctx.facts.append({
      type: "action_invoked",
      object: { type: "task", id: "" },
      data: { action: "dev/merge", actor: { via: "cli", id: "me" } },
    });
    client.items = [];
    await sender.sync();
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toEndWith("answered: merge");
    await w.close();
  });

  test("an item that returns after its message was settled is sent again", async () => {
    const { w, api, chat, client, sender } = await setup({
      state: {
        "r-login//555": {
          runId: "r-login",
          object: "bot:default",
          chatId: 555,
          messageId: 1,
          text: "Log in",
          options: [],
          at: 1,
          answered: "answered",
        },
      },
    });
    client.items = [
      item({
        runId: "r-login",
        flow: "bot",
        kind: "standing",
        prompt: "Log in",
        object: "bot:default",
        actions: [{ plugin: "bot", action: "login" }],
        covers: [`chat:${chat}`],
      }),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([555]);
    expect(readPending(w.home)["r-login//555"]?.answered).toBeUndefined();
    await w.close();
  });

  test("a form sent before question-by-question messages is moved to them", async () => {
    const { w, api, chat, client, sender } = await setup({
      state: {
        "r-form/w-form/555": {
          runId: "r-form",
          waitId: "w-form",
          object: "bot:default",
          chatId: 555,
          messageId: 1,
          text: "Set up the agent",
          options: [{ label: "merge", how: "act", action: "dev:merge" }],
          at: 1,
        },
      },
    });
    client.items = [form(chat, [{ id: "a", text: "First?", freeText: true }, { id: "b", text: "Second?", freeText: true }])];
    await sender.sync();
    expect(api.edits[0]?.text).toEndWith("answered: asked in separate messages below");
    expect(api.sent.map((request) => request.text)).toEqual([
      "Set up the agent\n\nFirst?\n\nReply to this message with your answer.",
      "Second?\n\nReply to this message with your answer.",
    ]);
    await w.close();
  });

  test("a one-question form sent before replies is moved to a reply", async () => {
    const { w, api, chat, client, sender } = await setup({
      state: {
        "r-form/w-form/555": {
          runId: "r-form",
          waitId: "w-form",
          object: "bot:default",
          chatId: 555,
          messageId: 1,
          text: "Set up the agent",
          options: [{ label: "merge", how: "act", action: "dev:merge" }],
          at: 1,
        },
      },
    });
    client.items = [form(chat, [{ id: "a", text: "First?", freeText: true }])];
    await sender.sync();
    expect(api.sent).toHaveLength(0);
    expect(api.edits[0]?.text).toBe("Set up the agent\n\nFirst?\n\nReply to this message with your answer.");
    expect(readPending(w.home)["r-form/w-form/555"]?.question).toEqual({ id: "a", freeText: true, parts: 1 });
    await w.close();
  });

  test("a restart sends no item again", async () => {
    const { w, api, client, sender, ctx } = await setup({ pending: ["dev"], bind: false });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    await sender.sync();
    expect(Object.keys(readPending(w.home))).toHaveLength(1);
    await new PendingSender(ctx, { api }).sync();
    expect(api.sent).toHaveLength(1);
    await w.close();
  });

  test("an item that wakes the watcher through events is sent", async () => {
    const { w, api, client, ctx } = await setup({ pending: ["dev"], bind: false });
    const running = new PendingSender(ctx, { api }).start();
    await running.ready;
    expect(api.sent).toHaveLength(0);
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE] })];
    client.announce();
    await api.nextSend();
    expect(api.sent).toHaveLength(1);
    await running.stop();
    await w.close();
  });

  test("a burst of stored changes reads the pending items once", async () => {
    const waits = holdWaits();
    const { w, api, client, ctx } = await setup({ pending: ["dev"], bind: false, wait: waits.wait });
    const running = new PendingSender(ctx, { api, wait: waits.wait }).start();
    await running.ready;
    const before = client.pendingReads;
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    for (let index = 0; index < 10; index += 1) client.announce();
    await nextTurn();
    expect(client.pendingReads).toBe(before);

    waits.fire();
    await api.nextSend();
    expect(client.pendingReads).toBe(before + 1);
    await running.stop();
    await w.close();
  });

  test("continuous stored changes do not postpone the one pending pass", async () => {
    const waits = holdWaits();
    const { w, api, client, ctx } = await setup({ pending: ["dev"], bind: false, wait: waits.wait });
    const running = new PendingSender(ctx, { api, wait: waits.wait }).start();
    await running.ready;
    const before = client.pendingReads;
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    for (let index = 0; index < 5; index += 1) {
      client.announce();
      await nextTurn();
    }
    // The first change opened the window; the rest joined it.
    expect(waits.calls()).toBe(1);
    expect(client.pendingReads).toBe(before);

    waits.fire();
    await api.nextSend();
    expect(client.pendingReads).toBe(before + 1);
    await running.stop();
    await w.close();
  });

  test("a live tail does not wake the pending side", async () => {
    const waits = holdWaits();
    const { w, api, client, ctx } = await setup({ pending: ["dev"], bind: false, wait: waits.wait });
    const running = new PendingSender(ctx, { api, wait: waits.wait }).start();
    await running.ready;
    const before = client.pendingReads;
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    client.announceEvent({ id: "chat:x", type: "chat", section: "transcript", tail: "writing" });
    await nextTurn();
    await nextTurn();
    waits.fire();
    await nextTurn();
    expect(client.pendingReads).toBe(before);
    expect(api.sent).toHaveLength(0);
    await running.stop();
    await w.close();
  });

  test("a tap on a choice answers the question as the telegram user, and every copy of the item reads answered: X", async () => {
    const { w, api, chat, client, sender, source } = await setup({ pending: ["dev"] });
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Run rm?",
        choices: ["allow", "deny"],
        object: `chat:${chat}`,
        actions: [{ plugin: "dev", action: "noop" }],
      }),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.chatId)).toEqual([555, 42]);
    api.updates = [tap(400, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect(client.answers).toEqual([{ runId: "r1", waitId: "w1", choice: "allow", actor: { via: "telegram", id: "42" } }]);
    expect(client.acts.filter((entry) => !entry.name.startsWith("chat:"))).toHaveLength(0);
    expect(api.edits.map((edit) => [edit.chatId, edit.text.split("\n\n").at(-1)])).toEqual([
      [555, "answered: allow"],
      [42, "answered: allow"],
    ]);
    await w.close();
  });


  test("choice info labels the buttons, orders primary first and destructive last, and lists each hint", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Delete the branch?",
        choices: ["deny", "keep", "allow", "discard"],
        object: `chat:${chat}`,
        choiceInfo: {
          allow: { label: "Allow once", hint: "Run this call once in the main clone.", role: "primary" },
          keep: { label: "Keep", hint: "Leave the branch alone." },
          deny: { label: "Deny", hint: "Refuse this call.", role: "destructive" },
          discard: { label: "Discard", hint: "Throw the branch away.", role: "destructive" },
        },
      }),
    ];
    await sender.sync();
    const sent = api.sent[0];
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([
      ["Allow once"],
      ["Keep"],
      ["Deny"],
      ["Discard"],
    ]);
    expect(sent?.text).toContain("Run this call once in the main clone.");
    expect(sent?.text).toContain("Leave the branch alone.");
    expect(sent?.text).toContain("Refuse this call.");
    expect(sent?.text).toContain("Throw the branch away.");
    // The callback still sends the raw choice, not its label.
    api.updates = [tap(400, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect(client.answers).toEqual([{ runId: "r1", waitId: "w1", choice: "allow", actor: { via: "telegram", id: "42" } }]);
    expect(api.edits[0]?.text).toEndWith("answered: Allow once");
    await w.close();
  });

  test("a choice whose note is required has no button and is answered by replying", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${chat}`,
        choiceInfo: {
          merge: { label: "Merge" },
          rework: { label: "Rework", hint: "Send the task back to the agent.", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const sent = api.sent[0];
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["Merge"]]);
    expect(sent?.text).toContain("Reply to this message to Rework; your reply is the note.");

    api.updates = [replyUpdate(300, 42, 555, "the tests fail", 9_001)];
    await source.poll();
    expect(client.answers).toEqual([
      { runId: "r1", waitId: "w1", choice: "rework", note: "the tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    expect(api.edits[0]?.text).toEndWith("answered: Rework");
    await w.close();
  });

  test("a file whose caption answers a note is not passed on, and the person is told", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${chat}`,
        choiceInfo: {
          merge: { label: "Merge" },
          rework: { label: "Rework", hint: "Send the task back to the agent.", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;
    api.updates = [
      {
        update_id: 302,
        message: {
          message_id: 302,
          date: 1_700_000_000,
          chat: { id: 555, type: "private" },
          from: { id: 42 },
          caption: "the tests fail",
          document: { file_id: "log", file_name: "log.txt" },
          reply_to_message: { message_id: card },
        },
      },
    ];
    await source.poll();

    expect(client.answers).toEqual([
      { runId: "r1", waitId: "w1", choice: "rework", note: "the tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    expect(api.getFileCalls).toHaveLength(0);
    expect(api.sent.at(-1)?.text).toBe("The caption was taken as your answer; the file was not passed on.");
    await w.close();
  });

  test("the file-not-passed line of a topic stays in that topic", async () => {
    const { w, api, client, sender, source } = await setup();
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "hello topic", "private", 7),
    ];
    await source.poll();
    api.sent.length = 0;
    const topic = (await w.store.list(CHAT_TYPE)).objects.find((object) =>
      chatData(object.data).channels.includes(telegramChannel(555, 7)),
    );
    if (topic === undefined) throw new Error("no topic chat was opened");
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${topic.id}`,
        choiceInfo: {
          merge: { label: "Merge" },
          rework: { label: "Rework", hint: "Send the task back to the agent.", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;
    api.updates = [fileReply(302, card, "the tests fail", 7)];
    await source.poll();

    expect(client.answers).toEqual([
      { runId: "r1", waitId: "w1", choice: "rework", note: "the tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    expect(api.sent.at(-1)).toMatchObject({
      chatId: 555,
      messageThreadId: 7,
      text: "The caption was taken as your answer; the file was not passed on.",
    });
    await w.close();
  });

  test("a thread-not-found file-not-passed line drops the topic binding", async () => {
    const { w, api, client, sender, source } = await setup({ wait: async () => undefined });
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "hello topic", "private", 7),
    ];
    await source.poll();
    api.sent.length = 0;
    const topic = (await w.store.list(CHAT_TYPE)).objects.find((object) =>
      chatData(object.data).channels.includes(telegramChannel(555, 7)),
    );
    if (topic === undefined) throw new Error("no topic chat was opened");
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${topic.id}`,
        choiceInfo: {
          merge: { label: "Merge" },
          rework: { label: "Rework", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;
    api.beforeSend = (request) => {
      if (request.text.includes("caption was taken")) {
        throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
      }
    };
    api.updates = [fileReply(302, card, "the tests fail", 7)];
    await source.poll();

    const after = await w.store.get(CHAT_TYPE, topic.id);
    if (after === undefined) throw new Error("the chat is gone");
    expect(chatData(after.data).channels).toEqual([]);
    expect(chatData(after.data).topicLost).toBe(true);
    const log = await Bun.file(w.ctx.logger.path).text();
    expect(log.match(/is gone; its binding is dropped/g)).toHaveLength(1);
    await w.close();
  });

  test("a file-not-passed line is not sent into a topic already known gone", async () => {
    const { w, api, client, sender, source, topics } = await setup({ wait: async () => undefined });
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "hello topic", "private", 7),
    ];
    await source.poll();
    api.sent.length = 0;
    const topic = (await w.store.list(CHAT_TYPE)).objects.find((object) =>
      chatData(object.data).channels.includes(telegramChannel(555, 7)),
    );
    if (topic === undefined) throw new Error("no topic chat was opened");
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${topic.id}`,
        choiceInfo: {
          merge: { label: "Merge" },
          rework: { label: "Rework", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;
    await topics.drop({ chatId: 555, threadId: 7 });
    let attempts = 0;
    api.beforeSend = () => {
      attempts += 1;
    };
    api.updates = [fileReply(303, card, "the tests fail", 7)];
    await source.poll();

    expect(attempts).toBe(0);
    await w.close();
  });

  test("a caption the item did not take is not called its answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Send it back?",
        choices: ["merge", "rework"],
        object: `chat:${chat}`,
        choiceInfo: {
          merge: { label: "Merge", note: "required" },
          rework: { label: "Rework", note: "required" },
        },
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;

    // Two note choices and no label: the bot says how to start, not that it took the caption.
    api.updates = [fileReply(303, card, "the tests fail")];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe('Start your reply with "Merge:" or "Rework:", then your note.');
    expect(api.sent.some((request) => request.text.includes("caption was taken"))).toBe(false);
    expect(api.getFileCalls).toHaveLength(0);
    expect(client.answers).toEqual([]);
    await w.close();
  });

  test("a caption to a question that was refused or too long is not called its answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r-question",
        waitId: "w-question",
        flow: "chat",
        prompt: "What should it say?",
        object: `chat:${chat}`,
        questions: [{ id: "text", text: "What should it say?", freeText: true }],
      }),
    ];
    await sender.sync();
    const card = 9_000 + api.sent.length;

    api.updates = [fileReply(304, card, "x".repeat(4_001))];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("An answer holds at most 4000 characters.");
    expect(api.sent.some((request) => request.text.includes("caption was taken"))).toBe(false);

    client.refuse = true;
    api.updates = [fileReply(305, card, "my answer")];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("already answered");
    expect(api.sent.some((request) => request.text.includes("caption was taken"))).toBe(false);
    expect(api.getFileCalls).toHaveLength(0);
    await w.close();
  });

  test("a choice whose note is optional answers at once, and a reply instead adds the note", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({
        runId: "r1",
        waitId: "w1",
        flow: "chat",
        prompt: "Merge it?",
        choices: ["merge"],
        object: `chat:${chat}`,
        choiceInfo: { merge: { label: "Merge", note: "optional" } },
      }),
    ];
    await sender.sync();
    const sent = api.sent[0];
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["Merge"]]);
    expect(sent?.text).toContain("Reply to this message to Merge with a note; your reply is the note.");

    api.updates = [tap(400, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect(client.answers).toEqual([{ runId: "r1", waitId: "w1", choice: "merge", actor: { via: "telegram", id: "42" } }]);

    client.items = [
      item({
        runId: "r2",
        waitId: "w2",
        flow: "chat",
        prompt: "Merge the other one?",
        choices: ["merge"],
        object: `chat:${chat}`,
        choiceInfo: { merge: { label: "Merge", note: "optional" } },
      }),
    ];
    await sender.sync();
    api.updates = [replyUpdate(301, 42, 555, "looks good", 9_002)];
    await source.poll();
    expect(client.answers.at(-1)).toEqual({
      runId: "r2",
      waitId: "w2",
      choice: "merge",
      note: "looks good",
      actor: { via: "telegram", id: "42" },
    });
    await w.close();
  });

  test("a question without choice info draws the raw choices and no hint lines", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Run rm?", choices: ["allow", "deny"], object: `chat:${chat}` }),
    ];
    await sender.sync();
    const sent = api.sent[0];
    expect(sent?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([["allow"], ["deny"]]);
    expect(sent?.text).toBe("Run rm?");
    await w.close();
  });

  test("a question answered somewhere else reads answered: X with the choice the history shows", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Run rm?", choices: ["allow", "deny"], object: `chat:${chat}` })];
    await sender.sync();
    client.history = "## chat run\n- 10:00 asked you\n- 10:01 you chose allow (via cli, as me)\n";
    client.items = [];
    await sender.sync();
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toEndWith("answered: allow");
    await w.close();
  });
  test("a kept skipped answer survives the state file, so the form can still be completed", async () => {
    const { w } = await setup();
    writePending(w.home, {
      "r-form/w-form/555/0": {
        runId: "r-form",
        waitId: "w-form",
        chatId: 555,
        messageId: 1,
        text: "First?",
        options: [],
        at: 1,
        question: { id: "a", freeText: true, parts: 2 },
        given: { id: "a", skipped: true },
      },
    });
    expect(readPending(w.home)["r-form/w-form/555/0"]?.given).toEqual({ id: "a", skipped: true });
    await w.close();
  });

  test("a settled secret message stays, so a late reply to it is still dropped", () => {
    const answered: SentItem = {
      runId: "r-secret",
      waitId: "w-secret",
      chatId: 42,
      messageId: 1,
      text: "Key?",
      options: [],
      at: 1,
      secret: true,
      answered: "answered",
    };
    const state: Record<string, SentItem> = { "r-secret/w-secret/42": answered };
    for (let index = 0; index < PENDING_STATE_MAX + 10; index += 1) {
      state[`run-${index}/wait:${index}/42`] = {
        runId: `run-${index}`,
        waitId: `wait:${index}`,
        chatId: 42,
        messageId: 9_000 + index,
        text: "old",
        options: [],
        at: index,
        answered: "answered",
      };
    }
    expect(prunePending(state)["r-secret/w-secret/42"]?.secret).toBe(true);
  });

  test("the pending state file keeps an open item and the newest answered ones", async () => {
    const state: Record<string, SentItem> = {};
    const answered = PENDING_STATE_MAX + 10;
    for (let index = 0; index < answered; index += 1) {
      state[`run-${index}/wait:${index}/42`] = {
        runId: `run-${index}`,
        waitId: `wait:${index}`,
        chatId: 42,
        messageId: 9_000 + index,
        text: "old",
        options: [{ label: "merge", how: "act", action: "dev:merge" }],
        at: index,
        answered: "merge",
      };
    }
    const openKey = "open/wait:open/42";
    state[openKey] = {
      runId: "open",
      waitId: "wait:open",
      chatId: 42,
      messageId: 1,
      text: "still open",
      options: [{ label: "merge", how: "act", action: "dev:merge" }],
      at: answered,
    };
    const { w, api, source } = await setup({ pending: ["dev"], bind: false, state });
    const kept = `run-${answered - 1}/wait:${answered - 1}/42`;
    api.updates = [tap(200, 42, 42, 9_000 + answered - 1, "o:0")];
    await source.poll();
    // The kept answered message is still known, so its tap says so instead of acting again.
    expect(api.callbacks.at(-1)?.text).toBe("already answered: merge");

    const pruned = readPending(w.home);
    expect(pruned[openKey]).toBeDefined();
    expect(pruned[kept]).toBeDefined();
    expect(pruned["run-0/wait:0/42"]).toBeUndefined();
    expect(Object.keys(pruned)).toHaveLength(PENDING_STATE_MAX);
    await w.close();
  });

  test("a settle rewrites the pending state file no larger than its cap", async () => {
    const state: Record<string, SentItem> = {};
    for (let index = 0; index < PENDING_STATE_MAX; index += 1) {
      state[`run-${index}/wait:${index}/42`] = {
        runId: `run-${index}`,
        waitId: `wait:${index}`,
        chatId: 42,
        messageId: 9_000 + index,
        text: "old",
        options: [],
        at: index,
        answered: "merge",
      };
    }
    const { w, client, sender } = await setup({ pending: ["dev"], bind: false, state });
    client.items = [item({ runId: "fresh", object: "task:fresh", actions: [ACT_MERGE], flow: "dev" })];
    await sender.sync();

    const written = JSON.parse(readFileSync(telegramPendingPath(w.home), "utf8")) as Record<string, unknown>;
    expect(Object.keys(written)).toHaveLength(PENDING_STATE_MAX);
    expect(written["fresh//42"]).toBeDefined();
    expect(written["run-0/wait:0/42"]).toBeUndefined();
    expect(written[`run-${PENDING_STATE_MAX - 1}/wait:${PENDING_STATE_MAX - 1}/42`]).toBeDefined();
    await w.close();
  });
});

/** A step's form waiting in `chat`, with the object's actions beside it as a login has them. */
function form(chat: string | undefined, questions: NonNullable<PendingItem["questions"]>, choices: readonly string[] = []): PendingItem {
  return item({
    runId: "r-form",
    waitId: "w-form",
    flow: "bot:login",
    kind: "run",
    prompt: "Set up the agent",
    questions,
    choices,
    object: "bot:default",
    actions: [ACT_MERGE],
    covers: [`chat:${chat}`],
  });
}

const buttons = (request: { readonly keyboard?: readonly (readonly { readonly text: string }[])[] | undefined } | undefined) =>
  request?.keyboard?.map((row) => row.map((button) => button.text));

describe("free-text questions in Telegram", () => {
  test("a text question has only a Skip button, and a reply to it is the answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [form(chat, [{ id: "value", text: "Which host?", freeText: true, url: "https://example.com/h", code: "AB-12" }])];
    await sender.sync();
    expect(api.sent).toHaveLength(1);
    expect(buttons(api.sent[0])).toEqual([["Skip"]]);
    expect(api.sent[0]?.text).toBe(
      "Set up the agent\n\nWhich host?\n\nhttps://example.com/h\n\nAB-12\n\nReply to this message with your answer.",
    );
    const card = 9_000 + api.sent.length;

    api.updates = [replyUpdate(401, 42, 555, "example.org", card)];
    await source.poll();
    expect(client.answers).toEqual([
      {
        runId: "r-form",
        waitId: "w-form",
        choice: undefined,
        answers: [{ id: "value", text: "example.org" }],
        actor: { via: "telegram", id: "42" },
      },
    ]);
    expect(client.acts).toEqual([]);
    expect(api.edits.at(-1)).toMatchObject({ messageId: card });
    expect(api.edits.at(-1)?.text).toEndWith("answered: example.org");
    expect(allMessages(w.store, chat ?? "").map((message) => message.text)).toEqual(["hello"]);

    api.updates = [replyUpdate(402, 42, 555, "again", card)];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("already answered: example.org");
    expect(client.answers).toHaveLength(1);
    await w.close();
  });

  test("a question with choices and free text has buttons, and a tap or a reply answers it", async () => {
    const questions = [
      { id: "model", text: "Which model?", freeText: true, choices: [{ label: "small", description: "Fast" }, { label: "large" }] },
    ];
    for (const how of ["tap", "reply"] as const) {
      const { w, api, chat, client, sender, source } = await setup();
      client.items = [form(chat, questions, ["small", "large"])];
      await sender.sync();
      expect(buttons(api.sent[0])).toEqual([["small"], ["large"], ["Skip"]]);
      expect(api.sent[0]?.text).toBe(
        "Set up the agent\n\nWhich model?\n\nsmall: Fast\n\nReply to this message to answer in your own words.",
      );
      const card = 9_000 + api.sent.length;
      api.updates = [how === "tap" ? tap(411, 42, 555, card, "o:1") : replyUpdate(411, 42, 555, "medium", card)];
      await source.poll();
      expect(client.answers.map((answer) => [answer.choice, answer.answers])).toEqual([
        [how === "tap" ? "large" : undefined, [how === "tap" ? { id: "model", choices: ["large"] } : { id: "model", text: "medium" }]],
      ]);
      expect(api.edits.at(-1)?.text).toEndWith(how === "tap" ? "answered: large" : "answered: medium");
      await w.close();
    }
  });

  test("a form of several questions is one message each, and the last answer sends them all", async () => {
    const { w, api, chat, client, ctx, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "name", text: "What name?", freeText: true },
        { id: "size", text: "What size?", choices: [{ label: "small" }, { label: "large" }] },
      ]),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.text)).toEqual([
      "Set up the agent\n\nWhat name?\n\nReply to this message with your answer.",
      "What size?",
    ]);
    expect(api.sent.map(buttons)).toEqual([[["Skip"]], [["small"], ["large"], ["Skip"]]]);
    const [first, second] = [9_001, 9_002];

    // A question with only choices takes no reply: that text is an ordinary message.
    api.updates = [replyUpdate(420, 42, 555, "huge", second)];
    await source.poll();
    expect(allMessages(w.store, chat ?? "").map((message) => message.text)).toEqual(["hello", "huge"]);

    api.updates = [tap(421, 42, 555, second, "o:1")];
    await source.poll();
    expect(client.answers).toEqual([]);
    expect(api.edits.map((edit) => [edit.messageId, edit.text])).toEqual([[second, "What size?\n\nanswered: large"]]);
    api.updates = [tap(422, 42, 555, second, "o:0")];
    await source.poll();
    expect(api.callbacks.at(-1)?.text).toBe("already answered: large");

    // A new process holds the answer given before it started.
    await sender.sync();
    expect(api.edits).toHaveLength(1);
    const later = new PendingSender(ctx, { api });
    const reply = replyUpdate(423, 42, 555, "blue", first).message;
    if (reply === undefined) throw new Error("no reply");
    await later.handleReply(reply);
    expect(client.answers.map((answer) => answer.answers)).toEqual([
      [
        { id: "size", choices: ["large"] },
        { id: "name", text: "blue" },
      ],
    ]);
    expect(api.edits.slice(1).map((edit) => [edit.messageId, edit.text.split("\n\n").at(-1)]).sort()).toEqual([
      [first, "answered: blue"],
      [second, "answered: large"],
    ]);
    await w.close();
  });

  test("a long prompt leaves a question's address, code and reply line whole", async () => {
    const { w, api, chat, client, sender } = await setup();
    const item = form(chat, [
      { id: "value", text: "Which host?", freeText: true, url: "https://example.com/keys", code: "AB-12" },
    ]);
    client.items = [{ ...item, prompt: `Set up the agent\n${"x".repeat(5_000)}` }];
    await sender.sync();
    const text = api.sent[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(3_501);
    expect(text).toContain("Which host?");
    expect(text).toContain("https://example.com/keys");
    expect(text).toContain("AB-12");
    expect(text).toContain("Reply to this message with your answer.");
    await w.close();
  });

  test("a message of a form whose prompt joins the questions asks only its own", async () => {
    const { w, api, chat, client, sender } = await setup();
    const joined = form(chat, [
      { id: "where", text: "Where to?", choices: [{ label: "staging" }] },
      { id: "tag", text: "Which tag?", freeText: true },
    ]);
    client.items = [{ ...joined, prompt: "Where to?\n\nWhich tag?" }];
    await sender.sync();
    expect(api.sent.map((request) => request.text)).toEqual([
      "Where to?",
      "Which tag?\n\nReply to this message with your answer.",
    ]);
    await w.close();
  });

  test("a prompt that only contains another question's text is kept", async () => {
    const { w, api, chat, client, sender } = await setup();
    const made = form(chat, [
      { id: "first", text: "First?", freeText: true },
      { id: "agent", text: "agent", freeText: true },
    ]);
    client.items = [{ ...made, prompt: "Set up the agent" }];
    await sender.sync();
    expect(api.sent[0]?.text).toContain("Set up the agent");
    expect(api.sent[1]?.text).toBe("agent\n\nReply to this message with your answer.");
    await w.close();
  });

  test("a long answer is cut to 200 characters wherever it is shown", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", freeText: true },
        { id: "b", text: "Second?", freeText: true },
      ]),
    ];
    await sender.sync();
    const first = "a".repeat(201);
    const second = "b".repeat(4_000);
    const shown = (words: string): string => `answered: ${words.slice(0, 199)}…`;
    const ends = (): (string | undefined)[] => api.edits.map((edit) => edit.text.split("\n\n").at(-1));

    api.updates = [replyUpdate(491, 42, 555, first, 9_001)];
    await source.poll();
    expect(ends()).toEqual([shown(first)]);
    api.updates = [replyUpdate(492, 42, 555, "again", 9_001)];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe(`already ${shown(first)}`);
    // A tap still on an answered message gets a callback text within Telegram's limit.
    api.updates = [tap(494, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect((api.callbacks.at(-1)?.text ?? "").length).toBeLessThanOrEqual(200);
    api.updates = [replyUpdate(493, 42, 555, second, 9_002)];
    await source.poll();
    expect(ends().slice(1).sort()).toEqual([shown(first), shown(second)]);
    // The client gets the whole answer.
    expect(client.answers[0]?.answers).toEqual([
      { id: "a", text: first },
      { id: "b", text: second },
    ]);
    await w.close();
  });

  test("a form of several questions answered elsewhere takes no message's words from the history", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", choices: [{ label: "yes" }, { label: "no" }] },
        { id: "b", text: "Second?", choices: [{ label: "yes" }, { label: "no" }] },
      ]),
    ];
    await sender.sync();
    client.history = "- 10:00 you chose yes";
    client.items = [];
    await sender.sync();
    expect(api.edits.map((edit) => edit.text.split("\n\n").at(-1))).toEqual(["answered", "answered"]);
    await w.close();
  });

  test("a form answered elsewhere closes every message, also one with a kept answer", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", freeText: true },
        { id: "b", text: "Second?", freeText: true },
      ]),
    ];
    await sender.sync();
    api.updates = [replyUpdate(431, 42, 555, "one", 9_001)];
    await source.poll();
    client.items = [];
    await sender.sync();
    expect(api.edits.slice(1).map((edit) => edit.text.split("\n\n").at(-1))).toEqual(["answered", "answered"]);
    expect(client.answers).toEqual([]);
    await w.close();
  });

  test("a refused form leaves the last question open to answer again", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [form(chat, [{ id: "a", text: "First?", freeText: true }])];
    await sender.sync();
    client.refuse = true;
    api.updates = [replyUpdate(441, 42, 555, "one", 9_001)];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("already answered");
    expect(api.edits).toEqual([]);
    client.refuse = false;
    api.updates = [replyUpdate(442, 42, 555, "two", 9_001)];
    await source.poll();
    expect(client.answers.map((answer) => answer.answers)).toEqual([[{ id: "a", text: "two" }]]);
    await w.close();
  });

  test("an answer too long for a form is refused and not kept", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", freeText: true },
        { id: "b", text: "Second?", freeText: true },
      ]),
    ];
    await sender.sync();
    api.updates = [replyUpdate(451, 42, 555, "x".repeat(4_001), 9_001)];
    await source.poll();
    expect(api.sent.at(-1)?.text).toBe("An answer holds at most 4000 characters.");
    expect(readPending(w.home)["r-form/w-form/555/0"]?.given).toBeUndefined();
    expect(api.edits).toEqual([]);
    await w.close();
  });

  test("a question's message that did not go is sent by the next pass, and no other is sent again", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", freeText: true },
        { id: "b", text: "Second?", freeText: true },
        { id: "c", text: "Third?", freeText: true },
      ]),
    ];
    const send = api.sendMessage.bind(api);
    let failing = true;
    api.sendMessage = async (request) => {
      if (failing && request.text.startsWith("Second?")) throw new Error("offline");
      return send(request);
    };
    await sender.sync();
    expect(api.sent).toHaveLength(1);
    failing = false;
    await sender.sync();
    await sender.sync();
    expect(api.sent.map((request) => request.text.split("\n\n").at(-2))).toEqual(["First?", "Second?", "Third?"]);
    expect(await sender.prepare(chat ?? "")).toBe("1 waiting; 1 already sent");
    await w.close();
  });

  test("a question that cannot be answered here can be skipped while the others are asked", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "a", text: "First?", freeText: true },
        { id: "b", text: "Which ones?", multiple: true, choices: [{ label: "x" }, { label: "y" }] },
        { id: "c", text: "Answer in the app", freeText: false },
      ]),
    ];
    await sender.sync();
    expect(api.sent.map((request) => request.text)).toEqual([
      "Set up the agent\n\nFirst?\n\nReply to this message with your answer.",
      "Which ones?\n\nx\n\ny\n\nPick these in the app.",
      "Answer in the app\n\nAnswer this in the app.",
    ]);
    expect(api.sent.map(buttons)).toEqual([[['Skip']], [['Skip']], [['Skip']]]);
    // Skipping a question is an answer to it, and the form goes when every question has one.
    api.updates = [tap(461, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect(client.answers).toEqual([]);
    api.updates = [tap(462, 42, 555, 9_003, "o:0")];
    await source.poll();
    expect(client.answers).toEqual([]);
    api.updates = [tap(463, 42, 555, 9_002, "o:0")];
    await source.poll();
    const answers = client.answers.at(-1)?.answers as
      | readonly { readonly id: string; readonly skipped?: boolean | undefined }[]
      | undefined;
    expect(answers?.map((answer) => answer.id).sort()).toEqual(["a", "b", "c"]);
    expect(answers?.every((answer) => answer.skipped === true)).toBe(true);
    await w.close();
  });

  test("a question of several choices with free text lists them and takes a reply", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      form(chat, [{ id: "b", text: "Which ones?", multiple: true, freeText: true, choices: [{ label: "x" }, { label: "y" }] }]),
    ];
    await sender.sync();
    expect(buttons(api.sent[0])).toEqual([["Skip"]]);
    expect(api.sent[0]?.text).toBe("Set up the agent\n\nWhich ones?\n\nx\n\ny\n\nReply to this message with your answer.");
    await w.close();
  });

  test("a plain message while a text question waits goes to the chat", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [form(chat, [{ id: "value", text: "Which host?", freeText: true }])];
    await sender.sync();
    api.updates = [update(471, 42, 555, "what do you mean?")];
    await source.poll();
    expect(client.answers).toEqual([]);
    expect(allMessages(w.store, chat ?? "").map((message) => message.text)).toEqual(["hello", "what do you mean?"]);
    await w.close();
  });

  test("a form with a secret question among others is one message whose reply is dropped", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      form(chat, [
        { id: "name", text: "Name?", freeText: true },
        { id: "key", text: "Key?", freeText: true, secret: true },
      ]),
    ];
    await sender.sync();
    expect(api.sent).toHaveLength(1);
    api.updates = [replyUpdate(481, 42, 555, "sk-secret-0892", 9_001)];
    await source.poll();
    expect(client.answers).toEqual([]);
    expect(allMessages(w.store, chat ?? "").map((message) => message.text)).toEqual(["hello"]);
    expect(readFileSync(telegramPendingPath(w.home), "utf8")).not.toContain("sk-secret-0892");
    await w.close();
  });
});

describe("the pending command", () => {
  test("lists an item from a plugin the pending setting does not list", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" }),
    ];

    const line = await sender.prepare(chat ?? "", true);
    expect(line).toBe("1 waiting");
    expect(api.sent).toHaveLength(0);

    await sender.show(555);
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]?.chatId).toBe(555);
    expect(api.sent[0]?.keyboard?.flat().map((button) => button.text)).toEqual(["merge"]);
    await w.close();
  });

  test("a count line that never comes sends its items at the deadline and lets the pass go", async () => {
    const waits = holdWaits();
    const { w, api, chat, client, sender } = await setup({ wait: waits.wait });
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];

    expect(await sender.prepare(chat ?? "", true)).toBe("1 waiting");
    expect(api.sent).toHaveLength(0);

    waits.fire();
    await api.until(() => api.sent.length === 1);
    expect(api.sent[0]?.chatId).toBe(555);

    // The pass is no longer held: the next item goes without another deadline.
    client.items.push(item({ runId: "d2", waitId: "w2", flow: "chat", prompt: "Run?", choices: ["allow"], object: `chat:${chat}` }));
    await sender.sync();
    expect(api.sent).toHaveLength(2);
    await w.close();
  });

  test("stopping lets a held count line go without sending its items", async () => {
    const waits = holdWaits();
    const { w, api, chat, client, sender } = await setup({ wait: waits.wait });
    const handle = sender.start();
    await handle.ready;
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];

    expect(await sender.prepare(chat ?? "", true)).toBe("1 waiting");
    await handle.stop();
    expect(api.sent).toHaveLength(0);
    await w.close();
  });

  test("says nothing is waiting and sends no message", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [];

    const line = await sender.prepare(chat ?? "", true);
    expect(line).toBe("nothing is waiting");
    await sender.show(555);
    expect(api.sent).toHaveLength(0);
    await w.close();
  });

  test("does not send an item that is already open in the chat again, and the count says so", async () => {
    const { w, api, chat, client, sender } = await setup();
    client.items = [
      item({ runId: "r1", waitId: "w1", flow: "chat", prompt: "Run?", choices: ["allow"], object: `chat:${chat}` }),
    ];
    await sender.sync();
    expect(api.sent).toHaveLength(1);

    const line = await sender.prepare(chat ?? "", true);
    expect(line).toBe("1 waiting; 1 already sent");
    await sender.show(555);
    expect(api.sent).toHaveLength(1);
    await w.close();
  });

  test("a tap and a reply on items it sent go through the existing answer paths", async () => {
    const { w, api, chat, client, sender, source } = await setup();
    client.items = [
      item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" }),
      item({ runId: "d2", object: "task:t2", actions: [ACT_REJECT], flow: "dev" }),
    ];
    await sender.prepare(chat ?? "", true);
    await sender.show(555);
    expect(api.sent).toHaveLength(2);
    const [mergeMessage, rejectMessage] = [api.sent[0], api.sent[1]];
    expect(mergeMessage?.keyboard?.flat().map((button) => button.text)).toEqual(["merge"]);
    expect(rejectMessage?.keyboard).toBeUndefined();

    api.updates = [tap(500, 42, 555, 9_001, "o:0")];
    await source.poll();
    expect(client.acts).toEqual([
      { name: "dev:merge", id: "task:t1", note: undefined, actor: { via: "telegram", id: "42" } },
    ]);

    api.updates = [replyUpdate(501, 42, 555, "not ready: tests fail", 9_002)];
    await source.poll();
    expect(client.acts).toEqual([
      { name: "dev:merge", id: "task:t1", note: undefined, actor: { via: "telegram", id: "42" } },
      { name: "dev:reject", id: "task:t2", note: "not ready: tests fail", actor: { via: "telegram", id: "42" } },
    ]);
    await w.close();
  });

  test("a /pending whose action fails after reading the items still sends them", async () => {
    const { w, api, chat, ctx, client, sender } = await setup();
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    const shown: number[] = [];
    const commands: CommandResponder = {
      greet: async () => false,
      command: async (): Promise<ChatCommand> => ({
        name: "pending",
        info: { plugin: "telegram", action: "pending", name: "telegram:pending", noteRequired: false, confirm: false },
      }),
      offer: async () => false,
      say: async () => {
        throw new Error("telegram is down");
      },
      handleCallback: async () => false,
      refresh: async () => undefined,
    };
    const pending: PendingResponder = {
      handleCallback: async () => false,
      handleReply: async () => false,
      show: async (target) => {
        shown.push(typeof target === "number" ? target : target.chatId);
        await sender.show(target);
      },
    };
    const failing: ClientApi = {
      ...ctx.client,
      act: async (name, id, options) => {
        if (name !== "chat:send") return ctx.client.act(name, id, options);
        // The source names the chat by its typed id; prepare takes its bare id.
        const chatId = id?.startsWith(`${CHAT_TYPE}:`) === true ? id.slice(CHAT_TYPE.length + 1) : id;
        // The command runs and holds the pass, then the act itself fails.
        await sender.prepare(chatId ?? "", true);
        throw new Error("the run log is full");
      },
    };
    const source = new TelegramSource({ ...ctx, client: failing }, { api, pending, commands });
    api.updates = [update(700, 42, 555, "/pending")];

    await source.poll();
    expect(shown).toEqual([555]);
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]?.keyboard?.flat().map((button) => button.text)).toEqual(["merge"]);
    await w.close();
  });

  test("a listed user's /pending runs the telegram action, then sends the prepared items", async () => {
    const root = await mkdtemp(join(tmpdir(), "telegram-pending-command-"));
    roots.push(root);
    const api = new FakeApi();
    api.ignoreOffset = false;
    const plugin = createTelegramPlugin({ api });
    const w = await createTelegramWorld({ root, users: [42], follow: true, plugins: [plugin] });
    const items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    const client: ClientApi = {
      list: (type, options) => w.ctx.client.list(type, options),
      get: (id) => w.ctx.client.get(id),
      section: (id, sectionId, cursor, options) => w.ctx.client.section(id, sectionId, cursor, options),
      events: () => w.ctx.client.events(),
      act: (name, id, options) => w.ctx.client.act(name, id, options),
      answer: (options) => w.ctx.client.answer(options),
      pending: async () => items,
    };
    const start = plugin.start;
    if (start === undefined) throw new Error("the plugin does not start");
    api.updates = [update(600, 42, 555, "hello"), update(601, 42, 555, "/pending")];
    const handle = await start({ ...w.ctx, client });
    await api.until(() => api.sent.some((request) => request.text === "1 waiting") && api.sent.some((request) => request.keyboard?.flat().some((button) => button.text === "merge") === true));

    const texts = api.sent.map((request) => request.text);
    const count = texts.indexOf("1 waiting");
    const card = texts.findIndex((text, index) => api.sent[index]?.keyboard?.flat().some((button) => button.text === "merge") === true && text.length > 0);
    expect(count).toBeGreaterThanOrEqual(0);
    expect(card).toBe(count + 1);
    expect(api.sent[card]?.keyboard?.flat().map((button) => button.text)).toEqual(["merge"]);

    await handle.stop();
    await w.close();
  });

  test("an unlisted user's /pending is dropped without a reply", async () => {
    const { w, api, client, source } = await setup();
    client.items = [item({ runId: "d1", object: "task:t1", actions: [ACT_MERGE], flow: "dev" })];
    api.updates = [update(602, 77, 555, "/pending")];
    await source.poll();
    expect(api.sent).toHaveLength(0);
    expect((await w.store.list(CHAT_TYPE)).objects).toHaveLength(1);
    await w.close();
  });
  test("two topics with the same message id answer their own item, by tap and by reply", async () => {
    const state: PendingState = {
      "r1//555:7": {
        runId: "r1",
        object: "task:t1",
        chatId: 555,
        threadId: 7,
        messageId: 9001,
        text: "Topic 7",
        options: [{ label: "merge", how: "act", action: "dev:merge" }],
        at: 1,
      },
      "r2//555:8": {
        runId: "r2",
        object: "task:t2",
        chatId: 555,
        threadId: 8,
        messageId: 9001,
        text: "Topic 8",
        options: [{ label: "merge", how: "act", action: "dev:merge" }],
        at: 1,
      },
      "r3//555:7": {
        runId: "r3",
        object: "task:t3",
        chatId: 555,
        threadId: 7,
        messageId: 9002,
        text: "Topic 7 note",
        options: [{ label: "merge", how: "act", action: "dev:merge", note: "optional" }],
        at: 1,
      },
      "r4//555:8": {
        runId: "r4",
        object: "task:t4",
        chatId: 555,
        threadId: 8,
        messageId: 9002,
        text: "Topic 8 note",
        options: [{ label: "merge", how: "act", action: "dev:merge", note: "optional" }],
        at: 1,
      },
    };
    const { w, api, client, source } = await setup({ state, wait: async () => undefined });

    api.updates = [tap(201, 42, 555, 9001, "o:0", 8)];
    await source.poll();
    expect(client.acts.map((act) => act.id)).toEqual(["task:t2"]);

    api.updates = [replyUpdate(202, 42, 555, "note for 8", 9002, 8)];
    await source.poll();
    expect(client.acts.at(-1)).toMatchObject({ id: "task:t4", note: "note for 8" });
    await w.close();
  });

  test("a pending item of a topic goes there, and its tap and reply answer it in that topic", async () => {
    const { w, api, client, sender, source } = await setup({ wait: async () => undefined });
    api.updates = [
      topicService(101, 42, 555, 7, "created", "Ideas"),
      update(102, 42, 555, "hello topic", "private", 7),
    ];
    await source.poll();
    api.sent.length = 0;
    const topic = (await w.store.list(CHAT_TYPE)).objects.find((object) =>
      chatData(object.data).channels.includes(telegramChannel(555, 7)),
    );
    if (topic === undefined) throw new Error("no topic chat was opened");

    client.items = [
      item({
        runId: "bot:t1",
        kind: "standing",
        prompt: "Merge?",
        object: "task:t1",
        actions: [ACT_MERGE],
        covers: [`chat:${topic.id}`],
      }),
    ];
    await sender.sync();
    expect(api.sent[0]).toMatchObject({ chatId: 555, messageThreadId: 7 });
    const card = 9_000 + api.sent.length;

    api.updates = [tap(201, 42, 555, card, "o:0", 7)];
    await source.poll();
    expect(client.acts.map((act) => act.name)).toEqual(["dev:merge"]);
    expect(api.edits.at(-1)?.text).toEndWith("answered: merge");

    client.items = [
      item({
        runId: "bot:t2",
        kind: "standing",
        prompt: "Reject?",
        object: "task:t2",
        actions: [ACT_REJECT],
        covers: [`chat:${topic.id}`],
      }),
    ];
    await sender.sync();
    const noted = 9_000 + api.sent.length;
    api.updates = [replyUpdate(202, 42, 555, "not this one", noted, 7)];
    await source.poll();
    expect(client.acts.at(-1)).toMatchObject({ name: "dev:reject", note: "not this one" });
    expect(api.edits.at(-1)?.text).toEndWith("answered: reject");
    await w.close();
  });

});
