/**
 * The radian harness: one `agent` step that starts `radian acp` and speaks
 * Agent Client Protocol with it (ADR 0022 D3), plus the `radian:prompt` flow.
 * The ACP client is shared with every harness that has an ACP entry; this
 * package reads radian's `_meta`, its permission requests and its updates.
 */

import pkg from "../package.json" with { type: "json" };
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  findGrant,
  firstErrorLine,
  liveAccess,
  personStarted,
  readProfile,
  secretValuesOf,
  summarizeCall,
  withDefaultAccess,
  type AccessProfile,
} from "@operad-io/access-match";
import {
  isMissingFile,
  isRecord,
  paramsObject,
  definePlugin,
  type AskQuestion,
  type PluginStepResult,
  type StepContext,
} from "@operad-io/engine";
import {
  AcpClient,
  ALLOW_ALWAYS,
  accessWithAlwaysAllow,
  agentNotSetUp,
  alwaysAllowFromGrant,
  appendAlwaysAllow,
  CONCURRENCY_SETTING,
  askFormRequest,
  askNote,
  askedForm,
  askQuestions,
  answerText,
  answerFor,
  createCallAsker,
  DEFAULT_STALL_SECS,
  DEFAULT_WALL_TIME_SECS,
  directoryError,
  eventNote,
  failure,
  findCommand,
  flagValue,
  formAnswer,
  inboxOf,
  isSkipped,
  JsonlLog,
  deliverLine,
  maskSecrets,
  MAX_WALL_TIME_SECS,
  modelErrorOf,
  modelLimit,
  mountedServersOf,
  OPERAD_SERVER,
  operadToolsOf,
  optionalText,
  promptFlowOf,
  promptWithSkills,
  readAlwaysAllow,
  recordTargetGrantFromAnswer,
  refuseResult,
  resultFor,
  runAgent,
  secs,
  serverCommand,
  skippedLineRecord,
  STALL_SETTING,
  STEP_TIMEOUT_SECS,
  StepTimings,
  stringListParam,
  systemClock,
  text,
  versionAtLeast,
  WALL_TIME_SETTING,
  withTimings,
  type AcpEnd,
  type AcpPermissionRequest,
  type AcpPermissionOption,
  type AgentRunOutcome,
  type AgentWorkerResult,
  type AskForm,
  type CallAnswer,
  type Clock,
  type RawCost,
  type RawCounts,
  type UsageSource,
} from "@operad-io/harness-process";
import { mapRadianCall, radianVerdict } from "./refusal.ts";

/** The per-turn model call fuse radian is given: its CLI default, not the core's 32. */
export const RADIAN_MAX_MODEL_CALLS = 1000;

/** The shared agent time defaults, kept exported from this package. */
export { DEFAULT_STALL_SECS, DEFAULT_WALL_TIME_SECS };

/**
 * The oldest radian this harness is known to drive over ACP: the version that
 * offers `--tools core` and the `_meta.radian` fields the step reads. An older
 * radian is reported as not set up, never started with another tool set.
 */
export const RADIAN_FLOOR = "0.5.1";

/** How long a cancel waits for radian to answer `session/cancel`. */
export const CANCEL_GRACE_MS = 10_000;

/**
 * The model a step passes to radian as `<provider>/<model>`, from `--provider`
 * and `--model` in its args. A model that already names a provider (it has a
 * `/`) is not prefixed again; a step without `--model` has none.
 */
export function radianModel(args: unknown): string | undefined {
  const model = flagValue(args, "--model");
  if (model === undefined) return undefined;
  const provider = flagValue(args, "--provider");
  return provider === undefined || model.includes("/") ? model : `${provider}/${model}`;
}

/** Settings for one radian harness plugin. A test injects a clock. */
export interface RadianHarnessSettings {
  /** The command name or path; defaults to `radian`. */
  readonly command?: string | undefined;
  /** The credentials file; defaults to `$RADIAN_HOME/credentials/auth.json` or `~/.radian/credentials/auth.json`. */
  readonly authPath?: string | undefined;
  /** The default wall-time limit in seconds. */
  readonly wallTimeSecs?: number | undefined;
  /** The default stall limit in seconds. */
  readonly stallSecs?: number | undefined;
  readonly clock?: Clock | undefined;
  /** Milliseconds now, for tool call start times and durations; a test injects it. */
  readonly now?: (() => number) | undefined;
}

/** The credentials file radian's own login writes. */
export function defaultRadianAuthPath(): string {
  const home = process.env.RADIAN_HOME;
  return home !== undefined && home.length > 0
    ? join(home, "credentials", "auth.json")
    : join(homedir(), ".radian", "credentials", "auth.json");
}

/** A credential is any object stored under a provider; its fields are never read. */
function hasCredential(auth: unknown): boolean {
  return isRecord(auth) && Object.values(auth).some((value) => isRecord(value));
}

/**
 * Whether radian's auth file holds a credential. The file is parsed but no
 * credential field is read, kept or returned; a missing file means no
 * credential (false), and an unreadable or malformed one means it cannot tell
 * (undefined).
 */
async function radianSignedIn(authPath: string): Promise<boolean | undefined> {
  let text: string;
  try {
    text = await readFile(authPath, "utf8");
  } catch (error) {
    return isMissingFile(error) ? false : undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  return hasCredential(value);
}

interface ResolvedSettings {
  readonly command: string;
  readonly wallTimeSecs: number;
  readonly stallSecs: number;
  readonly clock: Clock;
  readonly now: () => number;
}

/** The models a chat may pick with this agent, and the one used when none is set. */
export const RADIAN_MODELS = { list: [], default: null } as const;

/** radian cannot honour an effort a chat picks, so it declares none. */
export const RADIAN_EFFORTS = { list: [], default: null } as const;

/** The settings a config.json section may set for this plugin. */
const PLUGIN_SETTINGS = {
  type: "object" as const,
  properties: {
    command: {
      type: "string" as const,
      title: "Radian command",
      description: "The radian executable to run.",
    },
    wallTimeSecs: WALL_TIME_SETTING,
    stallSecs: STALL_SETTING,
    concurrency: CONCURRENCY_SETTING,
  },
  additionalProperties: false as const,
};

/** A value radian's `_meta.radian` carries, read without trusting its shape. */
function metaOf(end: AcpEnd | undefined): Readonly<Record<string, unknown>> | undefined {
  if (end?.kind !== "stopped" || end.meta === null) return undefined;
  const radian = end.meta["radian"];
  return isRecord(radian) ? radian : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The token counts and cost radian reports for the answering turn. */
function usageOf(meta: Readonly<Record<string, unknown>> | undefined): {
  readonly counts: RawCounts;
  readonly cost: RawCost | null;
} {
  const metrics = meta !== undefined && isRecord(meta["metrics"]) ? meta["metrics"] : {};
  const counts: RawCounts = {
    input: numberOrUndefined(metrics["input_uncached"]),
    output: numberOrUndefined(metrics["output"]),
    cache_read: numberOrUndefined(metrics["cache_read"]),
    cache_write: numberOrUndefined(metrics["cache_write"]),
  };
  const raw = meta !== undefined && isRecord(meta["cost"]) ? meta["cost"] : undefined;
  const micros = raw === undefined ? undefined : numberOrUndefined(raw["micros"]);
  const cost: RawCost | null =
    micros === undefined
      ? null
      : {
          micros,
          incomplete: raw?.["incomplete"] === true,
          estimated: raw?.["estimated"] === true,
        };
  return { counts, cost };
}

/** The text radian reports for the answering turn; null when it names none. */
function finalTextOf(meta: Readonly<Record<string, unknown>> | undefined): string | null {
  const value = meta?.["text"];
  return typeof value === "string" ? value : null;
}

/** The masked model error a refused turn carries, classified from its text. */
function modelErrorOfMeta(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  const value = meta?.["error"];
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  return modelErrorOf(value);
}

/** The closing worker result from one ACP prompt, or undefined when it never ended. */
interface EndedRun {
  readonly worker: AgentWorkerResult | undefined;
  readonly context: { readonly used: number; readonly window?: number } | undefined;
  readonly stopReason: string | undefined;
}

function workerCost(cost: RawCost | null): AgentWorkerResult["cost"] {
  return cost === null
    ? null
    : {
        micros: cost.micros,
        ...(cost.incomplete === true ? { incomplete: true as const } : {}),
        ...(cost.estimated === true ? { quality: "estimated" as const } : {}),
      };
}

function endedRun(
  end: AcpEnd | undefined,
  context: { readonly used: number; readonly window?: number } | undefined,
  model: string | null,
): EndedRun {
  if (end === undefined) return { worker: undefined, context, stopReason: undefined };
  if (end.kind === "error") return { worker: undefined, context, stopReason: undefined };
  const meta = metaOf(end);
  const { counts, cost } = usageOf(meta);
  const finalMessage = finalTextOf(meta);
  const base = {
    type: "result" as const,
    sessionId: end.sessionId.length > 0 ? end.sessionId : null,
    usage: counts,
    cost: workerCost(cost),
    finalMessage,
    model,
    ...(context === undefined ? {} : { context }),
  };
  if (end.stopReason === "end_turn") {
    return { worker: { ...base, result: "done" }, context, stopReason: end.stopReason };
  }
  if (end.stopReason === "cancelled") {
    return { worker: { ...base, result: "cancelled" }, context, stopReason: end.stopReason };
  }
  const error = modelErrorOfMeta(meta);
  const message =
    typeof meta?.["error"] === "string" && meta["error"].length > 0
      ? meta["error"]
      : `radian stopped with ${end.stopReason}`;
  return {
    worker: {
      ...base,
      result: "failed",
      finalMessage: null,
      reason: error === undefined ? "stop_reason" : "model_error",
      message,
      ...(error === undefined ? {} : { modelError: error as NonNullable<AgentWorkerResult["modelError"]> }),
    },
    context,
    stopReason: end.stopReason,
  };
}

/** Whether a failed radian says it does not take `acp` or `--tools core`. */
function tooOld(stderr: readonly string[]): boolean {
  const text = stderr.join("\n");
  return (
    /unexpected argument ['"]?--tools/i.test(text) ||
    /unrecognized subcommand ['"]?acp/i.test(text) ||
    /unknown (?:flag|option|argument) ['"]?--tools/i.test(text) ||
    /--tools.*(?:not (?:supported|recognized|recognised)|unknown)/i.test(text)
  );
}

/** The reason a stage error names for the step. */
function stageFailure(end: Extract<AcpEnd, { kind: "error" }>, resumeSession: string | undefined) {
  const message = end.error.message;
  if (resumeSession !== undefined && end.stage === "session") {
    return { reason: "session_missing", message: `radian did not continue the session ${resumeSession}: ${message}` };
  }
  if (end.stage === "session") return { reason: "protocol", message: `radian failed to open a session: ${message}` };
  if (end.stage === "initialize") return { reason: "protocol", message: `radian failed to initialize ACP: ${message}` };
  if (end.stage === "config") {
    return {
      reason: "invalid_args",
      message: `radian refused the setting ${end.configId ?? "it was given"}: ${message}`,
    };
  }
  return { reason: "protocol", message: `radian failed while answering: ${message}` };
}

/**
 * The name of the tool a permission request is about. radian titles an
 * argument as `<name>: <argument>` and a tool without a main argument by its
 * bare name (`server__tool` for most MCP tools). A title with no name prefix is
 * the name; a request that names no tool is undefined, never a made-up name.
 */
function toolNameOf(request: AcpPermissionRequest): string | undefined {
  const title = request.toolCall["title"];
  if (typeof title === "string") {
    const trimmed = title.trim();
    if (trimmed.length > 0) {
      const colon = trimmed.indexOf(": ");
      if (colon > 0) {
        const prefix = trimmed.slice(0, colon).trim();
        if (prefix.length > 0) return prefix;
      }
      return trimmed;
    }
  }
  switch (request.toolCall["kind"]) {
    case "execute":
      return "shell";
    case "edit":
      return "write";
    case "read":
    case "search":
      return "read";
    default:
      return undefined;
  }
}

/** The question one `ask_user` permission request carries. */
function questionOf(request: AcpPermissionRequest): Record<string, unknown> | undefined {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return undefined;
  if (typeof raw["prompt"] === "string" && typeof raw["id"] === "string") return raw;
  const questions = raw["questions"];
  if (Array.isArray(questions) && isRecord(questions[0])) return questions[0];
  return undefined;
}

/** Whether a request is an agent's own question rather than a permission for a call. */
function isQuestion(request: AcpPermissionRequest): boolean {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return false;
  return (typeof raw["prompt"] === "string" && Array.isArray(raw["options"])) || Array.isArray(raw["questions"]);
}

/** The kernel's form from one radian question. */
function formOf(question: Record<string, unknown>): AskQuestion[] {
  const choices = Array.isArray(question["options"])
    ? question["options"].flatMap((option) => {
        if (!isRecord(option) || typeof option["label"] !== "string") return [];
        return [{ label: option["label"] }];
      })
    : [];
  const kind = question["kind"];
  // ACP's request_permission carries one option and no text. A question that
  // takes text, or its own `Other` answer, is therefore put to the person as a
  // wait: the answer reaches the resumed session as text (ADR 0026 D6).
  const freeText = kind === "text" || question["allow_other"] === true || choices.length === 0;
  return askQuestions([
    {
      id: typeof question["id"] === "string" ? question["id"] : "question",
      text: typeof question["prompt"] === "string" ? question["prompt"] : "Question",
      header: typeof question["header"] === "string" ? question["header"] : undefined,
      choices,
      ...(kind === "multi" ? { multiple: true } : {}),
      ...(freeText ? { freeText: true } : {}),
    },
  ]);
}

/** The option a person's answer selects, or the question's refusal option. */
function chosenOption(
  request: AcpPermissionRequest,
  question: Record<string, unknown>,
  label: string | undefined,
): AcpPermissionOption | undefined {
  if (label !== undefined && label.length > 0) {
    const found = request.options.find((option) => option.name === label);
    if (found !== undefined) return found;
  }
  return (
    request.options.find((option) => option.kind === "reject_once") ??
    request.options.find((option) => option.optionId.endsWith(":__decline"))
  );
}

/** A line the step writes from an ACP `session/update`, in the shared shapes. */
function contentText(value: unknown): string {
  if (!isRecord(value)) return "";
  const text = value["text"];
  return typeof text === "string" ? text : "";
}

function toolEvent(line: string): "tool-start" | "tool-end" | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const method = value["method"];
  if (method !== "session/update") return undefined;
  const params = value["params"];
  if (!isRecord(params) || !isRecord(params["update"])) return undefined;
  const kind = params["update"]["sessionUpdate"];
  if (kind === "tool_call") return "tool-start";
  if (kind === "tool_call_update") return "tool-end";
  return undefined;
}

/** The model a step's args name, as the usage source shows it. */
function rawModelOf(args: unknown): string | null {
  return radianModel(args) ?? null;
}

/** The `SKILL.md` a bot follows to set this agent up (ADR 0010 D7). */
const SETUP_GUIDE = fileURLToPath(new URL("../skills/setup/SKILL.md", import.meta.url));

/**
 * Creates the radian harness plugin. The prompt flow uses the settings for
 * its limits; a direct `agent` step may override them.
 */
export function createRadianHarnessPlugin(settings: RadianHarnessSettings = {}) {
  const defaults: ResolvedSettings = {
    command: settings.command ?? "radian",
    wallTimeSecs: settings.wallTimeSecs ?? DEFAULT_WALL_TIME_SECS,
    stallSecs: settings.stallSecs ?? DEFAULT_STALL_SECS,
    clock: settings.clock ?? systemClock,
    now: settings.now ?? Date.now,
  };
  const authPath = settings.authPath ?? defaultRadianAuthPath();

  const promptFlow = promptFlowOf("radian:prompt", "radian/agent");

  return definePlugin({
    name: "radian",
    kind: "harness",
    version: pkg.version,
    models: RADIAN_MODELS,
    efforts: RADIAN_EFFORTS,
    capabilities: { takesMessagesMidRun: true, accessLevels: ["plan", "ask", "edits", "full"] },
    signedIn: (_settings: Readonly<Record<string, unknown>>) => radianSignedIn(authPath),
    // A command the owner set is the check's to judge.
    agentMissing: (settings) =>
      settings.command !== undefined || Bun.which(defaults.command, { PATH: process.env.PATH ?? "" }) !== null
        ? undefined
        : `${defaults.command} is not on PATH; install it, then run \`${defaults.command} login\``,
    // Setup Radian (ADR 0022 D14): the guide a bot follows for what the check reports missing.
    guide: SETUP_GUIDE,
    settings: PLUGIN_SETTINGS,
    steps: [
      {
        name: "agent",
        // A question's answer comes back as `resumeSession` and `askAnswer`.
        resumable: true,
        // `waiting`: a question about a call, or the agent's own question, was
        // not answered within the grace.
        results: ["done", "failed", "interrupted", "waiting"],
        timeoutSecs: STEP_TIMEOUT_SECS,
        // The profile is judged for each permission request radian sends.
        enforces: ["level", "denyPaths", "denyCommands", "askCommands", "askPaths", "readPaths", "alwaysAllow"],
        // The model is what the step passes to radian: `<provider>/<model>`.
        limit: modelLimit("radian", (params) =>
          isRecord(params) ? radianModel(params.args) : undefined,
        ),
        async run(ctx: StepContext, params: unknown): Promise<PluginStepResult> {
          const at = "radian/agent";
          const timings = new StepTimings(defaults.now);
          const input = paramsObject(params, at);
          const flow = isRecord(ctx.params) ? ctx.params : {};

          const prompt = text(input.prompt ?? flow.prompt, `${at}: params.prompt`);
          const skills = stringListParam(
            input.skills === undefined ? flow.skills : input.skills,
            `${at}: params.skills`,
          );
          const note = eventNote(ctx.trigger);
          const answerNote = askNote(input.askAnswer ?? flow.askAnswer);
          const promptWithNote = [promptWithSkills(prompt, skills), note, answerNote]
            .filter((part): part is string => part !== undefined)
            .join("\n\n");
          const cwd = text(input.cwd ?? flow.cwd, `${at}: params.cwd`);
          const args = stringListParam(
            input.args === undefined ? flow.args : input.args,
            `${at}: params.args`,
          );
          const resumeSession = optionalText(
            input.resumeSession ?? flow.resumeSession,
            `${at}: params.resumeSession`,
          );
          const wallTimeSecs = secs(
            input.wallTimeSecs ?? ctx.settings.wallTimeSecs ?? defaults.wallTimeSecs,
            `${at}: params.wallTimeSecs`,
          );
          const stallSecs = secs(
            input.stallSecs ?? ctx.settings.stallSecs ?? defaults.stallSecs,
            `${at}: params.stallSecs`,
          );
          if (wallTimeSecs > MAX_WALL_TIME_SECS) {
            throw new Error(`${at}: params.wallTimeSecs: must be at most ${MAX_WALL_TIME_SECS}`);
          }
          const commandName =
            ctx.settings.command === undefined
              ? defaults.command
              : text(ctx.settings.command, `${at}: settings.command`);
          const model = rawModelOf(args);

          // A generated step that names no profile still starts from the default.
          const startAccess = withDefaultAccess(ctx.access as AccessProfile | undefined);
          const allowAlways = personStarted(ctx.trigger);
          const access = allowAlways ? startAccess : { ...startAccess, background: true };
          const rawAskAnswer = input.askAnswer ?? flow.askAnswer;
          if (allowAlways && isRecord(rawAskAnswer) && rawAskAnswer["choice"] === ALLOW_ALWAYS) {
            const entry = alwaysAllowFromGrant(access, cwd);
            if (entry !== undefined) {
              try {
                await appendAlwaysAllow(ctx.home, entry);
              } catch (error) {
                await ctx.logger.write(
                  `allow_always could not be written to the user access file: ${String(error)}; this call runs once`,
                );
              }
            }
          }
          if (ctx.flow !== undefined) {
            try {
              await recordTargetGrantFromAnswer(ctx.home, ctx.flow, access, rawAskAnswer, defaults.now);
            } catch (error) {
              await ctx.logger.write(`the target grant could not be written: ${String(error)}; this call runs once`);
            }
          }
          let runAccess: AccessProfile | undefined = accessWithAlwaysAllow(access, [], false);
          if (allowAlways) {
            const user = await readAlwaysAllow(ctx.home);
            if (user.problem !== undefined) await ctx.logger.write(user.problem);
            runAccess = accessWithAlwaysAllow(access, user.entries, true);
          }
          const readAccess = readProfile(runAccess ?? {});
          const profile: AccessProfile = readAccess.ok ? readAccess.profile : {};
          const secrets = await secretValuesOf(ctx.secrets);

          const cwdProblem = await directoryError(cwd);
          if (cwdProblem !== undefined) {
            return await refuseResult({
              log: (message) => ctx.logger.write(message),
              timings,
              who: { harness: "radian", model },
              reason: "cwd",
              message: cwdProblem,
            });
          }

          // Operad's tools: radian starts the server named in this file.
          const operadTools = operadToolsOf(input.operadTools ?? flow.operadTools);
          // A bot's servers: each is started behind its guard, which holds the secrets.
          const mounted = mountedServersOf(input.mcpServers ?? flow.mcpServers);
          let mcpConfig: string | undefined;
          if (operadTools !== undefined || mounted !== undefined) {
            const servers: Record<string, unknown> = {};
            if (operadTools !== undefined) {
              const server = serverCommand(operadTools);
              servers[OPERAD_SERVER] = {
                command: server.command,
                args: server.args,
                env: { OPERAD_HOME: operadTools.home },
              };
            }
            for (const [name, server] of Object.entries(mounted ?? {})) {
              servers[name] = { command: server.command, args: server.args };
            }
            mcpConfig = `${ctx.logger.path}.mcp.json`;
            await mkdir(dirname(mcpConfig), { recursive: true });
            await writeFile(mcpConfig, JSON.stringify({ mcpServers: servers }));
          }

          const argv = ["acp", "--workspace", cwd, "--tools", "core", "--approval", "always", "--profile", "full"];
          if (!args.some((arg) => arg === "--max-model-calls" || arg.startsWith("--max-model-calls="))) {
            argv.push("--max-model-calls", String(RADIAN_MAX_MODEL_CALLS));
          }
          if (mcpConfig !== undefined) argv.push("--mcp-config", mcpConfig);
          argv.push(...args);

          const jsonl = new JsonlLog(ctx.logger, defaults.clock, defaults.now);
          const writeLine = (line: string): Promise<void> | undefined => {
            const received = jsonl.stamp(line);
            timings.record(received.value, received.at);
            const writing = jsonl.pushStamped(received);
            deliverLine(ctx.receiver, received.text, secrets);
            return writing;
          };
          const write = (value: Record<string, unknown>): void => {
            void writeLine(JSON.stringify(value));
          };

          const stopper = new AbortController();
          const endRun = (): void => stopper.abort();
          const open = new Map<string, { readonly at: number; readonly name: string; denied: boolean }>();
          let context: { used: number; window?: number } | undefined;

          const log = {
            update(update: Readonly<Record<string, unknown>>): void {
              const kind = update["sessionUpdate"];
              if (kind === "agent_message_chunk") {
                const text = contentText(update["content"]);
                if (text.length > 0) write({ type: "text_delta", text: maskSecrets(text, secrets) });
                return;
              }
              if (kind === "agent_thought_chunk") {
                const text = contentText(update["content"]);
                if (text.length > 0) write({ type: "thinking_delta", text: maskSecrets(text, secrets) });
                return;
              }
              if (kind === "tool_call") {
                const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
                const name =
                  toolNameOf({ sessionId: "", toolCall: update, options: [] }) ?? "tool";
                const raw = update["rawInput"];
                const mapped = mapRadianCall(name, isRecord(raw) ? raw : {});
                const summary = summarizeCall(profile, mapped.mapped, mapped.input, cwd, {
                  secrets,
                  keepLines: true,
                });
                open.set(id, { at: defaults.now(), name, denied: false });
                write({
                  type: "tool_execution_start",
                  toolCallId: id,
                  toolName: name,
                  at: defaults.now(),
                  ...(summary === undefined ? {} : { input: summary }),
                });
                return;
              }
              if (kind === "tool_call_update") {
                const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
                const begun = open.get(id);
                open.delete(id);
                const status = update["status"];
                const isError = status === "failed" || status === "declined";
                const rawOutput = isRecord(update["rawOutput"]) ? update["rawOutput"] : undefined;
                const output = rawOutput?.["text"];
                const error =
                  isError && begun?.denied !== true
                    ? firstErrorLine(typeof output === "string" ? output : undefined, { secrets })
                    : undefined;
                const name =
                  typeof update["title"] === "string" && update["title"].length > 0
                    ? update["title"]
                    : (begun?.name ?? "tool");
                write({
                  type: "tool_execution_end",
                  toolCallId: id,
                  toolName: name,
                  isError,
                  durationMs: begun === undefined ? 0 : Math.max(0, defaults.now() - begun.at),
                  ...(error === undefined ? {} : { error }),
                });
                return;
              }
              if (kind === "usage_update") {
                const used = numberOrUndefined(update["used"]);
                const size = numberOrUndefined(update["size"]);
                if (used !== undefined) {
                  context = { used, ...(size !== undefined && size > 0 ? { window: size } : {}) };
                }
              }
            },
            blocked(name: string, reason: string): void {
              write({ type: "blocked", toolName: name, reason });
            },
          };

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
            readonly outward?: import("@operad-io/engine").OutwardWrite | undefined;
            readonly shown: string;
            readonly session: string | null;
          }): Promise<CallAnswer> =>
            new Promise<CallAnswer>((resolve) => {
              askId += 1;
              const line = JSON.stringify({
                type: "ask_call",
                id: askId,
                kind: call.kind,
                value: call.value,
                ...(call.tool === undefined ? {} : { tool: call.tool }),
                ...(call.outward === undefined ? {} : { outward: call.outward }),
                shown: call.shown,
                session: call.session,
              });
              void asker.handle(line, (reply) => {
                try {
                  const ack: unknown = JSON.parse(reply);
                  if (isRecord(ack) && (ack["decision"] === "allow" || ack["decision"] === "deny" || ack["decision"] === "stop")) {
                    resolve({
                      decision: ack["decision"],
                      ...(typeof ack["reason"] === "string" ? { reason: ack["reason"] } : {}),
                    });
                    return;
                  }
                } catch {
                  // Fall through to a refusal.
                }
                resolve({ decision: "deny", reason: "the question could not be asked" });
              });
            });

          let client: AcpClient | undefined;
          const usedGrants = new Set<string>();
          const answerQuestion = async (request: AcpPermissionRequest): Promise<string | boolean> => {
            const raw = questionOf(request);
            const form = raw === undefined ? [] : formOf(raw);
            if (raw === undefined || form.length === 0) return false;
            const held = JSON.stringify(raw);
            if (secrets.some((secret) => secret.length > 0 && held.includes(secret))) {
              log.blocked("ask_user", "the question holds a secret value, so nobody is asked about it");
              const option = chosenOption(request, raw, undefined);
              return option?.optionId ?? false;
            }
            const got = await askedForm(asker, ++askId, {
              questions: form,
              session: client?.sessionId ?? null,
              // A text answer cannot go back on this request; the run ends at
              // once and the person's answer reaches the resumed prompt.
              ...(form.some((question) => question.freeText === true)
                ? { graceSecs: 0 }
                : {}),
            });
            if (got.decision !== "answered") {
              const option = chosenOption(request, raw, undefined);
              return option?.optionId ?? false;
            }
            const question = form[0];
            if (question === undefined) return false;
            const answer = answerFor(got.answers, question.id);
            const label = isSkipped(answer) ? undefined : answerText(answer);
            const option = chosenOption(request, raw, label);
            return option?.optionId ?? false;
          };

          const answerPermission = async (request: AcpPermissionRequest): Promise<string | boolean> => {
            if (isQuestion(request)) return await answerQuestion(request);
            const name = toolNameOf(request);
            const id = String(request.toolCall["toolCallId"] ?? "");
            if (name === undefined) {
              const begun = open.get(id);
              if (begun !== undefined) begun.denied = true;
              log.blocked("tool", "radian sent a permission request without a tool name, so the access profile cannot judge it");
              return false;
            }
            const raw = request.toolCall["rawInput"];
            const live = liveAccess(profile);
            const { call, verdict } = radianVerdict(live, name, raw, cwd);
            if (verdict.allow) return true;
            if (verdict.ask !== true) {
              const begun = open.get(id);
              if (begun !== undefined) begun.denied = true;
              log.blocked(name, verdict.reason);
              return false;
            }
            const grant = findGrant(live, call);
            if (grant !== undefined && !usedGrants.has(grant.waitId)) {
              let used = false;
              try {
                used = await ctx.useGrant(grant.waitId);
              } catch {
                used = false;
              }
              if (used) {
                usedGrants.add(grant.waitId);
                return true;
              }
            }
            const shown =
              summarizeCall(live, call.tool, call.input, cwd, { secrets, forQuestion: true }) ?? verdict.value;
            if (secrets.some((secret) => secret.length > 0 && (verdict.value.includes(secret) || shown.includes(secret)))) {
              const begun = open.get(id);
              if (begun !== undefined) begun.denied = true;
              log.blocked(name, "the call holds a secret value, so nobody is asked about it");
              return false;
            }
            const got = await askCall({
              kind: verdict.kind,
              value: verdict.value,
              ...(verdict.tool === undefined ? {} : { tool: verdict.tool }),
              ...(verdict.outward === undefined ? {} : { outward: verdict.outward }),
              shown,
              session: client?.sessionId ?? null,
            });
            if (got.decision === "allow") return true;
            const begun = open.get(id);
            if (begun !== undefined) begun.denied = true;
            log.blocked(name, got.reason ?? (got.decision === "stop" ? "nobody answered in time" : "a person refused it"));
            return false;
          };

          const inbox = inboxOf(params);
          let stopInbox: (() => void) | undefined;
          let inboxClosed = false;
          client = new AcpClient({
            cwd,
            prompt: [{ type: "text", text: promptWithNote }],
            ...(resumeSession === undefined ? {} : { resumeSession }),
            clientName: "operad",
            clientVersion: pkg.version,
            onReady: (sessionId) => {
              write({ type: "session", sessionId, model });
              // A radian that advertises `_radian/steer` takes a message during
              // its turn. One that does not gets no listener, so the message
              // waits for the next run.
              const ready = client;
              if (inbox === undefined || ready?.steerSupported !== true) return;
              inbox.begin?.(wallTimeSecs * 1000);
              stopInbox = inbox.listen((message) => {
                if (inboxClosed || ready.finished) return false;
                return ready.steer(message);
              });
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
            graceTimer = defaults.clock.setTimeout(endRun, CANCEL_GRACE_MS);
          };
          if (ctx.signal.aborted) endRun();
          else ctx.signal.addEventListener("abort", onAbort, { once: true });

          const outcome = await runAgent({
            command: commandName,
            args: argv,
            cwd,
            stdin: client.first,
            interactive: true,
            wallMs: wallTimeSecs * 1000,
            stallMs: stallSecs * 1000,
            signal: stopper.signal,
            clock: defaults.clock,
            toolEvent,
            onSkipped: (chars) => {
              void writeLine(skippedLineRecord(chars));
            },
            onLine(line, reply) {
              client?.handleLine(line, reply);
            },
          });
          inboxClosed = true;
          stopInbox?.();
          ctx.signal.removeEventListener("abort", onAbort);
          if (graceTimer !== undefined) defaults.clock.clearTimeout(graceTimer);

          // The grace passed with a question open: the program was ended on
          // purpose. The kernel turns this into the result `waiting`, and the
          // answer comes back with the session and a one-time grant.
          const unanswered = asker.stopped();
          if (unanswered !== undefined && !ctx.signal.aborted) {
            await jsonl.end();
            throw unanswered.error;
          }

          const end = state.end;
          const meta = metaOf(end);
          if (end?.kind === "stopped") {
            const text = finalTextOf(meta);
            if (text !== null && text.length > 0) {
              write({ type: "message_end", role: "assistant", text: maskSecrets(text, secrets) });
            }
          }
          await jsonl.end();

          const timing = timings.finish();
          const who: UsageSource = { harness: "radian", model };

          if (end === undefined && tooOld(outcome.stderrTail)) {
            return withTimings(
              failure(who, "failed", outcome, undefined, ctx.logger.path, timing.totalMs, {
                reason: "not_set_up",
                message:
                  `radian does not take \`acp --tools core\`; this harness needs radian ${RADIAN_FLOOR} or newer ` +
                  "(the version that offers ACP and the core tool set); upgrade radian",
              }),
              timing,
            );
          }

          if (end?.kind === "error") {
            const failed = stageFailure(end, resumeSession);
            return withTimings(
              failure(who, "failed", outcome, undefined, ctx.logger.path, timing.totalMs, failed),
              timing,
            );
          }

          const ended = endedRun(end, context, model);
          let worker = ended.worker;

          // A resumed run continues the session it was given. Another id means
          // radian started afresh and the earlier conversation is lost.
          if (
            resumeSession !== undefined &&
            end?.kind === "stopped" &&
            end.stopReason !== "cancelled" &&
            end.sessionId !== resumeSession
          ) {
            return withTimings(
              failure(who, "failed", outcome, worker, ctx.logger.path, timing.totalMs, {
                reason: "session_missing",
                message: `radian did not continue the session ${resumeSession}; it answered with ${
                  end.sessionId.length > 0 ? end.sessionId : "no session"
                }`,
              }),
              timing,
            );
          }

          // The run ended on purpose once ACP answered: the signal that stopped
          // the process is not the agent's own verdict.
          const settled: AgentRunOutcome =
            end === undefined ? outcome : { ...outcome, exitCode: 0, signal: null, cancelled: false };
          const stepResult = resultFor(
            who,
            settled,
            worker,
            ctx.logger.path,
            timing.totalMs,
            { wallTimeSecs, stallSecs },
            commandName,
          );
          return withTimings(stepResult, timing);
        },
      },
    ],
    flows: [promptFlow],
    async check(ctx) {
      const command =
        ctx.settings.command === undefined
          ? defaults.command
          : text(ctx.settings.command, "radian: settings.command");
      const found = await findCommand(command);
      if (found === undefined) {
        throw new Error(`${command} was not found on PATH`);
      }
      const ran = Bun.spawnSync([found, "--version"], {
        stdin: "ignore",
        env: { ...process.env },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      const printed = `${ran.stdout.toString()}\n${ran.stderr.toString()}`;
      const version = /(\d+\.\d+\.\d+)/.exec(printed)?.[1];
      if (ran.exitCode !== 0 || version === undefined) {
        throw new Error(`\`${command} --version\` did not print a version this check can read`);
      }
      if (!versionAtLeast(version, RADIAN_FLOOR)) {
        return agentNotSetUp(
          `radian ${version} is older than the floor ${RADIAN_FLOOR}; upgrade radian ` +
            "(the version that offers `radian acp` with `--tools core`)",
        );
      }
      return `${command} ${version} is available (floor ${RADIAN_FLOOR})`;
    },
  });
}

export default createRadianHarnessPlugin();
