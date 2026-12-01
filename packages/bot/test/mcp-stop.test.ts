import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  killWindowsTree,
  type JobHandle,
  type JobKernel,
} from "@operad-io/engine/platform";
import { manualClock } from "@operad-io/engine/testing";
import { StdioServer, closeWindowsServer } from "../src/mcp-client.ts";

const FIXTURE = join(import.meta.dir, "mcp-stop-fixture.ts");
const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../engine/test/fixtures/windows-launcher-fake.ts", import.meta.url),
);

class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { closed: boolean }>();

  create(name: string): JobHandle {
    this.jobs.set(name, { closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(_job: JobHandle, _pid: number): void {}

  terminate(job: JobHandle): boolean {
    return this.jobs.has(job.name);
  }

  members(_job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [];
  }

  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(_pid: number): boolean {
    return false;
  }

  taskkillTree(_pid: number): boolean {
    return true;
  }
}

test("a Windows MCP server starts through the launcher in a job and is stopped by closing its input", async () => {
  const root = mkdtempSync(join(tmpdir(), "operad-mcp-stop-"));
  const marker = join(root, "how");
  const kernel = new FakeKernel();
  const server = new StdioServer({
    command: process.execPath,
    args: [FIXTURE, marker],
    cwd: root,
    env: { PATH: process.env.PATH ?? "" },
    platform: "win32",
    timeoutMs: 5_000,
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    killTree: (pid, signal) => killWindowsTree(kernel, pid, signal),
  });
  try {
    expect(kernel.jobs.size).toBe(1);
    await server.close();
    expect(readFileSync(marker, "utf8")).toBe("end");
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test("a Windows MCP server that ignores its closed input is ended after the grace", async () => {
  const clock = manualClock();
  const kills: (string | number)[] = [];
  let release = (): void => {};
  const exited = new Promise<void>((resolve) => {
    release = resolve;
  });
  const closing = closeWindowsServer({
    pid: 42,
    exited,
    clock,
    killTree: (_pid, signal) => {
      kills.push(signal);
      return true;
    },
    graceMs: 250,
  });
  await clock.when(() => clock.pending > 0);
  expect(kills).toEqual([]);
  clock.fireTimeouts();
  expect(kills).toEqual(["SIGKILL"]);
  release();
  await closing;
  // The last kill also closes the job after the program ended.
  expect(kills).toEqual(["SIGKILL", "SIGKILL"]);
});

test("StdioServer.close ends the tree through its injected kernel, not a pid", async () => {
  const root = mkdtempSync(join(tmpdir(), "operad-mcp-stop-"));
  const marker = join(root, "how");
  const kernel = new FakeKernel();
  const server = new StdioServer({
    command: process.execPath,
    args: [FIXTURE, marker],
    cwd: root,
    env: { PATH: process.env.PATH ?? "" },
    platform: "win32",
    timeoutMs: 5_000,
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
  });
  try {
    expect(kernel.jobs.size).toBe(1);
    await server.close();
    expect(readFileSync(marker, "utf8")).toBe("end");
    // The last kill after the program ended closed its job; waiting only for
    // the fixture's exit would leave it open.
    expect([...kernel.jobs.values()].every((job) => job.closed)).toBe(true);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
