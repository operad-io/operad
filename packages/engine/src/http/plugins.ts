/** The plugin list and switch a client of `serve` reaches; the home's plugin loading is the kernel's. */

import type { Actor, HarnessModels, MissingItem } from "../plugin/types.ts";

/**
 * Where a plugin comes from: `builtin` is a package operad ships, `home` is
 * anything else the home's `config.json` names (a path or another package,
 * also one operad no longer ships and the home lacks).
 * Plugins of a project are not loaded yet, so there is no `project`.
 */
export type PluginOrigin = "builtin" | "home";

/**
 * One plugin: the facts `operad plugin list` prints, plus where it comes from.
 * The list also carries each shipped optional plugin the home's `config.json`
 * does not name, as one that is off.
 */
export interface PluginInfo {
  readonly name: string;
  /**
   * The version the loaded plugin declares; `null` for a configured plugin that
   * is off or did not load. A shipped plugin the file does not name carries the
   * shipped version.
   */
  readonly version: string | null;
  readonly enabled: boolean;
  readonly origin: PluginOrigin;
  /**
   * A loaded harness plugin's answer about its agent's login: `true` or
   * `false`, absent when it cannot tell. Only the answer is exposed.
   */
  readonly signedIn?: boolean | undefined;
  /**
   * A loaded harness plugin's models, with what it knows about each one. A
   * client that reads only `list` keeps working.
   */
  readonly models?: HarnessModels | undefined;
  /** A loaded harness plugin's access levels it can carry, by id; empty when it carries none. */
  readonly accessLevels?: readonly string[] | undefined;
  /** The latest line the package install printed, while this plugin is being installed. */
  readonly progress?: string | undefined;
  /** True when the plugin ships a setup guide (ADR 0010 D7): a client offers "Setup <name>". */
  readonly guide?: true | undefined;
  /** The guide's title, when the plugin names one other than `Setup <name>`. */
  readonly guideTitle?: string | undefined;
  /**
   * One line saying what the plugin gives, from its package; absent when its
   * package says none. For an entry that is on and skipped, the line that says
   * why (ADR 0012 D6).
   */
  readonly description?: string | undefined;
}

/** What is missing from one plugin's setup; never the guide's text (ADR 0010 D7). */
export interface PluginSetup {
  readonly plugin: string;
  readonly enabled: boolean;
  readonly missing: readonly MissingItem[];
}

/** One install a client's request started: what it installs and how it stands. */
export interface PluginInstall {
  /** What is being installed: the package a switch needs, or the `install` as the client asked. */
  readonly package: string;
  /** The plugin: the one being turned on, or the one an installed package declares. */
  readonly name?: string | undefined;
  readonly state: "installing" | "installed" | "failed";
  /** The latest line the install printed, while it runs. */
  readonly progress?: string | undefined;
  /** Why it failed. */
  readonly reason?: string | undefined;
}

/**
 * The answer to a switch or an install: the entry as it now is, or an install
 * that goes on after the answer, with the entry as it stands when it has one.
 */
export type PluginChange =
  | { readonly plugin: PluginInfo; readonly install?: undefined }
  | { readonly install: PluginInstall; readonly plugin?: PluginInfo | undefined };

/** How an install that was answered before its end has ended. */
export type PluginOutcome =
  | { readonly plugin: PluginInfo; readonly error?: undefined }
  | { readonly error: unknown; readonly plugin?: undefined };

export interface PluginSwitchOptions {
  /** The client confirmed turning a plugin off. */
  readonly confirmed: boolean;
  /** Who asked. */
  readonly actor: Actor;
  /**
   * Called once when an install this request started, and was answered before
   * its end, has ended. A request that joined a running install is not called.
   */
  readonly onLater?: ((outcome: PluginOutcome) => Promise<void>) | undefined;
}

/**
 * What the HTTP interface calls to list and switch plugins. The caller that
 * owns the home supplies it, so the answers and refusals are the command
 * line's. A refusal is a `ViewError`.
 */
export interface PluginAdmin {
  list(): Promise<readonly PluginInfo[]>;
  /** The installs clients started: those running, and how the ended ones ended. */
  installs(): readonly PluginInstall[];
  /**
   * Installs `<package>[@version]` and adds it turned off; it needs the
   * confirmation. It answers as soon as the install has started.
   */
  install(specifier: string, options: PluginSwitchOptions): Promise<PluginChange>;
  /**
   * Writes `plugins.<name>.enabled` in `config.json`; it takes effect at the next
   * load. When a package has to be installed first it answers once that has
   * started, and writes when it has ended.
   */
  set(name: string, enabled: boolean, options: PluginSwitchOptions): Promise<PluginChange>;
  /** What one plugin's setup is missing; undefined when the plugin has no guide. */
  setup?(name: string): Promise<PluginSetup | undefined>;
}
