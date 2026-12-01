import { afterAll, describe, expect, test } from "bun:test";
import { Views, type HarnessModels, type PluginStepResult } from "@operad-io/engine";
import {
  AGENT_FACT,
  CHAT_TYPE,
  chatData,
  chatRef,
  commandOfFact,
  type Command,
} from "../src/index.ts";
import { cleanupRoots, fakeHarness, reply, rig, type Call } from "./support.ts";

afterAll(cleanupRoots);

const PI_MODELS = {
  list: ["p"],
  default: "p",
  windows: { p: 100_000 },
} as const;

const CLAUDE_MODELS = {
  list: ["c"],
  default: "c",
  windows: { c: 100_000 },
} as const;

const PI_EFFORTS = { list: ["low", "high"], default: "low", flag: "--effort" } as const;
const CLAUDE_EFFORTS = { list: ["low", "high"], default: "high", flag: "--effort" } as const;

type Rig = Awaited<ReturnType<typeof rig>>;

function claude(script: () => PluginStepResult, calls: Call[], models: HarnessModels = CLAUDE_MODELS) {
  return fakeHarness("claude", () => script(), calls, models, CLAUDE_EFFORTS);
}

async function act(r: Rig, chat: string, agent: string) {
  const object = await r.store.get(CHAT_TYPE, chat);
  if (object === undefined) throw new Error("no chat");
  return r.registry.runAction("chat/agent", { agent }, {
    object: { type: CHAT_TYPE, id: chat, data: object.data },
    actor: { via: "cli", id: "me" },
  });
}

async function offered(r: Rig, chat: string) {
  const views = new Views({ registry: r.registry, store: r.store, onLog: () => undefined });
  return (await views.get(`${CHAT_TYPE}:${chat}`)).actions.find((action) => action.name === "chat:agent");
}

async function send(r: Rig, chat: string, text: string) {
  const object = await r.store.get(CHAT_TYPE, chat);
  if (object === undefined) throw new Error("no chat");
  return r.registry.runAction("chat/send", { note: text }, {
    object: { type: CHAT_TYPE, id: chat, data: object.data },
    actor: { via: "cli", id: "me" },
  });
}

function changes(r: Rig, chat: string): readonly Readonly<Record<string, unknown>>[] {
  return r.store
    .facts({ type: CHAT_TYPE, id: chat })
    .facts.filter((fact) => fact.type === AGENT_FACT)
    .map((fact) => fact.data);
}

function lines(r: Rig, chat: string): readonly Command[] {
  return r.store
    .facts(chatRef(chat))
    .facts.map(commandOfFact)
    .filter((command): command is Command => command !== undefined);
}

describe("chat:agent", () => {
  test("/agent claude starts claude on the transcript of the pi session, and keeps pi's session reference", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(
      () => reply("pi answer", "p-1"),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    expect(r.calls[0]?.params.resumeSession).toBeUndefined();

    const command = await send(r, chat, "/agent claude");
    expect(String(command.value)).toContain("now uses agent claude");
    expect(lines(r, chat).at(-1)).toMatchObject({ command: "/agent claude", ok: true });

    await r.say(chat, "two");
    await r.round(chat);
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.params.resumeSession).toBeUndefined();
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("one");
    expect(prompt).toContain("pi answer");
    expect(prompt).toContain("two");
    expect(prompt.indexOf("one")).toBeLessThan(prompt.indexOf("pi answer"));
    expect(prompt.indexOf("pi answer")).toBeLessThan(prompt.indexOf("two"));

    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.harness).toBe("claude");
    expect(data.session).toEqual({ pi: "p-1", claude: "c-1" });
  });

  test("a transcript over half the new agent's window uses the /new brief instead", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(
      (_ctx, call) =>
        String(call.params.prompt).includes("Write a short brief")
          ? { result: "done", data: { finalMessage: "BRIEF", sessionId: "brief-1" } }
          : reply("pi answer", "p-1"),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls, { list: ["c"], default: "c", windows: { c: 20 } })],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");

    await r.say(chat, "two");
    await r.round(chat);
    // One call to pi resumes the old session for the brief, then claude starts fresh with it.
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBe("p-1");
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.params.resumeSession).toBeUndefined();
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("Brief of the earlier session");
    expect(prompt).toContain("BRIEF");
    expect(prompt).not.toContain("pi answer");
  });

  test("a closed chat does not offer it and refuses it; an unknown agent is refused", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat();
    await expect(act(r, chat, "nope")).rejects.toThrow(/nope/);

    await r.registry.runAction("chat/close", {}, {
      object: { type: CHAT_TYPE, id: chat, data: (await r.store.get(CHAT_TYPE, chat))?.data ?? {} },
      actor: { via: "cli", id: "me" },
    });
    expect(await offered(r, chat)).toBeUndefined();
    await expect(act(r, chat, "claude")).rejects.toThrow(/closed/);
  });

  test("a reply being written is not interrupted, and the change takes effect at the next reply", async () => {
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const claudeCalls: Call[] = [];
    const r = await rig(
      async () => {
        entered();
        await held;
        return reply("pi answer", "p-1");
      },
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    const round = r.round(chat);
    await started;
    await act(r, chat, "claude");
    release();
    // The running pi reply finishes on pi, untouched.
    expect(claudeCalls).toHaveLength(0);
    expect((await round).result).toBe("done");
    expect(r.calls).toHaveLength(1);
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).session).toEqual({ pi: "p-1" });

    await r.say(chat, "two");
    await r.round(chat);
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.params.resumeSession).toBeUndefined();
    expect(String(claudeCalls[0]?.params.prompt)).toContain("pi answer");
  });

  test("the model and effort go back to the new agent's defaults, and the fact names who, from and to", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("claude", () => ({ result: "done", data: { finalMessage: "claude", sessionId: "c-1" } }), claudeCalls, CLAUDE_MODELS, CLAUDE_EFFORTS),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await act(r, chat, "claude");
    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.harness).toBe("claude");
    expect(data.model).toBe("c");
    expect(data.effort).toBe("high");
    expect(data.effortDefault).toBe("high");
    expect(data.lastModel).toBeUndefined();
    expect(changes(r, chat)).toEqual([{ by: { via: "cli", id: "me" }, from: "pi", to: "claude" }]);
  });

  test("an agent that cannot carry the access level refuses at the start and names the level", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("claude", () => reply("claude", "c-1"), claudeCalls, CLAUDE_MODELS, CLAUDE_EFFORTS, {
        accessLevels: ["plan"],
      }),
    ]);
    const chat = await r.chat({ accessLevel: "edits", accessDefault: "edits" });
    await act(r, chat, "claude");
    await r.say(chat, "one");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(JSON.stringify(result.data)).toContain("edits");
    expect(claudeCalls).toHaveLength(0);
  });

  test("a chat stored with the old single session field still resumes it", async () => {
    const r = await rig(() => reply("ok", "new-session"), PI_MODELS, PI_EFFORTS, "pi");
    const chat = await r.chat();
    const stored = await r.store.get(CHAT_TYPE, chat);
    if (stored === undefined) throw new Error("no chat");
    await r.store.put(CHAT_TYPE, chat, { ...stored.data, session: "old-session" }, "test");
    await r.say(chat, "hello");
    await r.round(chat);
    expect(r.calls[0]?.params.resumeSession).toBe("old-session");
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).session).toEqual({ pi: "new-session" });
  });
});
