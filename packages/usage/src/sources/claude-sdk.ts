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
import { findProgram } from "@operad-io/engine/platform";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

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
  /** Ends the session and the claude it started. */
  close(): void;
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
    try {
      return await Promise.race([
        session.askUsage(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ClaudeAskError("timeout", "claude did not answer in time")), timeoutMs);
        }),
      ]);
    } catch (error) {
      if (error instanceof ClaudeAskError) throw error;
      throw new ClaudeAskError("answer", "claude's usage answer could not be read");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // The reading owns this session: closing it ends the claude it started.
      session.close();
    }
  };
}

/** Starts one real session through the Agent SDK's entry file. */
async function startSdkSession({ sdkEntry, executable }: ClaudeStart): Promise<ClaudeSession> {
  const module: unknown = await import(pathToFileURL(sdkEntry).href);
  if (!isRecord(module) || typeof module.query !== "function") {
    throw new Error(`${sdkEntry} exports no query`);
  }
  const query = module.query as ClaudeSdk["query"];
  const session = query({
    prompt: NO_PROMPT,
    options: {
      pathToClaudeCodeExecutable: executable,
      settingSources: [],
      persistSession: false,
      tools: [],
      strictMcpConfig: true,
      env: { ...process.env, ...ISOLATION_ENV },
    },
  });
  return {
    askUsage: () => session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
    close: () => session.close(),
  };
}

/** The real ask, through the user's own Claude Code. */
export const askClaudeUsage: ClaudeUsageAsk = createClaudeAsk(startSdkSession);
