import { afterEach, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { isLocalRequest } from "@operad-io/engine";
import {
  forwardedAddress,
  loginAllowed,
  startTailscaleProxy,
  tailscaleLogin,
  whoisAllowed,
} from "../src/proxy.ts";

const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function proxyTo(
  upstream: { readonly hostname?: string | undefined; readonly port?: number | undefined },
  authorize: () => boolean = () => true,
) {
  const proxy = await startTailscaleProxy({
    target: { host: upstream.hostname ?? "127.0.0.1", port: upstream.port ?? 0 },
    authorize: async () => authorize(),
  });
  stops.push(() => proxy.stop());
  return proxy;
}

test("streams the request body to serve and the response body back", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = await request.text();
      return Response.json({
        method: request.method,
        path: new URL(request.url).pathname,
        query: new URL(request.url).search,
        body,
        forwarded: request.headers.get("x-forwarded-for"),
      });
    },
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo(upstream);

  const response = await fetch(`${proxy.url}/v1/objects?type=task`, {
    method: "POST",
    headers: { "x-forwarded-for": "100.64.0.1", "content-type": "text/plain" },
    body: "hello",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    method: "POST",
    path: "/v1/objects",
    query: "?type=task",
    body: "hello",
    forwarded: "100.64.0.1",
  });
});

test("keeps the forwarded caller out of serve's this-machine rule", async () => {
  const upstream = Bun.serve({
    hostname: "localhost",
    port: 0,
    fetch(request) {
      return Response.json({
        local: isLocalRequest("127.0.0.1", request),
        forwarded: request.headers.get("x-forwarded-for"),
      });
    },
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo(upstream);

  const response = await fetch(`${proxy.url}/v1/terminal`, {
    headers: {
      host: "localhost",
      "tailscale-user-login": "owner@example.com",
      "x-forwarded-for": "100.64.0.1",
    },
  });
  expect(await response.json()).toEqual({ local: false, forwarded: "100.64.0.1" });
});


/** A loopback request that does not honor HTTP_PROXY itself. */
function nodeGet(url: string): Promise<{ readonly status: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = httpRequest(
      { hostname: target.hostname, port: target.port, path: target.pathname, method: "GET" },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("error", reject);
        response.once("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    request.once("error", reject);
    request.end();
  });
}

test("a slow reader does not hold another request", async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/slow") return new Response("fast");
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode("first\n"));
          await gate;
          controller.enqueue(new TextEncoder().encode("second\n"));
          controller.close();
        },
      });
      return new Response(stream);
    },
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo(upstream);
  const slow = await fetch(`${proxy.url}/slow`);
  const reader = slow.body?.getReader();
  if (reader === undefined) throw new Error("the stream has a body");
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe("first\n");

  // The slow caller reads nothing more while this request runs.
  const fast = await fetch(`${proxy.url}/fast`);
  expect(await fast.text()).toBe("fast");

  release?.();
  const second = await reader.read();
  expect(new TextDecoder().decode(second.value)).toBe("second\n");
});

test("an IPv6 serve target is forwarded to without brackets", async () => {
  const upstream = Bun.serve({
    hostname: "::1",
    port: 0,
    fetch: () => new Response("v6"),
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo({ hostname: "::1", port: upstream.port });
  const response = await fetch(proxy.url);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("v6");
});

test(
  "a quiet event stream stays open past Bun's default idle timeout",
  async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // Only the proxy's idle timeout is under test; serve keeps its own streams
      // alive, and this stand-in must not end the quiet stream itself.
      idleTimeout: 0,
      fetch() {
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("first\n"));
            await new Promise((resolve) => setTimeout(resolve, 10_800));
            controller.enqueue(new TextEncoder().encode("second\n"));
            controller.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      },
    });
    stops.push(() => upstream.stop(true));
    const proxy = await proxyTo(upstream);
    const response = await fetch(proxy.url);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("the stream has a body");
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("first\n");
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toBe("second\n");
  },
  // The stream stays quiet for longer than Bun's 5 s default.
  20_000,
);

test("the forward to serve does not use HTTP_PROXY", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("direct"),
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo(upstream);
  const before = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    http_proxy: process.env.http_proxy,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
  };
  process.env.HTTP_PROXY = "http://127.0.0.1:1";
  process.env.http_proxy = "http://127.0.0.1:1";
  process.env.HTTPS_PROXY = "http://127.0.0.1:1";
  try {
    const answer = await nodeGet(proxy.url);
    expect(answer).toEqual({ status: 200, body: "direct" });
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a refused caller reaches no upstream", async () => {
  let calls = 0;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      calls += 1;
      return new Response("reached");
    },
  });
  stops.push(() => upstream.stop(true));
  const proxy = await proxyTo(upstream, () => false);

  const response = await fetch(proxy.url);
  expect(response.status).toBe(403);
  expect(calls).toBe(0);
});

test("the identity header and the allow list decide a user caller", () => {
  expect(tailscaleLogin("owner@example.com")).toBe("owner@example.com");
  expect(tailscaleLogin("=?utf-8?q?caf=C3=A9@example.com?=")).toBe("café@example.com");
  expect(tailscaleLogin(null)).toBeUndefined();
  expect(forwardedAddress("100.64.0.1, 100.64.0.2")).toBe("100.64.0.1");
  expect(loginAllowed("Owner@Example.com", "owner@example.com", [])).toBe(true);
  expect(loginAllowed("other@example.com", "owner@example.com", ["other@example.com"])).toBe(true);
  expect(loginAllowed("stranger@example.com", "owner@example.com", ["other@example.com"])).toBe(false);
});

test("a tagged device is allowed only by its tag", () => {
  const tagged = { tags: ["tag:ci"], userId: 123 };
  expect(whoisAllowed(tagged, ["tag:ci"], 7)).toBe(true);
  expect(whoisAllowed(tagged, ["tag:other"], 7)).toBe(false);
  expect(whoisAllowed({ userId: 7 }, [], 7)).toBe(true);
  expect(whoisAllowed({ userId: 8 }, ["8"], 7)).toBe(true);
});
