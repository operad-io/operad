/**
 * `pi/login`: the provider route, pi's own prompts and notices, and the model
 * after the login (ADR 0023 D11). A fake child speaks the line protocol; the
 * pi library itself is not started here.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  defineFlow,
  listPending,
  loadPluginRegistry,
  openLog,
  openPluginStore,
  recordAnswer,
  type AskTimer,
  type Fact,
  type LogBackend,
} from "@operad-io/engine";
import { createPiHarnessPlugin } from "../../src/index.ts";
import { PI_PACKAGE, PI_VERSION, chatgptLoginCommand, homePiPackageDir } from "../../src/pi-install.ts";
import { cleanupTempRoots, tempRoot } from "../../../process/test/support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("../fake-login-worker.ts", import.meta.url));
const EXITING_PLUGIN = fileURLToPath(new URL("../fixtures/exiting-login-plugin.ts", import.meta.url));
const ACTOR = { via: "cli", id: "me" } as const;
const OBJECT = "bot:default";

/** A grace timer the test fires by hand. */
class FakeTimer {
  /** The grace of each question, in milliseconds, in the order they opened. */
  readonly graces: number[] = [];
  private fires: Array<() => void> = [];
  private waiters: Array<() => void> = [];

  readonly timer: AskTimer = (ms, fire) => {
    this.graces.push(ms);
    this.fires.push(fire);
    for (const waiter of this.waiters.splice(0)) waiter();
    return () => undefined;
  };

  armed(): Promise<void> {
    if (this.fires.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  get count(): number {
    return this.fires.length;
  }

  /** Waits until at least `n` timers have been armed. */
  async until(n: number): Promise<void> {
    while (this.fires.length < n) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  fire(): void {
    this.fires.at(-1)?.();
  }
}

const flow = defineFlow({
  name: "test:login",
  entry: "login",
  steps: [
    {
      id: "login",
      kind: "plugin",
      params: { use: "pi/login", params: {} },
      replay: "unsafe",
      next: { done: "done", failed: "failed", interrupted: "failed" },
    },
    { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
    { id: "failed", kind: "end", params: { status: "failed" }, replay: "safe" },
  ],
});

async function facts(log: LogBackend, runId: string): Promise<Fact[]> {
  const list: Fact[] = [];
  for await (const fact of log.read(runId)) list.push(fact);
  return list;
}

function count(list: readonly Fact[], kind: string): number {
  return list.filter((fact) => fact.kind === kind).length;
}

function waitForLog(log: LogBackend, check: () => Promise<boolean>): Promise<void> {
  return new Promise((resolve, reject) => {
    let busy = false;
    let again = false;
    let finished = false;
    let unsubscribe: () => void = () => undefined;
    const settle = (error?: unknown): void => {
      finished = true;
      unsubscribe();
      if (error === undefined) resolve();
      else reject(error);
    };
    const look = async (): Promise<void> => {
      if (finished) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          if (await check()) return settle();
        } while (again);
      } catch (error) {
        settle(error);
      } finally {
        busy = false;
      }
    };
    unsubscribe = log.subscribe?.(() => void look()) ?? (() => undefined);
    void look();
  });
}

async function setup(
  pi: Record<string, unknown> | ((root: string) => Record<string, unknown>) = {
    models: ["openai-codex/a", "openai-codex/b", "openai/m"],
    model: "openai-codex/b",
  },
  piAgentDir?: string,
  clock?: () => number,
) {
  const root = await tempRoot();
  const plugin = createPiHarnessPlugin({
    piAgentDir,
    loginCommand: process.execPath,
    loginArgs: [FAKE],
    // A test with its own clock keeps the limits a person has.
    ...(clock === undefined ? { loginTimeoutMs: 20_000 } : { now: clock }),
    piSettingsPath: join(root, "pi-settings.json"),
  });
  const registry = new PluginRegistry([plugin], {
    home: root,
    cwd: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    settings: { pi: typeof pi === "function" ? pi(root) : pi },
  });
  const log = openLog({ path: join(root, "log", "log.sqlite") });
  const info = await log.startRun(flow.name, OBJECT);
  const runner = (timer: FakeTimer): Runner =>
    new Runner({
      log,
      flow,
      runId: info.runId,
      registry,
      params: null,
      askTimer: timer.timer,
    });
  const opened = async (n: number): Promise<void> =>
    waitForLog(log, async () => count(await facts(log, info.runId), "ask_opened") >= n);
  return { root, log, registry, runId: info.runId, runner, opened };
}

const HINT =
  "The provider bills an API key separately from a Claude or ChatGPT subscription; for a ChatGPT plan, run the command below instead.";

/** A login the test answers one question at a time. */
async function drive(clock?: () => number) {
  const env = await setup(undefined, undefined, clock);
  const timer = new FakeTimer();
  const run = env.runner(timer).run();
  let asked = 0;
  return {
    env,
    timer,
    /** The next question, once it is open and its grace is counting. */
    async question() {
      asked += 1;
      await env.opened(asked);
      await timer.until(asked);
      const item = (await listPending(env.log, env.registry))[0];
      if (item?.waitId === undefined) throw new Error("no wait");
      return { ...item, waitId: item.waitId };
    },
    async choose(waitId: string, choice: string) {
      await recordAnswer({ log: env.log, runId: env.runId, waitId, choice, actor: ACTOR });
    },
    async type(waitId: string, text: string) {
      await recordAnswer({
        log: env.log,
        home: env.root,
        runId: env.runId,
        waitId,
        choice: undefined,
        answers: [{ id: "value", text }],
        actor: ACTOR,
      });
    },
    async result() {
      expect(await run).toBe("ended");
      return (await facts(env.log, env.runId)).find((fact) => fact.kind === "step_result")?.payload;
    },
  };
}

describe("pi/login", () => {
  test("offers the common providers first, then by name, and shows the id beside a shared label", async () => {
    const login = await drive();
    try {
      const first = await login.question();
      expect(first.choices).toEqual([
        "anthropic",
        "openai",
        "google",
        "openrouter",
        "amazon-bedrock",
        "azure",
        "cloudflare-ai-gateway",
        "cloudflare-workers-ai",
        "github-copilot",
        "groq",
      ]);
      expect(first.choiceInfo?.["cloudflare-ai-gateway"]?.label).toBe("Cloudflare API key (cloudflare-ai-gateway)");
      expect(first.choiceInfo?.["cloudflare-workers-ai"]?.label).toBe("Cloudflare API key (cloudflare-workers-ai)");
      expect(first.choiceInfo?.["groq"]?.label).toBe("Groq API key");
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("the key question has the provider's key page, the sentence about billing and the command", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "anthropic");
      const key = await login.question();
      expect(key.prompt).toBe(`Enter anthropic API key. ${HINT}`);
      // The sentence is said once: the question's text is pi's words alone.
      expect(key.questions).toEqual([
        {
          id: "value",
          text: "Enter anthropic API key",
          freeText: true,
          secret: true,
          url: "https://platform.claude.com/settings/keys",
        },
      ]);
      expect(key.command).toBe(chatgptLoginCommand("pi", { home: login.env.root, cwd: login.env.root }));
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a plan's token is asked for with no word of billing and no command", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "github-copilot");
      const key = await login.question();
      expect(key.prompt).toBe("Enter github-copilot API key");
      expect(key.command).toBeUndefined();
      expect(key.questions).toEqual([
        {
          id: "value",
          text: "Enter github-copilot API key",
          freeText: true,
          secret: true,
          url: "https://github.com/settings/personal-access-tokens/new",
        },
      ]);
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a provider with no known key page gets no address", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "azure");
      const key = await login.question();
      expect(key.questions?.[0]?.secret).toBe(true);
      expect(key.questions?.[0]?.url).toBeUndefined();
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a question for something other than a key says nothing of keys", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "cloudflare-workers-ai");
      await login.type((await login.question()).waitId, "sk-not-a-real-key");
      const account = await login.question();
      expect(account.prompt).toBe("Enter Cloudflare account ID");
      expect(account.questions).toEqual([{ id: "value", text: "Enter Cloudflare account ID", freeText: true }]);
      expect(account.command).toBeUndefined();
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("the key question has its own ten minutes, however long the provider choice took", async () => {
    let now = 1_000_000;
    const login = await drive(() => now);
    try {
      const first = await login.question();
      now += 290_000;
      await login.choose(first.waitId, "cloudflare-workers-ai");
      const key = await login.question();
      now += 100_000;
      await login.type(key.waitId, "sk-not-a-real-key");
      await login.question();
      // What follows the key has what is left of its time.
      expect(login.timer.graces).toEqual([300_000, 600_000, 500_000]);
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a question before the key has ten minutes from the choice, and the key starts them again", async () => {
    let now = 1_000_000;
    const login = await drive(() => now);
    try {
      const first = await login.question();
      now += 290_000;
      await login.choose(first.waitId, "amazon-bedrock");
      const method = await login.question();
      now += 500_000;
      await login.choose(method.waitId, "bearer-token");
      await login.question();
      expect(login.timer.graces).toEqual([300_000, 600_000, 600_000]);
      login.timer.fire();
      await login.result();
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test.each<[string, readonly string[]]>([
    ["the provider question", []],
    ["a question of pi's", ["amazon-bedrock"]],
    ["the key question", ["anthropic"]],
  ])("leaving %s unanswered ends the login as timed out", async (_name, choices) => {
    const login = await drive();
    try {
      for (const choice of choices) await login.choose((await login.question()).waitId, choice);
      await login.question();
      login.timer.fire();
      expect(await login.result()).toMatchObject({ result: "failed", data: { message: "the login timed out" } });
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a question left blank ends the login as cancelled", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "cloudflare-workers-ai");
      await login.type((await login.question()).waitId, "sk-not-a-real-key");
      await recordAnswer({
        log: login.env.log,
        runId: login.env.runId,
        waitId: (await login.question()).waitId,
        choice: undefined,
        answers: [{ id: "value", skipped: true }],
        actor: ACTOR,
      });
      expect(await login.result()).toMatchObject({ result: "failed", data: { message: "the login was cancelled" } });
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("a key pi refuses ends the login with pi's message", async () => {
    const login = await drive();
    try {
      await login.choose((await login.question()).waitId, "anthropic");
      await login.type((await login.question()).waitId, "sk-refused");
      expect(await login.result()).toMatchObject({ result: "failed", data: { message: "401 invalid x-api-key" } });
    } finally {
      await login.env.log.close();
    }
  }, 30_000);

  test("the first question offers API-key routes only and tells where a ChatGPT plan logs in", async () => {
    const env = await setup();
    try {
      const timer = new FakeTimer();
      const run = env.runner(timer).run();
      await env.opened(1);

      const pending = await listPending(env.log, env.registry);
      expect(pending).toHaveLength(1);
      // pi lists openai-codex with an OAuth login only; operad offers none, so
      // the route is not a choice (ADR 0023 D11). Every API-key route stays.
      expect(pending[0]?.choices).not.toContain("openai-codex");
      expect(pending[0]?.choiceInfo?.["openai"]?.label).toBe("OpenAI API key");
      expect(pending[0]?.choiceInfo?.["anthropic"]?.label).toBe("Anthropic API key");
      expect(JSON.stringify(pending[0]?.choiceInfo)).not.toContain("primary");
      const command = pending[0]?.command ?? "";
      // `pi` as found on this machine's PATH, or the plain name when it has none.
      expect(command).toBe(chatgptLoginCommand("pi", { home: env.root, cwd: env.root }));
      expect(pending[0]?.prompt).toBe(
        "Choose a provider to log in with an API key. For a ChatGPT plan, run the command below instead; operad picks it up once it is done.",
      );
      // The command is said once, in its own field (ADR 0008 D9).
      expect(pending[0]?.prompt).not.toContain(command);

      await timer.until(1);
      timer.fire();
      expect(await run).toBe("ended");
      const list = await facts(env.log, env.runId);
      expect(JSON.stringify(list)).not.toContain("auth_url");
      expect(JSON.stringify(list)).not.toContain("auth.openai.com");
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("the first question names the bundled pi when pi is not on PATH", async () => {
    const env = await setup();
    const dir = homePiPackageDir(env.root);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: PI_PACKAGE,
        version: PI_VERSION,
        exports: { ".": "./dist/index.js" },
        bin: { pi: "dist/cli.js" },
      }),
    );
    writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
    const cli = join(dir, "dist", "cli.js");
    writeFileSync(cli, "#!/usr/bin/env node\n");
    const empty = join(env.root, "empty");
    mkdirSync(empty);
    const savedPath = process.env["PATH"];
    process.env["PATH"] = empty;
    try {
      const timer = new FakeTimer();
      const run = env.runner(timer).run();
      await env.opened(1);
      const item = (await listPending(env.log, env.registry))[0];
      expect(item?.command).toBe(
        `${process.execPath} --no-env-file --config=/dev/null ${cli} auth login openai-codex`,
      );
      expect(item?.prompt).not.toContain("auth login");
      await timer.until(1);
      timer.fire();
      expect(await run).toBe("ended");
    } finally {
      if (savedPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = savedPath;
      await env.log.close();
    }
  }, 30_000);

  test("an API-key provider asks for its key in a secret field and gets its own model list", async () => {
    const env = await setup();
    try {
      const run = env.runner(new FakeTimer()).run();
      await env.opened(1);
      const first = (await listPending(env.log, env.registry))[0];
      if (first?.waitId === undefined) throw new Error("no wait");
      await recordAnswer({
        log: env.log,
        runId: env.runId,
        waitId: first.waitId,
        choice: "openai",
        actor: ACTOR,
      });
      await env.opened(2);

      const pending = await listPending(env.log, env.registry);
      expect(pending[0]?.questions?.[0]).toMatchObject({
        id: "value",
        text: "Enter openai API key",
        secret: true,
        freeText: true,
      });
      const second = pending[0];
      if (second?.waitId === undefined) throw new Error("no key wait");
      await recordAnswer({
        log: env.log,
        home: env.root,
        runId: env.runId,
        waitId: second.waitId,
        choice: undefined,
        answers: [{ id: "value", text: "sk-not-a-real-key" }],
        actor: ACTOR,
      });
      await env.opened(3);

      const models = (await listPending(env.log, env.registry))[0];
      expect(models?.choices).toEqual(["openai/m"]);
      if (models?.waitId === undefined) throw new Error("no model wait");
      await recordAnswer({
        log: env.log,
        runId: env.runId,
        waitId: models.waitId,
        choice: "openai/m",
        actor: ACTOR,
      });
      expect(await run).toBe("ended");
      const result = (await facts(env.log, env.runId)).find((fact) => fact.kind === "step_result");
      expect(result?.payload).toMatchObject({ result: "done", data: { provider: "openai", model: "openai/m" } });
      expect(JSON.stringify(await facts(env.log, env.runId))).not.toContain("sk-not-a-real-key");
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("a login program that ends while the key question is open closes it and gives its reason", async () => {
    const root = await tempRoot();
    // A plugin loaded from a file, with a file store, runs its step in a worker.
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({ plugins: { pi: { module: EXITING_PLUGIN, enabled: true } } }),
    );
    const registry = await loadPluginRegistry({
      home: root,
      cwd: root,
      store: openPluginStore({ root: join(root, "store") }),
    });
    const exit = Promise.withResolvers<Response>();
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => exit.promise });
    writeFileSync(join(root, "exit-url"), server.url.href);
    const log = openLog({ path: join(root, "log", "log.sqlite") });
    try {
      const info = await log.startRun(flow.name, OBJECT);
      // The question's grace timer is never fired: only the child's end can close it.
      const askTimer = new FakeTimer().timer;
      const run = new Runner({ log, flow, runId: info.runId, registry, params: null, askTimer }).run();
      const opened = (n: number): Promise<void> =>
        waitForLog(log, async () => count(await facts(log, info.runId), "ask_opened") >= n);
      await opened(1);
      const first = (await listPending(log, registry))[0];
      if (first?.waitId === undefined) throw new Error("no wait");
      await recordAnswer({ log, runId: info.runId, waitId: first.waitId, choice: "openai", actor: ACTOR });
      await opened(2);
      expect((await listPending(log, registry))[0]?.questions?.[0]?.secret).toBe(true);

      exit.resolve(new Response("pi lost its connection"));
      expect(await run).toBe("ended");
      expect(await listPending(log, registry)).toEqual([]);
      const list = await facts(log, info.runId);
      expect(count(list, "ask_timed_out")).toBe(0);
      expect(list.find((fact) => fact.kind === "step_result")?.payload).toMatchObject({
        result: "failed",
        data: { message: "the login program ended before its answer: pi lost its connection" },
      });
    } finally {
      await server.stop(true);
      await log.close();
    }
  }, 30_000);

  test("with its own credentials file, the list after the login has the new provider", async () => {
    // As pi does, this one reads the credentials of the folder it is given.
    const bin = await tempRoot();
    const pi = join(bin, "pi");
    writeFileSync(
      pi,
      `#!/bin/sh\necho 'provider model'\nif grep -q '"openai"' "$PI_CODING_AGENT_DIR/auth.json" 2>/dev/null; then echo 'openai fresh'; fi\n`,
    );
    chmodSync(pi, 0o755);
    const own = await tempRoot();
    const env = await setup((root) => ({ command: pi, authPath: join(root, "creds.json") }), join(own, "agent"));
    try {
      const run = env.runner(new FakeTimer()).run();
      const answer = async (n: number, choice: string | undefined, text?: string) => {
        await env.opened(n);
        const waitId = (await listPending(env.log, env.registry))[0]?.waitId;
        if (waitId === undefined) throw new Error("no wait");
        await recordAnswer({
          log: env.log,
          home: env.root,
          runId: env.runId,
          waitId,
          choice,
          ...(text === undefined ? {} : { answers: [{ id: "value", text }] }),
          actor: ACTOR,
        });
      };
      await answer(1, "openai");
      await answer(2, undefined, "sk-not-a-real-key");
      const asked = await Promise.race([env.opened(3).then(() => true), run.then(() => false)]);
      expect(asked).toBe(true);
      expect((await listPending(env.log, env.registry))[0]?.choices).toEqual(["openai/fresh"]);
      await answer(3, "openai/fresh");
      expect(await run).toBe("ended");
    } finally {
      await env.log.close();
    }
  }, 30_000);

  test("the model choice asks pi again, not the list kept from before the login", async () => {
    // A pi whose list has the model the new key opens.
    const bin = await tempRoot();
    const pi = join(bin, "pi");
    writeFileSync(pi, "#!/bin/sh\necho 'provider model'\necho 'openai fresh'\n");
    chmodSync(pi, 0o755);
    const env = await setup({ command: pi });
    // What a look at the models before the login keeps: pi listed none.
    mkdirSync(join(env.root, "harness", "pi"), { recursive: true });
    writeFileSync(join(env.root, "harness", "pi", "model-list.json"), JSON.stringify({ at: Date.now(), list: [] }));
    try {
      const run = env.runner(new FakeTimer()).run();
      const answer = async (n: number, choice: string | undefined, text?: string) => {
        await env.opened(n);
        const waitId = (await listPending(env.log, env.registry))[0]?.waitId;
        if (waitId === undefined) throw new Error("no wait");
        await recordAnswer({
          log: env.log,
          home: env.root,
          runId: env.runId,
          waitId,
          choice,
          ...(text === undefined ? {} : { answers: [{ id: "value", text }] }),
          actor: ACTOR,
        });
      };
      await answer(1, "openai");
      await answer(2, undefined, "sk-not-a-real-key");
      const asked = await Promise.race([env.opened(3).then(() => true), run.then(() => false)]);
      expect(asked).toBe(true);
      expect((await listPending(env.log, env.registry))[0]?.choices).toEqual(["openai/fresh"]);
      await answer(3, "openai/fresh");
      expect(await run).toBe("ended");
    } finally {
      await env.log.close();
    }
  }, 30_000);
});
