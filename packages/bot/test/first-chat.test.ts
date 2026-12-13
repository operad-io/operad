/**
 * The default bot's identity and its first chat (ADR 0030 D17 and D18): the bot
 * opens Setup Operad Bot itself, once, and what is answered is remembered.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_TYPE, attachInstruction, chatData, createChatPlugin, queuedOf, readChat, unanswered } from "@operad-io/chat";
import {
  Kernel,
  PluginRegistry,
  Runner,
  SqlitePluginStore,
  createPluginLogger,
  Views,
  definePlugin,
  isRecord,
  loadTriggerRules,
  openLog,
  recordAnswer,
  SQLITE_FILE_NAME,
  type AskQuestionAnswer,
  type PluginStepResult,
  type SourceContext,
  type StepContext,
  type TriggerEvent,
} from "@operad-io/engine";
import {
  BotGuideSource,
  assistantDescription,
  createBotPlugin,
  guideOver,
  scheduledChatContext,
  syncBots,
} from "../src/index.ts";
import { writePlugins } from "./support.ts";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const TEMPLATE = "# Instructions\n\nA person's long-standing instructions to this bot.\n";

const FORM = [
  { id: "q1", text: "What would you like to call me?", choices: [{ label: "Operad Bot" }], freeText: true },
  { id: "q2", text: "What should I call you?", freeText: true },
];

interface Script {
  signedIn: boolean | undefined;
  fail: boolean;
  readonly prompts: string[];
  answers: readonly AskQuestionAnswer[] | undefined;
}

/**
 * A harness that plays the guide: it asks the form and does what the guide says
 * with the answers, with the same command and file an agent would use.
 */
function agent(
  script: Script,
  command: (chat: string, input: string) => Promise<void>,
  name = "agent",
  signedIn: () => boolean | undefined = () => script.signedIn,
) {
  return definePlugin({
    name,
    kind: "harness",
    version: "0.0.0",
    capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
    models: { list: [`${name}/a`], default: `${name}/a` },
    efforts: name === "claude" ? { list: ["claude-effort"], default: "claude-effort" } : { list: [], default: null },
    signedIn: async () => signedIn(),
    steps: [
      {
        name: "agent",
        resumable: true,
        results: ["done", "failed", "interrupted", "waiting"],
        async run(ctx: StepContext, params: unknown): Promise<PluginStepResult> {
          const given = isRecord(params) ? params : {};
          const prompt = String(given.prompt ?? "");
          script.prompts.push(prompt);
          if (script.fail) return { result: "failed", data: { message: "the model failed" } };
          if (!prompt.includes("you speak first")) return { result: "done", data: { finalMessage: "ok", sessionId: "s-1" } };
          const answer = await ctx.ask({ prompt: "Two questions", questions: FORM, graceSecs: 600 });
          script.answers = answer.answers;
          const [name, you] = FORM.map((question) => answer.answers?.find((item) => item.id === question.id));
          const botName = name?.text ?? name?.choices?.[0];
          const chat = ctx.object?.id ?? "";
          if (botName !== undefined && botName !== "Operad Bot") await command(chat, JSON.stringify({ speaker: botName }));
          if (you?.text !== undefined) {
            const path = join(String(given.cwd), "memory", "instructions.md");
            writeFileSync(path, `${readFileSync(path, "utf8")}- Call me ${you.text}.\n`);
          }
          return { result: "done", data: { finalMessage: "Nice to meet you.", sessionId: "s-1" } };
        },
      },
    ],
  });
}

/** `piAndClaude`: instead of the one agent, a signed-out `pi` loaded before a signed-in `claude`. */
async function world(bots: Record<string, unknown> = {}, piAndClaude = false) {
  const root = await mkdtemp(join(tmpdir(), "bot-first-"));
  roots.push(root);
  const home = join(root, "home");
  const storeRoot = join(root, "store");
  mkdirSync(storeRoot, { recursive: true });
  // As a new home has it: the memory plugin is on, so the bot has its instructions file.
  writePlugins(home, { bot: { settings: { bots } }, memory: {} });
  const store = new SqlitePluginStore({ root: storeRoot });
  const log = openLog({ path: join(storeRoot, SQLITE_FILE_NAME), follow: false });
  const script: Script = { signedIn: true, fail: false, prompts: [], answers: undefined };
  let kernel: Kernel | undefined;
  const runs: Promise<unknown>[] = [];
  const driven = new Set<string>();
  const drive = async (): Promise<void> => {
    for (const run of await log.runs()) {
      if (driven.has(run.runId) || run.object === undefined) continue;
      driven.add(run.runId);
      const found = registry.flow(run.flow);
      const [type, id] = run.object.split(":");
      if (found === undefined || type === undefined || id === undefined) throw new Error(`cannot drive ${run.flow}`);
      runs.push(
        new Runner({ log, flow: found.flow, runId: run.runId, registry, lockRoot: join(root, "locks"), object: { type, id } }).run(),
      );
    }
  };
  const command = async (chat: string, input: string): Promise<void> => {
    await registry.runCommand(["bot", "setting", "default"], { cwd: root, input, caller: `chat:${chat}` });
  };
  const agents = piAndClaude
    ? [agent(script, command, "pi", () => false), agent(script, command, "claude")]
    : [agent(script, command)];
  const registry: PluginRegistry = new PluginRegistry([createChatPlugin(), createBotPlugin(), ...agents], {
    home,
    cwd: root,
    store,
    storeRoot,
    settings: { bot: { bots } },
    onLog: () => undefined,
    onAnswer: async (runId, choice, note, actor) => {
      await recordAnswer({ log, runId, choice, ...(note === undefined ? {} : { note }), actor });
    },
    onEvent: async (event: TriggerEvent) => {
      await kernel?.receive(event);
      await drive();
    },
  });
  const rules = await loadTriggerRules({ home, registry, onLog: () => undefined });
  const views = new Views({ registry, store, log, home, cwd: root, onLog: () => undefined, follow: false });
  kernel = new Kernel({ log, registry, home, storeRoot, rules, client: views, onLog: () => undefined });
  await syncBots(store, home, { bots: {} });
  const source: SourceContext = {
    plugin: "bot",
    home,
    cwd: root,
    store,
    facts: { append: (input) => store.append({ ...input, cause: input.cause ?? "source:bot" }) },
    logger: createPluginLogger(storeRoot, "bot", "source"),
    signal: new AbortController().signal,
    settings: { bots: {} },
    secrets: { names: async () => [], get: async () => undefined, values: async () => [] } as unknown as SourceContext["secrets"],
    rules,
    clock: () => Date.now(),
    harnesses: ["agent"],
    harnessCapabilities: () => ({ accessLevels: ["plan", "ask", "edits", "full"] }),
    signedIn: (name) => registry.signedInFor(name),
    setup: registry.setupReader(),
    emit: async (event) => {
      await kernel?.receive({ source: event.source ?? "bot", type: event.type, key: event.key, hops: 0, ...(event.object === undefined ? {} : { object: event.object }) });
      await drive();
    },
    client: views,
  };
  const chats = async () => (await store.list(CHAT_TYPE)).objects;
  const instructions = join(home, "bot", "default", "memory", "instructions.md");
  return {
    root,
    home,
    store,
    registry,
    views,
    script,
    source,
    chats,
    instructions,
    guide: () => new BotGuideSource(source),
    /** Every started run has ended or waits for a person who has not answered in the grace. */
    settle: async () => {
      await Promise.all(runs);
    },
    /** The form, once the run that asks it has put it in Pending. */
    async form() {
      const deadline = AbortSignal.timeout(20_000);
      while (!deadline.aborted) {
        const found = (await views.pending()).find((item) => item.questions !== undefined);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      throw new Error("no form is pending");
    },
    async open(args: Record<string, unknown> = {}): Promise<string> {
      const run = await views.act("bot:chat", "bot:default", { args, actor: { via: "ios", id: "me" } });
      return String(run.opens).slice("chat:".length);
    },
    async close() {
      views.close();
      await log.close();
      store.close();
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

async function answerForm(w: World, answers: readonly AskQuestionAnswer[]): Promise<void> {
  const item = await w.form();
  await w.views.answer({ runId: item.runId ?? "", waitId: item.waitId ?? "", choice: undefined, answers, actor: { via: "ios", id: "me" } });
  await w.settle();
}

/** Runs `body` on a computer whose locale is `locale`. */
async function inLocale(locale: string, body: () => Promise<void>): Promise<void> {
  const before = process.env.LC_ALL;
  process.env.LC_ALL = locale;
  try {
    await body();
  } finally {
    if (before === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = before;
  }
}

/** Runs `body` with no locale variable set. */
async function withoutLocale(body: () => Promise<void>): Promise<void> {
  const before = [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG];
  delete process.env.LC_ALL;
  delete process.env.LC_MESSAGES;
  delete process.env.LANG;
  try {
    await body();
  } finally {
    if (before[0] !== undefined) process.env.LC_ALL = before[0];
    if (before[1] !== undefined) process.env.LC_MESSAGES = before[1];
    if (before[2] !== undefined) process.env.LANG = before[2];
  }
}

const SKIPPED: readonly AskQuestionAnswer[] = [{ id: "q1", skipped: true }, { id: "q2", skipped: true }];

describe("the assistant description (ADR 0030 D17)", () => {
  test("a chat's starting text says who the bot is, under its speaker, and writes no file", () => {
    expect(scheduledChatContext("C-1").text.startsWith(assistantDescription("Operad Bot"))).toBe(true);
    // The chat plugin names its own agent-only command (ADR 0027 D10).
    expect(scheduledChatContext("C-1").text).toContain(attachInstruction("C-1"));
    expect(scheduledChatContext("C-1", "Ada").text).toContain("You are Ada, my personal assistant");
    for (const able of ["reminders", "read links", "keep notes", "Telegram", "dev flow", "memory/instructions.md"]) {
      expect(assistantDescription("Operad Bot")).toContain(able);
    }
  });

  test("a chat's first message says where the docs are, which page answers what, and to read before guessing", async () => {
    const w = await world();
    await w.open({ message: "hello" });
    await w.settle();
    const first = w.script.prompts[0] ?? "";
    expect(first).toContain("call the operad `read` tool with `operad-docs:<page>`");
    expect(first).toContain("Before you guess a command or a setting, or search files for how operad works, read the page");
    for (const entry of [
      "routines and schedules `chats-and-bots.md#routines`",
      "bot settings and proposals `chats-and-bots.md#bot-objects-and-proposals`",
      "bot commands `chats-and-bots.md#bot-commands`",
      "access `access.md`",
      "memory and wiki `memory.md`",
      "dev flow `dev.md`",
      "Telegram `telegram.md`",
      "configuration `config.md`",
      "anything else `index.md`",
    ]) {
      expect(first).toContain(entry);
    }
    await w.close();
  });

  test("a bot with a speaker is described under it", async () => {
    const w = await world({ default: { speaker: "Ada" } });
    const chat = await w.open({ message: "hello" });
    await w.settle();
    expect(chat).toBe("C-0001");
    expect(w.script.prompts[0]).toContain("You are Ada, my personal assistant");
    await w.close();
  });
});

describe("Setup Operad Bot in the first chat (ADR 0030 D18)", () => {
  test("a new home's default bot opens its first chat with the form, and no message of the person's", async () => {
    const w = await world();
    await w.guide().poll();
    const item = await w.form();
    const [chat, ...others] = await w.chats();
    expect(others).toEqual([]);
    expect(item.object).toBe(`chat:${chat?.id}`);
    expect(item.questions?.map((question) => question.text)).toEqual(["What would you like to call me?", "What should I call you?"]);
    expect(queuedOf(chat?.data.queued)).toEqual([]);
    const prompt = w.script.prompts[0] ?? "";
    expect(prompt).toContain("Setup Operad Bot. What the plugin's own check finds missing now:");
    expect(prompt).toContain("- name: the bot's name is not decided");
    expect(prompt).toContain("- instructions: the bot has no instructions from you yet");
    expect(prompt).toContain("argument `default`");
    const transcript = await w.views.section(`chat:${chat?.id}`, "transcript");
    expect(transcript.markdown).not.toContain("**you**");
    expect(JSON.stringify(transcript.data ?? {})).not.toContain("you speak first");
    expect(await guideOver(w.store)).toBe(false);
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("a bot with no speaker takes the chat plugin's speaker for its name check", async () => {
    const w = await world();
    writePlugins(w.home, { bot: { settings: { bots: {} } }, memory: {}, chat: { settings: { speaker: "Ada" } } });
    const missing = (await w.registry.setupReader().get("bot"))?.missing ?? [];
    expect(missing.map((item) => item.name)).not.toContain("name");
    await w.close();
  });

  for (const [locale, title, language] of [
    ["en_US.UTF-8", "Setup Operad Bot", "English"],
    ["zh_CN.UTF-8", "设置 Operad Bot", "Chinese"],
  ] as const) {
    test(`on a ${language} computer the chat is titled ${title} and the agent is told the language`, async () => {
      await inLocale(locale, async () => {
        const w = await world();
        await w.guide().poll();
        await w.form();
        expect((await w.chats()).map((chat) => chat.data.title)).toEqual([title]);
        expect(w.script.prompts[0]).toContain(`This computer's language is ${language};`);
        await answerForm(w, SKIPPED);
        await w.close();
      });
    });
  }

  test("a chat opened with the guide's older Chinese title keeps it and is the one the guide opens", async () => {
    const w = await world();
    const opened = await w.open({ title: "配置 Operad Bot" });
    await w.settle();
    await w.guide().poll();
    const chats = await w.chats();
    expect(chats.map((chat) => chat.id)).toEqual([opened]);
    expect(chats.map((chat) => chat.data.title)).toEqual(["配置 Operad Bot"]);
    expect(readChat(w.store, opened).messages.map((message) => message.hidden)).toContain(true);
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("a computer that names no language is not called English", async () => {
    await withoutLocale(async () => {
      const w = await world();
      await w.guide().poll();
      await w.form();
      const prompt = w.script.prompts[0] ?? "";
      expect(prompt).not.toContain("This computer's language is");
      expect(prompt).toContain("Ask in the language I first write to you in.");
      await answerForm(w, SKIPPED);
      await w.close();
    });
  });

  test("a routine's runs are not the bot having replied: the guide still opens", async () => {
    const w = await world();
    // A run of a routine, as the bot's own source starts one, with its reply.
    const opened = await w.views.act("bot:chat", "bot:default", {
      args: { message: "read the news" },
      actor: { via: "bot", id: "news" },
    });
    await w.settle();
    const run = String(opened.opens).slice("chat:".length);
    expect(readChat(w.store, run).messages.map((message) => message.role)).toContain("assistant");

    // The look sends the message before it ends.
    await w.guide().poll();
    const chats = (await w.chats()).filter((chat) => chat.id !== run);
    expect(chats).toHaveLength(1);
    expect(readChat(w.store, chats[0]?.id ?? "").messages[0]?.hidden).toBe(true);
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("answering writes instructions.md under what it holds and proposes the new name in the chat; approving renames the speaker", async () => {
    const w = await world();
    await w.guide().poll();
    await w.form();
    expect(readFileSync(w.instructions, "utf8")).toBe(TEMPLATE);
    await answerForm(w, [{ id: "q1", text: "Ada" }, { id: "q2", text: "Hai" }]);
    expect(readFileSync(w.instructions, "utf8")).toBe(`${TEMPLATE}- Call me Hai.\n`);

    const chat = (await w.chats())[0]?.id ?? "";
    const proposal = (await w.views.pending()).find((item) => item.covers?.includes(`chat:${chat}`));
    expect(proposal?.object?.startsWith("bot-proposal:")).toBe(true);
    const before = await w.views.section(`chat:${chat}`, "transcript");
    expect(before.markdown).toContain("**Operad Bot**");
    expect((before.data?.pending as readonly unknown[]).length).toBe(1);
    await w.views.act("bot:approve", proposal?.object ?? "", { actor: { via: "ios", id: "me" } });
    const after = await w.views.section(`chat:${chat}`, "transcript");
    expect(after.markdown).toContain("**Ada**");
    expect(after.markdown).not.toContain("**Operad Bot**");
    await w.close();
  });

  test("the default name proposes nothing", async () => {
    const w = await world();
    await w.guide().poll();
    await answerForm(w, [{ id: "q1", choices: ["Operad Bot"] }, { id: "q2", skipped: true }]);
    expect(await w.views.pending()).toEqual([]);
    expect(readFileSync(w.instructions, "utf8")).toBe(TEMPLATE);
    await w.close();
  });

  test("skipping is done: no other chat starts the guide, and the check finds nothing missing", async () => {
    const w = await world();
    await w.guide().poll();
    await answerForm(w, SKIPPED);
    expect(await guideOver(w.store)).toBe(true);
    expect((await w.registry.setupReader().get("bot"))?.missing).toEqual([]);

    const second = await w.open();
    // A new source, as after a restart of serve.
    await w.guide().poll();
    await w.settle();
    expect(readChat(w.store, second).messages).toEqual([]);
    expect(w.script.prompts).toHaveLength(1);
    await w.close();
  });

  test("while the form waits, a second chat and a restart start nothing", async () => {
    const w = await world();
    await w.guide().poll();
    await w.form();
    const second = await w.open();
    await w.guide().poll();
    expect(readChat(w.store, second).messages).toEqual([]);
    const first = (await w.chats()).find((chat) => chat.id !== second)?.id ?? "";
    expect(readChat(w.store, first).messages).toHaveLength(1);
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("closing the chat dismisses the guide", async () => {
    const w = await world();
    w.script.fail = true;
    await w.guide().poll();
    await w.settle();
    const chat = (await w.chats())[0]?.id ?? "";
    // A failed reply is not an answer: the guide waits for the person's next message.
    const read = readChat(w.store, chat);
    expect(unanswered(read.messages, read.facts)).toHaveLength(1);
    expect(await guideOver(w.store)).toBe(false);
    await w.views.act("chat:close", `chat:${chat}`, { actor: { via: "ios", id: "me" }, yes: true });
    expect(await guideOver(w.store)).toBe(true);
    await w.guide().poll();
    expect(await w.chats()).toHaveLength(1);
    await w.close();
  });

  test("it waits for the agent to say it is signed in, then uses the chat the person already wrote in", async () => {
    const w = await world();
    const source = w.guide();
    for (const signedIn of [false, undefined]) {
      w.script.signedIn = signedIn;
      await source.poll();
      expect(await w.chats()).toEqual([]);
    }
    w.script.fail = true;
    const chat = await w.open({ message: "remind me tomorrow" });
    await w.settle();
    w.script.fail = false;
    w.script.signedIn = true;
    await source.poll();
    await w.form();
    expect((await w.chats()).map((item) => item.id)).toEqual([chat]);
    expect(w.script.prompts.at(-1)).toContain("remind me tomorrow");
    expect(w.script.prompts.at(-1)).toContain("you speak first");
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("a home whose bot has already replied gets no opening", async () => {
    const w = await world();
    await w.open({ message: "hello" });
    await w.settle();
    // The look sends the message before it ends, so there is nothing more to wait for.
    await w.guide().poll();
    const [chat, ...others] = await w.chats();
    expect(others).toEqual([]);
    expect(readChat(w.store, chat?.id ?? "").messages.filter((message) => message.hidden === true)).toEqual([]);
    await w.close();
  });

  test("a chat recorded before its message was sent gets the message once", async () => {
    const w = await world();
    const chat = await w.open();
    const bot = await w.store.get("bot", "default");
    await w.store.put("bot", "default", { ...bot?.data, guide: { chat } }, "test");
    await w.guide().poll();
    await w.guide().poll();
    await answerForm(w, SKIPPED);
    expect((await w.chats()).map((item) => item.id)).toEqual([chat]);
    expect(readChat(w.store, chat).messages.filter((message) => message.hidden === true)).toHaveLength(1);
    // Reading the settings again keeps the record.
    await syncBots(w.store, w.home, { bots: {} });
    expect((await w.store.get("bot", "default"))?.data.guide).toEqual({ chat, sent: true });
    await w.close();
  });

  test("an opening whose event failed is routed at the next look, without a second message", async () => {
    const w = await world();
    const emit = w.source.emit;
    w.source.emit = async () => {
      throw new Error("no route");
    };
    await w.guide().poll();
    const chat = (await w.chats())[0]?.id ?? "";
    expect(readChat(w.store, chat).messages.filter((message) => message.hidden === true)).toHaveLength(1);
    expect(w.script.prompts).toHaveLength(0);

    w.source.emit = emit;
    await w.guide().poll();
    await w.form();
    expect(w.script.prompts).toHaveLength(1);
    expect(readChat(w.store, chat).messages.filter((message) => message.hidden === true)).toHaveLength(1);
    await answerForm(w, SKIPPED);
    await w.close();
  });

  test("instructions that exist are asked about no more and never overwritten", async () => {
    const w = await world();
    mkdirSync(join(w.home, "bot", "default", "memory"), { recursive: true });
    writeFileSync(w.instructions, "Answer briefly.\n");
    await w.guide().poll();
    await answerForm(w, [{ id: "q1", choices: ["Operad Bot"] }, { id: "q2", skipped: true }]);
    expect(w.script.prompts[0]).toContain("- name:");
    expect(w.script.prompts[0]).not.toContain("- instructions:");
    expect(w.script.prompts[0]).toContain("Answer briefly.");
    expect(readFileSync(w.instructions, "utf8")).toBe("Answer briefly.\n");
    expect(chatData((await w.chats())[0]?.data ?? {}).closed).toBeFalsy();
    await w.close();
  });

  test("nothing missing opens nothing", async () => {
    const w = await world({ default: { speaker: "Ada" } });
    mkdirSync(join(w.home, "bot", "default", "memory"), { recursive: true });
    writeFileSync(w.instructions, "Call me Hai.\n");
    await w.guide().poll();
    expect(await w.chats()).toEqual([]);
    await w.close();
  });

  test.each([
    { name: "no model or effort", bot: {} },
    { name: "a model claude lists", bot: { model: "claude/a" } },
    { name: "an effort claude lists", bot: { effort: "claude-effort" } },
  ])("a bot with no agent and $name opens on a signed-in claude, past a signed-out pi", async ({ bot }) => {
    const w = await world({ default: bot }, true);
    const running = await w.registry.startSources({
      rules: w.source.rules,
      clock: () => Date.now(),
      client: w.views,
      emit: async () => undefined,
    });
    // Stopping waits for the look that is under way, the first one here.
    for (const item of running) await item.handle.stop();
    const chats = await w.chats();
    expect(chats.map((chat) => chatData(chat.data).harness)).toEqual(["claude"]);
    expect(readChat(w.store, chats[0]?.id ?? "").messages[0]?.hidden).toBe(true);
    await w.close();
  });

  test("serve starts the source, which opens the chat", async () => {
    const w = await world();
    let sent: (() => void) | undefined;
    const message = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const running = await w.registry.startSources({
      rules: w.source.rules,
      clock: () => Date.now(),
      client: w.views,
      emit: async (event) => {
        if (event.type === "message") sent?.();
      },
    });
    await message;
    for (const item of running) await item.handle.stop();
    const [chat] = await w.chats();
    expect(readChat(w.store, chat?.id ?? "").messages[0]?.hidden).toBe(true);
    // Not taken by any reply yet, and still neither drawn nor offered as a queued message.
    expect(queuedOf((await w.store.get(CHAT_TYPE, chat?.id ?? ""))?.data.queued)).toEqual([]);
    expect((await w.views.section(`chat:${chat?.id}`, "transcript")).markdown).not.toContain("**you**");
    await w.close();
  });
});
