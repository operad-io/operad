import { afterAll, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ConfigError,
  DEFAULT_MCP,
  addPluginEntry,
  configJson,
  defaultConfig,
  ensureConfig,
  setPluginEnabled,
  type OperadConfig,
  readConfig,
  storeRootOf,
} from "../src/index.ts";
import { writeConfig } from "@operad-io/engine/testing";
import { withLockFile } from "../src/platform/index.ts";
import { cleanupTempRoots, tempRoot } from "./plugin/support.ts";

afterAll(cleanupTempRoots);

/** A distribution's config for a new home, as the CLI passes it to `ensureConfig`. */
function distro(home: string): OperadConfig {
  return {
    ...defaultConfig(home),
    plugins: [
      { name: "shell", module: "@operad-io/shell", enabled: true, settings: {} },
      { name: "dev", module: "@operad-io/dev", enabled: true, settings: {} },
    ],
    mcp: { ...DEFAULT_MCP, actions: ["dev:rework", "chat:close"], confirmActions: ["chat:close"] },
  };
}

describe("operad config", () => {
  test("the engine's defaults name no plugin and allow no action", async () => {
    expect(defaultConfig("/h").plugins).toEqual([]);
    expect(DEFAULT_MCP.actions).toEqual([]);
    expect(DEFAULT_MCP.confirmActions).toEqual([]);
    expect(DEFAULT_MCP.answers).toEqual([]);
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home);
    const text = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
      plugins: Record<string, unknown>;
      mcp: { actions: string[]; confirmActions: string[] };
    };
    expect(text.plugins).toEqual({});
    expect(text.mcp.actions).toEqual([]);
  });

  test("init writes the given defaults, plugins and mcp lists, into a new file", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home, distro(home));
    const text = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
      plugins: Record<string, unknown>;
      mcp: { actions: string[]; confirmActions: string[] };
    };
    expect(text.plugins).toEqual({
      shell: { module: "@operad-io/shell", enabled: true },
      dev: { module: "@operad-io/dev", enabled: true },
    });
    expect(text.mcp.actions).toEqual(["dev:rework", "chat:close"]);
    expect(text.mcp.confirmActions).toEqual(["chat:close"]);
  });

  test("a config without mcp allows no action", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(join(home, "config.json"), JSON.stringify({ plugins: {} }));
    expect((await readConfig(home)).mcp.actions).toEqual([]);
    expect((await readConfig(home)).mcp.confirmActions).toEqual([]);
    await Bun.write(join(home, "config.json"), JSON.stringify({ mcp: { channel: {} } }));
    expect((await readConfig(home)).mcp.actions).toEqual([]);
  });

  test("plugin enable adds an offered plugin and refuses one that is not offered", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home, distro(home));
    const offer = { optional: { pool: "@operad-io/pool" } };
    await setPluginEnabled(home, "pool", true, offer);
    expect((await readConfig(home)).plugins.map((entry) => entry.name)).toEqual(["shell", "dev", "pool"]);
    await expect(setPluginEnabled(home, "bot", true, offer)).rejects.toThrow(/no such plugin/);
    await expect(setPluginEnabled(home, "constructor", true, offer)).rejects.toThrow(/no such plugin/);
  });

  test("adding a plugin entry waits for the config lock and keeps the other writer's change", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home);
    const lockPath = join(home, "config.json.lock");
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const holding = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const held = withLockFile(lockPath, async () => {
      acquired();
      await released;
    });
    await holding;

    let waiting!: () => void;
    const waitingForLock = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const adding = addPluginEntry(home, "added", "fixture", {
      wait: async () => {
        waiting();
        await released;
      },
    });
    try {
      const first = await Promise.race([
        waitingForLock.then(() => "waited" as const),
        adding.then(() => "wrote" as const),
      ]);
      expect(first).toBe("waited");
      const raw = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
        plugins: Record<string, unknown>;
      };
      expect(raw.plugins.added).toBeUndefined();
    } finally {
      release();
    }
    await held;
    await adding;
    expect((await readConfig(home)).plugins.map((entry) => entry.name)).toContain("added");
  });

  test("a missing config means sqlite at <home>/store/log.sqlite", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const config = await readConfig(home);
    expect(config).toEqual({
      plugins: [],
      store: { backend: "sqlite", path: join(home, "store", "log.sqlite") },
      http: { enabled: true, port: 8765, listen: ["127.0.0.1"] },
      notify: { command: null, on: ["waiting"] },
      mcp: { ...DEFAULT_MCP, actions: [...DEFAULT_MCP.actions] },
      ask: { graceSecs: 600 },
    });
    expect(storeRootOf(config)).toBe(join(home, "store"));
  });

  test("init adds the default plugins to a config that names none", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(join(home, "config.json"), JSON.stringify({ store: { path: "s" } }));
    const ensured = await ensureConfig(home, distro(home));
    expect(ensured.created).toBe(false);
    expect(ensured.config.plugins).toEqual(distro(home).plugins);
    expect(ensured.config.mcp.actions).toEqual([]);
    const text = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
      store: { path: string };
    };
    expect(text.store.path).toBe("s");
    const again = await ensureConfig(home, distro(home));
    expect(again.config.plugins).toEqual(distro(home).plugins);
  });

  test("a failed write leaves the existing config whole", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const written = JSON.stringify({ store: { path: "s" } });
    await Bun.write(join(home, "config.json"), written);
    // A hook that refuses the write leaves the target as it was.
    await expect(
      ensureConfig(home, defaultConfig(home), {
        beforeRename: () => {
          throw new Error("disk full");
        },
      }),
    ).rejects.toThrow("disk full");
    expect(await readFile(join(home, "config.json"), "utf8")).toBe(written);
  });

  test("adding the default plugins leaves no temp file behind", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(join(home, "config.json"), JSON.stringify({ store: { path: "s" } }));
    await ensureConfig(home, distro(home));
    expect(await readdir(home)).toEqual(["config.json"]);
  });

  test("init leaves a config that names plugins alone", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const written = JSON.stringify({ plugins: {} });
    await Bun.write(join(home, "config.json"), written);
    expect((await ensureConfig(home)).config.plugins).toEqual([]);
    expect(await readFile(join(home, "config.json"), "utf8")).toBe(written);
  });

  test("reads plugins and a sqlite store with a relative path", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const ensured = await ensureConfig(home);
    expect(ensured.created).toBe(true);
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({
        plugins: { dev: { module: "./plugins/dev.ts" } },
        store: { backend: "sqlite", path: "data/log.sqlite" },
      }),
    );

    const config = await readConfig(home);
    expect(config.plugins).toEqual([
      {
        name: "dev",
        module: "./plugins/dev.ts",
        enabled: true,
        settings: {},
      },
    ]);
    expect(config.store).toEqual({
      backend: "sqlite",
      path: join(home, "data", "log.sqlite"),
    });
    expect(storeRootOf(config)).toBe(join(home, "data"));
  });

  test("init is idempotent", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const first = await ensureConfig(home);
    const second = await ensureConfig(home, distro(home));
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.config).toEqual(defaultConfig(home));
    const text = await readFile(join(home, "config.json"), "utf8");
    expect(JSON.parse(text)).toEqual(configJson(defaultConfig(home)));
  });

  test("a config with no store gets sqlite at <home>/store/log.sqlite", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(join(home, "config.json"), JSON.stringify({ plugins: {} }));
    const config = await readConfig(home);
    expect(config.store).toEqual({
      backend: "sqlite",
      path: join(home, "store", "log.sqlite"),
    });
    await Bun.write(join(home, "config.json"), JSON.stringify({ store: { path: "x.sqlite" } }));
    expect((await readConfig(home)).store).toEqual({
      backend: "sqlite",
      path: join(home, "x.sqlite"),
    });
    await Bun.write(join(home, "config.json"), JSON.stringify({ store: {} }));
    expect((await readConfig(home)).store).toEqual({
      backend: "sqlite",
      path: join(home, "store", "log.sqlite"),
    });
  });

  test("any backend but sqlite is a config error naming the field and the one value", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    for (const backend of ["jsonl", "postgres", 1]) {
      await Bun.write(
        join(home, "config.json"),
        JSON.stringify({ store: { backend, path: "x" } }),
      );
      const error = await readConfig(home).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain('store.backend: must be "sqlite"');
    }
  });

  test("rejects a plugins value that is not a list or an object", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home);
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ plugins: "dev" }),
    );
    await expect(readConfig(home)).rejects.toThrow(/plugins: must be an object/);
  });

  test("reads notify and applies its defaults", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ notify: { command: "ntfy pub x" } }),
    );
    expect((await readConfig(home)).notify).toEqual({
      command: "ntfy pub x",
      on: ["waiting"],
    });
    await Bun.write(join(home, "config.json"), JSON.stringify({ notify: {} }));
    expect((await readConfig(home)).notify).toEqual({
      command: null,
      on: ["waiting"],
    });
  });

  test("rejects a malformed notify section", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    for (const [notify, pattern] of [
      [{ command: 3 }, /notify.command/],
      [{ command: "  " }, /notify.command/],
      [{ on: ["done"] }, /notify.on/],
      [{ on: "waiting" }, /notify.on/],
      ["ntfy", /notify: must be an object/],
    ] as const) {
      await Bun.write(join(home, "config.json"), JSON.stringify({ notify }));
      await expect(readConfig(home)).rejects.toThrow(pattern);
    }
  });

  test("reads ask.graceSecs and rejects a malformed ask section", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(join(home, "config.json"), JSON.stringify({ ask: { graceSecs: 90 } }));
    expect((await readConfig(home)).ask).toEqual({ graceSecs: 90 });
    await Bun.write(join(home, "config.json"), JSON.stringify({ ask: {} }));
    expect((await readConfig(home)).ask).toEqual({ graceSecs: 600 });
    await Bun.write(join(home, "config.json"), JSON.stringify({ ask: { graceSecs: 0 } }));
    expect((await readConfig(home)).ask).toEqual({ graceSecs: 0 });
    for (const [ask, pattern] of [
      [{ graceSecs: -1 }, /ask.graceSecs/],
      [{ graceSecs: "10" }, /ask.graceSecs/],
      [{ graceSecs: null }, /ask.graceSecs/],
      [{ graceSecs: 2_147_484 }, /from 0 to 2147483/],
      ["10", /ask: must be an object/],
    ] as const) {
      await Bun.write(join(home, "config.json"), JSON.stringify({ ask }));
      await expect(readConfig(home)).rejects.toThrow(pattern);
    }
  });

  test("a written config keeps the notify command", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ notify: { command: "ntfy pub x" } }),
    );
    const config = await readConfig(home);
    await writeConfig(home, config);
    expect((await readConfig(home)).notify.command).toBe("ntfy pub x");
  });

  test("ships a JSON Schema with the store and http keys", async () => {
    const path = new URL("../config.schema.json", import.meta.url);
    const schema = JSON.parse(await readFile(path, "utf8")) as {
      properties?: Record<string, unknown>;
    };
    expect(schema.properties?.plugins).toBeDefined();
    expect(schema.properties?.store).toBeDefined();
    expect(schema.properties?.http).toBeDefined();
    expect(schema.properties?.notify).toBeDefined();
    expect(schema.properties?.mcp).toBeDefined();
  });

  test("the schema package ships has no second copy that can differ", () => {
    expect(existsSync(new URL("../schemas", import.meta.url))).toBe(false);
  });

  test("reads http options and applies their defaults", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home);
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({
        http: { enabled: true, port: 9000, listen: ["127.0.0.1", "100.64.0.2"] },
      }),
    );
    const config = await readConfig(home);
    expect(config.http).toEqual({
      enabled: true,
      port: 9000,
      listen: ["127.0.0.1", "100.64.0.2"],
    });

    await Bun.write(join(home, "config.json"), JSON.stringify({ http: {} }));
    expect((await readConfig(home)).http).toEqual({
      enabled: true,
      port: 8765,
      listen: ["127.0.0.1"],
    });

    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ http: { enabled: false } }),
    );
    expect((await readConfig(home)).http.enabled).toBe(false);
  });

  test("rejects a malformed http section", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await ensureConfig(home);
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ http: { port: -1 } }),
    );
    await expect(readConfig(home)).rejects.toThrow(/http.port/);

    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ http: { listen: "127.0.0.1" } }),
    );
    await expect(readConfig(home)).rejects.toThrow(/http.listen/);
  });
  test("reads mcp actions and applies their defaults", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({
        mcp: {
          actions: ["dev:merge", "demo:approve"],
          confirmActions: ["dev:merge"],
          answers: ["*"],
        },
      }),
    );
    expect((await readConfig(home)).mcp).toEqual({
      channel: { notify: ["waiting", "ended", "loop"], loopAfter: 3 },
      actions: ["dev:merge", "demo:approve"],
      confirmActions: ["dev:merge"],
      answers: ["*"],
    });
    await Bun.write(join(home, "config.json"), JSON.stringify({ mcp: {} }));
    expect((await readConfig(home)).mcp).toEqual({
      channel: { notify: ["waiting", "ended", "loop"], loopAfter: 3 },
      actions: [],
      confirmActions: [],
      answers: [],
    });
  });

  test("reads mcp.channel and keeps it when written", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({
        mcp: {
          channel: {
            notify: ["changes"],
            loopAfter: 5,
            repos: ["operad", "comonad"],
          },
        },
      }),
    );
    const config = await readConfig(home);
    expect(config.mcp.channel).toEqual({
      notify: ["changes"],
      loopAfter: 5,
      repos: ["operad", "comonad"],
    });
    await writeConfig(home, config);
    expect((await readConfig(home)).mcp.channel).toEqual({
      notify: ["changes"],
      loopAfter: 5,
      repos: ["operad", "comonad"],
    });
  });

  test("trims the names in mcp.channel.repos", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({
        mcp: { channel: { repos: [" operad ", "comonad\t"] } },
      }),
    );
    const config = await readConfig(home);
    expect(config.mcp.channel.repos).toEqual(["operad", "comonad"]);
    await writeConfig(home, config);
    expect((await readConfig(home)).mcp.channel.repos).toEqual(["operad", "comonad"]);
  });

  test("rejects a malformed mcp section and keeps it when written", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    for (const [mcp, pattern] of [
      [{ actions: "dev:merge" }, /mcp.actions/],
      [{ actions: ["dev:merge", 3] }, /mcp.actions/],
      [{ confirmActions: [""] }, /mcp.confirmActions/],
      [{ answers: [""] }, /mcp.answers/],
      ["all", /mcp: must be an object/],
      [{ channel: { notify: ["waiting", "bogus"] } }, /mcp.channel.notify.*"bogus"/],
      [{ channel: { notify: "waiting" } }, /mcp.channel.notify/],
      [{ channel: { loopAfter: 1 } }, /mcp.channel.loopAfter/],
      [{ channel: { repos: "operad" } }, /mcp.channel.repos/],
      [{ channel: { repos: ["operad", ""] } }, /mcp.channel.repos/],
      [{ channel: [] }, /mcp.channel: must be an object/],
    ] as const) {
      await Bun.write(join(home, "config.json"), JSON.stringify({ mcp }));
      await expect(readConfig(home)).rejects.toThrow(pattern);
    }

    await Bun.write(
      join(home, "config.json"),
      JSON.stringify({ mcp: { actions: ["dev:merge"], confirmActions: ["dev:merge"] } }),
    );
    const config = await readConfig(home);
    await writeConfig(home, config);
    expect((await readConfig(home)).mcp).toEqual({
      channel: { notify: ["waiting", "ended", "loop"], loopAfter: 3 },
      actions: ["dev:merge"],
      confirmActions: ["dev:merge"],
      answers: [],
    });
  });

});
