/**
 * The checks a registry runs on each plugin definition before it uses one: the
 * normalization of the fields a plugin declares, and the rules that span all
 * plugins of a set.
 */
import { isAbsolute } from "node:path";
import { ALL_FILTER } from "./filters.ts";
import type { FlowDefinition, StepType } from "../flow/types.ts";
import type { JsonValue } from "../log/types.ts";
import { FlowError, validateFlow } from "../flow/validate.ts";
import { normalizeActionArgs, noteProperty } from "./action-schema.ts";
import { messageOf, PluginError } from "./errors.ts";
import { isRangeSyntax } from "./semver.ts";
import { END_RESULTS, isEndResult } from "./usage.ts";
import { parseTriggerRules, TriggerError } from "../trigger/rules.ts";
import type { TriggerRule } from "../trigger/types.ts";
import {
  OPERAD_PLUGIN_VERSION,
  type ActionArgsSchema,
  type ActionTypeDefinition,
  type AgentMissing,
  type AskRequest,
  type CommandDefinition,
  type HarnessCapabilities,
  type HarnessEfforts,
  type HarnessEffortsSource,
  type HarnessModelCapability,
  type HarnessModelContext,
  type HarnessModelInfo,
  type HarnessModels,
  type KeyBindings,
  type MaybePromise,
  type ObjectFilterDefinition,
  type ObjectTypeDefinition,
  type ObjectViews,
  type PluginBaseContext,
  type PluginCheckReturn,
  type PluginKind,
  type PluginRequires,
  type ProjectSettingsDeclaration,
  type ProjectSettingsFile,
  type SourceContext,
  type SourceHandle,
  type PluginDefinition,
  type StandingContext,
  type SignInAsk,
  type StandingItem,
  type StepLimitDefinition,
  type StepTypeDefinition,
  type TickContext,
} from "./types.ts";
import { isRecord, parseObjectId } from "../util.ts";

export interface NormalizedPlugin {
  readonly name: string;
  readonly kind: PluginKind;
  readonly version: string;
  readonly objects: readonly ObjectTypeDefinition[];
  readonly actions: readonly ActionTypeDefinition[];
  readonly steps: readonly StepTypeDefinition[];
  readonly flows: readonly unknown[];
  readonly commands: readonly CommandDefinition[];
  readonly views: Readonly<Record<string, ObjectViews>>;
  readonly keys: KeyBindings;
  readonly rules: readonly TriggerRule[];
  readonly onTick: ((ctx: TickContext) => MaybePromise<void>) | undefined;
  readonly standing:
    | ((ctx: StandingContext) => MaybePromise<readonly StandingItem[]>)
    | undefined;
  readonly waitCovers: PluginDefinition["waitCovers"];
  readonly start:
    | ((ctx: SourceContext) => MaybePromise<SourceHandle> | SourceHandle)
    | undefined;
  readonly startsWithoutRules: boolean;
  readonly interactiveCommand: InteractiveCommand | undefined;
  readonly check:
    | ((ctx: PluginBaseContext) => MaybePromise<PluginCheckReturn>)
    | undefined;
  readonly guide: string | undefined;
  readonly guideTitle: string | undefined;
  readonly settingsSchema: ActionArgsSchema | undefined;
  /** The plugin's objects belong under a client's settings view. */
  readonly objectsUnderSettings: boolean;
  readonly listTitle: string | undefined;
  readonly projectSettings: ProjectSettingsDeclaration | undefined;
  readonly enforces: readonly string[];
  readonly models:
    | HarnessModels
    | ((
        settings: Readonly<Record<string, JsonValue>>,
        context: HarnessModelContext,
      ) => HarnessModels)
    | undefined;
  readonly modelsReady:
    | ((
        settings: Readonly<Record<string, JsonValue>>,
        context: HarnessModelContext,
      ) => MaybePromise<HarnessModels>)
    | undefined;
  readonly efforts: HarnessEffortsSource | undefined;
  readonly capabilities: HarnessCapabilities;
  readonly signedIn:
    | ((settings: Readonly<Record<string, JsonValue>>, ask?: SignInAsk) => MaybePromise<boolean | undefined>)
    | undefined;
  readonly agentMissing: AgentMissing | undefined;
  readonly requires: PluginRequires | undefined;
}

export interface LoadedPlugin extends Omit<NormalizedPlugin, "flows"> {
  readonly flows: readonly FlowDefinition[];
}

const KINDS: readonly PluginKind[] = [
  "domain",
  "harness",
  "stage",
  "channel",
  "source",
  "action",
];

export function noteInfo(
  args: ActionArgsSchema | undefined,
): { readonly name: string | undefined; readonly required: boolean } {
  const note = noteProperty(args);
  return { name: note?.name, required: note?.required === true };
}

/** Splits `<plugin>:<action>` or `<plugin>/<action>` without splitting an id. */
export function splitActionName(
  name: string,
): { readonly plugin: string; readonly action: string } | undefined {
  const colon = name.indexOf(":");
  const slash = name.indexOf("/");
  const at = colon > 0 ? colon : slash > 0 ? slash : -1;
  if (at <= 0 || at === name.length - 1) return undefined;
  return { plugin: name.slice(0, at), action: name.slice(at + 1) };
}

/** The step param `askGraceSecs`, when the step's params carry one. */
export function askGraceOf(params: unknown): unknown {
  return isRecord(params) ? params.askGraceSecs : undefined;
}

/** The smaller of the grace seconds that are set. */
export function narrowerOf(...values: readonly unknown[]): number | undefined {
  let result: number | undefined;
  for (const value of values) {
    if (typeof value !== "number") continue;
    result = result === undefined ? value : Math.min(result, value);
  }
  return result;
}

export function parseObjectKeyMaybe(key: string): { readonly type: string; readonly id: string } {
  return parseObjectId(key) ?? { type: "object", id: key };
}

function isPluginKind(value: unknown): value is PluginKind {
  return (
    value === "domain" ||
    value === "harness" ||
    value === "stage" ||
    value === "channel" ||
    value === "source" ||
    value === "action"
  );
}

function normalizeViews(
  value: unknown,
  at: string,
  objects: readonly ObjectTypeDefinition[],
): Readonly<Record<string, ObjectViews>> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new PluginError(`${at}: must be an object`);
  }
  const known = new Set(objects.map((object) => object.name));
  const views: Record<string, ObjectViews> = {};
  for (const [type, raw] of Object.entries(value)) {
    if (!known.has(type)) {
      throw new PluginError(`${at}.${type}: the plugin declares no object type "${type}"`);
    }
    if (!isRecord(raw)) {
      throw new PluginError(`${at}.${type}: must be an object`);
    }
    if (typeof raw.row !== "function") {
      throw new PluginError(`${at}.${type}: row: must be a function`);
    }
    if (typeof raw.sections !== "function") {
      throw new PluginError(`${at}.${type}: sections: must be a function`);
    }
    if (typeof raw.load !== "function") {
      throw new PluginError(`${at}.${type}: load: must be a function`);
    }
    if (raw.sectionAlias !== undefined && typeof raw.sectionAlias !== "function") {
      throw new PluginError(`${at}.${type}: sectionAlias: must be a function`);
    }
    if (raw.showScope !== undefined && typeof raw.showScope !== "function") {
      throw new PluginError(`${at}.${type}: showScope: must be a function`);
    }
    if (raw.context !== undefined && typeof raw.context !== "function") {
      throw new PluginError(`${at}.${type}: context: must be a function`);
    }
    if (raw.skills !== undefined && typeof raw.skills !== "function") {
      throw new PluginError(`${at}.${type}: skills: must be a function`);
    }
    if (raw.file !== undefined && typeof raw.file !== "function") {
      throw new PluginError(`${at}.${type}: file: must be a function`);
    }
    if (raw.growthObjects !== undefined && typeof raw.growthObjects !== "function") {
      throw new PluginError(`${at}.${type}: growthObjects: must be a function`);
    }
    if (raw.tail !== undefined && typeof raw.tail !== "function") {
      throw new PluginError(`${at}.${type}: tail: must be a function`);
    }
    views[type] = {
      row: raw.row as ObjectViews["row"],
      sections: raw.sections as ObjectViews["sections"],
      load: raw.load as ObjectViews["load"],
      ...(raw.sectionAlias === undefined
        ? {}
        : { sectionAlias: raw.sectionAlias as NonNullable<ObjectViews["sectionAlias"]> }),
      ...(raw.showScope === undefined
        ? {}
        : { showScope: raw.showScope as NonNullable<ObjectViews["showScope"]> }),
      ...(raw.context === undefined
        ? {}
        : { context: raw.context as NonNullable<ObjectViews["context"]> }),
      ...(raw.skills === undefined
        ? {}
        : { skills: raw.skills as NonNullable<ObjectViews["skills"]> }),
      ...(raw.file === undefined
        ? {}
        : { file: raw.file as NonNullable<ObjectViews["file"]> }),
      ...(raw.growthObjects === undefined
        ? {}
        : { growthObjects: raw.growthObjects as NonNullable<ObjectViews["growthObjects"]> }),
      ...(raw.tail === undefined
        ? {}
        : { tail: raw.tail as NonNullable<ObjectViews["tail"]> }),
    };
  }
  return views;
}

function normalizeProjectSettings(
  value: unknown,
  at: string,
): ProjectSettingsDeclaration | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new PluginError(`${at}: must be an object`);
  if (typeof value.repositories !== "function") {
    throw new PluginError(`${at}: repositories: must be a function of ({ store })`);
  }
  if (!Array.isArray(value.files)) {
    throw new PluginError(`${at}: files: must be an array`);
  }
  const seen = new Set<string>();
  const files = value.files.map((item: unknown, index: number) => {
    const where = `${at}: files[${index}]`;
    if (!isRecord(item)) throw new PluginError(`${where}: must be an object`);
    const { name, path } = item;
    if (typeof name !== "string" || !/^[a-z][a-z0-9-]*$/.test(name)) {
      throw new PluginError(`${where}: name: must be lowercase letters, digits and -`);
    }
    if (seen.has(name)) throw new PluginError(`${where}: name "${name}" is declared twice`);
    seen.add(name);
    if (
      typeof path !== "string" ||
      !path.endsWith(".json") ||
      path.startsWith("/") ||
      path.split("/").some((part) => part === ".." || part === "" || part === ".")
    ) {
      throw new PluginError(
        `${where}: path: must be a relative .json path under .operad/ without ".."`,
      );
    }
    let schema: ActionArgsSchema | undefined;
    try {
      schema = normalizeActionArgs(item.schema, `${where}: schema`);
    } catch (error) {
      throw new PluginError(messageOf(error), { cause: error });
    }
    if (schema === undefined) throw new PluginError(`${where}: schema: is required`);
    for (const hook of ["check", "derived"]) {
      if (item[hook] !== undefined && typeof item[hook] !== "function") {
        throw new PluginError(`${where}: ${hook}: must be a function`);
      }
    }
    return {
      name,
      path,
      schema,
      ...(item.check === undefined
        ? {}
        : { check: item.check as ProjectSettingsFile["check"] }),
      ...(item.derived === undefined
        ? {}
        : { derived: item.derived as ProjectSettingsFile["derived"] }),
    };
  });
  return {
    repositories: value.repositories as ProjectSettingsDeclaration["repositories"],
    files,
  };
}

function normalizeKeys(value: unknown, at: string): KeyBindings {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new PluginError(`${at}: must be an object`);
  }
  const keys: Record<string, string> = {};
  for (const [key, target] of Object.entries(value)) {
    if (key.trim().length === 0) {
      throw new PluginError(`${at}: a key must be a non-empty string`);
    }
    if (typeof target !== "string" || target.trim().length === 0) {
      throw new PluginError(`${at}.${key}: must name an action as "<plugin>:<action>"`);
    }
    keys[key] = target;
  }
  return keys;
}

/** The default rules a plugin ships, checked by the same validator as the file. */
function normalizeRules(
  value: unknown,
  at: string,
): readonly TriggerRule[] {
  if (value === undefined) return [];
  try {
    return parseTriggerRules(value, `${at}: rules`);
  } catch (error) {
    if (error instanceof TriggerError) {
      throw new PluginError(error.message, { cause: error });
    }
    throw error;
  }
}

function requireNameText(value: unknown, at: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PluginError(`${at}: must be a non-empty string`);
  }
  return value;
}

function optionalArray(value: unknown, at: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new PluginError(`${at}: must be an array`);
  }
  return value as readonly unknown[];
}

function normalizeFilters(
  value: unknown,
  at: string,
): readonly ObjectFilterDefinition[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new PluginError(`${at}: must be an array of filters`);
  }
  const names = new Set<string>();
  const filters: ObjectFilterDefinition[] = [];
  let defaultName: string | undefined;
  value.forEach((raw: unknown, index: number) => {
    const here = `${at}[${index}]`;
    if (!isRecord(raw)) throw new PluginError(`${here}: must be an object`);
    const name = requireNameText(raw.name, `${here}: name`);
    if (name === ALL_FILTER) {
      throw new PluginError(`${here}: name: "${ALL_FILTER}" is added by the kernel`);
    }
    if (names.has(name)) {
      throw new PluginError(`${here}: name: duplicate filter "${name}"`);
    }
    names.add(name);
    if (!Array.isArray(raw.states) || raw.states.length === 0) {
      throw new PluginError(`${here}: states: must be a non-empty array of state names`);
    }
    const states: string[] = [];
    raw.states.forEach((state: unknown, stateIndex: number) => {
      if (typeof state !== "string" || state.trim().length === 0) {
        throw new PluginError(`${here}: states[${stateIndex}]: must be a non-empty string`);
      }
      if (!states.includes(state)) states.push(state);
    });
    if (raw.default !== undefined && typeof raw.default !== "boolean") {
      throw new PluginError(`${here}: default: must be a boolean`);
    }
    if (raw.default === true) {
      if (defaultName !== undefined) {
        throw new PluginError(
          `${here}: default: "${defaultName}" is already the default filter`,
        );
      }
      defaultName = name;
    }
    filters.push({ name, states, ...(raw.default === true ? { default: true } : {}) });
  });
  return filters;
}

function normalizeObjects(
  value: unknown,
  at: string,
): readonly ObjectTypeDefinition[] {
  const names = new Set<string>();
  const objects: ObjectTypeDefinition[] = [];
  optionalArray(value, at).forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new PluginError(`${at}[${index}]: must be an object`);
    }
    const name = requireNameText(entry.name, `${at}[${index}]: name`);
    if (names.has(name)) {
      throw new PluginError(`${at}: duplicate object type "${name}"`);
    }
    names.add(name);
    if (entry.prepare !== undefined && typeof entry.prepare !== "function") {
      throw new PluginError(`${at}[${index}]: prepare: must be a function`);
    }
    if (entry.resolve !== undefined && typeof entry.resolve !== "function") {
      throw new PluginError(`${at}[${index}]: resolve: must be a function`);
    }

    let fields: string[] | undefined;
    if (entry.index !== undefined) {
      if (!Array.isArray(entry.index)) {
        throw new PluginError(`${at}[${index}]: index: must be an array of field names`);
      }
      fields = [];
      entry.index.forEach((field: unknown, fieldIndex: number) => {
        if (typeof field !== "string" || field.trim().length === 0) {
          throw new PluginError(
            `${at}[${index}]: index[${fieldIndex}]: must be a non-empty string`,
          );
        }
        if (fields?.includes(field) === true) {
          throw new PluginError(
            `${at}[${index}]: index: duplicate field "${field}"`,
          );
        }
        fields?.push(field);
      });
    }

    let indexValues: Readonly<Record<string, (data: Record<string, unknown>) => unknown>> | undefined;
    if (entry.indexValues !== undefined) {
      if (!isRecord(entry.indexValues)) {
        throw new PluginError(`${at}[${index}]: indexValues: must be an object of field functions`);
      }
      const values: Record<string, (data: Record<string, unknown>) => unknown> = {};
      for (const [field, value] of Object.entries(entry.indexValues)) {
        if (fields?.includes(field) !== true) {
          throw new PluginError(
            `${at}[${index}]: indexValues.${field}: must name a field in index`,
          );
        }
        if (typeof value !== "function") {
          throw new PluginError(
            `${at}[${index}]: indexValues.${field}: must be a function`,
          );
        }
        values[field] = value as (data: Record<string, unknown>) => unknown;
      }
      indexValues = values;
    }

    if (
      entry.answeredAutomatically !== undefined &&
      typeof entry.answeredAutomatically !== "function"
    ) {
      throw new PluginError(
        `${at}[${index}]: answeredAutomatically: must be a function`,
      );
    }

    if (entry.facts !== undefined && typeof entry.facts !== "function") {
      throw new PluginError(`${at}[${index}]: facts: must be a function`);
    }

    const filters = normalizeFilters(entry.filters, `${at}[${index}]: filters`);

    const unlisted = entry.unlistedStates;
    if (
      unlisted !== undefined &&
      (!Array.isArray(unlisted) || unlisted.some((state) => typeof state !== "string" || state.length === 0))
    ) {
      throw new PluginError(`${at}[${index}]: unlistedStates: must be an array of state names`);
    }

    objects.push({
      name,
      ...(unlisted === undefined ? {} : { unlistedStates: unlisted as readonly string[] }),
      ...(entry.answeredAutomatically === undefined
        ? {}
        : {
            answeredAutomatically: entry.answeredAutomatically as NonNullable<
              ObjectTypeDefinition["answeredAutomatically"]
            >,
          }),
      ...(filters === undefined ? {} : { filters }),
      ...(entry.facts === undefined
        ? {}
        : { facts: entry.facts as NonNullable<ObjectTypeDefinition["facts"]> }),
      ...(entry.schema === undefined ? {} : { schema: entry.schema }),
      ...(entry.resolve === undefined
        ? {}
        : {
            resolve: entry.resolve as NonNullable<
              ObjectTypeDefinition["resolve"]
            >,
          }),
      ...(entry.prepare === undefined
        ? {}
        : { prepare: entry.prepare as NonNullable<ObjectTypeDefinition["prepare"]> }),
      ...(fields === undefined ? {} : { index: fields }),
      ...(indexValues === undefined ? {} : { indexValues }),
    });
  });
  return objects;
}

function normalizeEnforces(value: unknown, at: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new PluginError(`${at}: enforces: must be an array of profile field names`);
  }
  const fields: string[] = [];
  value.forEach((field, index) => {
    if (typeof field !== "string" || field.trim().length === 0) {
      throw new PluginError(
        `${at}: enforces[${index}]: must be a non-empty string`,
      );
    }
    if (fields.includes(field)) {
      throw new PluginError(`${at}: enforces: duplicate field "${field}"`);
    }
    fields.push(field);
  });
  return fields;
}

function normalizeRequires(value: unknown, at: string): PluginRequires | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new PluginError(`${at}: requires: must be an object`);
  }
  let plugins: Record<string, string> | undefined;
  if (value.plugins !== undefined) {
    if (!isRecord(value.plugins)) {
      throw new PluginError(`${at}: requires.plugins: must be an object`);
    }
    plugins = {};
    for (const [name, range] of Object.entries(value.plugins)) {
      if (name.trim().length === 0) {
        throw new PluginError(`${at}: requires.plugins: a plugin name must be non-empty`);
      }
      if (typeof range !== "string" || !isRangeSyntax(range)) {
        throw new PluginError(
          `${at}: requires.plugins.${name}: must be a supported version range (^, ~, >= or exact)`,
        );
      }
      plugins[name] = range;
    }
  }
  let api: string | undefined;
  if (value.api !== undefined) {
    if (typeof value.api !== "string" || !isRangeSyntax(value.api)) {
      throw new PluginError(
        `${at}: requires.api: must be a supported version range (^, ~, >= or exact)`,
      );
    }
    api = value.api;
  }
  return { ...(plugins === undefined ? {} : { plugins }), ...(api === undefined ? {} : { api }) };
}

/** A step's `calls`: a list of distinct `plugin/step` names. */
function normalizeCalls(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new PluginError(`${at}: calls: must be an array`);
  }
  const seen = new Set<string>();
  for (const [index, call] of (value as readonly unknown[]).entries()) {
    if (typeof call !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(call)) {
      throw new PluginError(
        `${at}: calls[${index}]: must be a step name like "plugin/step"`,
      );
    }
    if (seen.has(call)) {
      throw new PluginError(`${at}: calls[${index}]: duplicate "${call}"`);
    }
    seen.add(call);
  }
  return [...seen];
}

function normalizeSteps(
  value: unknown,
  at: string,
): readonly StepTypeDefinition[] {
  const names = new Set<string>();
  const steps: StepTypeDefinition[] = [];
  optionalArray(value, at).forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new PluginError(`${at}[${index}]: must be an object`);
    }
    const name = requireNameText(entry.name, `${at}[${index}]: name`);
    if (names.has(name)) {
      throw new PluginError(`${at}: duplicate step "${name}"`);
    }
    names.add(name);

    const rawResults = entry.results;
    if (!Array.isArray(rawResults)) {
      throw new PluginError(`${at}[${index}]: results: must be an array`);
    }
    const results = rawResults as readonly unknown[];
    const seen = new Set<string>();
    const normalizedResults: string[] = [];
    results.forEach((result, resultIndex) => {
      if (typeof result !== "string" || result.trim().length === 0) {
        throw new PluginError(
          `${at}[${index}]: results[${resultIndex}]: must be a non-empty string`,
        );
      }
      if (seen.has(result)) {
        throw new PluginError(
          `${at}: step "${name}": duplicate result "${result}"`,
        );
      }
      seen.add(result);
      normalizedResults.push(result);
    });

    if (typeof entry.run !== "function") {
      throw new PluginError(`${at}[${index}]: run: must be a function`);
    }
    if (entry.onNoResult !== undefined && typeof entry.onNoResult !== "function") {
      throw new PluginError(`${at}[${index}]: onNoResult: must be a function`);
    }
    steps.push({
      name,
      results: normalizedResults,
      ...(entry.calls === undefined
        ? {}
        : { calls: normalizeCalls(entry.calls, `${at}[${index}]`) }),
      ...(entry.grants === undefined
        ? {}
        : { grants: normalizeFlag(entry.grants, "grants", `${at}[${index}]`) }),
      ...(entry.callsNamedByData === undefined
        ? {}
        : {
            callsNamedByData: normalizeFlag(
              entry.callsNamedByData,
              "callsNamedByData",
              `${at}[${index}]`,
            ),
          }),
      ...(entry.resumable === undefined
        ? {}
        : { resumable: normalizeResumable(entry.resumable, `${at}[${index}]`) }),
      ...(entry.enforces === undefined
        ? {}
        : { enforces: normalizeEnforces(entry.enforces, `${at}[${index}]`) }),
      ...(entry.timeoutSecs === undefined
        ? {}
        : { timeoutSecs: normalizeTimeoutSecs(entry.timeoutSecs, `${at}[${index}]`) }),
      ...(entry.limit === undefined
        ? {}
        : { limit: normalizeLimit(entry.limit, `${at}[${index}]`, name) }),
      run: entry.run as StepTypeDefinition["run"],
      ...(entry.onNoResult === undefined
        ? {}
        : { onNoResult: entry.onNoResult as StepTypeDefinition["onNoResult"] }),
    });
  });
  return steps;
}

function normalizeActions(
  value: unknown,
  at: string,
): readonly ActionTypeDefinition[] {
  const names = new Set<string>();
  const actions: ActionTypeDefinition[] = [];
  optionalArray(value, at).forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new PluginError(`${at}[${index}]: must be an object`);
    }
    const name = requireNameText(entry.name, `${at}[${index}]: name`);
    const on =
      entry.on === undefined
        ? undefined
        : requireNameText(entry.on, `${at}[${index}]: on`);
    const key = `${name}\u0000${on ?? ""}`;
    if (names.has(key)) {
      throw new PluginError(
        on === undefined
          ? `${at}: duplicate action "${name}" that targets no object`
          : `${at}: duplicate action "${name}" on object type "${on}"`,
      );
    }
    names.add(key);

    if (typeof entry.when !== "function") {
      throw new PluginError(`${at}[${index}]: when: must be a function`);
    }
    if (typeof entry.run !== "function") {
      throw new PluginError(`${at}[${index}]: run: must be a function`);
    }
    if (entry.note !== undefined) {
      throw new PluginError(
        `${at}[${index}]: note: is no longer a field; declare a string property with role "note" in args`,
      );
    }

    let args: ActionArgsSchema | undefined;
    try {
      args = normalizeActionArgs(entry.args, `${at}[${index}]: args`);
    } catch (error) {
      throw new PluginError(messageOf(error), {
        cause: error,
      });
    }

    const confirm = entry.confirm;
    if (confirm !== undefined && typeof confirm !== "boolean") {
      throw new PluginError(`${at}[${index}]: confirm: must be a boolean`);
    }
    const offeredOnWaits = entry.offeredOnWaits;
    if (offeredOnWaits !== undefined && typeof offeredOnWaits !== "boolean") {
      throw new PluginError(`${at}[${index}]: offeredOnWaits: must be a boolean`);
    }
    if (
      entry.command !== undefined &&
      typeof entry.command !== "boolean" &&
      (typeof entry.command !== "string" || entry.command.trim().length === 0)
    ) {
      throw new PluginError(`${at}[${index}]: command: must be a boolean or a non-empty string`);
    }
    if (
      entry.creates !== undefined &&
      (typeof entry.creates !== "string" || entry.creates.length === 0)
    ) {
      throw new PluginError(`${at}[${index}]: creates: must be a non-empty string`);
    }
    actions.push({
      name,
      ...(on === undefined ? {} : { on }),
      ...(typeof entry.creates === "string" ? { creates: entry.creates } : {}),
      ...(args === undefined ? {} : { args }),
      ...(confirm === undefined ? {} : { confirm }),
      ...(typeof entry.command === "string" || typeof entry.command === "boolean"
        ? { command: entry.command }
        : {}),
      ...(entry.ends === true ? { ends: true } : {}),
      ...(offeredOnWaits === undefined ? {} : { offeredOnWaits }),
      when: entry.when as ActionTypeDefinition["when"],
      ...(typeof entry.rank === "function"
        ? { rank: entry.rank as NonNullable<ActionTypeDefinition["rank"]> }
        : {}),
      ...(typeof entry.argsFor === "function"
        ? { argsFor: entry.argsFor as NonNullable<ActionTypeDefinition["argsFor"]> }
        : {}),
      ...(typeof entry.settled === "function"
        ? { settled: entry.settled as NonNullable<ActionTypeDefinition["settled"]> }
        : {}),
      ...(typeof entry.why === "function"
        ? { why: entry.why as NonNullable<ActionTypeDefinition["why"]> }
        : {}),
      run: entry.run as ActionTypeDefinition["run"],
    });
  });
  return actions;
}

function normalizeCommands(
  value: unknown,
  at: string,
): readonly CommandDefinition[] {
  const names = new Set<string>();
  const commands: CommandDefinition[] = [];
  optionalArray(value, at).forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new PluginError(`${at}[${index}]: must be an object`);
    }
    const name = requireNameText(entry.name, `${at}[${index}]: name`);
    if (names.has(name)) {
      throw new PluginError(`${at}: duplicate command "${name}"`);
    }
    names.add(name);

    if (typeof entry.args !== "string") {
      throw new PluginError(`${at}[${index}]: args: must be a string`);
    }
    if (typeof entry.run !== "function") {
      throw new PluginError(`${at}[${index}]: run: must be a function`);
    }
    const stdin = entry.stdin;
    if (stdin !== undefined && typeof stdin !== "boolean" && typeof stdin !== "function") {
      throw new PluginError(`${at}[${index}]: stdin: must be a boolean or a function`);
    }
    const agentMayRun = entry.agentMayRun;
    if (agentMayRun !== undefined && typeof agentMayRun !== "boolean" && typeof agentMayRun !== "function") {
      throw new PluginError(`${at}[${index}]: agentMayRun: must be a boolean or a function`);
    }
    commands.push({
      name,
      args: entry.args,
      ...(stdin === undefined ? {} : { stdin: stdin as CommandDefinition["stdin"] }),
      ...(agentMayRun === undefined
        ? {}
        : { agentMayRun: agentMayRun as CommandDefinition["agentMayRun"] }),
      run: entry.run as CommandDefinition["run"],
    });
  });
  return commands;
}

export function normalizePlugin(raw: unknown, index: number): NormalizedPlugin {
  if (!isRecord(raw)) {
    throw new PluginError(`plugin[${index}]: must be an object`);
  }
  const name = requireNameText(raw.name, `plugin[${index}]: name`);
  const at = `plugin "${name}"`;

  if (raw.operadPlugin !== OPERAD_PLUGIN_VERSION) {
    throw new PluginError(
      `${at}: operadPlugin: expected ${OPERAD_PLUGIN_VERSION}, got ${JSON.stringify(raw.operadPlugin)}`,
    );
  }

  const kind = raw.kind;
  if (!isPluginKind(kind)) {
    throw new PluginError(
      `${at}: kind: must be one of ${KINDS.map((item) => `"${item}"`).join(", ")}`,
    );
  }

  const version = requireNameText(raw.version, `${at}: version`);

  let onTick: ((ctx: TickContext) => MaybePromise<void>) | undefined;
  if (raw.onTick !== undefined) {
    if (typeof raw.onTick !== "function") {
      throw new PluginError(`${at}: onTick: must be a function`);
    }
    onTick = raw.onTick as (ctx: TickContext) => MaybePromise<void>;
  }

  let standing: NormalizedPlugin["standing"];
  if (raw.standing !== undefined) {
    if (typeof raw.standing !== "function") {
      throw new PluginError(`${at}: standing: must be a function`);
    }
    standing = raw.standing as NormalizedPlugin["standing"];
  }

  let waitCovers: NormalizedPlugin["waitCovers"];
  if (raw.waitCovers !== undefined) {
    if (typeof raw.waitCovers !== "function") {
      throw new PluginError(`${at}: waitCovers: must be a function`);
    }
    waitCovers = raw.waitCovers as NormalizedPlugin["waitCovers"];
  }

  let check:
    | ((ctx: PluginBaseContext) => MaybePromise<PluginCheckReturn>)
    | undefined;
  let guide: string | undefined;
  if (raw.guide !== undefined) {
    if (typeof raw.guide !== "string" || !isAbsolute(raw.guide)) {
      throw new PluginError(`${at}: guide: must be the absolute path of a SKILL.md`);
    }
    guide = raw.guide;
  }
  if (raw.guideTitle !== undefined && (typeof raw.guideTitle !== "string" || raw.guideTitle === "")) {
    throw new PluginError(`${at}: guideTitle: must be a non-empty string`);
  }
  if (raw.check !== undefined) {
    if (typeof raw.check !== "function") {
      throw new PluginError(`${at}: check: must be a function`);
    }
    check = raw.check as (
      ctx: PluginBaseContext,
    ) => MaybePromise<PluginCheckReturn>;
  }

  let start: NormalizedPlugin["start"];
  if (raw.start !== undefined) {
    if (typeof raw.start !== "function") {
      throw new PluginError(`${at}: start: must be a function`);
    }
    start = raw.start as NormalizedPlugin["start"];
  }

  const objects = normalizeObjects(raw.objects, `${at}: objects`);

  let settingsSchema: ActionArgsSchema | undefined;
  try {
    settingsSchema = normalizeActionArgs(raw.settings, `${at}: settings`);
  } catch (error) {
    throw new PluginError(messageOf(error), { cause: error });
  }

  if (
    raw.objectsUnderSettings !== undefined &&
    typeof raw.objectsUnderSettings !== "boolean"
  ) {
    throw new PluginError(`${at}: objectsUnderSettings: must be a boolean`);
  }

  if (raw.listTitle !== undefined && (typeof raw.listTitle !== "string" || raw.listTitle === "")) {
    throw new PluginError(`${at}: listTitle: must be a non-empty string`);
  }

  const projectSettings = normalizeProjectSettings(
    raw.projectSettings,
    `${at}: projectSettings`,
  );

  return {
    name,
    kind,
    version,
    objects,
    actions: normalizeActions(raw.actions, `${at}: actions`),
    steps: checkHarnessResults(
      normalizeSteps(raw.steps, `${at}: steps`),
      kind,
      at,
    ),
    flows: optionalArray(raw.flows, `${at}: flows`),
    commands: normalizeCommands(raw.commands, `${at}: commands`),
    views: normalizeViews(raw.views, `${at}: views`, objects),
    keys: normalizeKeys(raw.keys, `${at}: keys`),
    rules: normalizeRules(raw.rules, at),
    onTick,
    standing,
    waitCovers,
    start,
    check,
    guide,
    guideTitle: raw.guideTitle,
    settingsSchema,
    objectsUnderSettings: raw.objectsUnderSettings === true,
    listTitle: raw.listTitle,
    projectSettings,
    enforces: normalizeEnforces(raw.enforces, `${at}: enforces`) ?? [],
    models: normalizeModels(raw.models, kind, at),
    modelsReady: normalizeModelsReady(raw.modelsReady, kind, at),
    efforts: normalizeEfforts(raw.efforts, kind, at),
    capabilities: normalizeCapabilities(raw.capabilities, kind, at),
    signedIn: normalizeSignedIn(raw.signedIn, kind, at),
    agentMissing: normalizeAgentMissing(raw.agentMissing, kind, at),
    startsWithoutRules: raw.startsWithoutRules === true,
    interactiveCommand: normalizeInteractiveCommand(raw.interactiveCommand, kind, at),
    requires: normalizeRequires(raw.requires, at),
  };
}

/** The models a harness plugin declares: a list of names and the default among them, or null. */
function normalizeModels(
  value: unknown,
  kind: string,
  at: string,
): HarnessModels | ((settings: Readonly<Record<string, JsonValue>>, context: HarnessModelContext) => HarnessModels) | undefined {
  if (typeof value === "function") {
    if (kind !== "harness") throw new PluginError(`${at}: models: only a harness plugin declares models`);
    const source = value as (
      settings: Readonly<Record<string, JsonValue>>,
      context: HarnessModelContext,
    ) => unknown;
    return (settings, context) => {
      const raw = source(settings, context);
      const levels = normalizeModelLevels(raw, kind, at);
      return levels === undefined ? { list: [], default: null } : levels;
    };
  }
  return normalizeModelLevels(value, kind, at);
}

/** A harness plugin's `modelsReady` hook: a list, possibly after waiting for one refresh. */
function normalizeModelsReady(
  value: unknown,
  kind: string,
  at: string,
): ((settings: Readonly<Record<string, JsonValue>>, context: HarnessModelContext) => MaybePromise<HarnessModels>) | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") throw new PluginError(`${at}: modelsReady: only a harness plugin declares modelsReady`);
  if (typeof value !== "function") throw new PluginError(`${at}: modelsReady: must be a function`);
  const source = value as (
    settings: Readonly<Record<string, JsonValue>>,
    context: HarnessModelContext,
  ) => unknown;
  return async (settings, context) => {
    const raw = await source(settings, context);
    const levels = normalizeModelLevels(raw, kind, at);
    return levels === undefined ? { list: [], default: null } : levels;
  };
}

/** The capabilities a model declares, as the names a client shows. */
const MODEL_CAPABILITIES = ["vision", "reasoning", "tools", "web"] as const;

function normalizeModelCapabilities(value: unknown, at: string): readonly HarnessModelCapability[] | undefined {
  if (value === undefined) return undefined;
  const found: HarnessModelCapability[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== "string" || !(MODEL_CAPABILITIES as readonly string[]).includes(item)) {
        throw new PluginError(`${at}: must be one of ${MODEL_CAPABILITIES.join(", ")}`);
      }
      found.push(item as HarnessModelCapability);
    }
  } else if (isRecord(value)) {
    for (const capability of MODEL_CAPABILITIES) {
      const on = value[capability];
      if (on !== undefined && typeof on !== "boolean") {
        throw new PluginError(`${at}.${capability}: must be a boolean`);
      }
      if (on === true) found.push(capability);
    }
    for (const key of Object.keys(value)) {
      if (!(MODEL_CAPABILITIES as readonly string[]).includes(key)) {
        throw new PluginError(`${at}.${key}: not a model capability`);
      }
    }
  } else {
    throw new PluginError(`${at}: must be an array of capabilities or an object of booleans`);
  }
  return found.length === 0 ? undefined : found;
}

/** One model's description, as the harness declares it. */
function normalizeModelInfo(value: unknown, at: string, id: string): HarnessModelInfo {
  if (!isRecord(value)) throw new PluginError(`${at}: must be an object`);
  const declared = value.id;
  if (declared !== undefined && (typeof declared !== "string" || declared.length === 0)) {
    throw new PluginError(`${at}.id: must be a non-empty string`);
  }
  if (declared !== undefined && declared !== id) {
    throw new PluginError(`${at}.id: must be "${id}"`);
  }
  const known = new Set(["id", "name", "provider", "window", "capabilities", ...MODEL_CAPABILITIES]);
  for (const key of Object.keys(value)) {
    if (!known.has(key)) throw new PluginError(`${at}.${key}: not a model field`);
  }
  const name = value.name;
  if (name !== undefined && (typeof name !== "string" || name.length === 0)) {
    throw new PluginError(`${at}.name: must be a non-empty string`);
  }
  const provider = value.provider;
  if (provider !== undefined && (typeof provider !== "string" || provider.length === 0)) {
    throw new PluginError(`${at}.provider: must be a non-empty string`);
  }
  const window = value.window;
  if (window !== undefined && (typeof window !== "number" || !Number.isInteger(window) || window <= 0)) {
    throw new PluginError(`${at}.window: must be a positive whole number`);
  }
  const found = new Set<HarnessModelCapability>();
  for (const capability of MODEL_CAPABILITIES) {
    const on = value[capability];
    if (on === true) found.add(capability);
    else if (on !== undefined && typeof on !== "boolean") {
      throw new PluginError(`${at}.${capability}: must be a boolean`);
    }
  }
  for (const capability of normalizeModelCapabilities(value.capabilities, `${at}.capabilities`) ?? []) {
    found.add(capability);
  }
  const capabilities = MODEL_CAPABILITIES.filter((capability) => found.has(capability));
  return {
    id,
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof provider === "string" ? { provider } : {}),
    ...(typeof window === "number" ? { window } : {}),
    ...(capabilities.length === 0 ? {} : { capabilities }),
  };
}

/** The descriptions a harness gives beside its list, by model id. */
function normalizeModelInfoMap(
  value: unknown,
  list: readonly string[],
  at: string,
): Readonly<Record<string, HarnessModelInfo>> | undefined {
  if (value === undefined) return undefined;
  const info: Record<string, HarnessModelInfo> = {};
  const add = (raw: unknown, id: string, where: string): void => {
    if (!list.includes(id)) {
      throw new PluginError(`${where}: must be one of the models in the list`);
    }
    info[id] = normalizeModelInfo(raw, where, id);
  };
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) {
        throw new PluginError(`${at}: models.info[${index}].id: must be a non-empty string`);
      }
      add(item, item.id, `${at}: models.info[${index}]`);
    });
  } else if (isRecord(value)) {
    for (const [id, item] of Object.entries(value)) {
      add(item, id, `${at}: models.info.${id}`);
    }
  } else {
    throw new PluginError(`${at}: models.info: must be an object or an array`);
  }
  return Object.keys(info).length === 0 ? undefined : info;
}

/** The list, fallback and descriptions of a harness plugin's `models`. */
function normalizeModelLevels(
  value: unknown,
  kind: string,
  at: string,
): HarnessModels | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") throw new PluginError(`${at}: models: only a harness plugin declares models`);
  if (!isRecord(value) || !Array.isArray(value.list)) throw new PluginError(`${at}: models: must be { list, default }`);
  const list: string[] = [];
  const described: HarnessModelInfo[] = [];
  value.list.forEach((item, index) => {
    if (typeof item === "string" && item.length > 0) {
      list.push(item);
      return;
    }
    if (isRecord(item)) {
      const id = item.id;
      if (typeof id !== "string" || id.length === 0) {
        throw new PluginError(`${at}: models.list[${index}].id: must be a non-empty string`);
      }
      list.push(id);
      described.push(normalizeModelInfo(item, `${at}: models.list[${index}]`, id));
      return;
    }
    throw new PluginError(`${at}: models.list[${index}]: must be a non-empty string or a model`);
  });
  const fallback = value.default === undefined ? null : value.default;
  if (fallback !== null && (typeof fallback !== "string" || !list.includes(fallback))) {
    throw new PluginError(`${at}: models.default: must be null or one of the list`);
  }
  const fromInfo = normalizeModelInfoMap(value.info, list, at);
  const info: Record<string, HarnessModelInfo> = { ...(fromInfo ?? {}) };
  for (const model of described) info[model.id] = model;
  const declaredWindows = normalizeWindows(value, list, at);
  const windows: Record<string, number> = { ...(declaredWindows ?? {}) };
  for (const model of Object.values(info)) {
    if (model.window !== undefined) windows[model.id] = model.window;
  }
  return {
    list,
    default: fallback,
    ...(Object.keys(windows).length === 0 ? {} : { windows }),
    ...(Object.keys(info).length === 0 ? {} : { info }),
  };
}

/**
 * The efforts a harness plugin declares: a list of levels, the default among
 * them or null, the step argument that sets one, or a function of its settings.
 */
function normalizeEfforts(
  value: unknown,
  kind: string,
  at: string,
): HarnessEffortsSource | undefined {
  if (typeof value === "function") {
    if (kind !== "harness") {
      throw new PluginError(`${at}: efforts: only a harness plugin declares efforts`);
    }
    const source = value as (settings: Readonly<Record<string, JsonValue>>) => unknown;
    return (settings) =>
      normalizeEffortsValue(source(settings), "harness", at) ?? { list: [], default: null };
  }
  return normalizeEffortsValue(value, kind, at);
}

function normalizeEffortsValue(
  value: unknown,
  kind: string,
  at: string,
): HarnessEfforts | undefined {
  const levels = normalizeLevels(value, kind, at, "efforts");
  if (levels === undefined) return undefined;
  const flag = value === undefined ? undefined : (value as Record<string, unknown>).flag;
  if (flag !== undefined && (typeof flag !== "string" || flag.length === 0)) {
    throw new PluginError(`${at}: efforts.flag: must be a non-empty string`);
  }
  return {
    list: levels.list,
    default: levels.fallback,
    ...(typeof flag === "string" ? { flag } : {}),
  };
}

/** A harness plugin's declared capabilities: what its agent does itself. */
function normalizeCapabilities(value: unknown, kind: string, at: string): HarnessCapabilities {
  if (value === undefined) return {};
  if (kind !== "harness") {
    throw new PluginError(`${at}: capabilities: only a harness plugin declares capabilities`);
  }
  if (!isRecord(value)) throw new PluginError(`${at}: capabilities: must be an object`);
  for (const key of Object.keys(value)) {
    if (
      key !== "backgroundModel" &&
      key !== "loadsSkills" &&
      key !== "takesMessagesMidRun" &&
      key !== "accessLevels" &&
      key !== "oneTimePermissions"
    ) {
      throw new PluginError(`${at}: capabilities.${key}: not a capability`);
    }
  }
  const result: {
    backgroundModel?: string;
    loadsSkills?: boolean;
    takesMessagesMidRun?: boolean;
    accessLevels?: readonly string[];
    oneTimePermissions?: boolean;
  } = {};
  const backgroundModel = value["backgroundModel"];
  if (backgroundModel !== undefined) {
    if (typeof backgroundModel !== "string" || backgroundModel.length === 0) {
      throw new PluginError(`${at}: capabilities.backgroundModel: must be a non-empty string`);
    }
    result.backgroundModel = backgroundModel;
  }
  for (const key of ["loadsSkills", "takesMessagesMidRun"] as const) {
    const capability = value[key];
    if (capability !== undefined && typeof capability !== "boolean") {
      throw new PluginError(`${at}: capabilities.${key}: must be a boolean`);
    }
    if (capability === true) result[key] = true;
  }
  const oneTime = value["oneTimePermissions"];
  if (oneTime !== undefined && typeof oneTime !== "boolean") {
    throw new PluginError(`${at}: capabilities.oneTimePermissions: must be a boolean`);
  }
  if (oneTime === false) result.oneTimePermissions = false;
  const levels = value["accessLevels"];
  if (levels !== undefined) {
    if (!Array.isArray(levels) || !levels.every((level) => typeof level === "string" && level.length > 0)) {
      throw new PluginError(`${at}: capabilities.accessLevels: must be an array of level ids`);
    }
    if (levels.length > 0) result.accessLevels = [...levels];
  }
  return result;
}

/** A harness plugin's `signedIn` hook: true, false, or undefined when it cannot tell. */
function normalizeSignedIn(
  value: unknown,
  kind: string,
  at: string,
): ((settings: Readonly<Record<string, JsonValue>>, ask?: SignInAsk) => MaybePromise<boolean | undefined>) | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") throw new PluginError(`${at}: signedIn: only a harness plugin declares signedIn`);
  if (typeof value !== "function") throw new PluginError(`${at}: signedIn: must be a function`);
  const source = value as (settings: Readonly<Record<string, JsonValue>>, ask?: SignInAsk) => unknown;
  return async (settings, ask) => {
    const answer = await source(settings, ask);
    if (answer === undefined || answer === true || answer === false) return answer;
    throw new PluginError(`${at}: signedIn: must return true, false or undefined`);
  };
}

/** A harness plugin's `agentMissing` hook: a sentence, or undefined when the agent is there. */
function normalizeAgentMissing(value: unknown, kind: string, at: string): AgentMissing | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") throw new PluginError(`${at}: agentMissing: only a harness plugin declares agentMissing`);
  if (typeof value !== "function") throw new PluginError(`${at}: agentMissing: must be a function`);
  const source = value as (...args: Parameters<AgentMissing>) => unknown;
  return (settings, context) => {
    const answer = source(settings, context);
    if (answer === undefined || (typeof answer === "string" && answer.length > 0)) return answer;
    throw new PluginError(`${at}: agentMissing: must return a sentence or undefined`);
  };
}

type InteractiveCommand = (
  settings: Readonly<Record<string, JsonValue>>,
  context: { readonly home: string },
) => MaybePromise<string | undefined>;

/** A harness plugin's `interactiveCommand` hook: a command line, or undefined. */
function normalizeInteractiveCommand(
  value: unknown,
  kind: string,
  at: string,
): InteractiveCommand | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") {
    throw new PluginError(`${at}: interactiveCommand: only a harness plugin declares interactiveCommand`);
  }
  if (typeof value !== "function") throw new PluginError(`${at}: interactiveCommand: must be a function`);
  const source = value as (...args: Parameters<InteractiveCommand>) => unknown;
  return async (settings, context) => {
    const answer = await source(settings, context);
    if (answer === undefined || (typeof answer === "string" && answer !== "")) return answer;
    throw new PluginError(`${at}: interactiveCommand: must return a command line or undefined`);
  };
}

/** The list and fallback of a harness plugin's `models` or `efforts`. */
function normalizeLevels(
  value: unknown,
  kind: string,
  at: string,
  field: "models" | "efforts",
): { readonly list: readonly string[]; readonly fallback: string | null } | undefined {
  if (value === undefined) return undefined;
  if (kind !== "harness") throw new PluginError(`${at}: ${field}: only a harness plugin declares ${field}`);
  if (!isRecord(value) || !Array.isArray(value.list)) throw new PluginError(`${at}: ${field}: must be { list, default }`);
  const list = value.list.map((item, index) => {
    if (typeof item !== "string" || item.length === 0) throw new PluginError(`${at}: ${field}.list[${index}]: must be a non-empty string`);
    return item;
  });
  const fallback = value.default === undefined ? null : value.default;
  if (fallback !== null && (typeof fallback !== "string" || !list.includes(fallback))) {
    throw new PluginError(`${at}: ${field}.default: must be null or one of the list`);
  }
  return { list, fallback };
}

/** The context windows a harness's model list declares, when it declares any. */
function normalizeWindows(
  value: unknown,
  list: readonly string[],
  at: string,
): Readonly<Record<string, number>> | undefined {
  if (!isRecord(value)) return undefined;
  const raw = value["windows"];
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new PluginError(`${at}: models.windows: must be an object`);
  const windows: Record<string, number> = {};
  for (const [model, window] of Object.entries(raw)) {
    if (!list.includes(model)) {
      throw new PluginError(`${at}: models.windows.${model}: must be one of the models in the list`);
    }
    if (typeof window !== "number" || !Number.isInteger(window) || window <= 0) {
      throw new PluginError(`${at}: models.windows.${model}: must be a positive whole number`);
    }
    windows[model] = window;
  }
  return Object.keys(windows).length === 0 ? undefined : windows;
}

/** A harness step type ends only in the standard end results. */
function checkHarnessResults(
  steps: readonly StepTypeDefinition[],
  kind: string,
  at: string,
): readonly StepTypeDefinition[] {
  if (kind !== "harness") return steps;
  for (const step of steps) {
    for (const result of step.results) {
      if (!isEndResult(result)) {
        throw new PluginError(
          `${at}: step "${step.name}": result "${result}" is not an end result; a harness step ends in ${END_RESULTS.join(", ")}`,
        );
      }
    }
  }
  return steps;
}

function normalizeLimit(
  value: unknown,
  at: string,
  step: string,
): StepLimitDefinition {
  const where = at.replace(/: steps\[\d+\]$/, "");
  const fail = (message: string): never => {
    throw new PluginError(`${where}: step "${step}": limit: ${message}`);
  };
  if (!isRecord(value)) return fail("must be { key, concurrent }");
  for (const field of Object.keys(value)) {
    if (field !== "key" && field !== "concurrent") {
      return fail(`unknown field "${field}"; expected key and concurrent`);
    }
  }
  if (typeof value.key !== "function") {
    return fail("key: must be a function of (params, settings)");
  }
  if (typeof value.concurrent !== "function") {
    return fail("concurrent: must be a function of (params, settings)");
  }
  return {
    key: value.key as StepLimitDefinition["key"],
    concurrent: value.concurrent as StepLimitDefinition["concurrent"],
  };
}

function normalizeTimeoutSecs(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new PluginError(`${at}: timeoutSecs: must be a positive number of seconds`);
  }
  return value;
}

/**
 * What is wrong with the one-time permission a question asks for, if anything.
 * It is found before the person is asked: a permission that could never be
 * used, or that any answer would give, must not be offered.
 */
export function grantRequestProblem(
  request: AskRequest,
  grants: boolean | undefined,
): string | undefined {
  const resume: unknown = request.resume;
  if (!isRecord(resume) || resume.grant === undefined) return undefined;
  const grant: unknown = resume.grant;
  if (grants === false) {
    return "resume.grant: this step cannot enforce a one-time permission, so it cannot ask for one";
  }
  if (
    !isRecord(grant) ||
    (grant.kind !== "command" && grant.kind !== "path") ||
    typeof grant.value !== "string" ||
    grant.value.length === 0
  ) {
    return 'resume.grant: must be { kind: "command" | "path", value, choice?, tool? }';
  }
  if (grant.kind === "path" && (typeof grant.tool !== "string" || grant.tool.length === 0)) {
    return "resume.grant.tool: a path grant names the tool the person approves (such as write)";
  }
  const choices = request.choices ?? [];
  if (choices.length > 0) {
    if (typeof grant.choice !== "string") {
      return "resume.grant.choice: a grant needs the choice that approves it";
    }
    if (!choices.includes(grant.choice)) {
      return "resume.grant.choice: must be one of the choices";
    }
  } else if (grant.choice !== undefined && typeof grant.choice !== "string") {
    return "resume.grant.choice: must be a string";
  }
  return undefined;
}

function normalizeFlag(value: unknown, field: string, at: string): boolean {
  if (typeof value !== "boolean") {
    throw new PluginError(`${at}: ${field}: must be true or false`);
  }
  return value;
}

function normalizeResumable(value: unknown, at: string): boolean {
  return normalizeFlag(value, "resumable", at);
}

export function collectStepTypes(plugins: readonly NormalizedPlugin[]): readonly StepType[] {
  return plugins.flatMap((plugin) =>
    plugin.steps.map((step) => ({
      name: `${plugin.name}/${step.name}`,
      results: step.results,
      ...(step.resumable === undefined ? {} : { resumable: step.resumable }),
      ...(step.enforces === undefined ? {} : { enforces: step.enforces }),
      ...(step.timeoutSecs === undefined ? {} : { timeoutSecs: step.timeoutSecs }),
    })),
  );
}

export function validatePluginSet(plugins: readonly NormalizedPlugin[]): void {
  const names = new Set<string>();
  const objects = new Set<string>();

  for (const plugin of plugins) {
    if (names.has(plugin.name)) {
      throw new PluginError(`plugin "${plugin.name}": duplicate plugin name`);
    }
    names.add(plugin.name);

    for (const object of plugin.objects) {
      if (objects.has(object.name)) {
        throw new PluginError(
          `plugin "${plugin.name}": object "${object.name}": another plugin already owns it`,
        );
      }
      objects.add(object.name);
    }
  }

  for (const plugin of plugins) {
    for (const action of plugin.actions) {
      if (action.on !== undefined && !objects.has(action.on)) {
        throw new PluginError(
          `plugin "${plugin.name}": action "${action.name}": on: unknown object type "${action.on}"`,
        );
      }
    }
  }
}

export function validateFlows(
  plugins: readonly NormalizedPlugin[],
  stepTypes: readonly StepType[],
): readonly LoadedPlugin[] {
  return plugins.map((plugin) => {
    const flows: FlowDefinition[] = [];
    const names = new Set<string>();
    for (const raw of plugin.flows) {
      let flow: FlowDefinition;
      try {
        flow = validateFlow(raw, stepTypes);
      } catch (error) {
        if (error instanceof FlowError) {
          throw new PluginError(`plugin "${plugin.name}": ${error.message}`, {
            cause: error,
          });
        }
        throw error;
      }
      if (names.has(flow.name)) {
        throw new PluginError(
          `plugin "${plugin.name}": flows: duplicate flow "${flow.name}"`,
        );
      }
      names.add(flow.name);
      flows.push(flow);
    }
    return { ...plugin, flows };
  });
}

/** A plugin's default rule must start a flow some loaded plugin declares. */
export function validateRuleFlows(plugins: readonly LoadedPlugin[]): void {
  const flowNames = new Set(
    plugins.flatMap((plugin) => plugin.flows.map((flow) => flow.name)),
  );
  for (const plugin of plugins) {
    for (const [index, rule] of plugin.rules.entries()) {
      if (!flowNames.has(rule.start.flow)) {
        throw new PluginError(
          `plugin "${plugin.name}": rules: rule ${index}: start.flow: unknown flow "${rule.start.flow}"`,
        );
      }
    }
  }
}
