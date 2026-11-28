/**
 * The pi operad installs in the home is for a person who may have no Node: its
 * program starts with `#!/usr/bin/env node`, so operad runs it on the Bun
 * operad runs on (ADR 0023 D9, D11).
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { createPiHarnessPlugin } from "../src/index.ts";
import {
  PI_PACKAGE,
  PI_VERSION,
  PiInstallError,
  chatgptLoginCommand,
  findPi,
  homePiPackageDir,
  signInCommandOf,
} from "../src/pi-install.ts";

afterAll(cleanupTempRoots);

const path = process.env.PATH;
let root = "";
let home = "";

/** A home pi as an install leaves it: `.bin/pi` links to a program with a node shebang. */
beforeEach(async () => {
  root = await tempRoot();
  home = join(root, "my home");
  const dir = homePiPackageDir(home);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: PI_PACKAGE,
      version: PI_VERSION,
      exports: { ".": "./dist/index.js" },
      bin: { pi: "dist/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
  writeFileSync(
    join(dir, "dist", "cli.js"),
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "--list-models") console.log("provider  model\\nopenai    gpt-home");
else console.log(JSON.stringify({ args, leaked: process.env.FROM_FOLDER ?? null }));
`,
  );
  chmodSync(join(dir, "dist", "cli.js"), 0o755);
  const bin = join(home, "plugins", "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(dir, "dist", "cli.js"), join(bin, "pi"));
  // No pi and no node.
  const empty = join(root, "empty");
  mkdirSync(empty);
  process.env.PATH = empty;
});

afterEach(() => {
  process.env.PATH = path;
});

describe("the home's pi with no node on PATH", () => {
  test("answers with its model list", async () => {
    // A process of its own: a spawn takes the PATH its process started with, not
    // one a test sets later.
    const script = join(root, "ask.ts");
    const plugin = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    writeFileSync(
      script,
      `import { createPiHarnessPlugin } from ${JSON.stringify(plugin)};
const logged: string[] = [];
const plugin = createPiHarnessPlugin({ piSettingsPath: ${JSON.stringify(join(root, "settings.json"))} });
const models = await plugin.modelsReady?.({}, { home: ${JSON.stringify(home)}, log: (message) => void logged.push(message) });
console.log(JSON.stringify({ logged, list: models?.list }));
`,
    );
    const child = Bun.spawn([process.execPath, script], {
      env: { PATH: join(root, "empty"), HOME: root },
      stdout: "pipe",
      stderr: "inherit",
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(out)).toEqual({ logged: [], list: ["openai/gpt-home"] });
  });

  test("is run by the printed login command, which reads no Bun file of the folder it is typed in", () => {
    const folder = join(root, "project");
    mkdirSync(folder);
    writeFileSync(join(folder, ".env"), "FROM_FOLDER=env\n");
    writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./preload.js"]\n');
    writeFileSync(join(folder, "preload.js"), 'console.log("preloaded");\n');
    const command = chatgptLoginCommand("pi", { home });
    const run = Bun.spawnSync(["/bin/sh", "-c", command], {
      cwd: folder,
      env: { PATH: join(root, "empty") },
    });
    expect(run.stderr.toString()).toBe("");
    expect(JSON.parse(run.stdout.toString())).toEqual({
      args: ["auth", "login", "openai-codex"],
      leaked: null,
    });
  });

  test("is named whole in the sign-in command, and a pi on PATH by name", () => {
    const own = findPi("pi", { home });
    expect(signInCommandOf(own)).toBe(
      `${process.execPath} --no-env-file --config=/dev/null '${join(homePiPackageDir(home), "dist", "cli.js")}' auth login <provider>`,
    );
    expect(signInCommandOf({ command: "pi", args: [] })).toBe("pi auth login <provider>");
  });

  test("is refused when its package names no pi program", () => {
    writeFileSync(
      join(homePiPackageDir(home), "package.json"),
      JSON.stringify({ name: PI_PACKAGE, version: PI_VERSION, exports: { ".": "./dist/index.js" } }),
    );
    expect(() => findPi("pi", { home })).toThrow(PiInstallError);
    expect(() => findPi("pi", { home })).toThrow(/bin names no pi program/);
  });
});
