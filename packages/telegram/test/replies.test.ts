import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHAT_TYPE,
  ENTRY_FACT,
  MESSAGE_FACT,
  chatRef,
  deliverResult,
  PRIVATE_FACT,
} from "@operad-io/chat";
import { Secret, type ClientApi, type SourceContext, type ViewEvent } from "@operad-io/engine";
import {
  BotApiError,
  PHOTO_LIMIT_BYTES,
  ReplySender,
  SENT_STATE_MARGIN_MS,
  TelegramSource,
  createBotApi,
  markdownToTelegramHtml,
  readSent,
  splitMarkdown,
  telegramCaption,
  telegramChunks,
  writeSent,
} from "../src/index.ts";
import { FakeApi, createTelegramWorld, update, type TelegramWorld } from "./support.ts";

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A world with one chat bound to Telegram chat 555 by a message from user 42. */
async function bound(follow = false): Promise<{ w: TelegramWorld; chat: string }> {
  const root = await mkdtemp(join(tmpdir(), "telegram-replies-"));
  roots.push(root);
  const w = await createTelegramWorld({ root, users: [42], follow });
  const api = new FakeApi();
  api.updates = [update(100, 42, 555, "hello")];
  await new TelegramSource(w.ctx, { api }).poll();
  const chat = (await w.store.list(CHAT_TYPE)).objects[0];
  if (chat === undefined) throw new Error("no chat was opened");
  return { w, chat: chat.id };
}

let counter = 0;
async function reply(
  w: TelegramWorld,
  chat: string,
  text: string,
  role: "assistant" | "user" = "assistant",
  extra: Record<string, unknown> = {},
): Promise<void> {
  counter += 1;
  await w.ctx.facts.append({
    type: MESSAGE_FACT,
    object: chatRef(chat),
    data: {
      id: `m-test-${counter}`,
      role,
      from: { via: "agent", id: "default" },
      text,
      attachments: [],
      source: { kind: "agent", ref: null },
      ...extra,
    },
  });
}

async function failure(w: TelegramWorld, chat: string, text: string): Promise<void> {
  await w.ctx.facts.append({
    type: ENTRY_FACT,
    object: chatRef(chat),
    data: { runId: "run-failure", kind: "failure", text },
  });
}

/** One file of a reply, written under the world's root so the reply sender can read it. */
async function attached(
  w: TelegramWorld,
  name: string,
  data: string | Uint8Array,
  type: string,
  caption?: string,
): Promise<{ path: string; name: string; type: string; size: number; caption?: string }> {
  const path = join(w.root, name);
  await writeFile(path, data);
  return {
    path,
    name,
    type,
    size: typeof data === "string" ? Buffer.byteLength(data) : data.byteLength,
    ...(caption === undefined ? {} : { caption }),
  };
}

/** The `send_failed` events the plugin recorded, with the summary each carries. */
async function failedEvents(w: TelegramWorld): Promise<{ key: string; object: string | undefined; summary: string }[]> {
  const found: { key: string; object: string | undefined; summary: string }[] = [];
  for await (const input of w.log.readInputs()) {
    if (input.source !== "telegram" || !input.sourceKey.startsWith("send_failed:")) continue;
    const payload = input.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) continue;
    const file = payload.summaryFile;
    found.push({
      key: input.sourceKey,
      object: typeof payload.object === "string" ? payload.object : undefined,
      summary: typeof file === "string" ? readFileSync(file, "utf8") : "",
    });
  }
  return found;
}

/** The type of every fact of a chat, in order. */
function chatFactTypes(w: TelegramWorld, chat: string): string[] {
  return w.store.facts(chatRef(chat), { limit: 500 }).facts.map((fact) => fact.type);
}

const never = (): Promise<void> => new Promise(() => undefined);
const instant = async (): Promise<void> => undefined;

/** A client the test wakes with an event, delegating everything else to the real views. */
class EventClient implements ClientApi {
  private wake: ((result: IteratorResult<ViewEvent>) => void) | undefined;
  private readonly queued: ViewEvent[] = [];
  private readonly views: TelegramWorld["views"];

  constructor(views: TelegramWorld["views"]) {
    this.views = views;
  }

  announce(event: ViewEvent): void {
    if (this.wake !== undefined) {
      const wake = this.wake;
      this.wake = undefined;
      wake({ done: false, value: event });
    } else {
      this.queued.push(event);
    }
  }

  list: ClientApi["list"] = (type, options) => this.views.list(type, options);

  get: ClientApi["get"] = (id) => this.views.get(id);

  section: ClientApi["section"] = (id, sectionId, cursor, options) =>
    this.views.section(id, sectionId, cursor, options);

  events(): AsyncIterable<ViewEvent> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const queued = this.queued.shift();
          if (queued !== undefined) return Promise.resolve({ done: false, value: queued });
          return new Promise<IteratorResult<ViewEvent>>((resolve) => {
            this.wake = resolve;
          });
        },
        return: async () => {
          this.wake?.({ done: true, value: undefined });
          this.wake = undefined;
          return { done: true, value: undefined };
        },
      }),
    };
  }

  act: ClientApi["act"] = (name, id, options) => this.views.act(name, id, options);

  pending: ClientApi["pending"] = () => this.views.pending();

  answer: ClientApi["answer"] = (options) => this.views.answer(options);
}

/** Lets work already woken by an event run before the next assertion. */
function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function sender(w: TelegramWorld, api: FakeApi, wait: (ms: number, signal: AbortSignal) => Promise<void> = instant) {
  return new ReplySender(w.ctx, { api, wait, retry: { attempts: 4, baseMs: 100, maxMs: 1_000 } });
}

describe("the markdown a reply is reduced to", () => {
  test("emphasis, code, links and headings become Telegram HTML and everything is escaped", () => {
    const html = markdownToTelegramHtml(
      "# Title\n**bold** and *it* and `a<b` and [site](https://x.test/?a=1&b=2)\n- one\n```ts\nif (a < b) {}\n```\n<script>",
    );
    expect(html).toBe(
      [
        "<b>Title</b>",
        '<b>bold</b> and <i>it</i> and <code>a&lt;b</code> and <a href="https://x.test/?a=1&amp;b=2">site</a>',
        "• one",
        "<pre><code>if (a &lt; b) {}</code></pre>",
        "&lt;script&gt;",
      ].join("\n"),
    );
  });

  test("a link that is not http leaves only its label, and a table stays plain text", () => {
    expect(markdownToTelegramHtml("[x](javascript:evil)")).toBe("x");
    expect(markdownToTelegramHtml("| a | b |\n|---|---|")).toBe("| a | b |\n|---|---|");
  });

  test("a long reply is split inside the limit, and a code fence is closed and reopened", () => {
    const body = Array.from({ length: 400 }, (_, index) => `line ${index} of code`).join("\n");
    const chunks = telegramChunks(`intro\n\`\`\`ts\n${body}\n\`\`\`\nafter`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.html.length).toBeLessThanOrEqual(4096);
      expect(chunk.html.split("<pre>").length).toBe(chunk.html.split("</pre>").length);
    }
    const joined = chunks.map((chunk) => chunk.html).join("\n");
    expect(joined).toContain("line 0 of code");
    expect(joined).toContain("line 399 of code");
    expect(joined.trimEnd().endsWith("after")).toBe(true);
  });

  test("every piece of a split reply has its code fences closed", () => {
    const body = Array.from({ length: 400 }, (_, index) => `line ${index}`).join("\n");
    const pieces = splitMarkdown(`\`\`\`ts\n${body}\n\`\`\``, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.split("\n").filter((line) => line.startsWith("```")).length % 2).toBe(0);
    }
  });

  test("__x__ is bold only as a whole word, so a dunder name keeps its underscores", () => {
    expect(markdownToTelegramHtml("see __init__.py and __really__ now")).toBe("see __init__.py and <b>really</b> now");
    expect(markdownToTelegramHtml("a__b__c")).toBe("a__b__c");
  });

  test("a fence line with an info string inside a fence does not close it when a reply is split", () => {
    const body = Array.from({ length: 300 }, (_, index) => (index === 150 ? "```py" : `line ${index}`)).join("\n");
    const pieces = splitMarkdown(`\`\`\`\n${body}\n\`\`\``, 1000);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.startsWith("```")).toBe(true);
      expect(piece.trimEnd().endsWith("```")).toBe(true);
    }
  });

  test("a long line is never cut inside a surrogate pair", () => {
    const pieces = splitMarkdown("😀".repeat(3_000), 101);
    for (const piece of pieces) {
      expect(piece.length % 2).toBe(0);
      expect(piece).toBe(piece.toWellFormed());
    }
    expect(pieces.join("")).toBe("😀".repeat(3_000));
  });

  test("a single line longer than the limit and text that grows when escaped still fit", () => {
    expect(splitMarkdown("x".repeat(10_000), 3500).every((piece) => piece.length <= 3500)).toBe(true);
    const chunks = telegramChunks("&".repeat(9_000));
    expect(chunks.every((chunk) => chunk.html.length <= 4096)).toBe(true);
    expect(chunks.map((chunk) => chunk.html.replaceAll("&amp;", "&")).join("")).toBe("&".repeat(9_000));
  });
});

describe("sending a reply", () => {
  test("a new assistant reply is sent once to the bound Telegram chat, and a restart does not resend it", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await reply(w, chat, "the **answer**");
    await reply(w, chat, "a user line", "user");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]).toMatchObject({ chatId: 555, text: "the <b>answer</b>", parseMode: "HTML" });
    expect(readSent(w.home)?.sent[`${chat}/m-test-${counter - 1}`]).toMatchObject({ done: true, chunks: 1 });

    await sender(w, api).sweepAll();
    await sender(w, api).sweepChat(chat);
    expect(api.sent).toHaveLength(1);

    await reply(w, chat, "second");
    await sender(w, api).sweepChat(chat);
    expect(api.sent.map((request) => request.text)).toEqual(["the <b>answer</b>", "second"]);
    await w.close();
  });

  test("a reply that saved to memory ends with that line, and the notes it used are not sent", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await reply(w, chat, "noted", "assistant", {
      memory: { wrote: [{ file: "memory/topics/tea.md", summary: "Likes tea" }], used: ["memory/index.md"] },
    });
    await reply(w, chat, "only read", "assistant", { memory: { wrote: [], used: ["memory/index.md"] } });
    await sender(w, api).sweepAll();
    expect(api.sent.map((request) => request.text)).toEqual([
      "noted\n\nSaved to memory: memory/topics/tea.md (Likes tea)",
      "only read",
    ]);
    await w.close();
  });

  test("a routine's delivered result is sent to the bound chat once, under its header", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await deliverResult(w.ctx, chat, {
      routine: "Morning news",
      runId: "R-0001",
      summary: "short",
      text: "Three items today.",
      from: { via: "bot", id: "Morning news" },
    });
    await deliverResult(w.ctx, chat, {
      routine: "Backup",
      runId: "R-0002",
      summary: "boom",
      text: "disk full",
      failed: true,
      from: { via: "bot", id: "Backup" },
    });
    await sender(w, api).sweepAll();
    await sender(w, api).sweepChat(chat);
    expect(api.sent.map((request) => request.text)).toEqual([
      "<b>Routine · Morning news</b>\n\nThree items today.",
      "<b>Routine · Backup · failed</b>\n\ndisk full",
    ]);
    await w.close();
  });

  test("a recap on return is sent once, as one message", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await w.ctx.facts.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      data: {
        id: "recap-1",
        role: "recap",
        from: { via: "chat", id: "recap" },
        text: "While you were away (6 h):\n- Routine results: Morning news",
        attachments: [],
        source: { kind: "chat", ref: null },
      },
    });
    await sender(w, api).sweepAll();
    await sender(w, api).sweepChat(chat);
    expect(api.sent.map((request) => request.text)).toEqual(["While you were away (6 h):\n• Routine results: Morning news"]);
    await w.close();
  });

  test("a stretch that is not remembered sends a line when another client starts and ends it, and none for Telegram's own command", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await w.ctx.facts.append({ type: PRIVATE_FACT, object: chatRef(chat), data: { on: true, by: { via: "tui", id: "me" } } });
    await w.ctx.facts.append({ type: PRIVATE_FACT, object: chatRef(chat), data: { on: false, by: { via: "tui", id: "me" } } });
    await w.ctx.facts.append({ type: PRIVATE_FACT, object: chatRef(chat), data: { on: true, by: { via: "telegram", id: "42" } } });
    await sender(w, api).sweepChat(chat);
    await sender(w, api).sweepChat(chat);
    expect(api.sent).toHaveLength(2);
    expect(api.sent[0]?.text).toBe(
      "Not remembered / 不记入记忆: on. Messages from here stay in this chat but are not saved to memory or search. Send /private again to end it.",
    );
    expect(api.sent[1]?.text).toBe(
      "Not remembered / 不记入记忆: off. What you sent meanwhile was not saved, but this chat may still recall it. Send /new to start clean.",
    );
    await w.close();
  });

  test("a failed reply is sent once as a message, in order with the replies", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    await reply(w, chat, "the answer");
    await failure(w, chat, "The reply failed: 429: usage limit reached");
    await sender(w, api).sweepAll();
    expect(api.sent.map((request) => request.text)).toEqual([
      "the answer",
      "The reply failed: 429: usage limit reached",
    ]);

    await sender(w, api).sweepAll();
    await sender(w, api).sweepChat(chat);
    expect(api.sent).toHaveLength(2);
    await w.close();
  });

  test("a reply is sent when the client's events name the chat, and stop ends the watch", async () => {
    const { w, chat } = await bound(true);
    const api = new FakeApi();
    let arrived: (() => void) | undefined;
    const got = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    api.beforeSend = () => arrived?.();
    const handle = sender(w, api).start();
    // The startup sweep is over, so only the event can bring this reply.
    await handle.ready;
    await reply(w, chat, "from the event");
    await got;
    expect(api.sent.map((request) => request.text)).toEqual(["from the event"]);
    await handle.stop();
    await w.close();
  });

  test("an unrelated stored change and a live tail read nothing", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const client = new EventClient(w.views);
    const ctx: SourceContext = { ...w.ctx, client };
    const watcher = new ReplySender(ctx, { api, wait: instant });
    const handle = watcher.start();
    await handle.ready;
    await nextTurn();
    await nextTurn();

    let reads = 0;
    const original = w.store.get.bind(w.store);
    w.store.get = ((type: string, id: string) => {
      reads += 1;
      return original(type, id);
    }) as typeof w.store.get;

    client.announce({ id: "task:t1", type: "task" });
    await nextTurn();
    expect(reads).toBe(0);

    client.announce({ id: chat, type: "chat", section: "transcript", tail: "writing" });
    await nextTurn();
    expect(reads).toBe(0);

    w.store.get = original as typeof w.store.get;
    await handle.stop();
    await w.close();
  });

  test("a chat not bound to Telegram and a reply older than the first start send nothing", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const opened = await w.views.act("bot:chat", "default", { args: { title: "app only" }, actor: { via: "cli", id: "me" } });
    const other = opened.opens?.slice("chat:".length);
    if (other === undefined) throw new Error("no chat");
    await reply(w, other, "for the app");
    const late = sender(w, api);
    await late.sweepAll();
    expect(api.sent).toHaveLength(0);

    // A message recorded before the reply side first ran is not new.
    const root = await mkdtemp(join(tmpdir(), "telegram-replies-"));
    roots.push(root);
    const old = await createTelegramWorld({ root, users: [42], clock: () => 1_000 });
    const feed = new FakeApi();
    feed.updates = [update(1, 42, 555, "hi")];
    await new TelegramSource(old.ctx, { api: feed }).poll();
    const oldChat = (await old.store.list(CHAT_TYPE)).objects[0]?.id;
    if (oldChat === undefined) throw new Error("no chat");
    await reply(old, oldChat, "from before");
    const fresh = new ReplySender(old.ctx, { api, clock: () => 5_000, wait: instant });
    await fresh.sweepAll();
    expect(api.sent).toHaveLength(0);
    expect(chat.length).toBeGreaterThan(0);
    await old.close();
    await w.close();
  });

  test("a long reply goes out as several messages in order, each within Telegram's limit", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const text = Array.from({ length: 300 }, (_, index) => `paragraph ${index} ${"word ".repeat(20)}`).join("\n\n");
    await reply(w, chat, text);
    await sender(w, api).sweepAll();
    expect(api.sent.length).toBeGreaterThan(2);
    for (const request of api.sent) expect(request.text.length).toBeLessThanOrEqual(4096);
    const all = api.sent.map((request) => request.text).join("\n");
    expect(all.indexOf("paragraph 0 ")).toBeLessThan(all.indexOf("paragraph 299 "));
    await w.close();
  });

  test("markup Telegram cannot read is sent again as plain text", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeSend = (request) => {
      if (request.parseMode === "HTML") {
        throw new BotApiError("can't parse entities", { retryable: false, badMarkup: true });
      }
    };
    await reply(w, chat, "**odd**");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]).toMatchObject({ text: "**odd**" });
    expect(api.sent[0]?.parseMode).toBeUndefined();
    await w.close();
  });
});

  test("a burst of events queues at most one sweep of a chat", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    let reads = 0;
    const original = w.store.get.bind(w.store);
    w.store.get = ((type: string, id: string) => {
      reads += 1;
      return original(type, id);
    }) as typeof w.store.get;
    const watcher = sender(w, api);
    await Promise.all(Array.from({ length: 10 }, () => watcher.sweepChat(chat)));
    expect(reads).toBe(1);
    w.store.get = original as typeof w.store.get;
    await w.close();
  });

describe("the files a reply or a delivery carries", () => {
  test("follow the text in order: an image up to 10 MB as a photo, anything else as a document, the caption plain text cut to 1024", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const png = await attached(w, "chart.png", new Uint8Array([1, 2, 3]), "image/png", "the **chart**");
    const jpeg = await attached(w, "photo.jpg", new Uint8Array([4]), "image/jpeg");
    const webp = await attached(w, "drawing.webp", new Uint8Array([5]), "image/webp");
    const pdf = await attached(w, "report.pdf", "a report", "application/pdf");
    const big = await attached(w, "huge.png", new Uint8Array(PHOTO_LIMIT_BYTES + 1), "image/png");
    const long = "c".repeat(1_100);
    const captioned = await attached(w, "long.png", new Uint8Array([6]), "image/png", long);
    await reply(w, chat, "here **they** are", "assistant", {
      attachments: [png, jpeg, webp, pdf, big, captioned],
    });
    await sender(w, api).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual(["here <b>they</b> are"]);
    expect(api.sentFiles.map((sent) => [sent.method, sent.request.name])).toEqual([
      ["sendPhoto", "chart.png"],
      ["sendPhoto", "photo.jpg"],
      ["sendPhoto", "drawing.webp"],
      ["sendDocument", "report.pdf"],
      ["sendDocument", "huge.png"],
      ["sendPhoto", "long.png"],
    ]);
    expect(api.sentFiles.map((sent) => sent.request.caption)).toEqual([
      "the **chart**",
      undefined,
      undefined,
      undefined,
      undefined,
      long.slice(0, 1_024),
    ]);
    expect(readSent(w.home)?.sent[`${chat}/m-test-${counter}`]?.files).toBe(6);

    // A second sweep sends neither the text nor a file again.
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sentFiles).toHaveLength(6);
    await w.close();
  });

  test("a reply with files and no text sends the files alone", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const png = await attached(w, "only.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "", "assistant", { attachments: [png] });
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(0);
    expect(api.sentFiles.map((sent) => [sent.method, sent.request.name])).toEqual([["sendPhoto", "only.png"]]);
    await w.close();
  });

  test("a photo Telegram refuses with a 400 is sent once more as a document; a refusal that cannot change is not", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const attempts: string[] = [];
    api.beforeFile = (method) => {
      attempts.push(method);
      if (method === "sendPhoto") {
        throw new BotApiError("Bad Request: PHOTO_INVALID_DIMENSIONS", { retryable: false, status: 400 });
      }
    };
    const png = await attached(w, "odd.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "", "assistant", { attachments: [png] });
    await sender(w, api).sweepAll();
    expect(attempts).toEqual(["sendPhoto", "sendDocument"]);
    expect(api.sentFiles.map((sent) => sent.method)).toEqual(["sendDocument"]);
    // The line is for a refusal, never for the photo that then went as a document.
    expect(api.sent).toHaveLength(0);

    const blocked = new FakeApi();
    const refused: string[] = [];
    blocked.beforeFile = (method) => {
      refused.push(method);
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false, status: 403 });
    };
    await reply(w, chat, "", "assistant", { attachments: [png] });
    await sender(w, blocked).sweepAll();
    expect(refused).toEqual(["sendPhoto"]);
    expect(blocked.sent.map((request) => request.text)).toEqual(["odd.png could not be sent."]);
    await w.close();
  });

  test("a file send that can be retried is tried again after the waits the clock gives, and waits as long as Telegram asked", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeFile = (_method, _request, count) => {
      if (count === 1) throw new BotApiError("busy", { retryable: true, status: 500 });
      if (count === 2) throw new BotApiError("slow down", { retryable: true, retryAfterSecs: 7 });
    };
    const png = await attached(w, "eventually.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "", "assistant", { attachments: [png] });
    const waits: number[] = [];
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([100, 7_000]);
    expect(api.sentFiles.map((sent) => sent.method)).toEqual(["sendPhoto"]);
    expect(api.sent).toHaveLength(0);
    await w.close();
  });

  test("a file send that gives up gets one line and is not tried again", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const tried: string[] = [];
    api.beforeFile = (method) => {
      tried.push(method);
      throw new BotApiError("busy", { retryable: true, status: 500 });
    };
    const png = await attached(w, "busy.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "", "assistant", { attachments: [png] });
    const waits: number[] = [];
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(tried).toEqual(["sendPhoto", "sendPhoto", "sendPhoto", "sendPhoto"]);
    expect(waits).toEqual([100, 200, 400]);
    expect(api.sent.map((request) => request.text)).toEqual(["busy.png could not be sent."]);
    const log = readFileSync(join(w.storeRoot, "logs", "telegram", "source.log"), "utf8");
    expect(log).toContain("could not send the file busy.png; gave up after 4 tries");

    // The file counts as handled, so a later sweep tries nothing again.
    await sender(w, api).sweepAll();
    expect(tried).toHaveLength(4);
    expect(api.sent).toHaveLength(1);
    await w.close();
  });

  test("a file Telegram refuses or one no longer on disk gets one line naming its base name only, and the others still go", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeFile = (_method, request) => {
      if (request.name === "bad.txt") {
        throw new BotApiError("Bad Request: wrong file", { retryable: false, status: 400 });
      }
    };
    const gone = { path: join(w.root, "gone", "missing.txt"), name: "missing.txt", type: "text/plain", size: 3 };
    const bad = await attached(w, "bad.txt", "no", "text/plain");
    const ok = await attached(w, "ok.txt", "yes", "text/plain");
    await reply(w, chat, "three files", "assistant", { attachments: [gone, bad, ok] });
    await sender(w, api).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual([
      "three files",
      "missing.txt is no longer there; it was not sent.",
      "bad.txt could not be sent.",
    ]);
    expect(api.sentFiles.map((sent) => sent.request.name)).toEqual(["ok.txt"]);
    const seen = JSON.stringify([api.sent, api.sentFiles.map((sent) => sent.request), w.logs, readSent(w.home)]);
    expect(seen).not.toContain(w.root);
    expect(seen).not.toContain("test-token");
    await w.close();
  });

  test("a refused file leaves no host path and nothing of the token in a message, fact or log", async () => {
    const { w, chat } = await bound();
    const token = "123456:SECRET-TOKEN";
    const bodies: string[] = [];
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url, init) => {
        if (typeof init?.body === "string") bodies.push(init.body);
        if (url.endsWith("/sendDocument")) {
          return new Response(JSON.stringify({ ok: false, description: `Bad Request: cannot take ${url}` }), {
            status: 400,
          });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 5 } }), { status: 200 });
      },
    });
    const bad = await attached(w, "secret.txt", "x", "text/plain");
    const gone = { path: join(w.home, "attachments", "gone.txt"), name: "gone.txt", type: "text/plain", size: 1 };
    await reply(w, chat, "two files", "assistant", { attachments: [bad, gone] });
    await new ReplySender(w.ctx, { api, wait: instant }).sweepAll();

    expect(bodies.map((body) => JSON.parse(body).text)).toEqual([
      "two files",
      "secret.txt could not be sent.",
      "gone.txt is no longer there; it was not sent.",
    ]);
    const log = readFileSync(join(w.storeRoot, "logs", "telegram", "source.log"), "utf8");
    const seen = JSON.stringify([bodies, log, readSent(w.home)]);
    expect(log).toContain("could not send the file secret.txt");
    expect(log).toContain("the file gone.txt of a reply is no longer there");
    expect(seen).not.toContain(token);
    expect(seen).not.toContain(w.home);
    expect(seen).not.toContain(w.root);
    await w.close();
  });

  test("a file's refusal line that cannot be sent is recorded as a send_failed event", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeFile = () => {
      throw new BotApiError("Bad Request: wrong file", { retryable: false, status: 400 });
    };
    api.beforeSend = (request) => {
      if (request.text === "bad.txt could not be sent.") {
        throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false, status: 403 });
      }
    };
    const bad = await attached(w, "bad.txt", "no", "text/plain");
    await reply(w, chat, "one file", "assistant", { attachments: [bad] });
    await sender(w, api).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual(["one file"]);
    const failed = await failedEvents(w);
    expect(failed.some((event) => event.key.endsWith(":file:0"))).toBe(true);
    expect(failed.at(-1)?.summary).toContain("could not say that the file bad.txt did not go");
    await w.close();
  });

  test("a text that gives up still sends the reply's files", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeSend = () => {
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false, status: 403 });
    };
    const png = await attached(w, "chart.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "the answer", "assistant", { attachments: [png] });
    await sender(w, api).sweepAll();

    expect(api.sent).toHaveLength(0);
    expect(api.sentFiles.map((sent) => sent.request.name)).toEqual(["chart.png"]);
    const record = readSent(w.home)?.sent[`${chat}/m-test-${counter}`];
    expect(record).toMatchObject({ done: true, failed: true, files: 1 });
    await w.close();
  });

  test("an abort of the context leaves the file for the next run, without a line", async () => {
    const { w, chat } = await bound();
    const png = await attached(w, "later.png", new Uint8Array([1]), "image/png");
    await reply(w, chat, "the answer", "assistant", { attachments: [png] });
    const stop = new AbortController();
    const api = new FakeApi();
    api.beforeFile = (_method, request) =>
      new Promise<void>((_resolve, reject) => {
        request.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        stop.abort();
      });
    await new ReplySender({ ...w.ctx, signal: stop.signal }, { api, wait: instant }).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual(["the answer"]);
    expect(api.sentFiles).toEqual([]);
    const record = readSent(w.home)?.sent[`${chat}/m-test-${counter}`];
    expect(record?.done).toBe(false);
    expect(record?.files ?? 0).toBe(0);

    // The next run sends the file that the stop left.
    const again = new FakeApi();
    await sender(w, again).sweepAll();
    expect(again.sentFiles.map((sent) => sent.request.name)).toEqual(["later.png"]);
    await w.close();
  });

  test("a file name that holds a path goes to Telegram and into the lines as its base name only", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeFile = (_method, request) => {
      if (request.name === "bad.txt") {
        throw new BotApiError("Bad Request: wrong file", { retryable: false, status: 400 });
      }
    };
    const ok = await attached(w, "ok.txt", "yes", "text/plain");
    const bad = await attached(w, "bad.txt", "no", "text/plain");
    await reply(w, chat, "two files", "assistant", {
      attachments: [
        { ...ok, name: "nested/dir/ok.txt" },
        { ...bad, name: "nested/dir/bad.txt" },
      ],
    });
    await sender(w, api).sweepAll();

    expect(api.sentFiles.map((sent) => sent.request.name)).toEqual(["ok.txt"]);
    expect(api.sent.map((request) => request.text)).toEqual(["two files", "bad.txt could not be sent."]);
    const log = readFileSync(join(w.storeRoot, "logs", "telegram", "source.log"), "utf8");
    expect(log).toContain("could not send the file bad.txt");
    expect(log).not.toContain("nested/dir");
    await w.close();
  });

  test("a delivery's files follow its text under the header", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const pdf = await attached(w, "summary.pdf", "a summary", "application/pdf", "today");
    await deliverResult(w.ctx, chat, {
      routine: "Morning news",
      runId: "R-0003",
      summary: "short",
      text: "Three items today.",
      attachments: [pdf],
      from: { via: "bot", id: "Morning news" },
    });
    await sender(w, api).sweepAll();
    expect(api.sent.map((request) => request.text)).toEqual(["<b>Routine · Morning news</b>\n\nThree items today."]);
    expect(api.sentFiles.map((sent) => [sent.method, sent.request.name, sent.request.caption])).toEqual([
      ["sendDocument", "summary.pdf", "today"],
    ]);
    await w.close();
  });

  test("a caption is plain text cut to 1024 characters, never inside a surrogate pair", () => {
    expect(telegramCaption(undefined)).toBeUndefined();
    expect(telegramCaption("  ")).toBeUndefined();
    expect(telegramCaption("**bold** stays as written")).toBe("**bold** stays as written");
    expect(telegramCaption("c".repeat(1_100))).toHaveLength(1_024);
    const pairs = `${"a".repeat(1_023)}😀tail`;
    expect(telegramCaption(pairs)).toBe("a".repeat(1_023));
  });
});

describe("the sent state file", () => {
  test("keeps an unfinished send and the done records within the margin of since", async () => {
    const { w } = await bound();
    const since = 1_700_000_000_000;
    writeSent(w.home, {
      since,
      sent: {
        "chat:1/theirs": { chunks: 1, done: true, at: since - SENT_STATE_MARGIN_MS - 1 },
        "chat:1/open": { chunks: 0, done: false, at: since - SENT_STATE_MARGIN_MS * 10 },
        "chat:1/kept": { chunks: 1, done: true, at: since - SENT_STATE_MARGIN_MS + 1 },
      },
    });

    const state = readSent(w.home);
    expect(state?.sent["chat:1/open"]).toBeDefined();
    expect(state?.sent["chat:1/kept"]).toBeDefined();
    expect(state?.sent["chat:1/theirs"]).toBeUndefined();
    await w.close();
  });

  test("a full sweep moves since forward and drops the done records behind it", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    const since = 1_700_000_000_000 - SENT_STATE_MARGIN_MS * 10;
    writeSent(w.home, {
      since,
      sent: {
        [`${chat}/m-old`]: { chunks: 1, done: true, at: since + 1 },
        [`${chat}/m-legacy`]: { chunks: 1, done: true },
      },
    });
    await reply(w, chat, "fresh");
    await new ReplySender(w.ctx, { api, wait: instant }).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual(["fresh"]);
    const state = readSent(w.home);
    expect(state?.since).toBeGreaterThan(since);
    expect(state?.sent[`${chat}/m-old`]).toBeUndefined();
    expect(state?.sent[`${chat}/m-legacy`]).toBeUndefined();
    const fresh = Object.entries(state?.sent ?? {}).find(([key]) => key.startsWith(`${chat}/`));
    expect(fresh?.[1]).toMatchObject({ done: true });
    await w.close();
  });
});

describe("a send that fails", () => {
  test("is tried again after the waits the clock gives, and goes out once", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeSend = (_request, count) => {
      if (count <= 2) throw new BotApiError("busy", { retryable: true });
    };
    const waits: number[] = [];
    await reply(w, chat, "eventually");
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([100, 200]);
    expect(api.sent.map((request) => request.text)).toEqual(["eventually"]);
    await w.close();
  });

  test("waits as long as Telegram asked", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeSend = (_request, count) => {
      if (count === 1) throw new BotApiError("slow down", { retryable: true, retryAfterSecs: 7 });
    };
    const waits: number[] = [];
    await reply(w, chat, "later");
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([7_000]);
    await w.close();
  });

  test("that gives up is recorded as the plugin's own event, adds nothing to the chat and is not tried again", async () => {
    const { w, chat } = await bound();
    const token = "123456:SECRET-TOKEN";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url) => {
        throw new Error(`cannot reach ${url}`);
      },
    });
    let tries = 0;
    const counting = {
      ...api,
      sendMessage: async (request: Parameters<typeof api.sendMessage>[0]) => {
        tries += 1;
        return api.sendMessage(request);
      },
    };
    await reply(w, chat, "never arrives");
    const before = chatFactTypes(w, chat);
    const waits: number[] = [];
    const wait = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    const policy = { attempts: 3, baseMs: 10, maxMs: 1_000 };
    await new ReplySender(w.ctx, { api: counting, wait, retry: policy }).sweepAll();
    expect(tries).toBe(3);
    expect(waits).toEqual([10, 20]);

    const failed = await failedEvents(w);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.object).toBe(`chat:${chat}`);
    expect(failed[0]?.summary).toContain("could not send the reply");
    expect(failed[0]?.summary).toContain("gave up after 3 tries");
    expect(JSON.stringify([failed, w.logs, readSent(w.home)])).not.toContain("SECRET-TOKEN");

    // The event is the plugin's own record: the chat gains no message and no entry.
    expect(chatFactTypes(w, chat)).toEqual(before);
    // Known gap: the chat's history lists only its runs and the actions people
    // ran on it, and reads no source event, so the notice is not there. It is in
    // the plugin's log and in the run log's inputs (`telegram/send_failed`). Showing
    // it under the chat's history would need the kernel to list a source's events
    // for an object, which this task does not add. If that lands, change this line.
    expect((await w.views.section(`chat:${chat}`, "history")).markdown).not.toContain("gave up");

    await new ReplySender(w.ctx, { api: counting, wait, retry: policy }).sweepAll();
    expect(tries).toBe(3);
    expect(await failedEvents(w)).toHaveLength(1);
    await w.close();
  });

  test("a refusal that cannot change is not retried", async () => {
    const { w, chat } = await bound();
    const api = new FakeApi();
    api.beforeSend = () => {
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false });
    };
    const waits: number[] = [];
    await reply(w, chat, "blocked");
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([]);
    expect((await failedEvents(w))[0]?.summary).toContain("bot was blocked");
    expect((await failedEvents(w))[0]?.summary).toContain("gave up after 1 try:");
    await w.close();
  });

  test("a send that stalls is ended by its time limit and counts as a failure that can be retried", async () => {
    const limit = new AbortController();
    const api = createBotApi({
      token: new Secret("1:T"),
      timeoutSignal: () => limit.signal,
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          limit.abort();
        }),
    });
    const error = await api.sendMessage({ chatId: 1, text: "hi" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    expect(error instanceof BotApiError && error.retryable).toBe(true);
  });

  test("the Bot API's own errors never carry the token", async () => {
    const token = "999:ABC-SECRET";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url) =>
        new Response(JSON.stringify({ ok: false, description: `bad ${url}`, parameters: { retry_after: 3 } }), {
          status: 429,
        }),
    });
    const error = await api.sendMessage({ chatId: 1, text: "x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.message).not.toContain("ABC-SECRET");
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSecs).toBe(3);
  });
});

const FIXTURE = fileURLToPath(new URL("./fixtures/reply.ts", import.meta.url));
const FILES_FIXTURE = fileURLToPath(new URL("./fixtures/reply-files.ts", import.meta.url));

function child(root: string, sentPath: string, mode: "write" | "send"): Bun.Subprocess {
  return Bun.spawn({
    cmd: [process.execPath, FIXTURE],
    cwd: root,
    env: { ...process.env, TELEGRAM_ROOT: root, TELEGRAM_SENT: sentPath, MODE: mode },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function firstLine(process: Bun.Subprocess, prefix: string): Promise<string> {
  const stdout = process.stdout;
  const stderr = process.stderr;
  if (stdout === undefined || stderr === undefined || typeof stdout === "number" || typeof stderr === "number") {
    throw new Error("the child was not started with pipes");
  }
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  for (;;) {
    const read = await reader.read();
    if (read.done) throw new Error(`the child ended before "${prefix}": ${seen}\n${await new Response(stderr).text()}`);
    seen += decoder.decode(read.value, { stream: true });
    const line = seen.split("\n").find((candidate) => candidate.startsWith(prefix));
    if (line !== undefined) return line;
  }
}

async function killed(process: Bun.Subprocess): Promise<void> {
  process.kill("SIGKILL");
  await process.exited;
}

function filesChild(root: string, sentPath: string, mode: "write" | "send", hold: boolean): Bun.Subprocess {
  return Bun.spawn({
    cmd: [process.execPath, FILES_FIXTURE],
    cwd: root,
    env: {
      ...process.env,
      TELEGRAM_ROOT: root,
      TELEGRAM_SENT: sentPath,
      MODE: mode,
      ...(hold ? { TELEGRAM_HOLD: "1" } : {}),
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("restart", () => {
  test("a reply written before a killed process sends is sent by the next one, once", async () => {
    const root = await mkdtemp(join(tmpdir(), "telegram-replies-restart-"));
    roots.push(root);
    const sentPath = join(root, "sent.jsonl");
    await Bun.write(sentPath, "");

    const one = child(root, sentPath, "write");
    try {
      expect(await firstLine(one, "written")).toBe("written");
    } finally {
      await killed(one);
    }
    expect(readFileSync(sentPath, "utf8")).toBe("");

    const two = child(root, sentPath, "send");
    try {
      expect(await firstLine(two, "swept")).toBe("swept 1");
    } finally {
      await killed(two);
    }

    const three = child(root, sentPath, "send");
    try {
      expect(await firstLine(three, "swept")).toBe("swept 1");
    } finally {
      await killed(three);
    }

    const lines = readFileSync(sentPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ chatId: 555, text: "the answer" });
  }, 60_000);

  test("between two files, neither repeats a file already sent nor drops one not yet sent", async () => {
    const root = await mkdtemp(join(tmpdir(), "telegram-reply-files-"));
    roots.push(root);
    const sentPath = join(root, "files.jsonl");
    await Bun.write(sentPath, "");

    const one = filesChild(root, sentPath, "write", false);
    try {
      expect(await firstLine(one, "written")).toBe("written");
    } finally {
      await killed(one);
    }

    // The second file's send waits: the first file was sent and written down.
    const two = filesChild(root, sentPath, "send", true);
    try {
      expect(await firstLine(two, "held")).toBe("held");
    } finally {
      await killed(two);
    }

    // The next run sends only the file the killed one left: the log holds two, not three.
    const three = filesChild(root, sentPath, "send", false);
    try {
      expect(await firstLine(three, "files")).toBe("files 2");
    } finally {
      await killed(three);
    }

    const lines = readFileSync(sentPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { method: "sendDocument", name: "first.txt" },
      { method: "sendPhoto", name: "second.png" },
    ]);
  }, 60_000);
});

describe("how the Bot API's answer is sorted", () => {
  async function failure(status: number, description: string): Promise<BotApiError> {
    const api = createBotApi({
      token: new Secret("1:T"),
      fetch: async () => new Response(JSON.stringify({ ok: false, description }), { status }),
    });
    const error = await api.sendMessage({ chatId: 1, text: "x" }).catch((caught: unknown) => caught);
    if (!(error instanceof BotApiError)) throw new Error("not a BotApiError");
    return error;
  }

  test("a server error can be retried, a bad request cannot, and unreadable markup is named", async () => {
    expect((await failure(502, "bad gateway")).retryable).toBe(true);
    const bad = await failure(400, "Bad Request: can't parse entities: x");
    expect([bad.retryable, bad.badMarkup]).toEqual([false, true]);
    const other = await failure(400, "Bad Request: chat not found");
    expect([other.retryable, other.badMarkup]).toEqual([false, false]);
  });
});
