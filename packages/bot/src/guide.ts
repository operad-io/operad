/**
 * Setup Operad Bot (ADR 0030 D18): the `bot` plugin's own guide, what its
 * check finds missing of the default bot, and the source that opens the guide
 * in the bot's first chat, so the bot speaks before the person does.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHAT_TYPE, MESSAGE_EVENT, chatData, mainChatOf, readChat, sendMessage, unanswered } from "@operad-io/chat";
import {
  isRecord,
  messageOf,
  type JsonValue,
  type ObjectStore,
  type PluginBaseContext,
  type PluginCheckReturn,
  type MissingItem,
  type SourceContext,
  type SourceHandle,
} from "@operad-io/engine";
import { INSTRUCTIONS_TEMPLATE } from "@operad-io/memory";
import { BOT_TYPE, DEFAULT_BOT, chatSpeaker, memoryDir, newChatAgent, readBots, workingDirectory } from "./bot.ts";
import { withBotLock } from "./follow-up.ts";
import { SCHEDULE_SOURCE } from "./schedule.ts";
import { setupPromptOf, SETUP_BOT_TITLE } from "./setup.ts";
import { computerLanguage } from "./setup-git.ts";

/** The `SKILL.md` a bot follows for Setup Operad Bot. */
export const BOT_SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/** The guide's Chinese title. A chat opened before the title changed keeps its own title. */
export const SETUP_BOT_TITLE_ZH = "设置 Operad Bot";

/** The actor that opens the guide's chat; it is not the routines' source, so a chat is made, not a run. */
const GUIDE_ACTOR = { via: "bot-guide", id: DEFAULT_BOT } as const;

/** How often `serve` looks whether the default bot can open its first chat. */
const GUIDE_POLL_MS = 2_000;

/** The chat the guide was opened in, and whether its opening was routed, as the bot object records it. */
async function guideRecord(store: ObjectStore): Promise<{ readonly chat?: string | undefined; readonly sent?: boolean | undefined }> {
  const guide = (await store.get(BOT_TYPE, DEFAULT_BOT))?.data.guide;
  return {
    ...(isRecord(guide) && typeof guide.chat === "string" ? { chat: guide.chat } : {}),
    ...(isRecord(guide) && guide.sent === true ? { sent: true } : {}),
  };
}

async function recordGuide(store: ObjectStore, chat: string, sent: boolean): Promise<void> {
  await withBotLock(store, DEFAULT_BOT, async () => {
    const current = await store.get(BOT_TYPE, DEFAULT_BOT);
    if (current === undefined) return;
    const data: Record<string, unknown> = { ...current.data, guide: { chat, ...(sent ? { sent: true } : {}) } };
    await store.put(BOT_TYPE, DEFAULT_BOT, data as Record<string, JsonValue>, "source:bot/guide");
  });
}

async function guideChat(store: ObjectStore): Promise<string | undefined> {
  return (await guideRecord(store)).chat;
}

/** The hidden message that opened the guide in a chat, when it was sent. */
function openingOf(store: ObjectStore, chat: string) {
  const read = readChat(store, chat);
  const message = read.messages.find((item) => item.hidden === true);
  return { message, waiting: unanswered(read.messages, read.facts).some((item) => item.id === message?.id) };
}

/**
 * True when the default bot's opening is over: its message was answered, which
 * includes skipped questions, or its chat was closed.
 */
export async function guideOver(store: ObjectStore): Promise<boolean> {
  const chat = await guideChat(store);
  if (chat === undefined) return false;
  const stored = await store.get(CHAT_TYPE, chat);
  if (stored === undefined || chatData(stored.data).closed === true) return true;
  const opening = openingOf(store, chat);
  return opening.message !== undefined && !opening.waiting;
}

/** True when `instructions.md` holds nothing but what it was created with. */
function noInstructions(path: string): boolean {
  if (!existsSync(path)) return true;
  const text = readFileSync(path, "utf8").trim();
  return text.length === 0 || text === INSTRUCTIONS_TEMPLATE.trim();
}

/** The `bot` plugin's check: what the default bot still misses before its guide has run. */
export async function checkBot(ctx: PluginBaseContext): Promise<PluginCheckReturn> {
  if (await guideOver(ctx.store)) return { missing: [] };
  const settings = readBots(ctx.home, ctx.settings)[DEFAULT_BOT];
  if (settings === undefined) return { missing: [] };
  const missing: MissingItem[] = [];
  if (settings.speaker === undefined && (await chatSpeaker(ctx.home)) === undefined) {
    missing.push({ name: "name", description: "the bot's name is not decided" });
  }
  const directory = workingDirectory(ctx.home, DEFAULT_BOT, settings);
  if (noInstructions(join(memoryDir(directory), "instructions.md"))) {
    missing.push({ name: "instructions", description: "the bot has no instructions from you yet" });
  }
  return { missing };
}

/** True when a bot has replied in some chat of the default bot; a routine's run is not a chat. */
async function botHasTalked(store: ObjectStore): Promise<boolean> {
  const parent = `${BOT_TYPE}:${DEFAULT_BOT}`;
  let cursor: string | undefined;
  do {
    const page = await store.list(CHAT_TYPE, { where: { parent }, ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      const chat = chatData(object.data);
      if (chat.parent !== parent || chat.run === true || chat.scheduled !== undefined) continue;
      if (readChat(store, object.id).messages.some((message) => message.role === "assistant")) return true;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
}

/** Opens the default bot's guide once, when the bot has not talked yet and its agent is signed in. */
export class BotGuideSource {
  private readonly ctx: SourceContext;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private finished = false;
  private logged: string | undefined;

  constructor(ctx: SourceContext) {
    this.ctx = ctx;
  }

  /** One look; a failure is logged once and tried again at the next look. */
  poll(): Promise<void> {
    if (this.finished) return Promise.resolve();
    this.running ??= this.open()
      .catch(async (error: unknown) => {
        const message = messageOf(error);
        if (message === this.logged) return;
        this.logged = message;
        await this.ctx.logger.write(`${SETUP_BOT_TITLE}: ${message}\n`);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  start(): SourceHandle {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), GUIDE_POLL_MS);
    this.timer.unref?.();
    return {
      stop: async () => {
        this.finished = true;
        clearInterval(this.timer);
        await this.running;
      },
    };
  }

  private async open(): Promise<void> {
    const { store, home, settings } = this.ctx;
    const bot = await store.get(BOT_TYPE, DEFAULT_BOT);
    if (bot === undefined || bot.data.removed === true || typeof bot.data.problem === "string") return;
    let chat = await guideChat(store);
    const record = await guideRecord(store);
    if (chat === undefined) {
      if (await botHasTalked(store)) {
        this.finished = true;
        return;
      }
    } else {
      const stored = await store.get(CHAT_TYPE, chat);
      // Closed, or gone: nothing is left to do.
      if (stored === undefined || chatData(stored.data).closed === true) {
        this.finished = true;
        return;
      }
      const opening = openingOf(store, chat);
      if (opening.message !== undefined) {
        // The message is a fact; a failed event is sent again at the next look.
        if (record.sent !== true) {
          await this.ctx.emit({
            source: SCHEDULE_SOURCE,
            type: MESSAGE_EVENT,
            key: opening.message.id,
            object: `${CHAT_TYPE}:${chat}`,
          });
          await recordGuide(store, chat, true);
        }
        this.finished = true;
        return;
      }
    }
    const guide = await this.ctx.setup?.get("bot");
    if (guide === undefined || guide.missing.length === 0) return;
    const existing = chat ?? (await mainChatOf(store, `${BOT_TYPE}:${DEFAULT_BOT}`));
    if (!(await this.signedIn(existing))) return;
    const language = computerLanguage();
    if (chat === undefined) {
      chat = existing ?? (await this.openChat(language === "zh" ? SETUP_BOT_TITLE_ZH : SETUP_BOT_TITLE));
      await recordGuide(store, chat, false);
    }
    const prompt = [
      setupPromptOf(guide, DEFAULT_BOT, ""),
      language === undefined
        ? "I have not asked for this: you speak first. Ask in the language I first write to you in."
        : `I have not asked for this: you speak first. This computer's language is ${language === "zh" ? "Chinese" : "English"}; ask in it unless I have written to you in another.`,
    ].join("\n\n");
    const target = chat;
    const { facts, emit } = this.ctx;
    await sendMessage(
      {
        facts,
        emit: (event) => emit({ source: event.source, type: event.type, key: event.key, object: event.object ?? `${CHAT_TYPE}:${target}` }),
        store,
        home,
        actor: { via: SCHEDULE_SOURCE, id: "guide" },
        source: SCHEDULE_SOURCE,
      },
      target,
      "",
      undefined,
      [],
      prompt,
      { hidden: true },
    );
    await recordGuide(store, target, true);
    this.finished = true;
  }

  /** Whether the agent that would answer says it is signed in; one that cannot say gets no opening. */
  private async signedIn(chat: string | undefined): Promise<boolean> {
    const stored = chat === undefined ? undefined : await this.ctx.store.get(CHAT_TYPE, chat);
    const written = readBots(this.ctx.home, this.ctx.settings)[DEFAULT_BOT];
    const harness =
      stored === undefined
        ? (written?.harness ??
          (await newChatAgent({
            harnesses: this.ctx.harnesses ?? [],
            level: written?.accessLevel ?? "edits",
            model: written?.model,
            effort: written?.effort,
            capabilities: this.ctx.harnessCapabilities,
            models: this.ctx.harnessModels,
            efforts: this.ctx.harnessEfforts,
            signedIn: this.ctx.signedIn,
          })))
        : chatData(stored.data).harness;
    if (harness === undefined || !(this.ctx.harnesses ?? []).includes(harness)) return false;
    return (await this.ctx.signedIn?.(harness)) === true;
  }

  private async openChat(title: string): Promise<string> {
    const opened = await this.ctx.client.act("bot:chat", `${BOT_TYPE}:${DEFAULT_BOT}`, {
      args: { title },
      actor: GUIDE_ACTOR,
    });
    if (opened.opens?.startsWith(`${CHAT_TYPE}:`) !== true) throw new Error("bot:chat opened no chat");
    return opened.opens.slice(CHAT_TYPE.length + 1);
  }
}

/** Starts the guide's source. */
export function startGuide(ctx: SourceContext): SourceHandle {
  return new BotGuideSource(ctx).start();
}
