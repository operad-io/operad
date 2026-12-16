import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { killProcessGroup } from "@operad-io/engine/platform";
import { waitUntil } from "@operad-io/engine/testing";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repository of its own: the real scripts and one package `a` with a slow and a fast test. */
function repository(failing = false): { root: string; times: string } {
  const root = mkdtempSync(join(tmpdir(), "run-tests-"));
  roots.push(root);
  for (const file of ["run-tests.sh", "slowest-tests.ts"]) {
    mkdirSync(join(root, "scripts"), { recursive: true });
    copyFileSync(join(import.meta.dir, "..", file), join(root, "scripts", file));
  }
  mkdirSync(join(root, "scripts", "test"), { recursive: true });
  copyFileSync(join(import.meta.dir, "per-file-tmpdir.ts"), join(root, "scripts", "test", "per-file-tmpdir.ts"));
  write(root, "packages/a/package.json", JSON.stringify({ name: "@operad-io/a" }));
  write(
    root,
    "packages/a/test/a.test.ts",
    `import { expect, test } from "bun:test";
test("takes a while", async () => { await new Promise((r) => setTimeout(r, 120)); });
test("is quick", () => { expect(1).toBe(${failing ? 2 : 1}); });
`,
  );
  write(root, "scripts/own.test.ts", 'import { test } from "bun:test";\ntest("scripts own", () => {});\n');
  return { root, times: join(root, "times") };
}

const parallel = "3";

function run(
  root: string,
  times: string,
  args: string[],
  env: Record<string, string> = {},
): { code: number; out: string } {
  // The parallel counts are set here, not taken from the caller: a check runs with its own.
  const inherited = { ...process.env };
  delete inherited.OPERAD_TEST_PARALLEL;
  delete inherited.OPERAD_TEST_HEAVY_PARALLEL;
  delete inherited.OPERAD_TEST_OVERLAP;
  const result = Bun.spawnSync(["bash", "scripts/run-tests.sh", ...args], {
    cwd: root,
    env: {
      ...inherited,
      TMPDIR: root,
      OPERAD_TEST_PARALLEL: parallel,
      OPERAD_TEST_HEAVY_PARALLEL: "2",
      OPERAD_TEST_OVERLAP: "0",
      OPERAD_TEST_TIMES: times,
      ...env,
    },
    stdin: "ignore",
  });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

/** The run's own temporary directory, named `ort.XXXXXX` under its TMPDIR. */
function scratchDirs(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith("ort."));
}

/** Adds a heavy test under `test/heavy/` of package `a`. */
function heavyTest(root: string, failing = false): void {
  write(
    root,
    "packages/a/test/heavy/heavy.test.ts",
    `import { expect, test } from "bun:test";
test("heavy runs", () => {
  expect(1).toBe(${failing ? 2 : 1});
});
`,
  );
}

describe("run-tests.sh", () => {
  test("a run ends with the slowest tests and a full run appends one line to the times file", () => {
    const { root, times } = repository();
    const { code, out } = run(root, times, []);
    expect(code).toBe(0);
    const tail = out.slice(out.lastIndexOf("Slowest tests"));
    expect(tail).toMatch(/Slowest tests \(seconds, file, test\):\n\s+0\.\d+s {2}\S*a\.test\.ts {2}takes a while\n/);
    expect(tail.indexOf("takes a while")).toBeLessThan(tail.indexOf("is quick"));
    const lines = readFileSync(times, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(String.raw`^date=\d{4}-\d\d-\d\dT[\d:]+Z commit=\S+ tests=3 together=\d+ total=\d+ parallel=${parallel} result=pass$`),
    );
  });

  test("a silent step prints no heartbeat that would hide a stall", () => {
    const { root, times } = repository();
    write(
      root,
      "packages/a/test/slow.test.ts",
      `import { test } from "bun:test";
test("shows nothing until it ends", async () => { await new Promise((r) => setTimeout(r, 1500)); });
`,
    );
    const { code, out } = run(root, times, [], { OPERAD_TEST_HEARTBEAT_SECS: "1" });
    expect(code).toBe(0);
    expect(out).not.toContain("run-tests: still running");
  });

  test("heavy output growing alone prints a heartbeat while the heavy step is still open", async () => {
    const { root, times } = repository();
    const release = join(root, "release");
    write(
      root,
      "packages/a/test/heavy/heavy.test.ts",
      `import { existsSync } from "node:fs";
import { test } from "bun:test";
test("stays open until released", async () => {
  while (!existsSync(${JSON.stringify(release)})) await new Promise((r) => setTimeout(r, 20));
});
`,
    );
    const inherited = { ...process.env };
    const child = Bun.spawn(["bash", "scripts/run-tests.sh"], {
      cwd: root,
      env: {
        ...inherited,
        OPERAD_TEST_PARALLEL: parallel,
        OPERAD_TEST_HEAVY_PARALLEL: "1",
        OPERAD_TEST_OVERLAP: "1",
        OPERAD_TEST_TIMES: times,
        OPERAD_TEST_HEARTBEAT_SECS: "1",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    // The light step's report ends early; the heavy step is held open, so only
    // its output can make the heartbeat print. Release it when the line appears.
    const decoder = new TextDecoder();
    let seen = "";
    for await (const chunk of child.stdout) {
      seen += decoder.decode(chunk);
      if (seen.includes("run-tests: still running")) writeFileSync(release, "");
    }
    expect(await child.exited).toBe(0);
    expect(seen).toContain("run-tests: still running");
  }, 60_000);

  test("the heartbeat ends by itself when the script is killed without a chance to stop it", async () => {
    const { root, times } = repository();
    const release = join(root, "release");
    write(
      root,
      "packages/a/test/hang.test.ts",
      `import { existsSync } from "node:fs";
import { test } from "bun:test";
test("stays open until released", async () => {
  while (!existsSync(${JSON.stringify(release)})) await new Promise((r) => setTimeout(r, 20));
});
`,
    );
    const child = Bun.spawn(["bash", "scripts/run-tests.sh"], {
      cwd: root,
      env: {
        ...process.env,
        TMPDIR: root,
        OPERAD_TEST_PARALLEL: parallel,
        OPERAD_TEST_OVERLAP: "0",
        OPERAD_TEST_TIMES: times,
        OPERAD_TEST_HEARTBEAT_SECS: "1",
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const until = async (done: () => boolean): Promise<void> => {
      const end = Date.now() + 20_000;
      while (!done()) {
        if (Date.now() > end) throw new Error("timed out waiting");
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    // The heartbeat is the script's own child in a process group of its own.
    // A command substitution is a transient child in the script's own group and
    // runs the same command line, so it must not stand in for the heartbeat.
    const heartbeats = (): number[] => {
      const kids = Bun.spawnSync(["pgrep", "-P", String(child.pid)]).stdout.toString().split("\n").filter(Boolean);
      return kids
        .filter((pid) => {
          const command = Bun.spawnSync(["ps", "-o", "command=", "-p", pid]).stdout.toString();
          if (!command.includes("run-tests.sh")) return false;
          return Bun.spawnSync(["ps", "-o", "pgid=", "-p", pid]).stdout.toString().trim() === pid;
        })
        .map(Number);
    };
    try {
      await until(() => heartbeats().length > 0);
      const [heartbeat] = heartbeats();
      expect(heartbeat).toBeDefined();
      process.kill(child.pid, "SIGKILL");
      await child.exited;
      await until(() => Bun.spawnSync(["kill", "-0", String(heartbeat)], { stderr: "ignore" }).exitCode !== 0);
    } finally {
      writeFileSync(release, "");
    }
  }, 60_000);

  test("a run of named packages lists the slowest tests and keeps no line", () => {
    const { root, times } = repository();
    const { code, out } = run(root, times, ["a"]);
    expect(code).toBe(0);
    expect(out).toContain("Slowest tests");
    expect(Bun.file(times).size).toBe(0);
  });

  test("a full run runs heavy tests in a step of their own, with their own parallelism", () => {
    const { root, times } = repository();
    heavyTest(root);
    const { code, out } = run(root, times, []);
    expect(code).toBe(0);
    expect(out).toContain("heavy runs");
    expect(readFileSync(times, "utf8").trim()).toMatch(
      new RegExp(
        String.raw`^date=\d{4}-\d\d-\d\dT[\d:]+Z commit=\S+ tests=4 together=\d+ heavy=\d+ total=\d+ parallel=${parallel} heavyParallel=2 result=pass$`,
      ),
    );
  });

  test("the heavy step's parallelism is its own setting", () => {
    const { root, times } = repository();
    heavyTest(root);
    const { code } = run(root, times, [], { OPERAD_TEST_HEAVY_PARALLEL: "3" });
    expect(code).toBe(0);
    expect(readFileSync(times, "utf8")).toContain(`parallel=${parallel} heavyParallel=3 result=pass`);
  });

  test("a named package runs its own heavy tests and leaves another package's alone", () => {
    const { root } = repository();
    heavyTest(root);
    write(root, "packages/b/package.json", JSON.stringify({ name: "@operad-io/b" }));
    write(
      root,
      "packages/b/test/heavy/b.test.ts",
      'import { expect, test } from "bun:test";\ntest("b is heavy and fails", () => { expect(1).toBe(2); });\n',
    );
    const { code, out } = run(root, join(root, "times"), ["a"]);
    expect(code).toBe(0);
    expect(out).toContain("heavy runs");
    expect(out).not.toContain("b is heavy and fails");
  });

  test("a full run includes core and a named core runs its tests", () => {
    const { root, times } = repository();
    write(root, "core/package.json", JSON.stringify({ name: "@operad-io/core" }));
    write(
      root,
      "core/test/core.test.ts",
      'import { test } from "bun:test";\ntest("core probe", () => {});\n',
    );
    const full = run(root, times, []);
    expect(full.code, full.out).toBe(0);
    expect(full.out).toContain("core probe");
    const named = run(root, times, ["core"]);
    expect(named.code, named.out).toBe(0);
    expect(named.out).toContain("core probe");
  });

  test("a failing heavy test fails the run and records the failure", () => {
    const { root, times } = repository();
    heavyTest(root, true);
    const { code, out } = run(root, times, []);
    expect(code).not.toBe(0);
    expect(out).toContain("heavy runs");
    expect(readFileSync(times, "utf8")).toContain("heavy=");
    expect(readFileSync(times, "utf8")).toContain("result=fail");
  });

  test("with overlap the heavy step runs beside the light step and is still counted, shown and recorded", () => {
    const { root, times } = repository();
    heavyTest(root);
    const { code, out } = run(root, times, [], { OPERAD_TEST_OVERLAP: "1" });
    expect(code).toBe(0);
    expect(out).toContain("heavy runs");
    expect(readFileSync(times, "utf8").trim()).toMatch(
      new RegExp(
        String.raw`tests=4 together=\d+ heavy=\d+ total=\d+ parallel=${parallel} heavyParallel=2 result=pass$`,
      ),
    );
  });

  test("with overlap a failing heavy test still fails the run", () => {
    const { root, times } = repository();
    heavyTest(root, true);
    const { code, out } = run(root, times, [], { OPERAD_TEST_OVERLAP: "1" });
    expect(code).not.toBe(0);
    expect(out).toContain("heavy runs");
    expect(readFileSync(times, "utf8")).toContain("result=fail");
  });

  test("a test that leaves an entry in the temporary directory fails the run and names it", () => {
    const { root, times } = repository();
    write(
      root,
      "packages/a/test/leak.test.ts",
      `import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
test("leaves a directory", () => { mkdirSync(join(tmpdir(), "operad-leftover-abc123")); });
`,
    );
    const { code, out } = run(root, times, ["a"]);
    expect(code).toBe(70);
    expect(out).toContain("the tests left");
    expect(out).toContain("entries in the temporary directory");
    expect(out).toContain("packages/a/test/leak.test.ts left");
    expect(out).toContain("operad-leftover");
  });

  test("a serial step gives each test file its own temporary directory", () => {
    const { root, times } = repository();
    write(root, "packages/tui/package.json", JSON.stringify({ name: "@operad-io/tui" }));
    for (const name of ["a", "b"]) {
      write(
        root,
        `packages/tui/test/${name}.test.ts`,
        `import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
test("leaves ${name}", () => { mkdirSync(join(tmpdir(), "operad-leftover-${name}-abc123")); });
`,
      );
    }
    const { code, out } = run(root, times, ["tui"]);
    expect(code).not.toBe(0);
    expect(out).toContain("packages/tui/test/a.test.ts left");
    expect(out).toContain("packages/tui/test/b.test.ts left");
    expect(out).toContain("operad-leftover-a");
    expect(out).toContain("operad-leftover-b");
  });

  test("a failing run removes its temporary directory", () => {
    const { root, times } = repository(true);
    const { code } = run(root, times, []);
    expect(code).not.toBe(0);
    expect(scratchDirs(root)).toEqual([]);
  });

  test("a stopped run removes its temporary directory", async () => {
    const { root, times } = repository();
    const started = join(root, "started");
    write(
      root,
      "packages/a/test/hang.test.ts",
      `import { writeFileSync } from "node:fs";
import { test } from "bun:test";
test("stays open", async () => {
  // A loaded host starts bash and bun late; the runner must still wait.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  writeFileSync(${JSON.stringify(started)}, String(process.pid));
  await new Promise(() => {});
});
`,
    );
    // Its own process group, so the signal reaches the test process too; the
    // script's trap runs once the foreground step has ended.
    const child = Bun.spawn(
      ["bash", "scripts/run-tests.sh"],
      Object.assign(
        {
          cwd: root,
          env: {
            ...process.env,
            TMPDIR: root,
            OPERAD_TEST_PARALLEL: parallel,
            OPERAD_TEST_OVERLAP: "0",
            OPERAD_TEST_TIMES: times,
            OPERAD_TEST_HEARTBEAT_SECS: "0",
          },
          stdin: "ignore" as const,
          stdout: "ignore" as const,
          stderr: "ignore" as const,
        },
        { detached: true },
      ),
    );
    try {
      // A loaded host takes long to start bash and bun: the limit is the test's.
      await waitUntil(() => existsSync(started), 50_000);
      expect(scratchDirs(root)).toHaveLength(1);
      killProcessGroup(child.pid, "SIGTERM");
      expect(await child.exited).toBe(143);
      expect(scratchDirs(root)).toEqual([]);
    } finally {
      killProcessGroup(child.pid, "SIGKILL");
    }
  }, 60_000);

  test("a failing test fails the run, which still lists the slowest and records the failure", () => {
    const { root, times } = repository(true);
    const { code, out } = run(root, times, []);
    expect(code).not.toBe(0);
    expect(out).toContain("Slowest tests");
    expect(readFileSync(times, "utf8")).toContain("result=fail");
  });
});
