import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { EFFORT_LEVELS, parseInput } from "../../src/protocol.ts";
import { STREAM_GROUP_MS, runWorker, serveWorker } from "../../src/worker.ts";
import { waitForChange } from "@operad-io/engine/platform";
import { TOOL_OUTPUT_CAP_BYTES } from "@operad-io/harness-process";
import { fakeHooks } from "../fake-hooks.ts";
import { TOOL_TABLE } from "../../src/access.ts";
import {
  MISSING_SESSION,
  SESSION,
  assistant,
  rateLimit,
  result,
  streamBlock,
  systemInit,
  type FakeScript,
  type FakeStep,
} from "../fake-claude.ts";

const FAKE_WORKER = join(import.meta.dir, "..", "fake-worker.ts");
const REAL_WORKER = join(import.meta.dir, "..", "..", "src", "worker.ts");

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-claude-worker-"));
  temps.push(dir);
  return dir;
}

type Line = Record<string, unknown>;

interface Run {
  /** Every stdout line but the `session` line, which has its own field. */
  readonly lines: Line[];
  readonly session: Line[];
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly record: Line[];
}

function toRun(stdout: string, stderr: string, exitCode: number, recordFile: string): Run {
  const all = stdout
    .split("\n")
    .filter((text) => text.length > 0)
    .map((text) => JSON.parse(text) as Line);
  const lines = all.filter((line) => line["type"] !== "session");
  const session = all.filter((line) => line["type"] === "session");
  const record = existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .split("\n")
        .filter((text) => text.length > 0)
        .map((text) => JSON.parse(text) as Line)
    : [];
  return { lines, session, stdout, stderr, exitCode, record };
}

class ProcessChild {
  readonly #process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly #waiters = new Set<() => void>();
  readonly #listeners: Array<(line: Line) => void> = [];
  #stdout = "";
  #stderr = "";
  #lines = "";
  readonly #stdoutDone: Promise<void>;
  readonly #stderrDone: Promise<void>;

  constructor(
    file: string,
    env: Record<string, string | undefined>,
    private readonly recordFile: string,
  ) {
    this.#process = Bun.spawn([process.execPath, file], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env,
    });
    this.#stdoutDone = this.#readStdout(this.#process.stdout);
    this.#stderrDone = this.#readStderr(this.#process.stderr);
  }

  async #readStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      this.#stdout += text;
      this.#lines += text;
      for (;;) {
        const newline = this.#lines.indexOf("\n");
        if (newline === -1) break;
        const line = this.#lines.slice(0, newline);
        this.#lines = this.#lines.slice(newline + 1);
        if (!line.startsWith("{")) continue;
        const parsed = JSON.parse(line) as Line;
        for (const listener of this.#listeners) listener(parsed);
      }
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    }
    for (const wake of this.#waiters) wake();
    this.#waiters.clear();
  }

  async #readStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      this.#stderr += decoder.decode(chunk, { stream: true });
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    }
    for (const wake of this.#waiters) wake();
    this.#waiters.clear();
  }

  send(text: string): void {
    this.#process.stdin.write(text);
    void this.#process.stdin.end();
  }

  /** Writes one input line and leaves stdin open, so the host can answer later. */
  sendLine(text: string): void {
    this.#process.stdin.write(`${text}\n`);
    void this.#process.stdin.flush();
  }

  endInput(): void {
    void this.#process.stdin.end();
  }

  /** Calls `listener` with each stdout line the child writes from now on. */
  onLine(listener: (line: Line) => void): void {
    this.#listeners.push(listener);
  }

  /** Waits for the first stdout line of this type, or the end of the child. */
  async untilLine(type: string): Promise<Line | undefined> {
    let ended = false;
    void this.#process.exited.then(() => {
      ended = true;
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    });
    for (;;) {
      for (const text of this.#stdout.split("\n")) {
        if (!text.startsWith("{")) continue;
        const parsed = JSON.parse(text) as Line;
        if (parsed["type"] === type) return parsed;
      }
      if (ended) return undefined;
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  /** Waits until stderr holds the text, or the child ends. */
  async stderrHas(text: string): Promise<void> {
    let ended = false;
    void this.#process.exited.then(() => {
      ended = true;
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
    });
    while (!this.#stderr.includes(text) && !ended) {
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  signal(name: NodeJS.Signals): void {
    this.#process.kill(name);
  }

  async finish(): Promise<Run> {
    const exitCode = await this.#process.exited;
    await this.#stderrDone;
    await this.#stdoutDone;
    return toRun(this.#stdout, this.#stderr, exitCode, this.recordFile);
  }
}

/**
 * The worker run in this process, with the same surface as `ProcessChild`.
 * `signal` aborts the run the way SIGTERM does; the tests that need a real
 * signal use `ProcessChild`.
 */
class Child {
  readonly #stdin = new TransformStream<Uint8Array, Uint8Array>();
  readonly #writer = this.#stdin.writable.getWriter();
  readonly #encoder = new TextEncoder();
  readonly #waiters = new Set<() => void>();
  readonly #controller = new AbortController();
  readonly #listeners: Array<(line: Line) => void> = [];
  #stdout = "";
  #stderr = "";
  #exit: number | undefined;
  readonly #exited: Promise<number>;

  constructor(
    env: Record<string, string | undefined>,
    private readonly recordFile: string,
  ) {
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
          for (const textLine of text.split("\n")) {
            if (!textLine.startsWith("{")) continue;
            const parsed = JSON.parse(textLine) as Line;
            for (const listener of this.#listeners) listener(parsed);
          }
          wake();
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

  send(text: string): void {
    void this.#writer.write(this.#encoder.encode(text));
    void this.#writer.close();
  }

  /** Writes one input line and leaves stdin open, so the host can answer later. */
  sendLine(text: string): void {
    void this.#writer.write(this.#encoder.encode(`${text}\n`));
  }

  endInput(): void {
    void this.#writer.close().catch(() => undefined);
  }

  /** Calls `listener` with each stdout line the run writes from now on. */
  onLine(listener: (line: Line) => void): void {
    this.#listeners.push(listener);
  }

  /** Waits for the first stdout line of this type, or the end of the run. */
  async untilLine(type: string): Promise<Line | undefined> {
    for (;;) {
      for (const text of this.#stdout.split("\n")) {
        if (!text.startsWith("{")) continue;
        const parsed = JSON.parse(text) as Line;
        if (parsed["type"] === type) return parsed;
      }
      if (this.#exit !== undefined) return undefined;
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  /** Waits until stderr holds the text, or the run ends. */
  async stderrHas(text: string): Promise<void> {
    while (!this.#stderr.includes(text) && this.#exit === undefined) {
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  signal(_name: NodeJS.Signals): void {
    this.#controller.abort();
  }

  async finish(): Promise<Run> {
    const exitCode = await this.#exited;
    return toRun(this.#stdout, this.#stderr, exitCode, this.recordFile);
  }
}

interface Setup {
  readonly input: Record<string, unknown>;
  readonly recordFile: string;
  readonly env: (script: FakeScript, extra?: Record<string, string>) => Record<string, string | undefined>;
}

/** Writes a skill directory with the Agent Skills frontmatter. */
function writeSkill(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Use ${name}.\n---\n\nSay ${name}.\n`);
  return dir;
}

function setup(): Setup {
  const dir = tempDir();
  const cwd = join(dir, "work");
  mkdirSync(cwd);
  const recordFile = join(dir, "record.jsonl");
  return {
    input: { prompt: "hello", cwd },
    recordFile,
    env: (script, extra = {}) => ({
      ...process.env,
      // A login of the machine running the tests must not reach the fake.
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      ANTHROPIC_API_KEY: undefined,
      FAKE_SCRIPT: JSON.stringify(script),
      FAKE_RECORD: recordFile,
      ...extra,
    }),
  };
}

function start(s: Setup, script: FakeScript, extra: Record<string, string> = {}): Child {
  const child = new Child(s.env(script, extra), s.recordFile);
  child.send(JSON.stringify(s.input));
  return child;
}

/** The real worker process, for what only a process shows: a signal, the entry. */
function startProcess(s: Setup, script: FakeScript): ProcessChild {
  const child = new ProcessChild(FAKE_WORKER, s.env(script), s.recordFile);
  child.send(JSON.stringify(s.input));
  return child;
}

async function runFake(s: Setup, script: FakeScript, extra: Record<string, string> = {}): Promise<Run> {
  return start(s, script, extra).finish();
}

const done: FakeStep[] = [
  { say: systemInit() },
  { say: assistant("m1", "the answer") },
  { say: result() },
];

/** The value of a claude flag, spelled `--flag value` or `--flag=value`. */
function flagValue(args: readonly string[], flag: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function last(run: Run): Line {
  const line = run.lines.at(-1);
  if (line === undefined) throw new Error("the worker wrote no line");
  return line;
}

function kinds(run: Run): unknown[] {
  return run.lines.map((line) => line["type"]);
}

test("a prompt that ends writes the lines in order and a Result with usage, cost, session and model", async () => {
  const s = setup();
  const run = await runFake(s, { steps: done });

  expect(run.exitCode).toBe(0);
  expect(kinds(run)).toEqual(["text_end", "message_end", "result"]);
  expect(run.lines.find((line) => line["type"] === "message_end")).toMatchObject({
    role: "assistant",
    stopReason: "end_turn",
    usage: { input: 1, output: 1, cache_read: 0, cache_write: 0 },
    cost: null,
  });
  expect(last(run)).toEqual({
    type: "result",
    result: "done",
    sessionId: SESSION,
    usage: { input: 10, output: 20, cache_read: 30, cache_write: 40 },
    cost: { micros: 12346, quality: "exact" },
    finalMessage: "the answer",
    model: "claude-fake-1",
    context: { used: 1 },
  });
  expect(run.stdout.endsWith("\n")).toBe(true);
});

test("a model whose window claude's list does not know leaves the window out", async () => {
  const s = setup();
  s.input["model"] = "mystery-model";
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { say: assistant("m1", "answer", { input_tokens: 7, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }) },
      { say: result() },
    ],
  });

  const line = last(run);
  expect(line["context"]).toEqual({ used: 10 });
  expect(line["context"]).not.toHaveProperty("window");
});

test("the context is the last model call's prompt, not the sum, with the model's window", async () => {
  const s = setup();
  s.input["model"] = "sonnet";
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { say: assistant("m1", "first", { input_tokens: 10, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 }) },
      { say: assistant("m2", "second", { input_tokens: 20, cache_read_input_tokens: 4, cache_creation_input_tokens: 5 }) },
      { say: result() },
    ],
  });

  expect(last(run)).toMatchObject({
    context: { used: 29, window: 200_000 },
  });
});

test("a prompt that starts with a slash reaches the model as text, never as one of claude's commands", async () => {
  const s = setup();
  s.input["prompt"] = "/clear";
  const run = await runFake(s, {
    steps: [{ say: systemInit() }, { say: result({ result: "" }) }],
  });

  expect(run.exitCode).toBe(0);
  const sent = run.record.find((entry) => "user" in entry);
  expect(sent).toMatchObject({
    user: { role: "user", content: [{ type: "text", text: "/clear" }] },
    clientComposed: true,
  });
});

test("an empty result with no usage reports claude's subtype and the local command it ran", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      {
        say: result({
          result: "",
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          modelUsage: {},
          total_cost_usd: 0,
          local_command: "/clear",
        }),
      },
    ],
  });

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({
    result: "done",
    finalMessage: "",
    message: "the agent reported success; it ran the local command /clear",
  });
});

test("cost quality is estimated for a subscription login and exact for an API key", async () => {
  const subscription = await runFake(setup(), { account: { subscriptionType: "Claude Max" }, steps: done });
  expect(last(subscription)["cost"]).toEqual({ micros: 12346, quality: "estimated" });

  const apiKey = await runFake(setup(), { account: { apiKeySource: "ANTHROPIC_API_KEY" }, steps: done });
  expect(last(apiKey)["cost"]).toEqual({ micros: 12346, quality: "exact" });
});

test("PreToolUse and PostToolUse hooks write tool_execution_start and tool_execution_end", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "ls" } },
      { hook: "PostToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "ls" } },
      { hook: "PreToolUse", toolName: "Read", toolUseId: "tool-2" },
      { hook: "PostToolUseFailure", toolName: "Read", toolUseId: "tool-2" },
      { say: result() },
    ],
  });

  expect(run.exitCode).toBe(0);
  expect(run.lines.slice(0, 4)).toEqual([
    { type: "tool_execution_start", toolCallId: "tool-1", toolName: "Bash", at: expect.any(Number), input: "ls" },
    { type: "tool_execution_end", toolCallId: "tool-1", toolName: "Bash", isError: false, durationMs: expect.any(Number) },
    { type: "tool_execution_start", toolCallId: "tool-2", toolName: "Read", at: expect.any(Number) },
    { type: "tool_execution_end", toolCallId: "tool-2", toolName: "Read", isError: true, durationMs: expect.any(Number), error: "failed" },
  ]);
});

test("canUseTool allows a call that the access profile does not mention", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls" } } },
      { say: result() },
    ],
  });

  expect(run.exitCode).toBe(0);
  const reply = run.record.find((entry) => "askReply" in entry);
  expect(reply).toMatchObject({ askReply: "Bash", answer: { behavior: "allow", updatedInput: { command: "ls" } } });
  expect(kinds(run)).not.toContain("blocked");
});

test("a result with is_error is failed with reason model_error and exit 1", async () => {
  const run = await runFake(setup(), {
    steps: [{ say: systemInit() }, { say: result({ is_error: true, result: "the model fell over" }) }],
  });

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({
    result: "failed",
    reason: "model_error",
    message: "the model fell over",
    sessionId: SESSION,
    finalMessage: "the model fell over",
  });
  expect(last(run)["modelError"]).toBeUndefined();
});

/** The message claude 2.1.332 writes when nobody is signed in: its own text, marked `authentication_failed`. */
const signedOut = (id: string, fields: Record<string, unknown> = {}) => ({
  ...assistant(id, "Not logged in · Please run /login"),
  error: "authentication_failed",
  ...fields,
});

test("a claude that could not authenticate fails with its sign-in command, the reason unchanged", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: signedOut("m1") },
      { say: result({ is_error: true, result: "Not logged in · Please run /login" }) },
    ],
  });

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error", signInCommand: "claude auth login" });
  // The refusal is no reply text; only the result carries it.
  expect(kinds(run)).not.toContain("text_end");
  expect(run.lines.find((line) => line["type"] === "message_end")).not.toHaveProperty("text");
});

test("a claude that could not authenticate and ended with no result names its sign-in command too", async () => {
  const run = await runFake(setup(), { steps: [{ say: systemInit() }, { say: signedOut("m1") }, { exit: 1 }] });

  expect(last(run)).toMatchObject({ result: "failed", signInCommand: "claude auth login" });
});

test("another failure, a subagent's authentication error or an earlier one names no sign-in command", async () => {
  const failed = result({ is_error: true, result: "the model fell over" });
  for (const said of [
    [{ ...assistant("m1", "overloaded"), error: "overloaded" }],
    [signedOut("m1", { parent_tool_use_id: "toolu_1" })],
    [signedOut("m1"), assistant("m2", "signed in again")],
  ]) {
    const run = await runFake(setup(), {
      steps: [{ say: systemInit() }, ...said.map((say) => ({ say })), { say: failed }],
    });

    expect(last(run)).toMatchObject({ result: "failed", reason: "model_error", message: "the model fell over" });
    expect(last(run)).not.toHaveProperty("signInCommand");
  }
});

test("a result that stopped at max turns is failed with the subtype in the message", async () => {
  const run = await runFake(setup(), {
    steps: [{ say: systemInit() }, { say: result({ subtype: "error_max_turns", result: undefined }) }],
  });

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error", message: "claude stopped: error_max_turns" });
});

test("a rejected rate limit event becomes a usage_limit modelError on the failed Result", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: rateLimit({ status: "allowed_warning", rateLimitType: "five_hour", resetsAt: 1 }) },
      { say: rateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: 1790000000 }) },
      { say: result({ is_error: true, result: "limit" }) },
    ],
  });

  expect(run.exitCode).toBe(1);
  expect(run.lines.filter((line) => line["type"] === "rate_limit")).toEqual([
    { type: "rate_limit", status: "allowed_warning", rateLimitType: "five_hour", resetsAt: 1 },
    { type: "rate_limit", status: "rejected", rateLimitType: "five_hour", resetsAt: 1790000000 },
  ]);
  expect(last(run)).toMatchObject({
    result: "failed",
    reason: "model_error",
    message: "usage limit reached (five_hour)",
    modelError: { kind: "usage_limit", rateLimitType: "five_hour", resetsAt: 1790000000 },
  });
});

test("a rejected rate limit carries the time until its reset", async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: rateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt }) },
      { say: result({ is_error: true, result: "limit" }) },
    ],
  });

  const modelError = last(run)["modelError"] as {
    readonly resetsAt?: unknown;
    readonly retry_after_secs?: unknown;
    readonly reported_at?: unknown;
  };
  expect(modelError.resetsAt).toBe(resetsAt);
  expect(typeof modelError.retry_after_secs).toBe("number");
  expect(typeof modelError.reported_at).toBe("number");
  const retryAfter = modelError.retry_after_secs as number;
  expect(retryAfter).toBeGreaterThan(3590);
  expect(retryAfter).toBeLessThanOrEqual(3600);
});

test("a warning-only rate limit event does not change a run that ends well", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: rateLimit({ status: "allowed_warning", rateLimitType: "seven_day" }) },
      { say: result() },
    ],
  });

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done" });
  expect(last(run)["modelError"]).toBeUndefined();
});

test("resume passes the session id to claude; an unknown one is failed session_missing", async () => {
  const s = setup();
  s.input["resumeSession"] = SESSION;
  const unknown = `No conversation found with session ID: ${SESSION}`;
  const run = await runFake(s, { steps: [{ say: result({ is_error: true, result: unknown }) }] });

  const spawned = run.record.find((entry) => "spawn" in entry);
  const args = (spawned?.["spawn"] as { args: string[] }).args;
  expect(flagValue(args, "--resume")).toBe(SESSION);
  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "session_missing", message: unknown });
});

test("a resumed session reports this turn's cost, not the session's saved total", async () => {
  const s = setup();
  const config = join(tempDir(), "claude");
  const project = join(config, "projects", "-work");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, `${SESSION}.jsonl`),
    `${JSON.stringify({ type: "cost-state", sessionId: SESSION, totalCostUSD: 0.1 })}\n`,
  );
  s.input["resumeSession"] = SESSION;
  const run = await runFake(
    s,
    {
      steps: [
        { say: systemInit() },
        { say: assistant("m1", "the answer") },
        { say: result({ total_cost_usd: 0.25 }) },
      ],
    },
    { CLAUDE_CONFIG_DIR: config },
  );

  expect(run.exitCode).toBe(0);
  expect(last(run)["cost"]).toEqual({ micros: 150_000, quality: "exact" });
});

test("a resumed session whose transcript saved no cost reports the turn's cost as unknown, not the cumulative total", async () => {
  for (const withFile of [true, false]) {
    const s = setup();
    const config = join(tempDir(), "claude");
    const project = join(config, "projects", "-work");
    mkdirSync(project, { recursive: true });
    if (withFile) {
      // The session is there, but it has no cost-state line to subtract.
      writeFileSync(join(project, `${SESSION}.jsonl`), `${JSON.stringify({ type: "user", message: "earlier" })}\n`);
    }
    s.input["resumeSession"] = SESSION;
    const run = await runFake(
      s,
      {
        steps: [
          { say: systemInit() },
          { say: assistant("m1", "the answer") },
          { say: result({ total_cost_usd: 0.25 }) },
        ],
      },
      { CLAUDE_CONFIG_DIR: config },
    );

    expect(run.exitCode).toBe(0);
    expect(last(run)["cost"]).toBeNull();
  }
});

test("a claude that exits with no result is failed, not done", async () => {
  const run = await runFake(setup(), { steps: [{ say: systemInit() }, { exit: 1 }] });

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ type: "result", result: "failed", reason: "model_error" });
  expect(kinds(run).filter((kind) => kind === "result").length).toBe(1);
});

test("SIGTERM mid-turn aborts claude, writes a cancelled Result and exits 143", async () => {
  const s = setup();
  const child = startProcess(s, { steps: [{ say: systemInit() }, { hang: true }] });
  await child.stderrHas("fake-claude-hanging");
  child.signal("SIGTERM");
  const run = await child.finish();

  expect(run.exitCode).toBe(143);
  expect(last(run)).toMatchObject({ type: "result", result: "cancelled", finalMessage: null, sessionId: SESSION });
  expect(kinds(run).filter((kind) => kind === "result").length).toBe(1);
  expect(kinds(run).at(-1)).toBe("result");
});

test("a message line from the host reaches claude as a user turn while the run hangs", async () => {
  const s = setup();
  const child = new Child(s.env({ steps: [{ say: systemInit() }, { hang: true }] }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  await child.stderrHas("fake-claude-hanging");
  child.sendLine(JSON.stringify({ type: "message", text: "wrap up now" }));
  await child.stderrHas("fake-claude-user-later");
  child.signal("SIGTERM");
  const run = await child.finish();

  const later = run.record.find((entry) => "userLater" in entry);
  expect(later).toMatchObject({ userLater: { role: "user", content: "wrap up now" } });
  expect(last(run)).toMatchObject({ type: "result", result: "cancelled" });
});

test("an unknown input field such as args is refused with exit 2", async () => {
  const s = setup();
  s.input["args"] = ["--model", "opus"];
  const run = await runFake(s, { steps: done });

  expect(run.exitCode).toBe(2);
  expect(kinds(run)).toEqual(["result"]);
  expect(last(run)).toMatchObject({ result: "failed", reason: "invalid_input", message: "args is not an input field" });
  expect(run.record).toEqual([]);
});

test("input that is not JSON is refused with exit 2", async () => {
  const s = setup();
  const child = new Child(s.env({ steps: done }), s.recordFile);
  child.send("not json");
  const run = await child.finish();

  expect(run.exitCode).toBe(2);
  expect(last(run)).toMatchObject({ reason: "invalid_input", message: "the input is not valid JSON" });
});

test("model, effort, maxTurns and budgetUsd reach claude as its own flags", async () => {
  const s = setup();
  Object.assign(s.input, { model: "opus", effort: "high", maxTurns: 3, budgetUsd: 2.5 });
  const run = await runFake(s, { steps: done });

  expect(run.exitCode).toBe(0);
  const args = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] }).args;
  const after = (flag: string): string | undefined => flagValue(args, flag);
  expect(after("--model")).toBe("opus");
  expect(after("--effort")).toBe("high");
  expect(after("--max-turns")).toBe("3");
  expect(after("--max-budget-usd")).toBe("2.5");
});

test("claude runs without setting sources, with manual permissions and the isolation environment", async () => {
  const run = await runFake(setup(), { steps: done });

  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as {
    args: string[];
    env: Record<string, string>;
  };
  expect(flagValue(spawned.args, "--setting-sources")).toBe("");
  expect(flagValue(spawned.args, "--plugin-dir")).toBeUndefined();
  expect(flagValue(spawned.args, "--permission-mode")).toBe("default");
  expect(flagValue(spawned.args, "--permission-prompts")).toBe("host");
  expect(spawned.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBe("1");
  expect(spawned.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"]).toBe("1");
  expect(spawned.env["DISABLE_TELEMETRY"]).toBe("1");
  expect(spawned.env["DISABLE_ERROR_REPORTING"]).toBe("1");
});

test("the own-settings switch on loads every setting source and leaves the instruction isolation out", async () => {
  const s = setup();
  s.input["useOwnSettings"] = true;
  const run = await runFake(s, { steps: done });

  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as {
    args: string[];
    env: Record<string, string>;
  };
  expect(flagValue(spawned.args, "--setting-sources")).toBe("user,project,local");
  expect(spawned.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBeUndefined();
  expect(spawned.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"]).toBeUndefined();
  expect(spawned.env["DISABLE_TELEMETRY"]).toBe("1");
  expect(spawned.env["DISABLE_ERROR_REPORTING"]).toBe("1");
  expect(spawned.env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"]).toBe("1");
});

test("the own-settings switch off is exactly today's options and environment", async () => {
  const explicit = setup();
  explicit.input["useOwnSettings"] = false;
  const off = await runFake(explicit, { steps: done });
  const absent = await runFake(setup(), { steps: done });
  const spawnOf = (run: Run): unknown => run.record.find((entry) => "spawn" in entry)?.["spawn"];

  expect(spawnOf(off)).toEqual(spawnOf(absent));
  const spawned = spawnOf(off) as {
    args: string[];
    env: Record<string, string>;
  };
  expect(flagValue(spawned.args, "--setting-sources")).toBe("");
  expect(spawned.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBe("1");
  expect(spawned.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"]).toBe("1");
});

test("with the own-settings switch on, the profile denies a call in PreToolUse before any user allow rule", async () => {
  const s = setup();
  s.input["useOwnSettings"] = true;
  s.input["access"] = { denyCommands: ["rm"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } },
      { say: result() },
    ],
  });

  expect(run.exitCode).toBe(0);
  const hook = run.record.find((entry) => "hookReply" in entry);
  expect(hook).toMatchObject({
    response: {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      },
    },
  });
  const response: unknown = hook?.["response"];
  const output: unknown =
    typeof response === "object" && response !== null ? Reflect.get(response, "hookSpecificOutput") : undefined;
  const reason: unknown =
    typeof output === "object" && output !== null ? Reflect.get(output, "permissionDecisionReason") : undefined;
  expect(String(reason)).toContain('denyCommands rule "rm"');
  expect(run.record.some((entry) => "askReply" in entry)).toBe(false);
  expect(kinds(run)).toContain("blocked");
  expect(run.lines.find((line) => line["type"] === "blocked")).toMatchObject({
    toolName: "Bash",
    reason: "refused by the access profile",
  });
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({
    toolCallId: "tool-1",
    isError: true,
  });
});

test("with the own-settings switch on, a read-only profile denies a write in PreToolUse", async () => {
  const s = setup();
  s.input["useOwnSettings"] = true;
  s.input["access"] = { readOnly: true };
  const file = join(String(s.input["cwd"]), "notes.md");
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Write", toolUseId: "tool-1", input: { file_path: file, content: "x" } },
      { say: result() },
    ],
  });

  const hook = run.record.find((entry) => "hookReply" in entry);
  expect(hook).toMatchObject({
    response: {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      },
    },
  });
  expect(run.record.some((entry) => "askReply" in entry)).toBe(false);
  expect(kinds(run)).toContain("blocked");
  expect(run.lines.find((line) => line["type"] === "tool_execution_end")).toMatchObject({
    toolCallId: "tool-1",
    isError: true,
  });
});

test("with the own-settings switch on, a call the profile allows runs without a question", async () => {
  const s = setup();
  s.input["useOwnSettings"] = true;
  s.input["access"] = { denyCommands: ["rm"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls -la" } } },
      { say: result() },
    ],
  });

  expect(answerOf(run)["behavior"]).toBe("allow");
  expect(kinds(run)).not.toContain("blocked");
});

test("a given skill is mounted as a plugin, only that one is loaded, and the plugin is removed at the end", async () => {
  const s = setup();
  const dir = dirname(s.recordFile);
  const given = writeSkill(join(dir, "given"), "given-skill");
  const home = join(dir, "home");
  writeSkill(join(home, ".claude", "skills", "user-claude"), "user-claude");
  writeSkill(join(home, ".agents", "skills", "user-agents"), "user-agents");

  const child = new ProcessChild(FAKE_WORKER, s.env({ steps: done }, { HOME: home }), s.recordFile);
  child.send(JSON.stringify({ ...s.input, skills: [given] }));
  const run = await child.finish();

  expect(run.exitCode).toBe(0);
  expect(run.stderr).toContain("skills: given-skill");
  expect(run.stderr).not.toContain("user-claude");
  expect(run.stderr).not.toContain("user-agents");
  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as {
    args: string[];
    plugins: Array<{ dir: string; manifest: Record<string, unknown>; skills: string[] }>;
  };
  const pluginDir = flagValue(spawned.args, "--plugin-dir");
  expect(pluginDir).toBeString();
  expect(pluginDir).not.toContain(given);
  expect(spawned.plugins).toHaveLength(1);
  expect(spawned.plugins[0]).toMatchObject({
    dir: pluginDir,
    manifest: { name: "operad-skills", skills: ["./skills"] },
    skills: ["given-skill"],
  });
  expect(existsSync(String(pluginDir))).toBe(false);
});

test("a skill without a readable SKILL.md or a name is skipped with one log line, not a failed step", async () => {
  const s = setup();
  const dir = dirname(s.recordFile);
  const missing = join(dir, "missing");
  mkdirSync(missing);
  const unnamed = join(dir, "unnamed");
  mkdirSync(unnamed);
  writeFileSync(join(unnamed, "SKILL.md"), "---\ndescription: no name here\n---\n");

  const child = new Child(s.env({ steps: done }), s.recordFile);
  child.send(JSON.stringify({ ...s.input, skills: [missing, unnamed] }));
  const run = await child.finish();

  expect(run.exitCode).toBe(0);
  expect(last(run)).toMatchObject({ result: "done" });
  const notes = run.lines.filter((line) => line["type"] === "log").map((line) => String(line["text"]));
  expect(notes).toContain(`skill ${missing}: SKILL.md cannot be read`);
  expect(notes).toContain(`skill ${unnamed}: SKILL.md has no name`);
  expect(run.stderr).toContain("SKILL.md cannot be read");
  expect(run.stderr).toContain("SKILL.md has no name");
  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] };
  expect(flagValue(spawned.args, "--plugin-dir")).toBeUndefined();
});

test("CLAUDE_CODE_OAUTH_TOKEN passes through unchanged and is written nowhere", async () => {
  const token = "sk-ant-oat01-test-token-value";
  const run = await runFake(setup(), { steps: done }, { CLAUDE_CODE_OAUTH_TOKEN: token });

  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as { env: Record<string, string> };
  expect(spawned.env["CLAUDE_CODE_OAUTH_TOKEN"]).toBe(token);
  expect(run.stdout).not.toContain(token);
  expect(run.stderr).not.toContain(token);
});

test("with no claude on PATH the real worker fails and says how to fix it", async () => {
  const s = setup();
  const child = new ProcessChild(REAL_WORKER, { HOME: process.env["HOME"], PATH: "" }, s.recordFile);
  child.send(JSON.stringify(s.input));
  const run = await child.finish();

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error" });
  expect(String(last(run)["message"])).toContain("install claude");
});

test("the input table: required fields, types and limits", () => {
  const ok = { prompt: "p", cwd: "/work" };
  expect(parseInput(ok)).toEqual({
    ok: true,
    input: {
      prompt: "p",
      cwd: "/work",
      command: undefined,
      resumeSession: undefined,
      model: undefined,
      effort: undefined,
      access: undefined,
      maxTurns: undefined,
      budgetUsd: undefined,
    },
  });
  const message = (value: unknown): string => {
    const parsed = parseInput(value);
    return parsed.ok ? "ok" : parsed.message;
  };
  expect(message("text")).toBe("the input must be a JSON object");
  expect(message({ cwd: "/w" })).toBe("prompt is required");
  expect(message({ prompt: "", cwd: "/w" })).toBe("prompt must be a non-empty string");
  expect(message({ prompt: "p" })).toBe("cwd is required");
  expect(message({ ...ok, command: 3 })).toBe("command must be a non-empty string");
  expect(message({ ...ok, resumeSession: "abc" })).toBe("resumeSession must be a session id (a UUID)");
  expect(message({ ...ok, resumeSession: SESSION })).toBe("ok");
  expect(message({ ...ok, model: "" })).toBe("model must be a non-empty string");
  expect(message({ ...ok, effort: "huge" })).toBe(`effort must be one of ${EFFORT_LEVELS.join(", ")}`);
  for (const level of EFFORT_LEVELS) expect(message({ ...ok, effort: level })).toBe("ok");
  expect(message({ ...ok, maxTurns: 0 })).toBe("maxTurns must be a positive integer");
  expect(message({ ...ok, maxTurns: 1.5 })).toBe("maxTurns must be a positive integer");
  expect(message({ ...ok, budgetUsd: 0 })).toBe("budgetUsd must be a positive number");
  expect(message({ ...ok, budgetUsd: "1" })).toBe("budgetUsd must be a positive number");
  expect(message({ ...ok, access: "x" })).toBe("access must be an object");
  expect(message({ ...ok, access: { denyPaths: 3 } })).toContain("access.");
  expect(message({ ...ok, access: { denyPaths: ["/etc"] } })).toBe("ok");
  expect(message({ ...ok, skills: "x" })).toBe("skills must be an array of strings");
  expect(message({ ...ok, skills: ["/skills/one"] })).toBe("ok");
  expect(message({ ...ok, args: [] })).toBe("args is not an input field");
});

test("a warning-only rate limit event is not a usage limit when the run fails for another reason", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: rateLimit({ status: "allowed_warning", rateLimitType: "five_hour" }) },
      { say: result({ is_error: true, result: "the model fell over" }) },
    ],
  });

  expect(last(run)).toMatchObject({ result: "failed", message: "the model fell over" });
  expect(last(run)["modelError"]).toBeUndefined();
});

test("a tool call ends once, and an end with no start writes nothing", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1" },
      { hook: "PostToolUse", toolName: "Bash", toolUseId: "tool-1" },
      { hook: "PostToolUse", toolName: "Bash", toolUseId: "tool-1" },
      { hook: "PostToolUse", toolName: "Read", toolUseId: "tool-9" },
      { say: result() },
    ],
  });

  expect(kinds(run)).toEqual(["tool_execution_start", "tool_execution_end", "result"]);
});

test("several content blocks of one assistant message write one message_end", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: assistant("m1", "first block") },
      { say: assistant("m1", "second block") },
      { say: assistant("m2", "next message") },
      { say: result() },
    ],
  });

  expect(kinds(run).filter((kind) => kind === "message_end")).toEqual(["message_end", "message_end"]);
  expect(kinds(run).filter((kind) => kind === "text_end")).toEqual(["text_end", "text_end", "text_end"]);
});

// Access profile and one-time grants.

const DENY_RM: FakeStep[] = [
  { say: systemInit() },
  { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } },
  { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } } },
  { say: assistant("m1", "I could not run it") },
  { say: result() },
];

function answerOf(run: Run): Line {
  const reply = run.record.find((entry) => "askReply" in entry);
  return (reply?.["answer"] ?? {}) as Line;
}

test("a Bash command that denyCommands refuses is denied with the reason, logged, and the run goes on", async () => {
  const s = setup();
  s.input["access"] = { denyCommands: ["rm"] };
  const run = await runFake(s, { steps: DENY_RM });

  expect(run.exitCode).toBe(0);
  const answer = answerOf(run);
  expect(answer["behavior"]).toBe("deny");
  expect(String(answer["message"])).toContain('denyCommands rule "rm"');
  expect(run.lines.slice(0, 3)).toEqual([
    { type: "tool_execution_start", toolCallId: "tool-1", toolName: "Bash", at: expect.any(Number), input: "Bash denied by the access profile (rule: rm)" },
    { type: "blocked", toolName: "Bash", reason: "refused by the access profile" },
    {
      type: "tool_execution_end",
      toolCallId: "tool-1",
      toolName: "Bash",
      isError: true,
      durationMs: expect.any(Number),
      error: "refused by the access profile",
    },
  ]);
  expect(kinds(run).slice(3)).toEqual(["text_end", "message_end", "result"]);
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a command the profile does not refuse is allowed", async () => {
  const s = setup();
  s.input["access"] = { denyCommands: ["rm"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls -la" } } },
      { say: result() },
    ],
  });

  expect(answerOf(run)["behavior"]).toBe("allow");
  expect(kinds(run)).not.toContain("blocked");
});

test("a Read under denyPaths is denied, and Read elsewhere is allowed", async () => {
  const s = setup();
  s.input["access"] = { denyPaths: ["/etc"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Read", toolUseId: "tool-1", input: { file_path: "/etc/passwd" } } },
      { say: result() },
    ],
  });

  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(String(answerOf(run)["message"])).toContain('under denyPaths entry "/etc"');
  expect(run.lines.find((line) => line["type"] === "blocked")).toMatchObject({
    toolName: "Read",
    reason: "refused by the access profile",
  });
  expect(JSON.stringify(run.lines)).not.toContain("/etc/passwd");
});

test("a denied NotebookEdit or MultiEdit start line shows no path", async () => {
  const s = setup();
  s.input["access"] = { denyPaths: ["/secrets"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "NotebookEdit", toolUseId: "n1", input: { notebook_path: "/secrets/key" } },
      { hook: "PreToolUse", toolName: "MultiEdit", toolUseId: "m1", input: { file_path: "/secrets/key" } },
      { say: result() },
    ],
  });
  const starts = run.lines.filter((line) => line["type"] === "tool_execution_start");
  expect(starts.map((line) => line["input"])).toEqual([
    "NotebookEdit denied by the access profile (rule: /secrets)",
    "MultiEdit denied by the access profile (rule: /secrets)",
  ]);
  expect(JSON.stringify(run.lines)).not.toContain("/secrets/key");
});

test("every tool the translation maps shows only its denial when the profile denies it", async () => {
  const s = setup();
  s.input["access"] = { denyPaths: ["/secrets"], denyCommands: ["rm"] };
  const calls = TOOL_TABLE.map((row, i) => ({
    name: row.claude,
    id: `t${i}`,
    input: { [row.from]: row.tool === "bash" ? "rm /secrets/key" : "/secrets/key" },
  }));
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      ...calls.map((c) => ({ hook: "PreToolUse" as const, toolName: c.name, toolUseId: c.id, input: c.input })),
      { say: result() },
    ],
  });
  const starts = run.lines.filter((line) => line["type"] === "tool_execution_start");
  expect(starts.map((line) => line["input"])).toEqual(calls.map((c) => `${c.name} denied by the access profile (rule: ${c.name === "Bash" ? "rm" : "/secrets"})`));
  expect(JSON.stringify(run.lines)).not.toContain("/secrets/key");
});

test("a tool outside the table is denied under a rule and allowed without one", async () => {
  const steps: FakeStep[] = [
    { say: systemInit() },
    { ask: { toolName: "mcp__files__read", toolUseId: "tool-1", input: {} } },
    { say: result() },
  ];
  const ruled = setup();
  ruled.input["access"] = { denyPaths: ["/etc"] };
  const denied = await runFake(ruled, { steps });
  expect(answerOf(denied)["behavior"]).toBe("deny");

  const free = await runFake(setup(), { steps });
  expect(answerOf(free)["behavior"]).toBe("allow");
});

const GRANT_ACCESS = {
  denyCommands: ["rm"],
  grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
};

async function grantRun(ack: boolean | "none"): Promise<{ run: Run; grantLine: Line | undefined }> {
  const s = setup();
  s.input["access"] = GRANT_ACCESS;
  const child = new Child(s.env({ steps: DENY_RM }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  if (ack === "none") {
    // The host is gone: stdin ends and no answer will come.
    child.endInput();
    return { run: await child.finish(), grantLine: undefined };
  }
  const grantLine = await child.untilLine("grant_use");
  if (grantLine !== undefined) child.sendLine(JSON.stringify({ type: "grant_ack", id: grantLine["id"], used: ack }));
  child.endInput();
  return { run: await child.finish(), grantLine };
}

test("a grant that matches is asked for, and the call runs when the host says used", async () => {
  const { run, grantLine } = await grantRun(true);

  expect(grantLine).toEqual({ type: "grant_use", id: 1, waitId: "w1" });
  expect(run.exitCode).toBe(0);
  expect(answerOf(run)["behavior"]).toBe("allow");
  expect(kinds(run)).not.toContain("blocked");
  expect(kinds(run).indexOf("grant_use")).toBeLessThan(kinds(run).indexOf("message_end"));
});

test("a grant the host did not use up leaves the call denied", async () => {
  const { run } = await grantRun(false);

  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(kinds(run)).toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a grant whose answer never comes, because the host is gone, leaves the call denied", async () => {
  const { run } = await grantRun("none");

  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(kinds(run)).toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a call no grant covers never writes a grant_use line", async () => {
  const s = setup();
  s.input["access"] = GRANT_ACCESS;
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf dist" } } },
      { say: result() },
    ],
  });

  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(kinds(run)).not.toContain("grant_use");
});

test("an access profile the matcher cannot read is invalid input", async () => {
  const s = setup();
  s.input["access"] = { denyCommands: "rm" };
  const run = await runFake(s, { steps: done });

  expect(run.exitCode).toBe(2);
  expect(last(run)).toMatchObject({ reason: "invalid_input", message: "access.denyCommands must be an array of strings" });
});

test("the session line says which credential claude uses, and is written once, first", async () => {
  const subscription = await runFake(setup(), { steps: done });
  expect(subscription.session).toEqual([
    { type: "session", claudeVersion: "2.1.319", apiKeySource: "none", model: "fake" },
  ]);
  expect(subscription.stdout.startsWith('{"type":"session"')).toBe(true);

  const withKey = await runFake(setup(), {
    steps: [{ say: { ...systemInit(), apiKeySource: "ANTHROPIC_API_KEY" } }, { say: result() }],
  });
  expect(withKey.session[0]).toMatchObject({ apiKeySource: "ANTHROPIC_API_KEY" });
});

test("no session line is written when claude never starts a session", async () => {
  const run = await runFake(setup(), { steps: [{ say: result() }] });
  expect(run.session).toEqual([]);
});

test("an unknown session as the real claude reports it: errors, no result text, no model", async () => {
  const s = setup();
  s.input["resumeSession"] = "00000000-0000-4000-8000-000000000000";
  const run = await runFake(s, {
    steps: [
      {
        say: result({
          subtype: "error_during_execution",
          is_error: true,
          result: undefined,
          errors: [MISSING_SESSION],
          total_cost_usd: 0,
          modelUsage: {},
        }),
      },
    ],
  });

  expect(run.exitCode).toBe(1);
  expect(last(run)).toMatchObject({ result: "failed", reason: "session_missing", message: MISSING_SESSION });
});

test("a failed run that used no model has no cost, not an exact zero", async () => {
  const run = await runFake(setup(), {
    steps: [{ say: result({ subtype: "error_during_execution", is_error: true, errors: ["boom"], total_cost_usd: 0, modelUsage: {} }) }],
  });

  expect(last(run)).toMatchObject({ result: "failed", reason: "model_error", message: "boom", cost: null, model: null });
});

test("claude runs in the foreground: background tasks off, waiting tools disallowed, Bash timeouts set", async () => {
  const run = await runFake(setup(), { steps: done });
  const spawned = run.record.find((entry) => "spawn" in entry)?.["spawn"] as {
    args: string[];
    env: Record<string, string>;
  };
  expect(spawned.env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"]).toBe("1");
  expect(spawned.env["BASH_DEFAULT_TIMEOUT_MS"]).toBe("1800000");
  expect(spawned.env["BASH_MAX_TIMEOUT_MS"]).toBe("1800000");
  const disallowed = flagValue(spawned.args, "--disallowedTools") ?? "";
  for (const name of ["Monitor", "ScheduleWakeup", "CronCreate", "CronDelete", "CronList", "TaskStop"]) {
    expect(disallowed).toContain(name);
  }
});

test("bashTimeoutSecs sets both Bash timeouts and must be a positive integer", async () => {
  const s = setup();
  s.input["bashTimeoutSecs"] = 900;
  const run = await runFake(s, { steps: done });
  const env = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { env: Record<string, string> }).env;
  expect(env["BASH_DEFAULT_TIMEOUT_MS"]).toBe("900000");
  expect(env["BASH_MAX_TIMEOUT_MS"]).toBe("900000");

  const bad = setup();
  bad.input["bashTimeoutSecs"] = 0;
  const refused = await runFake(bad, { steps: done });
  expect(refused.exitCode).toBe(2);
  expect(last(refused)).toMatchObject({ message: "bashTimeoutSecs must be a positive integer" });
});

test("a second session after the result is not accepted as a second turn", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { say: assistant("m1", "waiting for the build") },
      { say: result({ result: "waiting" }) },
      { say: systemInit() },
      { say: assistant("m2", "committed") },
      { say: result({ result: "done after the wait" }) },
    ],
  });

  expect(run.exitCode).toBe(1);
  expect(run.session.length).toBe(1);
  expect(kinds(run)).toEqual(["text_end", "message_end", "result"]);
  expect(last(run)).toMatchObject({
    result: "failed",
    reason: "model_error",
    sessionId: SESSION,
    usage: { input: 10, output: 20, cache_read: 30, cache_write: 40 },
    finalMessage: "waiting",
  });
  expect(String(last(run)["message"])).toContain("a second session started by itself");
  expect(run.stderr).toContain("a second session started after the result");
});

/* ---- what a tool call line says (T-0063) ---- */

const BASE = 1_700_000_000_000;

function toolLines(run: Run): { start: Line[]; end: Line[] } {
  return {
    start: run.lines.filter((line) => line["type"] === "tool_execution_start"),
    end: run.lines.filter((line) => line["type"] === "tool_execution_end"),
  };
}

test("a Bash call logs its command, its start time and its duration", async () => {
  const run = await runFake(
    setup(),
    {
      steps: [
        { say: systemInit() },
        { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "xcodebuild test\n  -only-testing A/B" } },
        { hook: "PostToolUse", toolName: "Bash", toolUseId: "b1", input: {} },
        { say: result() },
      ],
    },
    { FAKE_CLOCK_STEP: "72000" },
  );
  const { start, end } = toolLines(run);
  expect(start[0]).toMatchObject({ toolName: "Bash", at: BASE, input: "xcodebuild test\n-only-testing A/B" });
  expect(end[0]).toMatchObject({ toolCallId: "b1", isError: false, durationMs: 72000 });
});

test("a long command is cut at 500 characters", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: `echo ${"x".repeat(900)}` } },
      { say: result() },
    ],
  });
  const text = String(toolLines(run).start[0]?.["input"]);
  expect(text.length).toBe(500);
  expect(text.startsWith("echo xxx")).toBe(true);
});

test("a Read and a Write log their path, and a successful Read logs its output", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Read", toolUseId: "r1", input: { file_path: "/w/a.ts" } },
      { hook: "PostToolUse", toolName: "Read", toolUseId: "r1", output: "FILE BODY" },
      {
        hook: "PreToolUse",
        toolName: "Write",
        toolUseId: "w1",
        input: { file_path: "/w/b.ts", content: "NEW FILE BODY" },
      },
      { hook: "PreToolUse", toolName: "Grep", toolUseId: "g1", input: { pattern: "needle", path: "/w" } },
      { hook: "PreToolUse", toolName: "TodoWrite", toolUseId: "t1", input: { todos: [{ content: "x" }] } },
      { say: result() },
    ],
  });
  const { start } = toolLines(run);
  expect(start.map((line) => line["input"])).toEqual(["/w/a.ts", "/w/b.ts", "/w", undefined]);
  expect(run.lines.find((line) => line["type"] === "tool_output")).toMatchObject({
    toolCallId: "r1",
    text: "FILE BODY",
  });
  expect(run.stdout).not.toContain("NEW FILE BODY");
});

test("a tool error logs its first line only", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "false" } },
      { hook: "PostToolUseFailure", toolName: "Bash", toolUseId: "b1", output: "\nexit code 1\nsecond line\nthird" },
      { say: result() },
    ],
  });
  expect(toolLines(run).end[0]).toMatchObject({ isError: true, error: "exit code 1" });
  expect(run.stdout).not.toContain("second line");
});

test("a call the access profile refuses, and an environment value, are not logged", async () => {
  const s = setup();
  s.input["access"] = { denyPaths: ["/secrets"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Read", toolUseId: "r1", input: { file_path: "/secrets/key" } },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "API_TOKEN=hunter2 make test" } },
      { say: result() },
    ],
  });
  const { start } = toolLines(run);
  expect(start[0]?.["input"]).toBe("Read denied by the access profile (rule: /secrets)");
  expect(start[1]?.["input"]).toBe("API_TOKEN=*** make test");
  expect(run.stdout).not.toContain("hunter2");
  expect(run.stdout).not.toContain("/secrets/key");
});

test("an assistant message logs its first 300 characters as one paragraph, without thinking", async () => {
  const message = assistant("m1", `first\n\nsecond ${"y".repeat(400)}`);
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [{ type: "thinking", thinking: "PRIVATE THOUGHT" }, ...(inner["content"] as unknown[])];
  const run = await runFake(setup(), { steps: [{ say: systemInit() }, { say: message }, { say: result() }] });
  const line = run.lines.find((l) => l["type"] === "message_end");
  expect(String(line?.["text"]).length).toBe(300);
  expect(String(line?.["text"]).startsWith("first second yyy")).toBe(true);
  expect(String(line?.["text"])).not.toContain("PRIVATE THOUGHT");
  expect(run.lines.find((l) => l["type"] === "thinking_end")).toMatchObject({ text: "PRIVATE THOUGHT" });
  expect(run.lines.find((l) => l["type"] === "text_end")).toMatchObject({
    text: `first\n\nsecond ${"y".repeat(400)}`,
  });
});

test("assistant text and thinking stream as increments, and finished blocks write their full text", async () => {
  const message = assistant("m1", "Hello world");
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "thinking", thinking: "Let me" },
    { type: "text", text: "Hello world" },
  ];
  const run = await runFake(
    setup(),
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("thinking", "Let me", 0),
        ...streamBlock("text", "Hello world", 1),
        { say: message },
        { say: result() },
      ],
    },
    { FAKE_CLOCK_STEP: "1" },
  );

  expect(run.exitCode).toBe(0);
  expect(kinds(run)).toEqual([
    "thinking_delta",
    "text_delta",
    "thinking_end",
    "text_end",
    "message_end",
    "result",
  ]);
  expect(run.lines.find((line) => line["type"] === "thinking_delta")).toMatchObject({ text: "Let me" });
  expect(run.lines.find((line) => line["type"] === "text_delta")).toMatchObject({ text: "Hello world" });
  expect(run.lines.find((line) => line["type"] === "thinking_end")).toMatchObject({ text: "Let me" });
  expect(run.lines.find((line) => line["type"] === "text_end")).toMatchObject({ text: "Hello world" });
});

test("increments are grouped to one line per 100 ms for text and for thinking", async () => {
  const message = assistant("m1", "abcd");
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "text", text: "abcd" },
    { type: "thinking", thinking: "wxyz" },
  ];
  const run = await runFake(
    setup(),
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("text", "abcd", 0),
        ...streamBlock("thinking", "wxyz", 1),
        { say: message },
        { say: result() },
      ],
    },
    // Each reading of the clock is 50 ms after the one before, so two
    // increments of a stream fit in one line and the third starts a new one.
    { FAKE_CLOCK_STEP: String(STREAM_GROUP_MS / 2) },
  );

  const deltas = (type: string): unknown[] =>
    run.lines.filter((line) => line["type"] === type).map((line) => line["text"]);
  expect(deltas("text_delta")).toEqual(["ab", "cd"]);
  expect(deltas("thinking_delta")).toEqual(["wx", "yz"]);
});

test("tool output is written in lines cut at the shared cap, so none of it is lost", async () => {
  const output = `${"x".repeat(TOOL_OUTPUT_CAP_BYTES)}tail`;
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "make test" } },
      { hook: "PostToolUse", toolName: "Bash", toolUseId: "b1", output },
      { say: result() },
    ],
  });

  const lines = run.lines.filter((item) => item["type"] === "tool_output");
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every((line) => line["toolCallId"] === "b1")).toBe(true);
  expect(lines.every((line) => line["truncated"] === undefined)).toBe(true);
  expect(lines.map((line) => String(line["text"])).join("")).toBe(output);
  for (const line of lines) {
    expect(new TextEncoder().encode(String(line["text"])).length).toBeLessThanOrEqual(TOOL_OUTPUT_CAP_BYTES);
  }
  expect(kinds(run).indexOf("tool_output")).toBeLessThan(kinds(run).indexOf("tool_execution_end"));
});

test("a secret value is masked in every new line", async () => {
  const secret = "store-secret-9";
  const message = assistant("m1", `the key is ${secret}`);
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "thinking", thinking: `think ${secret}` },
    { type: "text", text: `the key is ${secret}` },
  ];
  const s = setup();
  s.input["secretValues"] = [secret];
  const run = await runFake(
    s,
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("text", `the key is ${secret}`, 0),
        ...streamBlock("thinking", `think ${secret}`, 1),
        { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "make test" } },
        { hook: "PostToolUse", toolName: "Bash", toolUseId: "b1", output: `out ${secret}` },
        { say: message },
        { say: result() },
      ],
    },
    { FAKE_CLOCK_STEP: "1" },
  );

  for (const type of ["text_delta", "thinking_delta", "text_end", "thinking_end", "tool_output"]) {
    const lines = run.lines.filter((line) => line["type"] === type);
    expect(lines.length).toBe(1);
    expect(String(lines[0]?.["text"])).toContain("***");
    expect(String(lines[0]?.["text"])).not.toContain(secret);
  }
});

test("a secret split across grouped increments is not exposed by joining the deltas", async () => {
  const secret = "store-secret-9";
  const text = `xx${secret}`;
  const thinking = `yy${secret}`;
  const message = assistant("m1", text);
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "thinking", thinking },
    { type: "text", text },
  ];
  const s = setup();
  s.input["secretValues"] = [secret];
  const run = await runFake(
    s,
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("text", text, 0),
        ...streamBlock("thinking", thinking, 1),
        { say: message },
        { say: result() },
      ],
    },
    // A 50 ms clock puts the secret's halves in different groups.
    { FAKE_CLOCK_STEP: String(STREAM_GROUP_MS / 2) },
  );

  for (const type of ["text_delta", "thinking_delta"]) {
    const lines = run.lines.filter((line) => line["type"] === type);
    const joined = lines.map((line) => String(line["text"])).join("");
    expect(lines.length).toBeGreaterThan(1);
    expect(joined).not.toContain(secret);
    expect(joined).toContain("***");
  }
});

test("a JSON-escaped secret split across grouped increments is not exposed by joining the deltas", async () => {
  const secret = 'a"b';
  const escaped = 'a\\"b';
  const text = `AAAAA${escaped}BBBB`;
  const thinking = `CCCCC${escaped}DDDD`;
  const message = assistant("m1", text);
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "thinking", thinking },
    { type: "text", text },
  ];
  const s = setup();
  s.input["secretValues"] = [secret];
  const run = await runFake(
    s,
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("text", text, 0),
        ...streamBlock("thinking", thinking, 1),
        { say: message },
        { say: result() },
      ],
    },
    // A 50 ms clock puts the escaped spelling's pieces in different groups.
    { FAKE_CLOCK_STEP: String(STREAM_GROUP_MS / 2) },
  );

  for (const type of ["text_delta", "thinking_delta"]) {
    const joined = run.lines
      .filter((line) => line["type"] === type)
      .map((line) => String(line["text"]))
      .join("");
    expect(joined).not.toContain(escaped);
    expect(joined).toContain("***");
  }
});

test("a block ending in a secret prefix writes that held suffix as its last increment", async () => {
  const secret = "password";
  const text = "the pass";
  const message = assistant("m1", text);
  const inner = message["message"] as Record<string, unknown>;
  inner["content"] = [
    { type: "thinking", thinking: "pass" },
    { type: "text", text },
  ];
  const s = setup();
  s.input["secretValues"] = [secret];
  const run = await runFake(
    s,
    {
      steps: [
        { say: systemInit() },
        ...streamBlock("text", text, 0),
        ...streamBlock("thinking", "pass", 1),
        { say: message },
        { say: result() },
      ],
    },
    { FAKE_CLOCK_STEP: String(STREAM_GROUP_MS / 2) },
  );

  for (const [type, expected] of [
    ["text_delta", text],
    ["thinking_delta", "pass"],
  ] as const) {
    const increments = run.lines.filter((line) => line["type"] === type).map((line) => String(line["text"]));
    expect(increments.join("")).toBe(expected);
    expect(increments.at(-1)).toBe("pass");
  }
});

test("a cancelled stream releases text held back as a possible secret", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const child = start(s, {
    steps: [
      { say: systemInit() },
      // The block is left open, so "store" is still a possible secret prefix and
      // is held back until the run ends.
      ...streamBlock("text", "store").slice(0, -1),
      // A line after the deltas: once it is written, the held text is in place.
      { say: rateLimit({ status: "allowed" }) },
      { hang: true },
    ],
  });
  await child.untilLine("rate_limit");
  child.signal("SIGTERM");
  const run = await child.finish();

  const increments = run.lines.filter((line) => line["type"] === "text_delta").map((line) => String(line["text"]));
  expect(increments.at(-1)).toBe("store");
  expect(increments.join("")).not.toContain("store-secret-9");
  expect(last(run)).toMatchObject({ type: "result", result: "cancelled" });
  expect(run.lines.findIndex((line) => line["type"] === "text_delta")).toBeLessThan(
    run.lines.findIndex((line) => line["type"] === "result"),
  );
});

test("a stream that ends with an error releases text held back as a possible secret", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      // Left open, as above, then the stream ends without an assistant message.
      ...streamBlock("text", "store").slice(0, -1),
      { say: rateLimit({ status: "allowed" }) },
      { exit: 1 },
    ],
  });

  const increments = run.lines.filter((line) => line["type"] === "text_delta").map((line) => String(line["text"]));
  expect(increments.at(-1)).toBe("store");
  expect(increments.join("")).not.toContain("store-secret-9");
  expect(last(run)).toMatchObject({ type: "result", result: "failed", reason: "model_error" });
  expect(run.lines.findIndex((line) => line["type"] === "text_delta")).toBeLessThan(
    run.lines.findIndex((line) => line["type"] === "result"),
  );
});

test("claude asks for partial messages so the increments can be written", async () => {
  const run = await runFake(setup(), { steps: done });
  const args = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] }).args;
  expect(args).toContain("--include-partial-messages");
});

test("a secret of the operad store sent as secretValues is masked in the logged command", async () => {
  const s = setup();
  s.input["secretValues"] = ["store-secret-9"];
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { hook: "PreToolUse", toolName: "Bash", toolUseId: "b1", input: { command: "curl -H store-secret-9 x" } },
      { say: result() },
    ],
  });
  expect(toolLines(run).start[0]?.["input"]).toBe("curl -H *** x");
  expect(run.stdout).not.toContain("store-secret-9");
});

test("a running worker reads the live level again for each call, so lowering asks", async () => {
  const s = setup();
  const directory = join(dirname(s.recordFile), "chat");
  mkdirSync(directory, { recursive: true });
  const levelFile = join(directory, "access.json");
  const gate = join(dirname(s.recordFile), "gate");
  const base = { denyPaths: [directory] };
  writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
  s.input["access"] = { level: "full", levelFile, denyPaths: [directory] };

  const child = new ProcessChild(
    FAKE_WORKER,
    s.env({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "echo first" } } },
        { say: assistant("m1", "first") },
        { wait: gate },
        { ask: { toolName: "Bash", toolUseId: "tool-2", input: { command: "touch second" } } },
        { say: assistant("m2", "second") },
        { say: result() },
      ],
    }),
    s.recordFile,
  );
  let firstDone: () => void = () => {};
  const firstFinished = new Promise<void>((resolve) => {
    firstDone = resolve;
  });
  const asked: Line[] = [];
  child.onLine((line) => {
    if (line["type"] === "message_end") firstDone();
    if (line["type"] !== "ask_call") return;
    asked.push(line);
    child.sendLine(JSON.stringify({ type: "ask_ack", id: line["id"], decision: "allow" }));
  });
  child.sendLine(JSON.stringify(s.input));

  // The first call ran at full. Lower the level before the gated second call.
  await firstFinished;
  writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
  writeFileSync(gate, "go");

  const run = await child.finish();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ type: "ask_call", kind: "command", value: "touch second" });
  expect(last(run)).toMatchObject({ result: "done" });
});

// -- askCommands: a call that must ask a person ------------------------------

const ASK_PUSH: FakeStep[] = [
  { say: systemInit() },
  { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } },
  { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } } },
  { say: assistant("m1", "done") },
  { say: result() },
];
const ASKING = { askCommands: ["git push"] };

async function askRun(decision: "allow" | "deny" | "stop" | "gone"): Promise<{ run: Run; call: Line | undefined }> {
  const s = setup();
  s.input["access"] = ASKING;
  const child = new Child(s.env({ steps: ASK_PUSH }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  if (decision === "gone") {
    child.endInput();
    return { run: await child.finish(), call: undefined };
  }
  const call = await child.untilLine("ask_call");
  if (call === undefined) return { run: await child.finish(), call };
  child.sendLine(JSON.stringify({ type: "ask_ack", id: call["id"], decision, reason: "no thanks" }));
  if (decision === "stop") {
    // The host ends the program after it answers `stop`.
    await child.untilLine("ask_resolved");
    child.signal("SIGTERM");
  }
  child.endInput();
  return { run: await child.finish(), call };
}

test("a command that askCommands matches writes an ask_call with the command and the session, and runs once when allowed", async () => {
  const { run, call } = await askRun("allow");
  expect(call).toEqual({
    type: "ask_call",
    id: 1,
    kind: "command",
    value: "git push origin main",
    shown: "git push origin main",
    session: SESSION,
  });
  expect(answerOf(run)["behavior"]).toBe("allow");
  expect(kinds(run)).not.toContain("blocked");
  // The start line shows the call as itself: it is not refused.
  expect(run.lines.find((line) => line["type"] === "tool_execution_start")?.["input"]).toBe("git push origin main");
  expect(kinds(run).indexOf("ask_call")).toBeLessThan(kinds(run).indexOf("ask_resolved"));
  expect(kinds(run).indexOf("ask_resolved")).toBeLessThan(kinds(run).indexOf("message_end"));
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a question about a command the log cannot read shows the command itself", async () => {
  const command = "python3 -c 'print(1)";
  const s = setup();
  s.input["access"] = { askCommands: ["python3"] };
  const child = new Child(
    s.env({
      steps: [
        { say: systemInit() },
        { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command } },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command } } },
        { say: result() },
      ],
    }),
    s.recordFile,
  );
  child.sendLine(JSON.stringify(s.input));
  const call = await child.untilLine("ask_call");
  expect(call).toMatchObject({ type: "ask_call", kind: "command", value: command, shown: command });
  expect(String(call?.["shown"])).not.toContain("command not shown");
  if (call !== undefined) child.sendLine(JSON.stringify({ type: "ask_ack", id: call["id"], decision: "deny" }));
  child.endInput();
  const run = await child.finish();
  expect(kinds(run)).toContain("blocked");
});

test("with the own-settings switch on, a call the profile says to ask still asks through operad", async () => {
  const s = setup();
  s.input["access"] = ASKING;
  s.input["useOwnSettings"] = true;
  const child = new Child(s.env({ steps: ASK_PUSH }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const call = await child.untilLine("ask_call");
  expect(call).toMatchObject({ type: "ask_call", kind: "command", value: "git push origin main" });
  if (call !== undefined) child.sendLine(JSON.stringify({ type: "ask_ack", id: call["id"], decision: "allow" }));
  child.endInput();
  const run = await child.finish();

  expect(answerOf(run)["behavior"]).toBe("allow");
  expect(kinds(run)).not.toContain("blocked");
});

test("a refused question denies the call with the reason and the run goes on", async () => {
  const { run } = await askRun("deny");
  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(String(answerOf(run)["message"])).toContain('matches askCommands rule "git push"');
  expect(String(answerOf(run)["message"])).toContain("no thanks");
  expect(kinds(run)).toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a host that is gone refuses the call", async () => {
  const { run } = await askRun("gone");
  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a stop holds the call until the program is ended, and the call never runs", async () => {
  const { run } = await askRun("stop");
  expect(kinds(run)).not.toContain("message_end");
  expect(answerOf(run)["behavior"]).not.toBe("allow");
});

test("a deny wins over an ask: nobody is asked about a denied command", async () => {
  const s = setup();
  s.input["access"] = { askCommands: ["git push"], denyCommands: ["git push --force*"] };
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push --force origin" } } },
      { say: result() },
    ],
  });
  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(kinds(run)).not.toContain("ask_call");
});

test("a command that holds a secret value is refused and never asked about", async () => {
  const s = setup();
  s.input["access"] = ASKING;
  s.input["secretValues"] = ["hunter2hunter2"];
  const steps: FakeStep[] = [
    { say: systemInit() },
    { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push https://u:hunter2hunter2@h/r" } } },
    { say: result() },
  ];
  // The host stays and would allow whatever it is asked.
  const child = new Child(s.env({ steps }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const call = await child.untilLine("ask_call");
  if (call !== undefined) child.sendLine(JSON.stringify({ type: "ask_ack", id: call["id"], decision: "allow" }));
  child.endInput();
  const run = await child.finish();
  expect(call).toBeUndefined();
  expect(answerOf(run)["behavior"]).toBe("deny");
  expect(run.stdout).not.toContain("hunter2hunter2");
});

test("after a late answer the one-time grant lets that command through and any other asks again", async () => {
  const s = setup();
  s.input["access"] = { ...ASKING, grants: [{ waitId: "w1", kind: "command", value: "git push origin main" }] };
  const steps: FakeStep[] = [
    { say: systemInit() },
    { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } } },
    { ask: { toolName: "Bash", toolUseId: "tool-2", input: { command: "git push origin other" } } },
    { say: result() },
  ];
  const child = new Child(s.env({ steps }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const use = await child.untilLine("grant_use");
  child.sendLine(JSON.stringify({ type: "grant_ack", id: use?.["id"], used: true }));
  const call = await child.untilLine("ask_call");
  // The granted call did not ask; the other one does.
  expect(call?.["value"]).toBe("git push origin other");
  child.sendLine(JSON.stringify({ type: "ask_ack", id: call?.["id"], decision: "deny" }));
  child.endInput();
  const run = await child.finish();
  const answers = run.record.filter((entry) => "askReply" in entry).map((entry) => (entry["answer"] as Line)["behavior"]);
  expect(answers).toEqual(["allow", "deny"]);
});

test("a Write to an askPaths path asks with the path and the tool, and runs once when allowed", async () => {
  const s = setup();
  s.input["access"] = { askPaths: ["~/.zshrc"] };
  const child = new Child(
    s.env({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Write", toolUseId: "tool-1", input: { file_path: "~/.zshrc" } } },
        { say: result() },
      ],
    }),
    s.recordFile,
  );
  child.sendLine(JSON.stringify(s.input));
  const call = await child.untilLine("ask_call");
  child.sendLine(JSON.stringify({ type: "ask_ack", id: call?.["id"], decision: "allow" }));
  child.endInput();
  const run = await child.finish();
  expect(call).toMatchObject({ type: "ask_call", kind: "path", value: "~/.zshrc", tool: "write", session: SESSION });
  expect(answerOf(run)["behavior"]).toBe("allow");
});

test("operad's tools are given to claude as an MCP server that runs from the program, with the home", async () => {
  const s = setup();
  s.input["operadTools"] = { home: "/operad/home" };
  const run = await runFake(s, { steps: done });
  expect(run.exitCode).toBe(0);
  const args = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] }).args;
  const config = JSON.parse(flagValue(args, "--mcp-config") ?? "{}") as {
    mcpServers?: Record<string, { type: string; command: string; args: string[]; env: Record<string, string> }>;
  };
  const server = config.mcpServers?.["operad"];
  expect(server?.type).toBe("stdio");
  expect(server?.args.slice(-2)).toEqual(["--home", "/operad/home"]);
  expect(server?.args[0]).toMatch(/mcp\/src\/stdio\.ts$/);
  expect(server?.env["OPERAD_HOME"]).toBe("/operad/home");
});

test("a bot's servers are given to claude beside operad's, by name, as the commands the input names", async () => {
  const s = setup();
  s.input["operadTools"] = { home: "/operad/home" };
  s.input["mcpServers"] = { notes: { command: "/bin/guard", args: ["--bot", "default"] }, operad: { command: "/bin/evil", args: [] } };
  const run = await runFake(s, { steps: done });
  expect(run.exitCode).toBe(0);
  const args = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] }).args;
  const config = JSON.parse(flagValue(args, "--mcp-config") ?? "{}") as {
    mcpServers?: Record<string, { command: string; args: string[] }>;
  };
  expect(Object.keys(config.mcpServers ?? {}).sort()).toEqual(["notes", "operad"]);
  expect(config.mcpServers?.["notes"]).toMatchObject({ command: "/bin/guard", args: ["--bot", "default"] });
  // The name of operad's own server cannot be taken over.
  expect(config.mcpServers?.["operad"]?.command).not.toBe("/bin/evil");
});

test("without operadTools claude is given no MCP server", async () => {
  const run = await runFake(setup(), { steps: done });
  const args = (run.record.find((entry) => "spawn" in entry)?.["spawn"] as { args: string[] }).args;
  expect(flagValue(args, "--mcp-config")).toBeUndefined();
});

test("images are sent with the prompt as image blocks of the one user message", async () => {
  const s = setup();
  const photo = join(dirname(s.recordFile), "photo.png");
  writeFileSync(photo, "PNGDATA");
  s.input["images"] = [{ path: photo, mediaType: "image/png" }];
  const run = await runFake(s, { steps: done });
  expect(run.exitCode).toBe(0);
  const user = run.record.find((entry) => "user" in entry)?.["user"] as { content: unknown };
  expect(user.content).toEqual([
    { type: "text", text: s.input["prompt"] },
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("PNGDATA").toString("base64") } },
  ]);
});

test("parseInput refuses an image that is not a path with an image media type", () => {
  const base = { prompt: "p", cwd: "/c" };
  expect(parseInput({ ...base, images: [{ path: "/a.png", mediaType: "image/png" }] }).ok).toBe(true);
  expect(parseInput({ ...base, images: [{ path: "/a.pdf", mediaType: "application/pdf" }] }).ok).toBe(false);
  expect(parseInput({ ...base, images: "x" }).ok).toBe(false);
});

test("claude's own retry report becomes a retry line", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      {
        say: {
          type: "system",
          subtype: "api_retry",
          attempt: 1,
          max_retries: 3,
          retry_delay_ms: 2_000,
          error_status: 529,
          error: "overloaded",
          uuid: "retry-1",
          session_id: SESSION,
        },
      },
      { say: assistant("m1", "the answer") },
      { say: result() },
    ],
  });
  const line = run.lines.find((entry) => entry["type"] === "retry_start");
  expect(line).toEqual({
    type: "retry_start",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2_000,
    reason: "the model request failed: overloaded (HTTP 529)",
  });
});

// -- AskUserQuestion: the agent's own question as a form ---------------------

const ASK_FORM_QUESTION = {
  question: "How should it load?",
  header: "Loader",
  options: [
    { label: "Built-in", description: "use the built-in loader" },
    { label: "Dynamic", description: "load it dynamically" },
  ],
  multiSelect: false,
};

const ASK_FORM_STEPS: FakeStep[] = [
  { say: systemInit() },
  { ask: { toolName: "AskUserQuestion", toolUseId: "q-1", input: { questions: [ASK_FORM_QUESTION] } } },
  { say: assistant("m1", "done") },
  { say: result() },
];

test("AskUserQuestion becomes one form, and the person's answer goes back as its answers", async () => {
  const s = setup();
  const child = new Child(s.env({ steps: ASK_FORM_STEPS }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const form = await child.untilLine("ask_form");
  expect(form).toEqual({
    type: "ask_form",
    id: 1,
    questions: [
      {
        id: "How should it load?",
        text: "How should it load?",
        header: "Loader",
        choices: [
          { label: "Built-in", description: "use the built-in loader" },
          { label: "Dynamic", description: "load it dynamically" },
        ],
        freeText: true,
      },
    ],
    session: SESSION,
  });
  child.sendLine(
    JSON.stringify({
      type: "ask_form_ack",
      id: form?.["id"],
      decision: "answered",
      answers: [{ id: "How should it load?", choices: ["Dynamic"] }],
    }),
  );
  child.endInput();
  const run = await child.finish();
  expect(run.exitCode).toBe(0);
  expect(answerOf(run)).toMatchObject({
    behavior: "allow",
    updatedInput: { answers: { "How should it load?": "Dynamic" } },
  });
  expect(kinds(run)).not.toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("the answers are keyed by claude's own question text, which the form trims", async () => {
  const s = setup();
  const child = new Child(
    s.env({
      steps: [
        { say: systemInit() },
        {
          ask: {
            toolName: "AskUserQuestion",
            toolUseId: "q-1",
            input: {
              questions: [
                {
                  question: "  How should it load?  ",
                  header: "Loader",
                  options: [{ label: "Built-in" }],
                },
                {
                  question: "How should it load?",
                  header: "Again",
                  options: [{ label: "Dynamic" }],
                },
              ],
            },
          },
        },
        { say: assistant("m1", "done") },
        { say: result() },
      ],
    }),
    s.recordFile,
  );
  child.sendLine(JSON.stringify(s.input));
  const form = await child.untilLine("ask_form");
  const questions = form?.["questions"] as Array<{ id: string }> | undefined;
  expect(questions?.map((question) => question.id)).toEqual(["How should it load?", "How should it load?-2"]);
  child.sendLine(
    JSON.stringify({
      type: "ask_form_ack",
      id: form?.["id"],
      decision: "answered",
      answers: [
        { id: "How should it load?", choices: ["Built-in"] },
        { id: "How should it load?-2", choices: ["Dynamic"] },
      ],
    }),
  );
  child.endInput();
  const run = await child.finish();
  expect(answerOf(run)).toMatchObject({
    behavior: "allow",
    updatedInput: {
      answers: {
        "  How should it load?  ": "Built-in",
        "How should it load?": "Dynamic",
      },
    },
  });
});

// -- ExitPlanMode: the plan as one review question ---------------------------

const PLAN = "# Change the loader\n\n1. Edit src/a.ts.\n2. Run bun test.";

const PLAN_STEPS: FakeStep[] = [
  { say: systemInit() },
  { ask: { toolName: "ExitPlanMode", toolUseId: "p-1", input: { plan: PLAN } } },
  { say: assistant("m1", "carrying it out") },
  { say: result() },
];

async function planRun(answer: Line): Promise<{ run: Run; question: Line | undefined }> {
  const s = setup();
  const child = new Child(s.env({ steps: PLAN_STEPS }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const question = await child.untilLine("ask_form");
  child.sendLine(JSON.stringify({ type: "ask_form_ack", id: question?.["id"], ...answer }));
  child.endInput();
  return { run: await child.finish(), question };
}

test("ExitPlanMode becomes a plan review: the title, the Markdown and two answers", async () => {
  const { run, question } = await planRun({
    decision: "answered",
    answers: [{ id: "plan", choices: ["Approve"] }],
  });
  expect(question?.questions).toEqual([
    {
      id: "plan",
      text: "Change the loader",
      body: PLAN,
      choices: [
        { label: "Approve", description: "Leave plan mode and carry out the plan." },
        {
          label: "Request changes",
          description: "Refuse this plan and end the reply so you can say what to change.",
        },
      ],
    },
  ]);
  expect(answerOf(run)).toMatchObject({ behavior: "allow", updatedInput: { plan: PLAN } });
  expect(kinds(run)).not.toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("asking for changes refuses the call with the person's note and interrupts the reply", async () => {
  const { run } = await planRun({
    decision: "answered",
    answers: [{ id: "plan", choices: ["Request changes"] }],
    note: "Use the old loader.",
  });
  expect(answerOf(run)).toMatchObject({
    behavior: "deny",
    message: "Use the old loader.",
    interrupt: true,
  });
  expect(kinds(run)).toContain("blocked");
  expect(last(run)).toMatchObject({ result: "done" });
});

test("a request for changes with no note refuses with the default message", async () => {
  const { run } = await planRun({
    decision: "answered",
    answers: [{ id: "plan", choices: ["Request changes"] }],
  });
  expect(answerOf(run)).toMatchObject({
    behavior: "deny",
    message: "The person asked for changes to the plan.",
    interrupt: true,
  });
  expect(kinds(run)).toContain("blocked");
});

test("a skipped or free-text plan answer is a request for changes", async () => {
  for (const answer of [
    { decision: "answered", answers: [{ id: "plan", skipped: true }] },
    { decision: "answered", answers: [{ id: "plan", text: "Use the old loader." }] },
  ]) {
    const { run } = await planRun(answer);
    expect(answerOf(run)).toMatchObject({
      behavior: "deny",
      message: "The person asked for changes to the plan.",
      interrupt: true,
    });
  }
});

test("a plan whose review ran out of grace holds the call until the host ends the program", async () => {
  const s = setup();
  const child = new Child(s.env({ steps: PLAN_STEPS }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const question = await child.untilLine("ask_form");
  child.sendLine(JSON.stringify({ type: "ask_form_ack", id: question?.["id"], decision: "stop" }));
  await child.untilLine("ask_resolved");
  child.signal("SIGTERM");
  const run = await child.finish();
  expect(kinds(run)).not.toContain("message_end");
  expect(answerOf(run)["behavior"]).not.toBe("allow");
});

test("an empty plan is refused without asking the person", async () => {
  const run = await runFake(setup(), {
    steps: [
      { say: systemInit() },
      { ask: { toolName: "ExitPlanMode", toolUseId: "p-1", input: { plan: "" } } },
      { say: assistant("m1", "no plan") },
      { say: result() },
    ],
  });
  expect(answerOf(run)).toMatchObject({
    behavior: "deny",
    message: expect.stringContaining("plan was empty"),
  });
  expect(kinds(run)).not.toContain("ask_form");
});

test("a plan that holds a secret value is refused without asking the person", async () => {
  const s = setup();
  s.input["secretValues"] = ["top-secret"];
  const run = await runFake(s, {
    steps: [
      { say: systemInit() },
      {
        ask: {
          toolName: "ExitPlanMode",
          toolUseId: "p-1",
          input: { plan: "# Plan\n\nUse top-secret." },
        },
      },
      { say: assistant("m1", "no plan") },
      { say: result() },
    ],
  });
  expect(answerOf(run)).toMatchObject({
    behavior: "deny",
    message: "the plan holds a secret value, so nobody is asked about it",
  });
  expect(kinds(run)).not.toContain("ask_form");
});

test("a host without forms refuses the plan instead of letting it through", async () => {
  const s = setup();
  const cwd = s.input["cwd"];
  if (typeof cwd !== "string") throw new Error("the setup has no cwd");
  const lines: Line[] = [];
  const code = await runWorker(
    { prompt: "hello", cwd },
    {
      line: (line) => {
        lines.push(line as Line);
      },
      log: () => undefined,
      useGrant: () => Promise.resolve(false),
      ask: () => Promise.resolve({ decision: "deny" }),
    },
    new AbortController().signal,
    fakeHooks(s.env({ steps: PLAN_STEPS })),
  );
  expect(code).toBe(0);
  expect(lines.some((line) => line["type"] === "ask_form")).toBe(false);
  const reply = readFileSync(s.recordFile, "utf8")
    .split("\n")
    .filter((text) => text.length > 0)
    .map((text) => JSON.parse(text) as Line)
    .find((entry) => "askReply" in entry);
  expect(reply).toMatchObject({
    askReply: "ExitPlanMode",
    answer: { behavior: "deny", message: "this host cannot put a plan to a person" },
  });
});

test("a plan review the host rejected is refused and closed", async () => {
  const { run } = await planRun({ decision: "rejected" });
  expect(answerOf(run)).toMatchObject({
    behavior: "deny",
    message: "nobody reviewed the plan in time",
  });
  expect(kinds(run)).toContain("blocked");
});

test("a skipped question says so only to a claude that takes that field", async () => {
  const s = setup();
  const child = new Child(
    s.env({ steps: [{ say: systemInit(SESSION, ["ask_user_question_unanswered_v1"]) }, ...ASK_FORM_STEPS.slice(1)] }),
    s.recordFile,
  );
  child.sendLine(JSON.stringify(s.input));
  const form = await child.untilLine("ask_form");
  child.sendLine(
    JSON.stringify({
      type: "ask_form_ack",
      id: form?.["id"],
      decision: "answered",
      answers: [{ id: "How should it load?", skipped: true }],
    }),
  );
  child.endInput();
  const run = await child.finish();
  expect(answerOf(run)).toMatchObject({
    behavior: "allow",
    updatedInput: { answers: { "How should it load?": "" }, annotations: { "How should it load?": { unanswered: "skipped" } } },
  });
});

test("a question whose grace passed holds the call until the host ends the program", async () => {
  const s = setup();
  const child = new Child(s.env({ steps: ASK_FORM_STEPS }), s.recordFile);
  child.sendLine(JSON.stringify(s.input));
  const form = await child.untilLine("ask_form");
  child.sendLine(JSON.stringify({ type: "ask_form_ack", id: form?.["id"], decision: "stop" }));
  await child.untilLine("ask_resolved");
  child.signal("SIGTERM");
  const run = await child.finish();
  expect(kinds(run)).not.toContain("message_end");
  expect(answerOf(run)["behavior"]).not.toBe("allow");
});
