/**
 * Settings read and written through the client API: the sections of
 * `config.json` plugins declare a schema for (global), and the files plugins
 * keep under a registered repository's `.operad/` (project).
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ActionArgsError, validateSchemaValue } from "../plugin/action-schema.ts";
import { configPath } from "../config/config.ts";
import {
  withLockFile,
  writeFileAtomic,
  type AsyncAtomicWriteOptions,
} from "../platform/index.ts";
import type { JsonValue } from "../log/types.ts";
import type { PluginRegistry } from "../plugin/registry.ts";
import type {
  ActionArgSchema,
  ActionArgsSchema,
  ObjectStore,
  ProjectSettingsFile,
  SettingChange,
  SettingPreview,
  SettingsRepository,
} from "../plugin/types.ts";
import { isMissingFile, isRecord } from "../util.ts";

/** The scope of a setting in `config.json`. */
export const GLOBAL_SCOPE = "global";

/** One setting, as a client lists it. */
export interface SettingInfo {
  /**
   * `<plugin>.<path>`; a project file whose name differs from its plugin adds
   * that name: `<plugin>.<file>.<path>`.
   */
  readonly name: string;
  /** `global`, or the name of the repository the file is in. */
  readonly scope: string;
  readonly value?: JsonValue | undefined;
  readonly default?: JsonValue | undefined;
  /** The short name the schema gives the setting. */
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  /** The schema's type and allowed values, so a client can offer a choice list. */
  readonly type?: string | undefined;
  readonly enum?: readonly (string | number | boolean)[] | undefined;
  readonly editable: boolean;
  readonly confirm: boolean;
}

export type SettingsErrorKind =
  | "not-found"
  | "args"
  | "not-available"
  | "confirm"
  | "ambiguous"
  /** The plugin's own check refused the change; the message is its reason. */
  | "refused";

/** A settings call refused; nothing was written. */
export class SettingsError extends Error {
  readonly kind: SettingsErrorKind;

  constructor(kind: SettingsErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SettingsError";
    this.kind = kind;
  }
}

export interface SettingsOptions {
  readonly registry: PluginRegistry;
  readonly store: ObjectStore;
  readonly home: string;
}

/** Hooks a test uses to stop a write between its two steps. */
export type AtomicWriteHooks = AsyncAtomicWriteOptions;

interface Leaf {
  /** The dotted path inside the file's JSON. */
  readonly path: readonly string[];
  readonly schema: ActionArgSchema;
}

/** The settings a schema offers: each property that is not a group of properties. */
function leaves(schema: ActionArgsSchema): Leaf[] {
  const found: Leaf[] = [];
  const walk = (node: ActionArgSchema, path: readonly string[]): void => {
    for (const [name, property] of Object.entries(node.properties ?? {})) {
      const here = [...path, name];
      if (property.properties !== undefined && property.editable !== true) {
        walk(property, here);
      } else {
        found.push({ path: here, schema: property });
      }
    }
  };
  walk(schema, []);
  return found;
}

function valueAt(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const key of path) {
    if (!isRecord(node)) return undefined;
    node = node[key];
  }
  return node;
}

/** Sets a value in place, keeping the order of the keys already there. */
function setAt(
  root: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): void {
  let node = root;
  for (const key of path.slice(0, -1)) {
    const next = node[key];
    if (isRecord(next)) {
      node = next;
    } else {
      const created: Record<string, unknown> = {};
      node[key] = created;
      node = created;
    }
  }
  const last = path[path.length - 1];
  if (last !== undefined) node[last] = value;
}

interface JsonFile {
  readonly value: Record<string, unknown>;
  readonly indent: string;
  readonly newline: boolean;
}

async function readJsonFile(path: string, absent: () => Record<string, unknown>): Promise<JsonFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { value: absent(), indent: "  ", newline: true };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SettingsError("args", `${path}: invalid JSON: ${String(error)}`, {
      cause: error,
    });
  }
  if (!isRecord(parsed)) {
    throw new SettingsError("args", `${path}: must be a JSON object`);
  }
  const match = /^[ \t]+(?=")/m.exec(text);
  return {
    value: parsed,
    indent: match?.[0] ?? "  ",
    newline: text.endsWith("\n"),
  };
}

function render(file: JsonFile): string {
  return `${JSON.stringify(file.value, null, file.indent)}${file.newline ? "\n" : ""}`;
}

interface Place {
  readonly scope: string;
  readonly prefix: string;
  readonly schema: ActionArgsSchema;
  /** The file, and where the plugin's settings are inside it. */
  readonly file: string;
  readonly inside: readonly string[];
  readonly fresh: () => Record<string, unknown>;
  /** A project file's repository and the plugin's own hooks for it. */
  readonly project?: {
    readonly repository: SettingsRepository;
    readonly file: ProjectSettingsFile;
  };
}

/** The plugin's own check of the file as it would be written; refuses with its reason. */
async function runCheck(place: Place, name: string, value: unknown): Promise<void> {
  const project = place.project;
  const check = project?.file.check;
  if (project === undefined || check === undefined || !isRecord(value)) return;
  const reason = await check({ repository: project.repository, value, name });
  if (reason !== undefined) throw new SettingsError("refused", reason);
}

async function readPlace(place: Place): Promise<unknown> {
  const project = place.project;
  const derived = project?.file.derived;
  let file: JsonFile | undefined;
  try {
    file = await readJsonFile(place.file, place.fresh);
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
  }
  if (file === undefined) {
    if (project === undefined || derived === undefined) return undefined;
    // A derived value may still explain why the file cannot be read (dev's
    // flow list names the broken dev.json); with no hook there is nothing.
    try {
      return await derived({ repository: project.repository, value: {}, name: "" });
    } catch {
      return undefined;
    }
  }
  const stored = valueAt(file.value, place.inside);
  if (project !== undefined && derived !== undefined) {
    // A stored value wins; the derived value fills only a property the file
    // does not store.
    return {
      ...(await derived({ repository: project.repository, value: file.value, name: "" })),
      ...(isRecord(stored) ? stored : {}),
    };
  }
  return stored;
}

async function places(
  options: SettingsOptions,
  scope: string | undefined,
): Promise<Place[]> {
  const found: Place[] = [];
  const declarations = options.registry.settingsDeclarations();
  if (scope === undefined || scope === GLOBAL_SCOPE) {
    for (const declaration of declarations) {
      if (declaration.schema === undefined) continue;
      found.push({
        scope: GLOBAL_SCOPE,
        prefix: declaration.plugin,
        schema: declaration.schema,
        file: configPath(options.home),
        inside: ["plugins", declaration.plugin, "settings"],
        fresh: () => ({}),
      });
    }
  }
  if (scope === GLOBAL_SCOPE) {
    checkAmbiguous(found);
    return found;
  }

  let named = false;
  const known: string[] = [];
  for (const declaration of declarations) {
    const project = declaration.project;
    if (project === undefined) continue;
    const repositories = await project.repositories({ store: options.store });
    for (const repository of repositories) {
      if (!known.includes(repository.name)) known.push(repository.name);
      if (scope !== undefined && repository.name !== scope) continue;
      named = true;
      for (const file of project.files) {
        found.push({
          scope: repository.name,
          prefix:
            file.name === declaration.plugin
              ? declaration.plugin
              : `${declaration.plugin}.${file.name}`,
          schema: file.schema,
          file: join(repository.path, ".operad", file.path),
          inside: [],
          fresh: () => ({}),
          project: { repository, file },
        });
      }
    }
  }
  if (scope !== undefined && !named) {
    throw new SettingsError(
      "not-found",
      known.length === 0
        ? `no registered repository "${scope}", and none is registered`
        : `no registered repository "${scope}"; registered: ${known.join(", ")}`,
    );
  }
  checkAmbiguous(found);
  return found;
}

function declaredAt(place: Place): string {
  return place.scope === GLOBAL_SCOPE
    ? `the global settings of "${place.prefix}"`
    : `"${place.file}" (${place.prefix})`;
}

/** Refuses names two places in one scope would both claim, before either wins. */
function checkAmbiguous(places: readonly Place[]): void {
  const byScope = new Map<string, Map<string, Place>>();
  for (const place of places) {
    let names = byScope.get(place.scope);
    if (names === undefined) {
      names = new Map();
      byScope.set(place.scope, names);
    }
    for (const leaf of leaves(place.schema)) {
      const name = `${place.prefix}.${leaf.path.join(".")}`;
      const earlier = names.get(name);
      if (earlier !== undefined) {
        throw new SettingsError(
          "ambiguous",
          `setting "${name}" is declared twice in ${
            place.scope === GLOBAL_SCOPE
              ? "the global scope"
              : `repository "${place.scope}"`
          }: ${declaredAt(earlier)} and ${declaredAt(place)}`,
        );
      }
      names.set(name, place);
    }
  }
}

function infoOf(place: Place, leaf: Leaf, section: unknown): SettingInfo {
  const current = valueAt(section, leaf.path) ?? leaf.schema.default;
  return {
    name: `${place.prefix}.${leaf.path.join(".")}`,
    scope: place.scope,
    ...(current === undefined ? {} : { value: current as JsonValue }),
    ...(leaf.schema.default === undefined
      ? {}
      : { default: leaf.schema.default as JsonValue }),
    ...(leaf.schema.title === undefined ? {} : { title: leaf.schema.title }),
    ...(leaf.schema.description === undefined
      ? {}
      : { description: leaf.schema.description }),
    ...(leaf.schema.type === undefined ? {} : { type: leaf.schema.type }),
    ...(leaf.schema.enum === undefined ? {} : { enum: leaf.schema.enum }),
    editable: leaf.schema.editable === true,
    confirm: leaf.schema.confirm === true,
  };
}

/** Every setting in a scope (all scopes when omitted), with its current value. */
export async function listSettings(
  options: SettingsOptions,
  scope?: string | undefined,
): Promise<SettingInfo[]> {
  const infos: SettingInfo[] = [];
  for (const place of await places(options, scope)) {
    const section = await readPlace(place);
    for (const leaf of leaves(place.schema)) {
      infos.push(infoOf(place, leaf, section));
    }
  }
  return infos;
}

export interface SetOptions {
  readonly scope?: string | undefined;
  readonly confirmed?: boolean | undefined;
  readonly hooks?: AtomicWriteHooks | undefined;
}

/** Changes one setting; refuses, writing nothing, when the value does not fit. */
export async function setSetting(
  options: SettingsOptions,
  name: string,
  value: unknown,
  set: SetOptions = {},
): Promise<SettingInfo> {
  const scope = set.scope ?? GLOBAL_SCOPE;
  let match: { readonly place: Place; readonly leaf: Leaf } | undefined;
  // A name deeper than an editable setting that holds a map or an object
  // changes one entry of it: `bot.bots.<name>` or `bot.bots.<name>.<field>`.
  let deeper: { readonly place: Place; readonly leaf: Leaf; readonly sub: string[] } | undefined;
  // A deeper name under a setting that is not editable is read-only, not unknown.
  let blocked: { readonly place: Place; readonly leaf: Leaf; readonly sub: string[] } | undefined;
  for (const place of await places(options, scope)) {
    const prefix = `${place.prefix}.`;
    if (!name.startsWith(prefix)) continue;
    const path = name.slice(prefix.length);
    const found = leaves(place.schema);
    const leaf = found.find((item) => item.path.join(".") === path);
    if (leaf !== undefined) {
      match = { place, leaf };
      break;
    }
    if (deeper === undefined && blocked === undefined) {
      const parent = found.find((item) => path.startsWith(`${item.path.join(".")}.`));
      if (parent !== undefined) {
        const entry = {
          place,
          leaf: parent,
          sub: path.slice(parent.path.join(".").length + 1).split("."),
        };
        if (parent.schema.editable === true) deeper = entry;
        else blocked = entry;
      }
    }
  }
  if (match === undefined && deeper !== undefined) {
    return setEntry(deeper.place, deeper.leaf, deeper.sub, name, value, scope, set);
  }
  if (match === undefined) {
    if (blocked !== undefined) {
      throw new SettingsError("not-available", `setting "${name}" cannot be changed here`);
    }
    throw new SettingsError(
      "not-found",
      scope === GLOBAL_SCOPE
        ? `no setting "${name}"`
        : `no setting "${name}" for repository "${scope}"`,
    );
  }
  const { place, leaf } = match;

  if (leaf.schema.editable !== true) {
    throw new SettingsError("not-available", `setting "${name}" cannot be changed here`);
  }
  // Confirmation comes before the value check at both depths, so a value that
  // is both invalid and unconfirmed answers the same way everywhere.
  if (leaf.schema.confirm === true && set.confirmed !== true) {
    throw new SettingsError(
      "confirm",
      `setting "${name}" needs confirmation`,
    );
  }
  try {
    validateSchemaValue(leaf.schema, value, name, "value");
  } catch (error) {
    if (error instanceof ActionArgsError) {
      throw new SettingsError("args", error.message.replace(": args.", ": "), {
        cause: error,
      });
    }
    throw error;
  }

  return withLockFile(`${place.file}.lock`, async () => {
    const file = await readJsonFile(place.file, place.fresh);
    if (place.scope === GLOBAL_SCOPE) {
      const plugins = file.value.plugins;
      const plugin = place.inside[1] ?? "";
      if (!isRecord(plugins)) {
        throw new SettingsError(
          "args",
          `${place.file}: plugins must be an object keyed by plugin name to change a setting`,
        );
      }
      const entry = plugins[plugin];
      if (typeof entry === "string") {
        plugins[plugin] = { module: entry, enabled: true };
      } else if (!isRecord(entry)) {
        throw new SettingsError(
          "not-found",
          `${place.file}: plugin "${plugin}" is not listed`,
        );
      }
    }
    setAt(file.value, [...place.inside, ...leaf.path], value);
    try {
      validateSchemaValue(
        place.schema,
        valueAt(file.value, place.inside),
        name,
        "settings",
      );
    } catch (error) {
      if (error instanceof ActionArgsError) {
        throw new SettingsError("args", error.message.replace(": args.", ": "), {
          cause: error,
        });
      }
      throw error;
    }
    await runCheck(place, name, valueAt(file.value, place.inside));
    await writeFileAtomic(place.file, render(file), set.hooks);

    return infoOf(place, leaf, valueAt(file.value, place.inside));
  });
}

const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** The schema of the entry `sub` names inside a setting, when the schema declares one. */
function entrySchema(
  schema: ActionArgSchema,
  sub: readonly string[],
): ActionArgSchema | undefined {
  let node: ActionArgSchema | undefined = schema;
  for (const key of sub) {
    // Never a key that names something every object inherits.
    if (key.length === 0 || UNSAFE_KEYS.has(key) || node === undefined) return undefined;
    // Only a property the schema declares itself; an inherited name such as
    // `toString` is not an entry schema.
    const properties: Record<string, ActionArgSchema> | undefined = node.properties;
    const next: ActionArgSchema | undefined =
      properties !== undefined && Object.hasOwn(properties, key)
        ? properties[key]
        : undefined;
    node =
      next ??
      (typeof node.additionalProperties === "object" ? node.additionalProperties : undefined);
  }
  return node;
}

function refuseArgs(error: unknown): never {
  if (error instanceof ActionArgsError) {
    throw new SettingsError("args", error.message.replace(": args.", ": "), {
      cause: error,
    });
  }
  throw error;
}

/**
 * Changes one entry inside an editable setting, under the same rules as the
 * setting (editable, confirm, schema). The file is read and written under its
 * lock, so another entry changed meanwhile is kept. `null` removes the entry.
 */
async function setEntry(
  place: Place,
  parent: Leaf,
  sub: readonly string[],
  name: string,
  value: unknown,
  scope: string,
  set: SetOptions,
): Promise<SettingInfo> {
  const schema = entrySchema(parent.schema, sub);
  if (schema === undefined) {
    throw new SettingsError(
      "not-found",
      scope === GLOBAL_SCOPE
        ? `no setting "${name}"`
        : `no setting "${name}" for repository "${scope}"`,
    );
  }
  const remove = value === null;
  // The same order as a setting itself: confirmation, then the value.
  if (parent.schema.confirm === true && set.confirmed !== true) {
    throw new SettingsError("confirm", `setting "${name}" needs confirmation`);
  }
  if (!remove) {
    try {
      validateSchemaValue(schema, value, name, "value");
    } catch (error) {
      refuseArgs(error);
    }
  }
  const path = [...parent.path, ...sub];
  const leaf: Leaf = {
    path,
    schema: { ...schema, editable: true, confirm: parent.schema.confirm === true },
  };
  return withLockFile(`${place.file}.lock`, async () => {
    const file = await readJsonFile(place.file, place.fresh);
    if (place.scope === GLOBAL_SCOPE) {
      const plugins = file.value.plugins;
      const plugin = place.inside[1] ?? "";
      if (!isRecord(plugins)) {
        throw new SettingsError(
          "args",
          `${place.file}: plugins must be an object keyed by plugin name to change a setting`,
        );
      }
      const entry = plugins[plugin];
      if (typeof entry === "string") {
        plugins[plugin] = { module: entry, enabled: true };
      } else if (!isRecord(entry)) {
        throw new SettingsError(
          "not-found",
          `${place.file}: plugin "${plugin}" is not listed`,
        );
      }
    }
    if (remove) {
      const holder = valueAt(valueAt(file.value, place.inside), path.slice(0, -1));
      const last = path[path.length - 1];
      if (isRecord(holder) && last !== undefined) delete holder[last];
    } else {
      setAt(file.value, [...place.inside, ...path], value);
    }
    try {
      validateSchemaValue(place.schema, valueAt(file.value, place.inside), name, "settings");
    } catch (error) {
      refuseArgs(error);
    }
    await runCheck(place, name, valueAt(file.value, place.inside));
    await writeFileAtomic(place.file, render(file), set.hooks);
    return infoOf(place, leaf, valueAt(file.value, place.inside));
  });
}

// A change of one plugin's setting that a person approves (ADR 0030 D24): checked
// against the plugin's schema before it is proposed, and written the way
// `setSetting` writes. A setting without `editable` can be proposed; one that
// says who or what may be reached, or holds a secret, cannot.

export interface ProposedSettingOptions {
  readonly registry: PluginRegistry;
  readonly home: string;
}

/**
 * The words of a setting's name that say who or what may be reached, or hold a
 * secret. A schema marks the other settings that do with `personOnly`.
 */
const PERSON_ONLY_WORDS: ReadonlySet<string> = new Set([
  "access", "allow", "allows", "allowed", "allowlist", "deny", "denies", "denied", "denylist",
  "grant", "grants", "permission", "permissions", "secret", "secrets", "token", "tokens",
  "password", "passwords", "credential", "credentials", "auth", "apikey",
]);

function personOnlyName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
  return words.some((word) => PERSON_ONLY_WORDS.has(word)) || words.join("").includes("apikey");
}

/** Whether a schema, or anything it declares, is the person's alone. */
function personOnlySchema(schema: ActionArgSchema): boolean {
  if (schema.personOnly === true) return true;
  if (Object.entries(schema.properties ?? {}).some(([name, inner]) => personOnlyName(name) || personOnlySchema(inner))) {
    return true;
  }
  const others = [schema.items, typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined];
  return others.some((inner) => inner !== undefined && personOnlySchema(inner));
}

function personOnlyValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(personOnlyValue);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([name, inner]) => personOnlyName(name) || personOnlyValue(inner));
}

interface Proposable {
  readonly plugin: string;
  readonly schema: ActionArgsSchema;
  readonly file: string;
  readonly path: readonly string[];
  /** The schema of the setting itself. */
  readonly leaf: ActionArgSchema;
}

/** The setting `<plugin> <key>` names, refused when no proposal may change it. */
function proposable(options: ProposedSettingOptions, plugin: string, key: string, value: unknown): Proposable {
  const declaration = options.registry.settingsDeclarations().find((item) => item.plugin === plugin);
  if (declaration === undefined) {
    throw new SettingsError(
      "not-found",
      `the plugin "${plugin}" is not loaded, so its settings cannot be checked; it has to be on first`,
    );
  }
  const schema = declaration.schema;
  if (schema === undefined) throw new SettingsError("not-found", `the plugin "${plugin}" has no settings`);
  const name = `${plugin}.${key}`;
  const path = key.split(".");
  const onlyThePerson = (): never => {
    throw new SettingsError(
      "not-available",
      `a proposal cannot change "${name}": it says who or what may be reached, or holds a secret, so only the person changes it`,
    );
  };
  // Refused by name first, so a key no schema declares is not answered as unknown.
  if (path.some(personOnlyName) || personOnlyValue(value)) onlyThePerson();
  let leaf: ActionArgSchema = schema;
  for (let at = 1; at <= path.length; at += 1) {
    const next = entrySchema(schema, path.slice(0, at));
    if (next === undefined) {
      const known = leaves(schema).map((item) => item.path.join("."));
      throw new SettingsError(
        "not-found",
        `no setting "${name}"${known.length === 0 ? "" : `; the settings of "${plugin}": ${known.join(", ")}`}`,
      );
    }
    if (next.personOnly === true) onlyThePerson();
    leaf = next;
  }
  if (personOnlySchema(leaf)) onlyThePerson();
  return { plugin, schema, file: configPath(options.home), path, leaf };
}

function settingsPlace(found: Proposable): readonly string[] {
  return ["plugins", found.plugin, "settings"];
}

function storedAt(file: JsonFile, found: Proposable): JsonValue | undefined {
  return valueAt(valueAt(file.value, settingsPlace(found)), found.path) as JsonValue | undefined;
}

/** Changes the read file to hold `after`; refuses what the schema refuses. */
function changeFile(file: JsonFile, found: Proposable, name: string, after: JsonValue | undefined): void {
  const plugins = file.value.plugins;
  const entry = isRecord(plugins) ? plugins[found.plugin] : undefined;
  if (!isRecord(plugins) || (typeof entry !== "string" && !isRecord(entry))) {
    throw new SettingsError("not-found", `${found.file}: plugin "${found.plugin}" is not listed`);
  }
  if (typeof entry === "string") plugins[found.plugin] = { module: entry, enabled: true };
  if (after === undefined) {
    const holder = valueAt(valueAt(file.value, settingsPlace(found)), found.path.slice(0, -1));
    const last = found.path[found.path.length - 1];
    if (isRecord(holder) && last !== undefined) delete holder[last];
  } else {
    try {
      validateSchemaValue(found.leaf, after, name, "value");
    } catch (error) {
      refuseArgs(error);
    }
    setAt(file.value, [...settingsPlace(found), ...found.path], after);
  }
  try {
    validateSchemaValue(found.schema, valueAt(file.value, settingsPlace(found)) ?? {}, name, "settings");
  } catch (error) {
    refuseArgs(error);
  }
}

/**
 * What setting `<plugin> <key>` to `value` (null: remove it) would change.
 * Writes nothing; throws the reason when the change cannot be made.
 */
export async function previewSetting(
  options: ProposedSettingOptions,
  plugin: string,
  key: string,
  value: JsonValue,
): Promise<SettingPreview> {
  const found = proposable(options, plugin, key, value);
  const name = `${plugin}.${key}`;
  const file = await readJsonFile(found.file, () => ({}));
  const stored = storedAt(file, found);
  if (personOnlyValue(stored)) {
    throw new SettingsError(
      "not-available",
      `a proposal cannot change "${name}": it says who or what may be reached, or holds a secret, so only the person changes it`,
    );
  }
  // A copy, since the check below changes the file's value in place.
  const before = stored === undefined ? undefined : structuredClone(stored);
  const after = value === null ? undefined : value;
  if (Bun.deepEquals(before, after, true)) {
    throw new SettingsError(
      "args",
      after === undefined ? `"${name}" is not set` : `"${name}" is already ${JSON.stringify(after)}`,
    );
  }
  changeFile(file, found, name, after);
  const fallback = found.leaf.default as JsonValue | undefined;
  return {
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    ...(fallback === undefined ? {} : { default: fallback }),
  };
}

/**
 * Writes an approved change, checked again under the file's lock and keeping
 * the rest of the file. Refused when the setting is no longer what the person
 * saw.
 */
export async function applySetting(
  options: ProposedSettingOptions,
  plugin: string,
  key: string,
  change: SettingChange,
  hooks?: AsyncAtomicWriteOptions,
): Promise<void> {
  const found = proposable(options, plugin, key, change.after ?? null);
  const name = `${plugin}.${key}`;
  await withLockFile(`${found.file}.lock`, async () => {
    const file = await readJsonFile(found.file, () => ({}));
    const stored = storedAt(file, found);
    if (personOnlyValue(stored) || personOnlyValue(change.before)) {
      throw new SettingsError(
        "not-available",
        `a proposal cannot change "${name}": it says who or what may be reached, or holds a secret, so only the person changes it`,
      );
    }
    if (!Bun.deepEquals(stored, change.before, true)) {
      throw new SettingsError("refused", `"${name}" has changed since this was proposed; reject it and propose again`);
    }
    changeFile(file, found, name, change.after);
    await writeFileAtomic(found.file, render(file), hooks);
  });
}
