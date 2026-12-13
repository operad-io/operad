import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActionContext, ActionTypeDefinition, JsonValue } from "@operad-io/engine";
import { cleanup, memoryStore } from "@operad-io/engine/testing";
import { createTailscalePlugin, type TailscalePluginOptions } from "../src/index.ts";
import {
  controlReplyPath,
  controlRequestPath,
  runtimeMarkerPath,
  TailscaleRuntime,
  writeControlRequest,
} from "../src/runtime.ts";
import type { TailscaleSettings } from "../src/settings.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf } from "../src/status.ts";
import { FakeBinding } from "./support.ts";

const roots: string[] = [];
afterAll(async () => {
  await cleanup();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "tailscale-actions-"));
  roots.push(root);
  return root;
}

function runtimeSettings(overrides: Partial<TailscaleSettings> = {}): TailscaleSettings {
  return {
    enabled: true,
    hostname: "operad-test",
    controlUrl: undefined,
    allowUsers: [],
    ...overrides,
  };
}

function runningRuntime(
  home: string,
  store: ReturnType<typeof memoryStore>,
  binding: FakeBinding,
  logs: string[] = [],
  clock: () => number = () => 1_000,
): TailscaleRuntime {
  return new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => (logs.push(text), text) },
      binding,
      clock,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
      onLog: (line) => logs.push(line),
    },
    runtimeSettings(),
  );
}

function actionOf(
  name: string,
  arg: TailscalePluginOptions | FakeBinding = {},
): ActionTypeDefinition {
  const options: TailscalePluginOptions = arg instanceof FakeBinding ? { binding: arg } : arg;
  const plugin = createTailscalePlugin({ machine: "mac-mini", ...options });
  const action = plugin.actions?.find((candidate) => candidate.name === name);
  if (action === undefined) throw new Error(`the plugin declares ${name}`);
  return action;
}

interface Changes {
  /** What the config file stores for the plugin; a key at its default is absent. */
  readonly file: Record<string, JsonValue>;
  readonly calls: { readonly plugin: string; readonly key: string; readonly before: unknown; readonly after: unknown }[];
}

function context(
  store: ReturnType<typeof memoryStore>,
  home: string,
  data: Record<string, unknown>,
  settings: Record<string, JsonValue>,
  changes: Changes,
): ActionContext {
  return {
    store,
    home,
    settings,
    object: { type: NODE_TYPE, id: NODE_ID, data, version: 1, cause: "test", at: 0 },
    changes: {
      previewSwitch: async () => ({ enabled: false, also: [] }),
      switchPlugin: async () => ({ installing: false }),
      // Like the host: the file holds no value while the setting is at its
      // default, and a change whose `before` is not the stored value is refused.
      previewSetting: async (_plugin: string, key: string, value: JsonValue) => ({
        ...(changes.file[key] === undefined ? {} : { before: changes.file[key] }),
        after: value,
      }),
      applySetting: async (plugin: string, key: string, change: { before?: JsonValue; after?: JsonValue }) => {
        if (!Bun.deepEquals(changes.file[key], change.before, true)) {
          throw new Error(`"${plugin}.${key}" has changed since this was proposed`);
        }
        changes.calls.push({ plugin, key, before: change.before, after: change.after });
        if (change.after === undefined) delete changes.file[key];
        else changes.file[key] = change.after;
      },
    },
  } as unknown as ActionContext;
}

test("check calls an installed library installed and a missing one not built", async () => {
  const home = scratch();
  const library = join(home, "libtailscale.dylib");
  writeFileSync(library, "");
  const previous = process.env.OPERAD_TAILSCALE_LIB;
  process.env.OPERAD_TAILSCALE_LIB = library;
  try {
    const check = createTailscalePlugin().check;
    if (check === undefined) throw new Error("the plugin checks its library");
    expect(await check()).toEqual({
      note: "the tailscale library is installed",
      missing: [],
    });
  } finally {
    if (previous === undefined) delete process.env.OPERAD_TAILSCALE_LIB;
    else process.env.OPERAD_TAILSCALE_LIB = previous;
  }
  const check = createTailscalePlugin().check;
  if (check === undefined) throw new Error("the plugin checks its library");
  const missing = await check();
  expect(missing.note).not.toStartWith("not built:");
  expect(missing.note).toContain("not installed; reinstall operad");
  expect(missing.missing).toHaveLength(1);
});

test("on and off change the setting and leave the node object saying so", async () => {
  const home = scratch();
  const store = memoryStore();
  await store.put(NODE_TYPE, NODE_ID, { state: "stopped", enabled: false, hostname: "operad-mac-mini" }, "test");
  const changes: Changes = { file: {}, calls: [] };

  const on = actionOf("on");
  expect(on.when({ state: "stopped", enabled: false }, {} as never)).toBe(true);
  expect(await on.run(context(store, home, { state: "stopped", enabled: false }, { enabled: false }, changes), {})).toBe(
    "Tailscale is on.",
  );
  expect(changes.calls).toEqual([{ plugin: "tailscale", key: "enabled", before: undefined, after: true }]);
  expect(changes.file).toEqual({ enabled: true });
  expect(nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data).enabled).toBe(true);

  const off = actionOf("off");
  expect(off.when({ state: "running", enabled: true }, {} as never)).toBe(true);
  expect(
    await off.run(context(store, home, { state: "running", enabled: true, selfName: "node.example" }, { enabled: true }, changes), {}),
  ).toBe("Tailscale is off.");
  expect(changes.calls[1]).toEqual({ plugin: "tailscale", key: "enabled", before: true, after: false });
  const stored = nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data);
  expect(stored).toMatchObject({ state: "stopped", enabled: false });
});

test("turning the node on again cancels a pending logout", async () => {
  const home = scratch();
  const store = memoryStore();
  await store.put(
    NODE_TYPE,
    NODE_ID,
    { state: "running", enabled: true, selfName: "operad-test.example.ts.net" },
    "test",
  );
  const changes: Changes = { file: { enabled: false }, calls: [] };
  writeControlRequest(home, "logout");
  expect(existsSync(controlRequestPath(home))).toBe(true);
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};
  expect(await actionOf("on").run(context(store, home, data, { enabled: false }, changes), {})).toBe(
    "Tailscale is on.",
  );
  expect(existsSync(controlRequestPath(home))).toBe(false);
});

test("logout in another process waits for the running source and reports success", async () => {
  const home = scratch();
  const store = memoryStore();
  const binding = new FakeBinding();
  const logs: string[] = [];
  const runtime = runningRuntime(home, store, binding, logs);
  await runtime.start();
  mkdirSync(join(home, "tailscale"), { recursive: true });
  writeFileSync(join(home, "tailscale", "tailscaled.state"), "node");
  const changes: Changes = { file: { enabled: false }, calls: [] };
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};
  const answer = actionOf("logout").run(context(store, home, data, { enabled: false }, changes), {});
  await runtime.sync(runtimeSettings({ enabled: false }));
  expect(await answer).toBe("Tailscale forgot this node.");
  expect(binding.node.logoutCount).toBe(1);
  expect(existsSync(controlRequestPath(home))).toBe(false);
  expect(existsSync(controlReplyPath(home))).toBe(false);
  expect(nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
  await runtime.stop();
});

test("a logout failure reaches the CLI and is tried again on a later pass", async () => {
  const home = scratch();
  const store = memoryStore();
  const binding = new FakeBinding();
  const logs: string[] = [];
  const now = { value: 1_000 };
  const runtime = runningRuntime(home, store, binding, logs, () => now.value);
  binding.node.logoutFailures = 1;
  await runtime.start();
  mkdirSync(join(home, "tailscale"), { recursive: true });
  writeFileSync(join(home, "tailscale", "tailscaled.state"), "node");
  const changes: Changes = { file: { enabled: false }, calls: [] };
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};
  const answer = actionOf("logout").run(context(store, home, data, { enabled: false }, changes), {});
  await runtime.sync(runtimeSettings({ enabled: false }));
  const message = await answer;
  expect(message).toContain("Tailscale could not log this device out of the control server, so its state was kept");
  expect(message).toContain("the control server is unreachable");
  expect(binding.node.logoutCount).toBe(1);
  expect(binding.node.closeCount).toBe(1);
  expect(existsSync(controlRequestPath(home))).toBe(true);
  expect(existsSync(join(home, "tailscale", "tailscaled.state"))).toBe(true);
  const kept = nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data);
  expect(kept.state).toBe("stopped");
  expect(kept.note).toContain("the control server is unreachable");
  expect(logs.join("\n")).toContain("the control server is unreachable");

  // The failed pass waits a second before it opens the stored node again.
  await runtime.sync(runtimeSettings({ enabled: false }));
  expect(binding.node.logoutCount).toBe(1);
  now.value += 1_000;
  await runtime.sync(runtimeSettings({ enabled: false }));
  expect(binding.node.logoutCount).toBe(2);
  expect(existsSync(controlRequestPath(home))).toBe(false);
  expect(nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
  await runtime.stop();
});

test("a logout that gets no answer says the request is still pending", async () => {
  const home = scratch();
  mkdirSync(join(home, "tailscale"), { recursive: true });
  writeFileSync(runtimeMarkerPath(home), `${JSON.stringify({ pid: process.pid })}\n`);
  const store = memoryStore();
  await store.put(
    NODE_TYPE,
    NODE_ID,
    { state: "running", enabled: true, selfName: "operad-test.example.ts.net" },
    "test",
  );
  const changes: Changes = { file: { enabled: false }, calls: [] };
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};
  let now = 0;
  const answer = await actionOf("logout", {
    controlTimeoutMs: 5,
    controlClock: () => (now += 10),
    controlWait: async () => undefined,
  }).run(context(store, home, data, { enabled: false }, changes), {});
  expect(answer).toBe("Tailscale logout is still pending; the running serve will try it again.");
  expect(existsSync(controlRequestPath(home))).toBe(true);
});

test("logout with no running source forgets the node and its request", async () => {
  const home = scratch();
  const state = join(home, "tailscale");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "tailscaled.state"), "node");
  const store = memoryStore();
  await store.put(
    NODE_TYPE,
    NODE_ID,
    { state: "stopped", enabled: false, hostname: "operad-test" },
    "test",
  );
  // An earlier attempt left a request that no source is there to perform.
  writeControlRequest(home, "logout");
  const changes: Changes = { file: { enabled: false }, calls: [] };
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};
  const binding = new FakeBinding();
  const answer = await actionOf("logout", binding).run(
    context(store, home, data, { enabled: false }, changes),
    {},
  );
  expect(answer).toBe("Tailscale forgot this node.");
  expect(binding.node.logoutCount).toBe(1);
  expect(existsSync(state)).toBe(false);
  // The node the request named is gone, so no later source may run it.
  expect(existsSync(controlRequestPath(home))).toBe(false);
  expect(existsSync(controlReplyPath(home))).toBe(false);
});

test("login shows the link again and logout forgets the node's state", async () => {
  const home = scratch();
  const state = join(home, "tailscale");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "tailscaled.state"), "node");
  const store = memoryStore();
  await store.put(
    NODE_TYPE,
    NODE_ID,
    { state: "needs login", enabled: true, authUrl: "https://login.example.test/a", selfName: "node.example" },
    "test",
  );
  const changes: Changes = { file: { enabled: true }, calls: [] };
  const data = (await store.get(NODE_TYPE, NODE_ID))?.data ?? {};

  const login = actionOf("login");
  expect(await login.run(context(store, home, data, { enabled: true }, changes), {})).toBe(
    "Log in to Tailscale: https://login.example.test/a",
  );

  const binding = new FakeBinding();
  const logout = actionOf("logout", binding);
  expect(await logout.run(context(store, home, data, { enabled: true }, changes), {})).toBe(
    "Tailscale forgot this node.",
  );
  expect(binding.node.logoutCount).toBe(1);
  expect(binding.node.closeCount).toBe(1);
  expect(changes.calls.at(-1)).toEqual({
    plugin: "tailscale",
    key: "enabled",
    before: true,
    after: false,
  });
  expect(existsSync(state)).toBe(false);
  const stopped = nodeDataOf((await store.get(NODE_TYPE, NODE_ID))?.data);
  expect(stopped.state).toBe("stopped");
  expect(stopped.authUrl).toBeUndefined();
});
