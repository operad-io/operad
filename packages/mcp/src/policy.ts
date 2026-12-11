/** Which actions a lead may run through MCP, and which stay with the owner. */

import {
  DEFAULT_MCP,
  splitActionName,
  type ActionInfo,
  type McpConfig,
  type OperadConfig,
  type PendingItem,
  type PluginRegistry,
  type ViewAction,
  type ViewObject,
} from "@operad-io/engine";

/** A key of a home's MCP allow lists. */
export type ActionConfigKey = "mcp.actions" | "mcp.confirmActions";

/** One configured allow-list entry no loaded plugin defines. */
export interface ActionConfigWarning {
  readonly key: ActionConfigKey;
  readonly entry: string;
  /** The line that names the key, the entry and, for a plugin that did not load, the plugin. */
  readonly message: string;
}

/** What an opened home tells about its allow lists; a test may supply it alone. */
export interface ActionConfigHome {
  readonly config: Pick<OperadConfig, "mcp" | "plugins">;
  readonly registry: Pick<
    PluginRegistry,
    "actions" | "commandNames" | "names" | "refusals" | "skipped"
  >;
  /** What did not load at start. */
  readonly problems?: readonly string[] | undefined;
}

/** The configured allow lists, prepared for lookups. */
export interface McpPolicy {
  readonly actions: ReadonlySet<string>;
  readonly confirmActions: ReadonlySet<string>;
  readonly answers: ReadonlySet<string>;
}

/** Reads a config's `mcp` section, or the defaults when it has none. */
export function mcpPolicy(config: McpConfig | undefined): McpPolicy {
  const value = config ?? DEFAULT_MCP;
  return {
    actions: new Set(value.actions),
    confirmActions: new Set(value.confirmActions),
    answers: new Set(value.answers),
  };
}

/** Whether the lead may run this action with the configured allow lists. */
export function actionMayRun(
  policy: McpPolicy,
  action: Pick<ActionInfo, "name" | "confirm">,
): boolean {
  return (
    policy.actions.has(action.name) &&
    (action.confirm !== true || policy.confirmActions.has(action.name))
  );
}

/** The one refusal message for an action the owner keeps. */
export function ownerRefusal(name: string): string {
  return `action "${name}" is not allowed through MCP; the owner runs it`;
}

/**
 * Whether an item is an open question a worker asked. A chat agent's question
 * belongs to the chat, a bot login's belongs to the bot, and a plan review is a
 * question about a plan, not a question the worker chose to ask.
 */
export function isWorkerOpenQuestion(
  item: Pick<PendingItem, "object" | "questions">,
): boolean {
  const questions = item.questions;
  if (questions === undefined || questions.length === 0) return false;
  if (item.object === undefined) return false;
  const type = item.object.slice(0, item.object.indexOf(":"));
  if (type === "chat" || type === "bot") return false;
  // A plan review is the form whose question carries the plan as its body.
  return !questions.some((question) => question.body !== undefined);
}

/**
 * Whether the lead may answer a worker's open question. A grant is `*`, the
 * item's flow, its object key `<type>:<id>`, or its object type.
 */
export function questionMayRun(
  policy: McpPolicy,
  item: Pick<PendingItem, "flow" | "object">,
): boolean {
  if (policy.answers.has("*") || policy.answers.has(item.flow)) return true;
  if (item.object === undefined) return false;
  if (policy.answers.has(item.object)) return true;
  const colon = item.object.indexOf(":");
  return colon > 0 && policy.answers.has(item.object.slice(0, colon));
}

/** The refusal for an open question the owner keeps. */
export function questionRefusal(
  item: Pick<PendingItem, "waitId" | "flow" | "object">,
): string {
  const grants =
    item.object === undefined
      ? `"${item.flow}" or "*"`
      : `"${item.flow}", its object key "${item.object}", or "*"`;
  return `question "${item.waitId ?? ""}" in flow "${item.flow}" is not allowed through MCP; the owner answers it, or lists ${grants} in mcp.answers`;
}

/**
 * The refusal for a command the owner keeps: the call by its plugin, verb and
 * first argument, and the name that would allow it. No other argument is
 * repeated, since one may be long or secret.
 */
export function commandRefusal(argv: readonly string[], name: string, input?: string): string {
  const line = `command "${argv.slice(0, 3).join(" ")}" is not allowed through MCP; the owner runs it, or lists "${name}" in mcp.actions`;
  return input === undefined || input.length === 0 ? line : `${line}\n\nwith input:\n${input}`;
}

/** The refusal for a question that stands for no action: only the person answers it. */
export const PERSON_ANSWERS =
  "this question waits for the person, and these tools cannot answer it; the owner answers it";

/** Finds an action by `<plugin>:<action>` or a unique plain action name. */
export function actionInfoNamed(
  actions: readonly ActionInfo[],
  name: string,
): ActionInfo | undefined {
  const split = splitActionName(name);
  if (split !== undefined) {
    return actions.find(
      (info) => info.plugin === split.plugin && info.action === split.action,
    );
  }
  const matches = actions.filter((info) => info.action === name);
  return matches.length === 1 ? matches[0] : undefined;
}

/** A shown object with the lead's actions separated from the owner's. */
export interface McpViewObject extends ViewObject {
  /** The names of the available actions the lead may not run. */
  readonly ownerActions: readonly string[];
}

/** Splits the available actions into the lead's and the owner's. */
export function splitActions(
  object: ViewObject,
  policy: McpPolicy,
): McpViewObject {
  const actions: ViewAction[] = [];
  const ownerActions: string[] = [];
  for (const action of object.actions) {
    if (actionMayRun(policy, action)) actions.push(action);
    else ownerActions.push(action.name);
  }
  return { ...object, actions, ownerActions };
}

/** True when an entry names an action a loaded plugin declares. */
function namesAction(entry: string, actions: readonly ActionInfo[]): boolean {
  return actionInfoNamed(actions, entry) !== undefined;
}

/**
 * True when an entry names a command grant: `<plugin>:<verb>`, optionally
 * followed by the subcommand the grant is for (ADR 0013 D9).
 */
function namesCommand(entry: string, commands: ReadonlySet<string>): boolean {
  const split = splitActionName(entry);
  if (split === undefined) return false;
  const [verb] = split.action.trim().split(/\s+/);
  return verb !== undefined && verb.length > 0 && commands.has(`${split.plugin} ${verb}`);
}

/** The enabled plugins the home configured but did not load, including those it skipped. */
function didNotLoad(home: ActionConfigHome): ReadonlySet<string> {
  const loaded = new Set(home.registry.names());
  const skipped = new Set(home.registry.skipped().map((item) => item.plugin));
  const failed = new Set(home.registry.refusals().map((item) => item.plugin));
  for (const plugin of skipped) failed.add(plugin);
  for (const entry of home.config.plugins) {
    if (!entry.enabled) continue;
    const name = entry.name ?? entry.module;
    if (!loaded.has(name) && !skipped.has(name)) failed.add(name);
  }
  for (const line of home.problems ?? []) {
    const named = /^plugin "([^"]+)":/.exec(line);
    if (named?.[1] !== undefined) failed.add(named[1]);
  }
  return failed;
}

/**
 * The warnings for the entries of `mcp.actions` and `mcp.confirmActions` that
 * no loaded plugin defines. An entry of a plugin that did not load names that
 * plugin instead of being called unknown, since its actions could not be read.
 */
export function actionConfigWarnings(
  home: ActionConfigHome,
): readonly ActionConfigWarning[] {
  const actions = home.registry.actions();
  const commands = new Set(home.registry.commandNames());
  const failed = didNotLoad(home);
  const warnings: ActionConfigWarning[] = [];
  for (const [key, field] of [
    ["mcp.actions", "actions"],
    ["mcp.confirmActions", "confirmActions"],
  ] as const) {
    const seen = new Set<string>();
    for (const entry of home.config.mcp[field]) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      if (namesAction(entry, actions) || namesCommand(entry, commands)) continue;
      const split = splitActionName(entry);
      const plugin = split?.plugin;
      warnings.push({
        key,
        entry,
        message:
          plugin !== undefined && failed.has(plugin)
            ? `${key}: "${entry}" belongs to plugin "${plugin}", which did not load`
            : `${key}: "${entry}" is not defined by a loaded plugin`,
      });
    }
  }
  return warnings;
}

/** Keeps only the pending actions the lead may run. */
export function splitPendingActions(
  pending: readonly PendingItem[],
  actions: readonly ActionInfo[],
  policy: McpPolicy,
): readonly PendingItem[] {
  const byName = new Map(actions.map((info) => [info.name, info]));
  return pending.map((item) => ({
    ...item,
    actions: item.actions.filter((action) => {
      const info = byName.get(`${action.plugin}:${action.action}`);
      return info !== undefined && actionMayRun(policy, info);
    }),
  }));
}
