// Real `operad init` and `serve` processes on a temp home, with a stub `claude`
// installed into a folder that is not on their PATH (ADR 0012 D8).

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { killProcessGroup, stopAllKeptWorkers } from "@operad-io/engine/platform";
import { cleanupTempRoots, endEnvCarriers, tempRoot } from "../../../engine/test/plugin/support.ts";
import { AGENT_DIRS_ENV } from "../../src/agent-path.ts";
import { AGENT_WATCH_ENV } from "../../src/agent-watch.ts";
import { SUPERVISED_ENV } from "../../src/code-reload.ts";
import { testEnv } from "../env.ts";
import { fakePi } from "../fake-pi.ts";

const homes: string[] = [];
const children: { child: Bun.Subprocess; group: boolean }[] = [];

/** Wait for every child this file started, and what those started, before the roots go. */
async function cleanupRoots(): Promise<void> {
  for (const { child, group } of children) {
    // A group child may have left a descendant after its leader exited; kill the
    // group too, so no late cache write can remake the root.
    if (group) killProcessGroup(child.pid, "SIGKILL");
    else if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
  }
  // A kept worker leads a group of its own, and has no record to stop it by
  // while it is starting.
  for (const home of homes) await endEnvCarriers("OPERAD_HOME", home);
  await cleanupTempRoots();
}

afterAll(cleanupRoots);

const CLI = fileURLToPath(new URL("../../bin/operad.ts", import.meta.url));
const LOGIN_ITEM = 'bot "default" is not logged in to a model';

const started: { child: Bun.Subprocess; home: string }[] = [];

afterEach(async () => {
  for (const { child, home } of started.splice(0)) {
    killProcessGroup(child.pid, "SIGKILL");
    await child.exited;
    await stopAllKeptWorkers({ home }).catch(() => undefined);
  }
});

/** Puts a `claude` that answers its login state into `folder`, all at once. */
function installClaude(folder: string, loggedIn: boolean): void {
  mkdirSync(folder, { recursive: true });
  const draft = join(folder, ".claude.draft");
  writeFileSync(
    draft,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "2.1.319 (Claude Code)"; exit 0; fi',
      'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then',
      `  printf '{"loggedIn":${loggedIn},"authMethod":"claude.ai"}\\n'`,
      `  exit ${loggedIn ? 0 : 1}`,
      "fi",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(draft, 0o755);
  renameSync(draft, join(folder, "claude"));
}

/** A machine with a signed-out `pi` on PATH and an install folder that is not on it. */
async function machine() {
  const root = await tempRoot();
  const home = join(root, "home");
  homes.push(home);
  const bin = join(root, "bin");
  const folder = join(root, ".local", "bin");
  fakePi(root, bin);
  const env = testEnv({
    HOME: root,
    OPERAD_HOME: home,
    // A worker's temporary plugin is under the test's root, removed with it.
    TMPDIR: join(root, "tmp"),
    PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
    [AGENT_DIRS_ENV]: folder,
    [AGENT_WATCH_ENV]: "20",
    OPERAD_RELOAD_QUIET_MS: "50",
    OPERAD_RELOAD_POLL_MS: "200",
  });
  const operad = async (...argv: string[]): Promise<string> => {
    const child = Bun.spawn(
      Object.assign(
        {
          cmd: [process.execPath, CLI, ...argv],
          cwd: root,
          env,
          stdin: "ignore" as const,
          stdout: "pipe" as const,
          stderr: "pipe" as const,
        },
        { detached: true },
      ),
    );
    children.push({ child, group: true });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`operad ${argv.join(" ")} exited ${code}: ${out}${err}`);
    return out;
  };
  /** `init`, then no HTTP: the tests ask through the command line. */
  const init = async (): Promise<void> => {
    await operad("init");
    const file = join(home, "config.json");
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...config, http: { enabled: false } }));
  };
  const plugins = () =>
    (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { plugins: Record<string, unknown> }).plugins;
  /** A supervised `serve`: it ends, and does not restart, when it reloads. */
  const serve = async () => {
    const child = Bun.spawn(
      Object.assign(
        {
          cmd: [process.execPath, CLI, "serve"],
          cwd: root,
          env: { ...env, [SUPERVISED_ENV]: "1" },
          stdin: "ignore" as const,
          stdout: "pipe" as const,
          stderr: "inherit" as const,
        },
        { detached: true },
      ),
    );
    started.push({ child, home });
    children.push({ child, group: true });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let out = "";
    const read = async (needle: RegExp): Promise<void> => {
      while (!needle.test(out)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`serve ended without ${String(needle)}: ${out}`);
        out += decoder.decode(chunk.value, { stream: true });
      }
    };
    await read(/^serving /m);
    return {
      read,
      exited: child.exited,
      end: async () => {
        killProcessGroup(child.pid, "SIGKILL");
        await child.exited;
        await stopAllKeptWorkers({ home }).catch(() => undefined);
        const at = started.findIndex((item) => item.child === child);
        if (at >= 0) started.splice(at, 1);
      },
    };
  };
  /** The agent of a chat opened now on the default bot. */
  const newChatAgent = async (): Promise<string | undefined> => {
    const id = /C-\d+/.exec(await operad("bot:chat", "bot:default"))?.[0];
    if (id === undefined) throw new Error("no chat was opened");
    return /^Agent: (\S+)/m.exec(await operad("show", id))?.[1];
  };
  return { folder, operad, init, plugins, serve, newChatAgent };
}

describe("claude and a home's default bot", () => {
  test.each([
    { state: "signed in", loggedIn: true, agent: "claude", login: false },
    { state: "signed out", loggedIn: false, agent: "pi", login: true },
  ])("serve turns on a claude installed later; $state, new chats use $agent", async ({ loggedIn, agent, login }) => {
    const m = await machine();
    await m.init();
    expect(Object.keys(m.plugins())).not.toContain("claude");
    const first = await m.serve();
    expect(await m.operad("pending")).toContain(LOGIN_ITEM);
    installClaude(m.folder, loggedIn);
    await first.read(/^reloading: /m);
    await first.exited;
    expect(m.plugins()["claude"]).toEqual({ module: "@operad-io/harness-claude", enabled: true });
    const second = await m.serve();
    const pending = await m.operad("pending");
    if (login) expect(pending).toContain(LOGIN_ITEM);
    else expect(pending).not.toContain(LOGIN_ITEM);
    expect(await m.newChatAgent()).toBe(agent);
    await second.end();
  }, 60_000);

  test("a claude turned off in config.json stays off when it is installed", async () => {
    const m = await machine();
    await m.init();
    const off = { module: "@operad-io/harness-claude", enabled: false };
    await m.operad("plugin", "enable", "claude");
    await m.operad("plugin", "disable", "claude");
    installClaude(m.folder, true);
    const serve = await m.serve();
    // Both commands run while serve looks every 20 ms.
    expect(await m.operad("pending")).toContain(LOGIN_ITEM);
    expect(await m.newChatAgent()).toBe("pi");
    expect(m.plugins()["claude"]).toEqual(off);
    await serve.end();
  }, 60_000);

  test("a home made with a signed-in claude in an install folder has it on and no login item", async () => {
    const m = await machine();
    installClaude(m.folder, true);
    await m.init();
    expect(Object.keys(m.plugins())).toContain("claude");
    const serve = await m.serve();
    expect(await m.operad("pending")).not.toContain(LOGIN_ITEM);
    expect(await m.newChatAgent()).toBe("claude");
    await serve.end();
  }, 60_000);
});
