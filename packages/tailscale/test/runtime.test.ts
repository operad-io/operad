import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, memoryStore, waitUntil } from "@operad-io/engine/testing";
import type { StandingContext } from "@operad-io/engine";
import { createTailscalePlugin } from "../src/index.ts";
import { TailscaleRuntime, type RuntimeOptions } from "../src/runtime.ts";
import type { TailscaleSettings } from "../src/settings.ts";
import { createTailscalePlugin as pluginWith } from "../src/index.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf, statusMarkdown } from "../src/status.ts";
import { FakeBinding, type FakeNode } from "./support.ts";

const roots: string[] = [];
afterAll(async () => {
  await cleanup();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "tailscale-test-"));
  roots.push(root);
  return root;
}

function settings(overrides: Partial<TailscaleSettings> = {}): TailscaleSettings {
  return {
    enabled: true,
    hostname: "operad-test",
    controlUrl: undefined,
    allowUsers: [],
    ...overrides,
  };
}

interface Rig {
  readonly home: string;
  readonly runtime: TailscaleRuntime;
  readonly binding: FakeBinding;
  readonly store: ReturnType<typeof memoryStore>;
  readonly logs: string[];
  readonly node: FakeNode;
}

function rig(
  options: {
    readonly binding?: FakeBinding | undefined;
    readonly values?: Partial<TailscaleSettings> | undefined;
    readonly target?: RuntimeOptions["target"] | undefined;
    readonly forward?: RuntimeOptions["forward"] | undefined;
  } = {},
): { readonly rig: Rig; readonly started: Promise<void> } {
  const home = scratch();
  const binding = options.binding ?? new FakeBinding();
  const store = memoryStore();
  const logs: string[] = [];
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: {
        write: async (text) => {
          logs.push(text);
          return text;
        },
      },
      binding,
      clock: () => 1_000,
      target: options.target ?? (async () => ({ target: { host: "127.0.0.1", port: 8765 } })),
      readAuthKey: async () => undefined,
      onLog: (line) => logs.push(line),
      ...(options.forward === undefined ? {} : { forward: options.forward }),
    },
    settings(options.values),
  );
  return {
    rig: { home, runtime, binding, store, logs, node: binding.node },
    started: runtime.start(),
  };
}

test("an enabled node listens on tailnet port 80 and publishes its status", async () => {
  const { rig: r, started } = rig();
  await started;
  expect(r.binding.options[0]?.stateDir).toBe(join(r.home, "tailscale"));
  expect(r.binding.options[0]?.logPath).toBe(join(r.home, "tailscale", "tailscale.log"));
  expect(r.binding.options[0]?.hostname).toBe("operad-test");
  expect(r.node.listenedPorts).toEqual([80]);
  const stored = await r.store.get(NODE_TYPE, NODE_ID);
  const data = nodeDataOf(stored?.data);
  expect(data).toMatchObject({
    state: "running",
    enabled: true,
    tailnetName: "example.ts.net",
    selfName: "operad-test.example.ts.net",
    selfAddress: "100.64.0.7",
    url: "http://operad-test.example.ts.net",
  });
  expect(statusMarkdown(data)).toContain("- State: running");
  expect(statusMarkdown(data)).toContain("- URL: http://operad-test.example.ts.net");
  await r.runtime.stop();
  expect(r.node.loop().stopCount).toBe(1);
  expect(r.node.closeCount).toBe(1);
  expect(nodeDataOf((await r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
});

test("only the owner's devices and the listed tailnet users are forwarded", async () => {
  const forwarded: number[] = [];
  const closed: number[] = [];
  const { rig: r, started } = rig({
    values: { allowUsers: ["other@example.com"] },
    forward: (connection) => {
      forwarded.push(connection.fd);
      return {
        close: () => closed.push(connection.fd),
        done: new Promise<void>(() => undefined),
      };
    },
  });
  r.node.whoisAnswers.set("100.64.0.1", { userId: 7, loginName: "owner@example.com" });
  r.node.whoisAnswers.set("100.64.0.2", { userId: 8, loginName: "other@example.com" });
  r.node.whoisAnswers.set("100.64.0.3", { userId: 9, loginName: "stranger@example.com" });
  await started;
  const loop = r.node.loop();
  loop.push(1, "100.64.0.1");
  loop.push(2, "100.64.0.2");
  loop.push(3, "100.64.0.3");
  loop.push(4, "100.64.0.4");
  await waitUntil(() => forwarded.length === 2 && r.binding.closedFds.length === 2);
  expect([...forwarded].sort()).toEqual([1, 2]);
  expect([...r.binding.closedFds].sort()).toEqual([3, 4]);
  expect(r.logs.some((line) => line.includes("refused a connection from stranger@example.com"))).toBe(true);
  await r.runtime.stop();
  expect([...closed].sort()).toEqual([1, 2]);
});

test("a missing library logs how to build it and leaves the node stopped", async () => {
  const home = scratch();
  const store = memoryStore();
  const logs: string[] = [];
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => (logs.push(text), text) },
      binding: {
        async openNode() {
          throw new Error("the tailscale library is not built; run `bash scripts/build-libtailscale.sh`");
        },
        closeFd() {},
      },
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
      onLog: (line) => logs.push(line),
    },
    settings(),
  );
  await runtime.start();
  const data = nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data.state).toBe("stopped");
  expect(data.note).toContain("build-libtailscale.sh");
  expect(logs.some((line) => line.includes("build-libtailscale.sh"))).toBe(true);
});

test("turning the setting off closes the node, and on starts it again", async () => {
  const { rig: r, started } = rig();
  await started;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.closeCount).toBe(1);
  expect(r.node.loop().stopCount).toBe(1);
  expect(nodeDataOf((await r.store.get(NODE_TYPE, NODE_ID))?.data).enabled).toBe(false);
  await r.runtime.sync(settings({ enabled: true }));
  expect(r.node.listenedPorts).toEqual([80, 80]);
  expect(nodeDataOf((await r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  await r.runtime.stop();
  expect(r.node.closeCount).toBe(2);
});

test("a login publishes the link, a pending item and the login action's line", async () => {
  const binding = new FakeBinding();
  binding.node.currentStatus = {
    backend: "NeedsLogin",
    authUrl: "https://login.example.test/a",
    tailnetName: "example.ts.net",
    selfName: "operad-test",
    selfDnsName: "operad-test.example.ts.net",
    selfAddresses: ["100.64.0.7"],
    selfUserId: 7,
  };
  const { rig: r, started } = rig({ binding });
  await started;
  const data = nodeDataOf((await r.store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data.state).toBe("needs login");
  expect(data.authUrl).toBe("https://login.example.test/a");
  expect(statusMarkdown(data)).toContain("- Login: https://login.example.test/a");

  const plugin = createTailscalePlugin({ binding });
  const standing = plugin.standing;
  if (standing === undefined) throw new Error("the plugin has a standing hook");
  const items = await standing({ store: r.store } as unknown as StandingContext);
  expect(items).toEqual([
    {
      id: "login",
      prompt: "Open this link to log in to Tailscale: https://login.example.test/a",
      object: { type: NODE_TYPE, id: NODE_ID },
      actions: ["tailscale:login", "tailscale:off"],
    },
  ]);
  expect(await r.runtime.login()).toBe("Log in to Tailscale: https://login.example.test/a");
  expect(await r.runtime.logout()).toBe("Tailscale forgot this node.");
  expect(r.node.logoutCount).toBe(1);
  expect(r.node.closeCount).toBe(1);
  expect(nodeDataOf((await r.store.get(NODE_TYPE, NODE_ID))?.data)).toMatchObject({
    state: "stopped",
    enabled: true,
  });
});

test("the node object is made when a list is read before any serve", async () => {
  const home = scratch();
  const store = memoryStore();
  const plugin = pluginWith({ machine: "mac-mini" });
  const prepare = plugin.objects?.[0]?.prepare;
  if (prepare === undefined) throw new Error("the node object prepares itself");
  await prepare({ store, home, settings: { enabled: false } });
  const data = nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data).toMatchObject({
    state: "stopped",
    enabled: false,
    hostname: "operad-mac-mini",
  });
});
