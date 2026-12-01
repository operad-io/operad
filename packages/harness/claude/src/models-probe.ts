/**
 * Asks the user's own claude for the models it offers, through the Agent SDK,
 * and keeps them in a file (`KeptClaudeModels`). No prompt is sent, so no model
 * is called. Run by `createClaudeModelList` in a short-lived child, which may
 * outlive the process that started it; the hub never imports the SDK. Not
 * imported by the plugin.
 *
 * Arguments: `--timeout-ms <ms> --at <time asked> --out <file>`, then the claude
 * command when one is set.
 */

import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { writeJsonAtomic } from "@operad-io/engine/platform";
import { findClaude } from "./claude-install.ts";
import { writeFailedAsk, type KeptClaudeModels } from "./models.ts";
import { ISOLATION_ENV, spawnWatched } from "./worker.ts";

const [, timeout, , at, , out, command] = process.argv.slice(2);
if (out === undefined) process.exit(2);

/** A prompt that never comes: the session only has to start. */
const noPrompt: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
};

let session: ReturnType<typeof query> | undefined;

/** Closing the session ends the claude it started. */
function end(code: number): never {
  session?.close();
  process.exit(code);
}

/** The command that started this child may have ended, so the failure is recorded here. */
async function fail(list: string): Promise<never> {
  await writeFailedAsk(list, Number(at), command);
  return end(1);
}

setTimeout(() => void fail(out), Number(timeout));

// A claude that cannot be found or started is a failed ask like any other.
try {
  session = query({
    prompt: noPrompt,
    options: {
      pathToClaudeCodeExecutable: findClaude(command),
      settingSources: [],
      persistSession: false,
      tools: [],
      strictMcpConfig: true,
      env: { ...process.env, ...ISOLATION_ENV },
      ...(process.platform === "win32"
        ? { spawnClaudeCodeProcess: spawnWatched }
        : {}),
    },
  });
  const models = await session.supportedModels();
  const rows = models.map(({ value, resolvedModel }) => ({ value, resolvedModel }));
  if (rows.length === 0) await fail(out);
  const kept: KeptClaudeModels = { at: Number(at), command: command ?? null, rows };
  await writeJsonAtomic(out, kept);
  end(0);
} catch {
  await fail(out);
}
