import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { allMessages, chatData, createChat, currentSession, unanswered } from "../src/index.ts";
import { cleanupRoots, firstPrompt, reply, rig } from "./support.ts";

afterAll(cleanupRoots);

describe("chat/reply", () => {
  test("answers the unanswered messages from the facts and keeps the session", async () => {
    const r = await rig(() => reply("hello back", "s-9"));
    const chat = await r.chat();
    await r.say(chat, "hello");
    const result = await r.round(chat);
    expect(result.result).toBe("done");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.params.prompt).toBe(firstPrompt(chat, "hello"));
    expect(r.calls[0]?.params.resumeSession).toBeUndefined();
    // The agent gets operad's tools of the home it runs in, not a shell command.
    expect(r.calls[0]?.params.operadTools).toEqual({ home: join(r.root, "home"), caller: `chat:${chat}` });
    expect(r.calls[0]?.params.cwd).toBe(r.root);
    // A repository chat does not load the owner's own agent settings.
    expect(r.calls[0]?.params.useOwnSettings).toBeUndefined();
    const messages = allMessages(r.store, chat);
    expect(messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "hello"],
      ["assistant", "hello back"],
    ]);
    expect(unanswered(messages)).toEqual([]);
    expect(chatData((await r.store.get("chat", chat))?.data ?? {}).session).toEqual({ fake: "s-9" });
  });

  test("a pi chat asks for pi's retry; another agent is not asked", async () => {
    const pi = await rig(() => reply("retried"), undefined, "pi");
    const chat = await pi.chat();
    await pi.say(chat, "ask");
    await pi.round(chat);
    expect(pi.calls[0]?.params.retry).toBe(true);

    const other = await rig(() => reply("plain"));
    const plain = await other.chat();
    await other.say(plain, "ask");
    await other.round(plain);
    expect("retry" in (other.calls[0]?.params ?? {})).toBe(false);
  });

  test("the reply fact keeps the step's three durations with the usage", async () => {
    const timings = { startToReadyMs: 480, readyToFirstMs: 1_200, totalMs: 4_800 };
    const r = await rig(() => ({
      result: "done",
      data: {
        finalMessage: "timed answer",
        sessionId: "s-timed",
        usage: { model: "a-model", costMicros: 25, costQuality: "exact" },
        timings,
      },
    }));
    const chat = await r.chat();
    await r.say(chat, "how long?");
    await r.round(chat);
    const messages = allMessages(r.store, chat);
    const answer = messages.find((message) => message.role === "assistant");
    expect(answer?.timings).toEqual(timings);
    expect(answer?.model).toBe("a-model");
    expect(answer?.costMicros).toBe(25);
  });

  test("a rerun after the reply was recorded does not answer twice", async () => {
    const r = await rig(() => reply("once"));
    const chat = await r.chat();
    await r.say(chat, "ask");
    await r.round(chat);
    const again = await r.round(chat);
    expect(again.result).toBe("done");
    expect(r.calls).toHaveLength(1);
    expect(allMessages(r.store, chat).filter((message) => message.role === "assistant")).toHaveLength(1);
  });

  test("a message that arrives during a reply is answered in the next round, on the same session", async () => {
    let arrived = "";
    const r = await rig(async () => {
      if (r.calls.length === 1) arrived = await r.say(chatId, "second");
      return reply(`answer ${r.calls.length}`, `s-${r.calls.length}`);
    });
    const chatId = await r.chat();
    await r.say(chatId, "first");
    const one = await r.round(chatId);
    expect(one.result).toBe("more");
    const two = await r.round(chatId);
    expect(two.result).toBe("done");
    expect(r.calls.map((call) => call.params.prompt)).toEqual([firstPrompt(chatId, "first"), "second"]);
    expect(r.calls[1]?.params.resumeSession).toBe("s-1");
    const messages = allMessages(r.store, chatId);
    const first = messages[0]?.id ?? "";
    expect(messages.filter((message) => message.role === "assistant").map((message) => message.replyTo)).toEqual([
      [first],
      [arrived],
    ]);
  });

  test("several unanswered messages go in one prompt, oldest first", async () => {
    const r = await rig(() => reply("ok"));
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.say(chat, "two");
    await r.round(chat);
    expect(r.calls[0]?.params.prompt).toBe(firstPrompt(chat, "one\n\n---\n\ntwo"));
  });

  test("the session after the last reply wins over a stale reference on the chat", async () => {
    const r = await rig(() => reply("ok", "fresh"));
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    const stored = await r.store.get("chat", chat);
    if (stored === undefined) throw new Error("no chat");
    await r.store.put("chat", chat, { ...stored.data, session: "stale" }, "test");
    const messages = allMessages(r.store, chat);
    expect(currentSession({ ...stored.data, session: "stale" } as never, messages)).toBe("fresh");
  });

  test("an agent that fails leaves the messages unanswered", async () => {
    const r = await rig(() => ({ result: "failed", data: { message: "boom" } }));
    const chat = await r.chat();
    await r.say(chat, "hi");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(unanswered(allMessages(r.store, chat))).toHaveLength(1);
  });

  test("an agent that is not loaded fails the round and says which", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    const stored = await r.store.get("chat", chat);
    if (stored === undefined) throw new Error("no chat");
    await r.store.put("chat", chat, { ...stored.data, harness: "absent" }, "test");
    await r.say(chat, "hi");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(result.data).toMatchObject({ message: 'the agent "absent" is not loaded' });
    expect(JSON.stringify(result.data)).not.toContain("the harness");
  });

  test("a question that ran out of grace ends the round as waiting and the answer resumes it", async () => {
    const r = await rig(async (ctx, call) => {
      if (call.params.askAnswer === undefined) {
        await ctx.ask({ prompt: "Proceed?", choices: ["yes", "no"], resume: "s-q" });
      }
      return reply("continued", "s-q");
    });
    const chat = await r.chat();
    await r.say(chat, "do it");
    const asker = {
      async ask() {
        return { kind: "timeout" as const, waitId: "w1", prompt: "Proceed?", choices: ["yes", "no"] };
      },
      async useGrant() {
        return false;
      },
    };
    const waiting = await r.round(chat, {}, asker);
    expect(waiting.result).toBe("waiting");
    expect(unanswered(allMessages(r.store, chat))).toHaveLength(1);
    const resumed = await r.round(chat, { resumeSession: "s-q", askAnswer: { prompt: "Proceed?", choice: "yes" } });
    expect(resumed.result).toBe("done");
    expect(r.calls[1]?.params.resumeSession).toBe("s-q");
    expect(r.calls[1]?.params.askAnswer).toEqual({ prompt: "Proceed?", choice: "yes" });
  });
});

describe("a question the chat's asker gave up on", () => {
  test("keeps the command the asker reports", async () => {
    const r = await rig(async (ctx) => {
      await ctx.ask({ prompt: "Signed in?", choices: ["yes", "no"], resume: "s-q" });
      return reply("continued", "s-q");
    });
    const chat = await r.chat();
    await r.say(chat, "do it");
    // The command is only in the outcome, so nothing but the outcome can carry it on.
    const waiting = await r.round(chat, {}, {
      async ask() {
        return { kind: "timeout" as const, waitId: "w1", prompt: "Signed in?", choices: ["yes", "no"], command: "tool auth login" };
      },
      async useGrant() {
        return false;
      },
    });
    expect(waiting.result).toBe("waiting");
    expect(waiting.data).toMatchObject({ waitId: "w1", command: "tool auth login" });
  });
});

describe("a chat that names a refresh step", () => {
  test("a reply fails, and never answers from the older copy, when that step is not loaded", async () => {
    const r = await rig(() => reply("never"));
    const chat = await createChat(
      r.store,
      { harness: "fake", cwd: r.root, title: "Refreshed", refresh: "nowhere/settings" },
      "test",
    );
    await r.say(chat, "hello");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(result.data).toMatchObject({ reason: "settings" });
    expect(r.calls).toHaveLength(0);
  });
});
