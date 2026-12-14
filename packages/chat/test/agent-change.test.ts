import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Views, definePlugin, type HarnessModels, type PluginStepResult } from "@operad-io/engine";
import {
  AGENT_FACT,
  CHAT_TYPE,
  chatData,
  chatRef,
  chatTooFull,
  commandOfFact,
  COMPACT_FACT,
  deliverResult,
  MESSAGE_FACT,
  NEW_FACT,
  readChat,
  runAgentOf,
  sessionHoldsPrivate,
  type Command,
  type Delivery,
} from "../src/index.ts";
import { cleanupRoots, fakeHarness, reply, rig, type Call, type Script } from "./support.ts";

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

function claude(script: Script, calls: Call[], models: HarnessModels = CLAUDE_MODELS) {
  return fakeHarness("claude", script, calls, models, CLAUDE_EFFORTS);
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

function refreshStep() {
  return definePlugin({
    name: "settings",
    kind: "domain",
    version: "0.0.0",
    steps: [
      {
        name: "refresh",
        results: ["done", "failed"],
        run(): PluginStepResult {
          return {
            result: "done",
            data: {
              cwd: "/tmp",
              access: {},
              skills: [],
              context: { text: "THE WHOLE STARTING TEXT", where: "WHERE THE CHAT IS NOW" },
            },
          };
        },
      },
    ],
  });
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
    expect(prompt).toContain("[Earlier conversation in this chat]");
    expect(prompt).toContain("Person:\none");
    expect(prompt).toContain("Assistant:\npi answer");
    expect(prompt).toContain("two");
    expect(prompt.indexOf("one")).toBeLessThan(prompt.indexOf("pi answer"));
    expect(prompt.indexOf("pi answer")).toBeLessThan(prompt.indexOf("two"));
    // The new message is the prompt's own message, not part of the transcript too.
    expect(prompt.split("two")).toHaveLength(2);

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
      [claude(() => reply("claude answer", "c-1"), claudeCalls, { list: ["c"], default: "c", windows: { c: 40 } })],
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

  test("a second change before the first reply keeps the history of the session in force", async () => {
    const claudeCalls: Call[] = [];
    const codexCalls: Call[] = [];
    const r = await rig(
      () => reply("pi answer", "p-1"),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [
        claude(() => reply("claude answer", "c-1"), claudeCalls),
        fakeHarness("codex", () => reply("codex answer", "x-1"), codexCalls, {
          list: ["x"],
          default: "x",
          windows: { x: 100_000 },
        }),
      ],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await act(r, chat, "codex");

    await r.say(chat, "two");
    await r.round(chat);
    expect(claudeCalls).toHaveLength(0);
    expect(codexCalls).toHaveLength(1);
    const prompt = String(codexCalls[0]?.params.prompt);
    expect(codexCalls[0]?.params.resumeSession).toBeUndefined();
    expect(prompt).toContain("Person:\none");
    expect(prompt).toContain("Assistant:\npi answer");
    expect(prompt).toContain("two");
  });

  test("the transcript follows the session's starting text instead of replacing it", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      refreshStep(),
      claude(() => reply("claude answer", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low", refresh: "settings/refresh" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);

    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt.indexOf("THE WHOLE STARTING TEXT")).toBeGreaterThanOrEqual(0);
    expect(prompt.indexOf("THE WHOLE STARTING TEXT")).toBeLessThan(prompt.indexOf("[Earlier conversation in this chat]"));
    expect(prompt.indexOf("[Earlier conversation in this chat]")).toBeLessThan(prompt.indexOf("two"));
  });

  test("a repository chat does not offer an agent that cannot carry its level", async () => {
    const radianCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("radian", () => reply("radian", "r-1"), radianCalls, PI_MODELS, undefined, {
        accessLevels: [],
      }),
    ]);
    const chat = await r.chat({ parent: "repo:app", accessLevel: "plan", accessDefault: "plan" });
    const action = await offered(r, chat);
    expect(action?.args?.properties?.agent?.enum).toEqual(["pi"]);
    await expect(act(r, chat, "radian")).rejects.toThrow(/not offered|not one of/);
    expect(radianCalls).toHaveLength(0);
  });

  test("a change to the current agent is a no-op", async () => {
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi");
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    const line = await act(r, chat, "pi");
    expect(String(line.value)).toContain("already uses agent pi");
    expect(changes(r, chat)).toEqual([]);
    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.model).toBe("p");
    expect(data.effort).toBe("low");
  });

  test("an answer after a change starts a new session instead of resuming the old agent's", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "answer");
    await r.round(chat, {
      resumeSession: "p-1",
      askAnswer: { prompt: "Maybe?", choice: "allow_once" },
    });
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.params.resumeSession).toBeUndefined();
    expect(claudeCalls[0]?.params.askAnswer).toBeUndefined();
    expect(String(claudeCalls[0]?.params.prompt)).toContain("Assistant:\npi answer");
  });

  test("a first reply that waits keeps its own session and answer when resumed", async () => {
    const claudeCalls: Call[] = [];
    let calls = 0;
    const claudePlugin = fakeHarness(
      "claude",
      () => {
        calls += 1;
        return calls === 1
          ? { result: "waiting", data: { sessionId: "c-wait", prompt: "Continue?" } }
          : reply("claude answer", "c-wait");
      },
      claudeCalls,
      CLAUDE_MODELS,
      CLAUDE_EFFORTS,
    );
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [claudePlugin]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    expect((await r.round(chat)).result).toBe("waiting");

    const answer = { prompt: "Continue?", choice: "yes" };
    const resumed = await r.round(chat, { resumeSession: "c-wait", askAnswer: answer });
    expect(resumed.result).toBe("done");
    expect(claudeCalls).toHaveLength(2);
    expect(claudeCalls[1]?.params.resumeSession).toBe("c-wait");
    expect(claudeCalls[1]?.params.askAnswer).toEqual(answer);
  });

  test("a legacy single session belongs to the agent that is leaving", async () => {
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), []),
    ]);
    const chat = await r.chat();
    const stored = await r.store.get(CHAT_TYPE, chat);
    if (stored === undefined) throw new Error("no chat");
    await r.store.put(CHAT_TYPE, chat, { ...stored.data, session: "old-session" }, "test");
    await act(r, chat, "claude");
    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.session).toEqual({ pi: "old-session" });
  });

  test("a later round of the same run records the agent that ran it", async () => {
    let chatId = "";
    const claudeCalls: Call[] = [];
    const r = await rig(
      async () => {
        await r.say(chatId, "second");
        return reply("pi answer", "p-1");
      },
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    chatId = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chatId, "one");
    const runId = "shared-run";
    const runOnce = async (): Promise<PluginStepResult> => {
      const object = await r.store.get(CHAT_TYPE, chatId);
      if (object === undefined) throw new Error("no chat");
      return r.registry.runStep("chat/reply", {}, {
        runId,
        object: { type: "chat", id: chatId, data: object.data },
        params: null,
        signal: new AbortController().signal,
      });
    };
    expect((await runOnce()).result).toBe("more");
    await act(r, chatId, "claude");
    expect((await runOnce()).result).toBe("done");
    expect(claudeCalls).toHaveLength(1);
    const facts = readChat(r.store, chatId).facts;
    expect(runAgentOf(facts, runId)).toBe("claude");
    expect(facts.filter((fact) => fact.type === "chat.run" && fact.data.runId === runId).map((fact) => fact.data.agent)).toEqual([
      "pi",
      "claude",
    ]);
  });

  test("an unseen routine result still reaches the new agent", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    const item: Delivery = {
      routine: "Morning news",
      runId: "R-0001",
      summary: "Three items; the first is about rates.",
      text: "Three items today.",
      from: { via: "bot", id: "Morning news" },
    };
    await deliverResult(
      { store: r.store, facts: { append: async (input) => r.store.append({ ...input, cause: "test" }) } },
      chat,
      item,
    );
    await act(r, chat, "claude");
    await r.say(chat, "about the news?");
    await r.round(chat);
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("[Routine results]");
    expect(prompt).toContain("Morning news, run R-0001: Three items; the first is about rates.");
  });

  test("a private message from before a change keeps the memory flush off", async () => {
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), []),
    ]);
    const chat = await r.chat();
    await r.store.append({ type: NEW_FACT, object: chatRef(chat), cause: "test", data: {} });
    await r.store.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      cause: "test",
      data: {
        id: "private-message",
        role: "user",
        from: { via: "cli", id: "me" },
        text: "not remembered",
        attachments: [],
        source: { kind: "cli", ref: null },
        private: true,
      },
    });
    await act(r, chat, "claude");
    const read = readChat(r.store, chat);
    expect(sessionHoldsPrivate(read.messages, read.facts)).toBe(true);
  });

  test("a long transcript is measured in tokens, not characters", async () => {
    const claudeCalls: Call[] = [];
    const long = "a".repeat(120_000);
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls, {
        list: ["c"],
        default: "c",
        windows: { c: 200_000 },
      }),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, long);
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);
    expect(r.calls).toHaveLength(1);
    expect(claudeCalls).toHaveLength(1);
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain(long);
    expect(prompt).not.toContain("Brief of the earlier session");
  });

  test("the context view is empty after a change until the next reply", async () => {
    const r = await rig(
      () => ({
        result: "done",
        data: { finalMessage: "pi answer", sessionId: "p-1", context: { used: 500, window: 100_000 } },
      }),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), [])],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    const views = new Views({ registry: r.registry, store: r.store, onLog: () => undefined });
    try {
      expect((await views.get(`${CHAT_TYPE}:${chat}`)).context?.used).toBe(500);
      await act(r, chat, "claude");
      expect((await views.get(`${CHAT_TYPE}:${chat}`)).context).toBeUndefined();
    } finally {
      views.close();
    }
  });

  test("a change of agent ends the too-full state of the earlier session", async () => {
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), []),
    ]);
    const chat = await r.chat();
    await r.store.append({
      type: COMPACT_FACT,
      object: chatRef(chat),
      cause: "test",
      data: { kind: "compacted", full: true },
    });
    expect(chatTooFull(readChat(r.store, chat).facts)).toBe(true);
    await act(r, chat, "claude");
    expect(chatTooFull(readChat(r.store, chat).facts)).toBe(false);
  });

  test("/new clears only the current agent's session reference and cursor", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    const piReply = readChat(r.store, chat).messages.findLast((message) => message.role === "assistant");
    if (piReply === undefined) throw new Error("no pi reply");
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);
    const claudeReply = readChat(r.store, chat).messages.findLast((message) => message.role === "assistant");
    if (claudeReply === undefined) throw new Error("no claude reply");
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).session).toEqual({
      pi: "p-1",
      claude: "c-1",
    });
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).cursor).toEqual({
      pi: piReply.id,
      claude: claudeReply.id,
    });
    await send(r, chat, "/new");
    const after = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(after.session).toEqual({ pi: "p-1" });
    expect(after.cursor).toEqual({ pi: piReply.id });
  });

  test("a message with only a file keeps its path in the handover transcript", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    const file = { path: join(r.root, "notes.pdf"), name: "notes.pdf", type: "application/pdf", size: 3 };
    await r.say(chat, "", [file]);
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "next");
    await r.round(chat);

    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("Person:\nAttached files:");
    expect(prompt).toContain(`- ${file.path} (notes.pdf, application/pdf, 3 B)`);
    expect(prompt).not.toContain("Person:\n\n");
  });

  test("a /new goal still gets its brief from the agent that left before a change", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(
      (_ctx, call) =>
        String(call.params.prompt).includes("Write a short brief")
          ? { result: "done", data: { finalMessage: "BRIEF", sessionId: "brief-1" } }
          : reply("pi answer", "p-1"),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await send(r, chat, "/new add docs");
    await act(r, chat, "claude");
    await r.say(chat, "go");
    await r.round(chat);

    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBe("p-1");
    expect(String(r.calls[1]?.params.prompt)).toContain("Goal: add docs");
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.params.resumeSession).toBeUndefined();
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("BRIEF");
    expect(prompt).toContain("Goal for this session: add docs");
  });

  test("a /new brief made before a change still reaches the new agent", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(
      (_ctx, call) =>
        String(call.params.prompt).includes("Write a short brief")
          ? { result: "done", data: { finalMessage: "BRIEF", sessionId: "brief-1" } }
          : reply("pi answer", "p-1"),
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await send(r, chat, "/new add docs");
    // The brief is made by a round with nothing to answer.
    expect((await r.round(chat)).result).toBe("done");
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBe("p-1");
    await act(r, chat, "claude");
    await r.say(chat, "go");
    await r.round(chat);

    expect(claudeCalls).toHaveLength(1);
    const prompt = String(claudeCalls[0]?.params.prompt);
    expect(prompt).toContain("BRIEF");
    expect(prompt).toContain("Goal for this session: add docs");
  });

  test("the transcript starts at the session in force after an earlier change had a reply", async () => {
    const claudeCalls: Call[] = [];
    const codexCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls),
      fakeHarness("codex", () => reply("codex answer", "x-1"), codexCalls, {
        list: ["x"],
        default: "x",
        windows: { x: 100_000 },
      }),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);
    await act(r, chat, "codex");
    await r.say(chat, "three");
    await r.round(chat);

    expect(codexCalls).toHaveLength(1);
    const prompt = String(codexCalls[0]?.params.prompt);
    expect(prompt).toContain("Person:\ntwo");
    expect(prompt).toContain("Assistant:\nclaude answer");
    expect(prompt).not.toContain("Person:\none");
    expect(prompt).not.toContain("pi answer");
  });

  test("a handover brief of an earlier change does not ride on a later change", async () => {
    const claudeCalls: Call[] = [];
    const codexCalls: Call[] = [];
    const long = "a ".repeat(2000).trim();
    let piCalls = 0;
    const r = await rig(
      (_ctx, call) => {
        piCalls += 1;
        return String(call.params.prompt).includes("Write a short brief")
          ? { result: "done", data: { finalMessage: "FIRST BRIEF", sessionId: "b-1" } }
          : reply("pi answer", "p-1");
      },
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [
        claude(() => reply("claude answer", "c-1"), claudeCalls, {
          list: ["c"],
          default: "c",
          windows: { c: 40 },
        }),
        fakeHarness("codex", () => reply("codex answer", "x-1"), codexCalls, {
          list: ["x"],
          default: "x",
          windows: { x: 100_000 },
        }),
      ],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, long);
    await r.round(chat);
    await act(r, chat, "claude");
    // The long pi session is handed over as a brief made by pi.
    expect((await r.round(chat)).result).toBe("done");
    expect(claudeCalls).toHaveLength(0);
    expect(piCalls).toBe(2);
    const briefLine = readChat(r.store, chat).entries.find((entry) => entry.toolName === "/agent");
    expect(briefLine).toMatchObject({ input: "claude", output: "FIRST BRIEF" });
    await act(r, chat, "codex");
    await r.say(chat, "next");
    await r.round(chat);

    expect(codexCalls).toHaveLength(1);
    const prompt = String(codexCalls[0]?.params.prompt);
    expect(prompt).toContain(long);
    expect(prompt).not.toContain("FIRST BRIEF");
  });

  test("a change to an agent with no one-time permission says a question can only be refused once", async () => {
    const radianCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("radian", () => reply("radian", "r-1"), radianCalls, PI_MODELS, undefined, {
        oneTimePermissions: false,
      }),
    ]);
    const chat = await r.chat();
    const line = await act(r, chat, "radian");
    expect(String(line.value)).toContain("now uses agent radian");
    expect(String(line.value)).toContain("refused once");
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

  test("an agent that cannot carry the chat's level is neither offered nor chosen", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("claude", () => reply("claude", "c-1"), claudeCalls, CLAUDE_MODELS, CLAUDE_EFFORTS, {
        accessLevels: ["plan"],
      }),
    ]);
    const chat = await r.chat({ accessLevel: "edits", accessDefault: "edits" });
    expect((await offered(r, chat))?.args?.properties?.agent?.enum).toEqual(["pi"]);
    await expect(act(r, chat, "claude")).rejects.toThrow(/not offered|not one of/);
    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.harness).toBe("pi");
    expect(claudeCalls).toHaveLength(0);
  });

  test("a bot chat offers only the agents that can carry its level, and one that gains the level joins", async () => {
    const grokCalls: Call[] = [];
    const r = await rig(() => reply("pi", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      fakeHarness("grok", () => reply("grok", "g-1"), grokCalls, PI_MODELS, PI_EFFORTS, {
        accessLevels: ["full"],
      }),
    ]);
    const chat = await r.chat({ accessLevel: "ask", accessDefault: "ask" });
    // A bot chat starts at `ask`; grok runs some calls without asking, so it
    // carries only `full` and is not offered below it (ADR 0022 D17).
    expect((await offered(r, chat))?.args?.properties?.agent?.enum).toEqual(["pi"]);
    await expect(act(r, chat, "grok")).rejects.toThrow(/not offered|not one of/);
    expect(grokCalls).toHaveLength(0);
    const full = await r.chat({ accessLevel: "full", accessDefault: "full" });
    expect((await offered(r, full))?.args?.properties?.agent?.enum).toEqual(["pi", "grok"]);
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

  test("switching back to pi resumes pi's own session with only the messages after its cursor", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    const piReply = readChat(r.store, chat).messages.findLast((message) => message.role === "assistant");
    if (piReply === undefined) throw new Error("no pi reply");
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).cursor).toEqual({ pi: piReply.id });

    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);
    const claudeReply = readChat(r.store, chat).messages.findLast((message) => message.role === "assistant");
    if (claudeReply === undefined) throw new Error("no claude reply");

    await act(r, chat, "pi");
    await r.say(chat, "three");
    expect((await r.round(chat)).result).toBe("done");

    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBe("p-1");
    const prompt = String(r.calls[1]?.params.prompt);
    expect(prompt).toContain("[Earlier conversation in this chat]");
    expect(prompt).toContain("Person:\ntwo");
    expect(prompt).toContain("Assistant:\nclaude answer");
    expect(prompt).toContain("three");
    expect(prompt).not.toContain("Person:\none");
    expect(prompt).not.toContain("pi answer");

    const data = chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {});
    expect(data.session).toEqual({ pi: "p-1", claude: "c-1" });
    const secondPiReply = readChat(r.store, chat).messages.findLast(
      (message) => message.role === "assistant" && message.from.via === "pi",
    );
    if (secondPiReply === undefined) throw new Error("no second pi reply");
    expect(data.cursor).toEqual({ pi: secondPiReply.id, claude: claudeReply.id });
  });

  test("a cursor gap over half the agent's window starts a new session instead", async () => {
    const claudeCalls: Call[] = [];
    const long = "a".repeat(200_001);
    let piCalls = 0;
    const r = await rig(
      () => {
        piCalls += 1;
        return reply("pi answer", `p-${piCalls}`);
      },
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [
        claude(
          (_ctx, call) =>
            String(call.params.prompt).includes("Write a short brief")
              ? { result: "done", data: { finalMessage: "BRIEF", sessionId: "c-1" } }
              : reply("claude answer", "c-1"),
          claudeCalls,
        ),
      ],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, long);
    await r.round(chat);

    await act(r, chat, "pi");
    await r.say(chat, "back");
    expect((await r.round(chat)).result).toBe("done");

    // pi does not resume its own session; claude writes the brief the new one starts with.
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBeUndefined();
    const prompt = String(r.calls[1]?.params.prompt);
    expect(prompt).toContain("Brief of the earlier session");
    expect(prompt).toContain("BRIEF");
    expect(prompt).not.toContain(long);
    expect(claudeCalls[1]?.params.resumeSession).toBe("c-1");
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).session).toEqual({ pi: "p-2", claude: "c-1" });
  });

  test("a session the harness cannot resume starts a new one", async () => {
    const claudeCalls: Call[] = [];
    let piCalls = 0;
    const r = await rig(
      (_ctx, call) => {
        piCalls += 1;
        return call.params.resumeSession === "p-1"
          ? { result: "failed", data: { reason: "session_missing", message: "No conversation found with session ID: p-1" } }
          : reply("pi answer", piCalls === 1 ? "p-1" : "p-2");
      },
      PI_MODELS,
      PI_EFFORTS,
      "pi",
      [claude(() => reply("claude answer", "c-1"), claudeCalls)],
    );
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);

    await act(r, chat, "pi");
    await r.say(chat, "three");
    expect((await r.round(chat)).result).toBe("more");
    expect((await r.round(chat)).result).toBe("done");

    expect(piCalls).toBe(3);
    expect(r.calls[1]?.params.resumeSession).toBe("p-1");
    expect(r.calls[2]?.params.resumeSession).toBeUndefined();
    const prompt = String(r.calls[2]?.params.prompt);
    expect(prompt).toContain("Person:\ntwo");
    expect(prompt).toContain("Assistant:\nclaude answer");
    expect(chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).session).toEqual({ pi: "p-2", claude: "c-1" });
  });

  test("a chat with no cursor starts a new session when the agent changes back", async () => {
    const claudeCalls: Call[] = [];
    const r = await rig(() => reply("pi answer", "p-1"), PI_MODELS, PI_EFFORTS, "pi", [
      claude(() => reply("claude answer", "c-1"), claudeCalls),
    ]);
    const chat = await r.chat({ model: "p", effort: "low", effortDefault: "low" });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, "claude");
    await r.say(chat, "two");
    await r.round(chat);

    // A chat switched before cursors existed: its session reference has no cursor.
    const stored = await r.store.get(CHAT_TYPE, chat);
    if (stored === undefined) throw new Error("no chat");
    const { cursor: _cursor, ...withoutCursor } = stored.data;
    await r.store.put(CHAT_TYPE, chat, withoutCursor, "test");

    await act(r, chat, "pi");
    await r.say(chat, "three");
    expect((await r.round(chat)).result).toBe("done");

    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]?.params.resumeSession).toBeUndefined();
    // The session in force is claude's, so only its stretch is handed over.
    const prompt = String(r.calls[1]?.params.prompt);
    expect(prompt).toContain("Person:\ntwo");
    expect(prompt).toContain("Assistant:\nclaude answer");
    expect(prompt).not.toContain("Person:\none");
    expect(prompt).not.toContain("pi answer");
  });
});
