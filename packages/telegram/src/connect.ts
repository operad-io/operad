/**
 * Connecting a bot from a chat (ADR 0033 D9). An agent calls the `connect`
 * command, which only leaves a request; the running source turns it into a run
 * whose one step asks the person for the token as a secret answer (ADR 0008
 * D8), checks it with Telegram and stores it as the plugin's secret. The token
 * never reaches the agent, the chat or the fact log.
 */

import { randomUUID } from "node:crypto";
import { CHAT_TYPE, callingChat } from "@operad-io/chat";
import {
  Secret,
  defineFlow,
  type CommandContext,
  type CoveredWait,
  type ObjectRef,
  type PluginStepResult,
  type SourceContext,
  type StandingContext,
  type StepContext,
} from "@operad-io/engine";
import { BotApiError, type BotApi } from "./api.ts";
import { TOKEN_SECRET } from "./settings.ts";
import { writeBotName } from "./state.ts";

/** The object type a connection is asked on. It is internal. */
export const CONNECT_TYPE = "telegram-connect";

/** The event the source sends for a request, and its source. */
export const CONNECT_EVENT = "connect";
export const CONNECT_SOURCE = "telegram";

/** The step that asks for the token. */
export const TOKEN_STEP = "telegram/token";

const CONNECT_FLOW = "telegram:connect";

/** The object of a request no chat made. */
const NO_CHAT = "home";

/** How many times one run asks before it gives up. */
export const TOKEN_ATTEMPTS = 3;

/** What Telegram's tokens look like: the bot's number, a colon and the key. */
const TOKEN_SHAPE = /^\d+:[A-Za-z0-9_-]+$/;

/** The question's text; an earlier refusal comes before it. */
export const TOKEN_QUESTION = "Paste the token @BotFather gave you for your new Telegram bot.";

/** The `telegram connect` command: asks the person for the token, in the calling chat when there is one. */
export async function runConnect(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  if (argv.length > 0) throw new Error("usage: operad telegram connect");
  const chat = await callingChat(ctx);
  await ctx.store.put(
    CONNECT_TYPE,
    chat ?? NO_CHAT,
    { request: randomUUID(), ...(chat === undefined ? {} : { chat }) },
    "command:telegram/connect",
  );
  const where = chat === undefined ? "in Pending" : "in this chat and in Pending";
  return `a hidden field for the token appears ${where} in a few seconds, while operad runs; it stays for a few minutes. Never ask for the token in words.`;
}

/** Sends one event for each request that has none yet. */
export async function sendConnectRequests(ctx: Pick<SourceContext, "store" | "emit">): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await ctx.store.list(CONNECT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      const { request, sent } = object.data;
      if (typeof request !== "string" || request === sent) continue;
      // The event's key makes a repeat after a crash here a no-op.
      await ctx.emit({
        source: CONNECT_SOURCE,
        type: CONNECT_EVENT,
        key: request,
        object: `${CONNECT_TYPE}:${object.id}`,
        summary: "connect a Telegram bot",
      });
      // A newer request may have been written meanwhile; it stays unsent.
      const current = (await ctx.store.get(CONNECT_TYPE, object.id))?.data ?? object.data;
      await ctx.store.put(CONNECT_TYPE, object.id, { ...current, sent: request }, "source:telegram/connect");
    }
    cursor = page.next;
  } while (cursor !== undefined);
}

/** Asks for the token until Telegram takes one, then stores it. */
export async function runToken(
  ctx: StepContext,
  apiFor: (token: Secret<string>) => BotApi,
): Promise<PluginStepResult> {
  let problem: string | undefined;
  for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
    const prompt = problem === undefined ? TOKEN_QUESTION : `${problem} ${TOKEN_QUESTION}`;
    const answer = await ctx.ask({
      prompt,
      questions: [{ id: TOKEN_SECRET, text: prompt, freeText: true, secret: true, url: "https://t.me/BotFather" }],
      onTimeout: "reject_once",
    });
    const text = answer.answers?.[0]?.text?.trim() ?? "";
    // Skipped, or nobody answered in time: the person asks again when ready.
    if (answer.rejected === true || text.length === 0) {
      return { result: "failed", data: { message: "no token was given" } };
    }
    if (!TOKEN_SHAPE.test(text)) {
      problem = "That is not a bot token: it is digits, a colon and a long key.";
      continue;
    }
    const token = new Secret(text);
    let username: string;
    try {
      ({ username } = await apiFor(token).getMe({ signal: ctx.signal }));
    } catch (error) {
      // `getMe` redacts the token in its own errors; no other error is shown.
      problem = error instanceof BotApiError ? `${error.message}.` : "Telegram could not check the token.";
      continue;
    }
    writeBotName(ctx.home, username);
    await ctx.secrets.set(TOKEN_SECRET, token);
    return { result: "done", data: { bot: username } };
  }
  return { result: "failed", data: { message: problem ?? "no token was taken" } };
}

/** The flow a request starts: the step, then the matching end. */
export const connectFlow = defineFlow({
  name: CONNECT_FLOW,
  entry: "token",
  steps: [
    {
      id: "token",
      kind: "plugin",
      params: { use: TOKEN_STEP, params: {} },
      replay: "safe",
      next: { done: "done", failed: "failed" },
    },
    { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
    { id: "failed", kind: "end", params: { status: "failed" }, replay: "safe" },
  ],
});

/** The token question shows in the chat that asked for it. */
export async function connectWaitCovers(ctx: StandingContext, wait: CoveredWait): Promise<readonly ObjectRef[]> {
  if (wait.flow !== CONNECT_FLOW || wait.object.type !== CONNECT_TYPE) return [];
  const chat = (await ctx.store.get(CONNECT_TYPE, wait.object.id))?.data.chat;
  return typeof chat === "string" ? [{ type: CHAT_TYPE, id: chat }] : [];
}
