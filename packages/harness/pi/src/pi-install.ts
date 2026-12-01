/**
 * Finds the installed pi (ADR 0023 D9).
 * The `pi` command on PATH (or the `command` setting) is resolved to its real
 * path; walking up from there reaches the package directory whose
 * `package.json` is `@earendil-works/pi-coding-agent`, and the file its
 * `exports["."]` names is the library. When there is no such command, the pi
 * operad installed in the home's plugin project is used instead. Nothing here
 * installs or bundles pi; the CLI installs it when the plugin is enabled.
 */

import { messageOf, readVersionText } from "@operad-io/engine";
import {
  BUN_SCRIPT_FLAGS,
  findOnPath,
  findProgram,
  isCommandPath,
  isDesktopWrapper,
  type CommandHost,
  type CommandProgram,
  type PathProgram,
} from "@operad-io/engine/platform";
import { shellWord, strictVersionCompare } from "@operad-io/harness-process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve, sep, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "@operad-io/engine";

/** The package the worker uses. */
export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/** The version operad installs into the home; it moves with an operad release (ADR 0023 D9). */
export const PI_VERSION = "1.7.0";

/** The oldest pi the worker's calls are written for. */
export const PI_FLOOR = "1.5.0";

/** The command looked up on PATH when the `command` setting is unset. */
export const DEFAULT_PI_COMMAND = "pi";

/** pi could not be found, or is not one the worker can use; the message says why. */
export class PiInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiInstallError";
  }
}

/** The pi is there, and the person has to upgrade it first. */
export class PiTooOldError extends PiInstallError {
  constructor(message: string) {
    super(message);
    this.name = "PiTooOldError";
  }
}

/** Where a pi lives and what it is. */
export interface PiInstall {
  /**
   * The command as given; the full path of a pi on PATH that a wrapper of the
   * desktop app's comes before; for the home's pi, the Bun operad runs on.
   */
  readonly command: string;
  /** What goes before pi's own arguments: none, or Bun's flags and the home pi's program. */
  readonly args: readonly string[];
  /** The real path the command resolved to. */
  readonly realPath: string;
  /** The package directory. */
  readonly dir: string;
  /** The version in the package's `package.json`. */
  readonly version: string;
  /** The absolute path of the file `exports["."]` names. */
  readonly entry: string;
}

export interface FindPiOptions {
  /** The PATH to search; defaults to the process's own. */
  readonly path?: string | undefined;
  readonly cwd?: string | undefined;
  /** The floor to compare with; defaults to `PI_FLOOR`. */
  readonly floor?: string | undefined;
  /**
   * The operad home: when the default `pi` command is not on PATH, the pi
   * operad installed into the home's plugin project is used (ADR 0023 D9).
   */
  readonly home?: string | undefined;
  /** The system the lookup is for; a test can ask for the Windows path. */
  readonly platform?: NodeJS.Platform | undefined;
  /** The file system a lookup reads; a test supplies its own. */
  readonly commandHost?: CommandHost | undefined;
  /** How the real path is resolved; a test supplies its own. */
  readonly realpath?: ((path: string) => string) | undefined;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The file of a command: a path as given, or the first match on PATH that is
 * not a wrapper of the desktop app's.
 */
function locate(command: string, options: FindPiOptions): PathProgram | undefined {
  const platform = options.platform ?? process.platform;
  if (isCommandPath(command, platform)) {
    const paths = platform === "win32" ? win32 : posix;
    const path = paths.isAbsolute(command)
      ? command
      : paths.resolve(options.cwd ?? process.cwd(), command);
    const exists = options.commandHost?.exists ?? existsSync;
    return exists(path) ? { path, pastWrapper: false } : undefined;
  }
  return findOnPath(command, options.path ?? process.env.PATH ?? "", options.cwd);
}

/** What runs a located command: its name, or its path when the name would start a wrapper. */
function runAs(command: string, located: PathProgram): string {
  return located.pastWrapper ? located.path : command;
}

/** The real program behind a located command; a Windows npm shim names a script entry. */
function programOfLocated(located: PathProgram, options: FindPiOptions): CommandProgram | undefined {
  return findProgram(located.path, {
    platform: options.platform ?? process.platform,
    path: options.path ?? process.env.PATH ?? "",
    cwd: options.cwd ?? process.cwd(),
    ...(options.commandHost === undefined ? {} : { host: options.commandHost }),
  });
}

/** The words that start a located pi: the shim's interpreter and script when it has them. */
function wordsOfLocated(
  command: string,
  located: PathProgram,
  options: FindPiOptions,
): Pick<PiInstall, "command" | "args"> {
  const program = programOfLocated(located, options);
  if (program === undefined) return { command: runAs(command, located), args: [] };
  if (program.argv.length > 1 || program.path !== located.path) {
    return { command: program.argv[0] ?? program.path, args: program.argv.slice(1) };
  }
  return { command: runAs(command, located), args: [] };
}

/** `exports["."]` as a file path relative to the package; undefined if none. */
export function entryOf(exportsField: unknown): string | undefined {
  const pick = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = pick(item);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (isRecord(value)) {
      // Conditions, in the order a Bun import follows them.
      for (const key of ["import", "bun", "default"]) {
        if (key in value) {
          const found = pick(value[key]);
          if (found !== undefined) return found;
        }
      }
    }
    return undefined;
  };
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return pick(exportsField);
  if (isRecord(exportsField)) {
    if ("." in exportsField) return pick(exportsField["."]);
    // A conditions object stands for ".".
    return pick(exportsField);
  }
  return undefined;
}

/** Negative, zero or positive as `a` is below, equal to or above `b`. */
export const compareVersions = strictVersionCompare((version) => new PiInstallError(`not a version: ${version}`));

/** The home's Bun project, where operad installs a plugin's package (ADR 0012 D4). */
const HOME_PLUGIN_PROJECT = "plugins";

/** The package directory operad installs into the home's Bun project. */
export function homePiPackageDir(home: string): string {
  return join(home, HOME_PLUGIN_PROJECT, "node_modules", PI_PACKAGE);
}

/** True when there is a pi to look at: the command on PATH, or the home's install. */
export function piPresent(home: string, path: string = process.env.PATH ?? ""): boolean {
  return (
    findOnPath(DEFAULT_PI_COMMAND, path) !== undefined ||
    existsSync(join(homePiPackageDir(home), "package.json"))
  );
}

/**
 * Keeps Bun from reading the `.env` and `bunfig.toml` of the folder pi runs in,
 * which pi under node never reads.
 */
const BUN_FLAGS: readonly string[] = BUN_SCRIPT_FLAGS;

/** The program an installed package's `bin` names for `pi`. */
function programOf(packageDir: string): string {
  const path = join(packageDir, "package.json");
  const declared = readJson(path)?.bin;
  const relative = typeof declared === "string" ? declared : isRecord(declared) ? declared.pi : undefined;
  if (typeof relative !== "string" || !existsSync(join(packageDir, relative))) {
    throw new PiInstallError(`${path}: bin names no pi program in the package`);
  }
  return join(packageDir, relative);
}

/** True when the bare name would start a wrapper of the desktop app's. */
function startsWrapper(command: string, options: FindPiOptions): boolean {
  const cwd = options.cwd ?? process.cwd();
  const first = Bun.which(command, { PATH: options.path ?? process.env.PATH ?? "", cwd });
  return first !== null && isDesktopWrapper(resolve(cwd, first));
}

/**
 * What names a home pi that cannot be used: its program on Bun, or, when the
 * package names none, a `pi` in the package directory, which starts nothing.
 */
function unusableHomePi(home: string): Pick<PiInstall, "command" | "args"> {
  const dir = homePiPackageDir(home);
  try {
    return { command: process.execPath, args: [...BUN_FLAGS, programOf(dir)] };
  } catch {
    return { command: join(dir, DEFAULT_PI_COMMAND), args: [] };
  }
}

/**
 * What runs `command` where `findPi` could not describe it: the program on
 * PATH, by its full path behind a wrapper of the desktop app's. With only a
 * wrapper there, the home's pi; otherwise the command as given.
 */
export function unfoundCommand(command: string, options: FindPiOptions = {}): Pick<PiInstall, "command" | "args"> {
  const located = locate(command, options);
  if (located !== undefined) return wordsOfLocated(command, located, options);
  if (command === DEFAULT_PI_COMMAND && options.home !== undefined && startsWrapper(command, options)) {
    return unusableHomePi(options.home);
  }
  return { command, args: [] };
}

/** Checks a package directory and describes it. */
function installAt(packageDir: string, floor: string): Pick<PiInstall, "dir" | "version" | "entry"> {
  const manifest = readJson(join(packageDir, "package.json"));
  if (manifest === undefined || manifest.name !== PI_PACKAGE) {
    throw new PiInstallError(`${packageDir} is not a ${PI_PACKAGE} package`);
  }
  const version = manifest.version;
  if (typeof version !== "string" || readVersionText(version) === undefined) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: version is missing or not a version`);
  }
  if (compareVersions(version, floor) < 0) {
    throw new PiTooOldError(
      `pi ${version} at ${packageDir} is older than the floor ${floor}; upgrade pi (${PI_PACKAGE} ${floor} or newer)`,
    );
  }

  const relative = entryOf(manifest.exports);
  if (relative === undefined) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: exports["."] names no file`);
  }
  const entry = resolve(packageDir, relative);
  if (!entry.startsWith(packageDir + sep) || !existsSync(entry)) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: exports["."] names ${relative}, which is not a file in the package`);
  }
  return { dir: packageDir, version, entry };
}

/** Finds the installed pi and checks its version against the floor. */
export function findPi(command: string = DEFAULT_PI_COMMAND, options: FindPiOptions = {}): PiInstall {
  const floor = options.floor ?? PI_FLOOR;
  const located = locate(command, options);
  if (located === undefined) {
    if (command === DEFAULT_PI_COMMAND && options.home !== undefined) {
      const install = findHomePi(options.home, floor);
      if (install !== undefined) return install;
    }
    throw new PiInstallError(
      `no ${command === DEFAULT_PI_COMMAND ? "pi command" : `"${command}"`} was found on PATH` +
        (options.home === undefined ? "" : " and the home has no pi installed") +
        `; pi needs ${PI_PACKAGE} ${floor} or newer installed (bun add -g ${PI_PACKAGE}, or npm i -g ${PI_PACKAGE}), ` +
        "or turn the `pi` plugin on again to install operad's own",
    );
  }
  const program = programOfLocated(located, options);
  const realPath = program?.path ?? located.path;
  let real: string;
  try {
    real = (options.realpath ?? realpathSync)(realPath);
  } catch (error) {
    throw new PiInstallError(`${realPath}: ${messageOf(error)}`);
  }

  let dir = dirname(real);
  let packageDir: string | undefined;
  for (;;) {
    const candidate = readJson(join(dir, "package.json"));
    if (candidate !== undefined && candidate.name === PI_PACKAGE) {
      packageDir = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (packageDir === undefined) {
    throw new PiInstallError(
      `${command} resolves to ${real}, which is not inside a ${PI_PACKAGE} package ` +
        `(a shell wrapper cannot be followed); set the pi "command" setting to the package's bin`,
    );
  }
  return { ...wordsOfLocated(command, located, options), realPath: real, ...installAt(packageDir, floor) };
}

/**
 * The pi operad installed in the home, or undefined when the home has none. It
 * runs on the Bun operad runs on, not through its `node` shebang: the person it
 * is installed for may have no Node.
 */
export function findHomePi(home: string, floor: string = PI_FLOOR): PiInstall | undefined {
  const dir = homePiPackageDir(home);
  const manifest = readJson(join(dir, "package.json"));
  if (manifest === undefined || manifest.name !== PI_PACKAGE) return undefined;
  const install = installAt(dir, floor);
  return { command: process.execPath, args: [...BUN_FLAGS, programOf(dir)], realPath: dir, ...install };
}

/** One word as a person's shell reads it: POSIX quoting, or Windows' own. */
function typedWord(text: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return shellWord(text);
  if (!/[\s"&|<>^()%!]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * A command and what goes before its arguments, as a terminal runs it: the
 * preset hands it to Git's `sh` on Windows too, so its words are POSIX-quoted
 * there and a backslash path keeps its backslashes.
 */
export function commandLine(pi: Pick<PiInstall, "command" | "args">): string {
  return [pi.command, ...pi.args].map(shellWord).join(" ");
}

/** A command line as a person types it into this system's shell. */
function typedLine(
  pi: Pick<PiInstall, "command" | "args">,
  platform: NodeJS.Platform,
): string {
  return [pi.command, ...pi.args].map((word) => typedWord(word, platform)).join(" ");
}

/** What a person types for a pi found on PATH, without the npm shim in the way. */
function typedLocated(
  command: string,
  located: PathProgram,
  platform: NodeJS.Platform,
  options: FindPiOptions,
): string {
  if (located.pastWrapper) return typedWord(located.path, platform);
  if (!isCommandPath(command, platform)) return typedWord(command, platform);
  if (platform === "win32") {
    const extension = win32.extname(command).toLowerCase();
    // An npm shim is typed by its name, as `pi`, not as a file path; the
    // console finds the shim itself.
    if (extension === ".cmd" || extension === ".bat") {
      return typedWord(win32.basename(command, win32.extname(command)), platform);
    }
  }
  const words = wordsOfLocated(command, located, options);
  return [words.command, ...words.args]
    .map((word) => typedWord(word, platform))
    .join(" ");
}

/**
 * The pi a person types: `pi` when it is on PATH (or the `command` setting
 * names a command), its full path when a wrapper comes before it, else the full command that runs the pi operad installed in
 * the home on operad's Bun.
 */
function typedCommand(command: string, options: FindPiOptions): string {
  const platform = options.platform ?? process.platform;
  const located = locate(command, options);
  if (located !== undefined) return typedLocated(command, located, platform, options);
  if (command === DEFAULT_PI_COMMAND && options.home !== undefined) {
    try {
      const own = findHomePi(options.home);
      if (own !== undefined) return typedLine(own, platform);
    } catch {
      // A home pi that cannot be used is named only in a wrapper's place.
    }
  }
  return typedLine(unfoundCommand(command, options), platform);
}

/**
 * The command a person runs to log in to a provider with pi itself:
 * `pi auth login <id>`. With no provider known it is pi alone, where `/login`
 * lists them.
 */
export function signInCommandFor(
  provider: string | undefined,
  command: string = DEFAULT_PI_COMMAND,
  options: FindPiOptions = {},
): string {
  const typed = typedCommand(command, options);
  return provider === undefined
    ? typed
    : `${typed} auth login ${typedWord(provider, options.platform ?? process.platform)}`;
}

/**
 * The command a person runs to log in to their ChatGPT plan, pi's
 * `openai-codex` provider. operad never starts that login (ADR 0023 D11); it
 * only reads pi's auth file afterwards.
 */
export function chatgptLoginCommand(command: string = DEFAULT_PI_COMMAND, options: FindPiOptions = {}): string {
  return signInCommandFor("openai-codex", command, options);
}

/** The library's own module type, for the call sites. */
export type PiLibrary = typeof import("@earendil-works/pi-coding-agent");

/**
 * pi's own table of the model each provider starts with. The library does not
 * export it, so it is read from the file beside the library's entry; empty when
 * that file or the table is not there.
 */
export async function loadPiDefaultModels(install: PiInstall): Promise<Readonly<Record<string, unknown>>> {
  try {
    const url = new URL("./core/model-resolver.js", pathToFileURL(install.entry));
    const found: unknown = await import(url.href);
    const table = isRecord(found) ? found["defaultModelPerProvider"] : undefined;
    return isRecord(table) ? table : {};
  } catch {
    return {};
  }
}

/** Loads the library file of an install with a dynamic import. */
export async function loadPi(install: PiInstall): Promise<PiLibrary> {
  return (await import(pathToFileURL(install.entry).href)) as PiLibrary;
}
