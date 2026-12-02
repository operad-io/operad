/**
 * The one way dev runs a git query. Under heavy load git sometimes exits 0 with
 * empty stdout and stderr (8 in 120000 `rev-parse` runs, with Bun and node), so
 * a query whose output is expected is run again, a bounded number of times,
 * before an empty answer is believed.
 */

import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  findGit,
  GIT_NOT_INSTALLED,
  hiddenWindowOptions,
  realGitFinderHost,
} from "@operad-io/engine/platform";

export interface GitResult {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

export interface GitOptions {
  /** Keep the output exactly as git wrote it; the default trims it. */
  readonly raw?: boolean;
  /** Input for a command that reads stdin. */
  readonly input?: string | Uint8Array;
  /** The command's environment; the default is this process's. */
  readonly env?: NodeJS.ProcessEnv;
  /** How long one run may take before it is killed; the default is `GIT_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/**
 * How long one git run may take. It is well under a test's 30 s limit, so a git
 * that never exits is reported with its command instead of as a silent timeout.
 * This is a diagnosis, not a retry: the run is not tried again.
 */
export const GIT_TIMEOUT_MS = 20_000;

/** A git run that did not end within its limit and was killed. */
export class GitTimeoutError extends Error {
  constructor(
    readonly cwd: string,
    readonly args: readonly string[],
    readonly ranMs: number,
  ) {
    super(`git ${args.join(" ")} in ${cwd} did not end after ${ranMs} ms and was killed`);
    this.name = "GitTimeoutError";
  }
}

/** How many times a query that printed nothing is run in all. */
export const GIT_EMPTY_ATTEMPTS = 5;

/**
 * True when a successful run of this git command always prints something, so
 * an empty success is a glitch. Every other command (diff, status, rev-list,
 * fetch, push, merge, commit, reset, worktree add/prune/remove, branch,
 * `merge-base --is-ancestor`, `cat-file -e`, ...) may print nothing and is run
 * once: they are the commands marked as allowed to print nothing.
 */
export function printsOnSuccess(args: readonly string[]): boolean {
  const [command, sub] = args;
  switch (command) {
    case "rev-parse":
      return true;
    case "symbolic-ref":
      // The setting form (`symbolic-ref HEAD refs/heads/x`) prints nothing.
      return !args.some((argument) => argument.startsWith("refs/"));
    case "worktree":
      return sub === "list";
    case "merge-base":
      return !args.includes("--is-ancestor");
    case "remote":
      // `remote` alone may print nothing: a repository need not have one.
      return args[1] === "get-url";
    case "ls-remote":
    case "patch-id":
    case "check-attr":
      return true;
    default:
      return false;
  }
}

/**
 * `args` with any external diff or text conversion of the configuration turned
 * off: dev reads diffs as git itself writes them.
 */
function plainDiff(args: readonly string[]): readonly string[] {
  const [command, ...rest] = args;
  return command === "diff" || command === "log" || command === "show"
    ? [command, "--no-ext-diff", "--no-textconv", ...rest]
    : args;
}

/** The git directories a query reads, found without running git. */
interface GitDirs {
  readonly gitDir: string;
  readonly commonDir: string;
}

function commonDirOf(gitDir: string): string {
  try {
    const text = readFileSync(join(gitDir, "commondir"), "utf8").trim();
    if (text.length > 0) return resolve(gitDir, text);
  } catch {
    // A normal repository has no commondir file.
  }
  return gitDir;
}

/** The nearest `.git` above `cwd`, as a directory or the file a worktree has. */
function gitDirs(cwd: string): GitDirs | undefined {
  let directory = resolve(cwd);
  for (;;) {
    const dot = join(directory, ".git");
    const stat = statSync(dot, { throwIfNoEntry: false });
    if (stat?.isDirectory() === true) {
      return { gitDir: dot, commonDir: commonDirOf(dot) };
    }
    if (stat?.isFile() === true) {
      try {
        const found = /^\s*gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"));
        const target = found?.[1];
        if (target !== undefined) {
          const gitDir = resolve(directory, target);
          return { gitDir, commonDir: commonDirOf(gitDir) };
        }
      } catch {
        return undefined;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function fileStamp(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat === undefined
    ? `${path}\0-`
    : `${path}\0${stat.mtimeMs}\0${stat.size}\0${stat.ino}`;
}

/**
 * Stamps the ref directories a ref update touches. It does not read the refs
 * themselves: a repository with thousands of refs in one directory costs the
 * same as an empty one, and a query that names a ref stamps that file below.
 */
function refDirectoryStamps(dirs: GitDirs): string[] {
  const parts: string[] = [];
  const directories = dirs.gitDir === dirs.commonDir
    ? [dirs.commonDir]
    : [dirs.commonDir, dirs.gitDir];
  for (const directory of directories) {
    for (const name of ["refs", "refs/heads", "refs/tags", "refs/remotes", "refs/notes"]) {
      parts.push(...fileStamp(join(directory, name)));
    }
  }
  return parts;
}

/** The old full walk, kept for a query that reads every ref by name. */
function refFilesStamp(path: string): string[] {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return [`${path}\0-`];
  const parts: string[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch {
    return parts;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) parts.push(...refFilesStamp(child));
    else parts.push(fileStamp(child));
  }
  return parts;
}

/** The refs a query names, without `^`, `~`, `:path` or range separators. */
function refNamesOf(argument: string): readonly string[] {
  if (argument.length === 0 || argument.startsWith("-") || argument === "--") return [];
  const revision = argument.split(":", 1)[0] ?? "";
  const names: string[] = [];
  for (const part of revision.split(/\.{2,3}/)) {
    const base = part.split(/[\^~]/, 1)[0] ?? "";
    if (base.length > 0) names.push(base);
  }
  return names;
}

/** The stamp of a ref path: a file itself, or every file under a ref namespace. */
function refPathStamps(path: string): string[] {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return [`${path}\0-`];
  return stat.isDirectory() ? refFilesStamp(path) : [fileStamp(path)];
}

/** True when a cached query reads every ref, even without naming one. */
function readsAllRefs(args: readonly string[]): boolean {
  const [command] = args;
  if (
    command !== "rev-parse" &&
    command !== "rev-list" &&
    command !== "log" &&
    command !== "for-each-ref"
  ) {
    return false;
  }
  return args.some(
    (argument) =>
      argument === "--all" ||
      argument === "--branches" ||
      argument === "--tags" ||
      argument === "--remotes" ||
      argument.startsWith("--glob=") ||
      argument.startsWith("--branches=") ||
      argument.startsWith("--tags=") ||
      argument.startsWith("--remotes="),
  );
}

/** The files of the refs a cached query names, so an update in place invalidates it. */
function targetedRefStamps(dirs: GitDirs, args: readonly string[]): string[] {
  const paths = new Set<string>([
    join(dirs.gitDir, "logs", "HEAD"),
    join(dirs.gitDir, "FETCH_HEAD"),
  ]);
  for (const argument of args) {
    for (const name of refNamesOf(argument)) {
      if (name.startsWith("refs/")) {
        paths.add(join(dirs.commonDir, name));
        if (dirs.gitDir !== dirs.commonDir) paths.add(join(dirs.gitDir, name));
        continue;
      }
      if (name === "HEAD" || /^[A-Z_]+$/.test(name)) {
        paths.add(join(dirs.gitDir, name));
        continue;
      }
      for (const prefix of ["refs/heads", "refs/tags", "refs/remotes"]) {
        paths.add(join(dirs.commonDir, prefix, name));
      }
    }
  }
  return [...paths].flatMap(refPathStamps);
}

/** The configuration files a `git config` or `git remote` answer depends on. */
function configStamp(dirs: GitDirs, env: NodeJS.ProcessEnv): string {
  const paths = new Set([
    join(dirs.gitDir, "config"),
    join(dirs.commonDir, "config"),
    join(dirs.gitDir, "config.worktree"),
    join(dirs.gitDir, "commondir"),
  ]);
  const global = env.GIT_CONFIG_GLOBAL;
  if (global !== undefined && global.length > 0) {
    paths.add(global);
  } else {
    const home = env.HOME;
    if (home !== undefined && home.length > 0) paths.add(join(home, ".gitconfig"));
    const xdg = env.XDG_CONFIG_HOME;
    if (xdg !== undefined && xdg.length > 0) paths.add(join(xdg, "git", "config"));
    else if (home !== undefined && home.length > 0) paths.add(join(home, ".config", "git", "config"));
  }
  return [...paths].map(fileStamp).join("\n");
}

/** The refs, HEAD and index a reference answer depends on. */
function refsStamp(
  dirs: GitDirs,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): string {
  const parts = [configStamp(dirs, env)];
  for (const path of [
    join(dirs.gitDir, "HEAD"),
    join(dirs.gitDir, "index"),
    join(dirs.gitDir, "packed-refs"),
    join(dirs.commonDir, "packed-refs"),
    join(dirs.commonDir, "shallow"),
  ]) {
    parts.push(fileStamp(path));
  }
  parts.push(...refDirectoryStamps(dirs));
  // A query that reads every ref, or one of the two listing commands without a
  // pattern, needs the full walk.
  const named = args.some((argument) => refNamesOf(argument).length > 0);
  if (
    ((args[0] === "show-ref" || args[0] === "for-each-ref") && !named) ||
    readsAllRefs(args)
  ) {
    parts.push(...refFilesStamp(join(dirs.commonDir, "refs")));
    if (dirs.gitDir !== dirs.commonDir) {
      parts.push(...refFilesStamp(join(dirs.gitDir, "refs")));
    }
  }
  parts.push(...targetedRefStamps(dirs, args));
  return parts.join("\n");
}

/** Whether an answer only reads configuration, refs or objects, never the work tree. */
function cacheKind(args: readonly string[]): "config" | "refs" | undefined {
  const [command, sub] = args;
  switch (command) {
    case "config":
      return args.some((argument) =>
        argument === "--get" ||
        argument === "--get-all" ||
        argument === "--get-regexp" ||
        argument === "--list" ||
        argument === "-l",
      )
        ? "config"
        : undefined;
    case "remote":
      return sub === undefined || sub === "get-url" || sub === "show" ? "config" : undefined;
    case "symbolic-ref":
      return args.some((argument) => argument.startsWith("refs/")) ? undefined : "refs";
    case "rev-parse":
    case "show-ref":
    case "merge-base":
    case "cat-file":
      return "refs";
    default:
      return undefined;
  }
}

interface CachedAnswer {
  readonly stamp: string;
  readonly result: GitResult;
}

/** How many answers one process keeps; enough for every repository it serves. */
const ANSWER_CACHE_MAX = 512;
const answerCache = new Map<string, CachedAnswer>();

function cacheKey(
  cwd: string,
  args: readonly string[],
  options: GitOptions,
  env: NodeJS.ProcessEnv,
): string {
  return [
    cwd,
    args.join("\0"),
    options.raw === true ? "raw" : "trim",
    ...Object.entries(env)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `${name}=${value ?? ""}`),
  ].join("\0");
}

function remember(key: string, stamp: string, result: GitResult, args: readonly string[]): void {
  if (
    result.err === GIT_NOT_INSTALLED ||
    result.err.includes("printed nothing (output was empty)")
  ) {
    return;
  }
  // A fetch can bring the object without moving what this stamp covers, so a
  // failed lookup is asked again rather than kept.
  if (!result.ok && (args[0] === "cat-file" || args[0] === "rev-parse")) return;
  if (!answerCache.has(key) && answerCache.size >= ANSWER_CACHE_MAX) {
    const oldest = answerCache.keys().next().value;
    if (oldest !== undefined) answerCache.delete(oldest);
  }
  answerCache.set(key, { stamp, result });
}

function runOnce(cwd: string, args: readonly string[], options: GitOptions): GitResult {
  const started = Date.now();
  const env = options.env ?? { ...process.env };
  // The absolute path found now, not the word `git`: a PATH that changed after
  // this process started is not seen by a spawn. Nothing is spawned without it.
  const program = findGit({ ...realGitFinderHost(), env });
  if (program === undefined) return { ok: false, out: "", err: GIT_NOT_INSTALLED };
  const result = Bun.spawnSync({
    // An agent works in these directories: no configured file monitor runs.
    // Hooks and filters stay; they are the repository owner's (ADR 0025 D13).
    cmd: [program, "-C", cwd, "-c", "core.fsmonitor=false", ...plainDiff(args)],
    stdin:
      options.input === undefined
        ? "ignore"
        : typeof options.input === "string"
          ? new TextEncoder().encode(options.input)
          : options.input,
    stdout: "pipe",
    stderr: "pipe",
    env,
    timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...hiddenWindowOptions(),
  });
  if (result.exitedDueToTimeout === true) {
    throw new GitTimeoutError(cwd, args, Date.now() - started);
  }
  return {
    ok: result.exitCode === 0,
    out: options.raw === true ? result.stdout.toString() : result.stdout.toString().trim(),
    err: result.stderr.toString().trim(),
  };
}

/** True when an empty success is also a real answer, not a glitch. */
export function emptyIsSuccess(args: readonly string[]): boolean {
  const [command, sub] = args;
  // A missing remote or branch is a normal empty answer; the caller reports it.
  return command === "ls-remote" || (command === "remote" && sub === "get-url");
}

/**
 * Runs git. The output is trimmed unless `raw` is set; output whose leading or
 * trailing spaces mean something (`status --porcelain`) must be read raw. A
 * command that must print (see `printsOnSuccess`) and exits 0 with nothing is
 * run again; if it never prints, the result is a failure that carries git's
 * stderr and says the output was empty, unless emptiness is a real answer.
 */
export function git(
  cwd: string,
  args: readonly string[],
  rawOrOptions: boolean | GitOptions = false,
): GitResult {
  const options: GitOptions =
    typeof rawOrOptions === "boolean" ? { raw: rawOrOptions } : rawOrOptions;
  const env = options.env ?? process.env;
  const kind = options.input === undefined ? cacheKind(args) : undefined;
  const dirs = kind === undefined ? undefined : gitDirs(cwd);
  const stamp =
    dirs === undefined || kind === undefined
      ? undefined
      : kind === "config"
        ? configStamp(dirs, env)
        : refsStamp(dirs, env, args);
  const key = stamp === undefined ? undefined : cacheKey(cwd, args, options, env);
  if (key !== undefined && stamp !== undefined) {
    const kept = answerCache.get(key);
    if (kept !== undefined && kept.stamp === stamp) return kept.result;
  }
  const finish = (answer: GitResult): GitResult => {
    if (key !== undefined && stamp !== undefined) remember(key, stamp, answer, args);
    return answer;
  };
  let result = runOnce(cwd, args, options);
  if (!printsOnSuccess(args)) return finish(result);
  for (
    let attempt = 1;
    attempt < GIT_EMPTY_ATTEMPTS && result.ok && result.out.trim().length === 0;
    attempt += 1
  ) {
    result = runOnce(cwd, args, options);
  }
  if (result.ok && result.out.trim().length === 0 && !emptyIsSuccess(args)) {
    const note = `git ${args[0] ?? ""} printed nothing (output was empty)`;
    return finish({ ok: false, out: "", err: result.err.length > 0 ? `${result.err}; ${note}` : note });
  }
  return finish(result);
}

/** The commit `ref` names, or undefined when it does not name one. */
export function commitOf(cwd: string, ref: string): string | undefined {
  return revisionOf(cwd, `${ref}^{commit}`);
}

/** The tree `ref` names, or undefined when it does not name one. */
export function treeOf(cwd: string, ref: string): string | undefined {
  return revisionOf(cwd, `${ref}^{tree}`);
}

/**
 * What `git rev-parse --verify --quiet` prints for `ref`, or undefined when the
 * ref does not name an object.
 */
export function revisionOf(cwd: string, ref: string): string | undefined {
  const result = git(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** The commit a work tree has checked out, or undefined when it has none. */
export function headOf(cwd: string): string | undefined {
  const result = git(cwd, ["rev-parse", "HEAD"]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** True when `ancestor` is reachable from `descendant`. */
export function isAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
): boolean {
  return git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
}

/** True when a local branch exists, or the branch on `remote` when one is named. */
export function branchExists(
  cwd: string,
  branch: string,
  remote?: string,
): boolean {
  const ref =
    remote === undefined
      ? `refs/heads/${branch}`
      : `refs/remotes/${remote}/${branch}`;
  return git(cwd, ["show-ref", "--verify", "--quiet", ref]).ok;
}

// The two settings that name a repository's base branch.
export interface BaseSettings {
  // Undefined when the repository has no remote.
  readonly remote?: string | undefined;
  readonly mainBranch: string;
}

// The name a task branch starts from and merges into: `<remote>/<main>`, or
// the local main branch when the repository has no remote.
export function baseName(settings: BaseSettings): string {
  return settings.remote === undefined
    ? settings.mainBranch
    : `${settings.remote}/${settings.mainBranch}`;
}

// The full ref of `baseName`.
export function baseRef(settings: BaseSettings): string {
  return settings.remote === undefined
    ? `refs/heads/${settings.mainBranch}`
    : `refs/remotes/${settings.remote}/${settings.mainBranch}`;
}

// Fetches the remote; a repository with no remote has nothing to fetch, which
// counts as a fetch that worked.
export function fetchRemote(
  cwd: string,
  settings: BaseSettings,
  args: readonly string[] = ["--prune"],
): GitResult {
  if (settings.remote === undefined) return { ok: true, out: "", err: "" };
  return git(cwd, ["fetch", ...args, settings.remote]);
}
