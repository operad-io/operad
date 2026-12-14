/**
 * The flags and the environment one Grok run is started with.
 *
 * Grok runs its read-only tools and read-only shell commands without asking the
 * ACP client, so the profile's deny rules reach it as Grok's own `--deny`
 * rules: `Read`/`Edit`/`Grep` for a denied path (Grok applies them to the file
 * tools and to shell commands that touch those paths) and `Bash` for a denied
 * command that Grok would run without asking. Everything that asks is answered
 * by the run's access profile in `index.ts`.
 *
 * The three things a run must not do are turned off here: `--no-memory`, so it
 * writes none of Grok's own memory notes; `--no-subagents`, so it starts no
 * child agent whose calls would not reach the profile; and `DISABLE_TELEMETRY`
 * in its environment, which is the only switch Grok has for telemetry.
 * `--permission-mode default` is passed so a person's own
 * `[ui] permission_mode` cannot turn always-approve on for the run, and
 * `--no-leader` keeps the run in its own agent, where those rules apply.
 */

import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { match, type AccessProfile } from "@operad-io/access-match";

/** The most directories a read-path walk visits below one denied directory. */
export const MAX_WALK_DIRS = 20_000;

/** One profile path as the absolute path Grok's rules read. */
function absolutePath(path: string, cwd: string): string | undefined {
  if (path.length === 0) return undefined;
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return resolve(cwd, path);
}

function within(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}${sep}`);
}

/** A path written as Grok's rule text reads it: a paren would end the rule early. */
function rulePath(path: string): string | undefined {
  return path.includes("(") || path.includes(")") ? undefined : path;
}

/** The entries beside a read path, at each level below the denied directory. */
async function siblingsOnTheWay(
  denied: string,
  readable: readonly string[],
  signal: AbortSignal | undefined,
  maxDirs: number,
): Promise<string[] | undefined> {
  const below = readable.filter(
    (entry) =>
      entry !== denied &&
      within(entry, denied) &&
      // A read path inside another one is readable through it already.
      !readable.some((other) => other !== entry && within(entry, other)),
  );
  if (below.length === 0) return undefined;
  if (below.some((target) => target.includes("*"))) return undefined;
  const keep = new Map<string, Set<string>>();
  for (const target of below) {
    const parts = target.slice(denied.length + 1).split(sep).filter((part) => part.length > 0);
    let at = denied;
    for (const part of parts) {
      const names = keep.get(at) ?? new Set<string>();
      names.add(part);
      keep.set(at, names);
      at = join(at, part);
    }
  }
  const deniedEntries = new Set<string>();
  let visited = 0;
  for (const [at, names] of keep) {
    if (visited >= maxDirs || signal?.aborted === true) return undefined;
    visited += 1;
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch (error) {
      // A directory that is not there holds nothing to deny; any other failure
      // means what cannot be listed cannot be judged, so the whole deny stays.
      if (pathIsMissing(error)) continue;
      return undefined;
    }
    for (const entry of entries) {
      if (!names.has(entry.name)) deniedEntries.add(join(at, entry.name));
    }
  }
  return [...deniedEntries].sort();
}

/** Whether a failed file call is one saying the path is not there. */
function pathIsMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

/**
 * The read and grep denies of one denied path. A read path below it lifts the
 * read deny for its own subtree and nothing else: the entries beside it are
 * denied one at a time as they exist when the run starts, and anything below a
 * denied entry is denied whole.
 */
async function readDeniesFor(
  denied: string,
  readable: readonly string[],
  signal: AbortSignal | undefined,
  maxDirs: number,
): Promise<string[]> {
  const path = rulePath(denied);
  if (path === undefined) return [];
  if (readable.includes(denied)) return [];
  const whole = [`Read(${path})`, `Read(${path}/**)`, `Grep(${path})`, `Grep(${path}/**)`];
  const siblings = await siblingsOnTheWay(denied, readable, signal, maxDirs);
  if (siblings === undefined) return whole;
  const rules: string[] = [];
  for (const sibling of siblings) {
    const kept = rulePath(sibling);
    if (kept === undefined) return whole;
    rules.push(`Read(${kept})`, `Read(${kept}/**)`, `Grep(${kept})`, `Grep(${kept}/**)`);
  }
  return rules;
}

/** The parts of a path that name a command git can be made to run. */
const GIT_DENIED_PARTS = [".git/config", ".git/hooks"] as const;

/** Whether a deny entry is one of the git parts, written from the working directory. */
function gitDeniedPart(written: string): boolean {
  return GIT_DENIED_PARTS.some((part) => written === part || written === `./${part}`);
}

/**
 * The deny rules one profile puts on a run. Grok reads the person's own `allow`
 * rules before it asks, and its docs put `deny` above every `allow` whatever the
 * source, so every deny the profile has becomes a rule of its own (ADR 0022
 * D17):
 *
 * - a denied path denies a write and a read of it and its subtree, the read
 *   lifted only where a `readPath` names it, and a git part at any depth;
 * - every denied command is a `Bash` deny, not only one Grok would run without
 *   asking, so a person's allow rule cannot run it;
 * - a level that forbids writes in the working directory denies them there;
 * - a given MCP server whose tools an `allowMcp` list does not name is denied
 *   below `full`, where the profile would ask.
 *
 * A rule that cannot be written as Grok's rule text is left out, so a deny that
 * holds a paren, a brace, a `$`, a backtick or a `|` is not enforced by a rule;
 * `REFERENCE.md` names that limit.
 */
export async function grokDenyRules(
  profile: AccessProfile,
  cwd: string = process.cwd(),
  options: {
    readonly signal?: AbortSignal | undefined;
    readonly maxDirs?: number | undefined;
    /** The MCP servers the session is given, other than operad's own. */
    readonly mcpServers?: readonly string[] | undefined;
  } = {},
): Promise<string[]> {
  const maxDirs = options.maxDirs ?? MAX_WALK_DIRS;
  const readable = (profile.readPaths ?? [])
    .map((path) => absolutePath(path, cwd))
    .filter((path): path is string => path !== undefined);
  const rules = new Set<string>();
  for (const written of profile.denyPaths ?? []) {
    const path = absolutePath(written, cwd);
    if (path === undefined) continue;
    const kept = rulePath(path);
    if (kept !== undefined) {
      rules.add(`Edit(${kept})`);
      rules.add(`Edit(${kept}/**)`);
    }
    for (const rule of await readDeniesFor(path, readable, options.signal, maxDirs)) rules.add(rule);
    if (gitDeniedPart(written) && kept !== undefined) {
      // Grok folds a rule from the working directory; the any-depth one covers
      // every repository below it, node_modules included.
      for (const tool of ["Read", "Edit", "Grep"] as const) {
        rules.add(`${tool}(**/.git/config)`);
        rules.add(`${tool}(**/.git/config/**)`);
        rules.add(`${tool}(**/.git/hooks)`);
        rules.add(`${tool}(**/.git/hooks/**)`);
      }
    }
  }
  for (const written of profile.denyCommands ?? []) {
    for (const pattern of bashDenyPatterns(written)) rules.add(`Bash(${pattern})`);
  }
  // A read-only working directory is a directory whose writes are refused, and
  // a person's own allow rule cannot lift a deny rule (ADR 0025 D8).
  if (profile.readOnly === true || profile.level === "plan") {
    const kept = rulePath(resolve(cwd));
    if (kept !== undefined) {
      rules.add(`Edit(${kept})`);
      rules.add(`Edit(${kept}/**)`);
    }
  }
  // Below `full`, a command Grok runs without asking is refused by a rule when
  // the profile would ask about it: Grok never asks, so there is no request to
  // answer, and `mkdir`, `touch` and `git branch` write although Grok lists
  // them as read-only.
  if (profile.level !== "full") {
    for (const [probe, patterns] of UNPROMPTED_WRITES) {
      const verdict = match(profile, { tool: "bash", input: { command: probe }, cwd });
      if (verdict.allow !== true) for (const pattern of patterns) rules.add(`Bash(${pattern})`);
    }
  }
  // Below `full` an MCP tool the profile does not list asks; a rule cannot ask,
  // so a server whose tools the list does not name at all is refused instead.
  if (profile.level !== "full") {
    for (const server of options.mcpServers ?? []) {
      if (server === "operad") continue;
      const listed = (profile.allowMcp ?? []).some((entry) => entry === server || entry.startsWith(`${server}.`));
      if (listed) continue;
      const kept = rulePath(server);
      if (kept === undefined || /[()\[\]{}]/.test(kept)) continue;
      rules.add(`MCPTool(${kept}__*)`);
    }
  }
  return [...rules];
}

/**
 * The commands Grok runs without asking although they write, with a command
 * that probes the profile's verdict and the rule that refuses it. Grok lists
 * `mkdir`, `touch` and `git branch` among its read-only commands.
 */
/**
 * The `git branch` rules that refuse the forms that write, wherever the flag
 * sits among the others (`git branch -r -d origin/old`, `-q -D topic`,
 * `--quiet --delete t`) while a listing (`git branch`, `-a`, `--show-current`,
 * `--merged`) stays allowed. The delete letters are found as substrings, which
 * also catches a combined `-rD`; the rename, copy and force flags need a
 * boundary so a long flag holding the same letter (`--merged`) is left alone,
 * and a combined `-rM` or `-rc` therefore has no rule. `git branch <name>`
 * (a new branch) is not one of these.
 */
const GIT_BRANCH_WRITES: readonly string[] = [
  "git *branch*-d*",
  "git *branch*-D*",
  "git *branch *-*D*",
  ...["m", "M", "c", "C", "f"].flatMap((flag) => [`git *branch*-${flag} *`, `git *branch*-${flag}`]),
  ...["delete", "move", "copy", "force"].map((flag) => `git *branch*--${flag}*`),
];

const UNPROMPTED_WRITES: readonly (readonly [string, readonly string[]])[] = [
  ["mkdir out", ["mkdir *"]],
  ["touch notes.txt", ["touch *"]],
  ["git branch -D topic", GIT_BRANCH_WRITES],
];

/**
 * The programs whose name is the start of another common one, where Grok's
 * character prefix would refuse a command the profile allows: `su` of `sum` and
 * `supabase`, `dd` of `ddrescue`. Their bare form gets no rule.
 */
const PREFIX_RISKY = new Set(["su", "dd"]);

/**
 * The `Bash` patterns of one command rule, in Grok's spelling. Grok's rules are a
 * character-for-character prefix when they hold no `*` and a whole-command glob
 * when they do, and a prefix has no word boundary (`Bash(su)` matches
 * `supabase`). A program is therefore matched through a glob with a space after
 * it, and a rule's other words as globs that may sit anywhere after the program,
 * which is how the shared matcher reads them. A rule the text cannot express is
 * left out: one with a `|` (a pipeline), a paren, a brace, `$` or a backtick, and
 * one whose word must equal a whole path (`/`, `~`), which a glob cannot say.
 */
export function bashDenyPatterns(written: string): string[] {
  if (written.length === 0 || /[()\[\]{}|$`\n]/.test(written)) return [];
  const segments = written.split("|");
  if (segments.length !== 1) return [];
  const words = (segments[0] ?? "")
    .split(/\s+/)
    .filter((word) => word.length > 0 && word !== "…" && word !== "...");
  const program = words[0];
  if (program === undefined || /[*?[]/.test(program)) return [];
  const conditions = words.slice(1).map((word) => word.replace(/…/g, "*"));
  // A word that must be a whole path (`/`, `~`) cannot be a glob part.
  if (conditions.some((word) => word === "/" || word === "~" || word === "~/")) return [];
  if (conditions.length === 0) {
    // The bare command needs a rule of its own: `Bash(<program> *)` needs a
    // space after the program. A bare form is a character prefix in Grok, so a
    // two-letter program that starts other common ones (`su`, `dd`) gets none.
    return PREFIX_RISKY.has(program) ? [`${program} *`] : [`${program} *`, program];
  }
  const glob = `${program} ${conditions.map((word) => `*${word}`).join("")}*`.replace(/\*\*+/g, "*");
  return [glob];
}

/** The flags before `agent`: the run's mode and its own three switches, then its deny rules. */
export function grokGlobalArgs(deny: readonly string[]): string[] {
  const args = ["--permission-mode", "default", "--no-memory", "--no-subagents"];
  for (const rule of deny) args.push("--deny", rule);
  return args;
}

/** The run's environment: telemetry off, which Grok has no flag for. */
export function grokRunEnv(): Record<string, string> {
  return { DISABLE_TELEMETRY: "1" };
}
