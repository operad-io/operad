import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findProgram,
  findProgramPath,
  isCommandPath,
  realCommandHost,
  parseShimProgram,
  programBehindShim,
  WINDOWS_PATHEXT_DEFAULT,
  type CommandHost,
} from "../../src/platform/index.ts";

function host(options: {
  readonly platform?: NodeJS.Platform;
  readonly path?: string;
  readonly files?: readonly string[];
  readonly text?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
} = {}): CommandHost {
  const platform = options.platform ?? process.platform;
  const files = new Set(
    (options.files ?? []).map((path) => (platform === "win32" ? path.toLowerCase() : path)),
  );
  const texts = new Map(
    Object.entries(options.text ?? {}).map(([path, text]) => [
      platform === "win32" ? path.toLowerCase() : path,
      text,
    ]),
  );
  const key = (path: string): string => (platform === "win32" ? path.toLowerCase() : path);
  return {
    platform,
    path: options.path ?? "",
    cwd: "C:\\work",
    env: options.env ?? {},
    scriptRunner: "C:\\bun\\bun.exe",
    exists: (path) => files.has(key(path)),
    executable: (path) => files.has(key(path)),
    read: (path) => texts.get(key(path)),
  };
}

const directories: string[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "operad-command-program-"));
  directories.push(path);
  return path;
}

describe("finding a command", () => {
  test("a Windows path may use a backslash and gets PATHEXT when it has no extension", () => {
    const files = ["C:\\tools\\agent.EXE"];
    const found = findProgram("C:\\tools\\agent", {
      host: host({ platform: "win32", files }),
    });
    expect(found).toEqual({ path: "C:\\tools\\agent.EXE", argv: ["C:\\tools\\agent.EXE"] });
    expect(isCommandPath("C:\\tools\\agent", "win32")).toBe(true);
    expect(isCommandPath("tools/agent", "win32")).toBe(true);
    expect(isCommandPath("agent", "win32")).toBe(false);
  });

  test("a name on PATH is tried with each PATHEXT extension, in order", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\empty;C:\\bin",
        files: ["C:\\bin\\agent.EXE", "C:\\bin\\agent.CMD"],
        env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      }),
    });
    expect(found?.path).toBe("C:\\bin\\agent.EXE");
  });

  test("without PATHEXT Windows' usual extensions are tried", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: ["C:\\bin\\agent.EXE"],
      }),
    });
    expect(found?.path).toBe("C:\\bin\\agent.EXE");
    expect(WINDOWS_PATHEXT_DEFAULT).toContain(".CMD");
  });

  test("a shim's text resolves a script entry with the interpreter before it", () => {
    expect(
      parseShimProgram('"C:\\Program Files\\bun\\bun.exe" "%~dp0\\agent.js" %*', "C:\\tools"),
    ).toEqual({
      path: "C:\\tools\\agent.js",
      argv: ["C:\\Program Files\\bun\\bun.exe", "C:\\tools\\agent.js"],
    });
  });

  test("a shim's text that names only an executable resolves to that executable", () => {
    expect(parseShimProgram('"C:\\Program Files\\Tool\\tool.exe" %*', "C:\\tools")).toEqual({
      path: "C:\\Program Files\\Tool\\tool.exe",
      argv: ["C:\\Program Files\\Tool\\tool.exe"],
    });
  });

  test("an npm .cmd shim is followed to the script entry it starts, never run itself", () => {
    const shim = "C:\\bin\\agent.cmd";
    const script = "C:\\bin\\node_modules\\agent\\cli.js";
    const text = [
      "@ECHO off",
      "SETLOCAL",
      'SET "dp0=%~dp0"',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ") ELSE (",
      "  SET \"_prog=node\"",
      ")",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\agent\\cli.js" %*',
    ].join("\r\n");
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: [shim, script, "C:\\bin\\node.exe"],
        text: { [shim]: text },
        env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      }),
    });
    expect(found).toEqual({
      path: script,
      argv: ["C:\\bin\\node.exe", script],
    });
  });

  test("a shim's node.exe is used only when that file exists", () => {
    const shim = "C:\\bin\\agent.cmd";
    const script = "C:\\bin\\node_modules\\agent\\cli.js";
    const text = [
      "@ECHO off",
      "SETLOCAL",
      'SET "dp0=%~dp0"',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ") ELSE (",
      '  SET "_prog=node"',
      ")",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\agent\\cli.js" %*',
    ].join("\r\n");
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: [shim, script],
        text: { [shim]: text },
        env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      }),
    });
    expect(found).toEqual({
      path: script,
      argv: ["C:\\bun\\bun.exe", "--no-env-file", "--config=/dev/null", script],
    });
  });

  test("a shim that names Bun itself gets the flags node files need", () => {
    const shim = "C:\\bin\\agent.cmd";
    const script = "C:\\bin\\agent.js";
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: [shim, script, "C:\\bun\\bun.exe"],
        text: { [shim]: '"C:\\bun\\bun.exe" "%~dp0\\agent.js" %*' },
        env: { PATHEXT: ".CMD" },
      }),
    });
    expect(found).toEqual({
      path: script,
      argv: ["C:\\bun\\bun.exe", "--no-env-file", "--config=/dev/null", script],
    });
  });

  test("a .cmd shim to a native program is followed to that program", () => {
    const shim = "C:\\bin\\tool.cmd";
    const program = "C:\\Program Files\\Tool\\tool.exe";
    const found = findProgram("tool", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: [shim, program],
        text: { [shim]: `"${program}" %*` },
      }),
    });
    expect(found).toEqual({ path: program, argv: [program] });
  });

  test("a shim that names no program that exists is not a program", () => {
    const shim = "C:\\bin\\tool.cmd";
    const broken = host({
      platform: "win32",
      path: "C:\\bin",
      files: [shim],
      text: { [shim]: '"C:\\missing\\tool.exe" %*' },
    });
    expect(programBehindShim(shim, broken)).toBeUndefined();
    expect(findProgram("tool", { host: broken })).toBeUndefined();
  });

  test("a script given as a path runs on Bun on Windows", () => {
    const script = "C:\\tools\\agent.js";
    const found = findProgram(script, {
      host: host({ platform: "win32", files: [script] }),
    });
    expect(found).toEqual({
      path: script,
      argv: ["C:\\bun\\bun.exe", "--no-env-file", "--config=/dev/null", script],
    });
    expect(findProgramPath(script, { host: host({ platform: "win32", files: [script] }) })).toBe(script);
  });

  test("a shim's variables come from the environment it runs in", () => {
    expect(
      parseShimProgram('"%TOOLS%\\agent.exe" %*', "C:\\dir", {
        TOOLS: "C:\\tools",
      }),
    ).toEqual({
      path: "C:\\tools\\agent.exe",
      argv: ["C:\\tools\\agent.exe"],
    });
    // A variable that is not in the environment names no file.
    expect(parseShimProgram('"%MISSING%\\agent.exe" %*', "C:\\dir")).toEqual({
      path: "\\agent.exe",
      argv: ["\\agent.exe"],
    });
  });

  test("a shim whose script target is missing does not fall back to node.exe", () => {
    const shim = "C:\\bin\\agent.cmd";
    const text = '@ECHO off\r\n"%dp0%\\node.exe" "%~dp0%\\missing.js" %*\r\n';
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: [shim, "C:\\bin\\node.exe"],
        text: { [shim]: text },
        env: { PATHEXT: ".CMD" },
      }),
    });
    expect(found).toBeUndefined();
  });

  test("PATH is case-sensitive off Windows", () => {
    const root = directory();
    const program = join(root, "tool");
    writeFileSync(program, "#!/bin/sh\n");
    chmodSync(program, 0o755);
    expect(
      findProgram("tool", {
        platform: "darwin",
        env: { Path: root, PATH: "" },
      }),
    ).toBeUndefined();
    expect(
      findProgram("tool", {
        platform: "darwin",
        env: { PATH: root },
      })?.path,
    ).toBe(program);
  });

  test("the PATH variable is matched without case on Windows only", () => {
    expect(
      realCommandHost({ platform: "win32", env: { Path: "C:\\bin" } }).path,
    ).toBe("C:\\bin");
    expect(
      realCommandHost({
        platform: "darwin",
        env: { Path: "/wrong", PATH: "/right" },
      }).path,
    ).toBe("/right");
    expect(
      realCommandHost({ platform: "darwin", env: { Path: "/wrong" } }).path,
    ).toBe("");
  });

  test("a POSIX name and path are found as before", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "darwin",
        path: "/usr/bin:/opt/bin",
        files: ["/opt/bin/agent"],
      }),
    });
    expect(found).toEqual({ path: "/opt/bin/agent", argv: ["/opt/bin/agent"] });
  });
});
