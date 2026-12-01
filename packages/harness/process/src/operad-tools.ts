/**
 * Operad's own tools for a harness: the `operadTools` param of an `agent` step
 * names the home whose tools the agent may call. A harness that starts MCP
 * servers starts `operad`'s as a program (`serverCommand`); one that takes
 * tools in its own process opens them (`@operad-io/mcp`, `openMcpTools`). The
 * agent never runs the `operad` command.
 */

import { fileURLToPath } from "node:url";
import { isRecord, sharedOptionalPlugins, sharedPluginNeeds, sharedStandInPlugins } from "@operad-io/engine";
import { PROXY_VARIABLES } from "@operad-io/mcp";

/** The name the tools go by in a harness: the server's name, and the prefix claude gives its tools. */
export const OPERAD_SERVER = "operad";

/** The prefix of an MCP tool's name in claude. */
export const OPERAD_TOOL_PREFIX = `mcp__${OPERAD_SERVER}__`;

/** What the `operadTools` param holds. */
export interface OperadTools {
  /** The operad home the tools read and write. */
  readonly home: string;
  /** The object, as `<type>:<id>`, whose agent is given the tools. */
  readonly caller?: string | undefined;
}

/** The tools a step's params ask for, or undefined when they ask for none. */
export function operadToolsOf(value: unknown): OperadTools | undefined {
  if (!isRecord(value)) return undefined;
  const { home, caller } = value;
  if (typeof home !== "string" || home.length === 0) return undefined;
  return { home, ...(typeof caller === "string" && caller.length > 0 ? { caller } : {}) };
}

/**
 * The program that serves the tools on stdio, and its arguments. The offered
 * plugins, the stand-ins and what each plugin needs go as arguments: a harness may start a server with
 * its own environment only. `envVars` names the variables such a harness must
 * still pass on from its own environment: the proxy the `read` tool reads a web
 * page through (ADR 0025 D14).
 */
export function serverCommand(tools: OperadTools): {
  readonly command: string;
  readonly args: readonly string[];
  readonly envVars: readonly string[];
} {
  const script = fileURLToPath(import.meta.resolve("@operad-io/mcp/stdio"));
  const optional = sharedOptionalPlugins();
  const offered = optional === undefined ? [] : ["--optional", JSON.stringify(optional)];
  const standIns = sharedStandInPlugins();
  const standing = standIns === undefined ? [] : ["--stand-ins", JSON.stringify(standIns)];
  const needs = sharedPluginNeeds();
  const needed = needs === undefined ? [] : ["--needs", JSON.stringify(needs)];
  const caller = tools.caller === undefined ? [] : ["--caller", tools.caller];
  return {
    command: process.execPath,
    args: [script, ...offered, ...standing, ...needed, ...caller, "--home", tools.home],
    envVars: PROXY_VARIABLES,
  };
}

/** A server a bot's settings list, started as this command; its name is the one its tools go by. */
export interface MountedServer {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * The `mcpServers` param of an `agent` step: other MCP servers to start for
 * the agent, by name. The name of operad's own server is not available.
 */
export function mountedServersOf(value: unknown): Readonly<Record<string, MountedServer>> | undefined {
  if (!isRecord(value)) return undefined;
  const found: Record<string, MountedServer> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (name === OPERAD_SERVER || name.length === 0 || name.includes("__")) continue;
    if (!isRecord(entry) || typeof entry.command !== "string" || entry.command.length === 0) continue;
    const args = Array.isArray(entry.args) ? entry.args.filter((item): item is string => typeof item === "string") : [];
    found[name] = { command: entry.command, args };
  }
  return Object.keys(found).length === 0 ? undefined : found;
}
