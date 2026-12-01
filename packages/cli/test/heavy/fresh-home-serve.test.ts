import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { killProcessGroup } from "@operad-io/engine/platform";
import { alive, cleanupTempRoots, endEnvCarriers, tempRoot } from "../../../engine/test/plugin/support.ts";
import { testEnv } from "../env.ts";
import { waitForServeFile } from "../serve-file.ts";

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
  // A kept claude worker leads a group of its own and outlives serve. One that
  // is still starting writes Bun's cache into the root after the last test.
  for (const home of homes) await endEnvCarriers("OPERAD_HOME", home);
  await cleanupTempRoots();
}

afterAll(cleanupRoots);

const CLI_ENTRY = fileURLToPath(new URL("../../bin/operad.ts", import.meta.url));

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** The pi operad would have installed in the home, so a new home needs no network. */
function homePi(home: string): void {
  const dir = join(home, "plugins", "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.7.0",
      exports: { ".": "./dist/index.js" },
      bin: { pi: "dist/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), "export const marker = 1;\n");
  executable(join(dir, "dist", "cli.js"), "#!/bin/sh\nexit 0\n");
}

/** What the test reads of one pending item. */
interface Waiting {
  readonly runId: string;
  readonly actions: readonly { readonly plugin: string; readonly action: string }[];
}

interface Started {
  /** What `operad pending --json` prints while serve runs. */
  readonly pending: readonly Waiting[];
  readonly serveErrors: string;
  /** What `operad doctor` prints while serve runs. */
  readonly doctor: string;
  readonly plugins: readonly string[];
  readonly root: string;
  readonly bunHome: string;
}

/** Runs `init`, then `serve` as a real process on the new home, and asks what waits. */
async function freshHome(agents: Readonly<Record<string, string>>, prepare: (home: string) => void): Promise<Started> {
  const root = await tempRoot();
  const bunHome = join(root, "bun-home");
  mkdirSync(bunHome, { recursive: true });
  const home = join(root, "home");
  homes.push(home);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  symlinkSync(process.execPath, join(bin, "bun"));
  for (const [name, script] of Object.entries(agents)) executable(join(bin, name), script);
  prepare(home);
  // pi's install fails here, but a first install still writes in the cache
  // directory: this one is the test's own, not the machine's.
  const cache = join(bunHome, "cache");
  const env = {
    // A registry that cannot answer: a home with no pi downloads nothing, as offline.
    ...testEnv({ PATH: `${bin}:/usr/bin:/bin`, HOME: bunHome, BUN_CONFIG_REGISTRY: "http://127.0.0.1:9/" }),
    OPERAD_HOME: home,
    // A worker's temporary files are under the test's root, removed with it.
    TMPDIR: join(root, "tmp"),
    BUN_INSTALL_CACHE_DIR: cache,
    BUN_INSTALL: bunHome,
    OPERAD_SERVE_INTERVAL_MS: "200",
  };
  const run = async (args: readonly string[], codes: readonly number[] = [0]): Promise<string> => {
    const child = Bun.spawn(
      Object.assign(
        {
          cmd: [process.execPath, CLI_ENTRY, ...args],
          env,
          stdin: "ignore" as const,
          stdout: "pipe" as const,
          stderr: "pipe" as const,
        },
        { detached: true },
      ),
    );
    children.push({ child, group: true });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(codes).toContain(await child.exited);
    expect({ args, err }).toEqual({ args, err: "" });
    return out;
  };
  await run(["init"]);
  const file = join(home, "config.json");
  const config = JSON.parse(readFileSync(file, "utf8")) as { plugins: Record<string, unknown>; http: { port: number } };
  config.http.port = 0;
  writeFileSync(file, JSON.stringify(config));

  const serve = Bun.spawn(
    Object.assign(
      {
        cmd: [process.execPath, CLI_ENTRY, "serve"],
        env,
        stdin: "ignore" as const,
        stdout: "pipe" as const,
        stderr: "pipe" as const,
      },
      { detached: true },
    ),
  );
  children.push({ child: serve, group: true });
  const errors = new Response(serve.stderr).text();
  try {
    const reader = serve.stdout.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("serving ")) {
      const read = await reader.read();
      if (read.done) throw new Error(`serve ended before it was serving: ${seen}${await errors}`);
      seen += decoder.decode(read.value, { stream: true });
    }
    reader.releaseLock();
    // With a claude on PATH, serve installs pi once it is serving; with none,
    // init did. Serve's install has ended when its log is written.
    if ("claude" in agents) {
      const log = join(home, "store", "logs", "pi", "install.log");
      // The limit is under the test's own, so a missing log ends in the finally.
      await waitForServeFile(log, serve, Date.now() + 20_000);
    }
    expect(existsSync(cache)).toBe(true);
    const pending = JSON.parse(await run(["pending", "--json"])) as Waiting[];
    const doctor = await run(["doctor"], [0, 1]);
    await run(["serve", "stop"]);
    await serve.exited;
    return { pending, doctor, serveErrors: await errors, plugins: Object.keys(config.plugins), root, bunHome };
  } finally {
    killProcessGroup(serve.pid, "SIGKILL");
    await serve.exited;
  }
}

describe("serve on a new home with nothing set up", () => {
  test("the fresh home's Bun folder is inside the root removed after the test", async () => {
    const started = await freshHome({}, homePi);
    expect(started.bunHome.startsWith(`${started.root}/`)).toBe(true);
  });

  test("cleanup ends a process that outlived serve before it removes the root", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    homes.push(home);
    // What a kept worker is to this file: its own group, the home in its environment.
    const straggler = Bun.spawn(
      Object.assign(
        {
          cmd: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
          env: testEnv({ OPERAD_HOME: home }),
          stdin: "ignore" as const,
          stdout: "ignore" as const,
          stderr: "ignore" as const,
        },
        { detached: true },
      ),
    );
    try {
      await cleanupRoots();

      expect(alive(straggler.pid)).toBe(false);
      expect(existsSync(root)).toBe(false);
    } finally {
      straggler.kill("SIGKILL");
      await straggler.exited;
    }
  });

  test("with no agent but operad's pi and no token, only the bot's login waits", async () => {
    const started = await freshHome({}, homePi);
    expect(started.plugins).toEqual(expect.arrayContaining(["telegram", "dev", "pool", "terminal", "codex", "pi"]));
    expect(started.doctor).toContain("ok       plugin terminal is loaded");
    expect(started.serveErrors).toBe("");
    // The login of the one agent the home has; nothing from the plugins that are not set up.
    expect(started.pending.map((item) => item.runId)).toEqual(["bot:login:default"]);
    expect(started.pending[0]?.actions).toEqual([{ plugin: "bot", action: "login" }]);
  });

  test("with only a signed-in claude, nothing waits: the pi that is not there asks for no login", async () => {
    const claude = [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "2.1.319 (Claude Code)"; exit 0; fi',
      'if [ "$1" = "auth" ]; then printf \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n\'; exit 0; fi',
      "exit 1",
      "",
    ].join("\n");
    const started = await freshHome({ claude }, () => undefined);
    expect(started.plugins).toContain("pi");
    expect(started.doctor).toContain("ok       plugin terminal is loaded");
    expect(started.serveErrors).toBe("");
    expect(started.pending).toEqual([]);
    expect(started.doctor).toContain("ok       agent pi is not set up: ");
    expect(started.doctor).not.toContain("problem  agent");
  });

  for (const [title, version, loggedIn, next] of [
    ["signed-out", "2.1.319", false, "claude auth login"],
    ["too old", "2.1.318", true, "claude update"],
  ] as const) {
    // A signed-out claude is the bot's own sign-in item (ADR 0030 D21); an old one is only doctor's.
    const waits = loggedIn ? [] : ["bot:claude-sign-in:default"];
    const what = loggedIn ? "nothing waiting" : "the bot's sign-in waiting";
    test(`with only a ${title} claude, serve starts with ${what} and doctor names the next command`, async () => {
      const claude = [
        "#!/bin/sh",
        `if [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi`,
        `if [ "$1" = "auth" ]; then printf '{"loggedIn":${loggedIn},"authMethod":"claude.ai"}\\n'; exit ${loggedIn ? 0 : 1}; fi`,
        "exit 1",
        "",
      ].join("\n");
      const started = await freshHome({ claude }, () => undefined);
      expect(started.serveErrors).toBe("");
      // claude declares no login step, so no bot's login waits.
      expect(started.pending.map((item) => item.runId)).toEqual(waits);
      const agent = started.doctor.split("\n").find((line) => line.startsWith("problem  agent claude "));
      expect(agent).toEndWith(` -> ${next}`);
    });
  }
});
