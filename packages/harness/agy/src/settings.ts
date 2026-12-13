/**
 * Antigravity's own permission settings for one run. Its file tools do not ask
 * the ACP client, but they do read the `permissions` rules of the settings file
 * for the CLI. The step gives the agent a temporary `--gemini-dir` whose
 * settings carry the run's path denies and asks, with the user's other entries
 * and files mirrored, so the agent's own file tools enforce the profile.
 *
 * Two things the rules cannot say are why the settings are only part of the
 * enforcement: a deny rule names one path, so the entries beside a read path
 * are denied one at a time as they exist when the run starts, and the walk
 * that names them is bounded.
 */

import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isRecord } from "@operad-io/engine";
import type { AccessProfile } from "@operad-io/access-match";

/** The file tools whose paths a deny rule covers. */
const FILE_TOOLS = ["read_file", "write_file", "edit_file"] as const;

/** The file tools whose paths a write ask rule covers. */
const WRITE_TOOLS = ["write_file", "edit_file"] as const;

/** The most directories the nested `.git` walk visits below the working directory. */
export const MAX_GIT_WALK_DIRS = 20_000;

/** The permission rules one profile puts in Antigravity's settings. */
export interface AgyPermissionRules {
  readonly deny: readonly string[];
  readonly ask: readonly string[];
}

/** One profile path as the absolute path Antigravity's settings read. */
function absolutePath(path: string, cwd: string): string | undefined {
  if (path.length === 0) return undefined;
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return resolve(cwd, path);
}

function within(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}${sep}`);
}

/** Whether a read path is already readable through another one, so it needs no walk of its own. */
function covered(readPath: string, readable: readonly string[]): boolean {
  return readable.some((entry) => entry !== readPath && within(readPath, entry));
}

/**
 * The read denies for one denied path. A read path equal to it lifts the read
 * deny for the whole subtree. The others are reached through the denied
 * directory: on the way to every read path, each entry that is not one of those
 * paths or an ancestor of one stays denied, so the rest of the denied directory
 * is still unreadable while several read paths beside each other all stay
 * readable. A read path inside another read path adds no deny of its own: the
 * whole of the outer one is readable already.
 */
async function readDeniesFor(
  path: string,
  readable: readonly string[],
  signal: AbortSignal | undefined,
): Promise<string[]> {
  if (readable.includes(path)) return [];
  const below = readable.filter((entry) => entry !== path && within(entry, path) && !covered(entry, readable));
  if (below.length === 0) return [`read_file(${path})`];
  if (below.some((target) => target.includes("*"))) {
    // A glob is not a directory to walk; keep the whole deny rather than
    // lifting one for a target this reader cannot name.
    return [`read_file(${path})`];
  }
  const keep = new Map<string, Set<string>>();
  for (const target of below) {
    const parts = relative(path, target).split(sep).filter((part) => part.length > 0);
    let at = path;
    for (const part of parts) {
      const next = keep.get(at) ?? new Set<string>();
      next.add(part);
      keep.set(at, next);
      at = join(at, part);
    }
  }
  const denies = new Set<string>();
  for (const [at, names] of keep) {
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch (error) {
      // A directory that is not there holds nothing to deny, and one deny for
      // the whole subtree would deny every other read path below it. Any other
      // failure keeps the whole deny: what cannot be listed cannot be judged.
      if (pathIsMissing(error)) continue;
      return [`read_file(${path})`];
    }
    for (const entry of entries) {
      if (!names.has(entry.name)) denies.add(`read_file(${join(at, entry.name)})`);
    }
    if (signal?.aborted === true) return [`read_file(${path})`];
  }
  return [...denies];
}

/** Whether a failed file call is one saying the path is not there. */
function pathIsMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

/**
 * The git directories a `.git` deny must cover besides the working directory's
 * own subtree: the one above it, which a linked worktree or a subdirectory of a
 * repository has, and a linked worktree's common directory, which holds the
 * config and hooks of the repository the worktree belongs to.
 */
async function enclosingGitDirs(cwd: string): Promise<string[]> {
  const found: string[] = [];
  let at = resolve(cwd);
  for (;;) {
    const dot = join(at, ".git");
    let stat;
    try {
      stat = await lstat(dot);
    } catch {
      stat = undefined;
    }
    if (stat !== undefined) {
      if (stat.isDirectory()) {
        found.push(dot);
      } else if (stat.isFile()) {
        let text: string;
        try {
          text = await readFile(dot, "utf8");
        } catch {
          text = "";
        }
        const named = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
        if (named !== undefined && named.length > 0) {
          const gitDir = resolve(at, named);
          found.push(gitDir);
          try {
            const common = (await readFile(join(gitDir, "commondir"), "utf8")).trim();
            if (common.length > 0) found.push(resolve(gitDir, common));
          } catch {
            // A git directory without a common one is the whole repository.
          }
        }
      }
      break;
    }
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  return found;
}

/**
 * Every `.git` directory at any depth below `cwd`, not one below a `.git`
 * itself. The walk is bounded: it visits at most `maxDirs` directories, and
 * stops when the run was cancelled.
 */
async function nestedGitDirs(
  cwd: string,
  signal: AbortSignal | undefined,
  maxDirs: number,
): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const visit = async (at: string): Promise<void> => {
    if (visited > maxDirs || signal?.aborted === true) return;
    visited += 1;
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === ".git") {
        found.push(join(at, entry.name));
        continue;
      }
      await visit(join(at, entry.name));
    }
  };
  await visit(cwd);
  return found;
}

/**
 * The path rules of a profile in Antigravity's own `permissions` spelling.
 * Antigravity reads absolute paths, so `~/...` and paths relative to the
 * working directory are resolved first. A read path through a deny lifts only
 * the read deny, and only for its own subtree; a write under any read path
 * asks, as the shared profile makes it ask at every level. A `.git/config` or
 * `.git/hooks` deny is also made for every nested `.git` directory below the
 * working directory and for the repository the working directory is in,
 * because Antigravity's rules do not express an any-depth path.
 */
export async function agyPermissionRules(
  profile: AccessProfile,
  cwd: string = process.cwd(),
  options: { readonly signal?: AbortSignal | undefined; readonly maxGitDirs?: number | undefined } = {},
): Promise<AgyPermissionRules> {
  const signal = options.signal;
  const deny = new Set<string>();
  const ask = new Set<string>();
  const readable = (profile.readPaths ?? [])
    .map((path) => absolutePath(path, cwd))
    .filter((path): path is string => path !== undefined);
  const gitParts = (profile.denyPaths ?? []).some((path) =>
    /(?:^|[\\/])\.git[\\/](?:config|hooks)[\\/]?$/.test(path),
  );
  for (const written of profile.denyPaths ?? []) {
    const path = absolutePath(written, cwd);
    if (path === undefined) continue;
    for (const tool of FILE_TOOLS) {
      if (tool === "read_file") {
        for (const rule of await readDeniesFor(path, readable, signal)) deny.add(rule);
      } else {
        deny.add(`${tool}(${path})`);
      }
    }
  }
  if (gitParts) {
    const nested = await nestedGitDirs(cwd, signal, options.maxGitDirs ?? MAX_GIT_WALK_DIRS);
    for (const git of [...(await enclosingGitDirs(cwd)), ...nested]) {
      for (const part of ["config", "hooks"] as const) {
        for (const tool of FILE_TOOLS) deny.add(`${tool}(${join(git, part)})`);
      }
    }
  }
  // A write under a read path asks at every level, `full` included; the
  // profile's own `askPaths` do not ask at `full` (ADR 0025 D8).
  for (const path of readable) for (const tool of WRITE_TOOLS) ask.add(`${tool}(${path})`);
  if (profile.level !== "full") {
    for (const written of profile.askPaths ?? []) {
      const path = absolutePath(written, cwd);
      if (path === undefined) continue;
      for (const tool of WRITE_TOOLS) ask.add(`${tool}(${path})`);
    }
  }
  return { deny: [...deny], ask: [...ask] };
}

/** The Gemini directory the user's own `agy` reads; `~/.gemini` unless the environment names another. */
export function defaultGeminiDir(): string {
  const named = process.env.ANTIGRAVITY_GEMINI_DIR ?? process.env.GEMINI_HOME;
  return named !== undefined && named.length > 0 ? named : join(homedir(), ".gemini");
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * The user's own settings with the run's rules added. The user's deny and ask
 * rules stay, since they only tighten; their allow rules do not, so a call they
 * pre-approved still reaches the profile.
 */
function merged(value: unknown, rules: AgyPermissionRules): Record<string, unknown> {
  const settings = isRecord(value) ? value : {};
  const permissions = isRecord(settings["permissions"]) ? settings["permissions"] : {};
  const { allow: _allow, ...rest } = permissions;
  return {
    ...settings,
    permissions: {
      ...rest,
      deny: [...new Set([...stringList(permissions["deny"]), ...rules.deny])],
      ask: [...new Set([...stringList(permissions["ask"]), ...rules.ask])],
    },
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The file in the temporary directory that names the entries mirrored by a copy
 * rather than a link, so the end of the run does not mistake one for a file the
 * agent made.
 */
const COPY_MANIFEST = ".operad-copies.json";

/** A link where the platform allows one, else a copy whose path is kept in `copies`. */
async function mirror(source: string, target: string, relative: string, copies: string[]): Promise<void> {
  try {
    const stat = await lstat(source);
    await symlink(source, target, stat.isDirectory() && process.platform === "win32" ? "junction" : undefined);
  } catch {
    await cp(source, target, { recursive: true, force: true });
    copies.push(relative);
  }
}

/**
 * A settings file as JSON, or nothing when it is not: Gemini CLI accepts
 * comments in the user's own `settings.json`, and a file this step cannot read
 * leaves the run's rules alone rather than failing the step.
 */
async function readSettings(path: string): Promise<unknown> {
  if (!(await exists(path))) return {};
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return {};
  }
}

/** What a temporary settings directory needs to read the user's own directory. */
export interface AgySettingsOptions {
  /** The user's Gemini directory; defaults to `defaultGeminiDir()`. A test names its own. */
  readonly geminiDir?: string | undefined;
  /** The run's working directory, for its relative profile paths. */
  readonly cwd?: string | undefined;
  /** The run's cancellation, which stops the walk over nested git directories. */
  readonly signal?: AbortSignal | undefined;
  /** The most directories the nested `.git` walk visits; `MAX_GIT_WALK_DIRS` unless a test names another. */
  readonly maxGitDirs?: number | undefined;
}

/**
 * Makes a temporary Gemini directory for one run: every entry of the user's
 * own directory is linked beside a settings file whose `permissions` also
 * carry `profile`'s path rules.
 */
export async function createAgySettingsDir(
  profile: AccessProfile,
  options: AgySettingsOptions = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "operad-agy-settings-"));
  try {
    const base = options.geminiDir ?? defaultGeminiDir();
    const app = join(dir, "antigravity-cli");
    const rules = await agyPermissionRules(profile, options.cwd ?? process.cwd(), {
      signal: options.signal,
      ...(options.maxGitDirs === undefined ? {} : { maxGitDirs: options.maxGitDirs }),
    });
    const copies: string[] = [];
    await mkdir(app, { recursive: true });
    if (await exists(base)) {
      for (const entry of await readdir(base)) {
        if (entry === "settings.json" || entry === "antigravity-cli") continue;
        await mirror(join(base, entry), join(dir, entry), entry, copies);
      }
      const baseApp = join(base, "antigravity-cli");
      if (await exists(baseApp)) {
        for (const entry of await readdir(baseApp)) {
          if (entry === "settings.json") continue;
          await mirror(join(baseApp, entry), join(app, entry), `${join("antigravity-cli", entry)}`, copies);
        }
      }
    }
    await writeFile(join(dir, COPY_MANIFEST), `${JSON.stringify(copies)}\n`);
    // Both settings files carry the run's rules, so a permission the user
    // pre-approved in either one still reaches the profile.
    if (await exists(join(base, "settings.json"))) {
      await writeFile(
        join(dir, "settings.json"),
        `${JSON.stringify(merged(await readSettings(join(base, "settings.json")), rules), null, 2)}\n`,
      );
    }
    await writeFile(
      join(app, "settings.json"),
      `${JSON.stringify(merged(await readSettings(join(base, "antigravity-cli", "settings.json")), rules), null, 2)}\n`,
    );
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Whether a directory entry is one of the run's own files rather than a link to the user's. */
function ownFile(entry: { readonly name: string; isSymbolicLink(): boolean }, skip: readonly string[]): boolean {
  return !skip.includes(entry.name) && !entry.isSymbolicLink();
}

/**
 * Copies back what the agent created inside the temporary directory: a file or
 * a directory that is not one of the links to the user's own entries, and not a
 * copy the step itself took, was made or replaced by the agent, so removing the
 * directory whole would lose it.
 */
async function copyBack(
  from: string,
  to: string,
  skip: readonly string[],
  copies: ReadonlySet<string>,
  at = "",
): Promise<void> {
  if (!(await exists(from))) return;
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const relative = at.length === 0 ? entry.name : join(at, entry.name);
    if (!ownFile(entry, skip)) continue;
    // A copy the step took holds what the user's file held at the start; the
    // user's own may have changed since, so it stays the one in force.
    if (copies.has(relative)) continue;
    await mkdir(to, { recursive: true });
    await cp(join(from, entry.name), join(to, entry.name), { recursive: true, force: true });
  }
}

/** The entries the step mirrored by a copy rather than a link, as the run recorded them. */
async function copiesIn(dir: string): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, COPY_MANIFEST), "utf8"));
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Removes a temporary Gemini directory, first copying back what the agent
 * created or replaced there; a failure to copy or remove does not fail the run.
 */
export async function removeAgySettingsDir(dir: string, geminiDir?: string): Promise<void> {
  const base = geminiDir ?? defaultGeminiDir();
  const copies = await copiesIn(dir);
  try {
    await copyBack(dir, base, ["antigravity-cli", "settings.json", COPY_MANIFEST], copies);
    // The run's own settings file is not the user's: their own is left as it was.
    await copyBack(join(dir, "antigravity-cli"), join(base, "antigravity-cli"), ["settings.json"], copies, "antigravity-cli");
  } catch {
    // The platform may hold a file open; a later temp cleanup takes it.
  }
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // The platform may still hold a log file; a later temp cleanup takes it.
  }
}
