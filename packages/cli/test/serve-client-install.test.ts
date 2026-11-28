// A real `operad serve` process running an install a client asked for over HTTP
// (ADR 0012 D7): its reloads wait for the install and keep how it failed, and a
// stop ends it.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readHttpToken, servesOlderCode, type PluginInstall } from "@operad-io/engine";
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
  return { ...(await launch(root)), configure };
}

/** A `serve` process on the home under `root`, once it is serving. */
async function launch(root: string) {
  const home = join(root, "home");
  const serve = Bun.spawn({
    cmd: [process.execPath, SERVE],
    // Supervised, so a reload ends the process with its code and starts no other.
    env: testEnv({
      PATH: join(root, "bin"),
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
    stderr: "pipe",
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
  const post = async (body: Readonly<Record<string, unknown>>): Promise<number> =>
    (
      await fetch(`${url}/v1/plugins`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
    ).status;
  const add = (): Promise<number> => post({ install: "client-package@1.0.0", confirmed: true });
  const enable = (name: string): Promise<number> => post({ name, enabled: true });
  const installs = async (): Promise<PluginInstall[]> => {
    const response = await fetch(`${url}/v1/plugins`, { headers: { authorization: `Bearer ${token}` } });
    return ((await response.json()) as { installs: PluginInstall[] }).installs;
  };
  const errors = serve.stderr.getReader();
  /** Waits for serve to log that it refused an install. */
  const refused = async (): Promise<void> => {
    let said = "";
    while (!/refused \(422\)/.test(said)) {
      const chunk = await errors.read();
      if (chunk.done) throw new Error(`serve ended without a refusal: ${said}`);
      said += new TextDecoder().decode(chunk.value);
    }
  };
  const end = (kind: "add" | "pi"): void => writeFileSync(join(home, `end-${kind}`), "");
  /** Everything serve said, once it has ended. */
  const rest = async (): Promise<string> => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return out;
      out += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { root, home, serve, read, add, enable, installs, refused, end, rest };
}

/** A serve whose install failed while a change waited, once it has ended to reload. */
async function reloadedAfterFailure() {
  const first = await startServe({});
  expect(await first.add()).toBe(202);
  await first.read(/^add started\n/m);
  first.configure({ ask: { graceSecs: 7 } });
  await waitUntil(() => servesOlderCode(first.home) || first.serve.exitCode !== null, 20_000);
  first.end("add");
  expect(await first.serve.exited).toBe(75);
  return first;
}

const FAILED = { package: "client-package@1.0.0", state: "failed" as const };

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

  test("lists a failed install again after each reload", async () => {
    const { root, configure } = await reloadedAfterFailure();
    const second = await launch(root);
    const listed = await second.installs();
    expect(listed).toMatchObject([FAILED]);
    expect(listed[0]?.reason).toContain("no such package");
    configure({ ask: { graceSecs: 8 } });
    expect(await second.serve.exited).toBe(75);
    expect(await (await launch(root)).installs()).toEqual(listed);
  });

  test("removes the file of the failed installs once it has read it", async () => {
    const { root } = await reloadedAfterFailure();
    const file = join(root, "store", "ended-installs.json");
    expect(existsSync(file)).toBe(true);
    await launch(root);
    expect(existsSync(file)).toBe(false);
  });

  test("lists an install from npm that succeeded after the reload it causes", async () => {
    const first = await startServe({});
    writeFileSync(join(first.home, "arrive-add"), "");
    expect(await first.add()).toBe(202);
    first.end("add");
    expect(await first.serve.exited).toBe(75);
    expect(await (await launch(first.root)).installs()).toEqual([
      { package: "client-package@1.0.0", name: "client-added", state: "installed" },
    ]);
  });

  test("drops a failed install over a reload when the configuration of its package changed", async () => {
    const { root, configure } = await reloadedAfterFailure();
    // As `plugin add` from the command line leaves it.
    configure({ plugins: { added: { module: "client-package", enabled: false } } });
    expect(await (await launch(root)).installs()).toEqual([]);
  });

  test("drops a failed install over a reload when its package has arrived", async () => {
    const { root, home } = await reloadedAfterFailure();
    const project = join(home, "plugins");
    const directory = join(project, "node_modules", "client-package");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(project, "package.json"), "{}");
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name: "client-package", version: "1.0.0", exports: "./index.js" }),
    );
    writeFileSync(join(directory, "index.js"), "export default {};\n");
    expect(await (await launch(root)).installs()).toEqual([]);
  });

  test("lists no failed install after a stop", async () => {
    const first = await startServe({});
    expect(await first.add()).toBe(202);
    first.end("add");
    await first.refused();
    first.serve.kill("SIGTERM");
    expect(await first.serve.exited).toBe(0);
    expect(await (await launch(first.root)).installs()).toEqual([]);
  });

  test("ends the install of a switch when it is stopped", async () => {
    const { serve, read, enable, rest } = await startServe({});
    // No pi is on PATH, so turning pi on has one to install.
    expect(await enable("pi")).toBe(202);
    await read(/^pi started\n/m);
    serve.kill("SIGTERM");
    expect(await rest()).toContain("pi aborted");
    expect(await serve.exited).toBe(0);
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
