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
  StoredObject,
} from "./types.ts";
import { isRecord, requireName } from "../util.ts";
import { repeatEvery } from "../util.ts";
import { hasIndex, hasTable, readSchemaVersion } from "../platform/sqlite-schema.ts";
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
    type    TEXT NOT NULL,
    id      TEXT NOT NULL,
    data    TEXT NOT NULL,
    version INTEGER NOT NULL,
    cause   TEXT NOT NULL,
    at      INTEGER NOT NULL,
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
  CREATE TABLE IF NOT EXISTS waiting_types (
    type TEXT PRIMARY KEY
  );
`;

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

function ensureSchema(database: Database, file: string, onLog: (message: string) => void): void {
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
          old ? 1 : PLUGIN_STORE_SCHEMA_VERSION,
        ]);
      })
      .immediate();
    version = readSchemaVersion(database);
  }
  if (version === undefined) {
    throw new Error(`plugin store ${file} has no valid schema_version`);
  }
  if (version > PLUGIN_STORE_SCHEMA_VERSION) {
    throw new Error(
      `plugin store ${file} uses schema_version ${version}, but this build supports ` +
        `${PLUGIN_STORE_SCHEMA_VERSION}; upgrade operad to open it`,
    );
  }
  // Repair a base table or index a store lost; every statement is IF NOT EXISTS.
  database.exec(SCHEMA);
  if (!hasIndex(database, "objects_meta")) {
    writeImmediate(database, () => database.exec(OBJECTS_META_INDEX));
  }
  if (version < PLUGIN_STORE_SCHEMA_VERSION) {
    migrateToVersion3(database, file, onLog);
    version = readSchemaVersion(database);
  }
  if (version !== PLUGIN_STORE_SCHEMA_VERSION) {
    throw new Error(
      `plugin store ${file} uses schema_version ${String(version)}, but this build ` +
        `requires ${PLUGIN_STORE_SCHEMA_VERSION}`,
    );
  }
}

function parseData(text: string): ObjectData {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** A durable object store for a home configured with the sqlite backend. */
export class SqlitePluginStore implements PluginStore {
  readonly kind = "file" as const;
  readonly root: string;
  readonly location: PluginStoreLocation;
  private readonly db: Database;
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
  private stopPoll: (() => void) | undefined;
  /** The objects `list` last read, by type and id; frozen, so sharing is safe. */
  private readonly listed = new Map<string, Map<string, StoredObject>>();
  /** The metadata rows `list` last read, by object type, until a write. */
  private readonly listedMeta = new Map<string, readonly ObjectMetaRow[]>();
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
    this.location = { backend: "sqlite", root: options.root, file };
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    try {
      setBusyTimeout(this.db);
      setPageCache(this.db);
      enableWal(this.db);
      ensureSchema(this.db, file, this.onLog);
      this.waiting = waitingTypes(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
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
  declare(type: string, index: readonly string[], facts?: ObjectFactsFunction): void {
    if (facts === undefined) this.factsByType.delete(type);
    else this.factsByType.set(type, facts);
    if (this.waiting.has(type)) {
      const started = Date.now();
      const objects = migrateWaitingType(this.db, type, facts);
      this.waiting.delete(type);
      this.listedMeta.delete(type);
      if (objects !== undefined) {
        this.onLog(
          `plugin store: migrated ${objects} ${type} object(s) to schema version 3 in ${Date.now() - started} ms`,
        );
      }
    }
    this.declareIndex(type, index);
  }

  private declareIndex(type: string, index: readonly string[]): void {
    const fields = [...new Set(index)].sort();
    const stored = this.declaredIndex(type);
    if (
      stored !== undefined &&
      stored.length === fields.length &&
      stored.every((field, position) => field === fields[position])
    ) {
      return;
    }
    writeImmediate(this.db, () => {
      this.db
        .query("INSERT OR IGNORE INTO declared_types (type) VALUES (?)")
        .run(type);
      this.db.query("DELETE FROM declared_index WHERE type = ?").run(type);
      const insert = this.db.query(
        "INSERT OR IGNORE INTO declared_index (type, field) VALUES (?, ?)",
      );
      for (const field of fields) insert.run(type, field);
    });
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
      const previous = this.get(type, id);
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
          `INSERT INTO objects (type, id, data, version, cause, at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (type, id) DO UPDATE SET
             data = excluded.data,
             version = excluded.version,
             cause = excluded.cause,
             at = excluded.at`,
        )
        .run(
          type,
          id,
          JSON.stringify(object.data),
          object.version,
          cause,
          object.at,
        );
      const written = this.insertFact({ type: OBJECT_CHANGE_FACT, object: { type, id }, data: change, cause });
      for (const fact of extra) this.insertFact(storedPutFact(fact, { type, id }, cause, written.sequence));
      return object;
    };
    return this.withFreshList(type, () => writeImmediate(this.db, write));
  }

  /**
   * Run a write that changes a type's rows with that type's list scan
   * forgotten on both sides of it. Listeners run inside the write, so a list
   * they make must see the write; a write that rolls back must not leave the
   * rows it cached behind.
   */
  private withFreshList<T>(type: string, work: () => T): T {
    this.listedMeta.delete(type);
    try {
      return work();
    } finally {
      this.listedMeta.delete(type);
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
      writeImmediate(this.db, () => {
        this.db.query("DELETE FROM objects WHERE type = ? AND id = ?").run(type, id);
      });
    });
    this.listed.get(type)?.delete(id);
  }

  list(type: string, options: ListOptions = {}): ListPage {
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
    const rows = this.metaRows(type);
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
        const full = this.get(type, row.id);
        if (full === undefined) continue;
        object = deepFreeze(full);
        remembered.set(row.id, object);
      }
      if (!matchesWhere(object.data, options.where)) continue;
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
    return writeImmediate(this.db, () => this.insertFact(input));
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
    // A removed store has nothing left to deliver; stop the timer that outlived it.
    if (this.missing()) {
      this.stopPolling();
      return;
    }
    let rows: FactRow[];
    try {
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
    const version = this.currentDataVersion();
    if (this.listedDataVersion !== version) {
      this.listedDataVersion = version;
      this.listedMeta.clear();
    }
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
    const declared = options.index ?? this.declaredIndex(type);
    if (declared === undefined) {
      assertWhere(Object.keys(options.where), options.where, `list "${type}"`);
      return;
    }
    assertWhere(declared, options.where, `list "${type}"`);
  }

  private declaredIndex(type: string): readonly string[] | undefined {
    const declared = this.db
      .query("SELECT 1 AS present FROM declared_types WHERE type = ?")
      .get(type);
    if (declared === null) return undefined;
    const rows = this.db
      .query("SELECT field FROM declared_index WHERE type = ? ORDER BY field")
      .all(type) as { field: string }[];
    return rows.map((row) => row.field);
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
