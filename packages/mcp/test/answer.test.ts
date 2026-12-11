/**
 * A question that waits for a person is the person's: the `answer` tool an
 * agent is given records nothing for it, whether the step still waits or the
 * question moved on to a flow wait, and whichever run asked it.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Runner,
  listPending,
  loadPluginRegistry,
  openLog,
  openPluginStore,
  recordAnswer,
  type AskTimer,
  type Fact,
  type JsonValue,
  type LogBackend,
  type PendingItem,
} from "@operad-io/engine";
import { makeHome, cleanupTempRoots, tempRoot } from "@operad-io/engine/testing";
import { openMcpTools, type McpTools } from "../src/index.ts";

afterAll(cleanupTempRoots);

const pluginPath = fileURLToPath(new URL("../../engine/test/fixtures/plugins/ask.ts", import.meta.url));

/** The choices of a permission question (ADR 0025 D4). */
const PERMISSION = ["allow_once", "allow_always", "reject_once"];

/** A grace timer the test fires by hand. */
function handTimer(): { readonly timer: AskTimer; readonly armed: Promise<void>; fire(): void } {
  let fire: () => void = () => undefined;
  let ready: () => void = () => undefined;
  const armed = new Promise<void>((resolve) => {
    ready = resolve;
  });
  return {
    armed,
    fire: () => fire(),
    timer: (_ms, expire) => {
      fire = expire;
      ready();
      return () => undefined;
    },
  };
}

async function facts(log: LogBackend, runId: string): Promise<Fact[]> {
  const found: Fact[] = [];
  for await (const fact of log.read(runId)) found.push(fact);
  return found;
}

async function personInputs(log: LogBackend): Promise<number> {
  let count = 0;
  for await (const input of log.readInputs()) if (input.source === "person") count += 1;
  return count;
}

/** A home with one run whose step has asked a permission question and waits. */
async function asking(extra: Record<string, unknown> = {}): Promise<{
  readonly home: string;
  readonly log: LogBackend;
  readonly runId: string;
  readonly done: Promise<string>;
  readonly grace: ReturnType<typeof handTimer>;
  readonly item: PendingItem;
  readonly list: () => Promise<readonly PendingItem[]>;
}> {
  const { home, root } = await makeHome({ plugins: [pluginPath], extra });
  const config = (await Bun.file(join(home, "config.json")).json()) as { store: { path: string } };
  const storeRoot = dirname(config.store.path);
  const log = openLog({ path: config.store.path });
  const registry = await loadPluginRegistry({ home, cwd: root, store: openPluginStore({ root: storeRoot }) });
  const flow = registry.flow("ask-wait")?.flow;
  if (flow === undefined) throw new Error("the ask plugin has no flow");
  const info = await log.startRun("ask-wait", "job:other");
  const grace = handTimer();
  const done = new Runner({
    log,
    flow,
    runId: info.runId,
    registry,
    lockRoot: storeRoot,
    params: { name: "q", dir: root, prompt: "May I run this?", choices: PERMISSION },
    askTimer: grace.timer,
  }).run();
  await grace.armed;
  const list = (): Promise<readonly PendingItem[]> => listPending(log, registry);
  const item = (await list())[0];
  if (item === undefined) throw new Error("no question is pending");
  return { home, log, runId: info.runId, done, grace, item, list };
}

async function callAnswer(tools: McpTools, item: PendingItem, choice: string) {
  const result = await tools.call("answer", { runId: item.runId, waitId: item.waitId, choice });
  return { isError: result.isError, text: result.content[0]?.text ?? "" };
}

describe("a question meant for the person", () => {
  for (const caller of [undefined, "job:other", "chat:C-0001"]) {
    test(`is not answered by the tools of ${caller ?? "a lead"} while its step waits`, async () => {
      const run = await asking();
      const tools = await openMcpTools({ home: run.home, ...(caller === undefined ? {} : { caller }) });
      try {
        expect(run.item.choices).toEqual(PERMISSION);
        for (const choice of PERMISSION) {
          const refused = await callAnswer(tools, run.item, choice);
          expect(refused.isError).toBe(true);
          expect(refused.text).toContain("the owner answers it");
        }
        expect((await facts(run.log, run.runId)).map((fact) => fact.kind)).not.toContain("ask_answered");
        expect((await run.list()).map((item) => item.waitId)).toEqual([run.item.waitId]);
      } finally {
        await tools.close();
        // The person's own answer still reaches the step.
        await recordAnswer({ log: run.log, runId: run.runId, choice: "reject_once", actor: { via: "cli", id: "me" } });
        await run.done;
        await run.log.close();
      }
    });
  }

  test("stays refused when mcp.answers grants every open question", async () => {
    const run = await asking({ mcp: { answers: ["*"] } });
    const tools = await openMcpTools({ home: run.home });
    try {
      for (const choice of PERMISSION) {
        const refused = await callAnswer(tools, run.item, choice);
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain("the owner answers it");
      }
      expect((await facts(run.log, run.runId)).map((fact) => fact.kind)).not.toContain("ask_answered");
      expect((await run.list()).map((item) => item.waitId)).toEqual([run.item.waitId]);
    } finally {
      await tools.close();
      await recordAnswer({ log: run.log, runId: run.runId, choice: "reject_once", actor: { via: "cli", id: "me" } });
      await run.done;
      await run.log.close();
    }
  });

  test("is not answered by the tools after it moved to a flow wait", async () => {
    const run = await asking();
    run.grace.fire();
    expect(await run.done).toBe("waiting");
    const tools = await openMcpTools({ home: run.home });
    try {
      const item = (await run.list())[0];
      if (item === undefined) throw new Error("no wait is pending");
      const refused = await callAnswer(tools, item, item.choices[0] ?? "");
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("the owner answers it");
      expect(await personInputs(run.log)).toBe(0);
    } finally {
      await tools.close();
      await run.log.close();
    }
  });
});

/** A home with one open worker question, and the tools opened on it. */
async function openQuestion(
  answers: readonly string[],
  options: {
    readonly caller?: string | undefined;
    readonly object?: string | undefined;
    readonly choices?: readonly string[] | undefined;
    readonly questions?: readonly Record<string, unknown>[] | undefined;
  } = {},
): Promise<{
  readonly home: string;
  readonly log: LogBackend;
  readonly runId: string;
  readonly tools: McpTools;
}> {
  const { home } = await makeHome({
    extra: { mcp: { answers: [...answers] } },
  });
  const config = (await Bun.file(join(home, "config.json")).json()) as {
    store: { path: string };
  };
  const log = openLog({ path: config.store.path });
  const object = options.object ?? "task:one";
  const run = await log.startRun("dev", object);
  await log.append(run.runId, 0, [
    { kind: "run_started", payload: { flow: "dev" }, cause: "test" },
  ]);
  await log.append(run.runId, 1, [
    {
      kind: "waiting_for_person",
      payload: {
        waitId: "wait:open",
        step: "wait_work_question",
        prompt: "Which loader should the diff use?",
        choices: [...(options.choices ?? ["Built-in", "Giallo"])],
        questions: (options.questions ?? [
          {
            id: "loader",
            text: "Which loader should the diff use?",
            choices: [{ label: "Built-in" }, { label: "Giallo" }],
            freeText: true,
          },
        ]) as unknown as JsonValue,
        waitKind: "step",
        effectId: null,
      },
      cause: "test",
    },
  ]);
  const tools = await openMcpTools({
    home,
    ...(options.caller === undefined ? {} : { caller: options.caller }),
  });
  return { home, log, runId: run.runId, tools };
}

describe("an open question a worker asked", () => {
  test("is refused without mcp.answers, and no answer is recorded", async () => {
    const run = await openQuestion([]);
    try {
      const refused = await run.tools.call("answer", {
        runId: run.runId,
        waitId: "wait:open",
        text: "Giallo.",
      });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain("mcp.answers");
      expect(refused.content[0]?.text).toContain('its object key "task:one"');
      expect(await personInputs(run.log)).toBe(0);
    } finally {
      await run.tools.close();
      await run.log.close();
    }
  });

  test("is refused for a chat agent's tools even when mcp.answers allows it", async () => {
    const run = await openQuestion(["*"], { caller: "chat:C-1" });
    try {
      const refused = await run.tools.call("answer", {
        runId: run.runId,
        waitId: "wait:open",
        text: "Giallo.",
      });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain("the owner answers it");
      expect(await personInputs(run.log)).toBe(0);
    } finally {
      await run.tools.close();
      await run.log.close();
    }
  });

  test("does not open a plan review, even when mcp.answers allows the question", async () => {
    const run = await openQuestion(["*"], {
      choices: ["Approve", "Request changes"],
      questions: [
        {
          id: "plan",
          text: "Change the loader",
          body: "# Change the loader\n\nDo the work.",
          choices: [{ label: "Approve" }, { label: "Request changes" }],
        },
      ],
    });
    try {
      const refused = await run.tools.call("answer", {
        runId: run.runId,
        waitId: "wait:open",
        choice: "Approve",
      });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain("the owner answers it");
      expect(await personInputs(run.log)).toBe(0);
    } finally {
      await run.tools.close();
      await run.log.close();
    }
  });

  test("takes a text answer when mcp.answers allows the question", async () => {
    const run = await openQuestion(["*"]);
    try {
      const answered = await run.tools.call("answer", {
        runId: run.runId,
        waitId: "wait:open",
        text: "Giallo, and keep the five token sets.",
      });
      expect(answered.isError).toBeUndefined();
      expect(answered.content[0]?.text).toContain('answered "wait:open"');
      const inputs = [];
      for await (const input of run.log.readInputs()) inputs.push(input);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]?.payload).toMatchObject({
        kind: "person_answer",
        waitId: "wait:open",
        answers: [{ id: "loader", text: "Giallo, and keep the five token sets." }],
        actor: { via: "mcp", id: "lead" },
      });
    } finally {
      await run.tools.close();
      await run.log.close();
    }
  });
});

/** A plugin whose `item` has an action `approve`; running it writes a flag onto the object. */
const ITEM_PLUGIN = `export default {
  operadPlugin: 1, name: "gate", kind: "domain", version: "0.0.0",
  objects: [{ name: "item" }],
  views: { item: { row: (object) => ({ id: object.id, title: object.id, state: "new" }), sections: () => [], load: async () => ({ markdown: "" }) } },
  actions: [{ name: "approve", on: "item", when: () => true, run: async (ctx) => {
    await ctx.store.put("item", ctx.object.id, { approved: true }, "gate");
    return "approved";
  } }],
};
`;

describe("a question whose choices are the object's actions", () => {
  for (const [name, actions] of [["the owner allows", ["gate:approve"]], ["the owner keeps", []]] as const) {
    test(`runs only an action ${name}`, async () => {
      const dir = await tempRoot();
      const module = join(dir, "gate.ts");
      writeFileSync(module, ITEM_PLUGIN);
      const { home } = await makeHome({ plugins: [module], extra: { mcp: { actions: [...actions], confirmActions: [] } } });
      const config = (await Bun.file(join(home, "config.json")).json()) as { store: { path: string } };
      const store = openPluginStore({ root: dirname(config.store.path) });
      await store.put("item", "one", {}, "test");
      const log = openLog({ path: config.store.path });
      const run = await log.startRun("review", "item:one");
      await log.append(run.runId, 0, [
        { kind: "run_started", payload: { flow: "review" }, cause: "test" },
      ]);
      await log.append(run.runId, 1, [
        {
          kind: "waiting_for_person",
          payload: { waitId: "wait:1", step: "ask", prompt: "Approve?", choices: ["approve"], waitKind: "step", effectId: null },
          cause: "test",
        },
      ]);
      const tools = await openMcpTools({ home });
      try {
        const result = await tools.call("answer", { runId: run.runId, waitId: "wait:1", choice: "approve" });
        const approved = (await store.get("item", "one"))?.data.approved;
        if (actions.length > 0) {
          expect(result.isError).toBeUndefined();
          expect(approved).toBe(true);
        } else {
          expect(result.isError).toBe(true);
          expect(result.content[0]?.text).toContain('action "gate:approve" is not allowed');
          expect(approved).toBeUndefined();
        }
      } finally {
        await tools.close();
        await log.close();
      }
    });
  }
});
