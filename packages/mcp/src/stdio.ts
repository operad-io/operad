/**
 * The MCP server as a program a harness starts:
 * `bun stdio.ts [--home <dir>] [--caller <type:id>] [--optional <json>] [--stand-ins <json>] [--needs <json>]`.
 * It is `operad mcp` without the `operad` command, for a harness that is given
 * the tools as a server to start (the home is `OPERAD_HOME` when no `--home`).
 */

import { defaultOperadHome, parseOptionalPlugins, parsePluginNeeds } from "@operad-io/engine";
import { runMcpServer } from "./server.ts";

/** The home `--home` names, or the configured default. */
export function homeFromArgs(args: readonly string[]): string {
  const at = args.indexOf("--home");
  if (at < 0) return defaultOperadHome();
  return args[at + 1] ?? defaultOperadHome();
}

/** The object `--caller` names, whose agent the server serves; undefined without it. */
export function callerFromArgs(args: readonly string[]): string | undefined {
  const at = args.indexOf("--caller");
  return at < 0 ? undefined : args[at + 1];
}

/** The offered plugins `--optional <json>` lists; undefined without it. */
export function optionalFromArgs(args: readonly string[]): Readonly<Record<string, string>> | undefined {
  const at = args.indexOf("--optional");
  return at < 0 ? undefined : parseOptionalPlugins(args[at + 1]);
}

/** The stand-ins `--stand-ins <json>` lists; undefined without it. */
export function standInsFromArgs(args: readonly string[]): Readonly<Record<string, string>> | undefined {
  const at = args.indexOf("--stand-ins");
  return at < 0 ? undefined : parseOptionalPlugins(args[at + 1]);
}

/** What each plugin needs, from `--needs <json>`; undefined without it. */
export function needsFromArgs(args: readonly string[]): Readonly<Record<string, readonly string[]>> | undefined {
  const at = args.indexOf("--needs");
  return at < 0 ? undefined : parsePluginNeeds(args[at + 1]);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  await runMcpServer({
    home: homeFromArgs(args),
    cwd: process.cwd(),
    caller: callerFromArgs(args),
    optional: optionalFromArgs(args),
    standIns: standInsFromArgs(args),
    needs: needsFromArgs(args),
  });
}
