/**
 * Object facts hold small changes (ADR 0005 D2). A `put` writes the top-level
 * fields whose value changed and the names of the fields it removed; a field
 * that is an object in both versions is recorded one level down, by its own
 * changed and removed keys; a changed value whose JSON is larger than 1 KB is
 * recorded by name only. The object table keeps the whole current value. A
 * put also writes the facts its object type names with the change, in the
 * same transaction; their types begin with `PUT_FACT_PREFIX` (ADR 0005 D3).
 */

import { isRecord } from "../util.ts";
import type { ObjectData, ObjectRef, PluginFact } from "./types.ts";

/** The fact type a `put` writes. */
export const OBJECT_CHANGE_FACT = "object.changed";

/** A changed value larger than this many bytes of JSON is recorded by name only. */
export const OMIT_LIMIT_BYTES = 1024;

/**
 * What a folded value holds where a change recorded a large value by name
 * only: the value changed, and its content is not in the history.
 */
export const OMITTED: Readonly<Record<string, unknown>> = Object.freeze({ omitted: true });

/** Whether a folded value is one a change recorded by name only. */
export function isOmitted(value: unknown): boolean {
  return value === OMITTED;
}

/** One field's change one level down: its changed keys and removed key names. */
export interface InnerChange {
  readonly changed: ObjectData;
  readonly removed: readonly string[];
}

/** A value recorded by name only: a top-level field, or a key of one. */
export type OmittedName = string | readonly [string, string];

/** What a change fact holds. */
export type ObjectChange = ObjectData & {
  readonly changed: ObjectData;
  readonly removed: readonly string[];
  readonly inner?: Readonly<Record<string, InnerChange>> | undefined;
  readonly omitted?: readonly OmittedName[] | undefined;
};

/**
 * Facts a `put` writes with its object have types that begin with this. The
 * store owns the prefix: a plugin's own appended fact cannot use it, so a
 * reader can tell a fact that is part of a change from one appended alone.
 */
export const PUT_FACT_PREFIX = "object.";

/** Whether a fact was written by a `put` together with its object's change. */
export function isPutFact(fact: PluginFact): boolean {
  return (
    fact.object !== undefined &&
    fact.type !== OBJECT_CHANGE_FACT &&
    fact.type.startsWith(PUT_FACT_PREFIX)
  );
}

/** The sequence of the change fact a put fact was written with, from its `change`. */
export function changeOfPutFact(fact: PluginFact): number | undefined {
  const change = fact.data.change;
  return typeof change === "number" && Number.isInteger(change) ? change : undefined;
}

/** One object fact and the object's whole value after it. */
export interface ObjectFactVersion {
  readonly fact: PluginFact;
  readonly data: ObjectData;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => sameValue(value, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every(
      (key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]),
    );
  }
  return false;
}

function isLarge(value: unknown): boolean {
  const json = JSON.stringify(value);
  return json !== undefined && Buffer.byteLength(json) > OMIT_LIMIT_BYTES;
}

/** The names `previous` had that `data` no longer has; a field set to undefined is gone. */
function removedNames(previous: Readonly<Record<string, unknown>>, data: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(previous)
    .filter((name) => previous[name] !== undefined && (!Object.hasOwn(data, name) || data[name] === undefined))
    .sort();
}

/** The keys of `data` whose value differs from `previous`'s. */
function changedNames(previous: Readonly<Record<string, unknown>>, data: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(data).filter(
    (name) => data[name] !== undefined && (!Object.hasOwn(previous, name) || !sameValue(previous[name], data[name])),
  );
}

/**
 * The change from `previous` to `data`, or undefined when nothing changed.
 * Values compare deeply. A field that is an object in both is recorded one
 * level down; a changed value whose JSON is over `OMIT_LIMIT_BYTES` is
 * recorded by name only.
 */
export function diffObject(
  previous: ObjectData,
  data: ObjectData,
): ObjectChange | undefined {
  const changed: Record<string, unknown> = {};
  const inner: Record<string, InnerChange> = {};
  const omitted: OmittedName[] = [];
  for (const name of changedNames(previous, data)) {
    const before = previous[name];
    const after = data[name];
    if (isRecord(before) && isRecord(after)) {
      const keys: Record<string, unknown> = {};
      for (const key of changedNames(before, after)) {
        if (isLarge(after[key])) omitted.push([name, key]);
        else keys[key] = after[key];
      }
      const gone = removedNames(before, after);
      if (Object.keys(keys).length > 0 || gone.length > 0) inner[name] = { changed: keys, removed: gone };
    } else if (isRecord(after) && isLarge(after)) {
      // A large new object keeps its small keys: it is set empty, then filled.
      changed[name] = {};
      const keys: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(after)) {
        if (value === undefined) continue;
        if (isLarge(value)) omitted.push([name, key]);
        else keys[key] = value;
      }
      inner[name] = { changed: keys, removed: [] };
    } else if (isLarge(after)) {
      omitted.push(name);
    } else {
      changed[name] = after;
    }
  }
  const removed = removedNames(previous, data);
  if (
    Object.keys(changed).length === 0 &&
    removed.length === 0 &&
    Object.keys(inner).length === 0 &&
    omitted.length === 0
  ) {
    return undefined;
  }
  return {
    changed,
    removed,
    ...(Object.keys(inner).length === 0 ? {} : { inner }),
    ...(omitted.length === 0 ? {} : { omitted }),
  };
}

/** The whole object after applying one change. */
export function applyObjectChange(
  previous: ObjectData,
  change: ObjectChange,
): ObjectData {
  const value: Record<string, unknown> = { ...previous };
  for (const name of change.removed) delete value[name];
  for (const [name, field] of Object.entries(change.changed)) value[name] = field;
  // A field changed one level down gets its own copy before its keys move.
  const copied = new Set<string>();
  const own = (name: string): Record<string, unknown> => {
    const current = value[name];
    if (!copied.has(name)) {
      value[name] = isRecord(current) && !isOmitted(current) ? { ...current } : {};
      copied.add(name);
    }
    const field = value[name];
    return isRecord(field) ? field : {};
  };
  for (const [name, field] of Object.entries(change.inner ?? {})) {
    const target = own(name);
    for (const key of field.removed) delete target[key];
    for (const [key, item] of Object.entries(field.changed)) target[key] = item;
  }
  for (const name of change.omitted ?? []) {
    if (typeof name === "string") value[name] = OMITTED;
    else own(name[0])[name[1]] = OMITTED;
  }
  return value;
}

function stringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function innerOf(value: unknown): Record<string, InnerChange> | undefined {
  if (value === undefined) return {};
  if (!isRecord(value)) return undefined;
  const inner: Record<string, InnerChange> = {};
  for (const [name, field] of Object.entries(value)) {
    if (!isRecord(field) || !isRecord(field.changed) || !stringList(field.removed)) return undefined;
    inner[name] = { changed: field.changed, removed: field.removed };
  }
  return inner;
}

function omittedOf(value: unknown): OmittedName[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const names: OmittedName[] = [];
  for (const item of value) {
    if (typeof item === "string") names.push(item);
    else if (stringList(item) && item.length === 2) names.push([item[0] ?? "", item[1] ?? ""]);
    else return undefined;
  }
  return names;
}

/** The change a change fact's data holds; undefined when it is not that shape. */
export function objectChangeOf(data: ObjectData): ObjectChange | undefined {
  const changed = data.changed;
  const removed = data.removed;
  if (!isRecord(changed) || !stringList(removed)) return undefined;
  const inner = innerOf(data.inner);
  const omitted = omittedOf(data.omitted);
  if (inner === undefined || omitted === undefined) return undefined;
  return {
    changed,
    removed,
    ...(Object.keys(inner).length === 0 ? {} : { inner }),
    ...(omitted.length === 0 ? {} : { omitted }),
  };
}

/** A fact that belongs to an object. */
export type ObjectFact = PluginFact & { readonly object: ObjectRef };

/** Whether a fact records a version of its object. */
export function isObjectFact(fact: PluginFact): fact is ObjectFact {
  return fact.object !== undefined && fact.type === OBJECT_CHANGE_FACT;
}

/**
 * The object's whole value after `fact`, or undefined when the fact is not an
 * object version (an appended fact) or its change cannot be read.
 */
export function objectValueAfter(
  fact: PluginFact,
  previous: ObjectData,
): ObjectData | undefined {
  if (!isObjectFact(fact)) return undefined;
  const change = objectChangeOf(fact.data);
  return change === undefined ? undefined : applyObjectChange(previous, change);
}

/**
 * Yields the object's whole value after each version fact of one object, in
 * order. `start` is the value before the first fact (usually empty); appended
 * facts are skipped and leave it alone. A value a change recorded by name only
 * is `OMITTED`. The generator returns the final value, so a reader paging the
 * facts can carry it to the next page.
 */
export function* foldObjectFacts(
  facts: Iterable<PluginFact>,
  start: ObjectData = {},
): Generator<ObjectFactVersion, ObjectData> {
  let current: ObjectData = { ...start };
  for (const fact of facts) {
    const next = objectValueAfter(fact, current);
    if (next === undefined) continue;
    current = next;
    yield { fact, data: current };
  }
  return current;
}
