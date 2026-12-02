import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StepContext } from "@operad-io/engine";
import { notCodeTestHooks, runCheckSteadily } from "../src/notcode.ts";
import { anchoredPattern, LEFTOVER_EXIT, rerunCommand, runCheckCommands, runCheckWithRerun } from "../src/rerun.ts";
import { cleanupTempRoots, tempRootSync } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

describe("rerun command", () => {
  test("the pattern is anchored and joins describe names with a space, as bun test -t does", () => {
    expect(anchoredPattern("a > b (c)")).toBe("^a b \\(c\\)$");
    expect(rerunCommand("bun test -t {pattern}", "it's")).toBe("bun test -t '^it'\\''s$'");
    expect(rerunCommand("run {name} {name}", "$x")).toBe("run '$x' '$x'");
  });
});

describe("a check that leaves entries in its temporary directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "rerun-leftover-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const logPath = join(dir, "check.log");
  const command = {
    run: "bun test",
    failed: {
      match: "^\\(fail\\) (.+?) \\[",
      rerun: "bun test -t {pattern}",
      max: 3,
    },
  };
  const failedLine = "(fail) a > flaky [1.00ms]";
  const fileLine =
    "run-tests: packages/dev/test/leak.test.ts left 1 entries in its temporary directory; a test removes what it makes. By name, without the random end:";
  const summary =
    "run-tests: the tests left 1 entries in the temporary directory; a test removes what it makes.";

  test("only a leftover fails with the run-tests line and is not rerun", async () => {
    const lines: string[] = [];
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        writeFileSync(logPath, `${fileLine}\n${summary}\n`);
        return {
          result: "fail",
          data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir },
      [command],
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test"]);
    expect(checked.outcome?.result).toBe("fail");
    expect(checked.rerun).toBe(false);
    expect(checked.passedOnRerun).toEqual([]);
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      message: fileLine,
    });
  });

  test("a failed test that passes alone still leaves the check failed for the leftover", async () => {
    const lines: string[] = [];
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        if (line === "bun test") {
          writeFileSync(logPath, `${failedLine}\n${fileLine}\n${summary}\n`);
          return {
            result: "fail",
            data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
          };
        }
        return { result: "pass", data: { lines: 1, tail: [] } };
      },
      { cwd: dir },
      [command],
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test", "bun test -t '^a flaky$'"]);
    expect(checked.outcome?.result).toBe("fail");
    expect(checked.rerun).toBe(true);
    expect(checked.passedOnRerun).toEqual(["a > flaky"]);
    expect(checked.note).toBeUndefined();
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      message: fileLine,
    });
  });

  test("only a failed test that passes alone is still rerun-passed", async () => {
    const lines: string[] = [];
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        if (line === "bun test") {
          writeFileSync(logPath, `${failedLine}\n`);
          return {
            result: "fail",
            data: { reason: "exit", exitCode: 1, line, log: logPath, logStart: 0 },
          };
        }
        return { result: "pass", data: { lines: 1, tail: [] } };
      },
      { cwd: dir },
      [command],
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test", "bun test -t '^a flaky$'"]);
    expect(checked.outcome?.result).toBe("pass");
    expect(checked.rerun).toBe(true);
    expect(checked.passedOnRerun).toEqual(["a > flaky"]);
    expect(checked.note).toBe("passed on rerun: a > flaky");
  });

  test("a whole-list rerun does not rerun a run that left a leftover", async () => {
    const lines: string[] = [];
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        writeFileSync(logPath, `${fileLine}\n${summary}\n`);
        return {
          result: "fail",
          data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir },
      ["bun test"],
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test"]);
    expect(checked.outcome?.result).toBe("fail");
    expect(checked.rerun).toBe(false);
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      exitCode: LEFTOVER_EXIT,
      message: fileLine,
    });
  });

  test("a whole-list run with no failed names keeps a leftover failure", async () => {
    const lines: string[] = [];
    const checked = await runCheckWithRerun(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        writeFileSync(logPath, `${fileLine}\n${summary}\n`);
        return {
          result: "fail",
          data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir, lines: ["bun test"] },
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test"]);
    expect(checked.rerun).toBe(false);
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      exitCode: LEFTOVER_EXIT,
      message: fileLine,
    });
  });

  test("more failed names than the max still keeps the leftover failure", async () => {
    const lines: string[] = [];
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        lines.push(line);
        writeFileSync(
          logPath,
          [
            "(fail) a > one [1.00ms]",
            "(fail) a > two [1.00ms]",
            "(fail) a > three [1.00ms]",
            "(fail) a > four [1.00ms]",
            fileLine,
            summary,
          ].join("\n"),
        );
        return {
          result: "fail",
          data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir },
      [command],
      {} as never,
      1,
    );
    expect(lines).toEqual(["bun test"]);
    expect(checked.rerun).toBe(false);
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      exitCode: LEFTOVER_EXIT,
      message: fileLine,
    });
  });

  test("a leftover exit status alone is enough", async () => {
    const checked = await runCheckWithRerun(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        writeFileSync(logPath, "");
        return {
          result: "fail",
          data: { reason: "exit", exitCode: LEFTOVER_EXIT, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir, lines: ["bun test"] },
      {} as never,
      1,
    );
    expect(checked.rerun).toBe(false);
    expect(checked.outcome?.data).toMatchObject({
      reason: "leftover",
      exitCode: LEFTOVER_EXIT,
      message: "the test run left entries in its temporary directory",
    });
  });

  test("an ordinary exit with a leftover-looking line is not a leftover", async () => {
    const checked = await runCheckCommands(
      async (_name, params) => {
        const line = (params as { lines: string[] }).lines[0] ?? "";
        writeFileSync(logPath, `${fileLine}\n${summary}\n`);
        return {
          result: "fail",
          data: { reason: "exit", exitCode: 1, line, log: logPath, logStart: 0 },
        };
      },
      { cwd: dir },
      [command],
      {} as never,
      1,
    );
    expect(checked.rerun).toBe(false);
    expect(checked.outcome?.data).toMatchObject({ reason: "exit", exitCode: 1 });
  });
});

describe("a failed test that fails again when run alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "rerun-alone-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const logPath = join(dir, "check.log");
  const command = { run: "bun test", failed: { match: "^\\(fail\\) (.+?) \\[", rerun: "bun test -t {pattern}", max: 3 } };
  const slow = "(fail) a > slow [30001.00ms]\n";

  function runStep(lines: string[]): NonNullable<StepContext["runStep"]> {
    return async (_name, params) => {
      const line = (params as { lines: string[] }).lines[0] ?? "";
      lines.push(line);
      writeFileSync(logPath, slow);
      return {
        result: "fail",
        data: { reason: "exit", exitCode: 1, line, log: logPath, logStart: 0 },
      };
    };
  }

  test("the result says it was the test's own rerun, and a quiet machine makes it the code", async () => {
    notCodeTestHooks.load = () => ({ load1: 2, cores: 10 });
    try {
      const lines: string[] = [];
      const steady = await runCheckSteadily({
        run: () => runCheckCommands(runStep(lines), { cwd: dir }, [command], {} as never, 1),
        limit: undefined,
      });
      expect(lines).toEqual(["bun test", "bun test -t '^a slow$'"]);
      expect(steady.checked.aloneRerun).toBe(true);
      expect(steady.runs).toBe(1);
      expect(steady.notCode).toBeUndefined();
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });

  test("a timeout in the full run that passes alone is a pass after one run, not a failure", async () => {
    notCodeTestHooks.load = () => ({ load1: 1, cores: 10 });
    try {
      const lines: string[] = [];
      const steady = await runCheckSteadily({
        run: () =>
          runCheckCommands(
            async (_name, params) => {
              const line = (params as { lines: string[] }).lines[0] ?? "";
              lines.push(line);
              if (line === "bun test") {
                writeFileSync(logPath, slow);
                return { result: "fail", data: { reason: "exit", exitCode: 1, line, log: logPath, logStart: 0 } };
              }
              return { result: "pass", data: { lines: 1, tail: [] } };
            },
            { cwd: dir },
            [command],
            {} as never,
            1,
          ),
        limit: undefined,
      });
      expect(lines).toEqual(["bun test", "bun test -t '^a slow$'"]);
      expect(steady.checked.outcome?.result).toBe("pass");
      expect(steady.checked.passedOnRerun).toEqual(["a > slow"]);
      expect(steady.runs).toBe(1);
      expect(steady.notCode).toBeUndefined();
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });
});

describe("the log offset a check run reports", () => {
  test("a whole-list rerun keeps where its first command began", async () => {
    const dir = tempRootSync("rerun-first-start-");
    const path = join(dir, "check.log");
    let calls = 0;
    const runStep: NonNullable<StepContext["runStep"]> = async (_name, params) => {
      const lines = (params as { readonly lines: readonly string[] }).lines;
      calls += 1;
      return calls === 1
        ? {
            result: "fail",
            data: { reason: "exit", exitCode: 1, line: lines[0] ?? "", log: path, logStart: 10 },
          }
        : {
            result: "pass",
            data: { lines: 1, tail: [], log: path, logStart: 20 },
          };
    };
    const checked = await runCheckCommands(runStep, { cwd: dir }, ["bun test"], {} as never, 1);
    expect(calls).toBe(2);
    expect(checked.logStart).toBe(10);
  });
});
