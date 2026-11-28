// A step type's `onNoResult`: what the run's process tells a step that gave no
// result.

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  defineFlow,
  definePlugin,
  openLog,
  readState,
  type NoResultContext,
  type NoResultFailure,
  type PluginStepResult,
  type StepContext,
} from "../../src/index.ts";
import { NO_RESULT_TIMEOUT_MS, type TimeoutClock } from "../../src/runner/runner.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const flow = defineFlow({
  name: "job:go",
  entry: "work",
  steps: [
    { id: "work", kind: "plugin", params: { use: "job/work", params: {} }, replay: "safe", next: { done: "done", failed: "failed" } },
    { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
    { id: "failed", kind: "end", params: { status: "failed" }, replay: "safe" },
  ],
});

const waiting = defineFlow({
  name: "job:wait",
  entry: "watch",
  steps: [
    { id: "watch", kind: "wait", params: { check: "job/work" }, replay: "safe", next: { ready: "done", interrupted: "failed" } },
    { id: "done", kind: "end", params: { status: "done" }, replay: "safe" },
    { id: "failed", kind: "end", params: { status: "failed" }, replay: "safe" },
  ],
});

interface Told {
  readonly failure: NoResultFailure;
  readonly runId: string;
  readonly object: string | undefined;
  /** Whether the log already held the step's result when the hook ran. */
  readonly recorded: boolean;
}

/** Runs the flow once with a step `run` and says what its hook was told. */
async function runStep(
  run: (ctx: StepContext) => Promise<PluginStepResult>,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutClock?: TimeoutClock;
    readonly hook?: (ctx: NoResultContext) => void | Promise<void>;
    readonly flow?: typeof flow | typeof waiting;
  } = {},
) {
  const used = options.flow ?? flow;
  const root = await tempRoot();
  const log = openLog({ path: join(root, "log.sqlite") });
  const told: Told[] = [];
  const logged: string[] = [];
  const plugin = definePlugin({
    name: "job",
    kind: "domain",
    version: "0.0.0",
    flows: [used],
    steps: [
      {
        name: "work",
        results: used === waiting ? ["ready", "interrupted"] : ["done", "failed"],
        run,
        async onNoResult(ctx: NoResultContext, failure: NoResultFailure) {
          const state = await readState(log, ctx.runId);
          told.push({ failure, runId: ctx.runId, object: ctx.object?.id, recorded: state.status === "ended" });
          await options.hook?.(ctx);
        },
      },
    ],
  });
  const registry = new PluginRegistry([plugin], {
    home: root,
    store: new MemoryPluginStore({ root: join(root, "store") }),
    onLog: (message) => logged.push(message),
  });
  try {
    const { runId } = await log.startRun(used.name, "job:J-1");
    await new Runner({
      log,
      flow: used,
      runId,
      registry,
      object: { type: "job", id: "J-1" },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeoutClock === undefined ? {} : { timeoutClock: options.timeoutClock }),
    }).run();
    const state = await readState(log, runId);
    return { told, logged, runId, ended: state.endedStatus };
  } finally {
    await log.close();
  }
}

describe("a step that gave no result", () => {
  test("is told why before the run records the failure, when it threw", async () => {
    const { told, runId, ended } = await runStep(async () => {
      throw new Error("it broke");
    });
    expect(told).toEqual([
      { failure: { reason: "error", message: "it broke" }, runId, object: "J-1", recorded: false },
    ]);
    expect(ended).toBe("failed");
  });

  test("is told when it overran its time", async () => {
    let fire: (() => void) | undefined;
    const clock: TimeoutClock = {
      now: () => 0,
      set: (run) => {
        fire = run;
        return 1;
      },
      clear: () => undefined,
    };
    const { told } = await runStep(
      () => {
        fire?.();
        return new Promise<PluginStepResult>(() => undefined);
      },
      { timeoutClock: clock },
    );
    expect(told.map((item) => item.failure.reason)).toEqual(["timeout"]);
  });

  test("is not told of a failed result it returned", async () => {
    const { told, ended } = await runStep(async () => ({ result: "failed", data: { reason: "error", message: "no" } }));
    expect(ended).toBe("failed");
    expect(told).toEqual([]);
  });

  test("is not told when it was cancelled", async () => {
    const controller = new AbortController();
    const { told } = await runStep(
      () => {
        controller.abort();
        return Promise.reject(new Error("cancelled under it"));
      },
      { signal: controller.signal },
    );
    expect(told).toEqual([]);
  });

  test("a hook that fails is reported, and the run still records the failure", async () => {
    const { logged, ended } = await runStep(
      async () => {
        throw new Error("it broke");
      },
      {
        hook: () => {
          throw new Error("the hook broke");
        },
      },
    );
    expect(logged).toEqual(['step "job/work": onNoResult: the hook broke']);
    expect(ended).toBe("failed");
  });

  test("is told when the check a wait asks threw", async () => {
    const { told, runId, ended } = await runStep(
      async () => {
        throw new Error("no answer");
      },
      { flow: waiting },
    );
    expect(told).toEqual([
      { failure: { reason: "error", message: "no answer" }, runId, object: "J-1", recorded: false },
    ]);
    expect(ended).toBe("failed");
  });

  test("a hook that never settles is left at its time limit, and the run records the failure", async () => {
    let fire: (() => void) | undefined;
    let limit: number | undefined;
    const clock: TimeoutClock = {
      now: () => 0,
      set: (run, ms) => {
        fire = run;
        limit = ms;
        return 1;
      },
      clear: () => undefined,
    };
    let signal: AbortSignal | undefined;
    const { logged, ended } = await runStep(
      async () => {
        throw new Error("it broke");
      },
      {
        timeoutClock: clock,
        hook: (ctx) => {
          signal = ctx.signal;
          // The last timer set is the hook's own.
          expect(limit).toBe(NO_RESULT_TIMEOUT_MS);
          queueMicrotask(() => fire?.());
          return new Promise<void>(() => undefined);
        },
      },
    );
    expect(signal?.aborted).toBe(true);
    expect(logged).toEqual([`step "job/work": onNoResult: it took longer than ${NO_RESULT_TIMEOUT_MS} ms`]);
    expect(ended).toBe("failed");
  });

  test("a hook that never settles is left when the run is cancelled", async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const { logged } = await runStep(
      async () => {
        throw new Error("it broke");
      },
      {
        signal: controller.signal,
        hook: (ctx) => {
          signal = ctx.signal;
          queueMicrotask(() => controller.abort());
          return new Promise<void>(() => undefined);
        },
      },
    );
    expect(signal?.aborted).toBe(true);
    expect(logged).toEqual(['step "job/work": onNoResult: the run was cancelled']);
  });

  test("a declaration whose hook is no function is refused", () => {
    const declared = {
      operadPlugin: 1,
      name: "job",
      kind: "domain",
      version: "0.0.0",
      steps: [{ name: "work", results: ["done"], run: () => ({ result: "done" }), onNoResult: "later" }],
    };
    expect(() => new PluginRegistry([declared])).toThrow("onNoResult: must be a function");
  });
});
