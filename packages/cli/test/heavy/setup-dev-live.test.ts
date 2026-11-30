// A repository registered by an approved Setup Dev proposal is usable at once
// (ADR 0030 D15): the serve that is already running registers it, and a task of
// a confirmed plan starts with no other step (ADR 0002 D4).

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots } from "../../../engine/test/plugin/support.ts";
import { makeHome } from "@operad-io/engine/testing";
import { operad } from "@operad-io/test-support";
import { testEnv } from "../env.ts";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../../bin/operad.ts", import.meta.url));
const FAKE_HARNESS = fileURLToPath(new URL("../fixtures/fake-harness.ts", import.meta.url));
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

describe("a repository Setup Dev registers in a running serve", () => {
  // `off` is a home made earlier with dev off: approving also turns plugins on,
  // so the running serve reloads its configuration.
  test.each([["on"], ["off"]])(
    "gets its confirmed task started without a restart, with dev %s before approval",
    async (dev) => {
      const enabled = dev === "on";
      const made = await makeHome({
        plugins: {
          chat: { module: "@operad-io/chat", enabled: true },
          bot: { module: "@operad-io/bot", enabled: true },
          shell: { module: "@operad-io/shell", enabled },
          pool: { module: "@operad-io/pool", enabled },
          dev: { module: "@operad-io/dev", enabled },
          "harness-fake": { module: FAKE_HARNESS, enabled: true },
        },
        extra: { http: { enabled: false } },
      });
      const { home, root } = made;
      const repository = join(root, "repo");
      mkdirSync(repository, { recursive: true });
      const git = (...args: string[]): void => {
        execFileSync("git", ["-C", repository, ...args], { stdio: "ignore" });
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "test");
      git("config", "user.email", "test@example.com");
      writeFileSync(join(repository, "README.md"), "# fixture\n");
      writeFileSync(join(repository, ".gitignore"), ".operad/\n.operad-worktrees/\n");
      git("add", "-A");
      git("commit", "-qm", "start");
      // The fake reviewer holds its first call until released; this marker says
      // that call has already happened.
      writeFileSync(join(root, "review-once"), "started\n");

      const env = { FAKE_HARNESS_DIR: root };
      const cli = async (args: readonly string[], input?: string): Promise<string> => {
        const result = await operad(home, args, {
          cwd: repository,
          env,
          ...(input === undefined ? {} : { input }),
        });
        if (result.code !== 0) throw new Error(`operad ${args.join(" ")} (${result.code}): ${result.err}`);
        return result.out.trim();
      };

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

      try {
        // Serve is up and ticking before anything is proposed.
        await waitFor("serve to run", async () => !(await cli(["doctor"]).catch(String)).includes("serve is not running"));

        await cli(["bot", "setup-dev", "default", repository], DEV_JSON);
        const id = /bot-proposal:\S+/.exec(await cli(["pending"]))?.[0];
        if (id === undefined) throw new Error("no proposal in pending");
        await cli(["bot:approve", id]);

        await waitFor("the repository to be registered", async () => {
          const listed = await operad(home, ["dev", "repo", "list"], { cwd: repository, env });
          return listed.code === 0 && /^repo\b/m.test(listed.out);
        });

        const plan = await cli(["dev", "plan", "add", "--slug", "hello", "--title", "Hello"], "Say hello.\n");
        const task = await cli(["dev", "task", "add", "--plan", plan, "--slug", "greet", "--title", "Greet"], "Greet.\n");
        // Nothing but the confirmation: no `dev:auto`, no `start`.
        // A scheduler pass that read the tasks before this one was added can
        // write the plan's count back to none until the next pass.
        await waitFor("the confirmation to be accepted", async () => {
          const confirmed = await operad(home, ["dev:confirm", plan], { cwd: repository, env });
          if (confirmed.code === 0) return true;
          if (confirmed.err.includes("is a draft with no tasks")) return false;
          throw new Error(`dev:confirm (${confirmed.code}): ${confirmed.err}`);
        });

        let state: string | undefined;
        await waitFor(`the task to reach the merge, last seen ${state ?? "never"}`, async () => {
          const page = JSON.parse(await cli(["list", "task", "--filter", "all", "--json"])) as {
            rows: { id: string; state: string }[];
          };
          state = page.rows.find((row) => row.id === task)?.state;
          return state === "waiting";
        });
        // The same process served from before the proposal to the end.
        expect(serve.exitCode).toBeNull();
        // `run`, not `merge`: the passed task waits for the person.
        expect(await cli(["pending"])).toContain("the task is ready to merge");
        expect(await cli(["history", task])).toContain("verify pass");
      } finally {
        serve.kill("SIGTERM");
        await serve.exited;
      }
    },
    90_000,
  );
});
