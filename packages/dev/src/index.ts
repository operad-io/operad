/** The dev plugin: repositories, plans, tasks and their commands and views. */

import { taskContentFacts } from "./content-facts.ts";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import { definePlugin, type ObjectStore } from "@operad-io/engine";
import { WORKTREE_EVENT } from "@operad-io/chat";
import { PLAN_FILTERS, PLAN_INDEX_VALUES, REPO_FILTERS, TASK_FILTERS, TASK_INDEX_VALUES } from "./model.ts";
import devFlow from "../flows/dev.flow.ts";
import chatWorktreeFlow from "../flows/chat-worktree.flow.ts";
import { actions } from "./actions.ts";
import { accessAction } from "./access-grants.ts";
import { runAnnounce } from "./announce.ts";
import { checkDev } from "./check.ts";
import { chatActions, runChatSettings, runChatWorktree } from "./chat.ts";
import { commands } from "./commands.ts";
import { creationActions } from "./create-actions.ts";
import { runRework, runReview, runReviewDue, runVerify, runWorkDue } from "./gate.ts";
import { runRetry, runRetryDue } from "./retry.ts";
import { runCleanup, runIntegrate } from "./integrate.ts";
import { runScheduler, taskWaitAnsweredAutomatically } from "./schedule.ts";
import { devStanding } from "./standing.ts";
import { registerRequested } from "./register-requests.ts";
import { migrateLegacyRepositories, resolveDevKey } from "./service.ts";
import { runReverify, runWork, runWorktree } from "./steps.ts";
import { STEP_TIMEOUT_SECS } from "./timeouts.ts";
import { DEV_PROJECT_SETTINGS } from "./project-settings.ts";
import { planViews, repoViews, taskViews } from "./views.ts";

/** Builds the dev plugin. Tests build it directly when they need a fake host. */
export function createDevPlugin() {
  const prepare = (ctx: { readonly store: ObjectStore }): Promise<void> =>
    migrateLegacyRepositories(ctx.store);
  return definePlugin({
    name: "dev",
    kind: "domain",
    version: pkg.version,
    listTitle: "Projects",
    objects: [
      {
        name: "repo",
        prepare,
        filters: REPO_FILTERS,
      },
      {
        name: "plan",
        filters: PLAN_FILTERS,
        index: ["repository", "finished", "attention"],
        indexValues: PLAN_INDEX_VALUES,
        resolve: (ctx, type, id) => resolveDevKey(ctx.store, type, id, ctx.cwd, ctx.scope),
        prepare,
      },
      {
        name: "task",
        filters: TASK_FILTERS,
        index: ["repository", "finished", "phase", "plan", "followupPending", "mergeReportPending"],
        indexValues: TASK_INDEX_VALUES,
        answeredAutomatically: taskWaitAnsweredAutomatically,
        facts: taskContentFacts,
        resolve: (ctx, type, id) => resolveDevKey(ctx.store, type, id, ctx.cwd, ctx.scope),
        prepare,
      },
    ],
    steps: [
      {
        name: "worktree",
        calls: ["shell/check"],
        results: ["ready", "conflict", "blocked", "failed", "cancelled", "interrupted"],
        run: runWorktree,
      },
      {
        name: "reverify",
        calls: ["shell/check"],
        results: ["ready", "conflict", "failed", "cancelled", "interrupted"],
        run: runReverify,
      },
      {
        name: "work",
        calls: ["pool/agent"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["done", "nothing", "failed", "unavailable", "cancelled", "interrupted", "waiting"],
        run: runWork,
      },
      {
        name: "verify",
        calls: ["shell/check"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["pass", "fail", "not_code", "cancelled"],
        run: runVerify,
      },
      {
        name: "review",
        calls: ["shell/check"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: [
          "pass",
          "fail",
          "failed",
          "unavailable",
          "timed_out",
          "exhausted",
          "out_of_time",
          "cancelled",
        ],
        run: runReview,
      },
      {
        name: "review_due",
        // The wait runs in pieces below this timeout until the recorded retry
        // time; it is cancelled with the run, never by the step clock.
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["ready", "interrupted"],
        run: runReviewDue,
      },
      {
        name: "work_due",
        // Like review_due: pieces below this timeout until the recorded time.
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["ready", "interrupted"],
        run: runWorkDue,
      },
      {
        name: "retry",
        results: ["again", "hold", "ask", "give_up", "cancelled"],
        run: runRetry,
      },
      {
        // A wait: it holds until what a retry waits for is there or the bound
        // has passed, in pieces below the step timeout.
        name: "retry_due",
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["ready", "waiting", "interrupted"],
        run: runRetryDue,
      },
      {
        name: "rework",
        results: ["again", "ask", "cancelled"],
        run: runRework,
      },
      {
        name: "integrate",
        reachesOutside: true,
        calls: ["shell/check", "shell/command"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        results: ["merged", "conflict", "fail", "failed", "cancelled"],
        run: runIntegrate,
      },
      {
        name: "cleanup",
        calls: ["shell/command"],
        results: ["done", "cancelled"],
        run: runCleanup,
      },
      {
        name: "announce",
        results: ["done", "waiting", "interrupted", "cancelled"],
        run: runAnnounce,
      },
      {
        // The skills and access of a repository chat, read at every reply.
        name: "chat_settings",
        results: ["done", "failed"],
        run: runChatSettings,
      },
      {
        // The worktree a chat asked for; git runs in the repository.
        name: "chat_worktree",
        results: ["done", "failed"],
        run: runChatWorktree,
      },
    ],
    settings: {
      type: "object",
      properties: {
        checks: {
          type: "integer",
          title: "Checks at once",
          minimum: 1,
          default: 2,
          editable: true,
          description:
            "How many checks (a task's verify, and the checks before a merge) may run at the same time on this machine, across all repositories.",
        },
        testHost: {
          type: "string",
          title: "Test host",
          minLength: 1,
          editable: true,
          personOnly: true,
          description:
            "The ssh destination, such as user@host, that gate, integration and rerun commands run on through remote-check.sh. Unset runs them here. An OPERAD_CHECK_HOST already in serve's own environment wins over this setting.",
        },
        testSlots: {
          type: "integer",
          title: "Test slots",
          minimum: 1,
          editable: true,
          description:
            "How many checks run at once on the test host. Unset lets remote-check.sh use its default of 1. An OPERAD_CHECK_SLOTS already in serve's own environment wins over this setting.",
        },
      },
      additionalProperties: false,
    },
    projectSettings: DEV_PROJECT_SETTINGS,
    flows: [devFlow, chatWorktreeFlow],
    // Every stop that needs a person is in history; a user can route the event
    // to a channel by replacing this rule.
    rules: [
      {
        source: "operad",
        type: "dev.waiting",
        start: { flow: "dev" },
        object: "$event.object",
        mode: "observe",
      },
      // A chat of a repository asked for a worktree and a person said yes.
      {
        source: "operad",
        type: WORKTREE_EVENT,
        start: { flow: "dev:chat-worktree" },
        object: "$event.object",
        mode: "auto",
      },
    ],
    actions: [...actions, accessAction, ...chatActions, ...creationActions],
    commands,
    onTick: async (ctx) => {
      await registerRequested(ctx);
      await runScheduler(ctx);
    },
    standing: devStanding,
    views: {
      repo: repoViews,
      plan: planViews,
      task: taskViews,
    },
    keys: {
      c: "dev:confirm",
      x: "dev:cancel",
    },
    check(ctx) {
      return checkDev(ctx);
    },
    // Setup Dev (ADR 0030 D15): the guide a bot follows for what check reports missing.
    guide: DEV_SETUP_GUIDE,
  });
}

/** The `SKILL.md` Setup Dev gives a bot (ADR 0010 D7). */
export const DEV_SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/** The `SKILL.md` a bot follows for the first task in a folder without git (ADR 0039 D8), through `bot setup-git`. */
export const DEV_GIT_GUIDE = fileURLToPath(new URL("../skills/git/SKILL.md", import.meta.url));

export default createDevPlugin();

export * from "./actions.ts";
export * from "./announce.ts";
export * from "./chat.ts";
export * from "./check.ts";
export * from "./check-host.ts";
export * from "./commands.ts";
export * from "./create-actions.ts";
export * from "./gate.ts";
export * from "./integrate.ts";
export * from "./model.ts";
export * from "./flow-compiler.ts";
export * from "./project-flows.ts";
export * from "./schedule.ts";
export * from "./service.ts";
export * from "./register-requests.ts";
export * from "./git-state.ts";
export * from "./setup-git.ts";
export * from "./places.ts";
export * from "./project-settings.ts";
export * from "./retry.ts";
export * from "./stops.ts";
export * from "./settings.ts";
export * from "./standing.ts";
export * from "./steps.ts";
export * from "./timeouts.ts";
export * from "./views.ts";
