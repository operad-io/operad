/**
 * The agy harness: one `agent` step that starts the user's own Google
 * Antigravity CLI (`agy acp --disable-telemetry`) and speaks the Agent Client
 * Protocol with it (ADR 0022 D3), plus the `agy:prompt` flow. The ACP client,
 * the log lines, the closing worker result, the MCP wiring and the permission
 * bridge are shared with every ACP harness.
 */

import pkg from "../package.json" with { type: "json" };
import { fileURLToPath } from "node:url";
import { readProfile, type AccessProfile } from "@operad-io/access-match";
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
  acpToolNameOf,
  agentNotSetUp,
  answerAcpCall,
  askAcpCall,
  askFormRequest,
  askedForm,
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
  secs,
  serverCommand,
  skippedLineRecord,
  STALL_SETTING,
  STEP_TIMEOUT_SECS,
  stringListParam,
  systemClock,
  text,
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
  AGY_FLOOR,
  AgyNotReadyError,
  agySignedIn,
  commandOf,
  inspectAgy,
  SIGN_IN_COMMAND,
  signedOutMessage,
} from "./install.ts";
import { agyModels, refreshAgyModels } from "./models.ts";
import { agyVerdict, mapAgyCall } from "./refusal.ts";
import { createAgySettingsDir, removeAgySettingsDir } from "./settings.ts";

/** The name the plugin goes by in usage and limit keys. */
const HARNESS = "agy";

/** Setup Antigravity (ADR 0022 D14): the guide a bot follows for what the check reports missing. */
const SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/** How long a cancel waits for Antigravity to answer `session/cancel`. */
export const CANCEL_GRACE_MS = 10_000;

/** How long `agy models`' sign-in answer is kept before it is asked again. */
export const SIGNED_IN_CACHE_MS = 30_000;

/** The reasoning levels Antigravity's `thought_level` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

/** The efforts a chat may pick: the observed `thought_level` values. */
export const AGY_EFFORTS = { list: [...EFFORT_LEVELS], default: null, flag: "--effort" } as const;

/** The settings a config.json section may set for this plugin. */
export const PLUGIN_SETTINGS = {
  type: "object" as const,
  properties: {
    model: {
      type: "string" as const,
      title: "Model",
      minLength: 1,
      description: "The model agy takes; unset uses Antigravity's own default.",
    },
    effort: {
      type: "string" as const,
      title: "Effort",
      enum: EFFORT_LEVELS,
      description: "The thinking level; unset uses Antigravity's own default.",
    },
    command: {
      type: "array" as const,
      title: "Antigravity command",
      minItems: 1,
      items: { type: "string" as const, minLength: 1 },
      description: "The program and arguments that start agy, such as [\"agy\"]. Unset finds the agy of PATH.",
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
export interface AgyHarnessOptions {
  readonly clock?: Clock | undefined;
  /** Milliseconds now, for tool call start times, durations and caches. */
  readonly now?: (() => number) | undefined;
  /** The command the sign-in and check hooks ask; defaults to the settings command or the `agy` of PATH. */
  readonly command?: readonly string[] | undefined;
  /** The user's Gemini directory to mirror for a run's permission settings; a test names its own. */
  readonly geminiDir?: string | undefined;
}

/** The token counts of an Antigravity prompt response. */
function countsOf(end: AcpEnd | undefined): {
  input?: number | undefined;
  output?: number | undefined;
  cache_read?: number | undefined;
  cache_write?: number | undefined;
} {
  if (end?.kind !== "stopped" || end.usage === null) return {};
  const usage = end.usage;
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    cache_read: usage.cachedReadTokens ?? undefined,
    cache_write: usage.cachedWriteTokens ?? undefined,
  };
}

/** Creates the agy harness plugin. */
export function createAgyHarnessPlugin(options: AgyHarnessOptions = {}) {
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
    return await signedInProbe(command.join("\u0000"), async () => await agySignedIn(command), again);
  }

  const promptFlow = promptFlowOf("agy:prompt", "agy/agent");

  return definePlugin({
    name: HARNESS,
    kind: "harness",
    version: pkg.version,
    // Antigravity's own config options, read from an ACP session without a model call.
    models: (settings) => {
      try {
        return agyModels(commandOf(settings.command));
      } catch {
        return { list: [], default: null };
      }
    },
    modelsReady: async (settings) => {
      try {
        const command = commandOf(settings.command);
        const kept = agyModels(command);
        return kept.list.length > 0 ? kept : await refreshAgyModels(command);
      } catch {
        return { list: [], default: null };
      }
    },
    efforts: AGY_EFFORTS,
    // Antigravity's file tools and reads did not ask on 1.5.30, so only the
    // level that adds no ask is carried; see REFERENCE.md.
    capabilities: { accessLevels: ["full"] },
    signedIn: (settings: Readonly<Record<string, unknown>>, ask?: SignInAsk) =>
      signedInCached(settings, ask?.fresh === true),
    // A command the owner set is the check's to judge.
    agentMissing: (settings) =>
      options.command !== undefined ||
      settings.command !== undefined ||
      Bun.which("agy", { PATH: process.env.PATH ?? "" }) !== null
        ? undefined
        : "agy is not on PATH; install Google Antigravity, then run `agy login`",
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
        // The path rules reach the agent through its own settings; the command
        // rules are judged for every permission request it sends.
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
          const at = "agy/agent";
          let skills: readonly string[] = [];
          let promptText = "";
          let command: readonly string[] = [];
          let mcpServers: ReturnType<typeof acpMcpServers> = [];

          const step = await readAgentStep(ctx, params, {
            at,
            harness: HARNESS,
            flags: STEP_FLAGS,
            defaultWallTimeSecs: DEFAULT_WALL_TIME_SECS,
            defaultStallSecs: DEFAULT_STALL_SECS,
            maxWallTimeSecs: MAX_WALL_TIME_SECS,
            levelSetting: "effort",
            now,
            early(input, flow) {
              skills = stringListParam(
                input.skills === undefined ? flow.skills : input.skills,
                `${at}: params.skills`,
              );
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
            },
          });
          if ("refused" in step) return step.refused;

          const { values, access } = step;
          const { timings, cwd, resumeSession, wallTimeSecs, stallSecs, model, level } = values;
          const modelName = model ?? null;
          const { runAccess, allowAlways, secrets } = access;
          const read = readProfile(runAccess ?? {});
          const profile: AccessProfile = read.ok ? read.profile : {};
          if (profile.readOnly === true || (profile.level !== undefined && profile.level !== "full")) {
            return await values.refuse(
              "access",
              "agy carries only the full access level and cannot enforce readOnly or a lower level",
            );
          }
          const program = command[0] ?? "agy";
          const commandArgs = command.slice(1);
          let settingsDir: string;
          try {
            settingsDir = await createAgySettingsDir(profile, {
              ...(options.geminiDir === undefined ? {} : { geminiDir: options.geminiDir }),
              cwd,
              signal: ctx.signal,
            });
          } catch (error) {
            return await values.refuse(
              "access",
              `agy's permission settings could not be prepared: ${messageOf(error)}`,
            );
          }

          try {
          const jsonl = new JsonlLog(ctx.logger, clock, now);
          const stopper = new AbortController();
          const endRun = (): void => stopper.abort();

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
            mapCall: mapAgyCall,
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
            ...(level === undefined ? [] : [{ configId: "thought_level", value: level }]),
          ];

          let client: AcpClient | undefined;
          const usedGrants = new Set<string>();
          const answerPermission = async (request: AcpPermissionRequest): Promise<string | boolean> => {
            const name = acpToolNameOf(request.toolCall);
            if (name === undefined) {
              log.denied(String(request.toolCall["toolCallId"] ?? ""));
              log.blocked("tool", "agy sent a permission request without a tool name, so the access profile cannot judge it");
              return false;
            }
            return await answerAcpCall({
              request,
              profile,
              cwd,
              secrets,
              session: client?.sessionId ?? null,
              log,
              verdictOf: agyVerdict,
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
            args: [...commandArgs, "acp", "--disable-telemetry", "--gemini-dir", settingsDir],
            cwd,
            stdin: client.first,
            interactive: true,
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

          const unanswered = asker.stopped();
          if (unanswered !== undefined && !ctx.signal.aborted) {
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

          if (end?.kind === "error") {
            const failed = acpStageFailure(end, resumeSession, "agy");
            return withTimings(
              failure(
                who,
                "failed",
                outcome,
                undefined,
                ctx.logger.path,
                timing.totalMs,
                // ACP says the person is signed out in its own words; the
                // command that fixes it is Antigravity's (ADR 0027 D7).
                signedOutMessage(end.error.message)
                  ? { ...failed, signInCommand: SIGN_IN_COMMAND }
                  : failed,
              ),
              timing,
            );
          }

          const ended = acpEndedRun(end, {
            harness: HARNESS,
            model: modelName,
            context: log.context,
            counts: countsOf(end),
            // A subscription login has no money cost; it is unknown, not zero.
            cost: null,
            finalMessage: finalText.length > 0 ? finalText : null,
          });
          const worker = ended.worker;

          if (
            resumeSession !== undefined &&
            end?.kind === "stopped" &&
            end.stopReason !== "cancelled" &&
            end.sessionId !== resumeSession
          ) {
            return withTimings(
              failure(who, "failed", outcome, worker, ctx.logger.path, timing.totalMs, {
                reason: "session_missing",
                message: `agy did not continue the session ${resumeSession}; it answered with ${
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
          } finally {
            await removeAgySettingsDir(settingsDir, options.geminiDir);
          }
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
      let install: ReturnType<typeof inspectAgy>;
      try {
        install = inspectAgy(command);
      } catch (error) {
        if (error instanceof AgyNotReadyError) return agentNotSetUp(error.message);
        throw error;
      }
      return `agy ${install.version} is available (floor ${AGY_FLOOR}); login signed in`;
    },
  });
}

export default createAgyHarnessPlugin();
