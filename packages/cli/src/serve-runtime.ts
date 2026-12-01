/**
 * The Windows parts of `serve` the command line needs: the pipe that proves it
 * is alive, the request file it watches, and the starts that must outlive it.
 * A test supplies its own runtime, so the command line's use of them can be
 * checked without kernel32 or a Windows machine.
 */

import {
  clearServeStopRequest,
  startDetachedProcess,
  startServePresence,
  watchServeStopRequest,
  type DetachedProcessOptions,
  type ServePresence,
} from "@operad-io/engine/platform";

export interface ServeRuntime {
  readonly platform: NodeJS.Platform;
  /** Listens before the lock; undefined off Windows. */
  listen(home: string): Promise<ServePresence | undefined>;
  /** Watches the stop request from now on; undefined off Windows. */
  watch(
    home: string,
    onRequest: (pids: readonly number[]) => void,
  ): (() => void) | undefined;
  clearRequest(home: string): void;
  /** Starts a process that must outlive this one; its stdio entries are the caller's. */
  startDetached(options: DetachedProcessOptions): void;
}

/** The real runtime. Off Windows every part that names a pipe does nothing. */
export function realServeRuntime(platform: NodeJS.Platform = process.platform): ServeRuntime {
  return {
    platform,
    listen: async (home) =>
      platform === "win32" ? startServePresence({ home, platform }) : undefined,
    watch: (home, onRequest) =>
      platform === "win32" ? watchServeStopRequest(home, onRequest) : undefined,
    clearRequest: (home) => clearServeStopRequest(home),
    startDetached: (options) => {
      startDetachedProcess(options);
    },
  };
}
