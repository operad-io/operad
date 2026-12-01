/**
 * `operad tui` starts `operad serve` itself when none answers: it probes the
 * address, refuses to start a second serve for a home that already has one,
 * starts one detached when the home is free, and waits for it to answer. It
 * never opens the store and never loads a plugin.
 */

import { spawn } from "node:child_process";
import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { lastLines } from "@operad-io/engine/platform";
import {
  lockHeld,
  readConfig,
  serveLockPath,
  type NetworkInterfaceList,
} from "@operad-io/engine";
import { defaultFetch, TuiError, type FetchLike } from "./client.ts";
import { urlsFromConfig } from "./discover.ts";

/** How long the first probe waits for an answer. */
export const PROBE_TIMEOUT_MS = 1_500;

/** How long a started serve has to answer. */
export const START_TIMEOUT_MS = 15_000;

/** How often a started serve is probed. */
export const START_POLL_MS = 100;

/** The server could not be reached or started; the message says why. */
export class TuiStartError extends TuiError {
  constructor(message: string) {
    super(message, { kind: "start" });
    this.name = "TuiStartError";
  }
}

/** What a probe of `GET /v1/types` found. */
export type Probe = "operad" | "silent" | "other";

/**
 * Asks the address for `/v1/types` without a token. An operad server answers
 * either the list (`200`) or its own error body (`401`); anything else that
 * answers is not operad, and nothing answering is silent.
 */
export async function probeServer(
  url: string,
  fetchImpl: FetchLike = defaultFetch,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<Probe> {
  let response: Response;
  try {
    response = await fetchImpl(`${url}/v1/types`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return "silent";
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return "other";
  }
  if (typeof body !== "object" || body === null) return "other";
  if (response.status === 200 && "types" in body && Array.isArray(body.types)) {
    return "operad";
  }
  if (
    response.status === 401 &&
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "message" in body.error &&
    typeof body.error.message === "string"
  ) {
    return "operad";
  }
  return "other";
}

/** A serve that was started: it resolves when the process has exited. */
export interface StartedServe {
  readonly exited: Promise<number | null>;
  /** The process id, when the system gave one. */
  readonly pid?: number | undefined;
}

/** Starts `operad serve` for a home, appending its output to `log`. */
export type ServeSpawner = (log: string) => StartedServe;

/** The detached start of a client-started serve; a test checks the flags. */
export function serveSpawnOptions(
  platform: NodeJS.Platform = process.platform,
): { readonly detached: true; readonly windowsHide: boolean } {
  return { detached: true, windowsHide: platform === "win32" };
}

/**
 * The real spawner: the runtime and entry of the current process, detached
 * from it so the serve keeps running after the TUI quits. A test supplies
 * its own `start` to see the options it is given.
 */
export function spawnServe(
  home: string,
  entry: string,
  start: typeof spawn = spawn,
): ServeSpawner {
  return (log) => {
    const fd = openSync(log, "a");
    try {
      const child = start(process.execPath, [entry, "serve"], {
        cwd: home,
        env: { ...process.env, OPERAD_HOME: home },
        ...serveSpawnOptions(),
        stdio: ["ignore", fd, fd],
      });
      const exited = new Promise<number | null>((resolve) => {
        child.once("error", () => resolve(null));
        child.once("exit", (code) => resolve(code));
      });
      child.unref();
      return { exited, pid: child.pid };
    } finally {
      closeSync(fd);
    }
  };
}

/** The options of `ensureServer`. */
export interface EnsureServerOptions {
  readonly home: string;
  readonly fetch?: FetchLike | undefined;
  /** Required to start anything; without it nothing is started. */
  readonly spawn?: ServeSpawner | undefined;
  /** Prints the one line before the full screen opens. */
  readonly write?: ((line: string) => void) | undefined;
  readonly probeTimeoutMs?: number | undefined;
  readonly startTimeoutMs?: number | undefined;
  readonly pollMs?: number | undefined;
  /** Tests inject a wait instead of a timer. */
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
  /** The clock the start deadline is read from; probe time counts. */
  readonly now?: (() => number) | undefined;
  /** Tests inject the home lock check. */
  readonly lockHeld?: ((path: string) => boolean) | undefined;
  /** The machine's network interfaces; default `os.networkInterfaces`. */
  readonly interfaces?: NetworkInterfaceList | undefined;
}

/** True when a serve's log says it could not listen because the port is taken. */
export function portInUse(text: string): boolean {
  return /Failed to start server|EADDRINUSE|address already in use|port \d+ in use/i.test(text);
}

/** The address a serve's log names as the one it could not listen on, if it names one. */
function failedAddress(text: string): string | undefined {
  return /cannot listen on (\S+) port \d+/.exec(text)?.[1];
}

/** How many bytes a log holds now; a log that cannot be read holds none. */
function logSize(log: string): number {
  try {
    return statSync(log).size;
  } catch {
    return 0;
  }
}

/** Reads a log from `offset` on; a log that cannot be read holds nothing. */
function readSince(log: string, offset: number): string {
  try {
    const fd = openSync(log, "r");
    try {
      const size = fstatSync(fd).size;
      if (size <= offset) return "";
      const buffer = Buffer.allocUnsafe(size - offset);
      let read = 0;
      while (read < buffer.length) {
        const count = readSync(fd, buffer, read, buffer.length - read, offset + read);
        if (count === 0) break;
        read += count;
      }
      return buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

/** The end of a log, including at least `lines` newlines when the file has them. */
function readTail(log: string, lines: number): string {
  const fd = openSync(log, "r");
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return "";
    const chunkSize = 8192;
    const chunks: Buffer[] = [];
    let start = size;
    let found = 0;
    while (start > 0 && found <= lines) {
      const from = Math.max(0, start - chunkSize);
      const length = start - from;
      const buffer = Buffer.allocUnsafe(length);
      let read = 0;
      while (read < length) {
        const count = readSync(fd, buffer, read, length - read, from + read);
        if (count === 0) break;
        read += count;
      }
      const part = buffer.subarray(0, read);
      chunks.unshift(part);
      for (let index = part.length - 1; index >= 0; index -= 1) {
        if (part[index] === 0x0a) found += 1;
      }
      start = from;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function tailOf(log: string): string {
  try {
    const lines = lastLines(readTail(log, 10), 10);
    return lines.length === 0 ? "(the log is empty)" : lines.join("\n");
  } catch {
    return "(no log was written)";
  }
}

/**
 * Makes sure a serve answers at an address `config.json` names, starting one
 * when none runs and none holds the home. Returns the URL that answered. Every
 * address this machine has is asked: a running serve does not listen on one
 * that was missing when it started.
 */
export async function ensureServer(options: EnsureServerOptions): Promise<string> {
  const { home } = options;
  const config = await readConfig(home);
  const urls = urlsFromConfig(config.http.listen, config.http.port, options.interfaces);
  // The one an error names.
  const [url] = urls;
  const fetchImpl = options.fetch ?? defaultFetch;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** The first address where operad answers, else one where something else does. */
  const probeAll = async (): Promise<{ readonly found?: string; readonly other?: string }> => {
    let other: string | undefined;
    for (const candidate of urls) {
      const probe = await probeServer(candidate, fetchImpl, options.probeTimeoutMs);
      if (probe === "operad") return { found: candidate };
      if (probe === "other") other ??= candidate;
    }
    return other === undefined ? {} : { other };
  };

  const first = await probeAll();
  if (first.found !== undefined) return first.found;
  if (first.other !== undefined) {
    throw new TuiStartError(
      `something answers at ${first.other} (port ${config.http.port}) but it is not operad; change http.port in config.json or pass --url`,
    );
  }
  if (!config.http.enabled) {
    throw new TuiStartError(
      `http.enabled is false in config.json, so no serve listens at ${url}; set it to true or pass --url`,
    );
  }
  if ((options.lockHeld ?? lockHeld)(serveLockPath(home))) {
    throw new TuiStartError(
      `an operad serve already runs for this home but does not answer on ${url}; check http.enabled, http.listen and http.port in config.json`,
    );
  }
  if (options.spawn === undefined) {
    throw new TuiStartError(`no operad serve answers at ${url}`);
  }

  const log = join(home, "serve.log");
  // Only what the started serve writes counts, not what older ones left.
  const logBefore = logSize(log);
  options.write?.(`starting operad serve (log: ${log})`);
  const started = options.spawn(log);
  let exitCode: number | null | undefined;
  void started.exited.then((code) => {
    exitCode = code;
  });

  const now = options.now ?? Date.now;
  const lockCheck = options.lockHeld ?? lockHeld;
  const timeout = options.startTimeoutMs ?? START_TIMEOUT_MS;
  const step = options.pollMs ?? START_POLL_MS;
  const deadline = now() + timeout;
  // Another `operad tui` may have started the serve first. Our child then
  // lost the lock and exited, and the winner is the one to wait for.
  let adopted = false;
  for (;;) {
    if (exitCode !== undefined && !adopted) {
      if (!lockCheck(serveLockPath(home))) {
        const written = readSince(log, logBefore);
        if (portInUse(written)) {
          const address = failedAddress(written);
          const where = address === undefined ? "" : ` on ${address}`;
          throw new TuiStartError(
            `operad serve could not start: port ${config.http.port}${where} is in use and does not answer on ${url}; another program may hold the port; log ${log}:\n${tailOf(log)}`,
          );
        }
        throw new TuiStartError(
          `operad serve exited at once${exitCode === null ? "" : ` (code ${exitCode})`}; log ${log}:\n${tailOf(log)}`,
        );
      }
      adopted = true;
    }
    const { found } = await probeAll();
    if (found !== undefined) return found;
    if (now() >= deadline) break;
    await wait(step);
  }
  if (adopted) {
    // The serve that holds the home lock is not ours and did not answer.
    throw new TuiStartError(
      `an operad serve already runs for this home but does not answer on ${url} within ${Math.round(timeout / 1000)} seconds; check http.enabled, http.listen and http.port in config.json; log ${log}:\n${tailOf(log)}`,
    );
  }
  throw new TuiStartError(
    `operad serve did not answer on ${url} within ${Math.round(timeout / 1000)} seconds; log ${log}:\n${tailOf(log)}`,
  );
}
