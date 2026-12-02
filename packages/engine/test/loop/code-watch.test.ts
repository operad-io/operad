import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CodeWatch,
  codeRoots,
  describeChange,
  diffFingerprints,
  fingerprintCode,
  newHashCache,
  waitForCodeChange,
  type CodeChange,
} from "../../src/index.ts";
import { fakeClock } from "../../src/testing/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

async function project(): Promise<{ root: string; file: string }> {
  const root = await tempRoot();
  mkdirSync(join(root, "src"), { recursive: true });
  const file = join(root, "src", "a.ts");
  writeFileSync(file, "export const a = 1;\n");
  return { root, file };
}

describe("code fingerprints", () => {
  test("a changed, added or removed file differs; the same text written again does not", async () => {
    const { root, file } = await project();
    const roots = [{ label: "pkg", path: root }];
    const before = fingerprintCode(roots);

    writeFileSync(file, "export const a = 1;\n");
    expect(diffFingerprints(before, fingerprintCode(roots))).toBeUndefined();

    writeFileSync(file, "export const a = 2;\n");
    expect(diffFingerprints(before, fingerprintCode(roots))?.files).toEqual([file]);

    writeFileSync(file, "export const a = 1;\n");
    const extra = join(root, "src", "b.ts");
    writeFileSync(extra, "export const b = 1;\n");
    const added = diffFingerprints(before, fingerprintCode(roots));
    expect(added?.files).toEqual([extra]);
    rmSync(extra);
    rmSync(file);
    expect(diffFingerprints(before, fingerprintCode(roots))?.files).toEqual([file]);
  });

  test("a hash read while its stamps were fresh is read again after they are old", async () => {
    const { root, file } = await project();
    const roots = [{ label: "pkg", path: root }];
    let now = statSync(file).mtimeMs;
    const cache = newHashCache(() => now);
    const before = fingerprintCode(roots, cache);
    const oldHash = before.hashes.get(file);
    if (oldHash === undefined) throw new Error("the baseline holds the file");

    // A same-size rewrite within the baseline's millisecond would keep the
    // cache key; the delayed poll must not believe the hash read before it.
    writeFileSync(file, "export const a = 2;\n");
    const current = statSync(file);
    cache.entries.set(file, {
      key: `${current.size}:${current.mtimeMs}:${current.ctimeMs}`,
      hash: oldHash,
      trusted: false,
    });
    now = Math.max(current.mtimeMs, current.ctimeMs) + 3_000;

    const after = fingerprintCode(roots, cache);
    expect(diffFingerprints(before, after)?.files).toEqual([file]);
  });

  test("docs, tests and fixtures are not code", async () => {
    const { root } = await project();
    const roots = [{ label: "pkg", path: root }];
    const before = fingerprintCode(roots);
    mkdirSync(join(root, "test", "fixtures"), { recursive: true });
    writeFileSync(join(root, "test", "a.test.ts"), "x");
    writeFileSync(join(root, "README.md"), "x");
    writeFileSync(join(root, "src", "a.test.ts"), "x");
    mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(root, "node_modules", "dep", "index.ts"), "x");
    expect(diffFingerprints(before, fingerprintCode(roots))).toBeUndefined();
    writeFileSync(join(root, "schema.json"), "{}");
    expect(diffFingerprints(before, fingerprintCode(roots))?.files).toEqual([
      join(root, "schema.json"),
    ]);
  });

  test("a hidden temporary file beside a page is not code; a .ts change still is", async () => {
    const { root } = await project();
    const roots = [{ label: "pkg", path: root }];
    const page = join(root, "docs", "cli.md");
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(page, "# cli\n");
    // A pack may already be in progress when the baseline is taken.
    const hidden = join(root, "docs", ".cli.md.1234");
    writeFileSync(hidden, "# cli\n");
    const before = fingerprintCode(roots);
    // Its temporary name may vanish again without the page changing.
    rmSync(hidden);
    expect(diffFingerprints(before, fingerprintCode(roots))).toBeUndefined();
    // A packed page is replaced through a hidden temporary name beside it.
    writeFileSync(hidden, "# cli\n");
    expect(diffFingerprints(before, fingerprintCode(roots))).toBeUndefined();
    writeFileSync(join(root, "docs", ".other.md.5678"), "# other\n");
    expect(diffFingerprints(before, fingerprintCode(roots))).toBeUndefined();
    // A normal file of the package is still code.
    writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");
    expect(diffFingerprints(before, fingerprintCode(roots))?.files).toEqual([
      join(root, "src", "b.ts"),
    ]);
  });

  test("a line names the roots that changed", async () => {
    const { root, file } = await project();
    const roots = [{ label: "plugin demo", path: root }];
    const before = fingerprintCode(roots);
    writeFileSync(file, "export const a = 2;\n");
    const change = diffFingerprints(before, fingerprintCode(roots));
    expect(change).toBeDefined();
    expect(describeChange(change as CodeChange)).toBe("plugin demo: src/a.ts");
  });
});

describe("code roots", () => {
  test("a plugin in a package counts with the package; one in a project that holds the home counts alone", async () => {
    const root = await tempRoot();
    const pkg = join(root, "pkg");
    mkdirSync(join(pkg, "src"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "demo" }));
    writeFileSync(join(pkg, "src", "index.ts"), "export default 1;\n");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });

    const apart = codeRoots({
      home,
      plugins: [{ name: "demo", module: join(pkg, "src", "index.ts") }],
    });
    expect(apart.map((entry) => entry.path)).toContain(pkg);

    // The package holds the home: it is the project, not the plugin's code.
    const inside = join(pkg, "home");
    mkdirSync(inside, { recursive: true });
    const together = codeRoots({
      home: inside,
      plugins: [{ name: "demo", module: join(pkg, "src", "index.ts") }],
    });
    expect(together.map((entry) => entry.path)).toContain(join(pkg, "src", "index.ts"));
    expect(together.map((entry) => entry.path)).not.toContain(pkg);
  });

  test("a plugin named by its package is found where the loader imports it", () => {
    // Outside the workspace, so a home that is not the engine's parent cannot
    // find the plugin package through the repository's node_modules.
    const root = mkdtempSync(join(tmpdir(), "operad-code-roots-"));
    try {
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });

      const roots = codeRoots({
        home,
        plugins: [{ name: "dev", module: "@operad-io/dev" }],
      });
      // The loader imports a bare name from the engine package, so the plugin
      // package is found through the workspace there, not under the home.
      expect(roots).toContainEqual({
        label: "plugin dev",
        path: fileURLToPath(new URL("../../../dev", import.meta.url)),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** A watch the test fires by hand. */
function fakeWatch(): {
  readonly watch: (directory: string, onChange: (name: string | null) => void) => () => void;
  readonly fire: () => void;
  readonly open: () => number;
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
    open: () => listeners.size,
  };
}

describe("a code watch", () => {
  async function watched(answer: () => Promise<"reload" | "keep">) {
    const { root, file } = await project();
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: root }],
      quietMs: 100,
      pollMs: 10_000,
      clock,
      watch: events.watch,
      onChange: async (change) => {
        changes.push(change);
        return answer();
      },
    });
    watch.start();
    return { file, clock, events, changes, watch };
  }

  /** Lets the check that a fired timer started finish. */
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  };

  test("acts once, a quiet period after the last event", async () => {
    const w = await watched(async () => "keep");
    writeFileSync(w.file, "export const a = 2;\n");
    w.events.fire();
    w.clock.advance(60);
    w.events.fire();
    w.clock.advance(60);
    await settle();
    expect(w.changes).toHaveLength(0);
    w.clock.advance(40);
    await settle();
    expect(w.changes).toHaveLength(1);
    w.watch.stop();
  });

  test("an event with no change in the files does nothing", async () => {
    const w = await watched(async () => "keep");
    writeFileSync(w.file, "export const a = 1;\n");
    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(0);
    w.watch.stop();
  });

  test("older code is reported only when serve keeps it, never while a reload is decided or after it succeeds", async () => {
    for (const answer of ["reload", "keep"] as const) {
      const { root, file } = await project();
      const clock = fakeClock();
      const events = fakeWatch();
      const older: boolean[] = [];
      let seenDuring: boolean[] | undefined;
      const watch = new CodeWatch({
        roots: [{ label: "pkg", path: root }],
        quietMs: 100,
        pollMs: 10_000,
        clock,
        watch: events.watch,
        onOlder: (value) => older.push(value),
        onChange: async () => {
          seenDuring = [...older];
          return answer;
        },
      });
      watch.start();
      writeFileSync(file, "export const a = 2;\n");
      events.fire();
      clock.advance(100);
      await settle();
      expect(seenDuring).toEqual([]);
      expect(older).toEqual(answer === "keep" ? [true] : []);
      watch.stop();
    }
  });

  test("a watch that starts on files already tried is older at once and offers only a later change", async () => {
    const { root, file } = await project();
    const roots = [{ label: "pkg", path: root }];
    const baseline = fingerprintCode(roots);
    writeFileSync(file, "export const a = 2;\n");
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const older: boolean[] = [];
    const watch = new CodeWatch({
      roots,
      baseline,
      declined: fingerprintCode(roots),
      quietMs: 100,
      pollMs: 10_000,
      clock,
      watch: events.watch,
      onOlder: (value) => older.push(value),
      onChange: async (change) => {
        changes.push(change);
        return "keep";
      },
    });
    watch.start();
    expect(older).toEqual([true]);
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(0);
    writeFileSync(file, "export const a = 3;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);
    watch.stop();
  });

  test("a kept change is not offered again until the files change again", async () => {
    const w = await watched(async () => "keep");
    writeFileSync(w.file, "export const a = (;\n");
    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);

    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);

    writeFileSync(w.file, "export const a = 3;\n");
    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(2);
    w.watch.stop();
  });

  test("a reload ends the watch; a change during the answer does nothing more", async () => {
    let release: (() => void) | undefined;
    const w = await watched(
      () =>
        new Promise((resolve) => {
          release = () => resolve("reload");
        }),
    );
    writeFileSync(w.file, "export const a = 2;\n");
    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);

    writeFileSync(w.file, "export const a = 3;\n");
    w.events.fire();
    // The fallback timer and the limit on the check that is still running.
    expect(w.clock.pending).toBe(2);
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);

    release?.();
    await settle();
    expect(w.events.open()).toBe(0);
    expect(w.clock.pending).toBe(0);
    w.events.fire();
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);
  });

  test("a stopped watch ignores events and leaves no timers", async () => {
    const w = await watched(async () => "keep");
    w.watch.stop();
    writeFileSync(w.file, "export const a = 2;\n");
    w.events.fire();
    expect(w.clock.pending).toBe(0);
    w.clock.advance(20_000);
    await settle();
    expect(w.changes).toHaveLength(0);
    expect(w.events.open()).toBe(0);
  });

  test("the timer finds a change no event reported", async () => {
    const w = await watched(async () => "keep");
    writeFileSync(w.file, "export const a = 2;\n");
    w.clock.advance(10_000);
    w.clock.advance(100);
    await settle();
    expect(w.changes).toHaveLength(1);
    w.watch.stop();
  });

  test("a check that does not finish is given up: it says why, shows older code, and a later change is offered again", async () => {
    const { root, file } = await project();
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const reasons: string[] = [];
    const older: boolean[] = [];
    let hang = true;
    let release: (() => void) | undefined;
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: root }],
      quietMs: 100,
      pollMs: 10_000,
      checkTimeoutMs: 1_000,
      retryMs: 5_000,
      clock,
      watch: events.watch,
      onOlder: (value) => older.push(value),
      onKept: (_change, reason) => reasons.push(reason),
      onChange: (change) => {
        changes.push(change);
        if (!hang) return Promise.resolve("keep");
        return new Promise((resolve) => {
          release = () => resolve("keep");
        });
      },
    });
    watch.start();
    writeFileSync(file, "export const a = 2;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);
    // The check is still running, so nothing is said about the old code yet.
    expect(reasons).toEqual([]);
    expect(older).toEqual([]);

    clock.advance(1_000);
    await settle();
    expect(reasons).toEqual(["the check did not finish within 1 s"]);
    expect(older).toEqual([true]);

    // The check that was given up finishes late: it changes nothing more.
    release?.();
    await settle();
    expect(reasons).toHaveLength(1);

    // A change that comes after the stuck check is still offered.
    hang = false;
    writeFileSync(file, "export const a = 3;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(2);
    watch.stop();
    expect(clock.pending).toBe(0);
  });

  test("a check that fails says why and is offered again when the files change", async () => {
    const { root, file } = await project();
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const reasons: string[] = [];
    const older: boolean[] = [];
    let fail = true;
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: root }],
      quietMs: 100,
      pollMs: 10_000,
      clock,
      watch: events.watch,
      onOlder: (value) => older.push(value),
      onKept: (_change, reason) => reasons.push(reason),
      onChange: async (change) => {
        changes.push(change);
        if (fail) throw new Error("boom");
        return "keep";
      },
    });
    watch.start();
    writeFileSync(file, "export const a = 2;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(reasons).toEqual(["the check failed: boom"]);
    expect(older).toEqual([true]);

    fail = false;
    writeFileSync(file, "export const a = 3;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(2);
    watch.stop();
  });

  test("a kept change is offered again on the slow timer with no file change", async () => {
    const { root, file } = await project();
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: root }],
      quietMs: 100,
      pollMs: 10_000,
      retryMs: 1_000,
      clock,
      watch: events.watch,
      onChange: async (change) => {
        changes.push(change);
        return "keep";
      },
    });
    watch.start();
    writeFileSync(file, "export const a = 2;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);

    // No event and no poll: only the slow timer offers the same files again.
    clock.advance(1_000);
    await settle();
    expect(changes).toHaveLength(1);
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(2);
    watch.stop();
  });

  test("a watch started on files already tried offers them again on the slow timer", async () => {
    const { root, file } = await project();
    const roots = [{ label: "pkg", path: root }];
    const baseline = fingerprintCode(roots);
    writeFileSync(file, "export const a = 2;\n");
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const watch = new CodeWatch({
      roots,
      baseline,
      declined: fingerprintCode(roots),
      quietMs: 100,
      pollMs: 10_000,
      retryMs: 1_000,
      clock,
      watch: events.watch,
      onChange: async (change) => {
        changes.push(change);
        return "keep";
      },
    });
    watch.start();
    clock.advance(10_000);
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(0);
    clock.advance(1_000);
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);
    watch.stop();
  });

  test("the timer finds files under a directory that git replaced, with no event", async () => {
    const { root, file } = await project();
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: root }],
      quietMs: 100,
      pollMs: 1_000,
      clock,
      watch: events.watch,
      onChange: async (change) => {
        changes.push(change);
        return "keep";
      },
    });
    watch.start();
    // A merge that replaces the directory: the old watch loses its root and
    // no event names the files that are there now.
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(file, "export const a = 2;\n");
    clock.advance(1_000);
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);
    watch.stop();
  });

  test("a settings file changing after a kept change is offered again", async () => {
    const { root, file } = await project();
    const settings = join(root, "settings.json");
    writeFileSync(settings, "{ broken");
    const clock = fakeClock();
    const events = fakeWatch();
    const changes: CodeChange[] = [];
    const watch = new CodeWatch({
      roots: [{ label: "pkg", path: join(root, "src") }],
      alsoWatch: [{ label: "settings", path: settings }],
      quietMs: 100,
      pollMs: 10_000,
      clock,
      watch: events.watch,
      onChange: async (change) => {
        changes.push(change);
        return "keep";
      },
    });
    watch.start();
    writeFileSync(file, "export const a = 2;\n");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(1);

    writeFileSync(settings, "{}");
    events.fire();
    clock.advance(100);
    await settle();
    expect(changes).toHaveLength(2);
    watch.stop();
  });
});

describe("waiting for code to change", () => {
  test("resolves when an event shows a different file, and closes its handles", async () => {
    const { root, file } = await project();
    const roots = [{ label: "pkg", path: root }];
    const clock = fakeClock();
    const events = fakeWatch();
    const since = fingerprintCode(roots);
    const waiting = waitForCodeChange({ roots, since, pollMs: 1_000, clock, watch: events.watch });
    events.fire();
    expect(clock.pending).toBe(1);
    writeFileSync(file, "export const a = 2;\n");
    events.fire();
    const found = await waiting;
    expect(diffFingerprints(since, found)?.files).toEqual([file]);
    expect(events.open()).toBe(0);
    expect(clock.pending).toBe(0);
  });
});
