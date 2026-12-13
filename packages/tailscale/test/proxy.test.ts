import { afterEach, expect, test } from "bun:test";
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
