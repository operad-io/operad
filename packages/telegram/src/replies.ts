/**
 * The reply side of the Telegram plugin: every new assistant message of a chat
 * bound to a Telegram chat, and the line that says a reply failed, is sent to
 * that chat once.
 *
 * It wakes on the client API's `events()`, which names a chat whenever it
 * changes. What it then reads, the chat's bindings and its messages and failure
 * entries, the client API does not give (a row has no channels; the transcript
 * section is rendered Markdown with no message ids), so those reads stay on the
 * plugin's store. What was sent is recorded in the plugin's own file, per item
 * and per chunk, so a restart sends neither a sent item again nor skips one
 * written while the process was down. A send that fails is retried on the
 * injected wait; a send that gives up is recorded as a `send_failed` event of the
 * plugin and is not tried again. Only replies and failure lines are sent, never
 * the tool calls (ADR 0033 D7).
 */

import { readFile } from "node:fs/promises";
import { CHAT_TYPE, PRIVATE_FACT, PRIVATE_OFF_LINE, PRIVATE_ON_LINE, allEntries, allMessages, chatData, chatFacts, deliveryHeader, memoryWroteLine, type Attachment } from "@operad-io/chat";
import { messageOf, type SourceContext } from "@operad-io/engine";
import { BotApiError, type BotApi, type SendFileRequest } from "./api.ts";
import { fileBaseName, goneLine, isPhoto, refusedLine, telegramCaption } from "./attachments.ts";
import { TelegramEvents, type TelegramEvent } from "./events.ts";
import { telegramChunks, type TelegramChunk } from "./format.ts";
import { readSent, writeSent, pruneSent, SENT_STATE_MARGIN_MS, type SentRecord, type SentState } from "./state.ts";
import { TELEGRAM_SOURCE, TopicBindings, telegramTargetsOf, type TelegramTarget } from "./targets.ts";

export { telegramChatsOf } from "./targets.ts";

/** How a failed send is tried again. */
export interface RetryPolicy {
  /** How many sends of one chunk before giving up. */
  readonly attempts: number;
  /** The wait before the second send; each next wait doubles. */
  readonly baseMs: number;
  /** The longest wait. */
  readonly maxMs: number;
}

/** The event type that records a reply Telegram never took. */
export const SEND_FAILED_EVENT = "send_failed";

export const DEFAULT_RETRY: RetryPolicy = { attempts: 5, baseMs: 1_000, maxMs: 60_000 };

export interface ReplySenderOptions {
  readonly api: BotApi;
  readonly clock?: (() => number) | undefined;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly retry?: RetryPolicy | undefined;
  /** The topic bindings, shared by every sender of this plugin run. */
  readonly topics?: TopicBindings | undefined;
}

/** One thing to send: a reply, or the line that says a reply failed. */
interface Outgoing {
  readonly id: string;
  readonly at: number;
  readonly sequence: number;
  readonly text: string;
  /** The files it carries, sent after its text, in this order. */
  readonly attachments: readonly Attachment[];
}

/** A chunk that was tried and not taken: how many sends it took, and the last refusal. */
class SendGaveUp extends Error {
  constructor(
    readonly tries: number,
    readonly last: unknown,
  ) {
    super(messageOf(last));
    this.name = "SendGaveUp";
  }
}

export class ReplySender {
  private readonly ctx: SourceContext;
  private readonly api: BotApi;
  private readonly clock: () => number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly retry: RetryPolicy;
  private readonly topics: TopicBindings;
  private readonly controller = new AbortController();
  private readonly queues = new Map<string, Promise<void>>();
  /** At most one sweep waits behind the one running for each chat. */
  private readonly queuedSweeps = new Map<string, Promise<void>>();
  private following: { readonly stop: () => Promise<void> } | undefined;
  private state: SentState;
  private stopped = false;
  private watching: Promise<void> = Promise.resolve();

  constructor(ctx: SourceContext, options: ReplySenderOptions) {
    this.ctx = ctx;
    this.api = options.api;
    this.clock = options.clock ?? ctx.clock;
    this.wait = options.wait;
    this.retry = options.retry ?? DEFAULT_RETRY;
    this.topics = options.topics ?? new TopicBindings(ctx);
    const existing = readSent(ctx.home);
    this.state = existing ?? { since: this.clock(), sent: {} };
    if (existing === undefined) writeSent(ctx.home, this.state);
    if (ctx.signal.aborted) this.controller.abort();
    else ctx.signal.addEventListener("abort", () => this.controller.abort(), { once: true });
  }

  /** Sends what is waiting on every bound chat, then follows changes, alone or through the plugin's one loop. */
  start(events?: TelegramEvents): { readonly stop: () => Promise<void>; readonly ready: Promise<void> } {
    const local = events === undefined ? new TelegramEvents(this.ctx, { wait: this.wait }) : undefined;
    const initial = this.sweepAll().catch((error: unknown) => this.log(`could not send replies: ${messageOf(error)}`));
    this.watching = (async () => {
      await initial;
      if (this.stopping) return;
      this.following = local?.start({
        replies: (event) => this.handleEvent(event),
      });
    })();
    return {
      ready: initial,
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        await this.following?.stop();
        await this.watching.catch(() => undefined);
        await Promise.all([...this.queues.values()]);
      },
    };
  }

  /** A stop, or the context's abort, ends the sending and leaves the rest for the next run. */
  private get stopping(): boolean {
    return this.stopped || this.controller.signal.aborted;
  }

  /** One stored change of a chat, as the plugin's one event loop hands it over. */
  handleEvent(event: TelegramEvent): void {
    if (event.section !== undefined) return;
    void this.sweepChat(event.id).catch((error: unknown) => this.log(`could not send replies: ${messageOf(error)}`));
  }

  /** Sweeps every chat bound to Telegram once. */
  async sweepAll(): Promise<void> {
    const startedAt = this.clock();
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.ctx.store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
      for (const object of page.objects) {
        if (telegramTargetsOf(chatData(object.data).channels).length > 0) ids.push(object.id);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    await Promise.all(ids.map((id) => this.sweepChat(id)));
    // Every message older than this sweep's start was read, so nothing before
    // it can still be new. Moving `since` a margin behind the start lets the
    // done records behind it go without risking a message written around the
    // boundary.
    const since = Math.max(this.state.since, startedAt - SENT_STATE_MARGIN_MS);
    if (this.stopping || since <= this.state.since) return;
    this.state = pruneSent({ since, sent: this.state.sent });
    writeSent(this.ctx.home, this.state);
  }

  /** Sends the unsent replies and failure lines of one chat; at most one sweep waits per chat. */
  sweepChat(chatId: string): Promise<void> {
    const queued = this.queuedSweeps.get(chatId);
    if (queued !== undefined) return queued;
    const previous = this.queues.get(chatId) ?? Promise.resolve();
    const run = previous.then(() => {
      if (this.queuedSweeps.get(chatId) === run) this.queuedSweeps.delete(chatId);
      return this.sweep(chatId);
    });
    const settled = run.catch(() => undefined);
    this.queuedSweeps.set(chatId, run);
    this.queues.set(chatId, settled);
    void settled.then(() => {
      if (this.queues.get(chatId) === settled) this.queues.delete(chatId);
    });
    return run;
  }

  private async sweep(chatId: string): Promise<void> {
    if (this.stopping) return;
    const stored = await this.ctx.store.get(CHAT_TYPE, chatId);
    if (stored === undefined) return;
    const targets = telegramTargetsOf(chatData(stored.data).channels);
    const target = targets[0];
    if (target === undefined || this.topics.isGone(target)) return;
    const outgoing: Outgoing[] = [];
    for (const message of allMessages(this.ctx.store, chatId)) {
      if (message.role === "delivery" && message.delivery !== undefined) {
        // A routine's result: its header first, so it reads apart from conversation.
        outgoing.push({ id: message.id, at: message.at, sequence: message.sequence, text: `**${deliveryHeader(message.delivery)}**\n\n${message.text}`, attachments: message.attachments });
        continue;
      }
      if (message.role === "recap") {
        // The recap on return goes as one message of its own.
        outgoing.push({ id: message.id, at: message.at, sequence: message.sequence, text: message.text, attachments: [] });
        continue;
      }
      if (message.role !== "assistant") continue;
      // Only the line of what the reply saved to memory follows the answer; what it used stays in the transcript.
      const saved = memoryWroteLine(message.memory);
      outgoing.push({ id: message.id, at: message.at, sequence: message.sequence, text: saved === undefined ? message.text : `${message.text}\n\n${saved}`, attachments: message.attachments });
    }
    // A failed reply has no assistant message; its one failure entry is sent too.
    for (const entry of allEntries(this.ctx.store, chatId)) {
      if (entry.kind !== "failure" || entry.text === undefined) continue;
      outgoing.push({ id: `failure:${entry.sequence}`, at: entry.at, sequence: entry.sequence, text: entry.text, attachments: [] });
    }
    // A stretch that is not remembered starts and ends with a line. One turned on
    // or off from Telegram is answered there as a command is, so only another client's is sent.
    for (const fact of chatFacts(this.ctx.store, chatId)) {
      if (fact.type !== PRIVATE_FACT) continue;
      const by = fact.data.by;
      if (typeof by === "object" && by !== null && "via" in by && by.via === TELEGRAM_SOURCE) continue;
      outgoing.push({
        id: `private:${fact.sequence}`,
        at: fact.at,
        sequence: fact.sequence,
        text: fact.data.on === true ? PRIVATE_ON_LINE : PRIVATE_OFF_LINE,
        attachments: [],
      });
    }
    outgoing.sort((left, right) => left.sequence - right.sequence);
    for (const item of outgoing) {
      if (this.stopping) return;
      if (item.at < this.state.since) continue;
      const key = `${chatId}/${item.id}`;
      const record = this.state.sent[key];
      if (record?.done === true) continue;
      await this.send(chatId, key, item, target, record);
    }
  }

  private async send(
    chatId: string,
    key: string,
    message: Outgoing,
    target: TelegramTarget,
    record: SentRecord | undefined,
  ): Promise<void> {
    if (this.topics.isGone(target)) return;
    const chunks = telegramChunks(message.text);
    let sent = record?.chunks ?? 0;
    let files = record?.files ?? 0;
    let telegramId = record?.telegramId;
    let failed = record?.failed === true;
    while (sent < chunks.length) {
      const chunk = chunks[sent];
      if (chunk === undefined) break;
      let id: number;
      try {
        id = await this.sendChunk(target, chunk);
      } catch (error) {
        if (this.stopping) return;
        const last = error instanceof SendGaveUp ? error.last : error;
        if (await this.topics.refused(target, last)) {
          this.remember(key, {
            chunks: sent,
            ...(files === 0 ? {} : { files }),
            ...(telegramId === undefined ? {} : { telegramId }),
            done: true,
            failed: true,
            at: message.at,
          });
          return;
        }
        const tries = error instanceof SendGaveUp ? error.tries : 1;
        await this.giveUp(chatId, message, sent, chunks.length, tries, last);
        // The text is not tried again, but the files it carries still go: losing
        // them because the words failed would drop the reply's content.
        sent = chunks.length;
        failed = true;
        this.remember(key, {
          chunks: sent,
          ...(files === 0 ? {} : { files }),
          ...(telegramId === undefined ? {} : { telegramId }),
          done: files >= message.attachments.length,
          failed: true,
          at: message.at,
        });
        break;
      }
      sent += 1;
      telegramId = id;
      this.remember(key, {
        chunks: sent,
        ...(files === 0 ? {} : { files }),
        telegramId,
        done: sent >= chunks.length && files >= message.attachments.length,
        ...(failed ? { failed: true } : {}),
        at: message.at,
      });
    }
    // The files follow the text, in order; a reply with no text sends them alone.
    while (files < message.attachments.length) {
      if (this.stopping) return;
      const file = message.attachments[files];
      if (file === undefined) break;
      const outcome = await this.sendFile(target, file, chatId, key, files);
      if (outcome === "stopped") return;
      if (outcome === "gone") {
        this.remember(key, {
          chunks: sent,
          files,
          ...(telegramId === undefined ? {} : { telegramId }),
          done: true,
          failed: true,
          at: message.at,
        });
        return;
      }
      files += 1;
      this.remember(key, {
        chunks: sent,
        files,
        ...(telegramId === undefined ? {} : { telegramId }),
        done: files >= message.attachments.length,
        ...(failed ? { failed: true } : {}),
        at: message.at,
      });
    }
    this.remember(key, {
      chunks: sent,
      ...(files === 0 ? {} : { files }),
      ...(telegramId === undefined ? {} : { telegramId }),
      done: true,
      ...(failed ? { failed: true } : {}),
      at: message.at,
    });
  }

  /**
   * One file of a reply: read from disk, sent as a photo or as a document, and
   * on a file that is gone or a send Telegram refuses one line naming its base
   * name. A send that can be retried is tried again on the injected wait, the
   * way a chunk of the text is; only a stop is left unrecorded, so the next run
   * tries that file.
   */
  private async sendFile(
    target: TelegramTarget,
    file: Attachment,
    chatId: string,
    key: string,
    index: number,
  ): Promise<"sent" | "stopped" | "gone"> {
    if (this.topics.isGone(target)) return "gone";
    let bytes: Uint8Array;
    try {
      bytes = await readFile(file.path);
    } catch {
      await this.log(`the file ${fileBaseName(file.name)} of a reply is no longer there`);
      return this.sendFileLine(target, goneLine(file.name), file.name, chatId, key, index);
    }
    if (this.stopping) return "stopped";
    const caption = telegramCaption(file.caption);
    const request: SendFileRequest = {
      chatId: target.chatId,
      name: fileBaseName(file.name),
      bytes,
      type: file.type,
      ...(caption === undefined ? {} : { caption }),
      ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
      signal: this.controller.signal,
    };
    const photo = isPhoto(file.type, bytes.byteLength);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.sendFileOnce(request, photo);
        return "sent";
      } catch (error) {
        if (this.stopping) return "stopped";
        if (await this.topics.refused(target, error)) return "gone";
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (!retryable || attempt >= this.retry.attempts) {
          await this.log(`could not send the file ${fileBaseName(file.name)}; gave up after ${attempt} ${attempt === 1 ? "try" : "tries"}: ${messageOf(error)}`);
          return this.sendFileLine(target, refusedLine(file.name), file.name, chatId, key, index);
        }
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) return "stopped";
      }
    }
  }

  /** One try at a file: as a photo, or as a document when Telegram refuses the photo with a 400. */
  private async sendFileOnce(request: SendFileRequest, photo: boolean): Promise<void> {
    if (!photo) {
      await this.api.sendDocument(request);
      return;
    }
    try {
      await this.api.sendPhoto(request);
    } catch (error) {
      if (this.stopping) throw error;
      // A photo Telegram refuses with a 400 is sent once more as a document.
      if (!(error instanceof BotApiError) || error.status !== 400) throw error;
      await this.api.sendDocument(request);
    }
  }

  /** The one line a file that did not go leaves in the chat, in plain text. */
  private async sendFileLine(
    target: TelegramTarget,
    text: string,
    name: string,
    chatId: string,
    key: string,
    index: number,
  ): Promise<"sent" | "stopped" | "gone"> {
    try {
      await this.sendPlain(target, text);
      return "sent";
    } catch (error) {
      if (this.stopping) return "stopped";
      if (await this.topics.refused(target, error)) return "gone";
      // The line could not be sent, so the file was neither sent nor named in
      // the chat; the failure is still recorded where an operator looks.
      const summary = `could not say that the file ${fileBaseName(name)} did not go: ${messageOf(error)}`;
      await this.log(summary);
      await this.ctx.emit({
        source: TELEGRAM_SOURCE,
        type: SEND_FAILED_EVENT,
        key: `${SEND_FAILED_EVENT}:${key}:file:${index}`,
        object: `chat:${chatId}`,
        summary,
      });
      return "sent";
    }
  }

  /** One short plain-text line, retried on failure the way a chunk is. */
  private async sendPlain(target: TelegramTarget, text: string): Promise<number> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.api.sendMessage({
          chatId: target.chatId,
          text,
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: this.controller.signal,
        });
      } catch (error) {
        if (this.stopping) throw error;
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (!retryable || attempt >= this.retry.attempts) throw error;
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) throw error;
      }
    }
  }

  /** One chunk: HTML first, plain text when Telegram cannot read the markup, retried on failure. */
  private async sendChunk(target: TelegramTarget, chunk: TelegramChunk): Promise<number> {
    let plain = false;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.api.sendMessage({
          chatId: target.chatId,
          text: plain ? chunk.plain : chunk.html,
          ...(plain ? {} : { parseMode: "HTML" as const }),
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: this.controller.signal,
        });
      } catch (error) {
        if (this.stopping) throw error;
        if (error instanceof BotApiError && error.badMarkup && !plain) {
          plain = true;
          attempt -= 1;
          continue;
        }
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (!retryable || attempt >= this.retry.attempts) throw new SendGaveUp(attempt, error);
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) throw error;
      }
    }
  }

  /**
   * Says that a reply did not reach Telegram: a line in the plugin's log and a
   * `telegram/send_failed` event on the chat, keyed by the message so a retry
   * after a crash records it once. It is the plugin's own record; nothing is
   * written into the chat's messages or entries, which are the chat plugin's.
   */
  private async giveUp(chatId: string, message: Outgoing, sent: number, total: number, tries: number, error: unknown): Promise<void> {
    const part = total > 1 ? ` (part ${sent + 1} of ${total})` : "";
    const text = `could not send the reply${part}; gave up after ${tries} ${tries === 1 ? "try" : "tries"}: ${messageOf(error)}`;
    await this.ctx.logger.write(`reply ${message.id} of chat ${chatId}: ${text}`);
    await this.ctx.emit({
      source: TELEGRAM_SOURCE,
      type: SEND_FAILED_EVENT,
      key: `${SEND_FAILED_EVENT}:${chatId}/${message.id}`,
      object: `chat:${chatId}`,
      summary: text,
    });
  }

  private remember(key: string, record: SentRecord): void {
    this.state = pruneSent({ since: this.state.since, sent: { ...this.state.sent, [key]: record } });
    writeSent(this.ctx.home, this.state);
  }

  private async log(message: string): Promise<void> {
    await this.ctx.logger.write(message);
  }
}
