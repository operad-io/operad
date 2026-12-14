import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CHAT_TYPE } from "@operad-io/chat";
import { createViews, definePlugin, type ClientApi } from "@operad-io/engine";
import {
  addRoutine,
  BotScheduleSource,
  editRoutine,
  findRoutine,
  routinesOf,
  scheduleEditInstruction,
  type ScheduledPrompt,
} from "../src/index.ts";
import { lastResultOf } from "../src/routine.ts";
import { cleanupRoots, rig } from "./support.ts";

process.env.TZ = "UTC";

afterAll(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

/** A bot whose agent is pi, with a pi model, as the owner's was. */
const PI_BOT = { default: { harness: "pi", model: "pi-a" } };

const only = async (r: Rig): Promise<ScheduledPrompt> => {
  const entry = (await routinesOf(r.store, "default"))[0];
  if (entry === undefined) throw new Error("no routine");
  return entry;
};

const propose = (r: Rig, action: string, ...flags: string[]): Promise<unknown> =>
  r.command("bot", "schedule", ["default", action, "Morning", "--words", "every minute", ...flags]);

const proposeAdd = (r: Rig, ...flags: string[]): Promise<unknown> =>
  propose(r, "add", "--schedule", "* * * * *", "--prompt", "Collect the news.", ...flags);

const ownerAdd = (r: Rig, args: Record<string, unknown> = {}): Promise<unknown> =>
  r.act("bot", "default", "bot/schedule-add", { name: "Morning", schedule: "* * * * *", prompt: "Collect.", ...args });

async function approve(r: Rig): Promise<string> {
  const id = (await r.registry.standing())[0]?.object?.id;
  if (id === undefined) throw new Error("no proposal");
  const review = String(await r.act("bot-proposal", id, "bot/review"));
  await r.act("bot-proposal", id, "bot/approve");
  return review;
}

/** Runs the routine at its next minute and returns the views to read it with. */
async function firing(r: Rig) {
  const views = createViews({ registry: r.registry, store: r.store, home: r.home, onLog: () => undefined });
  const clock = { value: Date.parse("2026-01-01T00:00:30Z") };
  const source = new BotScheduleSource(
    {
      store: r.store,
      home: r.home,
      settings: {},
      clock: () => clock.value,
      logger: { path: join(r.root, "log"), write: async () => "" },
      client: views as unknown as ClientApi,
    },
    { notify: async () => undefined },
  );
  await source.begin();
  return {
    views,
    source,
    async next(): Promise<void> {
      clock.value += 60_000;
      await source.poll();
    },
  };
}

describe("a run that could not start (ADR 0030 D10)", () => {
  test("is a failed run: the routine's history, row and page say failed, not how the earlier run ended", async () => {
    const r = await rig(PI_BOT);
    await ownerAdd(r);
    const f = await firing(r);
    try {
      await f.next();
      const first = (await only(r)).last?.runId;
      if (first === undefined) throw new Error("no run");
      await r.reply(first);
      await f.source.settled();
      expect(lastResultOf(await only(r))).toBe("done");

      // Set without a check, as a model that stopped being offered would be.
      await editRoutine(r.store, "default", "Morning", { model: "claude-a" });
      await f.next();
      const entry = await only(r);
      expect(entry.runs?.map((run) => run.status)).toEqual(["done", "failed"]);
      expect(entry.runs?.at(-1)?.result).toContain('Could not start: the agent "pi" cannot use the model "claude-a"');
      expect(lastResultOf(entry)).toBe("failed");
      const row = (await f.views.list("bot-routine")).rows[0];
      expect(row?.data?.lastResult).toBe("failed");
      const page = await f.views.section("bot-routine:RT-0001", "routine", undefined, { full: true });
      expect(page.markdown).toContain("Last result: failed — Could not start");
      const section = `run-${entry.runs?.at(-1)?.id}`;
      const detail = await f.views.get("bot-routine:RT-0001");
      expect(detail.sections.find((item) => item.id === "runs")?.title).toBe("Runs");
      const run = await f.views.section("bot-routine:RT-0001", "runs", section, { full: true });
      expect(run.markdown).toContain("cannot use the model");
      const pages = await f.views.section("bot-routine:RT-0001", "runs", undefined, { full: true });
      expect(pages.pages?.some((page) => page.label.includes("failed"))).toBe(true);
      expect(pages.pages?.some((page) => page.label.includes("failed-"))).toBe(false);
    } finally {
      f.views.close();
    }
  });

  test("a routine of a bot whose harness is grok starts its run on grok", async () => {
    const r = await rig({ default: { harness: "grok" } }, ["grok"]);
    await ownerAdd(r);
    const f = await firing(r);
    try {
      await f.next();
      const runId = (await only(r)).last?.runId;
      if (runId === undefined) throw new Error("no run");
      const chat = await r.store.get(CHAT_TYPE, runId);
      expect(chat?.data?.["harness"]).toBe("grok");
    } finally {
      f.views.close();
    }
  });

  test("a routine whose agent is not loaded fails, saying which", async () => {
    const r = await rig(PI_BOT);
    await addRoutine(r.store, "default", { name: "Morning", schedule: "* * * * *", prompt: "Collect.", agent: "grok" });
    const f = await firing(r);
    try {
      await f.next();
      const entry = await only(r);
      expect(lastResultOf(entry)).toBe("failed");
      expect(entry.last?.result).toContain("Could not start");
      expect(entry.last?.result).toContain(`"grok" is not one of "claude", "pi"`);
    } finally {
      f.views.close();
    }
  });

  test("one recorded before it joined the history shows failed too", () => {
    const entry: ScheduledPrompt = {
      name: "Morning",
      schedule: "* * * * *",
      prompt: "Collect.",
      paused: false,
      last: { plannedAt: 60_000, schedule: "* * * * *", result: "Could not start: no.", failed: true },
      runs: [{ id: "R-0001", at: 0, status: "done" }],
    };
    expect(lastResultOf(entry)).toBe("failed");
  });
});

describe("a model is checked when it is set (ADR 0030 D10)", () => {
  const refusal = 'the agent "pi" cannot use the model "claude-a"; it offers: pi-a, pi-b';

  test("a proposed add or edit with a model the agent does not offer is refused and proposes nothing", async () => {
    const r = await rig(PI_BOT);
    await expect(proposeAdd(r, "--model", "claude-a")).rejects.toThrow(refusal);
    expect(await r.registry.standing()).toEqual([]);
    await ownerAdd(r);
    await expect(propose(r, "edit", "--model", "claude-a")).rejects.toThrow(refusal);
    expect(await r.registry.standing()).toEqual([]);
  });

  test("an effort the routine's agent does not offer is refused when it is set", async () => {
    const r = await rig(PI_BOT);
    await expect(proposeAdd(r, "--effort", "claude-high")).rejects.toThrow(
      'the agent "pi" cannot use the effort "claude-high"; it offers: pi-low, pi-high',
    );
    expect(await r.registry.standing()).toEqual([]);
  });

  test("the owner's add and edit actions refuse it and change nothing", async () => {
    const r = await rig(PI_BOT);
    await expect(ownerAdd(r, { model: "claude-a" })).rejects.toThrow(refusal);
    expect(await routinesOf(r.store, "default")).toEqual([]);
    await ownerAdd(r, { model: "pi-b" });
    await expect(r.act("bot", "default", "bot/schedule-edit", { name: "Morning", model: "claude-a" })).rejects.toThrow(refusal);
    await expect(r.act("bot-routine", "RT-0001", "bot/edit", { model: "claude-a" })).rejects.toThrow(refusal);
    expect((await only(r)).model).toBe("pi-b");
  });

  test("an edit that gives no agent or model is not blocked by a model that stopped being usable", async () => {
    const r = await rig(PI_BOT);
    await addRoutine(r.store, "default", { name: "Morning", schedule: "* * * * *", prompt: "Collect.", model: "claude-a" });
    await r.act("bot-routine", "RT-0001", "bot/edit", { schedule: "0 8 * * *" });
    await propose(r, "edit", "--prompt", "Collect more.");
    expect(await r.registry.standing()).toHaveLength(1);
  });

  test("a change of agent alone is checked against the routine's model", async () => {
    const r = await rig(PI_BOT);
    await ownerAdd(r, { model: "pi-b" });
    await expect(r.act("bot-routine", "RT-0001", "bot/edit", { agent: "claude" })).rejects.toThrow(
      'the agent "claude" cannot use the model "pi-b"; it offers: claude-a, claude-b',
    );
    await expect(propose(r, "edit", "--agent", "claude")).rejects.toThrow("offers: claude-a, claude-b");
  });

  test("a bot that names no agent checks the agent a run would pick", async () => {
    const r = await rig();
    await ownerAdd(r, { model: "pi-b" });
    await expect(r.act("bot-routine", "RT-0001", "bot/edit", { model: "grok-1" })).rejects.toThrow("cannot use the model");
  });

  test("a model is accepted, and the answer says it was not checked, when the agent's list cannot be read", async () => {
    const r = await rig(PI_BOT, ["claude", "pi", "radian"]);
    const added = await ownerAdd(r, { agent: "radian", model: "any" });
    expect(String(added)).toContain('the model "any" was not checked: the models of agent "radian" cannot be read now');
    const edited = await r.act("bot-routine", "RT-0001", "bot/edit", { model: "other" });
    expect(String(edited)).toContain("was not checked");
    const proposed = await propose(r, "edit", "--model", "third");
    expect(String(proposed)).toContain("was not checked");
    expect((await only(r)).model).toBe("other");
  });

  test("so is one for a bot whose own agent is not loaded", async () => {
    const r = await rig({ default: { harness: "grok" } });
    expect(String(await proposeAdd(r, "--model", "grok-1"))).toContain("was not checked");
  });
});

describe("a model list that is only there after a wait (ADR 0030 D10)", () => {
  /** As codex in a new process: nothing is kept until a read is waited for. */
  const later = (read: () => Promise<{ list: string[]; default: string | null }>) =>
    definePlugin({
      name: "codex",
      kind: "harness",
      version: "0.0.0",
      capabilities: { accessLevels: ["full"] },
      models: { list: [], default: null },
      modelsReady: read,
      steps: [{ name: "agent", results: ["done"], run: () => ({ result: "done" }) }],
    });
  const listed = later(async () => ({ list: ["codex-a"], default: "codex-a" }));
  const refusal = 'the agent "codex" cannot use the model "sonnet"; it offers: codex-a';

  test("is waited for by a proposal, which refuses a model it lacks", async () => {
    const r = await rig(PI_BOT, ["claude", "pi"], undefined, [listed]);
    await expect(proposeAdd(r, "--agent", "codex", "--model", "sonnet")).rejects.toThrow(refusal);
    expect(await r.registry.standing()).toEqual([]);
    expect(String(await proposeAdd(r, "--agent", "codex", "--model", "codex-a"))).not.toContain("not checked");
  });

  test("is waited for by the owner's add and edit", async () => {
    const r = await rig(PI_BOT, ["claude", "pi"], undefined, [listed]);
    await expect(ownerAdd(r, { agent: "codex", model: "sonnet" })).rejects.toThrow(refusal);
    await ownerAdd(r, { agent: "codex" });
    await expect(r.act("bot-routine", "RT-0001", "bot/edit", { model: "sonnet" })).rejects.toThrow(refusal);
  });

  test("is waited for when the bot names no agent and the model picks one", async () => {
    const r = await rig({}, ["claude", "pi"], undefined, [listed]);
    expect(String(await proposeAdd(r, "--model", "codex-a"))).not.toContain("not checked");
  });

  test("that fails to be read leaves the model accepted and said to be unchecked", async () => {
    const broken = later(async () => {
      throw new Error("codex does not answer");
    });
    const r = await rig(PI_BOT, ["claude", "pi"], undefined, [broken]);
    expect(String(await proposeAdd(r, "--agent", "codex", "--model", "sonnet"))).toContain("was not checked");
  });
});

describe("a routine names its agent (ADR 0030 D10)", () => {
  const missing = definePlugin({
    name: "codex",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["full"] },
    agentMissing: () => "codex is not on PATH",
    steps: [{ name: "agent", results: ["done"], run: () => ({ result: "done" }) }],
  });
  const low = definePlugin({
    name: "low",
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan"] },
    steps: [{ name: "agent", results: ["done"], run: () => ({ result: "done" }) }],
  });

  test("an agent that is not loaded, not on the machine or cannot run at full is refused", async () => {
    const r = await rig(PI_BOT, ["claude", "pi"], undefined, [missing, low]);
    await expect(ownerAdd(r, { agent: "grok" })).rejects.toThrow('agent "grok" is not loaded');
    await expect(proposeAdd(r, "--agent", "codex")).rejects.toThrow('agent "codex" is not set up: codex is not on PATH');
    await expect(ownerAdd(r, { agent: "low" })).rejects.toThrow("full");
    expect(await routinesOf(r.store, "default")).toEqual([]);
    expect(await r.registry.standing()).toEqual([]);
  });

  test("proposed, it is in the review, the row and the page, and its run uses it at full access", async () => {
    const r = await rig(PI_BOT);
    await proposeAdd(r, "--agent", "claude", "--model", "claude-b");
    expect(await approve(r)).toContain("- Agent: claude");
    expect((await only(r)).agent).toBe("claude");
    const f = await firing(r);
    try {
      expect((await f.views.list("bot-routine")).rows[0]?.data?.agent).toBe("claude");
      const page = await f.views.section("bot-routine:RT-0001", "routine", undefined, { full: true });
      expect(page.markdown).toContain("Agent: claude");
      await f.next();
      const id = (await only(r)).last?.runId;
      if (id === undefined) throw new Error(`no run: ${(await only(r)).last?.result}`);
      const run = await r.store.get(CHAT_TYPE, id);
      expect(run?.data).toMatchObject({ harness: "claude", model: "claude-b", accessLevel: "full" });
    } finally {
      f.views.close();
    }
  });

  test("an agent other than the bot's needs no model: the bot's pi model and effort are left behind", async () => {
    const r = await rig({ default: { harness: "pi", model: "pi-a", effort: "pi-high" } });
    await ownerAdd(r, { agent: "claude" });
    const f = await firing(r);
    try {
      await f.next();
      const id = (await only(r)).last?.runId;
      if (id === undefined) throw new Error(`no run: ${(await only(r)).last?.result}`);
      const run = await r.store.get(CHAT_TYPE, id);
      expect(run?.data).toMatchObject({ harness: "claude", model: "claude-a", effort: "claude-low" });
    } finally {
      f.views.close();
    }
  });

  test("a proposed edit sets and an empty value clears the agent; an approval applies only that", async () => {
    const r = await rig(PI_BOT);
    await ownerAdd(r);
    await propose(r, "edit", "--agent", "claude", "--model", "claude-a");
    await approve(r);
    expect(await only(r)).toMatchObject({ agent: "claude", model: "claude-a" });
    await r.act("bot-routine", "RT-0001", "bot/edit", { agent: "", model: "" });
    expect((await only(r)).agent).toBeUndefined();
    const object = await findRoutine(r.store, "default", "Morning");
    expect(object?.data.agent).toBeUndefined();
    const page = await createViews({ registry: r.registry, store: r.store, home: r.home, onLog: () => undefined }).section(
      "bot-routine:RT-0001",
      "routine",
      undefined,
      { full: true },
    );
    expect(page.markdown).toContain("Agent: the bot's agent");
  });
});

describe("what a bot chat is told (ADR 0030 D11)", () => {
  test("how to change a routine of its own bot, next to how to add one", async () => {
    const r = await rig({ reader: { harness: "pi" } });
    const chat = await r.open("reader");
    await r.say(chat, "hello");
    await r.reply(chat);
    const prompt = String(r.calls[0]?.params.prompt ?? "");
    expect(prompt).toContain("verb `schedule`, action `add`");
    expect(prompt).toContain(scheduleEditInstruction("reader"));
    expect(prompt).toContain("bot schedule reader edit <name> --model <model> --words <schedule in words>");
  });
});
