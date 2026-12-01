/**
 * Proving that a `serve` or its supervisor is alive, and asking it to stop,
 * without reading a pid, a command line or a parent (ADR 0041 D11).
 *
 * Each of them listens on a named pipe made from the home's real path and its
 * own pid before it takes the lock. Another process of the user finds it by
 * opening that pipe: a pid is one of them exactly when the pipe answers.
 *
 * A stop is a request file in the home, `serve-stop.json`, naming every target
 * that answered. Both the serve and the supervisor watch for it, also looking
 * once when they start, so a request written before either watched is seen.
 * The pipe lives in Windows' namespace; a test passes a fake host on a system
 * without one.
 */

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { writeJsonAtomicSync } from "./atomic-write.ts";
import { watchDirectory } from "./watch.ts";
import { repeatEvery } from "../util.ts";

/** The request file's name in a home. */
export const SERVE_STOP_FILE = "serve-stop.json";

/** How long opening a pipe may take before the target is taken to be gone. */
export const PIPE_PROBE_MS = 500;

/** The token that names one home in a pipe name. */
export function serveHomeToken(home: string): string {
  let real: string;
  try {
    real = realpathSync.native(home);
  } catch {
    real = resolve(home);
  }
  // Windows compares paths without case; the name must not depend on the
  // spelling the caller happened to use.
  return createHash("sha256").update(real.toLowerCase()).digest("hex").slice(0, 16);
}

/** The pipe a serve or supervisor with `pid` listens on in this home. */
export function servePipePath(home: string, pid: number): string {
  return `\\\\.\\pipe\\operad-serve-${serveHomeToken(home)}-${pid}`;
}

/** What the platform listens on and opens. A test supplies its own. */
export interface PipeHost {
  /** Listens on one pipe; rejects when the system refuses the name. */
  listen(name: string, onConnection: () => void): Promise<PipeServer>;
  /** Opens one pipe; true when it answered within `timeoutMs`. */
  answers(name: string, timeoutMs: number): Promise<boolean>;
}

export interface PipeServer {
  close(): void;
}

/** The real named pipes, as Bun and Node expose them. */
export function realPipeHost(platform: NodeJS.Platform = process.platform): PipeHost {
  return {
    listen(name, onConnection) {
      if (platform !== "win32") {
        return Promise.reject(new Error("named pipes are a Windows facility"));
      }
      return new Promise<PipeServer>((resolveListen, reject) => {
        const server: Server = createServer((socket: Socket) => {
          onConnection();
          socket.end();
        });
        server.once("error", reject);
        server.listen(name, () => {
          server.removeListener("error", reject);
          resolveListen({
            close: () => {
              server.close();
            },
          });
        });
      });
    },
    answers(name, timeoutMs) {
      if (platform !== "win32") return Promise.resolve(false);
      return new Promise<boolean>((resolveAnswer) => {
        let settled = false;
        let socket: Socket;
        try {
          socket = connect(name);
        } catch {
          resolveAnswer(false);
          return;
        }
        const finish = (answer: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolveAnswer(answer);
        };
        const timer = setTimeout(() => finish(false), Math.max(1, timeoutMs));
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
        socket.once("timeout", () => finish(false));
        socket.once("close", () => finish(false));
      });
    },
  };
}

export interface ServePresence {
  readonly path: string;
  close(): void;
}

export interface StartServePresenceOptions {
  readonly home: string;
  readonly pid?: number | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly host?: PipeHost | undefined;
  /** Called when another process opens the pipe; a test watches it arrive. */
  readonly onConnection?: (() => void) | undefined;
}

/**
 * Listens before the caller takes the home's lock. A name the system refuses
 * rejects, so a process that cannot listen does not start.
 */
export async function startServePresence(
  options: StartServePresenceOptions,
): Promise<ServePresence> {
  const pid = options.pid ?? process.pid;
  const platform = options.platform ?? process.platform;
  const host = options.host ?? realPipeHost(platform);
  const path = servePipePath(options.home, pid);
  const server = await host.listen(path, options.onConnection ?? (() => undefined));
  return { path, close: () => server.close() };
}

/** True when the pipe of this home's process answers: it is still there. */
export async function servePipeAnswers(options: {
  readonly home: string;
  readonly pid: number;
  readonly platform?: NodeJS.Platform | undefined;
  readonly host?: PipeHost | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const host = options.host ?? realPipeHost(platform);
  return host.answers(
    servePipePath(options.home, options.pid),
    options.timeoutMs ?? PIPE_PROBE_MS,
  );
}

/** The request file a stop writes in this home. */
export function serveStopRequestPath(home: string): string {
  return join(home, SERVE_STOP_FILE);
}

function requestedPids(value: unknown): readonly number[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const pids = (value as { readonly pids?: unknown }).pids;
  if (!Array.isArray(pids)) return undefined;
  if (!pids.every((pid) => typeof pid === "number" && Number.isInteger(pid) && pid > 0)) {
    return undefined;
  }
  return pids;
}

/** The pids a request names, or undefined when there is no readable request. */
export function readServeStopRequest(home: string): readonly number[] | undefined {
  try {
    return requestedPids(JSON.parse(readFileSync(serveStopRequestPath(home), "utf8")));
  } catch {
    return undefined;
  }
}

/** Writes a request whole, so a watcher sees the old file or the new one. */
export function writeServeStopRequest(home: string, pids: readonly number[]): void {
  const named = [...new Set(pids)].sort((a, b) => a - b);
  if (named.length === 0) return;
  writeJsonAtomicSync(serveStopRequestPath(home), { pids: named });
}

/** Removes the request; safe when it is already gone. */
export function clearServeStopRequest(home: string): void {
  rmSync(serveStopRequestPath(home), { force: true });
}

/** True when a request names `pid`. */
export function requestNames(
  pids: readonly number[] | undefined,
  pid: number | undefined,
): boolean {
  return pid !== undefined && pids !== undefined && pids.includes(pid);
}

/** What a serve does with the request it read: stop, or remove a foreign one. */
export type ServeRequestAction = "stop" | "remove";

/** A request stops a serve when it names it or the supervisor that started it. */
export function serveRequestAction(
  pids: readonly number[] | undefined,
  pid: number | undefined,
  supervisor: number | undefined,
): ServeRequestAction {
  return requestNames(pids, pid) || requestNames(pids, supervisor) ? "stop" : "remove";
}

export interface RequestWatchOptions {
  /** Replaces the directory watch in a test. */
  readonly watch?:
    | ((directory: string, onChange: (name: string | null) => void) => () => void)
    | undefined;
  /** Replaces the fallback timer in a test. */
  readonly repeat?: ((ms: number, callback: () => void) => () => void) | undefined;
  /** How often the request is read without a directory event. */
  readonly pollMs?: number | undefined;
}

/** How often a watch that lost its event still re-reads the request. */
export const REQUEST_POLL_MS = 500;

/**
 * Calls `onRequest` for the request present now and for each later one.
 * Returns what stops the watch. A request is read whole, so a half-written
 * file is not one.
 */
export function watchServeStopRequest(
  home: string,
  onRequest: (pids: readonly number[]) => void,
  options: RequestWatchOptions = {},
): () => void {
  let stopped = false;
  let last = "";
  const look = (): void => {
    if (stopped) return;
    const pids = readServeStopRequest(home);
    if (pids === undefined) {
      // A request that was removed and written again with the same pids is a
      // new stop, not the one already seen.
      last = "";
      return;
    }
    const signature = pids.join(",");
    if (signature === last) return;
    last = signature;
    onRequest(pids);
  };
  const watch = options.watch ?? watchDirectory;
  const unwatch = watch(home, (name) => {
    if (name === null || name === SERVE_STOP_FILE) look();
  });
  // The watch is the fast path: an event it misses must not leave a stop
  // unseen, so the file is read once a period too.
  const stopTimer = (options.repeat ?? repeatEvery)(
    options.pollMs ?? REQUEST_POLL_MS,
    look,
  );
  look();
  return () => {
    stopped = true;
    unwatch();
    stopTimer();
  };
}
