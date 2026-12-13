/**
 * The real binding: one libtailscale node and its LocalAPI over the loopback
 * address the library returns.
 */

import { closeSync, mkdirSync, openSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname } from "node:path";
import type {
  TailscaleBinding,
  TailscaleNodeHandle,
  TailscaleNodeOptions,
  TailscaleServeConfig,
  TailscaleStatus,
  TailscaleWhois,
} from "./binding.ts";
import { findLibraryPath, openNativeFfi, type NativeFfi } from "./ffi.ts";
import { parseTailscaleStatus, parseTailscaleWhois } from "./status.ts";

/** The LocalAPI request timeout. */
const LOCAL_API_MS = 10_000;

/** One node made by the library. */
class NativeNode implements TailscaleNodeHandle {
  private readonly ffi: NativeFfi;
  private readonly sd: number;
  private readonly logFd: number;
  private readonly loopback: {
    readonly address: string;
    readonly proxyCredential: string;
    readonly localApiCredential: string;
  };
  private closed = false;

  private constructor(
    ffi: NativeFfi,
    sd: number,
    logFd: number,
    loopback: {
      readonly address: string;
      readonly proxyCredential: string;
      readonly localApiCredential: string;
    },
  ) {
    this.ffi = ffi;
    this.sd = sd;
    this.logFd = logFd;
    this.loopback = loopback;
  }

  static open(options: TailscaleNodeOptions, libraryPath: string): NativeNode {
    mkdirSync(options.stateDir, { recursive: true });
    mkdirSync(dirname(options.logPath), { recursive: true });
    const ffi = openNativeFfi(libraryPath);
    const sd = ffi.newServer();
    let logFd: number | undefined;
    try {
      logFd = openSync(options.logPath, "a");
      ffi.setDir(sd, options.stateDir);
      ffi.setHostname(sd, options.hostname);
      if (options.authKey !== undefined) ffi.setAuthKey(sd, options.authKey);
      if (options.controlUrl !== undefined) ffi.setControlUrl(sd, options.controlUrl);
      ffi.setLogFd(sd, logFd);
      ffi.start(sd);
      return new NativeNode(ffi, sd, logFd, ffi.loopback(sd));
    } catch (error) {
      if (logFd !== undefined) closeSync(logFd);
      try {
        ffi.close(sd);
      } catch {
        // The start failure is the one to report.
      }
      throw error;
    }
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

  async setServeConfig(config: TailscaleServeConfig): Promise<void> {
    await this.localApi("/localapi/v0/serve-config", { method: "POST", body: config });
  }

  async getServeConfig(): Promise<unknown> {
    return await this.localApi("/localapi/v0/serve-config");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ffi.close(this.sd);
    } finally {
      closeSync(this.logFd);
    }
  }

  private async localApi(
    path: string,
    options: {
      readonly method?: string | undefined;
      readonly notFound?: boolean | undefined;
      readonly body?: unknown;
    } = {},
  ): Promise<unknown> {
    const authorization = Buffer.from(`:${this.loopback.localApiCredential}`).toString("base64");
    const headers: Record<string, string> = {
      "sec-tailscale": "localapi",
      authorization: `Basic ${authorization}`,
    };
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (payload !== undefined) headers["content-type"] = "application/json";
    const url = new URL(`http://${this.loopback.address}${path}`);
    const answer = await new Promise<{ readonly status: number; readonly text: string }>((resolve, reject) => {
      // `node:http` ignores HTTP_PROXY; LocalAPI must never go through a proxy.
      const request = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          method: options.method ?? "GET",
          headers,
          signal: AbortSignal.timeout(LOCAL_API_MS),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.once("error", reject);
          response.once("end", () => {
            resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") });
          });
        },
      );
      request.once("error", reject);
      request.end(payload);
    });
    if (answer.status === 404 && options.notFound === true) return undefined;
    if (answer.status < 200 || answer.status >= 300) {
      const detail = answer.text.trim();
      throw new Error(
        `tailscale LocalAPI ${path} answered ${answer.status}${detail.length === 0 ? "" : `: ${detail}`}`,
      );
    }
    if (answer.text.trim().length === 0) return undefined;
    try {
      return JSON.parse(answer.text);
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
      if (path === undefined) {
        throw new Error("the tailscale library is not built; run `bash scripts/build-libtailscale.sh`");
      }
      return NativeNode.open(options, path);
    },
  };
}
