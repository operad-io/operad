import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import {
  TuiDiscoveryError,
  TuiStartError,
  discoverServer,
  ensureServer,
  probeServer,
  runTui,
  spawnServe,
  type FetchLike,
  type ServeSpawner,
} from "../../src/index.ts";
import { makeHome } from "@operad-io/engine/testing";
import { testRoot } from "../support.ts";

const CLI_ENTRY = join(import.meta.dir, "..", "..", "..", "cli", "bin", "operad.ts");

async function makeAutostartHome(http?: Record<string, unknown>): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const made = await makeHome({
    ...(http === undefined ? {} : { extra: { http } }),
  });
  return {
    home: made.home,
    cleanup: () => rm(made.root, { recursive: true, force: true }),
  };
}

const operad = (): Response => Response.json({ types: [] });
const unauthorized = (): Response =>
  Response.json({ error: { kind: "unauthorized", message: "no token" } }, { status: 401 });

/** A fetch that refuses until `up()` is set, then answers like operad. */
function switchable(): { fetch: FetchLike; up: () => void; calls: () => number } {
  let isUp = false;
  let calls = 0;
  return {
    fetch: async () => {
      calls += 1;
      if (!isUp) throw new Error("connection refused");
      return operad();
    },
    up: () => {
      isUp = true;
    },
    calls: () => calls,
  };
}

const noWait = async (): Promise<void> => undefined;

describe("probeServer", () => {
  test("tells operad, a silent address and another service apart", async () => {
    expect(await probeServer("http://x", async () => operad())).toBe("operad");
    expect(await probeServer("http://x", async () => unauthorized())).toBe("operad");
    expect(await probeServer("http://x", async () => { throw new Error("refused"); })).toBe("silent");
    expect(await probeServer("http://x", async () => new Response("<html>"))).toBe("other");
    expect(await probeServer("http://x", async () => Response.json({ hello: 1 }))).toBe("other");
    expect(await probeServer("http://x", async () => Response.json({ types: [] }, { status: 500 }))).toBe("other");
  });
});

describe("ensureServer", () => {
  test("a fresh home with no config starts serve, waits for it and returns the address", async () => {
    const root = await testRoot();
    try {
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const net = switchable();
      const lines: string[] = [];
      const logs: string[] = [];
      const spawn: ServeSpawner = (log) => {
        logs.push(log);
        net.up();
        return { exited: new Promise(() => undefined) };
      };
      const url = await ensureServer({
        home,
        fetch: net.fetch,
        spawn,
        write: (line) => lines.push(line),
        wait: noWait,
        lockHeld: () => false,
      });
      expect(url).toBe("http://127.0.0.1:8765");
      expect(logs).toEqual([join(home, "serve.log")]);
      expect(lines).toEqual([`starting operad serve (log: ${join(home, "serve.log")})`]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a serve that already answers is not started again", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      let spawned = 0;
      const lines: string[] = [];
      await ensureServer({
        home,
        fetch: async () => operad(),
        spawn: () => {
          spawned += 1;
          return { exited: new Promise(() => undefined) };
        },
        write: (line) => lines.push(line),
        lockHeld: () => false,
      });
      expect(spawned).toBe(0);
      expect(lines).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test("a home lock with a silent port is an error naming http.enabled and http.port, and starts nothing", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      let spawned = 0;
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: () => {
          spawned += 1;
          return { exited: new Promise(() => undefined) };
        },
        lockHeld: () => true,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      expect((error as Error).message).toContain("http.enabled");
      expect((error as Error).message).toContain("http.port");
      expect(spawned).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("a child that exits at once is an error naming the log and showing its tail", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          writeFileSync(log, "starting\nboom: the store is locked\n");
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      const message = (error as Error).message;
      expect(message).toContain("exited at once");
      expect(message).toContain(join(home, "serve.log"));
      expect(message).toContain("boom: the store is locked");
    } finally {
      await cleanup();
    }
  });

  test("a long log's tail keeps the last ten lines and decodes a multi-byte line across reads", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
      const long = `${"€".repeat(10_000)} boom`;
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          writeFileSync(log, `${lines.join("\n")}\n${long}\n`);
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      const message = (error as Error).message;
      expect(message).toContain("line 19");
      expect(message).not.toContain("line 0\n");
      expect(message).toContain("boom");
      expect(message).not.toContain("\uFFFD");
    } finally {
      await cleanup();
    }
  });

  test("a child that cannot listen because the port is taken says the port is in use", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          // An explicit, non-default port: the test only reads the error's words.
          writeFileSync(log, "operad: Failed to start server. Is port 9000 in use?\n");
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      const message = (error as Error).message;
      expect(message).toContain("is in use");
      expect(message).toContain("does not answer on http:");
      expect(message).not.toContain("an operad serve of this home");
      expect(message).not.toContain("exited at once");
    } finally {
      await cleanup();
    }
  });

  test("a port taken on one address names that address", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          // An explicit, non-default port: the test only reads the error's words.
          writeFileSync(log, "operad: serve: starting the http server: http: cannot listen on 192.168.6.64 port 9000: Failed to start server. Is port 9000 in use?\n");
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect((error as Error).message).toMatch(/port \d+ on 192\.168\.6\.64 is in use and does not answer/);
    } finally {
      await cleanup();
    }
  });

  // A Tailscale address first, then a LAN one.
  const TWO = { enabled: true, port: 9000, listen: ["100.71.164.8", "192.168.1.20"] };
  const onlyLan = () => ({ en0: [{ address: "192.168.1.20" }] });
  const both = () => ({ en0: [{ address: "192.168.1.20" }], utun0: [{ address: "100.71.164.8" }] });

  test("a first address this machine lacks is not asked: the next one is used", async () => {
    const { home, cleanup } = await makeAutostartHome(TWO);
    try {
      const asked: string[] = [];
      const url = await ensureServer({
        home,
        interfaces: onlyLan,
        fetch: async (input) => {
          asked.push(String(input));
          return operad();
        },
        lockHeld: () => true,
      });
      expect(url).toBe("http://192.168.1.20:9000");
      expect(asked).toEqual(["http://192.168.1.20:9000/v1/types"]);
      expect((await discoverServer({ home, token: "t", interfaces: onlyLan })).url).toBe(url);
    } finally {
      await cleanup();
    }
  });

  test("a running serve that does not answer on a returned address is found on the next one", async () => {
    const { home, cleanup } = await makeAutostartHome(TWO);
    try {
      for (const firstAnswer of ["silent", "other"]) {
        const url = await ensureServer({
          home,
          interfaces: both,
          fetch: async (input) => {
            if (String(input).startsWith("http://192.168.1.20:")) return operad();
            if (firstAnswer === "other") return new Response("<html>");
            throw new Error("refused");
          },
          lockHeld: () => true,
        });
        expect(url).toBe("http://192.168.1.20:9000");
      }
    } finally {
      await cleanup();
    }
  });

  test("a serve that another start won is waited for on every address", async () => {
    const { home, cleanup } = await makeAutostartHome(TWO);
    try {
      let up = false;
      const url = await ensureServer({
        home,
        interfaces: both,
        fetch: async (input) => {
          if (up && String(input).startsWith("http://192.168.1.20:")) return operad();
          throw new Error("refused");
        },
        spawn: () => {
          up = true;
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => up,
      });
      expect(url).toBe("http://192.168.1.20:9000");
    } finally {
      await cleanup();
    }
  });

  test("another service on a later address fails naming that address, and starts nothing", async () => {
    const { home, cleanup } = await makeAutostartHome(TWO);
    try {
      let spawned = 0;
      const error = await ensureServer({
        home,
        interfaces: both,
        fetch: async (input) => {
          if (String(input).startsWith("http://192.168.1.20:")) return new Response("<html>");
          throw new Error("refused");
        },
        spawn: () => {
          spawned += 1;
          return { exited: Promise.resolve(1) };
        },
        wait: noWait,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      expect((error as Error).message).toBe(
        "something answers at http://192.168.1.20:9000 (port 9000) but it is not operad; change http.port in config.json or pass --url",
      );
      expect(spawned).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("with no listen address on this machine nothing is asked or started, and the error names them", async () => {
    const { home, cleanup } = await makeAutostartHome(TWO);
    try {
      let calls = 0;
      const error = await ensureServer({
        home,
        interfaces: () => ({}),
        fetch: async () => {
          calls += 1;
          return operad();
        },
        spawn: () => {
          calls += 1;
          return { exited: new Promise(() => undefined) };
        },
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiDiscoveryError);
      expect((error as Error).message).toBe(
        "100.71.164.8, 192.168.1.20 are not on this machine now; there is no address left to listen on; set http.listen in config.json or pass --url",
      );
      expect(calls).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("a child that lost the home lock to a serve that never answers says that serve runs and does not answer", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      let checks = 0;
      let time = 0;
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          writeFileSync(log, "operad: another serve holds this home\n");
          return { exited: Promise.resolve(4) };
        },
        wait: async (ms) => { time += ms; },
        now: () => time,
        // Free before the start, held once the child has lost the lock.
        lockHeld: () => {
          checks += 1;
          return checks > 1;
        },
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      const message = (error as Error).message;
      expect(message).toContain("already runs for this home but does not answer on");
      expect(message).not.toContain("did not answer at");
    } finally {
      await cleanup();
    }
  });

  test("a child that never answers times out with the log and its tail", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: (log) => {
          writeFileSync(log, "still starting\n");
          return { exited: new Promise(() => undefined) };
        },
        wait: noWait,
        now: (() => { let t = 0; return () => (t += 100); })(),
        startTimeoutMs: 300,
        pollMs: 100,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      const message = (error as Error).message;
      expect(message).toContain("did not answer");
      expect(message).toContain(join(home, "serve.log"));
      expect(message).toContain("still starting");
    } finally {
      await cleanup();
    }
  });

  test("http.enabled false starts nothing and names the key", async () => {
    const { home, cleanup } = await makeAutostartHome({ enabled: false });
    try {
      let spawned = 0;
      const error = await ensureServer({
        home,
        fetch: async () => { throw new Error("refused"); },
        spawn: () => {
          spawned += 1;
          return { exited: new Promise(() => undefined) };
        },
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect((error as Error).message).toContain("http.enabled");
      expect(spawned).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("a port that answers but is not operad is an error naming the port", async () => {
    const { home, cleanup } = await makeAutostartHome({ port: 7611 });
    try {
      let spawned = 0;
      const error = await ensureServer({
        home,
        fetch: async () => new Response("<html>hello</html>"),
        spawn: () => {
          spawned += 1;
          return { exited: new Promise(() => undefined) };
        },
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect((error as Error).message).toContain("7611");
      expect((error as Error).message).toContain("not operad");
      expect(spawned).toBe(0);
    } finally {
      await cleanup();
    }
  });
});

describe("ensureServer: races and bounds", () => {
  test("two tui starting at once both end connected to the one serve", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      let up = false;
      let waits = 0;
      let spawned = 0;
      let lockChecks = 0;
      const fetchImpl: FetchLike = async () => {
        if (!up) throw new Error("refused");
        return operad();
      };
      const common = {
        home,
        fetch: fetchImpl,
        wait: async (): Promise<void> => {
          waits += 1;
          // Let the other call's file reads run; no time is waited.
          await new Promise<void>((resolve) => setImmediate(resolve));
          // The serve comes up only once both have tried to start one.
          if (waits >= 3 && spawned === 2) up = true;
        },
        // Both see the lock free before either spawns; after that it is held.
        lockHeld: (): boolean => {
          lockChecks += 1;
          return lockChecks > 2;
        },
        spawn: (log: string) => {
          spawned += 1;
          if (spawned === 1) return { exited: new Promise<number | null>(() => undefined) };
          // The loser: the lock was taken, so it exits at once.
          writeFileSync(log, "lock held\n");
          return { exited: Promise.resolve(4) };
        },
      };
      const [a, b] = await Promise.all([ensureServer(common), ensureServer(common)]);
      expect(a).toBe("http://127.0.0.1:8765");
      expect(b).toBe(a);
      expect(spawned).toBe(2);
    } finally {
      await cleanup();
    }
  });

  test("port 0 or an empty listen fails before anything is spawned", async () => {
    for (const http of [{ port: 0 }, { listen: [] }]) {
      const { home, cleanup } = await makeAutostartHome(http);
      try {
        let spawned = 0;
        const error = await ensureServer({
          home,
          fetch: async () => { throw new Error("refused"); },
          spawn: () => {
            spawned += 1;
            return { exited: new Promise(() => undefined) };
          },
          lockHeld: () => false,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/--url/);
        expect((error as Error).message).toMatch(/http\.(port|listen)/);
        expect(spawned).toBe(0);
      } finally {
        await cleanup();
      }
    }
  });

  test("probe time counts against the start deadline", async () => {
    const { home, cleanup } = await makeAutostartHome();
    try {
      let clock = 0;
      let probes = 0;
      const error = await ensureServer({
        home,
        // Each probe takes its whole timeout, then fails.
        fetch: async () => {
          probes += 1;
          clock += 1_500;
          throw new Error("timed out");
        },
        spawn: () => ({ exited: new Promise(() => undefined) }),
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
        startTimeoutMs: 15_000,
        pollMs: 100,
        probeTimeoutMs: 1_500,
        lockHeld: () => false,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TuiStartError);
      // One probe before the start, then about 15 s / 1.6 s while waiting.
      expect(probes).toBeLessThanOrEqual(12);
      // The deadline, the probe in flight when it passes, and one wait; the
      // first probe, before the start, is not part of it.
      expect(clock).toBeLessThanOrEqual(1_500 + 15_000 + 1_500 + 100);
    } finally {
      await cleanup();
    }
  });
});

describe("runTui and the flags", () => {
  async function runWith(options: { url?: string; noStart?: boolean }): Promise<number> {
    const test = await createTestRenderer({ width: 60, height: 10 });
    let ensured = 0;
    try {
      await runTui({
        ...options,
        token: "t",
        home: "/nowhere",
        onError: () => undefined,
        hooks: {
          ensure: async () => {
            ensured += 1;
            return "http://127.0.0.1:1";
          },
          renderer: async () => test.renderer,
          view: () => {
            throw new Error("stop here");
          },
        },
      });
      return ensured;
    } finally {
      await test.dispose();
    }
  }

  test("the screen uses the address that answered, not the configuration again", async () => {
    // With port 0 the configuration names no address, so reading it again would fail.
    const { home, cleanup } = await makeAutostartHome({ enabled: true, port: 0, listen: ["127.0.0.1"] });
    const test = await createTestRenderer({ width: 60, height: 10 });
    try {
      const errors: string[] = [];
      await runTui({
        token: "t",
        home,
        onError: (message) => errors.push(message),
        hooks: {
          ensure: async () => "http://127.0.0.1:1",
          renderer: async () => test.renderer,
          view: () => {
            throw new Error("stop here");
          },
        },
      });
      expect(errors).toEqual(["stop here"]);
    } finally {
      await test.dispose();
      await cleanup();
    }
  });

  test("--url and --no-start never start or check a serve; neither does nothing at all", async () => {
    expect(await runWith({ url: "http://127.0.0.1:9" })).toBe(0);
    expect(await runWith({ noStart: true })).toBe(0);
  });
});

describe("a real serve", () => {
  test("a fresh home on a free port: tui starts serve, connects, and the child is stopped after", async () => {
    // The TUI refuses port 0, and a port picked here could be taken before
    // serve binds it. So the TUI reads settings that name a port, the started
    // serve reads port 0, and each request to the named address goes to the
    // address serve printed. The named port itself is never asked. Once serve
    // holds a port, the settings name it and the TUI's own fetch asks it.
    const { home, cleanup } = await makeAutostartHome({ enabled: true, port: 8765, listen: ["127.0.0.1"] });
    const named = "http://127.0.0.1:8765";
    const config = join(home, "config.json");
    const namedSettings = readFileSync(config, "utf8");
    const toServe: FetchLike = async (input, init) => {
      const log = join(home, "serve.log");
      const printed = existsSync(log) ? /^http (\S+)\n/m.exec(readFileSync(log, "utf8"))?.[1] : undefined;
      if (printed === undefined) throw new Error("connection refused");
      return fetch(String(input).replace(named, printed), init);
    };
    let pid: number | undefined;
    let exited: Promise<number | null> | undefined;
    try {
      const real = spawnServe(home, CLI_ENTRY);
      const lines: string[] = [];
      const url = await ensureServer({
        home,
        fetch: toServe,
        write: (line) => lines.push(line),
        spawn: (log) => {
          // The TUI has read the settings by now; serve reads these.
          const settings = JSON.parse(namedSettings) as { http: { port: number } };
          settings.http.port = 0;
          writeFileSync(config, JSON.stringify(settings));
          // The settings go back below while serve runs; it must not reload for that.
          const quiet = process.env.OPERAD_RELOAD_QUIET_MS;
          process.env.OPERAD_RELOAD_QUIET_MS = "600000";
          try {
            const started = real(log);
            pid = started.pid;
            exited = started.exited;
            return started;
          } finally {
            if (quiet === undefined) delete process.env.OPERAD_RELOAD_QUIET_MS;
            else process.env.OPERAD_RELOAD_QUIET_MS = quiet;
          }
        },
      });
      expect(url).toBe(named);
      expect(await probeServer(url, toServe)).toBe("operad");
      expect(lines).toHaveLength(1);
      expect(readFileSync(join(home, "serve.log"), "utf8")).toContain("serving");

      // Detached: its own process group, so quitting the TUI does not end it.
      const group = (id: number): string =>
        new TextDecoder()
          .decode(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(id)]).stdout)
          .trim();
      expect(pid).toBeDefined();
      expect(group(pid ?? 0)).not.toBe("");
      expect(group(pid ?? 0)).not.toBe(group(process.pid));

      // The second call finds it running and starts nothing.
      let again = 0;
      // The second TUI reads settings that name the port serve holds, and asks
      // that address with its own fetch.
      const printed = /^http (\S+)\n/m.exec(readFileSync(join(home, "serve.log"), "utf8"))?.[1] ?? "";
      const settings = JSON.parse(namedSettings) as { http: { port: number } };
      settings.http.port = Number(new URL(printed).port);
      writeFileSync(config, JSON.stringify(settings));
      const found = await ensureServer({
        home,
        spawn: () => {
          again += 1;
          return { exited: new Promise(() => undefined) };
        },
      });
      expect(found).toBe(printed);
      expect(again).toBe(0);
    } finally {
      // Stop only the child this test started.
      if (pid !== undefined) process.kill(pid, "SIGTERM");
      await exited;
      await cleanup();
    }
  }, 30_000);
});
