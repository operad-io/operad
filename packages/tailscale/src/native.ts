/**
 * The real binding: one libtailscale node, its LocalAPI over the loopback
 * address the library returns, and an accept loop in a Worker.
 */

import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type {
  TailscaleAcceptLoop,
  TailscaleBinding,
  TailscaleConnection,
  TailscaleNodeHandle,
  TailscaleNodeOptions,
  TailscaleStatus,
  TailscaleWhois,
} from "./binding.ts";
import { findLibraryPath, openNativeFfi, type NativeFfi } from "./ffi.ts";
import { parseTailscaleStatus, parseTailscaleWhois } from "./status.ts";

type WorkerMessage =
  | { readonly kind: "listening"; readonly listener: number }
  | { readonly kind: "connection"; readonly fd: number; readonly remoteAddress: string }
  | { readonly kind: "error"; readonly message: string };

/** How long a Worker may take to leave after its listener is closed. */
const WORKER_STOP_MS = 2_000;

/** The LocalAPI request timeout. */
const LOCAL_API_MS = 10_000;

/** One accept Worker and the connections it hands over. */
class WorkerAcceptLoop implements TailscaleAcceptLoop {
  private readonly worker: Worker;
  private readonly closeFd: (fd: number) => void;
  private listener: number | undefined;
  private readonly connections: TailscaleConnection[] = [];
  private readonly waiters: {
    readonly resolve: (connection: TailscaleConnection) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  private readonly readyPromise: Promise<void>;
  private resolveReady: (() => void) | undefined;
  private rejectReady: ((error: Error) => void) | undefined;
  private readonly exitedPromise: Promise<void>;
  private resolveExited: (() => void) | undefined;
  private failure: Error | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  constructor(sd: number, port: number, libraryPath: string, closeFd: (fd: number) => void) {
    this.closeFd = closeFd;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.exitedPromise = new Promise<void>((resolve) => {
      this.resolveExited = resolve;
    });
    this.worker = new Worker(new URL("./accept-worker.ts", import.meta.url).href);
    this.worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      this.receive(event.data);
    };
    this.worker.onerror = (event) => {
      this.fail(new Error(event.message.length > 0 ? event.message : "the tailscale accept worker failed"));
    };
    this.worker.postMessage({ kind: "start", sd, port, libraryPath });
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  next(): Promise<TailscaleConnection> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const connection = this.connections.shift();
    if (connection !== undefined) return Promise.resolve(connection);
    if (this.stopped) return Promise.reject(new Error("the tailscale listener is closed"));
    return new Promise<TailscaleConnection>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  stop(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping;
    this.stopped = true;
    if (this.listener !== undefined) {
      try {
        this.closeFd(this.listener);
      } catch {
        // Already closed by the Worker.
      }
    }
    this.failWaiters(new Error("the tailscale listener is closed"));
    this.closeQueued();
    this.stopping = (async () => {
      await Promise.race([
        this.exitedPromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, WORKER_STOP_MS).unref?.();
        }),
      ]);
      await this.worker.terminate();
    })();
    return this.stopping;
  }

  private receive(message: WorkerMessage): void {
    if (message.kind === "listening") {
      this.listener = message.listener;
      this.resolveReady?.();
      this.resolveReady = undefined;
      this.rejectReady = undefined;
      return;
    }
    if (message.kind === "connection") {
      if (this.stopped) {
        this.closeFd(message.fd);
        return;
      }
      const connection = { fd: message.fd, remoteAddress: message.remoteAddress };
      const waiter = this.waiters.shift();
      if (waiter !== undefined) waiter.resolve(connection);
      else this.connections.push(connection);
      return;
    }
    this.fail(new Error(message.message));
  }

  private fail(error: Error): void {
    if (this.failure === undefined) this.failure = error;
    this.rejectReady?.(error);
    this.resolveReady = undefined;
    this.rejectReady = undefined;
    this.failWaiters(error);
    this.stopped = true;
    this.closeQueued();
    this.resolveExited?.();
    this.resolveExited = undefined;
  }

  private failWaiters(error: Error): void {
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  private closeQueued(): void {
    for (const connection of this.connections.splice(0)) this.closeFd(connection.fd);
  }
}

/** One node made by the library. */
class NativeNode implements TailscaleNodeHandle {
  private readonly ffi: NativeFfi;
  private readonly sd: number;
  private readonly logFd: number;
  private readonly libraryPath: string;
  private readonly closeFd: (fd: number) => void;
  private readonly loopback: {
    readonly address: string;
    readonly proxyCredential: string;
    readonly localApiCredential: string;
  };
  private readonly listeners = new Set<WorkerAcceptLoop>();
  private closed = false;

  private constructor(
    ffi: NativeFfi,
    sd: number,
    logFd: number,
    libraryPath: string,
    closeFd: (fd: number) => void,
    loopback: {
      readonly address: string;
      readonly proxyCredential: string;
      readonly localApiCredential: string;
    },
  ) {
    this.ffi = ffi;
    this.sd = sd;
    this.logFd = logFd;
    this.libraryPath = libraryPath;
    this.closeFd = closeFd;
    this.loopback = loopback;
  }

  static open(options: TailscaleNodeOptions, libraryPath: string, closeFd: (fd: number) => void): NativeNode {
    mkdirSync(options.stateDir, { recursive: true });
    mkdirSync(dirname(options.logPath), { recursive: true });
    const logFd = openSync(options.logPath, "a");
    const ffi = openNativeFfi(libraryPath);
    const sd = ffi.newServer();
    try {
      ffi.setDir(sd, options.stateDir);
      ffi.setHostname(sd, options.hostname);
      if (options.authKey !== undefined) ffi.setAuthKey(sd, options.authKey);
      if (options.controlUrl !== undefined) ffi.setControlUrl(sd, options.controlUrl);
      ffi.setLogFd(sd, logFd);
      ffi.start(sd);
      return new NativeNode(ffi, sd, logFd, libraryPath, closeFd, ffi.loopback(sd));
    } catch (error) {
      try {
        ffi.close(sd);
      } catch {
        // The start failure is the one to report.
      }
      closeSync(logFd);
      throw error;
    }
  }

  openListener(port: number): TailscaleAcceptLoop {
    const loop = new WorkerAcceptLoop(this.sd, port, this.libraryPath, this.closeFd);
    this.listeners.add(loop);
    return loop;
  }

  async status(): Promise<TailscaleStatus> {
    const raw = await this.localApi("/localapi/v0/status");
    return parseTailscaleStatus(raw);
  }

  async whois(address: string): Promise<TailscaleWhois | undefined> {
    const raw = await this.localApi(`/localapi/v0/whois?addr=${encodeURIComponent(address)}`, {
      notFound: true,
    });
    return raw === undefined ? undefined : parseTailscaleWhois(raw);
  }

  async loginInteractive(): Promise<void> {
    await this.localApi("/localapi/v0/login-interactive", { method: "POST" });
  }

  async logout(): Promise<void> {
    await this.localApi("/localapi/v0/logout", { method: "POST" });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const listener of [...this.listeners]) {
      await listener.stop();
      this.listeners.delete(listener);
    }
    try {
      this.ffi.close(this.sd);
    } finally {
      closeSync(this.logFd);
    }
  }

  private async localApi(
    path: string,
    options: { readonly method?: string | undefined; readonly notFound?: boolean | undefined } = {},
  ): Promise<unknown> {
    const authorization = Buffer.from(`:${this.loopback.localApiCredential}`).toString("base64");
    const response = await fetch(`http://${this.loopback.address}${path}`, {
      method: options.method ?? "GET",
      headers: {
        "sec-tailscale": "localapi",
        authorization: `Basic ${authorization}`,
      },
      signal: AbortSignal.timeout(LOCAL_API_MS),
    });
    if (response.status === 404 && options.notFound === true) return undefined;
    if (!response.ok) {
      const detail = (await response.text()).trim();
      throw new Error(
        `tailscale LocalAPI ${path} answered ${response.status}${detail.length === 0 ? "" : `: ${detail}`}`,
      );
    }
    const text = await response.text();
    if (text.trim().length === 0) return undefined;
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`tailscale LocalAPI ${path} answered no JSON`, { cause: error });
    }
  }
}

/** The real binding the plugin uses when no test supplies one. */
export function createNativeBinding(): TailscaleBinding {
  return {
    async openNode(options) {
      const path = findLibraryPath();
      if (path === undefined) throw new Error("the tailscale library is not built; run `bash scripts/build-libtailscale.sh`");
      return NativeNode.open(options, path, (fd) => {
        try {
          closeSync(fd);
        } catch {
          // A connection another side closed is already gone.
        }
      });
    },
    closeFd(fd) {
      try {
        closeSync(fd);
      } catch {
        // A connection another side closed is already gone.
      }
    },
  };
}
