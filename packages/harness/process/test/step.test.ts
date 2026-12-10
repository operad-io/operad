import { describe, expect, test } from "bun:test";
import { modelErrorOf, parseStepFlags, resultFor, resultValue, type AgentWorkerResult } from "../src/index.ts";

// Moved from packages/harness/claude/test/heavy/plugin.test.ts.
describe("modelErrorOf", () => {
  test("a usage-limit text wins over a 429 in the same text", () => {
    expect(modelErrorOf("429 usage limit reached").kind).toBe("usage_limit");
    expect(modelErrorOf("provider is overloaded").kind).toBe("unavailable");
    expect(modelErrorOf("a 4290 tokens message").kind).toBe("protocol");
  });

  test("a retry-after or reset the text names is the wait", () => {
    expect(modelErrorOf("try again in 30 seconds").retry_after_secs).toBe(30);
    expect(modelErrorOf("retry-after: 2m").retry_after_secs).toBe(120);
    expect(modelErrorOf("the quota resets in 2d").retry_after_secs).toBe(172_800);
    expect(modelErrorOf("the quota resets in 1 week").retry_after_secs).toBe(604_800);
    expect(modelErrorOf("resets in 1 fortnight").retry_after_secs).toBeNull();
    expect(modelErrorOf("the model is busy").retry_after_secs).toBeNull();
  });
});

describe("parseStepFlags", () => {
  const spec = { levelFlag: "--effort", levels: ["low", "high"], modelHint: "<name>" } as const;

  test("reads a model and a level", () => {
    expect(parseStepFlags(["--model", "opus", "--effort", "high"], spec)).toEqual({ model: "opus", level: "high" });
    expect(parseStepFlags([], spec)).toEqual({});
  });

  test("names the entry it refuses", () => {
    expect(parseStepFlags(["--bogus"], spec)).toContain('unknown entry "--bogus"');
    expect(parseStepFlags(["--model", "--effort", "high"], spec)).toBe('args: "--model" has no value');
    expect(parseStepFlags(["--model", "a", "--model", "b"], spec)).toBe('args: "--model" is given twice');
    expect(parseStepFlags(["--effort", "max"], spec)).toContain("must be one of low, high");
  });

  test("a harness may refuse a model value", () => {
    const strict = { ...spec, modelProblem: (value: string) => (value.includes("/") ? undefined : "nope") };
    expect(parseStepFlags(["--model", "a"], strict)).toBe("nope");
  });

  test("a harness may take a value that starts with a dash", () => {
    expect(parseStepFlags(["--model", "--effort", "high"], spec)).toBe('args: "--model" has no value');
    const dashed = { ...spec, dashValues: true, modelProblem: () => "named" };
    expect(parseStepFlags(["--model", "--effort"], dashed)).toBe("named");
    expect(parseStepFlags(["--model"], dashed)).toBe('args: "--model" has no value');
  });
});

describe("resultFor", () => {
  test("a model error keeps the retry after the worker reported", () => {
    const outcome = {
      exitCode: 1,
      signal: null,
      cancelled: false,
      wall: false,
      stall: false,
      lineTooLong: false,
      missing: false,
      spawnError: undefined,
      stderrTail: [],
    };
    const worker: AgentWorkerResult = {
      type: "result",
      result: "failed",
      sessionId: "s",
      usage: {},
      cost: null,
      finalMessage: null,
      reason: "model_error",
      message: "the model is busy",
      modelError: { kind: "unavailable", status: 429, retry_after_secs: 42 },
    };
    const step = resultFor(
      { harness: "fake", model: null },
      outcome,
      worker,
      "/tmp/log",
      1,
      { wallTimeSecs: 1, stallSecs: 1 },
      "fake",
    );
    expect(step.data?.modelError).toEqual({
      kind: "unavailable",
      status: 429,
      retry_after_secs: 42,
      reported_at: expect.any(Number),
      message: "the model is busy",
    });
  });

  test("a model error without a wait keeps no report time, and a message's wait is carried", () => {
    const outcome = {
      exitCode: 1,
      signal: null,
      cancelled: false,
      wall: false,
      stall: false,
      lineTooLong: false,
      missing: false,
      spawnError: undefined,
      stderrTail: [],
    };
    const worker = (message: string, modelError?: AgentWorkerResult["modelError"]): AgentWorkerResult => ({
      type: "result",
      result: "failed",
      sessionId: "s",
      usage: {},
      cost: null,
      finalMessage: null,
      reason: "model_error",
      message,
      ...(modelError === undefined ? {} : { modelError }),
    });
    const plain = resultFor(
      { harness: "fake", model: null },
      outcome,
      worker("the model is busy", { kind: "unavailable", status: 429, retry_after_secs: null }),
      "/tmp/log",
      1,
      { wallTimeSecs: 1, stallSecs: 1 },
      "fake",
    );
    expect(plain.data?.modelError).toEqual({
      kind: "unavailable",
      status: 429,
      retry_after_secs: null,
      message: "the model is busy",
    });

    const reportedAt = 12_000;
    const text = resultFor(
      { harness: "fake", model: null },
      outcome,
      worker("429 too many requests; try again in 30 seconds", {
        kind: "unavailable",
        status: 429,
        retry_after_secs: null,
        reported_at: reportedAt,
      }),
      "/tmp/log",
      1,
      { wallTimeSecs: 1, stallSecs: 1 },
      "fake",
    );
    expect(text.data?.modelError).toEqual({
      kind: "unavailable",
      status: 429,
      retry_after_secs: 30,
      reported_at: reportedAt,
      message: "429 too many requests; try again in 30 seconds",
    });
  });

  test("a wall or stall limit that ended the run is carried as the limit in seconds", () => {
    const base = {
      exitCode: null,
      signal: "SIGTERM",
      cancelled: false,
      wall: false,
      stall: false,
      lineTooLong: false,
      missing: false,
      spawnError: undefined,
      stderrTail: [],
    };
    const wall = resultFor(
      { harness: "fake", model: null },
      { ...base, wall: true },
      undefined,
      "/tmp/log",
      1,
      { wallTimeSecs: 300, stallSecs: 60 },
      "fake",
    );
    expect(wall.data).toMatchObject({ reason: "wall", limitSecs: 300 });
    const stall = resultFor(
      { harness: "fake", model: null },
      { ...base, stall: true },
      undefined,
      "/tmp/log",
      1,
      { wallTimeSecs: 300, stallSecs: 60 },
      "fake",
    );
    expect(stall.data).toMatchObject({ reason: "stall", limitSecs: 60 });
  });

  test("a done result keeps the reason the worker gave for answering with nothing", () => {
    const outcome = {
      exitCode: 0,
      signal: null,
      cancelled: false,
      wall: false,
      stall: false,
      lineTooLong: false,
      missing: false,
      spawnError: undefined,
      stderrTail: [],
    };
    const worker: AgentWorkerResult = {
      type: "result",
      result: "done",
      sessionId: "s",
      usage: {},
      cost: null,
      finalMessage: "",
      message: "the agent reported success; it ran the local command /clear",
    };
    const step = resultFor(
      { harness: "fake", model: null },
      outcome,
      worker,
      "/tmp/log",
      1,
      { wallTimeSecs: 1, stallSecs: 1 },
      "fake",
    );
    expect(step.result).toBe("done");
    expect(step.data).toMatchObject({ message: "the agent reported success; it ran the local command /clear" });
  });
});

describe("resultValue", () => {
  test("reads a result value and nothing else", () => {
    expect(resultValue({ type: "result", result: "done" })?.result).toBe("done");
    expect(resultValue({ type: "result", result: "weird" })).toBeUndefined();
    expect(resultValue({ type: "message_end" })).toBeUndefined();
    expect(resultValue({ type: "result" })).toBeUndefined();
  });
});
