/**
 * The access profile matcher. `README.md` holds the tables the tests follow.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix } from "node:path";
import { writeJsonAtomic } from "@operad-io/engine/platform";
export { isReadOnlyCommand } from "./readonly.ts";
export { COMMAND_SUMMARY_CHARS, SUMMARY_CHARS, COMMAND_NOT_SHOWN, REFUSED_IN_LOG, summarizeCall, firstErrorLine, messageSummary, secretValuesOf, type SummaryOptions } from "./summary.ts";
export { OUTWARD_ALLOW_TARGET, OUTWARD_REJECT_ONCE, OUTWARD_SEND_ONCE, declaredOutward, guardDeclaredOutward, guardOutward, outwardAllowed, outwardCommandWrites, outwardQuestion, personStarted, type OutwardGuardContext, type OutwardQuestionOptions } from "./outward.ts";
export { ACCESS_GRANTS_FILE, accessGrantsPath, appendTargetGrant, flowDefinitionDigest, readTargetGrants, revokeTargetGrants, targetGrantFor, type FlowDefinitionIdentity, type TargetGrant, type TargetGrantFile, type TargetGrantRead } from "./target-grants.ts";
import type { OutwardWrite } from "@operad-io/engine";
export type { OutwardWrite } from "@operad-io/engine";
import { outwardAllowed, outwardCommandWrites } from "./outward.ts";
import { isReadOnlyCommand } from "./readonly.ts";
import { findDenied, inlineFormOf, parseRule, scan, unreadableContentsOf, type Part, type Rule } from "./command.ts";

/**
 * The rules of the built-in default profile. A chat and a generated step start
 * from these; a bot, a repository or a flow may add to them, never remove them
 * (ADR 0025).
 */
const DEFAULT_DENY_PATHS = [
  "~/.ssh",
  "~/.gnupg",
  "~/.aws",
  "~/.config/gh",
  "~/.radian",
  "~/Library/Keychains",
  "~/Library/Application Support/Google/Chrome",
  "~/Library/Application Support/Firefox",
  "~/Library/Safari",
  ".git/config",
  ".git/hooks",
] as const;

const DEFAULT_DENY_COMMANDS = [
  "sudo",
  "su",
  "rm -rf /",
  "rm -rf ~",
  "mkfs",
  "dd",
  "diskutil",
  "shutdown",
  "reboot",
  "launchctl",
  "crontab -r",
  "git push --force*",
  "git push --delete",
  "curl … | sh",
  "wget … | sh",
  "pkill",
  "killall",
] as const;

const DEFAULT_ASK_COMMANDS = [
  "git push",
  "brew install",
  "npm install -g",
  "pip install",
  "osascript",
  "open",
  // operad's own commands that remove something (ADR 0025 D15).
  "operad *remove",
  "operad delete",
  "operad cancel",
  "operad *:cancel",
  "operad plugin disable",
] as const;

const DEFAULT_ASK_PATHS = ["~/.zshrc", "~/.*profile"] as const;

/** Shell commands that write outside operad; a git push target is its remote and branch. */
const DEFAULT_OUTWARD_COMMANDS = [
  "git push",
  "gh pr create",
  "gh pr comment",
  "gh issue create",
  "gh issue comment",
  "gh release create",
  "curl",
  "wget",
  "mail",
  "mailx",
  "sendmail",
] as const;

/** Targets a background run may write to without asking; `owner` is the owner's own channels. */
const DEFAULT_OUTWARD_ALLOW = ["owner"] as const;

/** The access levels a chat may set, in the order a menu shows them. */
export const ACCESS_LEVELS = ["plan", "ask", "edits", "full"] as const;

export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** Whether a value names one of the access levels. */
export function isAccessLevel(value: unknown): value is AccessLevel {
  return typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value);
}

/**
 * A chat's profile with its level composed into it. The profile is first
 * tightened with the built-in default, so every level, `full` included, keeps
 * its deny rules. Below `full` it also keeps the default's ask rules; at `full`
 * the profile's asks and outward questions do not apply.
 */
export function withAccessLevel<T extends AccessProfile>(
  profile: T,
  level: AccessLevel,
): T & { readonly level: AccessLevel } {
  return {
    ...withDefaultAccess(profile),
    level,
    ...(level === "plan" ? { readOnly: true } : {}),
  } as T & { readonly level: AccessLevel };
}

/** What a chat keeps in its live-level file: the profile without a level, the level now in force, and the folder the reply runs in. */
export interface LiveAccessFile {
  readonly access: Readonly<Record<string, unknown>>;
  readonly level: AccessLevel;
  /** The folder the reply is running in now, when the writer knew it. */
  readonly cwd?: string | undefined;
}

function liveAccessFileOf(value: unknown): LiveAccessFile | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const access: unknown = Reflect.get(value, "access");
  const level: unknown = Reflect.get(value, "level");
  const cwd: unknown = Reflect.get(value, "cwd");
  if (typeof access !== "object" || access === null || Array.isArray(access)) return undefined;
  if (!isAccessLevel(level)) return undefined;
  return {
    access: access as Readonly<Record<string, unknown>>,
    level,
    ...(typeof cwd === "string" && cwd.length > 0 ? { cwd } : {}),
  };
}

/** The live-level file at `path`, or undefined when it is absent or unreadable. */
export function readLiveAccess(path: string): LiveAccessFile | undefined {
  try {
    return liveAccessFileOf(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

/** Whether this profile has a live level a harness reads again for each call. */
export function hasLiveAccess(profile: unknown): boolean {
  return (
    typeof profile === "object" &&
    profile !== null &&
    !Array.isArray(profile) &&
    typeof Reflect.get(profile, "levelFile") === "string" &&
    String(Reflect.get(profile, "levelFile")).length > 0
  );
}

/**
 * The profile with the level its chat has now. The level file holds the base
 * profile, so a level change can add or remove the level's own asks; the run's
 * one-time grants, its always-allowed entries and its background flag come
 * from the profile the harness was started with and stay.
 */
export function liveAccess<T extends AccessProfile>(profile: T): T & AccessProfile {
  const path = profile.levelFile;
  if (path === undefined) return profile;
  const file = readLiveAccess(path);
  if (file === undefined) return profile;
  // The chat's own directory is denied in the base profile. A file that no
  // longer holds that deny was not written by `chat:access`, so its level is
  // not taken and the profile the harness started with stays in force.
  const requiredDeny = dirname(path);
  const denied: unknown = file.access["denyPaths"];
  if (!Array.isArray(denied) || !denied.some((entry) => entry === requiredDeny || entry === path)) {
    return profile;
  }
  return {
    ...withAccessLevel(file.access, file.level),
    levelFile: path,
    ...(profile.background === true ? { background: true } : {}),
    ...(profile.grants === undefined ? {} : { grants: profile.grants }),
    ...(profile.alwaysAllow === undefined ? {} : { alwaysAllow: profile.alwaysAllow }),
  } as T & AccessProfile;
}

/** Writes the base profile and the level now in force, and the folder when given, replacing the file whole. */
export async function writeLiveAccess(
  path: string,
  access: Readonly<Record<string, unknown>>,
  level: AccessLevel,
  cwd?: string | undefined,
): Promise<void> {
  await writeJsonAtomic(
    path,
    { access, level, ...(cwd === undefined ? {} : { cwd }) },
    { space: 2, newline: false, mode: 0o600 },
  );
}

/** Changes only the level of a live-level file, keeping the base profile and folder it already holds. */
export async function updateLiveAccessLevel(
  path: string,
  level: AccessLevel,
  fallback: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const existing = readLiveAccess(path);
  await writeLiveAccess(path, existing?.access ?? fallback, level, existing?.cwd);
}

/** A one-time permission for the exact call a person was asked about. */
export interface AccessGrant {
  readonly waitId: string;
  readonly kind: "command" | "path";
  readonly value: string;
  /** The tool the person approved; a path grant covers that tool only. */
  readonly tool?: string;
}

/**
 * A call a person allowed always, from the access profile's user layer. A
 * command entry is the exact command text and its working directory; a path
 * entry is the tool, the path and the working directory
 * (ADR 0025 D3 and D7).
 */
export interface AlwaysAllowEntry {
  readonly kind: "command" | "path";
  readonly value: string;
  readonly cwd: string;
  /** The tool a path entry names; absent for a command entry. */
  readonly tool?: string;
}

export interface AccessProfile {
  /**
   * A chat's access level. Below `full` it adds asks to the profile; at `full`
   * only a deny, `readOnly` and a write under `readPaths` remain. See the level
   * rules in `REFERENCE.md`.
   */
  readonly level?: AccessLevel | undefined;
  /**
   * A file a chat keeps its live level in, internal to operad. A harness reads
   * it again for each call, so a level change reaches the calls after it even
   * while the reply keeps its worker. It is not a user setting.
   */
  readonly levelFile?: string | undefined;
  readonly denyPaths?: readonly string[] | undefined;
  readonly denyCommands?: readonly string[] | undefined;
  /** Command rules in the shape of `denyCommands`; a match asks a person instead of refusing. */
  readonly askCommands?: readonly string[] | undefined;
  /**
   * Paths a write asks about (`~/.zshrc`, `~/.*profile`): `*` matches within one
   * path segment, and a path under a match counts. Judged for the `write` and
   * `edit` tools, and for a `bash` redirect (`>`, `>>`) to such a path.
   */
  readonly askPaths?: readonly string[] | undefined;
  /**
   * False when the profile starts from the built-in default's deny rules only:
   * its `askCommands` and `askPaths` are not added. The profile's own asks
   * still hold. A flow profile still only adds; there is no way to drop a
   * default deny. Every step a dev task runs uses this so its scripted edits
   * run without a question (ADR 0025 D9).
   */
  readonly defaultAsks?: boolean | undefined;
  /**
   * The working directory is read-only: a write there (the `write` and `edit`
   * tools, a `bash` redirect) asks, as if the directory were in `askPaths`; a
   * `bash` command asks unless `isReadOnlyCommand` says it only reads.
   * Deny wins over it.
   */
  readonly readOnly?: boolean | undefined;
  /**
   * Directories the agent may read although `denyPaths` covers them (an
   * ancestor of one is denied): a read tool (`read`, `grep`, `find`, `ls`) or a
   * `bash` command that only reads may touch a path under one. Writes there ask,
   * and every other denied path stays denied.
   */
  readonly readPaths?: readonly string[] | undefined;
  /**
   * The MCP tools that run without asking, as `<server>.<tool>` or `<server>.*`.
   * Having the field at all (even empty) puts MCP tools under the profile: a tool
   * not listed counts as a write and asks (the MCP-tool rule in
   * `docs/backlog/operad-sandbox.md`, not in an ADR yet).
   */
  readonly allowMcp?: readonly string[] | undefined;
  /**
   * Targets a background run may write to without asking: a channel and
   * conversation (`telegram:123`), an address, a repository and branch
   * (`origin/main`), or a service. `owner` stands for the owner's own channels.
   */
  readonly outwardAllow?: readonly string[] | undefined;
  /** Shell commands that write outside operad; a git push names its remote and branch. */
  readonly outwardCommands?: readonly string[] | undefined;
  /**
   * Set by a harness on a run no person's message started. Below `full` it
   * makes an outward shell command or MCP tool ask even when no other rule
   * does, and it makes the matcher ignore `alwaysAllow` (ADR 0025 D3 and D10).
   * At `full` it adds no outward question.
   */
  readonly background?: boolean | undefined;
  /** Permissions not yet used; the caller uses one up before it lets a call through. */
  readonly grants?: readonly AccessGrant[] | undefined;
  /**
   * Calls a person answered `allow_always` for: they run without asking, and
   * only after every deny passed. The harness leaves them out in a background
   * run (`docs/backlog/operad-sandbox.md` for the background run; ADR 0025 D7
   * for the user layer).
   */
  readonly alwaysAllow?: readonly AlwaysAllowEntry[] | undefined;
}

/** The built-in default access profile every chat and generated step starts from. */
export function defaultAccess(): AccessProfile {
  return {
    denyPaths: [...DEFAULT_DENY_PATHS],
    denyCommands: [...DEFAULT_DENY_COMMANDS],
    askCommands: [...DEFAULT_ASK_COMMANDS],
    askPaths: [...DEFAULT_ASK_PATHS],
    outwardCommands: [...DEFAULT_OUTWARD_COMMANDS],
    outwardAllow: [...DEFAULT_OUTWARD_ALLOW],
  };
}

/**
 * The built-in default's deny rules only. Every agent a dev task runs starts
 * from these and not from the default's asks, so its scripted edits run
 * without a question (ADR 0025 D9).
 */
export function defaultDenies(): AccessProfile {
  return {
    denyPaths: [...DEFAULT_DENY_PATHS],
    denyCommands: [...DEFAULT_DENY_COMMANDS],
  };
}

function combined(
  base: readonly string[] | undefined,
  extra: readonly string[] | undefined,
): string[] | undefined {
  if (base === undefined && extra === undefined) return undefined;
  const list = [...(base ?? [])];
  for (const entry of extra ?? []) if (!list.includes(entry)) list.push(entry);
  return list;
}

/**
 * The built-in default with `profile`'s rules added. It keeps every deny and
 * ask of the default; a profile with `defaultAsks: false` starts from the
 * default's denies only, and its own ask rules still hold. A field the default
 * does not set is kept as given.
 */
export function withDefaultAccess<T extends AccessProfile>(profile?: T | undefined): T & AccessProfile {
  const base = profile?.defaultAsks === false ? defaultDenies() : defaultAccess();
  const denyPaths = combined(base.denyPaths, profile?.denyPaths);
  const denyCommands = combined(base.denyCommands, profile?.denyCommands);
  const askCommands = combined(base.askCommands, profile?.askCommands);
  const askPaths = combined(base.askPaths, profile?.askPaths);
  const readPaths = combined(base.readPaths, profile?.readPaths);
  const outwardCommands = combined(base.outwardCommands, profile?.outwardCommands);
  const outwardAllow = combined(base.outwardAllow, profile?.outwardAllow);
  const readOnly = base.readOnly === true || profile?.readOnly === true;
  return {
    ...(profile ?? {}),
    denyPaths,
    denyCommands,
    askCommands,
    askPaths,
    ...(readPaths === undefined ? {} : { readPaths }),
    ...(outwardCommands === undefined ? {} : { outwardCommands }),
    ...(outwardAllow === undefined ? {} : { outwardAllow }),
    ...(profile?.background === true ? { background: true } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    ...(base.allowMcp === undefined
      ? profile?.allowMcp === undefined
        ? {}
        : { allowMcp: profile.allowMcp }
      : { allowMcp: profile?.allowMcp ?? base.allowMcp }),
  } as T & AccessProfile;
}

export interface ToolCall {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly cwd: string;
}

/**
 * What the profile says about one call. The precedence is fixed: a deny wins
 * over an ask, and an ask wins over an allow. So a call that matches
 * `denyCommands` or `denyPaths` anywhere is refused whatever `askCommands` or
 * `askPaths` say; a call that matches only those asks; every other call is
 * allowed. A caller that does not know `ask` reads it as a refusal
 * (`allow: false`), never as a pass.
 */
export type Verdict =
  | { readonly allow: true; readonly ask?: undefined }
  | {
      readonly allow: false;
      readonly ask?: undefined;
      readonly reason: string;
      /** The profile rule that refused, as the profile wrote it; never part of the call. */
      readonly rule?: string;
    }
  | {
      readonly allow: false;
      readonly ask: true;
      readonly reason: string;
      /** The `askCommands` or `askPaths` rule that matched, or `inline code` when the command hides what it runs. */
      readonly rule: string;
      /**
       * What a person is asked about: the whole command of a `bash` call, or the
       * path as the call wrote it with the `tool` that writes it.
       */
      readonly kind: "command" | "path";
      readonly value: string;
      readonly tool?: string;
      /** The outward write this question is about, when the run is a background run. */
      readonly outward?: OutwardWrite | undefined;
    };

export interface MatchOptions {
  /** What `~` means; defaults to the user's home directory. */
  readonly home?: string | undefined;
  /**
   * Whether the file system ignores case; defaults to macOS and Windows. A
   * deny or a `readPaths` entry is then compared the way the disk reads it.
   */
  readonly caseInsensitive?: boolean | undefined;
}

export type ProfileRead =
  | { readonly ok: true; readonly profile: AccessProfile }
  | { readonly ok: false; readonly message: string };

/** Reads the fields the matcher uses from an untrusted object. */
export function readProfile(value: unknown): ProfileRead {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, message: "the access profile must be an object" };
  }
  const found: { level?: AccessLevel; levelFile?: string; defaultAsks?: boolean; denyPaths?: string[]; denyCommands?: string[]; askCommands?: string[]; askPaths?: string[]; readPaths?: string[]; allowMcp?: string[]; outwardAllow?: string[]; outwardCommands?: string[]; readOnly?: boolean; background?: boolean; grants?: AccessGrant[]; alwaysAllow?: AlwaysAllowEntry[] } = {};
  const levelFile: unknown = Reflect.get(value, "levelFile");
  if (levelFile !== undefined) {
    if (typeof levelFile !== "string" || levelFile.length === 0) {
      return { ok: false, message: "levelFile must be a non-empty string" };
    }
    found.levelFile = levelFile;
  }
  const level: unknown = Reflect.get(value, "level");
  if (level !== undefined) {
    if (!isAccessLevel(level)) {
      return { ok: false, message: `level must be one of ${ACCESS_LEVELS.join(", ")}` };
    }
    found.level = level;
  }
  const defaultAsks: unknown = Reflect.get(value, "defaultAsks");
  if (defaultAsks !== undefined) {
    if (typeof defaultAsks !== "boolean") return { ok: false, message: "defaultAsks must be true or false" };
    found.defaultAsks = defaultAsks;
  }
  const readOnly: unknown = Reflect.get(value, "readOnly");
  if (readOnly !== undefined) {
    if (typeof readOnly !== "boolean") return { ok: false, message: "readOnly must be true or false" };
    found.readOnly = readOnly;
  }
  const background: unknown = Reflect.get(value, "background");
  if (background !== undefined) {
    if (typeof background !== "boolean") return { ok: false, message: "background must be true or false" };
    found.background = background;
  }
  for (const field of ["denyPaths", "denyCommands", "askCommands", "askPaths", "readPaths", "allowMcp", "outwardAllow", "outwardCommands"] as const) {
    const entry: unknown = Reflect.get(value, field);
    if (entry === undefined) continue;
    if (!Array.isArray(entry) || !entry.every((item): item is string => typeof item === "string")) {
      return { ok: false, message: `${field} must be an array of strings` };
    }
    found[field] = entry;
  }
  const alwaysAllow: unknown = Reflect.get(value, "alwaysAllow");
  if (alwaysAllow !== undefined) {
    if (!Array.isArray(alwaysAllow)) return { ok: false, message: "alwaysAllow must be an array" };
    const read: AlwaysAllowEntry[] = [];
    for (const entry of alwaysAllow) {
      if (typeof entry !== "object" || entry === null) {
        return { ok: false, message: "each alwaysAllow entry must be an object" };
      }
      const kind: unknown = Reflect.get(entry, "kind");
      const text: unknown = Reflect.get(entry, "value");
      const cwd: unknown = Reflect.get(entry, "cwd");
      const tool: unknown = Reflect.get(entry, "tool");
      if ((kind !== "command" && kind !== "path") || typeof text !== "string" || text.length === 0) {
        return { ok: false, message: "each alwaysAllow entry needs a kind (command or path) and a value" };
      }
      if (typeof cwd !== "string" || cwd.length === 0) {
        return { ok: false, message: "each alwaysAllow entry needs the working directory it was allowed in" };
      }
      if (kind === "path" && (typeof tool !== "string" || tool.length === 0)) {
        return { ok: false, message: "an alwaysAllow path entry needs the tool it was allowed for" };
      }
      read.push({
        kind,
        value: text,
        cwd,
        ...(kind === "path" ? { tool: tool as string } : {}),
      });
    }
    found.alwaysAllow = read;
  }
  const grants: unknown = Reflect.get(value, "grants");
  if (grants !== undefined) {
    if (!Array.isArray(grants)) return { ok: false, message: "grants must be an array" };
    const read: AccessGrant[] = [];
    for (const grant of grants) {
      if (typeof grant !== "object" || grant === null) {
        return { ok: false, message: "each grant must be an object" };
      }
      const waitId: unknown = Reflect.get(grant, "waitId");
      const kind: unknown = Reflect.get(grant, "kind");
      const text: unknown = Reflect.get(grant, "value");
      if (
        typeof waitId !== "string" ||
        (kind !== "command" && kind !== "path") ||
        typeof text !== "string"
      ) {
        return { ok: false, message: "each grant needs a waitId, a kind (command or path) and a value" };
      }
      const tool: unknown = Reflect.get(grant, "tool");
      if (tool !== undefined && typeof tool !== "string") {
        return { ok: false, message: "a grant's tool must be a string" };
      }
      read.push({ waitId, kind, value: text, ...(tool === undefined ? {} : { tool }) });
    }
    found.grants = read;
  }
  return { ok: true, profile: found };
}

const ALLOW: Verdict = { allow: true };

function normalise(path: string, cwd: string, home: string): string {
  let expanded = path;
  if (path === "~") expanded = home;
  else if (path.startsWith("~/")) expanded = `${home}${path.slice(1)}`;
  return posix.resolve(cwd, expanded);
}

function foldCase(path: string, insensitive: boolean): string {
  return insensitive ? path.toLowerCase() : path;
}

/** Whether the disk a path names is expected to ignore case. */
function diskIgnoresCase(): boolean {
  return process.platform === "darwin" || process.platform === "win32";
}

function isUnder(path: string, entry: string, insensitive = false): boolean {
  const compared = foldCase(path, insensitive);
  const under = foldCase(entry, insensitive);
  return compared === under || compared.startsWith(under === "/" ? "/" : `${under}/`);
}

/** Whether a person allowed this exact call always; never a deny, and never another cwd. */
function alwaysAllowed(profile: AccessProfile, call: ToolCall): boolean {
  for (const entry of profile.alwaysAllow ?? []) {
    if (entry.cwd !== call.cwd) continue;
    if (entry.kind === "command") {
      if (call.tool === "bash" && call.input["command"] === entry.value) return true;
      if (call.tool === MCP_TOOL) {
        const server: unknown = call.input["server"];
        const tool: unknown = call.input["tool"];
        if (typeof server === "string" && typeof tool === "string" && mcpCallValue(server, tool) === entry.value) {
          return true;
        }
      }
      continue;
    }
    if (call.tool !== entry.tool) continue;
    const path: unknown = call.input["path"] ?? call.input["file_path"];
    if (typeof path === "string" && path === entry.value) return true;
  }
  return false;
}

interface Denied {
  readonly entries: ReadonlyArray<{ readonly written: string; readonly path: string }>;
  readonly cwd: string;
  readonly home: string;
  /** Normalised directories this call may read through a deny (`readPaths`). */
  readonly readable: readonly string[];
  /** Whether the disk ignores case, so a differently cased path is the same path. */
  readonly caseInsensitive: boolean;
}

function checkPath(denied: Denied, path: string, cwd: string = denied.cwd, written: string = path): Verdict {
  const normal = normalise(path, cwd, denied.home);
  if (denied.readable.some((entry) => isUnder(normal, entry, denied.caseInsensitive))) return ALLOW;
  for (const entry of denied.entries) {
    if (isUnder(normal, entry.path, denied.caseInsensitive)) {
      return { allow: false, reason: `path "${written}" is under denyPaths entry "${entry.written}"`, rule: entry.written };
    }
  }
  return ALLOW;
}

/** The levels at which every write under a git directory is refused. */
const GIT_WRITE_LEVELS: ReadonlySet<AccessLevel> = new Set(["plan", "ask", "edits"]);

/** The parts of a git directory that can name a command to run; the default denies them. */
const GIT_DENIED_PARTS = ["config", "hooks"] as const;

/** The segments of `normal` below `cwd`, in lower case; none when it is not below. */
function segmentsBelow(normal: string, cwd: string): readonly string[] {
  // A file system that ignores case reads `.GIT` as `.git`.
  const relative = posix.relative(posix.resolve(cwd).toLowerCase(), normal.toLowerCase());
  return relative === "" || relative === ".." || relative.startsWith("../") ? [] : relative.split("/");
}

/** Every segment of an absolute path, in lower case, wherever it is. */
function pathSegments(normal: string): readonly string[] {
  return normal
    .toLowerCase()
    .split("/")
    .filter((segment) => segment.length > 0);
}

/**
 * The refusal of a path in a git directory. A `.git/config` or `.git/hooks`
 * entry of `denyPaths` covers every such directory below the working directory,
 * not only the one at the top, at every level, reads included. Below `full`
 * every write to a `.git` directory or file is refused, in every directory the
 * call may write and not only below the working directory.
 */
function nestedGit(profile: AccessProfile, normal: string, cwd: string, writes: boolean, written: string): Verdict {
  const below = segmentsBelow(normal, cwd);
  for (const [at, segment] of below.entries()) {
    if (segment !== ".git") continue;
    const part = GIT_DENIED_PARTS.find((name) => name === below.at(at + 1));
    const entry = part === undefined ? undefined : `.git/${part}`;
    if (entry !== undefined && (profile.denyPaths ?? []).includes(entry)) {
      return { allow: false, reason: `path "${written}" is under denyPaths entry "${entry}", which counts at any depth`, rule: entry };
    }
  }
  if (
    writes &&
    profile.level !== undefined &&
    GIT_WRITE_LEVELS.has(profile.level) &&
    pathSegments(normal).includes(".git")
  ) {
    return { allow: false, reason: `path "${written}" is in a git directory, which is not written below the access level "full"`, rule: ".git" };
  }
  return ALLOW;
}

/** Options whose value names a path the command excludes, not one it writes. */
const EXCLUSION_OPTIONS = /^--?(?:exclude|exclude-dir|exclude-from|glob)(?:=|$)/;

/** Whether this word is an exclusion's own value, such as `.git` in `--exclude .git`. */
function exclusionWord(words: readonly { readonly word: string }[], at: number): boolean {
  const word = words[at]?.word ?? "";
  if (EXCLUSION_OPTIONS.test(word)) return true;
  return EXCLUSION_OPTIONS.test(words[at - 1]?.word ?? "");
}

const PATH_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const REDIRECT = /^(?:\d*|&)(?:>>|>|<)&?/;

function pathLike(word: string): boolean {
  return word.includes("/") || word.startsWith("~") || word.startsWith(".");
}

/** The readings of one word that may be a path: itself, minus a redirect, after `=`. */
function readings(word: string, home: string): string[] {
  const unredirected = word.replace(REDIRECT, "");
  const found = [word, unredirected];
  const equals = unredirected.indexOf("=");
  if (equals !== -1) found.push(unredirected.slice(equals + 1));
  return found.filter(
    (reading, index) => reading.length > 0 && found.indexOf(reading) === index && pathLike(expandWord(reading, home).text),
  );
}

interface Expanded {
  readonly text: string;
  /** Still holds an expansion the matcher cannot resolve. */
  readonly unresolved: boolean;
  /** A simple glob character (`*`, `?`, `[`) in any component. */
  readonly glob: boolean;
  /** A simple glob character in a component before the last. */
  readonly dirGlob: boolean;
}

const GLOB_META = /[*?[{]|[@!+]\(/;

/** Expands `~`, `$HOME` and `${HOME}` to `home`; reports what else a shell would still expand. */
function expandWord(word: string, home: string): Expanded {
  let text = word;
  if (text === "~") text = home;
  else if (text.startsWith("~/")) text = `${home}${text.slice(1)}`;
  text = text.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => home);
  const tilde = text.startsWith("~");
  const meta = text.search(GLOB_META);
  // A `..` after a glob can climb out of whatever the glob matched, so the literal prefix says nothing.
  const climbs = meta !== -1 && /(^|\/)\.\.(\/|$)/.test(text.slice(meta));
  const unresolved = tilde || climbs || /\$[A-Za-z0-9_{(@*#?$!-]|`/.test(text);
  return { text, unresolved, glob: meta !== -1, dirGlob: meta !== -1 };
}

/**
 * A glob word is judged by the literal text before its first metacharacter,
 * not by evaluating the pattern: refused when a denied entry starts with that
 * prefix or the prefix starts with a denied entry.
 */
function checkGlob(denied: Denied, text: string, cwd: string, written: string): Verdict {
  const prefix = text.slice(0, text.search(GLOB_META));
  const absolute = posix.normalize(prefix.startsWith("/") ? prefix : `${cwd}/${prefix}`);
  if (denied.readable.some((entry) => isUnder(absolute, entry, denied.caseInsensitive))) return ALLOW;
  const compared = foldCase(absolute, denied.caseInsensitive);
  for (const entry of denied.entries) {
    const path = foldCase(entry.path, denied.caseInsensitive);
    if (path.startsWith(compared) || compared.startsWith(path)) {
      return { allow: false, reason: `path "${written}" can match a path under denyPaths entry "${entry.written}"`, rule: entry.written };
    }
  }
  return ALLOW;
}

const CD_GLOB = /[*?[\]{]|[@!+]\(/;

/**
 * Words that can change the shell's directory in a way the matcher does not
 * model: compound commands, function and script runners, wrappers and the
 * directory stack. A part that starts with one makes the directory unknown.
 */
const UNMODELLED = new Set([
  "{", "}", "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select",
  "function", "time", "coproc", "!", "[[", "eval", "source", ".", "exec", "builtin", "command", "env", "pushd", "popd", "trap",
]);

const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface BashWord {
  readonly word: string;
  readonly next: string | undefined;
  /** Position in its part; 0 is the command name. */
  readonly index: number;
  /** The directory relative paths of this word mean; undefined once the directory is unknown. */
  readonly dir: string | undefined;
}

/**
 * The words of a command with the directory each is read in, and whether a
 * `cd` target could not be resolved. Only a plain top-level `cd <path>` in a
 * chain is modelled; anything else that can change the directory makes it
 * unknown for the rest of the command (`README.md`).
 */
function bashWords(parts: readonly Part[], cwd: string, home: string): { words: BashWord[]; unresolvedCd: boolean } {
  const words: BashWord[] = [];
  let dir: string | undefined = cwd;
  let unresolvedCd = false;
  parts.forEach((part, at) => {
    const here = dir;
    part.words.forEach((word, index) => words.push({ word, next: part.words.at(index + 1), index, dir: here }));
    if (dir === undefined) return;
    if (part.sep === "(" || part.sep === ")") {
      dir = undefined;
      return;
    }
    let start = 0;
    while (start < part.words.length && ASSIGNMENT_WORD.test(part.words.at(start) ?? "")) start += 1;
    if (part.words.some((word) => word.startsWith("CDPATH=") || word === "CDPATH")) {
      dir = undefined;
      return;
    }
    const name = part.words.at(start) ?? "";
    if (UNMODELLED.has(name)) {
      dir = undefined;
      return;
    }
    if (name !== "cd") return;
    // A cd in a pipeline or in the background runs in a subshell.
    const after = parts.at(at + 1)?.sep;
    if (part.sep === "|" || part.sep === "|&" || part.sep === "&" || after === "|" || after === "|&" || after === "&") {
      dir = undefined;
      return;
    }
    const operands = part.words.slice(start + 1).filter((word) => word !== "--" && !/^-[LPe@]+$/.test(word));
    const target = operands.at(0);
    if (target === undefined || target === "-") {
      dir = undefined;
      return;
    }
    const expanded = expandWord(target, home);
    if (expanded.unresolved || CD_GLOB.test(expanded.text)) {
      unresolvedCd = true;
      dir = undefined;
      return;
    }
    dir = posix.resolve(dir, expanded.text);
  });
  return { words, unresolvedCd };
}

function checkBash(profile: AccessProfile, command: string, denied: Denied | undefined): Verdict {
  const rules = (profile.denyCommands ?? [])
    .map((text) => parseRule(text))
    .filter((rule): rule is Rule => rule !== undefined);
  const { parts, substitution, extglob, ansiC } = scan(command);
  // A task worker and a chat at full are never stopped by what the matcher
  // cannot follow: only a plain match of a deny refuses them (ADR 0025 D8, D9).
  const unreadableAllowed = profile.defaultAsks === false || profile.level === "full";

  if ((profile.denyCommands ?? []).length > 0) {
    // A command that hides what it runs cannot be matched: when the profile
    // also asks, askBash asks about it instead of refusing it here.
    const asksInline = (profile.askCommands ?? []).length > 0;
    if (substitution !== undefined && !asksInline && !unreadableAllowed) {
      return {
        allow: false,
        reason: `command "${command}" runs inline code (${substitution}); it is refused while denyCommands is set`,
      };
    }
    for (const part of parts) {
      const form = inlineFormOf(part);
      if (form !== undefined && !asksInline && !unreadableAllowed) {
        return {
          allow: false,
          reason: `part "${part.text}" runs inline code (${form}); it is refused while denyCommands is set`,
        };
      }
    }
    const hit = findDenied(rules, parts);
    if (hit !== undefined) {
      return { allow: false, reason: `part "${hit.text}" is refused by denyCommands rule "${hit.rule}"`, rule: hit.rule };
    }
  }

  // When the inline code or expansion itself is let through, a deny it plainly
  // shows still refuses it (ADR 0025 D8, D9).
  if (unreadableAllowed && (rules.length > 0 || denied !== undefined)) {
    for (const content of unreadableContentsOf(command, parts)) {
      const inner = checkBash(profile, content, denied);
      if (!inner.allow) return inner;
    }
  }

  if (denied !== undefined) {
    const { words, unresolvedCd } = bashWords(parts, denied.cwd, denied.home);
    let unresolved = unresolvedCd ? "a cd target" : substitution === undefined ? undefined : `a command substitution (${substitution})`;
    if (extglob) unresolved ??= "an extended glob";
    if (ansiC) unresolved ??= "a $'…' word with escapes";
    const writes = !isReadOnlyCommand(command);
    for (const [at, { word, index, dir }] of words.entries()) {
      if (dir === undefined && (index > 0 ? !word.startsWith("-") : word.includes("/")) && !expandWord(word, denied.home).text.startsWith("/")) {
        unresolved ??= `"${word}" after a directory change it cannot follow`;
      }
      for (const reading of readings(word, denied.home)) {
        const expanded = expandWord(reading, denied.home);
        if (expanded.unresolved) {
          unresolved ??= `"${reading}"`;
          continue;
        }
        const verdict = expanded.glob
          ? checkGlob(denied, expanded.text, dir ?? denied.cwd, reading)
          : checkPath(denied, expanded.text, dir ?? denied.cwd, reading);
        if (!verdict.allow) return verdict;
        const normal = normalise(expanded.text, dir ?? denied.cwd, denied.home);
        if (!exclusionWord(words, at) && !denied.readable.some((entry) => isUnder(normal, entry))) {
          const git = nestedGit(profile, normal, denied.cwd, writes, reading);
          if (!git.allow) return git;
        }
      }
    }
    // A deny wins over this ask: it is only reached when no path was denied.
    if (unresolved !== undefined && !unreadableAllowed) {
      return {
        allow: false,
        ask: true,
        reason: `command "${command}" uses ${unresolved}, which holds a shell expansion that cannot be matched against denyPaths; it asks`,
        rule: "inline code",
        kind: "command",
        value: command,
      };
    }
  }
  return ALLOW;
}

interface AskedPaths {
  readonly entries: ReadonlyArray<{ readonly written: string; readonly pattern: RegExp }>;
}

/** The `askPaths` entries as patterns over normalised paths; `*` stays within a segment. */
function askedPaths(profile: AccessProfile, cwd: string, home: string): AskedPaths | undefined {
  const entries = (profile.askPaths ?? [])
    .filter((written) => written.length > 0)
    .map((written) => {
      const source = normalise(written, cwd, home)
        .split("*")
        .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*");
      return { written, pattern: new RegExp(`^${source}(?:/.*)?$`) };
    });
  return entries.length > 0 ? { entries } : undefined;
}

function askedRule(asked: AskedPaths, normal: string): string | undefined {
  return asked.entries.find((entry) => entry.pattern.test(normal))?.written;
}

/** The path a word or the word after it redirects output to, if it does. */
function redirectTarget(word: string, next: string | undefined): string | undefined {
  const match = /^(?:\d*|&)>>?(.*)$/.exec(word);
  if (match === null) return undefined;
  const glued = match[1] ?? "";
  const target = glued.length > 0 ? glued : next;
  return target !== undefined && target.length > 0 && !target.startsWith("&") ? target : undefined;
}

/**
 * The ask verdict of a command, when no deny applied. A command that hides what
 * it runs (inline code) cannot be matched, so it asks while `askCommands` is
 * set (ADR 0025 D3). At `full` the profile's ask rules and the inline fallback
 * do not apply (ADR 0025 D8); only the readOnly and readPaths entries passed in
 * `asked` still ask. A task worker keeps the rule of D9.
 */
function askBash(profile: AccessProfile, command: string, asked: AskedPaths | undefined, cwd: string, home: string): Verdict {
  const full = profile.level === "full";
  const texts = full ? [] : profile.askCommands ?? [];
  let found: { readonly target: string; readonly rule: string } | undefined;
  if (texts.length === 0 && asked === undefined) return ALLOW;
  const rules = texts.map((text) => parseRule(text)).filter((rule): rule is Rule => rule !== undefined);
  const { parts, substitution } = scan(command);
  const ask = (reason: string, rule: string): Verdict => ({ allow: false, ask: true, reason, rule, kind: "command", value: command });
  if (asked !== undefined) {
    // Only a redirect writes by itself: a word after `>` or `>>`, or glued to it.
    const walked = bashWords(parts, cwd, home);
    let unresolved: string | undefined;
    let redirects = false;
    for (const { word, next, dir } of walked.words) {
      const target = redirectTarget(word, next);
      if (target === undefined) continue;
      redirects = true;
      const expanded = expandWord(target, home);
      if (expanded.unresolved || expanded.dirGlob) {
        unresolved ??= `"${target}"`;
        continue;
      }
      if (dir === undefined && !expanded.text.startsWith("/")) {
        unresolved ??= `"${target}"`;
        continue;
      }
      const hit = askedRule(asked, normalise(expanded.text, dir ?? cwd, home));
      if (hit !== undefined && found === undefined) found = { target, rule: hit };
    }
    if (found !== undefined) return ask(`command "${command}" writes "${found.target}", which is under askPaths entry "${found.rule}"`, found.rule);
    if (redirects && walked.unresolvedCd) unresolved ??= "a cd target";
    if (redirects && substitution !== undefined) unresolved ??= `a command substitution (${substitution})`;
    if (unresolved !== undefined && !full) {
      return ask(`command "${command}" writes to ${unresolved}, which holds a shell expansion that cannot be matched against askPaths; it asks`, "inline code");
    }
  }
  if (texts.length === 0) return ALLOW;
  if (substitution !== undefined && !full) {
    return ask(`command "${command}" runs inline code (${substitution}); it asks while askCommands is set`, "inline code");
  }
  for (const part of parts) {
    const form = inlineFormOf(part);
    if (form !== undefined && !full) {
      return ask(`part "${part.text}" runs inline code (${form}); it asks while askCommands is set`, "inline code");
    }
  }
  const hit = findDenied(rules, parts);
  if (hit !== undefined) return ask(`part "${hit.text}" matches askCommands rule "${hit.rule}"`, hit.rule);
  return ALLOW;
}

/** The tool name of a call to an MCP server's tool; its input has `server` and `tool`. */
export const MCP_TOOL = "mcp";

/** The words a person is asked about, and a one-time permission covers, for an MCP tool. */
export function mcpCallValue(server: string, tool: string): string {
  return `mcp ${server}.${tool}`;
}

function matchMcp(profile: AccessProfile, call: ToolCall): Verdict {
  // Only the field's presence puts MCP tools under the profile.
  if (profile.allowMcp === undefined) return ALLOW;
  const server: unknown = call.input["server"];
  const tool: unknown = call.input["tool"];
  if (typeof server !== "string" || typeof tool !== "string") {
    return { allow: false, reason: "an MCP call that names no server and tool cannot be checked" };
  }
  const allowed = profile.allowMcp;
  if (allowed.includes(`${server}.${tool}`) || allowed.includes(`${server}.*`)) return ALLOW;
  return {
    allow: false,
    ask: true,
    reason: `MCP tool "${server}.${tool}" is not on the allowed list; a tool nobody listed counts as a write and asks`,
    rule: "unknown MCP tool",
    kind: "command",
    value: mcpCallValue(server, tool),
  };
}

/**
 * Whether one tool call may run under the profile. Pure and lexical. Deny wins
 * over ask and ask over allow: the deny rules and paths are checked first, and
 * `askCommands` only when nothing denied the call.
 */
/**
 * Whether the level alone makes a write ask. A level never lifts an ask from
 * the profile; the caller checks the profile's own asks first.
 */
function levelAsksWrite(level: AccessLevel | undefined, normal: string, cwd: string): boolean {
  if (level === "ask") return true;
  if (level === "edits") return !isUnder(normal, posix.resolve(cwd)) || claudeConfiguration(normal, cwd);
  return false;
}

/**
 * Whether a path below the working directory is one claude reads as its own
 * configuration: anything in a `.claude` directory, or an `.mcp.json`. Those can
 * add commands that run outside the profile.
 */
function claudeConfiguration(normal: string, cwd: string): boolean {
  const segments = segmentsBelow(normal, cwd);
  return segments.includes(".claude") || segments.at(-1) === ".mcp.json";
}

export function match(given: AccessProfile, call: ToolCall, options: MatchOptions = {}): Verdict {
  const home = options.home ?? homedir();
  // A read-only working directory is a directory whose writes ask.
  // A directory that may be read is one whose writes ask.
  const readPaths = (given.readPaths ?? []).filter((written) => written.length > 0);
  const readOnly = given.readOnly === true || given.level === "plan";
  const full = given.level === "full";
  // These asks come from `readOnly` and `readPaths`, not from the profile's own
  // ask list, so they still ask at `full`.
  const structuralAsks = [...(readOnly ? [call.cwd] : []), ...readPaths];
  const profile: AccessProfile = {
    ...given,
    askPaths: full ? structuralAsks : [...(given.askPaths ?? []), ...structuralAsks],
  };
  const caseInsensitive = options.caseInsensitive ?? diskIgnoresCase();
  const entries = (profile.denyPaths ?? [])
    .filter((written) => written.length > 0)
    .map((written) => ({ written, path: normalise(written, call.cwd, home) }));
  // Only a call that reads may go through a deny by way of `readPaths`.
  const reads =
    call.tool === "bash"
      ? typeof call.input["command"] === "string" && isReadOnlyCommand(call.input["command"])
      : call.tool === "read" || call.tool === "grep" || call.tool === "find" || call.tool === "ls";
  const readable = reads ? readPaths.map((written) => normalise(written, call.cwd, home)) : [];
  const denied: Denied | undefined =
    entries.length > 0 ? { entries, cwd: call.cwd, home, readable, caseInsensitive } : undefined;

  if (call.tool === "bash") {
    const command: unknown = call.input["command"];
    if (typeof command !== "string") return ALLOW;
    const verdict = checkBash(profile, command, denied);
    // A deny stays a deny; only an ask can be lifted by an always-allowed entry.
    if (!verdict.allow && verdict.ask !== true) return verdict;
    // A background run ignores the user layer; see ADR 0025 D3 and D10.
    if (given.background !== true && alwaysAllowed(profile, call)) return ALLOW;
    // An outward write not on the allowlist asks even without a matching rule,
    // below `full`; at `full` an outward question does not apply.
    const outward =
      given.background === true && !full
        ? outwardCommandWrites(profile, command).find((write) => !outwardAllowed(profile, write))
        : undefined;
    const withOutward = (found: Verdict): Verdict =>
      found.ask === true && outward !== undefined ? { ...found, outward } : found;
    if (!verdict.allow) return withOutward(verdict);
    const asked = askBash(profile, command, askedPaths(profile, call.cwd, home), call.cwd, home);
    if (!asked.allow) return withOutward(asked);
    // A read-only directory runs only commands known to read.
    if (readOnly && !isReadOnlyCommand(command)) {
      return withOutward({ allow: false, ask: true, reason: "the working directory is read-only and this command is not known to only read", rule: "readOnly", kind: "command", value: command });
    }
    // The level asks about a command not known to only read.
    if ((given.level === "ask" || given.level === "edits") && !isReadOnlyCommand(command)) {
      return withOutward({
        allow: false,
        ask: true,
        reason: `the chat's access level "${given.level}" asks about a command not known to only read`,
        rule: "level",
        kind: "command",
        value: command,
      });
    }
    if (outward !== undefined) {
      return {
        allow: false,
        ask: true,
        reason: `the command writes outside operad to "${outward.target}" and the run was not started by a person`,
        rule: "outward",
        kind: "command",
        value: command,
        outward,
      };
    }
    return asked;
  }
  if (call.tool === MCP_TOOL) {
    // An allow_always answer to an unlisted tool is its exact command entry.
    if (given.background !== true && alwaysAllowed(profile, call)) return ALLOW;
    const server: unknown = call.input["server"];
    const tool: unknown = call.input["tool"];
    // In a background run below `full` an MCP tool is outward even when
    // `allowMcp` is absent: the default profile has no list, so it cannot be a pass.
    if (!full && given.background === true && profile.allowMcp === undefined) {
      if (typeof server !== "string" || typeof tool !== "string") {
        return { allow: false, reason: "an MCP call that names no server and tool cannot be checked" };
      }
      const write: OutwardWrite = {
        kind: "service",
        target: mcpCallValue(server, tool),
        content: `the MCP tool "${server}.${tool}"`,
      };
      if (outwardAllowed(profile, write)) return ALLOW;
      return {
        allow: false,
        ask: true,
        reason: `the MCP tool "${server}.${tool}" writes outside operad and the run was not started by a person`,
        rule: "outward",
        kind: "command",
        value: write.target,
        outward: write,
      };
    }
    const found = matchMcp(profile, call);
    // At `full` an unlisted MCP tool is not an ask.
    if (full && found.ask === true) return ALLOW;
    if (!full && given.background === true && found.ask === true) {
      const write: OutwardWrite = {
        kind: "service",
        target: found.value,
        content: `the MCP tool "${String(call.input["server"])}.${String(call.input["tool"])}"`,
      };
      if (!outwardAllowed(profile, write)) return { ...found, outward: write };
    }
    return found;
  }
  if (PATH_TOOLS.has(call.tool)) {
    const path: unknown = call.input["path"] ?? call.input["file_path"];
    if (typeof path === "string" && path.length > 0) {
      if (denied !== undefined) {
        const verdict = checkPath(denied, path);
        if (!verdict.allow) return verdict;
      }
      const writes = call.tool === "write" || call.tool === "edit";
      const normalPath = normalise(path, call.cwd, home);
      if (!readable.some((entry) => isUnder(normalPath, entry))) {
        const git = nestedGit(given, normalPath, call.cwd, writes, path);
        if (!git.allow) return git;
      }
      // An always-allowed entry lifts the ask, never a deny.
      if (given.background !== true && alwaysAllowed(profile, call)) return ALLOW;
      // Ask comes after deny: a write to a path that is asked about asks.
      const normal = normalise(path, call.cwd, home);
      const asked = call.tool === "write" || call.tool === "edit" ? askedPaths(profile, call.cwd, home) : undefined;
      const hit = asked === undefined ? undefined : askedRule(asked, normal);
      if (hit !== undefined) {
        return { allow: false, ask: true, reason: `path "${path}" is under askPaths entry "${hit}"`, rule: hit, kind: "path", value: path, tool: call.tool };
      }
      if ((call.tool === "write" || call.tool === "edit") && levelAsksWrite(given.level, normal, call.cwd)) {
        return {
          allow: false,
          ask: true,
          reason: `the chat's access level "${given.level}" asks about this write`,
          rule: "level",
          kind: "path",
          value: path,
          tool: call.tool,
        };
      }
    }
  }
  return ALLOW;
}

/**
 * The unused grant that covers this exact call, if any. A command grant covers
 * a bash call whose command equals the value character for character; a path
 * grant covers a path tool call whose path names the same file. The caller must
 * use the grant up before it lets the call run, and match as usual afterwards.
 */
export function findGrant(profile: AccessProfile, call: ToolCall, options: MatchOptions = {}): AccessGrant | undefined {
  const home = options.home ?? homedir();
  for (const grant of profile.grants ?? []) {
    if (grant.kind === "command") {
      if (call.tool === "bash" && call.input["command"] === grant.value) return grant;
      if (call.tool === MCP_TOOL && mcpCallValue(String(call.input["server"]), String(call.input["tool"])) === grant.value) return grant;
      continue;
    }
    // A path grant covers the tool the person approved and no other.
    if (!PATH_TOOLS.has(call.tool) || grant.tool !== call.tool) continue;
    const path: unknown = call.input["path"] ?? call.input["file_path"];
    if (
      typeof path === "string" &&
      path.length > 0 &&
      normalise(path, call.cwd, home) === normalise(grant.value, call.cwd, home)
    ) {
      return grant;
    }
  }
  return undefined;
}
