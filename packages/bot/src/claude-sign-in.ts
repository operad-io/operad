/**
 * A bot whose claude is signed out (ADR 0030 D21). claude has no login step, so
 * the bot gets one standing item that says how a person signs in, and a `done`
 * action that asks claude again.
 */

import type {
  ActionEnv,
  ActionTypeDefinition,
  ObjectData,
  ObjectRef,
  ObjectStore,
  StandingContext,
  StandingItem,
} from "@operad-io/engine";
import { BOT_TYPE, newChatAgent, PREFERRED_AGENT, readBots, type NewChatChoice } from "./bot.ts";
import { chatsWaiting } from "./login.ts";

/** What a person does to sign claude in. */
const SIGN_IN_STEP = "Sign in in the Claude Code app, or run `claude auth login` in a terminal";

/** The chats on claude with a message no reply answered, by their own bot. */
function chatsWaitingForClaude(store: ObjectStore): Promise<ReadonlyMap<string, readonly ObjectRef[]>> {
  return chatsWaiting(store, (agent, own) => (agent === PREFERRED_AGENT ? own : undefined));
}

/** Whether a new chat of a bot would use claude: it names claude, or names none and the choice is claude. */
async function usesClaude(named: string | undefined, choice: NewChatChoice): Promise<boolean> {
  return (named === undefined || named === "" ? await newChatAgent(choice) : named) === PREFERRED_AGENT;
}

/** The standing items of the bots that wait for a person to sign claude in. */
export async function claudeSignInItems(ctx: StandingContext): Promise<readonly StandingItem[]> {
  const loaded = ctx.harnesses ?? ctx.loaded;
  if (!loaded.includes(PREFERRED_AGENT) || (await ctx.signedIn?.(PREFERRED_AGENT)) !== false) return [];
  const waiting = await chatsWaitingForClaude(ctx.store);
  const items: StandingItem[] = [];
  for (const [name, settings] of Object.entries(readBots(ctx.home, ctx.settings))) {
    const covers = waiting.get(name);
    if (
      covers === undefined &&
      !(await usesClaude(settings.harness, {
        harnesses: loaded,
        level: settings.accessLevel ?? "edits",
        model: settings.model,
        effort: settings.effort,
        capabilities: ctx.harnessCapabilities,
        models: ctx.harnessModels,
        efforts: ctx.harnessEfforts,
        signedIn: ctx.signedIn,
      }))
    ) {
      continue;
    }
    items.push({
      id: `claude-sign-in:${name}`,
      prompt: `bot "${name}": Claude Code is installed but not signed in. ${SIGN_IN_STEP}, then choose Done.`,
      object: { type: BOT_TYPE, id: name },
      // The person signs in first; the bot's other actions stay on its page.
      actions: ["bot:done"],
      ...(covers === undefined ? {} : { covers }),
    });
  }
  return items;
}

/** Whether the bot has the sign-in item: what `claudeSignInItems` asks, from the bot object. */
async function waitsForClaude(state: ObjectData, env: ActionEnv): Promise<boolean> {
  const harnesses = env.harnesses ?? [];
  if (state.removed === true || !harnesses.includes(PREFERRED_AGENT)) return false;
  if ((await env.signedIn?.(PREFERRED_AGENT)) !== false) return false;
  const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
  const uses = await usesClaude(text(state.harness), {
    harnesses,
    level: text(state.accessLevel) ?? "edits",
    model: text(state.model),
    effort: text(state.effort),
    capabilities: (name) => env.capabilities?.[name],
    models: (name) => env.models?.[name],
    efforts: (name) => env.efforts?.[name],
    signedIn: env.signedIn,
  });
  if (uses) return true;
  const own = env.object?.id;
  return own !== undefined && (await chatsWaitingForClaude(env.store)).has(own);
}

/** The person's "I have signed in": claude is asked again, past a kept answer. */
export const claudeSignedInAction: ActionTypeDefinition = {
  name: "done",
  on: BOT_TYPE,
  // A waiting run asks its own question; signing in is not an answer to it.
  offeredOnWaits: false,
  when: waitsForClaude,
  async why(object) {
    return `bot ${object.id} does not wait for a Claude Code sign-in`;
  },
  async settled(_object, _args, env) {
    return (await env.signedIn?.(PREFERRED_AGENT)) === true ? "Claude Code is signed in" : undefined;
  },
  async run(ctx) {
    const answer = await ctx.signedIn?.(PREFERRED_AGENT, { fresh: true });
    if (answer === true) return "Claude Code is signed in";
    const found = answer === false ? "is still not signed in" : "could not say whether it is signed in";
    return `Claude Code ${found}. ${SIGN_IN_STEP}, then choose Done.`;
  },
};
