import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  acquireLock,
  CodeWatch,
  DEFAULT_RETRY_MS,
  describeChange,
  diffFingerprints,
  fingerprintCode,
  listPending,
  MemoryPluginStore,
  newHashCache,
  olderCodeNotice,
  openLog,
  PluginRegistry,
  RuntimeMissingError,
  serveLockPath,
  type CodeChange,
} from "../../engine/src/index.ts";
import { fakeClock } from "../../engine/src/testing/index.ts";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import {
  codeChecker,
  probeLoad,
  serveSnapshots,
  listenForStop,
  loadsAsWellAs,
  problemKey,
  takeCodeSnapshot,
  type CodeSnapshot,
} from "../src/code-reload.ts";

afterAll(cleanupTempRoots);

describe("what counts as loading", () => {
  test("a problem is the same one only when it says the same thing", () => {
    expect(problemKey('plugin "dev": import failed: x.ts?operad-plugin-load=3')).toBe(
      problemKey('plugin "dev": import failed: x.ts?operad-plugin-load=9'),
    );
    expect(problemKey('plugin "dev": onTick failed: boom')).not.toBe(
      problemKey('plugin "dev": import failed: boom'),
    );
  });

  test("a message that spans lines is the same problem as its one-line form", () => {
    expect(problemKey("plugin a: failed\n  at x")).toBe(problemKey("plugin a: failed at x"));
    expect(loadsAsWellAs(["plugin a: failed at x"], ["plugin a: failed\n  at x"])).toBe(true);
  });

  test("no problems loads; a new problem does not; a known one does", () => {
    expect(loadsAsWellAs([], [])).toBe(true);
    expect(loadsAsWellAs(['plugin "a": import failed'], [])).toBe(false);
    expect(loadsAsWellAs(['plugin "a": import failed'], ['plugin "a": import failed'])).toBe(true);
    expect(loadsAsWellAs(['plugin "a": import failed: new'], ['plugin "a": import failed'])).toBe(false);
    expect(loadsAsWellAs(['plugin "b": import failed'], ['plugin "a": import failed'])).toBe(false);
  });
});

/** A plugin package with one source file, returned with its directory. */
function pluginPackage(root: string, name: string): { file: string; directory: string } {
  const directory = join(root, name);
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name }));
  const file = join(directory, "src", "index.ts");
  writeFileSync(file, "export default 1;\n");
  return { file, directory };
}

/** A watch the test fires by hand. */
function fakeWatch(): {
  readonly watch: (directory: string, onChange: (name: string | null) => void) => () => void;
  readonly fire: () => void;
} {
  const listeners = new Set<(name: string | null) => void>();
  return {
    watch: (_directory, onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    fire: () => {
      for (const listener of [...listeners]) listener(null);
    },
  };
}

/** Lets the check that a fired timer started finish. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

function watchSnapshot(
  snapshot: CodeSnapshot,
  changes: CodeChange[],
): { clock: ReturnType<typeof fakeClock>; events: ReturnType<typeof fakeWatch>; watch: CodeWatch } {
  const clock = fakeClock();
  const events = fakeWatch();
  const watch = new CodeWatch({
    roots: snapshot.roots,
    baseline: snapshot.baseline,
    quietMs: 100,
    pollMs: 10_000,
    clock,
    watch: events.watch,
    onChange: async (change) => {
      changes.push(change);
      return "reload";
    },
  });
  watch.start();
  return { clock, events, watch };
}

describe("plugin code in a serve snapshot", () => {
  test("a change under an enabled plugin's package is seen and reloads", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const plugin = pluginPackage(root, "enabled");
    const snapshot = takeCodeSnapshot(home, [
      { name: "enabled", module: plugin.file, enabled: true },
    ]);
    const changes: CodeChange[] = [];
    const w = watchSnapshot(snapshot, changes);
    try {
      // A change with no folder event still wakes the fallback check.
      writeFileSync(plugin.file, "export default 2;\n");
      w.clock.advance(10_000);
      w.clock.advance(100);
      await settle();
      expect(changes).toHaveLength(1);
      const change = changes[0];
      if (change === undefined) throw new Error("the change was not recorded");
      expect(describeChange(change)).toStartWith("plugin enabled: ");
      expect(describeChange(change)).toContain("src/index.ts");
    } finally {
      w.watch.stop();
    }
  });

  test("a change under a disabled plugin's package is not seen", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const enabled = pluginPackage(root, "enabled");
    const disabled = pluginPackage(root, "disabled");
    const snapshot = takeCodeSnapshot(home, [
      { name: "enabled", module: enabled.file, enabled: true },
      { name: "disabled", module: disabled.file, enabled: false },
    ]);
    expect(snapshot.roots.map((entry) => entry.path)).not.toContain(disabled.directory);

    const changes: CodeChange[] = [];
    const w = watchSnapshot(snapshot, changes);
    try {
      writeFileSync(disabled.file, "export default 2;\n");
      w.events.fire();
      w.clock.advance(100);
      await settle();
      expect(changes).toHaveLength(0);
    } finally {
      w.watch.stop();
    }
  });
});


describe("a load check", () => {
  test("that does not end is ended and reported, not waited for", async () => {
    const home = await tempRoot();
    const clock = fakeClock();
    const probing = probeLoad(home, {
      // A real process that never ends, as one that loads a module that never finishes.
      command: [process.execPath, "-e", "setInterval(() => undefined, 1000)"],
      timeoutMs: 1_000,
      clock,
    });
    clock.advance(1_000);
    const probe = await probing;
    expect(probe.finished).toBe(false);
    expect(probe.problems).toEqual(["the load check did not finish within 1 s"]);
    expect(clock.pending).toBe(0);
  }, 30_000);

  test("that ends reports what did not load, one line each", async () => {
    const home = await tempRoot();
    const clock = fakeClock();
    const probe = await probeLoad(home, {
      command: [process.execPath, "-e", "console.log('plugin a: import failed')"],
      timeoutMs: 10_000,
      clock,
    });
    expect(probe.finished).toBe(true);
    expect(probe.problems).toEqual(["plugin a: import failed"]);
    expect(clock.pending).toBe(0);
  }, 30_000);
});


describe("a serve restored after a restart could not listen", () => {
  /**
   * The wiring of `serve`: the process snapshots its code when it first serves,
   * a restored serve takes that first snapshot as its baseline, and the code
   * watch reports into the notice that `pending` shows.
   */
  async function scenario(changed: "engine" | "plugin") {
    const home = await tempRoot();
    const roots = ["engine", "plugin x"].map((name) => {
      const path = join(home, name.replace(" ", "-"));
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "index.ts"), "export const v = 1;\n");
      return { label: name, path };
    });
    const snapshotOf = serveSnapshots();
    const take = (): CodeSnapshot => {
      const cache = newHashCache();
      // The plugin is a path plugin: its entry file is imported again.
      return { roots, baseline: fingerprintCode(roots, cache), cache, entries: new Set([join(home, "plugin-x", "index.ts")]) };
    };
    // The first serve loads the code, then a file changes and its restart fails to listen.
    snapshotOf(take(), false);
    writeFileSync(join(home, changed === "plugin" ? "plugin-x" : changed, "index.ts"), "export const v = 2;\n");

    const storeRoot = join(home, "store");
    const log = openLog({ path: join(storeRoot, "log.sqlite") });
    const registry = new PluginRegistry([], {
      home,
      storeRoot,
      store: new MemoryPluginStore({ root: storeRoot }),
      onLog: () => undefined,
    });
    const lock = acquireLock(serveLockPath(home));
    const notice = olderCodeNotice(home);
    const serve = async (restored: boolean): Promise<readonly string[]> => {
      notice.clear();
      const snapshot = snapshotOf(take(), restored);
      const clock = fakeClock();
      const watch = new CodeWatch({
        roots: snapshot.roots,
        baseline: snapshot.baseline,
        declined: snapshot.tried,
        quietMs: 100,
        pollMs: 1_000,
        clock,
        watch: () => () => undefined,
        onOlder: notice.report,
        onChange: async () => "keep",
      });
      watch.start();
      clock.advance(1_000);
      clock.advance(100);
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
      const items = (await listPending(log, registry)).map((item) => item.prompt);
      watch.stop();
      return items;
    };
    return {
      serve,
      done: async () => {
        lock.release();
        await log.close();
      },
    };
  }

  test("a changed engine file shows the item; a serve that restarted on the new code shows none", async () => {
    const s = await scenario("engine");
    const restored = await s.serve(true);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toContain("serve runs older code than the files on disk");
    // A successful restart takes a fresh snapshot of what is on disk.
    expect(await s.serve(false)).toEqual([]);
    await s.done();
  });

  test("a changed plugin file shows nothing: the restored serve imported the plugin again", async () => {
    const s = await scenario("plugin");
    expect(await s.serve(true)).toEqual([]);
    await s.done();
  });
});

describe("what a restored serve counts as loaded again", () => {
  /** A snapshot of an engine root, a path plugin (entry and a helper) and a plugin given by package name. */
  function snapshot(home: string, withLate: boolean): CodeSnapshot {
    const roots = [
      { label: "engine", path: join(home, "engine") },
      { label: "plugin path", path: join(home, "path") },
      { label: "plugin named", path: join(home, "named") },
      ...(withLate ? [{ label: "plugin late", path: join(home, "late") }] : []),
    ];
    const cache = newHashCache();
    return {
      roots,
      baseline: fingerprintCode(roots, cache),
      cache,
      entries: new Set([join(home, "path", "entry.ts")]),
    };
  }

  async function changed(edit: (home: string) => void, withLateAtRestore: boolean): Promise<readonly string[] | undefined> {
    const home = await tempRoot();
    for (const [dir, file] of [
      ["engine", "index.ts"],
      ["path", "entry.ts"],
      ["path", "helper.ts"],
      ["named", "index.ts"],
      ["late", "index.ts"],
    ] as const) {
      mkdirSync(join(home, dir), { recursive: true });
      writeFileSync(join(home, dir, file), "export const v = 1;\n");
    }
    const snapshotOf = serveSnapshots();
    snapshotOf(snapshot(home, false), false);
    edit(home);
    const restored = snapshotOf(snapshot(home, withLateAtRestore), true);
    return diffFingerprints(restored.baseline, fingerprintCode(restored.roots))?.files.map((file) => file.slice(home.length + 1));
  }
  const edit = (home: string, path: string): void => writeFileSync(join(home, path), "export const v = 2;\n");

  test("the entry file of a path plugin is loaded again; its other files are not", async () => {
    expect(await changed((home) => edit(home, "path/entry.ts"), false)).toBeUndefined();
    expect(await changed((home) => edit(home, "path/helper.ts"), false)).toEqual(["path/helper.ts"]);
  });

  test("a plugin given by package name stays as the first start loaded it", async () => {
    expect(await changed((home) => edit(home, "named/index.ts"), false)).toEqual(["named/index.ts"]);
  });

  test("a plugin enabled since the first start counts as loaded from the disk", async () => {
    expect(await changed((home) => edit(home, "late/index.ts"), true)).toBeUndefined();
  });
});

describe("the serve command's code watch", () => {
  test("is given the change a restart already tried, a bounded check and a slow retry, and reports into the notice", () => {
    // Whether the restored serve reloads on the same change again is a matter of a poll that
    // finds nothing to do, which no event marks: the wiring is checked where the watch is built.
    const source = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const build = /watch = new CodeWatch\(\{[\s\S]*?\n      \}\);/.exec(source)?.[0] ?? "";
    expect(build).toContain("declined: context.code.tried");
    expect(build).toContain("onOlder: olderNotice.report");
    expect(build).toContain("checkTimeoutMs: envNumber(\"OPERAD_RELOAD_CHECK_MS\"");
    expect(build).toContain("retryMs: envNumber(\"OPERAD_RELOAD_RETRY_MS\"");
    expect(build).toContain("onKept:");
  });

  test("and a run's process waits for a missing runtime as long as serve does", () => {
    const source = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const build = /handover: codeChecker\(\{[\s\S]*?\n          \}\),/.exec(source)?.[0] ?? "";
    expect(build).toContain("retryMs: envNumber(\"OPERAD_RELOAD_RETRY_MS\"");
  });
});

describe("the stop signal handlers of a serve", () => {
  test("a supervised serve keeps them after its stop is done; another serve does not", () => {
    const stop = (): void => undefined;
    const intBefore = process.listenerCount("SIGINT");
    const termBefore = process.listenerCount("SIGTERM");

    const supervised = listenForStop(true, stop);
    supervised();
    expect(process.listenerCount("SIGINT")).toBe(intBefore + 1);
    expect(process.listenerCount("SIGTERM")).toBe(termBefore + 1);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);

    const alone = listenForStop(false, stop);
    expect(process.listenerCount("SIGINT")).toBe(intBefore + 1);
    alone();
    expect(process.listenerCount("SIGINT")).toBe(intBefore);
    expect(process.listenerCount("SIGTERM")).toBe(termBefore);
  });
});

/** Lets everything but a real process and a fake timer run. */
const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Puts a runtime that passes every check at `path`. */
function putRuntime(path: string, script = "#!/bin/sh\nexit 0\n"): void {
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

/** A loaded file, and what a check of it needs; the runtime is not there yet. */
async function loadedCode(): Promise<{
  home: string;
  runtime: string;
  file: string;
  snapshot: CodeSnapshot;
}> {
  const home = await tempRoot();
  const plugin = pluginPackage(home, "pkg");
  const roots = [{ label: "pkg", path: plugin.directory }];
  const cache = newHashCache();
  const snapshot = { roots, baseline: fingerprintCode(roots, cache), cache };
  return { home, runtime: join(home, "runtime"), file: plugin.file, snapshot };
}

describe("a reload whose runtime is missing", () => {
  /** A serve's watch and check, wired as `serve` wires them, on a fake clock. */
  async function serving() {
    const code = await loadedCode();
    const clock = fakeClock();
    const events = fakeWatch();
    const lines: string[] = [];
    const older: boolean[] = [];
    const checks: Promise<"reload" | "keep">[] = [];
    const check = codeChecker({
      home: code.home,
      snapshot: code.snapshot,
      known: [],
      onProblem: (message) => lines.push(message),
      command: [code.runtime],
      clock,
    });
    const watch = new CodeWatch({
      roots: code.snapshot.roots,
      baseline: code.snapshot.baseline,
      quietMs: 100,
      pollMs: 1_000_000,
      retryMs: 1_000,
      clock,
      watch: events.watch,
      onOlder: (value) => older.push(value),
      onKept: (_change, reason) => lines.push(reason),
      onChange: () => {
        const answer = check().then((what) => (what === undefined ? "keep" : "reload"));
        checks.push(answer);
        return answer;
      },
    });
    watch.start();
    writeFileSync(code.file, "export default 2;\n");
    /** Moves the clock one quiet period at a time. */
    const pass = async (periods: number): Promise<void> => {
      for (let turn = 0; turn < periods; turn += 1) {
        clock.advance(100);
        await drain();
      }
    };
    events.fire();
    return { ...code, clock, events, lines, older, checks, watch, pass };
  }

  test("says nothing, tries again after each quiet period, and reloads once it is there", async () => {
    const s = await serving();
    try {
      await s.pass(3);
      expect(s.checks).toHaveLength(3);
      expect(s.lines).toEqual([]);
      expect(s.older).toEqual([]);

      putRuntime(s.runtime);
      await s.pass(1);
      expect(await s.checks[3]).toBe("reload");
      await drain();
      expect(s.lines).toEqual([]);
      expect(s.older).toEqual([]);
      expect(s.clock.pending).toBe(0);
    } finally {
      s.watch.stop();
    }
  }, 30_000);

  test("is reported once, after the retry period, when it never appears", async () => {
    const s = await serving();
    try {
      // The first check, at 100 ms, starts the period of 1 s.
      await s.pass(10);
      expect(s.lines).toEqual([]);
      await s.pass(2);
      expect(s.lines).toHaveLength(1);
      expect(s.lines[0]).toStartWith("the check failed: ENOENT");
      expect(s.lines[0]).toContain(s.runtime);
      expect(s.older).toEqual([true]);

      // Reported: the change is offered on the slow timer only, and in silence.
      const reported = s.checks.length;
      await s.pass(5);
      expect(s.checks).toHaveLength(reported);
      await s.pass(30);
      expect(s.checks.length).toBeGreaterThan(reported);
      expect(s.lines).toHaveLength(1);

      // A later change is taken up once the runtime is back.
      putRuntime(s.runtime);
      writeFileSync(s.file, "export default 3;\n");
      s.events.fire();
      await s.pass(1);
      expect(await s.checks.at(-1)).toBe("reload");
      expect(s.lines).toHaveLength(1);
    } finally {
      s.watch.stop();
    }
  }, 30_000);

  test("gets a whole new period after the change it was missing for is gone", async () => {
    const s = await serving();
    try {
      await s.pass(8);
      writeFileSync(s.file, "export default 1;\n");
      await s.pass(1);
      expect(s.clock.pending).toBe(1);

      writeFileSync(s.file, "export default 2;\n");
      s.events.fire();
      await s.pass(10);
      expect(s.lines).toEqual([]);
      await s.pass(2);
      expect(s.lines).toHaveLength(1);
    } finally {
      s.watch.stop();
      expect(s.clock.pending).toBe(0);
    }
  }, 30_000);

  test("leaves no timer when the watch stops during the wait", async () => {
    const s = await serving();
    await s.pass(2);
    s.watch.stop();
    expect(s.clock.pending).toBe(0);
  });

  test("a runtime that is there and cannot start is reported at once", async () => {
    // Not executable, and a script whose interpreter is missing (also ENOENT).
    for (const spoil of [
      (path: string) => writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o644 }),
      (path: string) => putRuntime(path, "#!/no/such/interpreter\n"),
    ]) {
      const s = await serving();
      try {
        spoil(s.runtime);
        await s.pass(1);
        expect(s.lines).toHaveLength(1);
        expect(s.lines[0]).toStartWith("the check failed: ");
      } finally {
        s.watch.stop();
        rmSync(s.runtime, { force: true });
      }
    }
  });

  test("a runtime that appears right after the start failed is waited for", async () => {
    const code = await loadedCode();
    const spawn = spyOn(Bun, "spawn").mockImplementationOnce(() => {
      putRuntime(code.runtime);
      throw new Error("ENOENT: no such file or directory");
    });
    try {
      const failure = await probeLoad(code.home, { command: [code.runtime] }).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(RuntimeMissingError);
    } finally {
      spawn.mockRestore();
    }
  });

  /** A run process's check of a changed file, waiting for its missing runtime. */
  async function waiting(retryMs?: number) {
    const code = await loadedCode();
    writeFileSync(code.file, "export default 2;\n");
    const clock = fakeClock();
    const lines: string[] = [];
    const state = { settled: false, failure: undefined as unknown };
    const checking = codeChecker({
      home: code.home,
      snapshot: code.snapshot,
      known: [],
      onProblem: (message) => lines.push(message),
      command: [code.runtime],
      waitPollMs: 100,
      retryMs,
      clock,
    })()
      .catch((error: unknown) => {
        state.failure = error;
        return undefined;
      })
      .finally(() => {
        state.settled = true;
      });
    /** Moves the clock one wait at a time. */
    const pass = async (waits: number): Promise<void> => {
      for (let turn = 0; turn < waits; turn += 1) {
        await drain();
        clock.advance(100);
      }
      await drain();
    };
    return { ...code, clock, lines, state, checking, pass };
  }

  test("a process that waits in place goes on when the change is reverted, runtime or not", async () => {
    const w = await waiting();
    await w.pass(2);
    expect(w.state.settled).toBe(false);
    writeFileSync(w.file, "export default 1;\n");
    await w.pass(1);
    expect(w.state).toEqual({ settled: true, failure: undefined });
    expect(await w.checking).toBeUndefined();
    expect(w.lines).toEqual([]);
    expect(w.clock.pending).toBe(0);
  }, 30_000);

  test("a process that waits in place names the files as they are when the runtime is back", async () => {
    const w = await waiting();
    await w.pass(2);
    writeFileSync(join(w.file, "..", "added.ts"), "export default 3;\n");
    writeFileSync(w.file, "export default 1;\n");
    putRuntime(w.runtime);
    await w.pass(1);
    expect(await w.checking).toContain("added.ts");
    expect(await w.checking).not.toContain("index.ts");
    expect(w.clock.pending).toBe(0);
  }, 30_000);

  test("a process that waits in place fails after the retry period it was given", async () => {
    const w = await waiting(1_000);
    await w.pass(9);
    expect(w.state.settled).toBe(false);
    await w.pass(1);
    expect(w.state.settled).toBe(true);
    expect(w.state.failure).toBeInstanceOf(RuntimeMissingError);
    expect(w.clock.pending).toBe(0);
  }, 30_000);

  test("a process that waits in place waits for it, then goes on with the change", async () => {
    const code = await loadedCode();
    writeFileSync(code.file, "export default 2;\n");
    const clock = fakeClock();
    const lines: string[] = [];
    const checking = codeChecker({
      home: code.home,
      snapshot: code.snapshot,
      known: [],
      onProblem: (message) => lines.push(message),
      command: [code.runtime],
      waitPollMs: 1_000,
      clock,
    })();
    for (let turn = 0; turn < 3; turn += 1) {
      await drain();
      clock.advance(1_000);
    }
    await drain();
    putRuntime(code.runtime);
    clock.advance(1_000);
    expect(await checking).toStartWith("pkg: ");
    expect(lines).toEqual([]);
    expect(clock.pending).toBe(0);
  }, 30_000);

  test("a process that waits in place fails once the retry period has passed", async () => {
    const code = await loadedCode();
    writeFileSync(code.file, "export default 2;\n");
    const clock = fakeClock();
    let failure: unknown;
    const checking = codeChecker({
      home: code.home,
      snapshot: code.snapshot,
      known: [],
      onProblem: () => undefined,
      command: [code.runtime],
      waitPollMs: 1_000,
      clock,
    })().catch((error: unknown) => {
      failure = error;
    });
    for (let waited = 0; waited < DEFAULT_RETRY_MS - 1_000; waited += 1_000) {
      await drain();
      clock.advance(1_000);
    }
    await drain();
    expect(failure).toBeUndefined();
    clock.advance(1_000);
    await drain();
    expect(String(failure)).toContain("ENOENT");
    await checking;
    expect(clock.pending).toBe(0);
  }, 30_000);
});
