// Where one bound chat sends in Telegram: a private chat, and the topic thread
// inside it when the chat belongs to a topic. A chat with no thread is the
// user's own chat and the bot's main chat (ADR 0033 D5).
//
// The channel string a chat stores names the pair: `telegram:<chat>` for the
// user's chat and `telegram:<chat>:<thread>` for one topic. A Telegram chat
// Telegram reports as gone loses that channel, so its operad chat stays open
// but takes no more messages from or to that topic.

import { CHAT_TYPE } from "@operad-io/chat";
import { messageOf, type SourceContext } from "@operad-io/engine";
import { isThreadGone } from "./api.ts";

// The source of every event and channel this plugin handles.
export const TELEGRAM_SOURCE = "telegram";

// One Telegram conversation: a private chat, with a topic thread when it has one.
export interface TelegramTarget {
  readonly chatId: number;
  readonly threadId?: number | undefined;
}

// The channel a bound chat stores for one Telegram target.
export function telegramChannel(chatId: string | number, threadId?: string | number | undefined): string {
  return threadId === undefined
    ? `${TELEGRAM_SOURCE}:${chatId}`
    : `${TELEGRAM_SOURCE}:${chatId}:${threadId}`;
}

// The target one channel names, or undefined when another plugin owns it.
export function telegramTargetOf(channel: string): TelegramTarget | undefined {
  const prefix = `${TELEGRAM_SOURCE}:`;
  if (!channel.startsWith(prefix)) return undefined;
  const parts = channel.slice(prefix.length).split(":");
  if (parts.length === 1) {
    const chatId = Number(parts[0]);
    return Number.isInteger(chatId) ? { chatId } : undefined;
  }
  if (parts.length !== 2) return undefined;
  const chatId = Number(parts[0]);
  const threadId = Number(parts[1]);
  if (!Number.isInteger(chatId) || !Number.isInteger(threadId) || threadId <= 0) return undefined;
  return { chatId, threadId };
}

// Every Telegram target the channels name, in the order they are stored.
export function telegramTargetsOf(channels: readonly string[]): readonly TelegramTarget[] {
  const found: TelegramTarget[] = [];
  for (const channel of channels) {
    const target = telegramTargetOf(channel);
    if (target !== undefined) found.push(target);
  }
  return found;
}

// The Telegram chat ids the channels name, with a topic's chat counted once.
export function telegramChatsOf(channels: readonly string[]): readonly number[] {
  const found: number[] = [];
  for (const target of telegramTargetsOf(channels)) {
    if (!found.includes(target.chatId)) found.push(target.chatId);
  }
  return found;
}

// The same target, made from a bare chat id when a caller passes one.
export function asTarget(target: number | TelegramTarget): TelegramTarget {
  return typeof target === "number" ? { chatId: target } : target;
}

// A key that tells two topics of one chat apart in the plugin's own state.
export function targetKey(target: TelegramTarget): string {
  return target.threadId === undefined ? String(target.chatId) : `${target.chatId}:${target.threadId}`;
}

// The bindings of topics Telegram reported gone. The first send that is refused
// because the thread no longer exists drops the channel from the operad chat;
// later senders see it gone and send nothing more. The operad chat itself stays
// open and keeps taking messages from the apps.
export class TopicBindings {
  private readonly ctx: SourceContext;
  private readonly gone = new Set<string>();

  constructor(ctx: SourceContext) {
    this.ctx = ctx;
  }

  // Whether this topic's thread is already known to be gone.
  isGone(target: TelegramTarget): boolean {
    return target.threadId !== undefined && this.gone.has(telegramChannel(target.chatId, target.threadId));
  }

  // The binding was refused as a missing thread: log it once and drop the channel.
  async drop(target: TelegramTarget, error?: unknown): Promise<boolean> {
    if (target.threadId === undefined) return false;
    const channel = telegramChannel(target.chatId, target.threadId);
    if (this.gone.has(channel)) return false;
    this.gone.add(channel);
    try {
      let cursor: string | undefined;
      do {
        const page = await this.ctx.store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
        for (const object of page.objects) {
          const data = object.data;
          if (!Array.isArray(data.channels) || !data.channels.includes(channel)) continue;
          const channels = data.channels.filter((value) => value !== channel);
          await this.ctx.store.put(CHAT_TYPE, object.id, { ...data, channels }, TELEGRAM_SOURCE);
        }
        cursor = page.next;
      } while (cursor !== undefined);
    } catch (caught) {
      await this.ctx.logger.write(`could not drop the binding of a gone Telegram topic: ${messageOf(caught)}`);
    }
    const reason = error === undefined ? "" : `: ${messageOf(error)}`;
    await this.ctx.logger.write(
      `the topic ${target.threadId} of Telegram chat ${target.chatId} is gone; its binding is dropped${reason}`,
    );
    return true;
  }

  // Drops the binding when this failure says the thread is gone.
  async refused(target: TelegramTarget, error: unknown): Promise<boolean> {
    if (!isThreadGone(error)) return false;
    await this.drop(target, error);
    return true;
  }
}
