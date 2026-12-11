/** The operad home config: JSON, read by the kernel, never by a plugin kind. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { defaultOperadHome } from "../plugin/home.ts";
import { MAX_ASK_GRACE_SECS } from "../plugin/types.ts";
import {
  withLockFile,
  writeJsonAtomic,
  type AsyncAtomicWriteOptions,
  type LockFileOptions,
} from "../platform/index.ts";
import {
  openLog,
  type LogBackend,
  type LogBackendOptions,
} from "../log/index.ts";
import { SQLITE_FILE_NAME } from "../log/sqlite.ts";
import { isMissingFile, isRecord } from "../util.ts";

/** The storage backend the log uses. */
export type StoreBackend = "sqlite";

/** Where the log lives: the sqlite file. */
export interface StoreConfig {
  readonly backend: StoreBackend;
  readonly path: string;
}

/** One plugin listed in `config.json`, with its options. */
export interface PluginConfigEntry {
  /** The name the config keyed the plugin by, when it keyed one. */
  readonly name: string | undefined;
  /** The module name or path to import. */
  readonly module: string;
  readonly enabled: boolean;
  /** The raw section handed to the plugin's settings schema. */
  readonly settings: unknown;
}

/** The HTTP interface `serve` exposes, if it is enabled. */
export interface HttpConfig {
  readonly enabled: boolean;
  readonly port: number;
  /** IP literals to listen on; defaults to loopback only. */
  readonly listen: readonly string[];
}

/** The HTTP defaults: on, port 8765, loopback only. */
export const DEFAULT_HTTP: HttpConfig = {
  enabled: true,
  port: 8765,
  listen: ["127.0.0.1"],
};

/** What can start a notification. */
export type NotifyTrigger = "waiting";

/** The command `serve` runs when something waits for a person. */
export interface NotifyConfig {
  /** A shell line, or null for no notifications. */
  readonly command: string | null;
  readonly on: readonly NotifyTrigger[];
}

/** The notify defaults: no command, and the one trigger there is. */
export const DEFAULT_NOTIFY: NotifyConfig = {
  command: null,
  on: ["waiting"],
};

/** What the MCP channel sends a block for. */
export type ChannelNotifyKind = "waiting" | "ended" | "loop" | "changes";

/** The kinds `mcp.channel.notify` accepts. */
export const CHANNEL_NOTIFY_KINDS: readonly ChannelNotifyKind[] = [
  "waiting",
  "ended",
  "loop",
  "changes",
];

/** When the MCP channel sends a block. */
export interface McpChannelConfig {
  /** `changes` sends every state change, as well as what else is listed. */
  readonly notify: readonly ChannelNotifyKind[];
  /** How many times in a row an object reaches one state before a loop block. */
  readonly loopAfter: number;
  /** The repositories whose objects send a block; absent means every repository. */
  readonly repos?: readonly string[] | undefined;
}

/** The channel defaults: waits, ends and loops of three. */
export const DEFAULT_MCP_CHANNEL: McpChannelConfig = {
  notify: ["waiting", "ended", "loop"],
  loopAfter: 3,
};

/** The actions the MCP server may run for a lead. */
export interface McpConfig {
  /** When the channel sends a block. */
  readonly channel: McpChannelConfig;
  /** Actions named `<plugin>:<action>`; every other action is the owner's. */
  readonly actions: readonly string[];
  /** Allowed actions that also need this extra confirmation to run. */
  readonly confirmActions: readonly string[];
  /** Open questions a lead may answer: `*`, a flow, an object key or an object type. */
  readonly answers: readonly string[];
}

/** The MCP defaults: the channel defaults and no allowed action. A distribution writes the actions it allows into the config. */
export const DEFAULT_MCP: McpConfig = {
  channel: DEFAULT_MCP_CHANNEL,
  actions: [],
  confirmActions: [],
  answers: [],
};

/** How long `ctx.ask` waits for an answer unless something narrower says. */
export interface AskConfig {
  readonly graceSecs: number;
}

/** The ask defaults: ten minutes. */
export const DEFAULT_ASK: AskConfig = { graceSecs: 600 };

/** The keys of `$OPERAD_HOME/config.json` the kernel reads. */
export interface OperadConfig {
  readonly plugins: readonly PluginConfigEntry[];
  readonly store: StoreConfig;
  readonly http: HttpConfig;
  readonly notify: NotifyConfig;
  readonly mcp: McpConfig;
  readonly ask: AskConfig;
}

/** A config file is not usable; the message names the file and the field. */
export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

export function configPath(home: string): string {
  return join(home, "config.json");
}

/** The default config for a home: sqlite at `<home>/store/log.sqlite`, no plugin and no allowed action. */
export function defaultConfig(home: string): OperadConfig {
  return {
    plugins: [],
    store: { backend: "sqlite", path: join(home, "store", SQLITE_FILE_NAME) },
    http: DEFAULT_HTTP,
    notify: DEFAULT_NOTIFY,
    mcp: DEFAULT_MCP,
    ask: DEFAULT_ASK,
  };
}

/** The directory a backend keeps its files in. */
export function storeRootOf(config: OperadConfig): string {
  return dirname(config.store.path);
}

function readPlugins(value: unknown, file: string): readonly PluginConfigEntry[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    if (
      !value.every(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    ) {
      throw new ConfigError(
        `${file}: plugins: must be an object of plugin options or an array of module names`,
      );
    }
    return value.map((module) => ({
      name: undefined,
      module: module,
      enabled: true,
      settings: {},
    }));
  }
  if (!isRecord(value)) {
    throw new ConfigError(
      `${file}: plugins: must be an object of plugin options or an array of module names`,
    );
  }

  const entries: PluginConfigEntry[] = [];
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw === "string") {
      if (raw.trim().length === 0) {
        throw new ConfigError(`${file}: plugins.${name}: must be a non-empty module name or path`);
      }
      entries.push({ name, module: raw, enabled: true, settings: {} });
      continue;
    }
    if (!isRecord(raw)) {
      throw new ConfigError(
        `${file}: plugins.${name}: must be a module name or an object of options`,
      );
    }
    const module = raw.module;
    if (
      module !== undefined &&
      (typeof module !== "string" || module.trim().length === 0)
    ) {
      throw new ConfigError(`${file}: plugins.${name}.module: must be a non-empty string`);
    }
    const enabled = raw.enabled;
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw new ConfigError(`${file}: plugins.${name}.enabled: must be a boolean`);
    }
    entries.push({
      name,
      module: module ?? name,
      enabled: enabled !== false,
      settings: raw.settings === undefined ? {} : raw.settings,
    });
  }
  return entries;
}

function readHttp(value: unknown, file: string): HttpConfig {
  if (value === undefined) return DEFAULT_HTTP;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: http: must be an object`);
  }

  const enabled = value.enabled;
  if (enabled !== undefined && typeof enabled !== "boolean") {
    throw new ConfigError(`${file}: http.enabled: must be a boolean`);
  }

  const port = value.port;
  if (
    port !== undefined &&
    (typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 0 ||
      port > 65_535)
  ) {
    throw new ConfigError(`${file}: http.port: must be an integer from 0 to 65535`);
  }

  const listen = value.listen;
  if (listen !== undefined) {
    if (
      !Array.isArray(listen) ||
      !listen.every(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
    ) {
      throw new ConfigError(`${file}: http.listen: must be an array of IP addresses`);
    }
  }

  return {
    enabled: enabled === undefined ? DEFAULT_HTTP.enabled : enabled,
    port: port === undefined ? DEFAULT_HTTP.port : port,
    listen: listen === undefined ? DEFAULT_HTTP.listen : listen,
  };
}

function readAsk(value: unknown, file: string): AskConfig {
  if (value === undefined) return DEFAULT_ASK;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: ask: must be an object`);
  }
  const graceSecs = value.graceSecs;
  if (
    graceSecs !== undefined &&
    (typeof graceSecs !== "number" ||
      !Number.isFinite(graceSecs) ||
      graceSecs < 0 ||
      graceSecs > MAX_ASK_GRACE_SECS)
  ) {
    throw new ConfigError(
      `${file}: ask.graceSecs: must be a number of seconds from 0 to ${MAX_ASK_GRACE_SECS}`,
    );
  }
  return { graceSecs: graceSecs ?? DEFAULT_ASK.graceSecs };
}

function readNotify(value: unknown, file: string): NotifyConfig {
  if (value === undefined) return DEFAULT_NOTIFY;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: notify: must be an object`);
  }
  const command = value.command;
  if (
    command !== undefined &&
    command !== null &&
    (typeof command !== "string" || command.trim().length === 0)
  ) {
    throw new ConfigError(
      `${file}: notify.command: must be a non-empty string or null`,
    );
  }
  const on = value.on;
  if (
    on !== undefined &&
    (!Array.isArray(on) || !on.every((entry) => entry === "waiting"))
  ) {
    throw new ConfigError(`${file}: notify.on: must be an array of "waiting"`);
  }
  return {
    command: command ?? null,
    on: on === undefined ? DEFAULT_NOTIFY.on : [...new Set(on as NotifyTrigger[])],
  };
}

function readMcp(value: unknown, file: string): McpConfig {
  if (value === undefined) return DEFAULT_MCP;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: mcp: must be an object`);
  }
  const readNames = (name: "actions" | "confirmActions" | "answers"): readonly string[] => {
    const raw = value[name];
    if (raw === undefined) return DEFAULT_MCP[name];
    if (
      !Array.isArray(raw) ||
      !raw.every((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    ) {
      throw new ConfigError(
        name === "answers"
          ? `${file}: mcp.answers: must be an array of question scopes`
          : `${file}: mcp.${name}: must be an array of "<plugin>:<action>" names`,
      );
    }
    return [...raw];
  };
  return {
    channel: readChannel(value.channel, file),
    actions: readNames("actions"),
    confirmActions: readNames("confirmActions"),
    answers: readNames("answers"),
  };
}

function readChannel(value: unknown, file: string): McpChannelConfig {
  if (value === undefined) return DEFAULT_MCP_CHANNEL;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: mcp.channel: must be an object`);
  }
  let notify: readonly ChannelNotifyKind[] = DEFAULT_MCP_CHANNEL.notify;
  if (value.notify !== undefined) {
    if (!Array.isArray(value.notify)) {
      throw new ConfigError(`${file}: mcp.channel.notify: must be an array`);
    }
    const kinds: ChannelNotifyKind[] = [];
    for (const entry of value.notify) {
      const kind = CHANNEL_NOTIFY_KINDS.find((known) => known === entry);
      if (kind === undefined) {
        throw new ConfigError(
          `${file}: mcp.channel.notify: unknown entry ${JSON.stringify(entry)}; use ${CHANNEL_NOTIFY_KINDS.map((known) => `"${known}"`).join(", ")}`,
        );
      }
      kinds.push(kind);
    }
    notify = kinds;
  }
  const loopAfter = value.loopAfter ?? DEFAULT_MCP_CHANNEL.loopAfter;
  if (typeof loopAfter !== "number" || !Number.isInteger(loopAfter) || loopAfter < 2) {
    throw new ConfigError(
      `${file}: mcp.channel.loopAfter: must be an integer of 2 or more`,
    );
  }
  let repos: readonly string[] | undefined;
  if (value.repos !== undefined) {
    if (!Array.isArray(value.repos)) {
      throw new ConfigError(
        `${file}: mcp.channel.repos: must be an array of repository names`,
      );
    }
    const names: string[] = [];
    for (const entry of value.repos) {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        throw new ConfigError(
          `${file}: mcp.channel.repos: must be an array of repository names`,
        );
      }
      names.push(entry.trim());
    }
    repos = names;
  }
  return {
    notify,
    loopAfter,
    ...(repos === undefined ? {} : { repos }),
  };
}

function readStore(value: unknown, file: string, home: string): StoreConfig {
  if (value === undefined) return defaultConfig(home).store;
  if (!isRecord(value)) {
    throw new ConfigError(`${file}: store: must be an object`);
  }

  const backend = value.backend;
  if (backend !== undefined && backend !== "sqlite") {
    throw new ConfigError(`${file}: store.backend: must be "sqlite"`);
  }

  const path = value.path;
  if (
    path !== undefined &&
    (typeof path !== "string" || path.length === 0)
  ) {
    throw new ConfigError(`${file}: store.path: must be a non-empty string`);
  }

  return {
    backend: "sqlite",
    path: path ?? join(home, "store", SQLITE_FILE_NAME),
  };
}

/**
 * Reads `$OPERAD_HOME/config.json`; a missing file means the default config.
 * Relative store paths are resolved against the home, so the current
 * directory never changes what a command reads.
 */
export async function readConfig(
  home = defaultOperadHome(),
  file = configPath(home),
): Promise<OperadConfig> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return defaultConfig(home);
    }
    throw new ConfigError(`${file}: ${String(error)}`, { cause: error });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`${file}: invalid JSON: ${String(error)}`, {
      cause: error,
    });
  }
  if (!isRecord(raw)) {
    throw new ConfigError(`${file}: must be a JSON object`);
  }

  const store = readStore(raw.store, file, home);
  const configured = store.path;
  return {
    plugins: readPlugins(raw.plugins, file),
    store: {
      backend: store.backend,
      path: configured.startsWith("/") ? configured : resolve(home, configured),
    },
    http: readHttp(raw.http, file),
    notify: readNotify(raw.notify, file),
    mcp: readMcp(raw.mcp, file),
    ask: readAsk(raw.ask, file),
  };
}

/** The JSON form of a config, with `plugins` as an object keyed by name. */
export function configJson(config: OperadConfig): Record<string, unknown> {
  const plugins: Record<string, unknown> = {};
  for (const entry of config.plugins) {
    if (entry.name === undefined) {
      // A legacy array entry has no name to key it by.
      plugins[entry.module] = { module: entry.module, enabled: entry.enabled };
      continue;
    }
    plugins[entry.name] = {
      module: entry.module,
      enabled: entry.enabled,
      ...(isRecord(entry.settings) && Object.keys(entry.settings).length > 0
        ? { settings: entry.settings }
        : {}),
    };
  }
  return {
    plugins,
    store: config.store,
    http: {
      enabled: config.http.enabled,
      port: config.http.port,
      listen: [...config.http.listen],
    },
    ...(config.notify.command === null
      ? {}
      : { notify: { command: config.notify.command, on: [...config.notify.on] } }),
    mcp: {
      channel: {
        notify: [...config.mcp.channel.notify],
        loopAfter: config.mcp.channel.loopAfter,
        ...(config.mcp.channel.repos === undefined
          ? {}
          : { repos: [...config.mcp.channel.repos] }),
      },
      actions: [...config.mcp.actions],
      confirmActions: [...config.mcp.confirmActions],
      answers: [...config.mcp.answers],
    },
    ...(config.ask.graceSecs === DEFAULT_ASK.graceSecs
      ? {}
      : { ask: { graceSecs: config.ask.graceSecs } }),
  };
}

/**
 * A config that does not mention `plugins` is a config someone wrote for the
 * store only; `init` installs the given plugins into it and leaves the rest.
 */
async function addDefaultPlugins(
  defaults: OperadConfig,
  file: string,
  hooks: AsyncAtomicWriteOptions,
): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return; // readConfig reports an unreadable file with its own message
  }
  if (!isRecord(raw) || raw.plugins !== undefined) return;
  const plugins = configJson(defaults).plugins;
  await writeJsonAtomic(file, { ...raw, plugins }, { ...hooks, space: 2 });
}

/**
 * Writes `defaults` (the distribution's config for a new home) when the home
 * has none. An existing file is kept; only a missing `plugins` section is
 * filled in from `defaults`. Idempotent. `hooks` lets a test stop the write
 * before it replaces the file.
 */
export async function ensureConfig(
  home: string,
  defaults: OperadConfig = defaultConfig(home),
  hooks: AsyncAtomicWriteOptions = {},
): Promise<{
  readonly created: boolean;
  readonly path: string;
  readonly config: OperadConfig;
}> {
  await mkdir(home, { recursive: true });
  const file = configPath(home);
  const config = defaults;
  try {
    await writeFile(file, `${JSON.stringify(configJson(config), null, 2)}\n`, {
      flag: "wx",
    });
    return { created: true, path: file, config };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      await addDefaultPlugins(defaults, file, hooks);
      return { created: false, path: file, config: await readConfig(home) };
    }
    throw error;
  }
}

/** What `setPluginEnabled` needs from the distribution. */
export interface PluginOffer {
  /** Plugins the distribution ships but does not install, by name to module. */
  readonly optional: Readonly<Record<string, string>>;
  /** The config to start from when the home has no file. */
  readonly defaults?: OperadConfig | undefined;
}

/**
 * Turns one configured plugin on or off, preserving the rest of the file.
 * A plugin in `offer.optional` that the file does not list is added.
 * The change takes effect at the next command or `serve` reload. The read and
 * write take the config lock, so another writer's change is not lost.
 * `options` lets a test stop the write before it replaces the file.
 */
export async function setPluginEnabled(
  home: string,
  name: string,
  enabled: boolean,
  offer: PluginOffer = { optional: {} },
  options: LockFileOptions & AsyncAtomicWriteOptions = {},
): Promise<void> {
  const file = configPath(home);
  return withLockFile(
    `${file}.lock`,
    () => writePluginSwitch(home, name, enabled, offer, options),
    options,
  );
}

/**
 * Writes an offered plugin the file does not name, on or off, under the lock of
 * `setPluginEnabled`. An entry that is there is left as it is and the answer is
 * false, so what a person wrote meanwhile stands.
 */
export async function addOfferedPlugin(
  home: string,
  name: string,
  enabled: boolean,
  offer: PluginOffer,
): Promise<boolean> {
  const file = configPath(home);
  return withLockFile(`${file}.lock`, async () => {
    if ((await readConfig(home)).plugins.some((entry) => entry.name === name)) return false;
    await writePluginSwitch(home, name, enabled, offer, {}, true);
    return true;
  });
}

/** The read and write of `setPluginEnabled`, which holds the config lock. */
async function writePluginSwitch(
  home: string,
  name: string,
  enabled: boolean,
  offer: PluginOffer,
  hooks: AsyncAtomicWriteOptions,
  /** An entry the file lacks may be added turned off. */
  addOff = false,
): Promise<void> {
  const file = configPath(home);
  let raw: Record<string, unknown> = {};
  try {
    const text = await readFile(file, "utf8");
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) throw new ConfigError(`${file}: must be a JSON object`);
    raw = parsed;
  } catch (error) {
    if (!isMissingFile(error)) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigError(`${file}: invalid JSON: ${String(error)}`, {
        cause: error,
      });
    }
    raw = configJson(offer.defaults ?? defaultConfig(home));
  }

  const plugins = raw.plugins;
  if (!isRecord(plugins)) {
    throw new ConfigError(
      `${file}: plugins: must be an object keyed by plugin name to change it`,
    );
  }
  const entry = Object.hasOwn(plugins, name) ? plugins[name] : undefined;
  if (entry === undefined) {
    const module = Object.hasOwn(offer.optional, name) ? offer.optional[name] : undefined;
    if ((!enabled && !addOff) || module === undefined) {
      throw new ConfigError(`${file}: plugins.${name}: no such plugin`);
    }
    plugins[name] = { module, enabled };
  } else if (typeof entry === "string") {
    plugins[name] = { module: entry, enabled };
  } else if (isRecord(entry)) {
    entry.enabled = enabled;
  } else {
    throw new ConfigError(`${file}: plugins.${name}: must be a module name or an object`);
  }
  await mkdir(home, { recursive: true });
  await writeJsonAtomic(file, raw, { ...hooks, space: 2 });
}

/**
 * Adds one plugin to `config.json` turned off, keeping every other key. The
 * name is the plugin's declared name, and `module` is the npm package it was
 * installed from; turning it on is a separate command, so a person sees what
 * they enable. The read and write take the config lock, so another writer's
 * change is not lost.
 */
export async function addPluginEntry(
  home: string,
  name: string,
  module: string,
  options: LockFileOptions & AsyncAtomicWriteOptions = {},
): Promise<void> {
  const file = configPath(home);
  return withLockFile(`${file}.lock`, async () => {
    let raw: Record<string, unknown>;
    try {
      const text = await readFile(file, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) throw new ConfigError(`${file}: must be a JSON object`);
      raw = parsed;
    } catch (error) {
      if (!isMissingFile(error)) {
        if (error instanceof ConfigError) throw error;
        throw new ConfigError(`${file}: invalid JSON: ${String(error)}`, {
          cause: error,
        });
      }
      raw = configJson(defaultConfig(home));
    }

    if (raw.plugins === undefined) {
      raw.plugins = {};
    }
    if (!isRecord(raw.plugins)) {
      throw new ConfigError(
        `${file}: plugins: must be an object keyed by plugin name to add one`,
      );
    }
    if (Object.hasOwn(raw.plugins, name)) {
      throw new ConfigError(`${file}: plugins.${name}: already exists`);
    }
    raw.plugins[name] = { module, enabled: false };
    await mkdir(home, { recursive: true });
    await writeJsonAtomic(file, raw, { ...options, space: 2 });
  }, options);
}

/** Opens the log the config selects. Options pass through to the backend. */
export function openConfigLog(
  config: OperadConfig,
  options: LogBackendOptions = {},
): LogBackend {
  return openLog({
    ...options,
    path: config.store.path,
  });
}
