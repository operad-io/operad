import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_TYPE, ENTRY_FACT, MESSAGE_FACT, chatData, chatRef, pendingMarkdown, withPending } from "@operad-io/chat";
import { Secret, type ClientApi, type JsonValue, type SectionOptions, type SourceContext, type ViewEvent } from "@operad-io/engine";
import { fakeClock, type FakeClock } from "@operad-io/engine/testing";
import {
  BotApiError,
  PROGRESS_INTERVAL_MS,
  ProgressSender,
  ReplySender,
  TelegramSource,
  TopicBindings,
  createBotApi,
  telegramProgress,
  telegramTargetsOf,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A client the test drives: the tail the transcript gives, and a way to wake the watcher. */
class ProgressClient implements ClientApi {
  tail: string | undefined;
  data: Readonly<Record<string, JsonValue>> | undefined;
  status: { readonly text: string; readonly since: number } | undefined;
  /** Whether the client says a run works; false unless a test says otherwise. */
  readonly running = new Map<string, boolean>();
  /** The `after` marks the progress side read with, in order. */
  readonly afters: (string | undefined)[] = [];
  /** Every object id the progress side asked the client about, in order. */
  readonly ids: string[] = [];
  private mark = 0;
  private wake: ((result: IteratorResult<ViewEvent>) => void) | undefined;
  private fail: ((error: unknown) => void) | undefined;
  private readonly queued: ViewEvent[] = [];
  private readonly views: TelegramWorld["views"];

  constructor(views: TelegramWorld["views"]) {
    this.views = views;
  }

  announce(id: string): void {
    this.announceEvent({ id });
  }

  announceEvent(event: ViewEvent): void {
    if (this.wake !== undefined) {
      const wake = this.wake;
      this.wake = undefined;
      this.fail = undefined;
      wake({ done: false, value: event });
    } else {
      this.queued.push(event);
    }
  }

  list: ClientApi["list"] = (type, options) => this.views.list(type, options);
  get: ClientApi["get"] = async (id) => {
    this.ids.push(id);
    const object = await this.views.get(id);
    const bare = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
    return { ...object, row: { ...object.row, running: this.running.get(bare) ?? false } };
  };

  section: ClientApi["section"] = async (id, sectionId, _cursor, options?: SectionOptions) => {
    this.ids.push(id);
    this.afters.push(options?.after);
    if (sectionId !== "transcript") return { markdown: "" };
    const mark = String(this.mark);
    this.mark += 1;
    return {
      markdown: "",
      mark,
      ...(this.tail === undefined ? {} : { tail: this.tail }),
      ...(this.status === undefined ? {} : { status: this.status }),
      ...(this.data === undefined ? {} : { data: this.data }),
    };
  };

  act: ClientApi["act"] = (name, id, options) => this.views.act(name, id, options);
  pending: ClientApi["pending"] = () => this.views.pending();
  answer: ClientApi["answer"] = (options) => this.views.answer(options);

  events(): AsyncIterable<ViewEvent> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const queued = this.queued.shift();
          if (queued !== undefined) return Promise.resolve({ done: false, value: queued });
          return new Promise<IteratorResult<ViewEvent>>((resolve, reject) => {
            this.wake = resolve;
            this.fail = reject;
          });
        },
        return: async () => {
          this.wake?.({ done: true, value: undefined });
          this.wake = undefined;
          this.fail = undefined;
          return { done: true, value: undefined };
        },
      }),
    };
  }
}

function clockWait(clock: FakeClock): (ms: number, signal: AbortSignal) => Promise<void> {
  return (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      let handle: unknown;
      const done = (): void => {
        if (handle !== undefined) clock.clearTimeout(handle);
        signal.removeEventListener("abort", done);
        resolve();
      };
      handle = clock.setTimeout(done, Math.max(0, ms));
      signal.addEventListener("abort", done, { once: true });
    });
}

interface Fixture {
  readonly w: TelegramWorld;
  readonly api: FakeApi;
  readonly chat: string;
  readonly client: ProgressClient;
  readonly clock: FakeClock;
  readonly replies: ReplySender;
  readonly progress: ProgressSender;
  readonly topics: TopicBindings;
  stopProgress(): Promise<void>;
  stop(): Promise<void>;
}

/** A world with one chat bound to Telegram chat 555, and a client the test drives. */
async function setup(
  makeWait?: (clock: FakeClock) => (ms: number, signal: AbortSignal) => Promise<void>,
  threadId?: number,
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "telegram-progress-"));
  roots.push(root);
  const w = await createTelegramWorld({ root, users: [42] });
  const api = new FakeApi();
  api.updates = [update(100, 42, 555, "hello", "private", threadId)];
  await new TelegramSource(w.ctx, { api }).poll();
  const chat = (await w.store.list(CHAT_TYPE)).objects[0]?.id;
  if (chat === undefined) throw new Error("no chat was opened");
  const client = new ProgressClient(w.views);
  const ctx: SourceContext = { ...w.ctx, client };
  const clock = fakeClock();
  const wait = makeWait?.(clock) ?? clockWait(clock);
  const topics = new TopicBindings(w.ctx);
  const replies = new ReplySender(ctx, { api, wait: clockWait(clock), topics });
  const progress = new ProgressSender(ctx, {
    api,
    replies,
    topics,
    clock: () => clock.now(),
    wait,
  });
  const handle = progress.start();
  await handle.ready;
  return {
    w,
    api,
    chat,
    client,
    clock,
    replies,
    progress,
    topics,
    stopProgress: () => handle.stop(),
    async stop() {
      await handle.stop();
      await w.close();
    },
  };
}

let counter = 0;

/** Records the reply the chat's user message waits for. */
async function appendReply(f: Fixture, text: string): Promise<void> {
  counter += 1;
  await f.w.ctx.facts.append({
    type: MESSAGE_FACT,
    object: chatRef(f.chat),
    data: {
      id: `m-progress-${counter}`,
      role: "assistant",
      from: { via: "agent", id: "default" },
      text,
      attachments: [],
      source: { kind: "agent", ref: null },
    },
  });
}

/** Records why the chat's reply failed. */
async function appendFailure(f: Fixture, text: string): Promise<void> {
  await f.w.ctx.facts.append({
    type: ENTRY_FACT,
    object: chatRef(f.chat),
    data: { runId: "run-progress-failure", kind: "failure", text },
  });
}

/** Records the reply the chat's user message waits for, carrying files. */
async function appendReplyWithFiles(
  f: Fixture,
  text: string,
  attachments: readonly { path: string; name: string; type: string; size: number }[],
): Promise<void> {
  counter += 1;
  await f.w.ctx.facts.append({
    type: MESSAGE_FACT,
    object: chatRef(f.chat),
    data: {
      id: `m-progress-${counter}`,
      role: "assistant",
      from: { via: "agent", id: "default" },
      text,
      attachments,
      source: { kind: "agent", ref: null },
    },
  });
}

/** Lets work already woken by a clock advance run before the next assertion. */
function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

describe("the progress message of a reply", () => {
  test("the Bot API client edits with markup and deletes a message", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });
    await api.editMessage({ chatId: 555, messageId: 7, text: "<b>x</b>", parseMode: "HTML" });
    await api.deleteMessage({ chatId: 555, messageId: 7 });
    expect(calls[0]?.url.endsWith("/editMessageText")).toBe(true);
    expect(calls[0]?.body).toMatchObject({ chat_id: 555, message_id: 7, text: "<b>x</b>", parse_mode: "HTML" });
    expect(calls[1]?.url.endsWith("/deleteMessage")).toBe(true);
    expect(calls[1]?.body).toEqual({ chat_id: 555, message_id: 7 });
  });

  test("a topic chat writes its progress into its thread", async () => {
    const f = await setup(undefined, 7);
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]).toMatchObject({ chatId: 555, messageThreadId: 7, text: "partial" });
    await f.stop();
  });

  test("a topic reported gone is not sent to again, even before a progress message exists", async () => {
    const f = await setup(undefined, 7);
    let attempts = 0;
    f.api.beforeSend = (request) => {
      if (request.messageThreadId !== 7) return;
      attempts += 1;
      throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
    };
    f.client.tail = "first";
    await f.progress.syncChat(f.chat);
    expect(attempts).toBe(1);

    for (let index = 0; index < 5; index += 1) {
      f.client.announceEvent({
        id: f.chat,
        type: "chat",
        section: "transcript",
        tail: `tail ${index}`,
        status: { text: "Running", since: 0 },
      });
    }
    await nextTurn();
    await f.progress.settled();
    expect(attempts).toBe(1);
    await f.stop();
  });

  test("a progress message in a gone topic is deleted at most once", async () => {
    const f = await setup(undefined, 7);
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const stored = await f.w.store.get(CHAT_TYPE, f.chat);
    const target = telegramTargetsOf(chatData(stored?.data ?? {}).channels)[0];
    if (target === undefined) throw new Error("the chat has no target");
    await f.topics.drop(target);
    f.clock.advance(PROGRESS_INTERVAL_MS);

    let deletes = 0;
    f.api.beforeDelete = () => {
      deletes += 1;
      throw new BotApiError("Bad Request: message to delete not found", { retryable: false, status: 400 });
    };
    const announce = (): void => {
      for (let index = 0; index < 5; index += 1) {
        f.client.announceEvent({
          id: f.chat,
          type: "chat",
          section: "transcript",
          tail: `tail ${index} ${deletes}`,
          status: { text: "Running", since: 0 },
        });
      }
    };
    announce();
    await nextTurn();
    await f.progress.settled();
    expect(deletes).toBe(1);
    // A later wake is past the throttle: only forgetting the message keeps it at one.
    f.clock.advance(PROGRESS_INTERVAL_MS * 2);
    announce();
    await nextTurn();
    await f.progress.settled();
    expect(deletes).toBe(1);
    const log = await Bun.file(f.w.ctx.logger.path).text();
    expect(log.match(/could not delete the progress message/g)).toHaveLength(1);
    await f.stop();
  });

  test("nothing is sent before the first text, and an unfinished code fence is closed", async () => {
    const f = await setup();
    await f.progress.syncChat(f.chat);
    expect(f.api.sent).toHaveLength(0);
    expect(f.api.edits).toHaveLength(0);

    f.client.tail = "```ts\nconst open = true;";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]).toMatchObject({ chatId: 555, parseMode: "HTML" });
    expect(f.api.sent[0]?.text).toContain("<pre><code>");
    expect(f.api.sent[0]?.text).toContain("const open = true;");
    expect(f.api.sent[0]?.text).toContain("</code></pre>");
    await f.stop();
  });

  test("edits are at most one per two seconds, carry the newest tail, and skip an unchanged text", async () => {
    const f = await setup();
    f.client.tail = "first";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent.map((request) => request.text)).toEqual(["first"]);
    expect(f.client.afters[0]).toBeUndefined();

    f.client.tail = "second";
    await f.progress.syncChat(f.chat);
    f.client.tail = "third";
    await f.progress.syncChat(f.chat);
    expect(f.api.edits).toHaveLength(0);
    // Inside the two-second window the tail is not even read.
    expect(f.client.afters).toHaveLength(1);

    f.clock.advance(PROGRESS_INTERVAL_MS - 1);
    await nextTurn();
    expect(f.api.edits).toHaveLength(0);

    f.clock.advance(1);
    await f.api.until(() => f.api.edits.length >= 1);
    expect(f.api.edits).toHaveLength(1);
    expect(f.api.edits[0]?.text).toBe("third");
    expect(f.client.afters.at(-1)).toBe("0");

    // The same text again, after the interval, is still not an edit.
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.progress.syncChat(f.chat);
    await nextTurn();
    expect(f.api.edits).toHaveLength(1);

    f.client.tail = "fourth";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.edits.length >= 2);
    expect(f.api.edits[1]?.text).toBe("fourth");
    await f.stop();
  });

  test("a live tail is shown from the event itself without reading the section", async () => {
    const f = await setup();
    f.client.announceEvent({
      id: f.chat,
      type: "chat",
      section: "transcript",
      tail: "from the event",
      status: { text: "Running", since: 0 },
    });
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]?.text).toBe("from the event\n\nRunning · &lt;1s");
    expect(f.client.afters).toHaveLength(0);
    await f.stop();
  });

  test("what waits in the chat is not progress: it goes as its own message with buttons", async () => {
    const f = await setup();
    const waiting = [{ object: "bot-proposal:p-1", title: "Skill brain", actions: ["bot:approve"] }];
    // A read and a live tail that hold only the waiting item show nothing.
    f.client.tail = pendingMarkdown(waiting);
    f.client.data = { pending: waiting };
    await f.progress.syncChat(f.chat);
    f.client.announceEvent({ id: f.chat, type: "chat", section: "transcript", tail: pendingMarkdown(waiting), data: { pending: waiting } });
    await nextTurn();
    await f.progress.settled();
    expect(f.api.sent).toEqual([]);

    f.client.announceEvent({
      id: f.chat,
      type: "chat",
      section: "transcript",
      tail: withPending("the text being written", waiting) ?? "",
      data: { pending: waiting },
    });
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]?.text).toBe("the text being written");
    await f.stop();
  });

  test("a stored change inside the two-second window reads nothing", async () => {
    const f = await setup();
    f.client.tail = "first";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);

    let facts = 0;
    const store = f.w.store;
    const original = store.facts.bind(store);
    store.facts = ((object: Parameters<typeof original>[0], options?: Parameters<typeof original>[1]) => {
      facts += 1;
      return original(object, options);
    }) as typeof store.facts;

    f.client.tail = "second";
    f.client.announce(f.chat);
    await nextTurn();
    await f.progress.settled();
    expect(f.api.edits).toHaveLength(0);
    expect(f.client.afters).toHaveLength(1);
    expect(facts).toBe(0);
    store.facts = original as typeof store.facts;
    await f.stop();
  });

  test("a live tail of a chat that is not bound does not read the chat again", async () => {
    const f = await setup();
    let reads = 0;
    const store = f.w.store;
    const original = store.get.bind(store);
    store.get = ((type: string, id: string) => {
      if (type === CHAT_TYPE) reads += 1;
      return original(type, id);
    }) as typeof store.get;
    f.client.announceEvent({ id: "not-a-chat", section: "transcript", tail: "writing" });
    await nextTurn();
    f.client.announceEvent({ id: "not-a-chat", section: "transcript", tail: "writing more" });
    await nextTurn();
    await f.progress.settled();
    expect(reads).toBe(1);
    store.get = original as typeof store.get;
    await f.stop();
  });

  test("a chat that is not bound creates no progress entry", async () => {
    const f = await setup();
    await f.progress.syncChat("not-a-chat");
    const chats = (f.progress as unknown as { chats: Map<string, unknown> }).chats;
    expect(chats.has("not-a-chat")).toBe(false);
    await f.stop();
  });

  test("the progress message exists from the first status and ends with its line", async () => {
    const f = await setup();
    f.client.status = { text: "Starting", since: 0 };
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]?.text).toBe("Starting · &lt;1s");
    await f.stop();
  });

  test("the status line comes after the tail and its elapsed time follows the clock", async () => {
    const f = await setup();
    f.client.tail = "partial";
    f.client.status = { text: "Running Bash", since: 0 };
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    expect(f.api.sent[0]?.text).toBe("partial\n\nRunning Bash · &lt;1s");

    f.clock.advance(PROGRESS_INTERVAL_MS);
    f.client.status = { text: "Thinking", since: 1_000 };
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.edits.length >= 1);
    expect(f.api.edits[0]?.text).toBe("partial\n\nThinking · 1s");
    await f.stop();
  });

  test("a long tail shows its end within Telegram's limit", async () => {
    const f = await setup();
    f.client.tail = `BEGIN ${"x".repeat(12_000)} END`;
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const text = f.api.sent[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("END");
    expect(text).not.toContain("BEGIN");
    await f.stop();
  });

  test("a 429 waits the retry_after Telegram asked and the edit still lands", async () => {
    const waits: number[] = [];
    let retried: (() => void) | undefined;
    const reached = new Promise<void>((resolve) => {
      retried = resolve;
    });
    const f = await setup((clock) => (ms, signal) => {
      waits.push(ms);
      if (ms > PROGRESS_INTERVAL_MS) retried?.();
      return clockWait(clock)(ms, signal);
    });
    f.client.tail = "first";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);

    f.api.beforeEdit = (_request, count) => {
      if (count === 1) throw new BotApiError("slow down", { retryable: true, retryAfterSecs: 7 });
    };
    f.client.tail = "second";
    await f.progress.syncChat(f.chat);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await Promise.race([reached, f.progress.settled()]);
    expect(waits.filter((ms) => ms > PROGRESS_INTERVAL_MS)).toEqual([7_000]);
    expect(f.api.edits).toHaveLength(0);

    f.clock.advance(7_000);
    await f.api.until(() => f.api.edits.length >= 1);
    expect(f.api.edits[0]?.text).toBe("second");
    await f.stop();
  });

  test("the final reply is a new message and the progress message goes as it does", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    await appendReply(f, "the answer");
    f.clock.advance(PROGRESS_INTERVAL_MS);
    f.client.announce(f.chat);
    await f.api.until(() => f.api.sent.some((request) => request.text === "the answer") && f.api.deleted.length >= 1);
    expect(f.api.sent.map((request) => request.text)).toEqual(["partial", "the answer"]);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    await f.stop();
  });

  test("the progress message goes before the final reply's files are uploaded", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    const path = join(f.w.root, "report.pdf");
    await writeFile(path, "a report");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.api.beforeFile = async () => {
      started();
      await held;
    };
    await appendReplyWithFiles(f, "the answer", [{ path, name: "report.pdf", type: "application/pdf", size: 8 }]);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    f.client.announce(f.chat);
    await began;

    // The final text is up and its file is still uploading: the progress message is gone.
    expect(f.api.sent.map((request) => request.text)).toContain("the answer");
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    release();
    await f.api.until(() => f.api.sentFiles.length >= 1);
    await f.stop();
  });

  test("the progress message goes before the files upload when the reply side is told first", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    const path = join(f.w.root, "report.pdf");
    await writeFile(path, "a report");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.api.beforeFile = async () => {
      started();
      await held;
    };
    await appendReplyWithFiles(f, "the answer", [{ path, name: "report.pdf", type: "application/pdf", size: 8 }]);

    f.clock.advance(PROGRESS_INTERVAL_MS);
    // The plugin tells the reply side first, then the progress side for a stored change.
    f.replies.handleEvent({ id: f.chat });
    f.progress.handleEvent({ id: f.chat });
    await began;

    // The file upload is held; the progress message must already be gone.
    await f.api.until(() => f.api.deleted.length >= 1);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    release();
    await f.api.until(() => f.api.sentFiles.length >= 1);
    await f.stop();
  });

  test("a failed reply sends its failure line as a new message, then deletes the progress message", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    await f.progress.settled();
    const progressId = 9_000 + f.api.sent.length;

    await appendFailure(f, "The reply failed: boom");
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.progress.syncChat(f.chat);
    expect(f.api.sent.map((request) => request.text)).toEqual(["partial", "The reply failed: boom"]);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    // A look left for the interval must not bring the progress message back.
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await nextTurn();
    expect(f.api.sent.map((request) => request.text)).toEqual(["partial", "The reply failed: boom"]);
    await f.stop();
  });

  test("a stopped reply deletes the progress message once the client says the run ended", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    // The tail is gone, but the run still works: the progress message stays.
    f.client.tail = undefined;
    f.client.running.set(f.chat, true);
    await f.progress.syncChat(f.chat);
    expect(f.api.deleted).toHaveLength(0);

    f.client.running.set(f.chat, false);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.progress.syncChat(f.chat);
    expect(f.api.sent).toHaveLength(1);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    await f.stop();
  });

  test("reads its chat by the typed id even when another type holds the same id", async () => {
    const f = await setup();
    await f.w.store.put("bot-tidy", f.chat, {}, "test");
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);

    // The tail is gone, but the run still works: this reads the row by id.
    f.client.tail = undefined;
    f.client.running.set(f.chat, true);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.progress.syncChat(f.chat);
    expect(f.api.deleted).toHaveLength(0);
    expect(f.client.ids.length).toBeGreaterThanOrEqual(2);
    expect(f.client.ids.every((id) => id === `chat:${f.chat}`)).toBe(true);
    await f.stop();
  });

  test("a cancelled run deletes the progress message without another event", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    // The run is cancelled and sends no event: only the interval looks again.
    f.client.tail = undefined;
    f.client.running.set(f.chat, false);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.api.until(() => f.api.deleted.length >= 1);
    expect(f.api.sent).toHaveLength(1);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    await f.stop();
  });

  test("a failed edit is logged and the final reply still goes out, then the progress message goes", async () => {
    const f = await setup();
    f.client.tail = "partial";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;

    f.api.beforeEdit = () => {
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false });
    };
    f.client.tail = "changed";
    await f.progress.syncChat(f.chat);
    f.clock.advance(PROGRESS_INTERVAL_MS);
    await f.progress.settled();
    expect(f.api.editAttempts).toBe(1);
    expect(f.api.edits).toHaveLength(0);
    expect(f.api.deleted).toHaveLength(0);

    await appendReply(f, "the answer");
    f.clock.advance(PROGRESS_INTERVAL_MS);
    f.client.announce(f.chat);
    await f.api.until(() => f.api.sent.some((request) => request.text === "the answer") && f.api.deleted.length >= 1);
    expect(f.api.sent.map((request) => request.text)).toEqual(["partial", "the answer"]);
    expect(f.api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    await f.stop();
  });

  test("a restart deletes a progress message a killed serve left behind", async () => {
    const f = await setup();
    f.client.tail = "still writing";
    await f.progress.syncChat(f.chat);
    await f.api.until(() => f.api.sent.length >= 1);
    const progressId = 9_000 + f.api.sent.length;
    await f.stopProgress();

    const api = new FakeApi();
    const clock = fakeClock();
    const again = new ProgressSender(f.w.ctx, {
      api,
      replies: f.replies,
      clock: () => clock.now(),
      wait: clockWait(clock),
    });
    const handle = again.start();
    await handle.ready;
    expect(api.deleted[0]).toMatchObject({ chatId: 555, messageId: progressId });
    await handle.stop();
    await f.w.close();
  });
});

describe("the tail a progress message shows", () => {
  test("a tail longer than Telegram takes is reduced to its end, with its fences closed", () => {
    const body = Array.from({ length: 600 }, (_, index) => `line ${index} of ${"x".repeat(40)}`).join("\n");
    const chunk = telegramProgress(`\`\`\`ts\n${body}\n\`\`\`\nstill open`);
    if (chunk === undefined) throw new Error("no progress chunk");
    expect(chunk.html.length).toBeLessThanOrEqual(4096);
    expect(chunk.html).toContain("still open");
    expect(chunk.html.split("<pre>").length).toBe(chunk.html.split("</pre>").length);
  });
});
