import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { waitForFile } from "@operad-io/engine/testing";
import { runtimeIsLive } from "../src/runtime.ts";

const roots: string[] = [];
const children: Bun.Subprocess<"ignore", "pipe", "pipe">[] = [];
afterAll(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function listening(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(250);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

async function gone(port: number, deadline: number): Promise<void> {
  while (await listening(port)) {
    if (Date.now() > deadline) throw new Error(`port ${port} still listens after the child was killed`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a killed child leaves no proxy listener or running source behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "tailscale-crash-"));
  roots.push(root);
  const home = join(root, "home");
  const ready = join(root, "ready");
  const child = Bun.spawn(
    [process.execPath, fileURLToPath(new URL("./crash-child.ts", import.meta.url)), ready, home],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  children.push(child);
  await waitForFile(ready, Date.now() + 20_000);
  const info = JSON.parse(readFileSync(ready, "utf8")) as { pid: number; proxy: string };
  const port = Number(new URL(info.proxy).port);
  expect(await listening(port)).toBe(true);
  expect(runtimeIsLive(home)).toBe(true);

  child.kill("SIGKILL");
  await child.exited;
  await gone(port, Date.now() + 5_000);
  expect(runtimeIsLive(home)).toBe(false);

  let alive = true;
  try {
    process.kill(info.pid, 0);
  } catch {
    alive = false;
  }
  expect(alive).toBe(false);
});
