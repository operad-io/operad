import { describe, expect, test } from "bun:test";
import { runAgent } from "../src/index.ts";

/** A child that prints one line naming the variables it was given, and exits. */
function run(
  names: readonly string[],
  env?: Readonly<Record<string, string>>,
): { readonly outcome: ReturnType<typeof runAgent>; readonly lines: string[] } {
  const lines: string[] = [];
  const script = `process.stdout.write(JSON.stringify(${JSON.stringify(names)}.map((name) => [name, process.env[name] ?? null])) + "\\n")`;
  const outcome = runAgent({
    command: process.execPath,
    args: ["-e", script],
    cwd: process.cwd(),
    ...(env === undefined ? {} : { env }),
    wallMs: 60_000,
    stallMs: 60_000,
    signal: new AbortController().signal,
    onLine: (line) => {
      lines.push(line);
    },
  });
  return { outcome, lines };
}

describe("the environment a run's program gets", () => {
  test("the variables named for the run are set, and this process's own are kept", async () => {
    process.env.OPERAD_TEST_KEPT = "kept";
    try {
      const { outcome, lines } = run(["OPERAD_TEST_KEPT", "DISABLE_TELEMETRY"], { DISABLE_TELEMETRY: "1" });
      const result = await outcome;
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(lines[0] ?? "[]")).toEqual([
        ["OPERAD_TEST_KEPT", "kept"],
        ["DISABLE_TELEMETRY", "1"],
      ]);
    } finally {
      delete process.env.OPERAD_TEST_KEPT;
    }
  });

  test("a variable named for the run wins over this process's own", async () => {
    process.env.OPERAD_TEST_SAME = "outer";
    try {
      const { outcome, lines } = run(["OPERAD_TEST_SAME"], { OPERAD_TEST_SAME: "inner" });
      await outcome;
      expect(JSON.parse(lines[0] ?? "[]")).toEqual([["OPERAD_TEST_SAME", "inner"]]);
    } finally {
      delete process.env.OPERAD_TEST_SAME;
    }
  });

  test("without one, the program gets this process's environment alone", async () => {
    const { outcome, lines } = run(["DISABLE_TELEMETRY"]);
    await outcome;
    expect(JSON.parse(lines[0] ?? "[]")).toEqual([["DISABLE_TELEMETRY", process.env.DISABLE_TELEMETRY ?? null]]);
  });
});
