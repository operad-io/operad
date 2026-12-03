import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig, type PluginConfigEntry } from "../config/config.ts";
import { messageOf, PluginError } from "./errors.ts";
import { defaultOperadHome } from "./home.ts";
import { installedPackageFile, runningFromWorkspace } from "./install.ts";
import { keysPathFor, readKeysFile } from "./keys.ts";
import { definitionGuide, definitionName, isMissingFile } from "../util.ts";
import { PluginRegistry } from "./registry.ts";
import type { PluginRegistryOptions, SkippedPlugin } from "./registry.ts";

/** Options for loading the registry from the operad home. */
export interface LoadPluginRegistryOptions extends PluginRegistryOptions {
  /** Defaults to `<home>/config.json`. */
  readonly configPath?: string | undefined;
  /** Defaults to `<home>/keys.json`. */
  readonly keysPath?: string | undefined;
  /**
   * Where the reason a flow file of the home was refused goes. Defaults to
   * `onLog`. A caller that counts load problems passes another: a refused flow
   * file is not a reason to keep older code.
   */
  readonly onHomeFlowProblem?: ((message: string) => void) | undefined;
  /**
   * Plugins whose package the distribution installs into the home when a person
   * enables them. A missing one is reported with the command that installs it.
   * Empty by default: the engine names no plugin.
   */
  readonly installOnEnable?: readonly string[] | undefined;
  /**
   * The shipped plugins a person may turn on that `config.json` need not name,
   * by name and module. Their setup guides are readable while they are off.
   */
  readonly optional?: Readonly<Record<string, string>> | undefined;
  /**
   * Every plugin the distribution ships or offers, by name: what a list of a
   * type no loaded plugin shows may name to turn on.
   */
  readonly offered?: readonly string[] | undefined;
  /**
   * What loads in place of a package the distribution has not installed yet,
   * by the package's module name, each the path of a plugin module, of a
   * `SKILL.md` for a plugin whose guide alone is readable while it is off and
   * not installed, or of a `.txt` file for a package the distribution does not
   * provide: its entry is skipped, which is no load failure, and the file's
   * text is the one line that says so. It stands
   * only for a package that neither resolves nor is in the home's project, so
   * an installed package that fails to load is still reported. Empty by
   * default: the engine names no plugin.
   */
  readonly standIns?: Readonly<Record<string, string>> | undefined;
  /** Where the line of a skipped entry goes; defaults to `onLog`. */
  readonly onSkipped?: ((message: string) => void) | undefined;
}

let loadCount = 0;

/**
 * A plugin listed as a path is resolved against the operad home; anything else
 * is a module name. `file:` URLs pass through unchanged.
 */
function resolvePluginSpecifier(specifier: string, baseDir: string): string {
  if (specifier.startsWith("file:")) return specifier;
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("~")
  ) {
    const path = specifier.startsWith("~")
      ? join(homedir(), specifier.slice(1))
      : specifier;
    return pathToFileURL(resolve(baseDir, path)).href;
  }
  return specifier;
}

/** Imports a module file with a fresh instance, as a reload expects. */
async function importPluginFile(file: string): Promise<Record<string, unknown>> {
  loadCount += 1;
  const url = new URL(pathToFileURL(file).href);
  url.searchParams.set("operad-plugin-load", String(loadCount));
  return (await import(url.href)) as Record<string, unknown>;
}

/**
 * Imports a plugin module and returns its default export. The module name is
 * named in every import error. A path gets a fresh module instance so a later
 * reload does not reuse the old value.
 *
 * `installed` is the package's file in the home's Bun project (ADR 0012 D4).
 * The workspace link is tried first, so a checkout keeps loading its own code;
 * when there is no such link, the home package is imported by path.
 */
export async function loadPlugin(
  specifier: string,
  baseDir: string,
  installed?: string | undefined,
): Promise<unknown> {
  return (await importPlugin(specifier, baseDir, installed)).definition;
}

/** A plugin's default export, and what to load to get the same one again. */
interface ImportedPlugin {
  readonly definition: unknown;
  /** What was imported: the specifier asked for, or the file in the home. */
  readonly source: string;
}

/** {@link loadPlugin}, saying which of its two places the module came from. */
async function importPlugin(
  specifier: string,
  baseDir: string,
  installed: string | undefined,
): Promise<ImportedPlugin> {
  const resolved = resolvePluginSpecifier(specifier, baseDir);
  const isFile = resolved.startsWith("file:");
  let url = resolved;
  if (isFile) {
    loadCount += 1;
    const parsed = new URL(resolved);
    parsed.searchParams.set("operad-plugin-load", String(loadCount));
    url = parsed.href;
  }

  let module: Record<string, unknown>;
  let source = specifier;
  try {
    module = (await import(url)) as Record<string, unknown>;
  } catch (error) {
    if (installed === undefined) {
      throw new PluginError(
        `plugin "${specifier}": import failed: ${messageOf(error)}`,
        { cause: error },
      );
    }
    try {
      module = await importPluginFile(installed);
      source = installed;
    } catch (installedError) {
      throw new PluginError(
        `plugin "${specifier}": import failed: ${messageOf(error)}; the package in the home also failed: ${messageOf(installedError)}`,
        { cause: installedError },
      );
    }
  }

  if (module.default === undefined) {
    throw new PluginError(`plugin "${specifier}": no default export`);
  }
  return { definition: module.default, source };
}

/** True when nothing provides the module `specifier`: it is not installed. */
function absent(specifier: string, installed: string | undefined): boolean {
  if (installed !== undefined) return false;
  try {
    Bun.resolveSync(specifier, import.meta.dir);
    return false;
  } catch {
    return true;
  }
}

/** What stands in for `specifier` when its package is not installed. */
function standInFor(
  specifier: string,
  installed: string | undefined,
  standIns: Readonly<Record<string, string>>,
): string | undefined {
  const standIn = standIns[specifier];
  return standIn !== undefined && absent(specifier, installed) ? standIn : undefined;
}

/** True for a stand-in that is a plugin's guide alone, which loads as no plugin. */
function guideOnly(standIn: string): boolean {
  return standIn.endsWith(".md");
}

/** True for a stand-in that only says why its package's entry is skipped. */
function noteOnly(standIn: string): boolean {
  return standIn.endsWith(".txt");
}

/**
 * The plugin module that loads in place of `specifier` while its package is not
 * installed in the home; undefined when `specifier` itself is what loads.
 */
/** True when a stand-in exists for `specifier` because its package is not installed. */
export function standInForMissing(
  home: string,
  specifier: string,
  standIns: Readonly<Record<string, string>>,
): boolean {
  return standInFor(specifier, installedPackageFile(home, specifier), standIns) !== undefined;
}

export function standInModule(
  home: string,
  specifier: string,
  standIns: Readonly<Record<string, string>>,
): string | undefined {
  const standIn = standInFor(specifier, installedPackageFile(home, specifier), standIns);
  return standIn === undefined || guideOnly(standIn) || noteOnly(standIn) ? undefined : standIn;
}

/**
 * The line that says why an entry of `specifier` is skipped; undefined when it
 * is not: the package is there, or no `.txt` stand-in names it.
 */
export function skippedPluginNote(
  home: string,
  specifier: string,
  standIns: Readonly<Record<string, string>>,
): string | undefined {
  const standIn = standInFor(specifier, installedPackageFile(home, specifier), standIns);
  return standIn !== undefined && noteOnly(standIn) ? readFileSync(standIn, "utf8").trim() : undefined;
}

/** One configured plugin and the definition it resolved to, if any. */
export interface ConfiguredPlugin {
  readonly entry: PluginConfigEntry;
  readonly definition?: unknown;
  readonly error?: string | undefined;
}

/** What reading the plugins list produced, before the registry validates them. */
export interface ConfiguredPlugins {
  readonly entries: readonly PluginConfigEntry[];
  /** The entries that loaded, in config order. */
  readonly loaded: readonly DefinitelyLoadedPlugin[];
  /** The names that are switched off in the config. */
  readonly disabled: readonly string[];
  /** Everything that did not load, one line each. */
  readonly errors: readonly string[];
  /** The enabled entries skipped for a `.txt` stand-in; they are not errors. */
  readonly skipped: readonly SkippedPlugin[];
}

export interface DefinitelyLoadedPlugin {
  readonly entry: PluginConfigEntry;
  readonly definition: unknown;
  /**
   * What `definition` was imported from: the configured module, its file in the
   * home's project, or its stand-in. A step's worker loads this to get the same.
   */
  readonly source: string;
}

/**
 * False only when the config file does not exist. Any other access error means
 * the file may exist but cannot be read, so `readConfig` gets to report it
 * instead of the load quietly returning an empty configuration.
 */
async function configFileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    return !isMissingFile(error);
  }
}

/**
 * Imports every enabled plugin in the config. A module that fails to import is
 * reported and skipped, so one broken plugin does not keep the rest from
 * loading. Disabled entries are returned by name and never imported.
 */
export async function loadConfiguredPlugins(
  options: LoadPluginRegistryOptions = {},
): Promise<ConfiguredPlugins> {
  const home = options.home ?? defaultOperadHome();
  const configFile = options.configPath ?? join(home, "config.json");
  if (!(await configFileExists(configFile))) {
    return { entries: [], loaded: [], disabled: [], errors: [], skipped: [] };
  }
  const config = await readConfig(home, configFile);
  const loaded: DefinitelyLoadedPlugin[] = [];
  const disabled: string[] = [];
  const errors: string[] = [];
  const skipped: SkippedPlugin[] = [];

  for (const entry of config.plugins) {
    if (!entry.enabled) {
      if (entry.name !== undefined) disabled.push(entry.name);
      continue;
    }
    const note = skippedPluginNote(home, entry.module, options.standIns ?? {});
    if (note !== undefined) {
      skipped.push({ plugin: entry.name ?? entry.module, message: note });
      continue;
    }
    const installed = installedPackageFile(home, entry.module);
    // Outside a workspace checkout the home project is the copy to run, even
    // when another install of the same package happens to resolve.
    const source = installed !== undefined && !runningFromWorkspace() ? installed : entry.module;
    let imported: ImportedPlugin;
    try {
      const standIn = standInModule(home, entry.module, options.standIns ?? {});
      imported = await importPlugin(standIn ?? source, home, installed);
    } catch (error) {
      if (
        entry.name !== undefined &&
        (options.installOnEnable ?? []).includes(entry.name) &&
        installed === undefined &&
        !runningFromWorkspace()
      ) {
        errors.push(
          `plugin "${entry.name}": not installed; run \`operad plugin enable ${entry.name}\` to install it`,
        );
      } else {
        errors.push(messageOf(error));
      }
      continue;
    }
    const { definition } = imported;
    if (entry.name !== undefined) {
      const declared = definitionName(definition);
      if (declared !== undefined && declared !== entry.name && entry.module !== entry.name) {
        errors.push(
          `plugin "${entry.name}": unknown plugin; the module "${entry.module}" provides "${declared}"`,
        );
        continue;
      }
    }
    loaded.push({ entry, ...imported });
  }

  return { entries: config.plugins, loaded, disabled, errors, skipped };
}

/** The plugins that are off: switched off in the file, or offered and not in it. */
function offNames(entries: readonly PluginConfigEntry[], optional: Readonly<Record<string, string>>): string[] {
  const names = entries.filter((item) => !item.enabled && item.name !== undefined).map((item) => item.name ?? "");
  for (const name of Object.keys(optional)) {
    if (!entries.some((item) => item.name === name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Reads the guide path of a switched-off plugin from its module, once per
 * name: a module that cannot be loaded has no guide to offer.
 */
function offGuideReader(
  entries: readonly PluginConfigEntry[],
  optional: Readonly<Record<string, string>>,
  home: string,
  standIns: Readonly<Record<string, string>>,
): (name: string) => Promise<string | undefined> {
  const seen = new Map<string, Promise<string | undefined>>();
  return (name) => {
    const known = seen.get(name);
    if (known !== undefined) return known;
    const module =
      entries.find((item) => !item.enabled && item.name === name)?.module ??
      (entries.some((item) => item.name === name) ? undefined : optional[name]);
    const guideAt = async (from: string): Promise<string | undefined> => {
      const installed = installedPackageFile(home, from);
      const standIn = standInFor(from, installed, standIns);
      if (standIn !== undefined && guideOnly(standIn)) return standIn;
      return await loadPlugin(standIn ?? from, home, installed).then(definitionGuide, () => undefined);
    };
    const read = module === undefined ? Promise.resolve(undefined) : guideAt(module);
    seen.set(name, read);
    return read;
  };
}

/**
 * Loads the plugins listed in `$OPERAD_HOME/config.json` (default
 * `~/.operad/config.json`) and validates them together.
 */
export async function loadPluginRegistry(
  options: LoadPluginRegistryOptions = {},
): Promise<PluginRegistry> {
  const home = options.home ?? defaultOperadHome();
  const onLog = options.onLog ?? ((message: string) => console.error(message));
  const config = await loadConfiguredPlugins({ ...options, home, onLog });

  for (const error of config.errors) onLog(error);
  for (const { message } of config.skipped) (options.onSkipped ?? onLog)(message);

  const definitions: unknown[] = [];
  const sources: string[] = [];
  const modules: string[] = [];
  const settings: Record<string, unknown> = {};
  for (const { entry, definition, source } of config.loaded) {
    definitions.push(definition);
    // A step's worker imports these. A module name alone would be looked up
    // from the engine, which does not see the home's project.
    sources.push(source);
    modules.push(entry.module);
    const name = definitionName(definition) ?? entry.name;
    if (name !== undefined) settings[name] = entry.settings;
  }

  const keys = await readKeysFile(options.keysPath ?? keysPathFor(home));
  const registry = new PluginRegistry(definitions, {
    ...options,
    home,
    keys: options.keys ?? keys,
    sources,
    modules,
    settings: options.settings ?? settings,
    disabled: options.disabled ?? config.disabled,
    skipped: config.skipped,
    off: offNames(config.entries, options.optional ?? {}),
    offered: options.offered,
    disabledGuide: options.disabledGuide ?? offGuideReader(config.entries, options.optional ?? {}, home, options.standIns ?? {}),
  });
  // The person's own flows load once every plugin's steps are known; a file
  // that does not load is reported and the rest still load.
  const onFlowProblem = options.onHomeFlowProblem ?? onLog;
  for (const refusal of await registry.loadHomeFlows()) onFlowProblem(refusal.message);
  // A harness reads its model list in the background; the load asks for none,
  // so a client that asks just after it gets the list the home already keeps.
  return registry;
}
