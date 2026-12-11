import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SqlitePluginStore,
  type ActionInfo,
  type JsonValue,
  openConfigLog,
  readConfig,
  readState,
} from "@operad-io/engine";
import {
  CHANNEL_CAPABILITY,
  CHANNEL_METHOD,
  INSTRUCTIONS,
  instructionsFor,
  MCP_VERSION,
  PROTOCOL_VERSION,
  TOOLS,
} from "../../src/index.ts";
import { openSession } from "../session.ts";
import { cleanupTempRoots, tempRoot } from "../../../engine/test/plugin/support.ts";
import { makeHome } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

/** A test run from inside a supervised serve must not start a supervised child. */
function testEnv(): Record<string, string> {
  const env = { ...(process.env as Record<string, string>) };
  delete env.OPERAD_SERVE_SUPERVISED;
  return env;
}

const CLI_ENTRY = fileURLToPath(
  new URL("../../../cli/bin/operad.ts", import.meta.url),
);
const pluginPath = fileURLToPath(
  new URL("../../../engine/test/fixtures/plugins/presentation.ts", import.meta.url),
);
const treePluginPath = fileURLToPath(
  new URL("../../../engine/test/fixtures/plugins/tree.ts", import.meta.url),
);
const devPluginPath = fileURLToPath(
  new URL("../../../dev/src/index.ts", import.meta.url),
);
const chatPluginPath = fileURLToPath(
  new URL("../../../chat/src/index.ts", import.meta.url),
);
const kernelCommandPluginPath = fileURLToPath(
  new URL("../fixtures/kernel-command.ts", import.meta.url),
);
const kernelNamePluginPath = fileURLToPath(
  new URL("../fixtures/kernel-plugin-name.ts", import.meta.url),
);
const kernelSettingsPluginPath = fileURLToPath(
  new URL("../fixtures/kernel-settings-name.ts", import.meta.url),
);
const emitPluginPath = fileURLToPath(
  new URL("../fixtures/emit.ts", import.meta.url),
);
const channelPluginPath = fileURLToPath(
  new URL("../fixtures/channel.ts", import.meta.url),
);
const settingsPluginPath = fileURLToPath(
  new URL("../fixtures/settings.ts", import.meta.url),
);
const refusedPluginPath = fileURLToPath(
  new URL("../fixtures/refused.ts", import.meta.url),
);

interface Home {
  readonly root: string;
  readonly home: string;
}

function makeMcpHome(extra: Record<string, unknown> = {}): Promise<Home> {
  return makeHome({ plugins: [pluginPath], extra });
}

function git(cwd: string, args: readonly string[]): void {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
}

function makeRepository(root: string): string {
  const repository = join(root, "repo");
  mkdirSync(repository, { recursive: true });
  git(repository, ["init", "-q"]);
  git(repository, ["remote", "add", "origin", "https://example.com/repo.git"]);
  git(repository, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-qm",
    "start",
  ]);
  return repository;
}

async function makeDevHome(
  extra: Record<string, unknown> = {},
): Promise<Home & { readonly repository: string }> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const repository = makeRepository(root);
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: [chatPluginPath, devPluginPath],
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
      mcp: {
        actions: ["dev:rework", "dev:reverify", "dev:reject", "dev:priority", "dev:concurrency", "chat:close", "dev:repo", "dev:task", "dev:task edit", "dev:task update"],
        confirmActions: ["chat:close"],
      },
      ...extra,
    }),
  );
  return { root, home, repository };
}

function pluginStoreRoot(home: string): string {
  return join(home, "..", "store");
}

function taskKey(id: string): string {
  return `repo/${id}`;
}

function patchTask(
  home: string,
  id: string,
  change: Record<string, unknown>,
): void {
  const store = new SqlitePluginStore({ root: pluginStoreRoot(home) });
  const key = taskKey(id);
  const current = store.get("task", key);
  if (current === undefined) throw new Error(`no task "${key}"`);
  store.put("task", key, { ...current.data, ...change }, "test");
}

function taskData(home: string, id: string): Record<string, unknown> {
  const store = new SqlitePluginStore({ root: pluginStoreRoot(home) });
  const task = store.get("task", taskKey(id));
  if (task === undefined) throw new Error(`no task "${taskKey(id)}"`);
  return task.data;
}

function seed(home: string, id: string, data: Record<string, unknown>): void {
  const root = join(home, "..", "store");
  new SqlitePluginStore({ root }).put("item", id, data, "seed");
}

function putObject(
  home: string,
  type: string,
  id: string,
  data: Record<string, unknown>,
): void {
  const root = join(home, "..", "store");
  new SqlitePluginStore({ root }).put(type, id, data, "test");
}

async function addRun(
  home: string,
  object: string,
  waiting:
    | {
        readonly prompt: string;
        readonly choiceInfo?: Readonly<Record<string, JsonValue>> | undefined;
      }
    | undefined,
  choices: readonly string[] = ["yes"],
  flow = "demo-flow",
): Promise<string> {
  const log = openConfigLog(await readConfig(home));
  try {
    const info = await log.startRun(flow, object);
    // A run of a real flow has started; one that only waits is a bare record.
    const started = flow === "demo-flow" ? 0 : 1;
    if (started === 1) {
      await log.append(info.runId, 0, [
        { kind: "run_started", payload: { flow }, cause: "test" },
      ]);
    }
    if (waiting !== undefined) {
      await log.append(info.runId, started, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:1",
            step: "ask",
            prompt: waiting.prompt,
            choices: [...choices],
            ...(waiting.choiceInfo === undefined
              ? {}
              : { choiceInfo: waiting.choiceInfo }),
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);
    }
    return info.runId;
  } finally {
    await log.close();
  }
}

interface ByteRead {
  readonly done: boolean;
  readonly value?: Uint8Array | undefined;
}

interface ByteReader {
  read(): Promise<ByteRead>;
  cancel(): Promise<void>;
}

class JsonLines {
  readonly seen: string[] = [];
  private readonly reader: ByteReader;
  private readonly decoder = new TextDecoder();
  private readonly lines: string[] = [];
  private readonly waiting: ((line: string | undefined) => void)[] = [];
  private buffer = "";
  private ended = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
    void this.pump();
  }

  private async pump(): Promise<void> {
    for (;;) {
      const read = await this.reader.read();
      if (read.done) {
        this.ended = true;
        this.buffer += this.decoder.decode();
        this.emitLines();
        while (this.waiting.length > 0) {
          const resolve = this.waiting.shift();
          resolve?.(undefined);
        }
        return;
      }
      if (read.value !== undefined) {
        this.buffer += this.decoder.decode(read.value, { stream: true });
      }
      this.emitLines();
    }
  }

  private emitLines(): void {
    for (;;) {
      const at = this.buffer.indexOf("\n");
      if (at < 0) return;
      const line = this.buffer.slice(0, at).replace(/\r$/, "");
      this.buffer = this.buffer.slice(at + 1);
      if (line === "") continue;
      const resolve = this.waiting.shift();
      if (resolve !== undefined) resolve(line);
      else this.lines.push(line);
      this.seen.push(line);
    }
  }

  next(timeoutMs = 10_000): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.ended) return Promise.reject(new Error("the server closed stdout"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("the server did not answer"));
      }, timeoutMs);
      this.waiting.push((value) => {
        clearTimeout(timer);
        if (value === undefined) reject(new Error("the server closed stdout"));
        else resolve(value);
      });
    });
  }

  async stop(): Promise<void> {
    await this.reader.cancel();
  }
}

interface Child {
  readonly process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly lines: JsonLines;
  request(
    id: number,
    method: string,
    params?: unknown,
  ): Promise<Record<string, unknown>>;
  notify(method: string): void;
  close(): Promise<{ readonly out: string; readonly err: string; readonly code: number }>;
}

/**
 * A real `operad mcp` process. Only the entry-wiring and usage-error tests use
 * this; every other test opens the server in this process.
 */
function startProcess(
  home: string,
  cwd = home,
  extra: readonly string[] = [],
): Child {
  const child = Bun.spawn({
    cmd: [process.execPath, CLI_ENTRY, "mcp", ...extra],
    cwd,
    env: { ...testEnv(), OPERAD_HOME: home },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines = new JsonLines(child.stdout);
  const send = (message: unknown): void => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  return {
    process: child,
    lines,
    async request(id, method, params) {
      send({
        jsonrpc: "2.0",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      });
      const line = await lines.next();
      return JSON.parse(line) as Record<string, unknown>;
    },
    notify(method) {
      send({ jsonrpc: "2.0", method });
    },
    async close() {
      void child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      try {
        const [err, code] = await Promise.all([
          new Response(child.stderr).text(),
          child.exited,
        ]);
        return { out: lines.seen.join("\n"), err, code };
      } finally {
        clearTimeout(timer);
        await lines.stop();
      }
    },
  };
}

/** A pause for a thing that must not happen; the only wait on time here. */
function settle(ms = 1500): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resultOf(response: Record<string, unknown>): Record<string, unknown> {
  const result = response.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new Error(`expected a result, got ${JSON.stringify(response)}`);
  }
  return result as Record<string, unknown>;
}

function structuredOf(response: Record<string, unknown>): Record<string, unknown> {
  const content = resultOf(response).structuredContent;
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    throw new Error(`expected structured content, got ${JSON.stringify(response)}`);
  }
  return content as Record<string, unknown>;
}

function textOf(response: Record<string, unknown>): string {
  const content = resultOf(response).content;
  if (!Array.isArray(content)) return "";
  const first = content[0] as { text?: unknown } | undefined;
  return typeof first?.text === "string" ? first.text : "";
}

function errorOf(response: Record<string, unknown>): Record<string, unknown> {
  const error = response.error;
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    throw new Error(`expected an error, got ${JSON.stringify(response)}`);
  }
  return error as Record<string, unknown>;
}

describe("operad mcp", () => {
  test("the operad mcp command serves initialize and tools/list on stdio", async () => {
    const { home } = await makeMcpHome();
    const child = startProcess(home);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(resultOf(initialized).protocolVersion).toBe(PROTOCOL_VERSION);
      const listed = await child.request(2, "tools/list", {});
      expect(resultOf(listed).tools).toEqual(TOOLS);
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("accepts the parameters the MCP specification allows on ping and tools/list", async () => {
    const { home } = await makeMcpHome();
    const child = openSession(home);
    try {
      // radian 0.4.0 (rmcp 3.5.1) sends `_meta.progressToken` on every request,
      // and a paging client sends `cursor`; the specification allows other keys too.
      const shapes = [
        undefined,
        {},
        { cursor: "page-2" },
        { _meta: { progressToken: 7 } },
        { cursor: "page-2", _meta: { progressToken: 7 } },
        { _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION } },
        { cursor: "page-2", _meta: { progressToken: 7 }, ignored: true },
      ] as const;
      let id = 1;
      for (const params of shapes) {
        const listed = await child.request(id++, "tools/list", params);
        expect(resultOf(listed).tools).toEqual(TOOLS);
        const ping = await child.request(id++, "ping", params);
        expect(resultOf(ping)).toEqual({});
      }
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("offers no tool to read or change settings: owner decisions are not offered here", () => {
    expect(TOOLS.map((tool) => tool.name).filter((name) => /set/i.test(name))).toEqual([]);
  });

  test("the types tool lists every type and marks the ones a plugin puts under settings", async () => {
    const { home } = await makeMcpHome({ plugins: [settingsPluginPath] });
    const child = openSession(home);
    try {
      const listed = await child.request(1, "tools/call", {
        name: "types",
        arguments: {},
      });
      const types = structuredOf(listed).types as {
        type: string;
        title: string;
        plugin: string;
        settings?: boolean;
      }[];
      expect(types).toEqual([
        { type: "book", title: "Book", plugin: "shelf", settings: true },
      ]);
      const textBlock = (resultOf(listed).content as { text: string }[])[0]?.text ?? "";
      expect(textBlock).toContain("| book | Book | shelf | yes |");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("initializes, lists the table and reads every tool on fixture objects", async () => {
    const { home } = await makeMcpHome({
      mcp: {
        actions: ["demo:approve", "demo:drop"],
        confirmActions: ["demo:drop"],
      },
    });
    seed(home, "one", { title: "First", state: "new", note: "$1" });
    seed(home, "two", { title: "Second", state: "open", mark: "integrating", badge: "#2" });
    const choiceInfo = {
      yes: { label: "Yes", hint: "Approve it.", role: "primary" },
    };
    const waitingRun = await addRun(home, "item:one", { prompt: "Approve?", choiceInfo });
    const runningRun = await addRun(home, "item:two", undefined);
    const child = openSession(home);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.0" },
      });
      const init = resultOf(initialized);
      const packageVersion = (
        JSON.parse(
          readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
        ) as { version: string }
      ).version;
      expect(init.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(init.capabilities).toEqual({ tools: {} });
      expect(MCP_VERSION).toBe(packageVersion);
      expect(init.serverInfo).toEqual({ name: "operad", version: packageVersion });
      expect(init.instructions).toBe(
        instructionsFor(
          {
            channel: { notify: [], loopAfter: 3 },
            actions: ["demo:approve", "demo:drop"],
            confirmActions: ["demo:drop"],
            answers: [],
          },
          [
            { plugin: "demo", action: "approve", name: "demo:approve", confirm: false },
            { plugin: "demo", action: "drop", name: "demo:drop", confirm: true },
          ] as unknown as ActionInfo[],
        ),
      );
      expect(init.instructions).toContain("demo:approve, demo:drop");
      expect(INSTRUCTIONS.split(". ")).toHaveLength(2);

      child.notify("notifications/initialized");
      const listed = await child.request(2, "tools/list", {});
      expect(resultOf(listed).tools).toEqual(TOOLS);

      const list = await child.request(3, "tools/call", {
        name: "list",
        arguments: { type: "item" },
      });
      const page = structuredOf(list);
      expect(page.rows).toMatchObject([
        { id: "one", title: "First", state: "new", note: "$1", waiting: true },
        {
          id: "two",
          title: "Second",
          state: "open",
          running: true,
          mark: "integrating",
          badge: "#2",
        },
      ]);
      const listText = (resultOf(list).content as { text: string }[])[0]?.text ?? "";
      expect(listText).toContain("| one | new |  |  | First | $1 |  | waiting |");
      expect(listText).toContain("| two | open | integrating | #2 | Second |  |  | running |");

      const show = await child.request(4, "tools/call", {
        name: "show",
        arguments: { id: "item:one" },
      });
      const object = structuredOf(show);
      expect(object.row).toMatchObject({ id: "one", title: "First", waiting: true });
      const showTwo = await child.request(40, "tools/call", {
        name: "show",
        arguments: { id: "item:two" },
      });
      expect(structuredOf(showTwo).row).toMatchObject({ mark: "integrating", badge: "#2" });
      const showText = (resultOf(showTwo).content as { text: string }[])[0]?.text ?? "";
      expect(showText).toContain("- mark: integrating");
      expect(showText).toContain("- badge: #2");
      expect(object.sections).toContainEqual({ id: "history", title: "History" });
      const actions = object.actions as {
        name: string;
        args?: { properties?: Record<string, unknown> };
        note?: string;
        noteRequired?: boolean;
        confirm?: boolean;
      }[];
      expect(actions.find((action) => action.name === "demo:approve")).toMatchObject({
        note: "note",
        noteRequired: true,
        confirm: false,
      });
      expect(actions.find((action) => action.name === "demo:drop")).toMatchObject({
        confirm: true,
      });

      const section = await child.request(5, "tools/call", {
        name: "section",
        arguments: { id: "item:one", section: "info" },
      });
      const content = structuredOf(section);
      expect(content.markdown).toContain("# Demo item");
      expect((resultOf(section).content as { text: string }[])[0]?.text).toBe(
        String(content.markdown),
      );

      const live = await child.request(50, "tools/call", {
        name: "section",
        arguments: { id: "item:one", section: "log" },
      });
      const liveContent = structuredOf(live);
      expect(liveContent.mark).toBeString();
      expect(liveContent.tail).toBeString();
      expect(liveContent.status).toEqual({ text: "Thinking", since: 1_700_000_000_000 });
      const liveDelta = await child.request(51, "tools/call", {
        name: "section",
        arguments: {
          id: "item:one",
          section: "log",
          after: String(liveContent.mark),
        },
      });
      expect(structuredOf(liveDelta).delta).toBe(true);
      expect(structuredOf(liveDelta).status).toEqual({ text: "Thinking", since: 1_700_000_000_000 });

      const pending = await child.request(6, "tools/call", {
        name: "pending",
        arguments: {},
      });
      const pendingItems = structuredOf(pending).items as {
        runId: string;
        prompt: string;
        choiceInfo?: Record<string, unknown>;
        actions: { plugin: string; action: string }[];
      }[];
      expect(pendingItems).toHaveLength(1);
      expect(pendingItems[0]).toMatchObject({
        runId: waitingRun,
        prompt: "Approve?",
        choiceInfo,
      });
      expect(textOf(pending)).toContain("  - yes: label Yes; Approve it.; primary");
      expect(pendingItems[0]?.actions.map((action) => `${action.plugin}:${action.action}`)).toContain(
        "demo:approve",
      );

      const answered = await child.request(60, "tools/call", {
        name: "answer",
        arguments: {
          runId: waitingRun,
          waitId: "wait:1",
          choice: "yes",
          note: "go ahead",
        },
      });
      // The question stands for no action, so it stays the person's.
      expect(resultOf(answered).isError).toBe(true);
      expect(textOf(answered)).toContain("the owner answers it");
      const answeredLog = openConfigLog(await readConfig(home));
      const inputs = [];
      try {
        for await (const input of answeredLog.readInputs()) inputs.push(input);
      } finally {
        await answeredLog.close();
      }
      expect(inputs.filter((input) => input.runId === waitingRun)).toEqual([]);

      const running = await child.request(7, "tools/call", {
        name: "running",
        arguments: {},
      });
      const load = structuredOf(running).load as { load1: number; cores: number };
      expect(load.load1).toBeGreaterThanOrEqual(0);
      expect(load.cores).toBeGreaterThanOrEqual(1);
      expect(textOf(running)).toContain(`Load: ${load.load1} (1 minute), ${load.cores} cores`);
      const runningItems = structuredOf(running).items as {
        runId: string;
        object?: string | null;
        title?: string | null;
      }[];
      expect(runningItems.map((item) => item.runId)).toContain(runningRun);
      const mine = runningItems.find((item) => item.runId === runningRun);
      expect(mine).toMatchObject({ object: "two", title: "Second" });
      expect(mine).toHaveProperty("stepElapsedMs");

      const history = await child.request(8, "tools/call", {
        name: "history",
        arguments: { id: "item:one" },
      });
      const historyResult = structuredOf(history);
      expect(historyResult.id).toBe("item:one");
      expect(historyResult.markdown).toContain("waiting for you");

      const unknownId = await child.request(9, "tools/call", {
        name: "show",
        arguments: { id: "item:nope" },
      });
      expect(resultOf(unknownId).isError).toBe(true);
      expect((resultOf(unknownId).content as { text: string }[])[0]?.text).toContain(
        'no object "item:nope"',
      );

      const unknownType = await child.request(10, "tools/call", {
        name: "list",
        arguments: { type: "nope" },
      });
      expect(resultOf(unknownType).isError).toBe(true);
      expect((resultOf(unknownType).content as { text: string }[])[0]?.text).toContain(
        "no loaded plugin shows nope objects",
      );

      const unknownSection = await child.request(11, "tools/call", {
        name: "section",
        arguments: { id: "item:one", section: "nope" },
      });
      expect(resultOf(unknownSection).isError).toBe(true);
      expect((resultOf(unknownSection).content as { text: string }[])[0]?.text).toContain(
        'has no section "nope"',
      );

      const malformed = await child.request(12, "tools/call", {
        name: "show",
        arguments: {},
      });
      expect(errorOf(malformed).code).toBe(-32602);
      expect(errorOf(malformed).message).toContain('missing required argument "id"');

      const unknownMethod = await child.request(13, "nope", {});
      expect(errorOf(unknownMethod).code).toBe(-32601);

      const ping = await child.request(14, "ping", {});
      expect(resultOf(ping)).toEqual({});
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("refuses malformed requests with the JSON-RPC codes and answers no notification", async () => {
    const { home } = await makeMcpHome();
    const child = openSession(home);
    try {
      const next = async () =>
        JSON.parse(await child.lines.next()) as Record<string, unknown>;

      child.sendText("not json\n");
      expect(errorOf(await next())).toMatchObject({
        code: -32700,
        message: "the line is not JSON",
      });

      child.send([]);
      expect(errorOf(await next())).toMatchObject({
        code: -32600,
        message: "the message must be an object",
      });

      child.send({ jsonrpc: "1.0", id: 1, method: "ping" });
      expect(errorOf(await next())).toMatchObject({
        code: -32600,
      });

      child.send({ jsonrpc: "2.0", id: {}, method: "ping" });
      expect(errorOf(await next())).toMatchObject({
        code: -32600,
      });

      child.send({ jsonrpc: "2.0", id: "abc", method: 5 });
      expect(errorOf(await next())).toMatchObject({
        code: -32600,
      });

      child.send({ jsonrpc: "2.0", id: null, method: "nope" });
      expect(errorOf(await next())).toMatchObject({
        code: -32601,
        message: 'no method "nope"',
      });

      // A notification never gets a response, including an unknown one.
      child.notify("notifications/other");
      expect(resultOf(await child.request(2, "ping"))).toEqual({});
      expect(resultOf(await child.request(3, "ping", null))).toEqual({});

      for (const [id, method, params, message] of [
        [4, "initialize", [], "initialize needs an object of parameters"],
        [5, "ping", ["x"], "this method takes an object of parameters"],
        [6, "ping", "x", "this method takes an object of parameters"],
        [7, "tools/list", [], "this method takes an object of parameters"],
        [8, "tools/call", [], "tools/call needs an object of parameters"],
        [9, "tools/call", {}, "tools/call needs a tool name"],
        [10, "tools/call", { name: "" }, "tools/call needs a tool name"],
        [11, "tools/call", { name: "nope" }, 'unknown tool "nope"'],
        [12, "tools/call", { name: "show" }, 'missing required argument "id"'],
      ] as const) {
        const response = await child.request(id, method, params);
        expect(errorOf(response)).toMatchObject({
          code: -32602,
          message,
        });
      }
      expect(resultOf(await child.request(13, "ping", {}))).toEqual({});
      expect(resultOf(await child.request(14, "tools/list", {}))).toHaveProperty(
        "tools",
      );
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("reads CRLF lines and a last line without a newline", async () => {
    const { home } = await makeMcpHome();
    const child = openSession(home);
    child.sendText(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} })}\r\n`,
    );
    expect(JSON.parse(await child.lines.next())).toMatchObject({ id: 1 });
    child.sendText(
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping", params: {} }),
    );
    const closed = await child.close();
    const lines = closed.out.split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ id: 2 });
  });

  test("a refused plugin is logged to stderr and the server still serves", async () => {
    const { home } = await makeMcpHome({ plugins: [refusedPluginPath] });
    const child = openSession(home);
    try {
      const listed = await child.request(1, "tools/list", {});
      expect(resultOf(listed).tools).toEqual(TOOLS);
    } finally {
      const closed = await child.close();
      expect(closed.err).toContain('plugin "refused"');
      expect(closed.code).toBe(0);
    }
  });

  test("a sent-rows file that cannot be read is logged to stderr", async () => {
    const { root, home } = await makeMcpHome();
    const hash = new Bun.CryptoHasher("sha1")
      .update(join(root, "store"))
      .digest("hex")
      .slice(0, 12);
    writeFileSync(join(home, `mcp-channel-${hash}.json`), "not json");
    const child = openSession(home, home, ["--claude-channel"]);
    try {
      const listed = await child.request(1, "tools/list", {});
      expect(resultOf(listed).tools).toEqual(TOOLS);
    } finally {
      const closed = await child.close();
      expect(closed.err).toContain("the sent rows could not be read");
      expect(closed.code).toBe(0);
    }
  });

  test("writes only JSON-RPC to stdout when a view logs a failure", async () => {
    const { home } = await makeMcpHome();
    seed(home, "async", { title: "Async", state: "new", mode: "async" });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const list = await child.request(2, "tools/call", {
        name: "list",
        arguments: { type: "item" },
      });
      const text = (resultOf(list).content as { text: string }[])[0]?.text ?? "";
      expect(text).toContain("error");
      expect(text).toContain("Promise");
    } finally {
      const closed = await child.close();
      for (const line of child.lines.seen) {
        expect(() => JSON.parse(line) as unknown).not.toThrow();
      }
      expect(closed.out).toContain('"jsonrpc":"2.0"');
      expect(closed.err).toContain("row failed");
      expect(closed.code).toBe(0);
    }
  });
  test("splits show actions into the lead's and the owner's", async () => {
    const { home } = await makeMcpHome({
      mcp: {
        actions: ["demo:approve", "demo:drop"],
        confirmActions: [],
      },
    });
    seed(home, "one", { title: "First", state: "new" });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const shown = await child.request(2, "tools/call", {
        name: "show",
        arguments: { id: "item:one" },
      });
      const object = structuredOf(shown);
      const actions = object.actions as { name: string }[];
      expect(actions.map((action) => action.name)).toEqual(["demo:approve"]);
      expect(object.ownerActions).toEqual([
        "demo:auto",
        "demo:label",
        "demo:drop",
      ]);
      expect(textOf(shown)).toContain("## Owner actions");
      expect(textOf(shown)).toContain("demo:drop");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("pending lists only the actions the lead may run", async () => {
    const { home } = await makeMcpHome({
      mcp: {
        actions: ["demo:approve", "demo:drop"],
        confirmActions: [],
      },
    });
    seed(home, "one", { title: "First", state: "new" });
    await addRun(home, "item:one", { prompt: "Approve?" });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const pending = await child.request(2, "tools/call", {
        name: "pending",
        arguments: {},
      });
      const items = structuredOf(pending).items as {
        actions: { plugin: string; action: string }[];
      }[];
      expect(items[0]?.actions).toEqual([
        { plugin: "demo", action: "approve" },
      ]);
      expect(textOf(pending)).toContain("- actions: demo:approve");
      expect(textOf(pending)).not.toContain("demo:drop");
      expect(textOf(pending)).not.toContain("demo:auto");
      expect(textOf(pending)).not.toContain("demo:label");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("command runs plugin verbs with input and refuses a kernel verb", async () => {
    const { home, repository } = await makeDevHome();
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const added = await child.request(2, "tools/call", {
        name: "command",
        arguments: { plugin: "dev", verb: "repo", args: ["add", "."] },
      });
      expect(resultOf(added).isError).toBeUndefined();
      expect(textOf(added)).toContain("added repo");

      const plan = await child.request(3, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "plan",
          args: ["add", "--slug", "alpha", "--title", "Alpha"],
          input: "Do the thing.\n",
        },
      });
      expect(textOf(plan).trim()).toBe("P-0001-alpha");
      expect(String(structuredOf(plan).value).trim()).toBe("P-0001-alpha");

      const task = await child.request(4, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "task",
          args: [
            "add",
            "--plan",
            "P-0001-alpha",
            "--slug",
            "first",
            "--title",
            "First task",
          ],
          input: "# Brief\n\nUse the store.\n",
        },
      });
      expect(textOf(task).trim()).toBe("T-0001-first");

      const brief = await child.request(5, "tools/call", {
        name: "section",
        arguments: { id: "T-0001-first", section: "brief" },
      });
      expect(textOf(brief)).toContain("Use the store.");

      const shortBrief = await child.request(50, "tools/call", {
        name: "section",
        arguments: { id: "T-0001", section: "BRIEF" },
      });
      expect(textOf(shortBrief)).toContain("Use the store.");

      const kernel = await child.request(6, "tools/call", {
        name: "command",
        arguments: { plugin: "serve", verb: "start" },
      });
      expect(resultOf(kernel).isError).toBe(true);
      expect(textOf(kernel)).toContain("serve");
      expect(textOf(kernel)).toContain("kernel verb");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("command runs a plugin verb whose name is also a kernel verb", async () => {
    const { home } = await makeMcpHome({ plugins: [kernelCommandPluginPath] });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const shown = await child.request(2, "tools/call", {
        name: "command",
        arguments: { plugin: "echo", verb: "show", args: ["hello"] },
      });
      expect(resultOf(shown).isError).toBeUndefined();
      expect(textOf(shown).trim()).toBe("plugin show: hello");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("command refuses a plugin whose name is also a kernel verb", async () => {
    const { home } = await makeMcpHome({ plugins: [kernelNamePluginPath] });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const refused = await child.request(2, "tools/call", {
        name: "command",
        arguments: { plugin: "serve", verb: "start", args: ["hello"] },
      });
      expect(resultOf(refused).isError).toBe(true);
      expect(textOf(refused)).toContain("serve");
      expect(textOf(refused)).toContain("kernel verb");
      expect(textOf(refused)).not.toContain("plugin start");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("command refuses settings, tui and check-load too", async () => {
    const { home } = await makeMcpHome({ plugins: [kernelSettingsPluginPath] });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      for (const [name, verb, args] of [
        ["settings", "start", ["hello"]],
        ["tui", "open", []],
        ["check-load", "run", []],
      ] as const) {
        const refused = await child.request(2, "tools/call", {
          name: "command",
          arguments: { plugin: name, verb, args: [...args] },
        });
        expect(resultOf(refused).isError).toBe(true);
        expect(textOf(refused)).toContain(name);
        expect(textOf(refused)).toContain("kernel verb");
        expect(textOf(refused)).not.toContain("plugin start");
      }
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("answer refuses a run the log does not know", async () => {
    const { home } = await makeMcpHome();
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const refused = await child.request(2, "tools/call", {
        name: "answer",
        arguments: { runId: "run-nope", waitId: "wait:1", choice: "yes" },
      });
      expect(resultOf(refused).isError).toBe(true);
      expect(textOf(refused)).toContain('no open question "wait:1" in run "run-nope"');
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("act routes an event an action emits through the opened kernel", async () => {
    const { home } = await makeMcpHome({
      plugins: [emitPluginPath],
      mcp: { actions: ["talk:say"], confirmActions: [] },
    });
    putObject(home, "thing", "a", {});
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const said = await child.request(2, "tools/call", {
        name: "act",
        arguments: { action: "talk:say", id: "thing:a" },
      });
      expect(resultOf(said).isError).toBeUndefined();
      expect(textOf(said).trim()).toBe("sent");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
    const log = openConfigLog(await readConfig(home));
    const inputs = [];
    try {
      for await (const input of log.readInputs()) inputs.push(input);
    } finally {
      await log.close();
    }
    expect(
      inputs.find((input) => input.source === "mcp" && input.sourceKey === "k1")?.payload,
    ).toMatchObject({ type: "said", object: "thing:a" });
  });

  test("act sees whether a run is active, as the command line does", async () => {
    const { home } = await makeMcpHome({
      plugins: [emitPluginPath],
      mcp: { actions: ["talk:active"], confirmActions: [] },
    });
    putObject(home, "thing", "a", {});
    const runId = await addRun(home, "thing:a", undefined);
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const active = await child.request(2, "tools/call", {
        name: "act",
        arguments: { action: "talk:active", id: "thing:a", args: { runId } },
      });
      expect(resultOf(active).isError).toBeUndefined();
      expect(textOf(active).trim()).toBe("active");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("act runs a lead rework with the mcp lead actor and refuses merge by default", async () => {
    const { home, repository } = await makeDevHome();
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      await child.request(2, "tools/call", {
        name: "command",
        arguments: { plugin: "dev", verb: "repo", args: ["add", "."] },
      });
      await child.request(3, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "plan",
          args: ["add", "--slug", "alpha", "--title", "Alpha"],
          input: "Do the thing.\n",
        },
      });
      const task = await child.request(4, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "task",
          args: [
            "add",
            "--plan",
            "P-0001-alpha",
            "--slug",
            "first",
            "--title",
            "First task",
          ],
          input: "# Brief\n",
        },
      });
      expect(textOf(task).trim()).toBe("T-0001-first");
      patchTask(home, "T-0001-first", { phase: "waiting" });
      await addRun(
        home,
        `task:${taskKey("T-0001-first")}`,
        { prompt: "Ready?" },
        ["merge", "reject", "rework", "reverify"],
      );

      const rework = await child.request(5, "tools/call", {
        name: "act",
        arguments: {
          action: "dev:rework",
          id: "T-0001-first",
          note: "cover the empty case",
        },
      });
      expect(resultOf(rework).isError).toBeUndefined();
      expect((structuredOf(rework).action as string)).toBe("rework");

      const merge = await child.request(6, "tools/call", {
        name: "act",
        arguments: { action: "dev:merge", id: "T-0001-first" },
      });
      expect(resultOf(merge).isError).toBe(true);
      expect(textOf(merge)).toContain("dev:merge");
      expect(textOf(merge)).toContain("owner");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }

    const after = taskData(home, "T-0001-first");
    expect(after.phase).toBe("running");
    expect(String(after.brief)).toContain("cover the empty case");
    const store = new SqlitePluginStore({ root: pluginStoreRoot(home) });
    const invoked = store.facts().find((fact) => fact.type === "action_invoked");
    expect(invoked?.data.actor).toEqual({ via: "mcp", id: "lead" });
  });

  test("act passes opens through when it names an existing object and drops it when not", async () => {
    const { home } = await makeMcpHome({
      plugins: [
        fileURLToPath(new URL("../../../engine/test/fixtures/plugins/opens.ts", import.meta.url)),
      ],
      mcp: { actions: ["opener:make", "opener:ghost"], confirmActions: [] },
    });
    putObject(home, "thing", "a", {});
    putObject(home, "thing", "b", {});
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      const made = await child.request(2, "tools/call", {
        name: "act",
        arguments: { action: "opener:make", id: "thing:a" },
      });
      expect(textOf(made)).toContain("made it");
      expect(structuredOf(made).opens).toBe("thing:b");
      const ghost = await child.request(3, "tools/call", {
        name: "act",
        arguments: { action: "opener:ghost", id: "thing:a" },
      });
      expect(textOf(ghost)).toContain("made a ghost");
      expect("opens" in structuredOf(ghost)).toBe(false);
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("act says why a file argument cannot be passed, and still runs the action without one", async () => {
    const { home } = await makeMcpHome({
      plugins: [fileURLToPath(new URL("../fixtures/attach.ts", import.meta.url))],
      mcp: { actions: ["filer:attach"], confirmActions: [] },
    });
    putObject(home, "thing", "a", {});
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      const refused = await child.request(2, "tools/call", {
        name: "act",
        arguments: { action: "filer:attach", id: "thing:a", args: { file: "/etc/passwd" } },
      });
      expect(resultOf(refused).isError).toBe(true);
      expect(textOf(refused)).toContain("takes a file (file)");
      expect(textOf(refused)).toContain("a client that uploads it");
      const plain = await child.request(3, "tools/call", {
        name: "act",
        arguments: { action: "filer:attach", id: "thing:a", args: { label: "x" } },
      });
      expect(resultOf(plain).isError).toBeUndefined();
      expect(textOf(plain)).toContain('got {"label":"x"}');
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("instructions follow the configured allow lists", () => {
    const none = {
      channel: { notify: [], loopAfter: 3 },
      actions: [],
      confirmActions: [],
      answers: [],
    };
    expect(instructionsFor(none)).toBe(INSTRUCTIONS);
    const info = (action: string, confirm: boolean) =>
      ({ plugin: "dev", action, name: `dev:${action}`, confirm }) as unknown as ActionInfo;
    const some = instructionsFor(
      { ...none, actions: ["dev:rework", "dev:merge", "dev:ghost"], confirmActions: ["dev:merge", "dev:other"] },
      [info("rework", false), info("merge", true)],
    );
    expect(some).toContain("dev:rework, dev:merge");
    expect(some).not.toContain("dev:other");
    expect(some).not.toContain("dev:ghost");
    expect(some).not.toContain("Owner decisions are not offered here");
  });

  test("instructions do not promise an action that asks for confirmation and is not confirmed", () => {
    const config = {
      channel: { notify: [], loopAfter: 3 },
      actions: ["dev:rework", "dev:merge"],
      confirmActions: [],
      answers: [],
    };
    const info = (action: string, confirm: boolean) =>
      ({ plugin: "dev", action, name: `dev:${action}`, confirm }) as unknown as ActionInfo;
    const text = instructionsFor(config, [info("rework", false), info("merge", true)]);
    expect(text).toContain("dev:rework");
    expect(text).not.toContain("dev:merge");
  });

  test("task edit takes the new brief as command input and refuses an empty one", async () => {
    const { home, repository } = await makeDevHome();
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const call = (id: number, verb: string, args: string[], input?: string) =>
        child.request(id, "tools/call", {
          name: "command",
          arguments: { plugin: "dev", verb, args, ...(input === undefined ? {} : { input }) },
        });
      await call(2, "repo", ["add", "."]);
      await call(3, "plan", ["add", "--slug", "alpha", "--title", "Alpha"], "Do it.\n");
      await call(4, "task", ["add", "--plan", "P-0001-alpha", "--slug", "first", "--title", "First"], "Old brief\n");
      const edited = await call(5, "task", ["edit", "T-0001-first"], "# Brief\n\nNew brief\n");
      expect(resultOf(edited).isError).toBeUndefined();
      expect(String(taskData(home, "T-0001-first").brief)).toContain("New brief");
      expect(String(taskData(home, "T-0001-first").brief)).not.toContain("Old brief");
      const empty = await call(6, "task", ["edit", "T-0001-first"]);
      expect(resultOf(empty).isError).toBe(true);
      expect(textOf(empty)).toContain("needs the new brief");
      expect(String(taskData(home, "T-0001-first").brief)).toContain("New brief");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("task update changes a not-yet-started task, and edit and update refuse one that started", async () => {
    const { home, repository } = await makeDevHome();
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const call = (id: number, verb: string, args: string[], input?: string) =>
        child.request(id, "tools/call", {
          name: "command",
          arguments: { plugin: "dev", verb, args, ...(input === undefined ? {} : { input }) },
        });
      await call(2, "repo", ["add", "."]);
      await call(3, "plan", ["add", "--slug", "alpha", "--title", "Alpha"], "Do it.\n");
      await call(4, "task", ["add", "--plan", "P-0001-alpha", "--slug", "first", "--title", "First"], "Old brief\n");
      await call(5, "task", ["add", "--plan", "P-0001-alpha", "--slug", "second", "--title", "Second", "--after", "T-0001-first"], "Second brief\n");
      expect(taskData(home, "T-0002-second").after).toEqual([taskKey("T-0001-first")]);
      const updated = await call(6, "task", ["update", "T-0002-second", "--title", "Second changed", "--after", ""]);
      expect(resultOf(updated).isError).toBeUndefined();
      expect(taskData(home, "T-0002-second").title).toBe("Second changed");
      expect(taskData(home, "T-0002-second").after).toEqual([]);

      patchTask(home, "T-0001-first", { phase: "running" });
      for (const [id, args] of [
        [7, ["edit", "T-0001-first"]],
        [8, ["update", "T-0001-first", "--title", "Other"]],
      ] as const) {
        const refused = await call(id, "task", [...args], args[0] === "edit" ? "New brief\n" : undefined);
        expect(resultOf(refused).isError).toBe(true);
        expect(textOf(refused)).toContain("only proposed or ready tasks can change");
      }
      expect(taskData(home, "T-0001-first").title).toBe("First");
      expect(String(taskData(home, "T-0001-first").brief)).toContain("Old brief");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("show of a task lists the tasks after it", async () => {
    const { home, repository } = await makeDevHome();
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const call = (id: number, verb: string, args: string[], input: string) =>
        child.request(id, "tools/call", {
          name: "command",
          arguments: { plugin: "dev", verb, args, input },
        });
      await call(2, "repo", ["add", "."], "");
      await call(3, "plan", ["add", "--slug", "alpha", "--title", "Alpha"], "Do it.\n");
      const base = ["add", "--plan", "P-0001-alpha"];
      await call(4, "task", [...base, "--slug", "first", "--title", "First"], "a\n");
      await call(5, "task", [...base, "--slug", "second", "--title", "Second", "--after", "T-0001-first"], "b\n");
      await call(6, "task", [...base, "--slug", "third", "--title", "Third", "--after", "T-0001-first"], "c\n");
      // A task of another repository that names the same bare id is not a dependent.
      const store = new SqlitePluginStore({ root: pluginStoreRoot(home) });
      const source = store.get("task", taskKey("T-0002-second"));
      if (source === undefined) throw new Error("no second task");
      store.put(
        "task",
        "other/T-0009-elsewhere",
        { ...source.data, repository: "other", after: ["T-0001-first"] },
        "test",
      );
      const shown = await child.request(7, "tools/call", {
        name: "show",
        arguments: { id: "T-0001-first" },
      });
      expect(structuredOf(shown).dependents).toEqual(["T-0002-second", "T-0003-third"]);
      expect(textOf(shown)).toContain("- after this one: T-0002-second, T-0003-third");
      const leaf = await child.request(8, "tools/call", {
        name: "show",
        arguments: { id: "T-0003-third" },
      });
      expect(structuredOf(leaf).dependents).toBeUndefined();
      expect(textOf(leaf)).not.toContain("after this one");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("cancelling a task through MCP ends the run that waits on it", async () => {
    const { home, repository } = await makeDevHome({
      mcp: { actions: ["dev:cancel", "dev:repo"], confirmActions: ["dev:cancel"] },
    });
    const child = openSession(home, repository);
    let runId = "";
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const call = (id: number, verb: string, args: string[], input?: string) =>
        child.request(id, "tools/call", {
          name: "command",
          arguments: { plugin: "dev", verb, args, ...(input === undefined ? {} : { input }) },
        });
      await call(2, "repo", ["add", "."]);
      await call(3, "plan", ["add", "--slug", "alpha", "--title", "Alpha"], "Do the thing.\n");
      await call(
        4,
        "task",
        ["add", "--plan", "P-0001-alpha", "--slug", "first", "--title", "First task"],
        "# Brief\n",
      );
      runId = await addRun(
        home,
        `task:${taskKey("T-0001-first")}`,
        { prompt: "Ready?" },
        ["merge", "reject"],
        "dev",
      );
      patchTask(home, "T-0001-first", {
        phase: "waiting",
        run: runId,
        attempt: { number: 1, run: runId, worktree: "/tmp/none", verified: "abc123" },
      });
      const cancel = await child.request(5, "tools/call", {
        name: "act",
        arguments: { action: "dev:cancel", id: "T-0001-first" },
      });
      expect(resultOf(cancel).isError).toBeUndefined();
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
    expect(taskData(home, "T-0001-first").phase).toBe("cancelled");
    const log = openConfigLog(await readConfig(home));
    try {
      const run = (await log.runs()).find((item) => item.runId === runId);
      expect(run?.active).toBe(false);
      expect((await readState(log, runId)).status).toBe("ended");
    } finally {
      await log.close();
    }
  });

  test("cancelling a task through MCP ends a run of the flow the task stored", async () => {
    const { home, repository } = await makeDevHome({
      mcp: { actions: ["dev:cancel", "dev:repo"], confirmActions: ["dev:cancel"] },
    });
    const child = openSession(home, repository);
    let runId = "";
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      const call = (id: number, verb: string, args: string[], input?: string) =>
        child.request(id, "tools/call", {
          name: "command",
          arguments: { plugin: "dev", verb, args, ...(input === undefined ? {} : { input }) },
        });
      await call(2, "repo", ["add", "."]);
      await call(3, "plan", ["add", "--slug", "alpha", "--title", "Alpha"], "Do the thing.\n");
      await call(
        4,
        "task",
        ["add", "--plan", "P-0001-alpha", "--slug", "first", "--title", "First task"],
        "# Brief\n",
      );
      runId = await addRun(
        home,
        `task:${taskKey("T-0001-first")}`,
        { prompt: "Ready?" },
        ["merge", "reject"],
        "stored-flow",
      );
      patchTask(home, "T-0001-first", {
        phase: "waiting",
        run: runId,
        flowName: "stored-flow",
        flowGraph: {
          name: "stored-flow",
          entry: "wait",
          steps: [
            {
              id: "wait",
              kind: "wait_person",
              params: { prompt: "Ready?", choices: ["merge"] },
              replay: "safe",
              next: { merge: "done", interrupted: "done" },
            },
            { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
          ],
        },
        attempt: { number: 1, run: runId, worktree: "/tmp/none", verified: "abc123" },
      });
      const cancel = await child.request(5, "tools/call", {
        name: "act",
        arguments: { action: "dev:cancel", id: "T-0001-first" },
      });
      expect(resultOf(cancel).isError).toBeUndefined();
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
    expect(taskData(home, "T-0001-first").phase).toBe("cancelled");
    const log = openConfigLog(await readConfig(home));
    try {
      const run = (await log.runs()).find((item) => item.runId === runId);
      expect(run?.active).toBe(false);
      expect((await readState(log, runId)).status).toBe("ended");
    } finally {
      await log.close();
    }
  });

  test("a confirm action runs when both MCP lists name it", async () => {
    const { home, repository } = await makeDevHome({
      mcp: {
        actions: ["dev:merge", "dev:repo"],
        confirmActions: ["dev:merge"],
      },
    });
    const child = openSession(home, repository);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      await child.request(2, "tools/call", {
        name: "command",
        arguments: { plugin: "dev", verb: "repo", args: ["add", "."] },
      });
      await child.request(3, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "plan",
          args: ["add", "--slug", "alpha", "--title", "Alpha"],
          input: "Do the thing.\n",
        },
      });
      await child.request(4, "tools/call", {
        name: "command",
        arguments: {
          plugin: "dev",
          verb: "task",
          args: [
            "add",
            "--plan",
            "P-0001-alpha",
            "--slug",
            "first",
            "--title",
            "First task",
          ],
          input: "# Brief\n",
        },
      });
      patchTask(home, "T-0001-first", {
        phase: "waiting",
        attempt: { number: 1, run: "run-1", worktree: "/tmp/none", verified: "abc123" },
      });
      const runId = await addRun(
        home,
        `task:${taskKey("T-0001-first")}`,
        { prompt: "Ready?" },
        ["merge", "reject"],
      );

      const merge = await child.request(5, "tools/call", {
        name: "act",
        arguments: { action: "dev:merge", id: "T-0001-first" },
      });
      expect(resultOf(merge).isError).toBeUndefined();
      expect(structuredOf(merge).name).toBe("dev:merge");
      expect(textOf(merge)).toContain("integration runs in the background");
      expect(textOf(merge)).not.toContain("operad running");

      const log = openConfigLog(await readConfig(home));
      try {
        const answer = await (async () => {
          for await (const input of log.readInputs()) {
            if (input.runId === runId && input.source === "person") return input;
          }
          return undefined;
        })();
        expect(answer?.payload).toMatchObject({
          kind: "person_answer",
          choice: "merge",
          actor: { via: "mcp", id: "lead" },
        });
      } finally {
        await log.close();
      }
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
    expect(String(taskData(home, "T-0001-first").brief)).toContain(
      "merge requested",
    );
  });

});

describe("operad mcp --claude-channel", () => {
  test("reports a phase change with its meta and stays silent for the rest", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", {
      title: "First",
      phase: "ready",
    });
    const child = openSession(home, home, ["--claude-channel"]);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      const init = resultOf(initialized);
      expect(init.capabilities).toEqual({
        tools: {},
        experimental: { [CHANNEL_CAPABILITY]: {} },
      });
      expect(
        (init.capabilities as { experimental: Record<string, unknown> })
          .experimental,
      ).not.toHaveProperty("claude/channel/permission");
      expect(init.instructions).toContain("one-way");
      child.notify("notifications/initialized");

      // The starting row is a baseline: a title edit that keeps state, waiting
      // and running sends nothing.
      putObject(home, "task", "T-0001-one", {
        title: "Renamed",
        phase: "ready",
      });

      // Give the edit time to be read before the run starts, so the wait is
      // not seen through it.
      await settle();

      // A wait opens and the object is not written: the wait alone reports
      // the new waiting flag even though the state stayed the same.
      await addRun(home, "task:T-0001-one", { prompt: "Approve?" });
      const waitingLine = JSON.parse(await child.lines.next()) as Record<
        string,
        unknown
      >;
      expect(waitingLine).toEqual({
        jsonrpc: "2.0",
        method: CHANNEL_METHOD,
        params: {
          content: "T-0001-one ready -> ready: Approve?",
          meta: {
            id: "T-0001-one",
            type: "task",
            state: "ready",
            previous: "ready",
            waiting: "true",
            running: "false",
            reason: "waiting",
          },
        },
      });

      putObject(home, "task", "T-0001-one", {
        title: "Running",
        phase: "running",
        note: "busy",
      });
      const phaseLine = JSON.parse(await child.lines.next()) as Record<
        string,
        unknown
      >;
      expect(phaseLine).toEqual({
        jsonrpc: "2.0",
        method: CHANNEL_METHOD,
        params: {
          content: "T-0001-one ready -> running: busy",
          meta: {
            id: "T-0001-one",
            type: "task",
            state: "running",
            previous: "ready",
            waiting: "true",
            running: "false",
            reason: "changes",
          },
        },
      });
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("--types limits the channel to the named object types", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", {
      title: "First",
      phase: "ready",
    });
    putObject(home, "note", "n-1", { title: "Note", state: "open" });
    const child = openSession(home, home, [
      "--claude-channel",
      "--types",
      "note",
    ]);
    try {
      await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      child.notify("notifications/initialized");

      putObject(home, "task", "T-0001-one", {
        title: "First",
        phase: "running",
      });
      putObject(home, "note", "n-1", { title: "Note", state: "closed" });

      const line = JSON.parse(await child.lines.next()) as Record<
        string,
        unknown
      >;
      expect(line).toEqual({
        jsonrpc: "2.0",
        method: CHANNEL_METHOD,
        params: {
          content: "n-1 open -> closed",
          meta: {
            id: "n-1",
            type: "note",
            state: "closed",
            previous: "open",
            waiting: "false",
            running: "false",
            reason: "changes",
          },
        },
      });
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("without the flag there is no capability and no notification", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", {
      title: "First",
      phase: "ready",
    });
    const child = openSession(home);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(resultOf(initialized).capabilities).toEqual({ tools: {} });

      putObject(home, "task", "T-0001-one", {
        title: "First",
        phase: "running",
      });
      child.notify("notifications/initialized");
      // Nothing is waited for here, so give a notification time to arrive.
      await settle();
      const ping = await child.request(2, "ping", {});
      expect(resultOf(ping)).toEqual({});
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.out).not.toContain(CHANNEL_METHOD);
    }
  });

  test("a flipped running flag alone is not reported", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", { title: "First", phase: "ready" });
    const child = openSession(home, home, ["--claude-channel"]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      const runId = await addRun(home, "task:T-0001-one", undefined);
      const log = openConfigLog(await readConfig(home));
      try {
        await log.endRun(runId);
      } finally {
        await log.close();
      }
      // Both flips were silent: the first block is the state change after them.
      putObject(home, "task", "T-0001-one", { title: "First", phase: "running" });
      const line = JSON.parse(await child.lines.next()) as {
        params: { content: string };
      };
      expect(line.params.content).toBe("T-0001-one ready -> running");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("nothing is written before notifications/initialized arrives", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", { title: "First", phase: "ready" });
    const child = openSession(home, home, ["--claude-channel"]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      putObject(home, "task", "T-0001-one", { title: "First", phase: "running" });
      await settle();
      expect(child.lines.seen).toHaveLength(1);
      expect(child.lines.seen.join("\n")).not.toContain(CHANNEL_METHOD);

      child.notify("notifications/initialized");
      const line = JSON.parse(await child.lines.next()) as {
        method: string;
        params: { content: string };
      };
      expect(line.method).toBe(CHANNEL_METHOD);
      expect(line.params.content).toBe("T-0001-one ready -> running");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("a new object reports new -> state, and a --types list names several types", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    putObject(home, "task", "T-0001-one", { title: "First", phase: "ready" });
    const child = openSession(home, home, [
      "--claude-channel",
      "--types",
      "task,note",
    ]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      putObject(home, "task", "T-0002-two", { title: "Two", phase: "ready" });
      const task = JSON.parse(await child.lines.next()) as {
        params: { content: string; meta: Record<string, string> };
      };
      expect(task.params.content).toBe("T-0002-two new -> ready");
      expect(task.params.meta.previous).toBe("new");
      putObject(home, "note", "n-1", { title: "Note", state: "open" });
      const note = JSON.parse(await child.lines.next()) as {
        params: { content: string };
      };
      expect(note.params.content).toBe("n-1 new -> open");
      // T-0001-one existed at the start: it produced nothing.
      expect(child.lines.seen.join("\n")).not.toContain("T-0001-one");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("the config's repo list filters without a flag", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"], repos: ["operad"] } },
    });
    putObject(home, "task", "t-comonad", {
      title: "Other",
      phase: "ready",
      repo: "comonad",
    });
    putObject(home, "task", "t-operad", {
      title: "Ours",
      phase: "ready",
      repo: "operad",
    });
    putObject(home, "note", "n-1", { title: "Note", state: "open" });
    const child = openSession(home, home, ["--claude-channel"]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      putObject(home, "task", "t-comonad", {
        title: "Other",
        phase: "running",
        repo: "comonad",
      });
      putObject(home, "note", "n-1", { title: "Note", state: "closed" });
      const barrier = JSON.parse(await child.lines.next()) as {
        params: { meta: { id: string } };
      };
      expect(barrier.params.meta.id).toBe("n-1");
      putObject(home, "task", "t-operad", {
        title: "Ours",
        phase: "running",
        repo: "operad",
      });
      putObject(home, "note", "n-1", { title: "Note", state: "open" });
      const seen = [
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
      ];
      expect(seen.map((line) => line.params.meta.id).sort()).toEqual([
        "n-1",
        "t-operad",
      ]);
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("a config repo list starts when no loaded plugin registers repositories", async () => {
    const { home } = await makeMcpHome({
      mcp: { channel: { notify: ["changes"], repos: ["operad"] } },
    });
    const child = startProcess(home, home, ["--claude-channel"]);
    try {
      const response = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(response.result).toBeDefined();
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.err).not.toContain("not a configured repository");
    }
  });

  test("an unknown repo in the config names the config key", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"], repos: ["ghost"] } },
    });
    const child = startProcess(home, home, ["--claude-channel"]);
    const closed = await child.close();
    expect(closed.code).toBe(2);
    expect(closed.err).toContain('mcp.channel.repos: "ghost" is not a configured repository');
    expect(closed.err).not.toContain("mcp --repos:");
    expect(closed.out).toBe("");
  });

  test("--repos overrides the config's repo list", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"], repos: ["comonad"] } },
    });
    putObject(home, "task", "t-comonad", {
      title: "Other",
      phase: "ready",
      repo: "comonad",
    });
    putObject(home, "task", "t-operad", {
      title: "Ours",
      phase: "ready",
      repo: "operad",
    });
    putObject(home, "note", "n-1", { title: "Note", state: "open" });
    const child = openSession(home, home, [
      "--claude-channel",
      "--repos",
      "operad",
    ]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      // The config lists comonad; the flag says operad. The no-repo note is the
      // barrier: it always sends, and it would come after a comonad block.
      putObject(home, "task", "t-comonad", {
        title: "Other",
        phase: "running",
        repo: "comonad",
      });
      putObject(home, "note", "n-1", { title: "Note", state: "closed" });
      const barrier = JSON.parse(await child.lines.next()) as {
        params: { meta: { id: string } };
      };
      expect(barrier.params.meta.id).toBe("n-1");
      putObject(home, "task", "t-operad", {
        title: "Ours",
        phase: "running",
        repo: "operad",
      });
      putObject(home, "note", "n-1", { title: "Note", state: "open" });
      const seen = [
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
      ];
      expect(seen.map((line) => line.params.meta.id).sort()).toEqual([
        "n-1",
        "t-operad",
      ]);
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("--repos= and repeated flags are read together", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"], repos: ["comonad"] } },
    });
    putObject(home, "task", "t-comonad", {
      title: "Other",
      phase: "ready",
      repo: "comonad",
    });
    putObject(home, "task", "t-operad", {
      title: "Ours",
      phase: "ready",
      repo: "operad",
    });
    const child = startProcess(home, home, [
      "--claude-channel",
      "--repos=operad",
      "--repos=comonad",
    ]);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
      child.notify("notifications/initialized");
      putObject(home, "task", "t-comonad", {
        title: "Other",
        phase: "running",
        repo: "comonad",
      });
      putObject(home, "task", "t-operad", {
        title: "Ours",
        phase: "running",
        repo: "operad",
      });
      const seen = [
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
        JSON.parse(await child.lines.next()) as { params: { meta: { id: string } } },
      ];
      expect(seen.map((line) => line.params.meta.id).sort()).toEqual([
        "t-comonad",
        "t-operad",
      ]);
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
    }
  });

  test("--repos names an unknown repo, and a missing value, as a usage error", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    for (const [args, message] of [
      [["--claude-channel", "--repos", "operad,ghost"], '"ghost"'],
      [["--claude-channel", "--repos"], "--repos needs"],
      [["--claude-channel", "--repos="], "--repos needs"],
      [["--claude-channel", "--repos", ","], "--repos needs"],
    ] as const) {
      const child = startProcess(home, home, args);
      const closed = await child.close();
      expect(closed.code).toBe(2);
      expect(closed.err).toContain(message);
      expect(closed.out).toBe("");
    }
  });

  test("--types names an unknown type, and a missing value, as a usage error", async () => {
    const { home } = await makeMcpHome({
      plugins: [channelPluginPath],
      mcp: { channel: { notify: ["changes"] } },
    });
    for (const [args, message] of [
      [["--claude-channel", "--types", "task,ghost"], '"ghost"'],
      [["--claude-channel", "--types"], "--types needs"],
    ] as const) {
      const child = startProcess(home, home, args);
      const closed = await child.close();
      expect(closed.code).toBe(2);
      expect(closed.err).toContain(message);
      expect(closed.out).toBe("");
    }
  });
});

describe("operad mcp hierarchy", () => {
  test("list takes root and parent, with or without a type", async () => {
    const { home } = await makeMcpHome({ plugins: [treePluginPath] });
    putObject(home, "group", "g1", { title: "G1" });
    putObject(home, "leaf", "a", { state: "open", parent: "group:g1" });
    putObject(home, "leaf", "b", { state: "merged", parent: "group:g1" });
    putObject(home, "leaf", "d", { state: "open" });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.0" },
      });
      child.notify("notifications/initialized");
      const rowsOf = async (id: number, args: Record<string, unknown>) => {
        const response = await child.request(id, "tools/call", { name: "list", arguments: args });
        return {
          rows: (structuredOf(response).rows as { id: string; parent?: string }[]),
          hidden: structuredOf(response).hidden,
        };
      };
      expect((await rowsOf(2, { root: true })).rows.map((row) => row.id)).toEqual(["g1", "d"]);
      expect((await rowsOf(3, { type: "leaf", root: true })).rows.map((row) => row.id)).toEqual([
        "d",
      ]);
      const kids = await rowsOf(4, { parent: "group:g1" });
      expect(kids.rows.map((row) => row.id)).toEqual(["a"]);
      expect(kids.rows[0]?.parent).toBe("group:g1");
      expect(kids.hidden).toBe(1);
      expect((await rowsOf(5, { type: "leaf", parent: "group:nothing" })).rows).toEqual([]);
      const bad = await child.request(6, "tools/call", { name: "list", arguments: {} });
      expect(resultOf(bad).isError).toBe(true);
    } finally {
      await child.close();
    }
  });
});
