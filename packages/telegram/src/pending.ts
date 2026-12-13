/**
 * The pending side of the Telegram plugin: what waits for a person goes to
 * Telegram as one message per item, with one button per option.
 *
 * What is sent (ADR 0033 D7): an item waiting in a chat bound to Telegram, or
 * covering one, goes to that Telegram chat; an item of a plugin listed in the `pending` setting
 * goes to every listed user; nothing else. The plugin reads the items from the
 * client API's `pending()` whenever `events()` wakes it, and answers through the
 * same client: `act` for an item an action backs, `answer` for a wait no action
 * backs. Both carry the actor `{ via: "telegram", id }`, and only a listed
 * user's tap or reply counts. A second answer is refused by the client, which
 * is what keeps an answer to one item single; this side only reports it.
 *
 * A question that takes a secret is answered in the app: its message has no
 * button, and a reply to it is dropped, so the text reaches no chat and no
 * record.
 *
 * A form with free text, or with several questions, is sent as one message per
 * question: a choice is a button, own words are a reply. The answers are kept
 * until each question has one and then go to the client as one answer. A form
 * with a question that cannot be answered here (several choices to pick and no
 * free text) is answered in the app.
 *
 * An action that needs a note, and a free answer, are answered by replying to
 * the item's message. After an answer, from Telegram or anywhere else, the
 * buttons go and the message reads "answered: X".
 *
 * `/pending` sends every answerable item now, whatever the `pending` setting
 * lists: its count line goes first, then the items that were not already sent
 * to that chat, through the same build and send path as a pushed item. The
 * count line holds the pending pass so nothing slips in before the items; if
 * the line never comes the items are sent after a deadline and the pass goes.
 */

import { CHAT_TYPE, chatData } from "@operad-io/chat";
import {
  MAX_QUESTION_ANSWER_TEXT,
  messageOf,
  parseObjectId,
  type Actor,
  type AskQuestion,
  type AskQuestionAnswer,
  type ClientApi,
  type PendingItem,
  type SourceContext,
  type ViewAction,
} from "@operad-io/engine";
import { BotApiError, type BotApi, type InlineButton, type TelegramCallback, type TelegramMessage } from "./api.ts";
import { PENDING_NOTHING } from "./commands.ts";
import { TelegramEvents, type TelegramEvent } from "./events.ts";
import { telegramChunks } from "./format.ts";
import { delay } from "./source.ts";
import { TopicBindings, asTarget, telegramTargetsOf, targetKey, type TelegramTarget } from "./targets.ts";
import { telegramSettings, type TelegramSettings } from "./settings.ts";
import {
  prunePending,
  readPending,
  writePending,
  type PendingState,
  type SentItem,
  type SentOption,
  type SentQuestion,
} from "./state.ts";

/** The `via` of every answer this plugin gives. */
const VIA = "telegram";

/** The longest item text sent; Telegram's own limit is 4096 characters. */
const TEXT_MAX = 3_500;

/** What a secret question's message says in place of buttons. */
const ANSWER_IN_APP = "Answer this in the app. Do not send it here.";

/** The longest answer shown after "answered:", so the message stays within Telegram's limit. */
const ANSWERED_MAX = 200;

/** The most text `answerCallbackQuery` shows. */
const CALLBACK_TEXT_MAX = 200;

/** The button that leaves one question of a form unanswered. */
const SKIP_LABEL = "Skip";

/** What a reply to a secret question's message gets. */
const SECRET_DROPPED = "That was not passed on. Answer this in the app, and delete your message here.";

/** How long `/pending` waits for its count line before it sends the items anyway. */
export const HOLD_MS = 30_000;

/** How long an action gets for its event to take effect before its item counts as still pending. */
const SETTLE_MS = 50;

/** How long stored changes are gathered before one pending pass reads them. */
export const PENDING_DEBOUNCE_MS = 100;

/** What a reply to a message came to. */
export type ReplyResult = boolean | "withheld" | "answered";

/** What the source asks of the pending side for a tap or a reply. */
export interface PendingResponder {
  /** A tap on a button; true when the tap belonged to a pending item message. */
  handleCallback(callback: TelegramCallback): Promise<boolean>;
  /**
   * A reply to a message; true when the reply was handled but not taken as an
   * answer (the person was told why), `"answered"` when it was taken as the
   * item's answer, and `"withheld"` when it was dropped and its text must not
   * be recorded.
   */
  handleReply(message: TelegramMessage): Promise<ReplyResult>;
  /** Sends the item messages `/pending` prepared for this Telegram chat. */
  show(target: number | TelegramTarget): Promise<void>;
}

export interface PendingSenderOptions {
  readonly api: BotApi;
  readonly clock?: (() => number) | undefined;
  /** Waits `ms` unless `signal` aborts first; a test gives one it moves itself. */
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  /** The topic bindings, shared by every sender of this plugin run. */
  readonly topics?: TopicBindings | undefined;
}

/** The data a button carries: its option's position on the message. */
function buttonData(index: number): string {
  return `o:${index}`;
}

function stateKey(item: { readonly runId: string; readonly waitId?: string | undefined }, target: TelegramTarget): string {
  return `${item.runId}/${item.waitId ?? ""}/${targetKey(target)}`;
}

function itemKey(item: { readonly runId: string; readonly waitId?: string | undefined }): string {
  return `${item.runId}/${item.waitId ?? ""}`;
}

/** The message that shows one item. */
interface ItemMessage {
  readonly text: string;
  readonly options: readonly SentOption[];
  readonly secret?: true | undefined;
  /** The question of a form this message asks. */
  readonly question?: SentQuestion | undefined;
}

/** An item and the messages `/pending` will send for it. */
interface PlannedItem {
  readonly item: PendingItem;
  readonly messages: readonly ItemMessage[];
}

/** The items `/pending` prepared for one Telegram chat, and the way to let the pass go. */
interface HeldItems {
  readonly items: readonly PlannedItem[];
  readonly release: () => void;
  /** Ends the deadline once `show` sends the items. */
  readonly deadline: AbortController;
}

/** An option with what the asker says about its choice. */
interface BuiltOption {
  readonly option: SentOption;
  readonly info?: { readonly hint?: string | undefined; readonly role?: "primary" | "destructive" | undefined } | undefined;
}

/** Primary first, the other choices in their order, destructive last. */
function orderedOptions(built: readonly BuiltOption[]): readonly BuiltOption[] {
  const rank = (entry: BuiltOption): number =>
    entry.info?.role === "primary" ? 0 : entry.info?.role === "destructive" ? 2 : 1;
  return built
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => rank(left.entry) - rank(right.entry) || left.index - right.index)
    .map(({ entry }) => entry);
}

/** What every item's message starts with. */
function headLines(item: PendingItem): string[] {
  const lines: string[] = [];
  const title = item.row?.title;
  if (title !== undefined && title.length > 0 && !item.prompt.includes(title)) lines.push(title);
  lines.push(item.prompt);
  // A paragraph of its own, so it can be copied whole (ADR 0008 D9).
  if (item.command !== undefined) lines.push(item.command);
  return lines;
}

/**
 * The lines as one message, cut to what one message holds. Lines from
 * `protectFrom` on are kept whole where they fit, so a long prompt before them
 * does not cut a question's address, code or reply line.
 */
function bounded(lines: readonly string[], protectFrom = lines.length): string {
  const text = lines.join("\n\n");
  if (text.length <= TEXT_MAX) return text;
  const tail = lines.slice(protectFrom).join("\n\n");
  if (protectFrom > 0 && tail.length > 0 && tail.length + 2 < TEXT_MAX) {
    const head = lines.slice(0, protectFrom).join("\n\n");
    const room = TEXT_MAX - tail.length - 2;
    const kept = head.length <= room ? head : `${head.slice(0, Math.max(0, room - 1)).trimEnd()}…`;
    return kept.length === 0 ? tail : `${kept}\n\n${tail}`;
  }
  return `${text.slice(0, TEXT_MAX)}…`;
}

/** A question that takes a secret: what it asks and where to answer, with nothing to answer it here. */
function secretMessage(item: PendingItem): ItemMessage {
  const urls = (item.questions ?? []).flatMap((question) => (question.url === undefined ? [] : [question.url]));
  return { text: bounded([...headLines(item), ...urls, ANSWER_IN_APP]), options: [], secret: true };
}

function takesOneChoice(question: AskQuestion): boolean {
  return question.multiple !== true && (question.choices?.length ?? 0) > 0;
}

/**
 * The form this side asks question by question, or `"app"` for one that cannot
 * be answered here. Undefined for a secret question, for no form, and for one
 * question that only takes one choice, which is asked as any choice is.
 */
function formOf(item: PendingItem): readonly AskQuestion[] | undefined {
  const questions = item.questions ?? [];
  const first = questions[0];
  if (item.waitId === undefined || first === undefined) return undefined;
  if (questions.some((question) => question.secret === true)) return undefined;
  if (questions.length === 1 && first.freeText !== true && takesOneChoice(first)) return undefined;
  return questions;
}

/** The state keys of the messages an item has in one chat: one, or one per question of a form. */
function keysOf(item: PendingItem, target: TelegramTarget): readonly string[] {
  const key = stateKey(item, target);
  const form = formOf(item);
  if (form === undefined || form.length === 1) return [key];
  return form.map((_, index) => `${key}/${index}`);
}

/** The message that asks one question of a form; the first one also says what the item is. */
function questionMessage(item: PendingItem, form: readonly AskQuestion[], question: AskQuestion, index: number): ItemMessage {
  const head = index === 0 ? headLines(item) : [];
  // A harness's prompt is every question's text joined; a message asks only its own.
  const joined = form.map((entry) => entry.text).join("\n\n");
  const asksOthers =
    item.prompt === joined || form.some((other) => other.id !== question.id && item.prompt === other.text);
  const kept = asksOthers ? head.filter((line) => line !== item.prompt) : head;
  const tail: string[] = [];
  if (!kept.some((line) => line.includes(question.text))) tail.push(question.text);
  if (question.url !== undefined) tail.push(question.url);
  if (question.code !== undefined) tail.push(question.code);
  const choices = question.choices ?? [];
  for (const choice of choices) {
    // A question that takes several choices has no buttons, so each is listed.
    if (choice.description !== undefined) tail.push(`${choice.label}: ${choice.description}`);
    else if (question.multiple === true) tail.push(choice.label);
  }
  const canAnswerHere = question.freeText === true || takesOneChoice(question);
  const options: SentOption[] = takesOneChoice(question)
    ? choices.map((choice) => ({ label: choice.label, how: "choice", choice: choice.label }))
    : [];
  if (question.freeText === true) {
    tail.push(
      options.length === 0
        ? "Reply to this message with your answer."
        : "Reply to this message to answer in your own words.",
    );
  } else if (!canAnswerHere) {
    tail.push(choices.length === 0 ? "Answer this in the app." : "Pick these in the app.");
  }
  // The kernel lets a person skip any question of a form; Telegram offers it too.
  options.push({ label: SKIP_LABEL, how: "skip" });
  return {
    text: bounded([...kept, ...tail], kept.length),
    options,
    question: { id: question.id, freeText: question.freeText === true, parts: form.length },
  };
}

/** The words an answer to one question shows after "answered:". */
function wordsOf(answer: AskQuestionAnswer): string {
  if (answer.skipped === true) return SKIP_LABEL;
  return answer.text ?? answer.choices?.join(", ") ?? "";
}

function clipped(words: string, max = ANSWERED_MAX): string {
  return words.length > max ? `${words.slice(0, Math.max(0, max - 1))}…` : words;
}

/** What a message was already answered with, whether or not its form is sent yet. */
function answeredAlready(sent: SentItem): string | undefined {
  return sent.answered ?? (sent.given === undefined ? undefined : clipped(wordsOf(sent.given)));
}

/** The name a fact carries for an option: a raw choice or an action's own name. */
function optionName(option: SentOption): string {
  if (option.how === "choice") return option.choice ?? option.label;
  if (option.how === "act" && option.action !== undefined) {
    return option.action.slice(option.action.lastIndexOf(":") + 1);
  }
  return option.label;
}

export class PendingSender implements PendingResponder {
  private readonly ctx: SourceContext;
  private readonly api: BotApi;
  private readonly client: ClientApi;
  private readonly clock: () => number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly settings: TelegramSettings;
  private readonly topics: TopicBindings;
  private readonly controller = new AbortController();
  private state: PendingState;
  private stopped = false;
  private watching: Promise<void> = Promise.resolve();
  private following: { readonly stop: () => Promise<void> } | undefined;
  /** The one wait that gathers a burst of stored changes into a pass. */
  private debounce: AbortController | undefined;
  /** Everything that reads or writes the state runs one at a time. */
  private tail: Promise<unknown> = Promise.resolve();
  private queued = false;
  /** The item messages `/pending` prepared for a Telegram target, waiting for its count line. */
  private readonly held = new Map<string, HeldItems>();

  constructor(ctx: SourceContext, options: PendingSenderOptions) {
    this.ctx = ctx;
    this.api = options.api;
    this.client = ctx.client;
    this.clock = options.clock ?? ctx.clock;
    this.wait = options.wait ?? delay;
    this.topics = options.topics ?? new TopicBindings(ctx);
    this.settings = telegramSettings(ctx.settings);
    this.state = readPending(ctx.home);
    if (ctx.signal.aborted) this.controller.abort();
    else ctx.signal.addEventListener("abort", () => this.controller.abort(), { once: true });
  }

  /** Sends what waits now, then follows changes, alone or through the plugin's one loop. */
  start(events?: TelegramEvents): { readonly stop: () => Promise<void>; readonly ready: Promise<void> } {
    const local = events === undefined ? new TelegramEvents(this.ctx, { wait: this.wait }) : undefined;
    const initial = this.sync();
    this.watching = (async () => {
      await initial;
      if (this.stopped) return;
      this.following = local?.start({
        pending: (event) => this.handleEvent(event),
      });
    })();
    return {
      ready: initial,
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        this.debounce?.abort();
        this.debounce = undefined;
        this.releaseHeld();
        await this.following?.stop();
        await this.watching.catch(() => undefined);
        await this.tail.catch(() => undefined);
      },
    };
  }

  /** A stored change; a burst of them is gathered into one later pending pass. */
  handleEvent(event: TelegramEvent): void {
    if (event.section !== undefined || this.stopped) return;
    // The first change opens the window; changes during it join the same pass.
    // Restarting the window on every change would let a steady stream postpone
    // the pass forever.
    if (this.debounce !== undefined) return;
    const timer = new AbortController();
    this.debounce = timer;
    void this.wait(PENDING_DEBOUNCE_MS, timer.signal).then(
      () => {
        if (this.debounce !== timer) return;
        this.debounce = undefined;
        void this.sync().catch((error: unknown) =>
          this.ctx.logger.write(`could not send pending items: ${messageOf(error)}`),
        );
      },
      () => {
        if (this.debounce === timer) this.debounce = undefined;
      },
    );
  }

  /**
   * One pass: send every item that waits and was not sent, and change the
   * message of every sent item that no longer waits. Passes run one at a time;
   * a pass asked for while one runs is done once after it.
   */
  sync(): Promise<void> {
    if (this.queued) return this.tail.then(() => undefined);
    this.queued = true;
    const run = this.tail.catch(() => undefined).then(async () => {
      this.queued = false;
      if (this.stopped) return;
      try {
        await this.pass();
      } catch (error) {
        await this.ctx.logger.write(`could not send pending items: ${messageOf(error)}`);
      }
    });
    this.tail = run;
    return run;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.catch(() => undefined).then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async pass(): Promise<void> {
    const items = await this.client.pending();
    const waiting = new Set<string>();
    for (const item of items) {
      if (!this.answerable(item)) continue;
      waiting.add(itemKey(item));
      const targets = await this.targetsOf(item);
      for (const target of targets) await this.migrate(item, target);
      const fresh = targets.filter((target) => !this.wasSent(item, target));
      if (fresh.length === 0) continue;
      const messages = await this.build(item);
      for (const target of fresh) {
        if (this.stopped) return;
        await this.sendMissing(item, target, messages);
      }
    }
    for (const [key, sent] of Object.entries(this.state)) {
      if (this.stopped) return;
      if (sent.answered !== undefined || waiting.has(itemKey(sent))) continue;
      await this.settle(key, sent, await this.answeredWith(sent));
    }
  }

  /**
   * Prepares what `/pending` sends after its count line: every answerable item,
   * whatever `pending` lists, except the ones already sent and still open in
   * this chat. Returns the count line. A Telegram command holds the pending
   * pass until {@link show}, so nothing slips in between the count and the items.
   */
  async prepare(chatId: string, hold = false): Promise<string> {
    let release = (): void => {};
    const gate = hold
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : undefined;
    const work = this.tail.catch(() => undefined).then(async () => {
      const target = await this.chatTarget(chatId);
      if (target === undefined) return { line: PENDING_NOTHING, target, items: [] as readonly PlannedItem[] };
      const items: PlannedItem[] = [];
      let already = 0;
      for (const item of await this.client.pending()) {
        if (!this.answerable(item)) continue;
        if (this.wasSent(item, target)) {
          already += 1;
          continue;
        }
        const messages = await this.build(item);
        if (messages.length === 0) continue;
        items.push({ item, messages });
      }
      const total = items.length + already;
      const line =
        total === 0
          ? PENDING_NOTHING
          : already === 0
            ? `${total} waiting`
            : `${total} waiting; ${already} already sent`;
      return { line, target, items };
    });
    this.tail = gate === undefined ? work.catch(() => undefined) : work.then(() => gate).catch(() => undefined);
    try {
      const result = await work;
      if (gate === undefined || result.target === undefined || this.stopped) release();
      else this.hold(result.target, result.items, release);
      return result.line;
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * Holds the pending pass until `/pending`'s count line went; the deadline lets
   * it go and sends the items when that line never comes, so no chat stays shut.
   */
  private hold(target: TelegramTarget, items: readonly PlannedItem[], release: () => void): void {
    const deadline = new AbortController();
    const key = targetKey(target);
    this.held.set(key, { items, release, deadline });
    void this.wait(HOLD_MS, deadline.signal).then(
      () => {
        // A line that came aborted the deadline; only a live hold reaches here.
        if (this.held.get(key)?.deadline !== deadline) return;
        void this.show(target).catch(() => undefined);
      },
      () => undefined,
    );
  }

  /** Lets go of every held count line, as stopping does; their items wait for another pass. */
  private releaseHeld(): void {
    for (const [key, held] of this.held) {
      this.held.delete(key);
      held.deadline.abort();
      held.release();
    }
  }

  /** Sends the item messages prepared for this chat, after `/pending`'s count line. */
  async show(target: number | TelegramTarget): Promise<void> {
    const at = asTarget(target);
    const key = targetKey(at);
    const held = this.held.get(key);
    this.held.delete(key);
    held?.deadline.abort();
    if (held === undefined || held.items.length === 0) {
      held?.release();
      return;
    }
    try {
      await this.sendPlanned(at, held.items);
    } finally {
      held.release();
    }
  }

  /** Sends the item messages `/pending` prepared for one chat, skipping ones another pass already sent. */
  private async sendPlanned(target: TelegramTarget, items: readonly PlannedItem[]): Promise<void> {
    for (const entry of items) {
      if (this.stopped) return;
      await this.sendMissing(entry.item, target, entry.messages);
    }
  }

  /**
   * Moves a message sent before a form was asked question by question to its
   * new shape, so an old message with action buttons is not left answering it.
   */
  private async migrate(item: PendingItem, target: TelegramTarget): Promise<void> {
    const form = formOf(item);
    if (form === undefined) return;
    const key = stateKey(item, target);
    const sent = this.state[key];
    if (sent === undefined || sent.answered !== undefined) return;
    if (form.length > 1) {
      // The old message held the whole form; its buttons are not answers now.
      await this.settle(key, sent, "asked in separate messages below");
      return;
    }
    if (sent.question !== undefined) return;
    const message = (await this.build(item))[0];
    if (message === undefined) return;
    try {
      await this.api.editMessage({
        chatId: target.chatId,
        messageId: sent.messageId,
        text: message.text,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (!this.stopped) await this.ctx.logger.write(`could not change pending item ${item.runId}: ${messageOf(error)}`);
    }
    this.remember(key, {
      ...sent,
      text: message.text,
      options: message.options,
      ...(message.secret === undefined ? {} : { secret: message.secret }),
      ...(message.question === undefined ? {} : { question: message.question }),
    });
  }

  private wasSent(item: PendingItem, target: TelegramTarget): boolean {
    return keysOf(item, target).every((key) => {
      const sent = this.state[key];
      return sent !== undefined && sent.answered === undefined;
    });
  }

  /** Sends the item's messages this chat does not have yet, in order; a failed one stops the rest. */
  private async sendMissing(item: PendingItem, target: TelegramTarget, messages: readonly ItemMessage[]): Promise<void> {
    const keys = keysOf(item, target);
    for (const [index, message] of messages.entries()) {
      const key = keys[index];
      const sent = key === undefined ? undefined : this.state[key];
      if (key === undefined || (sent !== undefined && sent.answered === undefined)) continue;
      if (this.stopped || !(await this.send(key, item, target, message))) return;
    }
  }

  /** The Telegram chat a bound chat sends `/pending` to. */
  private async chatTarget(chatId: string): Promise<TelegramTarget | undefined> {
    const stored = await this.ctx.store.get(CHAT_TYPE, chatId);
    if (stored === undefined) return undefined;
    return telegramTargetsOf(chatData(stored.data).channels)[0];
  }

  /** An item a person can answer here: it names a question, or an object to act on. */
  private answerable(item: PendingItem): boolean {
    if (item.kind === "candidate" || item.kind === "refused") return false;
    if (item.announce === false) return false;
    return item.waitId !== undefined || (item.object !== undefined && item.actions.length > 0);
  }

  /**
   * The Telegram chats an item goes to: those bound to its chat or to a chat it
   * covers (ADR 0014 D8), and every listed user when its plugin is listed.
   */
  private async targetsOf(item: PendingItem): Promise<readonly TelegramTarget[]> {
    const targets = new Map<string, TelegramTarget>();
    const add = (target: TelegramTarget): void => {
      if (this.topics.isGone(target)) return;
      targets.set(targetKey(target), target);
    };
    for (const key of [item.object, ...(item.covers ?? [])]) {
      if (key?.startsWith("chat:") !== true) continue;
      const stored = await this.ctx.store.get(CHAT_TYPE, key.slice("chat:".length));
      if (stored !== undefined) {
        for (const target of telegramTargetsOf(chatData(stored.data).channels)) add(target);
      }
    }
    const listed = this.settings.pending;
    const ofListed =
      item.actions.some((action) => listed.includes(action.plugin)) ||
      (item.kind === "standing" && listed.includes(item.flow));
    if (ofListed) {
      // A listed plugin's items go to each listed user's own chat, never into a
      // topic: a copy in a topic would keep its form answers apart (ADR 0033 D5).
      for (const [key, target] of targets) {
        if (target.threadId !== undefined) targets.delete(key);
      }
      for (const user of this.settings.users) add({ chatId: user });
    }
    return [...targets.values()];
  }

  /** The messages of an item and what each offers; none when there is nothing to offer. */
  private async build(item: PendingItem): Promise<readonly ItemMessage[]> {
    if (item.questions?.some((question) => question.secret === true) === true) return [secretMessage(item)];
    const form = formOf(item);
    if (form !== undefined) return form.map((question, index) => questionMessage(item, form, question, index));
    const infos = await this.actionsOf(item);
    // A question waits on its own choices, or on a reply; its object's actions are not its answer.
    const names = item.choices.length > 0 ? item.choices : item.waitId !== undefined ? [] : item.actions.map((action) => action.action);
    const built: BuiltOption[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      const choiceInfo = item.choiceInfo?.[name];
      const action = item.actions.find((candidate) => candidate.action === name);
      if (action !== undefined && item.object !== undefined) {
        const info = infos.find((candidate) => candidate.plugin === action.plugin && candidate.action === action.action);
        const note =
          choiceInfo?.note === "required" || info?.noteRequired === true
            ? "required"
            : choiceInfo?.note === "optional"
              ? "optional"
              : undefined;
        built.push({
          info: choiceInfo,
          option: {
            label: choiceInfo?.label ?? name,
            how: "act",
            action: `${action.plugin}:${action.action}`,
            ...(note === undefined ? {} : { note }),
          },
        });
      } else if (item.waitId !== undefined && item.choices.length > 0) {
        built.push({
          info: choiceInfo,
          option: {
            label: choiceInfo?.label ?? name,
            how: "choice",
            choice: name,
            ...(choiceInfo?.note === undefined ? {} : { note: choiceInfo.note }),
          },
        });
      }
    }
    if (built.length === 0 && item.waitId !== undefined) {
      built.push({ option: { label: "answer", how: "free", note: "required" } });
    }
    if (built.length === 0) return [];
    const ordered = orderedOptions(built);
    const options = ordered.map((entry) => entry.option);

    const lines = headLines(item);
    for (const entry of ordered) {
      if (entry.info?.hint !== undefined) lines.push(entry.info.hint);
    }
    for (const option of options) {
      if (option.note === undefined) continue;
      lines.push(
        option.how === "free"
          ? "Reply to this message with your answer."
          : option.note === "optional"
            ? `Reply to this message to ${option.label} with a note; your reply is the note.`
            : `Reply to this message to ${option.label}; your reply is the note.`,
      );
    }
    return [{ text: bounded(lines), options }];
  }

  /** The actions an item's object offers, with what each needs; none when they cannot be read. */
  private async actionsOf(item: PendingItem): Promise<readonly ViewAction[]> {
    if (item.object === undefined) return [];
    try {
      return (await this.client.get(item.object)).actions;
    } catch {
      return [];
    }
  }

  /** Sends one message of an item and remembers it under `key`; false when it did not go. */
  private async send(key: string, item: PendingItem, target: TelegramTarget, message: ItemMessage): Promise<boolean> {
    if (this.topics.isGone(target)) return false;
    const { text, options, secret, question } = message;
    const keyboard: InlineButton[][] = [];
    options.forEach((option, index) => {
      if (option.note !== "required") keyboard.push([{ text: option.label, data: buttonData(index) }]);
    });
    let messageId: number;
    try {
      messageId = await this.api.sendMessage({
        chatId: target.chatId,
        text,
        ...(keyboard.length === 0 ? {} : { keyboard }),
        ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.stopped) return false;
      if (await this.topics.refused(target, error)) return false;
      await this.ctx.logger.write(`could not send pending item ${item.runId} to ${targetKey(target)}: ${messageOf(error)}`);
      return false;
    }
    this.remember(key, {
      runId: item.runId,
      ...(item.waitId === undefined ? {} : { waitId: item.waitId }),
      ...(item.object === undefined ? {} : { object: item.object }),
      chatId: target.chatId,
      ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
      messageId,
      text,
      options,
      at: this.clock(),
      ...(secret === undefined ? {} : { secret }),
      ...(question === undefined ? {} : { question }),
    });
    return true;
  }

  /** What an item answered somewhere else was answered with: the latest action run on its object since it was sent. */
  private async answeredWith(sent: SentItem): Promise<string | undefined> {
    // What one question of several was answered with cannot be told from outside.
    if (sent.object === undefined || (sent.question?.parts ?? 1) > 1) return undefined;
    const ref = parseObjectId(sent.object, { allowEmptyId: true });
    if (ref === undefined) return undefined;
    let latest: string | undefined;
    try {
      let cursor: string | undefined;
      do {
        const page = this.ctx.store.facts(ref, cursor === undefined ? {} : { cursor });
        for (const fact of page.facts) {
          if (fact.type !== "action_invoked" || fact.at < sent.at) continue;
          const action = fact.data.action;
          if (typeof action !== "string") continue;
          const name = action.slice(action.lastIndexOf("/") + 1);
          const matched = sent.options.find((option) => optionName(option) === name);
          if (matched !== undefined) latest = matched.label;
        }
        cursor = page.next;
      } while (cursor !== undefined);
    } catch {
      return undefined;
    }
    if (latest !== undefined) return latest;
    return this.chosenIn(sent);
  }

  /** The choice a question was answered with, from the object's history ("you chose X"), when no action shows it. */
  private async chosenIn(sent: SentItem): Promise<string | undefined> {
    if (sent.object === undefined || sent.waitId === undefined) return undefined;
    let markdown: string;
    try {
      markdown = (await this.client.section(sent.object, "history")).markdown;
    } catch {
      return undefined;
    }
    const choices = sent.options.flatMap((option) =>
      option.how === "choice" ? [{ raw: option.choice ?? option.label, label: option.label }] : [],
    );
    let chosen: string | undefined;
    for (const line of markdown.split("\n")) {
      const at = line.indexOf("you chose ");
      if (at < 0) continue;
      const rest = line.slice(at + "you chose ".length);
      const found = choices.find(
        (choice) => rest.startsWith(choice.raw) && !/^\w/.test(rest.slice(choice.raw.length)),
      );
      if (found !== undefined) chosen = found.label;
    }
    return chosen;
  }

  /** Changes the other copies of an item that was answered in one chat, with the same words. */
  private async settleSiblings(key: string, label: string): Promise<void> {
    const answered = this.state[key];
    if (answered === undefined) return;
    for (const [other, copy] of this.copiesOf(answered)) {
      if (other === key || copy.answered !== undefined) continue;
      await this.settle(other, copy, label);
    }
  }

  /** Every sent message of the same item, in every chat. */
  private copiesOf(sent: SentItem): [string, SentItem][] {
    return Object.entries(this.state).filter(([, copy]) => itemKey(copy) === itemKey(sent));
  }

  /**
   * Takes one question's answer. It is kept until every question of the form has
   * one in this chat; the last one sends them all as the item's answer. Returns
   * the client's refusal, and then that question stays open.
   */
  private async give(key: string, sent: SentItem, answer: AskQuestionAnswer, actor: Actor): Promise<string | undefined> {
    const others = this.copiesOf(sent).flatMap(([other, copy]) =>
      other !== key &&
      copy.chatId === sent.chatId &&
      (copy.threadId ?? undefined) === (sent.threadId ?? undefined) &&
      copy.given !== undefined
        ? [copy.given]
        : [],
    );
    const answers = [...others, answer];
    if (answers.length < (sent.question?.parts ?? 1)) {
      this.remember(key, { ...sent, given: answer });
      await this.rewrite(sent, `answered: ${clipped(wordsOf(answer))}`);
      return undefined;
    }
    if (sent.waitId === undefined) return "this item names no question";
    const chosen = sent.question?.parts === 1 && answer.choices?.length === 1 ? answer.choices[0] : undefined;
    try {
      await this.client.answer({
        runId: sent.runId,
        waitId: sent.waitId,
        ...(chosen === undefined ? { choice: undefined } : { choice: chosen }),
        answers,
        actor,
      });
    } catch (error) {
      return messageOf(error);
    }
    // Every copy reads what its own question was answered with.
    const words = new Map(answers.map((entry) => [entry.id, wordsOf(entry)]));
    for (const [other, copy] of this.copiesOf(sent)) {
      if (copy.answered !== undefined || copy.question === undefined) continue;
      await this.settle(other, copy, words.get(copy.question.id));
    }
    return undefined;
  }

  /** Changes the message of an answered item: the buttons go, the text ends "answered: X". */
  private async settle(key: string, sent: SentItem, label: string | undefined): Promise<void> {
    const shown = label === undefined ? undefined : clipped(label);
    await this.rewrite(sent, shown === undefined ? "answered" : `answered: ${shown}`);
    this.remember(key, { ...sent, answered: shown ?? "answered" });
  }

  /** Changes a sent message: the buttons go and `words` follow its text. */
  private async rewrite(sent: SentItem, words: string): Promise<void> {
    try {
      await this.api.editMessage({
        chatId: sent.chatId,
        messageId: sent.messageId,
        text: `${sent.text}\n\n${words}`,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.stopped) return;
      await this.ctx.logger.write(`could not change the message of pending item ${sent.runId}: ${messageOf(error)}`);
    }
  }

  private remember(key: string, item: SentItem): void {
    this.state = prunePending({ ...this.state, [key]: item });
    writePending(this.ctx.home, this.state);
  }

  private find(target: TelegramTarget, messageId: number): { readonly key: string; readonly sent: SentItem } | undefined {
    for (const [key, sent] of Object.entries(this.state)) {
      if (sent.chatId !== target.chatId || sent.messageId !== messageId) continue;
      if ((sent.threadId ?? undefined) === (target.threadId ?? undefined)) return { key, sent };
    }
    return undefined;
  }

  // The Telegram target a message of a person or a tap belongs to.
  private targetOf(message: { readonly chat: { readonly id: number }; readonly message_thread_id?: number | undefined }): TelegramTarget {
    return {
      chatId: message.chat.id,
      ...(message.message_thread_id === undefined ? {} : { threadId: message.message_thread_id }),
    };
  }

  private listed(userId: number | undefined): userId is number {
    return userId !== undefined && this.settings.users.includes(userId);
  }

  async handleCallback(callback: TelegramCallback): Promise<boolean> {
    const message = callback.message;
    if (message === undefined) {
      // Telegram shows a spinner on the button until the tap is answered.
      await this.tell(callback.id, undefined);
      return false;
    }
    const target = this.targetOf(message);
    return this.exclusive(async () => {
      const found = this.find(target, message.message_id);
      if (found === undefined) {
        await this.tell(callback.id, undefined);
        return false;
      }
      // Only a listed user's tap counts; nobody else is told anything.
      if (!this.listed(callback.from.id)) {
        await this.tell(callback.id, undefined);
        return true;
      }
      const { key, sent } = found;
      const earlier = answeredAlready(sent);
      if (earlier !== undefined) {
        await this.tell(callback.id, clipped(`already answered: ${earlier}`, CALLBACK_TEXT_MAX));
        return true;
      }
      const index = /^o:(\d+)$/.exec(callback.data ?? "")?.[1];
      const option = index === undefined ? undefined : sent.options[Number(index)];
      if (option === undefined || option.note === "required") {
        await this.tell(callback.id, "this button is no longer valid");
        return true;
      }
      const actor: Actor = { via: VIA, id: String(callback.from.id) };
      if (sent.question !== undefined) {
        const picked =
          option.how === "skip"
            ? { id: sent.question.id, skipped: true as const }
            : { id: sent.question.id, choices: [option.choice ?? option.label] };
        const refused = await this.give(key, sent, picked, actor);
        await this.tell(callback.id, refused);
        if (refused !== undefined) await this.pass().catch(() => undefined);
        return true;
      }
      const { refusal, value } = await this.answer(sent, option, actor, undefined);
      // An action that leaves a question-less item pending sends its text and
      // keeps the buttons (ADR 0033 D8). An action whose effect lands a moment
      // later, such as a login's event, gets that moment before it counts.
      let pending = refusal === undefined && (await this.stillWaits(sent));
      if (pending) {
        await this.wait(SETTLE_MS, this.controller.signal).catch(() => undefined);
        pending = await this.stillWaits(sent);
      }
      if (refusal === undefined && pending) {
        await this.tell(callback.id, undefined);
        await this.say({ chatId: sent.chatId, ...(sent.threadId === undefined ? {} : { threadId: sent.threadId }) }, value);
      } else if (refusal === undefined) {
        await this.settle(key, sent, option.label);
        await this.settleSiblings(key, option.label);
        await this.tell(callback.id, undefined);
      } else {
        await this.tell(callback.id, refusal);
        // The client refused: if the item was answered elsewhere the message follows.
        await this.pass().catch(() => undefined);
      }
      return true;
    });
  }

  async handleReply(message: TelegramMessage): Promise<ReplyResult> {
    const to = message.reply_to_message?.message_id;
    if (to === undefined) return false;
    const text = (message.text ?? message.caption ?? "").trim();
    const target = this.targetOf(message);
    return this.exclusive(async () => {
      const found = this.find(target, to);
      if (found === undefined || !this.listed(message.from?.id)) return false;
      const { key, sent } = found;
      // Open or closed, what answers a secret question goes nowhere else. A
      // file's caption holds the secret, and an uncaptioned file is still sent
      // to the question, so the secret question is checked before the words.
      if (sent.secret === true) {
        await this.say(target, SECRET_DROPPED);
        return "withheld";
      }
      // A file with no caption, or any empty reply, is an ordinary message.
      if (text.length === 0) return false;
      const noted = sent.options.filter((option) => option.note !== undefined);
      // A reply to an item with nothing to say in a reply is an ordinary message.
      if (noted.length === 0 && sent.question?.freeText !== true) return false;
      const reply = (words: string): Promise<number> =>
        this.api.sendMessage({
          chatId: target.chatId,
          text: words,
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: this.controller.signal,
        });
      const earlier = answeredAlready(sent);
      if (earlier !== undefined) {
        await reply(`already answered: ${earlier}`).catch(() => undefined);
        return true;
      }
      if (sent.question !== undefined) {
        // Checked now: a kept answer the client later refused could not be given again.
        if (text.length > MAX_QUESTION_ANSWER_TEXT) {
          await reply(`An answer holds at most ${MAX_QUESTION_ANSWER_TEXT} characters.`).catch(() => undefined);
          return true;
        }
        const actor: Actor = { via: VIA, id: String(message.from?.id) };
        const refused = await this.give(key, sent, { id: sent.question.id, text }, actor);
        if (refused !== undefined) {
          await reply(refused).catch(() => undefined);
          await this.pass().catch(() => undefined);
          return true;
        }
        return "answered";
      }
      let option = noted[0];
      let note = text;
      if (noted.length > 1) {
        const named = noted.find((candidate) => text.toLowerCase().startsWith(`${candidate.label.toLowerCase()}:`));
        if (named === undefined) {
          const names = noted.map((candidate) => `"${candidate.label}:"`).join(" or ");
          await reply(`Start your reply with ${names}, then your note.`).catch(() => undefined);
          return true;
        }
        option = named;
        note = text.slice(named.label.length + 1).trim();
      }
      if (option === undefined) return false;
      const { refusal } = await this.answer(sent, option, { via: VIA, id: String(message.from?.id) }, note);
      if (refusal === undefined) {
        const words = option.how === "free" ? note : option.label;
        await this.settle(key, sent, words);
        await this.settleSiblings(key, words);
        return "answered";
      }
      await reply(refusal).catch(() => undefined);
      await this.pass().catch(() => undefined);
      return true;
    });
  }

  /** True when an item that asks no question is still pending: the action on it left it so. */
  private async stillWaits(sent: SentItem): Promise<boolean> {
    if (sent.waitId !== undefined) return false;
    try {
      return (await this.client.pending()).some((item) => item.runId === sent.runId && item.waitId === undefined);
    } catch {
      return false;
    }
  }

  /** Sends an action's text to one chat, split to Telegram's size. */
  private async say(target: TelegramTarget, value: unknown): Promise<void> {
    if (typeof value !== "string" || value.length === 0 || this.topics.isGone(target)) return;
    for (const chunk of telegramChunks(value)) {
      try {
        // Plain text: Telegram never refuses it for its markup.
        await this.api.sendMessage({
          chatId: target.chatId,
          text: chunk.plain,
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: this.controller.signal,
        });
      } catch (error) {
        if (await this.topics.refused(target, error)) return;
        if (this.stopped) return;
        await this.ctx.logger.write(`could not send an action's text to ${targetKey(target)}: ${messageOf(error)}`);
        return;
      }
    }
  }

  /** Gives the answer through the client: the refusal in words, or what the action returned. */
  private async answer(
    sent: SentItem,
    option: SentOption,
    actor: Actor,
    note: string | undefined,
  ): Promise<{ readonly refusal?: string | undefined; readonly value?: unknown }> {
    try {
      if (option.how === "act") {
        if (sent.object === undefined || option.action === undefined) return { refusal: "this item has no object to act on" };
        const run = await this.client.act(option.action, sent.object, {
          ...(note === undefined ? {} : { note }),
          // A tap on the button of an action that asks to confirm is the confirmation.
          yes: true,
          actor,
        });
        return { value: run.value };
      } else {
        if (sent.waitId === undefined) return { refusal: "this item names no question" };
        await this.client.answer({
          runId: sent.runId,
          waitId: sent.waitId,
          choice: option.how === "free" ? (note ?? "") : option.choice ?? option.label,
          ...(option.how === "choice" && note !== undefined ? { note } : {}),
          actor,
        });
      }
      return {};
    } catch (error) {
      return { refusal: messageOf(error) };
    }
  }

  private async tell(callbackId: string, text: string | undefined): Promise<void> {
    try {
      await this.api.answerCallback({ callbackId, ...(text === undefined ? {} : { text }), signal: this.controller.signal });
    } catch (error) {
      if (error instanceof BotApiError || !this.stopped) {
        await this.ctx.logger.write(`could not answer a tap: ${messageOf(error)}`);
      }
    }
  }
}
