/**
 * The grok harness: one `agent` step that starts the user's own Grok Build CLI
 * (`grok agent stdio`) and speaks the Agent Client Protocol with it (ADR 0022
 * D3, D17), plus the `grok:prompt` flow. The ACP client, the log lines, the
 * closing worker result, the MCP wiring and the permission bridge are shared
 * with every ACP harness.
 */

import pkg from "../package.json" with { type: "json" };
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hasLiveAccess, liveAccess, readProfile, type AccessProfile } from "@operad-io/access-match";
import { watchDirectory } from "@operad-io/engine/platform";
import {
  definePlugin,
  isRecord,
  messageOf,
  type PluginStepResult,
  type SignInAsk,
  type StepContext,
} from "@operad-io/engine";
import {
  AcpClient,
  AcpUpdateLog,
  acpEndedRun,
  acpMcpServers,
  acpStageFailure,
  acpToolEvent,
  agentNotSetUp,
  answerAcpCall,
  askAcpCall,
  askFormRequest,
  CONCURRENCY_SETTING,
  createCallAsker,
  createCachedProbe,
  DEFAULT_STALL_SECS,
  DEFAULT_WALL_TIME_SECS,
  deliverLine,
  failure,
  flagValue,
  formAnswer,
  JsonlLog,
  maskSecrets,
  MAX_WALL_TIME_SECS,
  modelLimit,
  mountedServersOf,
  operadToolsOf,
  promptFlowOf,
  promptWithSkills,
  readAgentStep,
  resultFor,
  runAgent,
  serverCommand,
  skippedLineRecord,
  STALL_SETTING,
  STEP_TIMEOUT_SECS,
  stringListParam,
  systemClock,
  WALL_TIME_SETTING,
  withTimings,
  type AcpEnd,
  type AcpPermissionRequest,
  type AgentRunOutcome,
  type AskForm,
  type CallAnswer,
  type Clock,
  type UsageSource,
} from "@operad-io/harness-process";
import {
  commandOf,
  GROK_FLOOR,
  GrokNotReadyError,
  grokSignedIn,
  inspectGrok,
  SIGN_IN_COMMAND,
  signedOutMessage,
} from "./install.ts";
import { grokModelWindow, grokModels, refreshGrokModels } from "./models.ts";
import { grokToolNameOf, grokVerdict, mapGrokCall } from "./refusal.ts";
import { grokDenyRules, grokGlobalArgs, grokRunEnv } from "./settings.ts";

/** The name the plugin goes by in usage and limit keys. */
const HARNESS = "grok";

/** Setup Grok (ADR 0022 D14): the guide a bot follows for what the check reports missing. */
const SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/** How long a cancel waits for Grok to answer `session/cancel`. */
export const CANCEL_GRACE_MS = 10_000;

/** How long `grok whoami`'s answer is kept before it is asked again. */
export const SIGNED_IN_CACHE_MS = 30_000;

/** The reasoning levels Grok's `reasoning_effort` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

/** The efforts a chat may pick: the observed `reasoning_effort` values. */
export const GROK_EFFORTS = { list: [...EFFORT_LEVELS], default: null, flag: "--effort" } as const;

/** The settings a config.json section may set for this plugin. */
export const PLUGIN_SETTINGS = {
  type: "object" as const,
  properties: {
    model: {
      type: "string" as const,
      title: "Model",
      minLength: 1,
      description: "The model grok takes; unset uses Grok's own default.",
    },
    effort: {
      type: "string" as const,
      title: "Effort",
      enum: EFFORT_LEVELS,
      description: "The reasoning effort; unset uses Grok's own default for the model.",
    },
    command: {
      type: "array" as const,
      title: "Grok command",
      minItems: 1,
      items: { type: "string" as const, minLength: 1 },
      description: "The program and arguments that start grok, such as [\"grok\"]. Unset finds the grok of PATH.",
    },
    wallTimeSecs: WALL_TIME_SETTING,
    stallSecs: STALL_SETTING,
    concurrency: CONCURRENCY_SETTING,
  },
  additionalProperties: false as const,
};

/** The spelling of this harness's step `args`. */
const STEP_FLAGS = { levelFlag: "--effort", levels: EFFORT_LEVELS, modelHint: "<name>" } as const;

/** What a test injects. */
export interface GrokHarnessOptions {
  readonly clock?: Clock | undefined;
  /** Milliseconds now, for tool call start times, durations and caches. */
  readonly now?: (() => number) | undefined;
  /** The command the sign-in and check hooks ask; defaults to the settings command or the `grok` of PATH. */
  readonly command?: readonly string[] | undefined;
}

/** The token counts of a Grok prompt response, which it writes in the response's `_meta`. */
export function countsOf(end: AcpEnd | undefined): {
  input?: number | undefined;
  output?: number | undefined;
  cache_read?: number | undefined;
  cache_write?: number | undefined;
} {
  if (end?.kind !== "stopped") return {};
  const usage = end.usage ?? usageOf(end.meta);
  if (usage === null) return {};
  return {
    ...(usage.inputTokens === undefined ? {} : { input: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { output: usage.outputTokens }),
    ...(usage.cachedReadTokens == null ? {} : { cache_read: usage.cachedReadTokens }),
    ...(usage.cachedWriteTokens == null ? {} : { cache_write: usage.cachedWriteTokens }),
  };
}

/** The `usage` object of a prompt response's `_meta`, in the shape the ACP client reads. */
function usageOf(meta: Readonly<Record<string, unknown>> | null): {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedReadTokens?: number | undefined;
  readonly cachedWriteTokens?: number | undefined;
} | null {
  if (meta === null) return null;
  const usage = meta["usage"];
  if (!isRecord(usage)) return null;
  const number = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  return {
    inputTokens: number(usage["inputTokens"]),
    outputTokens: number(usage["outputTokens"]),
    cachedReadTokens: number(usage["cachedReadTokens"]),
    cachedWriteTokens: number(usage["cacheCreationTokens"]),
  };
}

/** The tokens Grok says the session now holds in context, and the model's window when it is known. */
function contextOf(
  end: AcpEnd | undefined,
  window: number | undefined,
): { readonly used: number; readonly window?: number } | undefined {
  if (end?.kind !== "stopped" || end.meta === null) return undefined;
  const used = end.meta["totalTokens"];
  if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) return undefined;
  return { used: Math.round(used), ...(window === undefined ? {} : { window }) };
}

/**
 * The call Grok says ended its turn, when it stopped because a permission was
 * refused. Grok answers the prompt `cancelled` with
 * `cancellationCategory: "PermissionRejected"` and, when it names one, the
 * refused tool in `cancellationContext`. A person's own stop (`MidTurnAbort`)
 * is not a refusal.
 */
export function refusedCallOf(end: AcpEnd | undefined): string | undefined {
  if (end?.kind !== "stopped" || end.stopReason !== "cancelled" || end.meta === null) return undefined;
  if (end.meta["cancellationCategory"] !== "PermissionRejected") return undefined;
  const context = end.meta["cancellationContext"];
  if (isRecord(context)) {
    const tool = context["tool_name"];
    if (typeof tool === "string" && tool.length > 0) return tool;
  }
  return "";
}

/** Creates the grok harness plugin. */
export function createGrokHarnessPlugin(options: GrokHarnessOptions = {}) {
  const clock = options.clock ?? systemClock;
  const now = options.now ?? Date.now;
  const signedInProbe = createCachedProbe<boolean | undefined>({ now, ttlMs: SIGNED_IN_CACHE_MS });

  async function signedInCached(
    settings: Readonly<Record<string, unknown>>,
    again: boolean,
  ): Promise<boolean | undefined> {
    let command: readonly string[];
    try {
      command = options.command ?? commandOf(settings.command);
    } catch {
      return undefined;
    }
    return await signedInProbe(command.join("\u0000"), async () => await grokSignedIn(command), again);
  }

  const promptFlow = promptFlowOf("grok:prompt", "grok/agent");

  return definePlugin({
    name: HARNESS,
    kind: "harness",
    version: pkg.version,
    // Grok's own config options, read from an ACP session without a model call.
    models: (settings) => {
      try {
        return grokModels(commandOf(settings.command));
      } catch {
        return { list: [], default: null };
      }
    },
    modelsReady: async (settings) => {
      try {
        const command = commandOf(settings.command);
        const kept = grokModels(command);
        return kept.list.length > 0 ? kept : await refreshGrokModels(command);
      } catch {
        return { list: [], default: null };
      }
    },
    efforts: GROK_EFFORTS,
    // Grok runs some calls without asking (its own read-only commands, and
    // whatever the person's allow rules let through), so only `full`, which
    // adds no ask, is carried; every profile deny reaches Grok as its own
    // `--deny` rule, which beats a person's allow rule (ADR 0022 D17).
    capabilities: { accessLevels: ["full"] },
    signedIn: (settings: Readonly<Record<string, unknown>>, ask?: SignInAsk) =>
      signedInCached(settings, ask?.fresh === true),
    // A command the owner set is the check's to judge.
    agentMissing: (settings) =>
      options.command !== undefined ||
      settings.command !== undefined ||
      Bun.which("grok", { PATH: process.env.PATH ?? "" }) !== null
        ? undefined
        : "grok is not on PATH; install Grok Build, then run `grok login`",
    guide: SETUP_GUIDE,
    settings: PLUGIN_SETTINGS,
    steps: [
      {
        name: "agent",
        // A question's answer comes back as `resumeSession` and `askAnswer`.
        resumable: true,
        // `waiting`: a question about a call was not answered within the grace.
        results: ["done", "failed", "interrupted", "waiting"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        // The deny rules reach Grok as its own `--deny` flags for what it runs
        // without asking; everything it asks about is judged here.
        enforces: [
          "level",
          "denyPaths",
          "denyCommands",
          "askCommands",
          "askPaths",
          "readPaths",
          "readOnly",
          "alwaysAllow",
        ],
        limit: modelLimit(HARNESS, (params, settings) => {
          const fromArgs = isRecord(params) ? flagValue(params.args, "--model") : undefined;
          const model = fromArgs ?? settings.model;
          return typeof model === "string" && model.length > 0 ? model : undefined;
        }),
        async run(ctx: StepContext, params: unknown): Promise<PluginStepResult> {
          const at = "grok/agent";
          let skills: readonly string[] = [];
          let promptText = "";
          let command: readonly string[] = [];
          let mcpServers: ReturnType<typeof acpMcpServers> = [];
          let ownServers: readonly string[] = [];

          const step = await readAgentStep(ctx, params, {
            at,
            harness: HARNESS,
            flags: STEP_FLAGS,
            defaultWallTimeSecs: DEFAULT_WALL_TIME_SECS,
            defaultStallSecs: DEFAULT_STALL_SECS,
            maxWallTimeSecs: MAX_WALL_TIME_SECS,
            levelSetting: "effort",
            now,
            early(input) {
              skills = stringListParam(input.skills, `${at}: params.skills`);
            },
            afterDirectory(read) {
              promptText = [promptWithSkills(read.prompt, skills), read.note, read.answerNote]
                .filter((part): part is string => part !== undefined)
                .join("\n\n");
              try {
                command = commandOf(ctx.settings.command);
              } catch (error) {
                return read.refuse("missing", messageOf(error));
              }
              const operadTools = operadToolsOf(read.input.operadTools ?? read.flow.operadTools);
              const mounted = mountedServersOf(read.input.mcpServers ?? read.flow.mcpServers);
              mcpServers = acpMcpServers(
                operadTools === undefined ? undefined : serverCommand(operadTools),
                mounted,
                operadTools?.home,
              );
              ownServers = [
                ...(operadTools === undefined ? [] : ["operad"]),
                ...Object.keys(mounted ?? {}),
              ];
            },
          });
          if ("refused" in step) return step.refused;

          const { values, access } = step;
          const { timings, cwd, resumeSession, wallTimeSecs, stallSecs, model, level } = values;
          const modelName = model ?? null;
          const { runAccess, allowAlways, secrets } = access;
          const read = readProfile(runAccess ?? {});
          const profile: AccessProfile = read.ok ? read.profile : {};
          // A level below `full`, and a read-only working directory, ask about
          // calls Grok may run without asking, so both are refused at the start
          // as `agy`'s are (ADR 0022 D17).
          if (profile.level !== undefined && profile.level !== "full") {
            return await values.refuse(
              "access",
              "grok carries only the full access level: it runs some calls without asking, so a lower level cannot be enforced",
            );
          }
          if (profile.readOnly === true) {
            return await values.refuse(
              "access",
              "a read-only working directory cannot be enforced for grok: it runs some calls without asking, so a write there could pass",
            );
          }

          let deny: readonly string[];
          try {
            deny = await grokDenyRules(profile, cwd, {
              signal: ctx.signal,
              mcpServers: ownServers.filter((server) => server !== "operad"),
            });
          } catch (error) {
            return await values.refuse(
              "access",
              `grok's deny rules could not be read from the access profile: ${messageOf(error)}`,
            );
          }

          const program = command[0] ?? "grok";
          const commandArgs = command.slice(1);

          const jsonl = new JsonlLog(ctx.logger, clock, now);
          const stopper = new AbortController();
          const endRun = (): void => stopper.abort();

          // Every call Grok asks about is judged again under the chat's live
          // level, but a command Grok runs without asking is not judged at all.
          // A lowering from `full` could therefore let such a command through,
          // so the run stops instead (ADR 0025).
          const levelFile = hasLiveAccess(profile) ? profile.levelFile : undefined;
          let lowered: string | undefined;
          let stopLevelWatch: (() => void) | undefined;
          if (levelFile !== undefined) {
            const file = levelFile;
            stopLevelWatch = watchDirectory(dirname(file), (name) => {
              if (name !== null && name !== basename(file)) return;
              const live = liveAccess(profile);
              const below =
                live.level !== undefined && live.level !== "full"
                  ? live.level
                  : live.readOnly === true
                    ? "read-only"
                    : undefined;
              if (below === undefined || lowered !== undefined) return;
              lowered = below;
              endRun();
            });
          }

          let finalText = "";
          let writing: Promise<void> | undefined;
          const writeLine = (line: string): void => {
            const received = jsonl.stamp(line);
            timings.record(received.value, received.at);
            const pending = jsonl.pushStamped(received);
            if (pending !== undefined) writing = pending;
            deliverLine(ctx.receiver, received.text, secrets);
          };
          const write = (value: Record<string, unknown>): void => {
            const textValue = value["text"];
            if (value["type"] === "text_delta" && typeof textValue === "string") finalText += textValue;
            writeLine(JSON.stringify(value));
          };
          const log = new AcpUpdateLog({
            write,
            now,
            profile,
            cwd,
            secrets,
            mapCall: mapGrokCall,
          });

          const asker = createCallAsker({
            ask: (request) => ctx.ask(request),
            ...(ctx.forms === false
              ? {}
              : { askForm: async (form: AskForm) => formAnswer(await ctx.ask(askFormRequest(form))) }),
            onStop: endRun,
            secrets,
            ...(allowAlways ? { alwaysAllow: { home: ctx.home, cwd } } : {}),
            ...(ctx.flow === undefined ? {} : { targetGrants: { home: ctx.home, flow: ctx.flow } }),
            onLog: (message) => {
              void ctx.logger.write(message);
            },
          });
          let askId = 0;
          const askCall = (call: {
            readonly kind: "command" | "path";
            readonly value: string;
            readonly tool?: string;
            readonly shown: string;
            readonly session: string | null;
          }): Promise<CallAnswer> => askAcpCall(asker, ++askId, call);

          const config = [
            ...(model === undefined ? [] : [{ configId: "model", value: model }]),
            ...(level === undefined ? [] : [{ configId: "reasoning_effort", value: level }]),
          ];

          let client: AcpClient | undefined;
          const usedGrants = new Set<string>();
          const answerPermission = async (request: AcpPermissionRequest): Promise<string | boolean> => {
            const name = grokToolNameOf(request.toolCall);
            if (name === undefined) {
              log.denied(String(request.toolCall["toolCallId"] ?? ""));
              log.blocked("tool", "grok sent a permission request without a tool name, so the access profile cannot judge it");
              return false;
            }
            return await answerAcpCall({
              request,
              profile,
              cwd,
              secrets,
              session: client?.sessionId ?? null,
              log,
              verdictOf: (live, tool, raw, where) => grokVerdict(live, tool, raw, where),
              name,
              usedGrants,
              useGrant: (waitId) => ctx.useGrant(waitId),
              askCall,
            });
          };

          client = new AcpClient({
            cwd,
            prompt: [{ type: "text", text: promptText }],
            ...(resumeSession === undefined ? {} : { resumeSession }),
            ...(config.length === 0 ? {} : { config }),
            ...(mcpServers.length === 0 ? {} : { mcpServers }),
            clientName: "operad",
            clientVersion: pkg.version,
            onReady: (sessionId) => {
              write({ type: "session", sessionId, model });
            },
            onUpdate: (update) => {
              log.update(update);
            },
            onPermission: answerPermission,
          });

          const state: { end: AcpEnd | undefined } = { end: undefined };
          void client.ended.then((value) => {
            state.end = value;
            endRun();
          });

          let graceTimer: unknown;
          const onAbort = (): void => {
            const running = client;
            if (running === undefined || running.finished) return;
            if (!running.cancel()) {
              endRun();
              return;
            }
            graceTimer = clock.setTimeout(endRun, CANCEL_GRACE_MS);
          };
          if (ctx.signal.aborted) endRun();
          else ctx.signal.addEventListener("abort", onAbort, { once: true });

          const outcome = await runAgent({
            command: program,
            args: [...commandArgs, ...grokGlobalArgs(deny), "agent", "--no-leader", "stdio"],
            cwd,
            stdin: client.first,
            interactive: true,
            env: grokRunEnv(),
            wallMs: wallTimeSecs * 1000,
            stallMs: stallSecs * 1000,
            signal: stopper.signal,
            clock,
            toolEvent: acpToolEvent,
            onSkipped: (chars) => {
              writeLine(skippedLineRecord(chars));
            },
            onLine(line, reply) {
              client?.handleLine(line, reply);
              return writing;
            },
          });
          ctx.signal.removeEventListener("abort", onAbort);
          if (graceTimer !== undefined) clock.clearTimeout(graceTimer);
          stopLevelWatch?.();

          const unanswered = asker.stopped();
          if (lowered === undefined && unanswered !== undefined && !ctx.signal.aborted) {
            await jsonl.end();
            throw unanswered.error;
          }

          const end = state.end;
          if (end?.kind === "stopped" && finalText.length > 0) {
            write({ type: "message_end", role: "assistant", text: maskSecrets(finalText, secrets) });
          }
          await jsonl.end();

          const timing = timings.finish();
          const who: UsageSource = { harness: HARNESS, model: modelName };

          if (lowered !== undefined) {
            // Grok runs some calls without asking, so a level it was not
            // started with cannot be enforced once the reply is under way.
            return withTimings(
              failure(
                who,
                "failed",
                { ...outcome, cancelled: false, exitCode: 0, signal: null },
                undefined,
                ctx.logger.path,
                timing.totalMs,
                {
                  reason: "access",
                  message: `the chat's access level was lowered to ${lowered} while grok was running; grok runs some calls without asking, so the run was stopped`,
                },
              ),
              timing,
            );
          }

          if (end?.kind === "error") {
            const failed = acpStageFailure(end, resumeSession, "grok");
            return withTimings(
              failure(
                who,
                "failed",
                outcome,
                undefined,
                ctx.logger.path,
                timing.totalMs,
                // ACP says the person is signed out in its own words; the
                // command that fixes it is Grok's (ADR 0027 D7).
                signedOutMessage(end.error.message)
                  ? { ...failed, signInCommand: SIGN_IN_COMMAND }
                  : failed,
              ),
              timing,
            );
          }

          let window: number | undefined;
          if (modelName !== null) {
            try {
              window = grokModelWindow(command, modelName, now());
            } catch {
              window = undefined;
            }
          }
          const ended = acpEndedRun(end, {
            harness: HARNESS,
            model: modelName,
            context: contextOf(end, window),
            counts: countsOf(end),
            // A subscription login has no money cost; it is unknown, not zero.
            cost: null,
            finalMessage: finalText.length > 0 ? finalText : null,
          });
          const worker = ended.worker;
          const refused = refusedCallOf(end);
          if (refused !== undefined) {
            // Grok cancels its turn when a call is refused
            // (`PermissionRejected`), so the reply would otherwise end as a
            // plain stop with no line saying why (ADR 0027 D7).
            return withTimings(
              failure(
                who,
                "failed",
                { ...outcome, exitCode: 0, signal: null, cancelled: false },
                worker,
                ctx.logger.path,
                timing.totalMs,
                {
                  reason: "refused",
                  message:
                    refused.length > 0
                      ? `grok ended the turn because the call ${refused} was refused`
                      : "grok ended the turn because a call was refused",
                },
              ),
              timing,
            );
          }

          if (
            resumeSession !== undefined &&
            end?.kind === "stopped" &&
            end.stopReason !== "cancelled" &&
            end.sessionId !== resumeSession
          ) {
            return withTimings(
              failure(who, "failed", outcome, worker, ctx.logger.path, timing.totalMs, {
                reason: "session_missing",
                message: `grok did not continue the session ${resumeSession}; it answered with ${
                  end.sessionId.length > 0 ? end.sessionId : "no session"
                }`,
              }),
              timing,
            );
          }

          const settled: AgentRunOutcome =
            end === undefined ? outcome : { ...outcome, exitCode: 0, signal: null, cancelled: false };
          const stepResult = resultFor(
            who,
            settled,
            worker,
            ctx.logger.path,
            timing.totalMs,
            { wallTimeSecs, stallSecs },
            program,
          );
          return withTimings(stepResult, timing);
        },
      },
    ],
    flows: [promptFlow],
    async check(ctx) {
      let command: readonly string[];
      try {
        command = commandOf(ctx.settings.command);
      } catch (error) {
        throw new Error(messageOf(error));
      }
      let install: ReturnType<typeof inspectGrok>;
      try {
        install = inspectGrok(command);
      } catch (error) {
        if (error instanceof GrokNotReadyError) return agentNotSetUp(error.message);
        throw error;
      }
      return `grok ${install.version} is available (floor ${GROK_FLOOR}); login signed in`;
    },
  });
}

export default createGrokHarnessPlugin();
