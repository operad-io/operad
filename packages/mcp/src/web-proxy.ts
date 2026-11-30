/**
 * The proxy of the environment for a web read (ADR 0025 D14): which one an
 * address goes through, and one request through it.
 *
 * Requests are made with `node:http`, which leaves the proxy variables alone,
 * so the route is the one decided here. Bun's `fetch` applies `NO_PROXY` even
 * to a proxy it is given, and could then connect to a host nothing resolved.
 */

import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { WebError } from "./web-error.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

const HTTP_PROXY = ["http_proxy", "HTTP_PROXY"];
const HTTPS_PROXY = ["https_proxy", "HTTPS_PROXY"];
const ALL_PROXY = ["all_proxy", "ALL_PROXY"];
const NO_PROXY = ["no_proxy", "NO_PROXY"];

/** Every variable a web read takes from the environment; whoever starts the tools passes these on. */
export const PROXY_VARIABLES: readonly string[] = [...HTTP_PROXY, ...HTTPS_PROXY, ...ALL_PROXY, ...NO_PROXY];

/** A response, and what ends the connections it came over. */
export interface Answer {
  readonly response: IncomingMessage;
  readonly close: () => void;
}

/** A URL's host as an address or a name is written elsewhere. */
export function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

/** The first of these variables that holds something. */
function variable(env: Environment, names: readonly string[]): { readonly name: string; readonly value: string } | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value !== undefined && value !== "") return { name, value };
  }
  return undefined;
}

function portOf(url: URL): string {
  return url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
}

/** Whether `NO_PROXY` lists this address's host. */
function bypassed(url: URL, env: Environment): boolean {
  const list = variable(env, NO_PROXY)?.value ?? "";
  const plain = (name: string): string => name.toLowerCase().replace(/\.+$/, "");
  const host = plain(bareHost(url));
  return list.split(/[\s,]+/).some((entry) => {
    if (entry === "*") return true;
    // `[v6]:port` or `host:port`; an IPv6 address without brackets has no port.
    const parts = /^\[(.*)\](?::(\d+))?$/.exec(entry) ?? /^([^:]*):(\d+)$/.exec(entry);
    const name = plain(parts?.[1] ?? entry).replace(/^\*?\./, "");
    const port = parts?.[2];
    if (name === "" || (port !== undefined && port !== portOf(url))) return false;
    return host === name || (isIP(host) === 0 && host.endsWith(`.${name}`));
  });
}

/** The proxy this address is read through, or undefined to connect directly. */
export function proxyFor(url: URL, env: Environment): URL | undefined {
  const own = url.protocol === "https:" ? HTTPS_PROXY : HTTP_PROXY;
  const set = variable(env, [...own, ...ALL_PROXY]);
  if (set === undefined || bypassed(url, env)) return undefined;
  // The value may hold a password, so no message repeats it.
  let proxy: URL;
  try {
    proxy = new URL(set.value.includes("://") ? set.value : `http://${set.value}`);
  } catch {
    throw new WebError(`the proxy in ${set.name} is not an address`);
  }
  if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
    throw new WebError(
      `the proxy in ${set.name} is ${proxy.protocol.slice(0, -1)}; a web page is read only through an http or https proxy`,
    );
  }
  return proxy;
}

function credentials(proxy: URL): OutgoingHttpHeaders {
  if (proxy.username === "" && proxy.password === "") return {};
  const decoded = (part: string): string => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const pair = `${decoded(proxy.username)}:${decoded(proxy.password)}`;
  return { "proxy-authorization": `Basic ${Buffer.from(pair).toString("base64")}` };
}

/** A request to the proxy itself, over TLS when the proxy's address says so. */
function toProxy(proxy: URL, options: RequestOptions, ca: string | undefined): ReturnType<typeof httpRequest> {
  const host = bareHost(proxy);
  const common = { ...options, host, port: Number(portOf(proxy)), agent: false };
  if (proxy.protocol === "http:") return httpRequest(common);
  // Without a server name of its own, the target's `host` header would name it.
  return httpsRequest({ ...common, servername: isIP(host) === 0 ? host : "", ...(ca === undefined ? {} : { ca }) });
}

function unreachable(proxy: URL, error: Error): WebError {
  return new WebError(`the proxy ${proxy.host} could not be used: ${error.message}`);
}

function refusal(proxy: URL, status: number): WebError {
  const why = status === 407 ? "; it asks for a user name and password" : "";
  return new WebError(`the proxy ${proxy.host} answered ${status}${why}`);
}

/** A `CONNECT` tunnel through the proxy to the host of an address. */
function tunnel(url: URL, proxy: URL, signal: AbortSignal, ca: string | undefined): Promise<Duplex> {
  const authority = `${url.hostname}:${portOf(url)}`;
  return new Promise((resolve, reject) => {
    const outgoing = toProxy(
      proxy,
      {
        method: "CONNECT",
        path: authority,
        signal,
        headers: { host: authority, "user-agent": "operad", ...credentials(proxy) },
      },
      ca,
    );
    outgoing.on("connect", (response, socket) => {
      socket.on("error", reject);
      const status = response.statusCode ?? 0;
      if (status === 200) return resolve(socket);
      socket.destroy();
      reject(refusal(proxy, status));
    });
    outgoing.on("response", (response) => {
      response.destroy();
      reject(refusal(proxy, response.statusCode ?? 0));
    });
    outgoing.on("error", (error) => reject(unreachable(proxy, error)));
    outgoing.end();
  });
}

/** TLS with the address's host over a tunnel; the certificate must be that host's. */
function secure(url: URL, socket: Duplex, signal: AbortSignal, ca: string | undefined): Promise<TLSSocket> {
  const host = bareHost(url);
  return new Promise((resolve, reject) => {
    const secured: TLSSocket = tlsConnect(
      { socket, host, ...(isIP(host) === 0 ? { servername: host } : {}), ...(ca === undefined ? {} : { ca }) },
      () => resolve(secured),
    );
    const stop = (): void => {
      secured.destroy();
      socket.destroy();
      reject(new WebError(`reading ${url.href} was stopped`));
    };
    signal.addEventListener("abort", stop, { once: true });
    secured.on("error", (error) => {
      socket.destroy();
      reject(error);
    });
  });
}

function answered(outgoing: ReturnType<typeof httpRequest>, close: () => void): Promise<Answer> {
  return new Promise((resolve, reject) => {
    outgoing.on("response", (response) => resolve({ response, close }));
    outgoing.on("error", (error) => {
      close();
      reject(error);
    });
    outgoing.end();
  });
}

/**
 * One GET through a proxy. An `http` address is asked of the proxy whole; an
 * `https` one goes through a tunnel, so the proxy sees only host and port.
 * `ca` is the certificate authority a test's own servers are signed by.
 */
export async function sendThroughProxy(
  url: URL,
  proxy: URL,
  headers: OutgoingHttpHeaders,
  signal: AbortSignal,
  ca?: string,
): Promise<Answer> {
  if (url.protocol === "http:") {
    const outgoing = toProxy(
      proxy,
      { method: "GET", path: url.href, signal, headers: { ...headers, host: url.host, ...credentials(proxy) } },
      ca,
    );
    try {
      const answer = await answered(outgoing, () => outgoing.destroy());
      if (answer.response.statusCode === 407) {
        answer.close();
        throw refusal(proxy, 407);
      }
      return answer;
    } catch (error) {
      if (error instanceof WebError || !(error instanceof Error)) throw error;
      throw unreachable(proxy, error);
    }
  }
  const socket = await tunnel(url, proxy, signal, ca);
  const secured = await secure(url, socket, signal, ca);
  const close = (): void => {
    secured.destroy();
    socket.destroy();
  };
  const outgoing = httpRequest({
    method: "GET",
    host: bareHost(url),
    port: Number(portOf(url)),
    path: `${url.pathname}${url.search}`,
    // Bun leaves a tunnel over a TLS proxy open after `connection: close`; `close` ends it.
    headers: { ...headers, host: url.host, connection: "keep-alive" },
    signal,
    createConnection: () => secured,
  });
  return answered(outgoing, close);
}
