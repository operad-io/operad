import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { testEnv } from "../env.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openPluginStore, readHttpToken } from "@operad-io/engine";
import { main, type CliIo } from "../../src/main.ts";
import { cleanupTempRoots, tempRoot } from "../../../engine/test/plugin/support.ts";
import { makeHome } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);
/** What the running test still has to end, also when it timed out. */
const unfinished: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.OPERAD_TEST_REPOS;
  for (const finish of unfinished.splice(0)) await finish();
});

const CLI_ENTRY = fileURLToPath(new URL("../../bin/operad.ts", import.meta.url));
const settingsPlugin = fileURLToPath(new URL("../fixtures/settings-plugin.ts", import.meta.url));
const httpPlugin = fileURLToPath(
  new URL("../../../engine/test/fixtures/plugins/http.ts", import.meta.url),
);

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function runOperad(home: string, ...args: string[]): Promise<Run> {
  let out = "";
  let err = "";
  const io: CliIo = {
    write: (text) => {
      out += text;
    },
    error: (text) => {
      err += text;
    },
    readLine: async () => undefined,
  };
  const code = await main(args, { home, io, isTTY: false });
  return { code, out, err };
}

async function makeSettingsHome(plugin = settingsPlugin, extra: Record<string, unknown> = {}) {
  const made = await makeHome({
    plugins: { demo: { module: plugin, settings: { limit: 3 } } },
    extra: { notes: ["keep", "me"], ...extra },
  });
  const repo = join(made.root, "alpha");
  mkdirSync(repo, { recursive: true });
  process.env.OPERAD_TEST_REPOS = JSON.stringify([{ name: "alpha", path: repo }]);
  return {
    root: made.root,
    home: made.home,
    repo,
    config: join(made.home, "config.json"),
  };
}

/**
 * Reads everything a started serve writes. A wait ends with the line it waits
 * for, or fails as soon as serve says that line will not come.
 */
function watchServe(child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
  let out = "";
  let err = "";
  let ended = false;
  let wrote = Promise.withResolvers<void>();
  const signal = (): void => {
    wrote.resolve();
    wrote = Promise.withResolvers<void>();
  };
  const collect = async (stream: ReadableStream<Uint8Array>, add: (text: string) => void) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      add(decoder.decode(chunk, { stream: true }));
      signal();
    }
  };
  void Promise.all([
    collect(child.stdout, (text) => (out += text)),
    collect(child.stderr, (text) => (err += text)),
  ]).then(() => {
    ended = true;
    signal();
  });
  const output = (): string => `serve stdout:\n${out}serve stderr:\n${err}`;
  return {
    output,
    /** Waits until stdout matches `pattern`, and returns the address it captured. */
    async until(pattern: RegExp): Promise<string> {
      for (;;) {
        const url = pattern.exec(out)?.[1];
        if (url !== undefined) return url;
        // Nothing in this test changes a file again, so a kept change stays kept.
        if (err.includes("the old code keeps running")) {
          throw new Error(`serve did not reload\n${output()}`);
        }
        if (ended) throw new Error(`serve ended\n${output()}`);
        await wrote.promise;
      }
    },
  };
}

describe("operad settings", () => {
  test("lists every setting, as text and as JSON", async () => {
    const { home } = await makeSettingsHome();
    const text = await runOperad(home, "settings");
    expect(text.code).toBe(0);
    expect(text.out).toContain("global  demo.limit  3  default 2  editable  Limit items  Items at once.");
    expect(text.out).toContain("global  demo.mode  \"a\"  default \"a\"  editable,confirm");
    expect(text.out).toContain("global  demo.fixed  \"x\"  default \"x\"  read-only");
    expect(text.out).toContain("alpha  demo.review.level  \"low\"");

    const json = await runOperad(home, "settings", "--json", "--repo", "alpha");
    const parsed = JSON.parse(json.out) as { name: string; scope: string }[];
    expect(parsed.map((item) => item.name)).toEqual(["demo.review.level"]);
    expect(parsed[0]?.scope).toBe("alpha");

    const titled = JSON.parse((await runOperad(home, "settings", "--json")).out) as {
      name: string;
      title?: string;
    }[];
    expect(titled.find((item) => item.name === "demo.limit")?.title).toBe("Limit items");

    const missing = await runOperad(home, "settings", "--repo", "beta");
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('no registered repository "beta"');
  });

  test("set parses JSON, falls back to a string, and keeps the rest of the file", async () => {
    const { home, config } = await makeSettingsHome();
    const number = await runOperad(home, "settings", "set", "demo.limit", "9");
    expect(number.code).toBe(0);
    expect(number.out).toBe("demo.limit = 9\n");
    const text = await runOperad(home, "settings", "set", "demo.label", "hello world");
    expect(text.code).toBe(0);
    const file = JSON.parse(readFileSync(config, "utf8"));
    expect(file.plugins.demo.settings).toEqual({ limit: 9, label: "hello world" });
    expect(file.notes).toEqual(["keep", "me"]);
    expect(Object.keys(file)).toEqual(["plugins", "store", "notes"]);
  });

  test("set refuses an invalid value, a read-only setting and a missing confirmation", async () => {
    const { home, config } = await makeSettingsHome();
    const before = readFileSync(config, "utf8");
    const invalid = await runOperad(home, "settings", "set", "demo.limit", "0");
    expect(invalid.code).toBe(2);
    expect(invalid.err).toContain("must be at least 1");
    const readOnly = await runOperad(home, "settings", "set", "demo.fixed", "y");
    expect(readOnly.code).toBe(3);
    const unconfirmed = await runOperad(home, "settings", "set", "demo.mode", "b");
    expect(unconfirmed.code).toBe(2);
    expect(unconfirmed.err).toContain("--yes");
    expect(readFileSync(config, "utf8")).toBe(before);

    const confirmed = await runOperad(home, "settings", "set", "demo.mode", "b", "--yes");
    expect(confirmed.code).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).plugins.demo.settings.mode).toBe("b");
    expect((await runOperad(home, "settings", "set", "demo.limit")).code).toBe(2);
  });

  test("set with a deeper name changes one entry and keeps the others", async () => {
    const { home, config } = await makeSettingsHome();
    await runOperad(home, "settings", "set", "demo.items", '{"a":{"size":1},"b":{"size":2}}', "--yes");
    // a client that read the map earlier changes `a`; `b` was changed by someone else meanwhile
    const other = await runOperad(home, "settings", "set", "demo.items.b.size", "7", "--yes");
    expect(other.code).toBe(0);
    expect(other.out).toBe("demo.items.b.size = 7\n");
    const mine = await runOperad(home, "settings", "set", "demo.items.a", '{"tag":"x"}', "--yes");
    expect(mine.out).toBe('demo.items.a = {"tag":"x"}\n');
    expect(JSON.parse(readFileSync(config, "utf8")).plugins.demo.settings.items).toEqual({
      a: { tag: "x" },
      b: { size: 7 },
    });
    const added = await runOperad(home, "settings", "set", "demo.items.c.tag", "new", "--yes");
    expect(added.code).toBe(0);
    const removed = await runOperad(home, "settings", "set", "demo.items.a", "null", "--yes");
    expect(removed.code).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).plugins.demo.settings.items).toEqual({
      b: { size: 7 },
      c: { tag: "new" },
    });
  });

  test("set with a deeper name follows the same schema, confirm and editable rules", async () => {
    const { home, config } = await makeSettingsHome();
    await runOperad(home, "settings", "set", "demo.items.a.size", "1", "--yes");
    const before = readFileSync(config, "utf8");
    const invalid = await runOperad(home, "settings", "set", "demo.items.a.size", "0", "--yes");
    expect(invalid.code).toBe(2);
    expect(invalid.err).toContain("must be at least 1");
    const unknownField = await runOperad(home, "settings", "set", "demo.items.a.nope", "1", "--yes");
    expect(unknownField.code).not.toBe(0);
    expect(unknownField.err).toContain('no setting "demo.items.a.nope"');
    const unconfirmed = await runOperad(home, "settings", "set", "demo.items.a.size", "3");
    expect(unconfirmed.code).toBe(2);
    expect(unconfirmed.err).toContain("--yes");
    // `locked` is not editable, so neither is any entry of it
    const readOnly = await runOperad(home, "settings", "set", "demo.locked.k", "v");
    expect(readOnly.code).toBe(3);
    expect(readOnly.err).toContain("cannot be changed here");
    expect(readFileSync(config, "utf8")).toBe(before);
  });

  test("--repo changes the file under that repository's .operad", async () => {
    const { home, repo, config } = await makeSettingsHome();
    const before = readFileSync(config, "utf8");
    const result = await runOperad(home, "settings", "set", "demo.review.level", "high", "--repo", "alpha");
    expect(result.code).toBe(0);
    expect(result.out).toBe("demo.review.level = \"high\" (alpha)\n");
    expect(JSON.parse(readFileSync(join(repo, ".operad", "review.json"), "utf8"))).toEqual({
      level: "high",
    });
    expect(readFileSync(config, "utf8")).toBe(before);
  });

  test("a running serve answers GET and POST /v1/settings and sees what the CLI wrote", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        plugins: { webtest: { module: httpPlugin } },
        store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
        http: { enabled: true, port: 0, listen: ["127.0.0.1"] },
      }),
    );
    const store = openPluginStore({ root: join(root, "store") });
    await store.put("item", "one", { title: "One", state: "new" }, "seed");
    const child = Bun.spawn({
      cmd: [process.execPath, CLI_ENTRY, "serve"],
      cwd: home,
      env: { ...testEnv(), OPERAD_HOME: home, OPERAD_RELOAD_QUIET_MS: "50", OPERAD_RELOAD_POLL_MS: "200" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const serve = watchServe(child);
    let step = "the first address";
    let passed = false;
    // A timeout skips the rest of the test: afterEach then says where it stood
    // and what serve had written.
    unfinished.push(async () => {
      if (!passed) process.stderr.write(`stopped at ${step}\n${serve.output()}`);
      child.kill("SIGTERM");
      await child.exited;
    });
    const first = await serve.until(/^http (\S+)\n/m);
    const token = await readHttpToken(home);
    if (token === undefined) throw new Error("no token");
    const headers = { authorization: `Bearer ${token.token}`, "content-type": "application/json" };
    step = "the POST";
    const post = await fetch(`${first}/v1/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "webtest.limit", value: 6 }),
    });
    expect(post.status).toBe(200);
    step = "the reload";
    // The serve takes the new value up: it reloads, and the plugin's action
    // then sees 6, not the default 2.
    // The new serve takes a port of its own; the first address may be gone
    // from here on.
    const second = await serve.until(/reloading: settings[\s\S]*?\nhttp (\S+)\n/);
    step = "the GET from the new serve";
    const listed = (await (await fetch(`${second}/v1/settings?scope=global`, { headers })).json()) as {
      settings: { name: string; value: number }[];
    };
    expect(listed.settings.find((item) => item.name === "webtest.limit")?.value).toBe(6);
    step = "the action";
    const acted = await fetch(`${second}/v1/act`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "webtest:limit", id: "one" }),
    });
    expect(acted.status).toBe(200);
    expect(((await acted.json()) as { value: unknown }).value).toBe(6);
    step = "the CLI";
    const shown = await runOperad(home, "settings");
    expect(shown.out).toContain("global  webtest.limit  6  default 2");
    passed = true;
  });
});
