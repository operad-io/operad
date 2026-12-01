import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detachedStartOptions,
  hiddenWindowOptions,
  keptWorkerStartOptions,
  startDetachedProcess,
} from "../../src/platform/index.ts";

const directories: string[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "operad-detached-"));
  directories.push(path);
  return path;
}

describe("a process that outlives its starter", () => {
  test("is detached and has no console window on Windows only", () => {
    expect(detachedStartOptions("win32")).toEqual({ detached: true, windowsHide: true });
    expect(detachedStartOptions("darwin")).toEqual({});
    expect(detachedStartOptions("linux")).toEqual({});
  });

  test("a program below a detached process opens no window on Windows", () => {
    expect(hiddenWindowOptions("win32")).toEqual({ windowsHide: true });
    expect(hiddenWindowOptions("darwin")).toEqual({ windowsHide: false });
    expect(hiddenWindowOptions("linux")).toEqual({ windowsHide: false });
  });

  test("a command or directory that is gone fails the start synchronously", () => {
    const root = directory();
    expect(() =>
      startDetachedProcess({
        command: join(root, "missing-command"),
        args: [],
        cwd: root,
        env: process.env,
        stdio: "ignore",
      }),
    ).toThrow();
    expect(() =>
      startDetachedProcess({
        command: process.execPath,
        args: ["-e", ""],
        cwd: join(root, "missing-directory"),
        env: process.env,
        stdio: "ignore",
      }),
    ).toThrow();
  });

  test.skipIf(process.platform === "win32")(
    "an asynchronous start failure is handled and reported instead of ending the starter",
    async () => {
      const root = directory();
      // It passes the preflight and fails when the system tries to start it.
      const bad = join(root, "bad-interpreter");
      writeFileSync(bad, "#!/definitely/not/an/interpreter\n");
      chmodSync(bad, 0o755);
      const reported: Error[] = [];
      const child = startDetachedProcess({
        command: bad,
        args: [],
        cwd: root,
        env: process.env,
        stdio: "ignore",
        onError: (error) => reported.push(error),
      });
      expect(child.listenerCount("error")).toBeGreaterThan(0);
      const error = await new Promise<Error>((resolve) => child.once("error", resolve));
      expect(error).toBeInstanceOf(Error);
      expect(reported).toEqual([error]);
    },
  );

  test("a kept worker is detached everywhere and hidden on Windows", () => {
    expect(keptWorkerStartOptions("win32")).toEqual({ detached: true, windowsHide: true });
    expect(keptWorkerStartOptions("darwin")).toEqual({ detached: true });
  });

  test("startDetachedProcess starts the program and leaves it running on its own", async () => {
    const root = directory();
    const mark = join(root, "ran");
    const child = startDetachedProcess({
      command: process.execPath,
      args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "yes")`],
      cwd: root,
      env: process.env,
      stdio: "ignore",
    });
    expect(await new Promise<number | null>((resolve) => child.once("exit", resolve))).toBe(0);
    expect(existsSync(mark)).toBe(true);
    expect(readFileSync(mark, "utf8")).toBe("yes");
  });
});
