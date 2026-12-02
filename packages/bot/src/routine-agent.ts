/**
 * Whether the agent and model of a routine can run, asked when they are set
 * (ADR 0030 D10), so a routine that could not start is refused with the reason
 * and not found out at its next run.
 */

import { levelRefusal, startingEffort, startingModel } from "@operad-io/chat";
import {
  messageOf,
  modelIds,
  type HarnessCapabilities,
  type HarnessEfforts,
  type HarnessModels,
} from "@operad-io/engine";
import { agentRefusal, BotError, newChatAgent, readBots } from "./bot.ts";

/** What the host says about its agents; an action and a command are both told it (ADR 0013 D5). */
export interface AgentHost {
  readonly home: string;
  /** The loaded agents that are on this machine. */
  readonly harnesses: readonly string[];
  readonly missingAgents?: Readonly<Record<string, string>> | undefined;
  readonly capabilities: Readonly<Record<string, HarnessCapabilities>>;
  /** An agent's models, waiting for a first read when no list is kept yet. */
  readonly models: (harness: string) => HarnessModels | undefined | Promise<HarnessModels | undefined>;
  readonly efforts: (harness: string) => HarnessEfforts | undefined;
  readonly signedIn?: ((harness: string) => boolean | undefined | Promise<boolean | undefined>) | undefined;
}

/** The agent, model and effort a routine would have. */
export interface RoutineAgent {
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}

/**
 * Refuses an agent that is not on this machine or cannot run a routine, and a
 * model the routine's agent does not list. Returns what to tell the person when
 * the model could not be checked, else nothing. Without a host nothing is asked.
 */
export async function checkRoutineAgent(
  host: AgentHost | undefined,
  bot: string,
  routine: RoutineAgent,
): Promise<string | undefined> {
  if (host === undefined) return undefined;
  const capabilities = (name: string): HarnessCapabilities | undefined => host.capabilities[name];
  if (routine.agent !== undefined) {
    if (!host.harnesses.includes(routine.agent)) {
      throw new BotError(agentRefusal(routine.agent, host.harnesses, host.missingAgents));
    }
    // A run starts at the level `full` (ADR 0030 D10), whatever the bot's level is.
    const refusal = levelRefusal(routine.agent, "full", host.capabilities);
    if (refusal !== undefined) throw new BotError(refusal);
  }
  const { model, effort } = routine;
  if (model === undefined && effort === undefined) return undefined;
  const settings = readBots(host.home)[bot];
  // A list that fails to be read counts as none.
  const read = new Map<string, HarnessModels | undefined>();
  const listOf = async (name: string): Promise<HarnessModels | undefined> => {
    if (!read.has(name)) {
      try {
        read.set(name, await host.models(name));
      } catch {
        read.set(name, undefined);
      }
    }
    return read.get(name);
  };
  // Choosing an agent compares the lists, so all of them are read first.
  if (routine.agent === undefined && settings?.harness === undefined && model !== undefined) {
    await Promise.all(host.harnesses.map(listOf));
  }
  const wantedEffort =
    effort ??
    (routine.agent === undefined && settings?.harness === undefined ? settings?.effort : undefined);
  // The same choice a run makes (ADR 0030 D20).
  const agent =
    routine.agent ??
    settings?.harness ??
    (await newChatAgent({
      harnesses: host.harnesses,
      level: "full",
      model,
      effort: wantedEffort,
      capabilities,
      models: (name) => read.get(name),
      efforts: host.efforts,
      signedIn: host.signedIn,
    }));
  if (agent === undefined) {
    return model === undefined ? undefined : `the model "${model}" was not checked: no agent is on this machine to ask`;
  }
  if (wantedEffort !== undefined) {
    try {
      startingEffort(agent, host.efforts(agent), wantedEffort);
    } catch (error) {
      throw new BotError(messageOf(error));
    }
  }
  if (model === undefined) return undefined;
  const models = host.harnesses.includes(agent) ? await listOf(agent) : undefined;
  if (modelIds(models).length === 0) {
    return `the model "${model}" was not checked: the models of agent "${agent}" cannot be read now`;
  }
  try {
    startingModel(agent, models, model);
  } catch (error) {
    throw new BotError(messageOf(error));
  }
  return undefined;
}

/** What an action (`models`) or a command (`harnessModels`) is told about the agents. */
interface ToldAboutAgents {
  readonly home: string;
  readonly harnesses?: readonly string[] | undefined;
  readonly missingAgents?: Readonly<Record<string, string>> | undefined;
  readonly capabilities?: Readonly<Record<string, HarnessCapabilities>> | undefined;
  readonly models?: Readonly<Record<string, HarnessModels>> | undefined;
  readonly efforts?: Readonly<Record<string, HarnessEfforts>> | undefined;
  readonly harnessCapabilities?: ((harness: string) => HarnessCapabilities | undefined) | undefined;
  readonly harnessModels?: ((harness: string) => HarnessModels | undefined) | undefined;
  readonly harnessEfforts?: ((harness: string) => HarnessEfforts | undefined) | undefined;
  readonly harnessModelsReady?: ((harness: string) => Promise<HarnessModels | undefined>) | undefined;
  readonly signedIn?: AgentHost["signedIn"];
}

/** The host of one action or command; undefined when it does not say which agents are loaded. */
export function agentHostOf(ctx: ToldAboutAgents): AgentHost | undefined {
  const { harnesses } = ctx;
  if (harnesses === undefined) return undefined;
  const capabilities: Record<string, HarnessCapabilities> = { ...ctx.capabilities };
  for (const name of harnesses) {
    const found = ctx.harnessCapabilities?.(name);
    if (found !== undefined) capabilities[name] = found;
  }
  return {
    home: ctx.home,
    harnesses,
    missingAgents: ctx.missingAgents,
    capabilities,
    models: (name) =>
      ctx.harnessModelsReady !== undefined ? ctx.harnessModelsReady(name) : (ctx.models?.[name] ?? ctx.harnessModels?.(name)),
    efforts: (name) => ctx.efforts?.[name] ?? ctx.harnessEfforts?.(name),
    signedIn: ctx.signedIn,
  };
}

/** An answer with the note a check returned, when it returned one. */
export function withNote(answer: string, note: string | undefined): string {
  return note === undefined ? answer : `${answer}; ${note}`;
}
