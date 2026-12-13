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
import { type AccessProfile } from "@operad-io/access-match";
/** The most directories a read-path walk visits below one denied directory. */
export declare const MAX_WALK_DIRS = 20000;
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
export declare function grokDenyRules(profile: AccessProfile, cwd?: string, options?: {
    readonly signal?: AbortSignal | undefined;
    readonly maxDirs?: number | undefined;
    /** The MCP servers the session is given, other than operad's own. */
    readonly mcpServers?: readonly string[] | undefined;
}): Promise<string[]>;
/** The flags before `agent`: the run's mode and its own three switches, then its deny rules. */
export declare function grokGlobalArgs(deny: readonly string[]): string[];
/** The run's environment: telemetry off, which Grok has no flag for. */
export declare function grokRunEnv(): Record<string, string>;
