import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readProcessTable } from "@operad-io/engine/platform";
import { endEnvCarriers } from "@operad-io/engine/testing";
import { makeRemote } from "../git-support.ts";
import { cleanupTempRoots, osTempRoot } from "../support.ts";
import { operad as runCli } from "@operad-io/test-support";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../../../cli/bin/operad.ts", import.meta.url));
const ENGINE = fileURLToPath(new URL("../../../engine/src/index.ts", import.meta.url));

interface RunResult {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

function runOperad(
  home: string,
  cwd: string,
  args: readonly string[],
  input?: string,
): Promise<RunResult> {
  return runCli(home, args, {
    cwd,
    ...(input === undefined ? {} : { input }),
  });
}

/** A worker that fails at once, so nothing after the start runs. */
function workerSource(): string {
  return [
    `import { definePlugin } from ${JSON.stringify(ENGINE)};`,
    `export default definePlugin({`,
    `  name: "fake", kind: "harness", version: "0.0.0",`,
    `  steps: [{ name: "agent", results: ["done", "failed", "interrupted"],`,
    `    async run() { return { result: "failed", data: {} }; } }],`,
    `});`,
    ``,
  ].join("\n");
}

/** Reads a stream until its text holds the line; a stream that ends first gives what it said. */
async function untilLine(stream: ReadableStream<Uint8Array>, line: string): Promise<string> {
  const decoder = new TextDecoder();
  let seen = "";
  for await (const chunk of stream) {
    seen += decoder.decode(chunk, { stream: true });
    if (seen.includes(line)) break;
  }
  return seen;
}

describe("a fresh home follows the Quickstart", () => {
  test("operad init, then the Quickstart's commands in order, start the task", async () => {
    const root = await osTempRoot();
    const home = join(root, "home");
    mkdirSync(join(root, "tmp"), { recursive: true });
    const repository = (await makeRemote(root)).repository;
    const workerPath = join(root, "fake-worker.ts");
    writeFileSync(workerPath, workerSource());

    // A pi on PATH keeps a new home from installing pi from the network; the
    // Quickstart test uses its own fake harness and does not need an agent.
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pi"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "pi"), 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
    const init = await (async () => {
      try {
        return await runOperad(home, repository, ["init"]);
      } finally {
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
      }
    })();
    // A failing check does not stop the config from being written; the checks
    // are not what this test is about.
    expect(init.out).toContain("created");
    const configPath = join(home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      plugins: Record<string, unknown>;
      http: Record<string, unknown>;
    };
    const names = Object.keys(config.plugins);
    expect(names).toContain("chat");
    expect(names).toContain("bot");
    expect(names).toContain("memory");
    expect(names).toContain("shell");
    expect(names).toContain("dev");
    expect(names).toContain("pool");
    // Step 1: dev runs its workers through pool; the Quickstart turns them on,
    // which leaves a new home as it is and helps a home made earlier.
    for (const plugin of ["shell", "pool", "dev"]) {
      const enabled = await runOperad(home, repository, ["plugin", "enable", plugin]);
      expect(enabled.code).toBe(0);
    }
    const configured = JSON.parse(readFileSync(configPath, "utf8")) as {
      plugins: Record<string, unknown>;
      http: Record<string, unknown>;
    };
    const enabledNames = Object.keys(configured.plugins);
    expect(enabledNames).toContain("pool");
    expect(enabledNames.indexOf("pool")).toBeLessThan(enabledNames.indexOf("dev"));
    configured.plugins.fake = { module: workerPath, enabled: true };
    // The default port may be in use on the machine that runs the test.
    configured.http = { ...configured.http, enabled: false };
    writeFileSync(configPath, `${JSON.stringify(configured, null, 2)}\n`);

    const add = await runOperad(home, repository, ["dev", "repo", "add", "."]);
    expect(add.code).toBe(0);
    writeFileSync(
      join(repository, ".operad", "dev.json"),
      `${JSON.stringify({
        name: "repository",
        workers: { fake: { use: "fake/agent" } },
        gate: { commands: ["true"], commandTimeoutSecs: 60 },
        reviewer: { use: "fake/agent" },
      })}\n`,
    );
    const plan = await runOperad(
      home,
      repository,
      ["dev", "plan", "add", "--slug", "hello", "--title", "Add a greeting"],
      "Say hello.\n",
    );
    expect(plan.code).toBe(0);
    expect(plan.out.trim()).toBe("P-0001-hello");
    const task = await runOperad(
      home,
      repository,
      ["dev", "task", "add", "--plan", "P-0001-hello", "--slug", "greet", "--title", "Print the greeting"],
      "Print hello.\n",
    );
    expect(task.code).toBe(0);
    expect((await runOperad(home, repository, ["dev:confirm", "P-0001-hello"])).code).toBe(0);
    // Step 2: a new plan's auto level is off, so the Quickstart starts the plan's tasks itself.
    const auto = await runOperad(home, repository, ["dev:auto", "P-0001-hello", "--level", "run"]);
    expect(auto.code).toBe(0);

    const serve = Bun.spawn({
      cmd: [process.execPath, CLI_ENTRY, "serve"],
      cwd: repository,
      // The fake pi again, so `serve` installs none from the network.
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        OPERAD_HOME: home,
        // A worker's temporary files are under the test's root, removed with it.
        TMPDIR: join(root, "tmp"),
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    // Drain stderr so a chatty serve cannot fill the pipe and stall.
    void new Response(serve.stderr).text();
    try {
      // serve prints each change of a task's phase; the task leaves ready when it starts.
      // The bound only ends a wait that never gets its line, so serve is stopped below.
      const said = await Promise.race([
        untilLine(serve.stdout, "T-0001-greet ready -> running"),
        Bun.sleep(20_000).then(() => "no start in 20 seconds"),
      ]);
      expect(said).toContain("T-0001-greet ready -> running");
      // A stop of the test run signals its process group: serve has to be in it.
      const rows = await readProcessTable();
      const groupOf = (pid: number): number | undefined => rows.find((row) => row.pid === pid)?.pgid;
      expect(groupOf(serve.pid)).toBe(groupOf(process.pid));
      const pending = await runOperad(home, repository, ["pending"]);
      expect(pending.out).not.toContain("plugin pool is not loaded");
    } finally {
      serve.kill("SIGKILL");
      await serve.exited;
      // What serve started carries the home; none may write after the test
      // removes the root.
      await endEnvCarriers("OPERAD_HOME", home);
    }
  }, 60_000);
});
