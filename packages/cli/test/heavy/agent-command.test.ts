/**
 * A chat's agent runs through the `command` tool only what a plugin opens to
 * it (ADR 0013 D7); a person's command line is not affected, and a lead runs the
 * rest only as the owner lists it (D9).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginRegistry, SqlitePluginStore } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "@operad-io/engine/testing";
import { createBotPlugin } from "@operad-io/bot";
import { createChatPlugin } from "@operad-io/chat";
import dev from "@operad-io/dev";
import { openMcpTools } from "@operad-io/mcp";
import { createMemoryPlugin } from "@operad-io/memory";
import pool from "@operad-io/pool";
import { createShellPlugin } from "@operad-io/shell";
import cron from "@operad-io/source-cron";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../../../cli/bin/operad.ts", import.meta.url));
const pluginAt = (name: string): string => fileURLToPath(new URL(`../../../${name}/src/index.ts`, import.meta.url));

function git(cwd: string, args: readonly string[]): void {
  const result = Bun.spawnSync({ cmd: ["git", "-C", cwd, ...args], stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

/** A home with `dev` on and one repository, `repo`, that a person registered. */
async function devHome() {
  const root = await tempRoot();
  const home = join(root, "home");
  const repository = join(root, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(repository, { recursive: true });
  git(repository, ["init", "-q"]);
  git(repository, ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "start"]);
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: [pluginAt("chat"), pluginAt("dev")],
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
      // What the owner lets a lead do; it opens nothing to a chat's agent.
      mcp: { actions: ["dev:repo", "dev:task", "dev:task update"], confirmActions: [] },
    }),
  );
  const run = async (caller: string | undefined, verb: string, args: readonly string[], input?: string) => {
    const tools = await openMcpTools({ home, ...(caller === undefined ? {} : { caller }) });
    try {
      const result = await tools.call("command", {
        plugin: "dev",
        verb,
        args: [...args],
        ...(input === undefined ? {} : { input }),
      });
      return { refused: result.isError === true, text: result.content[0]?.text ?? "" };
    } finally {
      await tools.close();
    }
  };
  expect((await run(undefined, "repo", ["add", repository, "--name", "repo"])).refused).toBe(false);
  return { home, run };
}

const REFUSAL = "an agent may not run this command, and nothing was changed; ask the person to run it: operad ";

describe("the command tool of a chat's agent", () => {
  test("refuses to remove a repository, and the person's command line still removes it", async () => {
    const s = await devHome();
    const refused = await s.run("chat:C-0001", "repo", ["remove", "repo"]);
    expect(refused).toEqual({ refused: true, text: `${REFUSAL}dev repo remove repo` });
    expect((await s.run("chat:C-0001", "repo", ["list"])).text).toStartWith("repo  ");

    const env: Record<string, string | undefined> = { ...process.env, OPERAD_HOME: s.home };
    delete env.OPERAD_SERVE_SUPERVISED;
    const cli = Bun.spawn({ cmd: [process.execPath, CLI_ENTRY, "dev", "repo", "remove", "repo"], env, stdout: "pipe", stderr: "pipe" });
    expect(await new Response(cli.stdout).text()).toContain("removed repo");
    expect(await cli.exited).toBe(0);
    expect((await s.run(undefined, "repo", ["list"])).text).toContain("no repositories");
  });

  test("still adds a plan and its task, and may not change or start the task", async () => {
    const s = await devHome();
    const plan = await s.run("chat:C-0001", "plan", ["add", "--repo", "repo", "--slug", "greet", "--title", "Greet"], "Say hello.\n");
    expect(plan.refused).toBe(false);
    const task = await s.run(
      "chat:C-0001",
      "task",
      ["add", "--repo", "repo", "--plan", plan.text.trim(), "--slug", "hello", "--title", "Hello"],
      "Do it.\n",
    );
    expect(task.refused).toBe(false);
    const id = task.text.trim();
    expect(await s.run("chat:C-0001", "task", ["update", id, "--title", "Other words"])).toEqual({
      refused: true,
      text: `${REFUSAL}dev task update ${id} --title 'Other words'`,
    });
    expect((await s.run("chat:C-0001", "task", ["edit", id], "Do something else.\n")).refused).toBe(true);
    expect((await s.run("chat:C-0001", "start", [id])).refused).toBe(true);
    // A lead, whose tools serve no object, changes it: the owner lists `dev:task update`.
    expect((await s.run(undefined, "task", ["update", id, "--title", "Other words"])).refused).toBe(false);
  });

  test("refuses an agent that works on something other than a chat", async () => {
    const s = await devHome();
    expect((await s.run("task:repo/T-0001", "repo", ["remove", "repo"])).refused).toBe(true);
  });
});

describe("the commands open to an agent", () => {
  test("are those of ADR 0013 D7", async () => {
    const root = await tempRoot();
    const store = new SqlitePluginStore({ root: join(root, "store") });
    const plugins = [createChatPlugin(), dev, pool, createShellPlugin(), createMemoryPlugin(), createBotPlugin(), cron];
    const registry = new PluginRegistry(
      plugins,
      { home: root, cwd: root, store, storeRoot: store.root },
    );
    const open = [
      "chat attach",
      "dev repo list",
      "dev plan add",
      "dev task add",
      "dev reruns",
      "bot skill",
      "bot mcp",
      "bot setting",
      "bot setup-dev",
      "bot setup-git",
      "bot setup",
      "bot schedule",
      "bot plugin",
      "bot telegram-user",
      "bot follow-up",
      "bot follow-ups",
      "memory search",
      "memory read",
      "memory propose",
      "cron routines list",
    ];
    const closed = [
      "dev repo add",
      "dev repo remove",
      "dev repo",
      "dev task edit",
      "dev task update",
      "dev start",
      "memory score",
      ...["add", "edit", "to-flow", "pause", "resume", "remove"].map((use) => `cron routines ${use}`),
    ];
    const answer = (line: string) => [line, registry.commandOpenToAgents(line.split(" "), "chat:C-0001")];
    expect(open.map(answer)).toEqual(open.map((line) => [line, true]));
    expect(closed.map(answer)).toEqual(closed.map((line) => [line, false]));
    // Every command a plugin declares is in one of the two lists.
    const listed = new Set([...open, ...closed].map((line) => line.split(" ").slice(0, 2).join(" ")));
    const declared = plugins.flatMap((plugin) =>
      ("commands" in plugin ? (plugin.commands ?? []) : []).map((command) => `${plugin.name} ${command.name}`),
    );
    expect(declared.filter((name) => !listed.has(name))).toEqual([]);
    store.close();
  });
});
