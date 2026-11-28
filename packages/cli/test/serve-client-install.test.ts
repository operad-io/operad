// A real `operad serve` process running an install a client asked for over HTTP
// (ADR 0012 D7): its reloads wait for the install, and a stop ends it.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readHttpToken, servesOlderCode } from "@operad-io/engine";
import { waitUntil } from "@operad-io/engine/testing";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { SUPERVISED_ENV } from "../src/code-reload.ts";
import { testEnv } from "./env.ts";

afterAll(cleanupTempRoots);

const SERVE = fileURLToPath(new URL("./fixtures/serve-client-install.ts", import.meta.url));

const started: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const serve of started.splice(0)) {
    serve.kill("SIGKILL");
    await serve.exited;
  }
});

/** A `serve` on a new home, once it is serving. A `claude` is on PATH and no `pi`. */
async function startServe(plugins: Readonly<Record<string, unknown>>) {
  const root = await tempRoot();
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "claude"), 0o755);
  const configure = (extra: Readonly<Record<string, unknown>> = {}): void =>
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins,
        http: { enabled: true, port: 0, listen: ["127.0.0.1"] },
        store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
        ...extra,
      }),
    );
  configure();
  const serve = Bun.spawn({
    cmd: [process.execPath, SERVE],
    // Supervised, so a reload ends the process with its code and starts no other.
    env: testEnv({
      PATH: bin,
      HOME: root,
      OPERAD_HOME: home,
      [SUPERVISED_ENV]: "1",
      OPERAD_RELOAD_QUIET_MS: "50",
      OPERAD_RELOAD_POLL_MS: "100",
      // Only the end of the installs offers a kept change again in time.
      OPERAD_RELOAD_RETRY_MS: "600000",
    }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  started.push(serve);
  const reader = serve.stdout.getReader();
  const decoder = new TextDecoder();
  let out = "";
  const read = async (needle: RegExp): Promise<void> => {
    while (!needle.test(out)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`serve ended without ${String(needle)}: ${out}`);
      out += decoder.decode(chunk.value, { stream: true });
    }
  };
  await read(/^serving .*\n/m);
  const url = /^http (\S+)$/m.exec(out)?.[1] ?? "";
  const token = (await readHttpToken(home))?.token ?? "";
  const add = async (): Promise<number> =>
    (
      await fetch(`${url}/v1/plugins`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ install: "client-package@1.0.0", confirmed: true }),
      })
    ).status;
  const end = (kind: "add" | "pi"): void => writeFileSync(join(home, `end-${kind}`), "");
  /** Everything serve said, once it has ended. */
  const rest = async (): Promise<string> => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return out;
      out += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { home, serve, read, add, end, rest, configure };
}

describe("serve while it runs an install a client asked for", () => {
  test("keeps a change until the install has ended, and then reloads", async () => {
    const { home, serve, read, add, end, rest, configure } = await startServe({});
    expect(await add()).toBe(202);
    await read(/^add started\n/m);
    configure({ ask: { graceSecs: 7 } });
    // Serve has seen the change once it says it runs older code.
    await waitUntil(() => servesOlderCode(home) || serve.exitCode !== null, 20_000);
    expect(serve.exitCode).toBeNull();
    end("add");
    const out = await rest();
    expect(await serve.exited).toBe(75);
    expect(out).not.toContain("add aborted");
    expect(out.indexOf("reloading: ")).toBeGreaterThan(out.indexOf("add ended"));
  });

  test("keeps the reload for its own install until the client's has ended", async () => {
    const { serve, read, add, end, rest } = await startServe({
      pi: { module: "@operad-io/harness-pi", enabled: true },
    });
    await read(/^pi started\n/m);
    // It waits for the install of pi, which holds the home's plugin project.
    expect(await add()).toBe(202);
    end("pi");
    await read(/^add started\n/m);
    end("add");
    const out = await rest();
    expect(await serve.exited).toBe(75);
    expect(out).not.toContain("add aborted");
    expect(out.indexOf("reloading: installed pi")).toBeGreaterThan(out.indexOf("add ended"));
  });

  test("ends the install when it is stopped", async () => {
    const { serve, read, add, rest } = await startServe({});
    expect(await add()).toBe(202);
    await read(/^add started\n/m);
    serve.kill("SIGTERM");
    expect(await rest()).toContain("add aborted");
    expect(await serve.exited).toBe(0);
  });
});
