import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { PI_CODING_AGENT_VERSION } from "../src/defaults.ts";
import { main, type CliIo } from "../src/main.ts";
import type { InstallRunner } from "@operad-io/engine";
import { LockTimeoutError } from "@operad-io/engine/platform";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { fakePi } from "./fake-pi.ts";

afterAll(cleanupTempRoots);

interface Output {
  readonly io: CliIo;
  text(): string;
  errors(): string;
}

function capture(): Output {
  let out = "";
  let err = "";
  return {
    io: {
      write: (text) => {
        out += text;
      },
      error: (text) => {
        err += text;
      },
    },
    text: () => out,
    errors: () => err,
  };
}

function executable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

// The plugins of every new home, before its harnesses.
const FIXED = ["chat", "bot", "memory", "cron", "shell", "pool", "dev", "telegram", "terminal"];

/** A fake `claude` that passes the harness check without a real agent. */
function fakeClaude(
  bin: string,
  emptyFirst?: string,
  answers: { readonly version?: string | undefined; readonly loggedIn?: boolean | undefined } = {},
): void {
  const { version = "2.1.319", loggedIn = true } = answers;
  const lines = ["#!/bin/sh"];
  if (emptyFirst !== undefined) {
    lines.push(
      // Shell builtins only: the probe runs with the test's PATH, which holds no `cat`.
      "count=0",
      `if [ -f '${emptyFirst}' ]; then read -r count < '${emptyFirst}'; fi`,
      "count=$((count + 1))",
      `printf '%s' "$count" > '${emptyFirst}'`,
      'if [ "$count" -eq 1 ]; then exit 0; fi',
    );
  }
  lines.push(
    `if [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi`,
    'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then',
    `  printf '{"loggedIn":${loggedIn},"authMethod":"claude.ai","subscriptionType":"max"}\\n'`,
    // The real command exits 1 when nobody is logged in.
    `  exit ${loggedIn ? 0 : 1}`,
    "fi",
    "exit 1",
    "",
  );
  executable(join(bin, "claude"), lines.join("\n"));
}

/** A command of that name; `init` only asks whether it is on PATH. */
function fakeCommand(bin: string, name: string): void {
  executable(join(bin, name), "#!/bin/sh\nexit 0\n");
}

/** Packs a local pi package, so an install never reaches a registry. */
function packPiFixture(root: string): string {
  const directory = join(root, "pi-fixture");
  mkdirSync(join(directory, "dist", "bundle"), { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.7.0",
      exports: { ".": { import: "./dist/index.js" } },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(directory, "dist", "index.js"), "export const marker = \"fixture-pi\";\n");
  executable(join(directory, "dist", "bundle", "cli.js"), "#!/bin/sh\nexit 1\n");
  const destination = join(root, "tarballs");
  mkdirSync(destination, { recursive: true });
  const packed = Bun.spawnSync(["bun", "pm", "pack", "--destination", destination, "--quiet"], {
    cwd: directory,
  });
  return packed.stdout.toString().trim();
}

/** A home plugin project that names the local pi tarball. */
function namePiTarball(home: string, tarball: string): void {
  mkdirSync(join(home, "plugins"), { recursive: true });
  writeFileSync(
    join(home, "plugins", "package.json"),
    JSON.stringify({
      name: "operad-plugins",
      private: true,
      type: "module",
      dependencies: { "@earendil-works/pi-coding-agent": `file:${tarball}` },
    }),
  );
}

async function initWith(
  root: string,
  bins: readonly string[],
  options: {
    readonly emptyFirstProbe?: string | undefined;
    readonly piTarball?: string | undefined;
    readonly config?: string | undefined;
    readonly installRun?: InstallRunner | undefined;
    /** Puts the desktop app's `pi` first on PATH. */
    readonly desktopWrapper?: boolean | undefined;
  } = {},
): Promise<{
  readonly code: number;
  readonly output: Output;
  readonly plugins: readonly string[];
  /** The Bun cache `init` ran with. */
  readonly cache: string;
}> {
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of bins) {
    if (name === "claude") fakeClaude(bin, options.emptyFirstProbe);
    else if (name === "pi") fakePi(root, bin);
    else fakeCommand(bin, name);
  }
  if (options.piTarball !== undefined) namePiTarball(home, options.piTarball);
  if (options.config !== undefined) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), options.config);
  }
  const previous = process.env.PATH;
  const previousCache = process.env.BUN_INSTALL_CACHE_DIR;
  const previousRegistry = process.env.BUN_CONFIG_REGISTRY;
  process.env.PATH = bin;
  if (options.desktopWrapper === true) {
    const desktop = join(root, "desktop");
    mkdirSync(desktop, { recursive: true });
    executable(join(desktop, "pi"), "#!/bin/sh\n# operad-desktop wrapper\nexit 1\n");
    process.env.PATH = `${desktop}${delimiter}${bin}`;
  }
  // The pi install is a local tarball; an empty cache and a registry that
  // cannot answer keep the test off both the machine's cache and the network.
  const cache = mkdtempSync(join(root, "bun-cache-"));
  process.env.BUN_INSTALL_CACHE_DIR = cache;
  process.env.BUN_CONFIG_REGISTRY = "http://127.0.0.1:9/";
  try {
    const output = capture();
    const code = await main(["init"], {
      home,
      io: output.io,
      ...(options.installRun === undefined ? {} : { pluginInstall: options.installRun }),
    });
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as {
      plugins: Record<string, { enabled: boolean }>;
    };
    return { code, output, plugins: Object.keys(config.plugins), cache };
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    if (previousCache === undefined) delete process.env.BUN_INSTALL_CACHE_DIR;
    else process.env.BUN_INSTALL_CACHE_DIR = previousCache;
    if (previousRegistry === undefined) delete process.env.BUN_CONFIG_REGISTRY;
    else process.env.BUN_CONFIG_REGISTRY = previousRegistry;
  }
}

describe("`operad init` finds the agent on PATH", () => {
  test("a fresh home loads cron from its package, so routines is a known command", async () => {
    const root = await tempRoot();
    const { code } = await initWith(root, ["pi"]);
    expect(code).toBe(0);
    const home = join(root, "home");
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as {
      plugins: Record<string, { module: string; enabled: boolean }>;
    };
    expect(config.plugins.cron).toEqual({ module: "@operad-io/source-cron", enabled: true });
    const out = capture();
    expect(await main(["routines", "list"], { home, io: out.io })).toBe(0);
    expect(out.errors()).toBe("");
    expect(out.text()).not.toContain("unknown command");
  });

  test("only claude is enabled, and its package is not a CLI dependency", async () => {
    const root = await tempRoot();
    const { code, output, plugins } = await initWith(root, ["claude"]);
    expect(code).toBe(0);
    expect(plugins).toEqual([...FIXED, "claude", "pi", "codex"]);
    expect(output.text()).toContain("claude: claude 2.1.319");
    for (const name of ["pi", "codex"]) expect(output.text()).not.toContain(`${name}: `);
  });

  test("an empty first probe answer is asked again, so claude still passes", async () => {
    const root = await tempRoot();
    const calls = join(root, "probe-calls");
    const { code, output } = await initWith(root, ["claude"], { emptyFirstProbe: calls });
    expect(code).toBe(0);
    expect(output.text()).toContain("claude: claude 2.1.319");
    expect(Number(readFileSync(calls, "utf8"))).toBeGreaterThanOrEqual(2);
  });

  test("only pi is enabled", async () => {
    const root = await tempRoot();
    const { code, output, plugins } = await initWith(root, ["pi"]);
    expect(code).toBe(0);
    expect(plugins).toEqual([...FIXED, "pi", "codex"]);
    expect(output.text()).toContain("pi: pi 1.5.0");
    expect(output.text()).not.toContain("codex: ");
    expect(output.text()).not.toContain("claude:");
  });

  test("a radian on PATH is no agent of a new home: init installs its own pi", async () => {
    const root = await tempRoot();
    const { code, output, plugins } = await initWith(root, ["radian"], { piTarball: packPiFixture(root) });
    expect(code).toBe(0);
    expect(plugins).toEqual([...FIXED, "pi", "codex"]);
    expect(output.text()).toContain("no agent found on PATH: installing operad's own pi");
    expect(output.text()).not.toContain("radian");
  });

  test("with no agent, init installs its own pi and passes", async () => {
    const root = await tempRoot();
    const { code, output, plugins, cache } = await initWith(root, [], { piTarball: packPiFixture(root) });
    expect(readdirSync(cache)).not.toEqual([]);
    expect(code).toBe(0);
    expect(plugins).toEqual([...FIXED, "pi", "codex"]);
    for (const name of ["telegram", "codex", "dev"]) expect(output.text()).not.toContain(`${name}: `);
    expect(output.text()).not.toContain("not set up");
    expect(output.text()).toEndWith("\nrun `operad` to start chatting\n");
    expect(output.text()).toContain("no agent found on PATH: installing operad's own pi");
    expect(output.text()).toContain("pi: pi 1.7.0");
    expect(output.errors()).toBe("");
  });

  test("a home with agy on and no agy on PATH starts, and init says nothing about it", async () => {
    const root = await tempRoot();
    const { code, output, plugins } = await initWith(root, [], {
      config: JSON.stringify({
        plugins: { agy: { module: "@operad-io/harness-agy", enabled: true } },
      }),
    });
    expect(code).toBe(0);
    expect(plugins).toEqual(["agy"]);
    expect(output.text()).not.toContain("agy: ");
    expect(output.errors()).toBe("");
  });

  test("a pi entry written without a module still gets the install", async () => {
    const root = await tempRoot();
    const { code, output } = await initWith(root, [], {
      piTarball: packPiFixture(root),
      config: JSON.stringify({ plugins: { pi: { enabled: true } } }),
    });
    // The install runs, but an entry with no module names none that can be
    // imported, so the plugin does not load and init says so.
    expect(code).toBe(1);
    expect(output.errors()).toContain('plugin "pi": import failed');
    expect(output.text()).toContain("pi: Saved lockfile");
  });

  test("a pi download that fails says why and does not fail init, and init again installs it", async () => {
    const root = await tempRoot();
    const tarball = packPiFixture(root);
    const first = await initWith(root, [], {
      piTarball: tarball,
      installRun: () => ({
        exitCode: 1,
        stdout: "",
        stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n",
      }),
    });
    expect(first.code).toBe(0);
    expect(first.output.errors()).toBe("");
    // Why the install failed; the harness's own check, only not set up, says nothing.
    const lines = first.output.text().split("\n").filter((line) => line.startsWith("pi: not set up: "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("could not be downloaded");
    expect(lines[0]).toContain("run the command again");

    const second = await initWith(root, [], { piTarball: tarball });
    expect(second.code).toBe(0);
    expect(second.output.text()).toContain("pi: pi 1.7.0");
  });

  test.each([
    {
      name: "ends well without the library",
      installRun: (() => ({ exitCode: 0, stdout: "", stderr: "" })) satisfies InstallRunner,
      reason: "does not resolve",
    },
    {
      name: "waits too long for another install",
      installRun: (() => {
        throw new LockTimeoutError("/home/plugins/.install.lock", "pid 1");
      }) satisfies InstallRunner,
      reason: "is held by pid 1",
    },
  ])("a pi install that $name does not fail init", async ({ installRun, reason }) => {
    const root = await tempRoot();
    const { code, output } = await initWith(root, [], { installRun });
    expect(output.errors()).toBe("");
    expect(code).toBe(0);
    const [line] = output.text().split("\n").filter((text) => text.startsWith("pi: not set up: "));
    expect(line).toContain(reason);
  });

  test("a home with operad's pi at an older pin is moved to the new one", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const plugins = join(home, "plugins");
    const name = "@earendil-works/pi-coding-agent";
    const writePi = (version: string): void => {
      const dir = join(plugins, "node_modules", name);
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name, version, exports: { ".": "./dist/index.js" }, bin: { pi: "dist/cli.js" } }),
      );
      writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
      writeFileSync(join(dir, "dist", "cli.js"), "#!/usr/bin/env node\n");
    };
    writePi("1.6.0");
    writeFileSync(
      join(plugins, "package.json"),
      JSON.stringify({ name: "operad-plugins", private: true, dependencies: { [name]: "1.6.0" } }),
    );
    const calls: string[] = [];
    const { code, output } = await initWith(root, [], {
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        writePi("1.7.0");
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual(["install --no-summary"]);
    const manifest = JSON.parse(readFileSync(join(plugins, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(manifest.dependencies[name]).toBe("1.7.0");
    expect(output.text()).toContain("pi: pi 1.7.0");
  });

  test("the desktop app's pi wrapper is no pi: init installs its own, then moves it", async () => {
    const root = await tempRoot();
    const first = await initWith(root, [], { desktopWrapper: true, piTarball: packPiFixture(root) });
    expect(first.code).toBe(0);
    expect(first.output.text()).toContain("no agent found on PATH: installing operad's own pi");
    expect(first.output.text()).toContain("pi: pi 1.7.0 at ");
    // The home now names an older pin: the wrapper does not keep it there.
    writeFileSync(
      join(root, "home", "plugins", "package.json"),
      JSON.stringify({
        name: "operad-plugins",
        private: true,
        dependencies: { "@earendil-works/pi-coding-agent": "1.6.0" },
      }),
    );
    const calls: string[] = [];
    await initWith(root, [], {
      desktopWrapper: true,
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(calls).toEqual(["install --no-summary"]);
  });

  test("a real pi behind the desktop app's wrapper is used, and none is installed", async () => {
    const root = await tempRoot();
    const calls: string[] = [];
    const { code, output, plugins } = await initWith(root, ["pi"], {
      desktopWrapper: true,
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    expect(plugins).toEqual([...FIXED, "pi", "codex"]);
    expect(output.text()).toContain("pi: pi 1.5.0 at ");
    expect(output.text()).not.toContain("no agent found on PATH");
  });

  test("a move of the pi in the home that fails does not fail init", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const plugins = join(home, "plugins");
    const name = "@earendil-works/pi-coding-agent";
    const dir = join(plugins, "node_modules", name);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name, version: "1.6.0", exports: { ".": "./dist/index.js" }, bin: { pi: "dist/cli.js" } }),
    );
    writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
    writeFileSync(join(dir, "dist", "cli.js"), "#!/usr/bin/env node\n");
    writeFileSync(
      join(plugins, "package.json"),
      JSON.stringify({ name: "operad-plugins", private: true, dependencies: { [name]: "1.6.0" } }),
    );
    const { code, output } = await initWith(root, [], {
      installRun: () => ({ exitCode: 1, stdout: "", stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n" }),
    });
    expect(code).toBe(0);
    expect(output.text()).toContain(`pi: not moved to ${PI_CODING_AGENT_VERSION}: `);
  });

  test("a bare operad goes on to the terminal client when the pi download fails", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "bin"), { recursive: true });
    const previous = process.env.PATH;
    process.env.PATH = join(root, "bin");
    try {
      const output = capture();
      let opened = false;
      const code = await main([], {
        home: join(root, "home"),
        io: output.io,
        tui: async () => {
          opened = true;
          return 0;
        },
        pluginInstall: () => ({ exitCode: 1, stdout: "", stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n" }),
      });
      expect(code).toBe(0);
      expect(opened).toBe(true);
      expect(output.text()).toContain("pi: not set up: ");
      expect(output.text()).toContain("could not be downloaded");
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("a bare operad beside a claude leaves a copy never completed to serve", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const name = "@earendil-works/pi-coding-agent";
    const dir = join(home, "plugins", "node_modules", name);
    // As a download that stopped leaves it: named, and its entry not there.
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name, version: PI_CODING_AGENT_VERSION, exports: { ".": "./dist/index.js" } }),
    );
    writeFileSync(
      join(home, "plugins", "package.json"),
      JSON.stringify({ name: "operad-plugins", private: true, dependencies: { [name]: PI_CODING_AGENT_VERSION } }),
    );
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    fakeClaude(bin);
    const calls: string[] = [];
    const previous = process.env.PATH;
    process.env.PATH = bin;
    try {
      const output = capture();
      let opened = false;
      const code = await main([], {
        home,
        io: output.io,
        tui: async () => {
          opened = true;
          return 0;
        },
        pluginInstall: (_cwd, args) => {
          calls.push(args.join(" "));
          return { exitCode: 1, stdout: "", stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n" };
        },
      });
      expect(output.errors()).toBe("");
      expect(code).toBe(0);
      expect(opened).toBe(true);
      expect(calls).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  /** A home whose plugin project's manifest holds `text`. */
  function homeWithManifest(root: string, text: string): string {
    mkdirSync(join(root, "home", "plugins"), { recursive: true });
    const manifest = join(root, "home", "plugins", "package.json");
    writeFileSync(manifest, text);
    return manifest;
  }

  test("init fails on a plugins/package.json that is not valid", async () => {
    const root = await tempRoot();
    homeWithManifest(root, "{ not json");
    const { code, output } = await initWith(root, []);
    expect(code).toBe(1);
    expect(output.errors()).toContain("package.json: invalid JSON");
    expect(output.text()).not.toContain("pi: not set up");
  });

  // Root reads a file whatever its mode says.
  test.skipIf(process.getuid?.() === 0)("init fails on a plugins/package.json it may not read", async () => {
    const root = await tempRoot();
    const manifest = homeWithManifest(root, "{}");
    chmodSync(manifest, 0o000);
    try {
      const { code, output } = await initWith(root, []);
      expect(code).toBe(1);
      expect(output.errors()).toContain("EACCES");
      expect(output.text()).not.toContain("pi: not set up");
    } finally {
      chmodSync(manifest, 0o600);
    }
  });

  test("init fails when the pi install is refused a permission", async () => {
    const root = await tempRoot();
    const { code, output } = await initWith(root, [], {
      installRun: () => ({ exitCode: 1, stdout: "", stderr: "error: EACCES: permission denied, mkdir\n" }),
    });
    expect(code).toBe(1);
    expect(output.errors()).toContain("permission denied");
    expect(output.text()).not.toContain("pi: not set up");
  });

  test("a home where pi is off stays off, and nothing is installed", async () => {
    const root = await tempRoot();
    const calls: string[] = [];
    const config = JSON.stringify({ plugins: { pi: { module: "@operad-io/harness-pi", enabled: false } } });
    const { code } = await initWith(root, [], {
      config,
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    expect(readFileSync(join(root, "home", "config.json"), "utf8")).toBe(config);
  });

  test("a bare operad leaves an older copy for serve to move", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const plugins = join(home, "plugins");
    const name = "@earendil-works/pi-coding-agent";
    const dir = join(plugins, "node_modules", name);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name, version: "1.6.0", exports: { ".": "./dist/index.js" } }),
    );
    writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
    writeFileSync(
      join(plugins, "package.json"),
      JSON.stringify({ name: "operad-plugins", private: true, dependencies: { [name]: "1.6.0" } }),
    );
    mkdirSync(join(root, "bin"), { recursive: true });
    const calls: string[] = [];
    const previous = process.env.PATH;
    process.env.PATH = join(root, "bin");
    try {
      const output = capture();
      const code = await main([], {
        home,
        io: output.io,
        tui: async () => 0,
        pluginInstall: (_cwd, args) => {
          calls.push(args.join(" "));
          return { exitCode: 1, stdout: "", stderr: "" };
        },
      });
      expect(output.errors()).toBe("");
      expect(code).toBe(0);
      expect(calls).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("a home with another agent still moves the pi it already names, and retries it", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(join(home, "plugins"), { recursive: true });
    const manifest = join(home, "plugins", "package.json");
    writeFileSync(manifest, JSON.stringify({ dependencies: { "@earendil-works/pi-coding-agent": "1.5.0" } }));
    const asked: string[] = [];
    await initWith(root, ["codex"], {
      installRun: () => {
        const read = JSON.parse(readFileSync(manifest, "utf8")) as { dependencies: Record<string, string> };
        asked.push(read.dependencies["@earendil-works/pi-coding-agent"] ?? "");
        return { exitCode: 1, stdout: "", stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n" };
      },
    });
    await initWith(root, ["codex"], {
      installRun: () => {
        asked.push("again");
        return { exitCode: 1, stdout: "", stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n" };
      },
    });
    expect(asked).toEqual([PI_CODING_AGENT_VERSION, "again"]);
  });

  test("init does not wait for pi in a new home with another agent", async () => {
    const root = await tempRoot();
    const calls: string[] = [];
    const { code } = await initWith(root, ["claude"], {
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([]);
  });

  test("a new home with pi on PATH uses it and installs no pi of its own", async () => {
    const root = await tempRoot();
    const calls: string[] = [];
    const { code, output } = await initWith(root, ["pi"], {
      installRun: (_cwd, args) => {
        calls.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([]);
  });

  test("a home with a config.json keeps its plugins and switches on upgrade", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const before = `${JSON.stringify(
      {
        plugins: {
          shell: { module: "@operad-io/shell", enabled: true },
          codex: { module: "@operad-io/harness-codex", enabled: true },
          chat: { module: "@operad-io/chat", enabled: true },
          pool: { module: "@operad-io/pool", enabled: true },
          dev: { module: "@operad-io/dev", enabled: true },
          memory: { module: "@operad-io/memory", enabled: false },
        },
        store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
        mcp: { actions: ["dev:rework", "chat:close"], confirmActions: ["chat:close"] },
      },
      null,
      2,
    )}\n`;
    writeFileSync(join(home, "config.json"), before);

    const previous = process.env.PATH;
    process.env.PATH = bin;
    try {
      const output = capture();
      expect(await main(["init"], { home, io: output.io })).toBe(0);
      expect(output.text()).toContain(`using ${join(home, "config.json")}`);
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }

    expect(readFileSync(join(home, "config.json"), "utf8")).toBe(before);
    const config = JSON.parse(before) as {
      plugins: Record<string, { enabled: boolean }>;
      mcp: { actions: string[] };
    };
    expect(Object.keys(config.plugins)).toEqual(["shell", "codex", "chat", "pool", "dev", "memory"]);
    expect(config.plugins.shell?.enabled).toBe(true);
    expect(config.plugins.memory?.enabled).toBe(false);
    expect(config.mcp.actions).toEqual(["dev:rework", "chat:close"]);
  });
});

/** Runs one command on the test's home, with only its `bin` on PATH. */
async function runIn(root: string, command: string): Promise<{ readonly code: number; readonly output: Output }> {
  const previous = process.env.PATH;
  process.env.PATH = join(root, "bin");
  try {
    const output = capture();
    const code = await main([command], { home: join(root, "home"), io: output.io });
    return { code, output };
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

/** A claude on the test's PATH that answers as given; `initWith(root, [])` keeps it. */
function claudeThat(root: string, answers: Parameters<typeof fakeClaude>[2]): void {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  fakeClaude(bin, undefined, answers);
}

describe("`operad init` with an agent that needs the person", () => {
  const cases = [
    {
      title: "that is not signed in",
      answers: { loggedIn: false },
      says: "claude is not logged in; run `claude auth login`, then check again",
      next: "claude auth login",
    },
    {
      title: "older than the floor",
      answers: { version: "2.1.318" },
      says: "is older than the floor 2.1.319; update claude (`claude update`)",
      next: "claude update",
    },
  ];

  for (const { title, answers, says, next } of cases) {
    test(`a claude ${title} is not set up, init passes and names its next step, and doctor lists a problem`, async () => {
      const root = await tempRoot();
      claudeThat(root, answers);
      const { code, output } = await initWith(root, []);
      expect(output.errors()).toBe("");
      expect(code).toBe(0);
      expect(output.text()).toContain(`claude: `);
      expect(output.text()).toContain(says);
      expect(output.text()).toEndWith("\nrun `operad` to start chatting\n");
      const config = JSON.parse(readFileSync(join(root, "home", "config.json"), "utf8")) as {
        plugins: Record<string, { enabled: boolean }>;
      };
      expect(config.plugins.claude?.enabled).toBe(true);

      const doctor = await runIn(root, "doctor");
      expect(doctor.code).toBe(1);
      const agent = doctor.output.text().split("\n").find((text) => text.includes("agent claude"));
      expect(agent).toStartWith("problem  agent claude cannot be used: ");
      expect(agent).toContain(says);
      expect(agent).toEndWith(` -> ${next}`);
    });
  }
});

describe("`operad init` says what to do next", () => {
  test("a home with no plugin checks still ends with the line to run operad", async () => {
    const root = await tempRoot();
    const { code, output } = await initWith(root, [], { config: JSON.stringify({ plugins: {} }) });
    expect(code).toBe(0);
    expect(output.text()).toContain("no plugins loaded\n");
    expect(output.text()).toEndWith("\nrun `operad` to start\n");
  });

  test("a home with the bot off ends with a line that promises no chat", async () => {
    const root = await tempRoot();
    const config = JSON.stringify({ plugins: { shell: { module: "@operad-io/shell" } } });
    const { code, output } = await initWith(root, [], { config });
    expect(code).toBe(0);
    expect(output.text()).toEndWith("\nshell: ready\nrun `operad` to start\n");
  });
});

describe("`operad init` still fails on a real failure", () => {
  test("a claude whose version cannot be read fails the check", async () => {
    const root = await tempRoot();
    claudeThat(root, { version: "unknown" });
    const { code, output } = await initWith(root, []);
    expect(code).toBe(1);
    expect(output.text()).toContain("claude: ");
    expect(output.text()).toContain("did not print a version this check can read");
    expect(output.text()).not.toContain("claude: not set up: ");
    expect(output.text()).not.toContain("run `operad`");
  });

  test("a config.json that is not valid", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), "{");
    const { code, output } = await runIn(root, "init");
    expect(code).not.toBe(0);
    expect(output.errors()).toContain("config.json");
  });

  for (const [title, others] of [
    ["beside plugins that load", { shell: { module: "@operad-io/shell" } }],
    ["as the only plugin", {}],
  ] as const) {
    test(`a plugin that cannot load, ${title}`, async () => {
      const root = await tempRoot();
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const broken = join(root, "broken.ts");
      writeFileSync(broken, "export default (\n");
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({ plugins: { ...others, broken: { module: broken } } }),
      );
      const { code, output } = await runIn(root, "init");
      expect(code).toBe(1);
      expect(output.errors()).toContain("import failed");
    });
  }

  test("a plugin that is off and cannot load is no failure", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({ plugins: { broken: { module: join(root, "absent.ts"), enabled: false } } }),
    );
    expect((await runIn(root, "init")).code).toBe(0);
  });
});
