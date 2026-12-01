/**
 * The login of a bot's agent (ADR 0030 D14). A bot whose agent can log in and
 * is not signed in gets one standing pending item; the `login` action starts a
 * short flow whose one step calls the harness's own login step and writes the
 * model the person chose into the bot's existing `model` setting.
 */

import { randomUUID } from "node:crypto";
import { CHAT_TYPE, chatData, readChat, unanswered } from "@operad-io/chat";
import {
  defineFlow,
  isRecord,
  messageOf,
  type ActionTypeDefinition,
  type CoveredWait,
  type JsonValue,
  type ObjectRef,
  type ObjectStore,
  type PluginStepResult,
  type StandingContext,
  type StandingItem,
  type StepContext,
} from "@operad-io/engine";
import { BOT_TYPE, BotError, newChatAgent, readBots, type BotSettings } from "./bot.ts";
import { noAgent } from "./no-agent.ts";
import { updateBotsFile, validateBots } from "./proposals.ts";

/** The step that runs the agent's login and writes the chosen model. */
export const LOGIN_STEP = "bot/login";

/** The event an action sends to start the login flow. */
export const LOGIN_EVENT = "login";

/** The source of that event; the bot plugin owns the login, not a client. */
export const LOGIN_SOURCE = "bot";

/** The flow that runs a bot's login. */
const LOGIN_FLOW = "bot:login";

/**
 * The harness whose login a bot uses: the agent it names when that agent
 * offers a login step, else the one loaded harness that offers one. Undefined
 * when the bot names none and none or several harnesses can log in.
 */
export function loginHarness(
  named: unknown,
  loaded: readonly string[],
  canLogin: ((harness: string) => boolean) | undefined,
): string | undefined {
  if (typeof named === "string" && named.length > 0) {
    if (!loaded.includes(named)) return undefined;
    return canLogin === undefined || canLogin(named) ? named : undefined;
  }
  const able = loaded.filter((name) => canLogin?.(name) ?? false);
  return able.length === 1 ? able[0] : undefined;
}

/**
 * The bot whose login runs `agent`'s own login: `first` when given, then
 * `default`, then the others by name. Undefined when no bot would log in to
 * that agent.
 */
export function loginBotFor(
  agent: string,
  bots: Readonly<Record<string, unknown>>,
  loaded: readonly string[],
  canLogin: ((harness: string) => boolean) | undefined,
  first?: string | undefined,
): string | undefined {
  const rank = (name: string): number => (name === first ? 0 : name === "default" ? 1 : 2);
  return Object.keys(bots)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .find((name) => {
      const entry = bots[name];
      return loginHarness(isRecord(entry) ? entry.harness : undefined, loaded, canLogin) === agent;
    });
}

/** True when a loaded plugin declares the login step of `harness`. */
function stepCanLogin(
  stepLoaded: ((use: string) => boolean) | undefined,
): ((harness: string) => boolean) | undefined {
  return stepLoaded === undefined ? undefined : (harness) => stepLoaded(`${harness}/login`);
}

/** The one line a failed login gives. */
function failed(message: string): PluginStepResult {
  return { result: "failed", data: { message } };
}

/**
 * Names the bot whose login signs `params.agent` in, from the bot settings:
 * `params.bot` first. `data.bot` is absent when operad cannot log that agent in.
 */
export function runLoginTarget(ctx: StepContext, params: unknown): PluginStepResult {
  const { agent, bot: own } = isRecord(params) ? params : {};
  if (typeof agent !== "string") return failed("the login target needs an agent");
  let bots: Readonly<Record<string, unknown>>;
  try {
    bots = readBots(ctx.home, ctx.settings);
  } catch (error) {
    return failed(messageOf(error));
  }
  const first = typeof own === "string" ? own : undefined;
  const bot = loginBotFor(agent, bots, ctx.harnesses, stepCanLogin(ctx.stepLoaded), first);
  return { result: "done", data: bot === undefined ? {} : { bot } };
}

/** Runs `<agent>/login`, then writes the model it returns into the bot's settings. */
export async function runLogin(ctx: StepContext, _params: unknown): Promise<PluginStepResult> {
  const object = ctx.object;
  if (object === undefined || object.type !== BOT_TYPE) {
    return failed("the login needs a bot");
  }
  const harness = loginHarness(object.data.harness, ctx.harnesses, stepCanLogin(ctx.stepLoaded));
  if (harness === undefined) {
    return failed(
      "no agent of this bot has a login here; set the bot's agent, or log in with the agent yourself",
    );
  }
  if (ctx.runStep === undefined) {
    return failed("this host cannot run a login");
  }
  let login: PluginStepResult;
  try {
    login = await ctx.runStep(`${harness}/login`, { bot: object.id }, {
      runId: ctx.runId,
      object: ctx.object,
      cwd: ctx.cwd,
      signal: ctx.signal,
      access: ctx.access,
      flow: ctx.flow,
      trigger: ctx.trigger,
    });
  } catch (error) {
    return failed(messageOf(error));
  }
  if (login.result !== "done") {
    const message = login.data?.message;
    return failed(
      typeof message === "string" && message.length > 0 ? message : `the ${harness} login did not finish`,
    );
  }
  const model = login.data?.model;
  if (typeof model !== "string" || model.length === 0) {
    return failed(`the ${harness} login returned no model`);
  }
  try {
    await updateBotsFile(ctx.home, (bots) => {
      const current = bots[object.id];
      const raw: Record<string, unknown> = isRecord(current) ? current : {};
      // A bot that names no agent now uses the one that logged in; otherwise
      // the model would belong to an agent its chats do not use.
      const named = typeof raw.harness === "string" && raw.harness.length > 0;
      const next = {
        ...bots,
        [object.id]: { ...raw, model, ...(named ? {} : { harness }) } as JsonValue,
      };
      validateBots(next);
      return next;
    });
  } catch (error) {
    return failed(messageOf(error));
  }
  return { result: "done", data: { agent: harness, model } };
}

/** The flow a person's login starts: the step, then the matching end. */
export const loginFlow = defineFlow({
  name: LOGIN_FLOW,
  entry: "login",
  steps: [
    {
      id: "login",
      kind: "plugin",
      params: { use: LOGIN_STEP, params: {} },
      replay: "unsafe",
      next: { done: "done", failed: "failed", interrupted: "failed" },
    },
    { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
    { id: "failed", kind: "end", params: { status: "failed" }, replay: "safe" },
  ],
});

/**
 * The action on a bot that starts the login flow. It sends one event; the
 * plugin's rule starts `bot:login` on the bot the event names.
 */
export const loginAction: ActionTypeDefinition = {
  name: "login",
  on: BOT_TYPE,
  // A bot with no model has nothing to do before logging in; after a login,
  // chatting is what a person most likely wants.
  rank: (state) => (state.model === null || state.model === undefined ? -1 : 0),
  // The login's own questions are the bot's waiting runs: a second login has no place under them.
  offeredOnWaits: false,
  when: (state, env) =>
    state.removed !== true &&
    loginHarness(
      state.harness,
      env.harnesses ?? [],
      env.stepLoaded === undefined ? undefined : (harness) => env.stepLoaded?.(`${harness}/login`) === true,
    ) !== undefined,
  async why(object, env) {
    if (object.data.removed === true) return `bot ${object.id} is no longer in the settings`;
    if ((env.harnesses ?? []).length === 0) {
      return `bot ${object.id}: ${noAgent(env.missingAgents, "no agent is loaded to log in with")}`;
    }
    return undefined;
  },
  async run(ctx) {
    if (ctx.emit === undefined) {
      throw new BotError("this host cannot start a login");
    }
    const active = await ctx.runLookup?.active(`${BOT_TYPE}:${ctx.object.id}`);
    if (active?.some((run) => run.flow === LOGIN_FLOW) === true) {
      return "a login is already waiting";
    }
    const harness =
      loginHarness(
        ctx.object.data.harness,
        ctx.harnesses,
        ctx.stepLoaded === undefined
          ? undefined
          : (name) => ctx.stepLoaded?.(`${name}/login`) === true,
      ) ?? (ctx.harnesses.length === 1 ? ctx.harnesses[0] : undefined);
    if (harness === undefined) {
      throw new BotError("this bot names no agent to log in with");
    }
    await ctx.emit({
      source: LOGIN_SOURCE,
      type: LOGIN_EVENT,
      key: randomUUID(),
      object: `${BOT_TYPE}:${ctx.object.id}`,
      summary: `login ${harness}`,
    });
    return "logging in";
  },
};

/**
 * The open bot chats with a message no reply answered, by the bot `botOf` names
 * for the chat's agent and the chat's own bot; a chat it names none for is left
 * out. They are read from the stored chats alone: no client or agent argument
 * names one.
 */
export async function chatsWaiting(
  store: ObjectStore,
  botOf: (agent: string, own: string) => string | undefined,
  /** Only the chats of these bots need their facts read; all when unset. */
  only?: ReadonlySet<string>,
): Promise<ReadonlyMap<string, readonly ObjectRef[]>> {
  const found = new Map<string, ObjectRef[]>();
  let cursor: string | undefined;
  do {
    const page = await store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      const chat = chatData(object.data);
      const parent = chat.parent ?? "";
      if (chat.closed || chat.run === true || !parent.startsWith(`${BOT_TYPE}:`)) continue;
      const bot = botOf(chat.harness, parent.slice(BOT_TYPE.length + 1));
      if (bot === undefined || (only !== undefined && !only.has(bot))) continue;
      const read = readChat(store, object.id);
      if (unanswered(read.messages, read.facts).length === 0) continue;
      found.set(bot, [...(found.get(bot) ?? []), { type: CHAT_TYPE, id: object.id }]);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

/** The waiting chats by the bot whose login signs their agent in (ADR 0027 D7). */
function chatsWaitingForLogin(
  ctx: StandingContext,
  bots: Readonly<Record<string, unknown>>,
  only?: ReadonlySet<string>,
): Promise<ReadonlyMap<string, readonly ObjectRef[]>> {
  const loaded = ctx.harnesses ?? ctx.loaded;
  const canLogin = stepCanLogin(ctx.stepLoaded);
  return chatsWaiting(ctx.store, (agent, own) => loginBotFor(agent, bots, loaded, canLogin, own), only);
}

/**
 * The bots whose agent can log in and is not signed in; for a bot that names no
 * agent, the agent its new chats would use, or the agent a chat of it waits for.
 * An item covers the chats whose message waits for that login.
 */
export async function loginItems(ctx: StandingContext): Promise<readonly StandingItem[]> {
  const loaded = ctx.harnesses ?? ctx.loaded;
  const canLogin = stepCanLogin(ctx.stepLoaded);
  const items: StandingItem[] = [];
  const bots = readBots(ctx.home, ctx.settings);
  const signedOut: { readonly name: string; readonly settings: BotSettings; readonly harness: string }[] = [];
  for (const [name, settings] of Object.entries(bots)) {
    const harness = loginHarness(settings.harness, loaded, canLogin);
    if (harness === undefined) continue;
    const active = await ctx.runLookup?.active(`${BOT_TYPE}:${name}`);
    if (active?.some((run) => run.flow === LOGIN_FLOW) === true) continue;
    if ((await ctx.signedIn?.(harness)) !== false) continue;
    signedOut.push({ name, settings, harness });
  }
  // Only the chats of the bots whose agent is signed out are read.
  const waiting =
    signedOut.length === 0
      ? undefined
      : await chatsWaitingForLogin(ctx, bots, new Set(signedOut.map((entry) => entry.name)));
  for (const { name, settings, harness } of signedOut) {
    const covers = waiting?.get(name);
    // A bot that names no agent and has no chat waiting asks for a login only
    // when its new chats would use that agent.
    if (
      covers === undefined &&
      (settings.harness ?? "") === "" &&
      (await newChatAgent({
        harnesses: loaded,
        level: settings.accessLevel ?? "edits",
        model: settings.model,
        effort: settings.effort,
        capabilities: ctx.harnessCapabilities,
        models: ctx.harnessModels,
        efforts: ctx.harnessEfforts,
        signedIn: ctx.signedIn,
      })) !== harness
    ) {
      continue;
    }
    items.push({
      id: `login:${name}`,
      prompt: `bot "${name}" is not logged in to a model`,
      object: { type: BOT_TYPE, id: name },
      // The person logs in first; the bot's other actions stay on its page.
      actions: ["bot:login"],
      ...(covers === undefined ? {} : { covers }),
    });
  }
  return items;
}

/**
 * A login's questions cover the chats that wait for that bot's login, as the
 * login item did before the run started.
 */
export async function loginWaitCovers(ctx: StandingContext, wait: CoveredWait): Promise<readonly ObjectRef[]> {
  if (wait.flow !== LOGIN_FLOW || wait.object.type !== BOT_TYPE) return [];
  const waiting = await chatsWaitingForLogin(ctx, readBots(ctx.home, ctx.settings), new Set([wait.object.id]));
  return waiting.get(wait.object.id) ?? [];
}
