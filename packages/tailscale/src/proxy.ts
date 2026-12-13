/**
 * The loopback HTTP proxy Tailscale serve forwards tailnet requests to.
 *
 * Tailscale terminates the tailnet connection and sets `Tailscale-User-Login`
 * for a user device, after stripping any value the caller sent. The proxy
 * checks that identity, streams the request to this home's serve, and streams
 * the answer back. `X-Forwarded-For` is kept, so serve never mistakes a tailnet
 * caller for this machine.
 *
 * The request to serve uses `node:http`, not `fetch`: fetch honors `HTTP_PROXY`
 * even for a loopback address, which would send serve's bearer token to that
 * proxy.
 */

import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { messageOf } from "@operad-io/engine";
import type { TailscaleWhois } from "./binding.ts";

/** Where serve listens on this machine. */
export interface ServeTarget {
  readonly host: string;
  readonly port: number;
}

/** What checking one request needs to know about its caller. */
export interface CallerCheck {
  /** The login Tailscale set, or undefined for a tagged device or a direct call. */
  readonly login?: string | undefined;
  /** The first `X-Forwarded-For` address, which Tailscale sets. */
  readonly address?: string | undefined;
  /** The whois answer for `address`, when the check asks for it. */
  readonly who?: TailscaleWhois | undefined;
}

/** Decides whether one caller may reach serve. */
export type Authorize = (check: CallerCheck) => Promise<boolean>;

/** A running proxy. */
export interface TailscaleProxy {
  readonly url: string;
  readonly port: number;
  stop(): Promise<void>;
}

export interface TailscaleProxyOptions {
  readonly target: ServeTarget;
  readonly authorize: (request: Request) => Promise<boolean>;
  readonly onLog?: ((message: string) => void) | undefined;
}

/** Tailscale's RFC 2047 Q-encoded header value, as the login it carries. */
export function tailscaleLogin(value: string | null): string | undefined {
  if (value === null || value.length === 0) return undefined;
  let decoded = value;
  const encoded = /^=\?utf-8\?q\?(.*)\?=$/i.exec(value);
  if (encoded?.[1] !== undefined) {
    const bytes = encoded[1]
      .replace(/_/g, " ")
      .replace(/=([0-9a-f]{2})/gi, (_whole, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    decoded = Buffer.from(bytes, "binary").toString("utf8");
  }
  const trimmed = decoded.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** The first address in an `X-Forwarded-For` header. */
export function forwardedAddress(value: string | null): string | undefined {
  const first = value?.split(",")[0]?.trim();
  return first === undefined || first.length === 0 ? undefined : first;
}

/** Whether `login` is the owner or one of the listed logins, ignoring case. */
export function loginAllowed(
  login: string | undefined,
  owner: string | undefined,
  allowUsers: readonly string[],
): boolean {
  if (login === undefined) return false;
  const wanted = login.toLowerCase();
  if (owner !== undefined && owner.toLowerCase() === wanted) return true;
  return allowUsers.some((user) => user.toLowerCase() === wanted);
}

/** Whether whois names a listed tag or user id. */
export function whoisAllowed(
  who: TailscaleWhois | undefined,
  allowUsers: readonly string[],
  ownerUserId?: number | undefined,
): boolean {
  if (who === undefined) return false;
  if (who.tags !== undefined && who.tags.length > 0) {
    return who.tags.some((tag) => allowUsers.includes(tag));
  }
  if (ownerUserId !== undefined && who.userId === ownerUserId) return true;
  if (who.userId !== undefined && allowUsers.includes(String(who.userId))) return true;
  return loginAllowed(who.loginName, undefined, allowUsers);
}

/** Hop-by-hop headers that must not be forwarded. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function requestHeaders(request: Request): Headers {
  const headers = new Headers(request.headers);
  headers.delete("host");
  for (const name of HOP_BY_HOP) headers.delete(name);
  // Tailscale sets this; a direct local request gets an explicit value so
  // serve still sees that the call did not come straight to its listener.
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "tailscale");
  return headers;
}

function nodeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

/** One request to serve, with both bodies streamed. */
async function forwardRequest(request: Request, target: ServeTarget): Promise<Response> {
  const url = new URL(request.url);
  return await new Promise<Response>((resolve, reject) => {
    const upstream = httpRequest(
      {
        hostname: target.host,
        port: target.port,
        path: `${url.pathname}${url.search}`,
        method: request.method,
        headers: nodeHeaders(requestHeaders(request)),
      },
      (response) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) for (const item of value) headers.append(name, item);
          else headers.set(name, value);
        }
        const body = Readable.toWeb(response) as ReadableStream<Uint8Array>;
        resolve(
          new Response(body, {
            status: response.statusCode ?? 502,
            ...(response.statusMessage === undefined ? {} : { statusText: response.statusMessage }),
            headers,
          }),
        );
      },
    );
    upstream.on("error", reject);
    request.signal.addEventListener("abort", () => upstream.destroy(new Error("the caller went away")), {
      once: true,
    });
    const body = request.body;
    if (body === null) {
      upstream.end();
      return;
    }
    void (async () => {
      try {
        for await (const chunk of body) {
          if (!upstream.write(chunk)) await once(upstream, "drain");
        }
        upstream.end();
      } catch (error) {
        upstream.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

/** Starts the proxy on a random loopback port. */
export async function startTailscaleProxy(options: TailscaleProxyOptions): Promise<TailscaleProxy> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // serve's event streams send a keep-alive every 15 seconds; Bun's 10-second
    // default would end them first.
    idleTimeout: 0,
    async fetch(request) {
      if (!(await options.authorize(request))) {
        return new Response("forbidden\n", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      try {
        return await forwardRequest(request, options.target);
      } catch (error) {
        const url = new URL(request.url);
        options.onLog?.(`tailscale: could not forward ${url.pathname} to serve: ${messageOf(error)}`);
        return new Response("bad gateway\n", {
          status: 502,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
    },
  });
  const port = server.port;
  if (port === undefined || port === 0) {
    await server.stop(true);
    throw new Error("the tailscale proxy did not get a loopback port");
  }
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    async stop() {
      await server.stop(true);
    },
  };
}
