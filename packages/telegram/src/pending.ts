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
  messageOf,
  parseObjectId,
  type Actor,
  type ClientApi,
  type PendingItem,
  type SourceContext,
  type ViewAction,
} from "@operad-io/engine";
import { BotApiError, type BotApi, type InlineButton, type TelegramCallback, type TelegramMessage } from "./api.ts";
import { PENDING_NOTHING } from "./commands.ts";
import { TelegramEvents, type TelegramEvent } from "./events.ts";
import { telegramChunks } from "./format.ts";
import { telegramChatsOf } from "./replies.ts";
import { delay } from "./source.ts";
import { telegramSettings, type TelegramSettings } from "./settings.ts";
import { prunePending, readPending, writePending, type PendingState, type SentItem, type SentOption } from "./state.ts";

/** The `via` of every answer this plugin gives. */
const VIA = "telegram";

/** The longest item text sent; Telegram's own limit is 4096 characters. */
const TEXT_MAX = 3_500;

/** What a secret question's message says in place of buttons. */
const ANSWER_IN_APP = "Answer this in the app. Do not send it here.";

/** What a reply to a secret question's message gets. */
const SECRET_DROPPED = "That was not passed on. Answer this in the app, and delete your message here.";

/** How long `/pending` waits for its count line before it sends the items anyway. */
export const HOLD_MS = 30_000;

/** How long stored changes are gathered before one pending pass reads them. */
export const PENDING_DEBOUNCE_MS = 100;

/** What the source asks of the pending side for a tap or a reply. */
export interface PendingResponder {
  /** A tap on a button; true when the tap belonged to a pending item message. */
  handleCallback(callback: TelegramCallback): Promise<boolean>;
  /**
   * A reply to a message; true when the reply answered (or tried to answer) a
   * pending item, `"withheld"` when it was dropped and its text must not be
   * recorded.
   */
  handleReply(message: TelegramMessage): Promise<boolean | "withheld">;
  /** Sends the item messages `/pending` prepared for this Telegram chat. */
  show(target: number): Promise<void>;
}

export interface PendingSenderOptions {
  readonly api: BotApi;
  readonly clock?: (() => number) | undefined;
  /** Waits `ms` unless `signal` aborts first; a test gives one it moves itself. */
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
}

/** The data a button carries: its option's position on the message. */
function buttonData(index: number): string {
  return `o:${index}`;
}

function stateKey(item: { readonly runId: string; readonly waitId?: string | undefined }, chatId: number): string {
  return `${item.runId}/${item.waitId ?? ""}/${chatId}`;
}

function itemKey(item: { readonly runId: string; readonly waitId?: string | undefined }): string {
  return `${item.runId}/${item.waitId ?? ""}`;
}

/** The part of a state key that names the item, without the Telegram chat. */
function itemKeyOf(key: string): string {
  return key.slice(0, key.lastIndexOf("/"));
}

/** The message that shows one item. */
interface ItemMessage {
  readonly text: string;
  readonly options: readonly SentOption[];
  readonly secret?: true | undefined;
}

/** An item and the message `/pending` will send for it. */
interface PlannedItem {
  readonly item: PendingItem;
  readonly message: ItemMessage;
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

/** The lines as one message, cut to what one message holds. */
function bounded(lines: readonly string[]): string {
  const text = lines.join("\n\n");
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text;
}

/** A question that takes a secret: what it asks and where to answer, with nothing to answer it here. */
function secretMessage(item: PendingItem): ItemMessage {
  const urls = (item.questions ?? []).flatMap((question) => (question.url === undefined ? [] : [question.url]));
  return { text: bounded([...headLines(item), ...urls, ANSWER_IN_APP]), options: [], secret: true };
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
  /** The item messages `/pending` prepared for a Telegram chat, waiting for its count line. */
  private readonly held = new Map<number, HeldItems>();

  constructor(ctx: SourceContext, options: PendingSenderOptions) {
    this.ctx = ctx;
    this.api = options.api;
    this.client = ctx.client;
    this.clock = options.clock ?? ctx.clock;
    this.wait = options.wait ?? delay;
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
      const fresh = targets.filter((chatId) => this.state[stateKey(item, chatId)] === undefined);
      if (fresh.length === 0) continue;
      const built = await this.build(item);
      if (built === undefined) continue;
      for (const chatId of fresh) {
        if (this.stopped) return;
        await this.send(item, chatId, built);
      }
    }
    for (const [key, sent] of Object.entries(this.state)) {
      if (this.stopped) return;
      if (sent.answered !== undefined || waiting.has(itemKeyOf(key))) continue;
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
        if (this.state[stateKey(item, target)] !== undefined) {
          already += 1;
          continue;
        }
        const built = await this.build(item);
        if (built === undefined) continue;
        items.push({ item, message: built });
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
  private hold(target: number, items: readonly PlannedItem[], release: () => void): void {
    const deadline = new AbortController();
    this.held.set(target, { items, release, deadline });
    void this.wait(HOLD_MS, deadline.signal).then(
      () => {
        // A line that came aborted the deadline; only a live hold reaches here.
        if (this.held.get(target)?.deadline !== deadline) return;
        void this.show(target).catch(() => undefined);
      },
      () => undefined,
    );
  }

  /** Lets go of every held count line, as stopping does; their items wait for another pass. */
  private releaseHeld(): void {
    for (const [target, held] of this.held) {
      this.held.delete(target);
      held.deadline.abort();
      held.release();
    }
  }

  /** Sends the item messages prepared for this chat, after `/pending`'s count line. */
  async show(target: number): Promise<void> {
    const held = this.held.get(target);
    this.held.delete(target);
    held?.deadline.abort();
    if (held === undefined || held.items.length === 0) {
      held?.release();
      return;
    }
    try {
      await this.sendPlanned(target, held.items);
    } finally {
      held.release();
    }
  }

  /** Sends the item messages `/pending` prepared for one chat, skipping ones another pass already sent. */
  private async sendPlanned(target: number, items: readonly PlannedItem[]): Promise<void> {
    for (const entry of items) {
      if (this.stopped) return;
      if (this.state[stateKey(entry.item, target)] !== undefined) continue;
      await this.send(entry.item, target, entry.message);
    }
  }

  /** The Telegram chat a bound chat sends `/pending` to. */
  private async chatTarget(chatId: string): Promise<number | undefined> {
    const stored = await this.ctx.store.get(CHAT_TYPE, chatId);
    if (stored === undefined) return undefined;
    return telegramChatsOf(chatData(stored.data).channels)[0];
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
  private async targetsOf(item: PendingItem): Promise<readonly number[]> {
    const targets = new Set<number>();
    for (const key of [item.object, ...(item.covers ?? [])]) {
      if (key?.startsWith("chat:") !== true) continue;
      const stored = await this.ctx.store.get(CHAT_TYPE, key.slice("chat:".length));
      if (stored !== undefined) {
        for (const chatId of telegramChatsOf(chatData(stored.data).channels)) targets.add(chatId);
      }
    }
    const listed = this.settings.pending;
    const ofListed =
      item.actions.some((action) => listed.includes(action.plugin)) ||
      (item.kind === "standing" && listed.includes(item.flow));
    if (ofListed) for (const user of this.settings.users) targets.add(user);
    return [...targets];
  }

  /** The text of an item's message and what it offers. */
  private async build(item: PendingItem): Promise<ItemMessage | undefined> {
    if (item.questions?.some((question) => question.secret === true) === true) return secretMessage(item);
    const infos = await this.actionsOf(item);
    const names = item.choices.length > 0 ? item.choices : item.actions.map((action) => action.action);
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
    if (built.length === 0) return undefined;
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
    return { text: bounded(lines), options };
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

  private async send(item: PendingItem, chatId: number, message: ItemMessage): Promise<void> {
    const { text, options, secret } = message;
    const keyboard: InlineButton[][] = [];
    options.forEach((option, index) => {
      if (option.note !== "required") keyboard.push([{ text: option.label, data: buttonData(index) }]);
    });
    let messageId: number;
    try {
      messageId = await this.api.sendMessage({
        chatId,
        text,
        ...(keyboard.length === 0 ? {} : { keyboard }),
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.stopped) return;
      await this.ctx.logger.write(`could not send pending item ${item.runId} to ${chatId}: ${messageOf(error)}`);
      return;
    }
    this.remember(stateKey(item, chatId), {
      runId: item.runId,
      ...(item.waitId === undefined ? {} : { waitId: item.waitId }),
      ...(item.object === undefined ? {} : { object: item.object }),
      chatId,
      messageId,
      text,
      options,
      at: this.clock(),
      ...(secret === undefined ? {} : { secret }),
    });
  }

  /** What an item answered somewhere else was answered with: the latest action run on its object since it was sent. */
  private async answeredWith(sent: SentItem): Promise<string | undefined> {
    if (sent.object === undefined) return undefined;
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
    for (const [other, copy] of Object.entries(this.state)) {
      if (other === key || copy.answered !== undefined || itemKeyOf(other) !== itemKeyOf(key)) continue;
      await this.settle(other, copy, label);
    }
  }

  /** Changes the message of an answered item: the buttons go, the text ends "answered: X". */
  private async settle(key: string, sent: SentItem, label: string | undefined): Promise<void> {
    const words = label === undefined ? "answered" : `answered: ${label}`;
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
    this.remember(key, { ...sent, answered: label ?? "answered" });
  }

  private remember(key: string, item: SentItem): void {
    this.state = prunePending({ ...this.state, [key]: item });
    writePending(this.ctx.home, this.state);
  }

  private find(chatId: number, messageId: number): { readonly key: string; readonly sent: SentItem } | undefined {
    for (const [key, sent] of Object.entries(this.state)) {
      if (sent.chatId === chatId && sent.messageId === messageId) return { key, sent };
    }
    return undefined;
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
    return this.exclusive(async () => {
      const found = this.find(message.chat.id, message.message_id);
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
      if (sent.answered !== undefined) {
        await this.tell(callback.id, `already answered: ${sent.answered}`);
        return true;
      }
      const index = /^o:(\d+)$/.exec(callback.data ?? "")?.[1];
      const option = index === undefined ? undefined : sent.options[Number(index)];
      if (option === undefined || option.note === "required") {
        await this.tell(callback.id, "this button is no longer valid");
        return true;
      }
      const { refusal, value } = await this.answer(sent, option, { via: VIA, id: String(callback.from.id) }, undefined);
      if (refusal === undefined && (await this.stillWaits(sent))) {
        // The action answered nothing, such as a proposal's review: show what
        // it gave and leave the buttons.
        await this.tell(callback.id, undefined);
        await this.say(sent.chatId, value);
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

  async handleReply(message: TelegramMessage): Promise<boolean | "withheld"> {
    const to = message.reply_to_message?.message_id;
    const text = (message.text ?? message.caption ?? "").trim();
    if (to === undefined || text.length === 0) return false;
    return this.exclusive(async () => {
      const found = this.find(message.chat.id, to);
      if (found === undefined || !this.listed(message.from?.id)) return false;
      const { key, sent } = found;
      // Open or closed, what answers a secret question goes nowhere else.
      if (sent.secret === true) {
        await this.say(message.chat.id, SECRET_DROPPED);
        return "withheld";
      }
      const noted = sent.options.filter((option) => option.note !== undefined);
      // A reply to an item with nothing to say in a reply is an ordinary message.
      if (noted.length === 0) return false;
      const reply = (words: string): Promise<number> =>
        this.api.sendMessage({ chatId: message.chat.id, text: words, signal: this.controller.signal });
      if (sent.answered !== undefined) {
        await reply(`already answered: ${sent.answered}`).catch(() => undefined);
        return true;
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
      } else {
        await reply(refusal).catch(() => undefined);
        await this.pass().catch(() => undefined);
      }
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
  private async say(chatId: number, value: unknown): Promise<void> {
    if (typeof value !== "string" || value.length === 0) return;
    for (const chunk of telegramChunks(value)) {
      try {
        // Plain text: Telegram never refuses it for its markup.
        await this.api.sendMessage({ chatId, text: chunk.plain, signal: this.controller.signal });
      } catch (error) {
        if (this.stopped) return;
        await this.ctx.logger.write(`could not send an action's text to ${chatId}: ${messageOf(error)}`);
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
