/**
 * A connection to a host through a SOCKS5 proxy (RFC 1928, with the user name
 * and password of RFC 1929), for a web read (ADR 0025 D14).
 */

import { connect, isIP, type Socket } from "node:net";
import { WebError } from "./web-error.ts";

const VERSION = 5;
/** The reply to a user name and password has version 1 of its own (RFC 1929). */
const PASSWORD_VERSION = 1;
const NO_AUTHENTICATION = 0;
const PASSWORD = 2;
const CONNECT = 1;
const IPV4 = 1;
const NAME = 3;
const IPV6 = 4;
/** The most bytes a name, a user name or a password can take. */
const MAX_FIELD = 255;

/** What the codes of a failed request mean. */
const FAILURES: readonly string[] = [
  "",
  "the proxy failed",
  "its rules do not allow it",
  "the network cannot be reached",
  "the host cannot be reached",
  "the connection was refused",
  "the connection took too long",
  "the proxy does not open connections",
  "the proxy does not take this kind of address",
];

export interface SocksTarget {
  /** A name or an IP address, without brackets; the proxy resolves a name. */
  readonly host: string;
  readonly port: number;
}

export interface SocksProxy {
  readonly host: string;
  readonly port: number;
  /** Both empty when the proxy's address gives none. */
  readonly user: string;
  readonly password: string;
  /** The proxy as a message names it, without the password. */
  readonly label: string;
}

/** The 16 bytes of an IPv6 address written in hexadecimal groups, as a URL writes one. */
function ipv6Bytes(address: string): Buffer {
  const groups = (part: string | undefined): number[] =>
    part === undefined || part === "" ? [] : part.split(":").map((group) => Number.parseInt(group, 16));
  const [head, tail] = address.split("::");
  const start = groups(head);
  const end = groups(tail);
  const bytes = Buffer.alloc(16);
  start.forEach((group, index) => bytes.writeUInt16BE(group, index * 2));
  end.forEach((group, index) => bytes.writeUInt16BE(group, 16 - (end.length - index) * 2));
  return bytes;
}

function connectRequest(target: SocksTarget): Buffer {
  const family = isIP(target.host);
  let address: Buffer;
  if (family === 4) address = Buffer.from([IPV4, ...target.host.split(".").map(Number)]);
  else if (family === 6) address = Buffer.concat([Buffer.from([IPV6]), ipv6Bytes(target.host)]);
  else {
    const name = Buffer.from(target.host);
    if (name.length > MAX_FIELD) throw new WebError(`the host name ${target.host} is too long for a SOCKS5 proxy`);
    address = Buffer.concat([Buffer.from([NAME, name.length]), name]);
  }
  const port = Buffer.alloc(2);
  port.writeUInt16BE(target.port);
  return Buffer.concat([Buffer.from([VERSION, CONNECT, 0]), address, port]);
}

/** How long the answer to a request is, or undefined while too little of it is there to tell. */
function replyLength(reply: Buffer): number | undefined {
  const kind = reply[3];
  if (kind === IPV4) return 10;
  if (kind === IPV6) return 22;
  const named = reply[4];
  if (kind === NAME) return named === undefined ? undefined : 7 + named;
  return reply.length < 4 ? undefined : 0;
}

/** A socket that is connected to the target; closing it is the caller's. */
export function socksConnect(proxy: SocksProxy, target: SocksTarget, signal: AbortSignal): Promise<Socket> {
  const user = Buffer.from(proxy.user);
  const password = Buffer.from(proxy.password);
  const withPassword = user.length > 0 || password.length > 0;
  return new Promise((resolve, reject) => {
    if (user.length > MAX_FIELD || password.length > MAX_FIELD) {
      throw new WebError(`the user name or password of the proxy ${proxy.label} is too long`);
    }
    const request = connectRequest(target);
    signal.throwIfAborted();
    const socket = connect({ host: proxy.host, port: proxy.port });
    let received = Buffer.alloc(0);
    let step: "method" | "password" | "reply" = "method";

    const stop = (): void => fail(new WebError("the read was stopped"));
    const fail = (error: Error): void => {
      signal.removeEventListener("abort", stop);
      socket.destroy();
      reject(error);
    };
    const refuse = (why: string): void => fail(new WebError(`the proxy ${proxy.label} ${why}`));
    const closed = (): void => refuse("closed the connection before it was open");

    const ask = (): void => {
      step = "reply";
      socket.write(request);
    };

    /** Takes one answer of the proxy off what has arrived; false until the whole of it has. */
    const take = (): boolean => {
      const version = received[0];
      const status = received[1];
      if (version === undefined || status === undefined) return false;
      // The answer to a password has a version of its own.
      if (version !== (step === "password" ? PASSWORD_VERSION : VERSION)) {
        refuse("did not answer as a SOCKS5 proxy");
        return false;
      }
      if (step === "method") {
        received = received.subarray(2);
        if (status === NO_AUTHENTICATION) ask();
        else if (status === PASSWORD && withPassword) {
          step = "password";
          socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]));
        } else {
          refuse(withPassword ? "takes no way of signing in that operad has" : "asks for a user name and password");
          return false;
        }
        return true;
      }
      if (step === "password") {
        received = received.subarray(2);
        if (status !== 0) {
          refuse("refused the user name and password");
          return false;
        }
        ask();
        return true;
      }
      if (status !== 0) {
        const why = FAILURES[status] ?? `it answered ${status}`;
        refuse(`could not connect to ${target.host}:${target.port}: ${why}`);
        return false;
      }
      const length = replyLength(received);
      if (length === undefined || received.length < length) return false;
      // A web server says nothing before it is asked, so nothing may follow.
      if (length === 0 || received.length > length) {
        refuse("did not answer as a SOCKS5 proxy");
        return false;
      }
      signal.removeEventListener("abort", stop);
      socket.off("data", read);
      socket.off("close", closed);
      // Left flowing: Bun's HTTP client reads nothing from a socket that was paused.
      resolve(socket);
      return false;
    };

    const read = (data: Buffer): void => {
      received = Buffer.concat([received, data]);
      while (take());
    };

    signal.addEventListener("abort", stop, { once: true });
    // Stays on the socket: a later error is also seen by whoever uses it.
    socket.on("error", (error) => fail(new WebError(`the proxy ${proxy.label} could not be used: ${error.message}`)));
    socket.on("close", closed);
    socket.on("data", read);
    socket.on("connect", () => {
      socket.write(Buffer.from(withPassword ? [VERSION, 2, NO_AUTHENTICATION, PASSWORD] : [VERSION, 1, NO_AUTHENTICATION]));
    });
  });
}
