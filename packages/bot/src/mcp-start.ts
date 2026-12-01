/**
 * The one start of a proposed MCP server that reads its tool list. It happens
 * only after a person approved the proposal to start it (ADR 0031 D2).
 */

import { mkdirSync } from "node:fs";
import { match } from "@operad-io/access-match";
import { FileSecretStore, messageOf } from "@operad-io/engine";
import { BotError, readBots, resolveBot, type McpServerSettings, type ResolvedBot } from "./bot.ts";
import { baseEnvironment, probeServer } from "./mcp-client.ts";
import { commandLine, packageOfCommand, secretName, toolDigest } from "./mcp.ts";

/** How long reading the tool list of a server may take, in milliseconds. */
export const PROBE_TIMEOUT_MS = 60_000;

/**
 * The bot a server command is for, once the command passes what is checked
 * without running it: the version pin and the bot's access profile.
 */
export function checkServerCommand(
  home: string,
  bot: string,
  command: string,
  args: readonly string[],
): { readonly resolved: ResolvedBot; readonly pinned: ReturnType<typeof packageOfCommand> } {
  const written = readBots(home)[bot];
  if (written === undefined) throw new BotError(`there is no bot "${bot}"`);
  const pinned = packageOfCommand(command, args);
  const resolved = resolveBot(home, bot, written);
  // The bot's access profile applies to starting the server, as it does to any command of the bot.
  const verdict = match(resolved.access, {
    tool: "bash",
    input: { command: commandLine(command, args) },
    cwd: resolved.cwd,
  });
  // Approving a server answers no question of the profile, so a command the
  // profile asks about is not run here either.
  if (!verdict.allow) {
    throw new BotError(
      verdict.ask === true
        ? `the access profile of bot ${bot} asks before running this command, so it cannot be a server of the bot: ${verdict.reason}`
        : `the access profile of bot ${bot} refuses this command: ${verdict.reason}`,
    );
  }
  return { resolved, pinned };
}

/**
 * Starts the server once, in the bot's working directory with a bare
 * environment and its own secrets, and returns the entry with its tool list.
 */
export async function readServerTools(
  home: string,
  bot: string,
  name: string,
  entry: McpServerSettings,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<McpServerSettings> {
  const args = entry.args ?? [];
  const { resolved } = checkServerCommand(home, bot, entry.command, args);
  const variables = entry.secrets ?? [];
  const env = baseEnvironment();
  const secrets = new FileSecretStore({ home, plugin: "bot" });
  for (const variable of variables) {
    const stored = await secrets.get(secretName(name, variable));
    if (stored !== undefined) env[variable] = stored.reveal();
  }
  mkdirSync(resolved.cwd, { recursive: true });
  let tools;
  try {
    tools = await probeServer({ command: entry.command, args, cwd: resolved.cwd, env, timeoutMs });
  } catch (error) {
    throw new BotError(
      `could not read the tools of "${name}" by starting it: ${messageOf(error)}${
        variables.length === 0 ? "" : `. It may need its secrets first: ${variables.map((v) => secretName(name, v)).join(", ")} (operad secret set bot <name>)`
      }`,
    );
  }
  return { ...entry, tools: [...tools], digest: toolDigest(tools) };
}
