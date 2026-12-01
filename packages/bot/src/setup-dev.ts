/**
 * Setup Dev (ADR 0030 D15): turns on `dev` for one repository through a
 * proposal. The prepared prompt has a bot's agent read the repository and
 * propose a `.operad/dev.json` (the prompt is the `dev` plugin's guide, read
 * through `./setup.ts`); approving the proposal turns the plugins on,
 * writes the file and asks `dev` to register the repository.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { DevError, validateDevSettings } from "@operad-io/dev";
import {
  isMissingFile,
  isRecord,
  messageOf,
  readConfig,
  setPluginEnabled,
  type CommandContext,
  type ObjectStore,
} from "@operad-io/engine";
import { findGit, hiddenWindowOptions, writeFileAtomic } from "@operad-io/engine/platform";
import { BotError, readBots } from "./bot.ts";
import { setupDevPrompt } from "./setup.ts";

/** The plugins `dev` needs, with the package each is enabled from. */
export const SETUP_DEV_PLUGINS: Readonly<Record<string, string>> = {
  dev: "@operad-io/dev",
  shell: "@operad-io/shell",
  pool: "@operad-io/pool",
};

/** The directory under the home where a request to register a repository is left for `dev`. */
export const DEV_REGISTER_DIRECTORY = "dev-register";

/** What a `dev` proposal stores. */
export interface DevChange {
  /** The repository's directory, resolved. */
  readonly repo: string;
  /** The `dev.json` text to write. */
  readonly json: string;
  /** The file's present text; null when there is none. */
  readonly before: string | null;
  /** The plugins that are off now and would be turned on. */
  readonly plugins: readonly string[];
}

const USAGE =
  "usage: operad bot setup-dev <bot> <repository directory> [--work-in branch|worktree] [< dev.json]";

type WorkIn = "branch" | "worktree";

function isWorkIn(value: unknown): value is WorkIn {
  return value === "branch" || value === "worktree";
}

/** The line a bot chat starts with, so a sentence is enough to start Setup Dev. */
export const SETUP_DEV_INSTRUCTION =
  "To set up dev for a repository (Setup Dev), call the operad `command` tool with plugin `bot`, verb `setup-dev`, my bot and the repository's directory and no input: it answers with the steps. Nothing is turned on until I approve the proposal in Pending. When I say \"this folder\" (这个文件夹) and a line beside my message says where I started operad, that path is the directory.";

/** The start options of setup-dev's git calls; windowless on every system. */
export function setupGitOptions(): {
  readonly encoding: "utf8";
  readonly stdio: ["ignore", "pipe", "ignore"];
  readonly windowsHide: boolean;
} {
  return {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    // A console-less process must not open a window for git (ADR 0041 D10).
    windowsHide: true,
  };
}

function git(directory: string, args: readonly string[]): string | undefined {
  const program = findGit();
  if (program === undefined) return undefined;
  try {
    return execFileSync(program, ["-C", directory, ...args], setupGitOptions()).trim();
  } catch {
    return undefined;
  }
}

// The top of the work tree `directory` is in; undefined when there is no git
// program or git says, in English, that the folder is in no work tree. Any other
// refusal (dubious ownership, an unreadable .git, nothing printed) is an error
// carrying git's message: the folder may be a repository.
function toplevelOf(directory: string): string | undefined {
  const program = findGit();
  if (program === undefined) return undefined;
  const result = spawnSync(program, ["-C", directory, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", LANGUAGE: "" },
    ...hiddenWindowOptions(),
  });
  const top = (result.stdout ?? "").trim();
  if (result.status === 0 && top.length > 0) return top;
  const reason = (result.stderr ?? "").trim();
  if (result.status !== 0 && /not a git repository|this operation must be run in a work tree/i.test(reason)) {
    return undefined;
  }
  throw new BotError(`setup-dev: git cannot tell what "${directory}" is: ${reason.length > 0 ? reason : "it printed nothing"}`);
}

function rootOf(path: string): string {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new BotError(`setup-dev: there is no directory "${path}"`);
  }
  const real = realpathSync(path);
  // A folder needs git only to create a task: without the program, or in no
  // repository, it is set up as it is. A subfolder of a repository is refused.
  const top = toplevelOf(real);
  if (top !== undefined && realpathSync(top) !== real) {
    throw new BotError(`setup-dev: "${path}" is inside the git repository at "${top}"; use "${top}" instead`);
  }
  return real;
}

async function registeredPaths(store: ObjectStore): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list("repo", { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      if (typeof object.data.path === "string" && object.data.removed !== true) found.push(object.data.path);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

async function pluginsOff(home: string): Promise<string[]> {
  const enabled: string[] = [];
  try {
    for (const entry of (await readConfig(home)).plugins) {
      if (entry.enabled && entry.name !== undefined) enabled.push(entry.name);
    }
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  return Object.keys(SETUP_DEV_PLUGINS).filter((name) => !enabled.includes(name));
}

/**
 * How the folder's present `dev.json` works: the `workIn` it sets, or
 * `worktree` when it sets none (ADR 0039 D1). Undefined when there is no file
 * or what it says cannot be told.
 */
function presentWorkIn(text: string | null): WorkIn | undefined {
  if (text === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.workIn === undefined) return "worktree";
  return isWorkIn(parsed.workIn) ? parsed.workIn : undefined;
}

/**
 * Refuses a `branch` file `dev` would refuse for running more than one task
 * (ADR 0039 D2), with `dev`'s own line. Which worker to drop is the person's
 * choice, so the counts are not changed here.
 */
/**
 * Refuses a `branch` file `dev` would refuse for running more than one task
 * (ADR 0039 D2). A text with another invalid field must not hide this check, so
 * when full validation stops elsewhere, the branch's own fields are checked.
 */
function refuseManyInBranch(settings: Readonly<Record<string, unknown>>): void {
  const check = (value: Readonly<Record<string, unknown>>): DevError | undefined => {
    try {
      validateDevSettings(value);
      return undefined;
    } catch (error) {
      if (error instanceof DevError && error.field === "workIn") throw new BotError(`setup-dev: ${error.message}`);
      if (!(error instanceof DevError)) throw error;
      return error;
    }
  };
  const found = check(settings);
  if (found === undefined) return;
  const branchFields: Record<string, unknown> = { workIn: "branch" };
  for (const key of ["concurrency", "worker", "workers"]) {
    if (settings[key] !== undefined) branchFields[key] = settings[key];
  }
  check(branchFields);
}

/** Proposes Setup Dev for a repository; nothing is turned on or written. */
export async function proposeDev(
  store: ObjectStore,
  home: string,
  bot: string,
  repoPath: string,
  jsonText: string,
  cwd: string,
  makeProposal: (change: DevChange) => Promise<string>,
  /** The way of working the person asked for in the chat, over what the file or the text says. */
  requested?: WorkIn | undefined,
): Promise<string> {
  if (readBots(home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  const repo = rootOf(isAbsolute(repoPath) ? repoPath : resolve(cwd, repoPath));
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new BotError(`setup-dev: the dev.json text is not JSON: ${messageOf(error)}`);
  }
  if (!isRecord(parsed)) throw new BotError("setup-dev: the dev.json text must be a JSON object");
  // A repository with no remote works on its local main branch: the file names none.
  if ((git(repo, ["remote"]) ?? "").length === 0) delete parsed.remote;
  if ((await registeredPaths(store)).some((path) => resolve(path) === repo)) {
    throw new BotError(`setup-dev: "${repo}" is already registered`);
  }
  const file = join(repo, ".operad", "dev.json");
  let before: string | null = null;
  try {
    before = readFileSync(file, "utf8");
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  // Without a repository the work is done in the folder itself, whatever the file or the text says.
  const noRepository = toplevelOf(repo) === undefined;
  if (noRepository && requested === "worktree") {
    throw new BotError(`setup-dev: "${repo}" has no git, so work can only happen in the folder itself`);
  }
  // A git folder with a dev.json keeps the way it works today, whatever the text says; one that sets none works in separate folders. Only a folder with no dev.json, and one without git, works in a branch. The person's request replaces all of that.
  const fileWay: WorkIn = before === null ? "branch" : (presentWorkIn(before) ?? "worktree");
  const workIn = noRepository ? "branch" : (requested ?? fileWay);
  parsed.workIn = workIn;
  // `branch` runs one task at a time (ADR 0039 D2).
  if (workIn === "branch") delete parsed.concurrency;
  if (workIn === "branch") refuseManyInBranch(parsed);
  return makeProposal({
    repo,
    json: `${JSON.stringify(parsed, null, 2)}\n`,
    before,
    plugins: await pluginsOff(home),
  });
}

/** Turns the plugins on, writes `dev.json` and leaves the request `dev` registers the repository from. */
export async function applyDev(home: string, change: DevChange): Promise<void> {
  const directory = join(change.repo, ".operad");
  mkdirSync(directory, { recursive: true });
  await writeFileAtomic(join(directory, "dev.json"), change.json);
  const requests = join(home, DEV_REGISTER_DIRECTORY);
  mkdirSync(requests, { recursive: true });
  writeFileSync(join(requests, `${randomUUID()}.json`), `${JSON.stringify({ path: change.repo })}\n`);
  // Last, because a change of config.json reloads serve and dev then finds the request.
  for (const name of await pluginsOff(home)) {
    await setPluginEnabled(home, name, true, { optional: SETUP_DEV_PLUGINS });
  }
}

/** The review of a `dev` proposal. */
export function devReview(bot: string, change: DevChange): string {
  const out = [
    `## Setup Dev for ${change.repo}`,
    "",
    `Proposed by bot ${bot}. Approve turns on ${
      change.plugins.length === 0 ? "nothing (dev is already on)" : change.plugins.join(", ")
    }, writes \`.operad/dev.json\` and registers the repository. Reject changes nothing.`,
  ];
  if (change.before !== null) {
    out.push("", "### dev.json now", "", "```json", change.before.trimEnd(), "```");
  }
  out.push("", change.before === null ? "### dev.json" : "### dev.json after", "", "```json", change.json.trimEnd(), "```");
  return out.join("\n");
}

/** Reads a stored change; undefined when it is not one. */
export function devChangeOf(value: unknown): DevChange | undefined {
  if (
    !isRecord(value) ||
    typeof value.repo !== "string" ||
    typeof value.json !== "string" ||
    !(value.before === null || typeof value.before === "string") ||
    !Array.isArray(value.plugins)
  ) {
    return undefined;
  }
  return {
    repo: value.repo,
    json: value.json,
    before: value.before,
    plugins: value.plugins.filter((item): item is string => typeof item === "string"),
  };
}

/** `bot setup-dev <bot> <directory> [--work-in <way>]`: with `dev.json` on stdin it proposes, without it answers the steps. */
export async function runSetupDevCommand(
  ctx: CommandContext,
  argv: readonly string[],
  propose: (bot: string, change: DevChange) => Promise<string>,
): Promise<string> {
  const [bot, repo, flag, requested] = argv;
  if (bot === undefined || repo === undefined) throw new BotError(USAGE);
  if (argv.length > 2 && (argv.length !== 4 || flag !== "--work-in" || !isWorkIn(requested))) {
    throw new BotError(USAGE);
  }
  if (readBots(ctx.home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  const text = (ctx.input ?? "").trim();
  const resolved = isAbsolute(repo) ? repo : resolve(ctx.cwd, repo);
  if (text.length === 0) return setupDevPrompt(ctx.setup, bot, resolved);
  return proposeDev(
    ctx.store,
    ctx.home,
    bot,
    repo,
    text,
    ctx.cwd,
    (change) => propose(bot, change),
    isWorkIn(requested) ? requested : undefined,
  );
}
