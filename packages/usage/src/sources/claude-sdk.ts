/**
 * The one place the Claude Agent SDK is imported. Its usage control request is
 * experimental, so nothing outside this file names it: the caller sees the
 * answer as an unknown value, and `parseClaudeUsage` says whether it has the
 * shape this plugin knows.
 *
 * The SDK is the one the claude plugin installs in the home (ADR 0042 D2), an
 * optional peer of this package rather than a dependency, so a CLI install does
 * not fetch the SDK's claude binary a second time. It is loaded only when a
 * reading runs, from the home's plugin project or, in a checkout, from this
 * package's own install.
 *
 * The session is started the way the claude harness starts one: no prompt, the
 * user's own setting sources left out, no tools, and telemetry and background
 * work off. Nothing is sent to a model; the reading asks one control request
 * and closes the session.
 */

import { isRecord } from "@operad-io/engine";
import {
  findProgram,
  KILL_GRACE_MS,
  killWindowsTree,
  listEnvCarriers,
  readProcessTable,
  realJobKernel,
  signalRows,
  startWindowsProgram,
  systemClock,
  type JobKernel,
} from "@operad-io/engine/platform";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { SDKUserMessage, SpawnOptions, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";

/** The package whose usage request this plugin reads. */
export const CLAUDE_SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";

/** Why an ask gave no usage. The word is the reason the row reports. */
export type ClaudeAskFailure = "start" | "sdk" | "timeout" | "answer";

/** An ask that failed, with the kind of failure; it never holds a credential. */
export class ClaudeAskError extends Error {
  constructor(
    readonly kind: ClaudeAskFailure,
    message: string,
  ) {
    super(message);
    this.name = "ClaudeAskError";
  }
}

/** The part of one started session this plugin uses. */
export interface ClaudeSession {
  /** The experimental usage request, `skipBehaviors` set. */
  askUsage(): Promise<unknown>;
  /**
   * Resolves once the claude behind the session has started; a rejection is a
   * start failure, not an answer that could not be read. Absent on a fake.
   */
  started?(): Promise<unknown>;
  /** Ends the session, and ends what it left behind. */
  close(): Promise<void>;
}

/** The file of the SDK that one ask loads, and the claude it starts. */
export interface ClaudeStart {
  readonly sdkEntry: string;
  readonly executable: string;
}

/** The one call that starts a session; a test replaces it with a fake. */
export type ClaudeQuery = (start: ClaudeStart) => Promise<ClaudeSession>;

/** The part of the SDK module this file calls; the rest of its types stay in the SDK. */
interface ClaudeSdk {
  query(params: ClaudeSdkParams): ClaudeSdkSession;
}

/** The part of the SDK's session this file calls. */
interface ClaudeSdkSession {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts: { skipBehaviors: boolean }): Promise<unknown>;
  /** The first-connect answer, which a claude that failed to launch never gives. */
  initializationResult?(): Promise<unknown>;
  close(): void;
}

interface ClaudeSdkParams {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  readonly options: Readonly<Record<string, unknown>>;
}

/** Asks Claude for its plan usage once. Testable: a test replaces this whole call. */
export type ClaudeUsageAsk = (command: string, timeoutMs: number, home: string | undefined) => Promise<unknown>;

/** A prompt that never comes: the session only has to start. */
const NO_PROMPT: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
};

/**
 * The variable that marks the claude one reading started. The SDK's close ends
 * the session it holds, but a claude that holds on after that is found here
 * and stopped, so a reading never leaves one behind.
 */
export const CLAUDE_SESSION_MARKER = "OPERAD_USAGE_CLAUDE";

/**
 * The claude harness's isolation variables, so this reading starts no
 * instruction files, auto memory, telemetry, error reports or background work.
 */
const ISOLATION_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
};

/** The program behind a command, as the SDK wants an executable path. */
function executableOf(command: string): string | undefined {
  const found = findProgram(command);
  if (found === undefined) return undefined;
  try {
    return realpathSync(found.path);
  } catch {
    return found.path;
  }
}

/**
 * The SDK's entry file: the home's claude plugin install when there is one,
 * else this package's own install (a checkout). Undefined when neither has it.
 * The home is read here rather than through the engine's install helpers,
 * which belong to the CLI host.
 */
export function claudeSdkEntry(home: string | undefined): string | undefined {
  if (home !== undefined) {
    const installed = homeSdkEntry(home);
    if (installed !== undefined) return installed;
  }
  try {
    return Bun.resolveSync(CLAUDE_SDK_PACKAGE, import.meta.dir);
  } catch {
    return undefined;
  }
}

/** The home's plugin project, where operad installs a plugin's package (ADR 0012 D4). */
const HOME_PLUGIN_PROJECT = "plugins";

/** `exports["."]` as a relative file, following the conditions a Bun import uses. */
function entryOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = entryOf(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isRecord(value)) {
    if ("." in value) return entryOf(value["."]);
    for (const key of ["import", "bun", "default"]) {
      if (!(key in value)) continue;
      const found = entryOf(value[key]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The SDK entry the home's plugin project holds, if it holds one. */
function homeSdkEntry(home: string): string | undefined {
  const packageDirectory = join(home, HOME_PLUGIN_PROJECT, "node_modules", CLAUDE_SDK_PACKAGE);
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(manifest) || manifest.name !== CLAUDE_SDK_PACKAGE) return undefined;
  const relative = entryOf(manifest.exports);
  if (relative === undefined) return undefined;
  const file = resolve(packageDirectory, relative);
  return file.startsWith(packageDirectory + sep) && existsSync(file) ? file : undefined;
}

/** One ask, with the session start given as a value so a test can fake it. */
export function createClaudeAsk(start: ClaudeQuery): ClaudeUsageAsk {
  return async (command, timeoutMs, home) => {
    const executable = executableOf(command);
    if (executable === undefined) throw new ClaudeAskError("start", `no \`${command}\` command was found`);
    const sdkEntry = claudeSdkEntry(home);
    if (sdkEntry === undefined) {
      throw new ClaudeAskError("sdk", `no ${CLAUDE_SDK_PACKAGE} was found`);
    }
    let session: ClaudeSession;
    try {
      session = await start({ sdkEntry, executable });
    } catch {
      throw new ClaudeAskError("start", "claude could not be started");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ClaudeAskError("timeout", "claude did not answer in time")), timeoutMs);
    });
    try {
      try {
        // The SDK returns its session before the claude it holds is up. Waiting
        // for it tells a launch that failed from an answer that was unreadable.
        await Promise.race([session.started?.() ?? Promise.resolve(), ended]);
      } catch (error) {
        if (error instanceof ClaudeAskError) throw error;
        throw new ClaudeAskError("start", "claude could not be started");
      }
      return await Promise.race([session.askUsage(), ended]);
    } catch (error) {
      if (error instanceof ClaudeAskError) throw error;
      throw new ClaudeAskError("answer", "claude's usage answer could not be read");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // The reading owns this session: closing it ends the claude it started.
      await session.close().catch(() => undefined);
    }
  };
}

/** Waits until no process carries the marker, or the bound is past. */
async function carriersGone(marker: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length === 0) return true;
    if (Date.now() >= deadline) return false;
    await systemClock.sleep(10);
  }
}

/** Signals every process that carries the marker; the table names each pid's group. */
async function signalCarriers(marker: string, signal: NodeJS.Signals): Promise<void> {
  const carriers = new Set(await listEnvCarriers(CLAUDE_SESSION_MARKER, marker));
  if (carriers.size === 0) return;
  const rows = (await readProcessTable()).filter((row) => carriers.has(row.pid));
  signalRows(rows, signal);
}

/**
 * Stops what the reading's session left: its own close comes first, then a
 * claude that outlived it is asked to end, and killed after the grace. A
 * process already gone is passed over; a zombie is no process at all.
 */
export async function stopClaudeSession(marker: string): Promise<void> {
  try {
    if ((await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length === 0) return;
    await signalCarriers(marker, "SIGTERM");
    if (await carriersGone(marker, KILL_GRACE_MS)) return;
    await signalCarriers(marker, "SIGKILL");
    await carriersGone(marker, KILL_GRACE_MS);
  } catch {
    // The reading has ended; a table that cannot be read leaves the close's own work.
  }
}

/** What a test injects to run the Windows start on another system. */
export interface ClaudeSpawnEnvironment {
  readonly platform?: NodeJS.Platform | undefined;
  readonly jobKernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

/** What the Windows spawn hands back: the process the SDK drives, and its job's launcher pid. */
export interface ClaudeSpawned {
  readonly process: SpawnedProcess;
  /** The launcher whose job holds the claude; undefined when it did not start. */
  readonly pid: number | undefined;
}

/**
 * The spawn a Windows session starts claude with: the platform's launcher puts
 * it in a job of its own, so the reading ends the whole tree by that job. The
 * marker lookup `stopClaudeSession` uses reads `ps`, which Windows has not.
 */
export function spawnClaudeInJob(
  options: SpawnOptions,
  environment: ClaudeSpawnEnvironment = {},
): ClaudeSpawned {
  const tree = startWindowsProgram({
    program: options.command,
    args: options.args,
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    kernel: environment.jobKernel,
    launcherPath: environment.launcherPath,
    warn: environment.warn,
  });
  // The launcher is started with all three stdio pipes, so the child is what
  // the SDK's transport expects of a spawned claude.
  return { process: tree.child as SpawnedProcess, pid: tree.child.pid };
}

/** Starts one real session through the Agent SDK's entry file. */
export async function startClaudeSession(
  { sdkEntry, executable }: ClaudeStart,
  environment: ClaudeSpawnEnvironment = {},
): Promise<ClaudeSession> {
  const module: unknown = await import(pathToFileURL(sdkEntry).href);
  if (!isRecord(module) || typeof module.query !== "function") {
    throw new Error(`${sdkEntry} exports no query`);
  }
  const marker = randomUUID();
  const platform = environment.platform ?? process.platform;
  // The pid of the launcher whose job holds the claude, set by the spawn below.
  let launcher: number | undefined;
  const query = module.query as ClaudeSdk["query"];
  const session = query({
    prompt: NO_PROMPT,
    options: {
      pathToClaudeCodeExecutable: executable,
      settingSources: [],
      persistSession: false,
      tools: [],
      strictMcpConfig: true,
      env: { ...process.env, ...ISOLATION_ENV, [CLAUDE_SESSION_MARKER]: marker },
      ...(platform === "win32"
        ? {
            spawnClaudeCodeProcess: (options: SpawnOptions): SpawnedProcess => {
              const spawned = spawnClaudeInJob(options, environment);
              launcher = spawned.pid;
              return spawned.process;
            },
          }
        : {}),
    },
  });
  return {
    started: async () => session.initializationResult?.(),
    askUsage: () => session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
    close: async () => {
      session.close();
      if (platform !== "win32") {
        await stopClaudeSession(marker);
        return;
      }
      // The job is the handle: ending it ends the claude and what it started.
      if (launcher !== undefined) killWindowsTree(environment.jobKernel ?? realJobKernel(), launcher, "SIGKILL");
    },
  };
}

/** The real ask, through the user's own Claude Code. */
export const askClaudeUsage: ClaudeUsageAsk = createClaudeAsk(startClaudeSession);
