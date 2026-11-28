/** Drives one run: inputs to `decide`, facts to the log, effects to plugins. */

import type { FlowDefinition } from "../flow/types.ts";
import { evolve } from "../kernel/index.ts";
import type { Input, KernelState, StartInput } from "../kernel/types.ts";
import { RunEndedError, SeqConflictError } from "../log/errors.ts";
import type { JsonValue, LogBackend } from "../log/types.ts";
import type {
  AskRecheck,
  AskRequest,
  NoResultFailure,
  PluginStepResult,
  RunObject,
  StepAsker,
  StepLimiter,
} from "../plugin/types.ts";
import { PluginRegistry } from "../plugin/registry.ts";
import type { ObjectRef } from "../plugin/types.ts";
import { messageOf } from "../plugin/errors.ts";
import type { StepEvent, TriggerView } from "../trigger/types.ts";
import { Worker } from "node:worker_threads";
import { KILL_GRACE_MS, REAP_ROUNDS, systemClock, type Clock } from "../platform/index.ts";
import {
  acquireLock,
  runLockPath,
  type LockHandle,
} from "./lock.ts";
import { AskHost, type AskTimer } from "./ask.ts";
import { StepLimits } from "./limits.ts";
import { accessWith, usedGrants } from "./grants.ts";
import { appendInput, applyInput, keepState, readState } from "./service.ts";

/** The wall time a plugin step may take before the run records a failure. */
export const DEFAULT_STEP_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * How long a worker gets to stop what it started before it is terminated. A
 * process-group stop may wait one grace for the sentinel's `ready` and one more
 * after SIGTERM before it sends SIGKILL, so this exceeds both plus latency;
 * terminating sooner would leave the sentinel and its line running. The sweep
 * of what the step left behind runs after the stop, in the same worker, and
 * gets its own budget.
 */
export const REAP_BUDGET_MS = REAP_ROUNDS * (KILL_GRACE_MS + 2000);
export const WORKER_ABORT_GRACE_MS = 2 * KILL_GRACE_MS + 1000 + REAP_BUDGET_MS;

/** How long the run waits for a step's `onNoResult` before it records the failure. */
export const NO_RESULT_TIMEOUT_MS = 30 * 1000;

const STEP_WORKER =new URL("./step-worker.ts", import.meta.url);

interface StepWorkerReply {
  readonly kind: "result";
  readonly ok: boolean;
  readonly result?: PluginStepResult | undefined;
  readonly error?: string | undefined;
}

interface StepWorkerEmit {
  readonly kind: "emit";
  readonly id: number;
  readonly plugin: string;
  readonly event: StepEvent;
}

/** A nested step in the worker asks for, cancels or gives back a place. */
type StepWorkerLimit =
  | {
      readonly kind: "limit";
      readonly id: number;
      readonly use: string;
      readonly key: string;
      readonly concurrent: number;
      /** A wait the step reports for a place it manages itself. */
      readonly report?: boolean;
      /** How many waiters its plugin says are ahead of a reported wait. */
      readonly ahead?: number;
    }
  | { readonly kind: "limit-cancel"; readonly id: number }
  | { readonly kind: "limit-release"; readonly id: number };

/** A step in the worker asks a person, answers a recheck, or stops asking. */
type StepWorkerAsk =
  | {
      readonly kind: "ask";
      readonly id: number;
      readonly request: AskRequest;
      /** The question has a `recheck`, which the worker runs when asked. */
      readonly recheck?: boolean;
    }
  | {
      readonly kind: "ask-rechecked";
      readonly id: number;
      readonly ok: boolean;
      readonly recheck?: AskRecheck;
      readonly error?: string;
    }
  | { readonly kind: "ask-cancel"; readonly id: number }
  | { readonly kind: "grant"; readonly id: number; readonly waitId: string };

function isStepWorkerAsk(value: unknown): value is StepWorkerAsk {
  if (typeof value !== "object" || value === null) return false;
  if (typeof (value as { id?: unknown }).id !== "number") return false;
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "ask-cancel" || kind === "ask-rechecked") return true;
  if (kind === "grant") {
    return typeof (value as { waitId?: unknown }).waitId === "string";
  }
  if (kind !== "ask") return false;
  const request = (value as { request?: unknown }).request;
  return (
    typeof request === "object" &&
    request !== null &&
    typeof (request as { prompt?: unknown }).prompt === "string"
  );
}

/** A question the worker's step has open, as the run's process holds it. */
interface OpenQuestion {
  readonly wait: AbortController;
  /** Takes the worker's reply to the recheck that waits for one. */
  rechecked?: (reply: Extract<StepWorkerAsk, { kind: "ask-rechecked" }>) => void;
}

/**
 * Runs a question's `recheck` in the worker, where the step is. A question that
 * is cancelled, or whose step has ended, gets no reply: its signal ends the wait.
 */
function recheckInWorker(worker: Worker, id: number, question: OpenQuestion): Promise<AskRecheck> {
  return new Promise<AskRecheck>((resolve, reject) => {
    const { signal } = question.wait;
    if (signal.aborted) {
      resolve({ ask: true });
      return;
    }
    const onAbort = (): void => resolve({ ask: true });
    signal.addEventListener("abort", onAbort, { once: true });
    question.rechecked = (reply) => {
      signal.removeEventListener("abort", onAbort);
      if (reply.ok && reply.recheck !== undefined) resolve(reply.recheck);
      else reject(new Error(reply.error ?? "the question could not be checked again"));
    };
    worker.postMessage({ kind: "ask-recheck", id });
  });
}

/** What `StepTimeout` uses to tell time; tests give it their own. */
export interface TimeoutClock {
  readonly now: () => number;
  readonly set: (fire: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const REAL_CLOCK: TimeoutClock = {
  now: () => Date.now(),
  set: (fire, ms) => setTimeout(fire, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * A step's wall time. It stops while a question to a person is open: the
 * person's time is not the step's.
 */
export class StepTimeout {
  private handle: unknown;
  private remaining: number;
  private startedAt = 0;
  private paused = 0;
  private done = false;

  constructor(
    ms: number,
    private readonly fire: () => void,
    private readonly time: TimeoutClock = REAL_CLOCK,
  ) {
    this.remaining = ms;
    this.start();
  }

  private start(): void {
    this.startedAt = this.time.now();
    this.handle = this.time.set(() => {
      this.handle = undefined;
      if (!this.done) this.fire();
    }, this.remaining);
  }

  pause(): void {
    this.paused += 1;
    if (this.paused !== 1 || this.done || this.handle === undefined) return;
    this.time.clear(this.handle);
    this.handle = undefined;
    this.remaining = Math.max(0, this.remaining - (this.time.now() - this.startedAt));
  }

  resume(): void {
    if (this.paused === 0) return;
    this.paused -= 1;
    if (this.paused === 0 && !this.done) this.start();
  }

  clear(): void {
    this.done = true;
    if (this.handle !== undefined) this.time.clear(this.handle);
    this.handle = undefined;
  }
}

function isStepWorkerLimit(value: unknown): value is StepWorkerLimit {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  if (typeof (value as { id?: unknown }).id !== "number") return false;
  if (kind === "limit-cancel" || kind === "limit-release") return true;
  return (
    kind === "limit" &&
    typeof (value as { use?: unknown }).use === "string" &&
    typeof (value as { key?: unknown }).key === "string" &&
    typeof (value as { concurrent?: unknown }).concurrent === "number"
  );
}

function isStepWorkerReply(value: unknown): value is StepWorkerReply {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value as { kind?: unknown }).kind === "result" &&
    "ok" in value &&
    typeof (value as { ok: unknown }).ok === "boolean"
  );
}

function isStepWorkerEmit(value: unknown): value is StepWorkerEmit {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "emit" &&
    typeof (value as { id?: unknown }).id === "number" &&
    typeof (value as { plugin?: unknown }).plugin === "string" &&
    typeof (value as { event?: unknown }).event === "object"
  );
}

export type RunnerOutcome =
  | "progress"
  | "waiting"
  | "blocked"
  | "ended"
  /** The process stopped between steps so a fresh one continues the run. */
  | "handover";

export interface RunnerOptions {
  readonly log: LogBackend;
  readonly flow: FlowDefinition;
  readonly runId: string;
  readonly registry: PluginRegistry;
  readonly clock?: (() => number) | undefined;
  /**
   * The timers that time a step's run. A test passes a fake one to decide when
   * a step times out; the grace a worker gets to stop after an abort stays real.
   * @internal Used by `@operad-io/engine/testing`.
   */
  readonly timers?: Clock | undefined;
  readonly stepTimeoutMs?: number | undefined;
  /** `ask.graceSecs` from config.json: how long `ctx.ask` waits by default. */
  readonly askGraceSecs?: number | undefined;
  /** Starts the grace timer of a question; tests inject theirs. */
  readonly askTimer?: AskTimer | undefined;
  /** How the step's wall time is told; tests move it by hand. */
  readonly timeoutClock?: TimeoutClock | undefined;
  readonly cwd?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The store root; the run lock lives under `<root>/locks/runs`. */
  readonly lockRoot?: string | undefined;
  readonly object?: ObjectRef | undefined;
  /** Fixed JSON the flow starts with; the runner writes it in the start fact. */
  readonly params?: JsonValue | undefined;
  /** The access profile the run starts with; recovery reads it from the log. */
  readonly access?: JsonValue | undefined;
  /** Treat an outstanding step as a crash and recover it first. */
  readonly recover?: boolean | undefined;
  /**
   * Asked between steps, never during one. A reason means this process should
   * stop and let a fresh one continue the run from the next step; the runner
   * records the reason in the run's history and returns "handover".
   */
  readonly handover?: (() => Promise<string | undefined>) | undefined;
  /** The event that started the run, read-only for its steps. */
  readonly trigger?: TriggerView | undefined;
  /** The start fact to use for an idle run, written by the start entry. */
  readonly startInput?: StartInput | undefined;
  /** Sends an event a step emitted, from the plugin that registered it. */
  readonly emit?:
    | ((plugin: string, event: StepEvent) => Promise<void>)
    | undefined;
  /** Called once when the run ends, before the log marks it ended. */
  readonly onEnded?:
    | ((runId: string, state: KernelState) => Promise<void>)
    | undefined;
}

function resultsOf(registry: PluginRegistry, use: string): readonly string[] {
  return registry.stepResults(use) ?? [];
}

function chooseFailure(
  use: string,
  registry: PluginRegistry,
  preferInterrupted: boolean,
): string {
  // A check reports through the wait step, which accepts only "interrupted"
  // as a failure; a plugin step uses the failure result it declares.
  if (preferInterrupted) return "interrupted";
  const results = resultsOf(registry, use);
  if (results.includes("failed")) return "failed";
  if (results.includes("interrupted")) return "interrupted";
  // No declared failure result: name the failure anyway, so the kernel turns
  // it into an interrupted step instead of advancing on a success result.
  return "failed";
}

/**
 * The plugin specifiers when every plugin has one, or undefined when a plugin
 * was registered in memory and cannot be reloaded in a worker.
 */
function allSources(
  sources: readonly (string | undefined)[],
): readonly string[] | undefined {
  const resolved: string[] = [];
  for (const source of sources) {
    if (source === undefined) return undefined;
    resolved.push(source);
  }
  return resolved;
}

export class Runner {
  private readonly log: LogBackend;
  private readonly flow: FlowDefinition;
  private readonly registry: PluginRegistry;
  private readonly clock: () => number;
  private readonly timers: Clock;
  private readonly stepTimeoutMs: number;
  private readonly askGraceSecs: number | undefined;
  private readonly askTimer: AskTimer | undefined;
  private readonly timeoutClock: TimeoutClock;
  /** The failures the runner made itself, for steps that gave no result. */
  private readonly noResult = new WeakMap<PluginStepResult, NoResultFailure>();
  /** The wall time of the step that is running now. */
  private activeTimeout: StepTimeout | undefined;
  private readonly cwd: string | undefined;
  /** The caller's signal; while `run` drives the run it also fires when the run is ended elsewhere. */
  private signal: AbortSignal | undefined;
  private readonly lockRoot: string | undefined;
  private readonly object: ObjectRef | undefined;
  private readonly trigger: TriggerView | undefined;
  private readonly startInput: StartInput | undefined;
  private readonly params: JsonValue | undefined;
  private readonly access: JsonValue | undefined;
  private readonly emitEvent:
    | ((plugin: string, event: StepEvent) => Promise<void>)
    | undefined;
  private readonly onEnded:
    | ((runId: string, state: KernelState) => Promise<void>)
    | undefined;
  private readonly recover: boolean;
  private readonly handover: (() => Promise<string | undefined>) | undefined;
  readonly runId: string;

  constructor(options: RunnerOptions) {
    this.log = options.log;
    this.flow = options.flow;
    this.runId = options.runId;
    this.registry = options.registry;
    this.clock = options.clock ?? (() => Date.now());
    this.timers = options.timers ?? systemClock;
    this.stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.askGraceSecs = options.askGraceSecs;
    this.askTimer = options.askTimer;
    this.timeoutClock = options.timeoutClock ?? {
      now: () => Date.now(),
      set: (fire, ms) => this.timers.setTimeout(fire, ms),
      clear: (handle) => this.timers.clearTimeout(handle),
    };
    this.cwd = options.cwd;
    this.signal = options.signal;
    this.lockRoot = options.lockRoot;
    this.object = options.object;
    this.trigger = options.trigger;
    this.startInput = options.startInput;
    this.emitEvent = options.emit;
    this.onEnded = options.onEnded;
    this.params = options.params;
    this.access = options.access;
    this.recover = options.recover === true;
    this.handover = options.handover;
  }

  /**
   * Takes the run's lock and drives it until it waits for a person, waits for
   * a time or check, or ends. On a recovery start an outstanding step is fed
   * to `recover` before anything else.
   */
  async run(): Promise<RunnerOutcome> {
    let lock: LockHandle | undefined;
    if (this.lockRoot !== undefined) {
      lock = acquireLock(runLockPath(this.lockRoot, this.runId), {
        clock: this.clock,
      });
    }
    const given = this.signal;
    const watch = this.watchForEnd();
    this.signal = given === undefined ? watch.signal : AbortSignal.any([given, watch.signal]);
    try {
      let state = await readState(this.log, this.runId);
      if (state.status === "ended") {
        // Record the end event before ending the run: a crash in between leaves
        // the run active, and the next pass records the same event again.
        await this.onEnded?.(this.runId, state);
        await this.log.endRun(this.runId);
        return "ended";
      }
      let pendingRecovery = this.recover;

      if (pendingRecovery) {
        pendingRecovery = false;
        if (
          state.status === "running" &&
          state.effect !== null &&
          state.effects[state.effect.id] === "outstanding"
        ) {
          const result = await applyInput(
            this.log,
            this.flow,
            this.runId,
            state,
            { kind: "recover" },
            this.clock(),
            "runner",
            `recover:${state.lastSeq}`,
            this.hooks(),
          );
          state = result.state;
        }
      }

      if (state.status === "idle") {
        const result = await this.startIdle(state);
        state = result.state;
      }

      let outcome: RunnerOutcome = "progress";
      while (outcome === "progress") {
        outcome = await this.step(state);
        if (outcome === "progress") {
          state = await readState(this.log, this.runId);
          if (state.status === "running" && (await this.handedOver(state))) {
            return "handover";
          }
        }
      }
      return outcome;
    } finally {
      watch.stop();
      this.signal = given;
      lock?.release();
    }
  }

  /**
   * Fires the returned signal when another process ends the run (a cancel)
   * while this one is inside a step, so the step stops what it started. The
   * run's own end does the same, after the loop has nothing left to do.
   */
  private watchForEnd(): { readonly signal: AbortSignal; readonly stop: () => void } {
    const controller = new AbortController();
    const unsubscribe = this.log.subscribe?.((change) => {
      if (change.runId !== this.runId || controller.signal.aborted) return;
      void readState(this.log, this.runId).then(
        (state) => {
          if (state.status === "ended") controller.abort();
        },
        () => {
          // The next change reads again.
        },
      );
    });
    return {
      signal: controller.signal,
      stop: () => {
        unsubscribe?.();
      },
    };
  }

  /**
   * True when the process should give the run to a fresh one: the caller named
   * a reason, and the line saying so is in the run's history.
   */
  private async handedOver(state: KernelState): Promise<boolean> {
    const reason = await this.handover?.();
    if (reason === undefined) return false;
    try {
      await this.log.append(this.runId, state.lastSeq, [
        { kind: "process_replaced", payload: { reason }, cause: state.lastSeq },
      ]);
    } catch (error) {
      // Another writer moved the run on; the next step asks again.
      if (error instanceof SeqConflictError) return false;
      throw error;
    }
    return true;
  }

  /** Performs one unit of work for the run, or reports why it cannot. */
  async step(stateInput?: KernelState): Promise<RunnerOutcome> {
    let state = stateInput ?? (await readState(this.log, this.runId));
    if (state.status === "ended") return "ended";
    if (state.status === "waiting_person") return "waiting";
    if (state.status === "idle") {
      const result = await this.startIdle(state);
      return result.duplicate ? "blocked" : "progress";
    }

    const effect = state.effect;
    if (effect === null) return "blocked";

    if (effect.kind === "schedule_wake") {
      if (effect.due === null || this.clock() < effect.due) return "blocked";
      const result = await applyInput(
        this.log,
        this.flow,
        this.runId,
        state,
        { kind: "tick" },
        this.clock(),
        "runner",
        `tick:${state.lastSeq}`,
        this.hooks(),
      );
      return result.duplicate ? "blocked" : "progress";
    }

    if (effect.kind === "poll_check") {
      if (effect.check === null) return "blocked";
      const outcome = await this.execute(effect.check, effect.params, true, state.params, state.access);
      if (outcome.result === "ready" || outcome.result === "interrupted") {
        await this.tellNoResult(effect.check, outcome);
        await this.recordResult(state, effect.id, outcome.result, outcome.data);
        return "progress";
      }
      return "blocked";
    }

    if (effect.use === null) return "blocked";

    // A step under a limit key takes its place before it is marked started: a
    // crash while it waits is a step that never began, not a crashed step.
    let limited = false;
    let refusal: PluginStepResult | undefined;
    try {
      const limit = this.registry.stepLimit(effect.use, effect.params);
      if (limit !== undefined) {
        limited = true;
        await this.limits().acquire(
          {
            runId: this.runId,
            effectId: effect.id,
            step: effect.step,
            key: limit.key,
            concurrent: limit.concurrent,
          },
          this.signal,
        );
        // Acquiring a limit appends its own facts, so the state is read again.
        state = await readState(this.log, this.runId);
      }
    } catch (error) {
      refusal = this.failure(effect.use, false, {
        reason: this.signal?.aborted === true ? "aborted" : "error",
        message:
          this.signal?.aborted === true
            ? "the step was cancelled"
            : messageOf(error),
      });
    }

    let outcome: PluginStepResult;
    if (refusal !== undefined) {
      outcome = refusal;
    } else {
      const recovering = state.effectStarted === effect.id;
      if (!recovering) state = await this.markStarted(state, effect);
      const nestedBase = recovering
        ? await this.limits().resetNested(this.runId, effect.id)
        : 0;
      // A recovered step may have just released nested limits; a fresh step's
      // markStarted already kept its state, so this costs no fact read.
      state = await readState(this.log, this.runId);
      outcome = await this.execute(
        effect.use,
        effect.params,
        false,
        state.params,
        accessWith(
          state.access,
          effect.grants,
          await usedGrants(this.log, this.runId),
        ),
        this.limits().limiterFor(this.runId, effect.id, effect.step, nestedBase),
        this.asks().asker(this.runId, effect.id, effect.step, effect.grants ?? []),
      );
    }
    await this.tellNoResult(effect.use, outcome);
    // The step may have opened a question, used a grant or taken a limit slot,
    // each of which appended its own facts.
    state = await readState(this.log, this.runId);
    await this.recordResult(state, effect.id, outcome.result, outcome.data);
    // The result frees the place; the next in line gets it now, or from the
    // next pass of `serve` if this process dies first.
    if (limited) await this.limits().grant();
    return "progress";
  }

  /**
   * Runs the step's `onNoResult` when the runner made `outcome` itself. Called
   * before the result is recorded: a crash in between runs the step's recovery
   * with what the hook wrote already there. The wait for the hook ends at its
   * time limit or when the run is cancelled.
   */
  private async tellNoResult(use: string, outcome: PluginStepResult): Promise<void> {
    const missing = this.noResult.get(outcome);
    if (missing === undefined) return;
    const object = await this.runObject();
    if (this.signalAborted()) return;
    const controller = new AbortController();
    const cancel = (): void => controller.abort(new Error("the run was cancelled"));
    this.signal?.addEventListener("abort", cancel, { once: true });
    const timer = new StepTimeout(
      NO_RESULT_TIMEOUT_MS,
      () => controller.abort(new Error(`it took longer than ${NO_RESULT_TIMEOUT_MS} ms`)),
      this.timeoutClock,
    );
    try {
      await this.registry.stepGaveNoResult(use, missing, {
        runId: this.runId,
        object,
        cwd: this.cwd,
        signal: controller.signal,
      });
    } finally {
      timer.clear();
      this.signal?.removeEventListener("abort", cancel);
    }
  }

  private askHost: AskHost | undefined;

  private asks(): AskHost {
    this.askHost ??= new AskHost({
      log: this.log,
      home: this.registry.home,
      graceSecs: this.askGraceSecs,
      timer: this.askTimer,
      pause: () => {
        const timeout = this.activeTimeout;
        timeout?.pause();
        return () => timeout?.resume();
      },
    });
    return this.askHost;
  }

  private stepLimits: StepLimits | undefined;

  private limits(): StepLimits {
    this.stepLimits ??= new StepLimits({
      log: this.log,
      lockRoot: this.lockRoot,
    });
    return this.stepLimits;
  }

  private hooks(): {
    readonly beforeEnd: (runId: string, state: KernelState) => Promise<void>;
  } {
    return {
      beforeEnd: async (runId, state) => {
        await this.onEnded?.(runId, state);
      },
    };
  }

  /** Applies the run's start fact, using the start entry's metadata when present. */
  private async startIdle(
    state: KernelState,
  ): Promise<{ readonly state: KernelState; readonly duplicate: boolean }> {
    const meta = this.startInput;
    const provided = meta?.access ?? this.access;
    const access =
      provided ?? (meta === undefined ? await this.initialAccess() : undefined);
    this.registry.checkAccess(this.flow.name, access);
    if (meta !== undefined && meta.inputId !== undefined) {
      const start: Input =
        access === undefined || meta.access !== undefined
          ? meta
          : { ...meta, access };
      const result = await appendInput(
        this.log,
        this.flow,
        this.runId,
        state,
        start,
        this.clock(),
      );
      if (result.state.status === "ended") {
        await this.onEnded?.(this.runId, result.state);
        await this.log.endRun(this.runId);
      }
      return { state: result.state, duplicate: false };
    }
    const input: Input =
      meta === undefined
        ? {
            kind: "start",
            ...(this.params === undefined ? {} : { params: this.params }),
            ...(access === undefined ? {} : { access }),
          }
        : {
            kind: "start",
            ...(meta.params === undefined ? {} : { params: meta.params }),
            ...(meta.hops === undefined ? {} : { hops: meta.hops }),
            ...(meta.trigger === undefined ? {} : { trigger: meta.trigger }),
            ...(access === undefined ? {} : { access }),
          };
    const result = await applyInput(
      this.log,
      this.flow,
      this.runId,
      state,
      input,
      this.clock(),
      "runner",
      "start",
      this.hooks(),
    );
    return { state: result.state, duplicate: result.duplicate };
  }

  /**
   * Records that this process began the step. `serve` reads it to tell a
   * crashed step from a fresh one, and the fact names the process that ran it.
   */
  private async markStarted(
    state: KernelState,
    effect: NonNullable<KernelState["effect"]>,
  ): Promise<KernelState> {
    const appended = await this.log.append(this.runId, state.lastSeq, [
      {
        kind: "step_started",
        payload: { step: effect.step, effectId: effect.id, pid: process.pid },
        cause: state.lastSeq,
      },
    ]);
    let next = state;
    for (const fact of appended.facts) next = evolve(next, fact);
    keepState(this.log, this.runId, next);
    return next;
  }

  private async recordResult(
    state: KernelState,
    effectId: string,
    result: string,
    data: object | undefined,
  ): Promise<void> {
    const input: Input =
      data === undefined
        ? { kind: "step_result", effectId, result }
        : {
            kind: "step_result",
            effectId,
            result,
            data: data as unknown as JsonValue,
          };
    try {
      await applyInput(
        this.log,
        this.flow,
        this.runId,
        state,
        input,
        this.clock(),
        "runner",
        `result:${effectId}`,
        this.hooks(),
      );
    } catch (error) {
      // The run was cancelled while the step ran; its result has nowhere to go.
      if (error instanceof RunEndedError) return;
      throw error;
    }
  }

  /** Read afresh: the signal may fire during an await. */
  private signalAborted(): boolean {
    return this.signal?.aborted === true;
  }

  /**
   * Runs a plugin step with a wall-time limit and the cancel signal. A step
   * that throws or overruns becomes a declared failure result; the data says
   * which in words the history view can print.
   *
   * A step whose plugin came from a file runs in a worker thread, so the wall
   * time also bounds a step that never yields to the event loop. A registry
   * built in memory has no file to reload, so its steps stay in this process.
   */
  private async execute(
    use: string,
    params: unknown,
    preferInterrupted: boolean,
    flowParams: JsonValue,
    access: JsonValue,
    limiter?: StepLimiter | undefined,
    asker?: StepAsker | undefined,
  ): Promise<PluginStepResult> {
    if (this.signal?.aborted === true) {
      return this.failure(use, preferInterrupted, {
        reason: "aborted",
        message: "the step was cancelled",
      });
    }

    const object = await this.runObject();
    // A cancel that came while the object was read must not start the step.
    if (this.signalAborted()) {
      return this.failure(use, preferInterrupted, {
        reason: "aborted",
        message: "the step was cancelled",
      });
    }
    const sources =
      this.registry.store.kind === "file"
        ? allSources(this.registry.pluginSources())
        : undefined;
    if (sources !== undefined) {
      return this.executeInWorker(
        use,
        params,
        object,
        sources,
        preferInterrupted,
        flowParams,
        access,
        limiter,
        asker,
      );
    }
    return this.executeHere(
      use,
      params,
      object,
      preferInterrupted,
      flowParams,
      access,
      limiter,
      asker,
    );
  }

  /** The profile given to the runner, or the one the log recorded at start. */
  private async initialAccess(): Promise<JsonValue | undefined> {
    if (this.access !== undefined) return this.access;
    return (await this.log.run(this.runId))?.access;
  }

  /** The step type's own `timeoutSecs`, or the runner's step timeout. */
  private timeoutMsFor(use: string): number {
    const declared = this.registry
      .stepTypes()
      .find((type) => type.name === use)?.timeoutSecs;
    return declared === undefined ? this.stepTimeoutMs : declared * 1000;
  }

  private async runObject(): Promise<RunObject | undefined> {
    if (this.object === undefined) return undefined;
    const stored = await this.registry.store.get(
      this.object.type,
      this.object.id,
    );
    return {
      type: this.object.type,
      id: this.object.id,
      data: stored?.data ?? {},
    };
  }

  private executeInWorker(
    use: string,
    params: unknown,
    object: RunObject | undefined,
    sources: readonly string[],
    preferInterrupted: boolean,
    flowParams: JsonValue,
    access: JsonValue,
    limiter: StepLimiter | undefined,
    asker: StepAsker | undefined,
  ): Promise<PluginStepResult> {
    return new Promise((resolve) => {
      const questions = new Map<number, OpenQuestion>();
      // Waits for a place that the worker's nested steps asked for, by the id
      // the worker gave the request; a finished worker stops them all.
      const waits = new Map<number, AbortController>();
      const held = new Map<number, () => Promise<void>>();
      const worker = new Worker(STEP_WORKER, {
        workerData: {
          sources,
          home: this.registry.home,
          cwd: this.cwd ?? this.registry.workdir,
          storeRoot: this.registry.store.root,
          ...(this.registry.store.location === undefined
            ? {}
            : { store: this.registry.store.location }),
          use,
          params,
          flowParams,
          flow: this.flow,
          access,
          settings: this.registry.pluginSettings(),
          ...(this.trigger === undefined ? {} : { trigger: this.trigger }),
          runId: this.runId,
          ...(object === undefined ? {} : { object }),
        },
      });

      let settled = false;
      let timer: StepTimeout | undefined;
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: PluginStepResult, terminate = true): void => {
        if (settled) return;
        settled = true;
        for (const wait of waits.values()) wait.abort();
        for (const question of questions.values()) question.wait.abort();
        timer?.clear();
        if (this.activeTimeout === timer) this.activeTimeout = undefined;
        this.signal?.removeEventListener("abort", onAbort);
        if (terminate) {
          void worker.terminate();
          resolve(result);
        } else {
          // Give the step a moment to stop the processes it started; the
          // worker is killed anyway when it does not answer in time. The run
          // waits for that cleanup so it never leaves a process behind.
          stopTimer = setTimeout(() => {
            void worker.terminate();
          }, WORKER_ABORT_GRACE_MS);
          worker.once("exit", () => {
            if (stopTimer !== undefined) clearTimeout(stopTimer);
            resolve(result);
          });
        }
      };
      const abortWorker = (): void => {
        try {
          worker.postMessage("abort");
        } catch {
          // The worker ended between the abort and this message.
        }
      };
      const onAbort = (): void => {
        abortWorker();
        finish(
          this.failure(use, preferInterrupted, {
            reason: "aborted",
            message: "the step was cancelled",
          }),
          false,
        );
      };

      timer = new StepTimeout(
        this.timeoutMsFor(use),
        () => {
          abortWorker();
          finish(
            this.failure(use, preferInterrupted, {
              reason: "timeout",
              message: `the step took longer than ${this.timeoutMsFor(use)} ms`,
            }),
            false,
          );
        },
        this.timeoutClock,
      );
      this.activeTimeout = timer;
      this.signal?.addEventListener("abort", onAbort, { once: true });

      worker.on("message", (message: unknown) => {
        if (settled) {
          // The step answered after an abort: it has stopped what it started.
          if (isStepWorkerReply(message)) void worker.terminate();
          // Its cleanup may give a place back, and waits to hear that it did.
          // Nothing else it sends now is served: its questions are over.
          else if (isStepWorkerLimit(message) && message.kind === "limit-release") {
            void this.serveLimit(message, limiter, worker, waits, held);
          }
          return;
        }
        if (isStepWorkerLimit(message)) {
          void this.serveLimit(message, limiter, worker, waits, held);
          return;
        }
        if (isStepWorkerAsk(message)) {
          void this.serveAsk(message, asker, worker, questions);
          return;
        }
        if (isStepWorkerEmit(message)) {
          void (async () => {
            try {
              if (this.emitEvent === undefined) {
                throw new Error("no event destination is configured");
              }
              await this.emitEvent(message.plugin, message.event);
              worker.postMessage({ kind: "emit-result", id: message.id, ok: true });
            } catch (error) {
              worker.postMessage({
                kind: "emit-result",
                id: message.id,
                ok: false,
                error: messageOf(error),
              });
            }
          })();
          return;
        }
        if (isStepWorkerReply(message) && message.ok && message.result) {
          finish(message.result);
          return;
        }
        finish(
          this.failure(use, preferInterrupted, {
            reason: "error",
            message:
              isStepWorkerReply(message) && message.error !== undefined
                ? message.error
                : "the step failed",
          }),
        );
      });
      worker.once("error", (error) => {
        finish(
          this.failure(use, preferInterrupted, {
            reason: "error",
            message: messageOf(error),
          }),
        );
      });
      worker.once("exit", () => {
        if (stopTimer !== undefined) clearTimeout(stopTimer);
        finish(
          this.failure(use, preferInterrupted, {
            reason: "error",
            message: "the step ended without a result",
          }),
        );
      });
    });
  }

  private async serveAsk(
    message: StepWorkerAsk,
    asker: StepAsker | undefined,
    worker: Worker,
    questions: Map<number, OpenQuestion>,
  ): Promise<void> {
    if (message.kind === "ask-cancel") {
      questions.get(message.id)?.wait.abort();
      return;
    }
    if (message.kind === "ask-rechecked") {
      questions.get(message.id)?.rechecked?.(message);
      return;
    }
    if (message.kind === "grant") {
      try {
        if (asker === undefined) throw new Error("no one takes grants here");
        const used = await asker.useGrant(message.waitId);
        worker.postMessage({ kind: "grant-result", id: message.id, ok: true, used });
      } catch (error) {
        try {
          worker.postMessage({
            kind: "grant-result",
            id: message.id,
            ok: false,
            error: messageOf(error),
          });
        } catch {
          // The worker is gone.
        }
      }
      return;
    }
    const reply = (body: Record<string, unknown>): void => {
      try {
        worker.postMessage({ kind: "ask-result", id: message.id, ...body });
      } catch {
        // The worker is gone; nobody waits for the answer.
      }
    };
    if (asker === undefined) {
      reply({ ok: false, error: "no one takes questions here" });
      return;
    }
    const question: OpenQuestion = { wait: new AbortController() };
    questions.set(message.id, question);
    const request: AskRequest =
      message.recheck === true
        ? { ...message.request, recheck: () => recheckInWorker(worker, message.id, question) }
        : message.request;
    try {
      const outcome = await asker.ask(request, question.wait.signal);
      reply({ ok: true, outcome });
    } catch (error) {
      reply({ ok: false, error: messageOf(error) });
    } finally {
      questions.delete(message.id);
    }
  }

  private async serveLimit(
    message: StepWorkerLimit,
    limiter: StepLimiter | undefined,
    worker: Worker,
    waits: Map<number, AbortController>,
    held: Map<number, () => Promise<void>>,
  ): Promise<void> {
    const reply = (ok: boolean, error?: string): void => {
      try {
        worker.postMessage({
          kind: "limit-result",
          id: message.id,
          ok,
          ...(error === undefined ? {} : { error }),
        });
      } catch {
        // The worker is gone; nobody waits for the answer.
      }
    };
    if (message.kind === "limit-cancel") {
      waits.get(message.id)?.abort();
      return;
    }
    if (message.kind === "limit-release") {
      const release = held.get(message.id);
      held.delete(message.id);
      try {
        await release?.();
        reply(true);
      } catch (error) {
        reply(false, messageOf(error));
      }
      return;
    }
    if (limiter === undefined) {
      reply(false, "no limiter is configured");
      return;
    }
    const wait = new AbortController();
    waits.set(message.id, wait);
    try {
      if (message.report === true) {
        held.set(message.id, await limiter.report({
            key: message.key,
            ...(message.ahead === undefined ? {} : { ahead: message.ahead }),
          }));
        reply(true);
        return;
      }
      const release = await limiter.acquire({
        use: message.use,
        key: message.key,
        concurrent: message.concurrent,
        signal: wait.signal,
      });
      held.set(message.id, release);
      reply(true);
    } catch (error) {
      reply(false, messageOf(error));
    } finally {
      waits.delete(message.id);
    }
  }

  private async executeHere(
    use: string,
    params: unknown,
    object: RunObject | undefined,
    preferInterrupted: boolean,
    flowParams: JsonValue,
    access: JsonValue,
    limiter: StepLimiter | undefined,
    asker: StepAsker | undefined,
  ): Promise<PluginStepResult> {
    const controller = new AbortController();
    const forward = (): void => controller.abort();
    this.signal?.addEventListener("abort", forward, { once: true });

    let timer: StepTimeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = new StepTimeout(
        this.timeoutMsFor(use),
        () => {
          controller.abort();
          resolve("timeout");
        },
        this.timeoutClock,
      );
    });
    this.activeTimeout = timer;

    const step = this.registry.runStep(use, params, {
      runId: this.runId,
      ...(this.cwd === undefined ? {} : { cwd: this.cwd }),
      ...(object === undefined ? {} : { object }),
      params: flowParams,
      flow: this.flow,
      access,
      ...(this.trigger === undefined ? {} : { trigger: this.trigger }),
      ...(this.emitEvent === undefined ? {} : { emit: this.emitEvent }),
      signal: controller.signal,
      ...(limiter === undefined ? {} : { limits: limiter }),
      ...(asker === undefined ? {} : { asker }),
    });
    // After a timeout the plugin may still reject; that rejection is no
    // longer interesting, and must not crash the process.
    step.catch(() => undefined);

    try {
      const raced = await Promise.race([
        step.then((value) => ({ kind: "result" as const, value })),
        timeout.then(() => ({ kind: "timeout" as const })),
      ]);
      if (raced.kind === "timeout") {
        return this.failure(use, preferInterrupted, {
          reason: "timeout",
          message: `the step took longer than ${this.timeoutMsFor(use)} ms`,
        });
      }
      return raced.value;
    } catch (error) {
      return this.failure(use, preferInterrupted, {
        reason: "error",
        message: messageOf(error),
      });
    } finally {
      timer?.clear();
      if (this.activeTimeout === timer) this.activeTimeout = undefined;
      this.signal?.removeEventListener("abort", forward);
    }
  }

  private failure(
    use: string,
    preferInterrupted: boolean,
    data: { readonly reason: "aborted" | "error" | "timeout"; readonly message: string },
  ): PluginStepResult {
    const outcome: PluginStepResult = {
      result: chooseFailure(use, this.registry, preferInterrupted),
      data,
    };
    const { reason, message } = data;
    if (reason !== "aborted") this.noResult.set(outcome, { reason, message });
    return outcome;
  }
}
