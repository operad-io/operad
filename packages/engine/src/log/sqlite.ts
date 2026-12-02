/**
 * The sqlite log backend: one SQLite file holding runs, facts and inputs.
 *
 * Every append and every startRun is one `BEGIN IMMEDIATE` transaction, so a
 * process killed mid-write leaves either the whole batch or none of it. WAL
 * lets a reader keep a consistent snapshot of a run while another process
 * appends to it. Writes go through the platform's `writeImmediate`: a full
 * store shared by serve, its run processes and other commands retries while
 * another connection is committing instead of giving up at the busy timeout.
 */

import { messageOf } from "../plugin/errors.ts";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  ActiveRunError,
  CorruptLogError,
  InvalidPayloadError,
  LogBackendError,
  RunEndedError,
  RunNotFoundError,
  SchemaVersionError,
  SeqConflictError,
  StoreClosedError,
} from "./errors.ts";
import {
  assertExpectedSeq,
  assertName,
  assertRunId,
  inputIdFor,
  validateNewFact,
} from "./facts.ts";
import { assertJsonValue } from "./json-value.ts";
import { SCHEMA_VERSION } from "./schema.ts";
import {
  enableWal,
  resolveSubscriptionWatch,
  setBusyTimeout,
  setPageCache,
  writeImmediate,
  type ImmediateWriter,
  type SubscriptionWatch,
} from "../platform/index.ts";
import { hasIndex, hasTable, readSchemaVersion, SchemaVersionGuard } from "../platform/sqlite-schema.ts";
import type {
  AppendResult,
  Fact,
  FactCause,
  GlobalFact,
  InputRecord,
  InputOutcome,
  InputsAfter,
  JsonValue,
  LogBackend,
  LogBackendOptions,
  LogChange,
  NewFact,
  ReadOptions,
  RecordInputResult,
  RecordOutcomeResult,
  RunInfo,
  RunsOptions,
} from "./types.ts";

/** The file the sqlite factory creates inside the store directory. */
export const SQLITE_FILE_NAME = "log.sqlite";

export { BUSY_TIMEOUT_MS } from "../platform/index.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_version (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    run_id         TEXT PRIMARY KEY,
    flow           TEXT NOT NULL,
    object         TEXT NOT NULL,
    started_at     INTEGER NOT NULL,
    ended_at       INTEGER,
    start_input_id TEXT,
    access         TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS runs_one_active
    ON runs (flow, object) WHERE ended_at IS NULL;
  CREATE INDEX IF NOT EXISTS runs_active_started
    ON runs (started_at, run_id) WHERE ended_at IS NULL;
  CREATE INDEX IF NOT EXISTS runs_object ON runs (object);
  CREATE TABLE IF NOT EXISTS facts (
    run_id  TEXT NOT NULL REFERENCES runs (run_id),
    seq     INTEGER NOT NULL,
    kind    TEXT NOT NULL,
    payload TEXT NOT NULL,
    cause   TEXT NOT NULL,
    time    INTEGER NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
  CREATE TABLE IF NOT EXISTS inputs (
    input_id   TEXT PRIMARY KEY,
    run_id     TEXT REFERENCES runs (run_id),
    source     TEXT NOT NULL,
    source_key TEXT NOT NULL,
    payload    TEXT NOT NULL,
    time       INTEGER NOT NULL,
    UNIQUE (source, source_key)
  );
  CREATE TABLE IF NOT EXISTS global_facts (
    seq        INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL,
    payload    TEXT NOT NULL,
    cause      TEXT NOT NULL,
    time       INTEGER NOT NULL,
    unique_key TEXT
  );
  CREATE TABLE IF NOT EXISTS outcomes (
    input_id TEXT NOT NULL,
    kind     TEXT NOT NULL,
    payload  TEXT NOT NULL,
    seq      INTEGER NOT NULL UNIQUE,
    time     INTEGER NOT NULL,
    PRIMARY KEY (input_id, kind)
  );
`;

interface RunRow {
  readonly run_id: string;
  readonly flow: string;
  readonly object: string;
  readonly started_at: number;
  readonly ended_at: number | null;
  readonly last_seq: number;
  readonly access: string | null;
  readonly start_input_id: string | null;
}

interface SnapshotRow {
  readonly row_id: number;
  readonly run_id: string;
  readonly object: string;
  /** The run's last sequence; null for a row the union only reports as new. */
  readonly last_seq: number | null;
  /** 1 for an active run, 0 for a row newer than the last snapshot. */
  readonly active: number;
}

interface SnapshotPass {
  readonly runs: Map<string, RunSnapshot>;
  readonly newRuns: readonly { readonly runId: string; readonly object: string }[];
}

interface InputRow {
  readonly input_id: string;
  readonly run_id: string | null;
  readonly source: string;
  readonly source_key: string;
  readonly payload: string;
  readonly time: number;
}

interface FactRow {
  readonly seq: number;
  readonly kind: string;
  readonly payload: string;
  readonly cause: string;
  readonly time: number;
}

interface OutcomeRow {
  readonly input_id: string;
  readonly kind: string;
  readonly payload: string;
  readonly seq: number;
  readonly time: number;
}

interface GlobalFactRow {
  readonly seq: number;
  readonly kind: string;
  readonly payload: string;
  readonly cause: string;
  readonly time: number;
  readonly unique_key: string | null;
}

function globalFactOfRow(row: GlobalFactRow): GlobalFact {
  return {
    seq: row.seq,
    kind: row.kind,
    payload: JSON.parse(row.payload) as JsonValue,
    cause: JSON.parse(row.cause) as FactCause,
    time: row.time,
    ...(row.unique_key === null ? {} : { uniqueKey: row.unique_key }),
  };
}

function inputOfRow(row: InputRow): InputRecord {
  return {
    inputId: row.input_id,
    runId: row.run_id,
    source: row.source,
    sourceKey: row.source_key,
    payload: JSON.parse(row.payload) as JsonValue,
    time: row.time,
  };
}

function outcomeOfRow(row: OutcomeRow): InputOutcome {
  return {
    inputId: row.input_id,
    kind: row.kind,
    payload: JSON.parse(row.payload) as JsonValue,
    seq: row.seq,
    time: row.time,
  };
}

/** One run as a watcher last saw it, to tell a real change from a read. */
interface RunSnapshot {
  readonly object: string;
  readonly lastSeq: number;
  readonly ended: boolean;
}

interface TableColumn {
  readonly name: string;
  readonly notnull: number;
}

function tableColumns(database: Database, table: string): TableColumn[] {
  try {
    return database
      .query<TableColumn, []>(`PRAGMA table_info(${table})`)
      .all();
  } catch {
    return [];
  }
}

/** True for a store written before trigger inputs could be global. */
function inputsNeedMigration(database: Database): boolean {
  const column = tableColumns(database, "inputs").find((item) => item.name === "run_id");
  return column !== undefined && column.notnull === 1;
}

/** Rebuild `inputs` so `run_id` may be null; the old table cannot be altered. */
function migrateInputs(database: Database): void {
  database.exec(`
    CREATE TABLE inputs_global (
      input_id   TEXT PRIMARY KEY,
      run_id     TEXT REFERENCES runs (run_id),
      source     TEXT NOT NULL,
      source_key TEXT NOT NULL,
      payload    TEXT NOT NULL,
      time       INTEGER NOT NULL,
      UNIQUE (source, source_key)
    );
    INSERT OR IGNORE INTO inputs_global (input_id, run_id, source, source_key, payload, time)
      SELECT input_id, run_id, source, source_key, payload, time FROM inputs;
    DROP TABLE inputs;
    ALTER TABLE inputs_global RENAME TO inputs;
  `);
}

interface DataVersionRow {
  readonly data_version: number;
}

function openFailure(path: string, error: unknown): LogBackendError {
  const detail = messageOf(error);
  return new LogBackendError(`cannot open the sqlite log at ${path}: ${detail}`);
}

function ensureDirectory(path: string): void {
  const directory = dirname(path);
  try {
    mkdirSync(directory, { recursive: true });
    accessSync(directory, constants.W_OK);
    if (existsSync(path)) accessSync(path, constants.W_OK);
  } catch (error) {
    throw openFailure(path, error);
  }
}

function configure(database: Database): void {
  setBusyTimeout(database);
  setPageCache(database);
  database.run("PRAGMA synchronous = FULL");
  database.run("PRAGMA foreign_keys = ON");
  enableWal(database);
}

/**
 * True when an open would have to change the schema. The checks are read-only,
 * so opening an up-to-date store takes no write lock while another process is
 * writing it.
 */
function schemaNeedsWork(database: Database): boolean {
  return (
    !hasTable(database, "runs") ||
    !hasTable(database, "facts") ||
    !hasTable(database, "inputs") ||
    !hasTable(database, "global_facts") ||
    !hasTable(database, "outcomes") ||
    !hasIndex(database, "runs_one_active") ||
    !hasIndex(database, "runs_active_started") ||
    !hasIndex(database, "runs_object") ||
    !hasIndex(database, "runs_start_input") ||
    inputsNeedMigration(database) ||
    !tableColumns(database, "runs").some((item) => item.name === "start_input_id") ||
    !tableColumns(database, "global_facts").some((item) => item.name === "unique_key") ||
    !hasIndex(database, "global_facts_unique_key")
  );
}

function ensureSchema(database: Database, path: string): void {
  let version = readSchemaVersion(database);
  if (version === undefined) {
    // One immediate transaction for the whole schema: a second process opening
    // the file at the same time waits in the busy handler, then finds it done.
    writeImmediate(database, () => {
      database.exec(SCHEMA);
      database.exec(
        "CREATE INDEX IF NOT EXISTS runs_start_input ON runs (start_input_id)",
      );
      database.run("INSERT OR IGNORE INTO schema_version (id, version) VALUES (1, ?)", [
        SCHEMA_VERSION,
      ]);
    });
    version = readSchemaVersion(database);
  }

  if (version === undefined) {
    throw new SchemaVersionError(`store ${path} has no valid schema_version`);
  }
  if (version > SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build supports ${SCHEMA_VERSION}; ` +
        "upgrade operad to open it",
    );
  }
  if (version < SCHEMA_VERSION) {
    version = migrateSchema(database, path, version);
  }
  if (version < SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build requires ${SCHEMA_VERSION}`,
    );
  }

  // Tables added after a store was created are created here; the same
  // transaction migrates an older inputs table whose run id could not be null
  // and an older runs table that could not name the input that made the run.
  // A current store needs none of it, so opening it stays read-only.
  if (!schemaNeedsWork(database)) return;
  writeImmediate(database, () => {
    // Recreate any base table or index a store lost; every statement is
    // `IF NOT EXISTS`, so an existing object is left as it is.
    database.exec(SCHEMA);
    if (inputsNeedMigration(database)) migrateInputs(database);
    const runsHaveStartInput = tableColumns(database, "runs").some(
      (item) => item.name === "start_input_id",
    );
    if (!runsHaveStartInput) {
      database.exec("ALTER TABLE runs ADD COLUMN start_input_id TEXT");
    }
    database.exec(
      "CREATE INDEX IF NOT EXISTS runs_start_input ON runs (start_input_id)",
    );
    // A store written before global facts could be unique gains the column.
    const globalHasUniqueKey = tableColumns(database, "global_facts").some(
      (item) => item.name === "unique_key",
    );
    if (!globalHasUniqueKey) {
      database.exec("ALTER TABLE global_facts ADD COLUMN unique_key TEXT");
    }
    database.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS global_facts_unique_key " +
        "ON global_facts (unique_key) WHERE unique_key IS NOT NULL",
    );
  });
}

/**
 * Upgrades an older store in place, one version at a time. Version 1 had no
 * `runs.access` column; the column is additive, so the existing runs and
 * history stay exactly as they were.
 */
function migrateSchema(database: Database, path: string, from: number): number {
  let version = from;
  while (version < SCHEMA_VERSION) {
    if (version === 1) {
      writeImmediate(database, () => {
        const columns = database
          .query<{ readonly name: string }, []>("PRAGMA table_info(runs)")
          .all();
        if (!columns.some((column) => column.name === "access")) {
          database.run("ALTER TABLE runs ADD COLUMN access TEXT");
        }
        database.run("UPDATE schema_version SET version = ? WHERE id = 1", [2]);
      });
      version = 2;
      continue;
    }
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build requires ${SCHEMA_VERSION}`,
    );
  }
  return version;
}

class SqliteLogBackend implements LogBackend {
  readonly #database: Database;
  readonly #immediateWriter: ((database: Database) => ImmediateWriter) | undefined;
  readonly #clock: () => number;
  readonly #newRunId: () => string;
  readonly #path: string;
  readonly #subscriptionWatch: SubscriptionWatch;
  readonly #schema: SchemaVersionGuard;
  readonly #onSnapshot: (() => void) | undefined;
  readonly #onQuery: ((sql: string) => void) | undefined;
  readonly #listeners = new Set<(change: LogChange) => void>();
  #stopWatch: (() => void) | undefined;
  #stopPoll: (() => void) | undefined;
  #dataVersion: number | undefined;
  #snapshot: Map<string, RunSnapshot> | undefined;
  #snapshotRowId: number | undefined;
  #closed = false;

  constructor(
    database: Database,
    clock: () => number,
    newRunId: () => string,
    path: string,
    subscriptionWatch: SubscriptionWatch,
    onSnapshot?: () => void,
    onQuery?: (sql: string) => void,
    immediateWriter?: (database: Database) => ImmediateWriter,
  ) {
    this.#onSnapshot = onSnapshot;
    this.#onQuery = onQuery;
    this.#database = database;
    this.#immediateWriter = immediateWriter;
    this.#clock = clock;
    this.#newRunId = newRunId;
    this.#path = path;
    this.#subscriptionWatch = subscriptionWatch;
    this.#schema = new SchemaVersionGuard(
      database,
      SCHEMA_VERSION,
      (version) =>
        new SchemaVersionError(
          `store ${path} uses schema_version ${version}, but this build supports ` +
            `${SCHEMA_VERSION}; upgrade operad to open it`,
        ),
    );
  }

  async startRun(
    flow: string,
    object: string,
    startInputId: string | null = null,
    access?: JsonValue,
  ): Promise<RunInfo> {
    assertName(flow, "flow");
    assertName(object, "object");
    if (access !== undefined) assertJsonValue(access, "run access");
    this.#assertOpen();
    return this.#write(() => {
      const active = this.#database
        .query<{ run_id: string }, [string, string]>(
          "SELECT run_id FROM runs WHERE flow = ? AND object = ? AND ended_at IS NULL",
        )
        .get(flow, object);
      if (active) throw new ActiveRunError(flow, object, active.run_id);

      const runId = this.#newRunId();
      assertRunId(runId);
      const startedAt = this.#clock();
      this.#database.run(
        "INSERT INTO runs (run_id, flow, object, started_at, ended_at, start_input_id, access) " +
          "VALUES (?, ?, ?, ?, NULL, ?, ?)",
        [
          runId,
          flow,
          object,
          startedAt,
          startInputId,
          access === undefined ? null : JSON.stringify(access),
        ],
      );
      this.#notify({ runId, object });
      return {
        runId,
        flow,
        object,
        active: true,
        startedAt,
        endedAt: null,
        lastSeq: 0,
        ...(access === undefined ? {} : { access }),
        startInputId,
      };
    });
  }

  async endRun(runId: string): Promise<void> {
    assertRunId(runId);
    this.#assertOpen();
    this.#write(() => {
      const row = this.#runRow(runId);
      if (!row) throw new RunNotFoundError(runId);
      if (row.ended_at !== null) return;
      this.#database.run("UPDATE runs SET ended_at = ? WHERE run_id = ? AND ended_at IS NULL", [
        this.#clock(),
        runId,
      ]);
      this.#notify({ runId, object: row.object });
    });
  }

  async recordInput(
    runId: string | null,
    source: string,
    sourceKey: string,
    payload: JsonValue,
  ): Promise<RecordInputResult> {
    if (runId !== null) assertRunId(runId);
    assertName(source, "source");
    assertName(sourceKey, "sourceKey");
    assertJsonValue(payload, "input payload");
    this.#assertOpen();
    return this.#write(() => {
      if (runId !== null) {
        const row = this.#runRow(runId);
        if (!row) throw new RunNotFoundError(runId);
        if (row.ended_at !== null) throw new RunEndedError(runId);
      }

      const inputId = inputIdFor(source, sourceKey);
      const result = this.#database.run(
        "INSERT OR IGNORE INTO inputs (input_id, run_id, source, source_key, payload, time) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
        [inputId, runId, source, sourceKey, JSON.stringify(payload), this.#clock()],
      );
      return { duplicate: result.changes === 0, inputId };
    });
  }

  async append(
    runId: string,
    expectedSeq: number,
    facts: readonly NewFact[],
  ): Promise<AppendResult> {
    assertRunId(runId);
    assertExpectedSeq(expectedSeq);
    for (const fact of facts) validateNewFact(fact);
    this.#assertOpen();

    return this.#write(() => {
      const row = this.#runRow(runId);
      if (!row) throw new RunNotFoundError(runId);
      if (row.ended_at !== null) throw new RunEndedError(runId);
      if (row.last_seq !== expectedSeq) {
        throw new SeqConflictError(runId, expectedSeq, row.last_seq);
      }
      if (facts.length === 0) {
        return { lastSeq: row.last_seq, facts: [] };
      }

      const stored: Fact[] = facts.map((fact, index) => ({
        runId,
        seq: row.last_seq + index + 1,
        kind: fact.kind,
        payload: fact.payload,
        cause: fact.cause,
        time: this.#clock(),
      }));
      const insert = this.#database.prepare(
        "INSERT INTO facts (run_id, seq, kind, payload, cause, time) VALUES (?, ?, ?, ?, ?, ?)",
      );
      try {
        for (const fact of stored) {
          insert.run(
            fact.runId,
            fact.seq,
            fact.kind,
            JSON.stringify(fact.payload),
            JSON.stringify(fact.cause),
            fact.time,
          );
        }
      } finally {
        insert.finalize();
      }
      this.#notify({ runId, object: row.object });
      return { lastSeq: row.last_seq + stored.length, facts: stored };
    });
  }

  read(runId: string, options: ReadOptions = {}): AsyncIterable<Fact> {
    assertRunId(runId);
    return this.#read(runId, options.after ?? 0);
  }

  async run(runId: string): Promise<RunInfo | undefined> {
    this.#assertOpen();
    const row = this.#runRow(runId);
    return row === null ? undefined : this.#toRunInfo(row);
  }

  async runs(options: RunsOptions = {}): Promise<RunInfo[]> {
    this.#assertOpen();
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.active === true) where.push("r.ended_at IS NULL");
    if (options.object !== undefined) {
      where.push("r.object = ?");
      params.push(options.object);
    }
    if (options.startInputId !== undefined) {
      where.push("r.start_input_id = ?");
      params.push(options.startInputId);
    }
    const sql =
      "SELECT r.run_id, r.flow, r.object, r.started_at, r.ended_at, r.start_input_id, r.access, " +
      "COALESCE((SELECT MAX(seq) FROM facts WHERE run_id = r.run_id), 0) AS last_seq " +
      "FROM runs r " +
      (where.length === 0 ? "" : `WHERE ${where.join(" AND ")} `) +
      "ORDER BY r.started_at, r.run_id";
    this.#onQuery?.(sql);
    const rows = this.#database
      .query<RunRow, (string | number)[]>(sql)
      .all(...params);
    return rows.map((row) => this.#toRunInfo(row));
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopNotifications();
    this.#listeners.clear();
    this.#database.close();
  }

  async appendGlobal(fact: NewFact, uniqueKey?: string): Promise<GlobalFact> {
    validateNewFact(fact);
    if (uniqueKey !== undefined) assertName(uniqueKey, "uniqueKey");
    this.#assertOpen();
    return this.#write(() => {
      if (uniqueKey !== undefined) {
        const existing = this.#database
          .query<GlobalFactRow, [string]>(
            "SELECT seq, kind, payload, cause, time, unique_key FROM global_facts " +
              "WHERE unique_key = ?",
          )
          .get(uniqueKey) ?? undefined;
        if (existing !== undefined) return globalFactOfRow(existing);
      }
      const row = this.#database
        .query<{ seq: number | null }, []>("SELECT MAX(seq) AS seq FROM global_facts")
        .get();
      const seq = (row?.seq ?? 0) + 1;
      const time = this.#clock();
      this.#database.run(
        "INSERT INTO global_facts (seq, kind, payload, cause, time, unique_key) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
        [
          seq,
          fact.kind,
          JSON.stringify(fact.payload),
          JSON.stringify(fact.cause),
          time,
          uniqueKey ?? null,
        ],
      );
      return {
        seq,
        kind: fact.kind,
        payload: fact.payload,
        cause: fact.cause,
        time,
        ...(uniqueKey === undefined ? {} : { uniqueKey }),
      };
    });
  }

  readGlobal(): AsyncIterable<GlobalFact> {
    return this.#readGlobal();
  }

  async *readInputs(): AsyncGenerator<InputRecord> {
    this.#assertOpen();
    const statement = this.#database.prepare<InputRow, []>(
      "SELECT input_id, run_id, source, source_key, payload, time " +
        "FROM inputs ORDER BY time, input_id",
    );
    let rows: InputRow[];
    try {
      rows = statement.all();
    } finally {
      statement.finalize();
    }
    for (const row of rows) yield inputOfRow(row);
  }

  async readInputsAfter(position: number): Promise<InputsAfter> {
    this.#assertOpen();
    const rows = this.#database
      .query<InputRow & { pos: number }, [number]>(
        "SELECT rowid AS pos, input_id, run_id, source, source_key, payload, time " +
          "FROM inputs WHERE rowid > ? ORDER BY rowid",
      )
      .all(position);
    const last = rows[rows.length - 1];
    return {
      inputs: rows.map(inputOfRow),
      position: last === undefined ? position : last.pos,
    };
  }

  async findInput(inputId: string): Promise<InputRecord | undefined> {
    this.#assertOpen();
    const row = this.#database
      .query<InputRow, [string]>(
        "SELECT input_id, run_id, source, source_key, payload, time " +
          "FROM inputs WHERE input_id = ?",
      )
      .get(inputId);
    return row === null || row === undefined ? undefined : inputOfRow(row);
  }

  async readOutcome(
    inputId: string,
    kind: string,
  ): Promise<InputOutcome | undefined> {
    this.#assertOpen();
    const row = this.#outcomeRow(inputId, kind);
    return row === undefined ? undefined : outcomeOfRow(row);
  }

  async readOutcomesAfter(seq: number): Promise<InputOutcome[]> {
    this.#assertOpen();
    return this.#database
      .query<OutcomeRow, [number]>(
        "SELECT input_id, kind, payload, seq, time FROM outcomes " +
          "WHERE seq > ? ORDER BY seq",
      )
      .all(seq)
      .map(outcomeOfRow);
  }

  async recordOutcome(
    inputId: string,
    kind: string,
    payload: JsonValue,
  ): Promise<RecordOutcomeResult> {
    assertName(inputId, "inputId");
    assertName(kind, "outcome kind");
    assertJsonValue(payload, "outcome payload");
    this.#assertOpen();
    return this.#write(() => {
      const existing = this.#outcomeRow(inputId, kind);
      if (existing !== undefined) {
        return { duplicate: true, outcome: outcomeOfRow(existing) };
      }
      const next = this.#database
        .query<{ next: number }, []>(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM outcomes",
        )
        .get();
      const seq = next?.next ?? 1;
      const time = this.#clock();
      this.#database.run(
        "INSERT INTO outcomes (input_id, kind, payload, seq, time) VALUES (?, ?, ?, ?, ?)",
        [inputId, kind, JSON.stringify(payload), seq, time],
      );
      return {
        duplicate: false,
        outcome: { inputId, kind, payload, seq, time },
      };
    });
  }

  async *readOutcomes(): AsyncGenerator<InputOutcome> {
    this.#assertOpen();
    const statement = this.#database.prepare<OutcomeRow, []>(
      "SELECT input_id, kind, payload, seq, time FROM outcomes ORDER BY seq",
    );
    let rows: OutcomeRow[];
    try {
      rows = statement.all();
    } finally {
      statement.finalize();
    }
    for (const row of rows) yield outcomeOfRow(row);
  }

  #outcomeRow(inputId: string, kind: string): OutcomeRow | undefined {
    return this.#database
      .query<OutcomeRow, [string, string]>(
        "SELECT input_id, kind, payload, seq, time FROM outcomes " +
          "WHERE input_id = ? AND kind = ?",
      )
      .get(inputId, kind) ?? undefined;
  }

  async openCandidateRoutes(): Promise<InputOutcome[]> {
    this.#assertOpen();
    return this.#database
      .query<OutcomeRow, []>(
        "SELECT o.input_id, o.kind, o.payload, o.seq, o.time FROM outcomes o " +
          "WHERE o.kind = 'route' " +
          "AND json_extract(o.payload, '$.value') = 'candidate' " +
          "AND NOT EXISTS (SELECT 1 FROM outcomes r " +
          "WHERE r.input_id = o.input_id AND r.kind = 'resolve') " +
          "ORDER BY o.seq",
      )
      .all()
      .map(outcomeOfRow);
  }

  async startRoutesWithoutRun(): Promise<InputOutcome[]> {
    this.#assertOpen();
    return this.#database
      .query<OutcomeRow, []>(
        "SELECT o.input_id, o.kind, o.payload, o.seq, o.time FROM outcomes o " +
          "WHERE o.kind = 'route' " +
          "AND (json_extract(o.payload, '$.value') = 'started' " +
          "  OR (json_extract(o.payload, '$.value') = 'candidate' " +
          "    AND EXISTS (SELECT 1 FROM outcomes r " +
          "      WHERE r.input_id = o.input_id AND r.kind = 'resolve' " +
          "      AND json_extract(r.payload, '$.value') = 'started'))) " +
          "AND NOT EXISTS (SELECT 1 FROM runs n " +
          "WHERE n.start_input_id = o.input_id) " +
          "ORDER BY o.seq",
      )
      .all()
      .map(outcomeOfRow);
  }

  async *#readGlobal(): AsyncGenerator<GlobalFact> {
    this.#assertOpen();
    const statement = this.#database.prepare<GlobalFactRow, []>(
      "SELECT seq, kind, payload, cause, time, unique_key FROM global_facts ORDER BY seq",
    );
    let rows: GlobalFactRow[];
    try {
      rows = statement.all();
    } finally {
      statement.finalize();
    }
    for (const row of rows) yield globalFactOfRow(row);
  }

  /** Tells a listener in this process when a run changes. */
  subscribe(listener: (change: LogChange) => void): () => void {
    this.#listeners.add(listener);
    if (this.#stopWatch === undefined) {
      // Read the version before the snapshot: a write between the two is
      // already in the snapshot and needs no event.
      this.#dataVersion = this.#readDataVersion();
      this.#snapshot = this.#takeSnapshot().runs;
      this.#stopWatch = this.#subscriptionWatch.watch(dirname(this.#path), () => {
        // The plugin store shares this directory: its writes fire the watch
        // too, so look at the data version before taking a snapshot.
        this.#poll();
      });
      this.#stopPoll = this.#subscriptionWatch.repeat(this.#subscriptionWatch.pollMs, () => {
        this.#poll();
      });
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) this.#stopNotifications();
    };
  }

  #stopNotifications(): void {
    this.#stopWatch?.();
    this.#stopWatch = undefined;
    this.#stopPoll?.();
    this.#stopPoll = undefined;
    this.#snapshot = undefined;
    this.#snapshotRowId = undefined;
    this.#dataVersion = undefined;
  }

  #notify(change: LogChange): void {
    for (const listener of this.#listeners) listener(change);
  }

  /**
   * The fallback check. `PRAGMA data_version` changes whenever another
   * connection commits, including a commit the directory watch never reported.
   */
  #poll(): void {
    if (this.#closed || this.#listeners.size === 0) return;
    let version: number;
    try {
      version = this.#readDataVersion();
    } catch {
      return;
    }
    if (version === this.#dataVersion) return;
    this.#dataVersion = version;
    this.#notifyExternal();
  }

  #readDataVersion(): number {
    return (
      this.#database
        .query<DataVersionRow, []>("PRAGMA data_version")
        .get()?.data_version ?? 0
    );
  }

  /** Reports runs another connection changed since the last event. */
  #notifyExternal(): void {
    if (this.#closed) return;
    let next: SnapshotPass;
    try {
      next = this.#takeSnapshot();
    } catch {
      return;
    }
    const previous = this.#snapshot;
    this.#snapshot = next.runs;
    if (previous === undefined) return;
    const changed = new Map<string, string>();
    // A run inserted and ended between two snapshots never reached the active
    // map, so its new row is the only record that it appeared.
    for (const run of next.newRuns) {
      if (!previous.has(run.runId)) changed.set(run.runId, run.object);
    }
    for (const [runId, run] of next.runs) {
      const before = previous.get(runId);
      if (
        before !== undefined &&
        before.object === run.object &&
        before.lastSeq === run.lastSeq &&
        before.ended === run.ended
      ) {
        continue;
      }
      changed.set(runId, run.object);
    }
    for (const [runId, run] of previous) {
      if (!next.runs.has(runId)) changed.set(runId, run.object);
    }
    for (const [runId, object] of changed) this.#notify({ runId, object });
  }

  #takeSnapshot(): SnapshotPass {
    this.#onSnapshot?.();
    // The first snapshot starts at the newest run row: no run is new yet, and
    // the ended history does not have to be read once at subscribe.
    if (this.#snapshotRowId === undefined) {
      const row = this.#database
        .query<{ readonly row_id: number | null }, []>(
          "SELECT MAX(rowid) AS row_id FROM runs",
        )
        .get();
      this.#snapshotRowId = row?.row_id ?? 0;
    }
    // The active runs and the rows newer than the last snapshot are one
    // statement, so a run inserted while the snapshot is taken cannot land in
    // one half and be missing from the other.
    const snapshotSql =
      "SELECT r.run_id, r.object, r.rowid AS row_id, " +
      "COALESCE((SELECT MAX(seq) FROM facts WHERE run_id = r.run_id), 0) AS last_seq, " +
      "1 AS active " +
      "FROM runs r INDEXED BY runs_active_started WHERE r.ended_at IS NULL " +
      "UNION ALL " +
      "SELECT r.run_id, r.object, r.rowid AS row_id, NULL AS last_seq, 0 AS active " +
      "FROM runs r WHERE r.rowid > ? AND r.ended_at IS NOT NULL";
    this.#onQuery?.(snapshotSql);
    const rows = this.#database
      .query<SnapshotRow, [number]>(snapshotSql)
      .all(this.#snapshotRowId);
    const runs = new Map<string, RunSnapshot>();
    const newRuns: { runId: string; object: string }[] = [];
    let last = this.#snapshotRowId;
    for (const row of rows) {
      if (row.active === 1) {
        runs.set(row.run_id, {
          object: row.object,
          lastSeq: row.last_seq ?? 0,
          ended: false,
        });
      }
      if (row.row_id > this.#snapshotRowId) {
        newRuns.push({ runId: row.run_id, object: row.object });
        if (row.row_id > last) last = row.row_id;
      }
    }
    this.#snapshotRowId = last;
    return { runs, newRuns };
  }

  async *#read(runId: string, after: number): AsyncGenerator<Fact> {
    this.#assertOpen();
    if (!this.#runRow(runId)) throw new RunNotFoundError(runId);

    const statement = this.#database.prepare<FactRow, [string, number]>(
      "SELECT seq, kind, payload, cause, time FROM facts " +
        "WHERE run_id = ? AND seq > ? ORDER BY seq",
    );
    // Read every row before the first yield. A statement left between two
    // facts holds a read transaction on this connection, and the next write
    // then fails without waiting while another connection works:
    // SQLITE_BUSY_SNAPSHOT once it has committed, or plain SQLITE_BUSY when it
    // holds the write lock. The crash tests' restarted child saw the first;
    // T-0627 saw the second in `endRun`. An async read is suspended between
    // facts, so nothing may stay open there.
    let rows: FactRow[];
    try {
      rows = statement.all(runId, after);
    } finally {
      statement.finalize();
    }
    let expectedSeq = after + 1;
    for (const row of rows) {
      if (row.seq !== expectedSeq) {
        throw new CorruptLogError(runId, `sequence ${row.seq} follows ${expectedSeq - 1}`);
      }
      expectedSeq += 1;
      yield {
        runId,
        seq: row.seq,
        kind: row.kind,
        payload: JSON.parse(row.payload) as JsonValue,
        cause: JSON.parse(row.cause) as FactCause,
        time: row.time,
      };
    }
  }

  #write<T>(work: () => T): T {
    const writer = this.#immediateWriter?.(this.#database) ?? this.#database;
    return writeImmediate(writer, () => {
      // Under the write lock no other process can commit a newer schema
      // between this read and the write.
      this.#schema.reload();
      return work();
    });
  }

  #assertOpen(): void {
    if (this.#closed) throw new StoreClosedError();
    this.#schema.check();
  }

  #runRow(runId: string): RunRow | null {
    return (
      this.#database
        .query<RunRow, [string]>(
          "SELECT r.run_id, r.flow, r.object, r.started_at, r.ended_at, r.start_input_id, r.access, " +
            "COALESCE((SELECT MAX(seq) FROM facts WHERE run_id = r.run_id), 0) AS last_seq " +
            "FROM runs r WHERE r.run_id = ?",
        )
        .get(runId) ?? null
    );
  }

  #toRunInfo(row: RunRow): RunInfo {
    let access: JsonValue | undefined;
    if (row.access !== null) {
      try {
        access = JSON.parse(row.access) as JsonValue;
      } catch {
        access = undefined;
      }
    }
    return {
      runId: row.run_id,
      flow: row.flow,
      object: row.object,
      active: row.ended_at === null,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      lastSeq: row.last_seq,
      ...(access === undefined ? {} : { access }),
      startInputId: row.start_input_id,
    };
  }
}

/**
 * Open the log at `path`, which is the database file itself. Parent
 * directories are created. A directory the process cannot write is reported at
 * open with the path in the message.
 */
export function openSqliteLogBackend(
  path: string,
  options: LogBackendOptions = {},
): LogBackend {
  if (typeof path !== "string" || path.length === 0) {
    throw new InvalidPayloadError("the sqlite log path must be a non-empty string");
  }
  ensureDirectory(path);

  let database: Database;
  try {
    database = new Database(path, { create: true, readwrite: true });
  } catch (error) {
    throw openFailure(path, error);
  }

  try {
    configure(database);
    ensureSchema(database, path);
  } catch (error) {
    database.close();
    if (error instanceof LogBackendError) throw error;
    throw openFailure(path, error);
  }

  return new SqliteLogBackend(
    database,
    options.clock ?? Date.now,
    options.runId ?? randomUUID,
    path,
    resolveSubscriptionWatch(options),
    options.onSnapshot,
    options.onQuery,
    options.immediateWriter,
  );
}
