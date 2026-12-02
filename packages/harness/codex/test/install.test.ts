import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { BUN_SCRIPT_FLAGS } from "@operad-io/engine/platform";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../../process/test/support.ts";
import { CODEX_EFFORTS, createCodexHarnessPlugin } from "../src/index.ts";
import {
  CODEX_HEAD_BYTES,
  MODELS_EMPTY_RETRY_MS,
  codexCommand,
  codexFileHead,
  codexModels,
  commandOf,
  defaultCommand,
  refreshCodexModels,
  versionAtLeast,
} from "../src/install.ts";

afterAll(cleanupTempRoots);

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

const FAKE = fileURLToPath(new URL("./fake-codex-app-server.ts", import.meta.url));

async function pathWith(...names: string[]): Promise<{ root: string; bin: string }> {
  const root = await tempRoot();
  for (const name of names) {
    writeFileSync(join(root, name), "#!/usr/bin/env node\n");
    chmodSync(join(root, name), 0o755);
  }
  return { root, bin: root };
}

describe("the command that starts codex app-server", () => {
  test("by default the bun of PATH runs the real path of the codex of PATH with app-server", async () => {
    const { root } = await pathWith("bun", "codex");
    const command = defaultCommand(root);
    expect(command).toEqual([join(root, "bun"), realpathSync(join(root, "codex")), "app-server"]);
  });

  test("a codex that moved to a new path is found again", async () => {
    const { root } = await pathWith("bun");
    const first = join(root, "codex-v1");
    const second = join(root, "codex-v2");
    writeFileSync(first, "#!/usr/bin/env node\n");
    writeFileSync(second, "#!/usr/bin/env node\n");
    chmodSync(first, 0o755);
    chmodSync(second, 0o755);
    symlinkSync(first, join(root, "codex"));
    expect(defaultCommand(root)).toEqual([
      join(root, "bun"),
      realpathSync(first),
      "app-server",
    ]);

    rmSync(join(root, "codex"));
    symlinkSync(second, join(root, "codex"));
    expect(defaultCommand(root)).toEqual([
      join(root, "bun"),
      realpathSync(second),
      "app-server",
    ]);
  });

  test("without a bun on PATH this bun runs the codex script", async () => {
    const { root } = await pathWith("codex");
    const command = defaultCommand(root);
    expect(command).toEqual([process.execPath, realpathSync(join(root, "codex")), "app-server"]);
  });

  test("a missing codex is refused with what to do", async () => {
    const empty = await pathWith();
    expect(() => defaultCommand(empty.root)).toThrow("no `codex` was found on PATH");
  });

  test("the command setting replaces the default and must be a list of strings", () => {
    expect(commandOf(["/opt/homebrew/bin/codex", "app-server"])).toEqual([
      "/opt/homebrew/bin/codex",
      "app-server",
    ]);
    expect(() => commandOf("codex")).toThrow("settings.command");
    expect(() => commandOf([])).toThrow("settings.command");
    expect(() => commandOf(["codex", 3])).toThrow("settings.command");
  });

  test("only the first bytes of a command file are read for its shebang", async () => {
    const root = await tempRoot();
    const path = join(root, "long-codex");
    const shebang = "#!/usr/bin/env node\n";
    writeFileSync(path, `${shebang}${"x".repeat(1_000)}`);
    const head = codexFileHead(path);
    expect(head).toBe(`${shebang}${"x".repeat(CODEX_HEAD_BYTES - shebang.length)}`);
    expect(head.length).toBe(CODEX_HEAD_BYTES);
  });

  test("a codex script with a node shebang is run by bun; none on PATH is unknown", async () => {
    const { root } = await pathWith("codex");
    expect(codexCommand("/bun", root)).toEqual(["/bun", realpathSync(join(root, "codex"))]);
    const empty = await pathWith();
    expect(codexCommand("/bun", empty.root)).toBeUndefined();
  });

  test("an npm .cmd shim is followed with an injected Windows lookup", async () => {
    const root = await tempRoot();
    const npm = join(root, "npm");
    const dir = join(npm, "node_modules", "codex");
    mkdirSync(join(dir, "bin"), { recursive: true });
    const script = join(dir, "bin", "codex.js");
    writeFileSync(script, "#!/usr/bin/env node\n");
    const shim = "C:\\npm\\codex.cmd";
    const windowsScript = "C:\\npm\\node_modules\\codex\\bin\\codex.js";
    const text = `@ECHO off\r\n"%dp0%\\node_modules\\codex\\bin\\codex.js" %*\r\n`;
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
      scriptRunner: process.execPath,
      exists: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
      executable: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
      read: (path: string) => (path.toLowerCase() === shim.toLowerCase() ? text : undefined),
    };
    const options = {
      platform: "win32" as const,
      commandHost,
      cwd: "C:\\work",
      realpath: toActual,
    };
    expect(defaultCommand("C:\\npm", options)).toEqual([
      process.execPath,
      ...BUN_SCRIPT_FLAGS,
      realpathSync(script),
      "app-server",
    ]);
    expect(codexCommand(process.execPath, "C:\\npm", options)).toEqual([
      process.execPath,
      ...BUN_SCRIPT_FLAGS,
      realpathSync(script),
    ]);
  });

  test.skipIf(process.platform !== "win32")(
    "an npm .cmd shim is followed to the script entry for the probes and the app-server",
    async () => {
      const root = await tempRoot();
      const dir = join(root, "node_modules", "codex");
      mkdirSync(join(dir, "bin"), { recursive: true });
      const script = join(dir, "bin", "codex.js");
      writeFileSync(script, "#!/usr/bin/env node\n");
      writeFileSync(
        join(root, "codex.cmd"),
        `@ECHO off\r\n"%dp0%\\node_modules\\codex\\bin\\codex.js" %*\r\n`,
      );
      expect(defaultCommand(root)).toEqual([
        process.execPath,
        ...BUN_SCRIPT_FLAGS,
        realpathSync(script),
        "app-server",
      ]);
      expect(codexCommand(process.execPath, root)).toEqual([
        process.execPath,
        ...BUN_SCRIPT_FLAGS,
        realpathSync(script),
      ]);
    },
  );

  test("a version is compared against the floor it was built against", () => {
    expect(versionAtLeast("0.166.0", "0.166.0")).toBe(true);
    expect(versionAtLeast("0.167.1", "0.166.0")).toBe(true);
    expect(versionAtLeast("0.165.9", "0.166.0")).toBe(false);
    expect(versionAtLeast("9.9.9", "0.166.0")).toBe(true);
  });
});

describe("what a chat may pick", () => {
  test("the model list comes from the app-server without blocking the listing read", async () => {
    const root = await tempRoot();
    const release = join(root, "models-release");
    const marker = join(root, "models-marker");
    const command = [process.execPath, FAKE, "models-nonblocking"];
    setEnv("FAKE_CODEX_MODELS_RELEASE", release);
    setEnv("FAKE_CODEX_MODELS_MARKER", marker);
    // The first read answers at once, before the app-server can: the refresh
    // is a background child, not a blocking probe.
    expect(codexModels(command, 1_000)).toEqual({ list: [], default: null });
    await waitForFile(marker);
    writeFileSync(release, "go");
    expect(await refreshCodexModels(command, 1_000)).toEqual({
      list: ["gpt-fake", "gpt-other"],
      default: "gpt-fake",
      info: {
        "gpt-fake": {
          id: "gpt-fake",
          name: "Fake",
          provider: "openai",
          capabilities: ["vision", "reasoning"],
        },
        "gpt-other": {
          id: "gpt-other",
          name: "Other",
          provider: "openai",
        },
      },
    });
    expect(codexModels(command, 1_001)).toEqual({
      list: ["gpt-fake", "gpt-other"],
      default: "gpt-fake",
      info: {
        "gpt-fake": {
          id: "gpt-fake",
          name: "Fake",
          provider: "openai",
          capabilities: ["vision", "reasoning"],
        },
        "gpt-other": {
          id: "gpt-other",
          name: "Other",
          provider: "openai",
        },
      },
    });
  });

  test("a first read waits for the refresh the cache shares", async () => {
    const root = await tempRoot();
    const release = join(root, "models-ready-release");
    const marker = join(root, "models-ready-marker");
    const command = [process.execPath, FAKE, "models-nonblocking"];
    setEnv("FAKE_CODEX_MODELS_RELEASE", release);
    setEnv("FAKE_CODEX_MODELS_MARKER", marker);
    const plugin = createCodexHarnessPlugin();
    const ready = plugin.modelsReady;
    if (ready === undefined) throw new Error("the codex plugin has no modelsReady");
    const pending = ready({ command });
    await waitForFile(marker);
    writeFileSync(release, "go");
    expect(await pending).toEqual({
      list: ["gpt-fake", "gpt-other"],
      default: "gpt-fake",
      info: {
        "gpt-fake": {
          id: "gpt-fake",
          name: "Fake",
          provider: "openai",
          capabilities: ["vision", "reasoning"],
        },
        "gpt-other": {
          id: "gpt-other",
          name: "Other",
          provider: "openai",
        },
      },
    });
  });

  test("a full model list is kept for minutes, so a plugin list read spawns no probe", async () => {
    const command = [process.execPath, FAKE, "models-nonblocking"];
    setEnv("FAKE_CODEX_MODELS", "full");
    expect((await refreshCodexModels(command, 1_000)).list).toEqual(["gpt-fake", "gpt-other"]);
    const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
      throw new Error("a fresh model list must not start a probe");
    });
    try {
      expect(codexModels(command, 1_000 + 60_000).list).toEqual(["gpt-fake", "gpt-other"]);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });

  test("an empty answer is kept for minutes, then tried again", async () => {
    const root = await tempRoot();
    const marker = join(root, "models-empty-marker");
    const command = [process.execPath, FAKE, "models-empty-retry"];
    setEnv("FAKE_CODEX_MODELS", "empty");
    expect(await refreshCodexModels(command, 5_000)).toEqual({ list: [], default: null });
    setEnv("FAKE_CODEX_MODELS", "full");
    setEnv("FAKE_CODEX_MODELS_MARKER", marker);
    const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
      throw new Error("an empty answer must not start a probe within a minute");
    });
    try {
      expect(codexModels(command, 5_000 + 60_000)).toEqual({ list: [], default: null });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
    expect(codexModels(command, 5_000 + MODELS_EMPTY_RETRY_MS + 1)).toEqual({ list: [], default: null });
    await waitForFile(marker);
    expect(await refreshCodexModels(command, 5_000 + MODELS_EMPTY_RETRY_MS + 1)).toEqual({
      list: ["gpt-fake", "gpt-other"],
      default: "gpt-fake",
      info: {
        "gpt-fake": {
          id: "gpt-fake",
          name: "Fake",
          provider: "openai",
          capabilities: ["vision", "reasoning"],
        },
        "gpt-other": {
          id: "gpt-other",
          name: "Other",
          provider: "openai",
        },
      },
    });
  });

  test("a probe whose app-server never answers gives up at its timeout and stops it", async () => {
    const root = await tempRoot();
    const marker = join(root, "models-silent-marker");
    const command = [process.execPath, FAKE, "models-silent"];
    setEnv("FAKE_CODEX_MODELS", "silent");
    setEnv("FAKE_CODEX_MODELS_MARKER", marker);
    expect(await refreshCodexModels(command, 2_000, 200)).toEqual({ list: [], default: null });
    const pid = await waitForPid(marker);
    await waitForGone(pid);
  });

  test("a probe whose app-server answers the model list with an error gives none", async () => {
    const command = [process.execPath, FAKE, "models-error"];
    setEnv("FAKE_CODEX_MODELS", "error");
    // Longer than the test: only the answer can end the probe in time.
    expect(await refreshCodexModels(command, 3_000, 60_000)).toEqual({ list: [], default: null });
  });

  test("a probe whose app-server exits before answering gives none", async () => {
    const command = [process.execPath, FAKE, "models-exit"];
    setEnv("FAKE_CODEX_MODELS", "exit");
    // Longer than the test: only the exit can end the probe in time.
    expect(await refreshCodexModels(command, 4_000, 60_000)).toEqual({ list: [], default: null });
  });

  test("efforts are codex's own; a step still names one with --effort", () => {
    const { efforts } = createCodexHarnessPlugin();
    expect(efforts.list).toEqual([]);
    expect(efforts.flag).toBe(CODEX_EFFORTS.flag);
  });
});
