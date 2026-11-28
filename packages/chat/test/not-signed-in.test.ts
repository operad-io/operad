import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { definePlugin, type PluginStepResult, type ViewContext } from "@operad-io/engine";
import { allEntries, chatViews } from "../src/index.ts";
import { cleanupRoots, rig, type Rig } from "./support.ts";

afterAll(cleanupRoots);

/** pi's own words, which name a command of its terminal program and files of its installation. */
const PI_TEXT =
  "No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key. See:\n  /home/plugins/node_modules/@earendil-works/pi-coding-agent/docs/providers.md";

const signedOut = (command: string): PluginStepResult => ({
  result: "failed",
  data: { reason: "model_error", message: PI_TEXT, signInCommand: command },
});

/** A plugin that declares one step, standing for a login operad can run. */
function declares(name: string, step: string) {
  return definePlugin({
    name,
    kind: "domain",
    version: "0.0.0",
    steps: [{ name: step, results: ["done"], run: () => ({ result: "done" }) }],
  });
}

/** A chat on the agent `fake`, which operad can log in when `login` says so. */
async function signedOutRig(options: { readonly login: boolean; readonly command?: string }): Promise<Rig> {
  const plugins = options.login ? [declares("bot", "login")] : [];
  const answer = () => signedOut(options.command ?? "fake auth login");
  return rig(answer, undefined, undefined, "fake", plugins, undefined, undefined, options.login);
}

async function bot(r: Rig, name: string, data: Record<string, unknown> = { harness: "fake" }): Promise<void> {
  await r.store.put("bot", name, { name, removed: false, ...data }, "test");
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
    const r = await signedOutRig({ login: true });
    await bot(r, "default");
    await bot(r, "work");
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
    expect(JSON.stringify(entry)).not.toContain("node_modules");
  });

  test("names the agent's own command for a bot whose agent operad cannot log in", async () => {
    const r = await signedOutRig({ login: false, command: "claude auth login" });
    await bot(r, "work");
    const { entry } = await failedRound(r, "bot:work");

    expect(entry.text).toBe('The reply failed: bot "work" is not signed in to a model. Sign in with `claude auth login`.');
    expect(entry.notSignedIn).toEqual({ agent: "fake", command: "claude auth login", bot: "work" });
  });

  test("a chat with no bot logs in through default, else the first bot of its agent", async () => {
    const r = await signedOutRig({ login: true });
    await bot(r, "alpha");
    await bot(r, "default");
    const first = await failedRound(r);
    expect(first.entry.text).toBe(
      'The reply failed: the agent "fake" is not signed in to a model. Log in with `operad bot:login default`.',
    );
    expect(first.entry.notSignedIn?.login).toEqual({ action: "bot:login", id: "default" });

    await bot(r, "default", { harness: "other" });
    await bot(r, "beta");
    expect((await failedRound(r)).entry.notSignedIn?.bot).toBe("alpha");
  });

  test("passes over a removed bot and one of another agent, and takes one that names none", async () => {
    const r = await signedOutRig({ login: true });
    await bot(r, "work", { harness: "other" });
    await bot(r, "default", { harness: "fake", removed: true });
    const none = await failedRound(r, "bot:work");
    expect(none.entry.notSignedIn).toEqual({ agent: "fake", command: "fake auth login", bot: "work" });

    await bot(r, "zed", { harness: null });
    const unnamed = await failedRound(r, "bot:work");
    expect(unnamed.entry.text).toBe(
      'The reply failed: bot "work" is not signed in to a model. Log in with `operad bot:login zed`.',
    );
  });

  test("offers no operad login without the bot plugin", async () => {
    const r = await rig(() => signedOut("fake auth login"));
    await bot(r, "default");
    const { entry } = await failedRound(r);

    expect(entry.text).toBe('The reply failed: the agent "fake" is not signed in to a model. Sign in with `fake auth login`.');
    expect(entry.notSignedIn).toEqual({ agent: "fake", command: "fake auth login" });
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
    const r = await signedOutRig({ login: true });
    await bot(r, "default");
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
