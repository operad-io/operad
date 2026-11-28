/**
 * A reply that failed because the agent is not signed in to a model (ADR 0027
 * D7): the way forward and the line that says it, in operad's words. The record
 * is what a client draws a Log in button from.
 */

import { isRecord, parseObjectId, type StepContext } from "@operad-io/engine";

/** The reason a failure entry and its step carry. */
export const NOT_SIGNED_IN = "not_signed_in";

/** The bot a login goes to when the chat's own bot cannot take it. */
const DEFAULT_BOT = "default";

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
 * The bot whose login signs `agent` in: the chat's own, then `default`, then by
 * name. Undefined when operad cannot log this agent in.
 */
async function loginBot(ctx: StepContext, agent: string, own: string | undefined): Promise<string | undefined> {
  const loaded = (use: string): boolean => ctx.stepLoaded?.(use) === true;
  if (!loaded("bot/login") || !loaded(`${agent}/login`)) return undefined;
  // A bot that names no agent logs in to the one agent that can log in.
  const able = ctx.harnesses.filter((name) => loaded(`${name}/login`));
  const bots: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.store.list("bot", cursor === undefined ? {} : { cursor });
    for (const { id, data } of page.objects) {
      if (data.removed === true) continue;
      const named = typeof data.harness === "string" && data.harness.length > 0 ? data.harness : undefined;
      if (named === agent || (named === undefined && able.length === 1)) bots.push(id);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  const rank = (name: string): number => (name === own ? 0 : name === DEFAULT_BOT ? 1 : 2);
  return bots.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0];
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
