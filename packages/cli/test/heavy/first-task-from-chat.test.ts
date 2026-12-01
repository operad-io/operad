// The first dev task starts from a bot chat (ADR 0030 D19): the agent makes the
// plan and task with operad's tools, the confirmation shows in that chat, and
// running the command the chat shows starts the task. The merge still waits.

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openMcpTools } from "@operad-io/mcp";
import { cleanupTempRoots } from "../../../engine/test/plugin/support.ts";
import { makeHome } from "@operad-io/engine/testing";
import { operad } from "@operad-io/test-support";
import { testEnv } from "../env.ts";
import { CHAT_RECORD } from "../fixtures/chat-task-harness.ts";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../../bin/operad.ts", import.meta.url));
const HARNESS = fileURLToPath(new URL("../fixtures/chat-task-harness.ts", import.meta.url));
const DEV_JSON = JSON.stringify({
  name: "repo",
  mainBranch: "main",
  workers: { fake: { use: "harness-fake/agent", args: [] } },
  gate: { commands: ["true"] },
  reviewer: { use: "harness-fake/agent", args: [] },
});

/**
 * Resolves when `check` is true. It looks again on every write in `directory`;
 * a watch can miss an event under load, so a look every 100 ms backs it.
 */
function until(directory: string, check: () => Promise<boolean>, what: () => string): Promise<void> {
  return new Promise((resolve, reject) => {
    mkdirSync(directory, { recursive: true });
    let settled = false;
    let checking = false;
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      watcher.close();
      clearInterval(look);
      clearTimeout(limit);
      if (error === undefined) resolve();
      else reject(error instanceof Error ? error : new Error(String(error)));
    };
    const evaluate = (): void => {
      if (settled || checking) return;
      checking = true;
      check().then(
        (done) => {
          checking = false;
          if (done) finish();
        },
        (error: unknown) => finish(error),
      );
    };
    const watcher = watch(directory, evaluate);
    watcher.on("error", finish);
    const look = setInterval(evaluate, 100);
    const limit = setTimeout(() => finish(new Error(`timed out waiting for ${what()}`)), 45_000);
    evaluate();
  });
}

interface Transcript {
  readonly tail?: string;
  readonly data?: {
    readonly pending?: readonly { readonly object: string; readonly title: string; readonly actions: readonly string[] }[];
  };
}

describe("a bot chat that asks for a change", () => {
  test(
    "ends with a task waiting for a confirm in that chat, and confirming it there starts it",
    async () => {
      const { home, root } = await makeHome({
        plugins: {
          chat: { module: "@operad-io/chat", enabled: true },
          bot: { module: "@operad-io/bot", enabled: true },
          shell: { module: "@operad-io/shell", enabled: true },
          pool: { module: "@operad-io/pool", enabled: true },
          dev: { module: "@operad-io/dev", enabled: true },
          "harness-fake": { module: HARNESS, enabled: true },
        },
        extra: { http: { enabled: false } },
      });
      const repository = join(root, "repo");
      mkdirSync(join(repository, ".operad"), { recursive: true });
      const git = (...args: string[]): string =>
        execFileSync("git", ["-C", repository, ...args], { encoding: "utf8" });
      git("init", "-q", "-b", "main");
      git("config", "user.name", "test");
      git("config", "user.email", "test@example.com");
      writeFileSync(join(repository, "README.md"), "# fixture\n");
      writeFileSync(join(repository, ".gitignore"), ".operad/\n.operad-worktrees/\n");
      git("add", "-A");
      git("commit", "-qm", "start");
      writeFileSync(join(repository, ".operad", "dev.json"), DEV_JSON);
      const start = git("rev-parse", "main");
      // The fake reviewer holds its first call until released; this marker says
      // that call has already happened.
      writeFileSync(join(root, "review-once"), "started\n");

      const env = { FAKE_HARNESS_DIR: root };
      const cli = async (args: readonly string[]): Promise<string> => {
        const result = await operad(home, args, { cwd: root, env });
        if (result.code !== 0) throw new Error(`operad ${args.join(" ")} (${result.code}): ${result.err}`);
        return result.out.trim();
      };
      await cli(["dev", "repo", "add", repository]);

      const output = join(root, "serve.out");
      const fd = openSync(output, "w");
      const serve = Bun.spawn({
        cmd: [process.execPath, CLI_ENTRY, "serve"],
        cwd: root,
        env: { ...testEnv(env), OPERAD_HOME: home, OPERAD_SERVE_INTERVAL_MS: "100" },
        stdin: "ignore",
        stdout: fd,
        stderr: fd,
      });
      closeSync(fd);
      const served = (): string => (existsSync(output) ? readFileSync(output, "utf8") : "");
      const waitFor = (what: string, check: () => Promise<boolean>): Promise<void> =>
        until(join(root, "store"), check, () => `${what}\n${served()}`);
      // What a client reads of the chat.
      const client = await openMcpTools({ home });
      const transcript = async (): Promise<Transcript> =>
        (await client.call("section", { id: "chat:C-0001", section: "transcript" }))
          .structuredContent as Transcript;

      try {
        await cli(["bot:chat", "bot:default", "--agent", "harness-fake", "--message", "add a greeting to repo"]);
        const record = join(root, CHAT_RECORD);
        await waitFor("the agent to reply", async () => existsSync(record));
        const { prompt, answers } = JSON.parse(readFileSync(record, "utf8")) as {
          prompt: string;
          answers: { error: boolean; text: string }[];
        };
        expect(prompt).toContain("make it a task");
        expect(answers.map((answer) => answer.error)).toEqual([false, false, false, true]);
        expect(answers[0]?.text).toContain(repository);
        // The agent's own confirm is refused: it stays the owner's.
        expect(answers[3]?.text).toContain('action "dev:confirm" is not allowed through MCP');
        const plan = answers[1]?.text ?? "";
        const task = answers[2]?.text ?? "";

        await waitFor("the chat to show what waits", async () => (await transcript()).data?.pending !== undefined);
        const shown = await transcript();
        expect(shown.data?.pending).toEqual([
          { object: `plan:repo/${plan}`, title: "Add a greeting", actions: ["dev:confirm", "dev:cancel"] },
        ]);
        expect(shown.tail).toContain("**Pending:** Add a greeting");
        const listed = (await client.call("pending", {})).structuredContent as {
          items: { object?: string; covers?: string[] }[];
        };
        expect(listed.items.find((item) => item.object === `plan:repo/${plan}`)?.covers).toContain("chat:C-0001");
        const state = async (): Promise<string | undefined> => {
          const page = JSON.parse(await cli(["list", "task", "--filter", "all", "--json"])) as {
            rows: { id: string; state: string }[];
          };
          return page.rows.find((row) => row.id === task)?.state;
        };
        expect(await state()).toBe("proposed");

        // The command exactly as the chat shows it.
        const command = /`operad (dev:confirm \S+)`/.exec(shown.tail ?? "")?.[1];
        if (command === undefined) throw new Error(`no confirm command in ${shown.tail}`);
        await cli(command.split(" "));

        expect((await transcript()).data?.pending).toBeUndefined();
        // The announce step marks the task waiting before it asks, so the row
        // can say waiting a moment before the wait reaches the log; its order
        // keeps the item's actions right from the start. Wait for the item a
        // person sees, then for the row that follows it.
        await waitFor("the task to wait for the merge", async () =>
          (await cli(["pending"])).includes("the task is ready to merge"),
        );
        await waitFor("the task row to say waiting", async () => (await state()) === "waiting");
        expect(git("rev-parse", "main")).toBe(start);
      } finally {
        await client.close();
        serve.kill("SIGTERM");
        await serve.exited;
      }
    },
    90_000,
  );
});
