/**
 * Process trees that work in a folder, listed in the home, so whoever is about
 * to remove the folder can stop them first. The one that keeps a process holds
 * its folder; the one that removes a folder releases it. Neither needs to know
 * the other, and a release never waits for the processes it stops.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { writeJsonAtomicSync } from "./atomic-write.ts";
import { endJobByName, TREE_END_WAIT_MS, type EndJobOptions } from "./job-object.ts";
import { systemClock, type Clock } from "./process-group.ts";
import { markedRows, mergeRows, processTree, signalRows } from "./process-tree.ts";
import { readProcessTable, type ProcessTable } from "./step-reap.ts";

/** The directory in a home that lists the held folders. */
export const FOLDER_HOLDS_DIRECTORY = "folder-holds";

interface HoldRecord {
  /** The root of the tree that works in the folder. */
  readonly pid: number;
  /** The process that started it; the root is its child while both live. */
  readonly owner: number;
  readonly folder: string;
  readonly released: boolean;
  /** The terminal marker of what the tree started; it outlives the root. */
  readonly marker?: string | undefined;
  /** On Windows, the name of the tree's job; a release ends the tree by it. */
  readonly job?: string | undefined;
}

export interface FolderHold {
  /** Whether someone released the folder, and so stopped the tree. */
  released(): boolean;
  /** Takes the hold off the list; call it when the tree ended. */
  drop(): void;
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function readRecord(file: string): HoldRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<HoldRecord>;
    const { pid, owner, folder, released, marker, job } = value;
    if (typeof pid !== "number" || typeof owner !== "number") return undefined;
    if (typeof folder !== "string" || typeof released !== "boolean") return undefined;
    if (marker !== undefined && typeof marker !== "string") return undefined;
    if (job !== undefined && typeof job !== "string") return undefined;
    return {
      pid,
      owner,
      folder,
      released,
      ...(marker === undefined ? {} : { marker }),
      ...(job === undefined ? {} : { job }),
    };
  } catch {
    return undefined;
  }
}

/** Records that the tree under `pid`, a child of this process, works in `folder`. */
export function holdFolder(options: {
  readonly home: string;
  readonly folder: string;
  readonly pid: number;
  /** A `Pty`'s marker, so a release also finds what is left after the root ended. */
  readonly marker?: string | undefined;
  /** On Windows, the name of the tree's job, so a release ends it by name. */
  readonly job?: string | undefined;
}): FolderHold {
  const directory = join(options.home, FOLDER_HOLDS_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${options.pid}-${randomUUID()}.json`);
  const record: HoldRecord = {
    pid: options.pid,
    owner: process.pid,
    folder: canonical(options.folder),
    released: false,
    ...(options.marker === undefined ? {} : { marker: options.marker }),
    ...(options.job === undefined || options.job === "" ? {} : { job: options.job }),
  };
  writeJsonAtomicSync(file, record);
  let released = false;
  const look = (): boolean => (released ||= readRecord(file)?.released === true);
  return {
    released: look,
    drop: () => {
      // The answer stays readable after the file is gone.
      look();
      rmSync(file, { force: true });
    },
  };
}

/**
 * Stops, by force and without waiting, every held tree whose folder is `folder`
 * or inside it. Call it just before removing the folder. It never throws, so a
 * removal cannot fail because of it, and answers how many holds it stopped.
 */
export interface ReleaseFolderOptions extends EndJobOptions {
  readonly table?: ProcessTable | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly clock?: Clock | undefined;
  /** The kernel32 calls a job-named hold uses; a test supplies a fake. */
  readonly jobKernel?: EndJobOptions["kernel"];
}

export async function releaseFolder(
  home: string,
  folder: string,
  options: ReleaseFolderOptions = {},
): Promise<number> {
  try {
    const directory = join(home, FOLDER_HOLDS_DIRECTORY);
    if (!existsSync(directory)) return 0;
    const target = canonical(folder);
    const held: { readonly file: string; readonly record: HoldRecord }[] = [];
    for (const name of readdirSync(directory)) {
      if (!name.endsWith(".json")) continue;
      const file = join(directory, name);
      const record = readRecord(file);
      if (record === undefined) continue;
      if (record.folder !== target && !record.folder.startsWith(`${target}${sep}`)) continue;
      held.push({ file, record });
    }
    if (held.length === 0) return 0;
    const platform = options.platform ?? process.platform;
    const clock = options.clock ?? systemClock;
    const waitMs = options.waitMs ?? TREE_END_WAIT_MS;
    const jobs = held.filter(({ record }) => record.job !== undefined);
    const rows =
      jobs.length === held.length ? [] : await (options.table ?? readProcessTable)();
    let stopped = 0;
    for (const { file, record } of held) {
      if (record.job !== undefined) {
        // Written first: the holder may see its tree end and drop the hold
        // before the job's end returns, and a later write would recreate it.
        writeJsonAtomicSync(file, { ...record, released: true });
        const opened = endJobByName(record.job, {
          kernel: options.jobKernel,
          ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
          ...(options.pause === undefined ? {} : { pause: options.pause }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        if (!opened) {
          // A name that does not open means the tree is gone; the hold itself
          // may already have been dropped by its owner.
          rmSync(file, { force: true });
        }
        stopped += 1;
        continue;
      }
      if (platform === "win32") {
        // A Windows tree with no job cannot be found by pid or command line.
        // Mark it released and wait, bounded, for its owner to end it and drop
        // the hold (ADR 0041 D12).
        writeJsonAtomicSync(file, { ...record, released: true });
        const deadline = (options.now ?? Date.now)() + waitMs;
        while (existsSync(file) && (options.now ?? Date.now)() < deadline) {
          await clock.sleep(2);
        }
        // The owner drops it when its tree ended; a release never removes a
        // hold it could not end itself.
        stopped += 1;
        continue;
      }
      // A hold left by a process that was killed names a pid that may be
      // another's by now: only a child of the holder is taken for the root. The
      // marker names only what that root started.
      const rooted = rows.some((row) => row.pid === record.pid && row.ppid === record.owner);
      const found = mergeRows(
        rooted ? processTree(rows, record.pid) : [],
        record.marker === undefined ? [] : await markedRows(rows, record.marker),
      );
      if (found.length === 0) {
        rmSync(file, { force: true });
        continue;
      }
      // Written first, so the holder that sees its process end knows why.
      writeJsonAtomicSync(file, { ...record, released: true });
      signalRows(found, "SIGKILL");
      stopped += 1;
    }
    return stopped;
  } catch {
    return 0;
  }
}
