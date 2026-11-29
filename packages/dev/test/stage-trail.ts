/**
 * What a test that hangs was doing: the stages it reached, the files its
 * commands wrote and, on Linux, how long work waited for the disk. A test that
 * times out loses its scratch directories, so it prints these before they go.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const IO_PRESSURE = "/proc/pressure/io";
const TAIL_LINES = 30;

export interface StageTrail {
  /** Says the test now starts this stage. */
  mark(stage: string): void;
  /** Says the test reached its end: `report` then writes nothing. */
  end(): void;
  /**
   * Writes the stages, the last lines of every `*.log` file under `root` and of
   * each of `files`, unless the test reached its end.
   */
  report(root: string, files?: readonly string[]): void;
}

export interface StageTrailOptions {
  readonly now?: () => number;
  readonly write?: (text: string) => void;
  readonly ioPressure?: string;
}

function tail(path: string): string {
  if (!existsSync(path)) return `--- ${path}: not written`;
  let lines: string[];
  try {
    lines = readFileSync(path, "utf8").trimEnd().split("\n");
  } catch (error) {
    // A pressure file with the measure disabled exists and cannot be read.
    return `--- ${path}: not read: ${error instanceof Error ? error.message : String(error)}`;
  }
  return [`--- ${path}`, ...lines.slice(-TAIL_LINES)].join("\n");
}

export function stageTrail(options: StageTrailOptions = {}): StageTrail {
  const now = options.now ?? Date.now;
  const write = options.write ?? ((text: string) => void process.stderr.write(text));
  const pressure = options.ioPressure ?? IO_PRESSURE;
  const began = now();
  const stages: string[] = [];
  let ended = false;
  return {
    mark(stage) {
      stages.push(`+${now() - began}ms ${stage}`);
    },
    end() {
      ended = true;
    },
    report(root, files = []) {
      if (ended) return;
      const logs = [...new Bun.Glob("**/*.log").scanSync({ cwd: root, dot: true })]
        .sort()
        .map((name) => join(root, name));
      const parts = [
        `the test did not reach its end, +${now() - began}ms after it began; stages:`,
        ...stages,
        ...[...logs, ...files].map(tail),
        ...(existsSync(pressure) ? [tail(pressure)] : []),
      ];
      write(`${parts.join("\n")}\n`);
    },
  };
}
