/**
 * The plugin store's one-time move to schema version 3 (ADR 0005 D5). Opening
 * an older store copies it aside, rewrites full snapshots as changes and marks
 * every object type as waiting; a waiting type is migrated when a plugin
 * declares it, because only that plugin knows the facts its type writes with
 * each change. Until then its changes keep whole fields, so its migration
 * loses nothing. The older shapes are read here and nowhere else.
 */

import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { isRecord } from "../util.ts";
import { writeImmediate } from "../platform/index.ts";
import {
  applyObjectChange,
  diffObject,
  OBJECT_CHANGE_FACT,
  type ObjectChange,
  objectChangeOf,
} from "./object-facts.ts";
import { putFactsOf } from "./put-facts.ts";
import type { ObjectData, ObjectFactsFunction } from "./types.ts";

/** The table of object types whose history still waits for its migration. */
export const WAITING_TYPES_SCHEMA = "CREATE TABLE IF NOT EXISTS waiting_types (type TEXT PRIMARY KEY)";

/** Where an older store is copied before it is migrated. */
export function backupPathOf(file: string): string {
  return `${file}.v2-backup`;
}

function parseData(text: string): ObjectData {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/**
 * The change from `previous` to `data` with every changed top-level field
 * whole: the shape before schema version 3, which loses nothing. A waiting
 * type's puts use it until the type is migrated.
 */
export function wholeFieldChange(previous: ObjectData, data: ObjectData): ObjectChange {
  const changed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(previous, name) || JSON.stringify(previous[name]) !== JSON.stringify(value)) {
      changed[name] = value;
    }
  }
  const removed = Object.keys(previous)
    .filter((name) => previous[name] !== undefined && (!Object.hasOwn(data, name) || data[name] === undefined))
    .sort();
  return { changed, removed };
}

/** Copies the store aside with `VACUUM INTO`, unless a copy is already there. */
function backUp(database: Database, file: string, onLog: (message: string) => void): void {
  const backup = backupPathOf(file);
  if (existsSync(backup)) {
    onLog(`plugin store: ${backup} is already there; kept it as the copy from before schema version 3`);
    return;
  }
  try {
    database.run("VACUUM INTO ?", [backup]);
  } catch (error) {
    // Another process opening the same store at once made it first.
    if (!existsSync(backup)) throw error;
  }
  onLog(`plugin store: copied ${file} to ${backup} before migrating to schema version 3`);
}

interface SnapshotRow {
  readonly sequence: number;
  readonly type: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly data: string;
}

/**
 * Moves a store at schema version 1 or 2 to 3: copies it aside, then in one
 * transaction rewrites each full snapshot as a change of whole fields, marks
 * every object type as waiting and sets the version. A failure leaves the
 * store as it was.
 */
export function migrateToVersion3(
  database: Database,
  file: string,
  onLog: (message: string) => void,
): void {
  backUp(database, file, onLog);
  writeImmediate(database, () => {
    const row = database.query<{ version: number }, []>("SELECT version FROM schema_version WHERE id = 1").get();
    // Another process migrated it while this one waited for the lock.
    if (row !== null && row.version >= 3) return;
    database.exec(WAITING_TYPES_SCHEMA);
    const rows = database
      .query<SnapshotRow, []>(
        `SELECT sequence, type, object_type, object_id, data FROM facts
         WHERE object_type IS NOT NULL AND object_id IS NOT NULL
         ORDER BY object_type, object_id, sequence`,
      )
      .all();
    const update = database.prepare("UPDATE facts SET type = ?, data = ? WHERE sequence = ?");
    try {
      let key = "";
      let previous: ObjectData | undefined;
      for (const fact of rows) {
        const next = `${fact.object_type}\u0000${fact.object_id}`;
        if (next !== key) {
          key = next;
          previous = undefined;
        }
        if (fact.type === OBJECT_CHANGE_FACT) {
          const change = objectChangeOf(parseData(fact.data));
          if (change !== undefined) previous = applyObjectChange(previous ?? {}, change);
        } else if (fact.type === fact.object_type) {
          // A full snapshot from schema version 1: the whole object.
          const data = parseData(fact.data);
          update.run(OBJECT_CHANGE_FACT, JSON.stringify(wholeFieldChange(previous ?? {}, data)), fact.sequence);
          previous = data;
        }
      }
    } finally {
      update.finalize();
    }
    database.run(
      `INSERT OR IGNORE INTO waiting_types (type)
       SELECT DISTINCT object_type FROM facts WHERE object_type IS NOT NULL`,
    );
    database.run("INSERT OR IGNORE INTO waiting_types (type) SELECT DISTINCT type FROM objects");
    database.exec("DROP INDEX IF EXISTS facts_old_shape");
    database.run("UPDATE schema_version SET version = 3 WHERE id = 1");
  });
}

/** The object types whose history still waits for its migration. */
export function waitingTypes(database: Database): Set<string> {
  return new Set(
    database.query<{ type: string }, []>("SELECT type FROM waiting_types").all().map((row) => row.type),
  );
}

interface HistoryRow {
  readonly sequence: number;
  readonly type: string;
  readonly object_id: string;
  readonly cause: string;
  readonly at: number;
  readonly data: string;
}

/**
 * Migrates one waiting type in one transaction: rebuilds each object's
 * versions from its changes, writes the type's own facts for every version
 * (replacing any written before, each placed at its change), rewrites each
 * change in the small shape and marks the type done. Returns how many objects
 * it migrated, or undefined when the type was not waiting. `before` runs once
 * the write lock is held, so a store can refuse a schema another process wrote.
 */
export function migrateWaitingType(
  database: Database,
  type: string,
  facts: ObjectFactsFunction | undefined,
  before?: () => void,
): number | undefined {
  return writeImmediate(database, () => {
    before?.();
    const waiting = database.query("SELECT 1 FROM waiting_types WHERE type = ?").get(type);
    if (waiting === null) return undefined;
    const rows = database
      .query<HistoryRow, [string]>(
        `SELECT sequence, type, object_id, cause, at, data FROM facts
         WHERE object_type = ? AND object_id IS NOT NULL
         ORDER BY object_id, sequence`,
      )
      .all(type);
    const update = database.prepare("UPDATE facts SET data = ? WHERE sequence = ?");
    const remove = database.prepare("DELETE FROM facts WHERE sequence = ?");
    const insert = database.prepare(
      "INSERT INTO facts (type, object_type, object_id, cause, at, data) VALUES (?, ?, ?, ?, ?, ?)",
    );
    let objects = 0;
    try {
      let id: string | undefined;
      let previous: ObjectData | undefined;
      for (const row of rows) {
        if (row.object_id !== id) {
          id = row.object_id;
          previous = undefined;
          objects += 1;
        }
        if (row.type !== OBJECT_CHANGE_FACT) {
          // A fact a put wrote with its change before: written again below.
          if (row.type.startsWith("object.")) remove.run(row.sequence);
          continue;
        }
        const change = objectChangeOf(parseData(row.data));
        if (change === undefined) continue;
        const data = applyObjectChange(previous ?? {}, change);
        const small = diffObject(previous ?? {}, data) ?? { changed: {}, removed: [] };
        update.run(JSON.stringify(small), row.sequence);
        for (const fact of putFactsOf(facts, previous, data)) {
          insert.run(fact.type, type, row.object_id, row.cause, row.at, JSON.stringify({ ...fact.data, change: row.sequence }));
        }
        previous = data;
      }
    } finally {
      update.finalize();
      remove.finalize();
      insert.finalize();
    }
    database.run("DELETE FROM waiting_types WHERE type = ?", [type]);
    return objects;
  });
}
