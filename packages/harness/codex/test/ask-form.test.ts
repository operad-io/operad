/**
 * Codex's own question (`item/tool/requestUserInput`) as a pending item of the
 * chat, run by the kernel against the scripted app-server (ADR 0026 D6).
 */

import { afterAll, afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FileSecretStore,
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  listPending,
  openLog,
  readState,
  recordAnswer,
  type AskTimer,
  type Fact,
  type LogBackend,
} from "@operad-io/engine";
import { answerRun } from "@operad-io/engine/testing";
import { FLUSH_MS } from "@operad-io/harness-process";
import { alive, cleanupTempRoots, manualClock, tempRoot, waitForGone, waitForPid } from "../../process/test/support.ts";
import { createCodexHarnessPlugin } from "../src/index.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-codex-app-server.ts", import.meta.url));
const ACTOR = { via: "cli", id: "me" } as const;
const OBJECT = "chat:C-1";
const SECRET = { id: "token", header: "Token", question: "Paste the token", isSecret: true };

const restores: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (restores.length > 0) await restores.pop()?.();
});

function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

/** A grace timer the test fires by hand. */
class FakeTimer {
  private fires: Array<() => void> = [];
  private waiters: Array<() => void> = [];
  readonly timer: AskTimer = (_ms, fire) => {
    this.fires.push(fire);
    for (const waiter of this.waiters.splice(0)) waiter();
    return () => undefined;
  };
  armed(): Promise<void> {
    if (this.fires.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  fire(): void {
    this.fires.at(-1)?.();
  }
}

async function facts(log: LogBackend, runId: string): Promise<Fact[]> {
  const list: Fact[] = [];
  for await (const fact of log.read(runId)) list.push(fact);
  return list;
}

/**
 * Resolves once the log holds the open question, looking again after each
 * change; rejects if the run ends without one, naming what codex read.
 */
function questionOpened(log: LogBackend, runId: string, run: Promise<string>, responses: () => unknown[]): Promise<void> {
  const opened = new Promise<void>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const look = (): void => {
      facts(log, runId).then((list) => {
        if (!list.some((fact) => fact.kind === "ask_opened")) return;
        unsubscribe();
        resolve();
      }, reject);
    };
    unsubscribe = log.subscribe?.(look) ?? (() => undefined);
    look();
  });
  const ended = run.then(async (status) => {
    if ((await facts(log, runId)).some((fact) => fact.kind === "ask_opened")) return;
    throw new Error(`the run ${status} without asking; codex read ${JSON.stringify(responses())}`);
  });
  return Promise.race([opened, ended]);
}

async function setup(questions?: readonly Record<string, unknown>[]) {
  const root = await tempRoot();
  const record = join(root, "record.jsonl");
  const marker = join(root, "marker");
  setEnv("FAKE_CODEX_MODE", "question");
  setEnv("FAKE_CODEX_RECORD", record);
  setEnv("FAKE_CODEX_MARKER", marker);
  if (questions !== undefined) setEnv("FAKE_CODEX_QUESTIONS", JSON.stringify(questions));
  const registry = new PluginRegistry([createCodexHarnessPlugin({ clock: manualClock() })], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { codex: { command: [process.execPath, FAKE] } },
  });
  const log = openLog({ path: join(root, "log", "log.sqlite") });
  restores.push(() => log.close());
  const found = registry.flow("codex:prompt");
  if (found === undefined) throw new Error("the prompt flow is not loaded");
  const info = await log.startRun(found.flow.name, OBJECT);
  const runner = (timer: FakeTimer): Runner =>
    new Runner({
      log,
      flow: found.flow,
      runId: info.runId,
      registry,
      params: { prompt: "load it", cwd: root },
      askTimer: timer.timer,
    });
  const sent = (): Record<string, unknown>[] =>
    readFileSync(record, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  /** What the app-server read as the answer to its question. */
  const responses = (): unknown[] => sent().flatMap((line) => ("questionResponse" in line ? [line["questionResponse"]] : []));
  /** Starts the run and waits for its question. */
  const ask = async (timer: FakeTimer = new FakeTimer()) => {
    const run = runner(timer).run();
    await questionOpened(log, info.runId, run, responses);
    return { run };
  };
  return { root, log, registry, runId: info.runId, flow: found.flow, marker, runner, sent, responses, ask };
}

test("a codex question is a pending form on the chat, and the answer reaches codex", async () => {
  const env = await setup();
  const { run } = await env.ask();
  const pending = await listPending(env.log, env.registry);
  expect(pending).toHaveLength(1);
  expect(pending[0]?.object).toBe(OBJECT);
  expect(pending[0]?.questions).toEqual([
    {
      id: "loader",
      header: "Loader",
      text: "How should it load?",
      choices: [
        { label: "Built-in", description: "use the built-in loader" },
        { label: "Dynamic", description: "load it dynamically" },
      ],
      freeText: true,
    },
  ]);

  await recordAnswer({
    log: env.log,
    runId: env.runId,
    choice: undefined,
    answers: [{ id: "loader", choices: ["Dynamic"], text: "at start" }],
    actor: ACTOR,
  });
  expect(await run).toBe("ended");
  expect(env.responses()).toEqual([{ answers: { loader: { answers: ["Dynamic", "at start"] } } }]);
}, 30_000);

test("an answer reaches codex under its own id, not the form's trimmed one", async () => {
  const env = await setup([
    {
      id: " loader ",
      header: "Loader",
      question: "How should it load?",
      options: [{ label: "Built-in", description: "use the built-in loader" }],
    },
  ]);
  const { run } = await env.ask();
  const pending = await listPending(env.log, env.registry);
  expect(pending[0]?.questions?.[0]?.id).toBe("loader");
  await recordAnswer({
    log: env.log,
    runId: env.runId,
    choice: undefined,
    answers: [{ id: "loader", choices: ["Built-in"] }],
    actor: ACTOR,
  });
  expect(await run).toBe("ended");
  expect(env.responses()).toEqual([{ answers: { " loader ": { answers: ["Built-in"] } } }]);
}, 30_000);

test("a question with options and no isOther still takes the person's own words", async () => {
  const env = await setup([
    {
      id: "loader",
      header: "Loader",
      question: "How should it load?",
      options: [{ label: "Built-in" }],
    },
  ]);
  const { run } = await env.ask();
  const pending = await listPending(env.log, env.registry);
  expect(pending[0]?.questions).toEqual([
    {
      id: "loader",
      header: "Loader",
      text: "How should it load?",
      choices: [{ label: "Built-in" }],
      freeText: true,
    },
  ]);
  await recordAnswer({
    log: env.log,
    runId: env.runId,
    choice: undefined,
    answers: [{ id: "loader", text: "Use giallo for the tokens" }],
    actor: ACTOR,
  });
  expect(await run).toBe("ended");
  expect(env.responses()).toEqual([
    { answers: { loader: { answers: ["Use giallo for the tokens"] } } },
  ]);
}, 30_000);

test("a caller that cannot wait is offered no form", async () => {
  const env = await setup();
  let asked = 0;
  const result = await env.registry.runStep(
    "codex/agent",
    { prompt: "load it", cwd: env.root },
    {
      runId: "run-1",
      forms: false,
      asker: {
        ask: () => {
          asked += 1;
          return Promise.resolve({ kind: "answered", answer: { choice: "", answers: [{ id: "loader", choices: ["Built-in"] }] } });
        },
        useGrant: () => Promise.resolve(false),
      },
    },
  );
  expect(result.result).toBe("done");
  expect(asked).toBe(0);
  expect(env.responses()).toEqual([{ answers: { loader: { answers: [] } } }]);
}, 30_000);

test("a secret question is answered empty and leaves no pending item", async () => {
  const env = await setup([SECRET]);
  expect(await env.runner(new FakeTimer()).run()).toBe("ended");
  expect(env.responses()).toEqual([{ answers: { token: { answers: [] } } }]);
  expect((await facts(env.log, env.runId)).filter((fact) => fact.kind === "ask_opened")).toEqual([]);
}, 30_000);

test("beside a secret question the others are asked, and the secret one stays empty", async () => {
  const env = await setup([SECRET, { id: "name", header: "Name", question: "What name?", options: null }]);
  const { run } = await env.ask();
  const pending = await listPending(env.log, env.registry);
  // A question without options takes the person's own words.
  expect(pending[0]?.questions).toEqual([{ id: "name", header: "Name", text: "What name?", freeText: true }]);
  await recordAnswer({ log: env.log, runId: env.runId, choice: undefined, answers: [{ id: "name", text: "operad" }], actor: ACTOR });
  expect(await run).toBe("ended");
  expect(env.responses()).toEqual([{ answers: { token: { answers: [] }, name: { answers: ["operad"] } } }]);
}, 30_000);

const STORED = 'store"d-value\\1234567890';
const PLAIN = { id: "name", header: "Name", question: "What name?", options: [{ label: "operad", description: "the project" }] };

for (const [field, holding] of [
  ["id", { ...PLAIN, id: STORED }],
  ["text", { ...PLAIN, question: `Deploy with token ${STORED}?` }],
  ["text past the cut", { ...PLAIN, question: `${"x".repeat(600)} ${STORED}` }],
  ["header", { ...PLAIN, header: STORED }],
  ["choice label", { ...PLAIN, options: [{ label: STORED, description: "the project" }] }],
  ["choice description", { ...PLAIN, options: [{ label: "operad", description: `uses ${STORED}` }] }],
] as const) {
  test(`a form with a stored secret in a question's ${field} is answered empty and never asked`, async () => {
    const other = { ...PLAIN, id: "other" };
    const env = await setup([other, holding]);
    await new FileSecretStore({ home: env.root, plugin: "codex" }).set("TOKEN", STORED);
    expect(await env.runner(new FakeTimer()).run()).toBe("ended");
    expect(env.responses()).toEqual([{ answers: { other: { answers: [] }, [holding.id]: { answers: [] } } }]);
    const list = await facts(env.log, env.runId);
    expect(list.filter((fact) => fact.kind === "ask_opened")).toEqual([]);
    expect(JSON.stringify(list)).not.toContain(JSON.stringify(STORED).slice(1, -1));
  }, 30_000);
}

test("silence while a question is open is not a stall, and silence after the answer is", async () => {
  const root = await tempRoot();
  setEnv("FAKE_CODEX_MODE", "question-silent");
  setEnv("FAKE_CODEX_RECORD", join(root, "record.jsonl"));
  setEnv("FAKE_CODEX_MARKER", join(root, "marker"));
  const clock = manualClock();
  const registry = new PluginRegistry([createCodexHarnessPlugin({ clock })], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { codex: { command: [process.execPath, FAKE] } },
  });
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const said = Promise.withResolvers<void>();
  const running = registry.runStep(
    "codex/agent",
    { prompt: "x", cwd: root, wallTimeSecs: 300, stallSecs: 1 },
    {
      runId: "run-1",
      receiver: (line) => (line.includes("text_delta") ? said.resolve() : undefined),
      asker: {
        ask: async () => {
          asked.resolve();
          await answer.promise;
          return { kind: "answered", answer: { choice: undefined, answers: [{ id: "loader", choices: ["Dynamic"] }] } };
        },
        useGrant: () => Promise.resolve(false),
      },
    },
  );
  await asked.promise;
  expect(clock.fireBetween(FLUSH_MS, 2_000)).toBe(0);
  answer.resolve();
  await said.promise;
  clock.fireUpTo(1_000);
  const result = await running;
  expect(result.data).toMatchObject({ reason: "stall" });
}, 30_000);

test("not answered in time: the step waits, and a late answer resumes the thread", async () => {
  const env = await setup();
  const timer = new FakeTimer();
  const { run } = await env.ask(timer);
  await timer.armed();
  const pid = await waitForPid(env.marker);
  expect(alive(pid)).toBe(true);
  timer.fire();
  expect(await run).toBe("waiting");
  await waitForGone(pid);
  // A held question was never answered, empty or otherwise.
  expect(env.responses()).toEqual([]);
  expect((await readState(env.log, env.runId)).status).toBe("waiting_person");
  const pending = await listPending(env.log, env.registry);
  expect(pending).toHaveLength(1);
  expect(pending[0]?.object).toBe(OBJECT);
  const result = (await facts(env.log, env.runId)).find((fact) => fact.kind === "step_result");
  expect(result?.payload).toMatchObject({ result: "waiting", data: { resume: { session: "fake-thread-1" } } });

  await answerRun({
    log: env.log,
    flow: env.flow,
    runId: env.runId,
    choice: undefined,
    answers: [{ id: "loader", choices: ["Built-in"] }],
    actor: ACTOR,
  });
  setEnv("FAKE_CODEX_MODE", "done");
  expect(await env.runner(new FakeTimer()).run()).toBe("ended");
  const resumed = env.sent().filter((line) => line["method"] === "thread/resume");
  expect(resumed.map((line) => (line["params"] as { threadId?: string }).threadId)).toEqual(["fake-thread-1"]);
  const turn = env.sent().filter((line) => line["method"] === "turn/start").at(-1);
  expect(JSON.stringify(turn?.["params"])).toContain("- How should it load?: Built-in");
}, 30_000);
