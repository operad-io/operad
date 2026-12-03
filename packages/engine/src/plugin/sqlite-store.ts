/** A plugin store backed by one SQLite file, in the same home as the log. */

import { Database } from "bun:sqlite";
import { Buffer } from "node:buffer";
import { existsSync, mkdirSync } from "node:fs";
import { enableWal, isBusy, setBusyTimeout, setPageCache, writeImmediate } from "../platform/index.ts";
import { dirname, join } from "node:path";
import {
  followsChanges,
  type FollowOptions,
} from "../platform/index.ts";
import {
  assertWhere,
  canonical,
  CursorError,
  decodeCursor,
  encodeCursor,
  matchesWhere,
  pageLimit,
  whereFingerprint,
} from "./paging.ts";
import type {
  StoreFactInput,
  FactsOptions,
  FactsPage,
  ListOptions,
  ListPage,
  ObjectData,
  ObjectRef,
  PluginFact,
  PluginStore,
  PluginStoreLocation,
  ObjectFactsFunction,
  ObjectIndexValue,
  StoredObject,
} from "./types.ts";
import { isRecord, requireName } from "../util.ts";
import { repeatEvery } from "../util.ts";
import { hasColumn, hasIndex, hasTable, hasTrigger, readSchemaVersion, SchemaVersionGuard, triggerSql } from "../platform/sqlite-schema.ts";
import { deepFreeze } from "./freeze.ts";
import {
  applyObjectChange,
  diffObject,
  isObjectFact,
  OBJECT_CHANGE_FACT,
  type ObjectChange,
  objectChangeOf,
} from "./object-facts.ts";
import { assertAppendableType, putFactsOf, storedPutFact } from "./put-facts.ts";
import { migrateToVersion3, migrateWaitingType, waitingTypes, wholeFieldChange } from "./store-migration.ts";

export interface SqlitePluginStoreOptions extends FollowOptions {
  readonly root: string;
  /** The database file; defaults to `<root>/plugins.sqlite`. */
  readonly file?: string | undefined;
  /** Where the store says what a migration did; defaults to stderr. */
  readonly onLog?: ((message: string) => void) | undefined;
  readonly clock?: (() => number) | undefined;
  /**
   * Internal, for tests only: the schema version this store treats as its
   * build's. Defaults to `PLUGIN_STORE_SCHEMA_VERSION`; a test uses it to
   * stand in for a process started by an older build.
   */
  readonly supportedSchemaVersion?: number | undefined;
  /**
   * Starts a repeating timer that calls `callback` every `ms` and returns a
   * stop function. Defaults to `setInterval`. A test passes a stub it fires by
   * hand, so no test waits on wall time.
   */
  readonly repeat?:
    | ((ms: number, callback: () => void) => () => void)
    | undefined;
  /**
   * Internal, for tests only: gets the SQL object reads run, so a test can
   * count them. A caller outside the tests leaves it out.
   */
  readonly onQuery?: ((sql: string) => void) | undefined;
}

interface ObjectMetaRow {
  readonly type: string;
  readonly id: string;
  readonly version: number;
  readonly cause: string;
  readonly at: number;
}

/** The indexed fields a type declared, and which of them come from a function. */
interface DeclaredIndex {
  readonly fields: readonly string[];
  readonly values: Readonly<Record<string, ObjectIndexValue>>;
  readonly computed: ReadonlySet<string>;
}

interface ObjectRow {
  readonly type: string;
  readonly id: string;
  readonly data: string;
  readonly version: number;
  readonly cause: string;
  readonly at: number;
}

interface FactRow {
  readonly sequence: number;
  readonly type: string;
  readonly object_type: string | null;
  readonly object_id: string | null;
  readonly cause: string;
  readonly at: number;
  readonly data: string;
}

interface Subscription {
  readonly key: string;
  readonly after: number;
  readonly listener: (fact: PluginFact) => void;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_version (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS objects (
    type            TEXT NOT NULL,
    id              TEXT NOT NULL,
    data            TEXT NOT NULL,
    version         INTEGER NOT NULL,
    cause           TEXT NOT NULL,
    at              INTEGER NOT NULL,
    indexed_version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (type, id)
  );
  CREATE TABLE IF NOT EXISTS facts (
    sequence    INTEGER PRIMARY KEY AUTOINCREMENT,
    type        TEXT NOT NULL,
    object_type TEXT,
    object_id   TEXT,
    cause       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    data        TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS facts_by_object
    ON facts (object_type, object_id, sequence);
  CREATE INDEX IF NOT EXISTS facts_by_object_id
    ON facts (object_id, object_type);
  CREATE TABLE IF NOT EXISTS declared_index (
    type  TEXT NOT NULL,
    field TEXT NOT NULL,
    PRIMARY KEY (type, field)
  );
  CREATE TABLE IF NOT EXISTS declared_types (
    type TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS computed_index (
    type  TEXT NOT NULL,
    field TEXT NOT NULL,
    PRIMARY KEY (type, field)
  );
  CREATE TABLE IF NOT EXISTS object_index (
    object_type TEXT NOT NULL,
    field       TEXT NOT NULL,
    value       TEXT NOT NULL,
    object_id   TEXT NOT NULL,
    PRIMARY KEY (object_type, field, value, object_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS object_index_by_object
    ON object_index (object_type, object_id);
  CREATE TABLE IF NOT EXISTS indexed_types (
    type   TEXT PRIMARY KEY,
    fields TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS stale_index_objects (
    object_type TEXT NOT NULL,
    object_id   TEXT NOT NULL,
    PRIMARY KEY (object_type, object_id)
  );
  CREATE TABLE IF NOT EXISTS waiting_types (
    type TEXT PRIMARY KEY
  );
`;

/**
 * The triggers that mark an object whose row was written without its index
 * rows. A write that keeps the index current records the version it indexed in
 * `objects.indexed_version`, so the trigger stays quiet for it; a process whose
 * build predates the index writes the row alone, and the version it wrote and
 * the one the index holds no longer agree. Written apart from `SCHEMA` because
 * a store built before `indexed_version` gains the column before the triggers
 * name it.
 */
const STALE_TRIGGERS = `
  DROP TRIGGER IF EXISTS objects_index_stale_insert;
  DROP TRIGGER IF EXISTS objects_index_stale_update;
  CREATE TRIGGER objects_index_stale_insert
    AFTER INSERT ON objects
    WHEN EXISTS (SELECT 1 FROM declared_index WHERE type = NEW.type)
     AND NEW.indexed_version IS NOT NEW.version
  BEGIN
    INSERT INTO stale_index_objects (object_type, object_id)
      VALUES (NEW.type, NEW.id)
      ON CONFLICT (object_type, object_id) DO NOTHING;
  END;
  CREATE TRIGGER objects_index_stale_update
    AFTER UPDATE ON objects
    WHEN EXISTS (SELECT 1 FROM declared_index WHERE type = NEW.type)
     AND NEW.indexed_version IS NOT NEW.version
  BEGIN
    INSERT INTO stale_index_objects (object_type, object_id)
      VALUES (NEW.type, NEW.id)
      ON CONFLICT (object_type, object_id) DO NOTHING;
  END;
`;

/** The column a write records its indexed version in, when it had one to record. */
const INDEXED_VERSION_COLUMN = "indexed_version";

const SCHEMA_FILE = "plugins.sqlite";

/**
 * A covering index for the list query. The object rows keep `data` before
 * `version`, `cause` and `at`, so reading those columns from the table walks
 * each row's overflow pages. The index holds every column the list reads.
 */
const OBJECTS_META_INDEX =
  "CREATE INDEX IF NOT EXISTS objects_meta ON objects (type, id, version, cause, at)";

/** The metadata columns `list` reads; `objects_meta` covers them. */
const LIST_META_SQL =
  "SELECT type, id, version, cause, at FROM objects WHERE type = ? ORDER BY id";

/**
 * The plugin store's schema version. Version 1 wrote a whole object snapshot
 * on every put; version 2 wrote each changed top-level field whole; version 3
 * writes small changes and each type's own facts with them (ADR 0005 D2, D5).
 */
export const PLUGIN_STORE_SCHEMA_VERSION = 3;

function ensureSchema(
  database: Database,
  file: string,
  onLog: (message: string) => void,
  supported: number,
): void {
  let version = readSchemaVersion(database);
  if (version === undefined) {
    // A store with tables but no version was written before this version
    // existed: its full-snapshot facts are version 1. A fresh store starts at
    // the current version. The immediate transaction makes two processes
    // opening the file at once wait, then find it done.
    const old = hasTable(database, "facts") || hasTable(database, "objects");
    database
      .transaction(() => {
        database.exec(SCHEMA);
        database.run("INSERT OR IGNORE INTO schema_version (id, version) VALUES (1, ?)", [
          old ? 1 : supported,
        ]);
      })
      .immediate();
    version = readSchemaVersion(database);
  }
  if (version === undefined) {
    throw new Error(`plugin store ${file} has no valid schema_version`);
  }
  if (version > supported) {
    throw new Error(
      `plugin store ${file} uses schema_version ${version}, but this build supports ` +
        `${supported}; upgrade operad to open it`,
    );
  }
  // Repair a base table or index a store lost; every statement is IF NOT EXISTS.
  const hadObjectIndex = hasTable(database, "object_index");
  const hadStaleTriggers =
    hasTrigger(database, "objects_index_stale_insert") &&
    hasTrigger(database, "objects_index_stale_update");
  database.exec(SCHEMA);
  // An object index a store lost, or one first kept without the triggers that
  // mark an object stale, has to be built again from its objects. The triggers
  // then catch writes from a process whose build predates the index.
  if (!hadObjectIndex || !hadStaleTriggers) database.run("DELETE FROM indexed_types");
  ensureStaleTriggers(database);
  if (!hasIndex(database, "objects_meta")) {
    writeImmediate(database, () => database.exec(OBJECTS_META_INDEX));
  }
  if (version < PLUGIN_STORE_SCHEMA_VERSION && supported === PLUGIN_STORE_SCHEMA_VERSION) {
    migrateToVersion3(database, file, onLog);
    version = readSchemaVersion(database);
  }
  if (version !== supported) {
    throw new Error(
      `plugin store ${file} uses schema_version ${String(version)}, but this build ` +
        `requires ${supported}`,
    );
  }
}

/**
 * Gives a store the column and the triggers that mark an object stale: the
 * column first, because a trigger may only name a column its table has. A
 * store written by a build that kept the triggers without the column is
 * rewritten here, once; a current store needs no write.
 */
function ensureStaleTriggers(database: Database): void {
  const current =
    triggerSql(database, "objects_index_stale_insert")?.includes(INDEXED_VERSION_COLUMN) === true &&
    triggerSql(database, "objects_index_stale_update")?.includes(INDEXED_VERSION_COLUMN) === true;
  if (current) return;
  writeImmediate(database, () => {
    if (!hasColumn(database, "objects", INDEXED_VERSION_COLUMN)) {
      database.exec(
        `ALTER TABLE objects ADD COLUMN ${INDEXED_VERSION_COLUMN} INTEGER NOT NULL DEFAULT 0`,
      );
    }
    database.exec(STALE_TRIGGERS);
  });
}

function parseData(text: string): ObjectData {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function sameFields(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((field, at) => field === right[at]);
}

/** A durable object store for a home configured with the sqlite backend. */
export class SqlitePluginStore implements PluginStore {
  readonly kind = "file" as const;
  readonly root: string;
  readonly location: PluginStoreLocation;
  private readonly db: Database;
  private readonly file: string;
  private readonly supportedVersion: number;
  private readonly schema: SchemaVersionGuard;
  private readonly clock: () => number;
  private readonly follow: boolean;
  private readonly repeat: (ms: number, callback: () => void) => () => void;
  private readonly onQuery: ((sql: string) => void) | undefined;
  private readonly onLog: (message: string) => void;
  /** The facts each type this process declared writes with a put. */
  private readonly factsByType = new Map<string, ObjectFactsFunction>();
  /** The types whose history waits for its migration (ADR 0005 D5), as last read. */
  private waiting = new Set<string>();
  private readonly listeners = new Set<(object: ObjectRef) => void>();
  private readonly factListeners = new Set<Subscription>();
  /** The last sequence any subscription has been told about. */
  private polledSequence = 0;
  /** The polls since the store's files were last looked for; see `pollFacts`. */
  private pollsSinceMissingCheck = 0;
  private stopPoll: (() => void) | undefined;
  /** The indexed fields each declared type has in this process. */
  private readonly indexByType = new Map<string, DeclaredIndex>();
  /** The objects `list` last read, by type and id; frozen, so sharing is safe. */
  private readonly listed = new Map<string, Map<string, StoredObject>>();
  /** The metadata rows `list` last read, by object type, until a write. */
  private readonly listedMeta = new Map<string, readonly ObjectMetaRow[]>();
  /** The matching metadata rows `list` last read per type and filter, until a write. */
  private readonly listedIndex = new Map<string, Map<string, readonly ObjectMetaRow[]>>();
  /** The data version the metadata cache was read at. */
  private listedDataVersion: number | undefined;

  constructor(options: SqlitePluginStoreOptions) {
    this.root = options.root;
    this.clock = options.clock ?? (() => Date.now());
    this.follow = followsChanges(options);
    this.repeat = options.repeat ?? repeatEvery;
    this.onQuery = options.onQuery;
    this.onLog = options.onLog ?? ((message: string) => console.error(message));
    const file = options.file ?? join(options.root, SCHEMA_FILE);
    this.file = file;
    const supported = options.supportedSchemaVersion ?? PLUGIN_STORE_SCHEMA_VERSION;
    if (
      !Number.isInteger(supported) ||
      supported < 1 ||
      supported > PLUGIN_STORE_SCHEMA_VERSION
    ) {
      throw new Error(
        `SqlitePluginStore: supportedSchemaVersion must be between 1 and ` +
          `${PLUGIN_STORE_SCHEMA_VERSION}, got ${String(supported)}`,
      );
    }
    this.supportedVersion = supported;
    this.location = { backend: "sqlite", root: options.root, file };
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    try {
      setBusyTimeout(this.db);
      setPageCache(this.db);
      enableWal(this.db);
      ensureSchema(this.db, file, this.onLog, this.supportedVersion);
      this.schema = new SchemaVersionGuard(
        this.db,
        this.supportedVersion,
        (version) => this.newerSchemaError(version),
      );
      this.buildExistingIndexes();
      this.waiting = waitingTypes(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private newerSchemaError(version: number): Error {
    return new Error(
      `plugin store ${this.file} uses schema_version ${version}, but this build supports ` +
        `${this.supportedVersion}; upgrade operad to open it`,
    );
  }

  /** Throws when another process wrote a newer schema than this build knows. */
  private assertSchema(now = false): void {
    if (now) this.schema.reload();
    else this.schema.check();
  }

  /** Runs a write with the schema checked under its immediate transaction. */
  private write<T>(work: () => T): T {
    return writeImmediate(this.db, () => {
      this.assertSchema(true);
      return work();
    });
  }

  /**
   * Record the type and its index fields. Every command loads the plugins and
   * so calls this, `list` among them: it writes only when the stored
   * declaration differs, so a command that only reads never waits for the
   * write lock a running `serve` keeps taking (and never fails with "database
   * is locked" when serve holds it past the busy timeout). A change is one
   * transaction, so a reader never sees the index half replaced. A type whose
   * history still waits for its migration is migrated here, with the facts it
   * declares (ADR 0005 D5).
   */
  declare(
    type: string,
    index: readonly string[],
    facts?: ObjectFactsFunction,
    values?: Readonly<Record<string, ObjectIndexValue>>,
  ): void {
    this.assertSchema();
    if (facts === undefined) this.factsByType.delete(type);
    else this.factsByType.set(type, facts);
    if (this.waiting.has(type)) {
      const started = Date.now();
      const objects = migrateWaitingType(this.db, type, facts, () => this.assertSchema(true));
      this.waiting.delete(type);
      this.listedMeta.delete(type);
      this.listedIndex.delete(type);
      if (objects !== undefined) {
        this.onLog(
          `plugin store: migrated ${objects} ${type} object(s) to schema version 3 in ${Date.now() - started} ms`,
        );
      }
    }
    this.declareIndex(type, index, values);
  }

  private declareIndex(
    type: string,
    index: readonly string[],
    values: Readonly<Record<string, ObjectIndexValue>> | undefined,
  ): void {
    const fields = [...new Set(index)].sort();
    const computed = new Set(
      Object.keys(values ?? {})
        .filter((field) => fields.includes(field))
        .sort(),
    );
    const declared: DeclaredIndex = { fields, values: values ?? {}, computed };
    const stored = this.declaredIndex(type);
    this.indexByType.set(type, declared);
    this.listedMeta.delete(type);
    this.listedIndex.delete(type);
    if (
      stored !== undefined &&
      sameFields(stored.fields, fields) &&
      sameFields([...stored.computed].sort(), [...computed].sort())
    ) {
      this.ensureIndexBuilt(type);
      return;
    }
    this.write(() => {
      this.db
        .query("INSERT OR IGNORE INTO declared_types (type) VALUES (?)")
        .run(type);
      this.db.query("DELETE FROM declared_index WHERE type = ?").run(type);
      const insert = this.db.query(
        "INSERT OR IGNORE INTO declared_index (type, field) VALUES (?, ?)",
      );
      for (const field of fields) insert.run(type, field);
      this.db.query("DELETE FROM computed_index WHERE type = ?").run(type);
      const computedInsert = this.db.query(
        "INSERT OR IGNORE INTO computed_index (type, field) VALUES (?, ?)",
      );
      for (const field of computed) computedInsert.run(type, field);
      this.rebuildIndex(type, declared);
      this.setIndexMarker(type, fields);
    });
  }

  /** Builds the declared indexes of a store this process opened, once. */
  private buildExistingIndexes(): void {
    const types = this.db
      .query<{ type: string }, []>("SELECT type FROM declared_types ORDER BY type")
      .all();
    for (const { type } of types) {
      const declared = this.declaredIndex(type);
      if (declared === undefined) continue;
      const shown: DeclaredIndex = { ...declared, values: {} };
      this.indexByType.set(type, shown);
      // A field whose value comes from other fields needs the plugin's function.
      if (declared.computed.size > 0) continue;
      this.ensureIndexBuilt(type);
    }
  }

  /** Builds a type's index when it is missing or not the one its declaration names. */
  private ensureIndexBuilt(type: string): void {
    const declared = this.indexByType.get(type);
    if (declared === undefined) return;
    const fields = [...declared.fields].sort();
    const marker = this.indexMarker(type);
    if (marker === JSON.stringify(fields)) {
      this.refreshStaleIndexObjects(type, declared);
      return;
    }
    // A non-declaring store left this marker: refresh the objects it named, not
    // the whole type's index. An older build sees a marker it does not know and
    // builds the type once, as it did before.
    if (marker === this.staleIndexMarker(fields)) {
      if (![...declared.computed].every((field) => declared.values[field] !== undefined)) return;
      this.refreshStaleIndexObjects(type, declared);
      this.write(() => this.setIndexMarker(type, fields));
      return;
    }
    const row = this.db
      .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM objects WHERE type = ?")
      .get(type);
    // An empty type has nothing to index; the first write keeps it current.
    if ((row?.count ?? 0) === 0) return;
    this.write(() => {
      this.rebuildIndex(type, declared);
      this.setIndexMarker(type, fields);
    });
  }

  /** Replaces a type's index rows from the objects it holds now. */
  private rebuildIndex(type: string, declared: DeclaredIndex): void {
    this.db.query("DELETE FROM object_index WHERE object_type = ?").run(type);
    this.db.query("DELETE FROM stale_index_objects WHERE object_type = ?").run(type);
    const rows = this.db
      .query<{ id: string; data: string }, [string]>(
        "SELECT id, data FROM objects WHERE type = ? ORDER BY id",
      )
      .all(type);
    const insert = this.db.query(
      "INSERT OR IGNORE INTO object_index (object_type, field, value, object_id) VALUES (?, ?, ?, ?)",
    );
    try {
      for (const row of rows) {
        this.insertIndexValues(insert, type, row.id, parseData(row.data), declared);
      }
    } finally {
      insert.finalize();
    }
  }

  /** Whether this process holds every function the type's index needs. */
  private indexesWhole(type: string): boolean {
    const declared = this.indexByType.get(type);
    return (
      declared !== undefined &&
      [...declared.computed].every((field) => declared.values[field] !== undefined)
    );
  }

  /** Replaces one object's index rows in this write's transaction. */
  private replaceObjectIndex(type: string, id: string, data: ObjectData): void {
    const declared = this.indexByType.get(type);
    if (declared === undefined) {
      this.db
        .query("DELETE FROM object_index WHERE object_type = ? AND object_id = ?")
        .run(type, id);
      return;
    }
    const stale = !this.indexesWhole(type);
    const remove = this.db.query(
      "DELETE FROM object_index WHERE object_type = ? AND object_id = ? AND field = ?",
    );
    const insert = this.db.query(
      "INSERT OR IGNORE INTO object_index (object_type, field, value, object_id) VALUES (?, ?, ?, ?)",
    );
    try {
      for (const field of declared.fields) {
        const value = declared.values[field];
        // A store that did not call declare cannot compute this field. Keep the
        // rows the last declaring process wrote, and make the next declaration
        // build them again from the objects.
        if (value === undefined && declared.computed.has(field)) continue;
        remove.run(type, id, field);
        const indexed = value === undefined ? data[field] : value(data);
        if (indexed === undefined) continue;
        insert.run(type, field, canonical(indexed), id);
      }
    } finally {
      remove.finalize();
      insert.finalize();
    }
    if (stale) {
      this.db
        .query("INSERT OR IGNORE INTO stale_index_objects (object_type, object_id) VALUES (?, ?)")
        .run(type, id);
      // Keep a marker an older build can understand as "build this type again",
      // while this build refreshes only the objects named here.
      if (this.indexMarker(type) !== undefined) {
        this.setIndexMarkerValue(type, this.staleIndexMarker(declared.fields));
      }
    } else {
      this.db
        .query("DELETE FROM stale_index_objects WHERE object_type = ? AND object_id = ?")
        .run(type, id);
    }
  }

  /** Recomputes the index rows of the objects a non-declaring store changed. */
  private refreshStaleIndexObjects(type: string, declared: DeclaredIndex): void {
    if (
      declared.computed.size > 0 &&
      ![...declared.computed].every((field) => declared.values[field] !== undefined)
    ) {
      return;
    }
    const stale = this.db
      .query<{ object_id: string }, [string]>(
        "SELECT object_id FROM stale_index_objects WHERE object_type = ? ORDER BY object_id",
      )
      .all(type);
    if (stale.length === 0) return;
    this.write(() => {
      const find = this.db.query<{ data: string }, [string, string]>(
        "SELECT data FROM objects WHERE type = ? AND id = ?",
      );
      const clear = this.db.query(
        "DELETE FROM stale_index_objects WHERE object_type = ? AND object_id = ?",
      );
      try {
        for (const { object_id } of stale) {
          const row = find.get(type, object_id);
          if (row !== null) this.replaceObjectIndex(type, object_id, parseData(row.data));
          clear.run(type, object_id);
        }
      } finally {
        find.finalize();
        clear.finalize();
      }
    });
  }

  private insertIndexValues(
    insert: { run(...values: readonly unknown[]): unknown },
    type: string,
    id: string,
    data: ObjectData,
    declared: DeclaredIndex,
  ): void {
    for (const field of declared.fields) {
      const value = declared.values[field];
      if (value === undefined && declared.computed.has(field)) continue;
      const indexed = value === undefined ? data[field] : value(data);
      if (indexed === undefined) continue;
      insert.run(type, field, canonical(indexed), id);
    }
  }

  private indexMarker(type: string): string | undefined {
    const row = this.db
      .query<{ fields: string }, [string]>("SELECT fields FROM indexed_types WHERE type = ?")
      .get(type);
    return row?.fields;
  }

  private setIndexMarker(type: string, fields: readonly string[]): void {
    this.setIndexMarkerValue(type, JSON.stringify([...fields].sort()));
  }

  /** The marker's value while objects a non-declaring store changed wait to be re-indexed. */
  private staleIndexMarker(fields: readonly string[]): string {
    return `stale:${JSON.stringify([...fields].sort())}`;
  }

  private setIndexMarkerValue(type: string, value: string): void {
    this.db
      .query(
        "INSERT INTO indexed_types (type, fields) VALUES (?, ?) ON CONFLICT (type) DO UPDATE SET fields = excluded.fields",
      )
      .run(type, value);
  }

  put(
    type: string,
    id: string,
    data: ObjectData,
    cause: string,
  ): StoredObject {
    requireName(type, "object type");
    requireName(id, "object id");
    requireName(cause, "cause");
    const at = this.clock();
    const write = (): StoredObject => {
      // Read the previous version under the write lock, so a put another
      // process committed since this call began is the base of this change.
      const previous = this.objectById(type, id);
      // A type whose history waits for its migration keeps whole fields, so
      // the migration loses nothing; it writes the type's own facts then.
      const waiting = this.stillWaiting(type);
      // Made before the first write: a throw rolls back a transaction with nothing in it.
      const extra = waiting ? [] : putFactsOf(this.factsByType.get(type), previous?.data, data);
      // An unchanged put still records its cause: dev's attempts table reads
      // the cause of a step's put even when the step changed no field.
      const change: ObjectChange = waiting
        ? wholeFieldChange(previous?.data ?? {}, data)
        : (diffObject(previous?.data ?? {}, data) ?? { changed: {}, removed: [] });
      const object: StoredObject = {
        type,
        id,
        data: { ...data },
        version: (previous?.version ?? 0) + 1,
        cause,
        at,
      };
      this.db
        .query(
          `INSERT INTO objects (type, id, data, version, cause, at, indexed_version)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (type, id) DO UPDATE SET
             data = excluded.data,
             version = excluded.version,
             cause = excluded.cause,
             at = excluded.at,
             indexed_version = excluded.indexed_version`,
        )
        .run(
          type,
          id,
          JSON.stringify(object.data),
          object.version,
          cause,
          object.at,
          // The stale triggers stay quiet for a row this write indexes whole,
          // and mark it when this process could not index it.
          this.indexesWhole(type) ? object.version : 0,
        );
      this.replaceObjectIndex(type, id, object.data);
      const written = this.insertFact({ type: OBJECT_CHANGE_FACT, object: { type, id }, data: change, cause });
      for (const fact of extra) this.insertFact(storedPutFact(fact, { type, id }, cause, written.sequence));
      return object;
    };
    return this.withFreshList(type, () => this.write(write));
  }

  /**
   * Run a write that changes a type's rows with that type's list scan
   * forgotten on both sides of it. Listeners run inside the write, so a list
   * they make must see the write; a write that rolls back must not leave the
   * rows it cached behind.
   */
  private withFreshList<T>(type: string, work: () => T): T {
    this.listedMeta.delete(type);
    this.listedIndex.delete(type);
    try {
      return work();
    } finally {
      this.listedMeta.delete(type);
      this.listedIndex.delete(type);
    }
  }

  /** Whether a type's history still waits for its migration; read again under the write lock. */
  private stillWaiting(type: string): boolean {
    if (!this.waiting.has(type)) return false;
    if (this.db.query("SELECT 1 FROM waiting_types WHERE type = ?").get(type) !== null) return true;
    this.waiting.delete(type);
    return false;
  }

  get(type: string, id: string): StoredObject | undefined {
    this.assertSchema();
    return this.objectById(type, id);
  }

  private objectById(type: string, id: string): StoredObject | undefined {
    const sql =
      "SELECT type, id, data, version, cause, at FROM objects WHERE type = ? AND id = ?";
    this.onQuery?.(sql);
    const row = this.db
      .query(sql)
      .get(type, id) as ObjectRow | null;
    return row === null ? undefined : this.objectOf(row);
  }

  remove(type: string, id: string): void {
    this.withFreshList(type, () => {
      this.write(() => {
        this.db.query("DELETE FROM objects WHERE type = ? AND id = ?").run(type, id);
        this.db
          .query("DELETE FROM object_index WHERE object_type = ? AND object_id = ?")
          .run(type, id);
      });
    });
    this.listed.get(type)?.delete(id);
  }

  list(type: string, options: ListOptions = {}): ListPage {
    this.assertSchema();
    this.assertWhere(type, options);
    const fingerprint = whereFingerprint(options.where ?? {});
    let after: string | undefined;
    if (options.cursor !== undefined) {
      const cursor = decodeCursor(options.cursor, `list "${type}"`);
      if (cursor.kind !== "list") {
        throw new CursorError(`list "${type}": invalid cursor`);
      }
      if (cursor.type !== type) {
        throw new CursorError(
          `list "${type}": the cursor belongs to object type "${String(cursor.type)}"`,
        );
      }
      if (cursor.where !== fingerprint) {
        throw new CursorError(
          `list "${type}": the cursor was made for a different filter`,
        );
      }
      if (typeof cursor.after !== "string") {
        throw new CursorError(`list "${type}": invalid cursor`);
      }
      after = cursor.after;
    }

    // The metadata scan is remembered per type until this store writes that
    // type or another connection commits (PRAGMA data_version moves). The
    // covering index makes that scan cheap, and a repeated idle pass does not
    // scan at all. The scan reads each row's version, not its data: an object
    // whose version, time and cause match the remembered copy is not read or
    // parsed again, so a page costs what changed in it, not what it holds.
    const where = options.where;
    const declared =
      where === undefined || Object.keys(where).length === 0
        ? undefined
        : (this.indexByType.get(type) ?? this.declaredIndex(type));
    const indexed =
      where !== undefined &&
      Object.keys(where).length > 0 &&
      declared !== undefined &&
      Object.keys(where).every((field) => declared.fields.includes(field));
    const rows =
      where === undefined || Object.keys(where).length === 0 || !indexed
        ? this.metaRows(type)
        : this.indexRows(type, where, fingerprint);
    const limit = pageLimit(options.limit);
    const objects: StoredObject[] = [];
    const remembered = this.listed.get(type) ?? new Map<string, StoredObject>();
    this.listed.set(type, remembered);
    const start = after === undefined ? 0 : this.firstAfter(rows, after);
    for (let index = start; index < rows.length; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      let object = remembered.get(row.id);
      if (
        object === undefined ||
        object.version !== row.version ||
        object.at !== row.at ||
        object.cause !== row.cause
      ) {
        const full = this.objectById(type, row.id);
        if (full === undefined) continue;
        object = deepFreeze(full);
        remembered.set(row.id, object);
      }
      if (!indexed && !matchesWhere(object.data, where)) continue;
      objects.push(object);
      if (objects.length > limit) break;
    }
    const more = objects.length > limit;
    if (more) objects.length = limit;
    const last = objects.at(-1);
    return {
      objects,
      ...(more && last !== undefined
        ? {
            next: encodeCursor({
              kind: "list",
              type,
              after: last.id,
              where: fingerprint,
            }),
          }
        : {}),
    };
  }

  objectTypesOf(id: string): readonly string[] {
    this.assertSchema();
    const rows = this.db
      .query(
        "SELECT DISTINCT object_type FROM facts WHERE object_id = ? AND object_type IS NOT NULL ORDER BY object_type",
      )
      .all(id) as { object_type: string }[];
    return rows.map((row) => row.object_type);
  }

  facts(): readonly PluginFact[];
  facts(object: ObjectRef, options?: FactsOptions): FactsPage;
  facts(
    object?: ObjectRef,
    options: FactsOptions = {},
  ): readonly PluginFact[] | FactsPage {
    this.assertSchema();
    if (object === undefined) {
      const rows = this.db
        .query(
          "SELECT sequence, type, object_type, object_id, cause, at, data FROM facts ORDER BY sequence",
        )
        .all() as FactRow[];
      return rows.map((row) => this.factOf(row));
    }

    const after = this.factCursor(object, options.cursor);
    const limit = pageLimit(options.limit);
    const rows = this.db
      .query(
        `SELECT sequence, type, object_type, object_id, cause, at, data
         FROM facts
         WHERE object_type = ? AND object_id = ? AND sequence > ?
         ORDER BY sequence
         LIMIT ?`,
      )
      .all(object.type, object.id, after, limit + 1) as FactRow[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit).map((row) => this.factOf(row));
    const last = page.at(-1);
    return {
      facts: page,
      ...(more && last !== undefined
        ? {
            next: encodeCursor({
              kind: "facts",
              type: object.type,
              id: object.id,
              after: last.sequence,
            }),
          }
        : {}),
    };
  }

  latestFactSequence(object: ObjectRef): number {
    this.assertSchema();
    const row = this.db
      .query(
        "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM facts WHERE object_type = ? AND object_id = ?",
      )
      .get(object.type, object.id) as { sequence: number } | null;
    return row?.sequence ?? 0;
  }

  subscribe(listener: (object: ObjectRef) => void): () => void;
  subscribe(
    object: ObjectRef,
    options: FactsOptions,
    listener: (fact: PluginFact) => void,
  ): () => void;
  subscribe(
    objectOrListener: ObjectRef | ((object: ObjectRef) => void),
    options: FactsOptions = {},
    factListener?: (fact: PluginFact) => void,
  ): () => void {
    this.assertSchema();
    if (typeof objectOrListener !== "function") {
      if (factListener === undefined) {
        throw new Error("subscribe: a fact listener is required");
      }
      return this.subscribeFacts(objectOrListener, options, factListener);
    }
    this.listeners.add(objectOrListener);
    this.ensurePolling();
    return () => {
      this.listeners.delete(objectOrListener);
      this.releasePolling();
    };
  }

  subscribeFacts(
    object: ObjectRef,
    options: FactsOptions,
    listener: (fact: PluginFact) => void,
  ): () => void {
    this.assertSchema();
    const key = this.key(object.type, object.id);
    let after = this.factCursor(object, options.cursor);
    if (options.cursor === undefined) {
      const last = this.db
        .query(
          "SELECT sequence FROM facts WHERE object_type = ? AND object_id = ? ORDER BY sequence DESC LIMIT 1",
        )
        .get(object.type, object.id) as { sequence: number } | null;
      after = last?.sequence ?? 0;
    }
    const existing = this.db
      .query(
        `SELECT sequence, type, object_type, object_id, cause, at, data
         FROM facts
         WHERE object_type = ? AND object_id = ? AND sequence > ?
         ORDER BY sequence`,
      )
      .all(object.type, object.id, after) as FactRow[];
    let replayed = 0;
    for (const row of existing) {
      const fact = this.factOf(row);
      listener(fact);
      replayed = Math.max(replayed, fact.sequence);
    }
    this.polledSequence = Math.max(this.polledSequence, replayed);
    const subscription: Subscription = { key, after, listener };
    this.factListeners.add(subscription);
    this.ensurePolling();
    return () => {
      this.factListeners.delete(subscription);
      this.releasePolling();
    };
  }

  append(input: StoreFactInput): PluginFact {
    assertAppendableType(input.type);
    return this.write(() => this.insertFact(input));
  }

  private insertFact(input: StoreFactInput): PluginFact {
    requireName(input.type, "fact type");
    const cause = input.cause;
    requireName(cause, "cause");
    const at = this.clock();
    const result = this.db
      .query(
        "INSERT INTO facts (type, object_type, object_id, cause, at, data) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.type,
        input.object?.type ?? null,
        input.object?.id ?? null,
        cause,
        at,
        JSON.stringify(input.data),
      );
    const fact: PluginFact = {
      sequence: Number(result.lastInsertRowid),
      type: input.type,
      object: input.object,
      cause,
      at,
      data: { ...input.data },
    };
    if (fact.object !== undefined) {
      for (const listener of this.listeners) listener(fact.object);
    }
    this.polledSequence = Math.max(this.polledSequence, fact.sequence);
    this.notifyFacts(fact);
    return fact;
  }

  /** Closes the database; tests open many homes. */
  close(): void {
    this.stopPolling();
    this.db.close();
  }

  /** Polls for facts another connection committed; SQLite has no notification. */
  private ensurePolling(): void {
    if (!this.follow) return;
    if (this.factListeners.size === 0 && this.listeners.size === 0) return;
    if (this.stopPoll !== undefined) return;
    if (this.factListeners.size === 0) {
      this.polledSequence = Math.max(this.polledSequence, this.maxSequence());
    }
    this.stopPoll = this.repeat(25, () => this.pollFacts());
  }

  private releasePolling(): void {
    if (this.factListeners.size > 0 || this.listeners.size > 0) return;
    this.stopPolling();
  }

  private stopPolling(): void {
    this.stopPoll?.();
    this.stopPoll = undefined;
  }

  /**
   * Whether the store's root or database file is gone. Before a query only
   * these count: a live store can briefly lack its `-wal`, and it still
   * delivers the facts checkpointed into the database.
   */
  private missing(): boolean {
    if (!existsSync(this.root)) return true;
    const file = this.location.file;
    return file !== undefined && !existsSync(file);
  }

  /**
   * Whether a store that met an I/O error went away. A WAL store keeps `-wal`
   * and `-shm` beside the database while it is open, and a teardown can remove
   * them before the database itself. Missing journals after a failed query mean
   * the store went away, not that a live store met a disk error.
   */
  private gone(): boolean {
    if (this.missing()) return true;
    const file = this.location.file;
    return (
      file !== undefined &&
      (!existsSync(`${file}-wal`) || !existsSync(`${file}-shm`))
    );
  }

  private maxSequence(): number {
    const row = this.db
      .query("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM facts")
      .get() as { sequence: number };
    return row.sequence;
  }

  private pollFacts(): void {
    // Looking for a removed directory and a newer schema costs a few stats and
    // a query, and a poll runs every 25 ms. Checking on the first poll and then
    // about once a second keeps a removed store's timer from outliving it and
    // notices a newer schema, without paying that per poll.
    const checkStore = this.pollsSinceMissingCheck === 0;
    if (checkStore && this.missing()) {
      this.stopPolling();
      return;
    }
    this.pollsSinceMissingCheck = (this.pollsSinceMissingCheck + 1) % 40;
    let rows: FactRow[];
    try {
      if (checkStore) this.assertSchema();
      rows = this.db
        .query(
          `SELECT sequence, type, object_type, object_id, cause, at, data
           FROM facts
           WHERE sequence > ?
           ORDER BY sequence`,
        )
        .all(this.polledSequence) as FactRow[];
    } catch (error) {
      // A busy store is a poll that missed this turn, not a serve that ends:
      // the next turn reads what was committed then.
      if (isBusy(error)) return;
      // The store can be removed between the check above and this query.
      if (this.gone()) {
        this.stopPolling();
        return;
      }
      throw error;
    }
    for (const row of rows) {
      const fact = this.factOf(row);
      this.polledSequence = Math.max(this.polledSequence, fact.sequence);
      if (isObjectFact(fact)) {
        for (const listener of this.listeners) listener(fact.object);
      }
      this.notifyFacts(fact);
    }
  }

  private notifyFacts(fact: PluginFact): void {
    if (fact.object === undefined) return;
    const key = this.key(fact.object.type, fact.object.id);
    for (const subscription of this.factListeners) {
      if (subscription.key !== key) continue;
      if (fact.sequence <= subscription.after) continue;
      subscription.listener(fact);
    }
  }

  /** The object metadata rows, read once per type until a write moves them. */
  private metaRows(type: string): readonly ObjectMetaRow[] {
    this.forgetStaleCaches();
    const cached = this.listedMeta.get(type);
    if (cached !== undefined) return cached;
    this.onQuery?.(LIST_META_SQL);
    const statement = this.db.prepare(LIST_META_SQL);
    try {
      const rows = statement.all(type) as ObjectMetaRow[];
      this.listedMeta.set(type, rows);
      return rows;
    } finally {
      statement.finalize();
    }
  }

  /** The metadata rows matching `where`, read from the index once until a write. */
  private indexRows(
    type: string,
    where: Readonly<Record<string, unknown>>,
    fingerprint: string,
  ): readonly ObjectMetaRow[] {
    this.forgetStaleCaches();
    const declared = this.indexByType.get(type);
    if (
      declared !== undefined &&
      [...declared.computed].every((field) => declared.values[field] !== undefined)
    ) {
      this.ensureIndexBuilt(type);
    }
    let byFilter = this.listedIndex.get(type);
    if (byFilter === undefined) {
      byFilter = new Map();
      this.listedIndex.set(type, byFilter);
    }
    const cached = byFilter.get(fingerprint);
    if (cached !== undefined) return cached;
    const entries = Object.entries(where);
    const driver = entries[0];
    if (driver === undefined) return [];
    const params: (string | number)[] = [type, driver[0], canonical(driver[1])];
    let sql =
      "SELECT o.type, o.id, o.version, o.cause, o.at FROM object_index i " +
      "JOIN objects o ON o.type = i.object_type AND o.id = i.object_id " +
      "WHERE i.object_type = ? AND i.field = ? AND i.value = ?";
    for (const [field, value] of entries.slice(1)) {
      sql +=
        " AND EXISTS (SELECT 1 FROM object_index x WHERE x.object_type = i.object_type " +
        "AND x.field = ? AND x.value = ? AND x.object_id = i.object_id)";
      params.push(field, canonical(value));
    }
    sql += " ORDER BY i.object_id";
    this.onQuery?.(sql);
    const statement = this.db.prepare(sql);
    try {
      const rows = statement.all(...params) as ObjectMetaRow[];
      byFilter.set(fingerprint, rows);
      return rows;
    } finally {
      statement.finalize();
    }
  }

  /** Forgets list scans after another connection commits. */
  private forgetStaleCaches(): void {
    const version = this.currentDataVersion();
    if (this.listedDataVersion === version) return;
    this.listedDataVersion = version;
    this.listedMeta.clear();
    this.listedIndex.clear();
  }

  /** Moves when another connection commits; this connection's writes do not move it. */
  private currentDataVersion(): number {
    const row = this.db
      .query<{ data_version: number }, []>("PRAGMA data_version")
      .get();
    return row?.data_version ?? 0;
  }

  /** The first row whose id is after the cursor in SQLite's text order. */
  private firstAfter(rows: readonly ObjectMetaRow[], after: string): number {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const row = rows[middle];
      if (row === undefined) return middle;
      if (Buffer.compare(Buffer.from(row.id), Buffer.from(after)) > 0) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  private objectOf(row: ObjectRow): StoredObject {
    return {
      type: row.type,
      id: row.id,
      data: parseData(row.data),
      version: row.version,
      cause: row.cause,
      at: row.at,
    };
  }

  private factOf(row: FactRow): PluginFact {
    return {
      sequence: row.sequence,
      type: row.type,
      object:
        row.object_type === null || row.object_id === null
          ? undefined
          : { type: row.object_type, id: row.object_id },
      cause: row.cause,
      at: row.at,
      data: parseData(row.data),
    };
  }

  private assertWhere(type: string, options: ListOptions): void {
    if (options.where === undefined) return;
    if (options.index !== undefined) {
      assertWhere(options.index, options.where, `list "${type}"`);
      return;
    }
    const declared = this.indexByType.get(type) ?? this.declaredIndex(type);
    if (declared === undefined) {
      assertWhere(Object.keys(options.where), options.where, `list "${type}"`);
      return;
    }
    assertWhere(declared.fields, options.where, `list "${type}"`);
  }

  private declaredIndex(type: string): DeclaredIndex | undefined {
    const declared = this.db
      .query("SELECT 1 AS present FROM declared_types WHERE type = ?")
      .get(type);
    if (declared === null) return undefined;
    const rows = this.db
      .query("SELECT field FROM declared_index WHERE type = ? ORDER BY field")
      .all(type) as { field: string }[];
    const computed = this.db
      .query("SELECT field FROM computed_index WHERE type = ? ORDER BY field")
      .all(type) as { field: string }[];
    return {
      fields: rows.map((row) => row.field),
      values: {},
      computed: new Set(computed.map((row) => row.field)),
    };
  }

  private factCursor(object: ObjectRef, cursor: string | undefined): number {
    if (cursor === undefined) return 0;
    const label = `facts "${object.type}:${object.id}"`;
    const value = decodeCursor(cursor, label);
    if (value.kind !== "facts") {
      throw new CursorError(`${label}: invalid cursor`);
    }
    if (value.type !== object.type || value.id !== object.id) {
      throw new CursorError(
        `${label}: the cursor belongs to "${String(value.type)}:${String(value.id)}"`,
      );
    }
    if (typeof value.after !== "number" || !Number.isInteger(value.after)) {
      throw new CursorError(`${label}: invalid cursor`);
    }
    return value.after;
  }

  private key(type: string, id: string): string {
    return `${type}\u0000${id}`;
  }
}
