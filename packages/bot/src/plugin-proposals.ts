/**
 * A proposal to change a plugin's entry in `config.json` (ADR 0030 D22): turn
 * the plugin on or off, or set one of its settings. The engine checks the
 * change before it is proposed and again when a person approves it; this file
 * says what a bot may not propose and what the person reads.
 */

import {
  isRecord,
  messageOf,
  type CommandContext,
  type ConfigChanges,
  type JsonValue,
} from "@operad-io/engine";
import { BotError, readBots } from "./bot.ts";

/** One plugin turned on or off. `also` names the plugins turned on with it. */
export interface PluginSwitchChange {
  readonly change: "switch";
  readonly plugin: string;
  readonly before: boolean;
  readonly after: boolean;
  readonly also: readonly string[];
}

/** One setting of a plugin; an absent `before` or `after` is a setting not written. */
export interface PluginSettingChange {
  readonly change: "setting";
  readonly plugin: string;
  readonly key: string;
  readonly before?: JsonValue | undefined;
  readonly after?: JsonValue | undefined;
  /** The schema's default, which applies while the setting is not written. */
  readonly default?: JsonValue | undefined;
}

export type PluginChangeProposal = PluginSwitchChange | PluginSettingChange;

const USAGE =
  "usage: operad bot plugin <bot> <plugin> on|off, or operad bot plugin <bot> <plugin> set <setting> < value.json";

/** The line a bot chat starts with, so its agent proposes these changes and edits no file. */
export const PLUGIN_INSTRUCTION =
  "To turn a plugin on or off, call the operad `command` tool with plugin `bot`, verb `plugin` and the arguments my bot, the plugin and `on` or `off`. To change one setting of a plugin, use the arguments my bot, the plugin, `set` and the setting's name, with the new value as JSON on input (`null` removes the setting, so its default applies). Nothing changes until I approve it.";

/** Plugins a chat cannot do without: with one off, no bot could propose turning it on again. */
const KEEPS_CHATS: readonly string[] = ["bot", "chat"];

function changesOf(changes: ConfigChanges | undefined): ConfigChanges {
  if (changes === undefined) throw new BotError("plugins and their settings cannot be changed from here");
  return changes;
}

/** Runs a check or an apply, giving its reason as the bot's own error. */
async function refused<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new BotError(`bot plugin: ${messageOf(error)}`);
  }
}

/** `bot plugin`: checks the change and hands it to `propose`; nothing is changed. */
export async function runPluginProposal(
  ctx: CommandContext,
  argv: readonly string[],
  propose: (bot: string, change: PluginChangeProposal) => Promise<string>,
): Promise<string> {
  const [bot, plugin, verb, key] = argv;
  if (bot === undefined || plugin === undefined) throw new BotError(USAGE);
  if (readBots(ctx.home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  if ((verb === "on" || verb === "off") && argv.length === 3) {
    const after = verb === "on";
    if (!after && KEEPS_CHATS.includes(plugin)) {
      throw new BotError(
        `bot plugin: turning off "${plugin}" would end the bot's chats and the way to turn it on again, so only the person does that`,
      );
    }
    const preview = await refused(() => changesOf(ctx.changes).previewSwitch(plugin, after));
    return propose(bot, { change: "switch", plugin, before: preview.enabled, after, also: preview.also });
  }
  if (verb !== "set" || key === undefined || argv.length !== 4) throw new BotError(USAGE);
  if (plugin === "bot") {
    throw new BotError(
      "bot plugin: the bot plugin's settings hold each bot's access, so they are not changed here; propose a change to a bot's own settings with `bot setting`",
    );
  }
  const text = (ctx.input ?? "").trim();
  let value: JsonValue;
  try {
    value = JSON.parse(text) as JsonValue;
  } catch {
    throw new BotError('bot plugin: give the new value as JSON on input, such as "text", 2, ["a"] or null');
  }
  const preview = await refused(() => changesOf(ctx.changes).previewSetting(plugin, key, value));
  return propose(bot, { change: "setting", plugin, key, ...preview });
}

function state(on: boolean): string {
  return on ? "on" : "off";
}

function written(value: JsonValue | undefined): string {
  return value === undefined ? "not set" : JSON.stringify(value);
}

/** A switch of a plugin that is on installs what it misses again. */
function switchText(change: PluginSwitchChange): string {
  return `${state(change.before)} → ${state(change.after)}${change.before && change.after ? " again" : ""}`;
}

/** The longest value a title shows; the item's text and the review show it whole. */
const TITLE_VALUE = 40;

function short(text: string): string {
  return text.length <= TITLE_VALUE ? text : `${text.slice(0, TITLE_VALUE - 1)}…`;
}

/** What a list and a chat's `Pending:` line call the proposal. */
export function pluginChangeTitle(change: PluginChangeProposal): string {
  return change.change === "switch"
    ? `Plugin ${change.plugin}: ${switchText(change)}`
    : `Setting ${change.plugin}.${change.key}: ${short(written(change.before))} → ${short(written(change.after))}`;
}

/** The pending item's text, which says the whole change where no review is shown. */
export function pluginChangePrompt(bot: string, change: PluginChangeProposal): string {
  const what =
    change.change === "switch"
      ? `Plugin ${change.plugin}: ${switchText(change)}${change.also.length === 0 ? "" : ` (also turns on ${change.also.join(", ")})`}`
      : `Setting ${change.plugin}.${change.key}: ${written(change.before)} → ${written(change.after)}`;
  return `${what}, proposed by bot ${bot}, is waiting for your review`;
}

/** What a person reads before the change is made. */
export function pluginChangeReview(bot: string, change: PluginChangeProposal): string {
  const heading = change.change === "switch" ? `## Plugin ${change.plugin}` : `## Setting ${change.plugin}.${change.key}`;
  const out = [
    heading,
    "",
    `Proposed by bot ${bot}. Approve writes it to \`config.json\` and operad loads the change; reject changes nothing.`,
    "",
    `- Plugin: ${change.plugin}`,
  ];
  if (change.change === "switch") {
    out.push(`- Before: ${state(change.before)}`, `- After: ${state(change.after)}`);
    if (change.also.length > 0) out.push(`- Also turned on, because it needs them: ${change.also.join(", ")}`);
    if (change.before && change.after) out.push("", "It is on already: this installs what it misses again.");
    return out.join("\n");
  }
  const shown = (value: JsonValue | undefined): string =>
    value === undefined
      ? `not set${change.default === undefined ? "" : ` (default \`${JSON.stringify(change.default)}\`)`}`
      : `\`${JSON.stringify(value)}\``;
  out.push(`- Setting: ${change.key}`, `- Before: ${shown(change.before)}`, `- After: ${shown(change.after)}`);
  return out.join("\n");
}

/** Reads a stored change; undefined when it is not one. */
export function pluginChangeOf(value: unknown): PluginChangeProposal | undefined {
  if (!isRecord(value) || typeof value.plugin !== "string") return undefined;
  if (value.change === "switch") {
    if (typeof value.before !== "boolean" || typeof value.after !== "boolean" || !Array.isArray(value.also)) {
      return undefined;
    }
    return {
      change: "switch",
      plugin: value.plugin,
      before: value.before,
      after: value.after,
      also: value.also.filter((item): item is string => typeof item === "string"),
    };
  }
  if (value.change !== "setting" || typeof value.key !== "string") return undefined;
  return {
    change: "setting",
    plugin: value.plugin,
    key: value.key,
    ...(value.before === undefined ? {} : { before: value.before as JsonValue }),
    ...(value.after === undefined ? {} : { after: value.after as JsonValue }),
    ...(value.default === undefined ? {} : { default: value.default as JsonValue }),
  };
}
