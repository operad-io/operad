// An installed operad: the CLI and the engine under one node_modules, no
// workspace around them, and a plugin in the home's plugin project (ADR 0012
// D4). Every process is a real one.

import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { ENGINE_VERSION, pluginProjectManifestPath, pluginProjectPath } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { testEnv } from "./env.ts";

afterAll(cleanupTempRoots);

const PACKAGES = join(import.meta.dir, "../..");

interface Manifest {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

function manifest(directory: string): Manifest {
  return JSON.parse(readFileSync(join(PACKAGES, directory, "package.json"), "utf8")) as Manifest;
}

/** Copies the CLI and every operad package it depends on into `<app>/node_modules`; returns the command. */
function installCli(app: string): string {
  const directories = new Map(
    [PACKAGES, join(PACKAGES, "harness")]
      .flatMap((parent) => readdirSync(parent).map((name) => relative(PACKAGES, join(parent, name))))
      .filter((directory) => existsSync(join(PACKAGES, directory, "package.json")))
      .map((directory) => [manifest(directory).name, directory] as const),
  );
  const copied = new Set<string>();
  const queue = ["@operad-io/cli"];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const directory = directories.get(name);
    if (directory === undefined || copied.has(name)) continue;
    copied.add(name);
    cpSync(join(PACKAGES, directory), join(app, "node_modules", name), {
      recursive: true,
      filter: (source) => !["node_modules", "test"].includes(basename(source)),
    });
    queue.push(...Object.keys(manifest(directory).dependencies ?? {}));
  }
  return join(app, "node_modules", "@operad-io", "cli", "bin", "operad.ts");
}

// The plugins in the home's project, by package: one operad installs when it is
// turned on, and one a person added from npm.
const IN_HOME: Readonly<Record<string, string>> = { "@operad-io/terminal": "terminal", "operad-added": "added" };

function installInHome(home: string): void {
  for (const [packageName, name] of Object.entries(IN_HOME)) {
    const directory = join(pluginProjectPath(home), "node_modules", packageName);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ version: ENGINE_VERSION, main: "index.js" }));
    writeFileSync(
      join(directory, "index.js"),
      `export default { operadPlugin: 1, name: ${JSON.stringify(name)}, kind: "domain", version: "0.0.0" };\n`,
    );
  }
  writeFileSync(
    pluginProjectManifestPath(home),
    JSON.stringify({ dependencies: Object.fromEntries(Object.keys(IN_HOME).map((name) => [name, ENGINE_VERSION])) }),
  );
}

/** A harness that is a file of the home and answers every call. */
const HARNESS = `export default {
  operadPlugin: 1, name: "echo", kind: "harness", version: "0.0.0",
  capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
  steps: [{
    name: "agent", resumable: true, results: ["done", "failed", "interrupted", "waiting"],
    run: () => ({ result: "done", data: { finalMessage: "hello from the agent", sessionId: "s-1" } }),
  }],
};
`;

/** An installed operad with a new home that has chats, a bot, an agent and the terminal package. */
async function installed() {
  const root = await tempRoot();
  const cli = installCli(join(root, "app"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "echo.js"), HARNESS);
  const shipped = ["chat", "shell", "pool", "dev", "memory", "bot"];
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: {
        ...Object.fromEntries(shipped.map((name) => [name, { module: `@operad-io/${name}` }])),
        echo: { module: "./echo.js" },
        ...Object.fromEntries(Object.entries(IN_HOME).map(([module, name]) => [name, { module }])),
      },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  installInHome(home);

  /** Runs one command of the installed operad, which must succeed. */
  const operad = async (...args: string[]): Promise<string> => {
    const child = Bun.spawn({
      cmd: [process.execPath, cli, ...args],
      cwd: home,
      env: testEnv({ HOME: root, OPERAD_HOME: home }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const code = await child.exited;
    expect({ args, code, err: code === 0 ? "" : err }).toEqual({ args, code: 0, err: "" });
    return `${out}${err}`;
  };
  return { home, operad };
}

/** Sends a message to a new chat of the bot and runs the reply's run process. */
async function reply(operad: (...args: string[]) => Promise<string>) {
  await operad("bot:chat", "bot:default", "--agent", "echo", "--message", "hi");
  const [run] = JSON.parse(await operad("running", "--json")) as { readonly runId: string }[];
  await operad("run-internal", run?.runId ?? "");
  return { history: await operad("history", "chat:C-0001"), shown: await operad("show", "chat:C-0001") };
}

describe("a run of an installed operad", () => {
  test("loads the plugins installed into the home, and the reply is written", async () => {
    const { operad } = await installed();
    const { history, shown } = await reply(operad);
    expect(history).not.toContain("import failed");
    expect(shown).toContain("hello from the agent");
  }, 60_000);

  test("that cannot load a plugin for its step says so in the chat, and the message stays queued", async () => {
    const { home, operad } = await installed();
    // Loads in the run's process and not in the step's worker.
    writeFileSync(
      join(home, "main-only.js"),
      `if (!Bun.isMainThread) throw new Error("cannot load here");
export default { operadPlugin: 1, name: "main-only", kind: "domain", version: "0.0.0" };
`,
    );
    const path = join(home, "config.json");
    const config = JSON.parse(readFileSync(path, "utf8")) as { plugins: Record<string, unknown> };
    config.plugins["main-only"] = { module: "./main-only.js" };
    writeFileSync(path, JSON.stringify(config));

    const { history, shown } = await reply(operad);
    expect(history).toContain("run failed");
    expect(shown).toContain("The reply failed: ");
    expect(shown).toContain("cannot load here");
    const row = JSON.parse(await operad("show", "chat:C-0001", "--json")) as Record<string, unknown>;
    expect(JSON.stringify(row)).toContain('"queuedCount":1');
  }, 60_000);
});
