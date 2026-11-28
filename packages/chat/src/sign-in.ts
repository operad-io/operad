/**
 * A reply that failed because the agent is not signed in to a model (ADR 0027
 * D7): the way forward and the line that says it, in operad's words. The record
 * is what a client draws a Log in button from.
 */

import { isRecord, parseObjectId, type StepContext } from "@operad-io/engine";

/** The reason a failure entry and its step carry. */
export const NOT_SIGNED_IN = "not_signed_in";

/** The bot plugin's step that names the bot to log in. */
const LOGIN_TARGET_STEP = "bot/login-target";

/** What a failed reply records when its agent is not signed in. */
export interface NotSignedIn {
  readonly [key: string]: unknown;
  /** The chat's agent. */
  readonly agent: string;
  /** What a person types to sign it in. */
  readonly command: string;
  /** The chat's bot, else the bot to log in. */
  readonly bot?: string | undefined;
  /** The action that logs in, when operad can log this agent in. */
  readonly login?: { readonly action: string; readonly id: string } | undefined;
}

/** The record a stored entry holds, if it holds a whole one. */
export function notSignedInOf(value: unknown): NotSignedIn | undefined {
  if (!isRecord(value)) return undefined;
  const { agent, command, bot, login } = value;
  if (typeof agent !== "string" || typeof command !== "string") return undefined;
  return {
    agent,
    command,
    ...(typeof bot === "string" ? { bot } : {}),
    ...(isRecord(login) && typeof login.action === "string" && typeof login.id === "string"
      ? { login: { action: login.action, id: login.id } }
      : {}),
  };
}

/**
 * The bot whose login signs `agent` in, as the bot plugin answers from its
 * settings. Undefined when operad cannot log this agent in, or the bot plugin
 * cannot say.
 */
async function loginBot(ctx: StepContext, agent: string, own: string | undefined): Promise<string | undefined> {
  if (ctx.stepLoaded?.(LOGIN_TARGET_STEP) !== true || ctx.runStep === undefined) return undefined;
  try {
    const outcome = await ctx.runStep(
      LOGIN_TARGET_STEP,
      { agent, ...(own === undefined ? {} : { bot: own }) },
      { runId: ctx.runId, object: ctx.object, signal: ctx.signal },
    );
    const bot = outcome.data?.bot;
    return outcome.result === "done" && typeof bot === "string" ? bot : undefined;
  } catch {
    // The failure is still recorded, with the agent's own command.
    return undefined;
  }
}

/**
 * The record and the failure line of a chat whose agent is not signed in.
 * `command` is the agent's own sign-in command, used when operad cannot log it in.
 */
export async function notSignedIn(
  ctx: StepContext,
  chat: { readonly harness: string; readonly parent?: string | undefined },
  command: string,
): Promise<{ readonly record: NotSignedIn; readonly line: string }> {
  const parent = chat.parent === undefined ? undefined : parseObjectId(chat.parent);
  const own = parent?.type === "bot" ? parent.id : undefined;
  const target = await loginBot(ctx, chat.harness, own);
  const bot = own ?? target;
  const record: NotSignedIn = {
    agent: chat.harness,
    command: target === undefined ? command : `operad bot:login ${target}`,
    ...(bot === undefined ? {} : { bot }),
    ...(target === undefined ? {} : { login: { action: "bot:login", id: target } }),
  };
  const who = own === undefined ? `the agent "${chat.harness}"` : `bot "${own}"`;
  const verb = target === undefined ? "Sign in" : "Log in";
  return { record, line: `The reply failed: ${who} is not signed in to a model. ${verb} with \`${record.command}\`.` };
}
