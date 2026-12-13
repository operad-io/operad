/**
 * The one place the Claude Agent SDK is imported. Its usage control request is
 * experimental, so nothing outside this file names it: the caller sees the
 * answer as an unknown value, and `parseClaudeUsage` says whether it has the
 * shape this plugin knows. The SDK is loaded only when a reading runs, so the
 * CLI that loads this plugin does not carry it at start.
 *
 * The session is started the way the claude harness starts one: no prompt, the
 * user's own setting sources left out, no tools, and telemetry and background
 * work off. Nothing is sent to a model; the reading asks one control request
 * and closes the session.
 */

import { realpathSync } from "node:fs";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { findProgram } from "@operad-io/engine/platform";

/** Why an ask gave no usage. The word is the reason the row reports. */
export type ClaudeAskFailure = "start" | "timeout" | "answer";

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

/** The one call that starts a session; a test replaces it with a fake. */
export type ClaudeQuery = (executable: string) => Promise<ClaudeSession>;

/** Asks Claude for its plan usage once. Testable: a test replaces this whole call. */
export type ClaudeUsageAsk = (command: string, timeoutMs: number) => Promise<unknown>;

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

/** One ask, with the session start given as a value so a test can fake it. */
export function createClaudeAsk(start: ClaudeQuery): ClaudeUsageAsk {
  return async (command, timeoutMs) => {
    const executable = executableOf(command);
    if (executable === undefined) throw new ClaudeAskError("start", `no \`${command}\` command was found`);
    let session: ClaudeSession;
    try {
      session = await start(executable);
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

/** Starts one real session through the Agent SDK. */
async function startSdkSession(executable: string): Promise<ClaudeSession> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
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
