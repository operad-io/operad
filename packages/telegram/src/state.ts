/**
 * The plugin's own state file, `<home>/telegram/state.json`. It holds how far
 * `getUpdates` has been read; dedupe never depends on it, only the next request
 * does, so a process killed before the file is written reads the update again
 * and the event key keeps it one.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord, type AskQuestionAnswer } from "@operad-io/engine";
import { writeJsonAtomicSync } from "@operad-io/engine/platform";

/** The directory the plugin keeps its own files in. */
export function telegramStateDirectory(home: string): string {
  return join(home, "telegram");
}

/** The file the next `getUpdates` offset is in. */
export function telegramStatePath(home: string): string {
  return join(telegramStateDirectory(home), "state.json");
}

/**
 * The recorded offset; 0 when the file is missing or unusable, and when it was
 * recorded for another bot: the update ids of one bot say nothing of another's.
 */
export function readOffset(home: string, bot?: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramStatePath(home), "utf8"));
  } catch {
    return 0;
  }
  if (!isRecord(parsed)) return 0;
  if (bot !== undefined && typeof parsed.bot === "string" && parsed.bot !== bot) return 0;
  const offset = parsed.offset;
  return typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0;
}

/** Records the next offset, the time it was written and the bot it counts for, keeping what else the file holds. */
export function writeOffset(home: string, offset: number, at: number, bot?: string): void {
  const state = stateOf(home) ?? {};
  writeJsonAtomicSync(telegramStatePath(home), { ...state, offset, at, ...(bot === undefined ? {} : { bot }) });
}

/**
 * What is known of one album: its highest update id and when it was handled.
 * An album is one message, so a later read of only some of its items finds it
 * here even when its message no longer shows it (a withheld reply, or a chat
 * closed before a restart).
 */
export interface HandledAlbum {
  readonly max: number;
  readonly at: number;
}

/** How many handled albums the state keeps, newest first. */
export const RECENT_ALBUMS_MAX = 32;

function stateOf(home: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(telegramStatePath(home), "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function albumsOf(value: unknown): Record<string, HandledAlbum> {
  if (!isRecord(value)) return {};
  const found: Record<string, HandledAlbum> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.max !== "number" || typeof entry.at !== "number") continue;
    found[key] = { max: entry.max, at: entry.at };
  }
  return found;
}

/** Every handled album, by its group key; empty for another bot's state. */
export function readAlbums(home: string, bot?: string): Readonly<Record<string, HandledAlbum>> {
  const state = stateOf(home);
  if (state === undefined) return {};
  if (bot !== undefined && typeof state.bot === "string" && state.bot !== bot) return {};
  return albumsOf(state.albums);
}

/** Records an album as handled, keeping only the newest {@link RECENT_ALBUMS_MAX}. */
export function writeAlbum(home: string, key: string, max: number, at: number, bot?: string): void {
  const state = stateOf(home) ?? {};
  const albums = { ...albumsOf(state.albums), [key]: { max, at } };
  const kept = Object.entries(albums)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, RECENT_ALBUMS_MAX);
  writeJsonAtomicSync(telegramStatePath(home), {
    ...state,
    albums: Object.fromEntries(kept),
    ...(bot === undefined ? {} : { bot }),
  });
}

// One topic's name, kept when Telegram's service message gives it.
export interface TopicName {
  readonly name: string;
  /** When the name was last written; 0 for an entry from before it was kept. */
  readonly at?: number | undefined;
}

// The names of the topics Telegram named, by Telegram chat and thread.
export type TopicState = Readonly<Record<string, TopicName>>;

/** How many topic names the state keeps, newest first. */
export const RECENT_TOPICS_MAX = 64;

export function telegramTopicsPath(home: string): string {
  return join(telegramStateDirectory(home), "topics.json");
}

function topicKey(chatId: number, threadId: number): string {
  return `${chatId}:${threadId}`;
}

export function readTopics(home: string): TopicState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramTopicsPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const topics: Record<string, TopicName> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isRecord(value) && typeof value.name === "string" && value.name.length > 0) {
      topics[key] = {
        name: value.name,
        ...(typeof value.at === "number" && Number.isFinite(value.at) ? { at: value.at } : {}),
      };
    }
  }
  return topics;
}

// The name Telegram gave a topic, when it gave one.
export function readTopicName(home: string, chatId: number, threadId: number): string | undefined {
  return readTopics(home)[topicKey(chatId, threadId)]?.name;
}

// Remembers the name a topic's created or edited service message gives, keeping
// only the newest {@link RECENT_TOPICS_MAX} so the file cannot grow without bound.
export function writeTopicName(home: string, chatId: number, threadId: number, name: string, at: number): void {
  if (name.length === 0) return;
  const state = readTopics(home);
  const topics = { ...state, [topicKey(chatId, threadId)]: { name, at } };
  const kept = Object.entries(topics)
    .sort((left, right) => (right[1].at ?? 0) - (left[1].at ?? 0))
    .slice(0, RECENT_TOPICS_MAX);
  writeJsonAtomicSync(telegramTopicsPath(home), Object.fromEntries(kept));
}

/** The file the connected bot's username is in. */
export function telegramBotPath(home: string): string {
  return join(telegramStateDirectory(home), "bot.json");
}

/** The username of the bot the token was last checked for. */
export function readBotName(home: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramBotPath(home), "utf8"));
  } catch {
    return undefined;
  }
  return isRecord(parsed) && typeof parsed.username === "string" ? parsed.username : undefined;
}

export function writeBotName(home: string, username: string): void {
  writeJsonAtomicSync(telegramBotPath(home), { username });
}

/** What was sent of one assistant message. */
export interface SentRecord {
  /** How many chunks of the message reached Telegram. */
  readonly chunks: number;
  /** How many of the message's files were handled: sent, or answered with a line. */
  readonly files?: number | undefined;
  /** The Telegram `message_id` of the last chunk sent. */
  readonly telegramId?: number | undefined;
  /** The whole message is sent. */
  readonly done: boolean;
  /** Sending gave up; the chat's history says so. */
  readonly failed?: true | undefined;
  /** When the message was recorded, epoch milliseconds; missing on an older record. */
  readonly at?: number | undefined;
}

/** What the reply side remembers: since when it counts, and what it sent. */
export interface SentState {
  /** Epoch milliseconds before which a message is no longer new; a full sweep moves it forward. */
  readonly since: number;
  readonly sent: Readonly<Record<string, SentRecord>>;
}

/** The file the sent messages are recorded in. */
export function telegramSentPath(home: string): string {
  return join(telegramStateDirectory(home), "sent.json");
}

function recordOf(value: unknown): SentRecord | undefined {
  if (!isRecord(value) || typeof value.chunks !== "number" || typeof value.done !== "boolean") return undefined;
  return {
    chunks: value.chunks,
    done: value.done,
    ...(typeof value.files === "number" ? { files: value.files } : {}),
    ...(typeof value.telegramId === "number" ? { telegramId: value.telegramId } : {}),
    ...(value.failed === true ? { failed: true as const } : {}),
    ...(typeof value.at === "number" ? { at: value.at } : {}),
  };
}

/** How long a done record stays behind `since`; older done records are dropped. */
export const SENT_STATE_MARGIN_MS = 24 * 60 * 60 * 1_000;

/**
 * A bounded sent state: a send that is not done stays (so it can finish), and a
 * done record stays while it is within the margin before `since`. A record from
 * before `since` belongs to a message the sweep no longer reads, so dropping it
 * cannot send anything again; a missing `at` is treated as at `since`, keeping
 * a record written before this field existed.
 */
export function pruneSent(state: SentState, margin = SENT_STATE_MARGIN_MS): SentState {
  const cutoff = state.since - margin;
  const entries = Object.entries(state.sent);
  const kept = entries.filter(
    ([, record]) => record.done !== true || (record.at ?? state.since) >= cutoff,
  );
  if (kept.length === entries.length) return state;
  const sent: Record<string, SentRecord> = {};
  for (const [key, record] of kept) sent[key] = record;
  return { since: state.since, sent };
}

/** The recorded sends; `undefined` when the file is missing or unusable. */
export function readSent(home: string): SentState | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramSentPath(home), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.since !== "number" || !isRecord(parsed.sent)) return undefined;
  const sent: Record<string, SentRecord> = {};
  for (const [key, value] of Object.entries(parsed.sent)) {
    const record = recordOf(value);
    if (record === undefined) continue;
    // A record written before `at` existed belongs to a message at or after
    // `since`; keeping that time lets a later full sweep drop it safely.
    sent[key] = record.at === undefined ? { ...record, at: parsed.since } : record;
  }
  return pruneSent({ since: parsed.since, sent });
}

/** Records the sends, replacing the file whole. */
export function writeSent(home: string, state: SentState): void {
  writeJsonAtomicSync(telegramSentPath(home), state);
}

/** One thing a message of the pending side offers. */
export interface SentOption {
  /** The words on the button, and in "answered: X". */
  readonly label: string;
  /** `act` runs an action, `choice` answers one of the question's choices, `free` takes any text, `skip` leaves the question unanswered. */
  readonly how: "act" | "choice" | "free" | "skip";
  /** The raw choice an answer sends; `label` when unset. */
  readonly choice?: string | undefined;
  /** The action's `<plugin>:<action>` for `act`. */
  readonly action?: string | undefined;
  /** The answer needs a note, or may carry one, so a reply to the message is a note. */
  readonly note?: "required" | "optional" | undefined;
}

/** The question of a form one message asks. */
export interface SentQuestion {
  /** What an answer names the question by. */
  readonly id: string;
  /** A reply to the message is the person's own answer. */
  readonly freeText: boolean;
  /** How many questions, and so messages, the form has. */
  readonly parts: number;
}

/** One message of a pending item as it was sent to one Telegram chat. */
export interface SentItem {
  readonly runId: string;
  readonly waitId?: string | undefined;
  /** The object the item is about, as `type:id`. */
  readonly object?: string | undefined;
  readonly chatId: number;
  // The topic thread, when the message was sent into one.
  readonly threadId?: number | undefined;
  readonly messageId: number;
  /** The text as sent; "answered: X" is added to it. */
  readonly text: string;
  readonly options: readonly SentOption[];
  /** When it was sent, epoch milliseconds. */
  readonly at: number;
  /** The words the item was answered with; set once the message was changed. */
  readonly answered?: string | undefined;
  /** The question takes a secret: a reply to its message is dropped. */
  readonly secret?: true | undefined;
  /** The question of a form the message asks. */
  readonly question?: SentQuestion | undefined;
  /** The answer kept until the form's other questions have one. */
  readonly given?: AskQuestionAnswer | undefined;
}

/** What the pending side remembers, by the item and Telegram chat it was sent to. */
export type PendingState = Readonly<Record<string, SentItem>>;

/** The file the sent pending items are recorded in. */
export function telegramPendingPath(home: string): string {
  return join(telegramStateDirectory(home), "pending.json");
}

function optionOf(value: unknown): SentOption | undefined {
  if (!isRecord(value) || typeof value.label !== "string") return undefined;
  if (value.how !== "act" && value.how !== "choice" && value.how !== "free" && value.how !== "skip") return undefined;
  const note = value.note === true || value.note === "required"
    ? "required"
    : value.note === "optional"
      ? "optional"
      : undefined;
  return {
    label: value.label,
    how: value.how,
    ...(typeof value.choice === "string" ? { choice: value.choice } : {}),
    ...(typeof value.action === "string" ? { action: value.action } : {}),
    ...(note === undefined ? {} : { note }),
  };
}

function questionOf(value: unknown): SentQuestion | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  if (typeof value.freeText !== "boolean" || typeof value.parts !== "number") return undefined;
  return { id: value.id, freeText: value.freeText, parts: value.parts };
}

function givenOf(value: unknown): AskQuestionAnswer | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  if (value.skipped === true) return { id: value.id, skipped: true };
  if (typeof value.text === "string") return { id: value.id, text: value.text };
  if (!Array.isArray(value.choices)) return undefined;
  const choices = value.choices.filter((label: unknown): label is string => typeof label === "string");
  return { id: value.id, choices };
}

function itemOf(value: unknown): SentItem | undefined {
  if (
    !isRecord(value) ||
    typeof value.runId !== "string" ||
    typeof value.chatId !== "number" ||
    typeof value.messageId !== "number" ||
    typeof value.text !== "string" ||
    typeof value.at !== "number" ||
    !Array.isArray(value.options)
  ) {
    return undefined;
  }
  const options = value.options.flatMap((entry: unknown) => {
    const option = optionOf(entry);
    return option === undefined ? [] : [option];
  });
  const question = questionOf(value.question);
  const given = givenOf(value.given);
  return {
    runId: value.runId,
    chatId: value.chatId,
    messageId: value.messageId,
    text: value.text,
    at: value.at,
    options,
    ...(typeof value.waitId === "string" ? { waitId: value.waitId } : {}),
    ...(typeof value.object === "string" ? { object: value.object } : {}),
    ...(typeof value.threadId === "number" ? { threadId: value.threadId } : {}),
    ...(typeof value.answered === "string" ? { answered: value.answered } : {}),
    ...(value.secret === true ? { secret: true as const } : {}),
    ...(question === undefined ? {} : { question }),
    ...(given === undefined ? {} : { given }),
  };
}

/** How many pending messages the state file keeps; older answered ones are dropped. */
export const PENDING_STATE_MAX = 100;

/** A bounded pending state: open items first, then the newest answered ones. */
export function prunePending(
  state: PendingState,
  keep = PENDING_STATE_MAX,
): PendingState {
  const entries = Object.entries(state);
  if (entries.length <= keep) return state;
  const open = entries.filter(([, item]) => item.answered === undefined).slice(-keep);
  // A secret message is kept after its question closes too: a late reply to it
  // is still dropped rather than becoming an ordinary chat message.
  const secret = entries.filter(([, item]) => item.secret === true);
  const answered = entries.filter(([, item]) => item.answered !== undefined && item.secret !== true);
  const room = Math.max(0, keep - open.length - secret.length);
  const kept = new Set([
    ...open.map(([key]) => key),
    ...secret.map(([key]) => key),
    ...answered.slice(-room).map(([key]) => key),
  ]);
  const bounded: Record<string, SentItem> = {};
  for (const [key, item] of entries) {
    if (kept.has(key)) bounded[key] = item;
  }
  return bounded;
}

/** The recorded pending sends; empty when the file is missing or unusable. */
export function readPending(home: string): PendingState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramPendingPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const items: Record<string, SentItem> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const item = itemOf(value);
    if (item !== undefined) items[key] = item;
  }
  return prunePending(items);
}

/** Records the pending sends, replacing the file whole. */
export function writePending(home: string, state: PendingState): void {
  writeJsonAtomicSync(telegramPendingPath(home), state);
}

/** One command sent without its one choice, as it waits for a tap. */
export interface SentCommand {
  /** The operad chat the command runs on. */
  readonly chatId: string;
  /** The Telegram chat the keyboard is in. */
  readonly target: number;
  // The topic thread inside that chat, when the keyboard is in one.
  readonly threadId?: number | undefined;
  readonly messageId: number;
  /** The text as sent; "chosen: X" is added to it. */
  readonly text: string;
  /** The command's name, without the slash. */
  readonly name: string;
  /** The choices, in order, as the action's schema lists them. */
  readonly choices: readonly string[];
  /** What each choice's button says; a keyboard kept without them shows the choices. */
  readonly labels?: readonly string[] | undefined;
  /** The page of choices the keyboard shows now. */
  readonly page: number;
  /** The choice the command ran with; set once the message was changed. */
  readonly chosen?: string | undefined;
}

/** What the command side remembers, by the Telegram chat and message of each keyboard. */
export type CommandState = Readonly<Record<string, SentCommand>>;

/** The file the choice keyboards are recorded in. */
export function telegramCommandsPath(home: string): string {
  return join(telegramStateDirectory(home), "commands.json");
}

function commandOf(value: unknown): SentCommand | undefined {
  if (
    !isRecord(value) ||
    typeof value.chatId !== "string" ||
    typeof value.target !== "number" ||
    typeof value.messageId !== "number" ||
    typeof value.text !== "string" ||
    typeof value.name !== "string" ||
    typeof value.page !== "number" ||
    !Array.isArray(value.choices)
  ) {
    return undefined;
  }
  const choices = value.choices.filter((choice): choice is string => typeof choice === "string");
  const labels = Array.isArray(value.labels)
    ? value.labels.filter((label): label is string => typeof label === "string")
    : undefined;
  return {
    chatId: value.chatId,
    target: value.target,
    ...(typeof value.threadId === "number" ? { threadId: value.threadId } : {}),
    messageId: value.messageId,
    text: value.text,
    name: value.name,
    choices,
    ...(labels?.length === choices.length ? { labels } : {}),
    page: Number.isInteger(value.page) && value.page >= 0 ? value.page : 0,
    ...(typeof value.chosen === "string" ? { chosen: value.chosen } : {}),
  };
}

/** How many choice keyboards the state file keeps; older answered ones are dropped. */
export const COMMAND_STATE_MAX = 100;

/** A bounded command state: unanswered keyboards first, then the newest answered ones. */
export function pruneCommands(
  state: CommandState,
  keep = COMMAND_STATE_MAX,
): CommandState {
  const entries = Object.entries(state);
  if (entries.length <= keep) return state;
  const open = entries.filter(([, command]) => command.chosen === undefined).slice(-keep);
  const chosen = entries.filter(([, command]) => command.chosen !== undefined);
  const room = Math.max(0, keep - open.length);
  const kept = new Set([
    ...open.map(([key]) => key),
    ...chosen.slice(-room).map(([key]) => key),
  ]);
  const bounded: Record<string, SentCommand> = {};
  for (const [key, command] of entries) {
    if (kept.has(key)) bounded[key] = command;
  }
  return bounded;
}

/** The recorded choice keyboards; empty when the file is missing or unusable. */
export function readCommands(home: string): CommandState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramCommandsPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const commands: Record<string, SentCommand> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const command = commandOf(value);
    if (command !== undefined) commands[key] = command;
  }
  return pruneCommands(commands);
}

/** Records the choice keyboards, replacing the file whole. */
export function writeCommands(home: string, state: CommandState): void {
  writeJsonAtomicSync(telegramCommandsPath(home), state);
}

/** One progress message a reply is shown in: where it lives and what it last said. */
export interface ProgressRecord {
  /** The Telegram chat the message is in. */
  readonly target: number;
  /** The Telegram `message_id` to edit and to delete when the reply ends. */
  readonly messageId: number;
  /** The reduced Markdown that was last sent, so an unchanged text is not edited. */
  readonly text: string;
}

/** The progress messages still alive, by the chat they belong to. */
export type ProgressState = Readonly<Record<string, ProgressRecord>>;

/** The file the progress messages are recorded in. */
export function telegramProgressPath(home: string): string {
  return join(telegramStateDirectory(home), "progress.json");
}

function progressOf(value: unknown): ProgressRecord | undefined {
  if (
    !isRecord(value) ||
    typeof value.target !== "number" ||
    typeof value.messageId !== "number" ||
    typeof value.text !== "string"
  ) {
    return undefined;
  }
  return { target: value.target, messageId: value.messageId, text: value.text };
}

/** The recorded progress messages; empty when the file is missing or unusable. */
export function readProgress(home: string): ProgressState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramProgressPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const found: Record<string, ProgressRecord> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const record = progressOf(value);
    if (record !== undefined) found[key] = record;
  }
  return found;
}

/** Records the progress messages, replacing the file whole. */
export function writeProgress(home: string, state: ProgressState): void {
  writeJsonAtomicSync(telegramProgressPath(home), state);
}
