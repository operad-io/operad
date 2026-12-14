import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRegistry } from "@operad-io/engine";
import { alive, cleanup, memoryStore, waitForFile, waitForGone, waitForPid } from "@operad-io/engine/testing";
import {
  NO_SUBSCRIPTION,
  SUBSCRIPTION_TYPE,
  USAGE_COMMAND,
  USAGE_HEADER,
  USAGE_SECTION,
  USAGE_SETTINGS,
  createUsagePlugin,
  envOf,
  forgetReadings,
  parseAgyUsage,
  parseCodexRateLimits,
  parseOpencodeGoUsage,
  refreshSource,
  syncSubscriptions,
  untilText,
  usageBlock,
  usageMarkdown,
  usageReport,
  type Snapshot,
  type Source,
  type SourceEnv,
} from "../src/index.ts";
import { agy } from "../src/sources/agy.ts";
import { codex } from "../src/sources/codex.ts";
import { opencodeGo } from "../src/sources/opencode-go.ts";

const fakes = join(import.meta.dir, "fakes");
const scratch = mkdtempSync(join(tmpdir(), "usage-test-"));
const KEY = "sk-test-do-not-leak";
const authFile = join(scratch, "auth.json");
writeFileSync(authFile, JSON.stringify({ "opencode-go": { type: "api_key", key: KEY } }));

/** Lets the promises a tick started settle, without waiting on a clock. */
const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

afterAll(async () => {
  rmSync(scratch, { recursive: true, force: true });
  await cleanup();
});
beforeEach(forgetReadings);

function envWith(overrides: Partial<SourceEnv> = {}): SourceEnv {
  return {
    agyCommand: join(fakes, "agy"),
    codexCommand: join(fakes, "codex"),
    grokCommand: join(fakes, "grok"),
    claudeCommand: join(fakes, "missing"),
    claudeSdkHome: undefined,
    piAuthFile: authFile,
    opencodeGoUrl: "https://example.invalid/usage",
    fetch: (() => Promise.reject(new Error("no network in a test"))) as unknown as typeof fetch,
    timeoutMs: 10_000,
    ...overrides,
  };
}

function answering(status: number, body: unknown, seen?: (request: { url: string; authorization: string | null }) => void): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen?.({ url, authorization: new Headers(init?.headers).get("authorization") });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
}

test("usage needs chat, so a home without it refuses usage instead of failing the plugin set", () => {
  const logs: string[] = [];
  const registry = new PluginRegistry([createUsagePlugin({ sources: [] })], {
    store: memoryStore(),
    onLog: (line) => logs.push(line),
  });
  expect(registry.refusals()).toEqual([
    { plugin: "usage", message: 'plugin "usage": requires plugin "chat" "~0.6.0", but "chat" is not loaded' },
  ]);
  expect(logs).toContain('plugin "usage": requires plugin "chat" "~0.6.0", but "chat" is not loaded');
});

test("the plugin is named usage and its one section is Usage", () => {
  const plugin = createUsagePlugin();
  expect(plugin.name).toBe("usage");
  expect(plugin.kind).toBe("domain");
  expect(plugin.objects?.[0]?.name).toBe(SUBSCRIPTION_TYPE);
  expect(plugin.views?.[SUBSCRIPTION_TYPE]?.sections()).toEqual([{ id: USAGE_SECTION, title: "Usage" }]);
});

test("the schema file in the package says what the plugin's settings schema says", () => {
  const strip = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(strip)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "editable")
              .map(([key, item]) => [key, strip(item)]),
          )
        : value;
  const file = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "usage.schema.json"), "utf8"),
  ) as Record<string, unknown>;
  const { $schema, $id, title, description, ...schema } = file;
  expect([typeof $schema, typeof $id, typeof title, typeof description]).toEqual(["string", "string", "string", "string"]);
  expect(schema).toEqual(strip(USAGE_SETTINGS) as Record<string, unknown>);
});

test("the settings say which programs, file and OpenCode address are used", () => {
  const defaults = envOf({});
  expect({
    agyCommand: defaults.agyCommand,
    codexCommand: defaults.codexCommand,
    grokCommand: defaults.grokCommand,
    claudeCommand: defaults.claudeCommand,
    opencodeGoUrl: defaults.opencodeGoUrl,
    timeoutMs: defaults.timeoutMs,
  }).toEqual({
    agyCommand: "agy",
    codexCommand: "codex",
    grokCommand: "grok",
    claudeCommand: "claude",
    opencodeGoUrl: "https://opencode.ai/zen/go/v1/usage",
    timeoutMs: 20_000,
  });
  expect(defaults.piAuthFile).toBe(join(homedir(), ".pi/agent/auth.json"));
  expect(defaults.claudeSdkHome).toBeUndefined();
  expect(envOf({}, "/home/person").claudeSdkHome).toBe("/home/person");
  const given = envOf({ agyCommand: "/opt/agy", codexCommand: "/opt/codex", grokCommand: "/opt/grok", claudeCommand: "/opt/claude", piAuthFile: "~/keys/auth.json" });
  expect([given.agyCommand, given.codexCommand, given.grokCommand, given.claudeCommand, given.piAuthFile]).toEqual([
    "/opt/agy",
    "/opt/codex",
    "/opt/grok",
    "/opt/claude",
    join(homedir(), "keys/auth.json"),
  ]);
});

test("agy usage becomes one window per line, as what is used", async () => {
  const snapshot = await agy.read(envWith());
  expect(snapshot.error).toBeUndefined();
  expect(snapshot.windows).toEqual([
    { label: "7d", group: "Gemini Models", usedPercent: 1, resetsAt: Date.parse("2026-12-20T00:52:28Z") },
    { label: "5h", group: "Gemini Models", usedPercent: 3, resetsAt: Date.parse("2026-12-13T05:52:28Z") },
    { label: "7d", group: "Claude and GPT models", usedPercent: 0 },
    { label: "5h", group: "Claude and GPT models", usedPercent: 100 },
  ]);
});

test("an agy line that is not a limit is left out", () => {
  expect(parseAgyUsage("hello\nA\tB\tsoon\t\n")).toEqual([]);
});

test("an agy that fails gives its first error line and no numbers", async () => {
  const snapshot = await agy.read(envWith({ agyCommand: join(fakes, "agy-signed-out") }));
  expect(snapshot.windows).toEqual([]);
  expect(snapshot.error).toBe("agy usage: not signed in; run agy login");
});

test("agy usage keeps windows beyond the last twenty, and a failure's stderr line", async () => {
  const windows = Array.from(
    { length: 25 },
    (_, index) => `printf 'Gemini Models\\tWindow ${index}\\t50%%\\t\\n'`,
  ).join("\n");
  const many = join(scratch, "agy-many");
  writeFileSync(many, `#!/bin/sh\n${windows}\n`);
  chmodSync(many, 0o755);
  const found = await agy.read(envWith({ agyCommand: many }));
  expect(found.windows).toHaveLength(25);
  expect([found.windows[0]?.label, found.windows[24]?.label]).toEqual(["Window 0", "Window 24"]);

  const failing = join(scratch, "agy-many-failing");
  writeFileSync(failing, `#!/bin/sh\n${windows}\necho 'not signed in; run agy login' >&2\nexit 1\n`);
  chmodSync(failing, 0o755);
  const failed = await agy.read(envWith({ agyCommand: failing }));
  expect(failed).toEqual({ windows: [], error: "agy usage: not signed in; run agy login" });
});

test("a command that is not on the machine is not a subscription", async () => {
  expect(await agy.available(envWith({ agyCommand: join(fakes, "missing") }))).toBe(false);
  expect(await agy.available(envWith())).toBe(true);
});

test("codex app-server's rate limits become the plan and two windows", async () => {
  const snapshot = await codex.read(envWith());
  expect(snapshot).toEqual({
    plan: "plus",
    windows: [
      { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
      { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
    ],
  });
});

test("a codex app-server that exits before its answer keeps the answer", async () => {
  const snapshot = await codex.read(envWith({ codexCommand: join(fakes, "codex-late") }));
  expect(snapshot.plan).toBe("plus");
  expect(snapshot.windows).toEqual([
    { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
    { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
  ]);
});

test("a codex app-server's pipes are closed when the reading ends", async () => {
  const eofFile = join(scratch, "codex.eof");
  const wrapper = join(scratch, "codex-pipe-watch-wrapper");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${join(fakes, "codex-pipe-watch")}" --eof-file "${eofFile}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const snapshot = await codex.read(envWith({ codexCommand: wrapper, timeoutMs: 30_000 }));
  expect(snapshot.plan).toBe("plus");
  await waitForFile(eofFile, Date.now() + 2_000);
});

test("a codex app-server that ignores TERM is stopped by the group's KILL", async () => {
  const pidFile = join(scratch, "stubborn.pid");
  const triggerFile = join(scratch, "stubborn.trigger");
  const wrapper = join(scratch, "codex-stubborn-wrapper");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec "${join(fakes, "codex-stubborn")}" --pid-file "${pidFile}" --trigger-file "${triggerFile}" "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  // The fake waits for the trigger, so the reading cannot time out while the
  // test is still on its way to it; the timeout is only a safety bound.
  const reading = codex.read(envWith({ codexCommand: wrapper, timeoutMs: 30_000 }));
  const pid = await waitForPid(pidFile);
  expect(alive(pid)).toBe(true);
  const started = Date.now();
  writeFileSync(triggerFile, "go\n");
  const snapshot = await reading;
  expect(snapshot.plan).toBe("plus");
  await waitForGone(pid, 2_000);
  expect(Date.now() - started).toBeLessThan(4_000);
});

test("a codex window is limited only when codex says the limit is reached", () => {
  const full = { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 };
  expect(parseCodexRateLimits({ rateLimits: { primary: full, rateLimitReachedType: "primary" } }).windows[0]?.limited).toBe(true);
  expect(parseCodexRateLimits({ rateLimits: { primary: full, rateLimitReachedType: null } }).windows[0]?.limited).toBeUndefined();
  expect(parseCodexRateLimits({}).error).toBe("codex gave no rate limits");
});

test("OpenCode Go is asked with pi's key and answers three windows", async () => {
  const requests: { url: string; authorization: string | null }[] = [];
  const body = {
    usage: {
      rolling: { status: "ok", percent: 2, resetsAt: "2026-12-13T05:00:00Z" },
      weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-12-20T00:00:00Z" },
      monthly: { status: "ok", percent: 0, resetsAt: "2027-01-10T00:00:00Z" },
    },
  };
  const snapshot = await opencodeGo.read(envWith({ fetch: answering(200, body, (request) => requests.push(request)) }));
  expect(requests).toEqual([{ url: "https://example.invalid/usage", authorization: `Bearer ${KEY}` }]);
  expect(snapshot.windows).toEqual([
    { label: "5h", usedPercent: 2, resetsAt: Date.parse("2026-12-13T05:00:00Z") },
    { label: "7d", usedPercent: 100, resetsAt: Date.parse("2026-12-20T00:00:00Z"), limited: true },
    { label: "30d", usedPercent: 0, resetsAt: Date.parse("2027-01-10T00:00:00Z") },
  ]);
});

test("an OpenCode Go refusal says which one, and no error ever holds the key", async () => {
  const errors = [
    (await opencodeGo.read(envWith({ fetch: answering(401, {}) }))).error,
    (await opencodeGo.read(envWith({ fetch: answering(403, {}) }))).error,
    (await opencodeGo.read(envWith({ fetch: answering(500, {}) }))).error,
    (await opencodeGo.read(envWith({ fetch: (() => Promise.reject(new Error(`boom ${KEY}`))) as unknown as typeof fetch }))).error,
    parseOpencodeGoUsage({ nothing: true }).error,
  ];
  expect(errors).toEqual([
    "OpenCode Go refused the key pi holds",
    "this OpenCode key has no Go plan",
    "OpenCode Go answered 500",
    "OpenCode Go could not be reached",
    "OpenCode Go answered in a shape this plugin does not know",
  ]);
  expect(errors.join("\n")).not.toContain(KEY);
});

test("without a key in pi's file there is no OpenCode Go subscription", async () => {
  const empty = join(scratch, "empty.json");
  writeFileSync(empty, JSON.stringify({ openai: { type: "oauth" } }));
  expect(await opencodeGo.available(envWith({ piAuthFile: empty }))).toBe(false);
  expect(await opencodeGo.available(envWith({ piAuthFile: join(scratch, "none.json") }))).toBe(false);
  expect(await opencodeGo.available(envWith())).toBe(true);
});

function fakeSource(id: string, state: { available: boolean; snapshot: Snapshot; reads: number }): Source {
  return {
    id,
    title: `Fake ${id}`,
    available: () => Promise.resolve(state.available),
    read: () => {
      state.reads += 1;
      return Promise.resolve(state.snapshot);
    },
  };
}

test("a subscription on the machine gets an object, and loses it when it is gone", async () => {
  const store = memoryStore();
  const state = { available: true, snapshot: { windows: [] }, reads: 0 };
  const source = fakeSource("a", state);
  await syncSubscriptions(store, envWith(), [source]);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.data).toEqual({ title: "Fake a", read: false });
  expect(state.reads).toBe(0);
  state.available = false;
  await syncSubscriptions(store, envWith(), [source]);
  expect(await store.get(SUBSCRIPTION_TYPE, "a")).toBeUndefined();
});

test("a subscription that leaves and comes back is read again before it is shown", async () => {
  const store = memoryStore();
  const state = { available: true, snapshot: { windows: [{ label: "5h", usedPercent: 10 }] } as Snapshot, reads: 0 };
  const source = fakeSource("a", state);
  await refreshSource(store, source, envWith(), 1_000_000);
  state.available = false;
  await syncSubscriptions(store, envWith(), [source]);
  state.available = true;
  await syncSubscriptions(store, envWith(), [source]);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.data).toEqual({ title: "Fake a", read: false });
  // The next object starts unread: a reading this process kept before must not
  // stand in for it.
  state.snapshot = { windows: [{ label: "5h", usedPercent: 20 }] };
  await refreshSource(store, source, envWith(), 1_030_000);
  expect(state.reads).toBe(2);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.data).toEqual(
    subscriptionData("Fake a", { windows: [{ label: "5h", usedPercent: 20 }] }, 1_030_000),
  );
});

test("a reading is stored when it changed, and a fresh one is not read again", async () => {
  const store = memoryStore();
  const state = { available: true, snapshot: { windows: [{ label: "5h", usedPercent: 10 }] } as Snapshot, reads: 0 };
  const source = fakeSource("a", state);
  await refreshSource(store, source, envWith(), 1_000_000);
  const first = await store.get(SUBSCRIPTION_TYPE, "a");
  // Within the minute: the reading is reused.
  await refreshSource(store, source, envWith(), 1_030_000);
  expect(state.reads).toBe(1);
  // Later, with the same numbers: read again, no new version.
  await refreshSource(store, source, envWith(), 1_100_000);
  expect(state.reads).toBe(2);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.version).toBe(first?.version);
  // Later, with new numbers: a new version.
  state.snapshot = { windows: [{ label: "5h", usedPercent: 20 }] };
  await refreshSource(store, source, envWith(), 1_200_000);
  const changed = await store.get(SUBSCRIPTION_TYPE, "a");
  expect(changed?.version).not.toBe(first?.version);
  expect(changed?.data.windows).toEqual([{ label: "5h", usedPercent: 20 }]);
  // A quarter of an hour on, unchanged: stored again, so its time stays near.
  await refreshSource(store, source, envWith(), 1_200_000 + 15 * 60_000);
  const touched = await store.get(SUBSCRIPTION_TYPE, "a");
  expect(touched?.version).not.toBe(changed?.version);
  expect(touched?.data.checkedAt).toBe(1_200_000 + 15 * 60_000);
});

test("a list and a page opened together share one reading", async () => {
  const store = memoryStore();
  const releases: (() => void)[] = [];
  let reads = 0;
  const source: Source = {
    id: "a",
    title: "Fake a",
    available: () => Promise.resolve(true),
    read: () =>
      new Promise((resolve) => {
        reads += 1;
        releases.push(() => resolve({ windows: [{ label: "5h", usedPercent: 10 }] }));
      }),
  };
  const first = refreshSource(store, source, envWith(), 1_000);
  const second = refreshSource(store, source, envWith(), 1_000);
  await drain();
  expect(reads).toBe(1);
  for (const release of releases) release();
  expect(await first).toEqual({ windows: [{ label: "5h", usedPercent: 10 }] });
  expect(await second).toEqual({ windows: [{ label: "5h", usedPercent: 10 }] });
  expect(reads).toBe(1);
});

test("the first list of a command reads what was never read or is older than the interval", async () => {
  const store = memoryStore();
  const state = { available: true, snapshot: { windows: [{ label: "5h", usedPercent: 10 }] } as Snapshot, reads: 0 };
  let now = 1_000_000;
  const plugin = createUsagePlugin({ sources: [fakeSource("a", state)], env: () => envWith(), now: () => now });
  const prepare = plugin.objects?.[0]?.prepare;
  if (prepare === undefined) throw new Error("the type declares prepare");
  const ctx = { store, home: scratch, settings: { refreshMinutes: 15 } };
  await prepare(ctx);
  expect(state.reads).toBe(1);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.data.windows).toEqual([{ label: "5h", usedPercent: 10 }]);
  // Another command (a new process) inside the interval reads nothing.
  forgetReadings();
  now += 14 * 60_000;
  await prepare(ctx);
  expect(state.reads).toBe(1);
  // Past the interval it reads again.
  forgetReadings();
  now += 60_000;
  await prepare(ctx);
  expect(state.reads).toBe(2);
  // With the interval off, a subscription already read is left alone.
  forgetReadings();
  now += 24 * 3_600_000;
  await prepare({ ...ctx, settings: { refreshMinutes: 0 } });
  expect(state.reads).toBe(2);
});

test("the row and the page say what is left, and a tick refreshes on its interval", async () => {
  const store = memoryStore();
  const state = {
    available: true,
    snapshot: { plan: "plus", windows: [{ label: "5h", usedPercent: 40, resetsAt: 2 * 3_600_000 + 14 * 60_000 }] } as Snapshot,
    reads: 0,
  };
  let now = 0;
  const plugin = createUsagePlugin({ sources: [fakeSource("a", state)], env: () => envWith(), now: () => now });
  const views = plugin.views?.[SUBSCRIPTION_TYPE];
  const tick = plugin.onTick;
  if (views === undefined || tick === undefined) throw new Error("the plugin declares views and a tick");
  const logged: string[] = [];
  const ctx = { store, settings: { refreshMinutes: 15 }, logger: { write: (line: string) => logged.push(line) } } as never;

  await tick(ctx);
  await drain();
  expect(state.reads).toBe(1);
  const object = await store.get(SUBSCRIPTION_TYPE, "a");
  if (object === undefined) throw new Error("the tick stored the subscription");
  expect(views.row(object)).toEqual({ id: "a", title: "Fake a", state: "ok", note: "5h 60% left" });

  // Before the interval: nothing. After it: one more reading.
  now = 14 * 60_000;
  await tick(ctx);
  await drain();
  expect(state.reads).toBe(1);
  now = 15 * 60_000;
  await tick(ctx);
  await drain();
  expect(state.reads).toBe(2);

  // Opening the page reads again once the last reading is old.
  now = 20 * 60_000;
  state.snapshot = { windows: [{ label: "5h", usedPercent: 100, limited: true }] };
  const page = await views.load(ctx, object);
  expect(state.reads).toBe(3);
  expect(page.markdown).toContain("| 5h | 100% | 0% (limit reached) |");
  const limited = await store.get(SUBSCRIPTION_TYPE, "a");
  if (limited === undefined) throw new Error("the page stored the reading");
  expect(views.row(limited).state).toBe("limited");
  expect(logged).toEqual([]);
});

test("a subscription with no reading is unknown, and says why when it could not be read", async () => {
  const store = memoryStore();
  const views = createUsagePlugin().views?.[SUBSCRIPTION_TYPE];
  if (views === undefined) throw new Error("the plugin declares views");
  await store.put(SUBSCRIPTION_TYPE, "a", { title: "Fake a", read: false }, "test");
  const unread = await store.get(SUBSCRIPTION_TYPE, "a");
  if (unread === undefined) throw new Error("the object was stored");
  expect(views.row(unread)).toEqual({ id: "a", title: "Fake a", state: "unknown" });
  await store.put(SUBSCRIPTION_TYPE, "b", { title: "Fake b", read: true, windows: [], error: "not signed in" }, "test");
  const failed = await store.get(SUBSCRIPTION_TYPE, "b");
  if (failed === undefined) throw new Error("the object was stored");
  expect(views.row(failed)).toEqual({ id: "b", title: "Fake b", state: "unknown", note: "not signed in" });
});

test("a tick starts no second reading while one runs", async () => {
  const store = memoryStore();
  const held: { release?: () => void } = {};
  const state = { reads: 0 };
  const source: Source = {
    id: "a",
    title: "Fake a",
    available: () => Promise.resolve(true),
    read: () =>
      new Promise((resolve) => {
        state.reads += 1;
        held.release = () => resolve({ windows: [{ label: "5h", usedPercent: 10 }] });
      }),
  };
  let now = 0;
  const plugin = createUsagePlugin({ sources: [source], env: () => envWith(), now: () => now });
  const tick = plugin.onTick;
  if (tick === undefined) throw new Error("the plugin declares a tick");
  const ctx = { store, settings: { refreshMinutes: 1 }, logger: { write: () => undefined } } as never;
  await tick(ctx);
  await drain();
  expect(state.reads).toBe(1);
  // The first reading still runs: a tick at the next interval starts nothing.
  now = 60_000;
  await tick(ctx);
  await drain();
  expect(state.reads).toBe(1);
  held.release?.();
  await drain();
  // Once it ended, the next interval reads again.
  now = 120_000;
  await tick(ctx);
  await drain();
  expect(state.reads).toBe(2);
  held.release?.();
  await drain();
});

test("refreshMinutes 0 turns the tick off", async () => {
  const state = { available: true, snapshot: { windows: [] } as Snapshot, reads: 0 };
  const plugin = createUsagePlugin({ sources: [fakeSource("a", state)], env: () => envWith(), now: () => 5 });
  await plugin.onTick?.({ store: memoryStore(), settings: { refreshMinutes: 0 }, logger: { write: () => undefined } } as never);
  await drain();
  expect(state.reads).toBe(0);
});

test("the table names the plan, the reset and how long until it", () => {
  const snapshot: Snapshot = {
    plan: "plus",
    windows: [{ label: "7d", group: "Gemini Models", usedPercent: 1, resetsAt: Date.parse("2026-12-20T00:52:00Z") }],
  };
  expect(usageMarkdown("Antigravity", snapshot, Date.parse("2026-12-16T20:52:00Z"))).toBe(
    [
      "Plan: plus",
      "",
      "| Window | Used | Left | Resets |",
      "|---|---|---|---|",
      "| Gemini Models 7d | 1% | 99% | 2026-12-20 00:52 UTC (in 3d 4h) |",
    ].join("\n"),
  );
  expect(usageMarkdown("Antigravity", undefined, 0)).toBe("No reading of Antigravity yet.");
  expect(untilText(9 * 60_000, 0)).toBe("9m");
  expect(untilText(0, 5)).toBe("");
});

/** A stored subscription's data, as the plugin writes it. */
function subscriptionData(title: string, snapshot: Snapshot | undefined, checkedAt?: number): Record<string, unknown> {
  return snapshot === undefined
    ? { title, read: false }
    : { title, read: true, ...snapshot, ...(checkedAt === undefined ? {} : { checkedAt }) };
}

/** The plugin's `/usage` action. */
function usageActionOf(plugin: ReturnType<typeof createUsagePlugin>) {
  const action = plugin.actions?.find((candidate) => candidate.name === USAGE_COMMAND);
  if (action === undefined) throw new Error("the plugin declares /usage");
  return action;
}

test("/usage is a chat command with a one-line description and no argument", () => {
  const action = usageActionOf(createUsagePlugin({ sources: [] }));
  expect(action.name).toBe("usage");
  expect(action.on).toBe("chat");
  expect(action.command).toBe("Show how much of each model subscription on this machine is left.");
  expect(action.args).toBeUndefined();
  // Every open chat takes it; a closed chat takes no command, as with /pending.
  expect(action.when({}, {} as never)).toBe(true);
  expect(action.when({ closed: true }, {} as never)).toBe(false);
  expect(
    action.why?.({ id: "C-1", type: "chat", data: { closed: true }, version: 1, cause: "test", at: 0 }, {} as never),
  ).toBe("C-1 is closed; it takes no commands");
});

test("/usage finds a subscription set up on the machine before its page was opened", async () => {
  const store = memoryStore();
  const state = { available: true, snapshot: { windows: [{ label: "5h", usedPercent: 40 }] } as Snapshot, reads: 0 };
  const plugin = createUsagePlugin({ sources: [fakeSource("a", state)], env: () => envWith(), now: () => 1_000 });
  const ctx = { store, settings: {} } as never;
  expect(await usageActionOf(plugin).run(ctx, {})).toBe(`${USAGE_HEADER}\n**Fake a**\n5h 60%`);
  expect(state.reads).toBe(1);
  expect((await store.get(SUBSCRIPTION_TYPE, "a"))?.data.windows).toEqual([{ label: "5h", usedPercent: 40 }]);
});

test("/usage says each subscription's state and what is left, reading a stale one first", async () => {
  const store = memoryStore();
  const stateA = { available: true, snapshot: { windows: [{ label: "5h", usedPercent: 40 }] } as Snapshot, reads: 0 };
  const stateB = {
    available: true,
    snapshot: { plan: "plus", windows: [{ label: "7d", group: "Gemini Models", usedPercent: 67 }] } as Snapshot,
    reads: 0,
  };
  let now = 1_000_000;
  const plugin = createUsagePlugin({
    sources: [fakeSource("a", stateA), fakeSource("b", stateB)],
    env: () => envWith(),
    now: () => now,
  });
  // Written b then a: the Usage section lists them by id, and so does /usage.
  await store.put(
    SUBSCRIPTION_TYPE,
    "b",
    subscriptionData("Fake b", { windows: [{ label: "7d", usedPercent: 10 }] }, now - 120_000),
    "test",
  );
  await store.put(
    SUBSCRIPTION_TYPE,
    "a",
    subscriptionData("Fake a", { windows: [{ label: "5h", usedPercent: 10 }] }, now - 120_000),
    "test",
  );
  const action = usageActionOf(plugin);
  // The action's context has no harness and no runs: answering makes no model call.
  const ctx = { store, settings: {} } as never;
  expect(await action.run(ctx, {})).toBe(
    `${USAGE_HEADER}\n**Fake a**\n5h 60%\n**Fake b**\nGemini Models · 7d 33%`,
  );
  expect([stateA.reads, stateB.reads]).toEqual([1, 1]);

  // A reading younger than the reuse window is shown again, as opening the page does.
  now += 30_000;
  expect(await action.run(ctx, {})).toContain("**Fake a**\n5h 60%");
  expect([stateA.reads, stateB.reads]).toEqual([1, 1]);

  // Older than it, each subscription is read again before the answer.
  now += 31_000;
  stateA.snapshot = { windows: [{ label: "5h", usedPercent: 100, limited: true }] };
  expect(await action.run(ctx, {})).toBe(
    `${USAGE_HEADER}\n**Fake a**\n5h 0%\n**Fake b**\nGemini Models · 7d 33%`,
  );
  expect([stateA.reads, stateB.reads]).toEqual([2, 2]);
});

test("/usage shows one failed source as unknown with its reason and keeps the others", async () => {
  const store = memoryStore();
  await store.put(SUBSCRIPTION_TYPE, "a", subscriptionData("Fake a", { windows: [{ label: "5h", usedPercent: 10 }] }), "test");
  await store.put(SUBSCRIPTION_TYPE, "b", subscriptionData("Fake b", { windows: [{ label: "5h", usedPercent: 10 }] }), "test");
  const signedOut: Source = {
    id: "a",
    title: "Fake a",
    available: () => Promise.resolve(true),
    read: () => Promise.resolve({ windows: [], error: "not signed in" }),
  };
  const down: Source = {
    id: "b",
    title: "Fake b",
    available: () => Promise.resolve(true),
    read: () => Promise.reject(new Error("the provider is down")),
  };
  expect(await usageReport(store, envWith(), 0, [signedOut, down])).toBe(
    `${USAGE_HEADER}\n**Fake a**\nnot signed in\n**Fake b**\nthe provider is down`,
  );
});

test("one block puts a group's windows on one line, shortest first, and a low window says when it resets", () => {
  const now = Date.parse("2026-12-16T20:52:00Z");
  const reset = now + (2 * 60 + 10) * 60_000;
  const snapshot: Snapshot = {
    windows: [
      { label: "7d", group: "Gemini Models", usedPercent: 14 },
      { label: "30d", group: "Gemini Models", usedPercent: 20 },
      { label: "5h", group: "Gemini Models", usedPercent: 4 },
      { label: "7d", group: "Claude and GPT", usedPercent: 90, resetsAt: reset },
      { label: "5h", group: "Claude and GPT", usedPercent: 100, limited: true, resetsAt: reset },
      { label: "30d", usedPercent: 5 },
    ],
  };
  expect(usageBlock("Antigravity", snapshot, now)).toBe(
    [
      "**Antigravity**",
      "Gemini Models · 5h 96% · 7d 86% · 30d 80%",
      "Claude and GPT · 5h 0% (resets in 2h 10m) · 7d 10% (resets in 2h 10m)",
      "30d 95%",
    ].join("\n"),
  );

  // A reset that has passed is shown in the reader's own time.
  const passed = now - 60_000;
  const date = new Date(passed);
  const pad = (value: number): string => String(value).padStart(2, "0");
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  expect(
    usageBlock("Codex", { windows: [{ label: "5h", usedPercent: 95, resetsAt: passed }] }, now),
  ).toBe(`**Codex**\n5h 5% (resets ${local})`);

  // Claude can call a window exhausted before its share reaches 100%: it is
  // still nothing left, and its reset is still shown.
  expect(
    usageBlock("Claude", { windows: [{ label: "7d", usedPercent: 80, limited: true, resetsAt: reset }] }, now),
  ).toBe("**Claude**\n7d 0% (resets in 2h 10m)");
});

test("a subscription with no reading says so, and one that could not be read says why", () => {
  expect(usageBlock("Claude", undefined, 0)).toBe("**Claude**\nNo reading yet.");
  expect(usageBlock("Claude", { windows: [] }, 0)).toBe("**Claude**\nNo reading yet.");
  expect(usageBlock("Claude", { windows: [], error: "   " }, 0)).toBe("**Claude**\nNo reading yet.");
  expect(usageBlock("Claude", { windows: [], error: "not signed in" }, 0)).toBe("**Claude**\nnot signed in");
});

test("/usage says so in one line when no subscription is set up", async () => {
  expect(await usageReport(memoryStore(), envWith(), 0, [])).toBe(NO_SUBSCRIPTION);
  expect(NO_SUBSCRIPTION).toBe("No model subscription is set up on this machine.");
  expect(NO_SUBSCRIPTION.split("\n")).toHaveLength(1);
});
