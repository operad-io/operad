import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_HTTP_TOKEN_LABEL,
  DEFAULT_KEEP_ALIVE_MS,
  SqlitePluginStore,
  MemoryPluginStore,
  createViews,
  listenAddressKind,
  loadPluginRegistry,
  openConfigLog,
  readConfig,
  readHttpToken,
  rotateHttpToken,
  startHttpServer,
  attachmentUrl,
  storedType,
  UploadMissingError,
  Uploads,
  storeRootOf,
  validateListenAddresses,
  type HttpServerHandle,
  type LogBackend,
  type PluginRegistry,
  type ViewEvent,
  type Views,
} from "../../src/index.ts";
import { EventHub, eventResponse, HttpStopError } from "../../src/http/server.ts";
import { networkInterfaces } from "node:os";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const pluginPath = fileURLToPath(
  new URL("../fixtures/plugins/http.ts", import.meta.url),
);

interface Harness {
  /** What the server logged. */
  readonly logs: string[];
  readonly root: string;
  readonly home: string;
  readonly storeRoot: string;
  readonly store: MemoryPluginStore | SqlitePluginStore;
  readonly log: LogBackend;
  readonly registry: PluginRegistry;
  readonly views: Views;
  readonly server: HttpServerHandle;
  readonly base: string;
  readonly token: string;
  close(): Promise<void>;
}

interface HarnessOptions {
  readonly memory?: boolean;
  readonly maxEventIds?: number;
  readonly keepAliveMs?: number;
  readonly tokenCheckMs?: number;
  readonly loadTimeoutMs?: number;
  /** The addresses the server listens on; default one loopback address. */
  readonly listen?: readonly string[];
  /** Written to `<home>/keys.json` before the plugins load. */
  readonly userKeys?: Record<string, string>;
}

/** A private IPv4 address of this machine, when it has one. */
function privateAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && !entry.internal && /^(10\.|192\.168\.)/.test(entry.address)) {
        return entry.address;
      }
    }
  }
  return undefined;
}

async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: [pluginPath],
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
      http: { enabled: true, port: 0, listen: ["127.0.0.1"] },
    }),
  );
  if (options.userKeys !== undefined) {
    writeFileSync(join(home, "keys.json"), JSON.stringify(options.userKeys));
  }
  const config = await readConfig(home);
  const storeRoot = storeRootOf(config);
  const store =
    options.memory === false
      ? new SqlitePluginStore({ root: storeRoot })
      : new MemoryPluginStore({ root: storeRoot });
  const log = openConfigLog(config);
  const registry = await loadPluginRegistry({ home, store });
  const logs: string[] = [];
  const views = createViews({
    registry,
    store,
    log,
    loadTimeoutMs: options.loadTimeoutMs ?? 200,
    onLog: (message) => logs.push(message),
  });
  const server = await startHttpServer({
    home,
    config: { enabled: true, port: 0, listen: options.listen ?? ["127.0.0.1"] },
    views,
    log,
    registry,
    ...(options.maxEventIds === undefined
      ? {}
      : { maxEventIds: options.maxEventIds }),
    ...(options.keepAliveMs === undefined
      ? {}
      : { keepAliveMs: options.keepAliveMs }),
    ...(options.tokenCheckMs === undefined
      ? {}
      : { tokenCheckMs: options.tokenCheckMs }),
    onLog: (message) => logs.push(message),
  });
  const token = await readHttpToken(home);
  if (token === undefined) throw new Error("the server created no token");
  const base = server.urls[0];
  if (base === undefined) throw new Error("the server bound no port");

  return {
    logs,
    root,
    home,
    storeRoot,
    store,
    log,
    registry,
    views,
    server,
    base,
    token: token.token,
    async close() {
      await server.stop();
      views.close();
      await log.close();
    },
  };
}

function authHeaders(
  h: Harness,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { authorization: `Bearer ${h.token}`, ...extra };
}

function api(
  h: Harness,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${h.base}${path}`, {
    ...init,
    headers: authHeaders(h, (init.headers as Record<string, string>) ?? {}),
  });
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

interface SseEvent {
  readonly id?: string;
  readonly event?: string;
  readonly data: string;
}

function parseSseBlock(block: string): SseEvent | undefined {
  if (block.trimStart().startsWith(":")) return undefined;
  let id: string | undefined;
  let event: string | undefined;
  let data = "";
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon);
    const value = line.slice(colon + 1).replace(/^ /, "");
    if (field === "id") id = value;
    else if (field === "event") event = value;
    else if (field === "data") data = data.length === 0 ? value : `${data}\n${value}`;
  }
  return id === undefined && event === undefined && data === ""
    ? undefined
    : {
        ...(id === undefined ? {} : { id }),
        ...(event === undefined ? {} : { event }),
        data,
      };
}

interface SseReader {
  next(count?: number): Promise<SseEvent[]>;
  cancel(): Promise<void>;
}

/** One reader over one event stream, so a test can read only what it wants. */
function openSse(response: Response, timeoutMs = 5_000): SseReader {
  const body = response.body;
  if (body === null) throw new Error("the event stream has no body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const timer = setTimeout(() => {
    void reader.cancel();
  }, timeoutMs);

  const next = async (count = 1): Promise<SseEvent[]> => {
    const events: SseEvent[] = [];
    while (events.length < count) {
      for (;;) {
        const at = buffer.indexOf("\n\n");
        if (at < 0) break;
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const event = parseSseBlock(block);
        if (event !== undefined) events.push(event);
      }
      if (events.length >= count) break;
      const read = await reader.read();
      if (read.done) break;
      buffer += decoder.decode(read.value, { stream: true });
    }
    if (events.length < count) {
      throw new Error(`expected ${count} events, saw ${events.length}`);
    }
    return events;
  };

  return {
    next,
    async cancel() {
      clearTimeout(timer);
      await reader.cancel().catch(() => undefined);
    },
  };
}

async function readSse(
  response: Response,
  count: number,
  timeoutMs = 5_000,
): Promise<SseEvent[]> {
  const reader = openSse(response, timeoutMs);
  try {
    return await reader.next(count);
  } finally {
    await reader.cancel();
  }
}

async function readKeepAlive(response: Response, timeoutMs = 5_000): Promise<boolean> {
  const body = response.body;
  if (body === null) throw new Error("the event stream has no body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const timer = setTimeout(() => {
    void reader.cancel();
  }, timeoutMs);
  try {
    for (;;) {
      const read = await reader.read();
      if (read.done) return false;
      if (decoder.decode(read.value, { stream: true }).includes(": keep-alive")) {
        return true;
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
}

function openStream(
  h: Harness,
  headers: Record<string, string> = {},
  base = h.base,
): { readonly response: Promise<Response>; readonly abort: () => void } {
  const controller = new AbortController();
  return {
    response: fetch(`${base}/v1/events`, {
      headers: authHeaders(h, headers),
      signal: controller.signal,
    }),
    abort: () => controller.abort(),
  };
}

/** Reads until the stream ends; false when it stayed open past the timeout. */
async function readUntilDone(
  response: Response,
  timeoutMs = 5_000,
): Promise<boolean> {
  const body = response.body;
  if (body === null) throw new Error("the event stream has no body");
  const reader = body.getReader();
  const timer = new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), timeoutMs);
  });
  const drained = (async (): Promise<boolean> => {
    for (;;) {
      const read = await reader.read();
      if (read.done) return true;
    }
  })();
  const ended = await Promise.race([drained, timer]);
  if (!ended) await reader.cancel().catch(() => undefined);
  return ended;
}

type PushedTail = Pick<ViewEvent, "type" | "section" | "tail" | "status">;

type SourceItem =
  | { readonly kind: "event"; readonly id: string; readonly tail?: PushedTail }
  | { readonly kind: "error"; readonly error: Error }
  | { readonly kind: "end" };

/** An event source a test can push to, fail or end, and reopen like the hub does. */
class ControlledSource {
  private readonly items: SourceItem[] = [];
  private waiter: (() => void) | undefined;
  private openCount = 0;
  private readonly openedWaiters = new Set<{
    readonly count: number;
    readonly resolve: () => void;
  }>();

  readonly source = (): AsyncIterable<ViewEvent> => {
    this.openCount += 1;
    this.settleOpened();
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<ViewEvent> => ({
        next: () => this.next(),
        return: async () => {
          this.items.push({ kind: "end" });
          this.wake();
          return { done: true, value: undefined };
        },
      }),
    };
  };

  push(id: string, tail?: PushedTail): void {
    this.items.push({ kind: "event", id, ...(tail === undefined ? {} : { tail }) });
    this.wake();
  }

  fail(error: Error): void {
    this.items.push({ kind: "error", error });
    this.wake();
  }

  end(): void {
    this.items.push({ kind: "end" });
    this.wake();
  }

  waitForOpens(count: number): Promise<void> {
    if (this.openCount >= count) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.openedWaiters.add({ count, resolve });
    });
  }

  private settleOpened(): void {
    for (const waiter of [...this.openedWaiters]) {
      if (this.openCount < waiter.count) continue;
      this.openedWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  private async next(): Promise<IteratorResult<ViewEvent>> {
    while (this.items.length === 0) {
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
    const item = this.items.shift();
    if (item === undefined) return { done: true, value: undefined };
    if (item.kind === "error") throw item.error;
    if (item.kind === "end") return { done: true, value: undefined };
    return { done: false, value: { id: item.id, ...(item.tail ?? {}) } };
  }

  private wake(): void {
    const resume = this.waiter;
    this.waiter = undefined;
    resume?.();
  }
}

function hubStream(hub: EventHub, lastId?: string): Response {
  const headers: Record<string, string> =
    lastId === undefined ? {} : { "last-event-id": lastId };
  return eventResponse(
    new Request("http://localhost/v1/events", { headers }),
    hub,
    DEFAULT_KEEP_ALIVE_MS,
    100,
    "a-token",
    () => () => undefined,
  );
}

function seed(h: Harness, id: string, data: Record<string, unknown>): void {
  h.store.put("item", id, data, "seed");
}

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

describe("http server", () => {
  test("GET /v1/keys lists the plugin defaults and the person's overrides", async () => {
    const plain = await makeHarness();
    try {
      const response = await api(plain, "/v1/keys");
      expect(response.status).toBe(200);
      expect(await json(response)).toEqual({
        keys: [{ key: "m", action: "webtest:approve", source: "plugin" }],
      });
    } finally {
      await plain.close();
    }
    const custom = await makeHarness({ userKeys: { m: "webtest:drop", x: "webtest:approve" } });
    try {
      const body = await json(await api(custom, "/v1/keys"));
      expect(body.keys).toEqual([
        { key: "m", action: "webtest:drop", source: "user" },
        { key: "x", action: "webtest:approve", source: "user" },
      ]);
    } finally {
      await custom.close();
    }
  });

  test("refuses a missing, a wrong and a rotated token", async () => {
    const h = await makeHarness();
    try {
      const missing = await fetch(`${h.base}/v1/types`);
      expect(missing.status).toBe(401);

      const wrong = await fetch(`${h.base}/v1/types`, {
        headers: { authorization: "Bearer not-the-token" },
      });
      expect(wrong.status).toBe(401);

      const good = await api(h, "/v1/types");
      expect(good.status).toBe(200);

      await rotateHttpToken(h.home);
      const old = await api(h, "/v1/types");
      expect(old.status).toBe(401);

      const fresh = await readHttpToken(h.home);
      expect(fresh).toBeDefined();
      if (fresh === undefined) return;
      const next = await fetch(`${h.base}/v1/types`, {
        headers: { authorization: `Bearer ${fresh.token}` },
      });
      expect(next.status).toBe(200);
      expect(fresh.token).not.toBe(h.token);

      const secrets = join(h.home, "secrets");
      expect(statSync(secrets).mode & 0o777).toBe(0o700);
      expect(statSync(join(secrets, "http.json")).mode & 0o777).toBe(0o600);
    } finally {
      await h.close();
    }
  });

  test("classifies every listen address class and refuses a wildcard", () => {
    for (const address of [
      "127.0.0.1",
      "127.10.20.30",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.10.2",
      "100.64.0.1",
      "100.127.255.255",
      "::1",
      "fe80::1",
      "fd7a:115c:a1e0::1",
    ]) {
      expect(listenAddressKind(address)).toBeDefined();
    }
    for (const address of [
      "8.8.8.8",
      "172.32.0.1",
      "100.128.0.1",
      "192.169.0.1",
      "fc00::1",
      "fd7a:115c:a1e1::1",
      "2001:db8::1",
    ]) {
      expect(listenAddressKind(address)).toBeUndefined();
    }

    expect(() => validateListenAddresses([])).toThrow(/at least one/);
    expect(() => validateListenAddresses(["not-an-ip"])).toThrow(/not-an-ip/);
    expect(() => validateListenAddresses(["10.0.0.1", "8.8.8.8"])).toThrow(
      /8\.8\.8\.8/,
    );
    expect(() => validateListenAddresses(["0.0.0.0"])).toThrow(/wildcard/);
    expect(() => validateListenAddresses(["0.0.0.0"])).toThrow(/0\.0\.0\.0/);
    expect(() => validateListenAddresses(["::"])).toThrow(/wildcard/);
    expect(() => validateListenAddresses(["::"])).toThrow(/::/);
  });

  test("lists types and objects, gets one object, and pages a section", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new", note: "$1" });
      seed(h, "two", { title: "Second", state: "open" });

      const types = await api(h, "/v1/types");
      expect(types.status).toBe(200);
      expect(await json(types)).toEqual({
        types: [{ type: "item", title: "Item", plugin: "webtest", parents: ["item"] }],
      });

      const list = await api(h, "/v1/objects?type=item");
      expect(list.status).toBe(200);
      const page = await json(list);
      const rows = page.rows as { id: string; title: string; note?: string }[];
      expect(rows.map((row) => row.id)).toEqual(["one", "two"]);
      expect(rows[0]?.note).toBe("$1");

      const unknown = await api(h, "/v1/objects?type=absent");
      expect(unknown.status).toBe(404);
      expect((await json(unknown)).error).toEqual({
        kind: "type-not-loaded",
        message: "no loaded plugin shows absent objects",
      });

      const unknownFiltered = await api(h, "/v1/objects?type=absent&filter=all");
      expect(unknownFiltered.status).toBe(404);
      expect((await json(unknownFiltered)).error).toEqual({
        kind: "type-not-loaded",
        message: "no loaded plugin shows absent objects",
      });

      const noFilters = await api(h, "/v1/objects?type=item&filter=all");
      expect(noFilters.status).toBe(400);
      expect((await json(noFilters)).error).toEqual({
        kind: "filter",
        message: 'type "item": this type has no filters',
      });

      const one = await api(h, "/v1/objects/one");
      expect(one.status).toBe(200);
      const object = await json(one);
      expect(object.type).toBe("item");
      const sections = object.sections as { id: string }[];
      expect(sections.map((section) => section.id)).toContain("info");
      expect(sections.at(-1)?.id).toBe("history");
      const actions = object.actions as {
        name: string;
        confirm: boolean;
        args?: unknown;
      }[];
      const approve = actions.find((action) => action.name === "webtest:approve");
      expect(approve?.confirm).toBe(false);
      expect(approve?.args).toBeDefined();
      const drop = actions.find((action) => action.name === "webtest:drop");
      expect(drop?.confirm).toBe(true);
      expect(actions.some((action) => action.name === "webtest:hidden")).toBe(
        false,
      );

      const first = await api(h, "/v1/objects/one/sections/pages");
      expect(first.status).toBe(200);
      expect(await json(first)).toEqual({
        markdown: "page one",
        next: "two",
        pages: [{ label: "one" }, { label: "two", cursor: "two" }],
      });

      const second = await api(
        h,
        "/v1/objects/one/sections/pages?cursor=two",
      );
      expect(await json(second)).toEqual({ markdown: "page two" });

      const info = await api(h, "/v1/objects/one/sections/info?full=true");
      expect((await json(info)).markdown).toBe("# Item\n\nSome **text**.");

      const live = await api(h, "/v1/objects/one/sections/live");
      const liveBody = await json(live);
      expect(liveBody).toMatchObject({
        markdown: "line 1",
        tail: "tail 1",
        status: { text: "Thinking", since: 1_700_000_000_000 },
      });
      expect(typeof liveBody.mark).toBe("string");
      const delta = await api(
        h,
        `/v1/objects/one/sections/live?after=${encodeURIComponent(String(liveBody.mark))}`,
      );
      expect(await json(delta)).toMatchObject({
        markdown: "line 2",
        tail: "tail 2",
        status: { text: "Thinking", since: 1_700_000_000_000 },
        delta: true,
      });
      const badMark = await api(h, "/v1/objects/one/sections/live?after=nope");
      expect(badMark.status).toBe(400);

      const history = await api(h, "/v1/objects/one/sections/history");
      expect(history.status).toBe(200);
      expect(String((await json(history)).markdown)).toContain("No history");

      const missing = await api(h, "/v1/objects/missing");
      expect(missing.status).toBe(404);

      const missingSection = await api(h, "/v1/objects/one/sections/absent");
      expect(missingSection.status).toBe(404);
      expect((await json(missingSection)).error).toMatchObject({
        kind: "section",
      });

      const slow = await makeHarness({ loadTimeoutMs: 20 });
      try {
        seed(slow, "one", { title: "First", state: "new" });
        const hang = await api(slow, "/v1/objects/one/sections/hang");
        expect(hang.status).toBe(504);
        expect((await json(hang)).error).toMatchObject({ kind: "timeout" });
      } finally {
        await slow.close();
      }

      const badCursor = await api(h, "/v1/objects?type=item&cursor=nope");
      expect(badCursor.status).toBe(400);
    } finally {
      await h.close();
    }
  });

  test("the actor carries the client named in x-operad-client; a missing or odd value is http", async () => {
    const h = await makeHarness();
    try {
      const via: (string | undefined)[] = ["ios", "tui", undefined, "Not A Word", "x".repeat(40)];
      const seen: string[] = [];
      for (const [index, name] of via.entries()) {
        seed(h, `c${index}`, { title: "C", state: "new" });
        const res = await api(h, "/v1/act", {
          method: "POST",
          headers: authHeaders(h, {
            "content-type": "application/json",
            ...(name === undefined ? {} : { "x-operad-client": name }),
          }),
          body: JSON.stringify({ action: "webtest:approve", id: `item:c${index}`, note: "n" }),
        });
        expect(res.status).toBe(200);
      }
      for (const fact of h.store.facts().filter((f) => f.type === "action_invoked")) {
        seen.push((fact.data.actor as { via: string }).via);
      }
      expect(seen).toEqual(["ios", "tui", "http", "http", "http"]);
    } finally {
      await h.close();
    }
  });

  test("acts with a note, refuses without one, and needs confirmed for a confirm action", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });

      const noNote = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:approve", id: "item:one" }),
      });
      expect(noNote.status).toBe(400);
      expect((await json(noNote)).error).toMatchObject({ kind: "note" });

      const approve = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "webtest:approve",
          id: "item:one",
          note: "looks good",
        }),
      });
      expect(approve.status).toBe(200);
      const run = await json(approve);
      expect(run.name).toBe("webtest:approve");
      expect(h.store.get("item", "one")?.data.approvedNote).toBe("looks good");
      expect(h.store.get("item", "one")?.data.approvedBy).toBe(
        DEFAULT_HTTP_TOKEN_LABEL,
      );

      const actor = h.store
        .facts()
        .find((fact) => fact.type === "action_invoked");
      expect(actor?.data.actor).toEqual({
        via: "http",
        id: DEFAULT_HTTP_TOKEN_LABEL,
      });

      const again = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "webtest:approve",
          id: "item:one",
          note: "again",
        }),
      });
      expect(again.status).toBe(409);
      expect((await json(again)).error).toMatchObject({
        kind: "not-available",
      });

      const hidden = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:hidden", id: "item:one" }),
      });
      expect(hidden.status).toBe(409);

      const refused = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:fail", id: "item:one" }),
      });
      expect(refused.status).toBe(422);
      expect((await json(refused)).error).toMatchObject({
        kind: "refused",
        message: "the plugin refused",
      });
      // The status is for the log; the body's message is the line itself.
      expect(h.logs.some((line) => line.includes("(422)") && line.includes("the plugin refused"))).toBe(true);

      const unknown = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "nobody:nothing", id: "item:one" }),
      });
      expect(unknown.status).toBe(404);
      expect((await json(unknown)).error).toMatchObject({ kind: "action" });
      // A refusal the views make is logged with its status too.
      expect(h.logs.some((line) => line.includes("(404)") && line.includes("nobody:nothing"))).toBe(true);

      const badJson = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      });
      expect(badJson.status).toBe(400);

      const dropRefused = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:drop", id: "item:one" }),
      });
      expect(dropRefused.status).toBe(409);
      const confirmError = (await json(dropRefused)).error as {
        kind: string;
        message: string;
      };
      expect(confirmError.kind).toBe("confirm");
      expect(confirmError.message).toContain("webtest:drop");
      expect(confirmError.message).toContain('"confirmed": true');
      expect(confirmError.message).not.toContain("--yes");

      const drop = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "webtest:drop",
          id: "item:one",
          confirmed: true,
        }),
      });
      expect(drop.status).toBe(200);
      expect(h.store.get("item", "one")?.data.dropped).toBe(true);
    } finally {
      await h.close();
    }
  });

  test("answers a wait whose choices are actions through the action, keeping its note", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      const run = await h.log.startRun("demo-flow", "item:one");
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:1",
            step: "ask",
            prompt: "Approve?",
            choices: ["approve"],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);

      const noNote = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: run.runId,
          waitId: "wait:1",
          choice: "approve",
        }),
      });
      expect(noNote.status).toBe(400);
      expect((await json(noNote)).error).toMatchObject({ kind: "note" });
      expect(h.store.get("item", "one")?.data.approved).not.toBe(true);

      const answered = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: run.runId,
          waitId: "wait:1",
          choice: "approve",
          note: "looks good",
        }),
      });
      expect(answered.status).toBe(200);
      expect(h.store.get("item", "one")?.data).toMatchObject({
        approved: true,
        state: "approved",
        approvedNote: "looks good",
      });
    } finally {
      await h.close();
    }
  });

  test("a form is answered through /v1/answer with one answer per question", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      const run = await h.log.startRun("demo-flow", "item:one");
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:form",
            step: "ask",
            prompt: "How should it load?",
            choices: ["Built-in", "Dynamic"],
            questions: [
              {
                id: "loader",
                text: "How should it load?",
                choices: [{ label: "Built-in" }, { label: "Dynamic" }],
              },
            ],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);

      const refused = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: run.runId,
          waitId: "wait:form",
          answers: [{ id: "loader", choices: ["From the network"] }],
        }),
      });
      expect(refused.status).toBe(409);
      expect((await json(refused)).error).toMatchObject({ kind: "not-available" });

      const answered = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId: run.runId,
          waitId: "wait:form",
          answers: [{ id: "loader", choices: ["Dynamic"] }],
        }),
      });
      expect(answered.status).toBe(200);
    } finally {
      await h.close();
    }
  });

  test("a form is answered as a form even when a label names an action", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      const run = await h.log.startRun("demo-flow", "item:one");
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:drop",
            step: "ask",
            prompt: "Drop it?",
            choices: ["drop"],
            questions: [{ id: "drop", text: "Drop it?", choices: [{ label: "drop" }] }],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);
      const answered = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: run.runId, waitId: "wait:drop", choice: "drop" }),
      });
      expect(answered.status).toBe(200);
      // The label is an answer to the form, never the action of the same name.
      expect(h.store.get("item", "one")?.data.dropped).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  test("a plain choice is refused for a form of several questions, and the item stays pending", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      const run = await h.log.startRun("demo-flow", "item:one");
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:two",
            step: "ask",
            prompt: "How should it load?\n\nWhat name?",
            choices: [],
            questions: [
              {
                id: "loader",
                text: "How should it load?",
                choices: [{ label: "Built-in" }, { label: "Dynamic" }],
              },
              { id: "name", text: "What name?", freeText: true },
            ],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);

      const refused = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: run.runId, waitId: "wait:two", choice: "Built-in" }),
      });
      expect(refused.status).toBe(409);
      expect((await json(refused)).error).toMatchObject({ kind: "not-available" });

      // Nothing was recorded: the same item is still the one waiting.
      const pending = (await (await api(h, "/v1/pending")).json()) as { runId: string; waitId?: string }[];
      expect(pending.find((item) => item.runId === run.runId)?.waitId).toBe("wait:two");
    } finally {
      await h.close();
    }
  });

  test("a choice for a wait with no choices is refused and records nothing", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      const run = await h.log.startRun("demo-flow", "item:one");
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:none",
            step: "ask",
            prompt: "Say anything?",
            choices: [],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);

      const refused = await api(h, "/v1/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: run.runId, waitId: "wait:none", choice: "anything" }),
      });
      expect(refused.status).toBe(409);
      expect((await json(refused)).error).toMatchObject({ kind: "not-available" });

      // Nothing was recorded: the same item is still the one waiting.
      const pending = (await (await api(h, "/v1/pending")).json()) as { runId: string; waitId?: string }[];
      expect(pending.find((item) => item.runId === run.runId)?.waitId).toBe("wait:none");
    } finally {
      await h.close();
    }
  });

  test("an action's opens passes through /v1/act when it names an existing object, and is dropped with a log line when not", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      seed(h, "two", { title: "Second", state: "new" });
      const make = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const response = await api(h, "/v1/act", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "webtest:make", id: "item:one", args }),
        });
        expect(response.status).toBe(200);
        return json(response);
      };
      const named = await make({ opens: "item:two" });
      expect(named.value).toBe("made it");
      expect(named.opens).toBe("item:two");

      // A short id that resolves to a scoped object (`item:repo/scoped`) is passed
      // on as the plugin wrote it, not rewritten to the stored id.
      seed(h, "repo/scoped", { title: "Scoped", state: "new" });
      const bare = await make({ opens: "item:scoped" });
      expect(bare.opens).toBe("item:scoped");

      const missing = await make({ opens: "item:nope" });
      expect(missing.value).toBe("made it");
      expect("opens" in missing).toBe(false);
      expect(h.logs.some((line) => line.includes("item:nope") && line.includes("not passed on"))).toBe(true);

      const plain = await make({});
      expect(plain.value).toBe("made nothing");
      expect("opens" in plain).toBe(false);
    } finally {
      await h.close();
    }
  });

  test("GET and POST /v1/settings list, change and refuse settings", async () => {
    const h = await makeHarness();
    try {
      // a config that keys its plugins by name, as a person's has
      writeFileSync(
        join(h.home, "config.json"),
        JSON.stringify({ plugins: { webtest: { module: pluginPath } }, keep: { me: 1 } }),
      );
      const post = (body: unknown): Promise<Response> =>
        api(h, "/v1/settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const listed = (await json(await api(h, "/v1/settings?scope=global"))).settings as {
        name: string;
        value?: unknown;
        title?: string;
        editable: boolean;
      }[];
      expect(listed.map((item) => item.name)).toEqual([
        "webtest.limit",
        "webtest.mode",
        "webtest.fixed",
        "webtest.entries",
        "webtest.strict",
      ]);
      expect(listed[0]?.value).toBe(2);
      expect(listed[0]?.title).toBe("Items at once");

      const changed = await post({ name: "webtest.limit", value: 5 });
      expect(changed.status).toBe(200);
      expect(await json(changed)).toMatchObject({ name: "webtest.limit", value: 5 });
      const file = JSON.parse(readFileSync(join(h.home, "config.json"), "utf8"));
      expect(file.plugins.webtest).toEqual({ module: pluginPath, settings: { limit: 5 } });
      expect(file.keep).toEqual({ me: 1 });

      const invalid = await post({ name: "webtest.limit", value: 0 });
      expect(invalid.status).toBe(422);
      expect(((await json(invalid)).error as { message: string }).message).toContain("at least 1");
      expect((await post({ name: "webtest.fixed", value: "y" })).status).toBe(409);
      expect((await post({ name: "webtest.nope", value: 1 })).status).toBe(404);
      const unconfirmed = await post({ name: "webtest.mode", value: "b" });
      expect(unconfirmed.status).toBe(409);
      expect((await json(unconfirmed)).error).toMatchObject({ kind: "confirm" });
      expect((await post({ name: "webtest.mode", value: "b", confirmed: true })).status).toBe(200);
      expect((await post({ value: 1 })).status).toBe(400);
      expect((await api(h, "/v1/settings", { method: "DELETE" })).status).toBe(405);
    } finally {
      await h.close();
    }
  });

  test("POST /v1/commands runs a plugin verb, and a missing verb or a refusal is named", async () => {
    const h = await makeHarness();
    try {
      const post = (body: unknown): Promise<Response> =>
        api(h, "/v1/commands", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const ran = await post({ plugin: "webtest", verb: "echo", args: ["one", "two"] });
      expect(ran.status).toBe(200);
      expect(await json(ran)).toEqual({
        plugin: "webtest",
        verb: "echo",
        value: { words: ["one", "two"], flows: 0 },
      });

      const missing = await post({ plugin: "webtest", verb: "nothing" });
      expect(missing.status).toBe(404);
      expect(((await json(missing)).error as { message: string }).message).toContain(
        'no loaded plugin "webtest" declares the verb "nothing"',
      );

      const refused = await post({ plugin: "webtest", verb: "refuse" });
      expect(refused.status).toBe(422);
      expect(((await json(refused)).error as { message: string }).message).toBe(
        "the command refused",
      );

      expect((await post({ plugin: "webtest" })).status).toBe(400);
      expect((await post({ plugin: "webtest", verb: "echo", args: [1] })).status).toBe(400);
      expect((await api(h, "/v1/commands")).status).toBe(405);
    } finally {
      await h.close();
    }
  });

  test("POST /v1/commands gives a command an empty input when the body has none, never the serve stdin", async () => {
    const h = await makeHarness();
    try {
      const post = async (body: unknown): Promise<unknown> =>
        (
          await json(
            await api(h, "/v1/commands", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          )
        ).value;
      expect(await post({ plugin: "webtest", verb: "input" })).toEqual({ input: "" });
      expect(await post({ plugin: "webtest", verb: "input", input: "text" })).toEqual({ input: "text" });
    } finally {
      await h.close();
    }
  });

  test("POST /v1/settings with a deeper name changes one entry and keeps a concurrent change", async () => {
    const h = await makeHarness();
    try {
      writeFileSync(
        join(h.home, "config.json"),
        JSON.stringify({
          plugins: { webtest: { module: pluginPath, settings: { entries: { a: { n: 1 }, b: { n: 2 } } } } },
        }),
      );
      const post = (body: unknown): Promise<Response> =>
        api(h, "/v1/settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const read = (): { entries: unknown } =>
        JSON.parse(readFileSync(join(h.home, "config.json"), "utf8")).plugins.webtest.settings;

      // another client changes `b` while this one changes `a`; both wait under
      // the same lock, so neither drops the other's entry.
      const [other, changed] = await Promise.all([
        post({ name: "webtest.entries.b.n", value: 9 }),
        post({ name: "webtest.entries.a", value: { n: 5 } }),
      ]);
      expect(other.status).toBe(200);
      expect(changed.status).toBe(200);
      expect(await json(changed)).toMatchObject({ name: "webtest.entries.a", value: { n: 5 } });
      expect(read().entries).toEqual({ a: { n: 5 }, b: { n: 9 } });

      const invalid = await post({ name: "webtest.entries.a.n", value: 0 });
      expect(invalid.status).toBe(422);
      expect((await post({ name: "webtest.entries.a.zzz", value: 1 })).status).toBe(404);
      const readOnly = await post({ name: "webtest.fixed.k", value: "y" });
      expect(readOnly.status).toBe(409);
      expect((await json(readOnly)).error).toMatchObject({ kind: "not-available" });
      for (const key of [
        "__proto__",
        "constructor",
        "prototype",
        "toString",
        "hasOwnProperty",
      ]) {
        expect((await post({ name: `webtest.entries.a.${key}`, value: {} })).status).toBe(404);
      }
      for (const key of ["toString", "hasOwnProperty"]) {
        expect((await post({ name: `webtest.strict.${key}`, value: 1 })).status).toBe(404);
      }
      expect(Object.prototype.hasOwnProperty.call({}, "n")).toBe(false);
      expect(({} as Record<string, unknown>).n).toBeUndefined();
      expect(read().entries).toEqual({ a: { n: 5 }, b: { n: 9 } });

      expect((await post({ name: "webtest.entries.b", value: null })).status).toBe(200);
      expect(read().entries).toEqual({ a: { n: 5 } });
    } finally {
      await h.close();
    }
  });

  test("accepts an act body without an id and lets the views name the missing object", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });

      const missing = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:approve" }),
      });
      expect(missing.status).toBe(404);
      const missingError = (await json(missing)).error as {
        kind: string;
        message: string;
      };
      expect(missingError.kind).toBe("not-found");
      expect(missingError.message).toContain("object id");
      expect(h.store.get("item", "one")?.data.approved).toBeUndefined();

      const unknown = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "nobody:nothing" }),
      });
      expect(unknown.status).toBe(404);
      expect((await json(unknown)).error).toMatchObject({ kind: "action" });
    } finally {
      await h.close();
    }
  });

  test("streams changes, resumes from Last-Event-ID and resets an old id", async () => {
    const h = await makeHarness();
    try {
      const first = openStream(h);
      const stream = await first.response;
      expect(stream.status).toBe(200);
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      seed(h, "alpha", { title: "Alpha", state: "new" });
      const [event] = await readSse(stream, 1);
      const firstId = event?.id;
      expect(firstId).toMatch(/^[0-9a-f]+-1$/);
      expect(event?.data).toBe(JSON.stringify({ id: "alpha" }));
      first.abort();
      if (firstId === undefined) return;

      // The next two changes happen while no client is attached.
      seed(h, "beta", { title: "Beta", state: "new" });
      seed(h, "gamma", { title: "Gamma", state: "new" });

      const second = openStream(h, { "last-event-id": firstId });
      const missed = await readSse(await second.response, 2);
      expect(missed.map((item) => item.data)).toEqual([
        JSON.stringify({ id: "beta" }),
        JSON.stringify({ id: "gamma" }),
      ]);
      second.abort();

      const small = await makeHarness({ maxEventIds: 2 });
      try {
        const window = openStream(small);
        const events = openSse(await window.response);
        const ids: string[] = [];
        for (const id of ["a", "b", "c", "d"]) {
          seed(small, id, { title: id, state: "new" });
          const [seen] = await events.next();
          if (seen?.id !== undefined) ids.push(seen.id);
        }
        expect(ids.map((id) => id.split("-")[1])).toEqual([
          "1",
          "2",
          "3",
          "4",
        ]);
        await events.cancel();
        window.abort();

        const oldId = ids[0];
        expect(oldId).toBeDefined();
        if (oldId === undefined) return;
        const reset = openStream(small, { "last-event-id": oldId });
        const [resetEvent] = await readSse(await reset.response, 1);
        expect(resetEvent?.event).toBe("reset");
        expect(resetEvent?.data).toBe("{}");
        reset.abort();
      } finally {
        await small.close();
      }
    } finally {
      await h.close();
    }
  });

  test("a Last-Event-ID from an earlier serve gets one reset", async () => {
    const h = await makeHarness();
    let restarted: HttpServerHandle | undefined;
    try {
      const first = openStream(h);
      const firstResponse = await first.response;
      seed(h, "alpha", { title: "Alpha", state: "new" });
      const [event] = await readSse(firstResponse, 1);
      first.abort();
      const oldId = event?.id;
      expect(oldId).toBeDefined();
      if (oldId === undefined) return;

      await h.server.stop();
      restarted = await startHttpServer({
        home: h.home,
        config: { enabled: true, port: 0, listen: ["127.0.0.1"] },
        views: h.views,
        log: h.log,
        registry: h.registry,
        tokenCheckMs: 20,
        onLog: () => undefined,
      });
      const base = restarted.urls[0];
      if (base === undefined) throw new Error("the restarted server bound no port");

      // The new process has events of its own, so a numeric resume would look
      // valid and silently skip everything from the first process.
      const probe = openStream(h, {}, base);
      const probeSse = openSse(await probe.response);
      seed(h, "beta", { title: "Beta", state: "new" });
      seed(h, "gamma", { title: "Gamma", state: "new" });
      await probeSse.next(2);
      await probeSse.cancel();
      probe.abort();

      const resume = openStream(h, { "last-event-id": oldId }, base);
      const [reset] = await readSse(await resume.response, 1);
      expect(reset?.event).toBe("reset");
      expect(reset?.data).toBe("{}");
      resume.abort();
    } finally {
      if (restarted !== undefined) await restarted.stop();
      await h.close();
    }
  });

  test("reopens a source that throws, resets the open stream and lets a reconnect resume", async () => {
    const source = new ControlledSource();
    const logs: string[] = [];
    const hub = new EventHub(source.source, 10, (message) => logs.push(message), {
      wait: async () => undefined,
    });
    const connected = openSse(hubStream(hub));
    let resumed: SseReader | undefined;
    try {
      source.push("first");
      const [first] = await connected.next();
      const firstId = first?.id;
      expect(firstId).toBeDefined();
      if (firstId === undefined) return;

      source.fail(new Error("the source broke"));
      const [reset] = await connected.next();
      expect(reset?.event).toBe("reset");
      expect(reset?.data).toBe("{}");
      await source.waitForOpens(2);

      source.push("second");
      const [later] = await connected.next();
      expect(later?.data).toBe(JSON.stringify({ id: "second" }));

      // The break left a gap after `first`, so even with later events kept,
      // that old id cannot resume without missing what happened in between.
      resumed = openSse(hubStream(hub, firstId));
      const [resumeReset] = await resumed.next();
      expect(resumeReset?.event).toBe("reset");

      source.push("third");
      const [resumedLater] = await resumed.next();
      expect(resumedLater?.data).toBe(JSON.stringify({ id: "third" }));
      expect(logs.some((line) => line.includes("the source broke"))).toBe(true);
    } finally {
      await resumed?.cancel();
      await connected.cancel();
      hub.stop();
    }
  });

  test("reopens a source that ends early and keeps sending changes after the reset", async () => {
    const source = new ControlledSource();
    const logs: string[] = [];
    const hub = new EventHub(source.source, 10, (message) => logs.push(message), {
      wait: async () => undefined,
    });
    const connected = openSse(hubStream(hub));
    let resumed: SseReader | undefined;
    try {
      source.push("first");
      const [first] = await connected.next();
      const firstId = first?.id;
      expect(firstId).toBeDefined();
      if (firstId === undefined) return;

      source.end();
      const [reset] = await connected.next();
      expect(reset?.event).toBe("reset");
      await source.waitForOpens(2);

      source.push("second");
      const [later] = await connected.next();
      expect(later?.data).toBe(JSON.stringify({ id: "second" }));

      resumed = openSse(hubStream(hub, firstId));
      const [resumeReset] = await resumed.next();
      expect(resumeReset?.event).toBe("reset");

      source.push("third");
      const [resumedLater] = await resumed.next();
      expect(resumedLater?.data).toBe(JSON.stringify({ id: "third" }));
      expect(logs.some((line) => line.includes("the source ended"))).toBe(true);
    } finally {
      await resumed?.cancel();
      await connected.cancel();
      hub.stop();
    }
  });

  test("a source whose events() throws is re-opened instead of leaving the hub dead", async () => {
    let opens = 0;
    const logs: string[] = [];
    const source = (): AsyncIterable<ViewEvent> => {
      opens += 1;
      if (opens === 1) throw new Error("the source is not there");
      let sent = false;
      return {
        [Symbol.asyncIterator](): AsyncIterator<ViewEvent> {
          return {
            next: (): Promise<IteratorResult<ViewEvent>> => {
              if (sent) return Promise.resolve({ done: true, value: undefined });
              sent = true;
              return Promise.resolve({ done: false, value: { id: "later" } });
            },
          };
        },
      };
    };
    let markSeen = (_id: string): void => undefined;
    const seen = new Promise<string>((resolve) => {
      markSeen = resolve;
    });
    const hub = new EventHub(source, 10, (message) => logs.push(message), {
      wait: async () => undefined,
    });
    const unsubscribe = hub.subscribe((event) => {
      if (event.kind !== "change") return;
      hub.stop();
      markSeen(event.entry.id);
    });
    try {
      expect(await seen).toBe("later");
      expect(opens).toBe(2);
      expect(logs.some((line) => line.includes("the source is not there"))).toBe(true);
    } finally {
      unsubscribe();
      hub.stop();
    }
  });

  test("a source that fails on every open backs off through the injected clock and resets once", async () => {
    let opens = 0;
    let up = false;
    let now = 0;
    let failNow = (): void => undefined;
    let arms = 0;
    const armWaiters = new Set<{ readonly count: number; readonly resolve: () => void }>();
    /** Resolves once the `count`-th open has delivered its change and waits again. */
    const armAt = (count: number): Promise<void> => {
      if (arms >= count) return Promise.resolve();
      return new Promise<void>((resolve) => {
        armWaiters.add({ count, resolve });
      });
    };
    const source = (): AsyncIterable<ViewEvent> => {
      opens += 1;
      for (const waiter of [...openWaiters]) {
        if (opens < waiter.count) continue;
        openWaiters.delete(waiter);
        waiter.resolve();
      }
      let sent = false;
      return {
        [Symbol.asyncIterator](): AsyncIterator<ViewEvent> {
          return {
            next: (): Promise<IteratorResult<ViewEvent>> => {
              if (!up) return Promise.reject(new Error("the source is down"));
              if (!sent) {
                sent = true;
                return Promise.resolve({ done: false, value: { id: "recovered" } });
              }
              arms += 1;
              for (const waiter of [...armWaiters]) {
                if (arms < waiter.count) continue;
                armWaiters.delete(waiter);
                waiter.resolve();
              }
              return new Promise<IteratorResult<ViewEvent>>((_resolve, reject) => {
                failNow = () => reject(new Error("the source broke after all"));
              });
            },
          };
        },
      };
    };

    const openWaiters = new Set<{ readonly count: number; readonly resolve: () => void }>();
    const openAt = (count: number): Promise<void> => {
      if (opens >= count) return Promise.resolve();
      return new Promise<void>((resolve) => {
        openWaiters.add({ count, resolve });
      });
    };
    const delays: number[] = [];
    const releases: (() => void)[] = [];
    const waitStarters = new Set<{ readonly count: number; readonly resolve: () => void }>();
    const wait = (ms: number): Promise<void> => {
      delays.push(ms);
      for (const waiter of [...waitStarters]) {
        if (delays.length < waiter.count) continue;
        waitStarters.delete(waiter);
        waiter.resolve();
      }
      return new Promise<void>((resolve) => {
        releases.push(resolve);
      });
    };
    const waitStart = (count: number): Promise<void> => {
      if (delays.length >= count) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waitStarters.add({ count, resolve });
      });
    };
    /** Either the `target`-th wait is requested, or the hub re-opened without waiting. */
    const step = async (target: number): Promise<"wait" | "open"> =>
      Promise.race([
        waitStart(target).then(() => "wait" as const),
        openAt(opens + 1).then(() => "open" as const),
      ]);

    const logs: string[] = [];
    const hub = new EventHub(source, 10, (message) => logs.push(message), {
      wait,
      clock: () => now,
      retryMinMs: 10,
      retryMaxMs: 40,
    });
    const kinds: string[] = [];
    let markChanged = (): void => undefined;
    const changed = new Promise<void>((resolve) => {
      markChanged = resolve;
    });
    const unsubscribe = hub.subscribe((event) => {
      kinds.push(event.kind);
      if (event.kind === "change") markChanged();
    });
    try {
      // The first open failed. Nothing re-opens it until the backoff is over.
      expect(await step(1)).toBe("wait");
      expect(delays).toEqual([10]);
      expect(opens).toBe(1);

      // Each further failure waits twice as long, capped at 40 ms.
      for (const expected of [[10, 20], [10, 20, 40], [10, 20, 40, 40], [10, 20, 40, 40, 40]]) {
        releases.shift()?.();
        await openAt(opens + 1);
        expect(await step(expected.length)).toBe("wait");
        expect(delays).toEqual(expected);
      }
      // Five failures in one outage reset the clients once, not five times.
      expect(kinds).toEqual(["reset"]);
      expect(logs.some((line) => line.includes("re-opening it in 40 ms"))).toBe(true);

      // A source that hands over one change and dies at once is still failing:
      // it keeps backing off, capped at the longest wait.
      up = true;
      releases.shift()?.();
      await changed;
      expect(kinds).toEqual(["reset", "change"]);
      await armAt(1);
      failNow();
      expect(await step(delays.length + 1)).toBe("wait");
      expect(delays.at(-1)).toBe(40);
      expect(kinds).toEqual(["reset", "change", "reset"]);

      // A source that stayed open past the longest wait is healthy: the next
      // failure starts the wait over at the minimum.
      releases.shift()?.();
      await openAt(opens + 1);
      await armAt(2);
      now += 100;
      failNow();
      expect(await step(delays.length + 1)).toBe("wait");
      expect(delays.at(-1)).toBe(10);
      expect(kinds).toEqual(["reset", "change", "reset", "change", "reset"]);
      expect(opens).toBe(7);
    } finally {
      unsubscribe();
      hub.stop();
      for (const release of releases.splice(0)) release();
    }
  });

  test("a subscriber callback that throws is dropped without stopping another", async () => {
    const source = new ControlledSource();
    const logs: string[] = [];
    const hub = new EventHub(source.source, 10, (message) => logs.push(message));
    const connected = openSse(hubStream(hub));
    let markFailed: ((error: unknown) => void) | undefined;
    const failure = new Promise<unknown>((resolve) => {
      markFailed = resolve;
    });
    const seenByBad: string[] = [];
    const unsubscribe = hub.subscribe(
      (event) => {
        if (event.kind === "change") seenByBad.push(event.entry.id);
        throw new Error("the subscriber broke");
      },
      (error) => markFailed?.(error),
    );
    try {
      source.push("first");
      const [first] = await connected.next();
      expect(first?.data).toBe(JSON.stringify({ id: "first" }));
      expect(await failure).toBeInstanceOf(Error);

      source.push("second");
      const [second] = await connected.next();
      expect(second?.data).toBe(JSON.stringify({ id: "second" }));
      expect(seenByBad).toEqual(["first"]);
      expect(logs.some((line) => line.includes("a subscriber failed"))).toBe(true);
    } finally {
      unsubscribe();
      await connected.cancel();
      hub.stop();
    }
  });

  test("a pushed tail is its own event and is not part of the resume window", async () => {
    const source = new ControlledSource();
    const hub = new EventHub(source.source, 10, () => undefined);
    const stream = openSse(hubStream(hub));
    try {
      source.push("item", {
        type: "item",
        section: "log",
        tail: "being written",
        status: { text: "Thinking", since: 1_700_000_000_000 },
      });
      const [pushed] = await stream.next();
      expect(pushed?.event).toBe("tail");
      expect(pushed?.id).toBeUndefined();
      expect(JSON.parse(pushed?.data ?? "{}")).toEqual({
        id: "item",
        type: "item",
        section: "log",
        tail: "being written",
        status: { text: "Thinking", since: 1_700_000_000_000 },
      });

      // A change after it has an id; the pushed tail before that id is not replayed.
      source.push("item");
      const [change] = await stream.next();
      expect(change?.id).toBeDefined();
      expect(hub.snapshot(change?.id)).toEqual({ reset: false, replay: [] });
    } finally {
      await stream.cancel();
      hub.stop();
    }
  });

  test("ends a client that stops reading instead of growing without bound", async () => {
    let pushed = (): void => undefined;
    const allPushed = new Promise<void>((resolve) => {
      pushed = resolve;
    });
    async function* feed(): AsyncGenerator<ViewEvent> {
      for (let index = 0; index < 5; index += 1) {
        yield { id: `e${index}` };
      }
      pushed();
    }
    const hub = new EventHub(() => feed(), 2, () => undefined);
    try {
      const response = eventResponse(
        new Request("http://localhost/v1/events"),
        hub,
        DEFAULT_KEEP_ALIVE_MS,
        3,
        "a-token",
        () => () => undefined,
      );
      // No reader until the queue has overflowed and the stream has closed.
      await allPushed;
      expect(await readUntilDone(response)).toBe(true);
    } finally {
      hub.stop();
    }
  });

  test("rotating the token ends the event streams opened with the old one", async () => {
    const h = await makeHarness({ tokenCheckMs: 10 });
    try {
      const stream = openStream(h);
      const response = await stream.response;
      await rotateHttpToken(h.home);
      expect(await readUntilDone(response)).toBe(true);
      stream.abort();
    } finally {
      await h.close();
    }
  });

  test("stop releases every address while an event stream is open on the second", async () => {
    // 127.0.0.2 is not bound on macOS without an alias, so the second address
    // is the machine's own private address when it has one and ::1 otherwise.
    const second = privateAddress() ?? "::1";
    const h = await makeHarness({ listen: ["127.0.0.1", second] });
    const url = h.server.urls[1];
    if (url === undefined) throw new Error("two urls expected");
    // Port 0 gives each address a port of its own.
    const bound = [
      { address: "127.0.0.1", port: Number(new URL(h.base).port) },
      { address: second, port: Number(new URL(url).port) },
    ];
    try {
      const stream = openStream(h, {}, url);
      await stream.response;
      await h.server.stop();
      for (const { address, port } of bound) {
        const probe = Bun.serve({ hostname: address, port, fetch: () => new Response("") });
        await probe.stop(true);
      }
      stream.abort();
    } finally {
      await h.close();
    }
  });

  test("stop does not wait for ever on a listener that will not stop, and names its address", async () => {
    const stopped: string[] = [];
    const listener = ((init: { hostname?: string }) => {
      const hostname = init.hostname ?? "";
      return {
        port: 1,
        stop: (): Promise<void> => {
          stopped.push(hostname);
          // The second address never finishes stopping.
          return hostname === "127.0.0.1" ? Promise.resolve() : new Promise<void>(() => undefined);
        },
      };
    }) as unknown as typeof Bun.serve;
    const h = await makeHarness();
    const ticks: Array<() => void> = [];
    const server = await startHttpServer({
      home: h.home,
      config: { enabled: true, port: 1, listen: ["127.0.0.1", "127.0.0.9"] },
      views: h.views,
      log: h.log,
      registry: h.registry,
      listener,
      wait: () => new Promise<void>((resolve) => ticks.push(resolve)),
    });
    try {
      const stopping = server.stop();
      const settled = stopping.then(
        () => "stopped",
        (error: unknown) => error,
      );
      // Both listeners were asked to stop before the first finished.
      expect(stopped).toEqual(["127.0.0.1", "127.0.0.9"]);
      while (ticks.length === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      for (const tick of ticks) tick();
      const error = await settled;
      expect(error).toBeInstanceOf(HttpStopError);
      expect((error as HttpStopError).addresses).toEqual(["127.0.0.9"]);
    } finally {
      await h.close();
    }
  });

  test("a start that fails after binding reports an address it could not release", async () => {
    const listener = ((init: { hostname?: string }) => {
      if (init.hostname === "127.0.0.9") throw new Error("Failed to start server");
      return {
        port: 1,
        stop: (): Promise<void> => new Promise<void>(() => undefined),
      };
    }) as unknown as typeof Bun.serve;
    const h = await makeHarness();
    const ticks: Array<() => void> = [];
    const starting = startHttpServer({
      home: h.home,
      config: { enabled: true, port: 1, listen: ["127.0.0.1", "127.0.0.9"] },
      views: h.views,
      log: h.log,
      registry: h.registry,
      listener,
      wait: () => new Promise<void>((resolve) => ticks.push(resolve)),
    });
    const settled = starting.then(
      () => "started",
      (error: unknown) => error,
    );
    while (ticks.length === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    for (const tick of ticks) tick();
    const error = await settled;
    expect(error).toBeInstanceOf(HttpStopError);
    expect((error as HttpStopError).addresses).toEqual(["127.0.0.1"]);
    await h.close();
  });

  /** A listener that binds nothing and records what it was asked for. */
  function recordingListener(bound: string[]): typeof Bun.serve {
    return ((init: { hostname: string }) => {
      bound.push(init.hostname);
      return { port: 1, stop: async (): Promise<void> => undefined };
    }) as unknown as typeof Bun.serve;
  }

  test("an address that is not on this machine is skipped with a warning", async () => {
    const h = await makeHarness();
    const bound: string[] = [];
    const logs: string[] = [];
    try {
      const server = await startHttpServer({
        home: h.home,
        config: {
          enabled: true,
          port: 1,
          // Loopback needs no interface entry; the Tailscale IPv6 one is listed in another spelling.
          listen: ["127.0.0.1", "100.71.164.8", "192.168.6.64", "::1", "fd7a:115c:a1e0:0:0:0:0:1"],
        },
        views: h.views,
        log: h.log,
        registry: h.registry,
        listener: recordingListener(bound),
        interfaces: () => ({
          en0: [{ address: "192.168.6.64" }],
          utun0: [{ address: "fd7a:115c:a1e0::1" }],
        }),
        onLog: (message) => logs.push(message),
      });
      const expected = ["127.0.0.1", "192.168.6.64", "::1", "fd7a:115c:a1e0:0:0:0:0:1"];
      expect(bound).toEqual(expected);
      expect(server.urls).toHaveLength(expected.length);
      expect(logs).toEqual([
        "http: 100.71.164.8 is not on this machine now; serve does not listen there; restart serve once it is",
      ]);
      await server.stop();
    } finally {
      await h.close();
    }
  });

  test("a start with no address left on this machine fails and says why", async () => {
    const h = await makeHarness();
    const bound: string[] = [];
    try {
      const error = await startHttpServer({
        home: h.home,
        config: { enabled: true, port: 1, listen: ["100.71.164.8", "192.168.6.64"] },
        views: h.views,
        log: h.log,
        registry: h.registry,
        listener: recordingListener(bound),
        interfaces: () => ({}),
      }).catch((caught: unknown) => caught);
      expect((error as Error).message).toBe(
        "http: 100.71.164.8, 192.168.6.64 are not on this machine now; there is no address left to listen on",
      );
      expect(bound).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("a port taken on an address this machine has fails and names the address", async () => {
    const h = await makeHarness();
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    try {
      const port = holder.port ?? 0;
      const error = await startHttpServer({
        home: h.home,
        config: { enabled: true, port, listen: ["127.0.0.1"] },
        views: h.views,
        log: h.log,
        registry: h.registry,
      }).catch((caught: unknown) => caught);
      expect((error as Error).message).toStartWith(`http: cannot listen on 127.0.0.1 port ${port}: `);
      expect((error as Error).message).toContain("in use");
    } finally {
      await holder.stop(true);
      await h.close();
    }
  });

  test("refuses a request body larger than one mebibyte", async () => {
    const h = await makeHarness();
    try {
      const body = JSON.stringify({
        action: "webtest:approve",
        id: "item:one",
        note: "x".repeat(1024 * 1024 + 1),
      });
      const response = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(413);
    } finally {
      await h.close();
    }
  });

  test("an object carries its link, URL-encoded, and so does its pending item", async () => {
    const h = await makeHarness();
    try {
      const id = "a b/c#1?x=%";
      seed(h, id, { title: "Odd id", state: "new" });
      const link = `operad://objects/item%3A${encodeURIComponent(id)}`;
      expect(link).toBe("operad://objects/item%3Aa%20b%2Fc%231%3Fx%3D%25");

      const got = await api(h, `/v1/objects/${encodeURIComponent(id)}`);
      expect(got.status).toBe(200);
      const body = (await got.json()) as { id: string; link: string };
      expect(body.id).toBe(id);
      expect(body.link).toBe(link);

      // The link is the id as `get` takes it: following it finds the object.
      const path = link.slice("operad://objects/".length);
      const again = await api(h, `/v1/objects/${path}`);
      expect(again.status).toBe(200);
      expect(((await again.json()) as { id: string }).id).toBe(id);

      const run = await h.log.startRun("demo-flow", `item:${id}`);
      await h.log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:1",
            step: "ask",
            prompt: "Approve?",
            choices: ["yes"],
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);
      const pending = (await (await api(h, "/v1/pending")).json()) as { link?: string }[];
      expect(pending[0]?.link).toBe(link);
    } finally {
      await h.close();
    }
  });

  test("lists pending and running runs with their actions", async () => {
    const h = await makeHarness();
    try {
      seed(h, "one", { title: "First", state: "new" });
      seed(h, "two", { title: "Second", state: "new" });

      const waiting = await h.log.startRun("demo-flow", "item:one");
      const choiceInfo = {
        yes: { label: "Yes", hint: "Approve it.", role: "primary" },
      };
      await h.log.append(waiting.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:1",
            step: "ask",
            prompt: "Approve?",
            choices: ["yes"],
            choiceInfo,
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);
      await h.log.startRun("demo-flow", "item:two");

      const pending = await api(h, "/v1/pending");
      expect(pending.status).toBe(200);
      const pendingItems = (await pending.json()) as {
        runId: string;
        waitId?: string;
        prompt: string;
        choices: string[];
        choiceInfo?: Record<string, unknown>;
        actions: { plugin: string; action: string }[];
      }[];
      expect(pendingItems).toHaveLength(1);
      expect(pendingItems[0]?.runId).toBe(waiting.runId);
      expect(pendingItems[0]).toMatchObject({
        object: "item:one",
        link: "operad://objects/item%3Aone",
      });
      expect(pendingItems[0]?.waitId).toBe("wait:1");
      expect(pendingItems[0]?.prompt).toBe("Approve?");
      expect(pendingItems[0]?.choices).toEqual(["yes"]);
      expect(pendingItems[0]?.choiceInfo).toEqual(choiceInfo);
      expect(pendingItems[0]?.actions).toContainEqual({
        plugin: "webtest",
        action: "approve",
      });
      expect(pendingItems[0]?.actions).toContainEqual({
        plugin: "webtest",
        action: "drop",
      });

      const running = await api(h, "/v1/running");
      expect(running.status).toBe(200);
      const runningItems = (await running.json()) as {
        runId: string;
        flow: string;
        elapsedMs: number;
      }[];
      expect(runningItems).toHaveLength(1);
      expect(runningItems[0]?.flow).toBe("demo-flow");
      expect(runningItems[0]?.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(runningItems[0]).toHaveProperty("object");
      expect(runningItems[0]).toHaveProperty("title");
      expect(runningItems[0]).toHaveProperty("stepStartedAt");
      expect(runningItems[0]).toHaveProperty("stepElapsedMs");
    } finally {
      await h.close();
    }
  });

  test("sends a keep-alive comment when the stream is idle", async () => {
    const h = await makeHarness({ keepAliveMs: 10 });
    try {
      const stream = openStream(h);
      const response = await stream.response;
      expect(await readKeepAlive(response)).toBe(true);
      stream.abort();
    } finally {
      await h.close();
    }
  });

  test("never writes the token to the store, its facts or history", async () => {
    const h = await makeHarness({ memory: false });
    try {
      seed(h, "one", { title: "First", state: "new" });
      const response = await api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "webtest:approve",
          id: "item:one",
          note: "a note",
        }),
      });
      expect(response.status).toBe(200);

      const token = h.token;
      for (const file of walk(h.storeRoot)) {
        expect(readFileSync(file, "utf8")).not.toContain(token);
      }
      const facts = JSON.stringify(h.store.facts());
      expect(facts).not.toContain(token);
      const history = await h.views.section("item:one", "history");
      expect(history.markdown).not.toContain(token);
    } finally {
      await h.close();
    }
  });

  describe("file arguments", () => {
    function upload(h: Harness, name: string, body: Bun.BodyInit, type = "text/plain"): Promise<Response> {
      return api(h, `/v1/uploads?name=${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": type },
        body,
      });
    }

    function attach(h: Harness, id: string, args: Record<string, unknown>): Promise<Response> {
      return api(h, "/v1/act", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "webtest:attach", id: `item:${id}`, args }),
      });
    }

    test("an upload needs the token", async () => {
      const h = await makeHarness();
      try {
        const res = await fetch(`${h.base}/v1/uploads?name=a.txt`, { method: "POST", body: "x" });
        expect(res.status).toBe(401);
      } finally {
        await h.close();
      }
    });

    test("an upload above the limit is refused with a message and leaves nothing", async () => {
      const h = await makeHarness();
      try {
        const fits = await upload(h, "ok.bin", new Uint8Array(20 * 1024 * 1024));
        expect(fits.status).toBe(201);
        const res = await upload(h, "big.bin", new Uint8Array(20 * 1024 * 1024 + 1));
        expect(res.status).toBe(413);
        const body = await json(res);
        expect((body.error as { message: string }).message).toBe("the file is larger than the 20 MB limit");
        const left = (() => {
          try {
            return readdirSync(join(h.home, "uploads"));
          } catch {
            return [];
          }
        })();
        expect(left.length).toBe(1);
      } finally {
        await h.close();
      }
    });

    test("a streamed upload above the limit is cut off while it is read", async () => {
      const h = await makeHarness();
      try {
        const chunk = new Uint8Array(1024 * 1024);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= 25) {
              controller.close();
              return;
            }
            sent += 1;
            controller.enqueue(chunk);
          },
        });
        const res = await upload(h, "stream.bin", stream);
        expect(res.status).toBe(413);
      } finally {
        await h.close();
      }
    });

    test("an action gets the stored path under the object's attachment directory", async () => {
      const h = await makeHarness();
      try {
        seed(h, "one", { title: "First", state: "new" });
        const up = await json(await upload(h, "../notes.txt", "hello", "text/plain"));
        expect(up.name).toBe("notes.txt");
        expect(up.size).toBe(5);
        const res = await attach(h, "one", { file: up.ref });
        expect(res.status).toBe(200);
        const run = await json(res);
        const value = run.value as { file: string };
        expect(value.file).toBe(join(h.home, "attachments", "item", "one", String(up.ref), "notes.txt"));
        expect(readFileSync(value.file, "utf8")).toBe("hello");
        expect(readdirSync(join(h.home, "uploads"))).toEqual([]);
      } finally {
        await h.close();
      }
    });

    test("a reference works once; a second use is refused with the reason", async () => {
      const h = await makeHarness();
      try {
        seed(h, "one", { title: "First", state: "new" });
        seed(h, "two", { title: "Second", state: "new" });
        const up = await json(await upload(h, "a.txt", "hello"));
        expect((await attach(h, "one", { file: up.ref })).status).toBe(200);
        const again = await attach(h, "two", { file: up.ref });
        expect(again.status).toBe(400);
        expect(((await json(again)).error as { message: string }).message).toContain("already used");
        const made = await attach(h, "one", { file: "up-00000000-0000-0000-0000-000000000000" });
        expect(made.status).toBe(400);
        const path = await attach(h, "one", { file: "/etc/passwd" });
        expect(path.status).toBe(400);
      } finally {
        await h.close();
      }
    });

    test("a list of files is stored one by one", async () => {
      const h = await makeHarness();
      try {
        seed(h, "one", { title: "First", state: "new" });
        const a = await json(await upload(h, "a.txt", "a"));
        const b = await json(await upload(h, "b.txt", "b"));
        const run = await json(await attach(h, "one", { file: a.ref, more: [b.ref] }));
        const value = run.value as { more: string[] };
        expect(value.more.length).toBe(1);
        expect(readFileSync(value.more[0] ?? "", "utf8")).toBe("b");
      } finally {
        await h.close();
      }
    });

    test("an upload no action used is removed once it is old enough", async () => {
      let now = 1_000_000;
      const uploads = new Uploads({ home: await tempRoot(), clock: () => now, ttlMs: 1000 });
      const info = await uploads.save(new Response("x").body, "a.txt", "text/plain");
      now += 999;
      expect(await uploads.sweep()).toBe(0);
      now += 2;
      expect(await uploads.sweep()).toBe(1);
      await expect(uploads.take(info.ref, await tempRoot())).rejects.toBeInstanceOf(UploadMissingError);
    });

    test("a stored file is served to a client with the type its upload gave, behind the token", async () => {
      const h = await makeHarness();
      try {
        seed(h, "one", { title: "First", state: "new" });
        const up = await json(await upload(h, "camera", "PNGDATA", "image/png; charset=binary"));
        expect(up.type).toBe("image/png");
        const run = await json(await attach(h, "one", { file: up.ref }));
        const stored = (run.value as { file: string }).file;
        expect(storedType(stored)).toBe("image/png");
        const url = attachmentUrl(h.home, stored) ?? "";
        expect(url).toBe(`/v1/attachments/item/one/${String(up.ref)}/camera`);
        const got = await api(h, url);
        expect(got.status).toBe(200);
        expect(got.headers.get("content-type")).toBe("image/png");
        expect(await got.text()).toBe("PNGDATA");
        expect((await fetch(`${h.base}${url}`)).status).toBe(401);
        for (const bad of [
          `/v1/attachments/item/one/${String(up.ref)}/.meta.json`,
          `/v1/attachments/item/one/%2e%2e/%2e%2e/config.json`,
          `/v1/attachments/item/one/${String(up.ref)}/nothing`,
        ]) {
          expect((await api(h, bad)).status).toBe(404);
        }
      } finally {
        await h.close();
      }
    });

    test("a file link out of the attachment root is refused, while a normal file beside it serves", async () => {
      const h = await makeHarness();
      try {
        const dir = join(h.home, "attachments", "item", "one", "ref");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "normal.txt"), "normal");
        const outside = join(h.root, "outside.txt");
        writeFileSync(outside, "secret");
        symlinkSync(outside, join(dir, "leak.txt"));

        const normal = await api(h, "/v1/attachments/item/one/ref/normal.txt");
        expect(normal.status).toBe(200);
        expect(await normal.text()).toBe("normal");

        const leak = await api(h, "/v1/attachments/item/one/ref/leak.txt");
        expect(leak.status).toBe(404);
      } finally {
        await h.close();
      }
    });

    test("a directory link out of the attachment root is refused", async () => {
      const h = await makeHarness();
      try {
        const outside = join(h.root, "outside-dir");
        mkdirSync(outside, { recursive: true });
        writeFileSync(join(outside, "secret.txt"), "secret");
        const parent = join(h.home, "attachments", "item", "one");
        mkdirSync(parent, { recursive: true });
        symlinkSync(outside, join(parent, "linked"), "dir");

        const leak = await api(h, "/v1/attachments/item/one/linked/secret.txt");
        expect(leak.status).toBe(404);
      } finally {
        await h.close();
      }
    });

    test("a link inside the root serves the type of the name it was asked under", async () => {
      const h = await makeHarness();
      try {
        const target = join(h.home, "attachments", "item", "two", "ref");
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "data.bin"), "BYTES");
        writeFileSync(join(target, ".meta.json"), JSON.stringify({ name: "data.bin", type: "application/pdf", size: 5 }));

        const dir = join(h.home, "attachments", "item", "one", "ref");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, ".meta.json"), JSON.stringify({ name: "link.bin", type: "image/png", size: 5 }));
        symlinkSync(join(target, "data.bin"), join(dir, "link.bin"));
        symlinkSync(join(target, ".meta.json"), join(dir, "sneaky"));

        const linked = await api(h, "/v1/attachments/item/one/ref/link.bin");
        expect(linked.status).toBe(200);
        expect(linked.headers.get("content-type")).toBe("image/png");
        expect(await linked.text()).toBe("BYTES");

        // A link that names the metadata of another directory is still refused.
        expect((await api(h, "/v1/attachments/item/one/ref/sneaky")).status).toBe(404);
      } finally {
        await h.close();
      }
    });

    test("the attachment root may itself be reached through a link", async () => {
      const h = await makeHarness();
      try {
        const stored = join(h.root, "real-attachments", "item", "one", "ref");
        mkdirSync(stored, { recursive: true });
        writeFileSync(join(stored, "normal.txt"), "normal");
        symlinkSync(join(h.root, "real-attachments"), join(h.home, "attachments"), "dir");

        const normal = await api(h, "/v1/attachments/item/one/ref/normal.txt");
        expect(normal.status).toBe(200);
        expect(await normal.text()).toBe("normal");
      } finally {
        await h.close();
      }
    });

    test("a json body above its limit is refused with a message", async () => {
      const h = await makeHarness();
      try {
        const res = await api(h, "/v1/act", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "webtest:approve", id: "item:x", note: "n".repeat(2 * 1024 * 1024) }),
        });
        expect(res.status).toBe(413);
      } finally {
        await h.close();
      }
    });
  });
});
