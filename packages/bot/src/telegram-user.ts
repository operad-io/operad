/**
 * Allowing a Telegram account (ADR 0033 D9): a bot's agent proposes adding one
 * to `telegram.users`, and only one the `telegram` plugin saw write to the bot.
 * The names a person reads come from that record, never from the agent.
 */

import { isRecord, type ObjectStore } from "@operad-io/engine";
import { BotError } from "./bot.ts";
import { titleLanguage } from "./setup-git.ts";

/** The object type `telegram` keeps a sender in; internal to both plugins. */
const SENDER_TYPE = "telegram-sender";

/** The title of a proposal, in English and Chinese. */
export const TELEGRAM_ACCOUNT_TITLE = "Telegram account";
export const TELEGRAM_ACCOUNT_TITLE_ZH = "Telegram 账号";

/** The heading of the review, in English and Chinese. */
export const ALLOW_TELEGRAM_ACCOUNT = "Allow a Telegram account";
export const ALLOW_TELEGRAM_ACCOUNT_ZH = "允许一个 Telegram 账号";

/** What a proposal to allow a Telegram account stores. */
export interface TelegramUserChange {
  readonly id: number;
  /** The account's name and username as Telegram gave them. */
  readonly name: string | null;
  readonly username: string | null;
  /** The language of the proposal's title and review heading; old proposals are English. */
  readonly language: "en" | "zh";
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function telegramUserChangeOf(value: unknown): TelegramUserChange | undefined {
  if (!isRecord(value) || typeof value.id !== "number" || !Number.isInteger(value.id)) return undefined;
  return {
    id: value.id,
    name: textOrNull(value.name),
    username: textOrNull(value.username),
    language: value.language === "zh" ? "zh" : "en",
  };
}

/** The sender recorded under this id; refused when none wrote to the bot. */
export async function senderChange(store: ObjectStore, id: string): Promise<TelegramUserChange> {
  const found = /^\d+$/.test(id) ? telegramUserChangeOf((await store.get(SENDER_TYPE, id))?.data) : undefined;
  if (found === undefined) {
    throw new BotError(`bot telegram-user: no account "${id}" has written to the Telegram bot; it must send a message first`);
  }
  return found;
}

/** The account in one line, such as `Alice (@alice)`. */
export function accountName(change: TelegramUserChange): string {
  const username = change.username === null ? undefined : `@${change.username}`;
  if (change.name === null) return username ?? String(change.id);
  return username === undefined ? change.name : `${change.name} (${username})`;
}

/** The proposal's title, such as `Telegram account Alice (@alice)`. */
export function telegramUserTitle(change: TelegramUserChange): string {
  const title = change.language === "zh" ? TELEGRAM_ACCOUNT_TITLE_ZH : TELEGRAM_ACCOUNT_TITLE;
  return `${title} ${accountName(change)}`;
}

/** What a person reads before the account is allowed. */
export function telegramUserReview(change: TelegramUserChange): string {
  return [
    `## ${change.language === "zh" ? ALLOW_TELEGRAM_ACCOUNT_ZH : ALLOW_TELEGRAM_ACCOUNT}`,
    "",
    "```",
    `Name: ${change.name ?? "(none)"}`,
    `Username: ${change.username === null ? "(none)" : `@${change.username}`}`,
    `User id: ${change.id}`,
    "```",
    "",
    "Approve adds this account to `telegram.users`: its private messages to your Telegram bot become your chat messages, and it can answer what waits for you there. The name is what the account's owner typed. Reject leaves the settings as they are.",
  ].join("\n");
}

/** The `telegram` settings with the account added once. */
export function allowUser(settings: Readonly<Record<string, unknown>>, id: number): Record<string, unknown> {
  const users = Array.isArray(settings.users) ? settings.users : [];
  return { ...settings, users: users.includes(id) ? users : [...users, id] };
}

/** The language a new proposal is written in: the computer's. */
export function proposalLanguage(): "en" | "zh" {
  return titleLanguage();
}
