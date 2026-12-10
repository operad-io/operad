import type { ClientApi } from "../views/presentation.ts";
import { basename, join } from "node:path";
import { DRAIN_TIMEOUT_MS, InFlight } from "./in-flight.ts";
import type { FlowDefinition, StepType } from "../flow/types.ts";
import { loadFlow as loadFlowFile } from "../flow/load.ts";
import { FlowError, validateFlow } from "../flow/validate.ts";
import type { JsonValue } from "../log/types.ts";
import { validateActionArgs } from "./action-schema.ts";
import { readDeclaredFlows, writeDeclaredFlow } from "./declared-flows.ts";
import {
  HOME_FLOW_OWNER,
  homeFlowPath,
  homeFlowsDirectory,
  linkEngineIntoHome,
  loadHomeFlow,
  loadHomeFlows,
} from "./home-flows.ts";
import type { HomeFlowRefusal } from "./home-flows.ts";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { AccessError, AskTimeoutError, messageOf, PluginError, StepNotLoadedError } from "./errors.ts";
import { defaultOperadHome } from "./home.ts";
import { createPluginLogger } from "./logger.ts";
import { FileSecretStore } from "./secrets.ts";
import { satisfiesRange } from "./semver.ts";
import { enterStep, reapStep, withStepMarker, type StepMarker } from "../platform/step-reap.ts";
import { prepareSettings } from "./settings.ts";
import { readConfig } from "../config/config.ts";
import { sharedPluginNeeds } from "./offer.ts";
import { applySetting, previewSetting } from "../views/settings.ts";
import { MemoryPluginStore } from "./store.ts";
import {
  PLUGIN_API_VERSION,
  type ActionArgsSchema,
  type ProjectSettingsDeclaration,
  type ActionContext,
  type ActionEnv,
  type HarnessCapabilities,
  type HarnessEfforts,
  type HarnessModelContext,
  type HarnessModels,
  type ActionEvent,
  type ActionRun,
  isActionOutcome,
  type ActionRunOptions,
  type ActionTypeDefinition,
  type ObjectData,
  type Actor,
  type Answer,
  type CommandContext,
  type CommandDefinition,
  type CommandUsage,
  type CommandRun,
  type CommandRunOptions,
  type FactInput,
  type FactWriter,
  type MaybePromise,
  type ObjectRef,
  type StoredObject,
  type ObjectTypeDefinition,
  type RunObject,
  type RunLookup,
  type ObjectViews,
  type KeyBindings,
  type PendingActionView,
  type PendingEntry,
  type PluginBaseContext,
  type MissingItem,
  type PluginCheck,
  type SetupGuide,
  type SetupReader,
  type ConfigChanges,
  type PluginSwitch,
  type PluginSwitchPreview,
  type PluginStepResult,
  type PluginStore,
  type ResolvedCommand,
  type RunControl,
  type SecretStore,
  type SettingsRepository,
  type SourceContext,
  type SourceHandle,
  type StartRunRequest,
  MAX_ASK_GRACE_SECS,
  type AskAnswer,
  type AskRequest,
  type NoResultContext,
  type NoResultFailure,
  type StepContext,
  type StepRunOptions,
  type StepTypeDefinition,
  type TickContext,
  type WaitingRun,
  type CoveredWait,
  type StandingContext,
  type SignInAsk,
} from "./types.ts";
import type {
  SourceEvent,
  StepEvent,
  TriggerEvent,
  TriggerRule,
} from "../trigger/types.ts";
import { askGraceOf, collectStepTypes, grantRequestProblem, narrowerOf, noteInfo, normalizePlugin, parseObjectKeyMaybe, splitActionName, validateFlows, validatePluginSet, validateRuleFlows, type LoadedPlugin } from "./validate.ts";
import { askCommandProblem } from "./ask-command.ts";
import { choiceInfoJson,choiceInfoProblem, normalizeChoiceInfo } from "./choice-info.ts";
import { normalizeQuestions, questionsJson, questionsProblem } from "./question-form.ts";
import { isRecord } from "../util.ts";

export { splitActionName };

/** The items of a check's result; a malformed item makes the check throw. */
function missingItemsOf(result: { readonly missing: readonly MissingItem[] }): readonly MissingItem[] {
  if (!Array.isArray(result.missing)) throw new PluginError("check: missing must be a list");
  const seen = new Set<string>();
  const items: MissingItem[] = [];
  for (const item of result.missing as readonly unknown[]) {
    if (
      !isRecord(item) ||
      typeof item.name !== "string" ||
      item.name.trim().length === 0 ||
      typeof item.description !== "string" ||
      item.description.trim().length === 0
    ) {
      throw new PluginError("check: each missing item needs a name and a description");
    }
    if (seen.has(item.name)) throw new PluginError(`check: the missing item "${item.name}" is listed twice`);
    seen.add(item.name);
    items.push({ name: item.name, description: item.description });
  }
  return items;
}

/** A `SKILL.md`'s text without its front matter. */
export function guideBody(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return (match === null ? text : text.slice(match[0].length)).trim();
}

/** An action's rank for an object's data; a failing `rank` counts as 0. */
export function rankOf(action: ActionTypeDefinition, data: ObjectData): number {
  if (action.rank === undefined) return 0;
  try {
    const rank = action.rank(data);
    return Number.isFinite(rank) ? rank : 0;
  } catch {
    return 0;
  }
}

/** Orders by rank, lower first; equal ranks keep their order. */
export function sortByRank<T extends { readonly rank: number }>(items: readonly T[]): T[] {
  return items
    .map((item, at) => ({ item, at }))
    .sort((a, b) => a.item.rank - b.item.rank || a.at - b.at)
    .map(({ item }) => item);
}

/** An enabled plugin left out of the load on purpose. */
export interface SkippedPlugin {
  readonly plugin: string;
  /** The one line that says why. */
  readonly message: string;
}

/** Options for building a registry from plugin definitions. */
export interface PluginRegistryOptions {
  readonly home?: string | undefined;
  readonly cwd?: string | undefined;
  readonly store?: PluginStore | undefined;
  readonly storeRoot?: string | undefined;
  readonly clock?: (() => number) | undefined;
  /** The person's key overrides; a key here wins over every plugin default. */
  readonly keys?: KeyBindings | undefined;
  /** Verbs the kernel itself owns; a plugin cannot take them as a short form. */
  readonly kernelVerbs?: readonly string[] | undefined;
  /** Where load-time and runtime plugin errors go. Defaults to stderr. */
  readonly onLog?: ((message: string) => void) | undefined;
  /** Called when a plugin's `onTick` asks the kernel to start a run. */
  readonly onStartRun?:
    | ((request: StartRunRequest) => MaybePromise<void>)
    | undefined;
  /** Answers a person wait for an action; the action calls `ctx.answer`. */
  readonly onAnswer?:
    | ((
        runId: string,
        choice: string,
        note: string | undefined,
        actor: Actor,
      ) => MaybePromise<void>)
    | undefined;
  /** Cancels one run when a plugin action asks; the kernel writes the input. */
  readonly onCancelRun?:
    | ((runId: string, flow?: FlowDefinition) => MaybePromise<boolean | void>)
    | undefined;
  /** Tells whether a run has not ended, for a plugin that reports on it. */
  readonly onRunActive?: ((runId: string) => MaybePromise<boolean | void>) | undefined;
  /** The specifier each definition was loaded from, aligned with it. */
  readonly sources?: readonly (string | undefined)[] | undefined;
  /**
   * The module each definition is configured as, aligned with it: what a list
   * of flows names. Defaults to `sources`.
   */
  readonly modules?: readonly (string | undefined)[] | undefined;
  /** The raw config section of each plugin, keyed by plugin name. */
  readonly settings?: Readonly<Record<string, unknown>> | undefined;
  /** Plugins the config switched off; a dependent is refused with the reason. */
  readonly disabled?: readonly string[] | undefined;
  /** Enabled plugins the load left out on purpose, with the line that says why. */
  readonly skipped?: readonly SkippedPlugin[] | undefined;
  /** The plugins that are off, switched off or not in the file yet; defaults to `disabled`. */
  readonly off?: readonly string[] | undefined;
  /**
   * The plugins the distribution ships or offers: the ones a person may turn
   * on. A list of a type no loaded plugin shows names one of them when it is
   * the same name as the type.
   */
  readonly offered?: readonly string[] | undefined;
  /**
   * The path of a switched-off plugin's guide, read from its module; undefined
   * when it has none. Absent: an off plugin's guide is not readable.
   */
  readonly disabledGuide?: ((plugin: string) => Promise<string | undefined>) | undefined;
  /** Turns a plugin on or off for an approved change; absent, this process switches none. */
  readonly switchPlugin?: PluginSwitch | undefined;
  /** The plugins each plugin needs; absent, the ones this process was handed. */
  readonly needs?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Whether to resolve `requires` against the loaded plugins. */
  readonly requireDependencies?: boolean | undefined;
  /** Whether to validate each plugin's settings section. */
  readonly validateSettings?: boolean | undefined;
  /** The kernel's runs, so a standing or action hook can tell a live one. */
  readonly runLookup?: RunLookup | undefined;
  /**
   * Called when an action sends an event with `ctx.emit`: the kernel routes it
   * through the rules. Without it an action has no `emit`.
   */
  readonly onEvent?: ((event: TriggerEvent) => MaybePromise<void>) | undefined;
}

/** A plugin the registry left out, and the line that says why. */
export interface PluginRefusal {
  readonly plugin: string;
  readonly message: string;
}

/** One action a client may offer, with what it needs from the person. */
export interface ActionInfo {
  readonly plugin: string;
  readonly action: string;
  /** The object type the action works on; absent when it targets no object. */
  readonly on?: string | undefined;
  /** Addressed as `<plugin>:<action>`. */
  readonly name: string;
  /** The person's input, as a JSON Schema object. */
  readonly args?: ActionArgsSchema | undefined;
  /** The name of the note property, when the schema declares one. */
  readonly note?: string | undefined;
  readonly noteRequired: boolean;
  readonly confirm: boolean;
  /** The one-line description when a chat may run this action as a command. */
  readonly command?: string | undefined;
  /** The action ends the object, so a main key or button never runs it. */
  readonly ends?: boolean | undefined;
  /** The object type the action creates; a client lists it where that type is created. */
  readonly creates?: string | undefined;
  /**
   * Whether the action's `when` holds for this object now. Set on the actions
   * an action receives; absent on the list a client reads, which already holds
   * only the available actions.
   */
  readonly available?: boolean | undefined;
}

/** Where a key binding came from. */
export interface KeyBinding {
  readonly key: string;
  readonly plugin: string;
  readonly action: string;
  readonly name: string;
  readonly source: "plugin" | "user";
}

/** One standing item with the plugin that gave it, and the actions that hold for its object. */
export interface StandingEntry {
  readonly plugin: string;
  readonly id: string;
  readonly prompt: string;
  readonly object?: ObjectRef;
  readonly actions: readonly PendingActionView[];
  readonly announce?: false;
  /** Object keys (`type:id`) the item stands for besides its own. */
  readonly covers?: readonly string[];
}

/**
 * Holds the loaded plugins and gives the kernel the three entry points it
 * needs: run a step, dispatch a command, and compute the pending view. The
 * registry validates every plugin before the first one can be used.
 */
export class PluginRegistry {
  readonly home: string;
  readonly store: PluginStore;

  private readonly cwd: string;
  /** Runs whose missing object was already logged, so a poll does not repeat it. */
  private readonly reportedMissing = new Set<string>();
  private readonly inFlight = new InFlight();
  private readonly kernelVerbs: ReadonlySet<string>;
  private shortCommands: ReadonlyMap<
    string,
    { readonly plugin: LoadedPlugin; readonly command: CommandDefinition }
  > = new Map();
  private readonly onLog: (message: string) => void;
  private readonly onStartRun:
    | ((request: StartRunRequest) => MaybePromise<void>)
    | undefined;
  private readonly onAnswer:
    | ((
        runId: string,
        choice: string,
        note: string | undefined,
        actor: Actor,
      ) => MaybePromise<void>)
    | undefined;
  private readonly onCancelRun:
    | ((runId: string, flow?: FlowDefinition) => MaybePromise<boolean | void>)
    | undefined;
  private readonly onRunActive:
    | ((runId: string) => MaybePromise<boolean | void>)
    | undefined;
  private readonly onEvent: ((event: TriggerEvent) => MaybePromise<void>) | undefined;
  /** The kernel's runs when the host supplies them; a hook can tell a live one. */
  private runLookup: RunLookup | undefined;
  private readonly plugins: readonly LoadedPlugin[];
  private readonly byName: ReadonlyMap<string, LoadedPlugin>;
  private readonly viewByType: ReadonlyMap<string, { readonly plugin: LoadedPlugin; readonly views: ObjectViews }>;
  private readonly actionInfos: readonly ActionInfo[];
  private readonly bindingByKey: ReadonlyMap<string, KeyBinding>;
  private readonly sourceByPlugin: ReadonlyMap<string, string>;
  private readonly moduleByPlugin: ReadonlyMap<string, string>;
  private readonly stepIndex: ReadonlyMap<
    string,
    { readonly plugin: LoadedPlugin; readonly step: StepTypeDefinition }
  >;
  private readonly starts: StartRunRequest[] = [];
  /** Flows a plugin generated while the process ran, by name. */
  private readonly declaredFlows = new Map<
    string,
    { readonly plugin: string; readonly flow: FlowDefinition }
  >();
  /** The flows of `<home>/flows`, by name, and the files refused. */
  private homeFlowMap: ReadonlyMap<string, FlowDefinition> = new Map();
  private homeFlowFiles: ReadonlyMap<string, string> = new Map();
  private homeFlowRefusals: readonly HomeFlowRefusal[] = [];
  private readonly refusalList: PluginRefusal[] = [];
  private readonly settingsByPlugin: ReadonlyMap<
    string,
    Readonly<Record<string, JsonValue>>
  >;
  private readonly skippedList: readonly SkippedPlugin[];
  private readonly disabledNames: ReadonlySet<string>;
  private readonly offNames: ReadonlySet<string>;
  private readonly offeredNames: ReadonlySet<string>;
  private readonly disabledGuide: ((plugin: string) => Promise<string | undefined>) | undefined;
  private readonly pluginSwitch: PluginSwitch | undefined;
  private readonly needs: Readonly<Record<string, readonly string[]>>;

  constructor(
    definitions: readonly unknown[],
    options: PluginRegistryOptions = {},
  ) {
    this.home = options.home ?? defaultOperadHome();
    this.cwd = options.cwd ?? process.cwd();
    this.kernelVerbs = new Set(options.kernelVerbs ?? []);
    this.onLog = options.onLog ?? ((message) => console.error(message));
    this.onStartRun = options.onStartRun;
    this.onAnswer = options.onAnswer;
    this.onCancelRun = options.onCancelRun;
    this.onRunActive = options.onRunActive;
    this.onEvent = options.onEvent;
    this.runLookup = options.runLookup;

    const clock = options.clock ?? (() => Date.now());
    this.store =
      options.store ??
      new MemoryPluginStore({
        root: options.storeRoot ?? join(this.home, "store"),
        clock,
      });

    const normalized = definitions.map((definition, index) =>
      normalizePlugin(definition, index),
    );
    const sourceMap = new Map<string, string>();
    const moduleMap = new Map<string, string>();
    for (const [index, plugin] of normalized.entries()) {
      const source = options.sources?.[index];
      if (source !== undefined) sourceMap.set(plugin.name, source);
      const module = options.modules?.[index] ?? source;
      if (module !== undefined) moduleMap.set(plugin.name, module);
    }
    this.sourceByPlugin = sourceMap;
    this.moduleByPlugin = moduleMap;
    this.skippedList = options.skipped ?? [];
    this.disabledNames = new Set(options.disabled ?? []);
    this.disabledGuide = options.disabledGuide;
    this.pluginSwitch = options.switchPlugin;
    this.needs = options.needs ?? sharedPluginNeeds() ?? {};
    this.offNames = new Set(options.off ?? options.disabled ?? []);
    this.offeredNames = new Set(options.offered ?? []);

    const settingsByPlugin = new Map<
      string,
      Readonly<Record<string, JsonValue>>
    >();
    const refused = new Set<string>();
    const refuse = (plugin: string, message: string): void => {
      if (refused.has(plugin)) return;
      refused.add(plugin);
      const line = message.startsWith(`plugin "${plugin}":`)
        ? message
        : `plugin "${plugin}": ${message}`;
      this.refusalList.push({ plugin, message: line });
      this.log(line);
    };

    for (const plugin of normalized) {
      if (plugin.settingsSchema === undefined || options.validateSettings === false) {
        settingsByPlugin.set(plugin.name, Object.freeze({}));
        continue;
      }
      try {
        settingsByPlugin.set(
          plugin.name,
          prepareSettings(
            plugin.settingsSchema,
            options.settings?.[plugin.name],
            plugin.name,
          ),
        );
      } catch (error) {
        refuse(plugin.name, messageOf(error));
      }
    }

    if (options.requireDependencies !== false) {
      const versions = new Map(normalized.map((plugin) => [plugin.name, plugin.version]));
      for (const plugin of normalized) {
        if (refused.has(plugin.name)) continue;
        const api = plugin.requires?.api;
        if (api === undefined) continue;
        let ok: boolean;
        try {
          ok = satisfiesRange(PLUGIN_API_VERSION, api);
        } catch (error) {
          refuse(plugin.name, `requires api "${api}": ${messageOf(error)}`);
          continue;
        }
        if (!ok) {
          refuse(
            plugin.name,
            `requires api "${api}", but this engine provides ${PLUGIN_API_VERSION}`,
          );
        }
      }

      let changed = true;
      while (changed) {
        changed = false;
        for (const plugin of normalized) {
          if (refused.has(plugin.name)) continue;
          for (const [dependency, range] of Object.entries(
            plugin.requires?.plugins ?? {},
          )) {
            let reason: string | undefined;
            if (refused.has(dependency)) {
              reason = `requires plugin "${dependency}" "${range}", but "${dependency}" was refused`;
            } else if (this.disabledNames.has(dependency)) {
              reason = `requires plugin "${dependency}" "${range}", but "${dependency}" is disabled`;
            } else {
              const version = versions.get(dependency);
              if (version === undefined) {
                reason = `requires plugin "${dependency}" "${range}", but "${dependency}" is not loaded`;
              } else {
                let ok: boolean;
                try {
                  ok = satisfiesRange(version, range);
                } catch {
                  ok = false;
                }
                if (!ok) {
                  reason = `requires plugin "${dependency}" "${range}", but "${dependency}" is ${version}`;
                }
              }
            }
            if (reason !== undefined) {
              refuse(plugin.name, reason);
              changed = true;
              break;
            }
          }
        }
      }
    }

    this.settingsByPlugin = settingsByPlugin;
    const kept = normalized.filter((plugin) => !refused.has(plugin.name));
    validatePluginSet(kept);
    if (typeof this.store.declare === "function") {
      for (const plugin of kept) {
        for (const object of plugin.objects) {
          this.store.declare(object.name, object.index ?? [], object.facts, object.indexValues);
        }
      }
    }
    const stepTypes = collectStepTypes(kept);
    this.plugins = validateFlows(kept, stepTypes);
    validateRuleFlows(this.plugins);

    this.byName = new Map(this.plugins.map((plugin) => [plugin.name, plugin]));
    this.shortCommands = this.resolveShortCommands();

    const viewByType = new Map<
      string,
      { readonly plugin: LoadedPlugin; readonly views: ObjectViews }
    >();
    const actionInfos: ActionInfo[] = [];
    for (const plugin of this.plugins) {
      for (const [type, views] of Object.entries(plugin.views)) {
        viewByType.set(type, { plugin, views });
      }
      for (const action of plugin.actions) {
        const note = noteInfo(action.args);
        const command =
          typeof action.command === "string"
            ? action.command
            : action.command === true
              ? action.args?.description?.trim() || action.name
              : undefined;
        actionInfos.push({
          plugin: plugin.name,
          action: action.name,
          ...(action.on === undefined ? {} : { on: action.on }),
          name: `${plugin.name}:${action.name}`,
          ...(action.args === undefined ? {} : { args: action.args }),
          ...(note.name === undefined ? {} : { note: note.name }),
          noteRequired: note.required,
          confirm: action.confirm === true,
          ...(command === undefined ? {} : { command }),
          ...(action.ends === true ? { ends: true } : {}),
          ...(action.creates === undefined ? {} : { creates: action.creates }),
        });
      }
    }
    this.viewByType = viewByType;
    this.actionInfos = actionInfos;
    this.bindingByKey = this.resolveKeys(options.keys ?? {});

    const stepIndex = new Map<
      string,
      { readonly plugin: LoadedPlugin; readonly step: StepTypeDefinition }
    >();
    for (const plugin of this.plugins) {
      for (const step of plugin.steps) {
        stepIndex.set(`${plugin.name}/${step.name}`, { plugin, step });
      }
    }
    this.stepIndex = stepIndex;
    this.loadDeclaredFlows();
  }

  /** Loads flows an earlier process declared, so a run can find its graph. */
  private loadDeclaredFlows(): void {
    if (this.store.kind !== "file") return;
    for (const stored of readDeclaredFlows(this.store.root)) {
      let flow: FlowDefinition;
      try {
        flow = validateFlow(stored.flow, this.stepTypes());
      } catch {
        // A flow whose steps this process cannot load is left for the loop to
        // report when it tries to start a run of it.
        continue;
      }
      if (this.flow(flow.name) !== undefined) continue;
      this.declaredFlows.set(flow.name, { plugin: stored.plugin, flow });
    }
  }

  /** Every action the loaded plugins declare, addressed as `plugin:action`. */
  actions(): readonly ActionInfo[] {
    return this.actionInfos;
  }

  /** Every command a loaded plugin declares, as `<plugin> <verb>` or its short form. */
  commandNames(): readonly string[] {
    const names = new Set<string>(this.shortCommands.keys());
    for (const plugin of this.plugins) {
      for (const command of plugin.commands) {
        names.add(`${plugin.name} ${command.name}`);
      }
    }
    return [...names];
  }

  /** The default and user key bindings in force, by key. */
  keyBindings(): readonly KeyBinding[] {
    return [...this.bindingByKey.values()];
  }

  /** The views a plugin gives an object type, or undefined. */
  viewsFor(
    type: string,
  ): { readonly plugin: string; readonly views: ObjectViews } | undefined {
    const found = this.viewByType.get(type);
    return found === undefined
      ? undefined
      : { plugin: found.plugin.name, views: found.views };
  }

  /**
   * True when a plugin of this name is one the distribution ships or offers.
   * A list of a type no loaded plugin shows names it to say which to turn on.
   */
  isPluginOffered(name: string): boolean {
    return this.offeredNames.has(name);
  }

  /** The definition of one action, or undefined when it is not loaded. */
  actionDefinition(
    plugin: string,
    action: string,
    objectType?: string | undefined,
  ): ActionTypeDefinition | undefined {
    return this.byName
      .get(plugin)
      ?.actions.find(
        (item) =>
          item.name === action &&
          (objectType === undefined || item.on === objectType),
      );
  }

  /** The definition of one action that targets no object, or undefined. */
  targetlessAction(
    plugin: string,
    action: string,
  ): ActionTypeDefinition | undefined {
    return this.byName
      .get(plugin)
      ?.actions.find((item) => item.name === action && item.on === undefined);
  }

  /** The plugin names in load order. */
  names(): readonly string[] {
    return this.plugins.map((plugin) => plugin.name);
  }

  /** True when the plugin's objects belong under a client's settings view. */
  objectsUnderSettings(plugin: string): boolean {
    return this.byName.get(plugin)?.objectsUnderSettings === true;
  }

  /** The title a plugin gives its list, if it declares one. */
  listTitleOf(plugin: string): string | undefined {
    return this.byName.get(plugin)?.listTitle;
  }

  /** The title a client shows for a plugin's setup guide, if the plugin names one. */
  guideTitleOf(plugin: string): string | undefined {
    return this.byName.get(plugin)?.guideTitle;
  }

  /** The trigger rules plugins ship, in load order, with their plugin. */
  triggerRules(): readonly {
    readonly plugin: string;
    readonly rule: TriggerRule;
  }[] {
    return this.plugins.flatMap((plugin) =>
      plugin.rules.map((rule) => ({ plugin: plugin.name, rule })),
    );
  }

  /** The plugins left out at load, with the line that says why. */
  refusals(): readonly PluginRefusal[] {
    return this.refusalList;
  }

  /** The enabled plugins the load skipped, each with its line; they did not fail. */
  skipped(): readonly SkippedPlugin[] {
    return this.skippedList;
  }

  /** What each loaded plugin declares for settings, in load order. */
  settingsDeclarations(): readonly {
    readonly plugin: string;
    readonly schema: ActionArgsSchema | undefined;
    readonly project: ProjectSettingsDeclaration | undefined;
  }[] {
    return this.plugins.map((plugin) => ({
      plugin: plugin.name,
      schema: plugin.settingsSchema,
      project: plugin.projectSettings,
    }));
  }

  /** The validated settings of one loaded plugin. */
  settingsFor(plugin: string): Readonly<Record<string, JsonValue>> {
    return this.settingsByPlugin.get(plugin) ?? Object.freeze({});
  }

  /** Every loaded plugin's settings, as a worker reloads them. */
  pluginSettings(): Readonly<Record<string, Readonly<Record<string, JsonValue>>>> {
    const settings: Record<string, Readonly<Record<string, JsonValue>>> = {};
    for (const [name, value] of this.settingsByPlugin) settings[name] = value;
    return settings;
  }

  /**
   * Refuses a profile that sets a field no step of the flow enforces. The
   * kernel never interprets a field; it only makes sure one step applies it.
   */
  checkAccess(flowName: string, access: JsonValue | undefined): void {
    if (access === undefined) return;
    if (!isRecord(access)) {
      throw new PluginError(`access: must be an object`);
    }
    const fields = Object.keys(access).filter((field) => access[field] !== undefined);
    if (fields.length === 0) return;
    const found = this.flow(flowName);
    if (found === undefined) {
      throw new PluginError(`flow "${flowName}": not loaded`);
    }

    const enforced = new Set<string>();
    const steps: string[] = [];
    for (const step of found.flow.steps) {
      if (step.kind !== "plugin") continue;
      const use = (step.params as { readonly use?: unknown }).use;
      if (typeof use !== "string") continue;
      steps.push(`${step.id} (${use})`);
      const type = this.stepIndex.get(use);
      for (const field of type?.step.enforces ?? []) enforced.add(field);
      for (const field of type?.plugin.enforces ?? []) enforced.add(field);
    }

    for (const field of fields) {
      if (enforced.has(field)) continue;
      const named = steps.length === 0 ? "none" : steps.join(", ");
      throw new AccessError(
        field,
        `access.${field}: no step of flow "${flowName}" enforces it (steps: ${named})`,
      );
    }
  }

  /**
   * Why a run of this flow cannot start, or undefined when it can: a step the
   * flow uses, or a step one of those calls, is not loaded.
   */
  startProblem(flowName: string): string | undefined {
    const found = this.flow(flowName);
    if (found === undefined) return undefined;
    const seen = new Set<string>();
    const queue: string[] = [];
    for (const step of found.flow.steps) {
      if (step.kind !== "plugin") continue;
      const use = (step.params as { readonly use?: unknown }).use;
      if (typeof use === "string") queue.push(use);
    }
    while (queue.length > 0) {
      const use = queue.shift() as string;
      if (seen.has(use)) continue;
      seen.add(use);
      const loaded = this.stepIndex.get(use);
      if (loaded === undefined) return this.missingStep(use);
      queue.push(...(loaded.step.calls ?? []));
    }
    return undefined;
  }

  private missingStep(use: string): string {
    const plugin = use.split("/")[0] ?? use;
    const needs = `cannot start: needs "${use}" from plugin ${plugin}`;
    if (this.disabledNames.has(plugin)) {
      return `${needs}, which is disabled (operad plugin enable ${plugin})`;
    }
    const refusal = this.refusalList.find((item) => item.plugin === plugin);
    if (refusal !== undefined) {
      const reason = refusal.message.replace(`plugin "${plugin}": `, "");
      return `${needs}, which was refused: ${reason}`;
    }
    if (this.byName.has(plugin)) {
      return `${needs}, which has no step "${use.slice(plugin.length + 1)}"`;
    }
    return `${needs}, which is not loaded`;
  }

  /** The step type registry the flow loader and validator receive. */
  stepTypes(): readonly StepType[] {
    return collectStepTypes(this.plugins);
  }

  /** Every flow a loaded plugin declares, with its plugin name and, as `source`, its module. */
  flows(): readonly {
    readonly plugin: string;
    readonly flow: FlowDefinition;
    readonly source: string | undefined;
  }[] {
    const staticFlows = this.plugins.flatMap((plugin) =>
      plugin.flows.map((flow) => ({
        plugin: plugin.name,
        flow,
        source: this.moduleByPlugin.get(plugin.name),
      })),
    );
    const names = new Set(staticFlows.map((item) => item.flow.name));
    const fromHome = [...this.homeFlowMap.values()].map((flow) => ({
      plugin: HOME_FLOW_OWNER,
      flow,
      source: undefined,
    }));
    const generated = [...this.declaredFlows.values()]
      .filter((item) => !names.has(item.flow.name))
      .map((item) => ({
        plugin: item.plugin,
        flow: item.flow,
        source: this.moduleByPlugin.get(item.plugin),
      }));
    return [...staticFlows, ...generated, ...fromHome];
  }

  /**
   * Reads the flow files of `<home>/flows`, replacing what an earlier read
   * found. A file that does not load is refused with its reason and the other
   * files still load; the refusals are returned and kept for `homeFlowProblems`.
   */
  async loadHomeFlows(): Promise<readonly HomeFlowRefusal[]> {
    this.homeFlowMap = new Map();
    this.homeFlowFiles = new Map();
    const found = await loadHomeFlows(
      this.home,
      this.stepTypes(),
      (name) => this.flow(name) !== undefined,
    );
    this.homeFlowMap = new Map(found.flows.map((item) => [item.flow.name, item.flow]));
    const directory = homeFlowsDirectory(this.home);
    this.homeFlowFiles = new Map(found.flows.map((item) => [item.flow.name, join(directory, item.file)]));
    this.homeFlowRefusals = found.refused;
    return found.refused;
  }

  /**
   * Reads the file of one flow of the home that is not held yet: it was added,
   * or fixed, after the last read. A flow already held keeps its definition.
   * A file that does not load adds nothing.
   */
  async readHomeFlow(name: string): Promise<void> {
    const path = homeFlowPath(this.home, name);
    if (path === undefined || this.flow(name) !== undefined || !existsSync(path)) return;
    linkEngineIntoHome(this.home);
    let flow: FlowDefinition;
    try {
      flow = await loadHomeFlow(path, name, this.stepTypes());
    } catch {
      // The run's own process reads the file afresh and says why it does not load.
      return;
    }
    this.homeFlowMap = new Map(this.homeFlowMap).set(name, flow);
    this.homeFlowFiles = new Map(this.homeFlowFiles).set(name, path);
    this.homeFlowRefusals = this.homeFlowRefusals.filter((item) => item.file !== basename(path));
  }

  /** The file a flow of the home was read from; undefined for any other flow. */
  homeFlowFile(name: string): string | undefined {
    return this.homeFlowFiles.get(name);
  }

  /** Whether this names a flow of the home whose file is there now, read or not. */
  hasHomeFlowFile(name: string): boolean {
    const path = homeFlowPath(this.home, name);
    return path !== undefined && existsSync(path);
  }

  /** The flow files of the home the last read refused. */
  homeFlowProblems(): readonly HomeFlowRefusal[] {
    return this.homeFlowRefusals;
  }

  /**
   * Adds a flow a plugin generated. A name already in use keeps the definition
   * it got first, so a run that started with it keeps its graph when the
   * repository's settings change.
   */
  private declareFlow(pluginName: string, raw: FlowDefinition): void {
    let flow: FlowDefinition;
    try {
      flow = validateFlow(raw, this.stepTypes());
    } catch (error) {
      if (error instanceof FlowError) {
        throw new PluginError(`plugin "${pluginName}": ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
    const existing = this.flow(flow.name);
    if (existing !== undefined) {
      if (
        existing.plugin === pluginName &&
        JSON.stringify(existing.flow) === JSON.stringify(flow)
      ) {
        return;
      }
      throw new PluginError(
        `plugin "${pluginName}": flow "${flow.name}": already declared`,
      );
    }
    if (this.store.kind === "file") {
      try {
        writeDeclaredFlow(this.store.root, pluginName, flow);
      } catch (error) {
        throw new PluginError(
          `plugin "${pluginName}": flow "${flow.name}": could not be saved: ${messageOf(error)}`,
          { cause: error },
        );
      }
    }
    this.declaredFlows.set(flow.name, { plugin: pluginName, flow });
  }

  /** The flow with this name, whichever plugin declares it. */
  flow(name: string):
    | { readonly plugin: string; readonly flow: FlowDefinition }
    | undefined {
    const declared = this.declaredFlows.get(name);
    if (declared !== undefined) return declared;
    for (const plugin of this.plugins) {
      const flow = plugin.flows.find((item) => item.name === name);
      if (flow !== undefined) return { plugin: plugin.name, flow };
    }
    const home = this.homeFlowMap.get(name);
    return home === undefined ? undefined : { plugin: HOME_FLOW_OWNER, flow: home };
  }

  /** The result names a step type declares, or undefined when it is unknown. */
  stepResults(use: string): readonly string[] | undefined {
    return this.stepIndex.get(use)?.step.results;
  }

  /** The specifier each loaded plugin came from, aligned with `names()`. */
  pluginSources(): readonly (string | undefined)[] {
    return this.plugins.map((plugin) => this.sourceByPlugin.get(plugin.name));
  }

  /** Every object type the loaded plugins declare, with its plugin and definition. */
  objectTypes(): readonly {
    readonly plugin: string;
    readonly type: string;
    readonly definition: ObjectTypeDefinition;
  }[] {
    return this.plugins.flatMap((plugin) =>
      plugin.objects.map((object) => ({
        plugin: plugin.name,
        type: object.name,
        definition: object,
      })),
    );
  }

  /**
   * Whether the object's plugin answers its wait automatically. A hook that
   * throws is logged and counts as no.
   */
  async answeredAutomatically(object: ObjectRef): Promise<boolean> {
    const hook = this.objectType(object.type)?.answeredAutomatically;
    if (hook === undefined) return false;
    try {
      const stored = await this.store.get(object.type, object.id);
      if (stored === undefined) return false;
      return (await hook(stored.data, this.actionEnv())) === true;
    } catch (error) {
      this.log(
        `answeredAutomatically failed for ${object.type} "${object.id}": ${messageOf(error)}`,
      );
      return false;
    }
  }

  /** The object type definitions of one type, or undefined. */
  objectType(type: string): ObjectTypeDefinition | undefined {
    for (const plugin of this.plugins) {
      const found = plugin.objects.find((object) => object.name === type);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** The fields `where` may filter on for one type. */
  indexFor(type: string): readonly string[] | undefined {
    return this.objectType(type)?.index;
  }

  /** The directory plugin steps run in when a caller names none. */
  get workdir(): string {
    return this.cwd;
  }

  /** Loads and validates a flow file against the loaded step types. */
  async loadFlow(path: string): Promise<FlowDefinition> {
    return loadFlowFile(path, this.stepTypes());
  }

  /**
   * The limit one call of a step type falls under, or undefined when the type
   * declares none or its key function returns none for these params. A key or
   * count that is not usable is an error naming the step type.
   */
  stepLimit(
    use: string,
    params: unknown,
  ): { readonly key: string; readonly concurrent: number } | undefined {
    const found = this.stepIndex.get(use);
    if (found === undefined) {
      throw new StepNotLoadedError(use);
    }
    const limit = found.step.limit;
    if (limit === undefined) return undefined;
    const settings = this.settingsFor(found.plugin.name);
    let key: unknown;
    let concurrent: unknown;
    try {
      key = limit.key(params, settings);
      if (key === undefined) return undefined;
      concurrent = limit.concurrent(params, settings);
    } catch (error) {
      throw new PluginError(`step "${use}": limit: ${messageOf(error)}`);
    }
    if (typeof key !== "string" || key.length === 0) {
      throw new PluginError(
        `step "${use}": limit: key must return a non-empty string or undefined`,
      );
    }
    if (
      typeof concurrent !== "number" ||
      !Number.isInteger(concurrent) ||
      concurrent < 1
    ) {
      throw new PluginError(
        `step "${use}": limit: concurrent must return a positive integer`,
      );
    }
    return { key, concurrent };
  }

  /** Runs a step type by its full use name. */
  async runStep(
    use: string,
    params: unknown,
    options: StepRunOptions,
  ): Promise<PluginStepResult> {
    return this.runStepInner(use, params, options, false);
  }

  /**
   * Tells the step type that it gave no result (its `onNoResult`). A hook that
   * fails is reported and changes nothing: the run records the step's failure.
   * When `signal` aborts first, its reason is reported the same way and the
   * hook is no longer waited for.
   */
  async stepGaveNoResult(
    use: string,
    failure: NoResultFailure,
    options: {
      readonly runId: string;
      readonly object: RunObject | undefined;
      readonly cwd?: string | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<void> {
    const found = this.stepIndex.get(use);
    if (found?.step.onNoResult === undefined) return;
    try {
      const ctx: NoResultContext = {
        plugin: found.plugin.name,
        home: this.home,
        cwd: options.cwd ?? this.cwd,
        store: this.store,
        facts: this.factsFor(`step:${use}`),
        logger: createPluginLogger(this.store.root, found.plugin.name, "runs", options.runId, found.step.name),
        signal: options.signal ?? new AbortController().signal,
        settings: this.settingsFor(found.plugin.name),
        secrets: this.secretsFor(found.plugin.name),
        runId: options.runId,
        object: options.object,
      };
      const aborted = new Promise<never>((_, reject) => {
        const stop = (): void => reject(ctx.signal.reason);
        if (ctx.signal.aborted) stop();
        else ctx.signal.addEventListener("abort", stop, { once: true });
      });
      // Inside an async function, so a hook that throws at once is a rejection too.
      const hook = async (): Promise<void> => found.step.onNoResult?.(ctx, failure);
      await Promise.race([hook(), aborted]);
    } catch (error) {
      this.log(`step "${use}": onNoResult: ${messageOf(error)}`);
    }
  }

  /**
   * `nested` is a call a step made through `ctx.runStep`: it takes a place
   * under its limit key from the run's limiter first. The runner takes the
   * place of the step it starts itself, before the step is marked started.
   */
  private async runStepInner(
    use: string,
    params: unknown,
    options: StepRunOptions,
    nested: boolean,
  ): Promise<PluginStepResult> {
    if (nested && options.limits !== undefined) {
      const limit = this.stepLimit(use, params);
      if (limit !== undefined) {
        const release = await options.limits.acquire({
          use,
          key: limit.key,
          concurrent: limit.concurrent,
          signal: options.signal,
        });
        try {
          return await this.runStepInner(use, params, options, false);
        } finally {
          await release();
        }
      }
    }
    const found = this.stepIndex.get(use);
    if (found === undefined) {
      throw new StepNotLoadedError(use);
    }
    if (options.runId.trim().length === 0) {
      throw new PluginError(`step "${use}": runId: must be a non-empty string`);
    }

    const cause = `step:${use}`;
    const limiter = options.limits;
    const emit = async (event: StepEvent): Promise<void> => {
      if (!event.type.startsWith(`${found.plugin.name}.`)) {
        throw new PluginError(
          `step "${use}": emit: type "${event.type}" must begin with "${found.plugin.name}."`,
        );
      }
      // The step that started this one may watch its events; it does not
      // replace the destination.
      await options.observe?.(found.plugin.name, event);
      if (options.emit === undefined) {
        throw new PluginError(
          `step "${use}": emit: no event destination is configured`,
        );
      }
      await options.emit(found.plugin.name, event);
    };
    const ask = async (request: AskRequest): Promise<AskAnswer> => {
      if (options.asker === undefined) {
        throw new PluginError(
          `step "${use}": ask: no one is configured to take questions`,
        );
      }
      if (
        !isRecord(request) ||
        typeof request.prompt !== "string" ||
        request.prompt.trim().length === 0
      ) {
        throw new PluginError(
          `step "${use}": ask: prompt: must be a non-empty string`,
        );
      }
      if (
        request.choices !== undefined &&
        (!Array.isArray(request.choices) ||
          request.choices.some((choice) => typeof choice !== "string"))
      ) {
        throw new PluginError(
          `step "${use}": ask: choices: must be a list of strings`,
        );
      }
      const choices = request.choices ?? [];
      const questionsProblemText = questionsProblem(request.questions);
      if (questionsProblemText !== undefined) {
        throw new PluginError(`step "${use}": ask: questions: ${questionsProblemText}`);
      }
      if (request.questions !== undefined && choices.length > 0) {
        throw new PluginError(
          `step "${use}": ask: a form takes no choices of its own; each question carries its own`,
        );
      }
      const questions = normalizeQuestions(request.questions);
      const infoProblem = choiceInfoProblem(request.choiceInfo, choices);
      if (infoProblem !== undefined) {
        throw new PluginError(
          `step "${use}": ask: choiceInfo: ${infoProblem}`,
        );
      }
      const choiceInfo = normalizeChoiceInfo(request.choiceInfo, choices);
      const commandProblem = askCommandProblem(request.command);
      if (commandProblem !== undefined) {
        throw new PluginError(`step "${use}": ask: command: ${commandProblem}`);
      }
      if (
        request.onTimeout !== undefined &&
        request.onTimeout !== "waiting" &&
        request.onTimeout !== "reject_once"
      ) {
        throw new PluginError(
          `step "${use}": ask: onTimeout: must be "waiting" or "reject_once"`,
        );
      }
      for (const [name, value] of [
        ["graceSecs", request.graceSecs],
        ["askGraceSecs", askGraceOf(params)],
      ] as const) {
        if (
          value !== undefined &&
          (typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > MAX_ASK_GRACE_SECS)
        ) {
          throw new PluginError(
            `step "${use}": ask: ${name}: must be a number of seconds from 0 to ${MAX_ASK_GRACE_SECS}`,
          );
        }
      }
      // A step that cannot resume has nothing to come back to: its question
      // gets one answer or a refusal, whatever the call said.
      const onTimeout =
        found.step.resumable === false ? "reject_once" : request.onTimeout;
      if (
        questions?.some((question) => question.secret === true) === true &&
        onTimeout !== "reject_once"
      ) {
        throw new PluginError(
          `step "${use}": ask: a secret question cannot wait, so its onTimeout must be "reject_once"`,
        );
      }
      if (
        onTimeout !== "reject_once" &&
        !found.step.results.includes("waiting")
      ) {
        throw new PluginError(
          `step "${use}": ask: onTimeout "waiting" ends the step with the result "waiting", so the step must declare it in results (or ask with onTimeout "reject_once")`,
        );
      }
      const grantProblem = grantRequestProblem(request, found.step.grants);
      if (grantProblem !== undefined) {
        throw new PluginError(`step "${use}": ask: ${grantProblem}`);
      }
      const graceSecs = narrowerOf(request.graceSecs, askGraceOf(params));
      const outcome = await options.asker.ask(
        {
          ...request,
          ...(questions === undefined ? {} : { questions }),
          ...(choiceInfo === undefined ? {} : { choiceInfo }),
          ...(graceSecs === undefined ? {} : { graceSecs }),
        },
        options.signal,
      );
      if (outcome.kind === "answered") return outcome.answer;
      if (onTimeout === "reject_once") {
        return { choice: undefined, rejected: true };
      }
      throw new AskTimeoutError({
        waitId: outcome.waitId,
        prompt: outcome.prompt,
        choices: outcome.choices,
        ...(outcome.questions === undefined && questions === undefined
          ? {}
          : { questions: outcome.questions ?? questions }),
        ...(outcome.choiceInfo === undefined && choiceInfo === undefined
          ? {}
          : { choiceInfo: outcome.choiceInfo ?? choiceInfo }),
        ...(outcome.command === undefined && request.command === undefined
          ? {}
          : { command: outcome.command ?? request.command }),
        resume: outcome.resume ?? request.resume ?? null,
      });
    };
    const useGrant = async (waitId: string): Promise<boolean> => {
      if (options.asker === undefined) return false;
      return options.asker.useGrant(waitId);
    };
    const ctx: StepContext = {
      useGrant,
      ...(options.receiver === undefined ? {} : { receiver: options.receiver }),
      plugin: found.plugin.name,
      home: this.home,
      cwd: options.cwd ?? this.cwd,
      store: this.store,
      facts: this.factsFor(cause),
      logger: createPluginLogger(
        this.store.root,
        found.plugin.name,
        "runs",
        options.runId,
        found.step.name,
      ),
      signal: options.signal ?? new AbortController().signal,
      settings: this.settingsFor(found.plugin.name),
      secrets: this.secretsFor(found.plugin.name),
      runId: options.runId,
      harnesses: this.loadedHarnesses(),
      object: options.object,
      params: options.params ?? null,
      flow: options.flow,
      access: options.access ?? null,
      ...(options.forms === undefined ? {} : { forms: options.forms }),
      trigger: options.trigger,
      emit,
      ask,
      queued:
        limiter === undefined
          ? undefined
          : (key, ahead) =>
            limiter.report({ key, ...(ahead === undefined ? {} : { ahead }) }),
      stepLoaded: (name) => this.stepIndex.has(name),
      harnessModels: (name) => this.loadedModelFor(name),
      harnessModelsReady: (name) => this.loadedModelsReadyFor(name),
      harnessEfforts: (name) => this.loadedEfforts()[name],
      harnessCapabilities: (name) => this.loadedCapabilities()[name],
      runStep: (nestedUse, nestedParams, nestedOptions) => {
        // Declarations must not drift: tests fail on a call the step did not
        // declare; production still runs it.
        if (
          process.env.NODE_ENV === "test" &&
          !(found.step.calls ?? []).includes(nestedUse) &&
          found.step.callsNamedByData !== true &&
          // A harness step is named by settings (a worker, a reviewer), so a
          // caller cannot list it.
          this.stepIndex.get(nestedUse)?.plugin.kind !== "harness"
        ) {
          return Promise.reject(
            new PluginError(
              `step "${use}": calls "${nestedUse}" without declaring it in calls`,
            ),
          );
        }
        return this.runStepInner(nestedUse, nestedParams, {
          ...nestedOptions,
          flow: nestedOptions.flow ?? options.flow,
          limits: nestedOptions.limits ?? options.limits,
          asker: nestedOptions.asker ?? options.asker,
          forms: nestedOptions.forms ?? options.forms,
          // A nested step reports its events to the same destination.
          emit: nestedOptions.emit ?? options.emit,
        }, true);
      },
    };

    let outcome: unknown;
    const marker: StepMarker = { runId: options.runId, step: use, home: this.home };
    const leave = enterStep(marker);
    try {
      outcome = await withStepMarker(marker, () => found.step.run(ctx, params));
    } catch (error) {
      if (!(error instanceof AskTimeoutError)) throw error;
      // The grace passed: the step ends, and the flow's wait carries on.
      outcome = {
        result: "waiting",
        data: {
          waitId: error.waitId,
          prompt: error.prompt,
          choices: [...error.choices],
          ...(error.choiceInfo === undefined
            ? {}
            : { choiceInfo: choiceInfoJson(error.choiceInfo) }),
          ...(error.questions === undefined
            ? {}
            : { questions: questionsJson(error.questions) }),
          ...(error.command === undefined ? {} : { command: error.command }),
          resume: error.resume ?? null,
        },
      };
    } finally {
      // However the step ended, what it left running goes with it.
      if (leave()) await reapStep(marker, ctx.logger);
    }
    if (!isRecord(outcome) || typeof outcome.result !== "string") {
      throw new PluginError(
        `step "${use}": run: must return { result, data? }`,
      );
    }
    if (!found.step.results.includes(outcome.result)) {
      throw new PluginError(
        `step "${use}": result "${outcome.result}" is not one of ${found.step.results.map((result) => `"${result}"`).join(", ")}`,
      );
    }
    const data = outcome.data;
    if (data === undefined) {
      return { result: outcome.result };
    }
    if (!isRecord(data)) {
      throw new PluginError(`step "${use}": data: must be an object`);
    }
    return { result: outcome.result, data };
  }

  /** True when a loaded plugin declares the step `<plugin>/<step>`. */
  stepLoaded(use: string): boolean {
    return this.stepIndex.has(use);
  }

  /** The names of the loaded harness plugins whose agent is on this machine. */
  loadedHarnesses(): readonly string[] {
    return this.plugins
      .filter((item) => item.kind === "harness" && this.agentMissing(item) === undefined)
      .map((item) => item.name);
  }

  /** The loaded harnesses whose agent is not on this machine, each with how to set it up. */
  missingAgents(): readonly { readonly name: string; readonly description: string }[] {
    return this.plugins.flatMap((item) => {
      const description = this.agentMissing(item);
      return description === undefined ? [] : [{ name: item.name, description }];
    });
  }

  /**
   * How to set up a loaded harness's agent when it is not on this machine;
   * undefined when it is, or when the harness does not say. Asked each time, so
   * an agent installed while the process runs is found.
   */
  private agentMissing(plugin: LoadedPlugin): string | undefined {
    if (plugin.agentMissing === undefined) return undefined;
    try {
      return plugin.agentMissing(this.settingsFor(plugin.name), this.modelContext());
    } catch (error) {
      this.log(`plugin "${plugin.name}": agentMissing failed: ${messageOf(error)}`);
      return undefined;
    }
  }

  /** `missingAgents` by name, as an action reads it. */
  private missingAgentSentences(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.missingAgents().map((item) => [item.name, item.description]));
  }

  private modelContext(): HarnessModelContext {
    return { home: this.home, log: this.onLog };
  }

  /** The models the loaded harness plugins declare, by plugin name. */
  loadedModels(): Readonly<Record<string, HarnessModels>> {
    const found: Record<string, HarnessModels> = {};
    const context = this.modelContext();
    for (const item of this.plugins) {
      if (item.kind !== "harness" || item.models === undefined) continue;
      // Reading a list asks the agent, which is not there to answer.
      if (this.agentMissing(item) !== undefined) continue;
      found[item.name] =
        typeof item.models === "function"
          ? item.models(this.settingsFor(item.name), context)
          : item.models;
    }
    return found;
  }

  /** The models one loaded harness plugin declares, without reading another's. */
  loadedModelFor(name: string): HarnessModels | undefined {
    const item = this.byName.get(name);
    if (item === undefined || item.kind !== "harness" || item.models === undefined) {
      return undefined;
    }
    return typeof item.models === "function"
      ? item.models(this.settingsFor(name), this.modelContext())
      : item.models;
  }

  /**
   * The models the loaded harness plugins declare, waiting for a harness that
   * has no kept list yet to read one. A plugin without `modelsReady` answers
   * at once with its ordinary list.
   */
  async loadedModelsReady(): Promise<Readonly<Record<string, HarnessModels>>> {
    const found: Record<string, HarnessModels> = {};
    const context = this.modelContext();
    for (const item of this.plugins) {
      if (item.kind !== "harness") continue;
      if (item.models === undefined && item.modelsReady === undefined) continue;
      if (this.agentMissing(item) !== undefined) continue;
      found[item.name] =
        item.modelsReady !== undefined
          ? await item.modelsReady(this.settingsFor(item.name), context)
          : item.models !== undefined && typeof item.models === "function"
            ? item.models(this.settingsFor(item.name), context)
            : item.models ?? { list: [], default: null };
    }
    return found;
  }

  /** One harness's models, waiting for a first refresh when it needs one. */
  async loadedModelsReadyFor(name: string): Promise<HarnessModels | undefined> {
    const item = this.byName.get(name);
    if (item === undefined || item.kind !== "harness") return undefined;
    if (item.models === undefined && item.modelsReady === undefined) return undefined;
    const context = this.modelContext();
    if (item.modelsReady !== undefined) {
      return await item.modelsReady(this.settingsFor(name), context);
    }
    return item.models !== undefined && typeof item.models === "function"
      ? item.models(this.settingsFor(name), context)
      : item.models ?? { list: [], default: null };
  }

  /** The efforts the loaded harness plugins declare, by plugin name. */
  loadedEfforts(): Readonly<Record<string, HarnessEfforts>> {
    const found: Record<string, HarnessEfforts> = {};
    for (const item of this.plugins) {
      if (item.kind !== "harness" || item.efforts === undefined) continue;
      found[item.name] =
        typeof item.efforts === "function"
          ? item.efforts(this.settingsFor(item.name))
          : item.efforts;
    }
    return found;
  }

  /** What the loaded harness plugins declare they can do, by plugin name. */
  loadedCapabilities(): Readonly<Record<string, HarnessCapabilities>> {
    const found: Record<string, HarnessCapabilities> = {};
    for (const item of this.plugins) {
      if (item.kind !== "harness") continue;
      // An agent step that cannot enforce a one-time permission says so once,
      // on the step, and every reader of the harness sees it as a capability.
      const agentStep = item.steps.find((step) => step.name === "agent");
      found[item.name] = {
        ...(item.capabilities ?? {}),
        ...(agentStep?.grants === false ? { oneTimePermissions: false } : {}),
      };
    }
    return found;
  }

  /**
   * Whether a loaded harness plugin's agent is signed in now: true or false
   * when it can tell, undefined when it is not a harness, declares no
   * `signedIn`, or the check fails. This is the one answer a client receives;
   * a credential is never read out.
   */
  async signedInFor(plugin: string, ask?: SignInAsk): Promise<boolean | undefined> {
    const found = this.byName.get(plugin);
    if (found === undefined || found.kind !== "harness" || found.signedIn === undefined) {
      return undefined;
    }
    // An agent that is not there is not set up, which is not "signed out".
    if (this.agentMissing(found) !== undefined) return undefined;
    try {
      return await found.signedIn(this.settingsFor(plugin), ask);
    } catch {
      return undefined;
    }
  }

  /**
   * The command line a person runs a loaded harness's agent with; undefined
   * when it is not a harness, declares none, or cannot tell.
   */
  async interactiveCommandFor(plugin: string): Promise<string | undefined> {
    const found = this.byName.get(plugin);
    if (found === undefined || found.kind !== "harness") return undefined;
    try {
      return await found.interactiveCommand?.(this.settingsFor(plugin), { home: this.home });
    } catch {
      return undefined;
    }
  }

  /** What an action's checks may read; `object` names the object it works on. */
  actionEnv(object?: ObjectRef | undefined): ActionEnv {
    return {
      store: this.store,
      ...(object === undefined ? {} : { object }),
      home: this.home,
      harnesses: this.loadedHarnesses(),
      missingAgents: this.missingAgentSentences(),
      models: this.loadedModels(),
      efforts: this.loadedEfforts(),
      capabilities: this.loadedCapabilities(),
      signedIn: (harness) => this.signedInFor(harness),
      stepLoaded: (use) => this.stepIndex.has(use),
      ...(this.onCancelRun === undefined ? {} : { runs: this.runControl() }),
    };
  }

  /**
   * Runs another action on an object with the checks a person's action gets
   * (availability, arguments, confirmation), but without a note or files. An
   * action that forwards a person's text to another uses it; `yes` answers a
   * confirmation. The action's own check runs before anything is recorded.
   */
  async runActionChecked(
    name: string,
    args: unknown,
    options: {
      readonly object: RunObject;
      readonly actor: Actor;
      readonly yes?: boolean | undefined;
      readonly cwd?: string | undefined;
    },
  ): Promise<ActionRun> {
    const object = options.object;
    const found = this.findAction(name, object.type);
    const ref: ObjectRef = { type: object.type, id: object.id };
    const env = this.actionEnv(ref);
    let holds: unknown;
    try {
      holds = await found.action.when(object.data, env);
    } catch (error) {
      throw new PluginError(
        `action "${found.plugin.name}:${found.action.name}" cannot run now: ${messageOf(error)}`,
      );
    }
    if (holds !== true) throw new PluginError(await this.refusalLine(found, ref, env));
    const schema =
      (await found.action.argsFor?.(object, env)) ?? found.action.args;
    const personArgs = validateActionArgs(
      schema,
      args,
      `action "${found.plugin.name}:${found.action.name}"`,
    );
    if (found.action.confirm === true && options.yes !== true) {
      throw new PluginError(
        `action "${found.plugin.name}:${found.action.name}" needs confirmation`,
      );
    }
    return this.runAction(`${found.plugin.name}/${found.action.name}`, personArgs, {
      object,
      actor: options.actor,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    });
  }

  /** The line a refusal prints: the plugin's `why`, else the plain one. */
  private async refusalLine(
    found: { readonly plugin: LoadedPlugin; readonly action: ActionTypeDefinition },
    object: ObjectRef,
    env: ActionEnv,
  ): Promise<string> {
    const plain = `action "${found.plugin.name}:${found.action.name}" cannot run now`;
    if (found.action.why === undefined) return plain;
    const stored = await this.store.get(object.type, object.id);
    if (stored === undefined) return plain;
    try {
      const why = await found.action.why(stored, env);
      return why !== undefined && why.length > 0 ? why : plain;
    } catch (error) {
      this.log(
        `plugin "${found.plugin.name}": action "${found.action.name}": why failed: ${messageOf(error)}`,
      );
      return plain;
    }
  }

  /** Runs an action, by `plugin/action` or a unique plain name. */
  async runAction(
    name: string,
    args: unknown,
    options: ActionRunOptions,
  ): Promise<ActionRun> {
    const object = options.object;
    const found = this.findAction(name, object?.type);
    const label = `action "${found.plugin.name}:${found.action.name}"`;
    const env = this.actionEnv(object === undefined ? undefined : { type: object.type, id: object.id });
    const personArgs = validateActionArgs(
      (object === undefined ? undefined : await found.action.argsFor?.(object, env)) ?? found.action.args,
      args,
      label,
    );
    const cause = `action:${found.plugin.name}/${found.action.name}`;
    const runId = options.runId;
    const onAnswer = this.onAnswer;
    const actor = options.actor;
    const answer: Answer | undefined =
      runId === undefined || onAnswer === undefined
        ? undefined
        : (choice, note) => onAnswer(runId, choice, note, actor);

    // The action's own fact records who asked. It is not the object's type, so
    // it never changes the object's data.
    await this.store.append({
      type: "action_invoked",
      ...(object === undefined
        ? {}
        : { object: { type: object.type, id: object.id } }),
      cause,
      data: {
        action: `${found.plugin.name}/${found.action.name}`,
        actor: { via: actor.via, id: actor.id },
      },
    });

    const ctx: ActionContext = {
      plugin: found.plugin.name,
      home: this.home,
      cwd: options.cwd ?? this.cwd,
      store: this.store,
      facts: this.factsFor(cause),
      logger: createPluginLogger(
        this.store.root,
        found.plugin.name,
        "actions",
        found.action.name,
      ),
      signal: options.signal ?? new AbortController().signal,
      settings: this.settingsFor(found.plugin.name),
      secrets: this.secretsFor(found.plugin.name),
      setup: this.setupReader(),
      changes: this.configChanges(),
      runId,
      // A targetless action has no object; it runs from its arguments alone.
      object: object ?? { type: "", id: "", data: {} },
      actor,
      ...(options.startedIn === undefined ? {} : { startedIn: options.startedIn }),
      answer,
      harnesses: this.loadedHarnesses(),
      missingAgents: this.missingAgentSentences(),
      ...(this.runLookup === undefined ? {} : { runLookup: this.runLookup }),
      stepLoaded: (use) => this.stepIndex.has(use),
      models: this.loadedModels(),
      harnessModelsReady: (name) => this.loadedModelsReadyFor(name),
      efforts: this.loadedEfforts(),
      capabilities: this.loadedCapabilities(),
      signedIn: (harness, ask) => this.signedInFor(harness, ask),
      actions: object === undefined ? [] : await this.actionInfosFor(object),
      ...(object === undefined
        ? {}
        : {
            act: (name: string, args: unknown, actOptions?: { readonly yes?: boolean | undefined }) =>
              this.runActionChecked(name, args, {
                object,
                actor,
                ...(actOptions?.yes === undefined ? {} : { yes: actOptions.yes }),
                ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
              }),
          }),
      ...(this.onEvent === undefined
        ? {}
        : { emit: this.actionEmitter(found.plugin.name) }),
      ...(this.onCancelRun === undefined
        ? {}
        : { runs: this.runControl() }),
    };
    const value = await found.action.run(ctx, personArgs);
    if (isActionOutcome(value)) {
      return {
        plugin: found.plugin.name,
        action: found.action.name,
        value: value.text,
        opens: value.opens,
      };
    }
    return {
      plugin: found.plugin.name,
      action: found.action.name,
      value,
    };
  }

  /** The `ctx.emit` of an action: an outside event, never one from `operad`. */
  private actionEmitter(plugin: string): (event: ActionEvent) => Promise<void> {
    const onEvent = this.onEvent;
    return async (event) => {
      if (onEvent === undefined) {
        throw new PluginError(`plugin "${plugin}": emit: no event destination is configured`);
      }
      if (event.source === "operad" || event.source.trim().length === 0) {
        throw new PluginError(
          `plugin "${plugin}": emit: source must be a name other than "operad"`,
        );
      }
      await onEvent({
        source: event.source,
        type: event.type,
        key: event.key,
        hops: 0,
        ...(event.object === undefined ? {} : { object: event.object }),
        ...(event.summary === undefined ? {} : { summary: event.summary }),
        ...(event.data === undefined ? {} : { data: event.data }),
      });
    };
  }

  /** Runs one loaded plugin's `check`; a throw is a failed check, not an error. */
  private async runCheck(plugin: LoadedPlugin): Promise<PluginCheck | undefined> {
    const absent = this.agentMissing(plugin);
    if (absent !== undefined) {
      return {
        plugin: plugin.name,
        ok: true,
        message: `not set up: ${absent}`,
        missing: [{ name: "agent", description: absent }],
      };
    }
    if (plugin.check === undefined) return undefined;
    const ctx: PluginBaseContext = {
      plugin: plugin.name,
      home: this.home,
      cwd: this.cwd,
      store: this.store,
      facts: this.factsFor(`check:${plugin.name}`),
      logger: createPluginLogger(this.store.root, plugin.name, "check"),
      signal: new AbortController().signal,
      settings: this.settingsFor(plugin.name),
      secrets: this.secretsFor(plugin.name),
    };
    try {
      const result = await plugin.check(ctx);
      if (typeof result === "string") {
        return { plugin: plugin.name, ok: true, message: result };
      }
      if (result === undefined) {
        return { plugin: plugin.name, ok: true, message: "ok" };
      }
      const missing = missingItemsOf(result);
      const note = typeof result.note === "string" ? result.note : undefined;
      return {
        plugin: plugin.name,
        ok: true,
        message: note ?? (missing.length === 0 ? "ok" : missing.map((item) => item.description).join("; ")),
        missing,
      };
    } catch (error) {
      return { plugin: plugin.name, ok: false, message: messageOf(error) };
    }
  }

  /** Runs each plugin's optional `check`. */
  async checks(): Promise<readonly PluginCheck[]> {
    const checks: PluginCheck[] = [];
    for (const plugin of this.plugins) {
      const check = await this.runCheck(plugin);
      if (check !== undefined) checks.push(check);
    }
    return checks;
  }

  /**
   * The setup guides (ADR 0010 D7): a loaded plugin's guide with what its check
   * reports missing, an off plugin's guide with the one item `enable`.
   */
  setupReader(): SetupReader {
    const read = async (path: string): Promise<string | undefined> => {
      try {
        return guideBody(await readFile(path, "utf8"));
      } catch {
        return undefined;
      }
    };
    return {
      list: async () => {
        const found: { plugin: string; enabled: boolean }[] = [];
        for (const plugin of this.plugins) {
          if (plugin.guide !== undefined) found.push({ plugin: plugin.name, enabled: true });
        }
        for (const name of this.offNames) {
          if ((await this.disabledGuide?.(name)) !== undefined) found.push({ plugin: name, enabled: false });
        }
        return found;
      },
      get: async (name): Promise<SetupGuide | undefined> => {
        const plugin = this.plugins.find((item) => item.name === name);
        if (plugin !== undefined) {
          if (plugin.guide === undefined) return undefined;
          const text = await read(plugin.guide);
          if (text === undefined) return undefined;
          const check = await this.runCheck(plugin);
          const missing: readonly MissingItem[] =
            check === undefined
              ? []
              : check.ok
                ? (check.missing ?? [])
                : [{ name: "check", description: `the check failed: ${check.message}` }];
          return { plugin: name, enabled: true, text, missing };
        }
        if (!this.offNames.has(name)) return undefined;
        const path = await this.disabledGuide?.(name);
        if (path === undefined) return undefined;
        const text = await read(path);
        if (text === undefined) return undefined;
        return {
          plugin: name,
          enabled: false,
          text,
          missing: [{ name: "enable", description: `the plugin "${name}" is off` }],
        };
      },
    };
  }

  /**
   * The changes to `config.json` a person approves (ADR 0030 D24). The file is
   * read at each call, because it changes while this process runs.
   */
  configChanges(): ConfigChanges {
    const options = { registry: this, home: this.home };
    return {
      previewSwitch: (plugin, enabled) => this.previewSwitch(plugin, enabled),
      switchPlugin: async (plugin, enabled, request) => {
        if (this.pluginSwitch === undefined) {
          throw new PluginError("a plugin is turned on or off by approving in a client of operad, not from this process");
        }
        return this.pluginSwitch(plugin, enabled, request);
      },
      previewSetting: (plugin, key, value) => previewSetting(options, plugin, key, value),
      applySetting: (plugin, key, change) => applySetting(options, plugin, key, change),
    };
  }

  private async previewSwitch(name: string, enabled: boolean): Promise<PluginSwitchPreview> {
    const entries = (await readConfig(this.home)).plugins;
    const entry = entries.find((item) => item.name === name);
    if (entry === undefined && !this.offNames.has(name)) {
      const known = [...new Set([...entries.flatMap((item) => item.name ?? []), ...this.offNames])];
      throw new PluginError(`there is no plugin "${name}"; the plugins: ${known.join(", ")}`);
    }
    const current = entry?.enabled ?? false;
    if (!enabled && !current) throw new PluginError(`the plugin "${name}" is already off`);
    if (enabled && current) {
      // Turning on a plugin that is on installs what it misses again, so it is
      // proposed only for one that is not set up.
      const loaded = this.plugins.find((item) => item.name === name);
      const check = loaded === undefined ? undefined : await this.runCheck(loaded);
      if (loaded !== undefined && (check === undefined || (check.ok && (check.missing?.length ?? 0) === 0))) {
        throw new PluginError(`the plugin "${name}" is already on`);
      }
    }
    const on = new Set(entries.filter((item) => item.enabled).map((item) => item.name));
    return {
      enabled: current,
      also: enabled ? (this.needs[name] ?? []).filter((needed) => !on.has(needed)) : [],
    };
  }

  /**
   * The short form `<command>`: offered only when exactly one plugin declares
   * the name and it is not a kernel verb. A command left without a short form
   * logs nothing; `<plugin> <command>` still reaches it.
   */
  private resolveShortCommands(): ReadonlyMap<
    string,
    { readonly plugin: LoadedPlugin; readonly command: CommandDefinition }
  > {
    const owners = new Map<string, LoadedPlugin[]>();
    for (const plugin of this.plugins) {
      for (const command of plugin.commands) {
        const list = owners.get(command.name);
        if (list === undefined) owners.set(command.name, [plugin]);
        else list.push(plugin);
      }
    }
    const result = new Map<
      string,
      { readonly plugin: LoadedPlugin; readonly command: CommandDefinition }
    >();
    for (const [name, list] of owners) {
      const [only] = list;
      // A name a kernel verb or another plugin also has gets no short form and
      // no log line: every command and serve's reload probe load the plugins,
      // and a line printed there reads as a load problem (serve then refuses
      // the new code). `<plugin> <command>` still reaches it.
      if (this.kernelVerbs.has(name) || list.length > 1 || only === undefined) {
        continue;
      } else {
        const command = only.commands.find((item) => item.name === name);
        if (command !== undefined) result.set(name, { plugin: only, command });
      }
    }
    return result;
  }

  /**
   * Resolves a CLI verb. `<plugin> <verb>` always wins; `<verb>` works when
   * exactly one plugin declares the name and it is not a kernel verb.
   */
  resolveCommand(argv: readonly string[]): ResolvedCommand | undefined {
    const first = argv[0];
    if (first === undefined) return undefined;

    const second = argv[1];
    const named = this.byName.get(first);
    if (named !== undefined && second !== undefined) {
      const command = named.commands.find((item) => item.name === second);
      if (command !== undefined) {
        return {
          plugin: named.name,
          command: command.name,
          argv: argv.slice(2),
        };
      }
    }

    const owner = this.shortCommands.get(first);
    if (owner === undefined) return undefined;
    return {
      plugin: owner.plugin.name,
      command: owner.command.name,
      argv: argv.slice(1),
    };
  }

  /** The verbs the loaded plugins declare, in load order. */
  commandUsages(): readonly CommandUsage[] {
    return this.plugins.flatMap((plugin) =>
      plugin.commands.map((command) => ({ plugin: plugin.name, name: command.name, args: command.args })),
    );
  }

  /** True when the command a CLI verb resolves to takes stdin with these arguments. */
  commandTakesStdin(argv: readonly string[]): boolean {
    const found = this.declaringCommand(argv);
    const stdin = found?.command.stdin;
    return (typeof stdin === "function" ? stdin(found?.argv ?? []) : stdin) === true;
  }

  /**
   * True when the command a CLI verb resolves to is open to agents with these
   * arguments. `caller` is the object whose agent calls, absent for a lead.
   */
  commandOpenToAgents(argv: readonly string[], caller?: string): boolean {
    const found = this.declaringCommand(argv);
    const open = found?.command.agentMayRun;
    return (typeof open === "function" ? open(found?.argv ?? [], caller) : open) === true;
  }

  /** The command a CLI verb resolves to and the arguments after the verb. */
  private declaringCommand(
    argv: readonly string[],
  ): { readonly command: CommandDefinition; readonly argv: readonly string[] } | undefined {
    const resolved = this.resolveCommand(argv);
    if (resolved === undefined) return undefined;
    const command = this.byName
      .get(resolved.plugin)
      ?.commands.find((item) => item.name === resolved.command);
    return command === undefined ? undefined : { command, argv: resolved.argv };
  }

  /** Resolves and runs a CLI verb. Returns undefined when none matches. */
  async runCommand(
    argv: readonly string[],
    options: CommandRunOptions = {},
  ): Promise<CommandRun | undefined> {
    const resolved = this.resolveCommand(argv);
    if (resolved === undefined) return undefined;

    const plugin = this.byName.get(resolved.plugin);
    if (plugin === undefined) {
      throw new PluginError(`plugin "${resolved.plugin}": not loaded`);
    }
    const command = plugin.commands.find(
      (item) => item.name === resolved.command,
    );
    if (command === undefined) {
      throw new PluginError(
        `plugin "${plugin.name}": command "${resolved.command}": not declared`,
      );
    }

    const ctx: CommandContext = {
      plugin: plugin.name,
      home: this.home,
      cwd: options.cwd ?? this.cwd,
      store: this.store,
      facts: this.factsFor(`command:${plugin.name}/${command.name}`),
      logger: createPluginLogger(
        this.store.root,
        plugin.name,
        "commands",
        command.name,
      ),
      signal: options.signal ?? new AbortController().signal,
      settings: this.settingsFor(plugin.name),
      secrets: this.secretsFor(plugin.name),
      setup: this.setupReader(),
      changes: this.configChanges(),
      flows: this.flows().map((entry) => entry.flow.name),
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.caller === undefined ? {} : { caller: options.caller }),
      ...(this.onCancelRun === undefined ? {} : { runs: this.runControl() }),
      harnesses: this.loadedHarnesses(),
      missingAgents: this.missingAgentSentences(),
      harnessCapabilities: (name) => this.loadedCapabilities()[name],
      harnessModels: (name) => this.loadedModelFor(name),
      harnessModelsReady: (name) => this.loadedModelsReadyFor(name),
      harnessEfforts: (name) => this.loadedEfforts()[name],
      signedIn: (harness) => this.signedInFor(harness),
    };
    const value = await command.run(ctx, resolved.argv);
    return { ...resolved, value };
  }

  /**
   * The items plugins ask a person to know about. A hook that throws is
   * logged and shows nothing, so one plugin cannot hide the others.
   */
  async standing(runs?: RunLookup): Promise<readonly StandingEntry[]> {
    // Once the registry is drained its store is about to close: no new work
    // starts, and an item missing until the next tick is not a wrong one.
    if (this.inFlight.draining) return [];
    return await this.inFlight.track(() => this.standingNow(runs));
  }

  /**
   * The object keys a waiting run's item covers besides its own, as every
   * plugin's `waitCovers` names them. A hook that throws is logged and names
   * none.
   */
  async waitCovers(wait: CoveredWait, runs?: RunLookup): Promise<readonly string[]> {
    if (this.inFlight.draining) return [];
    return await this.inFlight.track(async () => {
      const covers = new Set<string>();
      for (const plugin of this.plugins) {
        if (plugin.waitCovers === undefined) continue;
        try {
          const found = await plugin.waitCovers(this.standingContext(plugin.name, runs), wait);
          for (const ref of found) covers.add(`${ref.type}:${ref.id}`);
        } catch (error) {
          if (this.inFlight.draining) break;
          this.log(`plugin "${plugin.name}": waitCovers failed: ${messageOf(error)}`);
        }
      }
      return [...covers];
    });
  }

  private standingContext(plugin: string, runs: RunLookup | undefined): StandingContext {
    const lookup = runs ?? this.runLookup;
    return {
      plugin,
      home: this.home,
      cwd: this.cwd,
      store: this.store,
      facts: this.factsFor(`standing:${plugin}`),
      logger: createPluginLogger(this.store.root, plugin, "standing"),
      signal: new AbortController().signal,
      settings: this.settingsFor(plugin),
      secrets: this.secretsFor(plugin),
      loaded: this.plugins.map((item) => item.name),
      harnesses: this.loadedHarnesses(),
      harnessCapabilities: (name) => this.loadedCapabilities()[name],
      harnessModels: (name) => this.loadedModelFor(name),
      harnessEfforts: (name) => this.loadedEfforts()[name],
      ...(lookup === undefined ? {} : { runLookup: lookup }),
      signedIn: (harness) => this.signedInFor(harness),
      stepLoaded: (use) => this.stepIndex.has(use),
    };
  }

  /**
   * Stops starting standing work and waits, a bounded time, for the work that
   * runs. Called before the store of this registry is closed.
   */
  async drain(timeoutMs: number = DRAIN_TIMEOUT_MS): Promise<void> {
    await this.inFlight.drain(timeoutMs);
  }

  /** True once `drain` was called. */
  get draining(): boolean {
    return this.inFlight.draining;
  }

  private async standingNow(runs?: RunLookup): Promise<readonly StandingEntry[]> {
    const items: StandingEntry[] = [];
    for (const plugin of this.plugins) {
      if (plugin.standing === undefined) continue;
      try {
        const found = await plugin.standing(this.standingContext(plugin.name, runs));
        for (const item of found) {
          const object =
            item.object === undefined
              ? undefined
              : await this.store.get(item.object.type, item.object.id);
          // An item about an object that is gone says nothing.
          if (item.object !== undefined && object === undefined) continue;
          items.push({
            plugin: plugin.name,
            id: item.id,
            prompt: item.prompt,
            actions: object === undefined ? [] : await this.actionsHolding(object, item.actions),
            ...(item.object === undefined ? {} : { object: item.object }),
            ...(item.announce === false ? { announce: false as const } : {}),
            ...(item.covers === undefined || item.covers.length === 0
              ? {}
              : { covers: item.covers.map((ref) => `${ref.type}:${ref.id}`) }),
          });
        }
      } catch (error) {
        // Work that ends after the drain belongs to a store that is closing:
        // stop quietly and keep what earlier plugins already gave.
        if (this.inFlight.draining) return items;
        this.log(`plugin "${plugin.name}": standing failed: ${messageOf(error)}`);
      }
    }
    return items;
  }

  /**
   * The actions whose `when` holds for the object, of those `only` names when
   * it is given, and without those a waiting run's item leaves off when
   * `onWait`; a throwing `when` is logged and hidden.
   */
  private async actionsHolding(
    object: StoredObject,
    only?: readonly string[] | undefined,
    onWait = false,
  ): Promise<readonly PendingActionView[]> {
    const held: { plugin: string; action: string; rank: number }[] = [];
    const env = this.actionEnv({ type: object.type, id: object.id });
    for (const { plugin, action } of this.actionsFor(object.type)) {
      if (only !== undefined && !only.includes(`${plugin.name}:${action.name}`)) continue;
      if (onWait && action.offeredOnWaits === false) continue;
      let holds: unknown;
      try {
        holds = await action.when(object.data, env);
      } catch (error) {
        this.log(
          `plugin "${plugin.name}": action "${action.name}": when failed: ${messageOf(error)}`,
        );
        continue;
      }
      if (holds === true) {
        held.push({ plugin: plugin.name, action: action.name, rank: rankOf(action, object.data) });
      }
    }
    return sortByRank(held).map(({ plugin, action }) => ({ plugin, action }));
  }

  /**
   * Computes the pending view: for each waiting run, the object's state and
   * the actions whose `when` holds. A throwing `when` is logged and hidden.
   */
  async pending(runs: readonly WaitingRun[]): Promise<readonly PendingEntry[]> {
    const entries: PendingEntry[] = [];
    for (const run of runs) {
      const object = await this.store.get(run.object.type, run.object.id);
      if (object === undefined) {
        // The run still waits; show it without actions instead of hiding it.
        if (!this.reportedMissing.has(run.runId)) {
          this.reportedMissing.add(run.runId);
          this.log(
            `pending: run "${run.runId}" waits on ${run.object.type} "${run.object.id}", which is not in the store`,
          );
        }
        entries.push({
          runId: run.runId,
          prompt: run.prompt,
          choices: run.choices,
          ...(run.choiceInfo === undefined ? {} : { choiceInfo: run.choiceInfo }),
          object: {
            type: run.object.type,
            id: run.object.id,
            data: {},
            version: 0,
            cause: "missing",
            at: run.lastFactAt ?? 0,
          },
          actions: [],
        });
        continue;
      }

      const actions = await this.actionsHolding(object, undefined, true);
      entries.push({
        runId: run.runId,
        prompt: run.prompt,
        choices: run.choices,
        ...(run.choiceInfo === undefined ? {} : { choiceInfo: run.choiceInfo }),
        object,
        actions,
      });
    }
    return entries;
  }

  /**
   * Gives the standing and action hooks the kernel's runs, so a plugin does not
   * offer a second run while one is live. `serve` calls it once its log is open.
   */
  useRunLookup(runs: RunLookup | undefined): void {
    this.runLookup = runs;
  }

  /** Runs each plugin's `onTick` once; a failure is logged, not raised. */
  async tick(runs?: RunLookup): Promise<void> {
    for (const plugin of this.plugins) {
      if (plugin.onTick === undefined) continue;
      const ctx: TickContext = {
        plugin: plugin.name,
        home: this.home,
        cwd: this.cwd,
        store: this.store,
        facts: this.factsFor(`tick:${plugin.name}`),
        logger: createPluginLogger(this.store.root, plugin.name, "tick"),
        signal: new AbortController().signal,
        settings: this.settingsFor(plugin.name),
        secrets: this.secretsFor(plugin.name),
        ...(runs === undefined ? {} : { runLookup: runs }),
        ...(this.onCancelRun === undefined ? {} : { runs: this.runControl() }),
        loaded: this.plugins.map((item) => item.name),
        start: async (flowOrRequest, objectArg, accessArg) => {
          const request: StartRunRequest =
            typeof flowOrRequest === "string"
              ? {
                  plugin: plugin.name,
                  flow: flowOrRequest,
                  ...(objectArg === undefined ? {} : { object: objectArg }),
                  ...(accessArg === undefined ? {} : { access: accessArg }),
                }
              : {
                  plugin: plugin.name,
                  flow: flowOrRequest.flow,
                  ...(flowOrRequest.params === undefined
                    ? {}
                    : { params: flowOrRequest.params }),
                  ...(flowOrRequest.object === undefined
                    ? {}
                    : {
                        object:
                          typeof flowOrRequest.object === "string"
                            ? parseObjectKeyMaybe(flowOrRequest.object)
                            : flowOrRequest.object,
                      }),
                  ...(flowOrRequest.trigger === undefined
                    ? {}
                    : { trigger: flowOrRequest.trigger }),
                  ...(flowOrRequest.access === undefined
                    ? {}
                    : { access: flowOrRequest.access }),
                };
          const found = this.flow(request.flow);
          if (found === undefined || found.plugin !== plugin.name) {
            throw new PluginError(
              `plugin "${plugin.name}": flow "${request.flow}": not declared`,
            );
          }
          this.checkAccess(request.flow, request.access);
          this.starts.push(request);
          if (this.onStartRun !== undefined) {
            await this.onStartRun(request);
          }
        },
        declareFlow: (flow) => {
          this.declareFlow(plugin.name, flow);
        },
        answer: async (runId, choice, note) => {
          if (this.onAnswer === undefined) {
            throw new PluginError(
              `plugin "${plugin.name}": answer: no answer handler is installed`,
            );
          }
          await this.onAnswer(runId, choice, note, {
            via: "plugin",
            id: plugin.name,
          });
        },
      };
      try {
        await plugin.onTick(ctx);
      } catch (error) {
        this.log(`plugin "${plugin.name}": onTick failed: ${messageOf(error)}`);
      }
    }
  }

  /**
   * The run starts plugins asked for that nobody took yet. Reading does not
   * drain; a loop that ticks each pass calls `takeStartedRuns()` instead.
   */
  get startedRuns(): readonly StartRunRequest[] {
    return [...this.starts];
  }

  /** The loaded plugins that start a source, with the function that starts each one. */
  sourcePlugins(): readonly {
    readonly plugin: string;
    readonly start: (ctx: SourceContext) => MaybePromise<SourceHandle> | SourceHandle;
    readonly startsWithoutRules: boolean;
  }[] {
    return this.plugins.flatMap((plugin) =>
      plugin.start === undefined
        ? []
        : [{ plugin: plugin.name, start: plugin.start, startsWithoutRules: plugin.startsWithoutRules }],
    );
  }

  /**
   * The repositories the loaded plugins registered (their project settings),
   * read now. A plugin that cannot list its own is logged and passed over;
   * `onError` hears the same line, so a caller that needs the whole list can
   * tell an empty list from one it could not read.
   */
  async registeredRepositories(options: {
    readonly onError?: ((plugin: string, message: string) => void) | undefined;
  } = {}): Promise<readonly SettingsRepository[]> {
    const found: SettingsRepository[] = [];
    for (const plugin of this.plugins) {
      if (plugin.projectSettings === undefined) continue;
      try {
        found.push(...(await plugin.projectSettings.repositories({ store: this.store })));
      } catch (error) {
        const message = `plugin "${plugin.name}": listing repositories failed: ${messageOf(error)}`;
        this.log(message);
        options.onError?.(plugin.name, message);
      }
    }
    return found;
  }

  /**
   * Starts each source plugin. A source that throws is logged and skipped, so
   * one broken source cannot stop the others or the loop.
   */
  async startSources(options: {
    readonly rules: readonly TriggerRule[];
    readonly clock: () => number;
    readonly emit: (event: TriggerEvent) => MaybePromise<void>;
    readonly client: ClientApi;
    readonly signal?: AbortSignal | undefined;
    /** False when the rules could not be loaded: only `startsWithoutRules` plugins start. */
    readonly rulesLoaded?: boolean | undefined;
    /**
     * Called as each source's start ends, before the next one starts; without
     * a handle when it failed or was not started.
     */
    readonly onSettled?: ((plugin: string, handle: SourceHandle | undefined) => void) | undefined;
  }): Promise<readonly { readonly plugin: string; readonly handle: SourceHandle }[]> {
    const running: { plugin: string; handle: SourceHandle }[] = [];
    for (const plugin of this.plugins) {
      if (plugin.start === undefined) continue;
      if (options.rulesLoaded === false && plugin.startsWithoutRules !== true) {
        options.onSettled?.(plugin.name, undefined);
        continue;
      }
      const emit = async (event: SourceEvent): Promise<void> => {
        const trigger: TriggerEvent = {
          source: event.source ?? plugin.name,
          key: event.key,
          type: event.type,
          ...(event.object === undefined ? {} : { object: event.object }),
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          ...(event.data === undefined ? {} : { data: event.data }),
          ...(event.link === undefined ? {} : { link: event.link }),
          hops: 0,
        };
        try {
          await options.emit(trigger);
        } catch (error) {
          this.log(
            `plugin "${plugin.name}": emit failed: ${messageOf(error)}`,
          );
        }
      };
      const harnesses = (): readonly string[] => this.loadedHarnesses();
      const ctx: SourceContext = {
        plugin: plugin.name,
        home: this.home,
        cwd: this.cwd,
        store: this.store,
        facts: this.factsFor(`source:${plugin.name}`),
        logger: createPluginLogger(this.store.root, plugin.name, "source"),
        signal: options.signal ?? new AbortController().signal,
        rules: options.rules,
        clock: options.clock,
        // Asked at each read, so an agent installed while sources run is seen.
        get harnesses() {
          return harnesses();
        },
        harnessCapabilities: (name) => this.loadedCapabilities()[name],
        harnessModels: (name) => this.loadedModelFor(name),
        harnessEfforts: (name) => this.loadedEfforts()[name],
        settings: this.settingsFor(plugin.name),
        secrets: this.secretsFor(plugin.name),
        emit,
        client: options.client,
        repositories: () => this.registeredRepositories(),
        harnessCommand: (name) => this.interactiveCommandFor(name),
        signedIn: (name) => this.signedInFor(name),
        setup: this.setupReader(),
        ...(this.onCancelRun === undefined ? {} : { runs: this.runControl() }),
      };
      let handle: SourceHandle | undefined;
      try {
        handle = await plugin.start(ctx);
        running.push({ plugin: plugin.name, handle });
      } catch (error) {
        this.log(`plugin "${plugin.name}": start failed: ${messageOf(error)}`);
      }
      options.onSettled?.(plugin.name, handle);
    }
    return running;
  }

  /**
   * Removes and returns the start requests collected so far, or the oldest
   * `count` of them, so a loop drains only what it has tried.
   */
  takeStartedRuns(count?: number): StartRunRequest[] {
    return count === undefined ? this.starts.splice(0) : this.starts.splice(0, count);
  }

  /** The actions declared on an object's type, each with whether it is available now. */
  private async actionInfosFor(object: RunObject): Promise<readonly ActionInfo[]> {
    const env = this.actionEnv({ type: object.type, id: object.id });
    const holding = new Set<string>();
    for (const { plugin, action } of this.actionsFor(object.type)) {
      let holds: unknown;
      try {
        holds = await action.when(object.data, env);
      } catch (error) {
        this.log(
          `plugin "${plugin.name}": action "${action.name}": when failed: ${messageOf(error)}`,
        );
        continue;
      }
      if (holds === true) holding.add(`${plugin.name}:${action.name}`);
    }
    return this.actionInfos
      .filter((info) => info.on === object.type)
      .map((info) => ({ ...info, available: holding.has(info.name) }));
  }

  private actionsFor(
    type: string,
  ): readonly {
    readonly plugin: LoadedPlugin;
    readonly action: ActionTypeDefinition;
  }[] {
    const found: {
      readonly plugin: LoadedPlugin;
      readonly action: ActionTypeDefinition;
    }[] = [];
    for (const plugin of this.plugins) {
      for (const action of plugin.actions) {
        if (action.on === type) found.push({ plugin, action });
      }
    }
    return found;
  }

  private findAction(
    name: string,
    objectType?: string | undefined,
  ): { readonly plugin: LoadedPlugin; readonly action: ActionTypeDefinition } {
    const named = splitActionName(name);
    if (named !== undefined) {
      const pluginName = named.plugin;
      const actionName = named.action;
      const plugin = this.byName.get(pluginName);
      if (plugin !== undefined) {
        const action = plugin.actions.find(
          (item) =>
            item.name === actionName &&
            (objectType === undefined
              ? item.on === undefined
              : item.on === objectType),
        );
        if (action !== undefined) return { plugin, action };
        const other = plugin.actions.find((item) => item.name === actionName);
        if (other !== undefined) {
          this.requireActionObject(plugin, other, objectType);
        }
      }
    }

    let found:
      | {
          readonly plugin: LoadedPlugin;
          readonly actions: readonly ActionTypeDefinition[];
        }
      | undefined;
    for (const plugin of this.plugins) {
      const matches = plugin.actions.filter((action) => action.name === name);
      if (matches.length === 0) continue;
      if (found !== undefined) {
        throw new PluginError(
          `action "${name}": declared by plugins "${found.plugin.name}" and "${plugin.name}", use "<plugin>/<action>"`,
        );
      }
      found = { plugin, actions: matches };
    }
    if (found === undefined) {
      throw new PluginError(`action "${name}": no loaded plugin declares it`);
    }
    const action =
      found.actions.find((item) =>
        objectType === undefined ? item.on === undefined : item.on === objectType,
      ) ?? found.actions[0];
    if (action === undefined) {
      throw new PluginError(`action "${name}": no loaded plugin declares it`);
    }
    this.requireActionObject(found.plugin, action, objectType);
    return { plugin: found.plugin, action };
  }

  private requireActionObject(
    plugin: LoadedPlugin,
    action: ActionTypeDefinition,
    objectType?: string | undefined,
  ): void {
    if (objectType === undefined) {
      if (action.on !== undefined) {
        throw new PluginError(
          `plugin "${plugin.name}": action "${action.name}": on: expected no object, got object type "${action.on}"`,
        );
      }
      return;
    }
    if (action.on !== objectType) {
      throw new PluginError(
        `plugin "${plugin.name}": action "${action.name}": on: expected object type "${action.on ?? "none"}", got "${objectType}"`,
      );
    }
  }

  private resolveKeys(
    userKeys: KeyBindings,
  ): ReadonlyMap<string, KeyBinding> {
    const known = new Map(
      this.actionInfos.map((info) => [info.name, info] as const),
    );
    const bindings = new Map<string, KeyBinding>();

    for (const plugin of this.plugins) {
      for (const [key, target] of Object.entries(plugin.keys)) {
        const info = known.get(target);
        if (info === undefined) {
          throw new PluginError(
            `plugin "${plugin.name}": keys.${key}: "${target}" is not a loaded action`,
          );
        }
        const existing = bindings.get(key);
        if (existing !== undefined) {
          this.log(
            `key "${key}": plugin "${plugin.name}" would bind "${target}", but "${existing.name}" already uses it; keeping "${existing.name}"`,
          );
          continue;
        }
        bindings.set(key, {
          key,
          plugin: info.plugin,
          action: info.action,
          name: info.name,
          source: "plugin",
        });
      }
    }

    for (const [key, target] of Object.entries(userKeys)) {
      const info = known.get(target);
      if (info === undefined) {
        this.log(
          `key "${key}": "${target}" is not a loaded action; the key is ignored`,
        );
        continue;
      }
      bindings.set(key, {
        key,
        plugin: info.plugin,
        action: info.action,
        name: info.name,
        source: "user",
      });
    }

    return bindings;
  }

  private factsFor(cause: string): FactWriter {
    return {
      append: (input: FactInput) =>
        this.store.append({ ...input, cause: input.cause ?? cause }),
    };
  }

  private secretsFor(plugin: string): SecretStore {
    return new FileSecretStore({ home: this.home, plugin });
  }

  private runControl(): RunControl {
    const onCancelRun = this.onCancelRun;
    const onRunActive = this.onRunActive;
    return {
      cancel: async (runId, flow) => {
        if (onCancelRun !== undefined) return await onCancelRun(runId, flow);
        return false;
      },
      active: async (runId) => {
        if (onRunActive !== undefined) return await onRunActive(runId);
        return undefined;
      },
    };
  }

  private log(message: string): void {
    this.onLog(message);
  }
}
