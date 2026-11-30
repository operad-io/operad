/**
 * The folders agents are usually installed in (ADR 0012 D8). A process keeps
 * the `PATH` it started with, often a short one for an app or a login item, and
 * an installer may add a folder to the shell's profile only. So every `operad`
 * process looks in these folders too, after its own `PATH`.
 */

import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** Replaces the folders, as a `PATH` text; set but empty it names none. */
export const AGENT_DIRS_ENV = "OPERAD_AGENT_DIRS";

type Env = Record<string, string | undefined>;

export function agentFolders(env: Env = process.env): readonly string[] {
  const given = env[AGENT_DIRS_ENV];
  if (given !== undefined) return given.split(delimiter).filter((folder) => folder !== "");
  const home = env.HOME ?? homedir();
  return [join(home, ".local", "bin"), join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin"];
}

/**
 * Appends the folders `PATH` lacks, so this process and the ones it starts find
 * a program there; a program already on `PATH` is still the one found. A folder
 * that is not there yet is kept: a later install into it is found.
 */
export function addAgentFolders(env: Env = process.env): void {
  const path = env.PATH ?? "";
  const named = path.split(delimiter);
  const added = agentFolders(env).filter((folder) => !named.includes(folder));
  if (added.length > 0) env.PATH = [...(path === "" ? [] : [path]), ...added].join(delimiter);
}
