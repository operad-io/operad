import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireLock, serveLockPath } from "@operad-io/engine";
import { formatDoctor, runDoctor, type DoctorEnv } from "../src/doctor.ts";
import { main, sshProbeOptions, startSshProbe, type CliIo } from "../src/main.ts";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { addRepository, DEV_SETTINGS_FILE } from "@operad-io/dev";
import { makeGitRepository, storeAt } from "../../dev/test/support.ts";

afterAll(cleanupTempRoots);

/** An environment where everything is fine; a test overrides one fact. */
function healthy(over: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    homeExists: () => true,
    config: async () => ({ present: true }),
    plugins: async () => [
      { name: "chat", loaded: true },
      { name: "claude", loaded: true },
    ],
    agents: async () => [{ name: "claude", version: "2.1.330", signedIn: true }],
    serve: async () => ({ answering: true }),
    testHost: async () => undefined,
    setup: async () => [],
    ...over,
  };
}

function capture(): { io: CliIo; text(): string } {
  let out = "";
  return {
    io: { write: (text) => void (out += text), error: () => undefined },
    text: () => out,
  };
}

describe("operad doctor", () => {
  test("its ssh probe opens no console window on Windows", () => {
    expect(sshProbeOptions("win32")).toEqual({
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    expect(sshProbeOptions("darwin").windowsHide).toBe(false);
  });

  test("the ssh probe it starts gets those options and this process's environment", () => {
    const calls: {
      readonly command: readonly string[];
      readonly options: Readonly<Record<string, unknown>>;
    }[] = [];
    const start = ((command: readonly string[], options: Readonly<Record<string, unknown>>) => {
      calls.push({ command, options });
      return { exited: Promise.resolve(0) };
    }) as unknown as typeof Bun.spawn;
    startSshProbe("build", start, "win32");
    expect(calls[0]?.command.slice(-2)).toEqual(["build", "true"]);
    expect(calls[0]?.options["env"]).toBe(process.env);
    expect(calls[0]?.options["windowsHide"]).toBe(true);
    expect(calls[0]?.options["stdin"]).toBe("ignore");
  });

  test("all good: one ok line per fact and no problem", async () => {
    const report = await runDoctor(healthy());
    expect(report.ok).toBe(true);
    expect(formatDoctor(report)).toBe(
      [
        "ok       home and config.json are valid",
        "ok       plugin chat is loaded",
        "ok       plugin claude is loaded",
        "ok       agent claude 2.1.330, signed in",
        "ok       serve is answering",
        "",
      ].join("\n"),
    );
  });

  test("each worker's wall and stall time is an ok line, naming the default", async () => {
    const report = await runDoctor(
      healthy({
        workers: async () => [
          {
            repository: "operad",
            worker: "pi",
            use: "pi/agent",
            count: 1,
            countSource: "default",
            defaultCount: 1,
            wallTimeSecs: 3600,
            wallTimeSource: "default",
            defaultWallTimeSecs: 3600,
            stallSecs: 900,
            stallTimeSource: "worker",
            defaultStallSecs: 600,
          },
        ],
      }),
    );
    expect(report.ok).toBe(true);
    expect(formatDoctor(report)).toContain(
      "ok       worker operad/pi (pi/agent): count 1 (the default), wall time 3600s (the default), stall time 900s (set on the worker)\n",
    );
  });

  test("a worker list that cannot be read is a workers problem, not a plugins one", async () => {
    const report = await runDoctor(
      healthy({
        workers: async () => {
          throw new Error("the store is locked");
        },
      }),
    );
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "workers",
      ok: false,
      message: "workers could not be read: the store is locked",
      next: "operad doctor",
    });
    expect(report.checks.some((check) => check.id === "plugins")).toBe(false);
  });

  test("a plugin that is only not set up is printed, and is no problem", async () => {
    const report = await runDoctor(
      healthy({ plugins: async () => [{ name: "telegram", loaded: true, notSetUp: "no token is stored" }] }),
    );
    expect(report.ok).toBe(true);
    expect(formatDoctor(report)).toContain("ok       plugin telegram is not set up: no token is stored\n");
  });

  test("an agent that is not set up is no problem, unless no agent is set up", async () => {
    const missing = { name: "codex", notSetUp: "codex is not on PATH" };
    const some = await runDoctor(
      healthy({ agents: async () => [{ name: "claude", signedIn: true }, missing] }),
    );
    expect(some.ok).toBe(true);
    expect(formatDoctor(some)).toContain("ok       agent codex is not set up: codex is not on PATH\n");
    const none = await runDoctor(healthy({ agents: async () => [missing] }));
    expect(none.ok).toBe(false);
    expect(formatDoctor(none)).toContain("problem  no agent is set up -> operad plugin enable pi\n");
  });

  test("a listen address this machine lacks is warned about, and is a problem only when none is left", async () => {
    const some = await runDoctor(
      healthy({ listenAddresses: async () => ({ present: ["127.0.0.1"], missing: ["100.71.164.8"] }) }),
    );
    expect(some.ok).toBe(true);
    expect(formatDoctor(some)).toContain(
      "ok       100.71.164.8 is not on this machine now; serve does not listen there; restart serve once it is\n",
    );
    const none = await runDoctor(
      healthy({ listenAddresses: async () => ({ present: [], missing: ["100.71.164.8"] }) }),
    );
    expect(none.ok).toBe(false);
    expect(formatDoctor(none)).toContain(
      "problem  100.71.164.8 is not on this machine now; there is no address left to listen on -> operad serve\n",
    );
  });

  test("an address serve does not answer on is warned about, though this machine has it", async () => {
    const report = await runDoctor(
      healthy({
        serve: async () => ({ answering: true, silent: ["100.71.164.8"] }),
        listenAddresses: async () => ({ present: ["127.0.0.1", "100.71.164.8"], missing: [] }),
      }),
    );
    expect(report.ok).toBe(true);
    expect(formatDoctor(report)).toContain(
      "ok       100.71.164.8 is on this machine but serve does not answer there; restart serve if the address came back after serve started\n",
    );
  });

  test("git not installed is an ok line with a note, and an installed git adds no line", async () => {
    const without = await runDoctor(healthy({ gitInstalled: () => false }));
    expect(without.ok).toBe(true);
    expect(formatDoctor(without)).toContain("ok       git is not installed: chat works without it, and a task needs it\n");
    const installed = await runDoctor(healthy({ gitInstalled: () => true }));
    expect(installed.checks.some((check) => check.id === "git")).toBe(false);
  });

  test("dev on with pool off: the setup problem ends with the command to type", async () => {
    const prompt =
      "plugin pool is not loaded and dev runs its workers through it: run `operad plugin enable pool` and restart serve";
    const report = await runDoctor(
      healthy({ setup: async () => [{ id: "dev:plugin:pool", prompt }] }),
    );
    expect(report.ok).toBe(false);
    expect(report.checks.at(-1)).toEqual({ id: "setup:dev:plugin:pool", ok: false, message: prompt, next: "operad plugin enable pool" });
    expect(formatDoctor(report)).toContain(`problem  ${prompt}`);
  });

  test("a setup problem with no command points at operad pending", async () => {
    const report = await runDoctor(
      healthy({ setup: async () => [{ id: "dev:settings:app", prompt: "settings are not valid" }] }),
    );
    expect(report.checks.at(-1)?.next).toBe("operad pending");
  });

  test("an agent that is not signed in names the sign-in command", async () => {
    const report = await runDoctor(
      healthy({ agents: async () => [{ name: "claude", version: "2.1.330", signedIn: false }] }),
    );
    expect(report.ok).toBe(false);
    expect(formatDoctor(report)).toContain(
      "problem  agent claude 2.1.330 is not signed in -> claude auth login",
    );
  });

  test("an agent operad can log in gets operad bot:login, and --json carries the same next", async () => {
    const env = healthy({
      agents: async () => [{ name: "pi", signedIn: false, loginBot: "default" }],
    });
    const report = await runDoctor(env);
    expect(formatDoctor(report)).toContain(
      "problem  agent pi is not signed in -> operad bot:login default",
    );
    const out = capture();
    expect(await main(["doctor", "--json"], { io: out.io, home: "/nowhere", doctor: env })).toBe(1);
    const json = JSON.parse(out.text()) as { checks: { id: string; next?: string }[] };
    expect(json.checks.find((check) => check.id === "agent:pi")?.next).toBe(
      "operad bot:login default",
    );
  });

  test("an agent operad cannot log in keeps its own command", async () => {
    const report = await runDoctor(
      healthy({ agents: async () => [{ name: "codex", signedIn: false }] }),
    );
    expect(formatDoctor(report)).toContain(
      "problem  agent codex is not signed in -> codex login",
    );
  });

  test("agy's own sign-in command is named for an agent its check does not mark as not ready", async () => {
    const report = await runDoctor(
      healthy({ agents: async () => [{ name: "agy", version: "1.5.30", signedIn: false }] }),
    );
    expect(formatDoctor(report)).toContain(
      "problem  agent agy 1.5.30 is not signed in -> agy login",
    );
  });

  test("grok's own sign-in command is named for an agent its check does not mark as not ready", async () => {
    const report = await runDoctor(
      healthy({ agents: async () => [{ name: "grok", version: "2.0.21", signedIn: false }] }),
    );
    expect(formatDoctor(report)).toContain(
      "problem  agent grok 2.0.21 is not signed in -> grok login",
    );
  });

  test("an agent with a command line of its own signs in with it", async () => {
    const report = await runDoctor(
      healthy({ agents: async () => [{ name: "pi", signedIn: false, command: "/opt/bun /home/pi/cli.js" }] }),
    );
    expect(formatDoctor(report)).toContain(
      "problem  agent pi is not signed in -> /opt/bun /home/pi/cli.js auth login <provider>",
    );
  });

  test("a real home shows every registered repository's worker with its count", async () => {
    const root = await tempRoot("doctor-workers-");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const dev = fileURLToPath(new URL("../../dev/src/index.ts", import.meta.url));
    const chat = fileURLToPath(new URL("../../chat/src/index.ts", import.meta.url));
    const pool = fileURLToPath(new URL("../../pool/src/index.ts", import.meta.url));
    const shell = fileURLToPath(new URL("../../shell/src/index.ts", import.meta.url));
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: { dev, chat, pool, shell },
        store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
      }),
    );
    const repository = await makeGitRepository(root);
    const store = storeAt(root);
    const added = await addRepository(store, { path: repository });
    writeFileSync(
      join(repository, DEV_SETTINGS_FILE),
      JSON.stringify({
        name: added.name,
        worker: { use: "pi/agent", args: [] },
      }),
    );
    const out = capture();
    await main(["doctor", "--json"], { io: out.io, home });
    const json = JSON.parse(out.text()) as {
      checks: { id: string; ok: boolean; message: string }[];
    };
    expect(json.checks).toContainEqual({
      id: `worker:${added.name}:pi`,
      ok: true,
      message: `worker ${added.name}/pi (pi/agent): count 1 (the default), wall time 3600s (the default), stall time 600s (the default)`,
    });
  });

  test("a real home with only operad's own pi and no bot names the command that runs it", async () => {
    const home = await tempRoot("doctor-pi-");
    const dir = join(home, "plugins", "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "@earendil-works/pi-coding-agent",
        version: "1.7.0",
        exports: { ".": "./cli.js" },
        bin: { pi: "cli.js" },
      }),
    );
    writeFileSync(join(dir, "cli.js"), "#!/usr/bin/env node\n");
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: {
          pi: { module: "@operad-io/harness-pi", enabled: true, settings: { authPath: join(home, "auth.json") } },
        },
      }),
    );
    const path = process.env.PATH;
    process.env.PATH = join(home, "empty");
    try {
      const out = capture();
      await main(["doctor", "--json"], { io: out.io, home });
      const json = JSON.parse(out.text()) as { checks: { id: string; next?: string }[] };
      expect(json.checks.find((check) => check.id === "agent:pi")?.next).toBe(
        `${process.execPath} --no-env-file --config=/dev/null ${join(dir, "cli.js")} auth login <provider>`,
      );
    } finally {
      process.env.PATH = path;
    }
  });

  test("a real home with agy on and no agy on PATH reports how to set it up", async () => {
    const root = await tempRoot("doctor-agy-");
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const shell = join(bin, "claude-script");
    writeFileSync(
      shell,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "2.1.319 (Claude Code)"; exit 0; fi',
        'if [ "$1" = "auth" ]; then printf \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n\'; exit 0; fi',
        "exit 1",
        "",
      ].join("\n"),
    );
    chmodSync(shell, 0o755);
    const claude = join(bin, "claude");
    writeFileSync(claude, "#!/bin/sh\nexec \"$0-script\" \"$@\"\n");
    chmodSync(claude, 0o755);
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: {
          claude: { module: "@operad-io/harness-claude", enabled: true },
          agy: { module: "@operad-io/harness-agy", enabled: true },
        },
      }),
    );
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      const out = capture();
      await main(["doctor", "--json"], { io: out.io, home });
      const json = JSON.parse(out.text()) as { checks: { id: string; ok: boolean; message: string }[] };
      expect(json.checks.find((check) => check.id === "agent:agy")).toEqual({
        id: "agent:agy",
        ok: true,
        message: "agent agy is not set up: agy is not on PATH; install Google Antigravity, then run `agy login`",
      });
    } finally {
      process.env.PATH = path;
    }
  });

  test("an agent that is not set up names the command its reason quotes, or says to set it up", async () => {
    const report = await runDoctor(
      healthy({
        agents: async () => [
          { name: "claude", notReady: true, problem: "claude is not logged in; run `claude auth login`" },
          { name: "codex", notReady: true, loginBot: "work", problem: "not logged in; run `codex login` first" },
          { name: "claude", notReady: true, loginBot: "work", problem: "too old; update claude (`claude update`)" },
          { name: "pi", notReady: true, loginBot: "work", problem: "pi 1.2.0 is too old; upgrade pi" },
          { name: "codex", problem: "`codex --help` did not run" },
        ],
      }),
    );
    expect(report.checks.filter((check) => check.id.startsWith("agent:")).map((check) => check.next)).toEqual([
      "claude auth login",
      "operad bot:login work",
      "claude update",
      "set up pi, then operad doctor",
      "operad init",
    ]);
  });

  test("a plugin the load skips is an ok line that says why", async () => {
    const report = await runDoctor(
      healthy({ plugins: async () => [{ name: "old", loaded: false, skipped: "old is skipped" }] }),
    );
    expect(report.ok).toBe(true);
    expect(formatDoctor(report)).toContain("ok       old is skipped\n");
    expect(formatDoctor(report)).not.toContain("did not load");
  });

  test("serve not answering names operad serve", async () => {
    const report = await runDoctor(healthy({ serve: async () => ({ answering: false }) }));
    expect(report.ok).toBe(false);
    expect(formatDoctor(report)).toContain("problem  serve is not answering -> operad serve");
  });

  test("a plugin that did not load says why and how to turn it off", async () => {
    const report = await runDoctor(
      healthy({ plugins: async () => [{ name: "dev", loaded: false, problem: "cannot import" }] }),
    );
    expect(formatDoctor(report)).toContain(
      "problem  plugin dev did not load: cannot import -> operad plugin disable dev",
    );
  });

  test("a real home warns about an allow-list entry no loaded plugin defines", async () => {
    const home = await tempRoot("doctor-actions-");
    const plugin = fileURLToPath(
      new URL("../../engine/test/fixtures/plugins/presentation.ts", import.meta.url),
    );
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: { demo: { module: plugin } },
        mcp: { actions: ["demo:approve", "demo:ghost"], confirmActions: ["demo:ghost"] },
      }),
    );
    const out = capture();
    await main(["doctor", "--json"], { io: out.io, home });
    const json = JSON.parse(out.text()) as {
      checks: { id: string; ok: boolean; message: string }[];
    };
    expect(json.checks).toContainEqual({
      id: "mcp.actions:demo:ghost",
      ok: true,
      message: 'mcp.actions: "demo:ghost" is not defined by a loaded plugin',
    });
    expect(json.checks).toContainEqual({
      id: "mcp.confirmActions:demo:ghost",
      ok: true,
      message: 'mcp.confirmActions: "demo:ghost" is not defined by a loaded plugin',
    });
  });

  test("a test host that does not answer is a problem; one that does is a line", async () => {
    const down = await runDoctor(
      healthy({ testHost: async () => ({ host: "build", reachable: false }) }),
    );
    expect(formatDoctor(down)).toContain("problem  test host build is not reachable -> ssh build");
    const up = await runDoctor(
      healthy({ testHost: async () => ({ host: "build", reachable: true }) }),
    );
    expect(up.ok).toBe(true);
    expect(formatDoctor(up)).toContain("ok       test host build is reachable");
  });

  test("a broken config.json is one problem and the rest is not loaded", async () => {
    let loaded = false;
    const report = await runDoctor(
      healthy({
        config: async () => {
          throw new Error("invalid JSON");
        },
        plugins: async () => {
          loaded = true;
          return [];
        },
      }),
    );
    expect(loaded).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.message).toBe("config.json is not valid: invalid JSON");
    expect(report.checks[0]?.next).toBe("operad doctor");
  });

  test("--json carries the same facts and the exit code follows them", async () => {
    const good = capture();
    expect(
      await main(["doctor", "--json"], { io: good.io, home: "/nowhere", doctor: healthy() }),
    ).toBe(0);
    expect(JSON.parse(good.text())).toMatchObject({
      ok: true,
      checks: expect.arrayContaining([expect.objectContaining({ id: "home", ok: true })]),
    });

    const bad = capture();
    const code = await main(["doctor", "--json"], {
      io: bad.io,
      home: "/nowhere",
      doctor: healthy({ serve: async () => ({ answering: false }) }),
    });
    expect(code).toBe(1);
    expect(JSON.parse(bad.text())).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([
        { id: "serve", ok: false, message: expect.any(String), next: "operad serve" },
      ]),
    });
  });

  test("a real home with a broken config.json exits 1 and changes nothing", async () => {
    const home = await tempRoot("doctor-home-");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), "{ not json");
    const before = readdirSync(home).sort();
    const out = capture();
    expect(await main(["doctor"], { io: out.io, home })).toBe(1);
    expect(out.text()).toContain("problem  config.json is not valid");
    expect(readdirSync(home).sort()).toEqual(before);
  });

  test("a real home with a missing address listed first asks serve on the next one and warns", async () => {
    const home = await tempRoot("doctor-listen-");
    // The last Tailscale address, which this machine does not have.
    const absent = "100.127.255.254";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    // Doctor asks serve only while the home's serve lock is held.
    const lock = acquireLock(serveLockPath(home));
    // A test host set where the tests run would be reached over ssh.
    const testHost = process.env.OPERAD_CHECK_HOST;
    delete process.env.OPERAD_CHECK_HOST;
    const doctor = async (enabled: boolean) => {
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({ plugins: [], http: { enabled, port: server.port, listen: [absent, "127.0.0.1"] } }),
      );
      const out = capture();
      await main(["doctor", "--json"], { io: out.io, home });
      return (JSON.parse(out.text()) as { checks: { id: string; ok: boolean; message: string }[] }).checks;
    };
    try {
      const checks = await doctor(true);
      expect(checks).toContainEqual({ id: "serve", ok: true, message: "serve is answering" });
      expect(checks).toContainEqual({
        id: `listen:${absent}`,
        ok: true,
        message: `${absent} is not on this machine now; serve does not listen there; restart serve once it is`,
      });
      // With the interface off, no address is expected to be listened on.
      expect((await doctor(false)).some((check) => check.id.startsWith("listen"))).toBe(false);
    } finally {
      if (testHost !== undefined) process.env.OPERAD_CHECK_HOST = testHost;
      lock.release();
      await server.stop(true);
    }
  });

  /** Runs the real doctor on a home whose serve lock is held, with a server on `127.0.0.1` only. */
  async function doctorOn(listen: readonly string[], enabled = true) {
    const home = await tempRoot("doctor-bound-");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const lock = acquireLock(serveLockPath(home));
    const testHost = process.env.OPERAD_CHECK_HOST;
    delete process.env.OPERAD_CHECK_HOST;
    try {
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({ plugins: [], http: { enabled, port: server.port, listen } }),
      );
      const out = capture();
      await main(["doctor", "--json"], { io: out.io, home });
      return (JSON.parse(out.text()) as {
        checks: { id: string; ok: boolean; message: string; next?: string }[];
      }).checks;
    } finally {
      if (testHost !== undefined) process.env.OPERAD_CHECK_HOST = testHost;
      lock.release();
      await server.stop(true);
    }
  }

  test("a real home names an address this machine has where serve does not listen", async () => {
    // Loopback is always there; the server listens on the IPv4 one only. It is listed first.
    const checks = await doctorOn(["::1", "127.0.0.1"]);
    expect(checks).toContainEqual({ id: "serve", ok: true, message: "serve is answering" });
    expect(checks.filter((check) => check.id.startsWith("listen"))).toEqual([
      {
        id: "listen:::1",
        ok: true,
        message:
          "::1 is on this machine but serve does not answer there; restart serve if the address came back after serve started",
      },
    ]);
  });

  test("a real home with the interface off names no address where serve does not answer", async () => {
    // A serve still running from before answers on one address and not on the other.
    const checks = await doctorOn(["::1", "127.0.0.1"], false);
    expect(checks).toContainEqual({ id: "serve", ok: true, message: "serve is answering" });
    expect(checks.filter((check) => check.id.startsWith("listen"))).toEqual([]);
  });

  test("a real home with an entry serve refuses reports the refusal, not a missing address", async () => {
    for (const [entry, reason] of [
      ["nonsense", 'http.listen: "nonsense" is not an IP address'],
      ["0.0.0.0", 'http.listen: "0.0.0.0" is a wildcard address; name each address to listen on'],
    ] as const) {
      const checks = await doctorOn(["127.0.0.1", entry]);
      expect(checks.filter((check) => check.id.startsWith("listen"))).toEqual([
        { id: "listen", ok: false, message: reason, next: "operad doctor" },
      ]);
    }
  });

  test("a missing home is reported and not created", async () => {
    const home = join(await tempRoot("doctor-missing-"), "none");
    const out = capture();
    expect(await main(["doctor"], { io: out.io, home })).toBe(1);
    expect(out.text()).toContain("problem  the operad home does not exist -> operad init");
    expect(existsSync(home)).toBe(false);
  });

  test("it takes no arguments", async () => {
    const out = capture();
    const code = await main(["doctor", "now"], {
      io: out.io,
      home: "/nowhere",
      doctor: healthy(),
    });
    expect(code).toBe(2);
  });
});
