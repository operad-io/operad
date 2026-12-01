/**
 * The model list `pi --list-models` prints, kept as a file under the operad
 * home. Reading it is synchronous, but asking pi never is: a stale list starts
 * one background refresh that concurrent readers share, and a reader that
 * needs a list before one exists can wait for that refresh.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isRecord, type HarnessModelCapability, type HarnessModelInfo } from "@operad-io/engine";
import { hiddenWindowOptions, writeJsonAtomic } from "@operad-io/engine/platform";

/** How long `pi --list-models` may take before pi counts as not answering. */
export const PI_LIST_TIMEOUT_MS = 10_000;

/** How old the kept list may get before a read starts a background refresh. */
export const PI_LIST_CACHE_MS = 10 * 60_000;

/** How soon a failed refresh is tried again. */
export const PI_LIST_RETRY_MS = 60_000;

/** How long an answered list waits for the providers' names before it goes on without them. */
export const PI_NAMES_GRACE_MS = 2_000;

const MODEL_LIST_FILE = "model-list.json";
const FAILED_ASK_FILE = "model-list-failed.json";

/** The file under the operad home that says when pi last failed to give its list. */
function failedAskPath(home: string): string {
  return join(home, "harness", "pi", FAILED_ASK_FILE);
}

/** The file under the operad home that keeps pi's model list. */
export function piModelListPath(home: string): string {
  return join(home, "harness", "pi", MODEL_LIST_FILE);
}

/** One row of `pi --list-models`: the model's provider/id and what its columns say. */
export interface PiCatalogueRow {
  /** The provider/id a chat stores. */
  readonly name: string;
  /** A display name, when the table has a name column; pi's registry store names the others. */
  readonly displayName?: string | undefined;
  readonly provider?: string | undefined;
  readonly window?: number | undefined;
  readonly capabilities?: readonly HarnessModelCapability[] | undefined;
}

/** A human token count from pi's table (`400K`, `1M`, `1.5M`) as a whole number. */
export function parsePiTokenCount(value: string | undefined): number | undefined {
  const found = value === undefined ? null : /^(\d+(?:\.\d+)?)([KM])?$/i.exec(value);
  if (found === null) return undefined;
  const count = Number(found[1]);
  const unit = found[2]?.toUpperCase();
  if (!Number.isFinite(count) || count <= 0) return undefined;
  const tokens = unit === "M" ? count * 1_000_000 : unit === "K" ? count * 1_000 : count;
  return Math.round(tokens);
}

const CAPABILITY_COLUMNS: readonly [string, HarnessModelCapability][] = [
  ["thinking", "reasoning"],
  ["images", "vision"],
  ["tools", "tools"],
  ["web", "web"],
];

/** The rows of `pi --list-models`, with every column whose header names it. */
export function parsePiCatalogueModels(output: string): readonly PiCatalogueRow[] {
  const found: PiCatalogueRow[] = [];
  const names = new Set<string>();
  let header: readonly string[] | undefined;
  for (const line of output.split("\n")) {
    const cells = line.trim().split(/\s+/);
    const providerAt = cells.indexOf("provider");
    const modelAt = cells.indexOf("model");
    if (providerAt >= 0 && modelAt >= 0) {
      header = cells.map((cell) => cell.toLowerCase());
      continue;
    }
    if (header === undefined) continue;
    const at = (name: string): number => header?.indexOf(name) ?? -1;
    const provider = cells[at("provider")] ?? cells[0];
    const id = cells[at("model")] ?? cells[1];
    if (provider === undefined || id === undefined || provider.length === 0 || id.length === 0) continue;
    const name = `${provider}/${id}`;
    if (names.has(name)) continue;
    names.add(name);
    const contextColumn = at("context");
    const window = parsePiTokenCount(contextColumn >= 0 ? cells[contextColumn] : cells[2]);
    const displayName = at("name") >= 0 ? cells[at("name")] : undefined;
    const capabilities: HarnessModelCapability[] = [];
    for (const [column, capability] of CAPABILITY_COLUMNS) {
      const value = at(column) >= 0 ? cells[at(column)]?.toLowerCase() : undefined;
      if (value === "yes" || value === "true" || value === "1") capabilities.push(capability);
    }
    found.push({
      name,
      ...(displayName === undefined || displayName.length === 0 ? {} : { displayName }),
      provider,
      ...(window === undefined ? {} : { window }),
      ...(capabilities.length === 0 ? {} : { capabilities }),
    });
  }
  return found;
}

/** The rows of `pi --list-models`: provider/id, and the context column when it is a token count. */
export function parsePiCatalogueRows(output: string): readonly PiCatalogueRow[] {
  return parsePiCatalogueModels(output).map((row) =>
    row.window === undefined ? { name: row.name } : { name: row.name, window: row.window },
  );
}

/**
 * The rows of `pi --list-models` as provider/id: the first two columns of each
 * row after the header row. Anything that is not such a row is skipped.
 */
export function parsePiCatalogue(output: string): readonly string[] {
  return parsePiCatalogueModels(output).map((row) => row.name);
}

/** What the providers child is started with, as one argument. */
export interface ProviderNamesStart {
  /** The operad home, where operad's own pi may be installed. */
  readonly home: string;
  /** The pi command or package path the settings name. */
  readonly command: string;
  /** The cwd a relative pi command is resolved from. */
  readonly cwd: string;
  /** Absent when pi finds the file in its own folder. */
  readonly modelsPath?: string | undefined;
}

/** How the display names of pi's providers are asked for. */
export interface ProviderNamesAsk {
  /** The program, to which the JSON of a `ProviderNamesStart` is added. */
  readonly program: readonly string[];
  /** The pi command or package path the settings name. */
  readonly command: string;
}

/**
 * The display name of each provider in the providers child's answer, by id. A
 * name that two providers share is followed by the id, so they stay apart. An
 * answer of another shape is undefined.
 */
export function parseProviderNames(output: string): Readonly<Record<string, string>> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(output.trim().split("\n").at(-1) ?? "");
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !Array.isArray(value["providers"])) return undefined;
  const found: { readonly id: string; readonly name: string }[] = [];
  for (const raw of value["providers"]) {
    if (!isRecord(raw)) continue;
    const id = raw["id"];
    const name = raw["name"];
    if (typeof id === "string" && id !== "" && typeof name === "string" && name !== "") found.push({ id, name });
  }
  return Object.fromEntries(
    found.map(({ id, name }) => {
      const shared = found.some((other) => other.name === name && other.id !== id);
      return [id, shared ? `${name} (${id})` : name];
    }),
  );
}

/** What a file under the home holds: when it was read, the rows and their windows. */
interface KeptList {
  readonly at: number;
  readonly list: readonly string[];
  readonly windows?: Readonly<Record<string, number>> | undefined;
  readonly info?: Readonly<Record<string, HarnessModelInfo>> | undefined;
  /** Each provider's display name, by id. */
  readonly providers?: Readonly<Record<string, string>> | undefined;
}

/** Where the list comes from and what a refresh may use. */
export interface PiModelListOptions {
  readonly home: string;
  readonly command: string;
  /** What goes before pi's own arguments, as `PiInstall.args` has it. */
  readonly commandArgs?: readonly string[] | undefined;
  readonly now: () => number;
  readonly timeoutMs?: number | undefined;
  /** How long an answered list waits for the names; defaults to `PI_NAMES_GRACE_MS`. */
  readonly namesGraceMs?: number | undefined;
  readonly log?: ((message: string) => void) | undefined;
  /** pi's credentials file; a list asked for before it last changed is stale. */
  readonly authPath?: string | undefined;
  /** pi's registry store, beside its models file; the display names come from it. */
  readonly registryPath?: string | undefined;
  /** A store in the credentials file's folder; it fills only what `registryPath` leaves out. */
  readonly authRegistryPath?: string | undefined;
  /** Test seam: reads a file as text; defaults to `readFileSync(path, "utf8")`. */
  readonly readFile?: ((path: string) => string) | undefined;
  /** The files pi is made to read; absent when pi's own folder holds them. */
  readonly files?: PiListFiles | undefined;
  /** Asked beside each list; absent leaves each provider as its id. */
  readonly providerNames?: ProviderNamesAsk | undefined;
}

/** What `pi --list-models` reads when pi's own folder is not where they are. */
export interface PiListFiles {
  /** pi's own agent folder, which holds its settings and extensions. */
  readonly agentDir: string;
  readonly authPath: string;
  readonly modelsPath: string;
}

interface KeptRead {
  readonly at: number;
  readonly list: readonly string[];
  readonly windows?: Readonly<Record<string, number>> | undefined;
  readonly info?: Readonly<Record<string, HarnessModelInfo>> | undefined;
  readonly providers?: Readonly<Record<string, string>> | undefined;
}

const MODEL_CAPABILITY_ORDER = ["vision", "reasoning", "tools", "web"] as const;

function readCapabilities(value: unknown): readonly HarnessModelCapability[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: HarnessModelCapability[] = [];
  for (const item of value) {
    if (item === "vision" || item === "reasoning" || item === "tools" || item === "web") found.push(item);
  }
  return found.length === 0 ? undefined : found;
}

function readProviders(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const found = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
  );
  return found.length === 0 ? undefined : Object.fromEntries(found);
}

function readInfo(value: unknown): Readonly<Record<string, HarnessModelInfo>> | undefined {
  if (!isRecord(value)) return undefined;
  const info: Record<string, HarnessModelInfo> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    const name = raw["name"];
    const provider = raw["provider"];
    const window = raw["window"];
    const capabilities = readCapabilities(raw["capabilities"]);
    info[id] = {
      id,
      ...(typeof name === "string" && name.length > 0 ? { name } : {}),
      ...(typeof provider === "string" && provider.length > 0 ? { provider } : {}),
      ...(typeof window === "number" && Number.isInteger(window) && window > 0 ? { window } : {}),
      ...(capabilities === undefined ? {} : { capabilities }),
    };
  }
  return Object.keys(info).length === 0 ? undefined : info;
}

/**
 * What pi's registry store says about each model, by provider/id. A model's
 * `name`, `reasoning` and its `input` list are the registry's own fields;
 * nothing is guessed when one is absent.
 */
export function parsePiRegistry(value: unknown): Readonly<Record<string, HarnessModelInfo>> {
  const info: Record<string, HarnessModelInfo> = {};
  const add = (providerId: string, raw: unknown): void => {
    if (!isRecord(raw)) return;
    const id = raw["id"];
    if (typeof id !== "string" || id.length === 0) return;
    const provider =
      typeof raw["provider"] === "string" && raw["provider"].length > 0 ? raw["provider"] : providerId;
    if (provider.length === 0) return;
    const name = raw["name"];
    const window = raw["contextWindow"];
    const capabilities: HarnessModelCapability[] = [];
    const input = raw["input"];
    if (Array.isArray(input) && input.includes("image")) capabilities.push("vision");
    if (raw["reasoning"] === true) capabilities.push("reasoning");
    const key = `${provider}/${id}`;
    info[key] = {
      id: key,
      ...(typeof name === "string" && name.length > 0 ? { name } : {}),
      provider,
      ...(typeof window === "number" && Number.isInteger(window) && window > 0 ? { window } : {}),
      ...(capabilities.length === 0 ? {} : { capabilities }),
    };
  };
  if (!isRecord(value)) return info;
  const providers = isRecord(value["providers"]) ? value["providers"] : value;
  for (const [providerId, raw] of Object.entries(providers)) {
    if (!isRecord(raw)) continue;
    const models = raw["models"];
    if (!Array.isArray(models)) continue;
    for (const model of models) add(providerId, model);
  }
  return info;
}

interface RegistryCache {
  readonly mtimeMs: number;
  readonly size: number;
  readonly info: Readonly<Record<string, HarnessModelInfo>>;
}

const registryCache = new Map<string, RegistryCache>();

function readText(options: PiModelListOptions, path: string): string {
  return (options.readFile ?? ((file: string) => readFileSync(file, "utf8")))(path);
}

function registryOf(
  options: PiModelListOptions,
  path: string | undefined,
): Readonly<Record<string, HarnessModelInfo>> {
  if (path === undefined) return {};
  try {
    const stat = statSync(path);
    const kept = registryCache.get(path);
    if (kept !== undefined && kept.mtimeMs === stat.mtimeMs && kept.size === stat.size) {
      return kept.info;
    }
    const info = parsePiRegistry(JSON.parse(readText(options, path)));
    registryCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, info });
    return info;
  } catch {
    registryCache.delete(path);
    return {};
  }
}

function mergeInfo(base: HarnessModelInfo | undefined, found: HarnessModelInfo): HarnessModelInfo {
  const capabilities = new Set<HarnessModelCapability>([
    ...(base?.capabilities ?? []),
    ...(found.capabilities ?? []),
  ]);
  return {
    id: found.id,
    ...(found.name !== undefined || base?.name !== undefined
      ? { name: found.name ?? base?.name }
      : {}),
    ...(found.provider !== undefined || base?.provider !== undefined
      ? { provider: found.provider ?? base?.provider }
      : {}),
    ...(found.window !== undefined || base?.window !== undefined
      ? { window: found.window ?? base?.window }
      : {}),
    ...(capabilities.size === 0
      ? {}
      : { capabilities: MODEL_CAPABILITY_ORDER.filter((capability) => capabilities.has(capability)) }),
  };
}

function keptOf(value: unknown): KeptList | undefined {
  if (!isRecord(value)) return undefined;
  const at = value["at"];
  const list = value["list"];
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return undefined;
  if (!Array.isArray(list)) return undefined;
  if (!list.every((item): item is string => typeof item === "string")) return undefined;
  const windows: Record<string, number> = {};
  const raw = value["windows"];
  if (isRecord(raw)) {
    for (const [name, window] of Object.entries(raw)) {
      if (typeof window === "number" && Number.isInteger(window) && window > 0) windows[name] = window;
    }
  }
  const info = readInfo(value["info"]);
  const providers = readProviders(value["providers"]);
  return {
    at,
    list,
    ...(providers === undefined ? {} : { providers }),
    ...(Object.keys(windows).length === 0 ? {} : { windows }),
    ...(info === undefined ? {} : { info }),
  };
}

/** The list the home keeps for this command, or undefined when there is none. */
export function readPiModelList(options: PiModelListOptions): KeptRead | undefined {
  try {
    const value: unknown = JSON.parse(readText(options, piModelListPath(options.home)));
    const kept = keptOf(value);
    return kept === undefined
      ? undefined
      : {
          at: kept.at,
          list: kept.list,
          ...(kept.windows === undefined ? {} : { windows: kept.windows }),
          ...(kept.info === undefined ? {} : { info: kept.info }),
          ...(kept.providers === undefined ? {} : { providers: kept.providers }),
        };
  } catch {
    return undefined;
  }
}

/** The running ask of each key, with the time its question was put. */
const refreshing = new Map<string, { readonly at: number; readonly done: Promise<readonly string[]> }>();
const failedAt = new Map<string, number>();
const failedLogged = new Set<string>();
/** When this process last got an empty list from pi, by key. */
const emptyAt = new Map<string, number>();

function keyOf(options: PiModelListOptions): string {
  return [options.home, ...argvOf(options)].join("\u0000");
}

/** pi's command and what goes before its own arguments. */
function argvOf(options: PiModelListOptions): string[] {
  return [options.command, ...(options.commandArgs ?? [])];
}

function unref(timer: unknown): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref(): void }).unref();
  }
}

async function textOf(stream: unknown): Promise<string> {
  return stream instanceof ReadableStream ? await new Response(stream).text() : "";
}

const RELINK_ATTEMPTS = 5;

function leadsTo(at: string, target: string): boolean {
  try {
    return readlinkSync(at) === target;
  } catch {
    // Nothing is there, or it is not a link.
    return false;
  }
}

/**
 * Makes `at` a link to `target`; a link that already leads there stays. Another
 * process may be doing the same in this folder, so a name taken between the
 * removal and the link is looked at again. `link` is a test seam.
 */
export function relink(
  target: string,
  at: string,
  link: (target: string, at: string) => void = symlinkSync,
): void {
  for (let attempt = 1; !leadsTo(at, target); attempt += 1) {
    // Removes a link or what pi made here, never what a link leads to.
    rmSync(at, { recursive: true, force: true });
    try {
      link(target, at);
      return;
    } catch (error) {
      const taken = error instanceof Error && "code" in error && error.code === "EEXIST";
      if (!taken || attempt >= RELINK_ATTEMPTS) throw error;
    }
  }
}

/**
 * pi has no option for its credentials file, only for the folder it reads
 * everything from (`PI_CODING_AGENT_DIR`). This makes such a folder under the
 * operad home: links to what pi's own folder holds, with the credentials file,
 * the models file and the registry store beside it replaced by the configured
 * ones. pi locks and writes a linked file as the file it leads to, and creates
 * a missing one there. Locks in pi's own folder are not linked, and a link
 * whose entry has left that folder is removed.
 */
function listAgentDir(home: string, files: PiListFiles): string {
  const dir = join(home, "harness", "pi", "list-agent");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const configured: Readonly<Record<string, string>> = {
    "auth.json": files.authPath,
    "models.json": files.modelsPath,
    "models-store.json": join(dirname(files.modelsPath), "models-store.json"),
  };
  const own = existsSync(files.agentDir) ? readdirSync(files.agentDir) : [];
  const shared = new Set(
    own.filter((name) => !name.endsWith(".lock") && !Object.hasOwn(configured, name)),
  );
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Only links are operad's to remove; a lock pi holds here is a folder.
    const wanted = shared.has(entry.name) || Object.hasOwn(configured, entry.name);
    if (entry.isSymbolicLink() && !wanted) rmSync(join(dir, entry.name), { force: true });
  }
  for (const name of shared) relink(join(files.agentDir, name), join(dir, name));
  for (const [name, target] of Object.entries(configured)) {
    // Writing through a link to a missing file needs the file's folder.
    if (existsSync(dirname(target))) relink(target, join(dir, name));
    else rmSync(join(dir, name), { force: true });
  }
  return dir;
}

/**
 * Runs one short child to its end, within the list's time limit. Undefined means
 * it could not start, failed, was killed, or answered with an error.
 */
async function answerOf(
  options: PiModelListOptions,
  argv: readonly string[],
  env?: Record<string, string | undefined>,
): Promise<{ readonly out: string; readonly err: string } | undefined> {
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([...argv], {
      env: env ?? process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      ...hiddenWindowOptions(),
    });
  } catch {
    return undefined;
  }
  // A refresh from a short command must not keep that command alive.
  child.unref();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, options.timeoutMs ?? PI_LIST_TIMEOUT_MS);
  unref(timer);
  try {
    const [out, err, exitCode] = await Promise.all([
      textOf(child.stdout),
      textOf(child.stderr),
      child.exited,
    ]);
    return timedOut || exitCode !== 0 ? undefined : { out, err };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

/** Asks pi once. Undefined means it failed, was killed, or answered with an error. */
async function probe(options: PiModelListOptions): Promise<readonly PiCatalogueRow[] | undefined> {
  let env: Record<string, string | undefined> | undefined;
  try {
    env =
      options.files === undefined
        ? undefined
        : { ...process.env, PI_CODING_AGENT_DIR: listAgentDir(options.home, options.files) };
  } catch {
    return undefined;
  }
  const answer = await answerOf(options, [...argvOf(options), "--list-models"], env);
  if (answer === undefined) return undefined;
  return parsePiCatalogueModels(answer.out.trim() === "" ? answer.err : answer.out);
}

/** Asks once for the providers' display names; undefined when they cannot be told. */
async function askProviderNames(
  options: PiModelListOptions,
): Promise<Readonly<Record<string, string>> | undefined> {
  const ask = options.providerNames;
  if (ask === undefined) return undefined;
  const start: ProviderNamesStart = {
    home: options.home,
    command: ask.command,
    cwd: process.cwd(),
    modelsPath: options.files?.modelsPath,
  };
  const answer = await answerOf(options, [...ask.program, JSON.stringify(start)]);
  return answer === undefined ? undefined : parseProviderNames(answer.out);
}

async function writeKept(
  options: PiModelListOptions,
  rows: readonly PiCatalogueRow[],
  at: number,
  providers: Readonly<Record<string, string>> | undefined,
): Promise<void> {
  const path = piModelListPath(options.home);
  const windows: Record<string, number> = {};
  const info: Record<string, HarnessModelInfo> = {};
  for (const row of rows) {
    if (row.window !== undefined) windows[row.name] = row.window;
    info[row.name] = {
      id: row.name,
      ...(row.displayName === undefined ? {} : { name: row.displayName }),
      ...(row.provider === undefined ? {} : { provider: row.provider }),
      ...(row.window === undefined ? {} : { window: row.window }),
      ...(row.capabilities === undefined ? {} : { capabilities: row.capabilities }),
    };
  }
  const kept: KeptList = {
    at,
    list: rows.map((row) => row.name),
    ...(Object.keys(windows).length === 0 ? {} : { windows }),
    ...(Object.keys(info).length === 0 ? {} : { info }),
    ...(providers === undefined ? {} : { providers }),
  };
  await writeJsonAtomic(path, kept);
}

/** Whether pi's credentials file changed after the kept list was asked for. */
function authChanged(options: PiModelListOptions, at: number): boolean {
  if (options.authPath === undefined) return false;
  try {
    return statSync(options.authPath).mtimeMs > at;
  } catch {
    return false;
  }
}

/**
 * Whether the kept list is known to be wrong whatever its age: it is empty, or
 * the credentials changed after it was asked for. An empty answer this process
 * got itself is not asked again before `PI_LIST_RETRY_MS` passes, so a pi that
 * nobody signed in to is not started by every read.
 */
function outdated(options: PiModelListOptions, known: KeptRead): boolean {
  if (authChanged(options, known.at)) return true;
  if (known.list.length > 0) return false;
  const asked = emptyAt.get(keyOf(options));
  return asked === undefined || options.now() - asked >= PI_LIST_RETRY_MS;
}

/** Records for other processes that the question put at `at` got no list. */
async function writeFailedAsk(options: PiModelListOptions, at: number): Promise<void> {
  await writeJsonAtomic(failedAskPath(options.home), { at, command: argvOf(options) }).catch(() => undefined);
}

/**
 * Whether an ask of this command has failed that was made after the kept list
 * and after the credentials last changed.
 */
function failedSince(options: PiModelListOptions, known: KeptRead): boolean {
  try {
    const value: unknown = JSON.parse(readFileSync(failedAskPath(options.home), "utf8"));
    if (!isRecord(value)) return false;
    const at = value["at"];
    return (
      typeof at === "number" &&
      JSON.stringify(value["command"]) === JSON.stringify(argvOf(options)) &&
      at >= known.at &&
      !authChanged(options, at)
    );
  } catch {
    return false;
  }
}

/** The names, or undefined once the grace has passed without them. */
async function withinGrace<T>(names: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    unref(timer);
  });
  try {
    return await Promise.race([names, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Adds names that came late to the list asked for at `at`, if that is still the kept one. */
async function addProviderNames(
  options: PiModelListOptions,
  at: number,
  providers: Readonly<Record<string, string>>,
): Promise<void> {
  const known = readPiModelList(options);
  if (known?.at !== at) return;
  await writeJsonAtomic(piModelListPath(options.home), { ...known, providers });
}

/**
 * Asks pi for its list in the background. Concurrent callers share one ask,
 * except that a caller who comes after the credentials changed does not take the
 * answer to an older question: another ask follows it. A failed or timed-out ask
 * keeps the previous file and is not tried again until `PI_LIST_RETRY_MS`
 * passes. It is logged once until an ask succeeds. The providers' names are asked
 * beside the list; an answered list waits for them `PI_NAMES_GRACE_MS` at most,
 * and later names are added to the kept file.
 */
export function refreshPiModelList(options: PiModelListOptions): Promise<readonly string[]> {
  const key = keyOf(options);
  const pending = refreshing.get(key);
  if (pending !== undefined) {
    if (!authChanged(options, pending.at)) return pending.done;
    return pending.done.then(() => refreshPiModelList(options));
  }
  const failed = failedAt.get(key);
  if (failed !== undefined && options.now() - failed < PI_LIST_RETRY_MS) {
    return Promise.resolve(readPiModelList(options)?.list ?? []);
  }
  // The list is as old as the question: a sign-in made while pi answers is later.
  const at = options.now();
  const names = askProviderNames(options);
  const done = probe(options)
    .then(async (rows) => {
      if (rows === undefined) {
        failedAt.set(key, options.now());
        await writeFailedAsk(options, at);
        if (!failedLogged.has(key)) {
          failedLogged.add(key);
          options.log?.(
            `pi: \`${argvOf(options).join(" ")} --list-models\` did not answer; the kept model list is used until a later refresh`,
          );
        }
        return readPiModelList(options)?.list ?? [];
      }
      failedAt.delete(key);
      failedLogged.delete(key);
      if (rows.length === 0) emptyAt.set(key, options.now());
      else emptyAt.delete(key);
      const providers = await withinGrace(names, options.namesGraceMs ?? PI_NAMES_GRACE_MS);
      // Names that could not be read again are kept as they were.
      const named = providers ?? readPiModelList(options)?.providers;
      await writeKept(options, rows, at, named).catch(() => undefined);
      if (providers === undefined) {
        void names
          .then((late) => (late === undefined ? undefined : addProviderNames(options, at, late)))
          .catch(() => undefined);
      }
      return rows.map((row) => row.name);
    })
    .finally(() => {
      refreshing.delete(key);
    });
  refreshing.set(key, { at, done });
  return done;
}

/**
 * The kept list, starting a background refresh when it is old enough, empty, or
 * older than the credentials. This never waits for pi: a missing list is empty
 * and a refresh fills it later.
 */
export function piModelList(
  options: PiModelListOptions,
  known: KeptRead | null = readPiModelList(options) ?? null,
): readonly string[] {
  if (known !== null && options.now() - known.at < PI_LIST_CACHE_MS && !outdated(options, known)) {
    return known.list;
  }
  void refreshPiModelList(options).catch(() => undefined);
  return known?.list ?? [];
}

/**
 * The kept list, waiting for one refresh when there is none yet, or when the
 * kept one is empty or older than the credentials. Any other list is returned at
 * once; an old one starts its refresh in the background and the kept rows answer
 * meanwhile. So do the rows of a list older than the credentials, once an ask
 * made after they changed has failed.
 */
export async function piModelListReady(
  options: PiModelListOptions,
  known: KeptRead | null = readPiModelList(options) ?? null,
): Promise<readonly string[]> {
  if (known !== null) {
    const old = outdated(options, known);
    if (!old || (known.list.length > 0 && failedSince(options, known))) {
      if (old || options.now() - known.at >= PI_LIST_CACHE_MS) {
        void refreshPiModelList(options).catch(() => undefined);
      }
      return known.list;
    }
  }
  return await refreshPiModelList(options);
}

/** The context windows of the kept model list, by provider/id; empty when none are kept. */
export function piModelWindows(
  options: PiModelListOptions,
  known: KeptRead | null = readPiModelList(options) ?? null,
): Readonly<Record<string, number>> {
  return known?.windows ?? {};
}

/**
 * What the kept model list and pi's registry say about each model, by
 * provider/id; the kept list wins where both know a field. A model's `provider`
 * is its display name when the kept list has one, else its id. Empty when
 * neither knows any model.
 */
export function piModelInfo(
  options: PiModelListOptions,
  known: KeptRead | null = readPiModelList(options) ?? null,
): Readonly<Record<string, HarnessModelInfo>> {
  const kept = known?.info ?? {};
  const info: Record<string, HarnessModelInfo> = {};
  for (const path of [options.authRegistryPath, options.registryPath]) {
    for (const [id, model] of Object.entries(registryOf(options, path))) {
      info[id] = mergeInfo(info[id], model);
    }
  }
  for (const [id, model] of Object.entries(kept)) info[id] = mergeInfo(info[id], { ...model, id });
  const names = new Map(Object.entries(known?.providers ?? {}));
  for (const [id, model] of Object.entries(info)) {
    const name = model.provider === undefined ? undefined : names.get(model.provider);
    if (name !== undefined) info[id] = { ...model, provider: name };
  }
  return info;
}
