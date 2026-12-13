/**
 * Antigravity's own permission settings for one run. Its file tools do not ask
 * the ACP client, but they do read the `permissions` rules of the settings file
 * for the CLI. The step gives the agent a temporary `--gemini-dir` whose
 * settings carry the run's path denies and asks, with the user's other entries
 * and files mirrored, so the agent's own file tools enforce the profile.
 */

import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

/**
 * The path rules of a profile in Antigravity's own `permissions` spelling.
 * Antigravity reads absolute paths, so `~/...` and paths relative to the
 * working directory are resolved first. A path that is in both `denyPaths`
 * and `readPaths` keeps its write deny but loses the read deny, which is what
 * the profile means by a read path through a deny.
 */
export function agyPermissionRules(profile: AccessProfile, cwd: string = process.cwd()): AgyPermissionRules {
  const deny: string[] = [];
  const ask: string[] = [];
  const readable = new Set(
    (profile.readPaths ?? [])
      .map((path) => absolutePath(path, cwd))
      .filter((path): path is string => path !== undefined),
  );
  for (const written of profile.denyPaths ?? []) {
    const path = absolutePath(written, cwd);
    if (path === undefined) continue;
    for (const tool of FILE_TOOLS) {
      if (tool === "read_file" && readable.has(path)) continue;
      deny.push(`${tool}(${path})`);
    }
  }
  for (const written of profile.askPaths ?? []) {
    const path = absolutePath(written, cwd);
    if (path === undefined) continue;
    for (const tool of WRITE_TOOLS) ask.push(`${tool}(${path})`);
  }
  return { deny: [...new Set(deny)], ask: [...new Set(ask)] };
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
      `${JSON.stringify(merged(user, agyPermissionRules(profile, options.cwd ?? process.cwd())), null, 2)}\n`,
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
