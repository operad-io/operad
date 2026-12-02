/**
 * The `command` tool keeps the owner's allow list for a lead: a call a plugin
 * does not open to agents runs only when `mcp.actions` names `<plugin>:<verb>`.
 * A chat's agent is refused such a call whatever the list says.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPluginRegistry, openPluginStore } from "@operad-io/engine";
import { cleanupTempRoots, makeHome, tempRoot } from "@operad-io/engine/testing";
import { openMcpTools, type McpTools } from "../src/index.ts";

afterAll(cleanupTempRoots);

const plugin = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const CHAT = plugin("chat/src/index.ts");
const DEV = plugin("dev/src/index.ts");
const BOT = plugin("bot/src/index.ts");
const MEMORY = plugin("memory/src/index.ts");
const CRON = plugin("source-cron/src/index.ts");

interface Env {
  readonly home: string;
  readonly tools: McpTools;
  command(plugin: string, verb: string, args: readonly string[], input?: string): Promise<{ readonly refused: boolean; readonly text: string }>;
}

/** A home with `dev` on and one repository a person registered. */
async function withRepository(actions: readonly string[], run: (env: Env) => Promise<void>): Promise<void> {
  const root = await tempRoot();
  const repository = join(root, "repo");
  mkdirSync(repository, { recursive: true });
  const git = Bun.spawnSync({ cmd: ["git", "-C", repository, "init", "-q"], stderr: "pipe" });
  if (git.exitCode !== 0) throw new Error(git.stderr.toString());
  const commit = Bun.spawnSync({
    cmd: ["git", "-C", repository, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "start"],
    stderr: "pipe",
  });
  if (commit.exitCode !== 0) throw new Error(commit.stderr.toString());
  const { home } = await makeHome({ plugins: [CHAT, DEV], extra: { mcp: { actions: [...actions], confirmActions: [] } } });
  // A person registers the repository: the command line asks no grant.
  const config = (await Bun.file(join(home, "config.json")).json()) as { store: { path: string } };
  const store = openPluginStore({ root: dirname(config.store.path) });
  const registry = await loadPluginRegistry({ home, cwd: root, store });
  await registry.runCommand(["dev", "repo", "add", repository, "--name", "mine"]);
  const tools = await openMcpTools({ home, cwd: root });
  try {
    await run({
      home,
      tools,
      async command(name, verb, args, input) {
        const result = await tools.call("command", {
          plugin: name,
          verb,
          args: [...args],
          ...(input === undefined ? {} : { input }),
        });
        return { refused: result.isError === true, text: result.content[0]?.text ?? "" };
      },
    });
  } finally {
    await tools.close();
  }
}

describe("the command tool", () => {
  test("keeps a repository the owner did not let it remove", async () => {
    await withRepository([], async (env) => {
      for (const args of [["remove", "mine"], ["--name", "list", "remove", "mine"]]) {
        const refused = await env.command("dev", "repo", args);
        expect(refused.refused).toBe(true);
        expect(refused.text).toContain('lists "dev:repo" in mcp.actions');
      }
      expect((await env.command("dev", "repo", ["list"])).text).toContain("mine");
    });
  });

  test("runs the call once the owner lists the verb", async () => {
    await withRepository(["dev:repo"], async (env) => {
      expect((await env.command("dev", "repo", ["remove", "mine"])).text).toContain("removed mine");
    });
  });

  test("a refused command carries its input, so the person can run it", async () => {
    await withRepository([], async (env) => {
      const brief = "Make the greeting say hello.";
      const refused = await env.command("dev", "task", ["edit", "T-0001"], brief);
      expect(refused.refused).toBe(true);
      expect(refused.text).toContain(`with input:\n${brief}`);
    });
  });

  test("allowing an action's name does not grant a closed use of a command with the same name", async () => {
    await withRepository(["dev:task"], async (env) => {
      const refused = await env.command("dev", "task", ["edit", "T-0001"]);
      expect(refused.refused).toBe(true);
      expect(refused.text).toContain('lists "dev:task edit" in mcp.actions');
    });
  });

  test("opens no closed call to a chat's agent, whatever the owner lists for the lead", async () => {
    await withRepository(["dev:repo"], async (env) => {
      const agent = await openMcpTools({ home: env.home, caller: "chat:C-0001" });
      try {
        const refused = await agent.call("command", { plugin: "dev", verb: "repo", args: ["remove", "mine"] });
        expect(refused.isError).toBe(true);
        expect(refused.content[0]?.text).toContain("an agent may not run this command");
      } finally {
        await agent.close();
      }
      expect((await env.command("dev", "repo", ["list"])).text).toContain("mine");
    });
  });

  test("still lets an agent make a plan and its task, which wait for a person", async () => {
    await withRepository([], async (env) => {
      const made = await env.tools.call("command", {
        plugin: "dev",
        verb: "plan",
        args: ["add", "--repo", "mine", "--slug", "greet", "--title", "Greet"],
        input: "Add a greeting.",
      });
      expect(made.isError === true ? made.content[0]?.text : "").toBe("");
      const plan = (made.content[0]?.text ?? "").trim();
      const task = await env.tools.call("command", {
        plugin: "dev",
        verb: "task",
        args: ["add", "--repo", "mine", "--plan", plan, "--slug", "hello", "--title", "Hello"],
        input: "Say hello.",
      });
      expect(task.isError === true ? task.content[0]?.text : "").toBe("");
      const id = (task.content[0]?.text ?? "").trim();
      for (const [verb, args, grant] of [
        ["start", [id, "--repo", "mine"], "dev:start"],
        ["task", ["update", id, "--title", "Other"], "dev:task update"],
      ] as const) {
        const refused = await env.command("dev", verb, args);
        expect(refused.refused).toBe(true);
        expect(refused.text).toContain(`lists "${grant}" in mcp.actions`);
      }
    });
  });

  test("lets a lead set or cancel no follow-up the owner did not list, and passes the chat's own agent through", async () => {
    const calls = [
      { verb: "follow-up", args: ["C-0001", "--at", "+2h", "--do", "Check the build."] },
      { verb: "follow-ups", args: ["C-0001", "--cancel", "f-1"] },
    ];
    /** What each call and a listing answer; no chat exists, so a call that runs says so. */
    const answers = async (actions: readonly string[], caller?: string): Promise<string[]> => {
      const { home } = await makeHome({ plugins: [CHAT, BOT], extra: { mcp: { actions: [...actions], confirmActions: [] } } });
      const tools = await openMcpTools({ home, ...(caller === undefined ? {} : { caller }) });
      try {
        const said: string[] = [];
        for (const call of [...calls, { verb: "follow-ups", args: ["C-0001"] }]) {
          const result = await tools.call("command", { plugin: "bot", ...call });
          said.push(result.content[0]?.text ?? "");
        }
        return said;
      } finally {
        await tools.close();
      }
    };
    const ran = 'there is no chat "C-0001"';

    const [set, cancel, list] = await answers([]);
    expect(set).toContain('lists "bot:follow-up" in mcp.actions');
    expect(cancel).toContain('lists "bot:follow-ups" in mcp.actions');
    expect(list).toBe(ran);
    expect(await answers(["bot:follow-up", "bot:follow-ups"])).toEqual([ran, ran, ran]);
    expect(await answers([], "chat:C-0001")).toEqual([ran, ran, ran]);
  });

  test("asks the grant for a verb that says nothing, and both lists when the name is an action that confirms", async () => {
    const dir = await tempRoot();
    const module = join(dir, "wipe.ts");
    writeFileSync(
      module,
      `export default { operadPlugin: 1, name: "wipe", kind: "domain", version: "0.0.0",
        actions: [{ name: "all", confirm: true, when: () => true, run: async () => "wiped" }],
        commands: [{ name: "all", args: "", run: () => "wiped" }, { name: "one", args: "", run: () => "wiped one" }] };\n`,
    );
    const call = async (actions: readonly string[], confirmActions: readonly string[], verb: string): Promise<boolean> => {
      const { home } = await makeHome({ plugins: [module], extra: { mcp: { actions: [...actions], confirmActions: [...confirmActions] } } });
      const tools = await openMcpTools({ home });
      try {
        return (await tools.call("command", { plugin: "wipe", verb })).isError !== true;
      } finally {
        await tools.close();
      }
    };
    expect(await call([], [], "one")).toBe(false);
    expect(await call(["wipe:one"], [], "one")).toBe(true);
    expect(await call(["wipe:all"], [], "all")).toBe(false);
    expect(await call(["wipe:all"], ["wipe:all"], "all")).toBe(true);
  });

  test("asks a lead no grant for exactly the shipped calls that are open to agents", async () => {
    const root = await tempRoot();
    const { home } = await makeHome({ plugins: [CHAT, DEV, MEMORY, BOT, CRON] });
    const config = (await Bun.file(join(home, "config.json")).json()) as { store: { path: string } };
    const registry = await loadPluginRegistry({ home, cwd: root, store: openPluginStore({ root: dirname(config.store.path) }) });
    const free = [
      "dev repo list", "dev plan add", "dev task add", "dev reruns",
      "memory search", "memory read", "memory propose",
      "bot skill", "bot mcp", "bot setting", "bot setup-dev", "bot setup-git", "bot setup", "bot schedule",
      "bot plugin", "bot follow-ups",
      "cron routines list",
    ];
    const kept = [
      "dev repo add", "dev repo remove", "dev task edit", "dev task update", "dev start",
      "memory score",
      "bot follow-up", "bot follow-ups C-0001 --cancel f-1",
      "cron routines add", "cron routines edit", "cron routines remove", "cron routines pause", "cron routines resume", "cron routines to-flow",
    ];
    for (const line of [...free, ...kept]) expect(registry.resolveCommand(line.split(" "))?.plugin).toBe(line.split(" ")[0]);
    expect(free.filter((line) => !registry.commandOpenToAgents(line.split(" ")))).toEqual([]);
    expect(kept.filter((line) => registry.commandOpenToAgents(line.split(" ")))).toEqual([]);
  });
});
