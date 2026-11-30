/**
 * A scripted agent for a bot chat that asks for a change. In a chat it does
 * with operad's real tools what a bot chat's first-session line says: find the
 * repository, make a plan and a task, and (against the line) try to confirm it
 * itself. Everything else is the fake worker and reviewer. Test-only.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { definePlugin, isRecord, type PluginStepResult } from "@operad-io/engine";
import { openMcpTools } from "@operad-io/mcp";
import { createFakeHarnessPlugin } from "./fake-harness.ts";

/** The file in `FAKE_HARNESS_DIR` that holds what the agent was given and what its calls answered. */
export const CHAT_RECORD = "chat-record.json";

async function scripted(
  tools: { readonly home: string; readonly caller: string },
  prompt: string,
): Promise<PluginStepResult> {
  const opened = await openMcpTools(tools);
  const answers: { readonly error: boolean; readonly text: string }[] = [];
  const call = async (name: string, args: unknown): Promise<string> => {
    const result = await opened.call(name, args);
    const text = result.content.map((item) => item.text).join("").trim();
    answers.push({ error: result.isError === true, text });
    return text;
  };
  const dev = (verb: string, args: readonly string[], input = ""): Promise<string> =>
    call("command", { plugin: "dev", verb, args, input });
  try {
    await dev("repo", ["list"]);
    const plan = await dev(
      "plan",
      ["add", "--repo", "repo", "--slug", "greeting", "--title", "Add a greeting"],
      "Add a greeting to repo.\n",
    );
    await dev(
      "task",
      ["add", "--repo", "repo", "--plan", plan, "--slug", "greet", "--title", "Greet"],
      "Write a greeting file. Done when the checks pass.\n",
    );
    await call("act", { action: "dev:confirm", id: `repo/${plan}` });
  } finally {
    await opened.close();
  }
  const directory = process.env.FAKE_HARNESS_DIR ?? "";
  writeFileSync(join(directory, CHAT_RECORD), JSON.stringify({ prompt, answers }));
  return {
    result: "done",
    data: { finalMessage: "I made a task; confirm the plan to start it.", sessionId: "chat-session" },
  };
}

const worker = createFakeHarnessPlugin().steps?.[0];
if (worker === undefined) throw new Error("the fake harness has no step");

export default definePlugin({
  name: "harness-fake",
  kind: "harness",
  version: "0.0.0",
  capabilities: { accessLevels: ["plan", "ask", "edits", "full"] },
  steps: [
    {
      ...worker,
      async run(ctx, params) {
        const input: Record<string, unknown> = isRecord(params) ? params : {};
        const tools = input.operadTools;
        if (
          isRecord(tools) &&
          typeof tools.home === "string" &&
          typeof tools.caller === "string" &&
          tools.caller.startsWith("chat:")
        ) {
          return scripted({ home: tools.home, caller: tools.caller }, String(input.prompt ?? ""));
        }
        return worker.run(ctx, params);
      },
    },
  ],
});
