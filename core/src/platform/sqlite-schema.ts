/** Reading a SQLite file's schema version and tables, for both sqlite stores. */

import type { Database } from "bun:sqlite";

interface VersionRow {
  readonly version: number;
}

interface DataVersionRow {
  readonly data_version: number;
}

/** The recorded version, or undefined when the schema has not been created yet. */
export function readSchemaVersion(database: Database): number | undefined {
  try {
    const row = database
      .query<VersionRow, []>("SELECT version FROM schema_version WHERE id = 1")
      .get();
    return row !== null && Number.isInteger(row.version) ? row.version : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the database has a table with this name. */
export function hasTable(database: Database, name: string): boolean {
  return (
    database
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) !== null
  );
}

/** Whether the database has an index with this name. */
export function hasIndex(database: Database, name: string): boolean {
  return (
    database
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?",
      )
      .get(name) !== null
  );
}

/** Whether the database has a trigger with this name. */
export function hasTrigger(database: Database, name: string): boolean {
  return (
    database
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?",
      )
      .get(name) !== null
  );
}

/** The SQL a trigger was created from, or undefined when it is missing. */
export function triggerSql(database: Database, name: string): string | undefined {
  const row = database
    .query<{ sql: string | null }, [string]>(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
    )
    .get(name);
  return row?.sql ?? undefined;
}

/** Whether a table was created with a column of this name. */
export function hasColumn(database: Database, table: string, column: string): boolean {
  return database
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .some((item) => item.name === column);
}

/** The data version, which moves whenever another connection commits. */
function readDataVersion(database: Database): number {
  return (
    database.query<DataVersionRow, []>("PRAGMA data_version").get()
      ?.data_version ?? 0
  );
}

/** The error a store raises for a schema version this build cannot read. */
export type NewerSchemaError = (version: number) => Error;

/**
 * Notices a schema version another process wrote after this one opened the
 * file. SQLite has no schema notification, but `PRAGMA data_version` moves
 * whenever another connection commits, so the version is read again then. A
 * write also reads it inside its immediate transaction, where no other
 * connection can commit between that read and the write.
 */
export class SchemaVersionGuard {
  readonly #database: Database;
  readonly #supported: number;
  readonly #newer: NewerSchemaError;
  #dataVersion: number;
  #version: number;

  constructor(
    database: Database,
    supported: number,
    newer: NewerSchemaError,
  ) {
    this.#database = database;
    this.#supported = supported;
    this.#newer = newer;
    this.#dataVersion = readDataVersion(database);
    this.#version = readSchemaVersion(database) ?? supported;
  }

  /** Throws when another connection committed a newer schema. */
  check(): void {
    const dataVersion = readDataVersion(this.#database);
    if (dataVersion === this.#dataVersion) {
      this.throwIfNewer();
      return;
    }
    this.reload();
  }

  /** Reads the version now; a write calls this under its write lock. */
  reload(): void {
    // Another commit between the version and the data version would make the
    // next check trust a version read before it; read again until they agree.
    for (;;) {
      const before = readDataVersion(this.#database);
      const version = readSchemaVersion(this.#database);
      const after = readDataVersion(this.#database);
      if (before !== after) continue;
      if (version !== undefined) this.#version = version;
      this.#dataVersion = after;
      this.throwIfNewer();
      return;
    }
  }

  private throwIfNewer(): void {
    if (this.#version > this.#supported) throw this.#newer(this.#version);
  }
}
