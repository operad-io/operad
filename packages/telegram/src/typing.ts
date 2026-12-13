/**
 * The typing side of the Telegram plugin: a chat bound to Telegram shows the
 * bot as typing while a reply run is writing one.
 *
 * It wakes on the client API's `events()`, which names a chat whenever it
 * changes, and reads whether that chat still has a message to answer and a run
 * working on it. The run flags come from `list`, one read for a burst of
 * events, not a detail page per event. It reads a bound chat's channels from
 * the plugin's store, as the reply side does. Telegram shows the indicator for
 * about five seconds, so it is sent again while the reply is written; it stops
 * when the reply or a failure line is recorded, even if its run goes on. A
 * failed send is logged once and is not written to history.
 */

import { CHAT_TYPE, allEntries, allMessages, chatData, unanswered } from "@operad-io/chat";
import { messageOf, type ClientApi, type SourceContext } from "@operad-io/engine";
import type { BotApi } from "./api.ts";
import { TelegramEvents, type TelegramEvent } from "./events.ts";
import { TopicBindings, telegramTargetsOf, type TelegramTarget } from "./targets.ts";
import { delay } from "./source.ts";

/** How often the indicator is renewed; Telegram shows it for about five seconds. */
export const TYPING_INTERVAL_MS = 4_000;

export { EVENT_RETRY_MS } from "./events.ts";

export interface TypingSenderOptions {
  readonly api: BotApi;
  readonly clock?: (() => number) | undefined;
  readonly intervalMs?: number | undefined;
  /** Waits `ms` unless `signal` aborts first; a test gives one it moves itself. */
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  /** The topic bindings, shared by every sender of this plugin run. */
  readonly topics?: TopicBindings | undefined;
}

/** One chat's indicator, and the loop that renews it. */
interface Typing {
  readonly controller: AbortController;
  readonly loop: Promise<void>;
  /** A run has been seen working on this chat since the indicator started. */
  seenRunning: boolean;
}

export class TypingSender {
  private readonly ctx: SourceContext;
  private readonly api: BotApi;
  private readonly client: ClientApi;
  private readonly clock: () => number;
  private readonly intervalMs: number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly topics: TopicBindings;
  private readonly controller = new AbortController();
  private readonly active = new Map<string, Typing>();
  private readonly loops = new Set<Promise<void>>();
  /** Chat ids whose state should be read next; repeated ids coalesce. */
  private readonly wanted = new Set<string>();
  /** Open chats with a message still to answer, the only ones a periodic pass reads. */
  private readonly queued = new Set<string>();
  private checking: Promise<void> | undefined;
  private reconciling: Promise<void> | undefined;
  private following: { readonly stop: () => Promise<void> } | undefined;
  private stopped = false;
  private watching: Promise<void> = Promise.resolve();

  constructor(ctx: SourceContext, options: TypingSenderOptions) {
    this.ctx = ctx;
    this.api = options.api;
    this.client = ctx.client;
    this.clock = options.clock ?? ctx.clock;
    this.intervalMs = options.intervalMs ?? TYPING_INTERVAL_MS;
    this.wait = options.wait ?? delay;
    this.topics = options.topics ?? new TopicBindings(ctx);
    const abort = (): void => {
      this.controller.abort();
      for (const typing of this.active.values()) typing.controller.abort();
    };
    if (ctx.signal.aborted) abort();
    else ctx.signal.addEventListener("abort", abort, { once: true });
  }

  /** Checks every bound chat once, then follows changes, alone or through the plugin's one loop. */
  start(events?: TelegramEvents): { readonly stop: () => Promise<void>; readonly ready: Promise<void> } {
    const local = events === undefined ? new TelegramEvents(this.ctx, { wait: this.wait }) : undefined;
    const initial = this.syncAll().catch((error: unknown) => this.log(`could not show typing: ${messageOf(error)}`));
    this.watching = (async () => {
      await initial;
      if (this.stopped) return;
      this.following = local?.start({
        typing: (event) => this.handleEvent(event),
      });
      // The periodic pass also ends an indicator whose run-end event was lost
      // by a bounded event stream.
      await this.reconcile();
    })();
    return {
      ready: initial,
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        for (const typing of this.active.values()) typing.controller.abort();
        await this.following?.stop();
        await this.watching.catch(() => undefined);
        while (this.checking !== undefined) await this.checking.catch(() => undefined);
        await Promise.all([...this.loops]);
      },
    };
  }

  /** One stored change of a chat, as the plugin's one event loop hands it over. */
  handleEvent(event: TelegramEvent): void {
    if (event.section !== undefined) return;
    void this.syncChat(event.id).catch((error: unknown) => this.log(`could not show typing: ${messageOf(error)}`));
  }

  /** Checks only chats with an indicator or an open message still to answer, once per interval. */
  private async reconcile(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.wait(this.intervalMs, this.controller.signal);
      } catch {
        return;
      }
      if (this.stopped) return;
      const ids = new Set([...this.active.keys(), ...this.queued]);
      if (ids.size === 0) continue;
      const pass = Promise.all([...ids].map((id) => this.syncChat(id)))
        .then(() => undefined)
        .catch((error: unknown) => this.log(`could not show typing: ${messageOf(error)}`));
      this.reconciling = pass;
      try {
        await pass;
      } finally {
        if (this.reconciling === pass) this.reconciling = undefined;
      }
    }
  }

  /** Checks every chat bound to Telegram once. */
  async syncAll(): Promise<void> {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.ctx.store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
      for (const object of page.objects) {
        const data = chatData(object.data);
        if (!data.closed && telegramTargetsOf(data.channels).length > 0) ids.push(object.id);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    await Promise.all(ids.map((id) => this.syncChat(id)));
  }

  /** Starts the indicator for an accepted message, before its run is reported. */
  received(chatId: string, target: TelegramTarget): void {
    if (this.stopped) return;
    this.startTyping(chatId, target);
  }

  /** Shows or stops the indicator of one chat, as the answer now stands. */
  syncChat(chatId: string): Promise<void> {
    this.wanted.add(chatId);
    return this.scheduleChecks();
  }

  /** Waits for the checks asked so far, including one just woken by an event. */
  async settled(): Promise<void> {
    // A watcher woken by the same event queues its check in a following turn.
    await Promise.resolve();
    while (this.checking !== undefined || this.reconciling !== undefined) {
      const work = this.checking ?? this.reconciling;
      if (work === undefined) return;
      await work.catch(() => undefined);
    }
  }

  private scheduleChecks(): Promise<void> {
    const existing = this.checking;
    if (existing !== undefined) return existing;
    const run = this.drainChecks().finally(() => {
      if (this.checking === run) {
        this.checking = undefined;
        if (!this.stopped && this.wanted.size > 0) void this.scheduleChecks();
      }
    });
    this.checking = run;
    return run;
  }

  private async drainChecks(): Promise<void> {
    while (!this.stopped && this.wanted.size > 0) {
      const ids = [...this.wanted];
      this.wanted.clear();
      await this.checkChats(ids);
    }
  }

  /** Reads the chats named by one burst of events, with one list read for their run flags. */
  private async checkChats(ids: readonly string[]): Promise<void> {
    const bound: { readonly chatId: string; readonly target: TelegramTarget }[] = [];
    for (const chatId of ids) {
      if (this.stopped) return;
      const stored = await this.ctx.store.get(CHAT_TYPE, chatId);
      if (stored === undefined) {
        this.queued.delete(chatId);
        continue;
      }
      const data = chatData(stored.data);
      const target = telegramTargetsOf(data.channels)[0];
      if (target === undefined || data.closed || this.topics.isGone(target)) {
        this.queued.delete(chatId);
        await this.stopTyping(chatId);
        continue;
      }
      bound.push({ chatId, target });
    }
    if (this.stopped || bound.length === 0) return;
    let running: ReadonlyMap<string, boolean>;
    try {
      running = await this.runningOf(bound.map((chat) => chat.chatId));
    } catch (error) {
      await this.log(`could not show typing: ${messageOf(error)}`);
      for (const chat of bound) await this.stopTyping(chat.chatId);
      return;
    }
    for (const chat of bound) {
      if (this.stopped) return;
      // The reply is recorded on the chat before its run ends. Once it answers
      // every message, writing is over even if the run goes on.
      const messages = allMessages(this.ctx.store, chat.chatId);
      let lastUser = 0;
      for (const message of messages) {
        if (message.role === "user") lastUser = Math.max(lastUser, message.sequence);
      }
      // A rerun after a failure writes new entries; only a failure that is
      // still the last thing after the person's message means writing is over.
      const entries = allEntries(this.ctx.store, chat.chatId);
      let lastEntry = 0;
      let lastFailure = 0;
      for (const entry of entries) {
        lastEntry = Math.max(lastEntry, entry.sequence);
        if (entry.kind === "failure") lastFailure = Math.max(lastFailure, entry.sequence);
      }
      const failed = lastFailure > lastUser && lastFailure === lastEntry;
      if (unanswered(messages).length === 0 || failed) {
        this.queued.delete(chat.chatId);
        await this.stopTyping(chat.chatId);
        continue;
      }
      this.queued.add(chat.chatId);
      if (running.get(chat.chatId) === true) {
        this.startTyping(chat.chatId, chat.target);
        const active = this.active.get(chat.chatId);
        if (active !== undefined) active.seenRunning = true;
        continue;
      }
      // A message accepted before its run is reported keeps the indicator
      // going. A run that was seen and has ended without a reply ends it.
      if (this.active.get(chat.chatId)?.seenRunning === true) await this.stopTyping(chat.chatId);
    }
  }

  /** The running flags of the named chats from a list read, not a detail page per event. */
  private async runningOf(ids: readonly string[]): Promise<ReadonlyMap<string, boolean>> {
    const wanted = new Set(ids);
    const found = new Map<string, boolean>();
    let cursor: string | undefined;
    do {
      const page = await this.client.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
      for (const row of page.rows) {
        if (wanted.has(row.id)) found.set(row.id, row.running);
      }
      cursor = page.next;
    } while (cursor !== undefined && found.size < wanted.size);
    return found;
  }

  private startTyping(chatId: string, target: TelegramTarget): void {
    if (this.active.has(chatId) || this.stopped) return;
    const controller = new AbortController();
    const loop = (async () => {
      try {
        await this.type(chatId, target, controller);
      } catch (error) {
        if (!controller.signal.aborted && !this.stopped) {
          await this.log(`could not show typing in chat ${chatId}: ${messageOf(error)}`);
        }
      } finally {
        if (this.active.get(chatId)?.controller === controller) this.active.delete(chatId);
      }
    })();
    this.active.set(chatId, { controller, loop, seenRunning: false });
    this.loops.add(loop);
    void loop.then(
      () => this.loops.delete(loop),
      () => this.loops.delete(loop),
    );
  }

  /** Sends the indicator now, then again after each interval, until stopped. */
  private async type(chatId: string, target: TelegramTarget, controller: AbortController): Promise<void> {
    let next = this.clock();
    let warned = false;
    while (!controller.signal.aborted && !this.stopped) {
      const wait = next - this.clock();
      if (wait > 0) await this.wait(wait, controller.signal);
      if (controller.signal.aborted || this.stopped) return;
      try {
        await this.api.sendChatAction({
          chatId: target.chatId,
          action: "typing",
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: controller.signal,
        });
      } catch (error) {
        if (await this.topics.refused(target, error)) return;
        if (!controller.signal.aborted && !this.stopped && !warned) {
          warned = true;
          void this.log(`could not show typing in chat ${chatId}: ${messageOf(error)}`).catch(() => undefined);
        }
      }
      next = this.clock() + this.intervalMs;
    }
  }

  /** Ends the indicator of one chat and waits for its loop to finish. */
  private async stopTyping(chatId: string): Promise<void> {
    const typing = this.active.get(chatId);
    if (typing === undefined) return;
    this.active.delete(chatId);
    typing.controller.abort();
    await typing.loop;
  }

  private async log(message: string): Promise<void> {
    await this.ctx.logger.write(message);
  }
}
