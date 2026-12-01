import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, win32 } from "node:path";
import { PluginRegistry, MemoryPluginStore } from "@operad-io/engine";
import { BUN_SCRIPT_FLAGS } from "@operad-io/engine/platform";
import { createPiHarnessPlugin } from "../src/index.ts";
import {
  PI_FLOOR,
  PI_PACKAGE,
  PI_VERSION,
  PiInstallError,
  commandLine,
  compareVersions,
  entryOf,
  findPi,
  homePiPackageDir,
  loadPi,
  piPresent,
  signInCommandFor,
  unfoundCommand,
} from "../src/pi-install.ts";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";

afterAll(cleanupTempRoots);

type ExportsShape = "conditions" | "string" | "dot-string";

interface Fixture {
  readonly prefix: string;
  /** The `pi` command as a user's PATH names it. */
  readonly bin: string;
  readonly dir: string;
}

/** A pi package under `packageRoot`, with a bin link built by `link`. */
function installPi(
  root: string,
  layout: "bun" | "npm",
  options: { version?: string; name?: string; shape?: ExportsShape; chain?: number } = {},
): Fixture {
  const packageRoot =
    layout === "bun"
      ? join(root, ".bun", "install", "global", "node_modules")
      : join(root, "npm", "lib", "node_modules");
  const dir = join(packageRoot, "@earendil-works", "pi-coding-agent");
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  const shape = options.shape ?? "conditions";
  const exportsField =
    shape === "conditions"
      ? { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./rpc-entry": { import: "./dist/bundle/rpc-entry.js" } }
      : shape === "dot-string"
        ? { ".": "./dist/index.js" }
        : "./dist/index.js";
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: options.name ?? PI_PACKAGE,
      version: options.version ?? "1.5.0",
      exports: exportsField,
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "fixture-pi";\n');
  writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  chmodSync(join(dir, "dist", "bundle", "cli.js"), 0o755); // an installer makes the bin executable

  const binDir = layout === "bun" ? join(root, ".bun", "bin") : join(root, "npm", "bin");
  mkdirSync(binDir, { recursive: true });
  const target = join(dir, "dist", "bundle", "cli.js");
  let link = join(binDir, "pi");
  // A chain of links: pi -> pi-1 -> pi-2 -> the real file.
  const hops = options.chain ?? 0;
  let next = target;
  for (let hop = hops; hop >= 1; hop -= 1) {
    const hopPath = join(binDir, `pi-${hop}`);
    symlinkSync(next, hopPath);
    next = hopPath;
  }
  symlinkSync(next, link);
  return { prefix: root, bin: binDir, dir };
}

async function fresh(): Promise<string> {
  return tempRoot();
}

/** The pi operad installs in the home's Bun project, with its `pi` command. */
function installHomePi(root: string, version = PI_VERSION): { readonly home: string; readonly dir: string } {
  const home = join(root, "home");
  const dir = homePiPackageDir(home);
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: PI_PACKAGE,
      version,
      exports: { ".": { import: "./dist/index.js" } },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "home-pi";\n');
  writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  chmodSync(join(dir, "dist", "bundle", "cli.js"), 0o755);
  const bin = join(dir, "..", "..", ".bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(dir, "dist", "bundle", "cli.js"), join(bin, "pi"));
  return { home, dir };
}

/** A directory holding the `pi` the desktop app writes (ADR 0023 D9). */
function wrapperBin(root: string): string {
  const directory = join(root, "desktop");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "pi"), '#!/bin/sh\n# operad-desktop wrapper\nexec bun cli.js "$@"\n');
  chmodSync(join(directory, "pi"), 0o755);
  return directory;
}

/** What the plugin types for its agent with `path` as PATH. */
async function typedByPlugin(path: string, home: string): Promise<string | undefined> {
  const previous = process.env.PATH;
  process.env.PATH = path;
  try {
    return await createPiHarnessPlugin().interactiveCommand?.({}, { home });
  } finally {
    process.env.PATH = previous;
  }
}

/**
 * The models the plugin lists with the wrapper's directory as PATH, where the
 * home's `program` and the wrapper each print a model of their own.
 */
async function listedByPlugin(wrapper: string, home: string, program: string): Promise<readonly string[]> {
  writeFileSync(program, 'console.log("provider model\\nfrom home");\n');
  writeFileSync(
    join(wrapper, "pi"),
    "#!/bin/sh\n# operad-desktop wrapper\necho provider model\necho from wrapper\n",
  );
  const previous = process.env.PATH;
  process.env.PATH = wrapper;
  try {
    const plugin = createPiHarnessPlugin({ piSettingsPath: join(home, "settings.json") });
    const models = await plugin.modelsReady?.({}, { home, log: () => undefined });
    return models?.list ?? [];
  } finally {
    process.env.PATH = previous;
  }
}

describe("the desktop app's pi wrapper on PATH", () => {
  test("alone, the pi operad installed in the home is used and typed", async () => {
    const root = await fresh();
    const wrapper = wrapperBin(root);
    const home = installHomePi(root);
    const program = join(home.dir, "dist", "bundle", "cli.js");
    const found = findPi("pi", { path: wrapper, home: home.home });
    expect(found.dir).toBe(home.dir);
    expect(found.command).toBe(process.execPath);
    expect(signInCommandFor(undefined, "pi", { path: wrapper, home: home.home })).toContain(program);
    expect(await typedByPlugin(wrapper, home.home)).toContain(program);
  });

  test("alone and with no home pi, pi is not there", async () => {
    const root = await fresh();
    const wrapper = wrapperBin(root);
    const home = join(root, "home");
    expect(piPresent(home, wrapper)).toBe(false);
    expect(() => findPi("pi", { path: wrapper, home })).toThrow(/home has no pi installed/);
  });

  test("before a real pi, the real one is found and run by its full path", async () => {
    const root = await fresh();
    const user = installPi(root, "npm");
    const home = installHomePi(root);
    const path = [wrapperBin(root), user.bin].join(delimiter);
    const command = join(user.bin, "pi");
    const found = findPi("pi", { path, home: home.home });
    expect(found.dir).toBe(user.dir);
    expect(found.command).toBe(command);
    expect(piPresent(join(root, "no-home"), path)).toBe(true);
    expect(signInCommandFor("openai", "pi", { path, home: home.home })).toBe(`${command} auth login openai`);
    expect(await typedByPlugin(path, home.home)).toBe(command);
  });

  test("before a pi that cannot be used, that pi is still the one typed", async () => {
    const root = await fresh();
    const user = installPi(root, "npm", { version: "1.4.9" });
    const path = [wrapperBin(root), user.bin].join(delimiter);
    expect(await typedByPlugin(path, join(root, "home"))).toBe(join(user.bin, "pi"));
  });

  test("alone and with a home pi that is too old, the home pi is listed and typed", async () => {
    const root = await fresh();
    const wrapper = wrapperBin(root);
    const home = installHomePi(root, "1.4.9");
    const program = join(home.dir, "dist", "bundle", "cli.js");
    const typed = commandLine({ command: process.execPath, args: [...BUN_SCRIPT_FLAGS, program] });
    expect(await typedByPlugin(wrapper, home.home)).toBe(typed);
    expect(signInCommandFor("openai", "pi", { path: wrapper, home: home.home })).toBe(`${typed} auth login openai`);
    expect(await listedByPlugin(wrapper, home.home, program)).toEqual(["from/home"]);
  });

  test("alone and with a home pi that names no program, the wrapper is not typed", async () => {
    const root = await fresh();
    const wrapper = wrapperBin(root);
    const home = installHomePi(root);
    writeFileSync(join(home.dir, "package.json"), JSON.stringify({ name: PI_PACKAGE, version: PI_VERSION }));
    const named = join(home.dir, "pi");
    expect(await typedByPlugin(wrapper, home.home)).toBe(named);
    expect(signInCommandFor(undefined, "pi", { path: wrapper, home: home.home })).toBe(named);
  });

  test("with no wrapper, a pi on PATH keeps its name", async () => {
    const root = await fresh();
    const user = installPi(root, "npm");
    expect(findPi("pi", { path: user.bin }).command).toBe("pi");
    expect(signInCommandFor(undefined, "pi", { path: user.bin })).toBe("pi");
    expect(await typedByPlugin(user.bin, join(root, "home"))).toBeUndefined();
  });
});

test("an npm .cmd shim is followed with an injected Windows lookup", async () => {
  const root = await fresh();
  const npm = join(root, "npm");
  const dir = join(npm, "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: PI_PACKAGE,
      version: PI_VERSION,
      exports: { ".": { import: "./dist/index.js" } },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "shim-pi";\n');
  const script = join(dir, "dist", "bundle", "cli.js");
  writeFileSync(script, "#!/usr/bin/env node\n");
  const shim = "C:\\npm\\pi.cmd";
  const windowsScript =
    "C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js";
  const text = `@ECHO off\r\n"%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*\r\n`;
  const toActual = (path: string): string => {
    const normalized = win32.normalize(path);
    const prefix = "c:\\npm\\";
    return normalized.toLowerCase().startsWith(prefix)
      ? join(npm, normalized.slice(prefix.length).split("\\").join("/"))
      : normalized;
  };
  const commandHost = {
    platform: "win32" as const,
    path: "C:\\npm",
    cwd: "C:\\work",
    env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    scriptRunner: "C:\\bun\\bun.exe",
    exists: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
    executable: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
    read: (path: string) => (path.toLowerCase() === shim.toLowerCase() ? text : undefined),
  };
  const options = {
    platform: "win32" as const,
    commandHost,
    path: "C:\\npm",
    cwd: "C:\\work",
    realpath: toActual,
  };
  const found = findPi(shim, options);
  expect(found.dir).toBe(dir);
  expect(found.realPath).toBe(realpathSync(script));
  expect(found.command).toBe("C:\\bun\\bun.exe");
  expect(found.args).toEqual([...BUN_SCRIPT_FLAGS, windowsScript]);
  expect(unfoundCommand(shim, options)).toEqual({
    command: "C:\\bun\\bun.exe",
    args: [...BUN_SCRIPT_FLAGS, windowsScript],
  });
  // A person types the shim's name, not the interpreter and script in POSIX
  // quoting that cmd.exe and PowerShell cannot run.
  expect(signInCommandFor(undefined, shim, options)).toBe("pi");
  expect(signInCommandFor("openai", shim, options)).toBe("pi auth login openai");
});

test("a terminal's command line keeps backslashes inside POSIX quoting", () => {
  expect(
    commandLine({
      command: "C:\\Program Files\\bun\\bun.exe",
      args: ["--no-env-file", "--config=\\\\.\\nul", "C:\\home\\cli.js"],
    }),
  ).toBe(
    "'C:\\Program Files\\bun\\bun.exe' --no-env-file '--config=\\\\.\\nul' 'C:\\home\\cli.js'",
  );
});

test("a Windows sign-in path with a space is quoted the way cmd and PowerShell read it", () => {
  const path = "C:\\Program Files\\pi\\pi.exe";
  const commandHost = {
    platform: "win32" as const,
    path: "C:\\Program Files\\pi",
    cwd: "C:\\work",
    env: {},
    scriptRunner: "C:\\bun\\bun.exe",
    exists: (candidate: string) => candidate === path,
    executable: (candidate: string) => candidate === path,
    read: () => undefined,
  };
  const options = {
    platform: "win32" as const,
    commandHost,
    cwd: "C:\\work",
    realpath: (candidate: string) => candidate,
  };
  expect(signInCommandFor("openai", path, options)).toBe(
    `"${path}" auth login openai`,
  );
});

test.skipIf(process.platform !== "win32")(
  "an npm .cmd shim is followed to the pi package's script entry",
  async () => {
    const root = await fresh();
    const dir = join(root, "npm", "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: PI_PACKAGE,
        version: PI_VERSION,
        exports: { ".": { import: "./dist/index.js" } },
        bin: { pi: "dist/bundle/cli.js" },
      }),
    );
    writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "shim-pi";\n');
    const script = join(dir, "dist", "bundle", "cli.js");
    writeFileSync(script, "#!/usr/bin/env node\n");
    const bin = join(root, "npm", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "pi.cmd"),
      `@ECHO off\r\n"%dp0%\\..\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*\r\n`,
    );
    const found = findPi("pi", { path: bin });
    expect(found.dir).toBe(dir);
    expect(found.realPath).toBe(realpathSync(script));
    expect(found.command).not.toMatch(/\.cmd$/i);
    expect(found.args.at(-1)).toBe(realpathSync(script));
  },
);

test("the pinned pi version is the package's optional peer", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  };
  expect(manifest.peerDependencies?.[PI_PACKAGE]).toBe(PI_VERSION);
  expect(manifest.peerDependenciesMeta?.[PI_PACKAGE]?.optional).toBe(true);
});

describe("findPi", () => {
  test("finds a bun global install and an npm global install", async () => {
    const root = await fresh();
    const bun = installPi(join(root, "a"), "bun");
    const npm = installPi(join(root, "b"), "npm");
    const fromBun = findPi("pi", { path: bun.bin });
    expect(fromBun.dir).toContain(join(".bun", "install", "global", "node_modules"));
    expect(fromBun.version).toBe("1.5.0");
    const fromNpm = findPi("pi", { path: npm.bin });
    expect(fromNpm.dir).toContain(join("npm", "lib", "node_modules"));
    expect(fromNpm.entry.endsWith(join("dist", "index.js"))).toBe(true);
  });

  test("follows a chain of symlinks to the package", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm", { chain: 3 });
    const found = findPi("pi", { path: pi.bin });
    expect(found.dir.endsWith(join("@earendil-works", "pi-coding-agent"))).toBe(true);
  });

  test("a wrapper script is refused, naming its path and the command setting", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm");
    const wrapperDir = join(root, "wrapper");
    mkdirSync(wrapperDir, { recursive: true });
    const wrapper = join(wrapperDir, "pi");
    writeFileSync(wrapper, `#!/bin/sh\nexec bun ${join(pi.dir, "dist", "bundle", "cli.js")} "$@"\n`);
    chmodSync(wrapper, 0o755);
    const error = (() => {
      try {
        findPi("pi", { path: wrapperDir });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(PiInstallError);
    const message = (error as Error).message;
    expect(message).toContain(wrapper);
    expect(message).toContain("command");
    // Pointing the setting at the package's bin works.
    expect(findPi(join(pi.dir, "dist", "bundle", "cli.js")).version).toBe("1.5.0");
  });

  test("no pi on PATH names pi and the floor", async () => {
    const root = await fresh();
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(() => findPi("pi", { path: empty })).toThrow(new RegExp(`${PI_FLOOR.replace(/\./g, "\\.")}`));
    expect(() => findPi("pi", { path: empty })).toThrow(/pi command/);
  });

  test("with no pi on PATH, the pi operad installed in the home is used", async () => {
    const root = await fresh();
    const home = installHomePi(root);
    const found = findPi("pi", { path: "", home: home.home });
    expect(found.dir).toBe(home.dir);
    expect(found.version).toBe(PI_VERSION);
    expect(found.command).toBe(process.execPath);
    expect(found.args.at(-1)).toBe(join(home.dir, "dist", "bundle", "cli.js"));
    expect(((await loadPi(found)) as unknown as { marker: string }).marker).toBe("home-pi");
  });

  test("a pi on PATH wins over the home's pi", async () => {
    const root = await fresh();
    const user = installPi(root, "npm", { version: "1.5.0" });
    const home = installHomePi(root);
    const found = findPi("pi", { path: user.bin, home: home.home });
    expect(found.dir).toBe(user.dir);
    expect(found.version).toBe("1.5.0");
  });

  test("a command set by name or path does not fall back to the home's pi", async () => {
    const root = await fresh();
    const home = installHomePi(root);
    expect(() => findPi("/nowhere/pi", { path: "", home: home.home })).toThrow(PiInstallError);
    expect(() => findPi("other-pi", { path: "", home: home.home })).toThrow(PiInstallError);
  });

  test("a home with no pi names both the PATH and the install command", async () => {
    const root = await fresh();
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(() => findPi("pi", { path: empty, home: join(root, "home") })).toThrow(/home has no pi installed/);
    expect(() => findPi("pi", { path: empty, home: join(root, "home") })).toThrow(/turn the `pi` plugin on again/);
  });

  test("the home's pi below the floor is refused, naming both versions", async () => {
    const root = await fresh();
    const home = installHomePi(root, "1.4.9");
    expect(() => findPi("pi", { path: "", home: home.home })).toThrow(/1\.4\.9/);
    expect(() => findPi("pi", { path: "", home: home.home })).toThrow(/1\.5\.0/);
  });

  test("a package.json with another name all the way up is refused", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm", { name: "not-pi" });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "also-not-pi" }));
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/not inside a @earendil-works\/pi-coding-agent package/);
  });

  test("exports[\".\"] as a conditions object, as a string, and as a bare string", async () => {
    const root = await fresh();
    for (const shape of ["conditions", "dot-string", "string"] as const) {
      const pi = installPi(join(root, shape), "bun", { shape });
      const found = findPi("pi", { path: pi.bin });
      expect(found.entry.endsWith(join("dist", "index.js"))).toBe(true);
      expect(((await loadPi(found)) as unknown as { marker: string }).marker).toBe("fixture-pi");
    }
    expect(entryOf({ ".": { import: { default: "./x.js" } } })).toBe("./x.js");
    expect(entryOf({ ".": { types: "./x.d.ts" } })).toBeUndefined();
    expect(entryOf(undefined)).toBeUndefined();
  });

  test("an exports entry that is not a file in the package is refused", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm");
    const manifest = join(pi.dir, "package.json");
    for (const entry of ["./dist/missing.js", "../../../outside.js"]) {
      writeFileSync(
        manifest,
        JSON.stringify({ name: PI_PACKAGE, version: "1.5.0", exports: { ".": { import: entry } } }),
      );
      writeFileSync(join(root, "npm", "lib", "node_modules", "outside.js"), "export {};\n");
      expect(() => findPi("pi", { path: pi.bin })).toThrow(/not a file in the package/);
    }
  });

  test("a version below the floor is refused naming both versions", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm", { version: "1.4.9" });
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.4\.9/);
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.5\.0/);
  });

  test("a prerelease of the floor is below it; a prerelease above it is accepted", async () => {
    const root = await fresh();
    const below = installPi(join(root, "below"), "npm", { version: "1.5.0-beta.1" });
    expect(() => findPi("pi", { path: below.bin })).toThrow(/1\.5\.0-beta\.1/);
    const above = installPi(join(root, "above"), "npm", { version: "1.6.0-beta.1" });
    expect(findPi("pi", { path: above.bin }).version).toBe("1.6.0-beta.1");
  });

  test("version order: numbers by value, a prerelease under its release", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.5.0", "1.5.0")).toBe(0);
    expect(compareVersions("1.5.0-rc.1", "1.5.0")).toBeLessThan(0);
    expect(compareVersions("1.5.0-rc.2", "1.5.0-rc.10")).toBeLessThan(0);
    expect(compareVersions("1.5.0-alpha", "1.5.0-1")).toBeGreaterThan(0);
  });

  test("a command given as a path is used as it is", async () => {
    const root = await fresh();
    const pi = installPi(root, "bun");
    expect(findPi(join(pi.bin, "pi"), { path: "" }).version).toBe("1.5.0");
    expect(() => findPi(join(root, "nowhere", "pi"), { path: "" })).toThrow(PiInstallError);
  });
});

describe("pi check", () => {
  async function checkWith(command: string | undefined, path?: string, options: { readonly workerPath?: string } = {}) {
    const root = await fresh();
    const registry = new PluginRegistry([createPiHarnessPlugin(options)], {
      home: root,
      cwd: root,
      store: new MemoryPluginStore({ root: join(root, "store") }),
      settings: { "pi": command === undefined ? {} : { command } },
    });
    const previous = process.env.PATH;
    if (path !== undefined) process.env.PATH = path;
    try {
      const checks = await registry.checks();
      return checks.find((item) => item.plugin === "pi");
    } finally {
      process.env.PATH = previous;
    }
  }

  test("reports the pi version it found", async () => {
    const root = await fresh();
    const pi = installPi(root, "bun", { version: "1.7.2" });
    const result = await checkWith(join(pi.bin, "pi"));
    expect(result?.ok).toBe(true);
    expect(JSON.stringify(result)).toContain("1.7.2");
  });

  test("a pi below the floor is not set up, with both versions, and no failure", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm", { version: "1.2.0" });
    const result = await checkWith(join(pi.bin, "pi"));
    expect(result?.ok).toBe(true);
    expect(result?.message).toStartWith("not set up: pi 1.2.0 at ");
    expect(result?.message).toContain("1.5.0");
    expect(result?.missing?.map((item) => item.name)).toEqual(["check"]);
  });

  test("a missing worker program fails the check with a pi below the floor", async () => {
    const root = await fresh();
    const pi = installPi(root, "npm", { version: "1.2.0" });
    const result = await checkWith(join(pi.bin, "pi"), undefined, { workerPath: join(root, "no-worker.ts") });
    expect(result?.ok).toBe(false);
    expect(result?.message).toContain("the worker program is missing");
  });

  test("is not set up, and no failure, when there is no pi at all", async () => {
    const root = await fresh();
    const empty = join(root, "empty");
    mkdirSync(empty);
    const result = await checkWith(undefined, empty);
    expect(result?.ok).toBe(true);
    expect(result?.missing?.map((item) => item.name)).toEqual(["agent"]);
    expect(dirname(empty)).toBe(root);
  });

  test("refuses a command the owner set that leads nowhere", async () => {
    const root = await fresh();
    const result = await checkWith(join(root, "no-pi"));
    expect(result?.ok).toBe(false);
    expect(JSON.stringify(result)).toContain("was found on PATH");
  });

  test("passes with the pi operad installed in the home when PATH has none", async () => {
    const root = await fresh();
    const home = installHomePi(root);
    const empty = join(root, "empty");
    mkdirSync(empty);
    const registry = new PluginRegistry([createPiHarnessPlugin()], {
      home: home.home,
      cwd: home.home,
      store: new MemoryPluginStore({ root: join(home.home, "store") }),
    });
    const previous = process.env.PATH;
    process.env.PATH = empty;
    try {
      const checks = await registry.checks();
      const result = checks.find((item) => item.plugin === "pi");
      expect(result?.ok).toBe(true);
      expect(JSON.stringify(result)).toContain(PI_VERSION);
    } finally {
      process.env.PATH = previous;
    }
  });
});

describe("pi's command for a person", () => {
  test("is the pi operad installed when PATH has none, the setting's otherwise, and none for a pi on PATH", async () => {
    const root = await fresh();
    const { home } = installHomePi(root);
    const plugin = createPiHarnessPlugin();
    const path = process.env.PATH;
    try {
      process.env.PATH = join(root, "empty");
      expect(await plugin.interactiveCommand?.({}, { home })).toBe(
        commandLine({
          command: process.execPath,
          args: [...BUN_SCRIPT_FLAGS, join(homePiPackageDir(home), "dist", "bundle", "cli.js")],
        }),
      );
      expect(await plugin.interactiveCommand?.({ command: "/opt/my tools/pi" }, { home })).toBe("'/opt/my tools/pi'");
      const onPath = join(root, "bin");
      mkdirSync(onPath);
      writeFileSync(join(onPath, "pi"), "#!/bin/sh\n", { mode: 0o755 });
      process.env.PATH = onPath;
      // PATH has a `pi`, but not a package operad can use: the person's shell finds it by name.
      expect(await plugin.interactiveCommand?.({}, { home })).toBeUndefined();
    } finally {
      process.env.PATH = path;
    }
  });
});
