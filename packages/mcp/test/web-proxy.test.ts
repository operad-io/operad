import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttps } from "node:https";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTls } from "node:tls";
import { readWebPage, type WebOptions } from "../src/web.ts";
import { proxyFor, type Environment } from "../src/web-proxy.ts";

// One certificate for the secure target and the secure proxy, made for this run.
const keys = mkdtempSync(join(tmpdir(), "operad-web-proxy-"));
const made = Bun.spawnSync([
  "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
  "-keyout", join(keys, "key.pem"), "-out", join(keys, "cert.pem"),
  "-subj", "/CN=secure.example.com",
  "-addext", "subjectAltName=DNS:secure.example.com,IP:127.0.0.1",
]);
if (made.exitCode !== 0) throw new Error(made.stderr.toString());
const ca = readFileSync(join(keys, "cert.pem"), "utf8");
const key = readFileSync(join(keys, "key.pem"), "utf8");

interface Asked {
  readonly line: string;
  readonly headers: Readonly<Record<string, string>>;
}

function headOf(text: string): Asked {
  const [line = "", ...rest] = text.split("\r\n\r\n", 1)[0]?.split("\r\n") ?? [];
  const headers: Record<string, string> = {};
  for (const entry of rest) {
    const colon = entry.indexOf(":");
    headers[entry.slice(0, colon).toLowerCase()] = entry.slice(colon + 1).trim();
  }
  return { line, headers };
}

const servers: Server[] = [];
const open = new Set<Socket>();
async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.on("connection", (socket: Socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** A server that answers whatever reaches it directly. */
const direct: Asked[] = [];
const directPort = await listen(
  createServer((socket) => {
    socket.once("data", (data) => {
      const asked = headOf(data.toString());
      direct.push(asked);
      const to = /^GET \/to\?(\S+) /.exec(asked.line)?.[1];
      socket.end(
        to === undefined
          ? "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 6\r\nconnection: close\r\n\r\ndirect"
          : `HTTP/1.1 302 Found\r\nlocation: ${to}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`,
      );
    });
  }),
);

const secureSeen: { path: string; host: string; proxyAuthorization: string | undefined }[] = [];
const securePort = await listen(
  createHttps({ cert: ca, key }, (request, response) => {
    const header = request.headers["proxy-authorization"];
    secureSeen.push({
      path: request.url ?? "",
      host: request.headers.host ?? "",
      proxyAuthorization: typeof header === "string" ? header : undefined,
    });
    response.writeHead(200, { "content-type": "text/plain" });
    response.write("over ");
    response.end("tls");
  }),
);

/** What the proxy was asked. */
const proxied: Asked[] = [];
let tunnelStatus = 200;
/** When set, the proxy answers nothing; called with its end of the connection. */
let onSilent: ((socket: Socket) => void) | undefined;
let onClientGone = (): void => {};

/** A proxy: it answers plain requests itself and tunnels every CONNECT to the secure server. */
function proxy(socket: Socket): void {
  socket.on("error", () => {});
  socket.on("close", () => onClientGone());
  socket.once("data", (data) => {
    const asked = headOf(data.toString());
    proxied.push(asked);
    if (onSilent !== undefined) return onSilent(socket);
    const [method, target = ""] = asked.line.split(" ");
    if (method === "CONNECT") {
      if (tunnelStatus !== 200) {
        socket.end(`HTTP/1.1 ${tunnelStatus} No\r\ncontent-length: 0\r\n\r\n`);
        return;
      }
      const upstream = connect(securePort, "127.0.0.1", () => {
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
      return;
    }
    const url = new URL(target);
    const location = url.pathname === "/to" ? url.search.slice(1) : undefined;
    const status = url.pathname === "/auth" ? "407 Proxy Authentication Required" : "200 OK";
    socket.end(
      location === undefined
        ? `HTTP/1.1 ${status}\r\ncontent-type: text/plain\r\ncontent-length: 7\r\nconnection: close\r\n\r\nproxied`
        : `HTTP/1.1 302 Found\r\nlocation: ${location}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`,
    );
  });
}

const proxyPort = await listen(createServer(proxy));
const secureProxyPort = await listen(createTls({ cert: ca, key }, proxy));
const PROXY = `http://127.0.0.1:${proxyPort}`;

afterAll(() => {
  for (const socket of open) socket.destroy();
  for (const server of servers) server.close();
  rmSync(keys, { recursive: true, force: true });
});

const resolved: string[] = [];
beforeEach(() => {
  direct.length = 0;
  proxied.length = 0;
  secureSeen.length = 0;
  resolved.length = 0;
  tunnelStatus = 200;
  onSilent = undefined;
  onClientGone = () => {};
});

/** The real rule for addresses; every name resolves to this one. */
function through(env: Environment, address = "93.184.216.34"): WebOptions {
  return {
    env,
    ca,
    resolve: async (host) => {
      resolved.push(host);
      return [{ address, family: 4 }];
    },
    // A connection to a checked address ends at the local server.
    dial: () => ({ address: "127.0.0.1", family: 4 }),
  };
}

const plain = `http://page.example.com:${directPort}/a?q=1`;
const secured = "https://secure.example.com/s?q=2";

describe("a web read through the environment's proxy", () => {
  test("asks the proxy for an http page, without resolving its name", async () => {
    for (const env of [{ HTTP_PROXY: PROXY }, { http_proxy: PROXY }, { ALL_PROXY: PROXY }, { all_proxy: `127.0.0.1:${proxyPort}` }]) {
      proxied.length = 0;
      expect((await readWebPage(plain, {}, through(env))).text).toBe("proxied");
      expect(proxied.map((asked) => [asked.line, asked.headers.host])).toEqual([
        [`GET ${plain} HTTP/1.1`, `page.example.com:${directPort}`],
      ]);
    }
    expect(resolved).toEqual([]);
    expect(direct).toEqual([]);
  });

  test("reads an https page through a tunnel", async () => {
    for (const env of [{ HTTPS_PROXY: PROXY }, { https_proxy: PROXY }, { ALL_PROXY: PROXY }]) {
      proxied.length = 0;
      expect((await readWebPage(secured, {}, through(env))).text).toBe("over tls");
      expect(proxied.map((asked) => asked.line)).toEqual(["CONNECT secure.example.com:443 HTTP/1.1"]);
      expect(secureSeen.at(-1)).toEqual({ path: "/s?q=2", host: "secure.example.com", proxyAuthorization: undefined });
    }
    expect(resolved).toEqual([]);
  });

  test("reaches a proxy that speaks TLS", async () => {
    const env = { ALL_PROXY: `https://127.0.0.1:${secureProxyPort}` };
    expect((await readWebPage(plain, {}, through(env))).text).toBe("proxied");
    expect((await readWebPage(secured, {}, through(env))).text).toBe("over tls");
    expect(proxied.length).toBe(2);
  });

  test("checks the certificate of a proxy that speaks TLS", async () => {
    const byAddress = { ALL_PROXY: `https://127.0.0.1:${secureProxyPort}` };
    await expect(readWebPage(plain, {}, { ...through(byAddress), ca: undefined })).rejects.toThrow("self signed certificate");
    const otherName = { ALL_PROXY: `https://localhost:${secureProxyPort}` };
    await expect(readWebPage(plain, {}, through(otherName))).rejects.toThrow("altnames");
    expect(proxied).toEqual([]);
  });

  test("checks the certificate of a tunnelled page", async () => {
    const env = { HTTPS_PROXY: PROXY };
    await expect(readWebPage("https://other.example.com/", {}, through(env))).rejects.toThrow("altnames");
    await expect(readWebPage(secured, {}, { ...through(env), ca: undefined })).rejects.toThrow("self signed certificate");
    expect(secureSeen).toEqual([]);
  });

  test("uses the proxy of the address's own scheme, the lower-case name first", async () => {
    expect((await readWebPage(plain, {}, through({ HTTPS_PROXY: PROXY }))).text).toBe("direct");
    const nowhere = "http://127.0.0.1:1";
    expect((await readWebPage(plain, {}, through({ http_proxy: PROXY, HTTP_PROXY: nowhere, ALL_PROXY: nowhere }))).text).toBe(
      "proxied",
    );
    expect(proxyFor(new URL(secured), { HTTP_PROXY: PROXY })).toBeUndefined();
    expect(proxyFor(new URL(plain), { HTTP_PROXY: "  " })).toBeUndefined();
  });

  test("gives the proxy its user name and password, and nobody else", async () => {
    const env = { ALL_PROXY: `http://me:p%40ss@127.0.0.1:${proxyPort}` };
    await readWebPage(plain, {}, through(env));
    await readWebPage(secured, {}, through(env));
    const expected = `Basic ${Buffer.from("me:p@ss").toString("base64")}`;
    expect(proxied.map((asked) => asked.headers["proxy-authorization"])).toEqual([expected, expected]);
    expect(secureSeen.map((entry) => entry.proxyAuthorization)).toEqual([undefined]);
  });

  test("says when the proxy refuses or cannot be reached", async () => {
    const env = { ALL_PROXY: PROXY };
    await expect(readWebPage("http://page.example.com/auth", {}, through(env))).rejects.toThrow(
      `the proxy 127.0.0.1:${proxyPort} answered 407; it asks for a user name and password`,
    );
    tunnelStatus = 502;
    await expect(readWebPage(secured, {}, through(env))).rejects.toThrow(`the proxy 127.0.0.1:${proxyPort} answered 502`);
    for (const address of [plain, secured]) {
      await expect(readWebPage(address, {}, through({ ALL_PROXY: "http://me:hidden@127.0.0.1:1" }))).rejects.toThrow(
        /^the proxy 127\.0\.0\.1:1 could not be used: (?!.*hidden)/,
      );
    }
  });

  test("refuses a proxy it cannot use instead of passing it over", async () => {
    await expect(readWebPage(plain, {}, through({ ALL_PROXY: "socks5://127.0.0.1:7891" }))).rejects.toThrow(
      "the proxy in ALL_PROXY is socks5",
    );
    const bad = readWebPage(plain, {}, through({ HTTP_PROXY: "http://me:hidden@[" }));
    await expect(bad).rejects.toThrow(/^the proxy in HTTP_PROXY is not an address$/);
    expect(direct).toEqual([]);
  });

  test("closes its connections when the page is read", async () => {
    for (const [address, proxy] of [
      [plain, PROXY],
      [secured, PROXY],
      [plain, `https://127.0.0.1:${secureProxyPort}`],
      [secured, `https://127.0.0.1:${secureProxyPort}`],
    ] as const) {
      const gone = new Promise<void>((resolve) => {
        onClientGone = resolve;
      });
      await readWebPage(address, {}, through({ ALL_PROXY: proxy }));
      await gone;
    }
  });

  test("ends a read that is stopped while the proxy says nothing", async () => {
    for (const address of [plain, secured]) {
      const stop = new AbortController();
      const gone = new Promise<void>((resolve) => {
        onClientGone = resolve;
      });
      onSilent = () => stop.abort();
      await expect(readWebPage(address, {}, { ...through({ ALL_PROXY: PROXY }), signal: stop.signal })).rejects.toThrow(
        "stopped",
      );
      await gone;
    }
  });

  test("ends a read that is stopped while the tunnel's TLS says nothing", async () => {
    const stop = new AbortController();
    const gone = new Promise<void>((resolve) => {
      onClientGone = resolve;
    });
    onSilent = (socket) => {
      socket.once("data", () => stop.abort());
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
    };
    await expect(readWebPage(secured, {}, { ...through({ ALL_PROXY: PROXY }), signal: stop.signal })).rejects.toThrow("stopped");
    await gone;
  });

  test("refuses a local or private target as it is written, before asking the proxy", async () => {
    for (const host of [
      "127.0.0.1", "127.1", "[::1]", "10.1.2.3", "192.168.1.1", "169.254.169.254", "198.18.0.1",
      "localhost", "localhost.", "a.localhost", "intranet", "printer.local", "db.internal", "nas.lan", "host.tail1.ts.net",
    ]) {
      for (const scheme of ["http", "https"]) {
        await expect(readWebPage(`${scheme}://${host}/`, {}, through({ ALL_PROXY: PROXY }))).rejects.toThrow(
          "not a public address",
        );
      }
    }
    expect(proxied).toEqual([]);
    expect((await readWebPage("http://93.184.216.34/", {}, through({ ALL_PROXY: PROXY }))).text).toBe("proxied");
  });

  test("checks every redirect through the proxy", async () => {
    for (const target of ["http://127.0.0.1/", "http://localhost/", "http://198.18.0.9/"]) {
      proxied.length = 0;
      await expect(
        readWebPage(`http://page.example.com/to?${target}`, {}, through({ ALL_PROXY: PROXY })),
      ).rejects.toThrow("not a public address");
      expect(proxied.length).toBe(1);
    }
  });
});

describe("NO_PROXY", () => {
  test("reads a listed host directly, under the rules of a direct read", async () => {
    for (const name of ["NO_PROXY", "no_proxy"]) {
      direct.length = 0;
      const env = { HTTP_PROXY: PROXY, [name]: "other.test, example.com" };
      expect((await readWebPage(plain, {}, through(env))).text).toBe("direct");
      expect(direct.length).toBe(1);
    }
    expect(proxied).toEqual([]);
    expect(resolved).toEqual(["page.example.com", "page.example.com"]);
    await expect(readWebPage(plain, {}, through({ HTTP_PROXY: PROXY, NO_PROXY: "*" }, "127.0.0.1"))).rejects.toThrow(
      "not a public address",
    );
  });

  test("which hosts it lists", () => {
    const direct = (list: string, address: string): boolean =>
      proxyFor(new URL(address), { ALL_PROXY: PROXY, NO_PROXY: list }) === undefined;
    for (const [list, address] of [
      ["*", "http://a.example.com/"],
      ["a.example.com", "http://A.Example.com./"],
      ["example.com", "http://a.example.com/"],
      [".example.com", "http://a.example.com/"],
      [".example.com", "http://example.com/"],
      ["*.example.com", "http://a.example.com/"],
      ["x.test a.example.com", "http://a.example.com/"],
      ["a.example.com:443", "https://a.example.com/"],
      ["a.example.com:8080", "http://a.example.com:8080/"],
      ["93.184.216.34", "http://93.184.216.34/"],
      ["2606:4700::1", "http://[2606:4700::1]/"],
      ["[2606:4700::1]:80", "http://[2606:4700::1]/"],
    ] as const) {
      expect([list, address, direct(list, address)]).toEqual([list, address, true]);
    }
    for (const [list, address] of [
      ["", "http://a.example.com/"],
      [",", "http://a.example.com/"],
      ["ample.com", "http://a.example.com/"],
      ["a.example.com", "http://example.com/"],
      ["a.example.com:8080", "http://a.example.com/"],
      ["184.216.34", "http://93.184.216.34/"],
    ] as const) {
      expect([list, address, direct(list, address)]).toEqual([list, address, false]);
    }
  });
});

describe("fake-ip DNS", () => {
  test("reads a public name that resolves to a stand-in address", async () => {
    for (const address of ["198.18.0.5", "198.19.255.254"]) {
      expect((await readWebPage(plain, {}, through({}, address))).text).toBe("direct");
    }
    expect(direct.length).toBe(2);
  });

  test("refuses a stand-in address written as an IP", async () => {
    for (const host of ["198.18.0.5", "198.19.0.1", "3323068421", "[::ffff:198.18.0.5]"]) {
      await expect(readWebPage(`http://${host}:${directPort}/`, {}, through({}))).rejects.toThrow("not a public address");
    }
    expect(direct).toEqual([]);
  });

  test("refuses a redirect to a stand-in address written as an IP", async () => {
    const address = `http://page.example.com:${directPort}/to?http://198.18.0.5:${directPort}/`;
    await expect(readWebPage(address, {}, through({}, "198.18.0.5"))).rejects.toThrow("198.18.0.5 is not a public address");
    expect(direct.length).toBe(1);
  });

  test("refuses a stand-in for a name that does not look public", async () => {
    for (const host of ["intranet", "localhost", "printer.local", "db.internal", "router.home.arpa"]) {
      await expect(readWebPage(`http://${host}:${directPort}/`, {}, through({}, "198.18.0.5"))).rejects.toThrow(
        "not a public address",
      );
    }
    expect(direct).toEqual([]);
  });

  test("allows no other reserved answer, also beside a stand-in", async () => {
    for (const other of ["127.0.0.1", "10.0.0.7"]) {
      const mixed: WebOptions = {
        ...through({}),
        resolve: async () => [
          { address: "198.18.0.5", family: 4 },
          { address: other, family: 4 },
        ],
      };
      await expect(readWebPage(plain, {}, mixed)).rejects.toThrow("not a public address");
    }
    expect(direct).toEqual([]);
  });
});
