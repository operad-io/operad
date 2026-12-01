/**
 * Finding a program to run, on every system. A bare name is looked up on PATH;
 * on Windows the lookup tries `PATHEXT` and a path is also one that uses `\`.
 * A program is the real executable or script entry, never the `.cmd` or `.bat`
 * wrapper an npm install writes beside it: those are read to find the program
 * they start. A script entry is run by Bun, which needs no `node` and no shebang
 * on Windows.
 */

import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { devNull } from "node:os";
import { posix, win32 } from "node:path";

/**
 * The flags a script run on Bun needs so it reads neither the folder's `.env`
 * nor its `bunfig.toml`, including a preload there that under node would never
 * run.
 */
export const BUN_SCRIPT_FLAGS: readonly string[] = ["--no-env-file", `--config=${devNull}`];

/** What Windows tries for a name with no extension when `PATHEXT` is unset. */
export const WINDOWS_PATHEXT_DEFAULT = ".COM;.EXE;.BAT;.CMD";

/** A program and the words that go before its caller's arguments. */
export interface CommandProgram {
  /** The real executable or script entry; never an npm `.cmd` or `.bat` wrapper. */
  readonly path: string;
  /** The program to start and the words before the caller's arguments. */
  readonly argv: readonly string[];
}

/** The file system and environment a lookup reads; a test supplies its own. */
export interface CommandHost {
  readonly platform: NodeJS.Platform;
  /** The PATH to search, with that system's separator. */
  readonly path: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** What runs a script entry; Bun unless a test says otherwise. */
  readonly scriptRunner: string;
  exists(path: string): boolean;
  executable(path: string): boolean;
  read(path: string): string | undefined;
}

export interface FindProgramOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly path?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly scriptRunner?: string | undefined;
  /** Test seam: the file system and environment, instead of the real one. */
  readonly host?: CommandHost | undefined;
}

export function environmentEntry(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  // Windows compares variable names without case; POSIX does not.
  if (platform !== "win32") return env[name];
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === wanted) return value;
  }
  return undefined;
}

/** `%NAME%` in a shim, read from the environment it runs in; unknown is empty. */
function environmentValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  return environmentEntry(env, name, "win32") ?? "";
}

function extensionsOf(host: CommandHost): readonly string[] {
  if (host.platform !== "win32") return [""];
  const raw =
    environmentEntry(host.env, "PATHEXT", host.platform) ?? WINDOWS_PATHEXT_DEFAULT;
  const found = raw
    .split(";")
    .map((extension) => extension.trim())
    .filter((extension) => extension.length > 0);
  return found.length === 0 ? WINDOWS_PATHEXT_DEFAULT.split(";") : found;
}

function pathsOf(platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === "win32" ? win32 : posix;
}

/** True when `command` names a path rather than one to look up on PATH. */
export function isCommandPath(command: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") {
    return command.includes("/") || command.includes("\\") || /^[A-Za-z]:/.test(command);
  }
  return command.includes("/");
}

function withExtensions(command: string, host: CommandHost): readonly string[] {
  if (host.platform !== "win32") return [command];
  const paths = pathsOf(host.platform);
  if (paths.extname(command) !== "") return [command];
  // A name with no extension of its own is tried with PATHEXT first, then as
  // it stands, which is how a path to a program that has no extension is read.
  return [...extensionsOf(host).map((extension) => `${command}${extension}`), command];
}

function hasExtension(path: string, pattern: RegExp, platform: NodeJS.Platform): boolean {
  return platform === "win32" && pattern.test(pathsOf(platform).extname(path));
}

const SCRIPT = /^\.(js|mjs|cjs)$/i;
const NATIVE = /^\.(exe|com)$/i;
const SHIM = /^\.(cmd|bat)$/i;

/** The quoted words of a Windows shim, with its own folder and environment put in. */
function shimWords(
  text: string,
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/"([^"\r\n]*)"|'([^'\r\n]*)'/g)) {
    const raw = match[1] ?? match[2] ?? "";
    let word = raw
      .replace(/%~dp0%?/gi, folder)
      .replace(/%dp0%/gi, folder)
      .replace(/%~dp0/gi, folder);
    // A variable the shim sets itself is not known here; one from the
    // environment is what the shim would read.
    word = word.replace(/%([^%]+)%/g, (_whole, name: string) =>
      environmentValue(env, name),
    );
    if (word.length === 0) continue;
    words.push(win32.normalize(word));
  }
  return words;
}

/**
 * The program a Windows shim's text names, from its text and the folder the
 * shim sits in. It reads no file and makes no platform choice. A script entry
 * keeps the interpreter before it; a shim that names only an executable is
 * that executable.
 */
export function parseShimProgram(
  text: string,
  folder: string,
  env: Readonly<Record<string, string | undefined>> = {},
): CommandProgram | undefined {
  const words = shimWords(text, folder, env).filter(
    (word) => !SHIM.test(win32.extname(word)),
  );
  const script = words.find((word) => SCRIPT.test(win32.extname(word)));
  if (script !== undefined) {
    const interpreter = words.find((word) => NATIVE.test(win32.extname(word)));
    return interpreter === undefined
      ? { path: script, argv: [script] }
      : { path: script, argv: [interpreter, script] };
  }
  const native = words.find((word) => NATIVE.test(win32.extname(word)));
  return native === undefined ? undefined : { path: native, argv: [native] };
}

/**
 * The program an npm `.cmd` or `.bat` shim starts: a script entry (and the
 * interpreter) it names, or a native executable it names. A shim that names
 * neither is not a program to run.
 */
export function programBehindShim(shim: string, host: CommandHost): CommandProgram | undefined {
  const text = host.read(shim);
  if (text === undefined) return undefined;
  const parsed = parseShimProgram(
    text,
    pathsOf(host.platform).dirname(shim),
    host.env,
  );
  if (parsed === undefined || !host.exists(parsed.path)) return undefined;
  if (hasExtension(parsed.path, SCRIPT, host.platform)) {
    const named = parsed.argv.length > 1 ? parsed.argv[0] : undefined;
    const interpreter =
      named !== undefined && host.exists(named) ? named : host.scriptRunner;
    // The fallback runner is Bun, which reads files node does not; so is a
    // shim that names Bun itself.
    const onBun =
      named === undefined ||
      !host.exists(named) ||
      named === host.scriptRunner ||
      named === process.execPath;
    const flags = onBun ? BUN_SCRIPT_FLAGS : [];
    return { path: parsed.path, argv: [interpreter, ...flags, parsed.path] };
  }
  return parsed;
}

function runnable(path: string, host: CommandHost): CommandProgram | undefined {
  if (hasExtension(path, SHIM, host.platform)) return programBehindShim(path, host);
  if (hasExtension(path, SCRIPT, host.platform)) {
    return { path, argv: [host.scriptRunner, ...BUN_SCRIPT_FLAGS, path] };
  }
  if (!host.executable(path)) return undefined;
  return { path, argv: [path] };
}

/**
 * The first program named `command` that can run, or undefined. On Windows a
 * `.cmd` or `.bat` found for the name is followed to the real program it starts.
 */
export function findProgram(command: string, options: FindProgramOptions = {}): CommandProgram | undefined {
  const host = options.host ?? realCommandHost(options);
  const paths = pathsOf(host.platform);
  const base = paths.isAbsolute(command)
    ? command
    : host.platform === "win32"
      ? paths.resolve(host.cwd, command)
      : command;
  const bases = isCommandPath(command, host.platform)
    ? [base]
    : host.path
        .split(host.platform === "win32" ? ";" : ":")
        .filter((directory) => directory.length > 0)
        .map((directory) => paths.join(directory, command));
  for (const base of bases) {
    for (const candidate of withExtensions(base, host)) {
      if (!host.exists(candidate)) continue;
      const found = runnable(candidate, host);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The machine this process runs on, as the lookup reads it. */
export function realCommandHost(options: FindProgramOptions = {}): CommandHost {
  const platform = options.platform ?? process.platform;
  const exists = (path: string): boolean => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  return {
    platform,
    path:
      options.path ??
      environmentEntry(options.env ?? process.env, "PATH", platform) ??
      "",
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    scriptRunner: options.scriptRunner ?? process.execPath,
    exists,
    executable(path) {
      // Windows has no execute bit: a file that is there is runnable.
      if (platform === "win32") return exists(path);
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    read(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
  };
}

/** The path of the program, for a caller that only needs to know it is there. */
export function findProgramPath(command: string, options: FindProgramOptions = {}): string | undefined {
  return findProgram(command, options)?.path;
}
