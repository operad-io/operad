import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { definePlugin, MemoryPluginStore, PluginRegistry, type PluginStepResult, type ViewContext } from "@operad-io/engine";
import { stopAllKeptWorkers } from "@operad-io/engine/platform";
import { createClaudeHarnessPlugin } from "@operad-io/harness-claude";
import { assistant, result as claudeResult, systemInit } from "../../harness/claude/test/fake-claude.ts";
import { allEntries, chatRef, chatViews, createChat, createChatPlugin, MESSAGE_FACT, newMessageId } from "../src/index.ts";
import { cleanupRoots, rig, type Rig } from "./support.ts";

afterAll(cleanupRoots);

// The real claude worker, with a fake `claude` behind the SDK.
const CLAUDE_FAKE = fileURLToPath(new URL("../../harness/claude/test/fake-worker.ts", import.meta.url));

/** pi's own words, which name a command of its terminal program and files of its installation. */
const PI_TEXT =
  "No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key. See:\n  /home/plugins/node_modules/@earendil-works/pi-coding-agent/docs/providers.md";

const signedOut = (command: string): PluginStepResult => ({
  result: "failed",
  data: { reason: "model_error", message: PI_TEXT, signInCommand: command },
});

// Stands for the bot plugin's step, which reads the bot settings.
function botNames(answer: PluginStepResult, asked: unknown[]) {
  return definePlugin({
    name: "bot",
    kind: "domain",
    version: "0.0.0",
    steps: [
      {
        name: "login-target",
        results: ["done", "failed"],
        run: (_ctx, params) => {
          asked.push(params);
          return answer;
        },
      },
    ],
  });
}

const target = (bot?: string): PluginStepResult => ({ result: "done", data: bot === undefined ? {} : { bot } });

// A chat on the agent `fake`, and what the bot plugin answers when asked whom to log in.
async function signedOutRig(options: { readonly answer: PluginStepResult; readonly command?: string }) {
  const asked: unknown[] = [];
  const reply = () => signedOut(options.command ?? "fake auth login");
  const r = await rig(reply, undefined, undefined, "fake", [botNames(options.answer, asked)]);
  return Object.assign(r, { asked });
}

async function failedRound(r: Rig, parent?: string) {
  const chat = await r.chat(parent === undefined ? {} : { parent });
  await r.say(chat, "hello");
  const result = await r.round(chat);
  const entry = allEntries(r.store, chat).find((item) => item.kind === "failure");
  if (entry === undefined) throw new Error("no failure was recorded");
  return { chat, result, entry };
}

async function viewContext(r: Rig): Promise<ViewContext> {
  return {
    plugin: "chat",
    home: join(r.root, "home"),
    cwd: r.root,
    store: r.store,
    settings: {},
    secrets: { names: async () => [], get: async () => undefined, values: async () => [] },
  } as unknown as ViewContext;
}

describe("a reply whose agent is not signed in", () => {
  test("says in operad's words that the bot is not signed in and names bot:login", async () => {
    const r = await signedOutRig({ answer: target("work") });
    const { result, entry } = await failedRound(r, "bot:work");

    const line = 'The reply failed: bot "work" is not signed in to a model. Log in with `operad bot:login work`.';
    expect(entry.text).toBe(line);
    expect(entry.reason).toBe("not_signed_in");
    expect(result).toMatchObject({ result: "failed", data: { reason: "not_signed_in", message: line } });
    expect(entry.notSignedIn).toEqual({
      agent: "fake",
      command: "operad bot:login work",
      bot: "work",
      login: { action: "bot:login", id: "work" },
    });
    expect(r.asked).toEqual([{ agent: "fake", bot: "work" }]);
    expect(JSON.stringify(entry)).not.toContain("node_modules");
  });

  test("names the agent's own command for a bot whose agent operad cannot log in", async () => {
    const r = await signedOutRig({ answer: target(), command: "claude auth login" });
    const { entry } = await failedRound(r, "bot:work");

    expect(entry.text).toBe('The reply failed: bot "work" is not signed in to a model. Sign in with `claude auth login`.');
    expect(entry.notSignedIn).toEqual({ agent: "fake", command: "claude auth login", bot: "work" });
  });

  test("a chat with no bot logs in through the bot the bot plugin names", async () => {
    const r = await signedOutRig({ answer: target("default") });
    const { entry } = await failedRound(r);

    expect(entry.text).toBe(
      'The reply failed: the agent "fake" is not signed in to a model. Log in with `operad bot:login default`.',
    );
    expect(entry.notSignedIn?.bot).toBe("default");
    expect(r.asked).toEqual([{ agent: "fake" }]);
  });

  test("records the failure with the agent's command when the bot plugin cannot say", async () => {
    const r = await signedOutRig({ answer: { result: "failed", data: { message: "bad settings" } } });
    const { entry } = await failedRound(r, "bot:work");

    expect(entry.notSignedIn).toEqual({ agent: "fake", command: "fake auth login", bot: "work" });
  });

  test("the brief of /new says it in operad's words too", async () => {
    const r = await rig((_ctx, call) =>
      String(call.params.prompt).includes("Write a short brief")
        ? signedOut("fake auth login")
        : { result: "done", data: { finalMessage: "ok", sessionId: "s-1" } },
    );
    const chat = await r.chat();
    await r.say(chat, "hello");
    await r.round(chat);
    const object = await r.store.get("chat", chat);
    if (object === undefined) throw new Error("no chat");
    await r.registry.runAction("chat/send", { note: "/new ship it" }, {
      object: { type: "chat", id: chat, data: object.data },
      actor: { via: "cli", id: "me" },
    });
    await r.round(chat);

    const brief = allEntries(r.store, chat).find((item) => item.toolName === "/new");
    expect(brief?.error).toBe(
      'The reply failed: the agent "fake" is not signed in to a model. Sign in with `fake auth login`.',
    );
    expect(JSON.stringify(allEntries(r.store, chat))).not.toContain("node_modules");
  });

  test("offers no operad login without the bot plugin", async () => {
    const r = await rig(() => signedOut("fake auth login"));
    const { entry } = await failedRound(r);

    expect(entry.text).toBe('The reply failed: the agent "fake" is not signed in to a model. Sign in with `fake auth login`.');
    expect(entry.notSignedIn).toEqual({ agent: "fake", command: "fake auth login" });
  });

  test("keeps no half reply from the final message of a run that was not signed in", async () => {
    const r = await rig(() => ({
      result: "failed",
      data: { reason: "model_error", message: PI_TEXT, finalMessage: "Please run /login", signInCommand: "fake auth login" },
    }));
    const { chat } = await failedRound(r);

    expect(allEntries(r.store, chat).map((entry) => entry.kind)).toEqual(["failure"]);
  });

  test("a signed-out claude chat shows only operad's line, and keeps what was said before it", async () => {
    const home = mkdtempSync(join(tmpdir(), "chat-signed-out-"));
    const refusal = "Not logged in · Please run /login";
    const script = {
      steps: [
        { say: systemInit() },
        { say: assistant("m1", "I will look.") },
        { say: { ...assistant("m2", refusal), error: "authentication_failed" } },
        { say: claudeResult({ is_error: true, result: refusal }) },
      ],
    };
    const before = { script: process.env["FAKE_SCRIPT"], record: process.env["FAKE_RECORD"] };
    process.env["FAKE_SCRIPT"] = JSON.stringify(script);
    // Another file's record path may be left over, in a directory that is gone.
    delete process.env["FAKE_RECORD"];
    try {
      const store = new MemoryPluginStore({ root: join(home, "store") });
      const registry = new PluginRegistry(
        [createChatPlugin(), createClaudeHarnessPlugin({ command: process.execPath, args: [CLAUDE_FAKE] })],
        { home, cwd: home, store, onLog: () => undefined },
      );
      const chat = await createChat(store, { harness: "claude", cwd: home, title: "Signed out" }, "test");
      await store.append({
        type: MESSAGE_FACT,
        object: chatRef(chat),
        cause: "test",
        data: {
          id: newMessageId(),
          role: "user",
          from: { via: "cli", id: "tester" },
          text: "hello",
          attachments: [],
          source: { kind: "cli", ref: null },
        },
      });
      const object = await store.get("chat", chat);
      if (object === undefined) throw new Error("no chat");
      await registry.runStep("chat/reply", {}, {
        runId: "run-1",
        object: { type: "chat", id: chat, data: object.data },
        params: null,
        signal: new AbortController().signal,
      });

      expect(allEntries(store, chat).map((entry) => [entry.kind, entry.text])).toEqual([
        ["text", "I will look."],
        ["failure", 'The reply failed: the agent "claude" is not signed in to a model. Sign in with `claude auth login`.'],
      ]);
      const ctx = {
        plugin: "chat",
        home,
        cwd: home,
        store,
        settings: {},
        secrets: { names: async () => [], get: async () => undefined, values: async () => [] },
      } as unknown as ViewContext;
      const section = await chatViews.load(ctx, object, "transcript", {});
      expect(section.markdown).toContain("I will look.");
      expect(JSON.stringify(section)).not.toContain("/login");
    } finally {
      if (before.script === undefined) delete process.env["FAKE_SCRIPT"];
      else process.env["FAKE_SCRIPT"] = before.script;
      if (before.record !== undefined) process.env["FAKE_RECORD"] = before.record;
      await stopAllKeptWorkers({ home }).catch(() => undefined);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("another failure keeps the agent's text and carries no sign-in record", async () => {
    const r = await rig(() => ({ result: "failed", data: { reason: "model_error", message: "429: usage limit reached" } }));
    const { chat, result, entry } = await failedRound(r);

    expect(entry.text).toBe("The reply failed: 429: usage limit reached");
    expect(entry.reason).toBe("model_error");
    expect(entry.notSignedIn).toBeUndefined();
    expect(result.data).toEqual({ reason: "model_error", message: "429: usage limit reached" });
    const object = await r.store.get("chat", chat);
    if (object === undefined) throw new Error("no chat");
    const section = await chatViews.load(await viewContext(r), object, "transcript", {});
    expect(section.data).not.toHaveProperty("failures");
  });

  test("the transcript names the failure for the replies a read carries", async () => {
    const r = await signedOutRig({ answer: target("default") });
    const { chat, entry } = await failedRound(r, "bot:default");
    const object = await r.store.get("chat", chat);
    if (object === undefined) throw new Error("no chat");
    const ctx = await viewContext(r);
    const failure = {
      runId: entry.runId,
      at: entry.at,
      reason: "not_signed_in",
      agent: "fake",
      command: "operad bot:login default",
      bot: "default",
      login: { action: "bot:login", id: "default" },
    };

    const page = await chatViews.load(ctx, object, "transcript", {});
    expect(page.data?.failures).toEqual([failure]);
    const later = await chatViews.load(ctx, object, "transcript", { after: page.mark ?? "" });
    expect(later.data).not.toHaveProperty("failures");
  });
});
