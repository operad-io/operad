import { listAll, type TaskAttempt } from "../../src/model.ts";
import type { ReviewSettingsUsed } from "../../src/rework.ts";
import { chmodSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createChatPlugin } from "@operad-io/chat";
import {
  appendFileSync,
  existsSync,
  linkSync,
  lstatSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decide,
  definePlugin,
  evolve,
  SqlitePluginStore,
  initialState,
  PluginRegistry,
  type JsonValue,
  type KernelState,
  type PluginStepResult,
} from "@operad-io/engine";
import { createShellPlugin } from "@operad-io/shell";
import { withDefaultAccess, type AccessProfile } from "@operad-io/access-match";
import {
  manualClock,
  waitForFile,
  type ManualClock,
} from "@operad-io/engine/testing";
import { notCodeTestHooks } from "../../src/notcode.ts";
import type { CheckCommand } from "../../src/settings.ts";
import { listRerunCounts } from "../../src/reruns.ts";
import { anchoredPattern, rerunCommand } from "../../src/rerun.ts";
import { DEFAULT_DEV_SETTINGS } from "../../src/settings.ts";
import {
  addPlan,
  addRepository,
  addTask,
  createDevPlugin,
  DEV_MAX_VISITS,
  MAX_REVIEW_WAITS,
  gateWorktreePath,
  readDevSettings,
  reviewTestHooks,
  REVIEW_WAIT_CHUNK_MS,
  STEP_TIMEOUT_SECS,
  splitBrief,
  taskData,
  validateDevSettings,
  workBranch,
  type DevSettings,
  type FixLevel,
  type ReviewRunOutcome,
  type TaskData,
  withCheckPlace,
} from "../../src/index.ts";
import {
  advanceMain,
  commitIn,
  gitOrThrow,
  makeRemote,
  type RemoteSetup,
} from "../git-support.ts";
import { stageTrail } from "../stage-trail.ts";
import { leftOutLine } from "../../src/gate.ts";
import { REVIEW_FACT } from "../../src/content-facts.ts";
import { expectContentFacts } from "../content-facts-check.ts";
import {
  cleanupTempRoots,
  guardLockHandles,
  osTempRoot,
  setTaskPhase,
  storeAt,
  tempRoot,
} from "../support.ts";
import { tempRootSync } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

/** FIFOs a fake reviewer made; removed after each test, whether it passed, failed or threw. */
const fifos: string[] = [];
afterEach(() => {
  for (const path of fifos) rmSync(path, { force: true });
});
guardLockHandles();

const REVIEW_CRASH_CHILD = fileURLToPath(
  new URL("../fixtures/review-crash-child.ts", import.meta.url),
);

interface ReviewCall {
  readonly prompt: string;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly resultPath: string;
  readonly stallSecs: number | undefined;
  readonly wallTimeSecs: number | undefined;
  readonly access: JsonValue;
  readonly forms: boolean | undefined;
}

/**
 * The shell plugin with one shortcut: a check whose lines are all `true` passes
 * at once, as the real step does, without starting a shell. Starting one costs
 * 0.3 s and, in about half the runs, a further 1 s wait for the output pipe to
 * close, for a command no test here looks at. Any other line runs for real.
 */
function shellWithTrueShortcut(options: Parameters<typeof createShellPlugin>[0]) {
  const real = createShellPlugin(options);
  return {
    ...real,
    steps: real.steps.map((step) =>
      step.name !== "check"
        ? step
        : {
            ...step,
            async run(ctx: Parameters<typeof step.run>[0], params: Parameters<typeof step.run>[1]) {
              const lines = (params as { readonly lines?: unknown } | null)?.lines;
              if (
                Array.isArray(lines) &&
                lines.length > 0 &&
                lines.every((line) => line === "true") &&
                !ctx.signal.aborted
              ) {
                const start = existsSync(ctx.logger.path) ? statSync(ctx.logger.path).size : 0;
                const log = await ctx.logger.write("");
                return { result: "pass", data: { lines: lines.length, log, logStart: start, tail: [] } };
              }
              return step.run(ctx, params);
            },
          },
    ),
  };
}

interface FakeReviewer {
  readonly plugin: ReturnType<typeof definePlugin>;
  readonly calls: ReviewCall[];
}

interface FakeReviewerOptions {
  /** Write an invalid report on the first call of every review round. */
  readonly retryInvalid?: boolean;
  /** Append one line per model call, so a test can count calls across processes. */
  readonly callLog?: string;
  /** When the model reported its wait, for the modes that carry one. */
  readonly modelErrorReportedAt?: number;
}

function fakeReviewer(options: FakeReviewerOptions = {}): FakeReviewer {
  const calls: ReviewCall[] = [];
  const seenResults = new Set<string>();
  let count = 0;
  const plugin = definePlugin({
    name: "fake-reviewer",
    kind: "harness",
    version: "0.0.0",
    steps: [
      {
        name: "agent",
        results: ["done", "failed", "interrupted"],
        async run(ctx, params): Promise<PluginStepResult> {
          const outcome = await runMode(ctx, params);
          const given = params as { readonly cwd: string; readonly resultPath: string; readonly args?: readonly string[] };
          const mode = given.args?.[0] ?? "none";
          // A reviewer names the commit it read; two modes leave it out or get it wrong.
          if (mode !== "no-sha" && mode !== "stale-sha" && existsSync(given.resultPath) && statSync(given.resultPath).isFile()) {
            try {
              const written: unknown = JSON.parse(readFileSync(given.resultPath, "utf8"));
              if (typeof written === "object" && written !== null && !("sha" in written)) {
                const head = Bun.spawnSync({ cmd: ["git", "rev-parse", "HEAD"], cwd: given.cwd }).stdout.toString().trim();
                writeFileSync(given.resultPath, JSON.stringify({ ...written, sha: head }));
              }
            } catch {
              // An invalid report stays as the test wrote it.
            }
          }
          return outcome;
        },
      },
    ],
  });
  async function runMode(
    ctx: { readonly access: JsonValue; readonly forms?: boolean | undefined },
    params: unknown,
  ): Promise<PluginStepResult> {
          count += 1;
          const input = params as {
            readonly prompt: string;
            readonly cwd: string;
            readonly args?: readonly string[];
            readonly resultPath: string;
            readonly stallSecs?: number;
            readonly wallTimeSecs?: number;
          };
          calls.push({
            prompt: input.prompt,
            cwd: input.cwd,
            args: input.args ?? [],
            stallSecs: input.stallSecs,
            wallTimeSecs: input.wallTimeSecs,
            resultPath: input.resultPath,
            access: ctx.access,
            forms: ctx.forms,
          });
          if (options.callLog !== undefined) {
            appendFileSync(options.callLog, "call\n");
          }
          // Every call has its own report path; a round is the path without
          // its try number.
          const roundKey = input.resultPath.replace(/-try-\d+\.json$/, "");
          if (
            options.retryInvalid === true &&
            !seenResults.has(roundKey)
          ) {
            seenResults.add(roundKey);
            writeFileSync(input.resultPath, "this is not JSON\n");
            return { result: "done", data: {} };
          }
          const mode = input.args?.[0] ?? "none";
          if (mode === "run-test") {
            // Runs a command in the review checkout, as a reviewer would, and
            // records its exit code and output where the test can read them.
            const [, outFile, ...cmd] = input.args ?? [];
            const ran = Bun.spawnSync({ cmd, cwd: input.cwd, stdout: "pipe", stderr: "pipe" });
            writeFileSync(
              String(outFile),
              `${ran.exitCode}\n${ran.stdout.toString()}${ran.stderr.toString()}`,
            );
          }
          if (mode === "unavailable") {
            return {
              result: "failed",
              data: {
                reason: "exit",
                modelError: {
                  kind: "unavailable",
                  status: 503,
                  retry_after_secs: null,
                },
                message: "the harness exited 1",
              },
            };
          }
          if (mode === "usage-limit") {
            return {
              result: "failed",
              data: {
                reason: "exit",
                modelError: {
                  kind: "usage_limit",
                  status: null,
                  retry_after_secs: 3600,
                  ...(options.modelErrorReportedAt === undefined
                    ? {}
                    : { reported_at: options.modelErrorReportedAt }),
                },
                message: "the usage limit is reached",
              },
            };
          }
          if (mode === "unavailable-retry") {
            return {
              result: "failed",
              data: {
                reason: "exit",
                modelError: {
                  kind: "unavailable",
                  status: 429,
                  retry_after_secs: 60,
                  ...(options.modelErrorReportedAt === undefined
                    ? {}
                    : { reported_at: options.modelErrorReportedAt }),
                },
                message: "the model is busy",
              },
            };
          }
          if (mode === "429" || (mode === "429-once" && count === 1)) {
            return {
              result: "failed",
              data: {
                reason: "exit",
                message: "the harness exited 1",
                stderr: ["request failed", "error: HTTP 429 Too Many Requests"],
              },
            };
          }
          if (mode === "not-429") {
            // A 429 that is not a rate limit: a count in a line, a duration.
            return {
              result: "failed",
              data: {
                reason: "exit",
                message: "the harness exited 1",
                stderr: ["processed line 429"],
                durationMs: 429,
                finalMessage: "fixed 429 things",
                log: "/tmp/run-429.jsonl",
                exitCode: 1,
              },
            };
          }
          if (mode === "report-then-exit" || mode === "report-then-wall") {
            writeFileSync(
              input.resultPath,
              JSON.stringify({ findings: [], verified: ["the diff"] }),
            );
            return {
              result: "failed",
              data:
                mode === "report-then-wall"
                  ? { reason: "wall", message: "the harness ran longer than 600s" }
                  : { reason: "exit", message: "the harness exited 1" },
            };
          }
          if (mode === "timeout" || (mode === "timeout-once" && count === 1)) {
            return {
              result: "failed",
              data: {
                reason: "wall",
                message: "the harness ran longer than 600s",
              },
            };
          }
          if (mode.startsWith("table:")) {
            const [, harness, file] = mode.split(":");
            if (file === "valid") {
              writeFileSync(
                input.resultPath,
                JSON.stringify({ findings: [], verified: ["t"] }),
              );
            } else if (file === "invalid") {
              writeFileSync(input.resultPath, "this is not JSON\n");
            }
            if (harness === "done") {
              return { result: "done", data: { finalMessage: "last words" } };
            }
            if (harness === "failed") {
              return {
                result: "failed",
                data: {
                  reason: "exit",
                  message: "the harness exited 1",
                  finalMessage: "last words",
                },
              };
            }
            if (harness === "timeout") {
              return {
                result: "failed",
                data: { reason: "wall", message: "the harness ran longer than 600s" },
              };
            }
            return {
              result: "failed",
              data: {
                reason: "exit",
                modelError: { kind: "unavailable", status: 503, retry_after_secs: null },
                message: "unavailable",
              },
            };
          }
          if (mode === "exit-no-write") {
            return {
              result: "failed",
              data: { reason: "exit", message: "the harness exited 1", finalMessage: "no file tool" },
            };
          }
          if (mode === "swap-review") {
            const folder = dirname(input.resultPath);
            const outside = tempRootSync("operad-swap-");
            writeFileSync(
              join(outside, basename(input.resultPath)),
              JSON.stringify({ findings: [], verified: ["outside"] }),
            );
            rmSync(folder, { recursive: true, force: true });
            symlinkSync(outside, folder);
            return { result: "done", data: {} };
          }
          if (mode === "no-write") {
            return {
              result: "done",
              data: { finalMessage: "I cannot create files there" },
            };
          }
          if (mode === "invalid-then-nothing") {
            if (count === 1) {
              writeFileSync(input.resultPath, "this is not JSON\n");
            }
            return { result: "done", data: {} };
          }
          if (mode === "fifo") {
            fifos.push(input.resultPath);
            const made = Bun.spawnSync({
              cmd: ["mkfifo", input.resultPath],
              stdout: "ignore",
              stderr: "ignore",
            });
            if (made.exitCode !== 0) {
              throw new Error(`mkfifo failed for ${input.resultPath}`);
            }
            return { result: "done", data: {} };
          }
          if (mode === "malformed") {
            writeFileSync(
              input.resultPath,
              JSON.stringify({
                findings: [
                  {
                    file: "code.txt",
                    severity: "major",
                    summary: "no line",
                    trigger: "always",
                  },
                ],
                verified: [],
              }),
            );
            return { result: "done", data: {} };
          }
          if (mode === "invalid" || (mode === "invalid-then-valid" && count === 1)) {
            writeFileSync(input.resultPath, "this is not JSON\n");
            return { result: "done", data: {} };
          }
          if (mode === "stale-sha") {
            // A report for a commit that is not the checked one.
            writeFileSync(
              input.resultPath,
              JSON.stringify({ findings: [], verified: ["the diff"], sha: "0".repeat(40) }),
            );
            return { result: "done", data: {} };
          }
          if (mode.startsWith("file:")) {
            // The findings come from a file, so a test can change them per round.
            writeFileSync(
              input.resultPath,
              JSON.stringify({
                findings: JSON.parse(readFileSync(mode.slice(5), "utf8")),
                verified: ["the diff"],
              }),
            );
            return { result: "done", data: {} };
          }
          const finding =
            mode === "minor"
              ? {
                  file: "code.txt",
                  line: 1,
                  severity: "minor",
                  summary: "a minor thing",
                  trigger: "when read",
                }
              : mode === "major"
                ? {
                    file: "code.txt",
                    line: 2,
                    severity: "major",
                    summary: "a real problem",
                    trigger: "when called",
                  }
                : mode === "pre-existing"
                  ? {
                      file: "other.txt",
                      line: 3,
                      severity: "major",
                      summary: "an old problem",
                      trigger: "when loaded",
                    }
                  : undefined;
          writeFileSync(
            input.resultPath,
            JSON.stringify({
              findings: finding === undefined ? [] : [finding],
              verified: ["the diff"],
            }),
          );
          return { result: "done", data: {} };
  }
  return { plugin, calls };
}

interface FixtureOptions {
  readonly commands?: readonly CheckCommand[];
  readonly prepare?: readonly string[];
  readonly commandTimeoutSecs?: number;
  readonly stallSecs?: number;
  readonly rerun?: number;
  readonly reviewerArgs?: readonly string[];
  readonly firstArgs?: readonly string[];
  /** The reviewer's `first` block. */
  readonly first?: Readonly<Record<string, unknown>>;
  readonly reviewerStallSecs?: number;
  readonly reviewerTimeoutSecs?: number;
  readonly fixLevel?: FixLevel;
  readonly maxAutoRework?: number;
  readonly maxFileDiffBytes?: number;
  readonly maxDiffBytes?: number;
  /** Make the fake reviewer write an invalid report on every round's first call. */
  readonly retryInvalid?: boolean;
  /** The optional second reviewer the fallback setting names. */
  readonly fallback?: FallbackOption | readonly FallbackOption[];
  /** How long an unavailable review waits before it runs again. */
  readonly retrySecs?: number;
  /** A file the fake reviewer appends one line to per call. */
  readonly callLog?: string;
  /** When the model reported its wait in the fake reviewer's model errors. */
  readonly modelErrorReportedAt?: number;
  /** Add one small committed file after the worktree is created. */
  readonly commit?: boolean;
  readonly clock?: ManualClock;
  /** Files already on main when the task's worktree is made. */
  readonly baseFiles?: Readonly<Record<string, string>>;
  /** The operad home to use instead of a new one. */
  readonly home?: string;
  /** The dev plugin's settings section, as `config.json` holds it. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

interface FallbackOption {
  readonly use: string;
  readonly args: readonly string[];
}

interface Fixture {
  readonly root: string;
  readonly remote: RemoteSetup;
  readonly store: ReturnType<typeof storeAt>;
  readonly registry: PluginRegistry;
  readonly reviewer: FakeReviewer;
  readonly taskKey: string;
  readonly taskId: string;
  readonly worktree: string;
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const root = options.home ?? (await osTempRoot());
  const remote = await makeRemote(root);
  for (const [file, text] of Object.entries(options.baseFiles ?? {})) {
    await advanceMain(remote, file, text, `add ${file}`);
  }
  const store = storeAt(root);
  const repository = await addRepository(store, {
    path: remote.repository,
    name: "repository",
  });
  mkdirSync(join(remote.repository, ".operad"), { recursive: true });
  writeFileSync(
    join(remote.repository, ".operad", "dev.json"),
    JSON.stringify(
      {
        name: "repository",
        ...(options.prepare === undefined ? {} : { prepare: options.prepare }),
        gate: {
          commands: options.commands ?? ["true"],
          commandTimeoutSecs: options.commandTimeoutSecs ?? 60,
          ...(options.stallSecs === undefined ? {} : { stallSecs: options.stallSecs }),
        },
        ...(options.rerun === undefined ? {} : { check: { rerun: options.rerun } }),
        reviewer: {
          use: "fake-reviewer/agent",
          args: options.reviewerArgs ?? ["none"],
          ...(options.firstArgs === undefined
            ? {}
            : { firstArgs: options.firstArgs }),
          ...(options.first === undefined ? {} : { first: options.first }),
          ...(options.fallback === undefined
            ? {}
            : { fallback: options.fallback }),
          ...(options.reviewerTimeoutSecs === undefined
            ? {}
            : { timeoutSecs: options.reviewerTimeoutSecs }),
          ...(options.reviewerStallSecs === undefined
            ? {}
            : { stallSecs: options.reviewerStallSecs }),
          fixLevel: options.fixLevel ?? "major",
          retrySecs: options.retrySecs ?? 120,
          maxFileDiffBytes: options.maxFileDiffBytes ?? 200_000,
          maxDiffBytes: options.maxDiffBytes ?? 1_000_000,
        },
        maxAutoRework: options.maxAutoRework ?? 2,
      },
      null,
      2,
    ),
  );
  const plan = await addPlan(store, {
    repository,
    slug: "plan",
    title: "Plan",
    request: "do the work",
  });
  const task = await addTask(store, {
    plan: plan.id,
    slug: "task",
    title: "Task",
    brief: "Make the code do the thing.",
  });
  const reviewer = fakeReviewer({
    retryInvalid: options.retryInvalid === true,
    ...(options.callLog === undefined ? {} : { callLog: options.callLog }),
    ...(options.modelErrorReportedAt === undefined
      ? {}
      : { modelErrorReportedAt: options.modelErrorReportedAt }),
  });
  const registry = new PluginRegistry(
    [
      createChatPlugin(), createDevPlugin(),
      shellWithTrueShortcut(
        options.clock === undefined ? {} : { clock: options.clock },
      ),
      reviewer.plugin,
    ],
    {
      home: root,
      cwd: remote.repository,
      store,
      ...(options.settings === undefined ? {} : { settings: { dev: options.settings } }),
    },
  );
  const taskId = task.id.slice(task.id.indexOf("/") + 1);
  const prepared = await registry.runStep("dev/worktree", {}, {
    runId: "worktree-run",
    object: { type: "task", id: task.id, data: {} },
  });
  if (prepared.result !== "ready") {
    throw new Error(`worktree setup failed: ${JSON.stringify(prepared)}`);
  }
  const worktree = join(remote.repository, ".operad-worktrees", taskId);
  const state: Fixture = {
    root,
    remote,
    store,
    registry,
    reviewer,
    taskKey: task.id,
    taskId,
    worktree,
  };
  if (options.commit !== false) {
    await commitIn(worktree, "code.txt", "line\n", "add code");
  }
  return state;
}

function verify(state: Fixture, runId = "verify-run", params?: JsonValue) {
  return state.registry.runStep("dev/verify", {}, {
    runId,
    object: { type: "task", id: state.taskKey, data: {} },
    ...(params === undefined ? {} : { params }),
  });
}

async function nextAttempt(state: Fixture): Promise<void> {
  const object = await state.store.get("task", state.taskKey);
  if (object === undefined) throw new Error("task disappeared");
  const task = taskData(object.data);
  await state.store.put(
    "task",
    state.taskKey,
    {
      ...task,
      attempts: 2,
      attempt: { number: 2, run: "rework-run", worktree: task.attempt?.worktree },
    },
    "test:attempt",
  );
}

function review(state: Fixture, runId = "review-run", params?: JsonValue) {
  return state.registry.runStep("dev/review", {}, {
    runId,
    object: { type: "task", id: state.taskKey, data: {} },
    ...(params === undefined ? {} : { params }),
  });
}

/**
 * Installs test hooks and returns the call that removes them. The hooks are one
 * shared object, so a test that outlived its timeout and ends later must remove
 * only what it installed, never the hooks of the test that runs now.
 */
function useHooks(hooks: Partial<typeof reviewTestHooks>): () => void {
  const installed = Object.entries(hooks) as [
    keyof typeof reviewTestHooks,
    unknown,
  ][];
  const shared: Record<string, unknown> = reviewTestHooks;
  for (const [name, hook] of installed) shared[name] = hook;
  return () => {
    for (const [name, hook] of installed) {
      if (shared[name] === hook) delete shared[name];
    }
  };
}

function reviewDue(state: Fixture, runId = "review-due") {
  return state.registry.runStep("dev/review_due", {}, {
    runId,
    object: { type: "task", id: state.taskKey, data: {} },
  });
}

function rework(state: Fixture, runId = "rework-run") {
  return state.registry.runStep("dev/rework", {}, {
    runId,
    object: { type: "task", id: state.taskKey, data: {} },
  });
}

async function taskOf(state: Fixture): Promise<TaskData> {
  const object = await state.store.get("task", state.taskKey);
  if (object === undefined) throw new Error("task disappeared");
  return taskData(object.data);
}

async function head(state: Fixture): Promise<string> {
  return gitOrThrow(state.worktree, ["rev-parse", "HEAD"]);
}

/**
 * Marks the task's current attempt as one whose work left a change in the main
 * checkout, the way `dev/work` records it (T-0646): the line in the worker's
 * answer and in the task's Changes.
 */
async function changedMainCheckout(
  state: Fixture,
  files: readonly string[] = ["main-only.txt"],
): Promise<string> {
  const object = await state.store.get("task", state.taskKey);
  if (object === undefined) throw new Error("task disappeared");
  const task = taskData(object.data);
  const line = `changed the main checkout: ${files.join(", ")}`;
  await state.store.put(
    "task",
    state.taskKey,
    {
      ...task,
      brief: `${task.brief ?? ""}\n\n## Changes\n- ${line}`,
      attempt: { ...task.attempt, finalMessage: line },
    },
    "test:main-checkout",
  );
  return line;
}

function deferredPlace(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => {};
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, release };
}

async function setAttempt(
  state: Fixture,
  attempt: Partial<TaskAttempt>,
): Promise<void> {
  const object = await state.store.get("task", state.taskKey);
  if (object === undefined) throw new Error("task disappeared");
  const task = taskData(object.data);
  await state.store.put(
    "task",
    state.taskKey,
    { ...task, attempt: { ...task.attempt, ...attempt } },
    "test:attempt",
  );
}

describe("dev/verify", () => {
  test("a checks setting changed with operad settings set is used by the next verify", async () => {
    const home = await osTempRoot();
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({ plugins: { chat: fileURLToPath(new URL("../../../chat/src/index.ts", import.meta.url)), dev: fileURLToPath(new URL("../../src/index.ts", import.meta.url)) } }),
    );
    const cli = fileURLToPath(new URL("../../../cli/bin/operad.ts", import.meta.url));
    const set = Bun.spawn({
      cmd: [process.execPath, cli, "settings", "set", "dev.checks", "3"],
      env: { ...process.env, OPERAD_HOME: home },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await set.exited).toBe(0);
    const written = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as {
      plugins: { dev: { settings: Record<string, unknown> } };
    };
    expect(written.plugins.dev.settings).toEqual({ checks: 3 });

    const state = await fixture({ home, settings: written.plugins.dev.settings });
    const held = deferredPlace();
    const places = { home, checks: 3, log: () => {} };
    const holders = [
      withCheckPlace(places, () => held.promise),
      withCheckPlace(places, () => held.promise),
    ];
    try {
      // Two places are taken; the default limit of 2 would make verify wait.
      const result = await verify(state);
      expect(result.result).toBe("pass");
    } finally {
      held.release();
      await Promise.all(holders);
    }
  });

  test("passing commands record the verified commit in a detached gate worktree", async () => {
    const state = await fixture({ commands: ["test -f code.txt"] });
    const sha = await head(state);
    const result = await verify(state);
    expect(result.result).toBe("pass");
    expect(result.data?.verified).toBe(sha);
    const task = await taskOf(state);
    expect(task.attempt?.verified).toBe(sha);
    expect(task.attempt?.verify?.result).toBe("pass");
    expect(task.phase).toBe("review");

    const settings: DevSettings = await readDevSettings(state.remote.repository);
    const gate = gateWorktreePath(state.remote.repository, settings, state.taskId);
    expect(existsSync(gate)).toBe(true);
    expect(gitOrThrow(gate, ["rev-parse", "HEAD"])).toBe(sha);
    expect(gitOrThrow(gate, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("HEAD");
  });

  test("a failing command records the command and its log", async () => {
    const state = await fixture({ commands: ["echo nope >&2; exit 4"] });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(result.data?.command).toBe("echo nope >&2; exit 4");
    expect(typeof result.data?.log).toBe("string");
    expect(readFileSync(String(result.data?.log), "utf8")).toContain("nope");
    const task = await taskOf(state);
    expect(task.attempt?.verify?.command).toBe("echo nope >&2; exit 4");
    expect(task.attempt?.verify?.log).toBe(result.data?.log as string);
    expect(task.phase).toBe("review");
  });

  test("a verify with no branch still records the review phase", async () => {
    const state = await fixture();
    // Remove the work branch so `branchHead` finds nothing: verify fails before
    // any gate command runs and must not fall back to `running`.
    gitOrThrow(state.remote.repository, [
      "update-ref",
      "-d",
      `refs/heads/${workBranch(state.taskId)}`,
    ]);
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(String(result.data?.message)).toContain("no branch");
    expect((await taskOf(state)).phase).toBe("review");
  });

  test("a check that fails once and then passes is a pass with a note", async () => {
    const root = await tempRoot();
    const marker = join(root, "seen");
    const state = await fixture({
      commands: [`if [ -f '${marker}' ]; then echo second; else touch '${marker}'; echo first; exit 1; fi`],
    });
    const result = await verify(state);
    expect(result.result).toBe("pass");
    expect(result.data?.note).toBe("check line 1 failed, passed on rerun");
    const task = await taskOf(state);
    expect(task.attempt?.verify?.result).toBe("pass");
    expect(task.brief).toContain("] check line 1 failed, passed on rerun");
    const log = readFileSync(String(result.data?.log), "utf8");
    expect(log).toContain("first");
    expect(log).toContain("check failed; running it once more");
    expect(log).toContain("second");
    expect(log.indexOf("first")).toBeLessThan(log.indexOf("second"));
  });

  test("a check that fails twice is a fail", async () => {
    const root = await tempRoot();
    const count = join(root, "count");
    const state = await fixture({ commands: [`echo x >> '${count}'; exit 1`] });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(2);
    expect((await taskOf(state)).brief).not.toContain("passed on rerun");
  });

  test("rerun 0 fails at once", async () => {
    const root = await tempRoot();
    const count = join(root, "count");
    const state = await fixture({ rerun: 0, commands: [`echo x >> '${count}'; exit 1`] });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("a timeout is not rerun at once: verify waits for a quiet machine, runs it once more, and a second timeout goes to a person", async () => {
    notCodeTestHooks.load = () => ({ load1: 1, cores: 10 });
    try {
      const clock = manualClock();
      const root = await tempRoot();
      const marker = join(root, "started");
      const count = join(root, "count");
      const state = await fixture({
        clock,
        commands: [
          `echo x >> '${count}'; n=$(wc -l < '${count}' | tr -d ' '); trap '' TERM; echo $$ > '${marker}'$n; sleep 30`,
        ],
        commandTimeoutSecs: 5,
      });
      const running = verify(state);
      await waitForFile(`${marker}1`);
      expect(clock.fireTimeouts()).toBe(1);
      await waitForFile(`${marker}2`);
      expect(clock.fireTimeouts()).toBe(1);
      const result = await running;
      expect(result.result).toBe("not_code");
      expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(2);
      expect((await taskOf(state)).attempt?.verify?.notCode).toBe(
        "check timed out twice under load 1 on 10 cores",
      );
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });

  test("a hanging command is stopped at the limit, and the record says so", async () => {
    notCodeTestHooks.load = () => ({ load1: 1, cores: 10 });
    try {
      const clock = manualClock();
      const root = await tempRoot();
      const marker = join(root, "started");
      const count = join(root, "count");
      const state = await fixture({
        clock,
        commands: [
          `echo x >> '${count}'; n=$(wc -l < '${count}' | tr -d ' '); trap '' TERM; echo $$ > '${marker}'$n; sleep 30`,
        ],
        commandTimeoutSecs: 5,
      });
      const running = verify(state);
      await waitForFile(`${marker}1`);
      expect(clock.fireTimeouts()).toBe(1);
      await waitForFile(`${marker}2`);
      expect(clock.fireTimeouts()).toBe(1);
      const result = await running;
      expect(String(result.data?.message)).toContain("stopped after 5s");
      expect((await taskOf(state)).attempt?.verify?.result).toBe("fail");
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });

  test("a gate command that stops writing fails as a stall and its last lines go to the worker", async () => {
    const clock = manualClock();
    const root = await tempRoot();
    const marker = join(root, "stall-started");
    const state = await fixture({
      clock,
      stallSecs: 5,
      commandTimeoutSecs: 3600,
      commands: [
        `echo 'packages/a/test/a.test.ts:'; echo 'the last test line'; trap '' TERM; echo $$ > '${marker}'; sleep 30`,
      ],
    });
    const running = verify(state);
    await waitForFile(marker);
    // Only the stall timer fires; the 3600 s wall timer stays armed.
    expect(clock.fireTimeoutsOf(5_000)).toBeGreaterThan(0);

    const result = await running;
    expect(result.result).toBe("fail");
    expect(result.data?.reason).toBe("stall");
    expect(String(result.data?.message)).toContain("check wrote nothing for 5s");
    expect(String(result.data?.message)).toContain("the last test line");
    const task = await taskOf(state);
    expect(task.phase).toBe("review");
    expect(task.attempt?.verify?.reason).toBe("stall");
    expect(task.attempt?.verify?.message).toContain("the last test line");
  });

  test("a replay of the same run reads back the result while the branch is where it was", async () => {
    const state = await fixture();
    const first = await verify(state);
    expect(first.result).toBe("pass");
    const again = await verify(state);
    expect(again.data?.replayed).toBe(true);
    expect(again.data?.verified).toBe(first.data?.verified);
  });

  test("a commit that lands after a pass in the same run is checked, not replayed (T-0290)", async () => {
    const state = await fixture();
    const first = await verify(state);
    expect(first.result).toBe("pass");
    const sha = first.data?.verified as string;
    await commitIn(state.worktree, "moved.txt", "moved\n", "branch moves");
    const moved = await head(state);
    expect(moved).not.toBe(sha);

    const again = await verify(state);
    expect(again.data?.replayed).toBeUndefined();
    expect(again.data?.verified).toBe(moved);
    expect((await taskOf(state)).attempt?.verified).toBe(moved);
  });
});

describe("dev/review", () => {
  test("a reviewer gets a task's profile: the default's denies, not its asks", async () => {
    const state = await fixture();
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    const access = state.reviewer.calls[0]?.access;
    expect(access).toMatchObject({ defaultAsks: false });
    expect(state.reviewer.calls[0]?.forms).toBe(false);
    const profile = withDefaultAccess(access as AccessProfile);
    expect(profile.denyPaths).toContain("~/.ssh");
    expect(profile.denyCommands).toContain("sudo");
    expect(profile.askCommands).toBeUndefined();
    expect(profile.askPaths).toBeUndefined();
  });

  test("no findings pass", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const settings: DevSettings = await readDevSettings(state.remote.repository);
    const gate = gateWorktreePath(state.remote.repository, settings, state.taskId);
    writeFileSync(join(gate, "junk.txt"), "left by an earlier gate\n");
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(state.reviewer.calls).toHaveLength(1);
    expect(state.reviewer.calls[0]?.cwd).toBe(gate);
    expect(existsSync(join(gate, "junk.txt"))).toBe(false);
    expect(result.data?.findings).toEqual([]);
  });

  test("a minor finding under a major fix level passes", async () => {
    const state = await fixture({
      reviewerArgs: ["minor"],
      fixLevel: "major",
    });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(result.data?.counted).toBe(0);
    expect(result.data?.preExisting).toBe(0);
  });

  test("a finding that did not fail the round is kept as a note of the round", async () => {
    const state = await fixture({ reviewerArgs: ["minor"], fixLevel: "major" });
    await verify(state);
    await review(state);
    const task = await taskOf(state);
    expect(task.reviewNotes).toEqual([
      {
        attempt: 1,
        round: 1,
        findings: [expect.objectContaining({ severity: "minor", summary: "a minor thing" })],
      },
    ]);
  });

  test("a report that names no commit is refused", async () => {
    const state = await fixture({ reviewerArgs: ["no-sha"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("wrong_commit");
    expect(String(result.data?.message)).toContain("does not name the commit");
  });

  test("a report whose sha is not the checked commit is refused", async () => {
    const state = await fixture({ reviewerArgs: ["stale-sha"] });
    const verified = await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("wrong_commit");
    expect((await taskOf(state)).attempt?.review?.sha).toBe(verified.data?.verified as string);
  });

  test("a finding that failed the round is not a note", async () => {
    const state = await fixture({ reviewerArgs: ["major"], fixLevel: "major" });
    await verify(state);
    await review(state);
    expect((await taskOf(state)).reviewNotes).toBeUndefined();
  });

  test("a major finding fails", async () => {
    const state = await fixture({
      reviewerArgs: ["major"],
      fixLevel: "major",
    });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.counted).toBe(1);
    expect(result.data?.findings).toEqual([
      {
        file: "code.txt",
        line: 2,
        severity: "major",
        summary: "a real problem",
        trigger: "when called",
      },
    ]);
  });

  describe("stage parameters", () => {
    test("a check stage's rerun overrides check.rerun and falls back without it", async () => {
      const root = await tempRoot();
      const count = join(root, "count");
      const command = `echo x >> '${count}'; exit 1`;
      const more = await fixture({ rerun: 0, commands: [command] });
      await verify(more, "verify-stage", { rerun: 2 });
      expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3);
      rmSync(count);
      const fewer = await fixture({ rerun: 2, commands: [command] });
      await verify(fewer, "verify-stage", { rerun: 0 });
      expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(1);
      rmSync(count);
      const fallback = await fixture({ rerun: 2, commands: [command] });
      await verify(fallback, "verify-fallback", {});
      expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3);
    });

    test("a review stage's later args are used from the second round, and only then", async () => {
      const state = await fixture({ reviewerArgs: ["none"], commit: false });
      await commitIn(state.worktree, "one.txt", "1\n", "one");
      const params = { args: ["none", "--first"], later: ["none", "--later"] };
      await verify(state, "verify-1", params);
      await review(state, "review-1", params);
      expect(state.reviewer.calls[0]?.args).toEqual(["none", "--first"]);
      await nextAttempt(state);
      await commitIn(state.worktree, "two.txt", "2\n", "two");
      await verify(state, "verify-2", params);
      await review(state, "review-2", params);
      expect(state.reviewer.calls[1]?.args).toEqual(["none", "--later"]);
    });

    test("a review stage without later keeps the same args in every round", async () => {
      const state = await fixture({ reviewerArgs: ["none"], commit: false });
      await commitIn(state.worktree, "one.txt", "1\n", "one");
      const params = { args: ["none", "--first"] };
      await verify(state, "verify-1", params);
      await review(state, "review-1", params);
      await nextAttempt(state);
      await commitIn(state.worktree, "two.txt", "2\n", "two");
      await verify(state, "verify-2", params);
      await review(state, "review-2", params);
      expect(state.reviewer.calls[1]?.args).toEqual(["none", "--first"]);
    });

    test("a review stage's grading names the review.json entry; without it the flow's own is read", async () => {
      const state = await fixture({ reviewerArgs: ["none"] });
      mkdirSync(join(state.remote.repository, ".operad"), { recursive: true });
      writeFileSync(
        join(state.remote.repository, ".operad", "review.json"),
        JSON.stringify({
          flows: {
            dev: { rules: ["DEV RULE"] },
            strict: { rules: ["STRICT RULE"] },
          },
        }),
      );
      await verify(state);
      await review(state, "review-strict", { grading: "strict" });
      expect(state.reviewer.calls[0]?.prompt).toContain("STRICT RULE");
      expect(state.reviewer.calls[0]?.prompt).not.toContain("DEV RULE");
      await review(state, "review-own", {});
      expect(state.reviewer.calls[1]?.prompt).toContain("DEV RULE");
    });
  });

  describe("review.json", () => {
    function grading(state: Fixture, content: string): void {
      mkdirSync(join(state.remote.repository, ".operad"), { recursive: true });
      writeFileSync(join(state.remote.repository, ".operad", "review.json"), content);
    }

    test("the prompt carries the flow's grading verbatim", async () => {
      const state = await fixture({ reviewerArgs: ["none"] });
      grading(
        state,
        JSON.stringify({
          default: { levels: { minor: "default minor" } },
          flows: {
            dev: {
              levels: { critical: "C <b>text</b>", major: "M text" },
              rules: ["Rule one.", "Rule two."],
            },
            other: { levels: { critical: "NOT THIS" } },
          },
        }),
      );
      await verify(state);
      await review(state);
      const prompt = state.reviewer.calls[0]?.prompt ?? "";
      expect(prompt).toContain(
        [
          "## Grading",
          "- critical: C <b>text</b>\n- major: M text\n- minor: default minor\n- Rule one.\n- Rule two.",
        ].join("\n\n"),
      );
      expect(prompt).not.toContain("NOT THIS");
    });

    test("no file means no grading section", async () => {
      const state = await fixture({ reviewerArgs: ["none"] });
      await verify(state);
      await review(state);
      expect(state.reviewer.calls[0]?.prompt).not.toContain("## Grading");
    });

    test("fixLevel in review.json decides whether a minor finding fails", async () => {
      const state = await fixture({ reviewerArgs: ["minor"], fixLevel: "major" });
      grading(state, JSON.stringify({ flows: { dev: { fixLevel: "minor" } } }));
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("fail");
      expect(result.data?.counted).toBe(1);
    });

    test("fixLevel in review.json can also be higher than dev.json's", async () => {
      const state = await fixture({ reviewerArgs: ["major"], fixLevel: "minor" });
      grading(state, JSON.stringify({ default: { fixLevel: "critical" } }));
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("pass");
    });

    test("a flow with no level of its own never reviews with a weaker one (T-0315)", async () => {
      const state = await fixture({ reviewerArgs: ["major"], fixLevel: "critical" });
      grading(state, JSON.stringify({ flows: { dev: { fixLevel: "major" } } }));
      await verify(state);
      const result = await review(state, "review-1", { grading: "default" });
      expect(result.result).toBe("fail");
      expect(result.data?.counted).toBe(1);
    });

    test("an invalid file fails the review step naming the file", async () => {
      const state = await fixture({ reviewerArgs: ["none"] });
      grading(state, JSON.stringify({ default: { fixLevel: "huge" } }));
      await verify(state);
      let message = "";
      try {
        await review(state);
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain("review.json");
      expect(message).toContain("default.fixLevel");
      expect(state.reviewer.calls).toHaveLength(0);
    });
  });

  test("invalid JSON is retried once and the second report passes", async () => {
    const state = await fixture({ reviewerArgs: ["invalid-then-valid"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(state.reviewer.calls).toHaveLength(2);
  });

  test("invalid JSON twice fails the review without findings", async () => {
    const state = await fixture({ reviewerArgs: ["invalid"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("invalid_json");
    expect(state.reviewer.calls).toHaveLength(2);
    expect((await taskOf(state)).attempt?.review?.result).toBe("failed");
  });

  test("a finding without a line is an invalid report and is retried", async () => {
    const state = await fixture({ reviewerArgs: ["malformed"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("invalid_json");
    expect(state.reviewer.calls).toHaveLength(2);
    expect((await taskOf(state)).attempt?.review?.findings).toBeUndefined();
  });

  test("a FIFO at the report path fails instead of blocking the gate", async () => {
    const state = await fixture({ reviewerArgs: ["fifo"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(String(result.data?.message)).toContain("not a regular file");
    expect(state.reviewer.calls).toHaveLength(2);
  });

  test("the FIFO the previous test made is gone, and it was made outside the repository", () => {
    expect(fifos.length).toBeGreaterThan(0);
    for (const path of fifos) {
      expect(existsSync(path)).toBe(false);
      expect(path.startsWith(process.cwd())).toBe(false);
    }
  });

  test("a finding on a file the change did not touch still counts in a first review (T-0315)", async () => {
    const state = await fixture({
      reviewerArgs: ["pre-existing"],
      fixLevel: "major",
    });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.preExisting).toBe(0);
    expect(result.data?.counted).toBe(1);
    const findings = result.data?.findings as readonly {
      readonly preExisting?: boolean;
      readonly pre_existing?: boolean;
    }[];
    expect(findings[0]?.preExisting).toBeUndefined();
    expect(findings[0]?.pre_existing).toBeUndefined();
  });

  test("the reviewer sees the verified commit and not a branch that moved", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    const verified = (await verify(state)).data?.verified as string;
    await commitIn(state.worktree, "moved.txt", "moved\n", "branch moves");
    const result = await review(state);
    expect(result.result).toBe("pass");
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain(verified);
    expect(prompt).toContain("code.txt");
    expect(prompt).not.toContain("moved.txt");
  });

  test("firstArgs are used for the first review of an attempt", async () => {
    const state = await fixture({
      reviewerArgs: ["none"],
      firstArgs: ["major"],
    });
    await verify(state);
    const first = await review(state, "review-run-1");
    expect(first.result).toBe("fail");
    expect(state.reviewer.calls[0]?.args).toEqual(["major"]);

    const second = await review(state, "review-run-2");
    expect(second.result).toBe("pass");
    expect(state.reviewer.calls[1]?.args).toEqual(["none"]);
  });

  test("reviewer.stallSecs reaches the harness step, and is absent when unset", async () => {
    const set = await fixture({ reviewerStallSecs: 900 });
    await verify(set);
    await review(set, "review-stall-1");
    expect(set.reviewer.calls[0]?.stallSecs).toBe(900);

    const unset = await fixture();
    await verify(unset);
    await review(unset, "review-stall-2");
    expect(unset.reviewer.calls[0]?.stallSecs).toBeUndefined();
  });

  test("the retry after an invalid report keeps the round's arguments", async () => {
    const state = await fixture({
      reviewerArgs: ["later"],
      firstArgs: ["initial"],
      retryInvalid: true,
    });
    await verify(state);

    const first = await review(state, "review-run-1");
    expect(first.result).toBe("pass");
    expect(state.reviewer.calls.map((call) => call.args)).toEqual([
      ["initial"],
      ["initial"],
    ]);

    const second = await review(state, "review-run-2");
    expect(second.result).toBe("pass");
    expect(state.reviewer.calls.map((call) => call.args)).toEqual([
      ["initial"],
      ["initial"],
      ["later"],
      ["later"],
    ]);
  });

  test("an empty diff passes without starting a reviewer", async () => {
    const state = await fixture({ commit: false, reviewerArgs: ["none"] });
    await verify(state);
    await setAttempt(state, { worked: true, workDone: true, result: "done" });
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(result.data?.reason).toBe("empty");
    expect(state.reviewer.calls).toHaveLength(0);
  });

  test("an empty diff with no record of the work finishing goes back to work (T-0754)", async () => {
    const state = await fixture({ commit: false, reviewerArgs: ["none"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.counted).toBe(1);
    expect(state.reviewer.calls).toHaveLength(0);
  });

  test("an empty diff after work that did not finish goes back to work, not to a pass (T-0752)", async () => {
    const state = await fixture({ commit: false, reviewerArgs: ["none"] });
    await verify(state);
    const object = await state.store.get("task", state.taskKey);
    if (object === undefined) throw new Error("task disappeared");
    const task = taskData(object.data);
    await state.store.put(
      "task",
      state.taskKey,
      { ...task, attempt: { ...task.attempt, worked: true, workDone: false, result: "failed" } },
      "test:work-failed",
    );
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.counted).toBe(1);
    expect(String(result.data?.message)).toContain("work did not finish");
    expect(state.reviewer.calls).toHaveLength(0);
  });

  test("an empty diff after work that reported done still passes (T-0752)", async () => {
    const state = await fixture({ commit: false, reviewerArgs: ["none"] });
    await verify(state);
    const object = await state.store.get("task", state.taskKey);
    if (object === undefined) throw new Error("task disappeared");
    const task = taskData(object.data);
    await state.store.put(
      "task",
      state.taskKey,
      { ...task, attempt: { ...task.attempt, worked: true, workDone: true, result: "done" } },
      "test:work-done",
    );
    expect((await review(state)).result).toBe("pass");
  });

  test("a large minified bundle is left out and the code is reviewed", async () => {
    const state = await fixture({
      maxFileDiffBytes: 200_000,
      maxDiffBytes: 1_000_000,
    });
    writeFileSync(join(state.worktree, "big.min.js"), "x".repeat(3_000_000));
    writeFileSync(join(state.worktree, "app.js"), "y".repeat(300_000));
    writeFileSync(
      join(state.worktree, "min_heap.py"),
      "def take_min(heap):\n    return heap[0]\n",
    );
    writeFileSync(
      join(state.worktree, "min-max.ts"),
      "export const minMax = (values: number[]): [number, number] => [Math.min(...values), Math.max(...values)];\n",
    );
    writeFileSync(
      join(state.worktree, "min.go"),
      "package main\n\nfunc min(a, b int) int { return a }\n",
    );
    writeFileSync(
      join(state.worktree, "mermaid.min.js.map"),
      '{"version":3,"mappings":"AAAA"}\n',
    );
    const lines: string[] = [];
    for (let index = 1; index <= 200; index += 1) {
      lines.push(`const value${index} = ${index};`);
    }
    writeFileSync(join(state.worktree, "many.js"), `${lines.join("\n")}\n`);
    gitOrThrow(state.worktree, [
      "add",
      "big.min.js",
      "app.js",
      "min_heap.py",
      "min-max.ts",
      "min.go",
      "many.js",
      "mermaid.min.js.map",
    ]);
    gitOrThrow(state.worktree, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "add minified bundles and code",
    ]);

    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain("value200 = 200");
    expect(prompt).toContain("- big.min.js (3000000 bytes");
    expect(prompt).toContain("- app.js (300000 bytes");
    expect(prompt).toContain("- mermaid.min.js.map");
    expect(prompt).toContain("— minified");
    expect(prompt).toContain("+def take_min(heap):");
    expect(prompt).toContain("+export const minMax =");
    expect(prompt).toContain("+func min(a, b int) int");
    expect(prompt).not.toContain("- min_heap.py ");
    expect(prompt).not.toContain("- min-max.ts ");
    expect(prompt).not.toContain("- min.go ");
    expect(prompt).not.toContain("xxxxxxxxxx");
    expect(prompt).not.toContain("yyyyyyyyyy");
    expect(prompt.length).toBeLessThan(100_000);
  });

  test("a file whose size git could not read is left out without a zero size", () => {
    const line = leftOutLine({
      path: "notes.txt",
      added: 2,
      removed: 1,
      patch: "",
      bytes: 10,
      leftOut: "vendored",
      binary: false,
      deleted: false,
    });
    expect(line).toBe("- notes.txt (+2/-1) — vendored");
    expect(line).not.toContain("0 bytes");
  });

  test("a vendored 3 MB script is listed once and the code is reviewed", async () => {
    const state = await fixture({
      maxFileDiffBytes: 200_000,
      maxDiffBytes: 1_000_000,
    });
    writeFileSync(
      join(state.worktree, ".gitattributes"),
      "big.min.js linguist-vendored\n",
    );
    writeFileSync(join(state.worktree, "big.min.js"), "x".repeat(3_000_000));
    const lines: string[] = [];
    for (let index = 1; index <= 200; index += 1) {
      lines.push(`const value${index} = ${index};`);
    }
    writeFileSync(join(state.worktree, "many.js"), `${lines.join("\n")}\n`);
    gitOrThrow(state.worktree, ["add", ".gitattributes", "big.min.js", "many.js"]);
    gitOrThrow(state.worktree, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "add a vendored script and code",
    ]);

    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain("value200 = 200");
    const listed = prompt
      .split("\n")
      .filter((line) => line.startsWith("- big.min.js "));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toContain("vendored");
    expect(prompt.length).toBeLessThan(100_000);
  });

  test("binary, generated and -diff files are listed with their sizes", async () => {
    const state = await fixture();
    writeFileSync(
      join(state.worktree, ".gitattributes"),
      "generated.js linguist-generated\nplain.txt -diff\n",
    );
    writeFileSync(join(state.worktree, "binary.bin"), Buffer.from([0x61, 0, 0x62]));
    writeFileSync(join(state.worktree, "generated.js"), "generated code\n");
    writeFileSync(join(state.worktree, "plain.txt"), "plain\n");
    const lines: string[] = [];
    for (let index = 1; index <= 20; index += 1) {
      lines.push(`const value${index} = ${index};`);
    }
    writeFileSync(join(state.worktree, "many.js"), `${lines.join("\n")}\n`);
    gitOrThrow(state.worktree, [
      "add",
      ".gitattributes",
      "binary.bin",
      "generated.js",
      "many.js",
      "plain.txt",
    ]);
    gitOrThrow(state.worktree, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "add files the diff leaves out",
    ]);

    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain("value20 = 20");
    expect(prompt).toContain("- binary.bin (3 bytes, +0/-0) — binary");
    expect(prompt).toContain("- generated.js (15 bytes, +1/-0) — generated");
    expect(prompt).toContain("- plain.txt (6 bytes, +1/-0) — not diffable");
  });

  describe("renames and deletions", () => {
    const numbered = (count: number, edit?: number): string =>
      `${Array.from({ length: count }, (_, index) =>
        index + 1 === edit ? `edited line ${index + 1}` : `source line ${index + 1}`,
      ).join("\n")}\n`;
    const commitAll = (worktree: string, message: string): void => {
      gitOrThrow(worktree, ["add", "-A"]);
      gitOrThrow(worktree, [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        message,
      ]);
    };

    test("a rename with no edit is one line", async () => {
      const state = await fixture({
        baseFiles: { "old.txt": numbered(5000) },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["mv", "old.txt", "new.txt"]);
      commitAll(state.worktree, "rename");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("pass");
      const prompt = state.reviewer.calls[0]?.prompt ?? "";
      expect(prompt).toContain("renamed old.txt → new.txt, unchanged");
      expect(prompt).not.toContain("source line 2500");
      expect(prompt.length).toBeLessThan(10_000);
    });

    test("a rename with an edit carries only the edit", async () => {
      const state = await fixture({
        baseFiles: { "old.txt": numbered(5000) },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["mv", "old.txt", "new.txt"]);
      writeFileSync(join(state.worktree, "new.txt"), numbered(5000, 2500));
      commitAll(state.worktree, "rename and edit");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("pass");
      const prompt = state.reviewer.calls[0]?.prompt ?? "";
      expect(prompt).toContain("rename from old.txt");
      expect(prompt).toContain("+edited line 2500");
      expect(prompt).toContain("-source line 2500");
      expect(prompt).not.toContain("source line 100\n");
      expect(prompt.length).toBeLessThan(10_000);
    });

    test("a deleted file is one line with its length and how to read it", async () => {
      const state = await fixture({
        baseFiles: { "gone.txt": numbered(5000) },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["rm", "-q", "gone.txt"]);
      commitAll(state.worktree, "delete");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("pass");
      const prompt = state.reviewer.calls[0]?.prompt ?? "";
      expect(prompt).toContain("gone.txt: deleted, 5000 lines");
      expect(prompt).toContain("git show");
      expect(prompt).toContain("listed by name with its line count");
      expect(prompt).toContain("from the base commit");
      expect(prompt).not.toContain("source line 2500");
      expect(prompt.length).toBeLessThan(10_000);
    });

    test("a big deleted file and a small edit stay under the limit and list the deleted file", async () => {
      const state = await fixture({
        baseFiles: { "gone.txt": numbered(5000), "code.txt": "before\n" },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["rm", "-q", "gone.txt"]);
      writeFileSync(join(state.worktree, "code.txt"), "after\n");
      commitAll(state.worktree, "delete one file and edit another");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("pass");
      const prompt = state.reviewer.calls[0]?.prompt ?? "";
      expect(prompt).toContain("gone.txt: deleted, 5000 lines");
      expect(prompt).toContain("A file this change deletes whole is listed by name");
      expect(prompt).toContain("Read it from the base commit");
      expect(prompt).toContain("+after");
      expect(prompt).not.toContain("source line 2500");
      expect(prompt.length).toBeLessThan(20_000);
    });

    test("kept edits over the limit still fail with the size and the hint", async () => {
      const state = await fixture({
        baseFiles: { "gone.txt": numbered(5000), "code.txt": "before\n" },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["rm", "-q", "gone.txt"]);
      writeFileSync(join(state.worktree, "code.txt"), `${"x".repeat(30_000)}\n`);
      commitAll(state.worktree, "delete one file and make a big edit");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("failed");
      expect(result.data?.reason).toBe("diff_size");
      const bytes = Number(result.data?.bytes);
      expect(bytes).toBeGreaterThan(20_000);
      const message = String(result.data?.message);
      expect(message).toContain(
        `the diff is ${bytes} bytes, over the 20000-byte review limit`,
      );
      expect(message).toContain("the largest files are code.txt (");
      expect(message).toContain(
        "mark files that need no review with `linguist-generated`, `linguist-vendored`, `-diff` or `binary` in .gitattributes",
      );
      expect(state.reviewer.calls).toHaveLength(0);
    });

    test("a rename with an edit over the limit keeps its diff", async () => {
      const before = numbered(5000);
      const after = before.split("\n");
      for (let index = 0; index < 10; index += 1) {
        after[index * 400] = `changed ${index} ${"x".repeat(4000)}`;
      }
      const state = await fixture({
        baseFiles: { "old.txt": before },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      gitOrThrow(state.worktree, ["mv", "old.txt", "new.txt"]);
      writeFileSync(join(state.worktree, "new.txt"), after.join("\n"));
      commitAll(state.worktree, "rename and edit");
      await verify(state);
      const result = await review(state);
      expect(result.result).toBe("failed");
      expect(result.data?.reason).toBe("diff_size");
      expect(String(result.data?.message)).toContain(
        "over the 20000-byte review limit",
      );
      expect(state.reviewer.calls).toHaveLength(0);
    });

    test("a rework round lists the files it deletes whole", async () => {
      const state = await fixture({
        baseFiles: { "gone.txt": numbered(100), "code.txt": "before\n" },
        maxFileDiffBytes: 200_000,
        maxDiffBytes: 20_000,
        commit: false,
      });
      writeFileSync(join(state.worktree, "code.txt"), "first\n");
      commitAll(state.worktree, "first edit");
      await verify(state, "verify-1");
      await review(state, "review-1");
      await nextAttempt(state);
      gitOrThrow(state.worktree, ["rm", "-q", "gone.txt"]);
      writeFileSync(join(state.worktree, "code.txt"), "second\n");
      commitAll(state.worktree, "delete a file");
      await verify(state, "verify-2");
      const result = await review(state, "review-2");
      expect(result.result).toBe("pass");
      const prompt = state.reviewer.calls[1]?.prompt ?? "";
      expect(prompt).toContain("## Deleted files");
      expect(prompt).toContain("- gone.txt (100 lines)");
      expect(prompt).toContain("from the base commit");
    });
  });

  test("2 MB of real code fails before a reviewer starts and records the size", async () => {
    const state = await fixture({
      maxFileDiffBytes: 200_000,
      maxDiffBytes: 1_000_000,
    });
    writeFileSync(join(state.worktree, "big.txt"), "a".repeat(2_000_000));
    gitOrThrow(state.worktree, ["add", "big.txt"]);
    gitOrThrow(state.worktree, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "add big code",
    ]);

    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("diff_size");
    expect(Number(result.data?.bytes)).toBeGreaterThan(1_000_000);
    expect(state.reviewer.calls).toHaveLength(0);
    const message = String(result.data?.message);
    expect(message).toContain("big.txt");
    expect(message).toContain("`linguist-generated`");
    expect(message).toContain("`linguist-vendored`");
    expect(message).toContain("`-diff`");
    expect(message).toContain("`binary`");
    const fact = state.store
      .facts()
      .find((entry) => entry.type === "dev/review_too_large");
    expect(fact).toBeDefined();
    expect(fact?.data.bytes).toBeGreaterThan(1_000_000);
    const largest = fact?.data.largest as readonly { readonly path: string }[];
    expect(largest[0]?.path).toBe("big.txt");
  });
});

describe("dev/review and the main checkout", () => {
  test("an attempt that changed the main checkout fails with that major finding", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    writeFileSync(
      join(state.remote.repository, "main-only.txt"),
      "changed outside the worktree\n",
    );
    const line = await changedMainCheckout(state);

    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.decision).toBe("findings");
    expect(result.data?.counted).toBe(1);
    expect(result.data?.findings).toEqual([
      {
        file: "main-only.txt",
        line: 0,
        severity: "major",
        summary: "the work changed this file in the main checkout",
        trigger: "the work must make this change in its own worktree instead",
      },
    ]);
    // The reviewer was told the line and what to call it.
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain(line);
    expect(prompt).toContain("This is a major finding");

    // The task goes to rework with the finding, and the main checkout stays.
    const back = await rework(state);
    expect(back.result).toBe("again");
    const task = await taskOf(state);
    expect(task.brief).toContain("the work changed this file in the main checkout");
    expect(task.brief).toContain("make this change in its own worktree");
    expect(readFileSync(join(state.remote.repository, "main-only.txt"), "utf8")).toBe(
      "changed outside the worktree\n",
    );
  });

  test("a moved main clone is a major finding about the commit, not a file (T-0739)", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const entry = "main (moved abc1234..def5678)";
    await changedMainCheckout(state, [entry]);

    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.findings).toEqual([
      {
        file: entry,
        line: 0,
        severity: "major",
        summary: "the work committed in the main checkout",
        trigger: "the work must commit on its own branch in its own worktree instead",
      },
    ]);
  });

  test("an attempt that works in the main clone is not held to a main-checkout line (T-0718)", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    await changedMainCheckout(state);
    const task = await taskOf(state);
    await state.store.put(
      "task",
      state.taskKey,
      { ...task, attempt: { ...task.attempt, inPlace: true } },
      "test:in-place",
    );
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(result.data?.findings).toEqual([]);
    expect(state.reviewer.calls[0]?.prompt ?? "").not.toContain("## The main checkout");
  });

  test("an attempt without a main-checkout change is reviewed as before", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(result.data?.findings).toEqual([]);
    expect(state.reviewer.calls[0]?.prompt ?? "").not.toContain(
      "## The main checkout",
    );
  });

  test("an empty diff with a main-checkout change still fails", async () => {
    const state = await fixture({ commit: false, reviewerArgs: ["none"] });
    await verify(state);
    await changedMainCheckout(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.reason).toBe("findings");
    expect(result.data?.counted).toBe(1);
    expect(state.reviewer.calls).toHaveLength(0);
  });
});

describe("dev/review fallback and retry", () => {
  test("a 429 falls back once, and the round passes without a rework", async () => {
    const state = await fixture({
      reviewerArgs: ["429-once", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["none", "--model", "fallback"],
      },
    });
    await verify(state);
    const result = await review(state, "review-fallback");
    expect(result.result).toBe("pass");
    expect(result.data?.model).toBe("fallback");
    // The history line reads its why from this message.
    expect(String(result.data?.message)).toContain("primary was unavailable");
    expect(String(result.data?.message)).toContain("fallback reviewed");
    expect(state.reviewer.calls.map((call) => call.args)).toEqual([
      ["429-once", "--model", "primary"],
      ["none", "--model", "fallback"],
    ]);

    const task = await taskOf(state);
    expect(task.attempt?.reviews).toBe(1);
    expect(task.attempt?.review?.decision).toBe("passed");
    expect(task.attempt?.review?.result).toBe("passed");
    expect(task.attempt?.review?.model).toBe("fallback");
    expect(task.attempt?.review?.runs?.map((run) => run.role)).toEqual([
      "primary",
      "fallback",
    ]);
    expect(task.attempt?.review?.runs?.[0]?.outcome).toBe("unavailable");
    expect(task.attempt?.review?.runs?.[1]?.outcome).toBe("report");
    // The round's record is also a fact written with the task, the last one its final record (ADR 0005 D3).
    const reviews = expectContentFacts(state.store, state.taskKey).filter((fact) => fact.type === REVIEW_FACT);
    expect(reviews.at(-1)?.data).toEqual({ attempt: task.attempt?.number, round: 1, record: task.attempt?.review, change: expect.any(Number) });
    expect(reviews.at(-1)?.cause).toBe("dev:review");
    expect(task.reworkStreak).toBe(0);
    expect(task.phase).toBe("waiting");
    // The report came from the fallback, so the record names its harness and
    // arguments; the limits are the round's own.
    const used = result.data?.reviewSettings as ReviewSettingsUsed;
    expect(used.use).toBe("fake-reviewer/agent");
    expect(used.args).toEqual(["none", "--model", "fallback"]);
    expect(used.sources.use).toBe("fallback");
    expect(used.sources.args).toBe("fallback");
    expect(used.sources.timeoutSecs).toBe("default");
    expect(task.attempt?.review?.reviewSettings).toEqual(used);
  });

  test("an unavailable review waits the retry-after it was given, not retrySecs", async () => {
    const reportedAt = 4_000;
    const state = await fixture({
      reviewerArgs: ["unavailable-retry", "--model", "primary"],
      retrySecs: 120,
      modelErrorReportedAt: reportedAt,
    });
    await verify(state);
    const clock = 10_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      const first = await review(state, "review-retry-after");
      expect(first.result).toBe("unavailable");
      // The report was six seconds before this step read it.
      expect(first.data?.retryAt).toBe(reportedAt + 60_000);
      const task = await taskOf(state);
      expect(task.attempt?.review?.retryAt).toBe(reportedAt + 60_000);
      expect(task.retryAt).toBe(reportedAt + 60_000);
      expect(state.reviewer.calls).toHaveLength(1);
    } finally {
      restoreHooks();
    }
  }, 30_000);

  test("no fallback and a 429 wait for retrySecs, then run the review only", async () => {
    const state = await fixture({
      reviewerArgs: ["429-once", "--model", "primary"],
      retrySecs: 120,
    });
    await verify(state);
    let clock = 10_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      const first = await review(state, "review-wait");
      expect(first.result).toBe("unavailable");
      expect(first.data?.retryAt).toBe(130_000);
      expect(state.reviewer.calls).toHaveLength(1);

      let task = await taskOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.attempt?.review?.decision).toBe("unavailable");
      expect(task.attempt?.review?.retryAt).toBe(130_000);
      expect(task.retryAt).toBe(130_000);
      expect(task.attempt?.reviews).toBe(0);
      expect(task.reworkStreak).toBeUndefined();

      // Before the clock moves the step asks no model again.
      clock = 129_999;
      const early = await review(state, "review-wait");
      expect(early.result).toBe("unavailable");
      expect(state.reviewer.calls).toHaveLength(1);

      // The wait lets the flow continue at the recorded time.
      clock = 130_000;
      const due = await state.registry.runStep("dev/review_due", {}, {
        runId: "review-wait",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(due.result).toBe("ready");

      const second = await review(state, "review-wait");
      expect(second.result).toBe("pass");
      expect(state.reviewer.calls).toHaveLength(2);
      task = await taskOf(state);
      expect(task.attempt?.review?.decision).toBe("passed");
      expect(task.attempt?.reviews).toBe(1);
      expect(task.attempt?.number).toBe(1);
      expect(task.attempt?.review?.runs?.[1]?.reason).toBe("retry");
      expect(task.reworkStreak).toBe(0);
      expect(task.retryAt ?? null).toBeNull();
    } finally {
      restoreHooks();
    }
  });

  test("a list of fallbacks is tried in order until one writes the report", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: [
        { use: "fake-reviewer/agent", args: ["unavailable", "--model", "first"] },
        { use: "fake-reviewer/agent", args: ["none", "--model", "second"] },
      ],
    });
    await verify(state);
    const result = await review(state, "review-fallback-list");
    expect(result.result).toBe("pass");
    expect(result.data?.model).toBe("second");
    const message = String(result.data?.message);
    expect(message).toContain("primary was unavailable");
    expect(message).toContain("fallback first was unavailable");
    expect(message).toContain("fallback[1] second reviewed");
    expect(state.reviewer.calls.map((call) => call.args)).toEqual([
      ["unavailable", "--model", "primary"],
      ["unavailable", "--model", "first"],
      ["none", "--model", "second"],
    ]);
    const used = result.data?.reviewSettings as ReviewSettingsUsed;
    expect(used.args).toEqual(["none", "--model", "second"]);
  });

  test("a fallback that fails without a report passes to the next one", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: [
        { use: "fake-reviewer/agent", args: ["not-429", "--model", "first"] },
        { use: "fake-reviewer/agent", args: ["none", "--model", "second"] },
      ],
    });
    await verify(state);
    const result = await review(state, "review-fallback-list-failed");
    expect(result.result).toBe("pass");
    expect(String(result.data?.message)).toContain("fallback[1] second reviewed");
  }, 30_000);

  test("a fallback that times out twice passes to the next one", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: [
        { use: "fake-reviewer/agent", args: ["timeout", "--model", "first"] },
        { use: "fake-reviewer/agent", args: ["none", "--model", "second"] },
      ],
    });
    await verify(state);
    const result = await review(state, "review-fallback-list-timeout");
    expect(result.result).toBe("pass");
    expect(String(result.data?.message)).toContain("fallback first timed out");
    expect(String(result.data?.message)).toContain("fallback[1] second reviewed");
    expect(state.reviewer.calls.map((call) => call.args[2])).toEqual([
      "primary",
      "first",
      "first",
      "second",
    ]);
  }, 30_000);

  test("every fallback of a list failing without a report ends the review, naming each reason", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: [
        { use: "fake-reviewer/agent", args: ["not-429", "--model", "first"] },
        { use: "fake-reviewer/agent", args: ["not-429", "--model", "second"] },
      ],
    });
    await verify(state);
    const result = await review(state, "review-fallback-list-all-failed");
    expect(result.result).toBe("failed");
    const message = String(result.data?.message);
    expect(message).toContain("primary was unavailable");
    expect(message).toContain("fallback first");
    expect(message).toContain("fallback[1] second");
    expect(state.reviewer.calls.map((call) => call.args[2])).toEqual([
      "primary",
      "first",
      "first",
      "second",
      "second",
    ]);
  }, 30_000);

  test("every fallback of a list failing waits, naming each reason", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: [
        { use: "fake-reviewer/agent", args: ["unavailable", "--model", "first"] },
        { use: "fake-reviewer/agent", args: ["unavailable", "--model", "second"] },
      ],
      retrySecs: 30,
    });
    await verify(state);
    const restoreHooks = useHooks({ now: () => 5_000 });
    let result: PluginStepResult;
    try {
      result = await review(state, "review-fallback-list-all");
    } finally {
      restoreHooks();
    }
    expect(result.result).toBe("unavailable");
    expect(state.reviewer.calls).toHaveLength(3);
    const message = String(result.data?.message);
    expect(message).toContain("primary was unavailable");
    expect(message).toContain("fallback first was unavailable");
    expect(message).toContain("fallback[1] second was unavailable");
    const task = await taskOf(state);
    expect(task.attempt?.review?.decision).toBe("unavailable");
  });

  test("a fallback that is also unavailable waits without a rework", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["unavailable", "--model", "fallback"],
      },
      retrySecs: 30,
    });
    await verify(state);
    let clock = 5_000;
    const restoreHooks = useHooks({ now: () => clock });
    let result: PluginStepResult;
    try {
      result = await review(state, "review-both-unavailable");
    } finally {
      restoreHooks();
    }
    expect(result.result).toBe("unavailable");
    expect(state.reviewer.calls).toHaveLength(2);
    const task = await taskOf(state);
    expect(task.attempt?.review?.decision).toBe("unavailable");
    expect(task.attempt?.review?.retryAt).toBe(35_000);
    expect(task.retryAt).toBe(35_000);
    expect(task.attempt?.review?.runs?.map((run) => run.outcome)).toEqual([
      "unavailable",
      "unavailable",
    ]);
    expect(task.attempt?.reviews).toBe(0);
    expect(task.reworkStreak).toBeUndefined();
  });

  test("a retry after the wait does not use the fallback a second time", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["unavailable", "--model", "fallback"],
      },
      retrySecs: 30,
    });
    await verify(state);
    let clock = 5_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      const first = await review(state, "review-fallback-once");
      expect(first.result).toBe("unavailable");
      expect(state.reviewer.calls).toHaveLength(2);

      // The recorded retry time has come, so the same round starts again.
      clock = 35_000;
      const second = await review(state, "review-fallback-once");
      expect(second.result).toBe("unavailable");
      // The primary ran again; the round's one fallback was already used.
      expect(state.reviewer.calls.map((call) => call.args)).toEqual([
        ["unavailable", "--model", "primary"],
        ["unavailable", "--model", "fallback"],
        ["unavailable", "--model", "primary"],
      ]);
      const task = await taskOf(state);
      expect(task.attempt?.review?.runs?.map((run) => run.role)).toEqual([
        "primary",
        "fallback",
        "primary",
      ]);
      expect(task.attempt?.reviews).toBe(0);
      // The second wait is double the first (30s, then 60s).
      expect(task.attempt?.review?.retryAt).toBe(95_000);
    } finally {
      restoreHooks();
    }
  });

  test("a retry longer than the step timeout waits in pieces and reruns only when due", async () => {
    const state = await fixture({
      reviewerArgs: ["429-once", "--model", "primary"],
      retrySecs: 4 * 60 * 60,
    });
    await verify(state);
    let clock = 5_000;
    const waits: number[] = [];
    const restoreHooks = useHooks({
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
        return true;
      },
    });
    try {
      const first = await review(state, "review-long-wait");
      expect(first.result).toBe("unavailable");
      const retryAt = first.data?.retryAt as number;
      expect(retryAt).toBe(5_000 + 4 * 60 * 60 * 1000);

      let due = await reviewDue(state, "review-long-wait");
      expect(due.result).toBe("ready");
      // One run asks for less than its step timeout, so the wait survives.
      expect(waits[0]).toBe(REVIEW_WAIT_CHUNK_MS);
      expect(waits[0]).toBeLessThan(STEP_TIMEOUT_SECS * 1000);
      expect(due.data?.at as number).toBeLessThan(retryAt);

      while ((due.data?.at as number) < retryAt) {
        // The early piece ends in a replayed round, never a model call.
        const replayed = await review(state, "review-long-wait");
        expect(replayed.result).toBe("unavailable");
        expect(state.reviewer.calls).toHaveLength(1);
        due = await reviewDue(state, "review-long-wait");
      }
      expect(due.data?.at).toBe(retryAt);

      const retried = await review(state, "review-long-wait");
      expect(retried.result).toBe("pass");
      expect(state.reviewer.calls).toHaveLength(2);
      expect((await taskOf(state)).attempt?.number).toBe(1);
    } finally {
      restoreHooks();
    }
  });

  test("a timeout runs once more with the same arguments and then succeeds", async () => {
    const state = await fixture({
      reviewerArgs: ["timeout-once", "--model", "primary"],
    });
    await verify(state);
    const result = await review(state, "review-timeout-once");
    expect(result.result).toBe("pass");
    expect(String(result.data?.message)).toContain("timed out");
    expect(state.reviewer.calls.map((call) => call.args)).toEqual([
      ["timeout-once", "--model", "primary"],
      ["timeout-once", "--model", "primary"],
    ]);
    const task = await taskOf(state);
    expect(task.attempt?.review?.decision).toBe("passed");
    expect(task.attempt?.review?.runs?.map((run) => run.outcome)).toEqual([
      "timed_out",
      "report",
    ]);
    expect(task.attempt?.review?.runs?.[1]?.reason).toBe("retry");
  });

  test("a second timeout waits for a person with the note", async () => {
    const state = await fixture({
      reviewerArgs: ["timeout", "--model", "primary"],
    });
    await verify(state);
    const result = await review(state, "review-timeout-twice");
    expect(result.result).toBe("timed_out");
    expect(result.data?.message).toBe("review timed out twice");
    expect(state.reviewer.calls).toHaveLength(2);
    const task = await taskOf(state);
    expect(task.phase).toBe("waiting");
    expect(task.waitKind).toBe("review-timeout");
    expect(task.attempt?.review?.decision).toBe("timed_out");
    expect(task.attempt?.review?.message).toBe("review timed out twice");
    expect(task.attempt?.reviews).toBe(1);
    expect(task.reworkStreak).toBeUndefined();
  });
  test("a new attempt starts a fresh review round", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
    });
    await verify(state);
    const first = await review(state, "review-attempt-1");
    expect(first.result).toBe("unavailable");
    expect(state.reviewer.calls).toHaveLength(1);

    const prepared = await state.registry.runStep("dev/worktree", {}, {
      runId: "worktree-2",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(prepared.result).toBe("ready");
    await verify(state, "verify-2");
    const second = await review(state, "review-attempt-2");
    expect(second.result).toBe("unavailable");
    expect(state.reviewer.calls).toHaveLength(2);
    const task = await taskOf(state);
    expect(task.attempt?.number).toBe(2);
    expect(task.attempt?.reviews).toBe(0);
    expect(task.attempt?.reviewRuns).toHaveLength(1);
    expect(task.attempt?.reviewRuns?.[0]?.attempt).toBe(2);
  }, 30_000);
});

/**
 * The real radian harness plugin. The dev package does not depend on it, so
 * the test loads it by path instead of adding a package dependency for one test.
 */
async function loadRadianHarness(): Promise<ReturnType<typeof definePlugin>> {
  const path = fileURLToPath(
    new URL("../../../harness/radian/src/index.ts", import.meta.url),
  );
  const loaded: unknown = await import(path);
  const make =
    typeof loaded === "object" && loaded !== null && "createRadianHarnessPlugin" in loaded
      ? loaded.createRadianHarnessPlugin
      : undefined;
  if (typeof make !== "function") throw new Error("no radian harness plugin");
  return make() as ReturnType<typeof definePlugin>;
}

describe("dev/review hardening", () => {
  test("a 429 only in a stderr line or a number is not unavailable", async () => {
    const state = await fixture({
      reviewerArgs: ["not-429"],
      fallback: { use: "fake-reviewer/agent", args: ["none"] },
    });
    await verify(state);
    const result = await review(state, "review-not-429");
    expect(result.result).toBe("failed");
    // No fallback was tried: the failure is not an unavailable model. A run
    // that failed without a report is tried once more, like a missing report.
    expect(state.reviewer.calls).toHaveLength(2);
    expect(
      (await taskOf(state)).attempt?.review?.runs?.map((run) => run.role),
    ).toEqual(["primary", "primary"]);
  }, 30_000);

  test("a usage limit reported as a model error falls back", async () => {
    const state = await fixture({
      reviewerArgs: ["usage-limit", "--model", "primary"],
      fallback: { use: "fake-reviewer/agent", args: ["none"] },
    });
    await verify(state);
    const result = await review(state, "review-usage-limit");
    expect(result.result).toBe("pass");
    expect(state.reviewer.calls).toHaveLength(2);
  }, 30_000);

  test("a usage limit with no fallback waits for a person instead of retrying", async () => {
    const state = await fixture({
      reviewerArgs: ["usage-limit", "--model", "primary"],
      retrySecs: 120,
    });
    await verify(state);
    const clock = 10_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      const result = await review(state, "review-usage-limit-person");
      expect(result.result).toBe("exhausted");
      expect(state.reviewer.calls).toHaveLength(1);
      const task = await taskOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.attempt?.review?.decision).toBe("unavailable");
      expect(task.attempt?.review?.reason).toBe("exhausted");
      expect(task.attempt?.review?.retryAt ?? null).toBeNull();
      expect(task.retryAt ?? null).toBeNull();
      const message = String(result.data?.message);
      expect(message).toContain("the usage limit is reached");
      expect(message).toContain(new Date(clock + 3_600_000).toISOString());
    } finally {
      restoreHooks();
    }
  }, 30_000);

  test("a usage limit's reset time is counted from when the model reported it", async () => {
    const reportedAt = 1_000;
    const state = await fixture({
      reviewerArgs: ["usage-limit", "--model", "primary"],
      retrySecs: 120,
      modelErrorReportedAt: reportedAt,
    });
    await verify(state);
    const restoreHooks = useHooks({ now: () => 10_000 });
    try {
      const result = await review(state, "review-usage-limit-reported");
      expect(result.result).toBe("exhausted");
      expect(String(result.data?.message)).toContain(
        new Date(reportedAt + 3_600_000).toISOString(),
      );
    } finally {
      restoreHooks();
    }
  }, 30_000);

  for (const mode of ["report-then-exit", "report-then-wall"]) {
    test(`a valid report from a reviewer that then failed (${mode}) is used and kept`, async () => {
      const state = await fixture({ reviewerArgs: [mode] });
      await verify(state);
      const result = await review(state, `review-${mode}`);
      expect(result.result).toBe("pass");
      expect(state.reviewer.calls).toHaveLength(1);
      const path = state.reviewer.calls[0]?.resultPath ?? "";
      expect(existsSync(path)).toBe(true);
      const task = await taskOf(state);
      expect(task.attempt?.review?.runs?.[0]?.outcome).toBe("report");
    });
  }

  test("a radian Result with a model_error makes the real harness report unavailable", async () => {
    const state = await fixture({
      reviewerArgs: [],
      fallback: { use: "fake-reviewer/agent", args: ["none", "--model", "fallback"] },
    });
    // Point the reviewer at the real radian harness, run against a fake radian.
    const bin = join(state.root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "radian"),
      [
        "#!/usr/bin/env bun",
        'import { createInterface } from "node:readline";',
        'const lines = createInterface({ input: process.stdin });',
        'function send(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }',
        'lines.on("line", (line) => {',
        "  const message = JSON.parse(line);",
        '  if (message.method === "initialize") send({ jsonrpc: "2.0", id: message.id, result: { agentCapabilities: { loadSession: true } } });',
        '  else if (message.method === "session/new") send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s" } });',
        '  else if (message.method === "session/prompt") send({',
        '    jsonrpc: "2.0", id: message.id,',
        '    result: { stopReason: "refusal", _meta: { radian: {',
        '      cost: null, text: "", metrics: {},',
        '      error: "the service is unavailable (429) retry after 30s",',
        "    } } },",
        "  });",
        "});",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "radian"), 0o755);
    const previous = process.env.PATH;
    process.env.PATH = `${bin}:${previous ?? ""}`;
    const path = join(state.remote.repository, ".operad", "dev.json");
    const settings = JSON.parse(readFileSync(path, "utf8")) as {
      reviewer: Record<string, unknown>;
    };
    settings.reviewer.use = "radian/agent";
    writeFileSync(path, JSON.stringify(settings));
    const written = await taskOf(state);
    await state.store.put(
      "task",
      state.taskKey,
      {
        ...written,
        ...(written.attempt === undefined
          ? {}
          : { attempt: { ...written.attempt, settingsText: JSON.stringify(settings) } }),
      },
      "test",
    );
    const registry = new PluginRegistry(
      [
        createChatPlugin(), createDevPlugin(),
        createShellPlugin(),
        await loadRadianHarness(),
        state.reviewer.plugin,
      ],
      { home: state.root, cwd: state.remote.repository, store: state.store },
    );
    try {
      await verify(state);
      const result = await registry.runStep("dev/review", {}, {
        runId: "review-radian",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(result.result).toBe("pass");
      expect(state.reviewer.calls).toHaveLength(1);
      const task = await taskOf(state);
      expect(task.attempt?.review?.runs?.map((run) => run.outcome)).toEqual([
        "unavailable",
        "report",
      ]);
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("reverify starts review round 1 again and asks the reviewer", async () => {
    const state = await fixture({ reviewerArgs: ["major"], maxAutoRework: 5 });
    await verify(state);
    const first = await review(state, "review-reverify");
    expect(first.result).toBe("fail");
    expect(state.reviewer.calls).toHaveLength(1);

    await setTaskPhase(state.store, state.taskKey, "waiting");
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin()], {
      home: state.root,
      cwd: state.remote.repository,
      store: state.store,
      onAnswer: async () => {},
    });
    await registry.runAction("dev/reverify", {}, {
      object: await state.store.get("task", state.taskKey) as never,
      runId: "review-reverify",
      actor: { via: "test", id: "lead" },
    });
    const cleared = await taskOf(state);
    expect(cleared.attempt?.reviewRuns).toEqual([]);
    expect(cleared.attempt?.reviewPending).toBeNull();

    await verify(state, "verify-again");
    const second = await review(state, "review-reverify");
    expect(second.result).toBe("fail");
    expect(second.data?.replayed).toBeUndefined();
    expect(state.reviewer.calls).toHaveLength(2);
    const task = await taskOf(state);
    expect(task.attempt?.review?.runs).toHaveLength(1);
  });

  test("an unavailable model waits at most MAX_REVIEW_WAITS times, across a restart", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      retrySecs: 120,
    });
    await verify(state);
    let clock = 1_000_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      let registry = state.registry;
      // Real model calls are slow under load, and a test that outlives its
      // timeout keeps running beside the next one. So the first waits are
      // real and the middle ones are written into the task as the facts
      // they would have left; the last waits and the end are real again.
      const REAL_WAITS = 1;
      const SEEDED_WAITS = MAX_REVIEW_WAITS - 2 * REAL_WAITS;
      let seeded = 0;
      let restarted = false;
      for (let wait = 1; wait <= MAX_REVIEW_WAITS; wait += 1) {
        if (wait === REAL_WAITS + 1) {
          const task = await taskOf(state);
          const attempt = task.attempt;
          const review = attempt?.review;
          const unavailable = attempt?.reviewRuns?.[0];
          if (attempt === undefined || review === undefined || review === null || unavailable === undefined) {
            throw new Error("the waiting round left no run to copy");
          }
          const more = Array.from({ length: SEEDED_WAITS }, () => unavailable);
          await state.store.put("task", state.taskKey, {
            ...task,
            attempt: {
              ...attempt,
              reviewRuns: [...(attempt.reviewRuns ?? []), ...more],
              review: { ...review, runs: [...(review.runs ?? []), ...more] },
            },
          }, "test:seed-waits");
          seeded = SEEDED_WAITS;
          wait += SEEDED_WAITS;
          clock += 30 * 60_000 * SEEDED_WAITS;
        }
        if (!restarted && wait >= MAX_REVIEW_WAITS - 1) {
          restarted = true;
          // A restart: a new registry reads the count from the task's facts.
          registry = new PluginRegistry(
            [createChatPlugin(), createDevPlugin(), createShellPlugin(), state.reviewer.plugin],
            { home: state.root, cwd: state.remote.repository, store: state.store },
          );
        }
        const result = await registry.runStep("dev/review", {}, {
          runId: "review-exhaust",
          object: { type: "task", id: state.taskKey, data: {} },
        });
        expect(result.result).toBe("unavailable");
        clock += 30 * 60_000;
      }
      expect(state.reviewer.calls).toHaveLength(MAX_REVIEW_WAITS - seeded);
      const last = await registry.runStep("dev/review", {}, {
        runId: "review-exhaust",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(last.result).toBe("exhausted");
      expect(String(last.data?.message)).toContain(
        "review did not finish (model unavailable)",
      );
      expect(state.reviewer.calls).toHaveLength(MAX_REVIEW_WAITS - seeded + 1);
      const task = await taskOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.retryAt ?? null).toBeNull();
      expect(task.reworkStreak ?? 0).toBe(0);

      // A replay of the stopped round reads it back and asks no model.
      const replay = await registry.runStep("dev/review", {}, {
        runId: "review-exhaust",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(replay.result).toBe("exhausted");
      expect(state.reviewer.calls).toHaveLength(MAX_REVIEW_WAITS - seeded + 1);
    } finally {
      restoreHooks();
    }
  }, 60_000);

  test("each further wait of an unavailable model doubles", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      retrySecs: 120,
    });
    await verify(state);
    let clock = 10_000;
    const restoreHooks = useHooks({ now: () => clock });
    try {
      const first = await review(state, "review-double");
      expect(first.data?.retryAt).toBe(10_000 + 120_000);
      clock = 130_000;
      const second = await review(state, "review-double");
      expect(second.result).toBe("unavailable");
      expect(second.data?.retryAt).toBe(130_000 + 240_000);
    } finally {
      restoreHooks();
    }
  }, 60_000);

  test("runs that cannot fit in the step deadline are skipped and a person decides", async () => {
    const state = await fixture({
      reviewerArgs: ["unavailable", "--model", "primary"],
      reviewerTimeoutSecs: 3600,
      fallback: {
        use: "fake-reviewer/agent",
        args: ["timeout", "--model", "fallback"],
      },
    });
    await verify(state);
    let clock = 1_000_000;
    // Each run of this test's reviewer uses its whole hour. Only its own
    // calls count: a review of an earlier test that outlived its timeout
    // reaches the same shared hook and must not move this clock.
    let seen = 0;
    const restoreHooks = useHooks({
      now: () => clock,
      afterCall: () => {
        if (state.reviewer.calls.length === seen) return;
        seen = state.reviewer.calls.length;
        clock += 3_600_000;
      },
      // A call of another test's review reaches the same hook while this
      // review runs: no time passes for this test.
      beforeRun: () => {
        reviewTestHooks.afterCall?.({ role: "primary", reason: "initial" });
      },
    });
    try {
      const result = await review(state, "review-out-of-time");
      expect(result.result).toBe("out_of_time");
      // primary (unavailable), fallback (timed out); the retry would pass 3 h.
      expect(state.reviewer.calls).toHaveLength(2);
      expect(String(result.data?.message)).toContain(
        "review did not finish (out of time)",
      );
      const task = await taskOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.attempt?.reviews).toBe(1);
      expect(task.reworkStreak ?? 0).toBe(0);
    } finally {
      restoreHooks();
    }
  });
});

describe("review test hooks", () => {
  test("a test that ends late removes only the hooks it installed", () => {
    const early = (): number => 1;
    const late = (): number => 2;
    const removeEarly = useHooks({ now: early });
    const removeLate = useHooks({ now: late });
    removeEarly();
    expect(reviewTestHooks.now).toBe(late);
    removeLate();
    expect(reviewTestHooks.now).toBeUndefined();
  });
});

describe("dev/review crash recovery", () => {
  interface CrashCase {
    readonly crash:
      | "after-first-result"
      | "during-fallback"
      | "after-first-saved"
      | "before-copy";
    readonly reviewerArgs: readonly string[];
    readonly fallback?: {
      readonly use: string;
      readonly args: readonly string[];
    };
    /** Model calls the resumed process makes. */
    readonly resumedCalls: number;
    /** The arguments of those calls, in order. */
    readonly resumedArgs?: (readonly string[])[];
    /** Lines the call log holds after both processes. */
    readonly totalCalls: number;
    /** The roles of the runs the resumed round records. */
    readonly roles: ("primary" | "fallback")[];
  }

  async function crashReview(options: CrashCase) {
    const callLog = join(await tempRoot(), "review-calls");
    const state = await fixture({
      reviewerArgs: options.reviewerArgs,
      ...(options.fallback === undefined ? {} : { fallback: options.fallback }),
      callLog,
    });
    await verify(state);
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        REVIEW_CRASH_CHILD,
        state.store.root,
        state.remote.repository,
        state.taskKey,
        "review-crash",
        options.crash,
        callLog,
      ],
      // Not the repository: it lives under the temp directory, and bun reads
      // every entry of each directory above its working directory while it
      // starts. A temp directory with a million entries (a machine where other
      // programs leave theirs there) made the child take 5 to 10 s to start,
      // and three gates at once pushed the test past 30 s. The child gets the
      // repository as an argument and gives it to the registry itself.
      cwd: dirname(REVIEW_CRASH_CHILD),
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");

    // The parent opens the store again and runs the same round in a new
    // process, as serve would after a crash.
    const store = new SqlitePluginStore({ root: state.store.root });
    const reviewer = fakeReviewer({ callLog });
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin(), reviewer.plugin], {
      home: state.root,
      cwd: state.remote.repository,
      store,
    });
    const resumed = await registry.runStep("dev/review", {}, {
      runId: "review-crash",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(resumed.result).toBe("pass");
    expect(reviewer.calls).toHaveLength(options.resumedCalls);
    if (options.resumedArgs !== undefined) {
      expect(reviewer.calls.map((call) => call.args)).toEqual(
        options.resumedArgs,
      );
    }
    expect(readFileSync(callLog, "utf8").trim().split("\n")).toHaveLength(
      options.totalCalls,
    );

    const object = await store.get("task", state.taskKey);
    if (object === undefined) throw new Error("task disappeared");
    const task = taskData(object.data);
    expect(task.attempt?.number).toBe(1);
    expect(task.attempt?.reviews).toBe(1);
    expect(task.attempt?.review?.decision).toBe("passed");
    expect(task.attempt?.reviewPending ?? null).toBeNull();
    expect(task.attempt?.review?.runs?.map((run) => run.role)).toEqual(
      options.roles,
    );
  }

  test("a crash after the first result reuses it instead of asking again", async () => {
    await crashReview({
      crash: "after-first-result",
      reviewerArgs: ["none", "--model", "primary"],
      resumedCalls: 0,
      totalCalls: 1,
      roles: ["primary"],
    });
  });

  test("a crash after an unavailable first result resumes on the fallback", async () => {
    await crashReview({
      crash: "after-first-result",
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["none", "--model", "fallback"],
      },
      resumedCalls: 1,
      resumedArgs: [["none", "--model", "fallback"]],
      totalCalls: 2,
      roles: ["primary", "fallback"],
    });
  });

  test("a crash during the fallback reads its result back", async () => {
    await crashReview({
      crash: "during-fallback",
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["none", "--model", "fallback"],
      },
      resumedCalls: 0,
      totalCalls: 2,
      roles: ["primary", "fallback"],
    });
  });

  test("a crash after the first run was saved resumes on the fallback", async () => {
    await crashReview({
      crash: "after-first-saved",
      reviewerArgs: ["unavailable", "--model", "primary"],
      fallback: {
        use: "fake-reviewer/agent",
        args: ["none", "--model", "fallback"],
      },
      resumedCalls: 1,
      resumedArgs: [["none", "--model", "fallback"]],
      totalCalls: 2,
      roles: ["primary", "fallback"],
    });
  });
});

describe("dev/review crash before the store copy", () => {
  test("a crash after the report was written and before its copy resumes by copying it", async () => {
    const callLog = join(await tempRoot(), "review-calls");
    const state = await fixture({ reviewerArgs: ["none"], callLog });
    await verify(state);
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        REVIEW_CRASH_CHILD,
        state.store.root,
        state.remote.repository,
        state.taskKey,
        "review-crash",
        "before-copy",
        callLog,
      ],
      cwd: dirname(REVIEW_CRASH_CHILD),
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    const stored = join(
      state.store.root,
      "dev",
      "reviews",
      "review-crash",
      `${state.taskId}-attempt-1-review-1.json`,
    );
    expect(existsSync(stored)).toBe(false);

    const store = new SqlitePluginStore({ root: state.store.root });
    const reviewer = fakeReviewer({ callLog });
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin(), reviewer.plugin], {
      home: state.root,
      cwd: state.remote.repository,
      store,
    });
    const resumed = await registry.runStep("dev/review", {}, {
      runId: "review-crash",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(resumed.result).toBe("pass");
    expect(reviewer.calls).toHaveLength(0);
    expect(readFileSync(callLog, "utf8").trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(readFileSync(stored, "utf8"))).toEqual({
      findings: [],
      verified: ["the diff"],
      sha: (await taskOf(state)).attempt?.verified,
    });
  });
});

describe("dev/review report in the workspace", () => {
  async function gatePathOf(state: Fixture): Promise<string> {
    const settings: DevSettings = await readDevSettings(state.remote.repository);
    return gateWorktreePath(state.remote.repository, settings, state.taskId);
  }

  test("a reviewer that can only write inside its cwd passes, and dev keeps the store copy", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const gate = await gatePathOf(state);
    const result = await review(state);
    expect(result.result).toBe("pass");
    const path = state.reviewer.calls[0]?.resultPath ?? "";
    expect(path.startsWith(join(gate, ".operad", "review") + "/")).toBe(true);
    expect(path).toContain("review-run-attempt-1-review-1-try-0.json");
    expect(state.reviewer.calls[0]?.prompt).toContain(path);
    const stored = join(
      state.store.root,
      "dev",
      "reviews",
      "review-run",
      `${state.taskId}-attempt-1-review-1.json`,
    );
    expect(readFileSync(stored, "utf8")).toBe(readFileSync(path, "utf8"));
    // Dev never deletes the workspace report.
    expect(existsSync(path)).toBe(true);
  });

  test("tracked and untracked files under .operad/review survive a review with a retry", async () => {
    const state = await fixture({
      reviewerArgs: ["invalid-then-valid"],
      commit: false,
    });
    mkdirSync(join(state.worktree, ".operad", "review"), { recursive: true });
    await commitIn(state.worktree, "code.txt", "line\n", "add code");
    await commitIn(
      state.worktree,
      join(".operad", "review", "x.json"),
      "tracked bytes\n",
      "track a report-shaped file",
    );
    await verify(state);
    const gate = await gatePathOf(state);
    reviewTestHooks.beforeRun = () => {
      writeFileSync(join(gate, ".operad", "review", "y.json"), "untracked bytes\n");
    };
    try {
      const result = await review(state);
      expect(result.result).toBe("pass");
    } finally {
      delete reviewTestHooks.beforeRun;
    }
    expect(state.reviewer.calls).toHaveLength(2);
    expect(readFileSync(join(gate, ".operad", "review", "x.json"), "utf8")).toBe(
      "tracked bytes\n",
    );
    expect(readFileSync(join(gate, ".operad", "review", "y.json"), "utf8")).toBe(
      "untracked bytes\n",
    );
  });

  for (const shape of ["operad", "review", "report"] as const) {
    test(`a symlinked ${shape} is not followed and the review fails with the reason`, async () => {
      const state = await fixture({ reviewerArgs: ["none"] });
      await verify(state);
      const gate = await gatePathOf(state);
      const outside = tempRootSync("operad-outside-");
      const target = shape === "report" ? join(outside, "file.json") : outside;
      if (shape === "report") writeFileSync(target, "outside\n");
      reviewTestHooks.beforeRun = () => {
        rmSync(join(gate, ".operad"), { recursive: true, force: true });
        if (shape === "operad") {
          symlinkSync(outside, join(gate, ".operad"));
          return;
        }
        mkdirSync(join(gate, ".operad"));
        if (shape === "review") {
          symlinkSync(outside, join(gate, ".operad", "review"));
          return;
        }
        mkdirSync(join(gate, ".operad", "review"));
        symlinkSync(
          target,
          join(
            gate,
            ".operad",
            "review",
            "review-run-attempt-1-review-1-try-0.json",
          ),
        );
      };
      try {
        const result = await review(state);
        expect(result.result).toBe("failed");
        const message = String(result.data?.message);
        if (shape === "report") {
          expect(message).toContain("review-run-attempt-1-review-1-try-0.json");
          expect(readFileSync(target, "utf8")).toBe("outside\n");
        } else {
          expect(message).toContain(join(gate, ".operad"));
          expect(message).toContain("not a plain directory");
        }
        expect(state.reviewer.calls).toHaveLength(0);
        if (shape !== "report") {
          expect(Bun.spawnSync({ cmd: ["ls", "-A", outside] }).stdout.toString()).toBe("");
        }
        expect(lstatSync(join(gate, ".operad")).isSymbolicLink() || shape !== "operad").toBe(true);
      } finally {
        delete reviewTestHooks.beforeRun;
        rmSync(outside, { recursive: true, force: true });
      }
    });
  }

  test("a retry after an invalid report uses a new path and never reads the old file", async () => {
    const state = await fixture({ reviewerArgs: ["invalid-then-nothing"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    const [first, second] = state.reviewer.calls;
    expect(first?.resultPath).toContain("-try-0.json");
    expect(second?.resultPath).toContain("-try-1.json");
    // The old invalid file is still there, untouched, and was not read: the
    // second call is a missing file, not another invalid one.
    expect(readFileSync(first?.resultPath ?? "", "utf8")).toBe("this is not JSON\n");
    const task = await taskOf(state);
    expect(task.attempt?.review?.runs?.map((run) => run.outcome)).toEqual([
      "invalid",
      "no_report",
    ]);
  });

  test("a failed store write fails the step and leaves the workspace report", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const stored = join(
      state.store.root,
      "dev",
      "reviews",
      "review-run",
      `${state.taskId}-attempt-1-review-1.json`,
    );
    reviewTestHooks.beforeRun = () => {
      mkdirSync(stored, { recursive: true });
    };
    try {
      const result = await review(state);
      expect(result.result).toBe("failed");
      expect(String(result.data?.message)).toContain("cannot write the review record");
      expect(state.reviewer.calls).toHaveLength(1);
      expect(existsSync(state.reviewer.calls[0]?.resultPath ?? "")).toBe(true);
    } finally {
      delete reviewTestHooks.beforeRun;
    }
  });

  test("a missing report and an invalid report have different labels", async () => {
    const missing = await fixture({ reviewerArgs: ["no-write"] });
    await verify(missing);
    const none = await review(missing);
    expect(none.result).toBe("failed");
    const noneMessage = String(none.data?.message);
    expect(noneMessage).toContain("could not write the report");
    expect(noneMessage).toContain("I cannot create files there");
    expect(noneMessage).not.toContain("invalid report");
    expect(missing.reviewer.calls).toHaveLength(2);

    const invalid = await fixture({ reviewerArgs: ["invalid"] });
    await verify(invalid);
    const bad = await review(invalid);
    expect(String(bad.data?.message)).toContain("wrote an invalid report");
    expect(String(bad.data?.message)).not.toContain("could not write");
  });

  test("a folder swapped for a link while the report is read is not accepted", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const gate = await gatePathOf(state);
    const folder = join(gate, ".operad", "review");
    const outside = tempRootSync("operad-race-");
    let swapped = false;
    reviewTestHooks.afterOpen = () => {
      if (swapped) return;
      swapped = true;
      const name = readdirSync(folder)[0] ?? "";
      writeFileSync(
        join(outside, name),
        JSON.stringify({ findings: [], verified: ["outside"] }),
      );
      rmSync(folder, { recursive: true, force: true });
      symlinkSync(outside, folder);
    };
    try {
      const result = await review(state);
      expect(result.result).toBe("failed");
      const stored = join(
        state.store.root,
        "dev",
        "reviews",
        "review-run",
        `${state.taskId}-attempt-1-review-1.json`,
      );
      expect(existsSync(stored)).toBe(false);
    } finally {
      delete reviewTestHooks.afterOpen;
      rmSync(outside, { recursive: true, force: true });
    }
  });

  const TABLE: readonly (readonly [string, string, ReviewRunOutcome])[] = [
    ["done", "valid", "report"],
    ["failed", "valid", "report"],
    ["timeout", "valid", "report"],
    ["unavailable", "valid", "report"],
    ["done", "invalid", "invalid"],
    ["failed", "invalid", "invalid"],
    ["timeout", "invalid", "invalid"],
    ["unavailable", "invalid", "invalid"],
    ["done", "none", "no_report"],
    ["failed", "none", "no_report"],
    ["timeout", "none", "timed_out"],
    ["unavailable", "none", "unavailable"],
  ];
  for (const [harness, file, expected] of TABLE) {
    test(`harness ${harness} with ${file} file is ${expected}`, async () => {
      const state = await fixture({ reviewerArgs: [`table:${harness}:${file}`] });
      await verify(state);
      const result = await review(state);
      const task = await taskOf(state);
      expect(task.attempt?.review?.runs?.[0]?.outcome).toBe(expected);
      if (expected === "no_report") {
        expect(String(result.data?.message)).toContain("could not write the report");
      }
      if (expected === "invalid") {
        expect(String(result.data?.message)).toContain("wrote an invalid report");
      }
    });
  }

  test("a reviewer that exits without a report is labelled as unable to write it", async () => {
    const state = await fixture({ reviewerArgs: ["exit-no-write"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    const message = String(result.data?.message);
    expect(message).toContain("could not write the report");
    expect(message).toContain("no file tool");
    expect(state.reviewer.calls).toHaveLength(2);
    const task = await taskOf(state);
    expect(task.attempt?.review?.runs?.map((run) => run.outcome)).toEqual([
      "no_report",
      "no_report",
    ]);
  });

  test("a report found through a link swapped in after a crash is not read", async () => {
    const callLog = join(await tempRoot(), "review-calls");
    const state = await fixture({ reviewerArgs: ["none"], callLog });
    await verify(state);
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        REVIEW_CRASH_CHILD,
        state.store.root,
        state.remote.repository,
        state.taskKey,
        "review-crash",
        "before-copy",
        callLog,
      ],
      cwd: dirname(REVIEW_CRASH_CHILD),
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    const gate = await gatePathOf(state);
    const folder = join(gate, ".operad", "review");
    const name = readdirSync(folder)[0] ?? "";
    const outside = tempRootSync("operad-after-crash-");
    writeFileSync(
      join(outside, name),
      JSON.stringify({ findings: [], verified: ["outside"] }),
    );
    rmSync(folder, { recursive: true, force: true });
    symlinkSync(outside, folder);
    const stored = join(
      state.store.root,
      "dev",
      "reviews",
      "review-crash",
      `${state.taskId}-attempt-1-review-1.json`,
    );
    try {
      const store = new SqlitePluginStore({ root: state.store.root });
      const reviewer = fakeReviewer({ callLog });
      const registry = new PluginRegistry([createChatPlugin(), createDevPlugin(), reviewer.plugin], {
        home: state.root,
        cwd: state.remote.repository,
        store,
      });
      await registry.runStep("dev/review", {}, {
        runId: "review-crash",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(existsSync(stored) ? readFileSync(stored, "utf8") : "").not.toContain("outside");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a review folder swapped for a link during the call is not read through", async () => {
    const state = await fixture({ reviewerArgs: ["swap-review"] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(String(result.data?.message)).toContain("not a plain directory");
  });

  test("a report at the store path from an older prompt is read when the workspace has none", async () => {
    const state = await fixture({ reviewerArgs: ["none"] });
    await verify(state);
    const task = await taskOf(state);
    const gate = await gatePathOf(state);
    const stored = join(
      state.store.root,
      "dev",
      "reviews",
      "review-run",
      `${state.taskId}-attempt-1-review-1.json`,
    );
    mkdirSync(dirname(stored), { recursive: true });
    writeFileSync(
      stored,
      JSON.stringify({ findings: [], verified: ["old"], sha: task.attempt?.verified }),
    );
    await state.store.put("task", state.taskKey, {
      ...task,
      attempt: {
        ...(task.attempt ?? { number: 1, run: "review-run" }),
        reviewPending: {
          attempt: 1,
          round: 1,
          role: "primary",
          use: "fake-reviewer/agent",
          args: ["none"],
          model: "fake-reviewer/agent",
          reason: "initial",
          run: "review-run",
        },
      },
    }, "test:pending");
    expect(gate.length).toBeGreaterThan(0);
    const result = await review(state);
    expect(result.result).toBe("pass");
    expect(state.reviewer.calls).toHaveLength(0);
  });
});

describe("dev/rework", () => {
  test("two failures rework and the third waits for a person", async () => {
    const state = await fixture({
      commands: ["false"],
      maxAutoRework: 2,
    });

    const first = await verify(state, "verify-1");
    expect(first.result).toBe("fail");
    const one = await rework(state, "rework-1");
    expect(one.result).toBe("again");
    expect(one.data?.rework).toBe(1);
    expect(one.data?.source).toBe("verify");

    const prepared = await state.registry.runStep("dev/worktree", {}, {
      runId: "worktree-2",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(prepared.result).toBe("ready");
    const second = await verify(state, "verify-2");
    expect(second.result).toBe("fail");
    const two = await rework(state, "rework-2");
    expect(two.result).toBe("again");

    const preparedAgain = await state.registry.runStep("dev/worktree", {}, {
      runId: "worktree-3",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(preparedAgain.result).toBe("ready");
    const third = await verify(state, "verify-3");
    expect(third.result).toBe("fail");
    const three = await rework(state, "rework-3");
    expect(three.result).toBe("ask");
    expect(three.data?.rework).toBe(3);

    const task = await taskOf(state);
    expect(task.phase).toBe("waiting");
    expect(task.reworkStreak).toBe(3);
    expect(task.brief).toContain("## Rework 1 (verify)");
    expect(task.brief).toContain("## Rework 2 (verify)");
    expect(task.brief).toContain("## Rework 3 (verify)");
    expect(task.brief).toContain("The verify command failed: `false`");
    expect(task.brief).toContain("] rework 1 — verify: the verify command failed: false");
    expect(task.brief).toContain(
      "Fix them and nothing else, append commits to the branch, and do not rebase.",
    );
  });

  test("a replay of the same rework run appends and counts nothing", async () => {
    const state = await fixture({ commands: ["false"], maxAutoRework: 2 });
    await verify(state, "gate-run");
    const first = await rework(state, "rework-run");
    expect(first.result).toBe("again");
    expect(first.data?.rework).toBe(1);

    const replayed = await rework(state, "rework-run");
    expect(replayed.result).toBe("again");
    expect(replayed.data?.rework).toBe(1);
    expect(replayed.data?.replayed).toBe(true);

    const task = await taskOf(state);
    expect(task.reworkStreak).toBe(1);
    expect(task.brief.match(/## Rework 1 \(verify\)/g)).toHaveLength(1);
    expect(task.brief).not.toContain("## Rework 2");
  });

  test("a new attempt in the same flow run appends the next rework", async () => {
    const state = await fixture({ commands: ["false"], maxAutoRework: 3 });
    const run = "flow-run";
    const start = () =>
      state.registry.runStep("dev/worktree", {}, {
        runId: run,
        object: { type: "task", id: state.taskKey, data: {} },
      });
    expect((await start()).result).toBe("ready");
    await verify(state, run);
    expect((await rework(state, run)).data?.rework).toBe(1);

    expect((await start()).result).toBe("ready");
    await verify(state, run);
    const second = await rework(state, run);
    expect(second.data?.rework).toBe(2);
    expect(second.data?.replayed).toBeUndefined();

    const task = await taskOf(state);
    expect(task.reworkStreak).toBe(2);
    expect(task.brief.match(/## Rework 2 \(verify\)/g)).toHaveLength(1);
  });

  test("a review failure appends the findings at or above the fix level", async () => {
    const state = await fixture({
      reviewerArgs: ["major", "none"],
      fixLevel: "major",
      maxAutoRework: 2,
    });
    await verify(state);
    const failed = await review(state, "review-1");
    expect(failed.result).toBe("fail");
    const result = await rework(state, "rework-1");
    expect(result.result).toBe("again");
    expect(result.data?.source).toBe("review");
    const task = await taskOf(state);
    expect(task.brief).toContain("## Rework 1 (review)");
    expect(task.brief).toContain("`code.txt:2` major: a real problem — when called");
    expect(task.brief).not.toContain("minor");
    expect(task.brief).toContain(
      "] rework 1 — review: code.txt:2 major: a real problem — when called",
    );
  });
});

describe("dev/rework after two review failures in a row", () => {
  async function again(state: Fixture, n: number) {
    const prepared = await state.registry.runStep("dev/worktree", {}, {
      runId: `worktree-${n}`,
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(prepared.result).toBe("ready");
    await commitIn(state.worktree, `more-${n}.txt`, "x\n", `more ${n}`);
  }

  test("review fail, rework, review fail waits for a person with both rounds' findings", async () => {
    const state = await fixture({ reviewerArgs: ["major"], maxAutoRework: 4 });
    await verify(state, "verify-1");
    expect((await review(state, "review-1")).result).toBe("fail");
    expect((await rework(state, "rework-1")).result).toBe("again");
    await again(state, 2);
    await verify(state, "verify-2");
    expect((await review(state, "review-2")).result).toBe("fail");
    const second = await rework(state, "rework-2");
    expect(second.result).toBe("ask");
    const task = await taskOf(state);
    expect(task.phase).toBe("waiting");
    expect(task.attempt?.rework?.twice).toBe(true);
    expect(task.reworkStreak).toBe(2);
    expect(task.brief).toContain("review failed twice in a row");
    const section = task.brief.slice(task.brief.indexOf("## Rework 2 (review)"));
    expect(section.match(/code\.txt:2` major: a real problem/g)?.length).toBe(2);
  });

  test("review fail, verify fail, review fail reworks again", async () => {
    const state = await fixture({
      reviewerArgs: ["major"],
      commands: ["test ! -f more-2.txt"],
      maxAutoRework: 4,
    });
    await verify(state, "verify-1");
    expect((await review(state, "review-1")).result).toBe("fail");
    expect((await rework(state, "rework-1")).result).toBe("again");
    await again(state, 2);
    expect((await verify(state, "verify-2")).result).toBe("fail");
    expect((await rework(state, "rework-2")).result).toBe("again");
    const between = await taskOf(state);
    expect(between.reviewFailed).toBeUndefined();
    await state.registry.runStep("dev/worktree", {}, {
      runId: "worktree-3",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    await gitOrThrow(state.worktree, ["rm", "-q", "more-2.txt"]);
    await commitIn(state.worktree, "more-3.txt", "x\n", "more 3");
    expect((await verify(state, "verify-3")).result).toBe("pass");
    expect((await review(state, "review-3")).result).toBe("fail");
    const third = await rework(state, "rework-3");
    expect(third.result).toBe("again");
    expect((await taskOf(state)).attempt?.rework?.twice).toBeUndefined();
  });
});

describe("gate settings", () => {
  test("the defaults are the documented ones", () => {
    // The defaults are given, so the home of the machine that runs this adds nothing.
    const settings = validateDevSettings({}, DEFAULT_DEV_SETTINGS);
    expect(settings.gate).toEqual({ commands: [], commandTimeoutSecs: 1800 });
    expect(settings.reviewer).toEqual({
      use: "pi/agent",
      args: [],
      timeoutSecs: 600,
      fixLevel: "major",
      followups: true,
      retrySecs: 120,
      maxFileDiffBytes: 200_000,
      maxDiffBytes: 1_000_000,
    });
    expect(settings.maxAutoRework).toBe(2);
    expect(settings.integration).toEqual({ style: "merge", keyCommands: [], batch: 1 });
    expect(settings.hooks.afterMerge.join("\n")).toContain(
      'git push "$OPERAD_REMOTE" --delete "work/$OPERAD_TASK"',
    );
  });

  test("a bad setting names its field", () => {
    expect(() =>
      validateDevSettings({ gate: { commands: [""], commandTimeoutSecs: 1 } }),
    ).toThrow(/gate\.commands\[0\]/);
    expect(validateDevSettings({ gate: { stallSecs: 900 } }).gate.stallSecs).toBe(900);
    expect(validateDevSettings({}).gate.stallSecs).toBeUndefined();
    expect(() => validateDevSettings({ gate: { stallSecs: 0 } })).toThrow(
      /gate\.stallSecs/,
    );
    expect(() => validateDevSettings({ gate: { other: 1 } })).toThrow(
      /gate\.other/,
    );
    expect(() => validateDevSettings({ reviewer: { fixLevel: "high" } })).toThrow(
      /reviewer\.fixLevel/,
    );
    expect(() => validateDevSettings({ reviewer: { retrySecs: 0 } })).toThrow(
      /reviewer\.retrySecs/,
    );
    expect(() =>
      validateDevSettings({ reviewer: { fallback: { args: [] } } }),
    ).toThrow(/reviewer\.fallback\.use/);
    expect(() =>
      validateDevSettings({ reviewer: { fallback: { use: "x/agent", other: 1 } } }),
    ).toThrow(/reviewer\.fallback\.other/);
    expect(
      validateDevSettings({ reviewer: { fallback: { use: "x/agent" } } })
        .reviewer.fallback,
    ).toEqual({ use: "x/agent", args: [] });
    expect(
      validateDevSettings({
        reviewer: { fallback: [{ use: "x/agent" }, { use: "y/agent", args: ["a"] }] },
      }).reviewer.fallback,
    ).toEqual([
      { use: "x/agent", args: [] },
      { use: "y/agent", args: ["a"] },
    ]);
    expect(() => validateDevSettings({ reviewer: { fallback: [] } })).toThrow(
      /reviewer\.fallback/,
    );
    expect(() =>
      validateDevSettings({ reviewer: { fallback: [{ use: "x/agent" }, {}] } }),
    ).toThrow(/reviewer\.fallback\[1\]\.use/);
    expect(() => validateDevSettings({ maxAutoRework: -1 })).toThrow(
      /maxAutoRework/,
    );
    expect(() =>
      validateDevSettings({ integration: { style: "rebase" } }),
    ).toThrow(/integration\.style/);
    expect(() =>
      validateDevSettings({ integration: { keyCommands: [""] } }),
    ).toThrow(/integration\.keyCommands/);
    expect(() => validateDevSettings({ hooks: { afterMerge: [""] } })).toThrow(
      /hooks\.afterMerge/,
    );
    expect(() => validateDevSettings({ integration: { merge: true } })).toThrow(
      /integration\.merge/,
    );
  });
});

describe("the dev flow", () => {
  test("loads with the gate and the rework edges", async () => {
    const root = await tempRoot();
    const remote = await makeRemote(root);
    const store = storeAt(root);
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin()], {
      home: root,
      cwd: remote.repository,
      store,
    });
    const found = registry.flow("dev");
    expect(found).toBeDefined();
    const steps = found?.flow.steps ?? [];
    const nextOf = (id: string): Readonly<Record<string, string>> => {
      const step = steps.find((candidate) => candidate.id === id);
      if (step === undefined || step.kind === "end") return {};
      return step.next as Readonly<Record<string, string>>;
    };
    expect(nextOf("worktree")).toEqual({
      ready: "work",
      conflict: "work",
      blocked: "announce_blocked",
      failed: "end_failed",
      cancelled: "end_cancelled",
      interrupted: "retry_worktree",
    });
    expect(nextOf("work")).toEqual({
      done: "verify",
      nothing: "announce_nothing",
      failed: "retry_work_failed",
      unavailable: "work_retry",
      cancelled: "end_cancelled",
      interrupted: "retry_work_stopped",
      waiting: "wait_work_question",
    });
    expect(nextOf("work_retry")).toEqual({
      ready: "work",
      interrupted: "end_cancelled",
    });
    expect(nextOf("verify")).toEqual({
      pass: "review",
      fail: "rework",
      not_code: "announce_verify_not_code",
      cancelled: "end_cancelled",
    });
    expect(nextOf("review")).toEqual({
      pass: "announce_ready",
      fail: "rework",
      failed: "announce_review_failed",
      unavailable: "review_retry",
      timed_out: "wait_review_timeout",
      exhausted: "wait_review_unavailable",
      out_of_time: "wait_review_out_of_time",
      cancelled: "end_cancelled",
    });
    expect(nextOf("wait_review_unavailable")).toEqual({
      merge: "integrate",
      reject: "worktree",
      rework: "worktree",
      reverify: "reverify",
      interrupted: "end_cancelled",
    });
    expect(nextOf("wait_review_out_of_time")).toEqual({
      merge: "integrate",
      reject: "worktree",
      rework: "worktree",
      interrupted: "end_cancelled",
    });
    // The flow's visit bound is finite and equals the one the waits are sized by.
    expect(found?.flow.maxVisits).toBe(DEV_MAX_VISITS);
    expect(nextOf("review_retry")).toEqual({
      ready: "review",
      interrupted: "end_cancelled",
    });
    expect(nextOf("wait_review_timeout")).toEqual({
      merge: "integrate",
      reject: "worktree",
      rework: "worktree",
      interrupted: "end_cancelled",
    });
    expect(nextOf("rework")).toEqual({
      again: "worktree",
      ask: "announce_rework",
      cancelled: "end_cancelled",
    });
    expect(nextOf("wait")).toEqual({
      merge: "integrate",
      reject: "worktree",
      rework: "worktree",
      reverify: "reverify",
      interrupted: "end_cancelled",
    });
    expect(nextOf("integrate")).toEqual({
      merged: "cleanup",
      conflict: "worktree",
      fail: "worktree",
      failed: "announce_integrate",
      cancelled: "end_cancelled",
    });
    // Every stop that needs a person passes an announce step first.
    for (const step of steps) {
      if (!step.id.startsWith("announce_")) continue;
      expect(nextOf(step.id)).toEqual({
        done: "wait",
        interrupted: "wait",
        waiting: "wait",
        cancelled: "end_cancelled",
      });
    }
    expect(nextOf("cleanup")).toEqual({
      done: "end_done",
      cancelled: "end_cancelled",
    });
  });

  test("a review wait longer than ten pieces keeps waiting", async () => {
    const root = await tempRoot();
    const remote = await makeRemote(root);
    const store = storeAt(root);
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin()], {
      home: root,
      cwd: remote.repository,
      store,
    });
    const found = registry.flow("dev");
    if (found === undefined) throw new Error("the dev flow is missing");
    const flow = found.flow;

    // Start in the retry wait, as the flow is after an unavailable review.
    let state: KernelState = {
      ...initialState(),
      status: "running",
      started: true,
      step: "review_retry",
      stepKind: "wait",
      effect: {
        id: "review_retry:1",
        kind: "poll_check",
        step: "review_retry",
        use: null,
        params: null,
        check: "dev/review_due",
        due: null,
        replay: "safe",
      },
      effectStarted: "review_retry:1",
      visits: { review_retry: 1 },
      effects: { "review_retry:1": "outstanding" },
      lastSeq: 100,
    };

    const apply = (result: string): void => {
      const effectId = state.effect?.id;
      if (effectId === undefined) {
        throw new Error("the flow is not waiting for a step result");
      }
      const decision = decide(
        flow,
        state,
        { kind: "step_result", effectId, result },
        0,
      );
      expect(
        decision.facts.some((fact) => fact.kind === "visit_limit_reached"),
      ).toBe(false);
      state = decision.facts.reduce(evolve, state);
    };

    // Each piece is one review entry and one retry-wait entry. The engine
    // default of ten visits would end the task during the fifth piece.
    for (let piece = 0; piece < 20; piece += 1) {
      apply("ready");
      expect(state.status).toBe("running");
      expect(state.step).toBe("review");
      apply("unavailable");
      // A wait step parks the run until its check is answered again.
      expect(state.status).toBe("waiting");
      expect(state.step).toBe("review_retry");
    }
    expect(state.visits.review).toBe(20);
    expect(state.visits.review_retry).toBe(21);
  });
});

describe("dev/verify reruns only the failed tests", () => {
  // A pass on a busy machine is not counted as flaky, so these tests read a
  // quiet load of their own, never the host's.
  beforeEach(() => {
    notCodeTestHooks.load = () => ({ load1: 0, cores: 10 });
  });
  afterEach(() => {
    notCodeTestHooks.load = undefined;
  });
  const MATCH = "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$";
  const failing = (...names: string[]): string =>
    `${names.map((name) => `echo ${JSON.stringify(`(fail) ${name} [1.00ms]`)} >&2`).join("; ")}; exit 1`;
  const object = (
    run: string,
    rerun: string,
    max?: number,
  ): CheckCommand => ({
    run,
    failed: { match: MATCH, rerun, max: max ?? 10 },
  });

  test("a failed test that passes alone passes the check, is reported and counted", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [
        object(
          failing("process groups > the sentinel", "other suite > b"),
          `printf '%s\\n' {name} >> '${ran}'`,
        ),
      ],
    });
    const result = await verify(state);
    expect(result.result).toBe("pass");
    expect(readFileSync(ran, "utf8")).toBe(
      "process groups > the sentinel\nother suite > b\n",
    );
    const note =
      "passed on rerun: process groups > the sentinel; other suite > b";
    expect(result.data?.note).toBe(note);
    expect((await taskOf(state)).brief).toContain(`] ${note}`);
    const log = readFileSync(String(result.data?.log), "utf8");
    expect(log).toContain("(fail) process groups > the sentinel [1.00ms]");
    expect(log).toContain("===== rerun of failed test: process groups > the sentinel =====");
    expect(log.indexOf("(fail) other")).toBeLessThan(log.indexOf("rerun of failed test: process"));
    expect(await listRerunCounts(state.store)).toEqual([
      { name: "other suite > b", count: 1 },
      { name: "process groups > the sentinel", count: 1 },
    ]);
  });

  test("an earlier attempt's names in the run log do not stop this attempt's rerun", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [
        object(
          failing("new suite > one", "new suite > two"),
          `printf '%s\n' {name} >> '${ran}'`,
          2,
        ),
      ],
    });
    // A run's log holds every attempt. More old names than max must not be
    // mistaken for this command's failures.
    const earlier = await state.registry.runStep(
      "shell/check",
      { lines: [failing("old a", "old b", "old c")] },
      { runId: "verify-run" },
    );
    expect(earlier.result).toBe("fail");

    const result = await verify(state);
    expect(result.result).toBe("pass");
    expect(readFileSync(ran, "utf8")).toBe("new suite > one\nnew suite > two\n");
    expect(result.data?.note).toBe(
      "passed on rerun: new suite > one; new suite > two",
    );
    const text = readFileSync(String(result.data?.log), "utf8");
    expect(text).toContain("(fail) old a [1.00ms]");
    expect(text).toContain("===== rerun of failed test: new suite > one =====");
  });

  test("a test that reaches check.flakyTask is proposed in the flaky-tests plan, with no notice", async () => {
    // A pass on a busy machine never counts, so the load is a quiet one, not the host's.
    notCodeTestHooks.load = () => ({ load1: 0, cores: 10 });
    try {
      const root = await tempRoot();
      const state = await fixture({
        commands: [object(failing("a > flaky"), `echo {name} >> '${join(root, "ran")}'`)],
      });
      const first = await verify(state);
      expect(String(first.data?.note)).not.toContain("no task was proposed");
      const second = await verify(state, "verify-run-2");
      expect(second.data?.reason).toBeUndefined();
      expect(String(second.data?.note)).not.toContain("no task was proposed");
      const proposed = (await listAll(state.store, "task")).filter(
        (object) => String((object.data as { title?: unknown }).title) === "Fix the flaky test: a > flaky",
      );
      expect(proposed).toHaveLength(1);
      expect(String((proposed[0]?.data as { plan?: unknown } | undefined)?.plan)).toMatch(/-flaky-tests$/);
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });

  test("a rerun that fails fails the check", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [
        object(
          failing("a > one", "a > two"),
          `echo {name} >> '${ran}'; case {name} in *two) exit 1;; esac`,
        ),
      ],
    });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(String(result.data?.message)).toContain('"a > two" failed again');
    expect((await taskOf(state)).brief).not.toContain("passed on rerun");
    // The test that passed is still counted.
    expect(await listRerunCounts(state.store)).toEqual([{ name: "a > one", count: 1 }]);
  });

  test("no name found fails without a rerun", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [object("echo compile error >&2; exit 1", `echo {name} >> '${ran}'`)],
    });
    expect((await verify(state)).result).toBe("fail");
    expect(existsSync(ran)).toBe(false);
  });

  test("more names than max fails without a rerun", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [object(failing("a", "b", "c"), `echo {name} >> '${ran}'`, 2)],
    });
    expect((await verify(state)).result).toBe("fail");
    expect(existsSync(ran)).toBe(false);
  });

  test("a timeout does not rerun the failed tests", async () => {
    notCodeTestHooks.load = () => ({ load1: 1, cores: 10 });
    try {
      const clock = manualClock();
      const root = await tempRoot();
      const marker = join(root, "started");
      const count = join(root, "count");
      const ran = join(root, "ran");
      const state = await fixture({
        clock,
        commands: [
          object(
            `echo '(fail) t [1ms]' >&2; echo x >> '${count}'; n=$(wc -l < '${count}' | tr -d ' '); trap '' TERM; echo $$ > '${marker}'$n; sleep 30`,
            `echo {name} >> '${ran}'`,
          ),
        ],
        commandTimeoutSecs: 5,
      });
      const running = verify(state);
      await waitForFile(`${marker}1`);
      expect(clock.fireTimeouts()).toBe(1);
      await waitForFile(`${marker}2`);
      expect(clock.fireTimeouts()).toBe(1);
      expect((await running).result).toBe("not_code");
      expect(existsSync(ran)).toBe(false);
    } finally {
      notCodeTestHooks.load = undefined;
    }
  });

  test("the whole-command rerun is not used when failed is declared", async () => {
    const root = await tempRoot();
    const count = join(root, "count");
    const state = await fixture({
      commands: [object(`echo x >> '${count}'; exit 1`, "true {name}")],
    });
    expect((await verify(state)).result).toBe("fail");
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(1);
  });

  test("plain strings around an object command keep their meaning and line numbers", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const state = await fixture({
      commands: [
        "true",
        object(failing("x > y"), `echo {name} >> '${ran}'`),
        "echo last; exit 3",
      ],
    });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(result.data?.lineNumber).toBe(3);
    expect(readFileSync(ran, "utf8")).toBe("x > y\n");
  });

  test("names with quotes and regex characters reach the rerun intact", async () => {
    const root = await tempRoot();
    const names = join(root, "names");
    const patterns = join(root, "patterns");
    const name = `suite > it's "quoted" $(touch ${root}/pwned) [a.b]* \`x\``;
    writeFileSync(join(root, "out"), `(fail) ${name} [1.00ms]\n`);
    const state = await fixture({
      commands: [
        object(
          `cat '${join(root, "out")}' >&2; exit 1`,
          `printf '%s' {name} > '${names}'; printf '%s' {pattern} > '${patterns}'`,
        ),
      ],
    });
    expect((await verify(state)).result).toBe("pass");
    expect(readFileSync(names, "utf8")).toBe(name);
    expect(existsSync(join(root, "pwned"))).toBe(false);
    const pattern = readFileSync(patterns, "utf8");
    expect(pattern).toBe(anchoredPattern(name));
    expect(new RegExp(pattern).test(name.replace(" > ", " "))).toBe(true);
  });
});

describe("dev/review rework rounds", () => {
  const lines = (count: number, tag = "line") =>
    Array.from({ length: count }, (_, index) => `${tag} ${index + 1}\n`).join("");

  interface Round {
    readonly state: Fixture;
    readonly findingsFile: string;
    readonly first: Awaited<ReturnType<typeof review>>;
    readonly firstSha: string;
  }

  function writeFindings(path: string, findings: readonly unknown[]): void {
    writeFileSync(path, JSON.stringify(findings));
  }

  function finding(file: string, line: number, severity = "major") {
    return { file, line, severity, summary: `${severity} at ${file}:${line}`, trigger: "t" };
  }

  /** A task whose first review ran and reported `first`. */
  async function afterFirstReview(first: readonly unknown[]): Promise<Round> {
    const dir = await tempRoot();
    const findingsFile = join(dir, "findings.json");
    writeFindings(findingsFile, first);
    const state = await fixture({
      reviewerArgs: [`file:${findingsFile}`],
      commit: false,
      baseFiles: { "code.txt": lines(40) },
    });
    await commitIn(
      state.worktree,
      "code.txt",
      lines(40)
        .replace("line 5\n", "changed 5\n")
        .replace("line 30\n", "changed 30\n"),
      "first change",
    );
    const verified = await verify(state, "verify-1");
    const firstResult = await review(state, "review-1");
    return {
      state,
      findingsFile,
      first: firstResult,
      firstSha: verified.data?.verified as string,
    };
  }

  /** Starts the next attempt, as a rework does. */
  async function secondReview(round: Round, change: () => Promise<void>) {
    await nextAttempt(round.state);
    await change();
    await verify(round.state, "verify-2");
    return review(round.state, "review-2");
  }

  test("the first review gets the whole diff; a rework round gets the previous findings and the increment", async () => {
    const round = await afterFirstReview([finding("code.txt", 5)]);
    expect(round.first.result).toBe("fail");
    const firstPrompt = round.state.reviewer.calls[0]?.prompt ?? "";
    expect(firstPrompt).toContain("## Diff");
    expect(firstPrompt).not.toContain("## Previous review");
    writeFindings(round.findingsFile, []);
    const second = await secondReview(round, async () => {
      await commitIn(
        round.state.worktree,
        "code.txt",
        lines(40)
          .replace("line 5\n", "changed 5\n")
          .replace("line 30\n", "again 30\n"),
        "fix",
      );
    });
    expect(second.result).toBe("pass");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    const sections = prompt.split("\n").filter((line) => line.startsWith("## "));
    expect(sections).toEqual([
      "## Brief",
      "## Previous review",
      "## Commits since the previous review",
      "## Increment",
      "## Removed since the previous review",
      "## Checks already run",
      "## What to write",
    ]);
    expect(prompt).not.toContain("## Diff");
    expect(prompt).toContain(`looked at ${round.firstSha}`);
    expect(prompt).toContain("- [major] code.txt:5 major at code.txt:5");
    expect(prompt).toContain("fix");
    expect(prompt).toContain("+again 30");
    expect(prompt).not.toContain("+changed 5");
    expect(prompt).toContain("whether it is fixed or not fixed");
    expect(second.data?.message).toContain(
      "rework round: 1 previous findings, 1 fixed, 0 moved as pre-existing",
    );
    const changes = splitBrief((await taskOf(round.state)).brief).changes;
    expect(changes).toContain(
      "rework round: 1 previous findings, 1 fixed, 0 moved as pre-existing",
    );
    expect(changes.split("rework round:").length).toBe(2);
  });

  describe("settings by round", () => {
    const fix = async (round: Round): Promise<void> => {
      writeFindings(round.findingsFile, []);
      await nextAttempt(round.state);
      await commitIn(
        round.state.worktree,
        "code.txt",
        lines(40).replace("line 5\n", "changed 5\n").replace("line 30\n", "again 30\n"),
        "fix",
      );
      await verify(round.state, "verify-2");
    };
    const withFirst = async (first: Readonly<Record<string, unknown>>): Promise<Round> => {
      const dir = await tempRoot();
      const findingsFile = join(dir, "findings.json");
      writeFindings(findingsFile, [finding("code.txt", 5)]);
      const state = await fixture({
        reviewerArgs: [`file:${findingsFile}`],
        reviewerTimeoutSecs: 600,
        reviewerStallSecs: 300,
        first,
        commit: false,
        baseFiles: { "code.txt": lines(40) },
      });
      await commitIn(
        state.worktree,
        "code.txt",
        lines(40).replace("line 5\n", "changed 5\n").replace("line 30\n", "changed 30\n"),
        "first change",
      );
      const verified = await verify(state, "verify-1");
      const firstResult = await review(state, "review-1");
      return { state, findingsFile, first: firstResult, firstSha: verified.data?.verified as string };
    };

    test("the first review reads the first block; a rework round and a same-commit reverify read the default block", async () => {
      const round = await withFirst({
        args: ["cheap-first"],
        timeoutSecs: 900,
        stallSecs: 100,
      });
      const calls = round.state.reviewer.calls;
      expect(calls[0]?.args).toEqual(["cheap-first"]);
      expect(calls[0]?.wallTimeSecs).toBe(900);
      expect(calls[0]?.stallSecs).toBe(100);
      expect(round.first.data?.reviewSettings).toEqual({
        round: "first",
        use: "fake-reviewer/agent",
        args: ["cheap-first"],
        timeoutSecs: 900,
        stallSecs: 100,
        sources: { use: "default", args: "first", timeoutSecs: "first", stallSecs: "first" },
      });
      const again = await review(round.state, "review-again");
      expect(calls[1]?.args[0]).toMatch(/^file:/);
      expect(calls[1]?.wallTimeSecs).toBe(600);
      expect(calls[1]?.stallSecs).toBe(300);
      expect((again.data?.reviewSettings as { round: string }).round).toBe("rework");

      await fix(round);
      const rework = await review(round.state, "review-2");
      expect(calls[2]?.args[0]).toMatch(/^file:/);
      expect(calls[2]?.wallTimeSecs).toBe(600);
      expect(rework.data?.reworkRound).toBe(true);
      expect(rework.data?.reviewSettings).toEqual({
        round: "rework",
        use: "fake-reviewer/agent",
        args: calls[2]?.args,
        timeoutSecs: 600,
        stallSecs: 300,
        sources: { use: "default", args: "default", timeoutSecs: "default", stallSecs: "default" },
      });
    });

    test("a review whose followed commit is missing from the checkout is a later review for its settings", async () => {
      const round = await withFirst({ args: ["cheap-first"], timeoutSecs: 900, stallSecs: 100 });
      const object = await round.state.store.get("task", round.state.taskKey);
      if (object === undefined) throw new Error("task disappeared");
      const task = taskData(object.data);
      await round.state.store.put(
        "task",
        round.state.taskKey,
        {
          ...task,
          reviewHistory: (task.reviewHistory ?? []).map((entry) => ({
            ...entry,
            sha: "0123456789abcdef0123456789abcdef01234567",
          })),
        },
        "test:history",
      );
      await nextAttempt(round.state);
      await commitIn(round.state.worktree, "extra.txt", "x\n", "more");
      await verify(round.state, "verify-2");
      const result = await review(round.state, "review-2");
      const calls = round.state.reviewer.calls;
      expect(calls[1]?.args[0]).toMatch(/^file:/);
      expect(calls[1]?.wallTimeSecs).toBe(600);
      const used = result.data?.reviewSettings as ReviewSettingsUsed;
      expect(used.round).toBe("rework");
      expect(used.sources.args).toBe("default");
    });

    test("a missing first block falls back to the default block, and the report records it", async () => {
      const state = await fixture({ reviewerArgs: ["none"], reviewerTimeoutSecs: 450 });
      await verify(state);
      const result = await review(state);
      expect(state.reviewer.calls[0]?.wallTimeSecs).toBe(450);
      const used = result.data?.reviewSettings as ReviewSettingsUsed;
      expect(used.round).toBe("first");
      expect(used.sources).toEqual({
        use: "default",
        args: "default",
        timeoutSecs: "default",
        stallSecs: "default",
      });
      const recorded = (await taskOf(state)).attempt?.review;
      expect(recorded?.reviewSettings).toEqual(used);
    });
  });

  test("a review of the same commit as the previous review gets the first prompt", async () => {
    const round = await afterFirstReview([finding("code.txt", 5)]);
    await review(round.state, "review-again");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("## Diff");
    expect(prompt).not.toContain("## Previous review");
    const result = await review(round.state, "review-third");
    expect(result.data?.reworkRound).toBeUndefined();
  });

  test("lines that came only with a merge of main are not in the increment", async () => {
    const round = await afterFirstReview([]);
    await advanceMain(round.state.remote, "main.txt", "from main\n", "main moves");
    const second = await secondReview(round, async () => {
      gitOrThrow(round.state.worktree, ["fetch", "origin"]);
      gitOrThrow(round.state.worktree, [
        "-c", "user.name=t", "-c", "user.email=t@example.com",
        "merge", "--no-ff", "--no-edit", "origin/main",
      ]);
      await commitIn(round.state.worktree, "mine.txt", "mine\n", "mine");
    });
    expect(second.result).toBe("pass");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("+mine");
    expect(prompt).not.toContain("from main");
    expect(prompt).not.toContain("main.txt");
  });

  test("a rework round keeps an unfixed finding near the previous one and moves a far one with its level", async () => {
    const round = await afterFirstReview([finding("code.txt", 5)]);
    writeFindings(round.findingsFile, [
      finding("code.txt", 12), // 7 lines from the changed line 5, 7 from the previous finding
      finding("code.txt", 20), // far from both
    ]);
    const second = await secondReview(round, async () => {
      await commitIn(round.state.worktree, "extra.txt", "x\n", "more");
    });
    expect(second.result).toBe("fail");
    expect(second.data?.counted).toBe(1);
    expect(second.data?.moved).toBe(1);
    const found = second.data?.findings as readonly {
      readonly line: number;
      readonly severity: string;
      readonly pre_existing?: boolean;
    }[];
    expect(found[0]?.pre_existing).toBeUndefined();
    expect(found[1]).toMatchObject({ line: 20, severity: "major", pre_existing: true });
    expect(second.data?.message).toContain(
      "rework round: 1 previous findings, 0 fixed, 1 moved as pre-existing",
    );
  });

  test("a far critical finding and a far major one in a first review both fail", async () => {
    const dir = await tempRoot();
    const findingsFile = join(dir, "findings.json");
    writeFindings(findingsFile, [
      finding("base.txt", 50, "critical"),
      finding("base.txt", 60, "major"),
    ]);
    const state = await fixture({
      reviewerArgs: [`file:${findingsFile}`],
      baseFiles: { "base.txt": lines(100) },
    });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.counted).toBe(2);
    expect(result.data?.moved).toBe(0);
    const found = result.data?.findings as readonly {
      readonly severity: string;
      readonly pre_existing?: boolean;
    }[];
    expect(found[0]?.pre_existing).toBeUndefined();
    expect(found[1]?.pre_existing).toBeUndefined();
  });

  test("a previous sha that is not a commit in the checkout makes a first review", async () => {
    const round = await afterFirstReview([finding("code.txt", 5)]);
    const key = round.state.taskKey;
    const object = await round.state.store.get("task", key);
    if (object === undefined) throw new Error("task disappeared");
    const task = taskData(object.data);
    await round.state.store.put("task", key, {
      ...task,
      reviewHistory: (task.reviewHistory ?? []).map((entry) => ({
        ...entry,
        sha: "0123456789abcdef0123456789abcdef01234567",
      })),
    }, "test:history");
    await nextAttempt(round.state);
    await commitIn(round.state.worktree, "code.txt", lines(41), "more");
    await verify(round.state, "verify-2");
    await review(round.state, "review-2");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("## Diff");
    expect(prompt).not.toContain("## Previous review");
  });

  test("a model's own pre_existing mark is ignored", async () => {
    const dir = await tempRoot();
    const findingsFile = join(dir, "findings.json");
    writeFindings(findingsFile, [{ ...finding("code.txt", 1), pre_existing: true }]);
    const state = await fixture({ reviewerArgs: [`file:${findingsFile}`] });
    await verify(state);
    const result = await review(state);
    expect(result.result).toBe("fail");
    expect(result.data?.counted).toBe(1);
  });

  test("a rework round resumed after a crash asks with the prompt it recorded", async () => {
    const round = await afterFirstReview([finding("code.txt", 5)]);
    await nextAttempt(round.state);
    await commitIn(round.state.worktree, "code.txt", lines(41), "fix");
    await verify(round.state, "verify-2");
    const callLog = join(await tempRoot(), "calls");
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        REVIEW_CRASH_CHILD,
        round.state.store.root,
        round.state.remote.repository,
        round.state.taskKey,
        "review-crash",
        "before-run",
        callLog,
      ],
      cwd: dirname(REVIEW_CRASH_CHILD),
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    const promptFile = join(
      round.state.store.root,
      "dev",
      "reviews",
      "review-crash",
      `${round.state.taskId}-attempt-2-review-1.prompt.md`,
    );
    const recorded = readFileSync(promptFile, "utf8");
    expect(recorded).toContain("## Previous review");
    writeFileSync(promptFile, `${recorded}\nRECORDED-MARK\n`);
    const store = new SqlitePluginStore({ root: round.state.store.root });
    const reviewer = fakeReviewer({});
    const registry = new PluginRegistry([createChatPlugin(), createDevPlugin(), reviewer.plugin], {
      home: round.state.root,
      cwd: round.state.remote.repository,
      store,
    });
    await registry.runStep("dev/review", {}, {
      runId: "review-crash",
      object: { type: "task", id: round.state.taskKey, data: {} },
    });
    expect(reviewer.calls).toHaveLength(1);
    expect(reviewer.calls[0]?.prompt).toContain("RECORDED-MARK");
    expect(reviewer.calls[0]?.prompt).toContain("## Previous review");
  });

  async function mergeMain(round: Round): Promise<void> {
    await advanceMain(round.state.remote, "main.txt", "from main\n", "main moves");
    gitOrThrow(round.state.worktree, ["fetch", "origin"]);
    gitOrThrow(round.state.worktree, [
      "-c", "user.name=t", "-c", "user.email=t@example.com",
      "merge", "--no-ff", "--no-edit", "origin/main",
    ]);
  }

  // One rule for which review is which: the previous review is the newest
  // report for another commit. Line rules apply only in a rework round.
  const kinds: readonly {
    readonly name: string;
    readonly first: boolean;
    readonly run: (round: Round) => Promise<Awaited<ReturnType<typeof review>>>;
  }[] = [
    {
      name: "first review",
      first: true,
      run: async (round) => round.first,
    },
    {
      name: "rework after a review",
      first: false,
      run: async (round) => {
        writeFindings(round.findingsFile, [finding("code.txt", 20)]);
        return secondReview(round, async () => {
          await commitIn(round.state.worktree, "extra.txt", "x\n", "more");
        });
      },
    },
    {
      name: "reverify of the same commit",
      first: true,
      run: async (round) => {
        writeFindings(round.findingsFile, [finding("code.txt", 20)]);
        return review(round.state, "review-again");
      },
    },
    {
      name: "reverify after main moved",
      first: false,
      run: async (round) => {
        writeFindings(round.findingsFile, [finding("code.txt", 20)]);
        await mergeMain(round);
        await verify(round.state, "verify-2");
        return review(round.state, "review-2");
      },
    },
    {
      name: "missing previous sha",
      first: true,
      run: async (round) => {
        const object = await round.state.store.get("task", round.state.taskKey);
        if (object === undefined) throw new Error("task disappeared");
        const task = taskData(object.data);
        await round.state.store.put(
          "task",
          round.state.taskKey,
          {
            ...task,
            reviewHistory: (task.reviewHistory ?? []).map((entry) => ({
              ...entry,
              sha: "0123456789abcdef0123456789abcdef01234567",
            })),
          },
          "test:history",
        );
        writeFindings(round.findingsFile, [finding("code.txt", 20)]);
        await nextAttempt(round.state);
        await commitIn(round.state.worktree, "extra.txt", "x\n", "more");
        await verify(round.state, "verify-2");
        return review(round.state, "review-2");
      },
    },
  ];
  for (const kind of kinds) {
    test(`${kind.name}: ${kind.first ? "the first prompt" : "the rework prompt"}, and a far finding is ${kind.first ? "kept" : "moved"}`, async () => {
      const round = await afterFirstReview([finding("code.txt", kind.name === "first review" ? 20 : 5)]);
      const result = await kind.run(round);
      const prompt = round.state.reviewer.calls.at(-1)?.prompt ?? "";
      if (kind.first) {
        expect(prompt).toContain("## Diff");
        expect(prompt).not.toContain("## Previous review");
      } else {
        expect(prompt).toContain("## Previous review");
        expect(prompt).not.toContain("## Diff");
      }
      expect(result.data?.moved).toBe(kind.first ? 0 : 1);
    });
  }

  // Which findings move as pre-existing, by kind of review.
  describe("what moves as pre-existing, by kind of review", () => {
    const set = (): readonly unknown[] => [
      finding("code.txt", 6),
      finding("code.txt", 20),
      finding("other.txt", 3),
      finding("other.txt", 3, "critical"),
    ];
    // A report without a line is malformed and is asked again, so the
    // "no line" row is in the rework tests' table over movesIn.
    const kinds: readonly {
      readonly name: string;
      readonly moved: readonly boolean[];
      readonly run: (setup: () => Promise<Round>) => Promise<Awaited<ReturnType<typeof review>>>;
    }[] = [
      {
        name: "first review",
        moved: [false, false, false, false],
        run: async (setup) => (await setup()).first,
      },
      {
        name: "same-commit reverify",
        moved: [false, false, false, false],
        run: async (setup) => {
          const round = await setup();
          writeFindings(round.findingsFile, set());
          return review(round.state, "review-again");
        },
      },
      {
        name: "rework round",
        moved: [false, true, true, false],
        run: async (setup) => {
          const round = await setup();
          writeFindings(round.findingsFile, set());
          return secondReview(round, async () => {
            await commitIn(round.state.worktree, "extra.txt", "x\n", "more");
          });
        },
      },
    ];
    for (const kind of kinds) {
      test(kind.name, async () => {
        const result = await kind.run(() =>
          afterFirstReview(kind.name === "first review" ? set() : []),
        );
        const found = result.data?.findings as readonly {
          readonly preExisting?: boolean;
        }[];
        expect(found.map((item) => item.preExisting === true)).toEqual([...kind.moved]);
      });
    }
  });

  test("a major finding in a file the change does not touch fails the first review (T-0315)", async () => {
    const round = await afterFirstReview([finding("other.txt", 3)]);
    expect(round.first.result).toBe("fail");
    expect(round.first.data?.decision).toBe("findings");
    expect(round.first.data?.counted).toBe(1);
    expect(round.first.data?.moved).toBe(0);
  });

  test("a main change near the task's change is not in the increment", async () => {
    const round = await afterFirstReview([]);
    // Main changes line 8, three lines from the task's change at line 5.
    await advanceMain(
      round.state.remote,
      "code.txt",
      lines(40).replace("line 8\n", "main 8\n"),
      "main edits code",
    );
    const second = await secondReview(round, async () => {
      gitOrThrow(round.state.worktree, ["fetch", "origin"]);
      gitOrThrow(round.state.worktree, [
        "-c", "user.name=t", "-c", "user.email=t@example.com",
        "merge", "--no-ff", "--no-edit", "origin/main",
      ]);
      await commitIn(round.state.worktree, "mine.txt", "mine\n", "mine");
    });
    expect(second.result).toBe("pass");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("+mine");
    expect(prompt).not.toContain("changed 5");
    expect(prompt).not.toContain("main 8");
  });

  test("a rework that only deletes a line keeps its hunk in the increment", async () => {
    const round = await afterFirstReview([]);
    writeFindings(round.findingsFile, []);
    const second = await secondReview(round, async () => {
      await commitIn(
        round.state.worktree,
        "code.txt",
        lines(40)
          .replace("line 5\n", "changed 5\n")
          .replace("line 30\n", "changed 30\n")
          .replace("line 31\n", ""),
        "delete",
      );
    });
    expect(second.result).toBe("pass");
    const prompt = round.state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("-line 31");
    expect(prompt).not.toContain("No line of the task's own change was changed");
  });


  test("a deleted file and a file left out are not reported as removed", async () => {
    const dir = await tempRoot();
    const findingsFile = join(dir, "findings.json");
    writeFindings(findingsFile, []);
    const state = await fixture({
      reviewerArgs: [`file:${findingsFile}`],
      commit: false,
      baseFiles: { "old.txt": lines(30), "code.txt": lines(40) },
    });
    gitOrThrow(state.worktree, ["rm", "-q", "old.txt"]);
    await commitIn(state.worktree, "code.txt", lines(40).replace("line 5\n", "changed 5\n"), "first");
    await verify(state, "verify-1");
    await review(state, "review-1");
    await nextAttempt(state);
    await commitIn(state.worktree, "extra.txt", "x\n", "more");
    await verify(state, "verify-2");
    await review(state, "review-2");
    const prompt = state.reviewer.calls[1]?.prompt ?? "";
    expect(prompt).toContain("## Previous review");
    expect(prompt).not.toContain("## Removed since the previous review");
    expect(prompt).not.toContain("-line 1\n");
  });
});

describe("prepare", () => {
  test("runs once per checkout, before verify and before review, and the review prompt says so", async () => {
    const root = await tempRoot();
    const order = join(root, "order");
    const state = await fixture({
      prepare: [`touch .prepared; echo prepare >> '${order}'`],
      commands: [`test -f .prepared && echo verify >> '${order}'`],
    });
    // The worker's worktree was prepared when the fixture made it.
    expect(readFileSync(order, "utf8").trim().split("\n")).toEqual(["prepare"]);
    writeFileSync(order, "");
    expect((await verify(state)).result).toBe("pass");
    expect(readFileSync(order, "utf8").trim().split("\n")).toEqual(["prepare", "verify"]);
    expect((await review(state)).result).toBe("pass");
    // The review recreates the checkout at the verified commit: a new state, prepared again.
    expect(readFileSync(order, "utf8").trim().split("\n")).toEqual([
      "prepare",
      "verify",
      "prepare",
    ]);
    const call = state.reviewer.calls[0];
    expect(call?.prompt).toContain("is prepared");
    expect(call?.prompt).toContain(`touch .prepared; echo prepare >> '${order}'`);
    expect(existsSync(join(call?.cwd ?? "", ".prepared"))).toBe(true);
  });

  test("the review prompt says nothing about preparation when there are no prepare commands", async () => {
    const state = await fixture();
    await verify(state);
    await review(state);
    expect(state.reviewer.calls[0]?.prompt).not.toContain("is prepared");
  });

  test("the review prompt names the gate commands and says not to run them again", async () => {
    const state = await fixture({ commands: ["echo check-one", "echo check-two"] });
    await verify(state);
    await review(state);
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain("- `echo check-one`");
    expect(prompt).toContain("- `echo check-two`");
    expect(prompt).toContain("Do not run them again");
    expect(prompt).toContain("Do not copy the checkout elsewhere");
  });

  test("a repository without gate commands is told that no check ran", async () => {
    const state = await fixture({ commands: [] });
    await verify(state);
    await review(state);
    const prompt = state.reviewer.calls[0]?.prompt ?? "";
    expect(prompt).toContain("No checks ran on this commit");
    expect(prompt).not.toContain("already passed");
    expect(prompt).not.toContain("Do not run them again");
    expect(prompt).toContain("Do not copy the checkout elsewhere");
  });

  test("a failing prepare fails verify with its reason and log, and no gate command runs", async () => {
    const root = await tempRoot();
    const ran = join(root, "ran");
    const flag = join(root, "fail-now");
    const state = await fixture({
      prepare: [`if [ -f '${flag}' ]; then echo boom >&2; exit 3; fi`],
      commands: [`touch '${ran}'`],
    });
    writeFileSync(flag, "");
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(result.data?.reason).toBe("prepare failed");
    expect(String(result.data?.message)).toContain("prepare failed");
    expect(readFileSync(String(result.data?.log), "utf8")).toContain("boom");
    expect(String(result.data?.message)).toContain(String(result.data?.log));
    expect(existsSync(ran)).toBe(false);
    expect((await taskOf(state)).attempt?.verify?.result).toBe("fail");
  });

  test("a failing prepare fails review before a reviewer starts", async () => {
    const root = await tempRoot();
    const flag = join(root, "fail-now");
    const state = await fixture({ prepare: [`test ! -f '${flag}'`] });
    expect((await verify(state)).result).toBe("pass");
    writeFileSync(flag, "");
    const result = await review(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("prepare failed");
    expect(state.reviewer.calls).toHaveLength(0);
  });

  test("prepare must be an array of non-empty lines", () => {
    expect(validateDevSettings({ prepare: ["a", "b"] }).prepare).toEqual(["a", "b"]);
    expect(validateDevSettings({}).prepare).toEqual([]);
    expect(() => validateDevSettings({ prepare: "bun install" })).toThrow("prepare");
    expect(() => validateDevSettings({ prepare: [""] })).toThrow("prepare[0]");
  });

  describe("a change spanning two packages", () => {
    /** Set by a test that says where it was if it does not reach its end. */
    let unfinished: (() => void) | undefined;
    afterEach(() => {
      unfinished?.();
      unfinished = undefined;
    });

    const base = {
      ".gitignore": "node_modules\n.operad-worktrees\n",
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": JSON.stringify({ name: "a", version: "1.0.0", main: "index.ts" }),
      "packages/a/index.ts": "export const old = 1;\n",
      "packages/b/package.json": JSON.stringify({
        name: "b",
        version: "1.0.0",
        dependencies: { a: "workspace:*" },
      }),
    };

    /** The branch adds an export to a and a test in b that imports it. */
    async function spanning(options: FixtureOptions): Promise<Fixture> {
      const state = await fixture({
        ...options,
        baseFiles: base,
        commit: false,
        commands: options.commands ?? ["bun test packages/b"],
      });
      // What main's node_modules has: package a without the branch's export.
      const stale = join(state.remote.repository, "node_modules", "a");
      mkdirSync(stale, { recursive: true });
      writeFileSync(join(stale, "package.json"), base["packages/a/package.json"]);
      writeFileSync(join(stale, "index.ts"), "export const old = 1;\n");
      mkdirSync(join(state.worktree, "packages", "b"), { recursive: true });
      await commitIn(
        state.worktree,
        "packages/a/index.ts",
        "export const old = 1;\nexport const fresh = 2;\n",
        "a: fresh",
      );
      await commitIn(
        state.worktree,
        "packages/b/b.test.ts",
        'import { expect, test } from "bun:test";\nimport { fresh } from "a";\ntest("fresh", () => expect(fresh).toBe(2));\n',
        "b: use it",
      );
      return state;
    }

    test("the cause: a plain checkout resolves a upward to the stale copy and fails", async () => {
      const state = await spanning({ prepare: ["true"] });
      const plain = join(state.remote.repository, ".operad-worktrees", "plain");
      gitOrThrow(state.remote.repository, ["worktree", "add", "--detach", plain, await head(state)]);
      const run = Bun.spawnSync({ cmd: ["bun", "test", "packages/b"], cwd: plain, stderr: "pipe", stdout: "pipe" });
      expect(run.exitCode).not.toBe(0);
      expect(run.stderr.toString() + run.stdout.toString()).toContain("Export named 'fresh' not found");
    });

    test("with a prepare command that installs, the test passes in the review checkout", async () => {
      // If this test does not finish, the trail says which command it was in,
      // before the scratch directories go.
      const trail = stageTrail();
      const root = await osTempRoot();
      const outFile = join(await tempRoot(), "review-test");
      unfinished = () => trail.report(root, [outFile]);
      // The install gets a cache of its own. A first install renames a file
      // into the cache directory, and on the check host that has waited more
      // than 20 s on the shared one while other installs wrote to it.
      const cache = join(root, "bun-cache");
      trail.mark("fixture");
      const state = await spanning({
        home: root,
        prepare: [`BUN_INSTALL_CACHE_DIR='${cache}' bun install`],
        reviewerArgs: ["run-test", outFile, "bun", "test", "packages/b"],
      });
      trail.mark("verify");
      const result = await verify(state);
      expect(String(result.data?.message ?? "")).toBe("");
      expect(result.result).toBe("pass");
      trail.mark("review");
      expect((await review(state)).result).toBe("pass");
      // The test ran inside the review checkout itself.
      const [code] = readFileSync(outFile, "utf8").split("\n");
      expect(code).toBe("0");
      expect(state.reviewer.calls[0]?.cwd).toContain("-gate");
      // The install used it.
      expect(existsSync(cache)).toBe(true);
      trail.end();
    });

    test("a prepare that installs nothing leaves the review checkout unable to resolve the branch's package", async () => {
      const outFile = join(await tempRoot(), "review-test");
      const state = await spanning({
        prepare: ["true"],
        commands: ["true"],
        reviewerArgs: ["run-test", outFile, "bun", "test", "packages/b"],
      });
      expect((await verify(state)).result).toBe("pass");
      expect((await review(state)).result).toBe("pass");
      const [code, ...rest] = readFileSync(outFile, "utf8").split("\n");
      expect(code).not.toBe("0");
      expect(rest.join("\n")).toContain("Export named 'fresh' not found");
    });

    test("no prepare: the review checkout is a plain checkout with no links of its own", async () => {
      const state = await spanning({ commands: ["true"] });
      expect((await verify(state)).result).toBe("pass");
      const settings = await readDevSettings(state.remote.repository);
      const gate = gateWorktreePath(state.remote.repository, settings, state.taskId);
      expect(existsSync(join(gate, "node_modules"))).toBe(false);
    });

    test("prepare: it runs in the checkout before the check", async () => {
      const state = await spanning({
        prepare: ["mkdir -p node_modules && touch node_modules/.prepared"],
        commands: ["true"],
      });
      expect((await verify(state)).result).toBe("pass");
      const settings = await readDevSettings(state.remote.repository);
      const gate = gateWorktreePath(state.remote.repository, settings, state.taskId);
      expect(existsSync(join(gate, "node_modules", ".prepared"))).toBe(true);
    });
  });
});

describe("dev/verify tells a result that is not the code from one that is", () => {
  const MATCH = "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$";
  const slow = "echo '(fail) a > slow [30001.00ms]' >&2; exit 1";

  afterEach(() => {
    notCodeTestHooks.load = undefined;
    notCodeTestHooks.wait = undefined;
  });

  /** A load that follows `readings`, one reading per call, then repeats the last. */
  function loads(...readings: number[]): { waits: number } {
    const seen = { waits: 0 };
    let index = 0;
    notCodeTestHooks.load = () => ({
      load1: readings[Math.min(index++, readings.length - 1)] ?? 0,
      cores: 10,
    });
    notCodeTestHooks.wait = async () => {
      seen.waits += 1;
      return true;
    };
    return seen;
  }

  test("an assertion failure still goes to the worker, with no wait", async () => {
    const seen = loads(18);
    const state = await fixture({ commands: ["echo '(fail) a > b [3.00ms]' >&2; exit 1"] });
    const result = await verify(state);
    expect(result.result).toBe("fail");
    expect(seen.waits).toBe(0);
  });

  test("a failure at the test timeout waits for a quiet machine, runs once more, and passes", async () => {
    const root = await tempRoot();
    const count = join(root, "count");
    // The first run and its rerun fail; the run after the wait passes.
    const command = `echo x >> '${count}'; if [ $(wc -l < '${count}') -ge 3 ]; then exit 0; fi; ${slow}`;
    // Load: before the first run, after it, while waiting (busy, then quiet).
    const seen = loads(18, 18, 18, 3);
    const state = await fixture({ commands: [command] });
    const result = await verify(state);
    expect(result.result).toBe("pass");
    expect(seen.waits).toBe(1);
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3);
  });

  test("the same result twice goes to a person, and the waiting line says why", async () => {
    // Busy before and after the first run and while waiting, quiet before the
    // second run, busy again when that one ends.
    const seen = loads(18, 18, 18, 18, 3, 18);
    const state = await fixture({ commands: [slow] });
    const result = await verify(state);
    expect(result.result).toBe("not_code");
    expect(seen.waits).toBe(2);
    const task = await taskOf(state);
    expect(task.phase).toBe("waiting");
    expect(task.attempt?.verify?.notCode).toBe("tests timed out twice under load 18 on 10 cores");
    const announced = await state.registry.runStep(
      "dev/announce",
      { from: "verify", result: "not_code" },
      { runId: "announce-run", object: { type: "task", id: state.taskKey, data: {} } },
    );
    expect(announced.data?.reason).toBe("tests timed out twice under load 18 on 10 cores");
  });

  test("a run killed by a signal nobody sent is treated the same way", async () => {
    loads(18, 18, 18, 18, 3, 18);
    const state = await fixture({ commands: ["exit 143"] });
    const result = await verify(state);
    expect(result.result).toBe("not_code");
    expect((await taskOf(state)).attempt?.verify?.notCode).toBe(
      "check was killed by SIGTERM twice under load 18 on 10 cores",
    );
  });

  test("a test that passes on rerun under load is recorded and proposes no task", async () => {
    // Busy when each command starts, quiet when it ends: the start reading alone is enough.
    loads(30, 1, 30, 1, 30, 1);
    const root = await tempRoot();
    const flaky = {
      run: "echo '(fail) a > flaky [1.00ms]' >&2; exit 1",
      failed: { match: MATCH, rerun: `echo {name} >> '${join(root, "ran")}'`, max: 10 },
    };
    const state = await fixture({ commands: [flaky] });
    let last: Awaited<ReturnType<typeof verify>> | undefined;
    for (const run of ["v1", "v2", "v3"]) {
      last = await verify(state, run);
      expect(last.result).toBe("pass");
    }
    const skipped = "flaky test \"a > flaky\" skipped: seen under load 30 on 10 cores";
    expect(String(last?.data?.note)).toContain(skipped);
    expect((await taskOf(state)).brief).toContain(skipped);
    expect(readFileSync(String(last?.data?.log), "utf8")).toContain(skipped);
    const tasks = (await listAll(state.store, "task")).filter(
      (object) => String((object.data as { title?: unknown }).title).startsWith("Fix the flaky test"),
    );
    expect(tasks).toHaveLength(0);
    const record = (await listAll(state.store, "flaky-test"))[0]?.data as
      | { occurrences?: { load?: { load1: number; cores: number } }[] }
      | undefined;
    expect(record?.occurrences).toHaveLength(3);
    expect(record?.occurrences?.[0]?.load).toEqual({ load1: 30, cores: 10 });
  });

  test("a test that passes on rerun on an idle machine proposes a task as before", async () => {
    loads(2);
    const root = await tempRoot();
    const flaky = {
      run: "echo '(fail) a > flaky [1.00ms]' >&2; exit 1",
      failed: { match: MATCH, rerun: `echo {name} >> '${join(root, "ran")}'`, max: 10 },
    };
    const state = await fixture({ commands: [flaky] });
    await verify(state, "v1");
    await verify(state, "v2");
    const tasks = (await listAll(state.store, "task")).filter(
      (object) => String((object.data as { title?: unknown }).title) === "Fix the flaky test: a > flaky",
    );
    expect(tasks).toHaveLength(1);
  });
});

describe("the test host and slots of the home's settings", () => {
  /** Runs `action` with serve's own check variables removed, then restores them. */
  async function withoutCheckEnv<T>(action: () => Promise<T>): Promise<T> {
    const previous = {
      host: process.env.OPERAD_CHECK_HOST,
      slots: process.env.OPERAD_CHECK_SLOTS,
    };
    delete process.env.OPERAD_CHECK_HOST;
    delete process.env.OPERAD_CHECK_SLOTS;
    try {
      return await action();
    } finally {
      if (previous.host === undefined) delete process.env.OPERAD_CHECK_HOST;
      else process.env.OPERAD_CHECK_HOST = previous.host;
      if (previous.slots === undefined) delete process.env.OPERAD_CHECK_SLOTS;
      else process.env.OPERAD_CHECK_SLOTS = previous.slots;
    }
  }

  const printEnv = (file: string): string =>
    `printf '%s/%s' "\${OPERAD_CHECK_HOST-unset}" "\${OPERAD_CHECK_SLOTS-unset}" > '${file}'`;

  async function gateFile(state: Fixture, name: string): Promise<string> {
    const settings = await readDevSettings(state.remote.repository);
    return readFileSync(
      join(gateWorktreePath(state.remote.repository, settings, state.taskId), name),
      "utf8",
    );
  }

  test("a gate command gets the host and slots from the setting", async () => {
    await withoutCheckEnv(async () => {
      const state = await fixture({
        settings: { testHost: "hai@192.0.2.1", testSlots: 2 },
        commands: [printEnv("host.txt")],
      });
      expect((await verify(state)).result).toBe("pass");
      expect(await gateFile(state, "host.txt")).toBe("hai@192.0.2.1/2");
    });
  });

  test("serve's own explicit variables win over the settings", async () => {
    await withoutCheckEnv(async () => {
      process.env.OPERAD_CHECK_HOST = "env@host";
      process.env.OPERAD_CHECK_SLOTS = "3";
      const state = await fixture({
        settings: { testHost: "setting@host", testSlots: 2 },
        commands: [printEnv("host.txt")],
      });
      expect((await verify(state)).result).toBe("pass");
      expect(await gateFile(state, "host.txt")).toBe("env@host/3");
    });
  });

  test("neither a setting nor a variable leaves both unset", async () => {
    await withoutCheckEnv(async () => {
      const state = await fixture({ commands: [printEnv("host.txt")] });
      expect((await verify(state)).result).toBe("pass");
      expect(await gateFile(state, "host.txt")).toBe("unset/unset");
    });
  });

  test("the rerun of a failed test gets the same host and slots", async () => {
    await withoutCheckEnv(async () => {
      const state = await fixture({
        settings: { testHost: "hai@192.0.2.1", testSlots: 2 },
        commands: [
          {
            run: `echo "(fail) a test [1ms]"; ${printEnv("first.txt")}; exit 1`,
            failed: {
              match: "^\\(fail\\) (.+?) \\[",
              rerun: `${printEnv("rerun.txt")} # {pattern}`,
              max: 10,
            },
          },
        ],
      });
      expect((await verify(state)).result).toBe("pass");
      expect(await gateFile(state, "first.txt")).toBe("hai@192.0.2.1/2");
      expect(await gateFile(state, "rerun.txt")).toBe("hai@192.0.2.1/2");
    });
  });
});
