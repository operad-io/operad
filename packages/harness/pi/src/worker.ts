/**
 * The pi child program (ADR 0023 D2, D3, D5, D6).
 *
 * Reads one JSON object from stdin, runs one prompt in pi and writes one JSON
 * object per line to stdout, the last a Result. `README.md` holds the tables.
 */

import { messageOf } from "@operad-io/engine";
import { existsSync, mkdirSync } from "node:fs";
import {
  findGrant,
  firstErrorLine,
  REFUSED_IN_LOG,
  liveAccess,
  match,
  messageSummary,
  readProfile,
  summarizeCall,
  type AccessProfile,
  type Verdict,
} from "@operad-io/access-match";
import type {
  AgentSessionEvent,
  DefaultResourceLoader as PiResourceLoader,
  ExtensionFactory,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { openMcpTools, type McpTools } from "@operad-io/mcp";
import {
  ASK_TOOL_DESCRIPTION,
  ASK_TOOL_NAME,
  ASK_TOOL_SCHEMA,
  askToolForm,
  askToolResult,
  holdsSecretValue,
  EXIT_CANCELLED,
  EXIT_FAILED,
  EXIT_INVALID_INPUT,
  Increments,
  maskSecrets,
  readGivenSkills,
  readImage,
  decodeWorkerInput,
  runWorkerMain,
  serveKeptWorker,
  serveOne,
  toolOutputLines,
  type CallAnswer,
  type WorkerAdapter,
  type WorkerIo as SharedWorkerIo,
  type WorkerPorts,
} from "@operad-io/harness-process";
import { authFileProviders } from "./auth-file.ts";
import { findPi, loadPi, loadPiDefaultModels, signInCommandFor, type PiLibrary } from "./pi-install.ts";
import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_KEEP_TURNS,
  DEFAULT_MIN_PRUNE_CHARS,
  lastAssistantAt,
  pruneToolResults,
  type PruneSettings,
} from "./prune.ts";
import {
  DEFAULT_BASH_TIMEOUT_SECS,
  parseInput,
  type FailureReason,
  type WorkerCompact,
  type WorkerCompaction,
  type WorkerInput,
  type WorkerLine,
  type WorkerResult,
  type WorkerUsage,
} from "./protocol.ts";

/**
 * The timeout, in seconds, a bash call runs under. pi's bash tool has no default
 * timeout and takes the model's own `timeout`; a call without one, or with a
 * longer one, gets the limit. Anything else (a bad value) is left for pi to refuse.
 */
export function boundedTimeout(requested: unknown, limitSecs: number): number | undefined {
  if (requested === undefined || requested === null) return limitSecs;
  if (typeof requested === "number" && Number.isFinite(requested) && requested > limitSecs) return limitSecs;
  return undefined;
}

export { EXIT_CANCELLED, EXIT_FAILED, EXIT_INVALID_INPUT };

/** Where the program writes. Lines are written whole, in order. */
export type WorkerIo = SharedWorkerIo<WorkerLine>;

/** What a run gives pi's settings and resource loader; the tests inspect it. */
export interface SeenResources {
  readonly settings: {
    readonly compaction: boolean;
    readonly retry: boolean;
  };
  readonly loader: {
    readonly cwd: string;
    readonly agentDir: string;
    readonly noExtensions: boolean | undefined;
    readonly noSkills: boolean | undefined;
    readonly noPromptTemplates: boolean | undefined;
    readonly noThemes: boolean | undefined;
    readonly noContextFiles: boolean | undefined;
    readonly additionalSkillPaths: readonly string[] | undefined;
    readonly hasSkillsOverride: boolean;
    readonly extensions: readonly string[];
  };
}

export interface WorkerHooks {
  /** Replaces the loaded pi library; the tests use it for a fake runtime. */
  pi?: PiLibrary | undefined;
  /** Registers extra model providers; the tests use it for the fake model. */
  registerProviders?(runtime: ModelRuntime): void | Promise<void>;
  /** The clock for tool call times, in epoch milliseconds; the tests inject one. */
  now?: () => number;
  /** The clock for the prune decision, apart from `now` so a reading here does not move the tool call times. */
  pruneNow?: () => number;
  /** Sees the settings and loader options of one run; the tests use it. */
  observeResources?(seen: SeenResources): void;
}

/** The text of an assistant message, thinking and tool calls left out. */
function textOf(content: unknown, join = " "): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) =>
      typeof block === "object" && block !== null && Reflect.get(block, "type") === "text"
        ? String(Reflect.get(block, "text") ?? "")
        : "",
    )
    .join(join);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The price of one message in USD, or null when pi gave none. */
function priceOf(usage: unknown): number | null {
  if (typeof usage !== "object" || usage === null) return null;
  const cost: unknown = Reflect.get(usage, "cost");
  if (typeof cost !== "object" || cost === null) return null;
  return finite(Reflect.get(cost, "total"));
}

class Tally {
  readonly usage: WorkerUsage = {};
  #total = 0;
  #priced = 0;
  #unpriced = 0;
  lastStop: string | undefined;
  lastError: string | undefined;
  lastUsage: Required<WorkerUsage> | undefined;

  add(message: Extract<AgentSessionEvent, { type: "message_end" }>["message"]): WorkerLine | undefined {
    if (message.role !== "assistant") return undefined;
    const usage = message.usage;
    const counts = {
      input: finite(usage.input) ?? 0,
      output: finite(usage.output) ?? 0,
      cache_read: finite(usage.cacheRead) ?? 0,
      cache_write: finite(usage.cacheWrite) ?? 0,
    };
    for (const key of ["input", "output", "cache_read", "cache_write"] as const) {
      this.usage[key] = (this.usage[key] ?? 0) + counts[key];
    }
    this.lastUsage = counts;
    const price = priceOf(usage);
    if (price === null) this.#unpriced += 1;
    else {
      this.#priced += 1;
      this.#total += price;
    }
    this.lastStop = message.stopReason;
    // A later success clears the earlier failed attempt: only the last message decides the run.
    this.lastError = message.stopReason === "error" ? (message.errorMessage ?? "the model failed") : undefined;
    const said = messageSummary(textOf(message.content));
    return {
      type: "message_end",
      role: "assistant",
      ...(said === undefined ? {} : { text: said }),
      stopReason: message.stopReason,
      usage: counts,
      cost: price === null ? null : { total: price },
    };
  }

  /**
   * The price of the messages that had one; `incomplete` when some did not.
   * Null when no message had a price.
   */
  get cost(): { micros: number; incomplete?: true } | null {
    if (this.#priced === 0) return null;
    const micros = Math.round(this.#total * 1e6);
    return this.#unpriced > 0 ? { micros, incomplete: true } : { micros };
  }
}

/**
 * How pi words a model it has no key for: nobody signed in to its provider. The
 * group is the provider; pi says "the selected model" when it knows none.
 */
const NO_API_KEY = /^No API key found for (?:the selected model|(\S+?))\.(?:\s|$)/;

/** Waits for pi's pending credential writes, such as an OAuth refresh. */
export async function settleRuntimeCredentials(runtime: object): Promise<void> {
  const settle = Reflect.get(runtime, "settleCredentialWrites");
  if (typeof settle === "function") {
    await settle.call(runtime);
    return;
  }
  const credentials = Reflect.get(runtime, "credentials");
  if (typeof credentials !== "object" || credentials === null) return;
  const settled = Reflect.get(credentials, "settled");
  if (typeof settled !== "function") return;
  await settled.call(credentials);
}

/** The command that signs pi in, when `message` says nobody is. */
function signInOf(message: string, input: WorkerInput): string | undefined {
  const found = NO_API_KEY.exec(message);
  if (found === null) return undefined;
  const slash = input.model?.indexOf("/") ?? -1;
  const provider = found[1] ?? (slash > 0 ? input.model?.slice(0, slash) : undefined);
  return signInCommandFor(provider, input.piCommand, {
    cwd: input.cwd,
    ...(input.piHome === undefined ? {} : { home: input.piHome }),
  });
}

/**
 * The model of a run that was told none, when pi would find none by itself: the
 * catalogue's default model of the first signed-in provider that has models,
 * else that provider's first. The preferred provider goes first, then the one
 * pi's auth file got last. A usable model the `models` setting offers goes
 * before any it leaves out. Undefined leaves the choice to pi: nobody is signed
 * in, or the session or pi's own settings name a model pi can use. Asking pi
 * what is available is also what lets pi restore either of those, because the
 * runtime is made without a refresh.
 */
async function signedInModel(
  input: WorkerInput,
  runtime: ModelRuntime,
  known: {
    readonly saved: { readonly provider: string; readonly modelId: string } | null;
    readonly own: { readonly provider: string | undefined; readonly modelId: string | undefined };
    readonly defaults: () => Promise<Readonly<Record<string, unknown>>>;
    readonly log: (message: string) => void;
  },
): Promise<ReturnType<ModelRuntime["getModel"]>> {
  const signedIn = await authFileProviders(input.authPath);
  if (signedIn.length === 0) return undefined;
  let available: Awaited<ReturnType<ModelRuntime["getAvailable"]>>;
  try {
    available = await runtime.getAvailable();
  } catch (error) {
    known.log(`pi could not list the models it can use: ${messageOf(error)}`);
    return undefined;
  }
  const usable = (provider: string | undefined, id: string | undefined): boolean =>
    available.some((model) => model.provider === provider && model.id === id);
  if (known.saved !== null && usable(known.saved.provider, known.saved.modelId)) return undefined;
  if (usable(known.own.provider, known.own.modelId)) return undefined;
  const defaults = await known.defaults();
  const preferred = input.preferProvider === undefined ? [] : [input.preferProvider];
  const order = [...preferred, ...signedIn.toReversed()].filter((provider) => signedIn.includes(provider));
  const firstOf = (candidates: typeof available) => {
    for (const provider of order) {
      const models = candidates.filter((model) => model.provider === provider);
      const found = models.find((model) => model.id === defaults[provider]) ?? models[0];
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const offered = new Set(input.offeredModels);
  const found = firstOf(available.filter((model) => offered.has(`${model.provider}/${model.id}`))) ?? firstOf(available);
  if (found !== undefined) known.log(`no model was named; using ${found.provider}/${found.id}`);
  return found;
}

/** A failed Result; `input` is given where the failure may be a missing sign-in. */
function failure(reason: FailureReason, message: string, input?: WorkerInput): WorkerResult {
  const signInCommand = input === undefined ? undefined : signInOf(message, input);
  return {
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    reason,
    message,
    ...(signInCommand === undefined ? {} : { signInCommand }),
  };
}

/**
 * Runs one prompt and returns the exit code. `cancel` is the SIGTERM signal;
 * the Result is written before the code is returned.
 */
export async function runWorker(
  input: WorkerInput,
  io: WorkerIo,
  cancel: AbortSignal,
  hooks: WorkerHooks = {},
): Promise<number> {
  if (input.resumeSession !== undefined && !existsSync(input.resumeSession)) {
    io.line(failure("session_missing", `resumeSession does not exist: ${input.resumeSession}`));
    return EXIT_FAILED;
  }

  // A line for the step log and for the free-text stderr: a skill that cannot
  // be used is skipped, never a failed run.
  const note = (text: string): void => {
    io.log(text);
    io.line({ type: "log", text });
  };
  const given = readGivenSkills(input.skills ?? []);
  for (const skip of given.skipped) note(`skill ${skip.path}: ${skip.reason}`);

  // pi is the user's own install, or the one operad put in the home: found at
  // start, never imported into the hub.
  let pi: Awaited<ReturnType<typeof loadPi>>;
  let install: ReturnType<typeof findPi>;
  try {
    install = findPi(input.piCommand, {
      ...(input.piHome === undefined ? {} : { home: input.piHome }),
    });
    io.log(`pi ${install.version} loaded from ${install.dir}`);
    pi = hooks.pi ?? (await loadPi(install));
  } catch (error) {
    const message = messageOf(error);
    io.line(failure("model_error", message));
    return EXIT_FAILED;
  }
  const {
    createAgentSession,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
    getAgentDir,
    loadSkills,
  } = pi;

  mkdirSync(input.agentDir, { recursive: true });
  mkdirSync(input.sessionDir, { recursive: true });

  const runtime = await ModelRuntime.create({
    authPath: input.authPath,
    modelsPath: input.modelsPath,
    refreshOnCreate: false,
  });
  await hooks.registerProviders?.(runtime);

  let model: ReturnType<ModelRuntime["getModel"]>;
  if (input.model !== undefined) {
    const slash = input.model.indexOf("/");
    model = runtime.getModel(input.model.slice(0, slash), input.model.slice(slash + 1));
    if (model === undefined) {
      io.line(failure("model_missing", `model is not known to pi: ${input.model}`));
      return EXIT_FAILED;
    }
  }

  const sessionManager =
    input.resumeSession !== undefined
      ? SessionManager.open(input.resumeSession, input.sessionDir)
      : SessionManager.create(input.cwd, input.sessionDir);

  // The one extension operad loads. Its tool_call handler asks the access
  // matcher; a refusal blocks the call and the agent goes on.
  const bashTimeoutSecs = input.bashTimeoutSecs ?? DEFAULT_BASH_TIMEOUT_SECS;
  const access = readProfile(input.access ?? {});
  const startProfile: AccessProfile = access.ok ? access.profile : {};
  // A chat writes its live level beside the profile; reading it per call lets a
  // change reach a reply that is already running, including a lowering.
  const currentProfile = (): AccessProfile => liveAccess(startProfile);
  const blockedCalls = new Set<string>();
  const ownSettings = input.useOwnSettings === true;
  // Operad's own tools, by the names they take in pi; they are not the owner's
  // to override and the profile leaves them to the MCP allow lists.
  const operadToolNames = new Set<string>();
  // The fields the access matcher reads for pi's own tools. A tool it cannot
  // place is refused while a rule is set: an extension's tool would otherwise
  // run a command or touch a path the profile never saw.
  const TOOL_FIELDS: Readonly<Record<string, { readonly field: "command" | "path"; readonly required: boolean }>> = {
    bash: { field: "command", required: true },
    read: { field: "path", required: true },
    write: { field: "path", required: true },
    edit: { field: "path", required: true },
    grep: { field: "path", required: false },
    find: { field: "path", required: false },
    ls: { field: "path", required: false },
  };
  const hasProfileRules = (candidate: AccessProfile): boolean =>
    (candidate.denyPaths ?? []).length > 0 ||
    (candidate.denyCommands ?? []).length > 0 ||
    (candidate.askCommands ?? []).length > 0 ||
    (candidate.askPaths ?? []).length > 0 ||
    candidate.readOnly === true ||
    (candidate.level !== undefined && candidate.level !== "full");
  const judge = (profile: AccessProfile, name: string, toolInput: Readonly<Record<string, unknown>>): Verdict => {
    if (operadToolNames.has(name)) return { allow: true };
    const row = TOOL_FIELDS[name];
    if (row === undefined) {
      return ownSettings && hasProfileRules(profile)
        ? {
            allow: false,
            reason: `tool "${name}" is not one the access profile can check; it is refused while the profile has rules`,
          }
        : { allow: true };
    }
    const value = row.field === "command" ? toolInput["command"] : toolInput["path"] ?? toolInput["file_path"];
    if (ownSettings && row.required && (typeof value !== "string" || value.length === 0) && hasProfileRules(profile)) {
      return {
        allow: false,
        reason: `tool "${name}" has no ${row.field}; it is refused while the profile has rules`,
      };
    }
    return match(profile, { tool: name, input: toolInput, cwd: input.cwd });
  };
  // What a late answer continues; known once the session exists.
  let sessionFile: string | null = null;
  // Old tool results leave what the model is sent once the prompt cache has
  // expired (T-0767). pi's `context` hook gets a copy of the transcript and the
  // session file is not touched. The time is `hooks.pruneNow` against the
  // last model call this process made, else the last assistant message the
  // session holds (a resumed session).
  let lastModelCallAt: number | undefined;
  const clock = hooks.pruneNow ?? Date.now;
  const operadExtension: ExtensionFactory = (pi) => {
    pi.on("context", (event, ctx) => {
      const promptCache = ctx.model?.promptCache;
      const declared = process.env["PI_CACHE_RETENTION"] === "long" ? promptCache?.long : promptCache?.short;
      const settings: PruneSettings = {
        ttlMs: (input.prune?.cacheSecs ?? declared ?? DEFAULT_CACHE_TTL_MS / 1000) * 1000,
        keepTurns: input.prune?.keepTurns ?? DEFAULT_KEEP_TURNS,
        minChars: input.prune?.minChars ?? DEFAULT_MIN_PRUNE_CHARS,
      };
      const now = clock();
      const outcome = pruneToolResults(event.messages, settings, now, lastModelCallAt ?? lastAssistantAt(event.messages));
      lastModelCallAt = now;
      if (outcome.pruned === 0) return undefined;
      io.log(`pruned ${outcome.pruned} old tool results, ${outcome.freed} characters`);
      return { messages: [...outcome.messages] };
    });
    pi.on("tool_call", async (event) => {
      io.log(`tool_call ${event.toolName}`);
      if (event.toolName === "bash") {
        // The timeout kills the command; pi gives the model a tool error and the run goes on.
        const bounded = boundedTimeout(Reflect.get(event.input, "timeout"), bashTimeoutSecs);
        if (bounded !== undefined) Reflect.set(event.input, "timeout", bounded);
      }
      const profile = currentProfile();
      const verdict = judge(profile, event.toolName, event.input);
      if (verdict.allow) return undefined;
      // A one-time permission covers one exact call that would be refused. The
      // host writes the fact before it answers, so a crash after it cannot
      // give the permission twice.
      const call = { tool: event.toolName, input: event.input, cwd: input.cwd };
      const grant = findGrant(profile, call);
      if (grant !== undefined && io.useGrant !== undefined) {
        let used = false;
        try {
          used = await io.useGrant(grant.waitId);
        } catch {
          used = false;
        }
        if (used) return undefined;
      }
      // A call the profile says must ask goes to a person. A deny wins over an
      // ask, so a call that was denied never gets here with `ask`.
      let reason = verdict.reason;
      if (verdict.ask === true && io.ask !== undefined) {
        let answer: CallAnswer;
        if ((input.secretValues ?? []).some((secret) => secret.length > 0 && verdict.value.includes(secret))) {
          // A value that holds a secret is never asked about: no fact may hold it.
          answer = { decision: "deny", reason: "the call holds a secret value, so nobody is asked about it" };
        } else {
          const shown = summarizeCall(profile, event.toolName, event.input, input.cwd, {
            secrets: input.secretValues,
            forQuestion: true,
          });
          try {
            answer = await io.ask({ kind: verdict.kind, value: verdict.value, ...(verdict.tool === undefined ? {} : { tool: verdict.tool }), ...(verdict.outward === undefined ? {} : { outward: verdict.outward }), shown: shown ?? verdict.value, session: sessionFile });
          } catch {
            answer = { decision: "deny", reason: "the question could not be asked" };
          }
        }
        if (answer.decision === "allow") return undefined;
        if (answer.decision === "stop") {
          // The wait ended: the host ends this program next. Hold the call until it does.
          await new Promise<void>((resolve) => {
            if (cancel.aborted) resolve();
            cancel.addEventListener("abort", () => resolve(), { once: true });
          });
          reason = "waiting for an answer";
        } else {
          reason = `${verdict.reason}; ${answer.reason ?? "a person refused it"}`;
        }
      }
      blockedCalls.add(event.toolCallId);
      io.line({ type: "blocked", toolName: event.toolName, reason: REFUSED_IN_LOG });
      return { block: true, reason };
    });
  };

  // With the switch off the child is exactly the one it always was. With it
  // on, pi's own settings and resources load from the owner's pi directory;
  // the project is not trusted here, so only the owner's user layer and the
  // context files pi finds from the working directory load.
  const ownerAgentDir = ownSettings ? getAgentDir() : undefined;
  const retry = input.retry === true;
  const settingsManager =
    ownerAgentDir === undefined
      ? SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: retry },
        })
      : SettingsManager.create(input.cwd, ownerAgentDir, { projectTrusted: false });
  const givenSkills =
    ownerAgentDir === undefined || given.skills.length === 0
      ? undefined
      : loadSkills({
          cwd: input.cwd,
          agentDir: ownerAgentDir,
          skillPaths: given.skills.map((skill) => skill.path),
          includeDefaults: false,
        });
  const extensionFactories = [{ name: "operad", factory: operadExtension, hidden: true }];
  type LoaderOptions = ConstructorParameters<typeof PiResourceLoader>[0];
  const loaderOptions: LoaderOptions =
    ownerAgentDir === undefined
      ? {
          cwd: input.cwd,
          agentDir: input.agentDir,
          settingsManager,
          noExtensions: true,
          // No discovery: the only skills are the directories this step gave.
          noSkills: true,
          ...(given.skills.length === 0 ? {} : { additionalSkillPaths: given.skills.map((skill) => skill.path) }),
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          extensionFactories,
        }
      : {
          cwd: input.cwd,
          agentDir: ownerAgentDir,
          settingsManager,
          extensionFactories,
          // A skill the bot lists wins a name clash with the owner's.
          ...(givenSkills === undefined
            ? {}
            : {
                skillsOverride: (base) => {
                  const names = new Set(givenSkills.skills.map((skill) => skill.name));
                  return {
                    skills: [...givenSkills.skills, ...base.skills.filter((skill) => !names.has(skill.name))],
                    diagnostics: [...givenSkills.diagnostics, ...base.diagnostics],
                  };
                },
              }),
        };
  const resourceLoader = new DefaultResourceLoader(loaderOptions);
  await resourceLoader.reload();
  // A chat's compaction and retry are operad's, not the owner's settings'. A
  // chat turns retry on; a task keeps it off, and the owner's other retry
  // values (attempts and delays) still apply when the switch is on.
  settingsManager.applyOverrides({ compaction: { enabled: false }, retry: { enabled: retry } });
  const isolation = ownerAgentDir === undefined;
  hooks.observeResources?.({
    settings: {
      compaction: settingsManager.getCompactionEnabled(),
      retry: settingsManager.getRetryEnabled(),
    },
    loader: {
      cwd: loaderOptions.cwd,
      agentDir: loaderOptions.agentDir,
      noExtensions: isolation ? true : undefined,
      noSkills: isolation ? true : undefined,
      noPromptTemplates: isolation ? true : undefined,
      noThemes: isolation ? true : undefined,
      noContextFiles: isolation ? true : undefined,
      additionalSkillPaths:
        isolation && given.skills.length > 0 ? given.skills.map((skill) => skill.path) : undefined,
      hasSkillsOverride: !isolation && givenSkills !== undefined,
      extensions: extensionFactories.map((entry) => entry.name),
    },
  });
  if ((input.skills ?? []).length > 0) {
    const names = resourceLoader.getSkills().skills.map((skill) => skill.name);
    note(`skills: ${names.length === 0 ? "none" : names.join(", ")}`);
  }

  // Operad's tools, as pi's own custom tools; each call runs against the home.
  let operad: McpTools | undefined;
  if (input.operadTools !== undefined) {
    operad = await openMcpTools({
      home: input.operadTools.home,
      ...(input.operadTools.caller === undefined ? {} : { caller: input.operadTools.caller }),
      cwd: input.cwd,
      onLog: (message) => io.log(message),
    });
  }
  const mcp = operad;
  const mcpTools =
    mcp === undefined
      ? []
      : mcp.tools.map((tool) => {
          const name = `operad_${tool.name}`;
          operadToolNames.add(name);
          return {
            name,
            label: `operad ${tool.name}`,
            description: tool.description,
            // The same JSON Schema the MCP server states; pi checks arguments against it.
            parameters: { ...tool.inputSchema },
            async execute(_id: string, params: Record<string, unknown>, signal?: AbortSignal) {
              const outcome = await mcp.call(
                tool.name,
                params,
                signal === undefined ? undefined : { signal },
              );
              const text = outcome.content.map((block) => block.text).join("\n");
              if (outcome.isError === true) throw new Error(text);
              return { content: [{ type: "text" as const, text }], details: outcome.structuredContent ?? {} };
            },
          };
        });

  // True while the silent flush turn runs: its words are not the reply's.
  let quiet = false;
  // The agent's own question (ADR 0026 D6): pi has no tool a model asks a
  // person with, so operad gives it one when the host can ask a form.
  const askForm = io.askForm?.bind(io);
  const askName = `operad_${ASK_TOOL_NAME}`;
  const askTools =
    askForm === undefined
      ? []
      : [
          {
            name: askName,
            label: `operad ${ASK_TOOL_NAME}`,
            description: ASK_TOOL_DESCRIPTION,
            parameters: { ...ASK_TOOL_SCHEMA },
            async execute(id: string, params: Record<string, unknown>) {
              if (quiet) throw new Error("nobody can be asked during this turn");
              const questions = askToolForm(params);
              if (questions.length === 0) throw new Error("the call named no question a person can answer");
              // The raw input, before a text is cut or JSON-escaped.
              if (holdsSecretValue(params, input.secretValues ?? [])) {
                throw new Error("the question holds a secret value, so nobody is asked about it");
              }
              const got = await askForm({ questions, session: sessionFile });
              if (got.decision === "stop") {
                // The grace passed: the host ends this program, and the answer
                // comes back to the resumed session as text.
                await new Promise<void>((resolve) => {
                  if (cancel.aborted) resolve();
                  cancel.addEventListener("abort", () => resolve(), { once: true });
                });
                blockedCalls.add(id);
                throw new Error("waiting for an answer");
              }
              if (got.decision === "rejected") throw new Error("nobody answered the questions");
              return {
                content: [{ type: "text" as const, text: askToolResult(questions, got.answers, got.note) }],
                details: {},
              };
            },
          },
        ];
  for (const tool of askTools) operadToolNames.add(tool.name);
  const customTools = [...mcpTools, ...askTools];

  const chosen =
    model === undefined
      ? await signedInModel(input, runtime, {
          saved: sessionManager.buildSessionContext().model,
          own: {
            provider: settingsManager.getDefaultProvider(),
            modelId: settingsManager.getDefaultModel(),
          },
          defaults: () => loadPiDefaultModels(install),
          log: (message) => io.log(message),
        })
      : undefined;
  model ??= chosen;

  const { session } = await createAgentSession({
    ...(customTools.length === 0 ? {} : { customTools }),
    cwd: input.cwd,
    agentDir: input.agentDir,
    modelRuntime: runtime,
    resourceLoader,
    sessionManager,
    settingsManager,
    ...(model !== undefined ? { model } : {}),
    ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
  });

  sessionFile = session.sessionFile ?? null;
  // A run told no model says which one it runs with: the one chosen here, or the
  // one pi took from the session or from its own settings.
  const answering =
    input.model === undefined && session.model !== undefined
      ? `${session.model.provider}/${session.model.id}`
      : undefined;
  const tally = new Tally();
  const now = hooks.now ?? Date.now;
  const increments = new Increments(io, now, input.secretValues ?? []);
  const started = new Map<string, number>();
  // Armed again for each prompt: the flush turn settles after the reply did.
  let settle: () => void = () => {};
  const arm = (): Promise<void> =>
    new Promise<void>((resolve) => {
      settle = resolve;
    });
  let settled = arm();
  session.subscribe((event) => {
    switch (event.type) {
      case "message_update": {
        const update = event.assistantMessageEvent;
        switch (update.type) {
          case "text_delta":
            if (!quiet) increments.text(update.delta);
            break;
          case "thinking_delta":
            if (!quiet) increments.thinking(update.delta);
            break;
          case "thinking_end":
            if (!quiet) increments.endThinking(update.content);
            break;
          default:
            break;
        }
        break;
      }
      case "message_end": {
        if (event.message.role === "assistant" && !quiet) increments.endMessage(textOf(event.message.content, ""));
        const line = tally.add(event.message);
        if (line !== undefined) {
          // The flush turn's usage and price count; its text does not show.
          if (quiet && line.type === "message_end") {
            const { text: _text, ...rest } = line;
            io.line(rest);
          } else {
            io.line(line);
          }
        }
        break;
      }
      case "auto_retry_start": {
        io.line({
          type: "retry_start",
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          reason: maskSecrets(event.errorMessage || "the model request failed", input.secretValues ?? []),
        });
        break;
      }
      case "auto_retry_end":
        io.line({ type: "retry_end", success: event.success });
        break;
      case "tool_execution_start": {
        const startedAt = now();
        started.set(event.toolCallId, startedAt);
        const summary = summarizeCall(currentProfile(), event.toolName, event.args, input.cwd, { secrets: input.secretValues, keepLines: true });
        io.line({
          type: "tool_execution_start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          at: startedAt,
          ...(summary === undefined ? {} : { input: summary }),
        });
        break;
      }
      case "tool_execution_end": {
        const begun = started.get(event.toolCallId);
        started.delete(event.toolCallId);
        const blocked = blockedCalls.has(event.toolCallId);
        const content =
          typeof event.result === "object" && event.result !== null
            ? Reflect.get(event.result, "content")
            : event.result;
        // A refused call printed nothing; its result is the refusal the model
        // already gets, and only the end line names it.
        if (!blocked) {
          const output = textOf(content, "");
          if (output.length > 0) {
            for (const part of toolOutputLines(output, input.secretValues ?? [])) {
              io.line({ type: "tool_output", toolCallId: event.toolCallId, text: part.text });
            }
          }
        }
        const firstLine = blocked
          ? REFUSED_IN_LOG
          : event.isError
            ? firstErrorLine(textOf(content), { secrets: input.secretValues })
            : undefined;
        io.line({
          type: "tool_execution_end",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          durationMs: begun === undefined ? (event.durationMs ?? 0) : Math.max(0, now() - begun),
          ...(firstLine === undefined ? {} : { error: firstLine }),
        });
        break;
      }
      case "agent_settled":
        io.line({ type: "agent_settled", aborted: event.aborted });
        settle();
        break;
      default:
        break;
    }
  });

  // What the reply said and the context it ended with, held back from the
  // flush turn and the compaction that may follow it.
  let heldFinal: string | null | undefined;
  let heldUsed: number | undefined;
  let compaction: WorkerCompaction | undefined;
  const usedNow = (): number | undefined =>
    tally.lastUsage === undefined
      ? undefined
      : tally.lastUsage.input + tally.lastUsage.cache_read + tally.lastUsage.cache_write;

  const result = (name: "done" | "cancelled"): WorkerResult => {
    const used = heldUsed ?? usedNow();
    return {
      type: "result",
      result: name,
      sessionId: session.sessionFile ?? null,
      usage: tally.usage,
      cost: tally.cost,
      finalMessage: heldFinal !== undefined ? heldFinal : (session.getLastAssistantText() ?? null),
      ...(compaction === undefined ? {} : { compaction }),
      ...(answering === undefined ? {} : { model: answering }),
      ...(chosen === undefined || name !== "done" ? {} : { chosenModel: `${chosen.provider}/${chosen.id}` }),
      ...(used === undefined
        ? {}
        : {
            context: {
              used,
              ...(model?.contextWindow !== undefined && model.contextWindow > 0
                ? { window: model.contextWindow }
                : {}),
            },
          }),
    };
  };

  // After a turn (ADR 0023 D12): when the context is over the share of the
  // window the input names, or the input asks for it, one silent turn lets the
  // agent write what it should keep, then pi compacts the session. A failed
  // flush or compaction never fails the reply.
  const compactIfDue = async (options: WorkerCompact): Promise<void> => {
    const usage = session.getContextUsage();
    const window = usage?.contextWindow ?? model?.contextWindow ?? 0;
    const before = usage?.tokens ?? usedNow() ?? 0;
    const forced = options.only === true || options.now === true;
    if (!forced && !(window > 0 && before >= options.at * window)) return;
    heldFinal = options.only === true ? null : (session.getLastAssistantText() ?? null);
    heldUsed = usedNow();
    let flushed = false;
    if (options.flush !== undefined) {
      const errorBefore = tally.lastError;
      quiet = true;
      settled = arm();
      try {
        await session.prompt(options.flush, { expandPromptTemplates: false });
        if (!cancelled) await settled;
        flushed = tally.lastError === undefined;
      } catch (error) {
        io.log(`the memory flush before compaction failed: ${messageOf(error)}`);
      } finally {
        quiet = false;
        tally.lastError = errorBefore;
      }
    }
    if (cancelled) return;
    try {
      const done = await session.compact();
      compaction = {
        reason: forced ? "manual" : "threshold",
        before: done.tokensBefore,
        ...(done.estimatedTokensAfter === undefined ? {} : { after: done.estimatedTokensAfter }),
        flushed,
      };
      if (done.estimatedTokensAfter !== undefined) heldUsed = done.estimatedTokensAfter;
    } catch (error) {
      io.log(`the compaction failed: ${messageOf(error)}`);
    }
  };

  // Every way this run ends writes its Result here: text still held back as a
  // possible secret prefix is released first.
  const finish = (line: WorkerResult, code: number): number => {
    increments.release();
    io.line(line);
    return code;
  };

  // A message the host sends mid-run steers the agent: pi delivers it after
  // the tool call that is running.
  io.onMessage?.((text) => {
    io.log("a message from the host is given to pi");
    session.prompt(text, { streamingBehavior: "steer", expandPromptTemplates: false }).catch((error: unknown) => {
      io.log(`a message to pi was not delivered: ${messageOf(error)}`);
    });
  });

  let cancelled = cancel.aborted;
  const onCancel = (): void => {
    cancelled = true;
    session.abortCompaction();
    void session.abort();
  };
  cancel.addEventListener("abort", onCancel, { once: true });

  // The session is ready and the prompt is about to go to the model.
  io.line({
    type: "session",
    sessionId: session.sessionFile ?? null,
    ...(input.model !== undefined ? { model: input.model } : answering === undefined ? {} : { model: answering }),
  });

  try {
    if (!cancelled && input.compact?.only !== true) {
      try {
        const images = await Promise.all((input.images ?? []).map((image) => readImage(image)));
        // The prompt is operad's text, not a line at pi's terminal: a leading
        // `/` is never one of pi's commands or a prompt template.
        await session.prompt(input.prompt, {
          expandPromptTemplates: false,
          ...(images.length === 0
            ? {}
            : { images: images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mediaType })) }),
        });
      } catch (error) {
        if (!cancelled) {
          return finish(
            {
              ...failure("model_error", messageOf(error), input),
              sessionId: session.sessionFile ?? null,
              usage: tally.usage,
              cost: tally.cost,
            },
            EXIT_FAILED,
          );
        }
      }
      if (!cancelled) await settled;
    }
    if (!cancelled && input.compact !== undefined && tally.lastError === undefined) {
      await compactIfDue(input.compact);
    }
    if (cancelled) {
      await session.abort();
      return finish(result("cancelled"), EXIT_CANCELLED);
    }
    if (tally.lastError !== undefined) {
      return finish(
        {
          ...failure("model_error", tally.lastError, input),
          sessionId: session.sessionFile ?? null,
          usage: tally.usage,
          cost: tally.cost,
          finalMessage: session.getLastAssistantText() ?? null,
        },
        EXIT_FAILED,
      );
    }
    return finish(result("done"), 0);
  } finally {
    cancel.removeEventListener("abort", onCancel);
    session.dispose();
    await settleRuntimeCredentials(runtime);
  }
}

/** The adapter the shared worker process calls for pi's program. */
function piAdapter(hooks: WorkerHooks): WorkerAdapter<WorkerInput> {
  let session: string | null = null;
  return {
    parse: (text) => decodeWorkerInput(text, parseInput),
    invalidInput: (message) => failure("invalid_input", message),
    error: (message) => failure("model_error", message),
    keep: (input) => input.keep,
    session: () => session,
    setSession: (next) => {
      session = next;
    },
    run: (input, io, cancel) => runWorker(input, io as WorkerIo, cancel, hooks),
  };
}

/**
 * The program without the process around it: reads the input and the host's
 * answers from `stdin`, writes lines through `ports`, and returns the exit
 * code. `cancel` is the SIGTERM signal.
 */
export async function serveWorker(
  stdinStream: AsyncIterable<Uint8Array>,
  ports: WorkerPorts,
  cancel: AbortSignal,
  hooks: WorkerHooks = {},
): Promise<number> {
  return serveOne(stdinStream, ports, cancel, piAdapter(hooks));
}

/**
 * Runs the first reply from stdin and, when the reply was done and asked for
 * keeping, serves later replies from a socket in the operad home. The worker's
 * own timer ends it after the kept time; a failed, stopped or interrupted reply
 * leaves no kept worker.
 */
export async function serveWorkerProcess(
  stdinStream: AsyncIterable<Uint8Array>,
  ports: WorkerPorts,
  cancel: AbortSignal,
  hooks: WorkerHooks = {},
): Promise<number> {
  return serveKeptWorker(stdinStream, ports, cancel, piAdapter(hooks));
}

/** The process entry: stdin in, stdout lines out, exit code out. */
export async function main(hooks: WorkerHooks = {}): Promise<never> {
  // pi runs bash non-interactively (`bash -c`): no aliases or functions from the
  // user's rc files. BASH_ENV and ENV are the two ways a non-interactive shell
  // is made to read a file, so the agent's shell does not get them.
  return runWorkerMain(piAdapter(hooks), {
    envToDelete: ["BASH_ENV", "ENV"],
  });
}

if (import.meta.main) await main();
