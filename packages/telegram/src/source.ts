/**
 * The source side of the Telegram plugin: long-polls `getUpdates` and turns a
 * private message from a listed user into one user message on that user's bound
 * chat. A message from anyone else is recorded and starts nothing.
 *
 * Dedupe is never the offset. Every update is recorded once as
 * `telegram/update` keyed by its `update_id`, but what keeps a resent update
 * from writing a second message is the bound chat itself: a message is written
 * only when no message of a chat bound to this Telegram chat has a source ref
 * equal to the update id. The settings (`users`, `bot`) are read once, when
 * the source starts.
 */

import {
  CHAT_TYPE,
  MESSAGE_EVENT,
  allMessages,
  chatData,
  parseCommand,
  titleFromMessage,
} from "@operad-io/chat";
import { Uploads, messageOf, type SourceContext, type SourceHandle } from "@operad-io/engine";
import type { BotApi, TelegramMessage, TelegramUpdate } from "./api.ts";
import { stripBotName, PENDING_COMMAND, type CommandResponder } from "./commands.ts";
import { downloadMedia, failedLine, mediaOf, tooLargeLine } from "./files.ts";
import type { PendingResponder } from "./pending.ts";
import { recordSender } from "./senders.ts";
import { telegramSettings } from "./settings.ts";
import { readAlbums, readOffset, readTopicName, writeAlbum, writeOffset, writeTopicName } from "./state.ts";
import { TELEGRAM_SOURCE, TopicBindings, telegramChannel, telegramTargetOf, type TelegramTarget } from "./targets.ts";

/** The event type the source records an incoming update as. */
export const UPDATE_EVENT = "update";

export { TELEGRAM_SOURCE, telegramChannel } from "./targets.ts";

/** The reaction that says a message was received. */
export const RECEIVED_REACTION = "👀";

/** The longest summary an update event carries. */
const SUMMARY_MAX = 300;

/** How many recently changed chats the source keeps for a resent message. */
export const RECENT_CHATS_MAX = 8;

/** How long an album waits for the next item before it becomes one message. */
export const ALBUM_QUIET_MS = 300;

/** A delay that ends early when the signal is aborted. */
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** What the source asks of the typing side: show an indicator on receipt. */
export interface TypingResponder {
  /** Starts the indicator for an accepted message before its run is reported. */
  received(chatId: string, target: TelegramTarget): void;
}

export interface TelegramSourceOptions {
  readonly api: BotApi;
  readonly clock?: (() => number) | undefined;
  /** The id of the token's bot, which the offset counts for. */
  readonly botId?: string | undefined;
  /** How long Telegram may hold a long poll open. */
  readonly longPollSecs?: number | undefined;
  /** The pause after a poll that failed. */
  readonly pollIntervalMs?: number | undefined;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  /** Takes the taps on pending items' buttons and the replies to their messages. */
  readonly pending?: PendingResponder | undefined;
  /** Takes a command's text, the greeting `/start` and the taps on a command's choices. */
  readonly commands?: CommandResponder | undefined;
  /** Shows typing as soon as an ordinary message is accepted. */
  readonly typing?: TypingResponder | undefined;
  /** Called after files are written and before their message is recorded; a test stops here. */
  readonly afterDownload?: ((messageId: number) => void | Promise<void>) | undefined;
  /** The topic bindings, shared by every sender of this plugin run. */
  readonly topics?: TopicBindings | undefined;
}

/** One bound chat and whether it still takes messages. */
export interface BoundChat {
  readonly id: string;
  readonly closed: boolean;
}

/** Every chat bound to Telegram, or to one channel, newest first. */
export async function boundChats(
  ctx: Pick<SourceContext, "store">,
  channel?: string,
): Promise<readonly BoundChat[]> {
  const found: BoundChat[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.store.list(CHAT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      const data = chatData(object.data);
      if (channel !== undefined && !data.channels.includes(channel)) continue;
      if (channel === undefined && data.channels.length === 0) continue;
      found.push({ id: object.id, closed: data.closed });
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found.sort((left, right) => right.id.localeCompare(left.id));
}

/** The message text the source reads: text, else a caption. */
function messageText(message: TelegramMessage): string | undefined {
  const text = (message.text ?? message.caption ?? "").trim();
  return text.length === 0 ? undefined : text;
}

function summaryOf(message: TelegramMessage | undefined): string | undefined {
  if (message === undefined) return undefined;
  const text = messageText(message);
  if (text === undefined) return undefined;
  const first = text.split(/\r?\n/)[0]?.trim() ?? "";
  return first.length === 0 ? undefined : first.slice(0, SUMMARY_MAX);
}

/** The channel a Telegram chat binds a chat by. */
// The target one message belongs to: its private chat and, in a topic, its thread.
function targetOfMessage(message: TelegramMessage): TelegramTarget {
  return {
    chatId: message.chat.id,
    ...(message.message_thread_id === undefined ? {} : { threadId: message.message_thread_id }),
  };
}

// The service messages of a topic's life; they start no reply and open no chat.
interface TopicService {
  readonly kind: "created" | "edited" | "closed" | "reopened";
  readonly name?: string | undefined;
}

function topicServiceOf(message: TelegramMessage): TopicService | undefined {
  const created = message.forum_topic_created;
  if (created !== undefined) return { kind: "created", name: created.name };
  const edited = message.forum_topic_edited;
  if (edited !== undefined) return { kind: "edited", ...(edited.name === undefined ? {} : { name: edited.name }) };
  if (message.forum_topic_closed !== undefined) return { kind: "closed" };
  if (message.forum_topic_reopened !== undefined) return { kind: "reopened" };
  return undefined;
}

export class TelegramSource {
  private readonly ctx: SourceContext;
  private readonly api: BotApi;
  private readonly clock: () => number;
  private readonly botId: string | undefined;
  private readonly longPollSecs: number;
  private readonly pollIntervalMs: number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly controller = new AbortController();
  private readonly pending: PendingResponder | undefined;
  private readonly commands: CommandResponder | undefined;
  private readonly typing: TypingResponder | undefined;
  private readonly afterDownload: ((messageId: number) => void | Promise<void>) | undefined;
  private readonly topics: TopicBindings;
  private readonly uploads: Uploads;
  private readonly users: readonly number[];
  private readonly bot: string;
  /** Chats that changed recently, newest last; dedupe reads only these and the open chat. */
  private readonly recent = new Set<string>();

  constructor(ctx: SourceContext, options: TelegramSourceOptions) {
    this.ctx = ctx;
    this.api = options.api;
    this.clock = options.clock ?? ctx.clock;
    this.botId = options.botId;
    this.longPollSecs = options.longPollSecs ?? 30;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.wait = options.wait ?? delay;
    this.pending = options.pending;
    this.commands = options.commands;
    this.typing = options.typing;
    this.afterDownload = options.afterDownload;
    this.topics = options.topics ?? new TopicBindings(ctx);
    this.uploads = new Uploads({ home: ctx.home, clock: this.clock });
    const settings = telegramSettings(ctx.settings);
    this.users = settings.users;
    this.bot = settings.bot;
    if (ctx.signal.aborted) this.controller.abort();
    else ctx.signal.addEventListener("abort", () => this.controller.abort(), { once: true });
  }

  /** Reads every update after the recorded offset once and handles it. */
  async poll(): Promise<readonly TelegramUpdate[]> {
    const offset = readOffset(this.ctx.home, this.botId);
    const updates = [
      ...(await this.api.getUpdates({
        offset,
        timeoutSecs: this.longPollSecs,
        signal: this.controller.signal,
      })),
    ];
    const albums = new Map<string, TelegramUpdate[]>();
    const addAlbum = (update: TelegramUpdate): string | undefined => {
      const key = this.albumKeyOf(update);
      if (key === undefined) return undefined;
      const group = albums.get(key) ?? [];
      group.push(update);
      albums.set(key, group);
      return key;
    };
    for (const update of updates) addAlbum(update);
    // A long poll may return the first item of an album before the others. Wait
    // for the quiet, then read again for late items while the offset stays put.
    if (albums.size > 0) {
      const seen = new Set(updates.map((update) => update.update_id));
      while (!this.controller.signal.aborted) {
        await this.wait(ALBUM_QUIET_MS, this.controller.signal);
        if (this.controller.signal.aborted) break;
        const more = await this.api.getUpdates({
          offset,
          timeoutSecs: 0,
          signal: this.controller.signal,
        });
        const fresh = more.filter((update) => !seen.has(update.update_id));
        if (fresh.length === 0) break;
        for (const update of fresh) {
          seen.add(update.update_id);
          updates.push(update);
          addAlbum(update);
        }
      }
    }
    // One update that cannot be handled is logged and does not stop the ones
    // after it. An album counts as handled together, once its message is
    // written. The offset is the longest run of handled updates from the
    // offset: a failed or unhandled update between two album items is read
    // again, while the album is found by the ref of its highest item.
    const handled = new Set<number>();
    const seenAlbums = new Set<string>();
    for (const update of updates) {
      if (this.controller.signal.aborted) break;
      const key = this.albumKeyOf(update);
      try {
        if (key === undefined) {
          await this.handle(update);
          handled.add(update.update_id);
        } else if (seenAlbums.has(key)) {
          // This item went with the album at its first update.
        } else {
          seenAlbums.add(key);
          const group = albums.get(key) ?? [update];
          await this.handleMedia(group);
          // The album is one message: once it is written, every item went with
          // it.
          for (const item of group) handled.add(item.update_id);
        }
      } catch (error) {
        if (this.controller.signal.aborted) break;
        await this.ctx.logger.write(`update ${update.update_id}: ${messageOf(error)}`);
      }
    }
    // A stop or a failure still confirms every update handled before the
    // first one that was not, so nothing handled twice and nothing lost.
    let confirmed = offset;
    for (const update of [...updates].sort((left, right) => left.update_id - right.update_id)) {
      if (!handled.has(update.update_id)) break;
      confirmed = Math.max(confirmed, update.update_id + 1);
    }
    if (confirmed > offset) {
      writeOffset(this.ctx.home, confirmed, this.clock(), this.botId);
    }
    return updates;
  }

  /** The long-poll loop; `stop` ends it and aborts a request in flight. */
  start(): SourceHandle {
    let stopped = false;
    const loop = async (): Promise<void> => {
      while (!stopped && !this.controller.signal.aborted) {
        let failed = false;
        try {
          await this.poll();
        } catch (error) {
          if (stopped || this.controller.signal.aborted) return;
          failed = true;
          await this.ctx.logger.write(`could not read updates: ${messageOf(error)}`);
        }
        if (stopped || this.controller.signal.aborted) return;
        // getUpdates already holds the request open when there is nothing new,
        // so a poll that came back is followed at once. Only a failed poll
        // waits, so a broken connection cannot spin.
        if (failed) await this.wait(this.pollIntervalMs, this.controller.signal);
      }
    };
    const running = loop();
    return {
      // Waiting for the loop is what keeps an old source from writing its
      // offset after a new source, on another token, has started.
      stop: async () => {
        stopped = true;
        this.controller.abort();
        await running;
      },
    };
  }

  /** A chat changed; keep it for the short dedupe list a resent update may need. */
  changed(chatId: string): void {
    this.remember(chatId);
  }

  private remember(chatId: string): void {
    this.recent.delete(chatId);
    this.recent.add(chatId);
    while (this.recent.size > RECENT_CHATS_MAX) {
      const oldest = this.recent.values().next().value;
      if (oldest === undefined) return;
      this.recent.delete(oldest);
    }
  }

  private async handle(update: TelegramUpdate): Promise<void> {
    const key = String(update.update_id);
    if (update.callback_query !== undefined) {
      // A tap is handled by the pending side or the command side; either way
      // it is recorded once.
      await this.pending?.handleCallback(update.callback_query);
      await this.commands?.handleCallback(update.callback_query);
      await this.record(key);
      return;
    }
    const message = update.message;
    if (message === undefined) {
      await this.record(key);
      return;
    }
    const service = topicServiceOf(message);
    if (service !== undefined) {
      const target = targetOfMessage(message);
      const from = message.from?.id;
      // Only a listed user's topic names a chat; anyone else's service message is
      // recorded and changes nothing (ADR 0033 D6).
      if (
        message.chat.type === "private" &&
        target.threadId !== undefined &&
        service.name !== undefined &&
        from !== undefined &&
        this.users.includes(from)
      ) {
        writeTopicName(this.ctx.home, target.chatId, target.threadId, service.name, this.clock());
      }
      await this.record(key, undefined, summaryOf(message));
      return;
    }
    const summary = summaryOf(message);
    const from = message.from?.id;
    const listed = from !== undefined && this.users.includes(from);
    const raw = messageText(message);
    const media = mediaOf(message);
    // A group, a channel, an unlisted sender or a message with no text and no
    // file is recorded and stops there: no chat, no reply, nothing started. A
    // command from anyone else is dropped the same way, without a reply.
    if (message.chat.type !== "private" || !listed || (raw === undefined && media.length === 0)) {
      // While nobody is listed, who wrote is kept for the setup to confirm (ADR 0033 D9).
      if (message.chat.type === "private" && this.users.length === 0 && message.from !== undefined) {
        await recordSender(this.ctx.store, message.from, this.clock());
      }
      await this.record(key, undefined, summary);
      return;
    }
    // A reply to an item's message that takes a note is that item's answer; a
    // message that is not one is an ordinary message to the chat. A file keeps
    // its caption in this check, so a secret question withholds it too.
    if (this.pending !== undefined && message.reply_to_message !== undefined) {
      const handled = await this.pending.handleReply(message);
      if (handled !== false) {
        // The caption can answer the item; the file it came with is then not a
        // message of the chat, and the person is told so rather than nothing.
        if (handled === "answered" && media.length > 0) await this.fileNotPassed(targetOfMessage(message));
        await this.record(key, undefined, handled === "withheld" ? undefined : summary);
        return;
      }
    }
    // A file is an ordinary message, never a command.
    if (media.length > 0) {
      await this.handleMedia([update]);
      return;
    }
    if (raw === undefined) {
      await this.record(key, undefined, summary);
      return;
    }
    // `/model@operad_bot sonnet` is `/model sonnet`.
    const text = stripBotName(raw);

    // Telegram's own `/start` is a greeting that points at `/help`; it never
    // starts a reply and never needs a chat.
    const target = targetOfMessage(message);
    if (this.commands !== undefined && (await this.commands.greet(text, target))) {
      await this.record(key, undefined, summary);
      return;
    }

    const channel = telegramChannel(target.chatId, target.threadId);
    const bound = await this.boundChats(channel);
    // Dedupe against the open chat and the chats that changed recently, not
    // every chat this Telegram chat was ever bound to.
    for (const chat of bound) {
      if (chat.closed && !this.recent.has(chat.id)) continue;
      const previous = this.messageFrom(chat.id, key);
      if (previous === undefined) continue;
      // The message is already written; recording the event sendMessage uses
      // again finishes a reply whose event was lost and starts nothing twice.
      if (!chat.closed) {
        await this.ctx.emit({
          source: TELEGRAM_SOURCE,
          type: MESSAGE_EVENT,
          key: previous.id,
          object: `chat:${previous.chatId}`,
        });
      }
      this.remember(previous.chatId);
      await this.record(key, previous.chatId, summary);
      return;
    }

    const open = bound.find((chat) => !chat.closed);
    const parsed = parseCommand(text);
    const topicName =
      target.threadId === undefined ? undefined : readTopicName(this.ctx.home, target.chatId, target.threadId);
    // A chat opened by a command is not titled by the command's text; a topic
    // chat takes the name Telegram gave the topic when it gave one.
    const title = topicName ?? (parsed === undefined ? text : undefined);
    const chatId = open?.id ?? (await this.openBoundChat(channel, title, from));
    this.remember(chatId);
    const command =
      parsed === undefined || this.commands === undefined
        ? undefined
        : await this.commands.command(chatId, parsed.name);
    // A command that takes one choice and was sent without it answers with
    // its choices instead of running; a tap runs it as `/<name> <choice>`.
    if (
      command !== undefined &&
      this.commands !== undefined &&
      (await this.commands.offer(command, text, chatId, target))
    ) {
      await this.record(key, chatId, summary);
      await this.commands.refresh(chatId);
      return;
    }
    // `/pending` holds the pending pass until its count line; a line that could
    // not be sent still lets the items it prepared go.
    const pendingCommand =
      command !== undefined && command.info.action === PENDING_COMMAND && command.info.plugin === TELEGRAM_SOURCE;
    try {
      // The chat's type is known here; another type may hold the same bare id.
      const result = await this.ctx.client.act("chat:send", `chat:${chatId}`, {
        args: { note: text, ref: key },
        actor: { via: TELEGRAM_SOURCE, id: String(from) },
      });
      // An ordinary message is acknowledged at once, before its run is reported.
      // A command's outcome is its answer, so it gets neither a reaction nor typing.
      if (command === undefined) {
        this.typing?.received(chatId, target);
        await this.react(message);
      }
      // What a command returned is the answer the person who typed it sees; an
      // ordinary message's "sent ..." is not sent back.
      if (command !== undefined) {
        const outcome = typeof result.value === "string" && result.value.trim().length > 0 ? result.value : "done";
        await this.commands?.say(target, outcome);
      }
    } finally {
      // `/pending` sends its count as a command's answer, then the items it prepared.
      if (pendingCommand) await this.pending?.show(target);
    }
    await this.record(key, chatId, summary);
    if (command !== undefined || open === undefined) await this.commands?.refresh(chatId);
  }

  /** The album key of an accepted file update, or undefined when it is not one. */
  private albumKeyOf(update: TelegramUpdate): string | undefined {
    const message = update.message;
    if (message === undefined || message.media_group_id === undefined) return undefined;
    if (message.chat.type !== "private") return undefined;
    const from = message.from?.id;
    if (from === undefined || !this.users.includes(from)) return undefined;
    if (mediaOf(message).length === 0) return undefined;
    const group = `${message.chat.id}:${from}:${message.media_group_id}`;
    return message.message_thread_id === undefined ? group : `${message.chat.id}:${message.message_thread_id}:${from}:${message.media_group_id}`;
  }

  /**
   * One chat message from one update or one album: every file is fetched into
   * the bound chat's attachment directory, the caption is its text, and a
   * file that is too large or cannot be fetched gets one line and keeps the rest.
   */
  private async handleMedia(updates: readonly TelegramUpdate[]): Promise<void> {
    this.throwIfStopped();
    const items: { readonly update: TelegramUpdate; readonly message: TelegramMessage }[] = [];
    for (const update of updates) {
      if (update.message !== undefined) items.push({ update, message: update.message });
    }
    items.sort((left, right) => left.message.message_id - right.message.message_id);
    const first = items[0];
    if (first === undefined) return;
    const from = first.message.from?.id;
    if (from === undefined) return;
    const target = targetOfMessage(first.message);
    const channel = telegramChannel(target.chatId, target.threadId);
    const keys = items.map((item) => String(item.update.update_id));
    const albumKey = this.albumKeyOf(first.update);
    const highest = Math.max(...items.map((item) => item.update.update_id));
    const said = items.find((item) => messageText(item.message) !== undefined);
    const caption = said === undefined ? undefined : messageText(said.message);
    const summary = said === undefined ? undefined : summaryOf(said.message);
    const replied = items.find((item) => item.message.reply_to_message !== undefined);
    const replyTo = said?.message.reply_to_message ?? replied?.message.reply_to_message;
    if (this.pending !== undefined && replyTo !== undefined && replied !== undefined) {
      const handled = await this.pending.handleReply({
        ...(said?.message ?? replied.message),
        ...(caption === undefined ? {} : { caption }),
        reply_to_message: replyTo,
      });
      if (handled !== false) {
        // The caption can answer the item; the files it came with are then not a
        // message of the chat, and the person is told so rather than nothing.
        if (handled === "answered") await this.fileNotPassed(target);
        for (const item of items) {
          await this.record(
            String(item.update.update_id),
            undefined,
            handled === "withheld" ? undefined : summary,
          );
        }
        this.rememberAlbum(albumKey, highest);
        return;
      }
    }
    const bound = await this.boundChats(channel);
    this.throwIfStopped();
    for (const chat of bound) {
      if (chat.closed && !this.recent.has(chat.id)) continue;
      const previous = keys
        .map((key) => this.messageFrom(chat.id, key))
        .find((message) => message !== undefined);
      if (previous === undefined) continue;
      // The message is already written; recording its event again finishes a
      // reply whose event was lost and starts nothing twice.
      if (!chat.closed) {
        await this.ctx.emit({
          source: TELEGRAM_SOURCE,
          type: MESSAGE_EVENT,
          key: previous.id,
          object: `chat:${previous.chatId}`,
        });
      }
      this.remember(previous.chatId);
      for (const key of keys) await this.record(key, previous.chatId, summary);
      this.rememberAlbum(albumKey, highest);
      return;
    }
    // An album with no message any open or recent chat holds was still handled:
    // a withheld reply wrote no message, and a chat closed before a restart is
    // not read for one. Its items are recorded once and never become a message.
    if (albumKey !== undefined) {
      const handled = readAlbums(this.ctx.home, this.botId)[albumKey];
      if (handled !== undefined && highest <= handled.max) {
        for (const item of items) await this.record(String(item.update.update_id), undefined, summary);
        return;
      }
    }

    const open = bound.find((chat) => !chat.closed);
    const files: string[] = [];
    const lines: string[] = [];
    for (const item of items) {
      for (const media of mediaOf(item.message)) {
        const outcome = await downloadMedia({
          api: this.api,
          uploads: this.uploads,
          media,
          messageId: item.message.message_id,
          signal: this.controller.signal,
          log: async (line) => {
            await this.ctx.logger.write(line);
          },
        });
        if (outcome.ok) files.push(outcome.ref);
        else lines.push(outcome.reason === "too-large" ? tooLargeLine(outcome.name) : failedLine(outcome.name));
      }
    }
    if (files.length > 0) await this.afterDownload?.(first.message.message_id);
    this.throwIfStopped();
    // Nothing made it through and there is no words beside it: no chat is opened.
    if (caption === undefined && files.length === 0) {
      for (const item of items) await this.record(String(item.update.update_id), open?.id, summary);
      await this.sendLines(target, lines);
      this.rememberAlbum(albumKey, highest);
      return;
    }
    const topicName =
      target.threadId === undefined ? undefined : readTopicName(this.ctx.home, target.chatId, target.threadId);
    const chatId = open?.id ?? (await this.openBoundChat(channel, topicName ?? caption, from));
    this.remember(chatId);
    this.throwIfStopped();
    await this.ctx.client.act("chat:send", `chat:${chatId}`, {
      args: {
        note: caption ?? "",
        // The ref is the album's highest item: if an update arrived between
        // two items and is read on its own first, the items after it come
        // back with that highest one and match this message.
        ref: String(highest),
        attachments: files,
      },
      actor: { via: TELEGRAM_SOURCE, id: String(from) },
    });
    this.throwIfStopped();
    // A file message is ordinary, so it is acknowledged as one.
    this.typing?.received(chatId, target);
    for (const item of items) {
      this.throwIfStopped();
      await this.react(item.message);
    }
    // The message is recorded before the lines that did not make it: a read
    // that comes back finds it by its ref and sends no line a second time.
    for (const item of items) {
      this.throwIfStopped();
      await this.record(String(item.update.update_id), chatId, summary);
    }
    await this.sendLines(target, lines);
    this.rememberAlbum(albumKey, highest);
    this.throwIfStopped();
    if (open === undefined) await this.commands?.refresh(chatId);
  }

  /** One line for each file that did not make it; a line that cannot go is logged. */
  private async sendLines(target: TelegramTarget, lines: readonly string[]): Promise<void> {
    for (const line of lines) {
      if (this.topics.isGone(target)) return;
      try {
        await this.api.sendMessage({
          chatId: target.chatId,
          text: line,
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: this.controller.signal,
        });
      } catch (error) {
        this.throwIfStopped();
        if (await this.topics.refused(target, error)) return;
        await this.ctx.logger.write(`could not tell chat ${target.chatId} about a file: ${messageOf(error)}`);
      }
    }
  }

  /** Tells the person that a caption answered the item, so the file itself did not go. */
  private async fileNotPassed(target: TelegramTarget): Promise<void> {
    if (this.topics.isGone(target)) return;
    try {
      await this.api.sendMessage({
        chatId: target.chatId,
        text: "The caption was taken as your answer; the file was not passed on.",
        ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
        signal: this.controller.signal,
      });
    } catch (error) {
      this.throwIfStopped();
      if (await this.topics.refused(target, error)) return;
      await this.ctx.logger.write(`could not tell chat ${target.chatId} that a file was not passed on: ${messageOf(error)}`);
    }
  }

  private rememberAlbum(key: string | undefined, highest: number): void {
    if (key === undefined) return;
    writeAlbum(this.ctx.home, key, highest, this.clock(), this.botId);
  }

  /** A stop during a file or its album leaves the update for the next run. */
  private throwIfStopped(): void {
    if (this.controller.signal.aborted) throw new Error("the Telegram source stopped");
  }

  /** Marks an accepted message as received; a refusal is logged once and changes nothing else. */
  private async react(message: TelegramMessage): Promise<void> {
    try {
      await this.api.setMessageReaction({
        chatId: message.chat.id,
        messageId: message.message_id,
        reaction: RECEIVED_REACTION,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (await this.topics.refused(targetOfMessage(message), error)) return;
      await this.ctx.logger.write(
        `could not react to message ${message.message_id}: ${messageOf(error)}`,
      );
    }
  }

  private async record(key: string, chatId?: string, summary?: string): Promise<void> {
    const event = {
      source: TELEGRAM_SOURCE,
      type: UPDATE_EVENT,
      key,
      ...(chatId === undefined ? {} : { object: `chat:${chatId}` }),
      ...(summary === undefined ? {} : { summary }),
    };
    await this.ctx.emit(event);
  }

  /** Every chat bound to this channel, newest first. */
  private boundChats(channel: string): Promise<readonly BoundChat[]> {
    return boundChats(this.ctx, channel);
  }

  /** The message already written for this update on a chat, if any. */
  private messageFrom(chatId: string, key: string): { readonly id: string; readonly chatId: string } | undefined {
    const found = allMessages(this.ctx.store, chatId).find(
      (message) =>
        message.role === "user" &&
        message.source.kind === TELEGRAM_SOURCE &&
        message.source.ref === key,
    );
    return found === undefined ? undefined : { id: found.id, chatId };
  }

  private async openBoundChat(channel: string, text: string | undefined, userId: number): Promise<string> {
    // A typed id: another plugin's type may hold an object under the same bare
    // id (the bot plugin's nightly tidy keeps one per bot), and a bare id is
    // then ambiguous.
    const botName = this.bot.startsWith("bot:") ? this.bot.slice("bot:".length) : this.bot;
    const opened = await this.ctx.client.act("bot:chat", `bot:${botName}`, {
      args: { title: (text === undefined ? undefined : titleFromMessage(text)) ?? "Telegram", channels: [channel] },
      actor: { via: TELEGRAM_SOURCE, id: String(userId) },
    });
    if (opened.opens === undefined || !opened.opens.startsWith("chat:")) {
      throw new Error("bot:chat opened no chat");
    }
    // A new chat on this channel makes its topic usable again after a gone one.
    const target = telegramTargetOf(channel);
    if (target !== undefined) this.topics.rebound(target);
    return opened.opens.slice("chat:".length);
  }
}
