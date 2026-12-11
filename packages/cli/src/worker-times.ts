/**
 * The wall time and stall time in effect for every worker of every registered
 * repository. A worker's own value wins, then its harness's setting, then the
 * default every shipped harness shares. `operad settings` and `operad doctor`
 * read the same rows, so the two views cannot disagree.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_AGENT_STALL_SECS,
  DEFAULT_AGENT_WALL_TIME_SECS,
  isRecord,
  type ObjectStore,
  type PluginRegistry,
  type SettingInfo,
} from "@operad-io/engine";
import {
  DEFAULT_DEV_SETTINGS,
  DEV_SETTINGS_FILE,
  listRepositories,
  readDevSettings,
  type DevSettings,
} from "@operad-io/dev";

/** Where an effective time limit comes from. */
export type WorkerTimeSource = "worker" | "harness" | "default";

/** Where a worker's count comes from. */
export type WorkerCountSource = "worker" | "concurrency" | "default";

/** The count and time limits of one worker, and where each came from. */
export interface WorkerTimeLimit {
  readonly repository: string;
  readonly worker: string;
  readonly use: string;
  /** The pools that list this worker, in the order `dev.json` writes them. */
  readonly pools: readonly string[];
  readonly count: number;
  readonly countSource: WorkerCountSource;
  readonly defaultCount: number;
  readonly wallTimeSecs: number;
  readonly wallTimeSource: WorkerTimeSource;
  readonly defaultWallTimeSecs: number;
  readonly stallSecs: number;
  readonly stallTimeSource: WorkerTimeSource;
  readonly defaultStallSecs: number;
}

/** What the helper reads: the store holding repositories and the loaded plugins. */
export interface WorkerTimeContext {
  readonly store: ObjectStore;
  readonly registry: PluginRegistry;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The raw `dev.json`, so a count the file writes can be told from a default. */
function writtenSettings(repositoryPath: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(
      readFileSync(join(repositoryPath, DEV_SETTINGS_FILE), "utf8"),
    );
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What this repository writes for one worker, when it names its workers. */
function writtenWorker(
  written: Record<string, unknown> | undefined,
  worker: string,
): Record<string, unknown> | undefined {
  const workers = written?.workers;
  if (!isRecord(workers)) return undefined;
  const entry = workers[worker];
  return isRecord(entry) ? entry : undefined;
}

/** The default a loaded harness declares for one of its time settings. */
function declaredDefault(
  registry: PluginRegistry,
  plugin: string,
  key: "wallTimeSecs" | "stallSecs",
): number | undefined {
  const declaration = registry.settingsDeclarations().find((entry) => entry.plugin === plugin);
  const property = declaration?.schema?.properties?.[key];
  return numberField(property?.default);
}

/** A harness setting or its default, and whether the value is the default. */
function harnessLimit(
  registry: PluginRegistry,
  plugin: string,
  key: "wallTimeSecs" | "stallSecs",
  sharedDefault: number,
): { readonly value: number; readonly isDefault: boolean } {
  const declared = declaredDefault(registry, plugin, key);
  const fallback = declared ?? sharedDefault;
  const value = numberField(registry.settingsFor(plugin)[key]);
  if (value === undefined) return { value: fallback, isDefault: true };
  return { value, isDefault: value === fallback };
}

/** Every worker of every registered repository, when its `dev.json` reads. */
export async function listWorkerTimeLimits(
  context: WorkerTimeContext,
  scope?: string | undefined,
): Promise<readonly WorkerTimeLimit[]> {
  const rows: WorkerTimeLimit[] = [];
  for (const repository of await listRepositories(context.store)) {
    if (scope !== undefined && repository.name !== scope) continue;
    let settings: DevSettings;
    try {
      settings = await readDevSettings(repository.path);
    } catch {
      // A dev.json that does not read has its own setup item; there is no
      // effective worker to show until it is fixed.
      continue;
    }
    const written = writtenSettings(repository.path);
    const workersWritten = isRecord(written?.workers);
    for (const worker of settings.workers.workers) {
      const harness = worker.use.includes("/")
        ? worker.use.slice(0, worker.use.indexOf("/"))
        : worker.use;
      const harnessWall = harnessLimit(
        context.registry,
        harness,
        "wallTimeSecs",
        DEFAULT_AGENT_WALL_TIME_SECS,
      );
      const harnessStall = harnessLimit(
        context.registry,
        harness,
        "stallSecs",
        DEFAULT_AGENT_STALL_SECS,
      );
      const wallTimeSecs = worker.wallTimeSecs ?? harnessWall.value;
      const stallSecs = worker.stallSecs ?? harnessStall.value;
      const pools = Object.entries(settings.workers.pools)
        .filter(([, names]) => names.includes(worker.name))
        .map(([pool]) => pool);
      const writtenCount = writtenWorker(written, worker.name)?.count;
      const countSource: WorkerCountSource = workersWritten
        ? writtenCount === undefined
          ? "default"
          : "worker"
        : settings.concurrencySet &&
            settings.concurrency !== DEFAULT_DEV_SETTINGS.concurrency
          ? "concurrency"
          : "default";
      rows.push({
        repository: repository.name,
        worker: worker.name,
        use: worker.use,
        pools,
        count: worker.count,
        countSource,
        defaultCount: 1,
        wallTimeSecs,
        wallTimeSource:
          worker.wallTimeSecs !== undefined
            ? "worker"
            : harnessWall.isDefault
              ? "default"
              : "harness",
        defaultWallTimeSecs: harnessWall.isDefault
          ? harnessWall.value
          : declaredDefault(context.registry, harness, "wallTimeSecs") ?? DEFAULT_AGENT_WALL_TIME_SECS,
        stallSecs,
        stallTimeSource:
          worker.stallSecs !== undefined
            ? "worker"
            : harnessStall.isDefault
              ? "default"
              : "harness",
        defaultStallSecs: harnessStall.isDefault
          ? harnessStall.value
          : declaredDefault(context.registry, harness, "stallSecs") ?? DEFAULT_AGENT_STALL_SECS,
      });
    }
  }
  return rows;
}

export function workerTimeSourceText(source: WorkerTimeSource, harness: string): string {
  if (source === "worker") return "set on the worker";
  if (source === "harness") return `set in the ${harness} settings`;
  return "the default";
}

export function workerCountSourceText(source: WorkerCountSource): string {
  if (source === "worker") return "set on the worker";
  if (source === "concurrency") return "set by the repository's concurrency";
  return "the default";
}

/** `in pool default` or `in pools default and image`; empty when no pool lists it. */
function poolText(pools: readonly string[]): string {
  if (pools.length === 0) return "";
  if (pools.length === 1) return ` in pool ${pools[0] ?? ""}`;
  return ` in pools ${pools.join(", ")}`;
}

/** The read-only settings rows `operad settings` shows for these workers. */
export function workerTimeSettings(rows: readonly WorkerTimeLimit[]): readonly SettingInfo[] {
  const found: SettingInfo[] = [];
  for (const row of rows) {
    const harness = row.use.includes("/") ? row.use.slice(0, row.use.indexOf("/")) : row.use;
    const where = poolText(row.pools);
    found.push(
      {
        name: `dev.workerTimes.${row.worker}.count`,
        scope: row.repository,
        value: row.count,
        default: row.defaultCount,
        title: `Worker count: ${row.worker}`,
        description: `The count in effect for worker ${row.worker} (${row.use})${where}: ${workerCountSourceText(row.countSource)}.`,
        type: "number",
        editable: false,
        confirm: false,
      },
      {
        name: `dev.workerTimes.${row.worker}.wallTimeSecs`,
        scope: row.repository,
        value: row.wallTimeSecs,
        default: row.defaultWallTimeSecs,
        title: `Worker wall time: ${row.worker}`,
        description: `The wall time in effect for worker ${row.worker} (${row.use})${where}: ${workerTimeSourceText(row.wallTimeSource, harness)}.`,
        type: "number",
        editable: false,
        confirm: false,
      },
      {
        name: `dev.workerTimes.${row.worker}.stallSecs`,
        scope: row.repository,
        value: row.stallSecs,
        default: row.defaultStallSecs,
        title: `Worker stall time: ${row.worker}`,
        description: `The stall time in effect for worker ${row.worker} (${row.use})${where}: ${workerTimeSourceText(row.stallTimeSource, harness)}.`,
        type: "number",
        editable: false,
        confirm: false,
      },
      {
        name: `dev.workerTimes.${row.worker}.pools`,
        scope: row.repository,
        value: [...row.pools],
        title: `Worker pools: ${row.worker}`,
        description: `The pools that list worker ${row.worker}: ${row.pools.length === 0 ? "none" : row.pools.join(", ")}.`,
        type: "array",
        editable: false,
        confirm: false,
      },
    );
  }
  return found;
}
