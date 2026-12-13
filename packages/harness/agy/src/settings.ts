/**
 * Antigravity's own permission settings for one run. Its file tools do not ask
 * the ACP client, but they do read the `permissions` rules of the settings file
 * for the CLI. The step gives the agent a temporary `--gemini-dir` whose
 * settings carry the run's path denies and asks, with the user's other entries
 * and files mirrored, so the agent's own file tools enforce the profile.
 */

import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { isRecord } from "@operad-io/engine";
import type { AccessProfile } from "@operad-io/access-match";

/** The file tools whose paths a deny rule covers. */
const FILE_TOOLS = ["read_file", "write_file", "edit_file"] as const;

/** The file tools whose paths an ask rule covers (`askPaths` speaks of writes). */
const WRITE_TOOLS = ["write_file", "edit_file"] as const;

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

/**
 * The read denies for one denied path. A read path equal to it lifts the read
 * deny for the whole subtree. Ones below it lift it only there: on the way to
 * every read path, each entry that is not one of those paths or an ancestor of
 * one stays denied, so the rest of the denied directory is still unreadable
 * while several read paths beside each other all stay readable.
 */
async function readDeniesFor(path: string, readable: readonly string[]): Promise<string[]> {
  if (readable.includes(path)) return [];
  const below = readable.filter((entry) => entry !== path && within(entry, path));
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
    } catch {
      return [`read_file(${path})`];
    }
    for (const entry of entries) {
      if (!names.has(entry.name)) denies.add(`read_file(${join(at, entry.name)})`);
    }
  }
  return [...denies];
}

/** Every `.git` directory at any depth below `cwd`, not one below a `.git` itself. */
async function nestedGitDirs(cwd: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (at: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name === ".git") {
        found.push(join(at, entry.name));
        continue;
      }
      if (entry.name === "node_modules") continue;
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
 * the read deny, and only for its own subtree. A `.git/config` or `.git/hooks`
 * deny is also made for every nested `.git` directory below the working
 * directory, because Antigravity's rules do not express an any-depth path.
 */
export async function agyPermissionRules(
  profile: AccessProfile,
  cwd: string = process.cwd(),
): Promise<AgyPermissionRules> {
  const deny = new Set<string>();
  const ask: string[] = [];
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
        for (const rule of await readDeniesFor(path, readable)) deny.add(rule);
      } else {
        deny.add(`${tool}(${path})`);
      }
    }
  }
  if (gitParts) {
    for (const git of await nestedGitDirs(cwd)) {
      for (const part of ["config", "hooks"] as const) {
        for (const tool of FILE_TOOLS) deny.add(`${tool}(${join(git, part)})`);
      }
    }
  }
  for (const written of profile.askPaths ?? []) {
    const path = absolutePath(written, cwd);
    if (path === undefined) continue;
    for (const tool of WRITE_TOOLS) ask.push(`${tool}(${path})`);
  }
  return { deny: [...deny], ask: [...new Set(ask)] };
}

/** The Gemini directory the user's own `agy` reads; `~/.gemini` unless the environment names another. */
export function defaultGeminiDir(): string {
  const named = process.env.ANTIGRAVITY_GEMINI_DIR ?? process.env.GEMINI_HOME;
  return named !== undefined && named.length > 0 ? named : join(homedir(), ".gemini");
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function merged(value: unknown, rules: AgyPermissionRules): Record<string, unknown> {
  const settings = isRecord(value) ? value : {};
  const permissions = isRecord(settings["permissions"]) ? settings["permissions"] : {};
  return {
    ...settings,
    permissions: {
      ...permissions,
      deny: [...new Set([...stringList(permissions["deny"]), ...rules.deny])],
      ask: [...new Set([...stringList(permissions["ask"]), ...rules.ask])],
      allow: stringList(permissions["allow"]),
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

/** A link where the platform allows one, else a copy. */
async function mirror(source: string, target: string): Promise<void> {
  try {
    const stat = await lstat(source);
    await symlink(source, target, stat.isDirectory() && process.platform === "win32" ? "junction" : undefined);
  } catch {
    await cp(source, target, { recursive: true, force: true });
  }
}

async function readSettings(path: string): Promise<unknown> {
  if (!(await exists(path))) return {};
  const text = await readFile(path, "utf8");
  return JSON.parse(text) as unknown;
}

/** What a temporary settings directory needs to read the user's own directory. */
export interface AgySettingsOptions {
  /** The user's Gemini directory; defaults to `defaultGeminiDir()`. A test names its own. */
  readonly geminiDir?: string | undefined;
  /** The run's working directory, for its relative profile paths. */
  readonly cwd?: string | undefined;
}

/**
 * Makes a temporary Gemini directory for one run: every entry of the user's
 * own directory is linked beside a settings file whose `permissions` also
 * carry `profile`'s path denies and asks.
 */
export async function createAgySettingsDir(
  profile: AccessProfile,
  options: AgySettingsOptions = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "operad-agy-settings-"));
  try {
    const base = options.geminiDir ?? defaultGeminiDir();
    const app = join(dir, "antigravity-cli");
    await mkdir(app, { recursive: true });
    if (await exists(base)) {
      for (const entry of await readdir(base)) {
        if (entry === "settings.json" || entry === "antigravity-cli") continue;
        await mirror(join(base, entry), join(dir, entry));
      }
      if (await exists(join(base, "settings.json"))) {
        await mirror(join(base, "settings.json"), join(dir, "settings.json"));
      }
      const baseApp = join(base, "antigravity-cli");
      if (await exists(baseApp)) {
        for (const entry of await readdir(baseApp)) {
          if (entry === "settings.json") continue;
          await mirror(join(baseApp, entry), join(app, entry));
        }
      }
    }
    const user = await readSettings(join(base, "antigravity-cli", "settings.json"));
    await writeFile(
      join(app, "settings.json"),
      `${JSON.stringify(merged(user, await agyPermissionRules(profile, options.cwd ?? process.cwd())), null, 2)}\n`,
    );
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Removes a temporary Gemini directory; a failure to remove it does not fail the run. */
export async function removeAgySettingsDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // The platform may still hold a log file; a later temp cleanup takes it.
  }
}
