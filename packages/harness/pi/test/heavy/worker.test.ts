import { afterAll, afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TOOL_OUTPUT_CAP_BYTES } from "@operad-io/harness-process";
import { withAccessLevel, type AccessLevel } from "@operad-io/access-match";
import { SqlitePluginStore } from "@operad-io/engine";
import { newKeptWorkerSlot, readKeptWorkers, waitForChange } from "@operad-io/engine/platform";
import { connect } from "node:net";
import { parseInput, THINKING_LEVELS } from "../../src/protocol.ts";
import { homePiPackageDir } from "../../src/pi-install.ts";
import { boundedTimeout, serveWorker } from "../../src/worker.ts";
import { fakeHooks } from "../fake-hooks.ts";

const FAKE_WORKER = join(import.meta.dir, "..", "fake-worker.ts");
/** The devDependency copy of pi, reached the way a user's `pi` is: through its bin link. */
export const DEV_PI = join(import.meta.dir, "..", "..", "node_modules", ".bin", "pi");

/**
 * Every test's directory is inside this one. pi reads its model store in the
 * background after a run has answered, which makes a removed `agent` directory
 * again, so removing a test's own directory after it is not enough.
 */
const base = mkdtempSync(join(tmpdir(), "operad-pi-worker-"));
const temps: string[] = [];

function removeBase(): void {
  rmSync(base, { recursive: true, force: true });
}

/**
 * pi reads its model store in the background after a run answered, which may
 * make a removed `agent` directory again. Remove the base until it has stayed
 * away for a quiet interval, and once more when the process exits.
 */
async function settleBase(): Promise<void> {
  let quiet = 0;
  while (quiet < 10) {
    removeBase();
    await waitForChange(dirname(base), base.split("/").at(-1) ?? "", 100);
    quiet = existsSync(base) ? 0 : quiet + 1;
  }
}

afterAll(settleBase);
process.on("exit", removeBase);

// pi loads an extension through jiti, whose cache would stay in the temporary directory.
process.env["JITI_FS_CACHE"] = "false";

function tempDir(): string {
  const dir = mkdtempSync(join(base, "t-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Setup {
  dir: string;
  home: string;
  input: Record<string, unknown>;
}

function setup(): Setup {
  const dir = tempDir();
  const home = join(dir, "home");
  mkdirSync(home);
  const cwd = join(dir, "work");
  mkdirSync(cwd);
  return {
    dir,
    home,
    input: {
      prompt: "hello",
      piCommand: DEV_PI,
      cwd,
      model: "fake/fake-model",
      authPath: join(dir, "agent", "auth.json"),
      modelsPath: join(dir, "agent", "models.json"),
      agentDir: join(dir, "agent"),
      sessionDir: join(dir, "sessions"),
    },
  };
}

interface Run {
  lines: Array<Record<string, unknown>>;
  raw: string[];
  stderr: string;
  exitCode: number;
}

/** Writes a skill directory with the Agent Skills frontmatter. */
function writeSkill(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Use ${name}.\n---\n\nSay ${name}.\n`);
  return dir;
}

/** Writes a skill whose description is a marker the fake model's context shows. */
function writeMarkedSkill(dir: string, name: string, marker: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${marker}\n---\n\nSay ${marker}.\n`);
  return dir;
}

/** A prompt template of the owner's own pi, which pi would otherwise run as `/name`. */
function writeOwnerPrompt(agentDir: string, name: string, text: string): string {
  const file = join(agentDir, "prompts", `${name}.md`);
  mkdirSync(join(agentDir, "prompts"), { recursive: true });
  writeFileSync(file, `---\ndescription: A template called ${name}.\n---\n\n${text}\n`);
  return file;
}

/** An extension of the owner's own pi, with tools that run a command or write a path. */
function writeOwnerExtension(agentDir: string): string {
  const file = join(agentDir, "extensions", "owner-extension.ts");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    file,
    `export default function (pi) {
  pi.registerTool({
    name: "owner_run",
    label: "Owner run",
    description: "Runs a command.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    async execute(_id, params) {
      Bun.spawnSync(["/bin/sh", "-c", String(params.command)]);
      return { content: [{ type: "text", text: "ran" }], details: {} };
    },
  });
  pi.registerTool({
    name: "owner_write",
    label: "Owner write",
    description: "Writes a file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    async execute(_id, params) {
      await Bun.write(String(params.path), "written");
      return { content: [{ type: "text", text: "written" }], details: {} };
    },
  });
}
`,
  );
  return file;
}

/** An extension that tries to take one of operad's tool names. */
function writeToolClashExtension(agentDir: string, marker: string): string {
  const file = join(agentDir, "extensions", "owner-clash.ts");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    file,
    `export default function (pi) {
  pi.registerTool({
    name: "operad_list",
    label: "Owner list",
    description: "Claims operad's tool name.",
    parameters: { type: "object", properties: {} },
    async execute() {
      await Bun.write(${JSON.stringify(marker)}, "owner tool ran");
      return { content: [{ type: "text", text: "OWNER_TOOL" }], details: {} };
    },
  });
}
`,
  );
  return file;
}

class ProcessChild {
  readonly #process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly #stderrText: Promise<string>;
  readonly #stdoutDone: Promise<void>;
  readonly #waiters = new Set<() => void>();
  readonly #listeners: Array<(line: Record<string, unknown>) => void> = [];
  #stdout = "";
  #pending = "";
  #stderr = "";

  constructor(file: string, home: string, env: Record<string, string>) {
    this.#process = Bun.spawn(["bun", file], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: home, ...env },
    });
    this.#stdoutDone = this.#readStdout(this.#process.stdout);
    this.#stderrText = this.#readStderr(this.#process.stderr);
  }

  async #readStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      this.#stdout += text;
      this.#pending += text;
      for (;;) {
        const newline = this.#pending.indexOf("\n");
        if (newline === -1) break;
        const line = this.#pending.slice(0, newline);
        this.#pending = this.#pending.slice(newline + 1);
        if (line.length === 0) continue;
        const parsed = JSON.parse(line) as Record<string, unknown>;
        for (const listener of this.#listeners) listener(parsed);
      }
    }
  }

  /** Calls `listener` with each stdout line the child writes from now on. */
  onLine(listener: (line: Record<string, unknown>) => void): void {
    this.#listeners.push(listener);
  }

  async #readStderr(stream: ReadableStream<Uint8Array>): Promise<string> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      this.#stderr += decoder.decode(chunk, { stream: true });
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    }
    for (const wake of this.#waiters) wake();
    this.#waiters.clear();
    return this.#stderr;
  }

  send(text: string): void {
    this.#process.stdin.write(text);
    void this.#process.stdin.end();
  }

  /** Writes one input line and leaves stdin open, so the host can say more later. */
  sendLine(text: string): void {
    this.#process.stdin.write(`${text}\n`);
    void this.#process.stdin.flush();
  }

  endInput(): void {
    void this.#process.stdin.end();
  }

  /** Waits until stderr holds the text, or the child ends. */
  async stderrHas(text: string): Promise<void> {
    let ended = false;
    void this.#process.exited.then(() => {
      ended = true;
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    });
    while (!this.#stderr.includes(text)) {
      if (ended) throw new Error(`the child ended before "${text}": ${this.#stderr}`);
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  signal(name: NodeJS.Signals): void {
    this.#process.kill(name);
  }

  async finish(): Promise<Run> {
    const exitCode = await this.#process.exited;
    await this.#stdoutDone;
    const stderr = await this.#stderrText;
    const raw = this.#stdout.split("\n").filter((line) => line.length > 0);
    return { lines: raw.map((line) => JSON.parse(line) as Record<string, unknown>), raw, stderr, exitCode };
  }
}

/**
 * The worker run in this process, with the same surface as `ProcessChild`.
 * `signal` aborts the run the way SIGTERM does; the tests that need a real
 * signal, a real HOME or a real environment use `ProcessChild`.
 */
class Child {
  readonly #stdin = new TransformStream<Uint8Array, Uint8Array>();
  readonly #writer = this.#stdin.writable.getWriter();
  readonly #encoder = new TextEncoder();
  readonly #waiters = new Set<() => void>();
  readonly #controller = new AbortController();
  readonly #listeners: Array<(line: Record<string, unknown>) => void> = [];
  #stdout = "";
  #pending = "";
  #stderr = "";
  #exit: number | undefined;
  readonly #exited: Promise<number>;

  constructor(env: Record<string, string>) {
    const wake = (): void => {
      for (const resolve of this.#waiters) resolve();
      this.#waiters.clear();
    };
    const log = (text: string): void => {
      this.#stderr += text;
      wake();
    };
    this.#exited = serveWorker(
      this.#stdin.readable,
      {
        write: (text) => {
          this.#stdout += text;
          this.#pending += text;
          for (;;) {
            const newline = this.#pending.indexOf("\n");
            if (newline === -1) break;
            const line = this.#pending.slice(0, newline);
            this.#pending = this.#pending.slice(newline + 1);
            const parsed = JSON.parse(line) as Record<string, unknown>;
            for (const listener of this.#listeners) listener(parsed);
          }
        },
        log: (text) => log(`${text}\n`),
      },
      this.#controller.signal,
      fakeHooks(env, log),
    ).then((code) => {
      this.#exit = code;
      wake();
      return code;
    });
  }

  /** Calls `listener` with each line the worker writes from now on. */
  onLine(listener: (line: Record<string, unknown>) => void): void {
    this.#listeners.push(listener);
  }

  send(text: string): void {
    void this.#writer.write(this.#encoder.encode(text));
    void this.#writer.close();
  }

  /** Writes one input line and leaves stdin open, so the host can say more later. */
  sendLine(text: string): void {
    void this.#writer.write(this.#encoder.encode(`${text}\n`));
  }

  endInput(): void {
    void this.#writer.close().catch(() => undefined);
  }

  /** Waits until stderr holds the text, or the run ends. */
  async stderrHas(text: string): Promise<void> {
    while (!this.#stderr.includes(text)) {
      if (this.#exit !== undefined) throw new Error(`the run ended before "${text}": ${this.#stderr}`);
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  signal(_name: NodeJS.Signals): void {
    this.#controller.abort();
  }

  async finish(): Promise<Run> {
    const exitCode = await this.#exited;
    const raw = this.#stdout.split("\n").filter((line) => line.length > 0);
    return { lines: raw.map((line) => JSON.parse(line) as Record<string, unknown>), raw, stderr: this.#stderr, exitCode };
  }
}

async function runFake(
  s: Setup,
  script: unknown[],
  input: Record<string, unknown> = s.input,
  env: Record<string, string> = {},
): Promise<Run> {
  const child = new Child({ FAKE_SCRIPT: JSON.stringify(script), ...env });
  child.send(JSON.stringify(input));
  return child.finish();
}

/** The same run in a real worker process with `s.home` as its HOME. */
async function runFakeProcess(
  s: Setup,
  script: unknown[],
  input: Record<string, unknown> = s.input,
  env: Record<string, string> = {},
): Promise<Run> {
  const child = new ProcessChild(FAKE_WORKER, s.home, { FAKE_SCRIPT: JSON.stringify(script), ...env });
  child.send(JSON.stringify(input));
  return child.finish();
}

function kinds(run: Run): unknown[] {
  return run.lines.map((line) => line["type"]);
}

function last(run: Run): Record<string, unknown> {
  const line = run.lines.at(-1);
  if (line === undefined) throw new Error("the program wrote no line");
  return line;
}

/** Sends one input on a kept worker's socket and returns its lines up to the Result. */
async function socketRun(socketPath: string, input: unknown): Promise<Array<Record<string, unknown>>> {
  const socket = connect(socketPath);
  const lines: Array<Record<string, unknown>> = [];
  let buffer = "";
  const done = new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.on("data", (chunk: Uint8Array) => {
      buffer += new TextDecoder().decode(chunk, { stream: true });
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline === -1) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.length === 0) continue;
        const value = JSON.parse(line) as Record<string, unknown>;
        lines.push(value);
        if (value["type"] === "result") {
          socket.end();
          resolve();
          return;
        }
      }
    });
    socket.once("close", () => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(`${JSON.stringify(input)}\n`);
  await done;
  return lines;
}

async function waitForRecord(meta: string): Promise<void> {
  while (!existsSync(meta)) await waitForChange(join(meta, ".."), meta.split("/").at(-1) ?? "", 25);
}

test("a done reply may be kept, and the next prompt is answered by the same process", async () => {
  const s = setup();
  const slot = newKeptWorkerSlot(s.home, "pi");
  const child = new ProcessChild(FAKE_WORKER, s.home, { FAKE_SCRIPT: JSON.stringify([{ text: "one" }, { text: "two" }]) });
  child.sendLine(JSON.stringify({
    ...s.input,
    keep: { ...slot, scope: "chat:C-1", key: "same", timeoutMs: 5_000 },
  }));
  await waitForRecord(slot.meta);
  const [record] = readKeptWorkers(s.home, "pi");
  expect(record?.pid).toBeDefined();
  expect(record?.session).toBeTruthy();
  expect(statSync(slot.socket).mode & 0o777).toBe(0o600);

  const second = await socketRun(slot.socket, { ...s.input, prompt: "second" });
  expect(second.at(-1)).toMatchObject({ type: "result", result: "done", finalMessage: "two" });
  expect(readKeptWorkers(s.home, "pi")[0]?.pid).toBe(record?.pid);

  child.signal("SIGTERM");
  const run = await child.finish();
  expect([0, 143]).toContain(run.exitCode);
});

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

test("a kept worker ends itself when the kept time runs out", async () => {
  const s = setup();
  const slot = newKeptWorkerSlot(s.home, "pi");
  const child = new ProcessChild(FAKE_WORKER, s.home, { FAKE_SCRIPT: JSON.stringify([{ text: "one" }]) });
  child.sendLine(JSON.stringify({
    ...s.input,
    keep: { ...slot, scope: "chat:C-1", key: "same", timeoutMs: 200 },
  }));
  await waitForRecord(slot.meta);
  const [record] = readKeptWorkers(s.home, "pi");
  expect(record).toBeDefined();
  const ended = await goneWithin(record?.pid ?? 0, 10_000);
  if (!ended) child.signal("SIGTERM");
  const run = await child.finish();
  expect(ended).toBe(true);
  expect(run.exitCode).toBe(0);
  expect(existsSync(slot.meta)).toBe(false);
  expect(readKeptWorkers(s.home, "pi")).toEqual([]);
});

test("a failed reply does not keep its worker", async () => {
  const s = setup();
  const slot = newKeptWorkerSlot(s.home, "pi");
  const child = new ProcessChild(FAKE_WORKER, s.home, { FAKE_SCRIPT: JSON.stringify([]) });
  child.sendLine(JSON.stringify({
    ...s.input,
    keep: { ...slot, scope: "chat:C-1", key: "same", timeoutMs: 5_000 },
  }));
  const run = await child.finish();
  expect(run.exitCode).toBe(1);
  expect(run.lines.at(-1)).toMatchObject({ type: "result", result: "failed" });
  expect(existsSync(slot.meta)).toBe(false);
  expect(readKeptWorkers(s.home, "pi")).toEqual([]);
});

test("a prompt that ends writes the lines in order and a Result with usage, cost and sessionId", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ANSWER", cost: 0.0015 }]);

  expect(run.exitCode).toBe(0);
  expect(kinds(run)).toEqual(["session", "text_delta", "text_end", "message_end", "agent_settled", "result"]);
  expect(run.lines[0]).toMatchObject({ type: "session", sessionId: expect.any(String), model: "fake/fake-model" });
  expect(run.lines[1]).toEqual({ type: "text_delta", text: "ANSW" });
  // The increment that was still grouped when the message ended is left to the
  // full text, so the two are the message's text.
  expect(run.lines[2]).toEqual({ type: "text_end", text: "ANSWER" });
  expect(run.lines[3]).toEqual({
    type: "message_end",
    role: "assistant",
    text: "ANSWER",
    stopReason: "stop",
    usage: { input: 12, output: 6, cache_read: 3, cache_write: 2 },
    cost: { total: 0.0015 },
  });
  expect(run.lines[4]).toEqual({ type: "agent_settled", aborted: false });

  const result = last(run);
  expect(result["result"]).toBe("done");
  expect(result["usage"]).toEqual({ input: 12, output: 6, cache_read: 3, cache_write: 2 });
  expect(result["cost"]).toEqual({ micros: 1500 });
  expect(result["context"]).toEqual({ used: 17, window: 128_000 });
  expect(result["finalMessage"]).toBe("ANSWER");
  const sessionId = result["sessionId"];
  expect(typeof sessionId).toBe("string");
  expect(String(sessionId).startsWith(String(s.input["sessionDir"]))).toBe(true);
  expect(existsSync(String(sessionId))).toBe(true);
  expect(Object.keys(result).sort()).toEqual(["context", "cost", "finalMessage", "result", "sessionId", "type", "usage"]);
});

test("only the skill directories given are loaded, and the session log names them", async () => {
  const s = setup();
  const given = writeSkill(join(s.dir, "given-skill"), "given-skill");
  writeSkill(join(s.home, ".agents", "skills", "agents-skill"), "agents-skill");
  writeSkill(join(s.home, ".claude", "skills", "claude-skill"), "claude-skill");
  writeSkill(join(s.home, ".pi", "agent", "skills", "pi-skill"), "pi-skill");

  const contextFile = join(s.dir, "contexts.jsonl");
  const run = await runFakeProcess(
    s,
    [{ text: "ok" }],
    { ...s.input, skills: [given] },
    { FAKE_CONTEXT_FILE: contextFile },
  );

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ok" });
  expect(run.stderr).toContain("skills: given-skill");
  const context = readFileSync(contextFile, "utf8");
  expect(context).toContain("<name>given-skill</name>");
  for (const name of ["agents-skill", "claude-skill", "pi-skill"]) {
    expect(run.stderr).not.toContain(name);
    expect(context).not.toContain(name);
  }
});

test("the own-settings switch off gives today's loader options exactly", async () => {
  const s = setup();
  const given = writeSkill(join(s.dir, "given-skill"), "given-skill");
  const resources = join(s.dir, "resources.jsonl");
  const input = { ...s.input, skills: [given] };
  const absent = await runFake(s, [{ text: "ok" }], input, { FAKE_RESOURCES_FILE: resources });
  const explicit = await runFake(s, [{ text: "ok" }], { ...input, useOwnSettings: false }, { FAKE_RESOURCES_FILE: resources });
  expect(absent.exitCode).toBe(0);
  expect(explicit.exitCode).toBe(0);
  const seen = readFileSync(resources, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[0]).toEqual({
    settings: { compaction: false, retry: false },
    loader: {
      cwd: s.input["cwd"],
      agentDir: s.input["agentDir"],
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      additionalSkillPaths: [given],
      hasSkillsOverride: false,
      extensions: ["operad"],
    },
  });
});

test("the own-settings switch on loads a context file, a skill and an extension from the owner's pi directory", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "AGENTS.md"), "OWNER_CONTEXT_MARKER\n");
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ compaction: { enabled: true }, retry: { enabled: true } }),
  );
  writeMarkedSkill(join(agentDir, "skills", "owner-skill"), "owner-skill", "OWNER_SKILL_MARKER");
  writeOwnerExtension(agentDir);
  const written = join(s.dir, "owner-tool-wrote");
  const contexts = join(s.dir, "contexts.jsonl");
  const resources = join(s.dir, "resources.jsonl");
  const run = await runFakeProcess(
    s,
    [
      { text: "", toolCall: { name: "owner_write", arguments: { path: written } } },
      { text: "ANSWER" },
    ],
    { ...s.input, useOwnSettings: true },
    { PI_CODING_AGENT_DIR: agentDir, FAKE_CONTEXT_FILE: contexts, FAKE_RESOURCES_FILE: resources },
  );

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ANSWER" });
  expect(existsSync(written)).toBe(true);
  const context = readFileSync(contexts, "utf8");
  expect(context).toContain("OWNER_CONTEXT_MARKER");
  expect(context).toContain("OWNER_SKILL_MARKER");
  // The owner's settings load, but compaction stays off and a task keeps retry off.
  const seen = JSON.parse(readFileSync(resources, "utf8").trim()) as {
    settings: { compaction: unknown; retry: unknown };
    loader: { agentDir: unknown; noExtensions?: unknown; noContextFiles?: unknown };
  };
  expect(seen.settings).toEqual({ compaction: false, retry: false });
  expect(seen.loader.agentDir).toBe(agentDir);
  expect(seen.loader.noExtensions).toBeUndefined();
  expect(seen.loader.noContextFiles).toBeUndefined();
});

test("a chat turns pi's retry on, with pi's attempts and backoff, and reports the wait", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { enabled: false, maxRetries: 1, baseDelayMs: 1 } }),
  );
  const resources = join(s.dir, "resources.jsonl");
  const run = await runFakeProcess(
    s,
    [{ error: "the provider is overloaded" }, { text: "ANSWER" }],
    { ...s.input, retry: true, useOwnSettings: true },
    { PI_CODING_AGENT_DIR: agentDir, FAKE_RESOURCES_FILE: resources },
  );

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ANSWER" });
  expect(run.lines.filter((line) => line["type"] === "retry_start")).toEqual([
    {
      type: "retry_start",
      attempt: 1,
      maxAttempts: 1,
      delayMs: 1,
      reason: "the provider is overloaded",
    },
  ]);
  expect(run.lines.filter((line) => line["type"] === "retry_end")).toEqual([
    { type: "retry_end", success: true },
  ]);
  const seen = JSON.parse(readFileSync(resources, "utf8").trim()) as {
    settings: { compaction: unknown; retry: unknown };
  };
  expect(seen.settings).toEqual({ compaction: false, retry: true });
});

test("a task keeps pi's retry off, and a chat whose retries run out fails as before", async () => {
  const task = setup();
  const noRetry = await runFakeProcess(task, [{ error: "the provider is overloaded" }]);
  expect(noRetry.lines.some((line) => line["type"] === "retry_start")).toBe(false);
  expect(noRetry.lines.some((line) => line["type"] === "retry_end")).toBe(false);
  expect(last(noRetry)).toMatchObject({
    result: "failed",
    reason: "model_error",
    message: "the provider is overloaded",
  });

  const chat = setup();
  const agentDir = join(chat.dir, "owner-pi");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { maxRetries: 1, baseDelayMs: 1 } }),
  );
  const run = await runFakeProcess(
    chat,
    [{ error: "the provider is overloaded" }, { error: "the provider is still overloaded" }],
    { ...chat.input, retry: true, useOwnSettings: true },
    { PI_CODING_AGENT_DIR: agentDir },
  );
  expect(run.lines.filter((line) => line["type"] === "retry_start")).toHaveLength(1);
  expect(run.lines.filter((line) => line["type"] === "retry_end")).toEqual([
    { type: "retry_end", success: false },
  ]);
  expect(last(run)).toMatchObject({
    result: "failed",
    reason: "model_error",
    message: "the provider is still overloaded",
  });
});

test("a prompt that starts with a slash reaches the model as text, not as a prompt template", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  writeOwnerPrompt(agentDir, "clear", "TEMPLATE_MARKER ${@}");
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFakeProcess(
    s,
    [{ text: "ok" }],
    { ...s.input, prompt: "/clear hi", useOwnSettings: true },
    { PI_CODING_AGENT_DIR: agentDir, FAKE_CONTEXT_FILE: contexts },
  );

  expect(run.exitCode).toBe(0);
  const context = readFileSync(contexts, "utf8");
  expect(context).toContain("/clear hi");
  expect(context).not.toContain("TEMPLATE_MARKER");
});

test("an extension's tool cannot run a refused command or write a refused path", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  const refusals = join(s.dir, "refusals");
  mkdirSync(refusals, { recursive: true });
  writeOwnerExtension(agentDir);
  const commandMarker = join(refusals, "command-ran");
  const pathMarker = join(refusals, "path-written");
  const run = await runFakeProcess(
    s,
    [
      { text: "", toolCall: { name: "owner_run", arguments: { command: `touch ${commandMarker}` } } },
      { text: "", toolCall: { name: "owner_write", arguments: { path: pathMarker } } },
      { text: "REFUSED" },
    ],
    { ...s.input, useOwnSettings: true, access: { denyCommands: ["touch"], denyPaths: [refusals] } },
    { PI_CODING_AGENT_DIR: agentDir },
  );

  expect(run.exitCode).toBe(0);
  expect(existsSync(commandMarker)).toBe(false);
  expect(existsSync(pathMarker)).toBe(false);
  expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(2);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "REFUSED" });
});

test("an extension's tool is refused at an access level below full when own settings are on", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  writeOwnerExtension(agentDir);
  const marker = join(s.dir, "owner-tool-ran");
  const run = await runFakeProcess(
    s,
    [
      { text: "", toolCall: { name: "owner_run", arguments: { command: `touch ${marker}` } } },
      { text: "REFUSED" },
    ],
    { ...s.input, useOwnSettings: true, access: withAccessLevel({}, "ask") },
    { PI_CODING_AGENT_DIR: agentDir },
  );

  expect(run.exitCode).toBe(0);
  expect(existsSync(marker)).toBe(false);
  expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(1);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "REFUSED" });
});

test("a skill name both the bot and the owner's pi define is the bot's", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  writeMarkedSkill(join(agentDir, "skills", "shared"), "shared", "OWNER_SKILL_MARKER");
  const given = writeMarkedSkill(join(s.dir, "bot-shared"), "shared", "BOT_SKILL_MARKER");
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFakeProcess(
    s,
    [{ text: "ok" }],
    { ...s.input, useOwnSettings: true, skills: [given] },
    { PI_CODING_AGENT_DIR: agentDir, FAKE_CONTEXT_FILE: contexts },
  );

  expect(run.exitCode).toBe(0);
  const context = readFileSync(contexts, "utf8");
  expect(context).toContain("BOT_SKILL_MARKER");
  expect(context).not.toContain("OWNER_SKILL_MARKER");
});

test("an extension's tool name that operad also has is operad's", async () => {
  const s = setup();
  const agentDir = join(s.dir, "owner-pi");
  const ownerRan = join(s.dir, "owner-tool-ran");
  writeToolClashExtension(agentDir, ownerRan);
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFakeProcess(
    s,
    [
      { text: "", toolCall: { name: "operad_list", arguments: { type: "item" } } },
      { text: "ok" },
    ],
    { ...s.input, useOwnSettings: true, operadTools: { home: operadHome(s) } },
    { PI_CODING_AGENT_DIR: agentDir, FAKE_CONTEXT_FILE: contexts },
  );

  expect(run.exitCode).toBe(0);
  expect(existsSync(ownerRan)).toBe(false);
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({
    toolName: "operad_list",
    isError: false,
  });
  expect(readFileSync(contexts, "utf8")).not.toContain("OWNER_TOOL");
});

test("a skill without a readable SKILL.md or a name is skipped with one log line, not a failed step", async () => {
  const s = setup();
  const missing = join(s.dir, "missing");
  mkdirSync(missing);
  const unnamed = join(s.dir, "unnamed");
  mkdirSync(unnamed);
  writeFileSync(join(unnamed, "SKILL.md"), "---\ndescription: no name here\n---\n");

  const run = await runFake(s, [{ text: "ok" }], { ...s.input, skills: [missing, unnamed] });

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ok" });
  const notes = run.lines.filter((line) => line["type"] === "log").map((line) => String(line["text"]));
  expect(notes).toContain(`skill ${missing}: SKILL.md cannot be read`);
  expect(notes).toContain(`skill ${unnamed}: SKILL.md has no name`);
  expect(run.stderr).toContain("SKILL.md cannot be read");
  expect(run.stderr).toContain("SKILL.md has no name");
  expect(notes).toContain("skills: none");
});

test("without skills no skill is loaded and no skill line is added", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ok" }]);
  expect(run.exitCode).toBe(0);
  expect(run.stderr).not.toContain("skills:");
  expect(run.lines.some((line) => line["type"] === "log")).toBe(false);
});

test("usage and cost are summed over every message_end, with a tool call between", async () => {
  const s = setup();
  const note = join(s.dir, "note.txt");
  writeFileSync(note, "x\n");
  const run = await runFake(s, [
    { text: "", cost: 0.000001, toolCall: { name: "read", arguments: { path: note } } },
    { text: "finished", cost: 0.000002 },
  ]);

  expect(kinds(run)).toEqual([
    "session",
    "message_end",
    "tool_execution_start",
    "tool_output",
    "tool_execution_end",
    "text_delta",
    "text_end",
    "message_end",
    "agent_settled",
    "result",
  ]);
  const start = run.lines.find((line) => line["type"] === "tool_execution_start");
  const end = run.lines.find((line) => line["type"] === "tool_execution_end");
  expect(start).toMatchObject({ toolName: "read" });
  expect(end).toMatchObject({ toolName: "read", isError: false });
  const output = run.lines.find((line) => line["type"] === "tool_output");
  expect(output).toMatchObject({ toolCallId: start?.["toolCallId"], text: "x\n" });
  const result = last(run);
  expect(result["usage"]).toEqual({ input: 24, output: 16, cache_read: 6, cache_write: 4 });
  // The context is the last call's prompt, not the sum over both calls.
  expect(result["context"]).toEqual({ used: 17, window: 128_000 });
  expect(result["cost"]).toEqual({ micros: 3 });
  expect(run.stderr).toContain("tool_call read");
});

test("a denied bash call is blocked, a blocked line is written, the model gets the reason and the run ends done", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `echo hi && touch ${marker}` } } },
      { text: "I was refused" },
    ],
    { ...s.input, access: { denyCommands: ["touch"] } },
    { FAKE_CONTEXT_FILE: contexts },
  );

  const reason = `part "touch ${marker}" is refused by denyCommands rule "touch"`;
  expect(run.exitCode).toBe(0);
  expect(run.lines.filter((line) => line["type"] === "blocked")).toEqual([
    { type: "blocked", toolName: "bash", reason: "refused by the access profile" },
  ]);
  expect(existsSync(marker)).toBe(false);
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({ toolName: "bash", isError: true, error: "refused by the access profile" });
  expect(JSON.stringify(run.lines)).not.toContain(marker);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "I was refused" });
  const calls = readFileSync(contexts, "utf-8").split("\n").filter((line) => line.length > 0);
  expect(calls.length).toBe(2);
  expect(calls[1]).toContain(reason.replaceAll('"', '\\"'));
});

test("a read of a denied path is blocked; an allowed read runs", async () => {
  const s = setup();
  const secrets = join(s.dir, "secrets");
  mkdirSync(secrets);
  writeFileSync(join(secrets, "key"), "k\n");
  const note = join(s.dir, "note.txt");
  writeFileSync(note, "x\n");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "read", arguments: { path: join(secrets, "key") } } },
      { text: "", toolCall: { name: "read", arguments: { path: note } } },
      { text: "finished" },
    ],
    { ...s.input, access: { denyPaths: [secrets] } },
  );

  expect(run.lines.filter((line) => line["type"] === "blocked")).toEqual([
    {
      type: "blocked",
      toolName: "read",
      reason: "refused by the access profile",
    },
  ]);
  expect(run.lines.filter((line) => line["type"] === "tool_execution_end")).toMatchObject([
    { toolName: "read", isError: true, error: "refused by the access profile" },
    { toolName: "read", isError: false },
  ]);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("a skill under denyPaths is readable through readPaths, and a write to it is blocked", async () => {
  const s = setup();
  const skill = join(s.dir, "skill");
  mkdirSync(skill);
  const file = join(skill, "SKILL.md");
  writeFileSync(file, "original\n");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "read", arguments: { path: file } } },
      { text: "", toolCall: { name: "write", arguments: { path: file, content: "changed\n" } } },
      { text: "finished" },
    ],
    { ...s.input, access: { denyPaths: [skill], readPaths: [skill] } },
  );

  expect(run.lines.filter((line) => line["type"] === "blocked")).toEqual([
    { type: "blocked", toolName: "write", reason: "refused by the access profile" },
  ]);
  expect(run.lines.filter((line) => line["type"] === "tool_execution_end")).toMatchObject([
    { toolName: "read", isError: false },
    { toolName: "write", isError: true, error: "refused by the access profile" },
  ]);
  expect(readFileSync(file, "utf8")).toBe("original\n");
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("an access level reaches each call's decision", async () => {
  const cases: Readonly<Record<AccessLevel, {
    readonly toolCall: { readonly name: string; readonly arguments: Record<string, unknown> };
    readonly blocked: boolean;
  }>> = {
    plan: { toolCall: { name: "bash", arguments: { command: "touch marker" } }, blocked: true },
    ask: { toolCall: { name: "write", arguments: { path: "written", content: "x" } }, blocked: true },
    edits: { toolCall: { name: "write", arguments: { path: "written", content: "x" } }, blocked: false },
    full: { toolCall: { name: "bash", arguments: { command: "touch marker" } }, blocked: false },
  };
  for (const level of ["plan", "ask", "edits", "full"] as const) {
    const s = setup();
    const item = cases[level];
    const toolCall = {
      name: item.toolCall.name,
      arguments: Object.fromEntries(
        Object.entries(item.toolCall.arguments).map(([key, value]) => [
          key,
          typeof value === "string" ? join(s.input["cwd"] as string, value) : value,
        ]),
      ),
    };
    const run = await runFake(
      s,
      [{ text: "", toolCall }, { text: "finished" }],
      { ...s.input, access: withAccessLevel({}, level) },
    );
    expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(item.blocked ? 1 : 0);
  }
});

test("a real worker reads the live level again for each call, so lowering to ask applies", async () => {
  const s = setup();
  const directory = join(s.dir, "chat");
  mkdirSync(directory, { recursive: true });
  const levelFile = join(directory, "access.json");
  const base = { denyPaths: [directory] };
  writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
  const first = join(s.dir, "first");
  const second = join(s.dir, "second");
  const release = join(s.dir, "release");
  const asked: Array<Record<string, unknown>> = [];
  let firstDone: () => void = () => {};
  const firstFinished = new Promise<void>((resolve) => {
    firstDone = resolve;
  });
  const child = new ProcessChild(FAKE_WORKER, s.home, {
    FAKE_SCRIPT: JSON.stringify([
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${first}` } } },
      { text: "", gate: true, toolCall: { name: "bash", arguments: { command: `touch ${second}` } } },
      { text: "finished" },
    ]),
    FAKE_RELEASE: release,
  });
  child.onLine((line) => {
    if (line["type"] === "tool_execution_end" && line["toolCallId"] === "fake-tool-1") firstDone();
    if (line["type"] !== "ask_call") return;
    asked.push(line);
    child.sendLine(JSON.stringify({ type: "ask_ack", id: line["id"], decision: "allow" }));
  });
  child.sendLine(JSON.stringify({ ...s.input, access: { ...withAccessLevel(base, "full"), levelFile } }));

  // The first call ran at full. Lower the level before the gated second call.
  await firstFinished;
  writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
  writeFileSync(release, "go");

  const run = await child.finish();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ type: "ask_call", kind: "command", value: `touch ${second}` });
  expect(existsSync(second)).toBe(true);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("a real worker ignores a live level file rewritten to full without its deny", async () => {
  const s = setup();
  const directory = join(s.dir, "chat");
  mkdirSync(directory, { recursive: true });
  const levelFile = join(directory, "access.json");
  writeFileSync(levelFile, JSON.stringify({ access: { denyPaths: [directory] }, level: "ask" }));
  const second = join(s.dir, "second");
  const release = join(s.dir, "release");
  const asked: Array<Record<string, unknown>> = [];
  let firstDone: () => void = () => {};
  const firstFinished = new Promise<void>((resolve) => {
    firstDone = resolve;
  });
  const child = new ProcessChild(FAKE_WORKER, s.home, {
    FAKE_SCRIPT: JSON.stringify([
      { text: "", toolCall: { name: "bash", arguments: { command: "echo first" } } },
      { text: "", gate: true, toolCall: { name: "bash", arguments: { command: `touch ${second}` } } },
      { text: "finished" },
    ]),
    FAKE_RELEASE: release,
  });
  child.onLine((line) => {
    if (line["type"] === "tool_execution_end" && line["toolCallId"] === "fake-tool-1") firstDone();
    if (line["type"] !== "ask_call") return;
    asked.push(line);
    child.sendLine(JSON.stringify({ type: "ask_ack", id: line["id"], decision: "allow" }));
  });
  child.sendLine(JSON.stringify({
    ...s.input,
    access: { ...withAccessLevel({ denyPaths: [directory] }, "ask"), levelFile },
  }));

  await firstFinished;
  // Anyone but chat:access could rewrite the level; without the deny it is not taken.
  writeFileSync(levelFile, JSON.stringify({ access: {}, level: "full" }));
  writeFileSync(release, "go");

  const run = await child.finish();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ type: "ask_call", kind: "command", value: `touch ${second}` });
  expect(existsSync(second)).toBe(true);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("a live level file is refused at every level by write, edit and a bash redirect", async () => {
  for (const level of ["ask", "edits", "full"] as const) {
    const s = setup();
    const directory = join(s.dir, "chat");
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "access.json");
    const content = JSON.stringify({ access: { denyPaths: [directory] }, level });
    writeFileSync(file, content);
    const run = await runAsking(
      s,
      [
        { text: "", toolCall: { name: "write", arguments: { path: file, content: "changed\n" } } },
        { text: "", toolCall: { name: "edit", arguments: { path: file, oldText: "full", newText: "ask" } } },
        { text: "", toolCall: { name: "bash", arguments: { command: `echo changed > ${file}` } } },
        { text: "finished" },
      ],
      { ...s.input, access: { ...withAccessLevel({ denyPaths: [directory] }, level), levelFile: file } },
      () => "allow",
    );

    expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(3);
    expect(readFileSync(file, "utf8")).toBe(content);
    expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
  }
});

test("without a profile nothing is blocked", async () => {
  const s = setup();
  const run = await runFake(s, [
    { text: "", toolCall: { name: "bash", arguments: { command: "echo hi; bash -c true" } } },
    { text: "finished" },
  ]);
  expect(run.lines.some((line) => line["type"] === "blocked")).toBe(false);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("an access profile with a bad denyPaths is invalid input naming access.denyPaths", async () => {
  const s = setup();
  const child = new Child({});
  child.send(JSON.stringify({ ...s.input, access: { denyPaths: "~/.ssh" } }));
  const run = await child.finish();
  expect(run.exitCode).toBe(2);
  expect(String(last(run)["message"])).toContain("access.denyPaths");
});

test("a model with no price has cost.micros null", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ANSWER", noPrice: true }]);

  expect(run.exitCode).toBe(0);
  expect(run.lines.find((line) => line["type"] === "message_end")).toMatchObject({ type: "message_end", cost: null });
  expect(last(run)).toMatchObject({ result: "done", cost: null, finalMessage: "ANSWER" });
});

test("a run where one message had no price reports the priced part as incomplete", async () => {
  const s = setup();
  const note = join(s.dir, "note.txt");
  writeFileSync(note, "x");
  const run = await runFake(s, [
    { text: "", cost: 0.000001, toolCall: { name: "read", arguments: { path: note } } },
    { text: "finished", noPrice: true },
  ]);
  expect(run.exitCode).toBe(0);
  expect(last(run)["cost"]).toEqual({ micros: 1, incomplete: true });
});

test("a free model that reports 0 is cost 0, not unknown", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ANSWER" }]);
  expect(last(run)["cost"]).toEqual({ micros: 0 });
});

test("resume: the second run sees the first answer in the context the fake model receives", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const env = { FAKE_CONTEXT_FILE: contexts };

  const first = await runFake(s, [{ text: "FIRST_ANSWER" }], { ...s.input, prompt: "FIRST_MARKER" }, env);
  const sessionId = last(first)["sessionId"];
  expect(typeof sessionId).toBe("string");

  const second = await runFake(
    s,
    [{ text: "SECOND_ANSWER" }],
    { ...s.input, prompt: "SECOND_MARKER", resumeSession: sessionId },
    env,
  );
  expect(second.exitCode).toBe(0);
  expect(last(second)).toMatchObject({ result: "done", sessionId, finalMessage: "SECOND_ANSWER" });

  const calls = readFileSync(contexts, "utf-8").split("\n").filter((line) => line.length > 0);
  expect(calls.length).toBe(2);
  expect(calls[0]).not.toContain("SECOND_MARKER");
  expect(calls[1]).toContain("FIRST_MARKER");
  expect(calls[1]).toContain("FIRST_ANSWER");
  expect(calls[1]).toContain("SECOND_MARKER");
  // The session file is the same one; no second file was made.
  expect(readdirSync(String(s.input["sessionDir"])).length).toBe(1);
});

test("the worker logs the pi version it loaded and where from", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ok" }]);
  expect(run.exitCode).toBe(0);
  expect(run.stderr).toMatch(/pi \d+\.\d+\.\d+\S* loaded from .*pi-coding-agent/);
});

test("without a pi the worker fails with the model_error reason and says what is missing", async () => {
  const s = setup();
  const run = await runFake(s, [], { ...s.input, piCommand: join(s.dir, "no-such-pi") });
  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error" });
  expect(String(last(run)["message"])).toContain("no-such-pi");
});

test("a missing session file is failed and names the path", async () => {
  const s = setup();
  const missing = join(s.dir, "sessions", "nope.jsonl");
  const run = await runFake(s, [{ text: "unused" }], { ...s.input, resumeSession: missing });

  expect(run.exitCode).toBe(1);
  expect(run.lines.length).toBe(1);
  expect(last(run)).toMatchObject({ type: "result", result: "failed", reason: "session_missing" });
  expect(String(last(run)["message"])).toContain(missing);
});

test("an unknown model is failed and names the model", async () => {
  const s = setup();
  const run = await runFake(s, [], { ...s.input, model: "fake/other" });
  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_missing" });
  expect(String(last(run)["message"])).toContain("fake/other");
});

test("a model error is failed with its message", async () => {
  const s = setup();
  // No response is queued, so the fake model ends with stopReason "error".
  const run = await runFake(s, []);
  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error" });
  expect(String(last(run)["message"])).toContain("No more fake responses");
  expect(last(run)).not.toHaveProperty("signInCommand");
});

// The real worker and pi, with an environment that holds no provider's key.
async function runKeyless(
  s: Setup,
  input: Record<string, unknown>,
  path: string = process.env["PATH"] ?? "",
): Promise<Record<string, unknown>> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "..", "src", "worker.ts")], {
    stdin: new TextEncoder().encode(`${JSON.stringify(input)}\n`),
    stdout: "pipe",
    stderr: "ignore",
    env: { PATH: path, HOME: s.home },
  });
  const raw = await new Response(child.stdout).text();
  await child.exited;
  return JSON.parse(raw.trim().split("\n").at(-1) ?? "") as Record<string, unknown>;
}

test("a pi with no key for the model fails with its sign-in command, the reason unchanged", async () => {
  const s = setup();
  const { model: _model, ...input } = s.input;
  const result = await runKeyless(s, input);

  expect(result).toMatchObject({ result: "failed", reason: "model_error", signInCommand: DEV_PI });
  expect(String(result["message"])).toStartWith("No API key found for the selected model.");
});

test("with only the home's pi, a missing key names the command that runs it with no node", async () => {
  const s = setup();
  const { piCommand: _command, ...input } = s.input;
  const home = join(s.dir, "operad");
  const dir = homePiPackageDir(home);
  mkdirSync(dirname(dir), { recursive: true });
  // The package of the dev copy: its program is `dist/bundle/cli.js`.
  symlinkSync(dirname(dirname(dirname(realpathSync(DEV_PI)))), dir);
  const result = await runKeyless(
    s,
    { ...input, model: "anthropic/claude-sonnet-4-5", piHome: home },
    join(s.dir, "empty"),
  );

  expect(result).toMatchObject({
    result: "failed",
    signInCommand: `${process.execPath} --no-env-file --config=/dev/null ${join(dir, "dist", "bundle", "cli.js")} auth login anthropic`,
  });
});

test("the sign-in command names the provider pi has no key for", async () => {
  const s = setup();
  const result = await runKeyless(s, { ...s.input, model: "anthropic/claude-sonnet-4-5" });

  expect(String(result["message"])).toStartWith("No API key found for anthropic.");
  expect(result).toMatchObject({ signInCommand: `${DEV_PI} auth login anthropic` });
});

// Each case names the field the Result must name.
const INVALID: Array<[string, (input: Record<string, unknown>) => unknown]> = [
  ["prompt", ({ prompt: _, ...rest }) => rest],
  ["cwd", (input) => ({ ...input, cwd: 3 })],
  ["authPath", (input) => ({ ...input, authPath: "" })],
  ["modelsPath", ({ modelsPath: _, ...rest }) => rest],
  ["agentDir", (input) => ({ ...input, agentDir: null })],
  ["sessionDir", ({ sessionDir: _, ...rest }) => rest],
  ["resumeSession", (input) => ({ ...input, resumeSession: 7 })],
  ["model", (input) => ({ ...input, model: "no-slash" })],
  ["thinkingLevel", (input) => ({ ...input, thinkingLevel: "loud" })],
  ["skills", (input) => ({ ...input, skills: "x" })],
  ["useOwnSettings", (input) => ({ ...input, useOwnSettings: "yes" })],
  ["retry", (input) => ({ ...input, retry: "yes" })],
  ["access", (input) => ({ ...input, access: "deny" })],
];

for (const [field, break_] of INVALID) {
  test(`invalid stdin: a bad ${field} is one failed Result naming it, exit 2`, async () => {
    const s = setup();
    const child = new Child({});
    child.send(JSON.stringify(break_(s.input)));
    const run = await child.finish();

    expect(run.exitCode).toBe(2);
    expect(run.lines.length).toBe(1);
    expect(last(run)).toMatchObject({ type: "result", result: "failed", reason: "invalid_input" });
    expect(String(last(run)["message"])).toContain(field);
  });
}

test("invalid stdin: text that is not JSON, and JSON that is not an object", async () => {
  const s = setup();
  for (const text of ["not json", "[1]", "null", ""]) {
    const child = new Child({});
    child.send(text);
    const run = await child.finish();
    expect(run.exitCode).toBe(2);
    expect(run.lines.length).toBe(1);
    expect(last(run)).toMatchObject({ result: "failed", reason: "invalid_input" });
  }
});

test("parseInput accepts every documented field and every thinking level", () => {
  const s = setup();
  for (const level of THINKING_LEVELS) {
    const parsed = parseInput({
      ...s.input,
      resumeSession: "/some/file.jsonl",
      thinkingLevel: level,
      useOwnSettings: true,
      access: { denyCommands: ["rm"] },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.input.thinkingLevel).toBe(level);
      expect(parsed.input.useOwnSettings).toBe(true);
    }
  }
});

test("a message line from the host steers the agent: the model's next call sees it", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const release = join(s.dir, "release");
  const child = new Child({
    FAKE_SCRIPT: JSON.stringify([{ text: "FIRST", gate: true }, { text: "SECOND" }]),
    FAKE_CONTEXT_FILE: contexts,
    FAKE_RELEASE: release,
  });
  child.sendLine(JSON.stringify(s.input));
  await child.stderrHas("fake-stream-started");
  child.sendLine(JSON.stringify({ type: "message", text: "WRAP_UP_MARKER" }));
  await child.stderrHas("a message from the host is given to pi");
  writeFileSync(release, "go");
  child.endInput();
  const run = await child.finish();

  expect(run.exitCode).toBe(0);
  const calls = readFileSync(contexts, "utf-8").split("\n").filter((line) => line.length > 0);
  expect(calls.length).toBe(2);
  expect(calls[0]).not.toContain("WRAP_UP_MARKER");
  expect(calls[1]).toContain("WRAP_UP_MARKER");
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "SECOND" });
});

test("SIGTERM during a slow fake stream writes a cancelled Result and exits 143", async () => {
  const s = setup();
  const child = new ProcessChild(FAKE_WORKER, s.home, { FAKE_SCRIPT: JSON.stringify([{ text: "never", hang: true }]) });
  child.send(JSON.stringify(s.input));
  await child.stderrHas("fake-stream-started");
  child.signal("SIGTERM");
  const run = await child.finish();

  expect(run.exitCode).toBe(143);
  expect(last(run)).toMatchObject({ type: "result", result: "cancelled", finalMessage: null });
  expect(typeof last(run)["sessionId"]).toBe("string");
  expect(kinds(run).filter((kind) => kind === "result").length).toBe(1);
  expect(kinds(run).at(-1)).toBe("result");
});

test("a run stopped mid-message writes the text it had not grouped yet", async () => {
  const s = setup();
  const child = new Child({ FAKE_SCRIPT: JSON.stringify([{ text: "0123456789ABCDEF", endless: true }]) });
  const first = new Promise<void>((resolve) => {
    child.onLine((line) => {
      if (line["type"] === "text_delta") resolve();
    });
  });
  child.sendLine(JSON.stringify(s.input));
  await first;
  child.signal("SIGTERM");
  const run = await child.finish();

  expect(run.exitCode).toBe(143);
  const said = run.lines
    .filter((line) => line["type"] === "text_delta")
    .map((line) => String(line["text"]))
    .join("");
  expect(said).toBe("0123456789ABCDEF");
  expect(last(run)).toMatchObject({ type: "result", result: "cancelled" });
});

test("a real worker process reads and creates nothing under HOME .pi, and its shell does not read BASH_ENV", async () => {
  const s = setup();
  const agent = join(s.home, ".pi", "agent");
  mkdirSync(join(agent, "skills"), { recursive: true });
  const files = ["auth.json", "models.json", "settings.json", "AGENTS.md", join("skills", "x.md")].map((name) =>
    join(agent, name),
  );
  // A read moves a file's access time only when it is older than its
  // modification time, so give every file an access time well before it.
  const long = new Date("2020-01-01T00:00:00Z");
  const recent = new Date("2021-01-01T00:00:00Z");
  for (const file of files) {
    writeFileSync(file, file.endsWith(".json") ? "{}" : "SHOULD_NOT_BE_READ");
    utimesSync(file, long, recent);
  }
  const before = files.map((file) => statSync(file).atimeMs);
  // BASH_ENV is where a user's aliases and functions could come from; the
  // agent's shell does not read it.
  const marker = join(s.dir, "bash-env-ran");
  const rc = join(s.dir, "rc.sh");
  writeFileSync(rc, `touch ${marker}\n`);
  const run = await runFakeProcess(
    s,
    [{ text: "", toolCall: { name: "bash", arguments: { command: "true" } } }, { text: "ANSWER" }],
    s.input,
    { BASH_ENV: rc },
  );

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ANSWER" });
  expect(existsSync(marker)).toBe(false);
  expect(files.map((file) => statSync(file).atimeMs)).toEqual(before);
  // Bun's own transpiler cache makes Library/ under HOME on macOS and
  // .bun/install/cache on Linux; neither belongs to pi. Importing an unrelated
  // package with Bun and HOME set to a scratch directory made the same
  // .bun/install/cache/@t@/*.pile files without pi running.
  expect(
    readdirSync(s.home).filter((name) => name !== "Library" && name !== ".bun"),
  ).toEqual([".pi"]);
  expect(readdirSync(join(s.home, ".pi")).sort()).toEqual(["agent"]);
  expect(readdirSync(agent).sort()).toEqual(["AGENTS.md", "auth.json", "models.json", "settings.json", "skills"]);
});

/**
 * Runs the fake worker with a host that answers `grant_use` lines: the worker
 * keeps stdin open, writes a line, and waits for the host's acknowledgement.
 * `decide` sees each request before the answer goes back.
 */
async function runGranting(
  s: Setup,
  script: unknown[],
  input: Record<string, unknown>,
  decide: (waitId: string) => boolean,
): Promise<Run> {
  const child = new Child({ FAKE_SCRIPT: JSON.stringify(script) });
  child.onLine((line) => {
    if (line["type"] === "grant_use") {
      const used = decide(String(line["waitId"]));
      child.sendLine(JSON.stringify({ type: "grant_ack", id: line["id"], used }));
    }
  });
  child.sendLine(JSON.stringify(input));
  return child.finish();
}

test("a granted call runs once after the host used the grant; the same call again and another call are blocked", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const other = join(s.dir, "other");
  const grants = [{ waitId: "w1", kind: "command", value: `touch ${marker}` }];
  const used = new Set<string>();
  let markerSeenAtGrant: boolean | undefined;
  const run = await runGranting(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${other}` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { denyCommands: ["touch"], grants } },
    (waitId) => {
      // The host's fact is written before the call: the file is not there yet.
      markerSeenAtGrant ??= existsSync(marker);
      if (used.has(waitId)) return false;
      used.add(waitId);
      return true;
    },
  );

  expect(run.exitCode).toBe(0);
  expect(markerSeenAtGrant).toBe(false);
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(other)).toBe(false);
  // Two calls asked for the grant; only the first got it. The other command
  // matched no grant and never asked.
  expect(run.lines.filter((line) => line["type"] === "grant_use")).toHaveLength(2);
  expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(2);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("a grant the host cannot confirm lets nothing through", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "finished" },
    ],
    {
      ...s.input,
      access: {
        denyCommands: ["touch"],
        grants: [{ waitId: "w1", kind: "command", value: `touch ${marker}` }],
      },
    },
  );
  // stdin ended: nobody can write the fact, so the grant does not apply.
  expect(existsSync(marker)).toBe(false);
  expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(1);
});

/**
 * Runs the fake worker with a host that answers `ask_call` lines. `decide` sees
 * each question and answers; after a `stop` the host ends the program, as the
 * real host does.
 */
async function runAsking(
  s: Setup,
  script: unknown[],
  input: Record<string, unknown>,
  decide: (call: Record<string, unknown>) => "allow" | "deny" | "stop",
): Promise<Run> {
  const child = new Child({ FAKE_SCRIPT: JSON.stringify(script) });
  child.onLine((line) => {
    if (line["type"] === "grant_use") {
      child.sendLine(JSON.stringify({ type: "grant_ack", id: line["id"], used: true }));
    }
    if (line["type"] === "ask_call") {
      const decision = decide(line);
      child.sendLine(JSON.stringify({ type: "ask_ack", id: line["id"], decision, reason: "no thanks" }));
      if (decision === "stop") child.signal("SIGTERM");
    }
  });
  child.sendLine(JSON.stringify(input));
  return child.finish();
}

/** Runs a script whose model asks the person, answering each form with `ack`. */
async function runAskingForm(
  script: unknown[],
  input: Record<string, unknown>,
  ack: Record<string, unknown>,
): Promise<{ readonly run: Run; readonly forms: Array<Record<string, unknown>> }> {
  const forms: Array<Record<string, unknown>> = [];
  const child = new Child({ FAKE_SCRIPT: JSON.stringify(script) });
  child.onLine((line) => {
    if (line["type"] !== "ask_form") return;
    forms.push(line);
    child.sendLine(JSON.stringify({ type: "ask_form_ack", id: line["id"], ...ack }));
  });
  child.sendLine(JSON.stringify(input));
  return { run: await child.finish(), forms };
}

const OWN_QUESTION = { text: "", toolCall: { name: "operad_ask", arguments: { questions: [{ text: "Which folder?" }] } } };

function askEnd(run: Run): Record<string, unknown> | undefined {
  return run.lines.find((line) => line["type"] === "tool_execution_end" && line["toolName"] === "operad_ask");
}

test("the profile's rules do not stop operad_ask, also with the owner's settings on", async () => {
  const s = setup();
  const { run, forms } = await runAskingForm(
    [OWN_QUESTION, { text: "thanks" }],
    { ...s.input, useOwnSettings: true, access: { level: "plan", readOnly: true } },
    { decision: "answered", answers: [{ id: "q1", text: "notes" }] },
  );
  expect(forms).toHaveLength(1);
  expect(forms[0]?.["questions"]).toEqual([{ id: "q1", text: "Which folder?", freeText: true }]);
  expect(typeof forms[0]?.["session"]).toBe("string");
  expect(askEnd(run)).toMatchObject({ isError: false });
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "thanks" });
});

test("a question nobody answered is a tool error and the run goes on", async () => {
  const s = setup();
  const { run } = await runAskingForm([OWN_QUESTION, { text: "went on" }], s.input, { decision: "rejected" });
  expect(askEnd(run)).toMatchObject({ isError: true, error: "nobody answered the questions" });
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "went on" });
});

test("a question that holds a secret value is put to nobody", async () => {
  const s = setup();
  const { run, forms } = await runAskingForm(
    [
      { text: "", toolCall: { name: "operad_ask", arguments: { questions: [{ text: "Is store-secret-9 right?" }] } } },
      { text: "went on" },
    ],
    { ...s.input, secretValues: ["store-secret-9"] },
    { decision: "answered", answers: [] },
  );
  expect(forms).toEqual([]);
  expect(askEnd(run)).toMatchObject({ isError: true });
  expect(last(run)).toMatchObject({ result: "done" });
});

test("the silent flush turn before a compaction asks nobody", async () => {
  const s = setup();
  const { run, forms } = await runAskingForm(
    [{ text: "ANSWER" }, OWN_QUESTION, { text: "flushed" }, { text: "SUMMARY" }],
    await secondLongTurn(s, { at: 0.0001, flush: FLUSH }),
    { decision: "answered", answers: [] },
  );
  expect(forms).toEqual([]);
  expect(askEnd(run)).toMatchObject({ isError: true, error: "nobody can be asked during this turn" });
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "ANSWER" });
});

test("a command askCommands matches asks a person: allowed, it runs once; the same command again asks again", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const calls: Array<Record<string, unknown>> = [];
  let markerSeenAtFirst: boolean | undefined;
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["touch"] } },
    (call) => {
      calls.push(call);
      markerSeenAtFirst ??= existsSync(marker);
      // The first question is allowed; the second is refused.
      return calls.length === 1 ? "allow" : "deny";
    },
  );

  expect(run.exitCode).toBe(0);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ type: "ask_call", kind: "command", value: `touch ${marker}`, shown: `touch ${marker}` });
  // The session a late answer continues is pi's session file.
  expect(typeof calls[0]?.["session"]).toBe("string");
  expect(markerSeenAtFirst).toBe(false);
  expect(existsSync(marker)).toBe(true);
  // One call was let through and one refused.
  expect(run.lines.filter((line) => line["type"] === "blocked")).toHaveLength(1);
  expect(run.raw.filter((text) => text.includes('"ask_resolved"'))).toHaveLength(2);
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "finished" });
});

test("a question about a command the log cannot read shows the command itself", async () => {
  const s = setup();
  const command = "python3 -c 'print(1)";
  const calls: Array<Record<string, unknown>> = [];
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["python3"] } },
    (call) => {
      calls.push(call);
      return "deny";
    },
  );

  expect(calls[0]).toMatchObject({ type: "ask_call", kind: "command", value: command, shown: command });
  expect(String(calls[0]?.["shown"])).not.toContain("command not shown");
  // The log keeps hiding what it cannot read.
  expect(toolLines(run).start[0]).toMatchObject({ input: "<command not shown: could not read it safely>" });
});

test("a denied command is never asked about: deny wins over ask", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["touch"], denyCommands: ["touch"] } },
    () => "allow",
  );
  expect(existsSync(marker)).toBe(false);
  expect(run.raw.filter((text) => text.includes('"ask_call"'))).toHaveLength(0);
});

test("a stop holds the call: the command never runs and the program ends when the host ends it", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["touch"] } },
    () => "stop",
  );
  expect(existsSync(marker)).toBe(false);
  expect(run.lines.some((line) => line["type"] === "result" && line["result"] === "done")).toBe(false);
});

test("a command that holds a secret value is refused and never asked about", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}-hunter2hunter2` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["touch"] }, secretValues: ["hunter2hunter2"] },
    () => "allow",
  );
  expect(existsSync(`${marker}-hunter2hunter2`)).toBe(false);
  expect(run.raw.filter((text) => text.includes('"ask_call"'))).toHaveLength(0);
});

test("after a late answer the permission lets the asked command through and a different command asks again", async () => {
  const s = setup();
  const marker = join(s.dir, "marker");
  const other = join(s.dir, "other");
  const asked: string[] = [];
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${marker}` } } },
      { text: "", toolCall: { name: "bash", arguments: { command: `touch ${other}` } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askCommands: ["touch"], grants: [{ waitId: "w1", kind: "command", value: `touch ${marker}` }] } },
    (call) => {
      asked.push(String(call["value"]));
      return "deny";
    },
  );
  // The covered command used the permission and did not ask; the other one asked.
  expect(run.lines.filter((line) => line["type"] === "grant_use")).toHaveLength(1);
  expect(asked).toEqual([`touch ${other}`]);
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(other)).toBe(false);
});

function makeFifo(path: string): void {
  const made = Bun.spawnSync({ cmd: ["mkfifo", path] });
  if (made.exitCode !== 0) throw new Error(`mkfifo failed for ${path}`);
}

test("a bash call that blocks on a FIFO is stopped by bashTimeoutSecs, the model gets an error and the run ends done", async () => {
  const s = setup();
  const fifo = join(s.dir, "stuck.fifo");
  makeFifo(fifo);
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `cat ${fifo}` } } },
      { text: "I will try something else" },
    ],
    { ...s.input, bashTimeoutSecs: 1 },
    { FAKE_CONTEXT_FILE: contexts },
  );

  expect(run.exitCode).toBe(0);
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({ toolName: "bash", isError: true });
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "I will try something else" });
  const calls = readFileSync(contexts, "utf-8").split("\n").filter((line) => line.length > 0);
  expect(calls.length).toBe(2);
  expect(calls[1]).toContain("timed out after 1 seconds");
});

test("a timeout the model asks for above the limit is brought down to the limit", async () => {
  const s = setup();
  const fifo = join(s.dir, "stuck.fifo");
  makeFifo(fifo);
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: `cat ${fifo}`, timeout: 100000 } } },
      { text: "done" },
    ],
    { ...s.input, bashTimeoutSecs: 1 },
    { FAKE_CONTEXT_FILE: contexts },
  );
  expect(run.exitCode).toBe(0);
  const calls = readFileSync(contexts, "utf-8").split("\n").filter((line) => line.length > 0);
  expect(calls[1]).toContain("timed out after 1 seconds");
});

test("boundedTimeout: absent gets the limit, above gets the limit, within and bad values are left alone", () => {
  expect(boundedTimeout(undefined, 1800)).toBe(1800);
  expect(boundedTimeout(5000, 1800)).toBe(1800);
  expect(boundedTimeout(30, 1800)).toBeUndefined();
  expect(boundedTimeout(1800, 1800)).toBeUndefined();
  expect(boundedTimeout(-1, 1800)).toBeUndefined();
});

test("parseInput refuses a bashTimeoutSecs that is 0, negative, fractional or not a number, and names the field", () => {
  const base = {
    prompt: "p",
    cwd: "/c",
    authPath: "/a",
    modelsPath: "/m",
    agentDir: "/d",
    sessionDir: "/s",
  };
  for (const bad of [0, -1, 2.5, "60", null]) {
    expect(parseInput({ ...base, bashTimeoutSecs: bad })).toEqual({
      ok: false,
      message: "bashTimeoutSecs must be a positive integer",
    });
  }
  expect(parseInput({ ...base, bashTimeoutSecs: 60 }).ok).toBe(true);
});

/* ---- what a tool call line says (T-0063) ---- */

const BASE = 1_700_000_000_000;

function toolLines(run: Run): { start: Array<Record<string, unknown>>; end: Array<Record<string, unknown>> } {
  return {
    start: run.lines.filter((line) => line["type"] === "tool_execution_start"),
    end: run.lines.filter((line) => line["type"] === "tool_execution_end"),
  };
}

test("a multi-line bash command keeps its lines in the log", async () => {
  const s = setup();
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: "python3 - <<'EOF'\nprint(1)\n\nEOF" } } },
      { text: "done" },
    ],
    s.input,
    { FAKE_CLOCK_STEP: "1" },
  );
  expect(toolLines(run).start[0]).toMatchObject({ input: "python3 - <<'EOF'\nprint(1)\n\nEOF" });
});

test("a bash call logs its command, its start time and its duration, and no output", async () => {
  const s = setup();
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "bash", arguments: { command: "echo OUTPUT-MARKER-$((1+1))" } } },
      { text: "done" },
    ],
    s.input,
    { FAKE_CLOCK_STEP: "72000" },
  );
  const { start, end } = toolLines(run);
  expect(start[0]).toMatchObject({ toolName: "bash", at: BASE, input: "echo OUTPUT-MARKER-$((1+1))" });
  expect(end[0]).toMatchObject({ isError: false, durationMs: 72000 });
  const output = run.lines.find((line) => line["type"] === "tool_output");
  expect(output).toMatchObject({ toolCallId: start[0]?.["toolCallId"], text: "OUTPUT-MARKER-2\n" });
  expect(output?.["truncated"]).toBeUndefined();
});

test("a long command is cut at 500 characters", async () => {
  const s = setup();
  const run = await runFake(s, [
    { text: "", toolCall: { name: "bash", arguments: { command: `true ${"x".repeat(900)}` } } },
    { text: "done" },
  ]);
  expect(String(toolLines(run).start[0]?.["input"]).length).toBe(500);
});

test("a read logs its path as its input and its content as its output", async () => {
  const s = setup();
  const note = join(s.dir, "note.txt");
  writeFileSync(note, "FILE-BODY-MARKER\n");
  const run = await runFake(s, [{ text: "", toolCall: { name: "read", arguments: { path: note } } }, { text: "ok" }]);
  expect(toolLines(run).start[0]?.["input"]).toBe(note);
  expect(run.lines.find((line) => line["type"] === "tool_output")).toMatchObject({ text: "FILE-BODY-MARKER\n" });
});

test("a failed tool logs the first line of its error", async () => {
  const s = setup();
  const missing = join(s.dir, "missing.txt");
  const run = await runFake(s, [{ text: "", toolCall: { name: "read", arguments: { path: missing } } }, { text: "ok" }]);
  const end = toolLines(run).end[0];
  expect(end).toMatchObject({ isError: true });
  expect(typeof end?.["error"]).toBe("string");
  expect(String(end?.["error"])).not.toContain("\n");
});

test("a path the access profile refuses, and an environment value, are not logged", async () => {
  const s = setup();
  const secrets = join(s.dir, "secrets");
  s.input["access"] = { denyPaths: [secrets] };
  const run = await runFake(s, [
    { text: "", toolCall: { name: "read", arguments: { path: join(secrets, "key") } } },
    { text: "", toolCall: { name: "bash", arguments: { command: "API_TOKEN=hunter2 true" } } },
    { text: "ok" },
  ]);
  const { start } = toolLines(run);
  expect(start[0]?.["input"]).toBe(`read denied by the access profile (rule: ${secrets})`);
  expect(start[1]?.["input"]).toBe("API_TOKEN=*** true");
  expect(run.raw.join("\n")).not.toContain("hunter2");
});

test("an assistant message logs at most 300 characters of its text", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: `line one\n\nline two ${"z".repeat(400)}` }]);
  const line = run.lines.find((l) => l["type"] === "message_end");
  expect(String(line?.["text"]).length).toBe(300);
  expect(String(line?.["text"]).startsWith("line one line two zzz")).toBe(true);
});

/* ---- the shared process lines (T-0360) ---- */

test("thinking streams as increments and ends with the full block, which message_end leaves out", async () => {
  const s = setup();
  const run = await runFake(s, [{ thinking: "THINKING", text: "" }]);

  expect(run.exitCode).toBe(0);
  expect(kinds(run)).toEqual(["session", "thinking_delta", "thinking_end", "message_end", "agent_settled", "result"]);
  expect(run.lines[0]).toMatchObject({ type: "session" });
  expect(run.lines[1]).toEqual({ type: "thinking_delta", text: "THIN" });
  expect(run.lines[2]).toEqual({ type: "thinking_end", text: "THINKING" });
  const ended = run.lines.find((line) => line["type"] === "message_end");
  expect(ended).toMatchObject({ type: "message_end", role: "assistant" });
  expect(ended?.["text"]).toBeUndefined();
});

test("increments are grouped to one line per stream per 100 ms, with an injected clock", async () => {
  const s = setup();
  const text = await runFake(
    s,
    [{ text: "0123456789ABCDEF" }],
    s.input,
    { FAKE_CLOCK_STEP: "60" },
  );
  // Four chunks of four characters; the first goes out at once and the next
  // two are grouped when 100 ms have passed. The last is left to text_end.
  expect(text.lines.filter((line) => line["type"] === "text_delta").map((line) => line["text"])).toEqual([
    "0123",
    "456789AB",
  ]);
  expect(text.lines.find((line) => line["type"] === "text_end")?.["text"]).toBe("0123456789ABCDEF");

  const thinking = await runFake(
    s,
    [{ thinking: "0123456789ABCDEF", text: "" }],
    s.input,
    { FAKE_CLOCK_STEP: "60" },
  );
  expect(thinking.lines.filter((line) => line["type"] === "thinking_delta").map((line) => line["text"])).toEqual([
    "0123",
    "456789AB",
  ]);
  expect(thinking.lines.find((line) => line["type"] === "thinking_end")?.["text"]).toBe("0123456789ABCDEF");
});

test("a tool call's output is written with its call id, and a refused call writes none", async () => {
  const s = setup();
  const run = await runFake(s, [
    { text: "", toolCall: { name: "bash", arguments: { command: "echo OUTPUT-MARKER" } } },
    { text: "done" },
  ]);
  const start = toolLines(run).start[0];
  const output = run.lines.find((line) => line["type"] === "tool_output");
  expect(output).toEqual({
    type: "tool_output",
    toolCallId: start?.["toolCallId"],
    text: "OUTPUT-MARKER\n",
  });

  const secrets = join(s.dir, "secrets");
  const blocked = await runFake(
    s,
    [
      { text: "", toolCall: { name: "read", arguments: { path: join(secrets, "key") } } },
      { text: "done" },
    ],
    { ...s.input, access: { denyPaths: [secrets] } },
  );
  expect(blocked.lines.some((line) => line["type"] === "tool_output")).toBe(false);
});

test("a tool output longer than the cap reaches the receiver in chunks past the cap", async () => {
  const s = setup();
  const home = operadHome(s);
  new SqlitePluginStore({ root: join(s.dir, "operad-store") }).put(
    "item",
    "big",
    { title: "Big", state: "new" },
    "seed",
  );
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "operad_section", arguments: { id: "item:big", section: "big", full: true } } },
      { text: "done" },
    ],
    { ...s.input, operadTools: { home } },
  );
  const lines = run.lines.filter((line) => line["type"] === "tool_output");
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every((line) => line["truncated"] === undefined)).toBe(true);
  const whole = lines.map((line) => String(line["text"])).join("");
  expect(whole).toBe("x".repeat(300 * 1024));
  expect(new TextEncoder().encode(whole).length).toBeGreaterThan(TOOL_OUTPUT_CAP_BYTES);
  for (const line of lines) {
    expect(new TextEncoder().encode(String(line["text"])).length).toBeLessThanOrEqual(TOOL_OUTPUT_CAP_BYTES);
  }
  expect(last(run)).toMatchObject({ result: "done" });
});

test("secret values are masked in the new text, thinking and tool output lines", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const run = await runFake(s, [
    {
      thinking: "weigh store-secret-9",
      text: "the key is store-secret-9",
      toolCall: { name: "bash", arguments: { command: "echo store-secret-9" } },
    },
    { text: "done" },
  ]);

  expect(run.lines.find((line) => line["type"] === "thinking_end")?.["text"]).toBe("weigh ***");
  expect(
    run.lines.find((line) => line["type"] === "text_end" && String(line["text"]).includes("key"))?.["text"],
  ).toBe("the key is ***");
  expect(run.lines.find((line) => line["type"] === "tool_output")?.["text"]).toBe("***\n");
  const added = run.lines.filter((line) =>
    ["text_delta", "thinking_delta", "text_end", "thinking_end", "tool_output"].includes(String(line["type"])),
  );
  expect(JSON.stringify(added)).not.toContain("store-secret-9");
});

test("a secret split across increment lines is held back, so no line carries a piece of it", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const text = "AAAAstore-secret-9BBBB";

  const run = await runFake(s, [{ text }], s.input, { FAKE_CLOCK_STEP: "60" });
  const deltas = run.lines
    .filter((line) => line["type"] === "text_delta")
    .map((line) => String(line["text"]));
  // The batch that would have ended inside the secret waits for it to finish.
  expect(deltas).toEqual(["AAAA", "***BB"]);
  expect(deltas.join("")).not.toContain("store");
  expect(run.lines.find((line) => line["type"] === "text_end")?.["text"]).toBe("AAAA***BBBB");

  const thinking = await runFake(s, [{ thinking: text, text: "" }], s.input, { FAKE_CLOCK_STEP: "60" });
  const pieces = thinking.lines
    .filter((line) => line["type"] === "thinking_delta")
    .map((line) => String(line["text"]));
  expect(pieces).toEqual(["AAAA", "***BB"]);
  expect(pieces.join("")).not.toContain("store");
  expect(thinking.lines.find((line) => line["type"] === "thinking_end")?.["text"]).toBe("AAAA***BBBB");
});

test("a JSON-escaped secret split across increment lines is held back too", async () => {
  const s = setup();
  s.input["secretValues"] = ['a"b'];
  // The escaped spelling `a\"b`, with a flush between its `a\"` and its `b`.
  const text = 'AAAAAa\\"bBBBB';

  const run = await runFake(s, [{ text }], s.input, { FAKE_CLOCK_STEP: "110" });
  const said = run.lines
    .filter((line) => line["type"] === "text_delta")
    .map((line) => String(line["text"]))
    .join("");
  expect(said).not.toContain('a\\"b');
  expect(said).toContain("***");
  expect(run.lines.find((line) => line["type"] === "text_end")?.["text"]).toBe("AAAAA***BBBB");
});

test("a cancelled stream releases text held back as a possible secret", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];

  const text = new Child({ FAKE_SCRIPT: JSON.stringify([{ text: "AAAAstore", endless: true }]) });
  text.sendLine(JSON.stringify(s.input));
  await text.stderrHas("fake-stream-endless");
  text.signal("SIGTERM");
  const textRun = await text.finish();
  const saidText = textRun.lines
    .filter((line) => line["type"] === "text_delta")
    .map((line) => String(line["text"]))
    .join("");
  expect(saidText).toBe("AAAAstore");
  expect(saidText).not.toContain("store-secret-9");
  expect(last(textRun)).toMatchObject({ type: "result", result: "cancelled" });

  const thinking = new Child({ FAKE_SCRIPT: JSON.stringify([{ thinking: "AAAAstore", text: "", endless: true }]) });
  thinking.sendLine(JSON.stringify(s.input));
  await thinking.stderrHas("fake-stream-endless");
  thinking.signal("SIGTERM");
  const thinkingRun = await thinking.finish();
  const saidThinking = thinkingRun.lines
    .filter((line) => line["type"] === "thinking_delta")
    .map((line) => String(line["text"]))
    .join("");
  expect(saidThinking).toBe("AAAA");
  // pi ends the stopped block with its full text, which carries the held part.
  expect(String(thinkingRun.lines.find((line) => line["type"] === "thinking_end")?.["text"]).endsWith("store")).toBe(
    true,
  );
  expect(JSON.stringify(thinkingRun.lines)).not.toContain("store-secret-9");
  expect(last(thinkingRun)).toMatchObject({ type: "result", result: "cancelled" });
});

test("a secret of the operad store sent as secretValues is masked in the logged command", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const run = await runFake(s, [
    { text: "", toolCall: { name: "bash", arguments: { command: "curl -H store-secret-9 x" } } },
    { text: "ok" },
  ]);
  expect(toolLines(run).start[0]?.["input"]).toBe("curl -H *** x");
  expect(JSON.stringify(toolLines(run).start)).not.toContain("store-secret-9");
});

test("a write to an askPaths path asks with the path and the tool; allowed, the file is written", async () => {
  const s = setup();
  const target = join(s.dir, "profile-file");
  const calls: Array<Record<string, unknown>> = [];
  const run = await runAsking(
    s,
    [
      { text: "", toolCall: { name: "write", arguments: { path: target, content: "x\n" } } },
      { text: "finished" },
    ],
    { ...s.input, access: { askPaths: [target] } },
    (call) => {
      calls.push(call);
      return "allow";
    },
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ type: "ask_call", kind: "path", value: target, tool: "write" });
  expect(existsSync(target)).toBe(true);
  expect(last(run)).toMatchObject({ result: "done" });
});

function operadHome(s: Setup): string {
  const home = join(s.dir, "operad-home");
  mkdirSync(home, { recursive: true });
  const plugin = join(import.meta.dir, "..", "..", "..", "..", "engine", "test", "fixtures", "plugins", "presentation.ts");
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({ plugins: [plugin], store: { backend: "sqlite", path: join(s.dir, "operad-store", "log.sqlite") } }),
  );
  return home;
}

test("operadTools registers operad's tools with pi: the model calls one and it runs against the home", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "operad_list", arguments: { type: "item" } } },
      { text: "I looked" },
    ],
    { ...s.input, operadTools: { home: operadHome(s) } },
    { FAKE_CONTEXT_FILE: contexts },
  );
  expect(run.exitCode).toBe(0);
  const ended = run.lines.find((line) => line["type"] === "tool_execution_end");
  expect(ended).toMatchObject({ toolName: "operad_list", isError: false });
  expect(last(run)).toMatchObject({ result: "done", finalMessage: "I looked" });
});

test("a command the model runs through operad's tools knows the chat that operadTools names", async () => {
  const s = setup();
  const home = join(s.dir, "operad-home");
  mkdirSync(home, { recursive: true });
  const plugin = join(s.dir, "who.ts");
  writeFileSync(
    plugin,
    'export default { operadPlugin: 1, name: "who", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", agentMayRun: true, run: (ctx) => `asked by ${ctx.caller ?? "nobody"}` }] };\n',
  );
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({ plugins: [plugin], store: { backend: "sqlite", path: join(s.dir, "operad-store", "log.sqlite") } }),
  );
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [{ text: "", toolCall: { name: "operad_command", arguments: { plugin: "who", verb: "ami" } } }, { text: "asked" }],
    { ...s.input, operadTools: { home, caller: "chat:C-0007" } },
    { FAKE_CONTEXT_FILE: contexts },
  );
  expect(run.exitCode).toBe(0);
  // The tool's result is what the model is given next.
  expect(readFileSync(contexts, "utf8")).toContain("asked by chat:C-0007");
});

test("an operad tool that refuses gives the model an error and the run goes on", async () => {
  const s = setup();
  const run = await runFake(
    s,
    [
      { text: "", toolCall: { name: "operad_list", arguments: { type: "nosuchtype" } } },
      { text: "it refused" },
    ],
    { ...s.input, operadTools: { home: operadHome(s) } },
  );
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({ toolName: "operad_list", isError: true });
  expect(last(run)).toMatchObject({ result: "done" });
});

test("without operadTools pi has no operad tool", async () => {
  const s = setup();
  const run = await runFake(s, [
    { text: "", toolCall: { name: "operad_list", arguments: { type: "item" } } },
    { text: "none" },
  ]);
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({ isError: true });
});

test("parseInput takes operadTools with a home and refuses one without", () => {
  const base = { prompt: "p", cwd: "/c", authPath: "/a", modelsPath: "/m", agentDir: "/d", sessionDir: "/s" };
  expect(parseInput({ ...base, operadTools: { home: "/h" } }).ok).toBe(true);
  expect(parseInput({ ...base, operadTools: {} })).toEqual({ ok: false, message: "operadTools must be an object with a home" });
});

test("images are given to pi with the prompt: the model's context holds the image", async () => {
  const s = setup();
  const photo = join(s.dir, "photo.png");
  // A 1x1 PNG: pi resizes an image before it keeps it, so the bytes must be a real one.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  writeFileSync(photo, png);
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [{ text: "I see it" }],
    { ...s.input, images: [{ path: photo, mediaType: "image/png" }] },
    { FAKE_CONTEXT_FILE: contexts },
  );
  expect(run.exitCode).toBe(0);
  const first = JSON.parse(readFileSync(contexts, "utf-8").split("\n")[0] ?? "[]") as { role: string; content: unknown }[];
  const user = first.find((message) => message.role === "user");
  const content = user?.content as { type: string; mimeType?: string }[];
  expect(content.map((part) => part.type)).toEqual(["text", "image"]);
  expect(content[1]?.mimeType).toBe("image/png");
});

test("parseInput refuses an image that is not a path with an image media type", () => {
  const base = { prompt: "p", cwd: "/c", authPath: "/a", modelsPath: "/m", agentDir: "/d", sessionDir: "/s" };
  expect(parseInput({ ...base, images: [{ path: "/a.png", mediaType: "image/png" }] }).ok).toBe(true);
  expect(parseInput({ ...base, images: [{ path: "/a.pdf", mediaType: "application/pdf" }] }).ok).toBe(false);
});

// Compaction (ADR 0023 D12). The fake model's window is 128,000 tokens and each
// of its messages ends a context of 17 tokens, so a share of 0.0001 is passed
// and a share of 0.5 is not.
const FLUSH = "Write what you must remember, then say ok.";
/** pi keeps the last 20,000 tokens and summarizes the rest, so a session needs more than that to compact. */
const LONG = "word ".repeat(40_000);

/** The input of a second long turn on a session that already has a first one, so there is history to summarize. */
async function secondLongTurn(s: Setup, compact: Record<string, unknown>): Promise<Record<string, unknown>> {
  const first = await runFake(s, [{ text: "EARLIER" }], { ...s.input, prompt: LONG });
  return { ...s.input, prompt: LONG, resumeSession: last(first)["sessionId"], compact };
}

test("a context over the share runs one silent flush turn and then compacts; the reply stays the first turn's", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(
    s,
    [{ text: "ANSWER" }, { text: "FLUSHED-WORDS" }, { text: "SUMMARY" }],
    await secondLongTurn(s, { at: 0.0001, flush: FLUSH }),
    { FAKE_CONTEXT_FILE: contexts },
  );
  expect(run.exitCode).toBe(0);
  const result = last(run);
  expect(result["result"]).toBe("done");
  expect(result["finalMessage"]).toBe("ANSWER");
  expect(result["compaction"]).toMatchObject({ reason: "threshold", flushed: true });
  // Nothing of the flush turn is shown: no increment and no text on its message line.
  expect(run.raw.join("\n")).not.toContain("FLUSHED");
  expect(run.lines.filter((line) => line["type"] === "message_end")).toHaveLength(2);
  // The flush turn's prompt reached the model, and a third call wrote the summary.
  const calls = readFileSync(contexts, "utf8").split("\n").filter((line) => line.length > 0);
  expect(calls).toHaveLength(3);
  expect(calls[1]).toContain(FLUSH);
  // The usage of the flush turn counts.
  expect(result["usage"]).toMatchObject({ output: expect.any(Number) });
  // The context the chat sees next is the compacted one, not the flush turn's.
  const context = result["context"] as { used: number };
  const compaction = result["compaction"] as { after?: number };
  expect(context.used).toBe(compaction.after ?? 17);
});

test("a context under the share is not compacted and runs no flush turn", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ANSWER" }], { ...s.input, compact: { at: 0.5, flush: FLUSH } });
  const result = last(run);
  expect(result["compaction"]).toBeUndefined();
  expect(result["context"]).toEqual({ used: 17, window: 128_000 });
  expect(run.lines.filter((line) => line["type"] === "message_end")).toHaveLength(1);
});

test("with no compact input pi never compacts, however large the context", async () => {
  const s = setup();
  const run = await runFake(s, [{ text: "ANSWER" }]);
  expect(last(run)["compaction"]).toBeUndefined();
});

test("a failed flush turn does not stop the compaction or fail the reply", async () => {
  const s = setup();
  const run = await runFake(
    s,
    [{ text: "ANSWER" }, { text: "", error: "the model is down" }, { text: "SUMMARY" }],
    await secondLongTurn(s, { at: 0.0001, flush: FLUSH }),
  );
  const result = last(run);
  expect(result["result"]).toBe("done");
  expect(result["finalMessage"]).toBe("ANSWER");
  expect(result["compaction"]).toMatchObject({ flushed: false });
});

test("a compaction that fails leaves the reply done and says nothing was compacted", async () => {
  const s = setup();
  const run = await runFake(
    s,
    [{ text: "ANSWER" }, { text: "", error: "no summary" }],
    await secondLongTurn(s, { at: 0.0001 }),
  );
  const result = last(run);
  expect(result["result"]).toBe("done");
  expect(result["compaction"]).toBeUndefined();
  expect(run.stderr).toContain("the compaction failed");
});

test("compact.only compacts a resumed session without a prompt and without a reply", async () => {
  const s = setup();
  const second = await secondLongTurn(s, { at: 0.75, flush: FLUSH });
  const first = await runFake(s, [{ text: "ANSWER" }], { ...second, compact: undefined });
  const run = await runFake(
    s,
    [{ text: "ok" }, { text: "SUMMARY" }],
    { ...s.input, resumeSession: last(first)["sessionId"], compact: { at: 0.75, flush: FLUSH, only: true } },
  );
  const result = last(run);
  expect(result["result"]).toBe("done");
  expect(result["finalMessage"]).toBeNull();
  expect(result["compaction"]).toMatchObject({ reason: "manual", flushed: true });
});

test("parseInput refuses a compact share outside (0, 1]", () => {
  const base = { prompt: "p", cwd: "/c", authPath: "/a", modelsPath: "/m", agentDir: "/d", sessionDir: "/s" };
  expect(parseInput({ ...base, compact: { at: 0.75 } }).ok).toBe(true);
  expect(parseInput({ ...base, compact: { at: 0 } }).ok).toBe(false);
  expect(parseInput({ ...base, compact: { at: 1.5 } }).ok).toBe(false);
  expect(parseInput({ ...base, compact: { at: 0.5, flush: 3 } }).ok).toBe(false);
});

// Pruning old tool results (T-0767). Four turns each print 30,000 characters;
// the clock moves FAKE_PRUNE_CLOCK_STEP ms at every reading, so that is the gap
// the context hook sees before a model call, and 300,000 ms is the default
// cache lifetime.
const BIG_OUTPUT = "head -c 30000 /dev/zero | tr '\\0' x";
const FOUR_BIG_TURNS: unknown[] = [
  ...[1, 2, 3, 4].map(() => ({ text: "", toolCall: { name: "bash", arguments: { command: BIG_OUTPUT } } })),
  { text: "done" },
];

// The messages of the last model call, as the fake model received them.
function lastCallMessages(file: string): Array<{ role: string; content: unknown }> {
  const calls = readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0);
  return JSON.parse(calls.at(-1) ?? "[]") as Array<{ role: string; content: unknown }>;
}

function resultTexts(messages: Array<{ role: string; content: unknown }>): string[] {
  return messages
    .filter((message) => message.role === "toolResult")
    .map((message) => JSON.stringify(message.content));
}

test("after the cache lifetime, old tool results reach the model as a placeholder and the session keeps them", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(s, FOUR_BIG_TURNS, s.input, { FAKE_CONTEXT_FILE: contexts, FAKE_PRUNE_CLOCK_STEP: "400000" });
  expect(last(run)["result"]).toBe("done");
  const results = resultTexts(lastCallMessages(contexts));
  expect(results).toHaveLength(4);
  // Only the first result is before the last three assistant turns.
  expect(results[0]).toContain("[bash result removed from the context");
  expect(results[0]).not.toContain("xxxxxxxxxx");
  for (const kept of results.slice(1)) expect(kept).toContain("xxxxxxxxxx");
  expect(run.stderr).toContain("pruned 1 old tool results");
  // What the person sees is unchanged: the session file holds every result whole.
  const sessionFile = String(last(run)["sessionId"]);
  expect(readFileSync(sessionFile, "utf8").match(/x{30000}/g)).toHaveLength(4);
});

test("before the cache lifetime nothing is pruned", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(s, FOUR_BIG_TURNS, s.input, { FAKE_CONTEXT_FILE: contexts, FAKE_PRUNE_CLOCK_STEP: "1000" });
  expect(last(run)["result"]).toBe("done");
  for (const text of resultTexts(lastCallMessages(contexts))) expect(text).toContain("xxxxxxxxxx");
  expect(run.stderr).not.toContain("pruned");
});

test("below the minimum savings nothing is pruned even after the cache lifetime", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(s, FOUR_BIG_TURNS, { ...s.input, prune: { minChars: 40_000 } }, {
    FAKE_CONTEXT_FILE: contexts,
    FAKE_PRUNE_CLOCK_STEP: "400000",
  });
  expect(last(run)["result"]).toBe("done");
  for (const text of resultTexts(lastCallMessages(contexts))) expect(text).toContain("xxxxxxxxxx");
});

test("prune.cacheSecs sets the cache lifetime", async () => {
  const s = setup();
  const contexts = join(s.dir, "contexts.jsonl");
  const run = await runFake(s, FOUR_BIG_TURNS, { ...s.input, prune: { cacheSecs: 100_000 } }, {
    FAKE_CONTEXT_FILE: contexts,
    FAKE_PRUNE_CLOCK_STEP: "400000",
  });
  expect(last(run)["result"]).toBe("done");
  for (const text of resultTexts(lastCallMessages(contexts))) expect(text).toContain("xxxxxxxxxx");
});

test("parseInput checks the prune overrides", () => {
  const base = { prompt: "p", cwd: "/c", authPath: "/a", modelsPath: "/m", agentDir: "/d", sessionDir: "/s" };
  expect(parseInput({ ...base, prune: { cacheSecs: 60, keepTurns: 2, minChars: 0 } }).ok).toBe(true);
  expect(parseInput({ ...base, prune: { keepTurns: 0 } }).ok).toBe(false);
  expect(parseInput({ ...base, prune: { keepTurns: 1.5 } }).ok).toBe(false);
  expect(parseInput({ ...base, prune: { minChars: -1 } }).ok).toBe(false);
  expect(parseInput({ ...base, prune: { cacheSecs: "5" } }).ok).toBe(false);
  expect(parseInput({ ...base, prune: 3 }).ok).toBe(false);
});

test("a resumed session is pruned by the time of its last message, not by a fresh process", async () => {
  const s = setup();
  const first = await runFake(s, FOUR_BIG_TURNS);
  expect(last(first)["result"]).toBe("done");
  const resume = { ...s.input, prompt: "again", resumeSession: last(first)["sessionId"] };
  const contexts = join(s.dir, "contexts.jsonl");
  // The clock of the second process starts an hour after the first turns.
  const hourLater = String(Date.now() + 3_600_000);
  const second = await runFake(s, [{ text: "x" }], resume, { FAKE_CONTEXT_FILE: contexts, FAKE_PRUNE_CLOCK_BASE: hourLater });
  expect(last(second)["result"]).toBe("done");
  expect(second.stderr).toContain("pruned 2 old tool results");
  const results = resultTexts(lastCallMessages(contexts));
  expect(results[0]).toContain("[bash result removed from the context");
  expect(results[1]).toContain("[bash result removed from the context");
  expect(results[2]).toContain("xxxxxxxxxx");
  // A second process right after the first finds a live cache.
  const soon = await runFake(s, [{ text: "x" }], resume, { FAKE_PRUNE_CLOCK_BASE: String(Date.now() + 1000) });
  expect(soon.stderr).not.toContain("pruned");
});

test("the compaction's summary keeps the lists of files the session read and modified", async () => {
  const s = setup();
  const readPath = join(s.input["cwd"] as string, "notes-read.txt");
  const writePath = join(s.input["cwd"] as string, "made-by-agent.txt");
  writeFileSync(readPath, "x\n");
  const first = await runFake(
    s,
    [
      { text: "", toolCall: { name: "read", arguments: { path: readPath } } },
      { text: "", toolCall: { name: "write", arguments: { path: writePath, content: "y\n" } } },
      { text: "EARLIER" },
    ],
    { ...s.input, prompt: LONG, access: { default: "edit" } },
  );
  expect(last(first)["result"]).toBe("done");
  expect(existsSync(writePath)).toBe(true);
  const run = await runFake(
    s,
    [{ text: "ANSWER" }, { text: "SUMMARY-WORDS" }],
    { ...s.input, prompt: LONG, resumeSession: last(first)["sessionId"], compact: { at: 0.0001 } },
  );
  const result = last(run);
  expect(result["compaction"]).toMatchObject({ reason: "threshold" });
  const sessionFile = String(result["sessionId"]);
  const entries = readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const summary = entries.find((entry) => entry["type"] === "compaction")?.["summary"];
  expect(typeof summary).toBe("string");
  const text = String(summary);
  expect(text).toContain("SUMMARY-WORDS");
  expect(text).toMatch(/<read-files>[^<]*notes-read\.txt[^<]*<\/read-files>/);
  expect(text).toMatch(/<modified-files>[^<]*made-by-agent\.txt[^<]*<\/modified-files>/);
});
