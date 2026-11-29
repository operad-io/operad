/**
 * Asks the user's own claude for the models it offers, through the Agent SDK,
 * and prints them as JSON: `[{ value, resolvedModel? }]`. No prompt is sent, so
 * no model is called. Run by `createClaudeModelList` in a short-lived child;
 * the hub never imports the SDK. Not imported by the plugin.
 *
 * Arguments: `--timeout-ms <ms>`, then the claude command when one is set.
 */

import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { findClaude } from "./claude-install.ts";
import { ISOLATION_ENV } from "./worker.ts";

const [, timeout, command] = process.argv.slice(2);

/** A prompt that never comes: the session only has to start. */
const noPrompt: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
};

const session = query({
  prompt: noPrompt,
  options: {
    pathToClaudeCodeExecutable: findClaude(command),
    settingSources: [],
    persistSession: false,
    tools: [],
    strictMcpConfig: true,
    env: { ...process.env, ...ISOLATION_ENV },
  },
});

/** Closing the session ends the claude it started. */
function end(code: number): never {
  session.close();
  process.exit(code);
}

setTimeout(() => end(1), Number(timeout));

try {
  const models = await session.supportedModels();
  const rows = models.map(({ value, resolvedModel }) => ({ value, resolvedModel }));
  process.stdout.write(`${JSON.stringify(rows)}\n`, () => end(0));
} catch {
  end(1);
}
