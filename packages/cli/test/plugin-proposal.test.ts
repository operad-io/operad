// A bot's agent proposes a plugin change through operad's tools and the person
// approves it in a client (ADR 0030 D24): the real `serve` switches the plugin
// or writes the setting, reloads, and the harness reads its new setting.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OPTIONAL_PLUGINS_ENV, PLUGIN_NEEDS_ENV, readHttpToken, type PluginAdmin } from "@operad-io/engine";
import { killProcessGroup, stopAllKeptWorkers } from "@operad-io/engine/platform";
import { operad } from "@operad-io/test-support";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { serverCommand } from "../../harness/process/src/operad-tools.ts";
import { openMcpTools } from "../../mcp/src/index.ts";
import { SUPERVISED_ENV } from "../src/code-reload.ts";
import { PLUGIN_NEEDS, pluginOffer } from "../src/defaults.ts";
import { openContext, switchThroughAdmin } from "../src/main.ts";
import { testEnv } from "./env.ts";

const before = [OPTIONAL_PLUGINS_ENV, PLUGIN_NEEDS_ENV].map((name) => [name, process.env[name]] as const);
const started: Bun.Subprocess[] = [];
const homes: string[] = [];

afterEach(async () => {
  for (const serve of started.splice(0)) {
    // A serve that reloaded has ended, but what it started may not have.
    if (serve.pid !== undefined) killProcessGroup(serve.pid, "SIGKILL");
    await serve.exited;
  }
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
// A serve this file started keeps workers of its own, and they write into the
// home after it ends: end them before the roots go, or a late write leaves one.
afterAll(async () => {
  for (const home of homes) await stopAllKeptWorkers({ home });
  await cleanupTempRoots();
});

const CLI = fileURLToPath(new URL("../bin/operad.ts", import.meta.url));

interface Entry {
  readonly enabled?: boolean;
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** A home whose pi is set to a command that is not there. */
async function setup() {
  const root = await tempRoot();
  const home = join(root, "home");
  homes.push(home);
  mkdirSync(home, { recursive: true });
  const missing = join(root, "no-such-pi");
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: {
        chat: { module: "@operad-io/chat", enabled: true },
        bot: { module: "@operad-io/bot", enabled: true },
        pi: { module: "@operad-io/harness-pi", enabled: true, settings: { command: missing } },
      },
      http: { enabled: true, port: 0, listen: ["127.0.0.1"] },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const made = await operad(home, ["bot:chat", "default"]);
  const chat = /C-\d+/.exec(made.out)?.[0];
  if (chat === undefined) throw new Error(`no chat: ${made.out}${made.err}`);
  const plugins = (): Readonly<Record<string, Entry>> =>
    (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { plugins: Record<string, Entry> }).plugins;
  return { root, home, chat, plugins, missing };
}

/** The chat's agent proposes, through the tools its harness opens. */
async function agentProposes(home: string, chat: string, args: readonly string[], input?: string): Promise<string> {
  process.env[OPTIONAL_PLUGINS_ENV] = JSON.stringify(pluginOffer(home).optional);
  process.env[PLUGIN_NEEDS_ENV] = JSON.stringify(PLUGIN_NEEDS);
  const tools = await openMcpTools({ home, cwd: home, caller: `chat:${chat}` });
  try {
    const result = await tools.call("command", {
      plugin: "bot",
      verb: "plugin",
      args: ["default", ...args],
      ...(input === undefined ? {} : { input }),
    });
    return result.content[0]?.text ?? "";
  } finally {
    await tools.close();
  }
}

/** A supervised `serve`, so a reload ends the process with its code and starts no other. */
async function serving(root: string, home: string) {
  const serve = Bun.spawn(
    Object.assign(
      {
        cmd: [process.execPath, CLI, "serve"],
        env: testEnv({
          HOME: root,
          OPERAD_HOME: home,
          [SUPERVISED_ENV]: "1",
          OPERAD_RELOAD_QUIET_MS: "50",
          OPERAD_RELOAD_POLL_MS: "100",
        }),
        stdin: "ignore" as const,
        stdout: "pipe" as const,
        stderr: "ignore" as const,
      },
      // A group of its own, so ending it ends what serve started too.
      { detached: true },
    ),
  );
  started.push(serve);
  const reader = serve.stdout.getReader();
  const decoder = new TextDecoder();
  let out = "";
  while (!/^serving .*\n/m.test(out)) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`serve ended before serving: ${out}`);
    out += decoder.decode(chunk.value, { stream: true });
  }
  const url = /^http (\S+)$/m.exec(out)?.[1] ?? "";
  const token = (await readHttpToken(home))?.token ?? "";
  const headers = { authorization: `Bearer ${token}` };
  const get = async (path: string): Promise<unknown> => (await fetch(`${url}${path}`, { headers })).json();
  /** The items the chat shows, each with the object it answers. */
  const waiting = async (chat: string): Promise<{ prompt: string; object: string }[]> => {
    const items = (await get("/v1/pending")) as {
      prompt: string;
      object: string;
      covers?: string[];
    }[];
    return items.filter((item) => item.covers?.includes(`chat:${chat}`) === true);
  };
  const approve = async (chat: string): Promise<number> => {
    const [item] = await waiting(chat);
    if (item === undefined) throw new Error("the chat shows nothing");
    const response = await fetch(`${url}/v1/act`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "bot:approve", id: item.object }),
    });
    return response.status;
  };
  /** Everything serve said, once it has ended. */
  const ended = async (): Promise<string> => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      out += decoder.decode(chunk.value, { stream: true });
    }
    expect(await serve.exited).toBe(75);
    return out;
  };
  const piCheck = async (): Promise<string> =>
    JSON.stringify(((await get("/v1/plugins/pi/setup")) as { setup: unknown }).setup);
  return { waiting, approve, ended, piCheck };
}

describe("a plugin change a bot's chat proposes", () => {
  test("approved in the chat, turning a plugin on takes effect with serve's reload", async () => {
    const { root, home, chat, plugins } = await setup();
    expect(await agentProposes(home, chat, ["shell", "on"])).toContain('proposed "Plugin shell: off → on"');
    expect(plugins().shell).toBeUndefined();
    const serve = await serving(root, home);
    expect((await serve.waiting(chat)).map((item) => item.prompt)).toEqual([
      "Plugin shell: off → on, proposed by bot default, is waiting for your review",
    ]);
    expect(await serve.approve(chat)).toBe(200);
    expect(await serve.ended()).toContain("reloading: ");
    expect(plugins().shell?.enabled).toBe(true);
  });

  test("an approved command change reloads that harness, which reads the new command", async () => {
    const { root, home, chat, plugins, missing } = await setup();
    const other = join(root, "other-pi");
    const proposed = await agentProposes(home, chat, ["pi", "set", "command"], JSON.stringify(other));
    expect(proposed).toContain("proposed");
    const first = await serving(root, home);
    expect(await first.piCheck()).toContain(missing);
    expect(await first.approve(chat)).toBe(200);
    expect(await first.ended()).toContain("reloading: ");
    expect(plugins().pi?.settings?.command).toBe(other);
    const second = await serving(root, home);
    const check = await second.piCheck();
    expect(check).toContain(other);
    expect(check).not.toContain(missing);
    expect(await second.waiting(chat)).toEqual([]);
  });

  test("the tools server a harness starts names the plugins that are turned on with one", async () => {
    const { home, chat } = await setup();
    // Opening the home shares the distribution's lists, as `serve` does.
    const context = await openContext(home, { write: () => undefined, error: () => undefined });
    context.views.close();
    await context.log.close();
    const server = serverCommand({ home, caller: `chat:${chat}` });
    const call = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "command", arguments: { plugin: "bot", verb: "plugin", args: ["default", "dev", "on"] } },
    };
    const child = Bun.spawn({
      cmd: [server.command, ...server.args],
      // As a harness that gives a server only its own variables.
      env: testEnv({ HOME: home, OPERAD_HOME: home, [OPTIONAL_PLUGINS_ENV]: undefined, [PLUGIN_NEEDS_ENV]: undefined }),
      stdin: new TextEncoder().encode(`${JSON.stringify(call)}\n`),
      stdout: "pipe",
      stderr: "ignore",
    });
    expect(await new Response(child.stdout).text()).toContain("proposed");
    await child.exited;
    expect((await operad(home, ["pending"])).out).toContain("Plugin dev: off → on (also turns on pool, shell)");
  });

  test("approved from the command line, with the plugins it needs, they are all turned on", async () => {
    const { home, chat, plugins } = await setup();
    await agentProposes(home, chat, ["dev", "on"]);
    const pending = await operad(home, ["pending"]);
    expect(pending.out).toContain("Plugin dev: off → on (also turns on pool, shell)");
    const id = pending.out.split(/\s+/)[0] ?? "";
    const approved = await operad(home, ["bot:approve", id]);
    expect(approved.code).toBe(0);
    for (const name of ["dev", "pool", "shell"]) expect(plugins()[name]?.enabled).toBe(true);
  });

  test("an agent the owner lets approve switches no plugin from its tools process", async () => {
    const { home, chat, plugins } = await setup();
    const path = join(home, "config.json");
    const config = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...config, mcp: { actions: ["bot:approve"] } }));
    await agentProposes(home, chat, ["shell", "on"]);
    const id = (await operad(home, ["pending"])).out.split(/\s+/)[0] ?? "";
    const tools = await openMcpTools({ home, cwd: home });
    try {
      const result = await tools.call("act", { action: "bot:approve", id });
      expect(result.content[0]?.text).toContain("not from this process");
    } finally {
      await tools.close();
    }
    expect(plugins().shell).toBeUndefined();
  });
});

describe("an approved switch in serve", () => {
  test("is confirmed, says an install goes on, and tells one that failed", async () => {
    const asked: unknown[] = [];
    let later: ((outcome: { error: unknown }) => Promise<void>) | undefined;
    const admin: Pick<PluginAdmin, "set"> = {
      set: async (name, enabled, options) => {
        asked.push({ name, enabled, confirmed: options.confirmed, actor: options.actor });
        later = options.onLater;
        return { install: { package: "p", state: "installing" } };
      },
    };
    const failed: string[] = [];
    const actor = { via: "ios", id: "me" };
    const answer = await switchThroughAdmin(admin)("claude", true, {
      actor,
      onFailed: async (reason) => {
        failed.push(reason);
      },
    });
    expect(answer).toEqual({ installing: true });
    expect(asked).toEqual([{ name: "claude", enabled: true, confirmed: true, actor }]);
    await later?.({ error: new Error("no network") });
    expect(failed).toEqual(["no network"]);
  });
});
