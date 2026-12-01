import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FOLDER_HOLDS_DIRECTORY,
  type Clock,
  type JobHandle,
  type JobKernel,
} from "@operad-io/engine/platform";
import { Session } from "../src/session.ts";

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
  create(name: string): JobHandle {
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

describe("a Windows terminal's folder hold", () => {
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
});
