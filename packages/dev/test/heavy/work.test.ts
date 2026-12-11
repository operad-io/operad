import { createPoolPlugin, type PoolClock } from "@operad-io/pool";
import { FilePlaces } from "@operad-io/pool";
import { match, withDefaultAccess, type AccessProfile } from "@operad-io/access-match";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createChatPlugin } from "@operad-io/chat";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  definePlugin,
  isRecord,
  listPending,
  openLog,
  PluginRegistry,
  Runner,
  recordAnswer,
  type AskTimer,
  type Fact,
  type PluginStepResult,
} from "@operad-io/engine";
import { answerRun, manualClock } from "@operad-io/engine/testing";
import {
  addPlan,
  addRepository,
  addTask,
  compileDevFlow,
  createDevPlugin,
  MAX_WORK_WAITS,
  reviewTestHooks,
  taskData,
  taskViews,
} from "../../src/index.ts";
import { readDevSettings } from "../../src/settings.ts";
import { stepTestHooks } from "../../src/steps.ts";
import { LEFT_UNCOMMITTED_MESSAGE, PROGRESS_FILE } from "../../src/progress.ts";
import { ANSWER_FACT } from "../../src/content-facts.ts";
import { expectContentFacts } from "../content-facts-check.ts";
import {
  advanceMain,
  commitIn,
  git,
  gitOrThrow,
  makeRemote,
  type RemoteSetup,
  silentGit,
} from "../git-support.ts";
import {
  cleanupTempRoots,
  guardLockHandles,
  storeAt,
  tempRoot,
} from "../support.ts";
import { tempRootSync } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);
afterEach(() => {
  stepTestHooks.workClock = undefined;
  stepTestHooks.workerStartClock = undefined;
  stepTestHooks.afterWorkerWait = undefined;
});
guardLockHandles();

const FAKE_COST_MICROS = 2_500_000;
const FAKE_FINAL_MESSAGE = `Done.\n\n${"A long closing report. ".repeat(60)}`;

function fakeHarness(record: string) {
  return definePlugin({
    name: "fake-harness",
    kind: "harness",
    version: "0.0.0",
    steps: [
      {
        name: "agent",
        resumable: true,
        results: ["done", "failed", "interrupted", "waiting"],
        async run(ctx, params): Promise<PluginStepResult> {
          const input = params as {
            readonly prompt: string;
            readonly cwd: string;
            readonly args?: readonly string[];
            readonly resumeSession?: string;
            readonly askAnswer?: {
              readonly prompt: string;
              readonly choice?: string;
              readonly answers?: readonly { readonly id: string; readonly text?: string; readonly choices?: readonly string[] }[];
            };
          };
          // Mirror radian: an absent args falls back to the flow's.
          const flow =
            typeof ctx.params === "object" &&
            ctx.params !== null &&
            !Array.isArray(ctx.params)
              ? (ctx.params as Readonly<Record<string, unknown>>)
              : undefined;
          const flowArgs = Array.isArray(flow?.args)
            ? (flow.args as readonly unknown[])
            : undefined;
          const args: readonly unknown[] = input.args ?? flowArgs ?? [];
          const mode = typeof args[0] === "string" ? args[0] : "nothing";
          writeFileSync(
            record,
            JSON.stringify({
              prompt: input.prompt,
              cwd: input.cwd,
              args,
              resumeSession: input.resumeSession ?? null,
              askAnswer: input.askAnswer ?? null,
              access: ctx.access,
            }),
          );
          if (mode === "ask-open") {
            if (input.askAnswer === undefined) {
              try {
                await ctx.ask({
                  prompt: "Which loader should the diff use?",
                  questions: [
                    {
                      id: "loader",
                      text: "Which loader should the diff use?",
                      choices: [{ label: "Built-in" }, { label: "Giallo" }],
                      freeText: true,
                    },
                  ],
                  resume: { session: "fake-session" },
                });
              } catch (error) {
                if (ctx.signal.aborted) {
                  return { result: "interrupted", data: { reason: "cancelled" } };
                }
                throw error;
              }
            }
            writeFileSync(join(input.cwd, "worker.txt"), "done\n");
            gitOrThrow(input.cwd, ["add", "worker.txt"]);
            gitOrThrow(input.cwd, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "worker work",
            ]);
            return { result: "done", data: { sessionId: "fake-session" } };
          }
          if (mode === "ask") {
            if (input.askAnswer === undefined) {
              try {
                await ctx.ask({
                  prompt: "Run this command? git push origin main",
                  choices: ["allow_once", "reject_once"],
                  resume: {
                    session: "fake-session",
                    grant: {
                      kind: "command",
                      value: "git push origin main",
                      choice: "allow_once",
                    },
                  },
                });
              } catch (error) {
                // A cancel while the question is open stops the worker, as a
                // harness does for any other stop.
                if (ctx.signal.aborted) {
                  return { result: "interrupted", data: { reason: "cancelled" } };
                }
                throw error;
              }
            }
            writeFileSync(join(input.cwd, "worker.txt"), "done\n");
            gitOrThrow(input.cwd, ["add", "worker.txt"]);
            gitOrThrow(input.cwd, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "worker work",
            ]);
            return { result: "done", data: { sessionId: "fake-session" } };
          }
          if (mode === "throw") throw new Error("the fake harness crashed");
          if (mode === "throw-main-change") {
            writeFileSync(
              join(input.cwd, "..", "..", "main-only.txt"),
              "changed outside the worktree\n",
            );
            throw new Error("the fake harness crashed");
          }
          if (mode === "fail") {
            return {
              result: "failed",
              data: {
                sessionId: "fake-session",
                cost: { micros: FAKE_COST_MICROS },
                message: "the fake harness said no",
              },
            };
          }
          if (mode === "unavailable" || mode === "usage_limit") {
            const retry = args[1];
            const retryAfter =
              typeof retry === "string" && retry.length > 0
                ? Number(retry)
                : undefined;
            const reported = args[3];
            const reportedAt =
              typeof reported === "string" && reported.length > 0
                ? Number(reported)
                : undefined;
            const message =
              typeof args[2] === "string" ? args[2] : "the model is busy";
            return {
              result: "failed",
              data: {
                sessionId: "fake-session",
                message,
                modelError: {
                  kind: mode,
                  ...(retryAfter !== undefined && Number.isFinite(retryAfter)
                    ? { retry_after_secs: retryAfter }
                    : {}),
                  ...(reportedAt !== undefined && Number.isFinite(reportedAt)
                    ? { reported_at: reportedAt }
                    : {}),
                },
              },
            };
          }
          if (mode === "dirty-fail") {
            writeFileSync(join(input.cwd, "dirty.txt"), "not committed\n");
            return {
              result: "failed",
              data: {
                sessionId: "fake-session",
                cost: { micros: FAKE_COST_MICROS },
                message: "the fake harness left work behind",
              },
            };
          }
          if (mode === "main-change") {
            writeFileSync(
              join(input.cwd, "..", "..", "main-only.txt"),
              "changed outside the worktree\n",
            );
          }
          if (mode === "main-commit") {
            // A commit on the main clone's branch, leaving its tree clean.
            const main = join(input.cwd, "..", "..");
            writeFileSync(join(main, "main-committed.txt"), "committed outside\n");
            gitOrThrow(main, ["add", "main-committed.txt"]);
            gitOrThrow(main, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "outside the worktree",
            ]);
          }
          if (mode === "main-pushed" || mode === "main-fast-forward") {
            const main = join(input.cwd, "..", "..");
            const who = ["-c", "user.name=person", "-c", "user.email=person@example.com"];
            if (mode === "main-pushed") {
              // A person commits in the main clone and pushes it.
              writeFileSync(join(main, "pushed.txt"), "pushed\n");
              gitOrThrow(main, ["add", "pushed.txt"]);
              gitOrThrow(main, [...who, "commit", "-qm", "pushed outside"]);
              gitOrThrow(main, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
            } else {
              // Another task merged on the remote; dev fast-forwards the clone.
              const url = gitOrThrow(main, ["remote", "get-url", "origin"]).trim();
              const other = join(tempRootSync("t0739-"), "other");
              gitOrThrow(main, ["clone", "-q", url, other]);
              writeFileSync(join(other, "merged.txt"), "merged\n");
              gitOrThrow(other, ["add", "merged.txt"]);
              gitOrThrow(other, [...who, "commit", "-qm", "another task"]);
              gitOrThrow(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
              gitOrThrow(main, ["pull", "-q", "--ff-only", "origin", "main"]);
            }
          }
          if (mode === "main-change-again") {
            appendFileSync(
              join(input.cwd, "..", "..", "before.txt"),
              "edited again outside the worktree\n",
            );
          }
          if (mode === "commit" || mode === "commit-standard" || mode === "commit-incomplete" || mode === "commit-broken" || mode === "commit-unknown-cost") {
            writeFileSync(join(input.cwd, "worker.txt"), "done\n");
            gitOrThrow(input.cwd, ["add", "worker.txt"]);
            gitOrThrow(input.cwd, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "worker work",
            ]);
          }
          if (mode === "dirty-each") {
            const count = readdirSync(input.cwd).filter((name) => name.startsWith("each-")).length;
            writeFileSync(join(input.cwd, `each-${count}.txt`), "not committed\n");
          }
          if (mode === "dirty") {
            writeFileSync(join(input.cwd, "dirty.txt"), "not committed\n");
          }
          if (mode === "dirty-note") {
            writeFileSync(join(input.cwd, "dirty.txt"), "not committed\n");
            writeFileSync(join(input.cwd, PROGRESS_FILE), "left: dirty note\n");
          }
          if (mode === "resolve-conflict") {
            writeFileSync(join(input.cwd, "README.md"), "# both\n");
            gitOrThrow(input.cwd, ["add", "README.md"]);
            gitOrThrow(input.cwd, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "resolve the conflict",
            ]);
          }
          if (mode === "resolve-wrong-mutations") {
            const wrong = join(input.cwd, ".wrong-mutations");
            writeFileSync(join(input.cwd, "README.md"), "# resolved\n");
            if (existsSync(wrong)) {
              writeFileSync(join(input.cwd, "MUTATIONS.md"), readFileSync(wrong, "utf8"));
            }
            gitOrThrow(input.cwd, ["add", "README.md", "MUTATIONS.md"]);
            gitOrThrow(input.cwd, [
              "-c",
              "user.name=worker",
              "-c",
              "user.email=worker@example.com",
              "commit",
              "-qm",
              "resolve the merge",
            ]);
            rmSync(wrong, { force: true });
          }
          if (mode === "reset") {
            gitOrThrow(input.cwd, ["reset", "--hard", "HEAD~1"]);
          }
          if (mode === "commit-standard" || mode === "commit-incomplete") {
            return {
              result: "done",
              data: {
                sessionId: "fake-session",
                finalMessage: FAKE_FINAL_MESSAGE,
                usage: {
                  harness: "fake",
                  model: null,
                  tokens: { input: 40, output: 9, cacheread: 0, cachewrite: 0 },
                  costMicros: FAKE_COST_MICROS,
                  costQuality: mode === "commit-incomplete" ? "incomplete" : "exact",
                },
              },
            };
          }
          if (mode === "commit-unknown-cost") {
            // A subscription login: tokens are known, the cost is not.
            return {
              result: "done",
              data: {
                sessionId: "fake-session",
                finalMessage: FAKE_FINAL_MESSAGE,
                usage: {
                  harness: "codex",
                  model: null,
                  tokens: { input: 40, output: 9, cacheread: 0, cachewrite: 0 },
                  costMicros: null,
                  costQuality: null,
                },
              },
            };
          }
          if (mode === "commit-broken") {
            return {
              result: "done",
              data: { sessionId: "fake-session", usage: { harness: "fake", tokens: {} } },
            };
          }
          // The shape before `usage` was standard; facts like it are still read.
          return {
            result: "done",
            data: {
              sessionId: "fake-session",
              cost: { micros: FAKE_COST_MICROS },
              usage: {},
            },
          };
        },
      },
    ],
  });
}

interface Fixture {
  readonly root: string;
  readonly remote: RemoteSetup;
  readonly taskKey: string;
  readonly taskId: string;
  readonly registry: PluginRegistry;
  readonly record: string;
  readonly store: ReturnType<typeof storeAt>;
}

interface FixtureOptions {
  readonly workerUse?: string;
  /** Written as `workers` and `pools` instead of the single `worker`. */
  readonly workers?: Readonly<Record<string, unknown>>;
  readonly pools?: Readonly<Record<string, unknown>>;
  readonly args?: readonly string[];
  readonly workerBrief?: string;
  /** Extra plugins to load next to dev and the fake harness. */
  readonly plugins?: readonly unknown[];
  /** Files on main before the task's worktree is made. */
  readonly base?: Readonly<Record<string, string>>;
  /** The clock a bounded wait and the work step's timers read. */
  readonly clock?: PoolClock;
}

async function fixture(
  mode: string,
  options: FixtureOptions = {},
): Promise<Fixture> {
  const root = await tempRoot();
  const remote = await makeRemote(root);
  for (const [file, text] of Object.entries(options.base ?? {})) {
    await advanceMain(remote, file, text, `main adds ${file}`);
  }
  const store = storeAt(root);
  const repository = await addRepository(store, {
    path: remote.repository,
    name: "repository",
  });
  const record = join(root, "record.json");
  writeFileSync(
    join(remote.repository, ".operad", "dev.json"),
    JSON.stringify(
      {
        name: "repository",
        remote: "origin",
        mainBranch: "main",
        worktreeRoot: ".operad-worktrees",
        ...(options.workers === undefined
          ? {
              worker: {
                use: options.workerUse ?? "fake-harness/agent",
                args: options.args ?? [mode],
              },
            }
          : {
              workers: options.workers,
              ...(options.pools === undefined ? {} : { pools: options.pools }),
            }),
        workerBrief: ".operad/worker-brief.md",
      },
      null,
      2,
    ),
  );
  if (options.workerBrief !== undefined) {
    writeFileSync(
      join(remote.repository, ".operad", "worker-brief.md"),
      options.workerBrief,
    );
  }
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
    brief: [
      "Write the worker file.",
      "",
      "## Rework 1 (review)",
      "",
      "Add the detail the review asked for.",
    ].join("\n"),
  });
  const plugins = [
    createChatPlugin(), createDevPlugin(),
    createPoolPlugin(options.clock === undefined ? {} : { clock: options.clock }),
    fakeHarness(record),
    ...(options.plugins ?? []),
  ];
  const registry = new PluginRegistry(plugins, {
    home: root,
    cwd: remote.repository,
    store,
  });
  const state: Fixture = {
    root,
    remote,
    taskKey: task.id,
    taskId: task.id.slice(task.id.indexOf("/") + 1),
    registry,
    record,
    store,
  };
  const worktree = await registry.runStep("dev/worktree", {}, {
    runId: "worktree-run",
    object: { type: "task", id: task.id, data: {} },
  });
  if (worktree.result !== "ready") {
    throw new Error(`worktree setup failed: ${JSON.stringify(worktree)}`);
  }
  return state;
}

function runWork(
  state: Fixture,
  runId = "work-run",
  onEvent: (plugin: string, type: string) => void = () => undefined,
  params?: Readonly<Record<string, string | boolean>>,
) {
  return state.registry.runStep("dev/work", {}, {
    runId,
    object: { type: "task", id: state.taskKey, data: {} },
    ...(params === undefined ? {} : { params }),
    emit: (plugin, event) => {
      onEvent(plugin, event.type);
    },
  });
}

function readRecord(state: Fixture): {
  readonly prompt: string;
  readonly cwd: string;
  readonly access: AccessProfile;
} {
  return JSON.parse(readFileSync(state.record, "utf8")) as {
    readonly prompt: string;
    readonly cwd: string;
    readonly access: AccessProfile;
  };
}

/** A grace timer the test fires by hand. */
class QuestionTimer {
  private readonly fires: (() => void)[] = [];
  private waiters: (() => void)[] = [];
  readonly timer: AskTimer = (_ms, fire) => {
    this.fires.push(fire);
    for (const waiter of this.waiters.splice(0)) waiter();
    return () => undefined;
  };
  armed(): Promise<void> {
    if (this.fires.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  fire(): void {
    this.fires.at(-1)?.();
  }
}

async function startDevFlow(state: Fixture, name = "dev") {
  const log = openLog({
    path: join(state.root, "log", "log.sqlite"),
  });
  const found = state.registry.flow(name);
  if (found === undefined) throw new Error(`the flow "${name}" is not loaded`);
  const { runId } = await log.startRun("dev", `task:${state.taskKey}`);
  const runner = (timer?: QuestionTimer) =>
    new Runner({
      log,
      flow: found.flow,
      runId,
      registry: state.registry,
      lockRoot: join(state.root, "runner-lock"),
      object: { type: "task", id: state.taskKey },
      clock: () => Date.now(),
      ...(timer === undefined ? {} : { askTimer: timer.timer }),
    });
  return { log, runId, flow: found.flow, runner };
}

async function readFacts(log: ReturnType<typeof openLog>, runId: string): Promise<Fact[]> {
  const facts: Fact[] = [];
  for await (const fact of log.read(runId)) facts.push(fact);
  return facts;
}

async function taskDataOf(state: Fixture) {
  const object = await state.store.get("task", state.taskKey);
  if (object === undefined) throw new Error("task disappeared");
  return taskData(object.data);
}

describe("dev/work", () => {
  test("a task worker keeps the default's denies, not its asks", async () => {
    const state = await fixture("nothing");
    await runWork(state);
    const { access, cwd } = readRecord(state);
    expect(access.defaultAsks).toBe(false);
    const profile = withDefaultAccess(access);
    expect(profile.denyPaths).toContain("~/.ssh");
    expect(profile.denyCommands).toContain("sudo");
    expect(profile.askCommands).toBeUndefined();
    expect(profile.askPaths).toBeUndefined();

    const home = join(state.root, "home");
    const call = (command: string) =>
      match(profile, { tool: "bash", input: { command }, cwd }, { home });
    expect(call("python3 - <<'PY'\nprint(1)\nPY").ask).toBeUndefined();
    expect(call('bash -c "echo hi"').ask).toBeUndefined();
    for (const command of ["sudo ls", "cat ~/.ssh/id_ed25519"]) {
      const verdict = call(command);
      expect(verdict.allow).toBe(false);
      expect(verdict.ask).toBeUndefined();
    }
  });

  test("beforeAttempt merge-main merges the latest main; none leaves it alone", async () => {
    const merged = await fixture("nothing");
    await advanceMain(merged.remote, "main.txt", "from main\n", "main moves");
    const withMerge = await merged.registry.runStep("dev/work", {}, {
      runId: "work-merge",
      object: { type: "task", id: merged.taskKey, data: {} },
      params: { beforeAttempt: "merge-main" },
    });
    expect(withMerge.result).toBe("done");
    expect(
      existsSync(join(merged.remote.repository, ".operad-worktrees", merged.taskId, "main.txt")),
    ).toBe(true);

    const skipped = await fixture("nothing");
    await advanceMain(skipped.remote, "main.txt", "from main\n", "main moves");
    const withNone = await skipped.registry.runStep("dev/work", {}, {
      runId: "work-none",
      object: { type: "task", id: skipped.taskKey, data: {} },
      params: { beforeAttempt: "none" },
    });
    expect(withNone.result).toBe("nothing");
    expect(
      existsSync(join(skipped.remote.repository, ".operad-worktrees", skipped.taskId, "main.txt")),
    ).toBe(false);
  });

  test("the standard usage gives the row's cost and the tokens", async () => {
    const state = await fixture("commit-standard");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const task = await taskDataOf(state);
    expect(task.attempt?.cost).toBe(2.5);
    expect(task.attempt?.costMicros).toBe(2_500_000);
    expect(task.attempt?.tokens).toEqual({ input: 40, output: 9 });
    expect(task.cost).toBe(2.5);
    expect(task.attempt?.costQuality).toBe("exact");
  });

  test("the worker's final message is kept whole on the attempt (T-0317)", async () => {
    const state = await fixture("commit-standard");
    await runWork(state);
    expect((await taskDataOf(state)).attempt?.finalMessage).toBe(FAKE_FINAL_MESSAGE);
    // The answer is also recorded once, as a fact written with the task (ADR 0005 D3),
    // after the worktree step cleared the new attempt's answer.
    const answers = expectContentFacts(state.store, state.taskKey).filter((fact) => fact.type === ANSWER_FACT);
    expect(answers.map((fact) => [fact.cause, fact.data])).toEqual([
      ["dev:worktree", { attempt: 1, finalMessage: null, change: expect.any(Number) }],
      ["dev:work", { attempt: 1, finalMessage: FAKE_FINAL_MESSAGE, change: expect.any(Number) }],
    ]);
  });

  test("an unknown cost (a subscription login) does not stop or block the work, and is not recorded as 0", async () => {
    const state = await fixture("commit-unknown-cost");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const task = await taskDataOf(state);
    expect(task.attempt?.costMicros).toBeNull();
    expect(task.attempt?.cost).toBeNull();
    expect(task.attempt?.tokens).toEqual({ input: 40, output: 9 });
    expect(task.cost).toBeUndefined();
  });

  test("an incomplete cost is recorded as incomplete", async () => {
    const state = await fixture("commit-incomplete");
    await runWork(state);
    const task = await taskDataOf(state);
    expect(task.attempt?.costQuality).toBe("incomplete");
    expect(task.costQuality).toBe("incomplete");
  });

  test("a usage that is not standard is ignored and logged with the run", async () => {
    const state = await fixture("commit-broken");
    await runWork(state);
    const task = await taskDataOf(state);
    expect(task.attempt?.cost).toBeNull();
  });

  test("done: new commits and a clean tree are pushed (cost from the old fields of an old fact)", async () => {
    const state = await fixture("commit");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const task = await taskDataOf(state);
    expect(task.attempt?.sessionId).toBe("fake-session");
    expect(task.attempt?.cost).toBe(2.5);
    expect(task.cost).toBe(2.5);

    const branch = `work/${state.taskId}`;
    expect(
      git(state.remote.origin, ["show-ref", "--verify", `refs/heads/${branch}`])
        .ok,
    ).toBe(true);
    expect(
      git(state.remote.origin, ["show", `${branch}:worker.txt`]).out,
    ).toBe("done");
  });

  test("nothing: no new commits", async () => {
    const state = await fixture("nothing");
    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    expect((await taskDataOf(state)).attempt?.sessionId).toBe("fake-session");
  });

  /** A branch commit, a verify of that head recorded as `result`, then the worktree step and a no-op work. */
  async function resumed(result: "pass" | "fail") {
    const state = await fixture("nothing");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    await commitIn(path, "branch.txt", "branch\n", "earlier work");
    const head = gitOrThrow(path, ["rev-parse", "HEAD"]);
    const stored = await state.store.get("task", state.taskKey);
    if (stored === undefined) throw new Error("task disappeared");
    const current = taskData(stored.data);
    await state.store.put(
      "task",
      state.taskKey,
      {
        ...current,
        attempt: { ...current.attempt, verified: head, verify: { result, run: "earlier" } },
      },
      "test:verified",
    );
    // A new run starts at the worktree step, which must keep a passing verify of this head.
    const prepared = await state.registry.runStep("dev/worktree", {}, {
      runId: "resume-run",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(prepared.result).toBe("ready");
    return runWork(state, "resume-work");
  }

  test("nothing: a branch whose head already passed verify is not checked again", async () => {
    expect((await resumed("pass")).result).toBe("nothing");
  });

  test("a head whose verify failed is unchecked work, not a passed one", async () => {
    expect((await resumed("fail")).result).toBe("done");
  });

  test("nothing: a reset below the base is not new work", async () => {
    const state = await fixture("reset");
    const path = join(
      state.remote.repository,
      ".operad-worktrees",
      state.taskId,
    );
    await commitIn(path, "branch.txt", "branch\n", "branch work");
    await advanceMain(state.remote, "main.txt", "moved\n", "main moves");
    const prepared = await state.registry.runStep("dev/worktree", {}, {
      runId: "retry-run",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(prepared.result).toBe("ready");
    const base = (await taskDataOf(state)).attempt?.base;
    expect(typeof base).toBe("string");

    const result = await runWork(state, "retry-work");
    expect(result.result).toBe("nothing");
    expect(gitOrThrow(path, ["rev-parse", "HEAD"])).not.toBe(base);
    expect(
      git(state.remote.origin, [
        "show-ref",
        "--verify",
        `refs/heads/work/${state.taskId}`,
      ]).ok,
    ).toBe(false);
  });

  test("a failed work and a new worktree visit in the same run count a new attempt", async () => {
    const state = await fixture("fail");
    const failed = await runWork(state, "retry-run");
    expect(failed.result).toBe("failed");
    expect((await taskDataOf(state)).attempts).toBe(1);
    // The gate and reverify read this to tell failed work from a finished one (T-0752).
    expect((await taskDataOf(state)).attempt?.workDone).toBe(false);

    const again = await state.registry.runStep("dev/worktree", {}, {
      runId: "retry-run",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(again.result).toBe("ready");
    expect((await taskDataOf(state)).attempts).toBe(2);
  });

  test("unavailable: a model error without a retry-after waits retrySecs", async () => {
    const state = await fixture("unavailable");
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      const retryAt = result.data?.retryAt;
      expect(result.result).toBe("unavailable");
      expect(retryAt).toBe(clock + 120_000);
      const task = await taskDataOf(state);
      expect(task.phase).toBe("running");
      expect(task.attempt?.workWaits).toBe(1);
      expect(task.attempt?.workRetryAt).toBe(retryAt as number);
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("unavailable: a short retry-after is the wait, not retrySecs", async () => {
    const state = await fixture("unavailable", {
      args: ["unavailable", "30"],
    });
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      expect(result.result).toBe("unavailable");
      expect(result.data?.retryAt).toBe(clock + 30_000);
      const task = await taskDataOf(state);
      expect(task.attempt?.workWaits).toBe(1);
      expect(task.attempt?.workRetryAt).toBe(clock + 30_000);
      clock += 30_000;
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("unavailable: a retry-after is counted from when the model reported it", async () => {
    const reportedAt = 1_000;
    const state = await fixture("unavailable", {
      args: ["unavailable", "30", "the model is busy", String(reportedAt)],
    });
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      expect(result.result).toBe("unavailable");
      // The report was ten seconds before this step read it.
      expect(result.data?.retryAt).toBe(reportedAt + 30_000);
      const task = await taskDataOf(state);
      expect(task.attempt?.workRetryAt).toBe(reportedAt + 30_000);
      clock += 30_000;
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("unavailable: a retry-after past the bound goes to a person", async () => {
    const state = await fixture("unavailable", {
      args: ["unavailable", "3600", "the provider is overloaded"],
    });
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      expect(result.result).toBe("failed");
      expect(result.data?.reason).toBe("model_unavailable");
      expect(String(result.data?.message)).toContain(
        "the provider is overloaded",
      );
      expect(String(result.data?.message)).toContain(
        new Date(clock + 3_600_000).toISOString(),
      );
      const task = await taskDataOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.attempt?.workWaits ?? 0).toBe(0);
      expect(task.attempt?.workRetryAt ?? null).toBeNull();
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("usage_limit: a retry-after goes to a person and does not retry", async () => {
    const state = await fixture("unavailable", {
      args: ["usage_limit", "175958", "OpenCode Go usage limit reached (monthly, resets in 2d)"],
    });
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      expect(result.result).toBe("failed");
      expect(result.data?.reason).toBe("model_unavailable");
      expect(String(result.data?.message)).toContain(
        "OpenCode Go usage limit reached (monthly, resets in 2d)",
      );
      expect(String(result.data?.message)).toContain(
        new Date(clock + 175_958_000).toISOString(),
      );
      const task = await taskDataOf(state);
      expect(task.phase).toBe("waiting");
      expect(task.attempt?.workWaits ?? 0).toBe(0);
      expect(task.attempt?.workRetryAt ?? null).toBeNull();
      const retry = await state.registry.runStep(
        "dev/retry",
        { from: "work", result: "failed" },
        {
          runId: "retry-run",
          object: { type: "task", id: state.taskKey, data: {} },
        },
      );
      expect(retry.result).toBe("ask");
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("usage_limit: the reset time is counted from when the model reported it", async () => {
    const reportedAt = 1_000;
    const state = await fixture("unavailable", {
      args: [
        "usage_limit",
        "3600",
        "the usage limit is reached",
        String(reportedAt),
      ],
    });
    let clock = 10_000;
    reviewTestHooks.now = () => clock;
    try {
      const result = await runWork(state);
      expect(result.result).toBe("failed");
      expect(String(result.data?.message)).toContain(
        new Date(reportedAt + 3_600_000).toISOString(),
      );
    } finally {
      reviewTestHooks.now = undefined;
    }
  });

  test("unavailable: after the allowed waits the failure goes to a person", async () => {
    const state = await fixture("unavailable");
    // Every wait is a real harness run, so the count is set to one short of the
    // bound instead of running the harness MAX_WORK_WAITS times.
    const waited = await state.store.get("task", state.taskKey);
    if (waited === undefined) throw new Error("task disappeared");
    const data = taskData(waited.data);
    if (data.attempt === undefined) throw new Error("no attempt");
    await state.store.put(
      "task",
      state.taskKey,
      { ...waited.data, attempt: { ...data.attempt, workWaits: MAX_WORK_WAITS - 1 } },
      "test",
    );
    expect((await runWork(state)).result).toBe("unavailable");
    expect((await taskDataOf(state)).attempt?.workWaits).toBe(MAX_WORK_WAITS);
    const last = await runWork(state);
    expect(last.result).toBe("failed");
    expect((await taskDataOf(state)).phase).toBe("waiting");
  });

  test("work_due holds until the recorded time, then lets the work run", async () => {
    const state = await fixture("unavailable");
    await runWork(state);
    const retryAt = (await taskDataOf(state)).attempt?.workRetryAt as number;
    const waits: number[] = [];
    reviewTestHooks.now = () => (waits.length === 0 ? retryAt - 5_000 : retryAt);
    reviewTestHooks.wait = async (ms) => {
      waits.push(ms);
      return true;
    };
    try {
      const due = await state.registry.runStep("dev/work_due", {}, {
        runId: "work-run",
        object: { type: "task", id: state.taskKey, data: {} },
      });
      expect(due.result).toBe("ready");
      expect(waits).toEqual([5_000]);
    } finally {
      reviewTestHooks.now = undefined;
      reviewTestHooks.wait = undefined;
    }
  });

  test("a plain failure is not waited for", async () => {
    const state = await fixture("fail");
    expect((await runWork(state)).result).toBe("failed");
    expect((await taskDataOf(state)).attempt?.workWaits ?? 0).toBe(0);
  });

  test("failed: the harness failed", async () => {
    const state = await fixture("fail");
    const result = await runWork(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("harness");
    expect(String(result.data?.message)).toContain("fake harness");
    expect((await taskDataOf(state)).attempt?.sessionId).toBe("fake-session");
  });

  test("done: uncommitted changes are committed and the work reaches the check", async () => {
    const state = await fixture("dirty");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    expect(gitOrThrow(path, ["status", "--porcelain"])).toBe("");
    expect(gitOrThrow(path, ["log", "-1", "--format=%s"])).toBe(LEFT_UNCOMMITTED_MESSAGE);
    expect(gitOrThrow(path, ["show", "HEAD:dirty.txt"])).toBe("not committed");
    const task = await taskDataOf(state);
    expect(task.brief).toContain("committed what the worker left uncommitted: dirty.txt");
    expect(String(result.data?.message)).toContain("committed what the worker left uncommitted: dirty.txt");
  });

  test("a worker's progress note is not committed with the changes it left", async () => {
    const state = await fixture("dirty-note");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    expect(gitOrThrow(path, ["ls-tree", "-r", "--name-only", "HEAD"])).not.toContain(PROGRESS_FILE);
    expect(gitOrThrow(path, ["status", "--porcelain"])).toBe(`?? ${PROGRESS_FILE}`);
    expect(gitOrThrow(path, ["show", "HEAD:dirty.txt"])).toBe("not committed");
    expect(readFileSync(join(path, PROGRESS_FILE), "utf8")).toBe("left: dirty note\n");
  });

  test("failed: a failed harness still names the files it left", async () => {
    const state = await fixture("dirty-fail");
    const result = await runWork(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("harness");
    expect(result.data?.files).toEqual(["dirty.txt"]);
    expect(String(result.data?.message)).toContain("dirty.txt");
  });

  test("a new change in the main checkout is reported and left alone", async () => {
    const state = await fixture("main-change");
    const main = state.remote.repository;
    writeFileSync(join(main, "before.txt"), "already changed\n");

    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    const line = "changed the main checkout: main-only.txt";
    const task = await taskDataOf(state);
    expect(task.brief).toContain(line);
    expect(task.brief).not.toContain("before.txt");
    expect(task.attempt?.finalMessage).toBe(line);
    expect(String(result.data?.message)).toContain(line);
    expect(readFileSync(join(main, "main-only.txt"), "utf8")).toBe(
      "changed outside the worktree\n",
    );
  });

  test("a commit on the main clone's branch with a clean tree is reported (T-0739)", async () => {
    const state = await fixture("main-commit");
    const main = state.remote.repository;
    const before = gitOrThrow(main, ["rev-parse", "HEAD"]).trim();

    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    const after = gitOrThrow(main, ["rev-parse", "HEAD"]).trim();
    expect(after).not.toBe(before);
    const line = `changed the main checkout: ${gitOrThrow(main, ["symbolic-ref", "--short", "HEAD"]).trim()} (moved ${before.slice(0, 7)}..${after.slice(0, 7)})`;
    const task = await taskDataOf(state);
    expect(task.brief).toContain(line);
    expect(task.attempt?.finalMessage).toBe(line);
    expect(String(result.data?.message)).toContain(line);
  });

  test("a commit pushed to the remote's main during work is not a finding (T-0739)", async () => {
    const state = await fixture("main-pushed");
    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    const task = await taskDataOf(state);
    expect(String(task.attempt?.finalMessage ?? "")).not.toContain("changed the main checkout");
    expect(String(result.data?.message ?? "")).not.toContain("changed the main checkout");
  });

  test("dev's own fast-forward of the main clone during work is not a finding (T-0739)", async () => {
    const state = await fixture("main-fast-forward");
    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    const task = await taskDataOf(state);
    expect(String(task.attempt?.finalMessage ?? "")).not.toContain("changed the main checkout");
    expect(String(result.data?.message ?? "")).not.toContain("changed the main checkout");
  });

  test("a further edit to a file the main checkout already had changed is reported", async () => {
    const state = await fixture("main-change-again");
    const main = state.remote.repository;
    writeFileSync(join(main, "before.txt"), "already changed\n");

    const result = await runWork(state);
    expect(result.result).toBe("nothing");
    const line = "changed the main checkout: before.txt";
    const task = await taskDataOf(state);
    expect(task.brief).toContain(line);
    expect(task.attempt?.finalMessage).toBe(line);
    expect(String(result.data?.message)).toContain(line);
    expect(readFileSync(join(main, "before.txt"), "utf8")).toBe(
      "already changed\nedited again outside the worktree\n",
    );
  });

  test("a change in the main checkout is reported even when the worker crashes", async () => {
    const state = await fixture("throw-main-change");
    const main = state.remote.repository;

    const result = await runWork(state);
    expect(result.result).toBe("failed");
    expect(result.data?.reason).toBe("harness");
    const line = "changed the main checkout: main-only.txt";
    const task = await taskDataOf(state);
    expect(task.brief).toContain(line);
    expect(task.attempt?.finalMessage).toBe(line);
    expect(String(result.data?.message)).toContain(line);
    expect(readFileSync(join(main, "main-only.txt"), "utf8")).toBe(
      "changed outside the worktree\n",
    );
  });

  test("an empty worker.args is passed, not the flow's args", async () => {
    const state = await fixture("nothing", { args: [] });
    const result = await state.registry.runStep("dev/work", {}, {
      runId: "work-run",
      object: { type: "task", id: state.taskKey, data: {} },
      params: { args: ["commit"] },
    });
    expect(result.result).toBe("nothing");
    const record = JSON.parse(readFileSync(state.record, "utf8")) as {
      readonly args: readonly string[];
    };
    expect(record.args).toEqual([]);
  });

  test("the prompt is the worker brief, the body and the rework sections", async () => {
    const state = await fixture("nothing", {
      workerBrief: "Repository brief: stay in the worktree.",
    });
    await runWork(state);
    const { prompt, cwd } = readRecord(state);
    expect(prompt.startsWith("Repository brief: stay in the worktree.")).toBe(
      true,
    );
    expect(prompt).toContain("Write the worker file.");
    expect(prompt).toContain("## Rework 1 (review)");
    expect(prompt).toContain("Add the detail the review asked for.");
    expect(prompt).not.toContain("## Changes");
    expect(cwd).toContain(join(".operad-worktrees", state.taskId));
  });

  test("every worker prompt says to change code and commit early, whatever the repository brief", async () => {
    const state = await fixture("nothing", {
      workerBrief: "Repository brief: read everything first.",
    });
    await runWork(state);
    const { prompt } = readRecord(state);
    expect(prompt).toContain(
      "Start changing code and commit early, then continue your research.",
    );
    expect(prompt).toContain("Commit at each working point");
    expect(prompt.indexOf("Start changing code")).toBeGreaterThan(
      prompt.indexOf("Repository brief: read everything first."),
    );
  });

  test("a work stage's brief ends the prompt; a stage without one adds nothing", async () => {
    const withBrief = await fixture("nothing", { workerBrief: "Repository brief." });
    await runWork(withBrief, "work-run", () => undefined, { flowBrief: "Keep the diff small." });
    const { prompt } = readRecord(withBrief);
    expect(prompt.startsWith("Repository brief.")).toBe(true);
    expect(prompt.endsWith("\n\nKeep the diff small.")).toBe(true);
    const without = await fixture("nothing", { workerBrief: "Repository brief." });
    await runWork(without);
    expect(readRecord(without).prompt).not.toContain("Keep the diff small.");
  });

  test("a work stage's workerBrief replaces the repository's brief (T-0380)", async () => {
    const state = await fixture("nothing", { workerBrief: "Repository brief." });
    writeFileSync(join(state.remote.repository, ".operad", "image-brief.md"), "Image brief: draw it yourself.");
    await runWork(state, "work-run", () => undefined, {
      flowWorkerBrief: ".operad/image-brief.md",
      flowBrief: "Keep it small.",
    });
    const { prompt } = readRecord(state);
    expect(prompt.startsWith("Image brief: draw it yourself.")).toBe(true);
    expect(prompt).not.toContain("Repository brief.");
    expect(prompt.endsWith("\n\nKeep it small.")).toBe(true);
  });

  test("a work stage's workerBrief file must exist (T-0380)", async () => {
    const dir = tempRootSync("operad-wb-");
    mkdirSync(join(dir, ".operad"));
    writeFileSync(
      join(dir, ".operad", "dev.json"),
      JSON.stringify({
        flows: { image: { stages: [{ stage: "work", workerBrief: ".operad/missing.md" }, { stage: "human" }] } },
      }),
    );
    let message = "";
    try {
      await readDevSettings(dir);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("flows.image.stages[0].workerBrief");
    writeFileSync(join(dir, ".operad", "missing.md"), "here now");
    await readDevSettings(dir);
    const other = tempRootSync("operad-wb-");
    mkdirSync(join(other, ".operad"));
    writeFileSync(join(other, ".operad", "brief.md"), "here");
    writeFileSync(
      join(other, ".operad", "dev.json"),
      JSON.stringify({
        flows: { image: { stages: [{ stage: "work", workerBrief: join(other, ".operad", "brief.md") }, { stage: "human" }] } },
      }),
    );
    let absolute = "";
    try {
      await readDevSettings(other);
    } catch (error) {
      absolute = String(error);
    }
    expect(absolute).toContain("flows.image.stages[0].workerBrief");
    expect(absolute).toContain("relative");
  });

  test("a work stage with commit true commits what the worker wrote (T-0380)", async () => {
    const state = await fixture("dirty");
    const result = await runWork(state, "work-run", () => undefined, { flowCommit: true });
    expect(result.result).toBe("done");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    expect(gitOrThrow(path, ["status", "--porcelain"]).trim()).toBe("");
    const subject = gitOrThrow(path, ["log", "-1", "--format=%s"]).trim();
    expect(subject.startsWith(`${state.taskId}: `)).toBe(true);
    expect(gitOrThrow(path, ["show", "--stat", "--format=", "HEAD"])).toContain("dirty.txt");
  });

  test("commit true from the step's own params commits every attempt, including a later one (T-0724)", async () => {
    const state = await fixture("dirty-each");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    for (const [run, file] of [["work-run", "each-0.txt"], ["rework-run", "each-1.txt"]] as const) {
      // The second pass is a rework: the worktree step revisits the branch, merging main, as a reject does.
      if (run === "rework-run") {
        await advanceMain(state.remote, "main.txt", "moved\n", "main moves");
        expect((await state.registry.runStep("dev/worktree", {}, {
          runId: "rework-visit",
          object: { type: "task", id: state.taskKey, data: {} },
        })).result).toBe("ready");
      }
      // A flow gives the stage's params as the step's own; the run's params carry none of them.
      const result = await state.registry.runStep("dev/work", { flowCommit: true }, {
        runId: run,
        object: { type: "task", id: state.taskKey, data: {} },
        params: {},
      });
      expect(result.result).toBe("done");
      expect(gitOrThrow(path, ["status", "--porcelain"]).trim()).toBe("");
      expect(gitOrThrow(path, ["show", "--stat", "--format=", "HEAD"])).toContain(file);
    }
  });

  test("a commit the stage asked for that fails is reported with git's reason (T-0737)", async () => {
    const state = await fixture("dirty");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    const gitDir = gitOrThrow(path, ["rev-parse", "--absolute-git-dir"]).trim();
    writeFileSync(join(gitDir, "index.lock"), "");
    const result = await runWork(state, "work-run", () => undefined, { flowCommit: true });
    expect(result.result).toBe("failed");
    const message = String(result.data?.message);
    expect(message).toContain("uncommitted changes");
    expect(message).toContain("git add failed");
  });

  test("a work stage with commit true and nothing left is not an error (T-0380)", async () => {
    const state = await fixture("nothing");
    const result = await runWork(state, "work-run", () => undefined, { flowCommit: true });
    expect(result.result).toBe("nothing");
  });

  test("a work stage with commit false still commits what the worker left (T-0380)", async () => {
    const state = await fixture("dirty");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    expect(gitOrThrow(path, ["status", "--porcelain"])).toBe("");
    expect(gitOrThrow(path, ["log", "-1", "--format=%s"])).toBe(LEFT_UNCOMMITTED_MESSAGE);
    expect(gitOrThrow(path, ["show", "HEAD:dirty.txt"])).toBe("not committed");
  });

  test("a conflict left by the worktree step starts the prompt", async () => {
    const state = await fixture("nothing");
    const worktree = join(
      state.remote.repository,
      ".operad-worktrees",
      state.taskId,
    );
    await commitIn(worktree, "README.md", "# branch\n", "branch changes readme");
    await advanceMain(
      state.remote,
      "README.md",
      "# main\n",
      "main changes readme",
    );
    const conflict = await state.registry.runStep("dev/worktree", {}, {
      runId: "conflict-run",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(conflict.result).toBe("conflict");

    await runWork(state, "conflict-work");
    const { prompt } = readRecord(state);
    expect(
      prompt.startsWith("The worktree has an unresolved merge conflict"),
    ).toBe(true);
    expect(prompt).toContain("- README.md");
    expect(prompt).toContain("Start by resolving every conflict");
  });

  test("beforeAttempt merge-main hands an open conflict to the worker instead of failing", async () => {
    const state = await fixture("resolve-conflict");
    const worktree = join(
      state.remote.repository,
      ".operad-worktrees",
      state.taskId,
    );
    await commitIn(worktree, "README.md", "# branch\n", "branch changes readme");
    await advanceMain(
      state.remote,
      "README.md",
      "# main\n",
      "main changes readme",
    );
    const conflict = await state.registry.runStep("dev/worktree", {}, {
      runId: "before-conflict-run",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(conflict.result).toBe("conflict");

    const result = await state.registry.runStep("dev/work", {}, {
      runId: "before-conflict-work",
      object: { type: "task", id: state.taskKey, data: {} },
      params: { beforeAttempt: "merge-main" },
    });
    expect(result.result).toBe("done");
    expect(result.data?.reason).toBeUndefined();
    expect(readRecord(state).prompt.startsWith(
      "The worktree has an unresolved merge conflict",
    )).toBe(true);
    expect(gitOrThrow(worktree, ["show", "HEAD:README.md"])).toBe("# both");
  });

  test("a worker's conflict commit keeps main's MUTATIONS.md rows first", async () => {
    const base = "# Mutation records\n\n| id | file |\n|---|---|\n| T-1-M1 | a.ts |\n";
    const taskSection = "\n## T-2 — task rows\n\n| id | file |\n|---|---|\n| T-2-M1 | b.ts |\n";
    const mainSection = "\n## T-3 — main rows\n\n| id | file |\n|---|---|\n| T-3-M1 | c.ts |\n";
    const state = await fixture("resolve-wrong-mutations", {
      base: {
        ".gitattributes": "MUTATIONS.md merge=union\n**/MUTATIONS.md merge=union\n",
        "MUTATIONS.md": base,
      },
    });
    const path = join(state.remote.repository, ".operad-worktrees", state.taskId);
    await commitIn(path, "MUTATIONS.md", `${base}${taskSection}`, "task appends a row");
    await commitIn(path, "README.md", "# branch\n", "task changes readme");
    await advanceMain(
      state.remote,
      "MUTATIONS.md",
      `${base}${mainSection}`,
      "main appends a row",
    );
    await advanceMain(state.remote, "README.md", "# main\n", "main changes readme");
    const conflict = await state.registry.runStep("dev/worktree", {}, {
      runId: "mutations-conflict",
      object: { type: "task", id: state.taskKey, data: {} },
    });
    expect(conflict.result).toBe("conflict");

    // The worker commits the union order; dev puts main's rows back first.
    writeFileSync(
      join(path, ".wrong-mutations"),
      `${base}${taskSection}${mainSection}`,
    );
    const result = await runWork(state, "mutations-work");
    expect(result.result).toBe("done");
    const expected = `${base}${mainSection}${taskSection}`;
    expect(readFileSync(join(path, "MUTATIONS.md"), "utf8")).toBe(expected);
    expect(gitOrThrow(path, ["show", "HEAD:MUTATIONS.md"])).toBe(expected.trimEnd());
  });
});

const realTest = process.env.OPERAD_TEST_RADIAN === "1" ? test : test.skip;

realTest(
  "runs the real radian (set OPERAD_TEST_RADIAN=1 to enable this test)",
  async () => {
    const modulePath = new URL(
      "../../../harness/radian/src/index.ts",
      import.meta.url,
    ).href;
    const module = (await import(modulePath)) as {
      readonly createRadianHarnessPlugin: () => unknown;
    };
    const state = await fixture("nothing", {
      workerUse: "radian/agent",
      args: [],
      plugins: [module.createRadianHarnessPlugin()],
    });
    const result = await runWork(state, "real-run");
    expect(["done", "nothing", "failed"]).toContain(result.result);
    const task = await taskDataOf(state);
    expect(task.attempt?.sessionId).not.toBeUndefined();
  },
);

describe("dev/work after main moved", () => {
  const worktreeOf = (state: Fixture) =>
    join(state.remote.repository, ".operad-worktrees", state.taskId);
  const visit = (state: Fixture, runId: string) =>
    state.registry.runStep("dev/worktree", {}, {
      runId,
      object: { type: "task", id: state.taskKey, data: {} },
    });

  test("a rework gets main's commit, and the attempt and Changes say so", async () => {
    const state = await fixture("nothing");
    await advanceMain(state.remote, "main.txt", "moved\n", "main moves");
    const prepared = await visit(state, "rework-run");
    expect(prepared.result).toBe("ready");
    expect(readFileSync(join(worktreeOf(state), "main.txt"), "utf8")).toBe("moved\n");
    const task = await taskDataOf(state);
    const short = gitOrThrow(worktreeOf(state), ["rev-parse", "--short", "origin/main"]);
    expect(task.attempt?.merged).toEqual({ ref: "origin/main", commit: short, conflict: false });
    expect(task.brief).toContain(`] merged origin/main ${short} into the branch (clean)`);
  });

  test("a rework on a dirty worktree commits what was left and merges main", async () => {
    const state = await fixture("nothing", {
      base: { "README.md": "one\ntwo\nthree\nfour\nfive\n" },
    });
    const path = worktreeOf(state);
    writeFileSync(join(path, "left.txt"), "left by the worker\n");
    // A tracked edit in a line main also moves: the merge cannot run until it
    // is committed, but after that the two edits merge cleanly.
    writeFileSync(join(path, "README.md"), "one\nTWO\nthree\nfour\nfive\n");
    writeFileSync(join(path, PROGRESS_FILE), "left: still here\n");
    await advanceMain(state.remote, "README.md", "one\ntwo\nthree\nFOUR\nfive\n", "main moves");

    const prepared = await visit(state, "rework-dirty");
    expect(prepared.result).toBe("ready");
    expect(prepared.data?.leftovers).toEqual(["README.md", "left.txt"]);
    expect((await taskDataOf(state)).brief).toContain(
      "committed what the worker left uncommitted: README.md, left.txt",
    );
    expect(gitOrThrow(path, ["log", "--format=%s", "-3"])).toContain(LEFT_UNCOMMITTED_MESSAGE);
    expect(gitOrThrow(path, ["show", "HEAD:left.txt"])).toBe("left by the worker");
    expect(gitOrThrow(path, ["show", "HEAD:README.md"])).toContain("TWO");
    expect(gitOrThrow(path, ["show", "HEAD:README.md"])).toContain("FOUR");
    expect(gitOrThrow(path, ["ls-tree", "-r", "--name-only", "HEAD"])).not.toContain(PROGRESS_FILE);
    expect(readFileSync(join(path, PROGRESS_FILE), "utf8")).toBe("left: still here\n");
    expect(gitOrThrow(path, ["status", "--porcelain"])).toBe(`?? ${PROGRESS_FILE}`);
  });

  test("a clean merge and no change by the worker is nothing", async () => {
    const state = await fixture("nothing");
    await advanceMain(state.remote, "main.txt", "moved\n", "main moves");
    await visit(state, "rework-run");
    const result = await runWork(state, "rework-work");
    expect(result.result).toBe("nothing");
  });

  test("a clean merge and a commit by the worker is work", async () => {
    const state = await fixture("commit");
    await advanceMain(state.remote, "main.txt", "moved\n", "main moves");
    await visit(state, "rework-run");
    expect((await runWork(state, "rework-work")).result).toBe("done");
  });

  test("a conflicting main is left for the worker and the prompt names the files", async () => {
    const state = await fixture("nothing");
    const path = worktreeOf(state);
    await commitIn(path, "README.md", "# branch\n", "branch changes readme");
    await advanceMain(state.remote, "README.md", "# main\n", "main changes readme");
    const conflict = await visit(state, "rework-run");
    expect(conflict.result).toBe("conflict");
    const task = await taskDataOf(state);
    expect(task.attempt?.merged).toMatchObject({ conflict: true });
    expect(task.brief).toContain("into the branch (conflict)");
    await runWork(state, "rework-work");
    const { prompt } = readRecord(state);
    expect(prompt).toContain("merge of the latest main in progress");
    expect(prompt).toContain("resolving it is part of this attempt");
    expect(prompt).toContain("- README.md");
  });

  test("a merge the worker resolved is work", async () => {
    const state = await fixture("nothing");
    const path = worktreeOf(state);
    await commitIn(path, "README.md", "# branch\n", "branch changes readme");
    await advanceMain(state.remote, "README.md", "# main\n", "main changes readme");
    expect((await visit(state, "rework-run")).result).toBe("conflict");
    // The worker resolves the merge and commits it; the fake reports done.
    writeFileSync(join(path, "README.md"), "# both\n");
    gitOrThrow(path, ["add", "README.md"]);
    gitOrThrow(path, ["-c", "user.name=w", "-c", "user.email=w@example.com", "commit", "-qm", "resolve"]);
    expect((await runWork(state, "rework-work")).result).toBe("done");
  });
});

describe("dev/work with workers", () => {
  const visit = (state: Fixture, runId: string) =>
    state.registry.runStep("dev/worktree", {}, {
      runId,
      object: { type: "task", id: state.taskKey, data: {} },
    });
  const devJson = (state: Fixture) =>
    join(state.remote.repository, ".operad", "dev.json");
  const rewrite = (state: Fixture, change: Record<string, unknown>) => {
    const current = JSON.parse(readFileSync(devJson(state), "utf8")) as Record<string, unknown>;
    writeFileSync(devJson(state), JSON.stringify({ ...current, ...change }, null, 2));
  };
  const fake = (mode: string, extra: Record<string, unknown> = {}) => ({
    use: "fake-harness/agent",
    args: [mode],
    ...extra,
  });
  /** The flow of the question test: the work, and a person to hand it to. */
  const questionFlow = (name: string) => {
    const flow = compileDevFlow(name, [{ stage: "work" }, { stage: "human" }]);
    const plugin = definePlugin({
      name: `test-flows-${name}`,
      kind: "domain",
      version: "0.0.0",
      flows: [flow],
    });
    return { name, plugin };
  };

  test("the old single worker runs as one worker named after its harness", async () => {
    const state = await fixture("commit");
    const result = await runWork(state);
    expect(result.result).toBe("done");
    expect(result.data).toMatchObject({ worker: "fake-harness", work: "work: fake-harness" });
    const task = await taskDataOf(state);
    expect(task.attempt?.worker).toBe("fake-harness");
    expect(task.attempt?.fallbackFrom).toBeNull();
  });

  test("the attempt records the worker the pool picked, the first one listed with room", async () => {
    const state = await fixture("nothing", {
      workers: { first: fake("nothing"), second: fake("nothing") },
    });
    await runWork(state);
    expect((await taskDataOf(state)).attempt?.worker).toBe("first");
  });

  test("a rework goes back to the worker that ran the attempt before", async () => {
    const state = await fixture("nothing", {
      workers: { second: fake("nothing") },
    });
    await runWork(state, "run-1");
    expect((await taskDataOf(state)).attempt?.worker).toBe("second");
    // A worker listed first now has room too; the rework still asks for "second".
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing") } });
    expect((await visit(state, "rework-run")).result).toBe("ready");
    expect((await taskDataOf(state)).attempt?.previousWorker).toBe("second");
    const result = await runWork(state, "run-2");
    expect(result.data).toMatchObject({ worker: "second" });
    const task = await taskDataOf(state);
    expect(task.attempt?.worker).toBe("second");
    expect(task.attempt?.workerChanged).toBeNull();
  });

  test("an attempt that never reached a worker passes the earlier worker on", async () => {
    const state = await fixture("nothing", { workers: { second: fake("nothing") } });
    await runWork(state, "run-1");
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing") } });
    await visit(state, "rework-a");
    // That attempt ended before any work; the next one still goes to "second".
    await visit(state, "rework-b");
    const result = await runWork(state, "run-2");
    expect(result.data).toMatchObject({ worker: "second" });
  });

  test("a rework waits for its worker while another worker is free", async () => {
    const state = await fixture("nothing", {
      workers: { second: fake("nothing") },
    });
    await runWork(state, "run-1");
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing") } });
    await visit(state, "rework-run");
    // Another task holds the only place of "second".
    const places = new FilePlaces(join(state.root, "pool"));
    const held = await places.claim([
      {
        own: "count:repository/second",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let waiting: () => void = () => undefined;
    const sawWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    let finished = false;
    const work = runWork(state, "run-2", (plugin, type) => {
      if (plugin === "pool" && type === "pool.waiting") waiting();
    }).then((result) => {
      finished = true;
      return result;
    });
    await sawWaiting;
    expect(finished).toBe(false);
    await held.release();
    const result = await work;
    expect(result.data).toMatchObject({ worker: "second" });
  });

  test("a rework whose worker is busy shows the wait and the holding task until it is released", async () => {
    const state = await fixture("nothing", { workers: { second: fake("nothing") } });
    await runWork(state, "run-1");
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing") } });
    await visit(state, "rework-run");
    const places = new FilePlaces(join(state.root, "pool"));
    const held = await places.claim([
      {
        own: "count:repository/second",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
        holder: "T-0205",
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let waiting: () => void = () => undefined;
    const sawWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const work = runWork(state, "run-2", (plugin, type) => {
      if (plugin === "pool" && type === "pool.waiting") waiting();
    });
    await sawWaiting;
    const object = await state.store.get("task", state.taskKey);
    if (object === undefined) throw new Error("task disappeared");
    const row = taskViews.row(object);
    expect(row.mark).toBe("retry_wait");
    expect(row.note).toContain("waiting for worker second for 300 seconds: held by T-0205");
    const logPath = join(state.store.root, "logs", "dev", "runs", "run-2", "work.log");
    expect(readFileSync(logPath, "utf8")).toContain(
      "waiting for worker second for 300 seconds: held by T-0205",
    );
    await held.release();
    expect((await work).data).toMatchObject({ worker: "second" });
    expect(readFileSync(logPath, "utf8")).toContain("worker second is free; the work starts");
    const after = await taskDataOf(state);
    expect(after.attempt?.workerWait ?? null).toBeNull();
  });

  test("a rework goes back to its worker when it frees within the rework wait (T-0968)", async () => {
    const clock = manualClock();
    stepTestHooks.workClock = clock;
    stepTestHooks.workerStartClock = clock;
    const state = await fixture("nothing", {
      workers: { second: fake("nothing") },
      clock,
    });
    await runWork(state, "run-1");
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing") } });
    await visit(state, "rework-run");
    const places = new FilePlaces(join(state.root, "pool"));
    const held = await places.claim([
      {
        own: "count:repository/second",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
        holder: "T-0205",
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let sawWait: (line: string) => void = () => undefined;
    const waiting = new Promise<string>((resolve) => {
      sawWait = resolve;
    });
    stepTestHooks.afterWorkerWait = (text) => {
      if (text?.startsWith("waiting for worker second")) sawWait(text);
    };
    const work = runWork(state, "run-2");
    expect(await waiting).toBe("waiting for worker second for 300 seconds: held by T-0205");
    await held.release();
    expect((await work).data).toMatchObject({ worker: "second", work: "work: second" });
    const after = await taskDataOf(state);
    expect(after.attempt?.workerWaitExpired ?? null).toBeNull();
    expect(clock.pending).toBe(0);
  });

  test("a rework goes to another free worker after its rework wait (T-0968)", async () => {
    const clock = manualClock();
    stepTestHooks.workClock = clock;
    stepTestHooks.workerStartClock = clock;
    const state = await fixture("nothing", {
      workers: { second: fake("nothing", { reworkWaitSecs: 5 }) },
      clock,
    });
    await runWork(state, "run-1");
    rewrite(state, { workers: { first: fake("nothing"), second: fake("nothing", { reworkWaitSecs: 5 }) } });
    await visit(state, "rework-run");
    const places = new FilePlaces(join(state.root, "pool"));
    const held = await places.claim([
      {
        own: "count:repository/second",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
        holder: "T-0205",
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let sawWait: (line: string) => void = () => undefined;
    const waiting = new Promise<string>((resolve) => {
      sawWait = resolve;
    });
    stepTestHooks.afterWorkerWait = (text) => {
      if (text?.startsWith("waiting for worker second")) sawWait(text);
    };
    const work = runWork(state, "run-2");
    expect(await waiting).toBe("waiting for worker second for 5 seconds: held by T-0205");
    clock.advance(4_999);
    expect((await taskDataOf(state)).attempt?.workerWait).toContain("for 5 seconds");
    clock.advance(1);
    const result = await work;
    expect(result.data).toMatchObject({
      worker: "first",
      work: "work: first; second did not free in time",
    });
    const after = await taskDataOf(state);
    expect(after.attempt?.workerWaitExpired).toBe("second");
    expect(after.attempt?.workerChanged ?? null).toBeNull();
    expect(
      (JSON.parse(readFileSync(state.record, "utf8")) as { readonly resumeSession: string | null })
        .resumeSession,
    ).toBeNull();
    await held.release();
  });

  test("a worker shared by two pools has one count, whichever pool asks (T-0379)", async () => {
    const state = await fixture("nothing", {
      workers: { shared: fake("nothing") },
      pools: { default: ["shared"], image: ["shared"] },
    });
    const places = new FilePlaces(join(state.root, "pool"));
    // A task of the default pool holds the worker's one place.
    const held = await places.claim([
      {
        own: "count:repository/shared",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
        holder: "T-0001",
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let waiting: () => void = () => undefined;
    const sawWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const work = runWork(
      state,
      "run-1",
      (plugin, type) => {
        if (plugin === "pool" && type === "pool.waiting") waiting();
      },
      { flowPool: "image" },
    );
    await sawWaiting;
    await held.release();
    expect((await work).data).toMatchObject({ worker: "shared" });
  });

  test("a rework whose worker is free shows no wait", async () => {
    const state = await fixture("nothing", { workers: { second: fake("nothing") } });
    await runWork(state, "run-1");
    await visit(state, "rework-run");
    await runWork(state, "run-2");
    const logPath = join(state.store.root, "logs", "dev", "runs", "run-2", "work.log");
    const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    expect(log).not.toContain("waiting for worker");
    expect((await taskDataOf(state)).attempt?.workerWait ?? null).toBeNull();
  });

  test("a work stage's pool is the pool its workers come from (T-0379)", async () => {
    const state = await fixture("nothing", {
      workers: { claude: fake("commit"), codex: fake("nothing") },
      pools: { default: ["claude"], image: ["codex"] },
    });
    const result = await runWork(state, "run-1", undefined, { flowPool: "image" });
    expect(result.data).toMatchObject({ worker: "codex" });
    expect((await taskDataOf(state)).attempt?.worker).toBe("codex");
    // The rework goes back to the same worker inside that pool.
    await visit(state, "rework-run");
    const second = await runWork(state, "run-2", undefined, { flowPool: "image" });
    expect(second.data).toMatchObject({ worker: "codex" });
  });

  test("a worker with a fallback whose step throws does not run the fallback, and the work fails", async () => {
    const state = await fixture("nothing", {
      workers: {
        claude: fake("throw", { fallback: "pi" }),
        pi: fake("nothing"),
      },
    });
    const result = await runWork(state, "run-1");
    expect(result.result).toBe("failed");
    const task = await taskDataOf(state);
    expect(task.phase).toBe("waiting");
    expect(task.attempt?.fallbackFrom).toBeNull();
    // The fallback would have written its own mode to the record.
    expect((JSON.parse(readFileSync(state.record, "utf8")) as { args: string[] }).args).toEqual(["throw"]);
  });

  test("a pool without a fallback never takes another pool's worker (T-0379)", async () => {
    for (const mode of ["unavailable", "usage_limit"]) {
      const state = await fixture("nothing", {
        workers: { claude: fake("commit"), codex: fake(mode) },
        pools: { default: ["claude"], image: ["codex"] },
      });
      const result = await runWork(state, "run-1", undefined, { flowPool: "image" });
      expect(result.result).toBe(mode === "usage_limit" ? "failed" : "unavailable");
      if (mode === "unavailable") {
        expect(typeof result.data?.retryAt).toBe("number");
      } else {
        expect(result.data?.retryAt ?? null).toBeNull();
      }
      // The code worker never ran: the harness's last record is the image worker's.
      expect((JSON.parse(readFileSync(state.record, "utf8")) as { args: string[] }).args).toEqual([mode]);
      expect((await taskDataOf(state)).attempt?.worker).toBe("codex");
    }
  });

  test("a rework whose worker left the stage's pool is replaced inside that pool (T-0379)", async () => {
    const state = await fixture("nothing", {
      workers: { claude: fake("nothing"), codex: fake("nothing") },
      pools: { default: ["claude"], image: ["codex"] },
    });
    await runWork(state, "run-1");
    expect((await taskDataOf(state)).attempt?.worker).toBe("claude");
    await visit(state, "rework-run");
    const second = await runWork(state, "run-2", undefined, { flowPool: "image" });
    expect(second.data).toMatchObject({ worker: "codex", work: "work: codex; claude is no longer in the pool" });
  });

  test("a worker removed from dev.json is replaced and the change is recorded", async () => {
    const state = await fixture("nothing", {
      workers: { gone: fake("nothing") },
    });
    await runWork(state, "run-1");
    rewrite(state, { workers: { other: fake("nothing") } });
    await visit(state, "rework-run");
    const result = await runWork(state, "run-2");
    expect(result.result).toBe("nothing");
    expect(result.data).toMatchObject({
      worker: "other",
      work: "work: other; gone is no longer in the pool",
    });
    const task = await taskDataOf(state);
    expect(task.attempt?.worker).toBe("other");
    expect(task.attempt?.workerChanged).toBe("gone");
  });

  test("a fallback attempt records the worker that ran, and the rework goes to it", async () => {
    const state = await fixture("nothing", {
      workers: {
        claude: fake("usage_limit", { fallback: "pi" }),
        pi: fake("nothing"),
      },
    });
    const first = await runWork(state, "run-1");
    expect(first.data).toMatchObject({
      worker: "pi",
      fallbackFrom: "claude",
      work: "work: pi (fallback from claude)",
    });
    const attempt = (await taskDataOf(state)).attempt;
    expect(attempt?.worker).toBe("pi");
    expect(attempt?.fallbackFrom).toBe("claude");
    await visit(state, "rework-run");
    const second = await runWork(state, "run-2");
    expect(second.data).toMatchObject({ worker: "pi", work: "work: pi" });
    expect((await taskDataOf(state)).attempt?.fallbackFrom).toBeNull();
  });

  test("a rework that runs its asked worker and then its fallback did not wait out the worker", async () => {
    const state = await fixture("nothing", {
      workers: {
        claude: fake("nothing"),
        pi: fake("nothing"),
      },
    });
    await runWork(state, "run-1");
    expect((await taskDataOf(state)).attempt?.worker).toBe("claude");
    rewrite(state, {
      workers: {
        claude: fake("usage_limit", { fallback: "pi" }),
        pi: fake("nothing"),
      },
    });
    await visit(state, "rework-run");
    const second = await runWork(state, "run-2");
    expect(second.data).toMatchObject({
      worker: "pi",
      fallbackFrom: "claude",
      work: "work: pi (fallback from claude)",
    });
    const attempt = (await taskDataOf(state)).attempt;
    expect(attempt?.fallbackFrom).toBe("claude");
    expect(attempt?.workerWaitExpired ?? null).toBeNull();
  });

  test("a rework whose wait expired and whose taking worker fell back still records it", async () => {
    const clock = manualClock();
    stepTestHooks.workClock = clock;
    stepTestHooks.workerStartClock = clock;
    const state = await fixture("nothing", {
      workers: {
        claude: fake("nothing"),
        pi: fake("nothing"),
        x: fake("nothing"),
      },
      clock,
    });
    await runWork(state, "run-1");
    expect((await taskDataOf(state)).attempt?.worker).toBe("claude");
    rewrite(state, {
      workers: {
        claude: fake("nothing", { reworkWaitSecs: 5 }),
        pi: fake("usage_limit", { fallback: "x" }),
        x: fake("nothing"),
      },
    });
    await visit(state, "rework-run");
    const places = new FilePlaces(join(state.root, "pool"));
    const held = await places.claim([
      {
        own: "count:repository/claude",
        ownLimit: 1,
        home: "harness:fake-harness",
        homeLimit: undefined,
        holder: "T-0205",
      },
    ]);
    if (held.kind !== "taken") throw new Error("the place was not free");
    let sawWait: (line: string) => void = () => undefined;
    const waiting = new Promise<string>((resolve) => {
      sawWait = resolve;
    });
    stepTestHooks.afterWorkerWait = (text) => {
      if (text?.startsWith("waiting for worker claude")) sawWait(text);
    };
    const work = runWork(state, "run-2");
    expect(await waiting).toBe("waiting for worker claude for 5 seconds: held by T-0205");
    clock.advance(5_000);
    const result = await work;
    expect(result.data).toMatchObject({
      worker: "x",
      fallbackFrom: "pi",
      work: "work: x (fallback from pi); claude did not free in time",
    });
    const attempt = (await taskDataOf(state)).attempt;
    expect(attempt?.worker).toBe("x");
    expect(attempt?.fallbackFrom).toBe("pi");
    expect(attempt?.workerWaitExpired).toBe("claude");
    await held.release();
  });

  test("a resume's session and answer in the step's params reach the worker", async () => {
    const state = await fixture("nothing");
    expect((await runWork(state, "run-1")).result).toBe("nothing");
    const asked = { prompt: "Run this command? git push origin main", choice: "allow_once" };
    const resumed = await state.registry.runStep(
      "dev/work",
      { resumeSession: "old-session", askAnswer: asked },
      {
        runId: "run-2",
        object: { type: "task", id: state.taskKey, data: {} },
      },
    );
    expect(resumed.result).toBe("nothing");
    const record = JSON.parse(readFileSync(state.record, "utf8")) as {
      readonly resumeSession: string | null;
      readonly askAnswer: { readonly choice?: unknown } | null;
    };
    expect(record.resumeSession).toBe("old-session");
    expect(record.askAnswer?.choice).toBe("allow_once");
  });

  test("a rework resumes the session of the worker it goes back to", async () => {
    const state = await fixture("nothing", { workers: { only: fake("nothing") } });
    await runWork(state, "run-1");
    await visit(state, "rework-run");
    await runWork(state, "run-2");
    const record = JSON.parse(readFileSync(state.record, "utf8")) as {
      readonly resumeSession: string | null;
    };
    expect(record.resumeSession).toBe("fake-session");
  });

  test("a fallback outside the default pool is still the worker a rework goes back to", async () => {
    const state = await fixture("nothing", {
      workers: {
        claude: fake("usage_limit", { fallback: "pi" }),
        pi: fake("nothing"),
      },
      pools: { default: ["claude"] },
    });
    await runWork(state, "run-1");
    expect((await taskDataOf(state)).attempt?.worker).toBe("pi");
    await visit(state, "rework-run");
    const second = await runWork(state, "run-2");
    expect(second.data).toMatchObject({ worker: "pi", work: "work: pi" });
    expect((await taskDataOf(state)).attempt?.workerChanged).toBeNull();
  });

  test("the work reads the main clone's dev.json, not the worktree's older copy", async () => {
    const state = await fixture("nothing", { workers: { old: fake("nothing") } });
    const stale = join(
      state.remote.repository,
      ".operad-worktrees",
      state.taskId,
      ".operad",
      "dev.json",
    );
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, readFileSync(devJson(state)));
    const tree = dirname(dirname(stale));
    gitOrThrow(tree, ["add", "-f", ".operad/dev.json"]);
    gitOrThrow(tree, ["-c", "user.name=w", "-c", "user.email=w@example.com", "commit", "-qm", "old copy"]);
    // main moves on: the worktree keeps the old copy.
    rewrite(state, { workers: { fresh: fake("nothing") } });
    // The attempt records the main clone's file when it starts (ADR 0039 D6);
    // here it started after main moved on.
    const stored = await taskDataOf(state);
    await state.store.put(
      "task",
      state.taskKey,
      { ...stored, attempt: { ...stored.attempt, settingsText: readFileSync(devJson(state), "utf8") } },
      "test",
    );
    const result = await runWork(state);
    expect(result.data).toMatchObject({ worker: "fresh" });
    expect(JSON.parse(readFileSync(stale, "utf8"))).toHaveProperty("workers.old");
  });

  test("an empty answer from git does not make an existing worktree missing", async () => {
    const state = await fixture("commit");
    const stub = silentGit(state.root, "rev-parse --is-inside-work-tree", 2);
    try {
      const result = await runWork(state);
      expect(result.data?.reason).not.toBe("no_worktree");
      expect(result.result).toBe("done");
      expect(stub.calls()).toBeGreaterThanOrEqual(3);
    } finally {
      stub.restore();
    }
  });

  test("a worker's open question shows its text and options, takes a text answer and finishes the work", async () => {
    const askWorker = (name: string) => ({
      use: "fake-harness/agent",
      args: ["ask-open", name],
    });
    const question = questionFlow("question-open");
    const state = await fixture("nothing", {
      workers: { alpha: askWorker("alpha"), beta: askWorker("beta") },
      plugins: [question.plugin],
    });
    const dev = await startDevFlow(state, question.name);
    const timer = new QuestionTimer();
    try {
      const first = dev.runner(timer).run();
      await timer.armed();
      timer.fire();
      expect(await first).toBe("waiting");

      const pending = await listPending(dev.log, state.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        runId: dev.runId,
        object: `task:${state.taskKey}`,
        prompt: "Which loader should the diff use?",
        choices: ["Built-in", "Giallo"],
        questions: [
          {
            id: "loader",
            text: "Which loader should the diff use?",
            choices: [{ label: "Built-in" }, { label: "Giallo" }],
            freeText: true,
          },
        ],
      });
      const waitId = pending[0]?.waitId;
      if (waitId === undefined) throw new Error("the question has no wait id");

      await answerRun({
        log: dev.log,
        flow: dev.flow,
        runId: dev.runId,
        choice: undefined,
        answers: [{ id: "loader", text: "Giallo, with the five token sets kept." }],
        actor: { via: "test", id: "me" },
      });
      await dev.runner().run();

      const record = JSON.parse(readFileSync(state.record, "utf8")) as {
        readonly prompt: string;
        readonly args: readonly string[];
        readonly resumeSession: string | null;
        readonly askAnswer: {
          readonly prompt: string;
          readonly answers?: readonly { readonly id: string; readonly text?: string }[];
        } | null;
      };
      expect(record.args).toEqual(["ask-open", "alpha"]);
      expect(record.resumeSession).toBe("fake-session");
      expect(record.askAnswer?.answers).toEqual([
        { id: "loader", text: "Giallo, with the five token sets kept." },
      ]);
      expect(record.askAnswer?.prompt).toBe("Which loader should the diff use?");
    } finally {
      await dev.log.close();
    }
  }, 30_000);

  test("a text answer within the grace reaches the running worker and finishes the work", async () => {
    const askWorker = (name: string) => ({
      use: "fake-harness/agent",
      args: ["ask-open", name],
    });
    const question = questionFlow("question-open-now");
    const state = await fixture("nothing", {
      workers: { alpha: askWorker("alpha") },
      plugins: [question.plugin],
    });
    const dev = await startDevFlow(state, question.name);
    const timer = new QuestionTimer();
    try {
      const running = dev.runner(timer).run();
      await timer.armed();
      let pending = await listPending(dev.log, state.registry);
      for (let turn = 0; pending.length === 0 && turn < 10_000; turn += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        pending = await listPending(dev.log, state.registry);
      }
      const waitId = pending[0]?.waitId;
      if (waitId === undefined) throw new Error("the running worker's question is not pending");
      await recordAnswer({
        log: dev.log,
        runId: dev.runId,
        waitId,
        choice: undefined,
        answers: [{ id: "loader", text: "Giallo, while the worker still runs." }],
        actor: { via: "test", id: "me" },
      });
      // The flow goes on to its person stage after the work ends.
      await running;
      const facts = await readFacts(dev.log, dev.runId);
      const workResults: Record<string, unknown>[] = [];
      for (const fact of facts) {
        if (
          fact.kind === "step_result" &&
          isRecord(fact.payload) &&
          fact.payload.step === "work"
        ) {
          workResults.push(fact.payload);
        }
      }
      expect(workResults.at(-1)?.result).toBe("done");
    } finally {
      await dev.log.close();
    }
  }, 30_000);

  test("a worker's question is pending on the task, and the answer resumes the same worker and finishes the work", async () => {
    const askWorker = (name: string) => ({
      use: "fake-harness/agent",
      args: ["ask", name],
    });
    const question = questionFlow("question");
    const state = await fixture("nothing", {
      workers: { alpha: askWorker("alpha"), beta: askWorker("beta") },
      plugins: [question.plugin],
    });
    const dev = await startDevFlow(state, question.name);
    const timer = new QuestionTimer();
    try {
      const first = dev.runner(timer).run();
      await timer.armed();
      timer.fire();
      expect(await first).toBe("waiting");

      const pending = await listPending(dev.log, state.registry);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        runId: dev.runId,
        object: `task:${state.taskKey}`,
        prompt: "Run this command? git push origin main",
        choices: ["allow_once", "reject_once"],
      });
      const waitId = pending[0]?.waitId;
      if (waitId === undefined) throw new Error("the question has no wait id");

      // A resume without the pinned worker would take beta, which is first now.
      rewrite(state, {
        workers: { beta: askWorker("beta"), alpha: askWorker("alpha") },
      });
      await answerRun({
        log: dev.log,
        flow: dev.flow,
        runId: dev.runId,
        choice: "allow_once",
        actor: { via: "test", id: "me" },
      });
      await dev.runner().run();

      const facts = await readFacts(dev.log, dev.runId);
      const workResults: Record<string, unknown>[] = [];
      for (const fact of facts) {
        if (
          fact.kind === "step_result" &&
          isRecord(fact.payload) &&
          fact.payload.step === "work"
        ) {
          workResults.push(fact.payload);
        }
      }
      expect(workResults.at(-1)?.result).toBe("done");

      const record = JSON.parse(readFileSync(state.record, "utf8")) as {
        readonly args: readonly string[];
        readonly resumeSession: string | null;
        readonly askAnswer: { readonly choice?: unknown } | null;
      };
      expect(record.args).toEqual(["ask", "alpha"]);
      expect(record.resumeSession).toBe("fake-session");
      expect(record.askAnswer?.choice).toBe("allow_once");
      expect(
        (await listPending(dev.log, state.registry)).some(
          (item) => item.runId === dev.runId && item.choices.includes("allow_once"),
        ),
      ).toBe(false);
    } finally {
      await dev.log.close();
    }
  }, 30_000);
});
