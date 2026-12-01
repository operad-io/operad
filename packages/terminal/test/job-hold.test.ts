import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FOLDER_HOLDS_DIRECTORY,
  releaseFolder,
  type Clock,
  type JobHandle,
  type JobKernel,
} from "@operad-io/engine/platform";
import { FOLDER_REMOVED_REASON, Session } from "../src/session.ts";

const directories: string[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  directories.push(path);
  return path;
}

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

class TerminalJobKernel implements JobKernel {
  readonly created: string[] = [];
  readonly live = new Set<number>();
  readonly createFails: boolean;

  constructor(options: { readonly createFails?: boolean } = {}) {
    this.createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    if (this.createFails) throw new Error("no job");
    this.created.push(name);
    return { name };
  }
  open(name: string): JobHandle | undefined {
    return this.created.includes(name) ? { name } : undefined;
  }
  assign(job: JobHandle, pid: number): void {
    this.live.add(pid);
  }
  terminate(): boolean {
    this.live.clear();
    return true;
  }
  members(): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [];
  }
  close(): void {}
  isProcessLive(pid: number): boolean {
    return this.live.has(pid);
  }
  taskkillTree(): boolean {
    return false;
  }
}

function instantClock(): Clock {
  return {
    setTimeout: (handler) => {
      handler();
      return 0;
    },
    clearTimeout: () => undefined,
    sleep: () => Promise.resolve(),
  };
}

describe.skipIf(process.platform === "win32")("a Windows terminal's folder hold", () => {
  test("records the job name, so a release can end the tree by name", async () => {
    const home = directory("operad-terminal-home-");
    const folder = directory("operad-terminal-folder-");
    const kernel = new TerminalJobKernel();
    const session = new Session({
      id: "t-1",
      command: "printf held; sleep 30",
      folder,
      repository: null,
      cols: 80,
      rows: 24,
      group: null,
      home,
      shell: "/bin/sh",
      env: {},
      now: () => 1,
      clock: instantClock(),
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      onChange: () => undefined,
      onLog: () => undefined,
    });
    try {
      const files = readdirSync(join(home, FOLDER_HOLDS_DIRECTORY));
      expect(files).toHaveLength(1);
      const record = JSON.parse(
        readFileSync(join(home, FOLDER_HOLDS_DIRECTORY, files[0] ?? ""), "utf8"),
      ) as { readonly job?: unknown };
      expect(record.job).toBe(kernel.created[0]);
    } finally {
      await session.stop();
      session.dispose();
    }
    expect(readdirSync(join(home, FOLDER_HOLDS_DIRECTORY))).toEqual([]);
  });

  test("ends a released tree and drops its hold when the job could not be made", async () => {
    const home = directory("operad-terminal-home-");
    const folder = directory("operad-terminal-folder-");
    const kernel = new TerminalJobKernel({ createFails: true });
    const session = new Session({
      id: "t-2",
      command: "sleep 30",
      folder,
      repository: null,
      cols: 80,
      rows: 24,
      group: null,
      home,
      shell: "/bin/sh",
      env: {},
      now: () => 1,
      clock: instantClock(),
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      onChange: () => undefined,
      onLog: () => undefined,
    });
    try {
      expect(
        await releaseFolder(home, folder, { platform: "win32", waitMs: 0 }),
      ).toBe(1);
      await session.checkFolder();
      expect(session.info().reason).toBe(FOLDER_REMOVED_REASON);
      expect(existsSync(join(home, FOLDER_HOLDS_DIRECTORY))).toBe(true);
      expect(readdirSync(join(home, FOLDER_HOLDS_DIRECTORY))).toEqual([]);
    } finally {
      await session.stop();
      session.dispose();
    }
  });
});
