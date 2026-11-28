// An installed operad: the CLI and the engine under one node_modules, no
// workspace around them, and a plugin in the home's plugin project (ADR 0012
// D4). Every process is a real one.

import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { ENGINE_VERSION, pluginProjectManifestPath, pluginProjectPath } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import type { main as cliMain } from "../src/main.ts";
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

  /** Starts one command of the installed operad. */
  const spawn = (...args: string[]) =>
    Bun.spawn({
      cmd: [process.execPath, cli, ...args],
      cwd: home,
      env: testEnv({ HOME: root, OPERAD_HOME: home }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

  /** Runs one command of the installed operad, which must succeed. */
  const operad = async (...args: string[]): Promise<string> => {
    const child = spawn(...args);
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const code = await child.exited;
    expect({ args, code, err: code === 0 ? "" : err }).toEqual({ args, code: 0, err: "" });
    return `${out}${err}`;
  };
  return { home, operad, spawn, app: join(root, "app") };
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

const RADIAN_LINE =
  "radian is no longer shipped with operad, so it is skipped; to use it, run `operad plugin add @operad-io/harness-radian`, or turn it off with `operad plugin disable radian`";

/** An installed home made before 0.5.1: radian on, beside another agent. */
async function withRadian() {
  const made = await installed();
  const path = join(made.home, "config.json");
  const config = JSON.parse(readFileSync(path, "utf8")) as { plugins: Record<string, unknown>; http?: unknown };
  config.plugins.radian = { module: "@operad-io/harness-radian", enabled: true };
  config.http = { enabled: false };
  writeFileSync(path, JSON.stringify(config));
  return { ...made, path };
}

const times = (text: string, part: string): number => text.split(part).length - 1;

/** The installed command's `plugin add` of radian, with a `bun add` that writes the package. */
async function addRadian(app: string, home: string) {
  const { main } = (await import(join(app, "node_modules", "@operad-io", "cli", "src", "main.ts"))) as {
    readonly main: typeof cliMain;
  };
  let said = "";
  let errors = "";
  const added = await main(["plugin", "add", "@operad-io/harness-radian"], {
    home,
    io: { write: (text) => (said += text), error: (text) => (errors += text) },
    pluginInstall: (cwd) => {
      const directory = join(cwd, "node_modules", "@operad-io", "harness-radian");
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "package.json"),
        JSON.stringify({ name: "@operad-io/harness-radian", version: ENGINE_VERSION, main: "index.js" }),
      );
      writeFileSync(
        join(directory, "index.js"),
        `export default { operadPlugin: 1, name: "radian", kind: "harness", version: "0.0.0" };\n`,
      );
      const project = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      project.dependencies["@operad-io/harness-radian"] = ENGINE_VERSION;
      writeFileSync(join(cwd, "package.json"), JSON.stringify(project));
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  return { added, said, errors };
}

describe("an installed operad over a home that has radian on", () => {
  test("init passes, doctor lists no problem for it, and a load check finds nothing", async () => {
    const { operad, spawn } = await withRadian();
    const init = await operad("init");
    expect(times(init, RADIAN_LINE)).toBe(1);
    const doctor = spawn("doctor");
    const report = await new Response(doctor.stdout).text();
    await doctor.exited;
    expect(report).toContain(`ok       ${RADIAN_LINE}\n`);
    expect(report.split("\n").filter((line) => line.startsWith("problem") && line.includes("radian"))).toEqual([]);
    // What a running `serve` asks before it moves to new code: no problem there.
    const check = spawn("check-load");
    const [out, code] = await Promise.all([new Response(check.stdout).text(), check.exited]);
    expect({ out, code }).toEqual({ out: "", code: 0 });
    expect(await operad("plugin", "list")).toContain(`radian  -  enabled  ${RADIAN_LINE}\n`);
    expect(await operad("plugin", "disable", "radian")).toContain("radian: disabled");
    expect(await operad("plugin", "list")).not.toContain(RADIAN_LINE);
  }, 60_000);

  test("serve starts, says the line once, and stops", async () => {
    const { operad, spawn } = await withRadian();
    const serve = spawn("serve");
    const errors = new Response(serve.stderr).text();
    try {
      const reader = serve.stdout.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      while (!seen.includes("serving ")) {
        const read = await reader.read();
        if (read.done) throw new Error(`serve ended first: ${seen}${await errors}`);
        seen += decoder.decode(read.value, { stream: true });
      }
      await operad("serve", "stop");
      expect(await serve.exited).toBe(0);
      expect(await errors).toBe(`${RADIAN_LINE}\n`);
    } finally {
      serve.kill("SIGKILL");
    }
  }, 60_000);

  test("a running serve takes up plugin add and then plugin enable, without a restart", async () => {
    const { home, operad, spawn, app } = await withRadian();
    const serve = spawn("serve");
    const errors = new Response(serve.stderr).text();
    try {
      const reader = serve.stdout.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      /** Reads until `serve` has started `count` times. */
      const serving = async (count: number): Promise<void> => {
        while (times(seen, "serving ") < count) {
          const read = await reader.read();
          if (read.done) throw new Error(`serve ended first: ${seen}${await errors}`);
          seen += decoder.decode(read.value, { stream: true });
        }
      };
      await serving(1);
      expect((await addRadian(app, home)).added).toBe(0);
      await serving(2);
      await operad("plugin", "enable", "radian");
      await serving(3);
      expect(times(seen, "reloading: settings")).toBe(2);
      await operad("serve", "stop");
      expect(await serve.exited).toBe(0);
      // Only the first start skipped it: the last one loaded the package.
      expect(await errors).toBe(`${RADIAN_LINE}\n`);
    } finally {
      serve.kill("SIGKILL");
    }
  }, 60_000);

  test("plugin check says the line, and plugin add installs the package for the entry the file has, turned off", async () => {
    const { home, path, operad, spawn, app } = await withRadian();
    const check = spawn("plugin", "check", "radian");
    const [out, code] = await Promise.all([new Response(check.stdout).text(), check.exited]);
    expect({ out, code }).toEqual({ out: `${RADIAN_LINE}\n`, code: 1 });

    const before = JSON.parse(readFileSync(path, "utf8")) as { plugins: Record<string, object> };
    const { added, said } = await addRadian(app, home);
    expect({ added, said }).toEqual({
      added: 0,
      said: `installed @operad-io/harness-radian@${ENGINE_VERSION} (plugin radian 0.0.0)\n\`operad plugin enable radian\` turns it on; it stays off until then\n`,
    });
    const after = JSON.parse(readFileSync(path, "utf8")) as { plugins: Record<string, object> };
    expect(after.plugins).toEqual({ ...before.plugins, radian: { ...before.plugins.radian, enabled: false } });
    expect(await operad("plugin", "enable", "radian")).toContain("radian: enabled");
    const checked = spawn("plugin", "check", "radian");
    const [text, status] = await Promise.all([new Response(checked.stdout).text(), checked.exited]);
    expect({ text, status }).toEqual({ text: "radian: ok\n", status: 0 });
  }, 60_000);

  test("plugin add installs the package for an entry that is off, which the skip line also reaches", async () => {
    const { home, path, operad, spawn, app } = await withRadian();
    await operad("plugin", "disable", "radian");
    const check = spawn("plugin", "check", "radian");
    expect(await new Response(check.stdout).text()).toBe(`${RADIAN_LINE}\n`);
    const before: unknown = JSON.parse(readFileSync(path, "utf8"));
    const { added, errors } = await addRadian(app, home);
    expect({ added, errors }).toEqual({ added: 0, errors: "" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(before);
    // With the package there, the name is taken as any configured one is.
    const again = await addRadian(app, home);
    expect(again.added).not.toBe(0);
    expect(again.errors).toContain('plugin "radian": already configured');
  }, 60_000);
});
