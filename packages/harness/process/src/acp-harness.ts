/**
 * The parts of an ACP harness that are the same for every ACP agent: the
 * `session/update` stream as the shared log lines, the closing worker result
 * of a prompt, the MCP servers a session starts, the stage a failure came from,
 * and the bridge from one `session/request_permission` to the run's access
 * profile. A harness keeps only what is its own protocol: how a tool call maps
 * to the access matcher, and the questions its agent asks.
 */

import {
  findGrant,
  firstErrorLine,
  liveAccess,
  summarizeCall,
  type AccessProfile,
  type ToolCall,
  type Verdict,
} from "@operad-io/access-match";
import { isRecord, type OutwardWrite } from "@operad-io/engine";
import type { AcpEnd, AcpPermissionOption, AcpPermissionRequest } from "./acp.ts";
import type { CallAsker, CallAnswer } from "./ask-call.ts";
import { modelErrorOf, type AgentWorkerResult } from "./step.ts";
import { maskSecrets } from "./lines.ts";
import type { RawCost, RawCounts } from "./usage.ts";

/** Whether a tool update's status says the call has ended. */
function toolEnded(status: unknown): boolean {
  return status === "completed" || status === "failed" || status === "declined" || status === "cancelled";
}

/** Classifies one ACP stdout line for the stall timer: a tool call and its end. */
export function acpToolEvent(line: string): "tool-start" | "tool-end" | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (value["method"] !== "session/update") return undefined;
  const params = value["params"];
  if (!isRecord(params) || !isRecord(params["update"])) return undefined;
  const update = params["update"];
  const kind = update["sessionUpdate"];
  if (kind === "tool_call") return "tool-start";
  if (kind === "tool_call_update") return toolEnded(update["status"]) ? "tool-end" : undefined;
  return undefined;
}

/** The text of one ACP content block, or empty when it holds none. */
export function acpContentText(value: unknown): string {
  if (!isRecord(value)) return "";
  const text = value["text"];
  return typeof text === "string" ? text : "";
}

/**
 * The name of the tool an ACP call is about. An agent that names it sends
 * `name`; one that does not (radian) titles an argument as `<name>: <argument>`
 * or a tool without a main argument by its bare name. A request that names no
 * tool is undefined, never a made-up name.
 */
export function acpToolNameOf(toolCall: Readonly<Record<string, unknown>>): string | undefined {
  const named = toolCall["name"];
  if (typeof named === "string" && named.trim().length > 0) return named.trim();
  const title = toolCall["title"];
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
  switch (toolCall["kind"]) {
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
export function acpQuestionOf(request: AcpPermissionRequest): Record<string, unknown> | undefined {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return undefined;
  if (typeof raw["prompt"] === "string" && typeof raw["id"] === "string") return raw;
  const questions = raw["questions"];
  if (Array.isArray(questions) && isRecord(questions[0])) return questions[0];
  return undefined;
}

/** Whether a request is an agent's own question rather than a permission for a call. */
export function acpIsQuestion(request: AcpPermissionRequest): boolean {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return false;
  return (typeof raw["prompt"] === "string" && Array.isArray(raw["options"])) || Array.isArray(raw["questions"]);
}

/** The option a person's answer selects, or the question's refusal option. */
export function acpChosenOption(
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

/** What one ACP `session/update` stream needs to become the shared log lines. */
export interface AcpUpdateLogOptions {
  /** Writes one JSONL value to the step log. */
  readonly write: (value: Record<string, unknown>) => void;
  /** Milliseconds now, from the injected clock. */
  readonly now: () => number;
  readonly profile: AccessProfile;
  readonly cwd: string;
  readonly secrets: readonly string[];
  /** Maps one tool call to the name and input the access matcher and summary know. */
  readonly mapCall: (
    name: string,
    input: Record<string, unknown>,
  ) => { readonly mapped: string; readonly input: Record<string, unknown> };
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** One ACP `session/update` stream as the shared log lines, with its context. */
export class AcpUpdateLog {
  private readonly open = new Map<string, { readonly at: number; readonly name: string; denied: boolean }>();
  private latestContext: { used: number; window?: number } | undefined;

  constructor(private readonly options: AcpUpdateLogOptions) {}

  /** The context from the last `usage_update` the agent wrote. */
  get context(): { readonly used: number; readonly window?: number } | undefined {
    return this.latestContext;
  }

  update(update: Readonly<Record<string, unknown>>): void {
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk") {
      const text = acpContentText(update["content"]);
      if (text.length > 0) this.options.write({ type: "text_delta", text: maskSecrets(text, this.options.secrets) });
      return;
    }
    if (kind === "agent_thought_chunk") {
      const text = acpContentText(update["content"]);
      if (text.length > 0) {
        this.options.write({ type: "thinking_delta", text: maskSecrets(text, this.options.secrets) });
      }
      return;
    }
    if (kind === "tool_call") {
      const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
      const name = acpToolNameOf(update) ?? "tool";
      const raw = update["rawInput"];
      const mapped = this.options.mapCall(name, isRecord(raw) ? raw : {});
      const summary = summarizeCall(this.options.profile, mapped.mapped, mapped.input, this.options.cwd, {
        secrets: this.options.secrets,
        keepLines: true,
      });
      this.open.set(id, { at: this.options.now(), name, denied: false });
      this.options.write({
        type: "tool_execution_start",
        toolCallId: id,
        toolName: name,
        at: this.options.now(),
        ...(summary === undefined ? {} : { input: summary }),
      });
      return;
    }
    if (kind === "tool_call_update") {
      const status = update["status"];
      // A pending or in-progress update is not the end: the call is still
      // waiting for a permission or running, and its stall is not a stall.
      if (!toolEnded(status)) return;
      const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
      const begun = this.open.get(id);
      this.open.delete(id);
      const isError = status === "failed" || status === "declined";
      const rawOutput = update["rawOutput"];
      const output =
        typeof rawOutput === "string"
          ? rawOutput
          : isRecord(rawOutput)
            ? typeof rawOutput["text"] === "string"
              ? rawOutput["text"]
              : typeof rawOutput["output"] === "string"
                ? rawOutput["output"]
                : undefined
            : undefined;
      const error =
        isError && begun?.denied !== true
          ? firstErrorLine(output, { secrets: this.options.secrets })
          : undefined;
      const named = update["name"];
      const title = update["title"];
      const name =
        typeof named === "string" && named.length > 0
          ? named
          : typeof title === "string" && title.length > 0
            ? title
            : (begun?.name ?? "tool");
      this.options.write({
        type: "tool_execution_end",
        toolCallId: id,
        toolName: name,
        isError,
        durationMs: begun === undefined ? 0 : Math.max(0, this.options.now() - begun.at),
        ...(error === undefined ? {} : { error }),
      });
      return;
    }
    if (kind === "usage_update") {
      const used = numberOrUndefined(update["used"]);
      const size = numberOrUndefined(update["size"]);
      if (used !== undefined) {
        this.latestContext = { used, ...(size !== undefined && size > 0 ? { window: size } : {}) };
      }
    }
  }

  /** Marks the call a permission request named as refused, so its error is not logged. */
  denied(toolCallId: string): void {
    const begun = this.open.get(toolCallId);
    if (begun !== undefined) begun.denied = true;
  }

  /** Writes the line that says the profile refused a call. */
  blocked(name: string, reason: string): void {
    this.options.write({ type: "blocked", toolName: name, reason });
  }
}

/** What the closing worker result of one ACP prompt needs from the harness. */
export interface AcpEndedOptions {
  /** The harness name, for a failure message. */
  readonly harness: string;
  readonly model: string | null;
  readonly context?: { readonly used: number; readonly window?: number } | undefined;
  readonly counts: RawCounts;
  readonly cost: RawCost | null;
  readonly finalMessage: string | null;
  /** The agent's own error text for a stopped turn, if it named one. */
  readonly errorText?: string | undefined;
}

/** The closing worker result from one ACP prompt, or undefined when it never ended. */
export interface AcpEndedRun {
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

/** Reads a prompt's end as the worker result every harness records. */
export function acpEndedRun(end: AcpEnd | undefined, options: AcpEndedOptions): AcpEndedRun {
  const context = options.context;
  if (end === undefined) return { worker: undefined, context, stopReason: undefined };
  if (end.kind === "error") return { worker: undefined, context, stopReason: undefined };
  const base = {
    type: "result" as const,
    sessionId: end.sessionId.length > 0 ? end.sessionId : null,
    usage: options.counts,
    cost: workerCost(options.cost),
    finalMessage: options.finalMessage,
    model: options.model,
    ...(context === undefined ? {} : { context }),
  };
  if (end.stopReason === "end_turn") {
    return { worker: { ...base, result: "done" }, context, stopReason: end.stopReason };
  }
  if (end.stopReason === "cancelled") {
    return { worker: { ...base, result: "cancelled" }, context, stopReason: end.stopReason };
  }
  const text = options.errorText;
  const error = text !== undefined && text.trim().length > 0 ? modelErrorOf(text) : undefined;
  return {
    worker: {
      ...base,
      result: "failed",
      finalMessage: null,
      reason: error === undefined ? "stop_reason" : "model_error",
      message:
        text !== undefined && text.length > 0
          ? text
          : `${options.harness} stopped with ${end.stopReason}`,
      ...(error === undefined ? {} : { modelError: error as NonNullable<AgentWorkerResult["modelError"]> }),
    },
    context,
    stopReason: end.stopReason,
  };
}

/** The reason a stage error names for the step. */
export function acpStageFailure(
  end: Extract<AcpEnd, { kind: "error" }>,
  resumeSession: string | undefined,
  harness: string,
): { readonly reason: string; readonly message: string } {
  const message = end.error.message;
  if (resumeSession !== undefined && end.stage === "session") {
    return { reason: "session_missing", message: `${harness} did not continue the session ${resumeSession}: ${message}` };
  }
  if (end.stage === "session") return { reason: "protocol", message: `${harness} failed to open a session: ${message}` };
  if (end.stage === "initialize") return { reason: "protocol", message: `${harness} failed to initialize ACP: ${message}` };
  if (end.stage === "config") {
    return {
      reason: "invalid_args",
      message: `${harness} refused the setting ${end.configId ?? "it was given"}: ${message}`,
    };
  }
  return { reason: "protocol", message: `${harness} failed while answering: ${message}` };
}

/** One stdio MCP server an ACP session starts. */
export interface AcpMcpServer {
  readonly [key: string]: unknown;
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** The MCP servers a session is given: operad's own first, then a bot's, by name. */
export function acpMcpServers(
  operad: { readonly command: string; readonly args: readonly string[] } | undefined,
  mounted: Readonly<Record<string, { readonly command: string; readonly args: readonly string[] }>> | undefined,
  operadHome: string | undefined,
): readonly AcpMcpServer[] {
  const servers: AcpMcpServer[] = [];
  if (operad !== undefined) {
    servers.push({
      name: "operad",
      command: operad.command,
      args: operad.args,
      ...(operadHome === undefined ? {} : { env: { OPERAD_HOME: operadHome } }),
    });
  }
  for (const [name, server] of Object.entries(mounted ?? {})) {
    servers.push({ name, command: server.command, args: server.args });
  }
  return servers;
}

/** Asks the host whether one call may run, through the shared `ask_call` line. */
export function askAcpCall(
  asker: CallAsker,
  id: number,
  call: {
    readonly kind: "command" | "path";
    readonly value: string;
    readonly tool?: string;
    readonly outward?: OutwardWrite | undefined;
    readonly shown: string;
    readonly session: string | null;
  },
): Promise<CallAnswer> {
  return new Promise<CallAnswer>((resolve) => {
    void asker.handle(
      JSON.stringify({
        type: "ask_call",
        id,
        kind: call.kind,
        value: call.value,
        ...(call.tool === undefined ? {} : { tool: call.tool }),
        ...(call.outward === undefined ? {} : { outward: call.outward }),
        shown: call.shown,
        session: call.session,
      }),
      (reply) => {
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
      },
    );
  });
}

/** What one ACP permission request needs to be answered from the run's profile. */
export interface AcpCallPermissionOptions {
  readonly request: AcpPermissionRequest;
  readonly profile: AccessProfile;
  readonly cwd: string;
  readonly secrets: readonly string[];
  /** The session to continue after a late answer. */
  readonly session: string | null;
  /** The log whose open call is marked denied. */
  readonly log: { readonly denied: (toolCallId: string) => void; readonly blocked: (name: string, reason: string) => void };
  /** The access verdict for one tool call, with the mapped call it judged. */
  readonly verdictOf: (
    profile: AccessProfile,
    name: string,
    raw: unknown,
    cwd: string,
  ) => { readonly call: ToolCall; readonly verdict: Verdict };
  /** The tool name the request named. */
  readonly name: string;
  /** One-time grants already used by this run. */
  readonly usedGrants: Set<string>;
  readonly useGrant: (waitId: string) => Promise<boolean>;
  readonly askCall: (call: {
    readonly kind: "command" | "path";
    readonly value: string;
    readonly tool?: string;
    readonly outward?: OutwardWrite | undefined;
    readonly shown: string;
    readonly session: string | null;
  }) => Promise<CallAnswer>;
}

/**
 * Answers one `session/request_permission` about a call from the run's access
 * profile: a deny is refused, an allow runs once, and an ask goes to a person.
 * Every refusal marks the open call so its error is not logged.
 */
export async function answerAcpCall(options: AcpCallPermissionOptions): Promise<boolean> {
  const { request, profile, cwd, secrets, log, name } = options;
  const id = String(request.toolCall["toolCallId"] ?? "");
  const deny = (reason: string): boolean => {
    log.denied(id);
    log.blocked(name, reason);
    return false;
  };
  const raw = request.toolCall["rawInput"];
  const live = liveAccess(profile);
  const { call, verdict } = options.verdictOf(live, name, raw, cwd);
  if (verdict.allow) return true;
  if (verdict.ask !== true) return deny(verdict.reason);
  const grant = findGrant(live, call);
  if (grant !== undefined && !options.usedGrants.has(grant.waitId)) {
    let used = false;
    try {
      used = await options.useGrant(grant.waitId);
    } catch {
      used = false;
    }
    if (used) {
      options.usedGrants.add(grant.waitId);
      return true;
    }
  }
  const shown =
    summarizeCall(live, call.tool, call.input, cwd, { secrets, forQuestion: true }) ?? verdict.value;
  if (secrets.some((secret) => secret.length > 0 && (verdict.value.includes(secret) || shown.includes(secret)))) {
    return deny("the call holds a secret value, so nobody is asked about it");
  }
  const got = await options.askCall({
    kind: verdict.kind,
    value: verdict.value,
    ...(verdict.tool === undefined ? {} : { tool: verdict.tool }),
    ...(verdict.outward === undefined ? {} : { outward: verdict.outward }),
    shown,
    session: options.session,
  });
  if (got.decision === "allow") return true;
  return deny(got.reason ?? (got.decision === "stop" ? "nobody answered in time" : "a person refused it"));
}
