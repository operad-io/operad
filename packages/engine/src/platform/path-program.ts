/** Looks a program up on PATH, past the wrapper scripts the desktop app writes. */

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/**
 * The first two lines of a script the operad desktop app puts on PATH to run
 * operad's own copy of a program (ADR 0023 D9). Such a file is not a program
 * the person installed.
 */
export const DESKTOP_WRAPPER_HEAD = "#!/bin/sh\n# operad-desktop wrapper";

/** True for a file that begins with exactly the two lines of the app's wrapper. */
export function isDesktopWrapper(path: string): boolean {
  // One byte past the two lines tells a longer second line from the mark.
  const head = Buffer.alloc(Buffer.byteLength(DESKTOP_WRAPPER_HEAD) + 1);
  let read: number;
  try {
    // Opening what is not a file, such as a named pipe, may never return.
    if (!statSync(path).isFile()) return false;
    const file = openSync(path, "r");
    try {
      read = readSync(file, head, 0, head.length, 0);
    } finally {
      closeSync(file);
    }
  } catch {
    // A file that cannot be read carries no mark.
    return false;
  }
  const text = head.toString("utf8", 0, read);
  return text === DESKTOP_WRAPPER_HEAD || text === `${DESKTOP_WRAPPER_HEAD}\n`;
}

/** A program found on PATH. */
export interface PathProgram {
  readonly path: string;
  /**
   * True when a wrapper of the app's comes before it, so the bare name would
   * start the wrapper: run this one by `path`.
   */
  readonly pastWrapper: boolean;
}

/**
 * The first program named `command` on `path` that is not a wrapper of the
 * desktop app's; undefined when there is none.
 */
export function findOnPath(command: string, path: string, cwd?: string): PathProgram | undefined {
  const look = (directories: string): string | null =>
    Bun.which(command, { PATH: directories, ...(cwd === undefined ? {} : { cwd }) });
  const first = look(path);
  if (first === null) return undefined;
  if (!isDesktopWrapper(resolve(cwd ?? process.cwd(), first))) return { path: first, pastWrapper: false };
  for (const directory of path.split(delimiter)) {
    if (directory === "") continue;
    const found = look(directory);
    if (found === null) continue;
    const absolute = resolve(cwd ?? process.cwd(), found);
    if (!isDesktopWrapper(absolute)) return { path: absolute, pastWrapper: true };
  }
  return undefined;
}
