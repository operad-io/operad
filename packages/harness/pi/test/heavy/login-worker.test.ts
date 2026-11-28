/**
 * The real login child (ADR 0023 D11) with the pi of this package, up to its
 * first question. No key is typed and nothing leaves the test's home.
 */

import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { LOGIN_WORKER_PATH } from "../../src/login.ts";
import { CHILD_TIMEOUT_MS, type LoginLine, type LoginStart } from "../../src/login-protocol.ts";
import { cleanupTempRoots, tempRoot } from "../../../process/test/support.ts";

afterAll(cleanupTempRoots);

const RECORD = fileURLToPath(new URL("../fixtures/record-long-timers.ts", import.meta.url));
const DEV_PI = join(import.meta.dir, "..", "..", "node_modules", ".bin", "pi");

test("the login child arms its own limit with the whole of CHILD_TIMEOUT_MS", async () => {
  const root = await tempRoot();
  const timers = join(root, "timers");
  const start: LoginStart = {
    authPath: join(root, "auth.json"),
    modelsPath: null,
    home: root,
    command: DEV_PI,
    cwd: root,
  };
  const child = spawn(process.execPath, ["--preload", RECORD, LOGIN_WORKER_PATH, JSON.stringify(start)], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, HOME: root, OPERAD_TEST_TIMERS: timers },
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  try {
    let asked = false;
    for await (const text of createInterface({ input: child.stdout })) {
      const line = JSON.parse(text) as LoginLine;
      if (line.type === "failed") throw new Error(line.message);
      if (line.type === "providers") {
        child.stdin.write(`${JSON.stringify({ type: "login", provider: "anthropic", auth: "api_key" })}\n`);
      }
      // The limit is armed before pi is asked to log in, so before its question.
      if (line.type === "prompt") {
        asked = true;
        break;
      }
    }
    expect(asked).toBe(true);
    expect(readFileSync(timers, "utf8").trim().split("\n").map(Number)).toEqual([CHILD_TIMEOUT_MS]);
  } finally {
    child.kill();
    await closed;
  }
}, 30_000);
