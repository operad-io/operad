/**
 * The gate: verify a task's commit with the repository's commands, review its
 * diff with a harness step, and turn a failure into another rework pass. Both
 * steps run git here; the kernel never runs a command or a harness itself.
 */

import {
  closeSync,
  constants as fsConstants,
  existsSync,
  readFileSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkEnvironment } from "./check-host.ts";
import { checkPlaces } from "./places.ts";
import { runPrepare, stepOptions } from "./prepare.ts";
import { runCheckCommands } from "./rerun.ts";
import { runCheckSteadily } from "./notcode.ts";
import { reportFlakyTests } from "./flaky.ts";
import { recordRerunPasses } from "./reruns.ts";
import {
  ReviewGradingError,
  readReviewGrading,
  strictestFixLevel,
  type Grading,
} from "@operad-io/review-grading";
import { isRecord, messageOf, type PluginStepResult, type StepContext } from "@operad-io/engine";
import { appendRework, DevError, type PendingReviewRun, type ReviewFinding, type ReviewNote, type ReviewNotes, type ReviewRecord, type ReviewResult, type ReviewRunRecord, type ReviewRunReason, type ReviewRunRole, type ReworkRecord, type TaskAttempt, type TaskData, type VerifyRecord, type VerifyResult } from "./model.ts";
import {
  assertInsideRepository,
  type CheckCommand,
  type DevSettings,
  type FixLevel,
  type ReviewerFallback,
  reviewerFallbacks,
  type ReviewerSettings,
} from "./settings.ts";
import { reviewWaitKind } from "./waits.ts";
import { appendChange } from "./model.ts";
import { reviewTestHooks } from "./clock.ts";
export { reviewTestHooks };
import { modelErrorIn, modelWaitsForPerson, type ModelErrorInfo } from "./model-error.ts";
import { baseName, commitOf, fetchRemote, git } from "./git.ts";
import {
  briefText,
  cancelledStep,
  claimAllows,
  isRegistered,
  saveTaskGuarded,
  taskContext,
  workBranch,
  type TaskContext,
} from "./steps.ts";
import { releaseFolder } from "@operad-io/engine/platform";
import {
  addedLinesOf,
  incrementOf,
  type Increment,
  fixedCount,
  movesIn,
  type ReviewKind,
  type ReviewSettingsUsed,
  reviewSettingsOf,
  previousLine,
  previousReview,
  severityRank,
  type LineMap,
  type PreviousFinding,
  type ReviewHistoryEntry,
} from "./rework.ts";
import {
  MAX_REVIEW_WAITS,
  reviewWaitMs,
  REVIEW_WAIT_CHUNK_MS,
  STEP_TIMEOUT_SECS,
} from "./timeouts.ts";

/** The gate worktree of a task: `<worktreeRoot>/<task id>-gate`. */
export function gateWorktreePath(
  repositoryPath: string,
  settings: DevSettings,
  taskId: string,
): string {
  const path = resolve(repositoryPath, settings.worktreeRoot, `${taskId}-gate`);
  assertInsideRepository(repositoryPath, path, "worktreeRoot");
  return path;
}

/** The commit a task's branch points at, local first and then the remote. */
export function branchHead(
  repositoryPath: string,
  settings: DevSettings,
  workName: string,
): string | undefined {
  const branch = workBranch(workName);
  const local = commitOf(repositoryPath, branch);
  if (local !== undefined) return local;
  if (settings.remote === undefined) return undefined;
  return commitOf(repositoryPath, `refs/remotes/${settings.remote}/${branch}`);
}

/** The commit the task branched from: the merge base of main and the commit. */
function mergeBase(
  repositoryPath: string,
  settings: DevSettings,
  sha: string,
): string | undefined {
  const result = git(repositoryPath, ["merge-base", baseName(settings), sha]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** Removes whatever is at the gate path and checks a commit out detached. */
export async function recreateGateWorktree(
  home: string,
  repositoryPath: string,
  path: string,
  sha: string,
  settings: DevSettings,
): Promise<string | undefined> {
  if (existsSync(path)) {
    // Whatever keeps a process in it stops first.
    await releaseFolder(home, path);
    if (isRegistered(repositoryPath, path)) {
      const removed = git(repositoryPath, [
        "worktree",
        "remove",
        "--force",
        path,
      ]);
      if (!removed.ok) {
        rmSync(path, { recursive: true, force: true });
        git(repositoryPath, ["worktree", "prune"]);
      }
    } else {
      rmSync(path, { recursive: true, force: true });
    }
  }
  git(repositoryPath, ["worktree", "prune"]);
  mkdirSync(dirname(path), { recursive: true });
  const add = git(repositoryPath, [
    "worktree",
    "add",
    "--detach",
    path,
    sha,
  ]);
  if (add.ok) return undefined;
  return `cannot check out ${sha} at ${path}: ${add.err || add.out}`;
}

function attemptOf(ctx: StepContext, task: TaskData): TaskAttempt {
  return (
    task.attempt ?? {
      number: Math.max(task.attempts, 0) + 1,
      run: ctx.runId,
    }
  );
}

function verifyData(record: VerifyRecord, extra: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return { ...record, ...extra };
}

function recordVerify(
  attempt: TaskAttempt,
  record: VerifyRecord,
): TaskAttempt {
  return { ...attempt, verify: record };
}

/** Step `dev/verify`: run the gate commands on the task's branch head. */
export async function runVerify(
  ctx: StepContext,
): Promise<PluginStepResult> {
  const context = await taskContext(ctx);
  if (!claimAllows(ctx, context.task)) return cancelledStep();
  const task = context.task;
  const attempt = attemptOf(ctx, task);
  const previous = attempt.verify;
  fetchRemote(context.repository.path, context.settings);
  const sha = branchHead(
    context.repository.path,
    context.settings,
    context.workName,
  );
  // A replay of the same run reads the result it already recorded, but only
  // while the branch is still at the commit that result is for: a commit that
  // landed since (T-0290: the worker's last commit, the merge of main) has no
  // result, and review must not see it without a check.
  if (
    previous !== undefined &&
    previous !== null &&
    previous.run === ctx.runId &&
    sha !== undefined &&
    attempt.verified === sha
  ) {
    return {
      result: typeof previous.notCode === "string" ? "not_code" : previous.result,
      data: verifyData(previous, {
        attempt: attempt.number,
        verified: attempt.verified,
        replayed: true,
      }),
    };
  }
  const path = gateWorktreePath(
    context.repository.path,
    context.settings,
    context.taskId,
  );

  const failed = async (
    message: string,
    extra: Readonly<Record<string, unknown>> = {},
  ): Promise<PluginStepResult> => {
    const record: VerifyRecord = {
      result: "fail",
      run: ctx.runId,
      message,
    };
    const written = await saveTaskGuarded(
      ctx,
      context.taskKey,
      {
        ...task,
        phase: "review",
        run: ctx.runId,
        attempts: Math.max(task.attempts, attempt.number),
        attempt: recordVerify(
          { ...attempt, run: ctx.runId, verified: sha ?? null },
          record,
        ),
      },
      "dev:verify",
    );
    if (!written) return cancelledStep();
    return {
      result: "fail",
      data: verifyData(record, {
        attempt: attempt.number,
        verified: sha ?? null,
        worktree: path,
        ...extra,
      }),
    };
  };

  if (sha === undefined) {
    return failed(
      context.settings.remote === undefined
        ? `no branch "${workBranch(context.workName)}" to verify`
        : `no branch "${workBranch(context.workName)}" or "${context.settings.remote}/${workBranch(context.workName)}" to verify`,
    );
  }
  const prepared = await recreateGateWorktree(
    ctx.home,
    context.repository.path,
    path,
    sha,
    context.settings,
  );
  if (prepared !== undefined) return failed(prepared, { sha, verified: sha });
  const prepareFailure = await runPrepare(ctx, context.settings, path);
  if (prepareFailure !== undefined) {
    return failed(prepareFailure.message, {
      sha,
      verified: sha,
      reason: prepareFailure.reason,
      ...(prepareFailure.log === undefined ? {} : { log: prepareFailure.log }),
    });
  }

  const commands = (() => {
    const given = ((ctx.params ?? {}) as { readonly commands?: unknown }).commands;
    return Array.isArray(given)
      ? (given as readonly CheckCommand[])
      : context.settings.gate.commands;
  })();
  const rerun = (() => {
    const given = ((ctx.params ?? {}) as { readonly rerun?: unknown }).rerun;
    return typeof given === "number" ? given : context.settings.check.rerun;
  })();
  const runStep = ctx.runStep;
  if (runStep === undefined) {
    return failed(
      "the kernel did not offer a way to run the gate commands",
      { sha, verified: sha },
    );
  }

  const steady = await runCheckSteadily({
    run: () =>
      runCheckCommands(
        runStep,
        {
          cwd: path,
          timeoutSecs: context.settings.gate.commandTimeoutSecs,
          ...(context.settings.gate.stallSecs === undefined
            ? {}
            : { stallSecs: context.settings.gate.stallSecs }),
          env: checkEnvironment(ctx.settings),
        },
        commands,
        stepOptions(ctx, path),
        rerun,
        checkPlaces(ctx, context.repository, context.settings.gate.places, context.taskKey),
      ),
    limit: context.settings.check.loadLimit,
    flakyLimit: context.settings.check.flakyLoadLimit,
    signal: ctx.signal,
    log: (text) => ctx.logger.write(text),
    logPath: ctx.logger.path,
  });
  if (steady.cancelled === true) return cancelledStep();
  const { checked } = steady;
  await recordRerunPasses(ctx.store, checked.passedOnRerun);
  const flakyNotice = await reportFlakyTests({
    ctx,
    repository: context.repository,
    taskId: context.taskId,
    threshold: context.settings.check.flakyTask,
    flakyPlan: context.settings.check.flakyPlan,
    check: checked,
    loads: steady.loads,
    loadLimit: context.settings.check.flakyLoadLimit,
  });
  const { outcome, hostError } = checked;
  // A notice joins the check's own note, so the task's Changes and the step's history say it.
  const note =
    flakyNotice === undefined
      ? checked.note
      : [checked.note, flakyNotice].filter((part) => part !== undefined).join("; ");

  const outcomeData =
    outcome !== undefined && isRecord(outcome.data) ? outcome.data : {};
  const result: VerifyResult =
    hostError === undefined && outcome?.result === "pass" ? "pass" : "fail";
  const command =
    typeof outcomeData.line === "string" ? outcomeData.line : undefined;
  const log = typeof outcomeData.log === "string" ? outcomeData.log : undefined;
  const failureText =
    hostError ??
    (typeof outcomeData.message === "string" ? outcomeData.message : undefined) ??
    (result === "fail"
      ? `the gate commands failed (${outcome?.result ?? "unknown"})`
      : undefined);
  const failure =
    steady.notCode === undefined
      ? failureText
      : [steady.notCode.cause, failureText].filter((part) => part !== undefined).join("; ");
  // History shows the message before the reason, so a failure carries the notice.
  const message =
    failure !== undefined && flakyNotice !== undefined
      ? `${failure}; ${flakyNotice}`
      : failure;
  const lineNumber =
    typeof outcomeData.lineNumber === "number"
      ? outcomeData.lineNumber
      : undefined;

  const record: VerifyRecord = {
    result,
    run: ctx.runId,
    commands: commands.map((line) => (typeof line === "string" ? line : line.run)),
    ...(command === undefined ? {} : { command }),
    ...(typeof outcomeData.reason === "string" ? { reason: outcomeData.reason } : {}),
    ...(log === undefined ? {} : { log }),
    ...(message === undefined ? {} : { message }),
    ...(lineNumber === undefined ? {} : { lineNumber }),
    ...(steady.notCode === undefined ? {} : { notCode: steady.notCode.cause }),
  };
  const nextAttempt: TaskAttempt = {
    ...recordVerify(attempt, record),
    run: ctx.runId,
    verified: sha,
  };
  const written = await saveTaskGuarded(
    ctx,
    context.taskKey,
    {
      ...task,
      // A check that was not the code waits for a person, not for the worker.
      phase: steady.notCode === undefined ? "review" : "waiting",
      run: ctx.runId,
      attempts: Math.max(task.attempts, attempt.number),
      attempt: nextAttempt,
      ...(note === undefined
        ? {}
        : { brief: appendChange(task.brief, note) }),
    },
    "dev:verify",
  );
  if (!written) return cancelledStep();
  return {
    result: steady.notCode === undefined ? result : "not_code",
    data: verifyData(record, {
      ...(note === undefined ? {} : { note }),
      ...(flakyNotice === undefined ? {} : { reason: flakyNotice }),
      ...(checked.rerun ? { rerun: true } : {}),
      attempt: attempt.number,
      verified: sha,
      worktree: path,
      ...(outcomeData.tail === undefined ? {} : { tail: outcomeData.tail }),
    }),
  };
}

/** The gate commands the attempt's verify ran, from its record. */
function verifiedCommands(verify: VerifyRecord | undefined | null): readonly string[] {
  const named = verify?.commands;
  return Array.isArray(named)
    ? named.filter((line): line is string => typeof line === "string")
    : [];
}

interface FileDiff {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  /** The patch as text, used for its size and its content when included. */
  readonly patch: string;
  /** The bytes of the patch, which is what the size limit counts. */
  readonly bytes: number;
  /** The bytes of the file at the reviewed commit, or at the base when deleted; absent when git could not tell. */
  readonly size?: number | undefined;
  /** Why the file is left out of the prompt, or undefined when it is in it. */
  readonly leftOut: string | undefined;
  readonly binary: boolean;
  /** True when the task deletes the whole file. */
  readonly deleted: boolean;
}

interface Attributes {
  readonly vendored: boolean;
  readonly generated: boolean;
  readonly diffable: boolean;
  readonly binary: boolean;
}

const NO_ATTRIBUTES: Attributes = {
  vendored: false,
  generated: false,
  diffable: true,
  binary: false,
};

/** Reads the attributes that decide whether a file belongs in a review diff. */
function attributesOf(
  repositoryPath: string,
  paths: readonly string[],
): ReadonlyMap<string, Attributes> {
  const map = new Map<string, Attributes>();
  if (paths.length === 0) return map;
  const result = git(
    repositoryPath,
    [
      "check-attr",
      "--stdin",
      "-z",
      "linguist-vendored",
      "linguist-generated",
      "diff",
      "binary",
    ],
    { raw: true, input: `${paths.join("\0")}\0` },
  );
  if (!result.ok) return map;
  const parts = result.out.split("\0");
  for (let index = 0; index + 2 < parts.length; index += 3) {
    const path = parts[index] ?? "";
    const attribute = parts[index + 1] ?? "";
    const value = parts[index + 2] ?? "";
    const current = map.get(path) ?? NO_ATTRIBUTES;
    const set = value !== "unspecified" && value !== "unset";
    if (attribute === "linguist-vendored") {
      map.set(path, { ...current, vendored: set });
    } else if (attribute === "linguist-generated") {
      map.set(path, { ...current, generated: set });
    } else if (attribute === "diff") {
      map.set(path, {
        ...current,
        diffable: value !== "unset" && value !== "binary",
      });
    } else if (attribute === "binary") {
      map.set(path, { ...current, binary: set });
    }
  }
  return map;
}

/** How a file changed, from `git diff --name-status`. */
interface Change {
  readonly status: "added" | "deleted" | "renamed" | "other";
  /** The old path of a renamed file. */
  readonly from: string | undefined;
}

/** The status of every changed file, keyed by its new path. */
function changesOf(
  repositoryPath: string,
  base: string,
  sha: string,
): ReadonlyMap<string, Change> {
  const map = new Map<string, Change>();
  const result = git(
    repositoryPath,
    ["diff", "--name-status", "-M", "-z", base, sha],
    { raw: true },
  );
  if (!result.ok) return map;
  const parts = result.out.split("\0");
  for (let index = 0; index < parts.length; ) {
    const status = parts[index] ?? "";
    if (status.length === 0) {
      index += 1;
      continue;
    }
    if (status.startsWith("R") || status.startsWith("C")) {
      const from = parts[index + 1] ?? "";
      const to = parts[index + 2] ?? "";
      map.set(to, {
        status: status.startsWith("R") ? "renamed" : "other",
        from,
      });
      index += 3;
      continue;
    }
    const path = parts[index + 1] ?? "";
    map.set(path, {
      status: status === "D" ? "deleted" : status === "A" ? "added" : "other",
      from: undefined,
    });
    index += 2;
  }
  return map;
}

/**
 * The changed files with line counts and what the prompt carries for each. A
 * renamed file carries only its edits (one line when it has none); a deleted
 * file carries one line, not its removed lines. The reviewer reads a deleted
 * file with `git show <base>:<path>`.
 */
function diffsOf(
  repositoryPath: string,
  base: string,
  sha: string,
): readonly FileDiff[] {
  const numstat = git(
    repositoryPath,
    ["diff", "--numstat", "-M", "-z", base, sha],
    { raw: true },
  );
  if (!numstat.ok) return [];
  const changes = changesOf(repositoryPath, base, sha);
  const files: FileDiff[] = [];
  const parts = numstat.out.split("\0");
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index] ?? "";
    if (record.length === 0) continue;
    const first = record.indexOf("\t");
    const second = record.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const addedText = record.slice(0, first);
    const removedText = record.slice(first + 1, second);
    let path = record.slice(second + 1);
    let from: string | undefined;
    if (path.length === 0) {
      // A rename: the two paths follow as records of their own.
      from = parts[index + 1] ?? "";
      path = parts[index + 2] ?? "";
      index += 2;
    }
    if (path.length === 0) continue;
    const binary = addedText === "-" || removedText === "-";
    const added = binary ? 0 : Number(addedText) || 0;
    const removed = binary ? 0 : Number(removedText) || 0;
    const change = changes.get(path);
    let patch = "";
    if (binary) {
      patch = "";
    } else if (from !== undefined && added === 0 && removed === 0) {
      patch = `renamed ${from} → ${path}, unchanged\n`;
    } else if (change?.status === "deleted") {
      patch = `${path}: deleted, ${removed} lines (read it with \`git show ${base}:${path}\`)\n`;
    } else {
      patch = git(repositoryPath, [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "-M",
        base,
        sha,
        "--",
        ...(from === undefined ? [path] : [from, path]),
      ]).out;
    }
    files.push({
      path,
      added,
      removed,
      patch,
      bytes: Buffer.byteLength(patch, "utf8"),
      leftOut: undefined,
      binary,
      deleted: change?.status === "deleted",
    });
  }
  return withFileSizes(repositoryPath, base, sha, files, changes);
}

/**
 * The file bytes for each changed file, from its blob at the reviewed commit,
 * or at the base for a deletion. One git call holds every path, NUL-separated,
 * so a path with a newline is still one path.
 */
function withFileSizes(
  repositoryPath: string,
  base: string,
  sha: string,
  files: readonly FileDiff[],
  changes: ReadonlyMap<string, Change>,
): readonly FileDiff[] {
  if (files.length === 0) return files;
  const specs = files.map((file) =>
    changes.get(file.path)?.status === "deleted"
      ? `${base}:${file.path}`
      : `${sha}:${file.path}`,
  );
  const result = git(
    repositoryPath,
    ["cat-file", "--batch-check=%(objectsize)", "-Z"],
    { raw: true, input: `${specs.join("\0")}\0` },
  );
  if (!result.ok) return files;
  const parts = result.out.split("\0");
  return files.map((file, index) => {
    const size = Number(parts[index]);
    return Number.isInteger(size) && size >= 0 ? { ...file, size } : file;
  });
}

interface PreparedDiff {
  readonly files: readonly FileDiff[];
  /** The files that go into the prompt, in path order. */
  readonly included: readonly FileDiff[];
  /** The files left out, with the reason, in path order. */
  readonly leftOut: readonly FileDiff[];
  /** The bytes of every diff the review could carry, not only the included ones. */
  readonly bytes: number;
  /** The files whose diff counts toward the size limit. */
  readonly counted: readonly FileDiff[];
  /** The bytes of the diff text that goes into the prompt. */
  readonly includedBytes: number;
}

/**
 * True when a JavaScript or CSS diff looks like a minified bundle: at least
 * 100 KB with each added and removed line averaging at least 1 KB. The large
 * thresholds keep a normal source file out of this rule. Only a script or
 * stylesheet name can mark a file minified by its name, so `min-max.ts`,
 * `min_heap.py` and `min.go` stay ordinary code.
 */
function isMinified(diff: FileDiff): boolean {
  const name = diff.path.slice(diff.path.lastIndexOf("/") + 1);
  const web = /\.(?:js|mjs|cjs|jsx|css|map)$/i.test(name);
  if (!web) return false;
  if (
    /(?:^|[._-])(?:min|minified)\.(?:js|mjs|cjs|jsx|css)(?:\.map)?$/i.test(name) ||
    /(?:^|[._-])bundle\.(?:js|mjs|cjs|css)(?:\.map)?$/i.test(name)
  ) {
    return true;
  }
  const lines = diff.added + diff.removed;
  return lines > 0 && diff.bytes >= 100_000 && diff.bytes / lines >= 1_000;
}

function reasonFor(
  attributes: Attributes,
  diff: FileDiff,
  maxFileDiffBytes: number,
): string | undefined {
  if (attributes.vendored) return "vendored";
  if (attributes.generated) return "generated";
  if (attributes.binary || diff.binary) return "binary";
  if (!attributes.diffable) return "not diffable";
  if (isMinified(diff)) return "minified";
  if (diff.bytes > maxFileDiffBytes) return "too large";
  return undefined;
}

/**
 * True when a file is left out without counting toward the whole-diff limit:
 * git or `.gitattributes` says not to review it, or it is a minified bundle.
 * A file left out only because its own diff is too large still counts, so a
 * huge real-code file cannot hide from the size check.
 */
function excludedFromSize(
  attributes: Attributes,
  diff: FileDiff,
): boolean {
  return (
    attributes.vendored ||
    attributes.generated ||
    attributes.binary ||
    diff.binary ||
    !attributes.diffable ||
    isMinified(diff)
  );
}

/**
 * Prepares the diff for a review prompt. Vendored, generated, binary and
 * non-diffable files and minified bundles never enter the prompt, and neither
 * does a file whose own diff is over the limit; every one of them is listed so
 * the reviewer knows it exists.
 */
export function normalizePath(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

function prepareDiff(
  repositoryPath: string,
  base: string,
  sha: string,
  reviewer: ReviewerSettings,
  attributesCwd: string = repositoryPath,
): PreparedDiff {
  const diffs = diffsOf(repositoryPath, base, sha);
  const attributes = attributesOf(
    attributesCwd,
    diffs.map((diff) => diff.path),
  );
  const files = diffs.map((diff) => {
    const reason = reasonFor(
      attributes.get(diff.path) ?? NO_ATTRIBUTES,
      diff,
      reviewer.maxFileDiffBytes,
    );
    return { ...diff, leftOut: reason };
  });
  const counted = files.filter(
    (file) => !excludedFromSize(attributes.get(file.path) ?? NO_ATTRIBUTES, file),
  );
  const bytes = counted.reduce((sum, file) => sum + file.bytes, 0);
  const included = files.filter((file) => file.leftOut === undefined);
  const leftOut = files.filter((file) => file.leftOut !== undefined);
  return {
    files,
    included,
    leftOut,
    bytes,
    counted,
    includedBytes: included.reduce((sum, file) => sum + file.bytes, 0),
  };
}

/** The line that tells the reviewer a file was left out, its size, and why. */
export function leftOutLine(file: FileDiff): string {
  const size = file.size === undefined ? "" : `${file.size} bytes, `;
  return `- ${file.path} (${size}+${file.added}/-${file.removed}) — ${file.leftOut ?? "left out"}`;
}

function levelRank(level: FixLevel): number {
  return severityRank(level);
}

function atOrAbove(severity: string, level: FixLevel): boolean {
  return severityRank(severity) >= levelRank(level);
}

/** The line `dev/work` writes into the worker's answer for a main-checkout change. */
const MAIN_CHECKOUT_CHANGE = "changed the main checkout:";

/** An entry of that line that names the main checkout's HEAD moving, not a file. */
const MOVED_HEAD = / \((?:moved|switched) [^)]*\)$/;

/**
 * The paths an attempt's work changed outside its worktree, read from the line
 * the work step wrote into the worker's answer (T-0646).
 */
function mainCheckoutChanges(attempt: TaskAttempt): readonly string[] {
  // An attempt that works in the main clone changes it by design.
  if (attempt.inPlace === true) return [];
  const message = attempt.finalMessage;
  if (typeof message !== "string") return [];
  const paths: string[] = [];
  for (const line of message.split("\n")) {
    const said = line.trim();
    if (!said.startsWith(`${MAIN_CHECKOUT_CHANGE} `)) continue;
    for (const path of said.slice(MAIN_CHECKOUT_CHANGE.length + 1).split(", ")) {
      const named = path.trim();
      if (named.length > 0 && !paths.includes(named)) paths.push(named);
    }
  }
  return paths;
}

/**
 * The major findings dev adds itself for an attempt whose work changed the main
 * checkout: one per named file that no report already blocks on. They are
 * added whatever the reviewer reported, so such an attempt carries the major
 * finding without asking the reviewer for it; the work must make those changes
 * in its own worktree instead.
 */
function mainCheckoutFindings(
  paths: readonly string[],
  reported: readonly ReviewFinding[],
): ReviewFinding[] {
  const blocked = new Set(
    reported
      .filter(
        (finding) =>
          finding.preExisting !== true &&
          finding.pre_existing !== true &&
          atOrAbove(finding.severity, "major"),
      )
      .map((finding) => normalizePath(finding.file)),
  );
  return paths
    .filter((path) => !blocked.has(normalizePath(path)))
    .map((path) =>
      MOVED_HEAD.test(path)
        ? {
            file: path,
            line: 0,
            severity: "major",
            summary: "the work committed in the main checkout",
            trigger: "the work must commit on its own branch in its own worktree instead",
          }
        : {
            file: path,
            line: 0,
            severity: "major",
            summary: "the work changed this file in the main checkout",
            trigger: "the work must make this change in its own worktree instead",
          },
    );
}

/** The counted findings of a failed review, as the task's history and brief show them. */
function describeFindings(findings: readonly ReviewFinding[]): string {
  return findings
    .map(
      (finding) =>
        `${finding.file}:${finding.line} ${finding.severity}: ${finding.summary}`,
    )
    .join("; ");
}

interface FindingShape {
  readonly file: string;
  readonly line: number;
  readonly severity: string;
  readonly summary: string;
  readonly trigger: string;
}

function parseFinding(value: unknown): FindingShape | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.file !== "string" || value.file.length === 0) return undefined;
  const severity = value.severity;
  if (
    severity !== "critical" &&
    severity !== "major" &&
    severity !== "minor"
  ) {
    return undefined;
  }
  // Every field the prompt asks for is required: a finding without them is a
  // malformed report, and the step retries instead of recording a blank one.
  const line = value.line;
  if (typeof line !== "number" || !Number.isFinite(line)) return undefined;
  if (typeof value.summary !== "string") return undefined;
  if (typeof value.trigger !== "string") return undefined;
  return {
    file: value.file,
    line,
    severity,
    summary: value.summary,
    trigger: value.trigger,
  };
}

interface Report {
  readonly findings: readonly FindingShape[];
  readonly verified: readonly string[];
  /** The commit the reviewer says it read; absent when it did not say, which dev refuses. */
  readonly sha?: string;
}

function parseReport(text: string): Report | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (!Array.isArray(value.findings)) return undefined;
  if (!Array.isArray(value.verified)) return undefined;
  if (!value.verified.every((item) => typeof item === "string")) return undefined;
  const findings: FindingShape[] = [];
  for (const item of value.findings) {
    const finding = parseFinding(item);
    if (finding === undefined) return undefined;
    findings.push(finding);
  }
  if (value.sha !== undefined && typeof value.sha !== "string") return undefined;
  return {
    findings,
    verified: value.verified as readonly string[],
    ...(typeof value.sha === "string" ? { sha: value.sha } : {}),
  };
}

/** The flow whose grading the review reads when a stage names none. */
const REVIEW_FLOW = "dev";

/**
 * The repository's grading for this flow. An invalid review.json fails the
 * step the way an invalid dev.json does. A review stage may name its entry.
 */
function gradingOf(context: TaskContext, params: unknown): Grading {
  const given = ((params ?? {}) as { readonly grading?: unknown }).grading;
  const flow = typeof given === "string" && given.length > 0 ? given : REVIEW_FLOW;
  try {
    return readReviewGrading(context.repository.path, flow);
  } catch (error) {
    if (error instanceof ReviewGradingError) {
      throw new DevError(
        "review.json",
        error.message.slice("review.json: ".length),
      );
    }
    throw error;
  }
}

/**
 * When this flow's grading sets no fixLevel, the strictest of dev.json's and
 * every level review.json sets for any flow, so a run never reviews with a
 * weaker level than the repository configures anywhere. Undefined when
 * review.json sets none, which leaves dev.json's.
 */
function strictestElsewhere(context: TaskContext): FixLevel | undefined {
  try {
    const other = strictestFixLevel(context.repository.path);
    if (other === undefined) return undefined;
    return levelRank(other) < levelRank(context.settings.reviewer.fixLevel)
      ? other
      : context.settings.reviewer.fixLevel;
  } catch (error) {
    if (error instanceof ReviewGradingError) {
      throw new DevError("review.json", error.message.slice("review.json: ".length));
    }
    throw error;
  }
}

/** The context with review.json's fixLevel, when set, over dev.json's. */
function gradedContext(
  context: TaskContext,
  params: unknown,
): {
  readonly context: TaskContext;
  readonly grading: Grading;
} {
  const grading = gradingOf(context, params);
  const fixLevel = grading.fixLevel ?? strictestElsewhere(context);
  if (fixLevel === undefined) return { context, grading };
  return {
    grading,
    context: {
      ...context,
      settings: {
        ...context.settings,
        reviewer: { ...context.settings.reviewer, fixLevel },
      },
    },
  };
}

/** The "## Grading" section's lines: the levels and rules, verbatim. */
function gradingLines(grading: Grading): string[] {
  const lines: string[] = [];
  for (const level of ["critical", "major", "minor"] as const) {
    const text = grading.levels?.[level];
    if (text !== undefined) lines.push(`- ${level}: ${text}`);
  }
  for (const rule of grading.rules ?? []) lines.push(`- ${rule}`);
  return lines;
}

/** What a rework round's prompt holds beside the brief. */
interface ReworkPrompt {
  readonly previousSha: string;
  readonly previous: readonly PreviousFinding[];
  readonly commits: string;
  readonly increment: Increment;
}

function reviewPrompt(
  task: TaskData,
  sha: string,
  base: string,
  prepared: PreparedDiff,
  resultPath: string,
  grading: Grading,
  prepare: readonly string[] = [],
  rework?: ReworkPrompt,
  checks: readonly string[] = [],
  mainCheckout: readonly string[] = [],
): string {
  const pieces: string[] = [
    `Review the changes of task ${task.title}.`,
    "## Brief",
    briefText(task).trim(),
  ];
  if (mainCheckout.length > 0) {
    pieces.push(
      "## The main checkout",
      [
        `The work of this attempt left this line in its answer: \`${MAIN_CHECKOUT_CHANGE} ${mainCheckout.join(", ")}\`. It means the work changed files outside its worktree, in the main checkout, and must make those changes in its own worktree instead.`,
        "This is a major finding: report it as a major finding on each of those files.",
      ].join("\n"),
    );
  }
  const graded = gradingLines(grading);
  if (graded.length > 0) pieces.push("## Grading", graded.join("\n"));
  if (rework !== undefined) {
    pieces.push(
      "## Previous review",
      `This is a rework round. The previous review looked at ${rework.previousSha} and found these blocking problems:`,
      rework.previous.length === 0
        ? "(none)"
        : rework.previous.map(previousLine).join("\n"),
      "## Commits since the previous review",
      rework.commits.length === 0 ? "(none)" : rework.commits,
      "## Increment",
      `The task's own diff, restricted to the hunks that changed since ${rework.previousSha}. The full diff is not here; read any file you need.`,
      rework.increment.added.length === 0
        ? "No hunk of the task's own diff changed since the previous review."
        : rework.increment.added,
      ...(rework.increment.removed.length === 0
        ? []
        : [
            "## Removed since the previous review",
            "These hunks of the previous review's diff are gone or changed; this is their old content:",
            rework.increment.removed,
          ]),
    );
  } else if (prepared.included.length === 0) {
    pieces.push("## Diff", "The change has no diff to review.");
  } else {
    pieces.push(
      "## Diff",
      `The diff from the merge base ${base} to the verified commit ${sha}:`,
      prepared.included.map((file) => file.patch).join(""),
    );
  }
  const deleted = prepared.files.filter((file) => file.deleted);
  if (deleted.length > 0) {
    if (rework === undefined) {
      pieces.push(
        "## Deleted files",
        `A file this change deletes whole is listed by name with its line count, not by its removed lines. Read it from the base commit with \`git show ${base}:<path>\`.`,
      );
    } else {
      // The increment holds hunks, and a whole deletion has none: list the
      // deleted files so a rework round still learns what went.
      pieces.push(
        "## Deleted files",
        [
          `These files are deleted whole. Each is listed by name with its line count, not by its removed lines; read one from the base commit with \`git show ${base}:<path>\`:`,
          ...deleted.map((file) => `- ${file.path} (${file.removed} lines)`),
        ].join("\n"),
      );
    }
  }
  if (prepared.leftOut.length > 0) {
    pieces.push(
      "## Files left out of the diff",
      "These files changed but their content is not in the diff:",
      prepared.leftOut.map(leftOutLine).join("\n"),
    );
  }
  if (prepare.length > 0) {
    pieces.push(
      "## The checkout",
      [
        "The checkout you are in is prepared: these commands already ran in it, so do not install anything. Packages of this repository resolve to the code in this checkout.",
        ...prepare.map((line) => `- \`${line}\``),
      ].join("\n"),
    );
  }
  pieces.push(
    "## Checks already run",
    [
      checks.length === 0
        ? "No checks ran on this commit: the repository has none configured."
        : `These checks already passed on this commit:\n${checks.map((line) => `- \`${line}\``).join("\n")}`,
      checks.length === 0
        ? "Do not run the repository's full test suite, nor anything that starts a simulator, a browser or a server. You may run one focused test file to confirm a suspicion, inside this checkout only. Do not copy the checkout elsewhere."
        : "Do not run them again, nor the repository's full test suite, nor anything that starts a simulator, a browser or a server. You may run one focused test file to confirm a suspicion, inside this checkout only. Do not copy the checkout elsewhere.",
    ].join("\n"),
    "## What to write",
    [
      `Write a JSON object to ${resultPath} (inside the worktree you are in). The file must contain exactly (\`sha\` is the commit you reviewed, ${sha}):`,
      `{ "findings": [{ "file": "<path>", "line": <number>, "severity": "critical|major|minor", "summary": "<one line>", "trigger": "<what causes it>" }], "verified": ["<what you checked>"], "sha": "${sha}" }`,
      "List every problem you find; the gate decides which of them are old, not you.",
      ...(rework === undefined
        ? []
        : [
            "Check each previous problem above: in `verified`, write one entry per previous problem that says whether it is fixed or not fixed. Then review the increment.",
          ]),
      "Write only the JSON file. Do not change anything else in the worktree.",
    ].join("\n"),
  );
  return pieces.join("\n\n");
}

/** What one call to a reviewer harness step produced. */
interface ReviewerCall {
  readonly outcome:
    | "report"
    | "invalid"
    | "no_report"
    | "unavailable"
    | "timed_out"
    | "failed";
  readonly report?: Report | undefined;
  readonly message: string;
  /** What the model error said, when the run ended on one. */
  readonly modelError?: ModelErrorInfo | undefined;
}

/** The largest review report the gate reads; anything bigger is not a report. */
const MAX_REPORT_BYTES = 1_000_000;

interface ReportRead {
  readonly text?: string;
  readonly message?: string;
  /** The review folders were not plain directories, or changed during the read. */
  readonly unsafe?: boolean;
}

/**
 * Reads a reviewer report without trusting the path. The reviewer owns the
 * gate worktree and can leave a FIFO or a link at the report path; the file is
 * opened non-blocking without following a link, and the descriptor must still
 * be a bounded regular file before anything is read.
 */
function readReport(
  resultPath: string,
  guard?: () => string | undefined,
): ReportRead {
  const before = guard?.();
  if (guard !== undefined && before === undefined) {
    return {
      message: `the review folders of ${resultPath} are not plain directories`,
      unsafe: true,
    };
  }
  let details;
  try {
    details = lstatSync(resultPath);
  } catch {
    return { message: `the reviewer wrote no report at ${resultPath}` };
  }
  if (!details.isFile()) {
    return {
      message: `the review report at ${resultPath} is not a regular file`,
    };
  }
  if (details.size > MAX_REPORT_BYTES) {
    return {
      message: `the review report at ${resultPath} is over ${MAX_REPORT_BYTES} bytes`,
    };
  }
  let fd: number;
  try {
    fd = openSync(
      resultPath,
      fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW,
    );
  } catch (error) {
    return { message: `cannot read ${resultPath}: ${String(error)}` };
  }
  try {
    // The path may have changed between `lstat` and `open`; the descriptor is
    // what is read, so a swap to a FIFO is caught here and cannot block.
    const opened = fstatSync(fd);
    if (!opened.isFile()) {
      return {
        message: `the review report at ${resultPath} is not a regular file`,
      };
    }
    if (opened.size > MAX_REPORT_BYTES) {
      return {
        message: `the review report at ${resultPath} is over ${MAX_REPORT_BYTES} bytes`,
      };
    }
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      let count: number;
      try {
        count = readSync(fd, buffer, offset, buffer.length - offset, offset);
      } catch (error) {
        return { message: `cannot read ${resultPath}: ${String(error)}` };
      }
      if (count === 0) break;
      offset += count;
    }
    if (guard !== undefined) {
      reviewTestHooks.afterOpen?.();
      // The same plain directories must still be there after the read.
      if (guard() !== before) {
        return {
          message: `the review folders of ${resultPath} changed while the report was read`,
          unsafe: true,
        };
      }
    }
    return { text: buffer.subarray(0, offset).toString("utf8") };
  } finally {
    closeSync(fd);
  }
}

/** The model a harness step names, or its step name when it names none. */
function modelOf(use: string, args: readonly string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--model") {
      const value = args[index + 1];
      return typeof value === "string" && value.length > 0 ? value : use;
    }
    if (arg.startsWith("--model=")) {
      const value = arg.slice("--model=".length);
      return value.length > 0 ? value : use;
    }
  }
  return use;
}

/** The `kind` of the `modelError` a harness reports, when it reports one. */
function modelErrorKind(data: Record<string, unknown>): string | undefined {
  const value = data.modelError;
  if (isRecord(value) && typeof value.kind === "string") return value.kind;
  return undefined;
}

/** What a provider prints when it refuses a request for rate or load. */
const UNAVAILABLE_STDERR =
  /\b(?:HTTP|status(?: code)?)[ :=]+429\b|\btoo many requests\b/i;

/** True when the tail of the harness's own error output names a 429. */
function stderrSaysUnavailable(data: Record<string, unknown>): boolean {
  const tail = data.stderr;
  if (!Array.isArray(tail)) return false;
  return tail.some(
    (line) => typeof line === "string" && UNAVAILABLE_STDERR.test(line),
  );
}

/**
 * Why a reviewer run failed: unavailable, timed out, or anything else. Only
 * the harness's `modelError` (and, when a harness reports none, an anchored
 * phrase in the tail of its error output) says unavailable; a number or a
 * word elsewhere in the data never does.
 */
function failureOutcome(
  data: Record<string, unknown>,
  _message: string,
): "unavailable" | "timed_out" | "failed" {
  const kind = modelErrorKind(data);
  if (kind === "unavailable" || kind === "usage_limit") return "unavailable";
  const reason = typeof data.reason === "string" ? data.reason : undefined;
  if (reason === "wall" || reason === "stall" || reason === "timeout") {
    return "timed_out";
  }
  if (stderrSaysUnavailable(data)) return "unavailable";
  return "failed";
}

/** Where one reviewer call leaves its outcome beside the report it wrote. */
function reviewOutcomePath(resultPath: string): string {
  return resultPath.endsWith(".json")
    ? `${resultPath.slice(0, -".json".length)}.run.json`
    : `${resultPath}.run.json`;
}

function writeReviewOutcome(path: string, call: ReviewerCall): void {
  try {
    writeFileSync(
      path,
      JSON.stringify({
        outcome: call.outcome,
        message: call.message,
        ...(call.report === undefined ? {} : { report: call.report }),
        ...(call.modelError === undefined ? {} : { modelError: call.modelError }),
      }),
    );
  } catch {
    // A sidecar that cannot be written only costs one repeated run after a
    // crash; the review itself still continues.
  }
}

const REVIEW_OUTCOMES: readonly ReviewerCall["outcome"][] = [
  "report",
  "invalid",
  "no_report",
  "unavailable",
  "timed_out",
  "failed",
];

/** The call a crashed review recorded, or undefined when it never answered. */
function readReviewOutcome(resultPath: string): ReviewerCall | undefined {
  const read = readReport(reviewOutcomePath(resultPath));
  if (read.text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(read.text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const outcome = value.outcome;
  if (
    typeof outcome !== "string" ||
    !REVIEW_OUTCOMES.includes(outcome as ReviewerCall["outcome"])
  ) {
    return undefined;
  }
  const message = typeof value.message === "string" ? value.message : "";
  const modelError = modelErrorIn(value);
  if (outcome !== "report") {
    return {
      outcome: outcome as ReviewerCall["outcome"],
      message,
      ...(modelError === undefined ? {} : { modelError }),
    };
  }
  const report = parseReport(JSON.stringify(value.report));
  if (report === undefined) return undefined;
  return { outcome: "report", report, message };
}

/** The report path of one reviewer call, relative to the gate worktree. */
function workspaceReportPath(
  gatePath: string,
  runId: string,
  attempt: number,
  round: number,
  tryNo: number,
): string {
  return join(
    gatePath,
    ".operad",
    "review",
    `${runId}-attempt-${attempt}-review-${round}-try-${tryNo}.json`,
  );
}

/**
 * Makes sure `.operad/review` exists in the gate worktree as plain
 * directories, looking at every component with `lstat` and never following a
 * link. Returns the reason when it cannot, so no report is written there. It
 * creates folders and removes nothing.
 */
function prepareReportFolder(
  gatePath: string,
  create = true,
): string | undefined {
  let folder = gatePath;
  for (const name of [".operad", "review"]) {
    folder = join(folder, name);
    let details = lstatOrUndefined(folder);
    if (details === undefined && create) {
      try {
        mkdirSync(folder);
      } catch {
        // Another process may have made it; look again below.
      }
      details = lstatOrUndefined(folder);
    }
    // Checking only: a folder that is not there holds no report to follow.
    if (details === undefined) return create ? `cannot create ${folder}` : undefined;
    if (!details.isDirectory()) {
      return `${folder} is not a plain directory (a link or a file), so the review report cannot be written under it`;
    }
  }
  return undefined;
}

/**
 * The identity of `.operad` and `.operad/review` when both exist as plain
 * directories, otherwise undefined. Two equal identities mean the same
 * directories were there both times.
 */
function folderIdentity(gatePath: string): string | undefined {
  const parts: string[] = [];
  let folder = gatePath;
  for (const name of [".operad", "review"]) {
    folder = join(folder, name);
    const details = lstatOrUndefined(folder);
    if (details === undefined || !details.isDirectory()) return undefined;
    parts.push(`${details.dev}:${details.ino}`);
  }
  return parts.join("/");
}

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/** The valid report at a path with its text, otherwise undefined. */
function readValidReportText(
  path: string,
  gatePath: string,
): { readonly report: Report; readonly text: string } | undefined {
  const read = readReport(
    path,
    () => folderIdentity(gatePath),
  );
  if (read.text === undefined) return undefined;
  const report = parseReport(read.text);
  return report === undefined ? undefined : { report, text: read.text };
}

/** Copies a valid report to the store record. Returns the failure, if any. */
function copyToStore(storePath: string, text: string): string | undefined {
  try {
    reviewTestHooks.beforeCopy?.();
    writeFileSync(storePath, text);
    return undefined;
  } catch (error) {
    return `cannot write the review record at ${storePath}: ${messageOf(error)} (the report is still in the review workspace)`;
  }
}

/**
 * One call to the reviewer, with its outcome written to disk before it
 * returns. A crash after the model answered therefore reads the outcome back
 * instead of asking the same model again.
 */
async function callReviewer(
  ctx: StepContext,
  context: TaskContext,
  gatePath: string,
  prompt: string,
  reportPath: string,
  storePath: string,
  reviewer: { readonly use: string; readonly args: readonly string[] },
  limits: ReviewSettingsUsed,
  resuming: boolean,
): Promise<ReviewerCall> {
  const call = await callReviewerOnce(
    ctx,
    context,
    gatePath,
    prompt,
    reportPath,
    storePath,
    reviewer,
    limits,
    resuming,
  );
  writeReviewOutcome(reviewOutcomePath(storePath), call);
  return call;
}

/** The reviewer's last words, from what its harness step reported. */
function lastMessageOf(outcome: PluginStepResult): string {
  const data = isRecord(outcome.data) ? outcome.data : {};
  if (typeof data.finalMessage === "string") return data.finalMessage;
  if (typeof data.message === "string") return data.message;
  return "";
}

async function callReviewerOnce(
  ctx: StepContext,
  context: TaskContext,
  gatePath: string,
  prompt: string,
  reportPath: string,
  storePath: string,
  reviewer: { readonly use: string; readonly args: readonly string[] },
  limits: ReviewSettingsUsed,
  resuming: boolean,
): Promise<ReviewerCall> {
  const runStep = ctx.runStep;
  if (runStep === undefined) {
    return {
      outcome: "failed",
      message: "the kernel did not offer a way to run the reviewer",
    };
  }
  const settings = context.settings.reviewer;
  if (resuming && prepareReportFolder(gatePath, false) === undefined) {
    // A valid report already on disk is the answer: a crash between the
    // report and its recorded outcome must not ask the model again. The
    // workspace path comes first; a run whose older prompt named the store
    // path left its report there.
    const inWorkspace = readValidReportText(reportPath, gatePath);
    if (inWorkspace !== undefined) {
      const failure = copyToStore(storePath, inWorkspace.text);
      if (failure !== undefined) return { outcome: "failed", message: failure };
      return { outcome: "report", report: inWorkspace.report, message: "" };
    }
    if (lstatOrUndefined(reportPath) === undefined) {
      const inStore = readValidReport(storePath);
      if (inStore !== undefined) {
        return { outcome: "report", report: inStore, message: "" };
      }
    }
  }
  // The store copy and its sidecar belong to dev; the review workspace is
  // never cleaned.
  for (const stale of [storePath, reviewOutcomePath(storePath)]) {
    try {
      rmSync(stale, { force: true });
    } catch {
      // A record that cannot be removed is overwritten when a report is copied.
    }
  }
  const folderFailure = prepareReportFolder(gatePath);
  if (folderFailure !== undefined) {
    return { outcome: "failed", message: folderFailure };
  }
  if (lstatOrUndefined(reportPath) !== undefined) {
    return {
      outcome: "failed",
      message: `a file already exists at the report path ${reportPath}; it is left as it is and no report is written there`,
    };
  }
  let outcome: PluginStepResult | undefined;
  let thrown: string | undefined;
  try {
    outcome = await runStep(
      reviewer.use,
      {
        prompt,
        cwd: gatePath,
        args: reviewer.args,
        wallTimeSecs: limits.timeoutSecs,
        ...(limits.stallSecs === undefined
          ? {}
          : { stallSecs: limits.stallSecs }),
        resultPath: reportPath,
      },
      // A reviewer run has no step that can wait for a person.
      { ...stepOptions(ctx, gatePath), forms: false },
    );
  } catch (error) {
    thrown = messageOf(error);
  }
  // The reviewer owned the worktree during the call. The folders must still be
  // plain directories (a missing one is a failure too) before anything is read.
  const folders = (): string | undefined => folderIdentity(gatePath);
  if (folders() === undefined) {
    return {
      outcome: "failed",
      message: `${join(gatePath, ".operad", "review")} is not a plain directory any more, so the review report is not read`,
    };
  }
  // How the round is named: a valid report is used whatever the harness
  // result; a file that fails validation is invalid; with no file a timeout or
  // an unavailable model keeps its own rule, and anything else is a report
  // the reviewer could not write.
  const read = readReport(reportPath, folders);
  if (read.unsafe === true) {
    return { outcome: "failed", message: read.message ?? "unsafe report" };
  }
  if (read.text !== undefined) {
    const report = parseReport(read.text);
    if (report === undefined) {
      return {
        outcome: "invalid",
        message: `the review report at ${reportPath} is not the expected JSON`,
      };
    }
    const failure = copyToStore(storePath, read.text);
    if (failure !== undefined) return { outcome: "failed", message: failure };
    return { outcome: "report", report, message: "" };
  }
  if (lstatOrUndefined(reportPath) !== undefined) {
    return {
      outcome: "invalid",
      message: read.message ?? `cannot read ${reportPath}`,
    };
  }
  if (outcome === undefined) {
    const message = thrown ?? "the reviewer did not run";
    return { outcome: failureOutcome({}, message), message };
  }
  const data = isRecord(outcome.data) ? outcome.data : {};
  if (outcome.result !== "done") {
    const message =
      typeof data.message === "string"
        ? data.message
        : `the reviewer ended "${outcome.result}"`;
    const kind = failureOutcome(data, message);
    if (kind === "timed_out" || kind === "unavailable") {
      const modelError = modelErrorIn(data);
      return {
        outcome: kind,
        message,
        ...(modelError === undefined ? {} : { modelError }),
      };
    }
  }
  return { outcome: "no_report", message: lastMessageOf(outcome) };
}

/** The report at a path when it reads and parses, otherwise undefined. */
function readValidReport(resultPath: string): Report | undefined {
  const read = readReport(resultPath);
  if (read.text === undefined) return undefined;
  return parseReport(read.text);
}

function reviewData(
  result: string,
  sha: string,
  extra: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return { result, sha, ...extra };
}

/** The step result a finished review record stands for. */
function stepResultOf(record: ReviewRecord): string {
  if (record.reason === "exhausted") return "exhausted";
  if (record.reason === "out_of_time") return "out_of_time";
  if (record.decision === "passed") return "pass";
  if (record.decision === "findings") return "fail";
  if (record.decision === "unavailable") return "unavailable";
  if (record.decision === "timed_out") return "timed_out";
  if (record.result === "pass" || record.result === "passed") return "pass";
  if (record.result === "fail" || record.result === "findings") return "fail";
  return "failed";
}

/** A review step that runs again after a crash reads the round it recorded. */
function replayReview(
  record: ReviewRecord,
  attempt: TaskAttempt,
): PluginStepResult {
  const stepResult = stepResultOf(record);
  return {
    result: stepResult,
    data: reviewData(stepResult, record.sha ?? "", {
      attempt: attempt.number,
      ...(record.decision === undefined || record.decision === null
        ? {}
        : { decision: record.decision }),
      ...(record.round === undefined || record.round === null
        ? {}
        : { round: record.round }),
      ...(record.model === undefined || record.model === null
        ? {}
        : { model: record.model }),
      ...(record.retryAt === undefined || record.retryAt === null
        ? {}
        : { retryAt: record.retryAt }),
      ...(record.runs === undefined ? {} : { runs: record.runs }),
      ...(record.findings === undefined ? {} : { findings: record.findings }),
      ...(record.verified === undefined ? {} : { verified: record.verified }),
      ...(record.message === undefined || record.message === null
        ? {}
        : { message: record.message }),
      ...(record.reviewSettings === undefined || record.reviewSettings === null
        ? {}
        : { reviewSettings: record.reviewSettings }),
      replayed: true,
    }),
  };
}

interface ReviewAction {
  readonly role: ReviewRunRole;
  readonly reason: ReviewRunReason;
  /** The entry of the fallback list a fallback run uses. */
  readonly fallbackIndex?: number;
}

type ReviewNext =
  | ReviewAction
  | "done"
  | "wait-unavailable"
  | "wait-timed-out"
  | "wait-exhausted"
  | "out-of-time"
  | "failed";

/** Whether two runs used the same reviewer: the primary, or the same fallback. */
function sameRunner(a: ReviewRunRecord, b: ReviewRunRecord): boolean {
  return (
    a.role === b.role &&
    (a.role === "primary" || (a.fallbackIndex ?? 0) === (b.fallbackIndex ?? 0))
  );
}

/** The same run again: same role and, for a fallback, the same list entry. */
function retryOf(last: ReviewRunRecord): ReviewAction {
  return last.role === "fallback"
    ? { role: "fallback", reason: "retry", fallbackIndex: last.fallbackIndex ?? 0 }
    : { role: "primary", reason: "retry" };
}

/**
 * What the next run of a review round is. A report ends the round; an
 * unavailable primary goes to the fallback once; a timeout is retried once on
 * the same model; an invalid report is retried once. Every other state ends
 * the round for a person or for a wait.
 */
export function nextReviewAction(
  runs: readonly ReviewRunRecord[],
  fallback: ReviewerFallback | readonly ReviewerFallback[] | undefined,
): ReviewNext {
  const last = runs[runs.length - 1];
  if (last === undefined) return { role: "primary", reason: "initial" };
  const list = reviewerFallbacks(fallback);
  // The list got shorter after this run (dev.json changed): there is no entry
  // to retry or follow, so the round ends for a person.
  if (
    last.outcome !== "report" &&
    last.role === "fallback" &&
    (last.fallbackIndex ?? 0) >= list.length
  ) {
    return "failed";
  }
  // The fallback after the last run: the first one when the primary ran last
  // and no fallback has run in this round (a later primary failure waits
  // instead of trying them again), the next one after a fallback's failure.
  const nextFallback = (): ReviewAction | undefined => {
    const index =
      last.role === "primary"
        ? runs.some((run) => run.role === "fallback")
          ? list.length
          : 0
        : (last.fallbackIndex ?? 0) + 1;
    return index < list.length
      ? { role: "fallback", reason: "fallback", fallbackIndex: index }
      : undefined;
  };
  switch (last.outcome) {
    case "report":
      return "done";
    case "unavailable":
      return nextFallback() ?? "wait-unavailable";
    case "timed_out": {
      const before = runs[runs.length - 2];
      if (
        before !== undefined &&
        before.outcome === "timed_out" &&
        sameRunner(before, last)
      ) {
        return (last.role === "fallback" ? nextFallback() : undefined) ?? "wait-timed-out";
      }
      return retryOf(last);
    }
    case "invalid":
    case "no_report": {
      const before = runs[runs.length - 2];
      if (
        before !== undefined &&
        (before.outcome === "invalid" || before.outcome === "no_report") &&
        sameRunner(before, last)
      ) {
        return (last.role === "fallback" ? nextFallback() : undefined) ?? "failed";
      }
      return retryOf(last);
    }
    case "failed":
      return (last.role === "fallback" ? nextFallback() : undefined) ?? "failed";
  }
}

/** One run in words a person can read. */
function runPhrase(run: ReviewRunRecord): string {
  // A later list entry is named by its place, as the settings name it, so two
  // entries with one model and different arguments read apart.
  const place = (run.fallbackIndex ?? 0) > 0 ? `[${run.fallbackIndex}]` : "";
  const who = run.role === "fallback" ? `fallback${place} ${run.model}` : run.model;
  switch (run.outcome) {
    case "report":
      return `${who} reviewed`;
    case "unavailable":
      return `${who} was unavailable${run.message === undefined || run.message === null ? "" : ` (${run.message})`}`;
    case "timed_out":
      return `${who} timed out`;
    case "invalid":
      return `${who} wrote an invalid report`;
    case "no_report":
      return `${who} could not write the report${run.message === undefined || run.message === null || run.message.length === 0 ? "" : ` (last message: ${run.message})`}`;
    case "failed":
      return `${who} failed${run.message === undefined || run.message === null ? "" : ` (${run.message})`}`;
  }
}

/** Why a round ended the way it did, as the history line shows it. */
function reviewMessage(
  decision: "passed" | "findings" | "unavailable" | "timed_out",
  runs: readonly ReviewRunRecord[],
  retryAt?: number,
): string {
  if (decision === "timed_out") return "review timed out twice";
  const parts = runs.map(runPhrase);
  if (decision === "unavailable" && retryAt !== undefined) {
    parts.push(`it runs again at ${new Date(retryAt).toISOString()}`);
  }
  return parts.join("; ");
}

/** The task's notes with this round's findings that did not fail it. */
function notesOf(
  task: TaskData,
  record: ReviewRecord,
  attempt: number,
  round: number,
  fixLevel: FixLevel,
): { readonly reviewNotes?: readonly ReviewNotes[] } {
  const findings: ReviewNote[] = (record.findings ?? [])
    .filter(
      (finding) =>
        finding.preExisting === true ||
        finding.pre_existing === true ||
        !atOrAbove(finding.severity, fixLevel),
    )
    .map((finding) => ({
      severity: finding.severity,
      file: finding.file,
      line: typeof finding.line === "number" ? finding.line : null,
      summary: finding.summary,
    }));
  if (findings.length === 0) return {};
  const old = Array.isArray(task.reviewNotes) ? task.reviewNotes : [];
  return { reviewNotes: [...old, { attempt, round, findings }] };
}

/** The task's review history with this record added, when it holds a report. */
function historyOf(
  task: TaskData,
  record: ReviewRecord,
  attempt: number,
  fixLevel: FixLevel,
): { readonly reviewHistory?: readonly ReviewHistoryEntry[] } {
  if (
    (record.decision !== "passed" && record.decision !== "findings") ||
    typeof record.sha !== "string" ||
    record.sha.length === 0
  ) {
    return {};
  }
  const blocking: PreviousFinding[] = (record.findings ?? [])
    .filter(
      (finding) =>
        finding.preExisting !== true &&
        finding.pre_existing !== true &&
        atOrAbove(finding.severity, fixLevel),
    )
    .map((finding) => ({
      severity: finding.severity,
      file: finding.file,
      line: typeof finding.line === "number" ? finding.line : null,
      summary: finding.summary,
    }));
  const old = Array.isArray(task.reviewHistory) ? task.reviewHistory : [];
  return {
    reviewHistory: [
      ...old,
      {
        ...(typeof record.base === "string" ? { base: record.base } : {}),
        attempt,
        round: typeof record.round === "number" ? record.round : 1,
        sha: record.sha,
        blocking,
      },
    ].slice(-10),
  };
}

function reworkPromptOf(
  repositoryPath: string,
  settings: DevSettings,
  followed: ReviewHistoryEntry,
  sha: string,
  prepared: PreparedDiff,
  gatePath: string,
): ReworkPrompt {
  const reviewer = settings.reviewer;
  // The previous review's own diff: its recorded merge base, or the merge base
  // of the remote main and the previous commit when none was recorded.
  const recorded =
    followed.base !== undefined &&
    git(repositoryPath, ["cat-file", "-e", `${followed.base}^{commit}`]).ok
      ? followed.base
      : mergeBase(repositoryPath, settings, followed.sha);
  // Both sides are prepared the same way, so a file the review diff leaves out
  // (or shows as a one-line placeholder) is the same on both.
  const before =
    recorded === undefined
      ? []
      : prepareDiff(repositoryPath, recorded, followed.sha, reviewer, gatePath)
          .included;
  const leftOutNow = new Set(prepared.leftOut.map((file) => file.path));
  const previousPatches = new Map(
    before
      .filter((file) => !leftOutNow.has(file.path))
      .map((file) => [file.path, file.patch]),
  );
  const now = new Map(prepared.included.map((file) => [file.path, file.patch]));
  return {
    previousSha: followed.sha,
    previous: followed.blocking,
    commits: git(repositoryPath, [
      "log",
      "--oneline",
      `${followed.sha}..${sha}`,
    ]).out,
    increment: incrementOf(previousPatches, now),
  };
}

/** The string list a stage parameter holds, when it holds one. */
function stringsOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item): item is string => typeof item === "string")
    ? value
    : undefined;
}

/**
 * A reviewer overlaid with its stage's parameters. `use` and `args` apply to
 * every review of the stage; `later` replaces the arguments after the first
 * review of an attempt.
 */
function stageReviewerOf(
  base: ReviewerSettings,
  params: unknown,
  laterRound: boolean,
): ReviewerSettings {
  const given = (params ?? {}) as {
    readonly use?: unknown;
    readonly args?: unknown;
    readonly later?: unknown;
  };
  const use = typeof given.use === "string" ? given.use : undefined;
  const args = stringsOf(given.args);
  const later = stringsOf(given.later);
  const first = base.first;
  const stage: ReviewerSettings = {
    ...base,
    ...(use === undefined ? {} : { use }),
    ...(args === undefined
      ? {}
      : {
          args,
          firstArgs: args,
          ...(first === undefined ? {} : { first: { ...first, args } }),
        }),
    ...(first !== undefined && use !== undefined
      ? { first: { ...first, use, ...(args === undefined ? {} : { args }) } }
      : {}),
  };
  if (!laterRound || later === undefined) return stage;
  // `later` is the task's second round on: it replaces the first-review
  // arguments too, which a rework's first review of an attempt would keep.
  const { firstArgs: _firstArgs, first: _first, ...rest } = stage;
  return { ...rest, args: later };
}

/** Step `dev/review`: have the reviewer read the verified commit's diff. */
export async function runReview(
  ctx: StepContext,
): Promise<PluginStepResult> {
  const { context, grading } = gradedContext(await taskContext(ctx), ctx.params);
  if (!claimAllows(ctx, context.task)) return cancelledStep();
  const task = context.task;
  const attempt = attemptOf(ctx, task);
  // The attempt being reviewed changed the main checkout: the work must make
  // those changes in its own worktree instead, and dev holds the review to it.
  const mainPaths = mainCheckoutChanges(attempt);
  const reviews =
    typeof attempt.reviews === "number" ? attempt.reviews : 0;
  const round = reviews + 1;
  const now = reviewTestHooks.now?.() ?? Date.now();
  const previous = attempt.review;

  // A record without a decision came from before review rounds existed; a
  // record with one is read back when the same round already ended.
  if (
    previous !== undefined &&
    previous !== null &&
    previous.decision === undefined &&
    previous.run === ctx.runId
  ) {
    return replayReview(previous, attempt);
  }
  if (previous !== undefined && previous !== null) {
    const finished =
      previous.decision === "passed" ||
      previous.decision === "findings" ||
      previous.decision === "timed_out" ||
      previous.reason === "exhausted" ||
      previous.reason === "out_of_time";
    // A round recorded for another commit is not this commit's review.
    const sameCommit =
      typeof previous.sha !== "string" ||
      typeof attempt.verified !== "string" ||
      previous.sha === attempt.verified;
    if (
      finished &&
      sameCommit &&
      (previous.round === round || previous.run === ctx.runId)
    ) {
      return replayReview(previous, attempt);
    }
    if (previous.round === round && previous.decision === "unavailable") {
      const retryAt =
        typeof previous.retryAt === "number" ? previous.retryAt : 0;
      // Wait until the recorded time; a recovered step asks no model again.
      if (now < retryAt) return replayReview(previous, attempt);
    }
  }

  const sha = attempt.verified;
  let current: TaskAttempt = attempt;
  // The settings the round ran with; set once the round's kind is known.
  let used: ReviewSettingsUsed | undefined;
  const finish = async (
    recorded: ReviewRecord,
    stepResult: string,
    extra: Readonly<Record<string, unknown>> = {},
  ): Promise<PluginStepResult> => {
    // A report from the fallback harness ran with the fallback's harness and
    // arguments; only the limits carried over from the round.
    const lastRun = recorded.runs?.[recorded.runs.length - 1];
    const fallback = reviewerFallbacks(context.settings.reviewer.fallback)[
      lastRun?.fallbackIndex ?? 0
    ];
    if (used !== undefined && lastRun?.role === "fallback" && fallback !== undefined) {
      used = {
        ...used,
        use: fallback.use,
        args: fallback.args ?? [],
        sources: { ...used.sources, use: "fallback", args: "fallback" },
      };
    }
    // The report names the commit it reviewed; one that is not the checked
    // commit is refused, not recorded as a review of it.
    if (
      typeof sha === "string" &&
      typeof recorded.sha === "string" &&
      recorded.sha !== sha
    ) {
      const message = `the review report is for ${recorded.sha}, not the checked commit ${sha}`;
      return finish(
        { result: "failed", run: ctx.runId, sha, round, reason: "wrong_commit", message },
        "failed",
        { reason: "wrong_commit", message },
      );
    }
    const stamped: ReviewRecord =
      typeof sha === "string" && recorded.sha === undefined
        ? { ...recorded, sha }
        : recorded;
    const withSettings: ReviewRecord =
      used === undefined ? stamped : { ...stamped, reviewSettings: used };
    // The fix level in force for this round, so a later view shows it and not
    // whatever dev.json says by then.
    const record: ReviewRecord = {
      ...withSettings,
      fixLevel: context.settings.reviewer.fixLevel,
    };
    const waiting =
      record.decision !== "findings" && record.result !== "fail";
    const written = await saveTaskGuarded(
      ctx,
      context.taskKey,
      {
        ...task,
        // A findings review continues to the rework step; every other ending
        // is a wait, either for a person or for the next review time.
        phase: waiting ? "waiting" : "review",
        waitKind: waiting ? reviewWaitKind(record) : undefined,
        run: ctx.runId,
        attempts: Math.max(task.attempts, attempt.number),
        attempt: {
          ...current,
          run: ctx.runId,
          review: record,
          // An unavailable round is not finished: the same round runs again.
          reviews:
            record.decision === "unavailable" &&
            record.reason !== "exhausted" &&
            record.reason !== "out_of_time"
              ? round - 1
              : round,
        },
        ...(record.decision === "passed" ? { reworkStreak: 0 } : {}),
        ...(record.decision === "passed" ? { reviewFailed: undefined } : {}),
        ...(typeof record.reworkLine === "string" && record.reworkLine.length > 0
          ? { brief: appendChange(task.brief, record.reworkLine) }
          : {}),
        ...historyOf(task, record, attempt.number, context.settings.reviewer.fixLevel),
        ...notesOf(task, record, attempt.number, round, context.settings.reviewer.fixLevel),
        retryAt:
          record.decision === "unavailable" && typeof record.retryAt === "number"
            ? record.retryAt
            : null,
      },
      "dev:review",
    );
    if (!written) return cancelledStep();
    return {
      result: stepResult,
      data: reviewData(stepResult, typeof sha === "string" ? sha : "", {
        attempt: attempt.number,
        round,
        ...(record.decision === undefined || record.decision === null
          ? {}
          : { decision: record.decision }),
        ...(record.model === undefined || record.model === null
          ? {}
          : { model: record.model }),
        ...(record.retryAt === undefined || record.retryAt === null
          ? {}
          : { retryAt: record.retryAt }),
        ...(record.runs === undefined ? {} : { runs: record.runs }),
        ...(record.findings === undefined ? {} : { findings: record.findings }),
        ...(record.verified === undefined ? {} : { verified: record.verified }),
        ...(record.message === undefined || record.message === null
          ? {}
          : { message: record.message }),
        ...(used === undefined ? {} : { reviewSettings: used }),
        ...extra,
      }),
    };
  };

  if (typeof sha !== "string" || sha.length === 0) {
    const record: ReviewRecord = {
      result: "failed",
      run: ctx.runId,
      round,
      reason: "no_verified_commit",
      message: "the verify step recorded no commit to review",
    };
    return finish(record, "failed", {
      reason: "no_verified_commit",
      message: record.message,
    });
  }

  fetchRemote(context.repository.path, context.settings);
  const base = mergeBase(context.repository.path, context.settings, sha);
  if (base === undefined) {
    const record: ReviewRecord = {
      result: "failed",
      run: ctx.runId,
      sha,
      round,
      reason: "no_merge_base",
      message: `cannot find the merge base of ${baseName(context.settings)} and ${sha}`,
    };
    return finish(record, "failed", {
      reason: "no_merge_base",
      message: record.message,
    });
  }

  const path = gateWorktreePath(
    context.repository.path,
    context.settings,
    context.taskId,
  );
  // A crash after the reviewer wrote its report and before the store copy
  // left the report in the old gate worktree, which is about to be replaced:
  // copy it first, so the resumed round reads it instead of asking again.
  const pendingReport = attempt.reviewPending;
  if (
    pendingReport !== undefined &&
    pendingReport !== null &&
    pendingReport.round === round &&
    typeof pendingReport.report === "string" &&
    pendingReport.report.startsWith(path) &&
    prepareReportFolder(path, false) === undefined
  ) {
    const old = readValidReportText(pendingReport.report, path);
    if (old !== undefined) {
      const savedDir = join(ctx.store.root, "dev", "reviews", ctx.runId);
      mkdirSync(savedDir, { recursive: true });
      const failure = copyToStore(
        join(
          savedDir,
          `${context.taskId}-attempt-${attempt.number}-review-${round}.json`,
        ),
        old.text,
      );
      if (failure !== undefined) {
        return finish(
          {
            result: "failed",
            run: ctx.runId,
            sha,
            round,
            reason: "review_failed",
            message: failure,
          },
          "failed",
          { reason: "review_failed", message: failure },
        );
      }
    }
  }
  const preparedWorktree = await recreateGateWorktree(
    ctx.home,
    context.repository.path,
    path,
    sha,
    context.settings,
  );
  if (preparedWorktree !== undefined) {
    const record: ReviewRecord = {
      result: "failed",
      run: ctx.runId,
      sha,
      round,
      reason: "worktree",
      message: preparedWorktree,
    };
    return finish(record, "failed", {
      reason: "worktree",
      message: preparedWorktree,
    });
  }

  const prepareFailure = await runPrepare(ctx, context.settings, path);
  if (prepareFailure !== undefined) {
    const record: ReviewRecord = {
      result: "failed",
      run: ctx.runId,
      sha,
      round,
      reason: prepareFailure.reason,
      message: prepareFailure.message,
      ...(prepareFailure.log === undefined ? {} : { log: prepareFailure.log }),
    };
    return finish(record, "failed", {
      reason: prepareFailure.reason,
      message: prepareFailure.message,
      ...(prepareFailure.log === undefined ? {} : { log: prepareFailure.log }),
    });
  }

  // The gate worktree is at the verified commit, so its `.gitattributes` are
  // the ones that decide which changed files belong in the review diff.
  const prepared = prepareDiff(
    context.repository.path,
    base,
    sha,
    context.settings.reviewer,
    path,
  );

  // The previous review is the newest report of the task for another commit,
  // in any attempt; none, or a commit the checkout lacks, is a first review.
  const history: readonly ReviewHistoryEntry[] = Array.isArray(task.reviewHistory)
    ? task.reviewHistory
    : [];
  const followed = previousReview(history, sha);
  const rework =
    followed !== undefined &&
    git(context.repository.path, [
      "cat-file",
      "-e",
      `${followed.sha}^{commit}`,
    ]).ok
      ? followed
      : undefined;
  // A rework round applies the line rules; a first review only the per-file
  // rule; a review of the same commit as an earlier one moves nothing.
  const kind: ReviewKind =
    rework !== undefined
      ? "rework"
      : followed === undefined && history.length > 0
        ? "reverify"
        : "first";
  // A review of a task that already had one is a later review for its
  // settings, even when the followed commit is missing and it reads like a first.
  used = reviewSettingsOf(
    kind === "first" && history.length > 0 ? "rework" : kind,
    stageReviewerOf(
      context.settings.reviewer,
      ctx.params,
      kind !== "first" || history.length > 0,
    ),
    reviews === 0,
  );
  // The lines the task's own change added, for the pre-existing rules.
  const own: LineMap = addedLinesOf(
    git(
      context.repository.path,
      [
        "-c",
        "core.quotepath=false",
        "diff",
        "-U0",
        "--no-color",
        "--no-ext-diff",
        "-M",
        base,
        sha,
      ],
      { raw: true },
    ).out,
  );
  const reworkPrompt: ReworkPrompt | undefined =
    rework === undefined
      ? undefined
      : reworkPromptOf(
          context.repository.path,
          context.settings,
          rework,
          sha,
          prepared,
          path,
        );

  if (prepared.bytes > context.settings.reviewer.maxDiffBytes) {
    const largest = [...prepared.counted]
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, 5)
      .map((file) => ({
        path: file.path,
        bytes: file.bytes,
        added: file.added,
        removed: file.removed,
      }));
    const largestText = largest
      .map((file) => `${file.path} (${file.bytes} bytes)`)
      .join(", ");
    const message = [
      `the diff is ${prepared.bytes} bytes, over the ${context.settings.reviewer.maxDiffBytes}-byte review limit`,
      `the largest files are ${largestText}`,
      "mark files that need no review with `linguist-generated`, `linguist-vendored`, `-diff` or `binary` in .gitattributes",
    ].join("; ");
    await ctx.facts.append({
      type: "dev/review_too_large",
      ...(ctx.object === undefined
        ? {}
        : { object: { type: ctx.object.type, id: ctx.object.id } }),
      cause: "dev:review",
      data: {
        bytes: prepared.bytes,
        limit: context.settings.reviewer.maxDiffBytes,
        largest,
      },
    });
    const record: ReviewRecord = {
      result: "failed",
      run: ctx.runId,
      sha,
      round,
      reason: "diff_size",
      message,
    };
    return finish(record, "failed", {
      reason: "diff_size",
      message,
      bytes: prepared.bytes,
      limit: context.settings.reviewer.maxDiffBytes,
      largest,
    });
  }

  // Nothing changed between the base and the verified commit: there is no
  // review to ask a model for. A change made only of left-out files still runs
  // the reviewer: the list is what tells it those files exist.
  if (prepared.files.length === 0) {
    // The work never reported done and the branch has no change: the empty
    // diff is the failed work, not a finished task with nothing to add.
    if (attempt.workDone !== true) {
      const findings: ReviewFinding[] = [
        {
          file: "(branch)",
          line: 0,
          severity: "major",
          summary: "the branch has no change against main and the work did not finish",
          trigger: "the work stopped before it committed anything; do the work again",
        },
      ];
      const message = describeFindings(findings);
      const record: ReviewRecord = {
        result: "findings",
        decision: "findings",
        run: ctx.runId,
        sha,
        round,
        runs: [],
        findings,
        verified: [],
        reason: "findings",
        message,
      };
      return finish(record, "fail", {
        reason: "findings",
        counted: 1,
        message,
        leftOut: prepared.leftOut.map(leftOutLine),
      });
    }
    // A main-checkout change fails even without a diff: no reviewer is asked,
    // and dev adds the major finding itself.
    const findings = mainCheckoutFindings(mainPaths, []);
    if (findings.length > 0) {
      const counted = findings.filter((finding) =>
        atOrAbove(finding.severity, context.settings.reviewer.fixLevel),
      ).length;
      const message = describeFindings(findings);
      const record: ReviewRecord = {
        result: "findings",
        decision: "findings",
        run: ctx.runId,
        sha,
        round,
        runs: [],
        findings,
        verified: [],
        reason: "findings",
        message,
      };
      return finish(record, "fail", {
        reason: "findings",
        counted,
        message,
        leftOut: prepared.leftOut.map(leftOutLine),
      });
    }
    const record: ReviewRecord = {
      result: "passed",
      decision: "passed",
      run: ctx.runId,
      sha,
      round,
      runs: [],
      findings: [],
      verified: [],
      reason: "empty",
    };
    return finish(record, "pass", {
      reason: "empty",
      leftOut: prepared.leftOut.map(leftOutLine),
    });
  }

  const reviewDir = join(ctx.store.root, "dev", "reviews", ctx.runId);
  mkdirSync(reviewDir, { recursive: true });
  const resultPath = join(
    reviewDir,
    `${context.taskId}-attempt-${attempt.number}-review-${round}.json`,
  );
  const promptPath = join(
    reviewDir,
    `${context.taskId}-attempt-${attempt.number}-review-${round}.prompt.md`,
  );

  const settings = context.settings.reviewer;
  // The retry is the same review round, so it keeps the round's settings:
  // the first review still gets the first block on its retry.
  const roundSettings = used;
  const roundArgs = roundSettings.args;
  // The runs of this round survive a crash; a fresh round starts with none.
  const runs: ReviewRunRecord[] = (attempt.reviewRuns ?? []).filter(
    (run) =>
      run.round === round &&
      (run.attempt === undefined ||
        run.attempt === null ||
        run.attempt === attempt.number),
  );
  // The recorded unavailable round holds the runs it had when it waited. Once
  // the time has passed, a primary run starts the round again; a run saved
  // after that point is resumed instead of started twice.
  const recordedRuns = (previous?.runs ?? []).filter(
    (run) =>
      run.round === round &&
      (run.attempt === undefined ||
        run.attempt === null ||
        run.attempt === attempt.number),
  );
  const retryAfterWait =
    previous !== undefined &&
    previous !== null &&
    previous.round === round &&
    previous.decision === "unavailable" &&
    now >= (typeof previous.retryAt === "number" ? previous.retryAt : 0) &&
    runs.length <= recordedRuns.length;
  let next: ReviewNext = retryAfterWait
    ? { role: "primary", reason: "retry" }
    : nextReviewAction(runs, settings.fallback);

  // A run that crashed after its model answered left this pending record and
  // its outcome beside the report path. Resuming reads that outcome instead of
  // asking the same model a second time.
  let pendingReview: PendingReviewRun | undefined =
    attempt.reviewPending !== undefined &&
    attempt.reviewPending !== null &&
    attempt.reviewPending.round === round &&
    (attempt.reviewPending.attempt === undefined ||
      attempt.reviewPending.attempt === null ||
      attempt.reviewPending.attempt === attempt.number)
      ? attempt.reviewPending
      : undefined;

  // Every run of this step must end before the step's own timeout: a run that
  // cannot fit in what is left is skipped and the round waits for a person.
  const clock = (): number => reviewTestHooks.now?.() ?? Date.now();
  const deadline = clock() + (STEP_TIMEOUT_SECS - 60) * 1000;
  let ranHere = 0;

  while (typeof next === "object") {
    const action = next;
    const resume =
      pendingReview !== undefined &&
      pendingReview.role === action.role &&
      pendingReview.reason === action.reason &&
      (pendingReview.fallbackIndex ?? 0) === (action.fallbackIndex ?? 0)
        ? pendingReview
        : undefined;
    pendingReview = undefined;
    const chosen =
      action.role === "fallback"
        ? reviewerFallbacks(settings.fallback)[action.fallbackIndex ?? 0]
        : undefined;
    const use = resume?.use ?? chosen?.use ?? roundSettings.use;
    const args =
      resume?.args ?? (action.role === "fallback" ? chosen?.args ?? [] : roundArgs);
    const fallbackFields =
      action.fallbackIndex === undefined
        ? {}
        : { fallbackIndex: action.fallbackIndex };
    const model = resume?.model ?? modelOf(use, args);
    // One path per call: the calls before it in this round are the try number,
    // so a stale report of an earlier call is never read and never removed.
    const reportPath = workspaceReportPath(
      path,
      ctx.runId,
      attempt.number,
      round,
      runs.length,
    );
    const built = reviewPrompt(
      task,
      sha,
      base,
      prepared,
      reportPath,
      grading,
      context.settings.prepare,
      reworkPrompt,
      verifiedCommands(attempt.verify),
      mainPaths,
    );
    // A resumed call asks with the prompt it recorded, not one built again.
    const recorded =
      resume === undefined || !existsSync(promptPath)
        ? undefined
        : readFileSync(promptPath, "utf8");
    const prompt = recorded !== undefined && recorded.includes(reportPath) ? recorded : built;
    let call =
      resume === undefined ? undefined : readReviewOutcome(resultPath);
    if (
      call === undefined &&
      ranHere > 0 &&
      clock() + roundSettings.timeoutSecs * 1000 > deadline
    ) {
      next = "out-of-time";
      break;
    }
    if (call === undefined) {
      ranHere += 1;
      // Keep the prompt for a person to read without putting its bytes in a fact.
      try {
        writeFileSync(promptPath, prompt);
      } catch {
        // A prompt file is a convenience; the reviewer still gets the text.
      }
      // Record the run before the model is asked: a crash after it answers
      // finds the run and its outcome on disk instead of repeating the call.
      current = {
        ...current,
        run: ctx.runId,
        reviewPending: {
          attempt: attempt.number,
          round,
          role: action.role,
          use,
          args,
          model,
          reason: action.reason,
          ...fallbackFields,
          run: ctx.runId,
          report: reportPath,
        },
      };
      const pendingWritten = await saveTaskGuarded(
        ctx,
        context.taskKey,
        {
          ...task,
          run: ctx.runId,
          attempts: Math.max(task.attempts, attempt.number),
          attempt: current,
        },
        "dev:review",
      );
      if (!pendingWritten) return cancelledStep();
      reviewTestHooks.beforeRun?.({ role: action.role, reason: action.reason });
      call = await callReviewer(
        ctx,
        context,
        path,
        prompt,
        reportPath,
        resultPath,
        { use, args },
        roundSettings,
        resume !== undefined,
      );
    }
    reviewTestHooks.afterCall?.({ role: action.role, reason: action.reason });
    let runRecord: ReviewRunRecord;
    // A report for another commit is refused, not recorded as this commit's.
    if (call.outcome === "report" && call.report?.sha !== sha) {
      const message =
        call.report?.sha === undefined
          ? `the review report does not name the commit it reviewed; the checked commit is ${sha}`
          : `the review report is for ${call.report.sha}, not the checked commit ${sha}`;
      return finish(
        { result: "failed", run: ctx.runId, sha, round, reason: "wrong_commit", message },
        "failed",
        { reason: "wrong_commit", message },
      );
    }
    if (call.outcome === "report" && call.report !== undefined) {
      // Dev decides what is pre-existing; a mark the model wrote is dropped.
      const findings: ReviewFinding[] = call.report.findings.map((reported) => {
        const finding: ReviewFinding = { ...reported };
        delete (finding as { preExisting?: unknown }).preExisting;
        delete (finding as { pre_existing?: unknown }).pre_existing;
        const moved =
          atOrAbove(finding.severity, settings.fixLevel) &&
          movesIn(
            kind,
            {
              severity: finding.severity,
              file: finding.file,
              line: finding.line,
            },
            own,
            rework?.blocking ?? [],
            normalizePath,
          );
        return moved
          ? { ...finding, preExisting: true, pre_existing: true }
          : finding;
      });
      const counted = findings.filter(
        (finding) =>
          finding.preExisting !== true &&
          finding.pre_existing !== true &&
          atOrAbove(finding.severity, settings.fixLevel),
      ).length;
      runRecord = {
        attempt: attempt.number,
        round,
        role: action.role,
        use,
        args,
        model,
        reason: action.reason,
        ...fallbackFields,
        outcome: "report",
        run: ctx.runId,
        findings,
        verified: call.report.verified,
        counted,
      };
    } else {
      runRecord = {
        attempt: attempt.number,
        round,
        role: action.role,
        use,
        args,
        model,
        reason: action.reason,
        ...fallbackFields,
        outcome: call.outcome,
        run: ctx.runId,
        ...(call.message.length === 0 ? {} : { message: call.message }),
        ...(call.modelError === undefined ? {} : { modelError: call.modelError }),
      };
    }
    runs.push(runRecord);
    current = {
      ...current,
      run: ctx.runId,
      reviewPending: null,
      reviewRuns: [...(current.reviewRuns ?? []), runRecord],
    };
    const written = await saveTaskGuarded(
      ctx,
      context.taskKey,
      {
        ...task,
        run: ctx.runId,
        attempts: Math.max(task.attempts, attempt.number),
        attempt: current,
      },
      "dev:review",
    );
    if (!written) return cancelledStep();
    reviewTestHooks.afterRunSaved?.(runRecord);
    next = nextReviewAction(runs, settings.fallback);
    if (
      next === "wait-unavailable" &&
      runRecord.modelError !== undefined &&
      runRecord.modelError !== null &&
      modelWaitsForPerson(runRecord.modelError)
    ) {
      // A usage limit, or a wait past half an hour, is not an outage dev can
      // wait out: the task goes to a person who can change the worker.
      next = "wait-exhausted";
    }
  }

  const last = runs[runs.length - 1];
  if (next === "done" && last !== undefined) {
    // A reviewer that passed an attempt with a main-checkout change cannot let
    // it through: dev adds the major finding itself.
    const reported = last.findings ?? [];
    const findings = [
      ...reported,
      ...mainCheckoutFindings(mainPaths, reported),
    ];
    const countedFindings = findings.filter(
      (finding) =>
        finding.preExisting !== true &&
        finding.pre_existing !== true &&
        atOrAbove(finding.severity, settings.fixLevel),
    );
    const counted = countedFindings.length;
    const decision = counted === 0 ? "passed" : "findings";
    const stepResult = decision === "passed" ? "pass" : "fail";
    const result: ReviewResult = decision;
    const preExistingCount = findings.filter(
      (finding) =>
        finding.preExisting === true || finding.pre_existing === true,
    ).length;
    const findingsMessage = describeFindings(countedFindings);
    const reworkLine =
      rework === undefined
        ? ""
        : `rework round: ${rework.blocking.length} previous findings, ${fixedCount(
            rework.blocking,
            countedFindings.map((finding) => ({
              severity: finding.severity,
              file: finding.file,
              line: finding.line,
            })),
            normalizePath,
          )} fixed, ${preExistingCount} moved as pre-existing`;
    const message = [reviewMessage(decision, runs), reworkLine, findingsMessage]
      .filter((piece) => piece.length > 0)
      .join("; ");
    const record: ReviewRecord = {
      result,
      decision,
      run: ctx.runId,
      sha,
      round,
      model: last.model,
      runs,
      findings,
      verified: last.verified ?? [],
      log: resultPath,
      message,
      base,
      ...(reworkLine.length === 0 ? {} : { reworkLine }),
      ...(decision === "findings" ? { reason: "findings" } : {}),
    };
    return finish(record, stepResult, {
      counted,
      preExisting: preExistingCount,
      pre_existing: preExistingCount,
      moved: preExistingCount,
      ...(rework === undefined ? {} : { reworkRound: true }),
      leftOut: prepared.leftOut.map(leftOutLine),
      log: resultPath,
      prompt: promptPath,
    });
  }

  if (
    next === "wait-unavailable" &&
    runs.filter((run) => run.role === "primary" && run.outcome === "unavailable")
      .length > MAX_REVIEW_WAITS
  ) {
    next = "wait-exhausted";
  }

  if (next === "wait-exhausted" || next === "out-of-time") {
    const exhausted = next === "wait-exhausted";
    const reason = exhausted ? "exhausted" : "out_of_time";
    const why = exhausted
      ? "review did not finish (model unavailable)"
      : "review did not finish (out of time)";
    const reset =
      exhausted && last?.modelError?.retryAfterSecs !== undefined
        ? `; the model can serve again at ${new Date(
            (last.modelError.reportedAt ?? clock()) +
              last.modelError.retryAfterSecs * 1000,
          ).toISOString()}`
        : "";
    const message = [reviewMessage("passed", runs), why + reset]
      .filter((piece) => piece.length > 0)
      .join("; ");
    const timedOut = !exhausted && last?.outcome === "timed_out";
    const record: ReviewRecord = {
      result: timedOut ? "timed_out" : "unavailable",
      decision: timedOut ? "timed_out" : "unavailable",
      run: ctx.runId,
      sha,
      round,
      ...(last === undefined ? {} : { model: last.model }),
      runs,
      message,
      reason,
      log: resultPath,
    };
    return finish(record, reason, {
      reason,
      message,
      log: resultPath,
      prompt: promptPath,
    });
  }

  if (next === "wait-unavailable") {
    const waits = runs.filter(
      (run) => run.role === "primary" && run.outcome === "unavailable",
    ).length;
    const retryAfterSecs = last?.modelError?.retryAfterSecs;
    const retryAt =
      (retryAfterSecs === undefined
        ? clock()
        : last?.modelError?.reportedAt ?? clock()) +
      (retryAfterSecs === undefined
        ? reviewWaitMs(settings.retrySecs, waits)
        : retryAfterSecs * 1000);
    const message = reviewMessage("unavailable", runs, retryAt);
    const record: ReviewRecord = {
      result: "unavailable",
      decision: "unavailable",
      run: ctx.runId,
      sha,
      round,
      ...(last === undefined ? {} : { model: last.model }),
      runs,
      retryAt,
      message,
      reason: "unavailable",
      log: resultPath,
    };
    return finish(record, "unavailable", {
      reason: "unavailable",
      message,
      retryAt,
      log: resultPath,
      prompt: promptPath,
    });
  }

  if (next === "wait-timed-out") {
    const message = "review timed out twice";
    const record: ReviewRecord = {
      result: "timed_out",
      decision: "timed_out",
      run: ctx.runId,
      sha,
      round,
      ...(last === undefined ? {} : { model: last.model }),
      runs,
      message,
      reason: "timed_out",
      log: resultPath,
    };
    return finish(record, "timed_out", {
      reason: "timed_out",
      message,
      log: resultPath,
      prompt: promptPath,
    });
  }

  const message =
    last?.message === undefined || last.message === null
      ? reviewMessage("passed", runs)
      : [reviewMessage("passed", runs), last.message]
          .filter((piece) => piece.length > 0)
          .join("; ");
  const record: ReviewRecord = {
    result: "failed",
    run: ctx.runId,
    sha,
    round,
    ...(last === undefined ? {} : { model: last.model }),
    runs,
    message,
    reason: last?.outcome === "invalid" ? "invalid_json" : "review_failed",
    log: resultPath,
  };
  return finish(record, "failed", {
    reason: record.reason,
    message,
    log: resultPath,
    prompt: promptPath,
  });
}

/** Waits for a timer, or returns false when the run is cancelled. */
export function waitFor(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(false);
      return;
    }
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      cleanup();
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Step `dev/review_due`: the wait a review enters when its model was
 * unavailable. It holds until the recorded `retryAt`, then lets the flow run
 * the same review round again without polling. A wait longer than one step run
 * is split into pieces below the step timeout.
 */
export async function runReviewDue(
  ctx: StepContext,
): Promise<PluginStepResult> {
  const context = await taskContext(ctx);
  if (!claimAllows(ctx, context.task)) {
    return { result: "interrupted", data: { reason: "cancelled" } };
  }
  const review = context.task.attempt?.review;
  const retryAt =
    typeof context.task.retryAt === "number"
      ? context.task.retryAt
      : review !== undefined &&
          review !== null &&
          review.decision === "unavailable" &&
          typeof review.retryAt === "number"
        ? review.retryAt
        : undefined;
  return holdUntil(ctx, retryAt);
}

/**
 * Step `dev/work_due`: the work step found its model unavailable. It holds
 * until the recorded `workRetryAt`, then lets the flow run the work again.
 */
export async function runWorkDue(ctx: StepContext): Promise<PluginStepResult> {
  const context = await taskContext(ctx);
  if (!claimAllows(ctx, context.task)) {
    return { result: "interrupted", data: { reason: "cancelled" } };
  }
  const retryAt = context.task.attempt?.workRetryAt;
  return holdUntil(ctx, typeof retryAt === "number" ? retryAt : undefined);
}

/** Waits (in pieces below the step timeout) until `retryAt`, or until cancelled. */
async function holdUntil(
  ctx: StepContext,
  retryAt: number | undefined,
): Promise<PluginStepResult> {
  const now = reviewTestHooks.now?.() ?? Date.now();
  if (retryAt === undefined || retryAt <= now) {
    return { result: "ready", data: { at: now } };
  }
  const waitMs = Math.min(retryAt - now, REVIEW_WAIT_CHUNK_MS);
  const wait = reviewTestHooks.wait ?? waitFor;
  const waited = await wait(waitMs, ctx.signal);
  if (!waited) return { result: "interrupted", data: { reason: "cancelled" } };
  const after = reviewTestHooks.now?.() ?? Date.now();
  if (after < retryAt) {
    // The piece ended early: the review step replays its unavailable round and
    // the flow enters this wait again for the next piece.
    return { result: "ready", data: { at: after, retryAt, waitedMs: waitMs } };
  }
  return {
    result: "ready",
    data: { at: retryAt, waitedMs: retryAt - now },
  };
}

function gateSource(task: TaskData): "verify" | "review" {
  const review = task.attempt?.review;
  if (review !== undefined && review !== null) {
    if (review.decision === "findings") return "review";
    if (
      review.result === "fail" ||
      review.result === "findings" ||
      review.result === "failed"
    ) {
      return "review";
    }
  }
  return "verify";
}

function findingText(finding: ReviewFinding): string {
  const place = `${finding.file}:${finding.line}`;
  const trigger =
    finding.trigger.length === 0 ? "" : ` — ${finding.trigger}`;
  return `- \`${place}\` ${finding.severity}: ${finding.summary}${trigger}`;
}

/** The instruction every rework section ends with. */
export const REWORK_INSTRUCTION =
  "Fix them and nothing else, append commits to the branch, and do not rebase.";

/** Step `dev/rework`: add the gate failure to the brief and decide who fixes it. */
export async function runRework(
  ctx: StepContext,
): Promise<PluginStepResult> {
  const context = await taskContext(ctx);
  if (!claimAllows(ctx, context.task)) return cancelledStep();
  const task = context.task;
  const attempt = attemptOf(ctx, task);
  // A rework that saved its task but lost its step result is replayed by the
  // runner; the section and the streak are already recorded, so reuse them.
  const previous = attempt.rework;
  if (
    previous !== undefined &&
    previous !== null &&
    previous.run === ctx.runId
  ) {
    return {
      result: previous.result,
      data: {
        attempt: attempt.number,
        source: previous.source,
        rework: previous.streak,
        streak: previous.streak,
        maxAutoRework: context.settings.maxAutoRework,
        brief: task.brief,
        replayed: true,
      },
    };
  }
  const source = gateSource(task);
  const pieces: string[] = [];
  let reason: string | undefined;

  if (source === "review") {
    const review = attempt?.review;
    const level = gradedContext(context, ctx.params).context.settings.reviewer.fixLevel;
    const findings = (review?.findings ?? []).filter(
      (finding) =>
        finding.preExisting !== true &&
        finding.pre_existing !== true &&
        atOrAbove(finding.severity, level),
    );
    const first = findings[0];
    if (first !== undefined) {
      reason = findingText(first).replace(/^- /, "").replaceAll("`", "");
      pieces.push(
        "The review failed with these findings:",
        findings.map(findingText).join("\n"),
      );
    } else {
      reason = `the review failed: ${review?.message ?? "no review report was produced"}`;
      pieces.push(
        `The review failed: ${review?.message ?? "no review report was produced"}`,
      );
    }
  } else {
    const verify = attempt?.verify;
    if (
      typeof verify?.command === "string" &&
      verify.command.length > 0
    ) {
      reason = `the verify command failed: ${verify.command}`;
      pieces.push(
        `The verify command failed: \`${verify.command}\``,
        ...(typeof verify.log === "string" && verify.log.length > 0
          ? [`Log: \`${verify.log}\``]
          : []),
      );
    } else {
      reason = `the gate failed: ${verify?.message ?? "verify recorded no reason"}`;
      pieces.push(
        `The gate failed: ${verify?.message ?? "verify recorded no reason"}`,
      );
    }
  }
  const failedText = pieces.slice(0, 2).join("\n\n");
  const streak = (task.reworkStreak ?? 0) + 1;
  const twice =
    source === "review" &&
    task.reviewFailed !== undefined &&
    streak <= context.settings.maxAutoRework;
  if (twice) {
    pieces.push(
      "The review failed twice in a row. The previous round's findings:",
      task.reviewFailed ?? "",
    );
  }
  pieces.push(REWORK_INSTRUCTION);

  const withRework = appendRework(
    task,
    source,
    pieces.join("\n\n"),
    reason,
  );
  const again = !twice && streak <= context.settings.maxAutoRework;
  const record: ReworkRecord = {
    run: ctx.runId,
    source,
    streak,
    limit: context.settings.maxAutoRework,
    result: again ? "again" : "ask",
    ...(twice ? { twice: true } : {}),
  };
  const next: TaskData = {
    ...withRework,
    reviewFailed: source === "review" ? failedText : undefined,
    phase: again ? "review" : "waiting",
    run: ctx.runId,
    attempts: Math.max(task.attempts, attempt.number),
    reworkStreak: streak,
    attempt: { ...attempt, run: ctx.runId, rework: record },
  };
  if (!(await saveTaskGuarded(ctx, context.taskKey, next, "dev:rework"))) {
    return cancelledStep();
  }
  return {
    result: again ? "again" : "ask",
    data: {
      attempt: attempt.number,
      source,
      rework: streak,
      streak,
      maxAutoRework: context.settings.maxAutoRework,
      brief: next.brief,
    },
  };
}

