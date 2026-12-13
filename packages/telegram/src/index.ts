/**
 * The `telegram` plugin: the first channel and the first outside source.
 *
 * `start(ctx)` long-polls the Bot API and turns a private message from a listed
 * user into one user message on that user's chat, opened on the configured bot
 * and bound through the chat's `channels`. The token is the plugin's secret
 * `token`; it never reaches a fact, a log line or an error. The running source
 * watches that secret, so a new token takes effect without a restart.
 */

import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import { definePlugin, messageOf, type Secret, type SourceContext, type SourceHandle } from "@operad-io/engine";
import { createBotApi, type BotApi } from "./api.ts";
import { CommandSender, pendingCommandAction } from "./commands.ts";
import {
  CONNECT_EVENT,
  CONNECT_SOURCE,
  CONNECT_TYPE,
  connectFlow,
  connectWaitCovers,
  runConnect,
  runToken,
  sendConnectRequests,
} from "./connect.ts";
import { TelegramEvents } from "./events.ts";
import { SENDER_TYPE, clearSenders, runSenders } from "./senders.ts";
import { TELEGRAM_SETTINGS, TOKEN_SECRET, telegramSettings } from "./settings.ts";
import { PendingSender } from "./pending.ts";
import { ProgressSender } from "./progress.ts";
import { ReplySender } from "./replies.ts";
import { TelegramSource, delay } from "./source.ts";
import { TopicBindings } from "./targets.ts";
import { readOffset, writeOffset } from "./state.ts";
import { TypingSender } from "./typing.ts";

/** What a test gives the plugin instead of what it builds itself. */
export interface TelegramPluginOptions {
  /** The Bot API to use; by default the real one, from the token. */
  readonly api?: BotApi | undefined;
  /** The Bot API of one token, for a test that tells tokens apart; `api` wins. */
  readonly apiFor?: ((token: Secret<string>) => BotApi) | undefined;
  /** Waits until the source looks again for a new token or a connect request. */
  readonly watch?: ((signal: AbortSignal) => Promise<void>) | undefined;
  readonly clock?: (() => number) | undefined;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly intervalMs?: number | undefined;
}

/** The `SKILL.md` a bot follows for Setup Telegram. */
export const TELEGRAM_SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/** How often a running source looks for a new token or a connect request. */
const WATCH_MS = 2_000;

/** What the check reports when there is no token, and when nobody is listed. */
const NO_TOKEN = "the telegram plugin has no bot token";
const NO_USERS = "no Telegram user is allowed to write to the bot yet";

/** What the plugin's log says without a token. */
const NO_TOKEN_LOG = `${NO_TOKEN}; connect one from a bot chat (Setup Telegram) or with \`operad secret set telegram token\``;

/** The number a token starts with names its bot; nothing else of the token is kept. */
function botIdOf(token: Secret<string>): string | undefined {
  return /^(\d+):/.exec(token.reveal())?.[1];
}

/** Builds the Telegram source plugin. */
export function createTelegramPlugin(options: TelegramPluginOptions = {}) {
  /** The pending side of the running source, which `/pending` reads. */
  let pendingSender: PendingSender | undefined;
  const apiFor = (token: Secret<string>): BotApi => options.api ?? options.apiFor?.(token) ?? createBotApi({ token });

  /** Starts everything that runs on one token. */
  const run = (ctx: SourceContext, token: Secret<string>): { stop(): Promise<void> } => {
    const api = apiFor(token);
    const botId = botIdOf(token);
    // An offset recorded before the bot was written down is this token's.
    const offset = readOffset(ctx.home, botId);
    if (offset > 0) writeOffset(ctx.home, offset, ctx.clock(), botId);
    const wait = options.wait ?? delay;
    const topics = new TopicBindings(ctx);
    const events = new TelegramEvents(ctx, { wait });
    const pending = new PendingSender(ctx, { api, wait, topics });
    pendingSender = pending;
    const commands = new CommandSender(ctx, { api, topics });
    const typingSender = new TypingSender(ctx, {
      api,
      topics,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      wait,
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
    });
    const typing = typingSender.start(events);
    const replySender = new ReplySender(ctx, { api, wait, topics });
    const replies = replySender.start(events);
    const progressSender = new ProgressSender(ctx, {
      api,
      topics,
      replies: replySender,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      wait,
    });
    const progress = progressSender.start(events);
    const telegram = new TelegramSource(ctx, { api, botId, pending, commands, typing: typingSender, topics });
    const source = telegram.start();
    const menu = commands.start(events);
    const sent = pending.start(events);
    const watching = events.start({
      progress: (event) => progressSender.handleEvent(event),
      replies: (event) => replySender.handleEvent(event),
      typing: (event) => typingSender.handleEvent(event),
      pending: (event) => pending.handleEvent(event),
      commands: () => {
        void commands.refresh();
      },
      source: (chatId) => telegram.changed(chatId),
    });
    return {
      stop: async () => {
        await source.stop();
        await menu.stop();
        await watching.stop();
        await typing.stop();
        await progress.stop();
        await replies.stop();
        await sent.stop();
        if (pendingSender === pending) pendingSender = undefined;
      },
    };
  };

  return definePlugin({
    name: "telegram",
    kind: "source",
    version: pkg.version,
    settings: TELEGRAM_SETTINGS,
    guide: TELEGRAM_SETUP_GUIDE,
    objects: [{ name: CONNECT_TYPE }, { name: SENDER_TYPE }],
    steps: [{ name: "token", results: ["done", "failed"], run: (ctx) => runToken(ctx, apiFor) }],
    flows: [connectFlow],
    rules: [
      {
        source: CONNECT_SOURCE,
        type: CONNECT_EVENT,
        start: { flow: "telegram:connect" },
        object: "$event.object",
        mode: "auto" as const,
      },
    ],
    waitCovers: connectWaitCovers,
    commands: [
      // Both are for a bot's agent: one only asks the person, the other only reads.
      { name: "connect", args: "", agentMayRun: true, run: runConnect },
      { name: "senders", args: "", agentMayRun: true, run: runSenders },
    ],
    actions: [pendingCommandAction(() => pendingSender)],
    async check(ctx) {
      // No network: only whether the token and a user are there.
      const missing = [
        ...((await ctx.secrets.get(TOKEN_SECRET)) === undefined ? [{ name: "token", description: NO_TOKEN }] : []),
        ...(telegramSettings(ctx.settings).users.length === 0 ? [{ name: "users", description: NO_USERS }] : []),
      ];
      if (missing.length === 0) return { note: "the token is set", missing };
      return { note: `not set up: ${missing.map((item) => item.description).join("; ")}`, missing };
    },
    async start(ctx): Promise<SourceHandle> {
      const stopping = new AbortController();
      const watch = options.watch ?? ((signal: AbortSignal) => delay(WATCH_MS, signal));
      let running: { stop(): Promise<void> } | undefined;
      /** The token the source runs on; null before the first look. */
      let current: string | undefined | null = null;
      let logged: string | undefined;
      const look = async (): Promise<void> => {
        const token = await ctx.secrets.get(TOKEN_SECRET);
        const value = token?.reveal();
        if (value !== current) {
          await running?.stop();
          running = undefined;
          // Senders kept for the previous bot are not accounts of this one.
          if (typeof current === "string") {
            try {
              await clearSenders(ctx.store);
            } catch (error) {
              await ctx.logger.write(`could not clear the senders of the earlier bot: ${messageOf(error)}\n`);
            }
          }
          if (token === undefined) {
            // A home that never set Telegram up is not broken: nothing reads
            // Telegram, and only the plugin's own log says why (ADR 0033 D4).
            await ctx.logger.write(`not set up: ${NO_TOKEN_LOG}\n`);
          } else {
            running = run(ctx, token);
          }
          current = value;
        }
        // A request that cannot be sent must not stop a new token being taken up.
        await sendConnectRequests(ctx);
      };
      /** One look; a failure is logged once and tried again at the next. */
      const tried = async (): Promise<void> => {
        try {
          await look();
          logged = undefined;
        } catch (error) {
          const message = messageOf(error);
          if (message === logged) return;
          logged = message;
          await ctx.logger.write(`could not look for a token: ${message}\n`);
        }
      };
      await tried();
      const watching = (async (): Promise<void> => {
        while (!stopping.signal.aborted) {
          await watch(stopping.signal);
          if (!stopping.signal.aborted) await tried();
        }
      })();
      return {
        stop: async () => {
          stopping.abort();
          await watching;
          await running?.stop();
        },
      };
    },
  });
}

export default createTelegramPlugin();

export * from "./api.ts";
export * from "./attachments.ts";
export * from "./commands.ts";
export * from "./connect.ts";
export * from "./files.ts";
export * from "./format.ts";
export * from "./pending.ts";
export * from "./progress.ts";
export * from "./replies.ts";
export * from "./senders.ts";
export * from "./settings.ts";
export * from "./source.ts";
export * from "./targets.ts";
export * from "./state.ts";
export * from "./typing.ts";
