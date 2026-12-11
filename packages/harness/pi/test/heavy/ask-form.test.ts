/**
 * The agent's own question from a pi run (ADR 0026 D6): the real worker with a
 * scripted model calls `operad_ask`, and the person answers a form on the chat.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  listPending,
  openLog,
  readState,
  recordAnswer,
  type AskTimer,
  type Fact,
  type FlowDefinition,
  type LogBackend,
} from "@operad-io/engine";
import { answerRun } from "@operad-io/engine/testing";
import { createPiHarnessPlugin } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../../../process/test/support.ts";

afterAll(cleanupTempRoots);

const FAKE_WORKER = fileURLToPath(new URL("../fake-worker.ts", import.meta.url));
const DEV_PI = fileURLToPath(new URL("../../node_modules/.bin/pi", import.meta.url));
const ACTOR = { via: "ios", id: "me" } as const;
const OBJECT = "chat:C-1";

const NOTES = {
  text: "Where should the notes live?",
  header: "Notes",
  choices: [{ label: "Here", description: "in this folder" }, { label: "Elsewhere" }],
  freeText: true,
};
const CHANNELS = {
  text: "Which channels?",
  header: "Channels",
  choices: [{ label: "Telegram" }, { label: "Mail" }],
  multiple: true,
  freeText: true,
};
const QUESTIONS = [NOTES, CHANNELS];
const FORM = [
  { id: "q1", ...NOTES },
  { id: "q2", ...CHANNELS },
];
const ANSWERS = [
  { id: "q1", text: "in my vault" },
  { id: "q2", choices: ["Telegram", "Mail"] },
];
const ASKING = { text: "", toolCall: { name: "operad_ask", arguments: { questions: QUESTIONS } } };
const OPTIONS_ONLY = {
  text: "",
  toolCall: {
    name: "operad_ask",
    arguments: {
      questions: [
        {
          text: "Which loader should the diff use?",
          choices: [{ label: "Built-in" }, { label: "Giallo" }],
        },
      ],
    },
  },
};

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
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

/** Resolves when the run has asked, looking again after each change to the log. */
function asked(log: LogBackend, runId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    let unsubscribe = (): void => {};
    const look = async (): Promise<void> => {
      try {
        if (done || !(await facts(log, runId)).some((fact) => fact.kind === "ask_opened")) return;
        done = true;
        unsubscribe();
        resolve();
      } catch (error) {
        done = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    unsubscribe = log.subscribe?.(() => void look()) ?? (() => undefined);
    void look();
  });
}

interface Message {
  readonly role: string;
  readonly toolName?: string;
  readonly isError?: boolean;
  readonly content: unknown;
}

function textOf(message: Message | undefined): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: { text?: string }) => block.text ?? "").join("");
}

async function setup() {
  const root = await tempRoot();
  const agent = join(root, "agent");
  mkdirSync(agent, { recursive: true });
  const contexts = join(root, "contexts.jsonl");
  setEnv("FAKE_CONTEXT_FILE", contexts);
  const plugin = createPiHarnessPlugin({
    command: process.execPath,
    args: [FAKE_WORKER],
    piSettingsPath: join(root, "pi-settings.json"),
  });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: {
      pi: { command: DEV_PI, authPath: join(agent, "auth.json"), modelsPath: join(agent, "models.json") },
    },
  });
  const log = openLog({ path: join(root, "log", "log.sqlite") });
  const found = registry.flow("pi:prompt");
  if (found === undefined) throw new Error("the prompt flow is not loaded");
  const info = await log.startRun(found.flow.name, OBJECT);
  // Full access and no message channel: no call can ask, and the question
  // alone needs the way back.
  const runner = (timer: FakeTimer): Runner =>
    new Runner({
      log,
      flow: found.flow,
      runId: info.runId,
      registry,
      params: { prompt: "set up my notes", cwd: root, args: ["--model", "fake/fake-model"] },
      access: { level: "full" },
      askTimer: timer.timer,
    });
  return {
    root,
    log,
    registry,
    runId: info.runId,
    flow: found.flow,
    runner,
    script: (responses: readonly unknown[]): void => setEnv("FAKE_SCRIPT", JSON.stringify(responses)),
    /** The messages each model call was sent, in order. */
    calls: (): Message[][] =>
      readFileSync(contexts, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Message[]),
  };
}

const WORKER_FLOW: FlowDefinition = {
  name: "worker-question",
  entry: "work",
  steps: [
    {
      id: "work",
      kind: "plugin",
      params: {
        use: "pi/agent",
        params: { prompt: "set up my notes", cwd: "<cwd>", args: ["--model", "fake/fake-model"] },
      },
      replay: "unsafe",
      next: { done: "end", waiting: "wait_work_question", failed: "end", interrupted: "end" },
    },
    {
      id: "wait_work_question",
      kind: "wait_person",
      params: {
        prompt: "The worker asked about a call.",
        choices: ["allow_once", "reject_once"],
        lateChoices: ["allow_always"],
      },
      replay: "safe",
      next: {
        allow_once: "work",
        allow_always: "work",
        reject_once: "work",
        interrupted: "end",
      },
    },
    { id: "end", kind: "end", params: { status: "done" }, replay: "safe" },
  ],
};

describe("pi: the agent's own question", () => {
  test("is a pending form on the chat, and the answers are the tool's result", async () => {
    const env = await setup();
    try {
      env.script([ASKING, { text: "noted" }]);
      const run = env.runner(new FakeTimer()).run();
      await asked(env.log, env.runId);
      const pending = await listPending(env.log, env.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.object).toBe(OBJECT);
      expect(pending[0]?.questions).toEqual(FORM);

      await recordAnswer({ log: env.log, runId: env.runId, choice: undefined, answers: ANSWERS, actor: ACTOR });
      expect(await run).toBe("ended");

      const calls = env.calls();
      expect(calls).toHaveLength(2);
      const sent = calls[1] ?? [];
      const result = sent.at(-1);
      expect(result).toMatchObject({ role: "toolResult", toolName: "operad_ask", isError: false });
      expect(textOf(result)).toContain("- Where should the notes live?: in my vault");
      expect(textOf(result)).toContain("- Which channels?: Telegram, Mail");
      // Never a chat message: the prompt is the one message of the person's.
      expect(sent.filter((message) => message.role === "user")).toHaveLength(1);
      expect((await readState(env.log, env.runId)).endedStatus).toBe("done");
      expect(await listPending(env.log, env.registry)).toEqual([]);
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("after the worker's run ended, its open question keeps its text and the answer reaches the next attempt", async () => {
    const env = await setup();
    try {
      env.script([ASKING]);
      const flow: FlowDefinition = {
        ...WORKER_FLOW,
        steps: WORKER_FLOW.steps.map((step) =>
          step.id === "work"
            ? {
                ...step,
                params: {
                  use: "pi/agent",
                  params: { prompt: "set up my notes", cwd: env.root, args: ["--model", "fake/fake-model"] },
                },
              }
            : step,
        ),
      };
      const info = await env.log.startRun(flow.name, "task:one");
      const timer = new FakeTimer();
      const runner = (askTimer: AskTimer): Runner =>
        new Runner({
          log: env.log,
          flow,
          runId: info.runId,
          registry: env.registry,
          askTimer,
        });
      const first = runner(timer.timer).run();
      await asked(env.log, info.runId);
      await timer.armed();
      timer.fire();
      expect(await first).toBe("waiting");
      expect(env.calls()).toHaveLength(1);

      const pending = await listPending(env.log, env.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.prompt).toContain(NOTES.text);
      expect(pending[0]?.questions).toEqual(FORM);
      expect(pending[0]?.choices).toEqual([]);

      env.script([{ text: "finished" }]);
      await answerRun({
        log: env.log,
        flow,
        runId: info.runId,
        choice: undefined,
        answers: ANSWERS,
        actor: ACTOR,
      });
      expect(await runner(new FakeTimer().timer).run()).toBe("ended");
      expect(JSON.stringify(env.calls().at(-1))).toContain("in my vault");
      expect(await listPending(env.log, env.registry)).toEqual([]);
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("an options-only question takes the person's own words on the next attempt", async () => {
    const env = await setup();
    try {
      env.script([OPTIONS_ONLY]);
      const flow: FlowDefinition = {
        ...WORKER_FLOW,
        steps: WORKER_FLOW.steps.map((step) =>
          step.id === "work"
            ? {
                ...step,
                params: {
                  use: "pi/agent",
                  params: { prompt: "set up my notes", cwd: env.root, args: ["--model", "fake/fake-model"] },
                },
              }
            : step,
        ),
      };
      const info = await env.log.startRun(flow.name, "task:one");
      const timer = new FakeTimer();
      const runner = (askTimer: AskTimer): Runner =>
        new Runner({
          log: env.log,
          flow,
          runId: info.runId,
          registry: env.registry,
          askTimer,
        });
      const first = runner(timer.timer).run();
      await asked(env.log, info.runId);
      await timer.armed();
      timer.fire();
      expect(await first).toBe("waiting");

      const pending = await listPending(env.log, env.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.questions).toEqual([
        {
          id: "q1",
          text: "Which loader should the diff use?",
          choices: [{ label: "Built-in" }, { label: "Giallo" }],
          freeText: true,
        },
      ]);

      env.script([{ text: "finished" }]);
      await answerRun({
        log: env.log,
        flow,
        runId: info.runId,
        choice: undefined,
        answers: [{ id: "q1", text: "Giallo, and keep the five token sets." }],
        actor: ACTOR,
      });
      expect(await runner(new FakeTimer().timer).run()).toBe("ended");
      expect(JSON.stringify(env.calls().at(-1))).toContain("Giallo, and keep the five token sets.");
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("unanswered in time, the same item stays pending and a later answer resumes the session", async () => {
    const env = await setup();
    try {
      env.script([ASKING]);
      const timer = new FakeTimer();
      const run = env.runner(timer).run();
      await asked(env.log, env.runId);
      const first = (await listPending(env.log, env.registry))[0];
      await timer.armed();
      timer.fire();
      expect(await run).toBe("waiting");

      const pending = await listPending(env.log, env.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.waitId).toBe(first?.waitId);
      expect(pending[0]?.object).toBe(OBJECT);
      expect(pending[0]?.questions).toEqual(FORM);
      expect(env.calls()).toHaveLength(1);

      env.script([{ text: "set up" }]);
      await answerRun({ log: env.log, flow: env.flow, runId: env.runId, choice: undefined, answers: ANSWERS, actor: ACTOR });
      expect(await env.runner(new FakeTimer()).run()).toBe("ended");

      const resumed = env.calls()[1] ?? [];
      // The same session: the first prompt and the agent's call are still there.
      expect(textOf(resumed.find((message) => message.role === "user"))).toBe("set up my notes");
      expect(JSON.stringify(resumed)).toContain('"name":"operad_ask"');
      const last = textOf(resumed.at(-1));
      expect(last).toContain("- Where should the notes live?: in my vault");
      expect(last).toContain("- Which channels?: Telegram, Mail");
      const state = await readState(env.log, env.runId);
      expect(state.endedStatus).toBe("done");
      expect((await facts(env.log, env.runId)).filter((fact) => fact.kind === "ask_opened")).toHaveLength(1);
      expect(await listPending(env.log, env.registry)).toEqual([]);
    } finally {
      await env.log.close();
    }
  }, 30_000);
});
