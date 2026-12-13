import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { waitForFile } from "@operad-io/engine/testing";

const roots: string[] = [];
const children: Bun.Subprocess<"ignore", "pipe", "pipe">[] = [];
afterAll(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** True when a TCP connection to the port is accepted. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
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

test("a killed child leaves no accept Worker listening behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "tailscale-crash-"));
  roots.push(root);
  const ready = join(root, "ready");
  const pidFile = join(root, "pid");
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("./crash-child.ts", import.meta.url)),
      ready,
      pidFile,
      root,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  children.push(child);
  await waitForFile(ready, Date.now() + 20_000);
  const port = Number(readFileSync(ready, "utf8"));
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(await listening(port)).toBe(true);

  child.kill("SIGKILL");
  await child.exited;
  await gone(port, Date.now() + 5_000);

  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  expect(alive).toBe(false);
});
