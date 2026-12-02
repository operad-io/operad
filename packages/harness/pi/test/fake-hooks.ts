/** The model-store refreshes the fake provider's registration started, for a test's cleanup. */
const pendingRefreshes = new Set<Promise<unknown>>();

/** Waits until every model-store refresh the fake provider started has ended. */
export async function settleFakeModelStore(): Promise<void> {
  while (pendingRefreshes.size > 0) {
    await Promise.allSettled([...pendingRefreshes]);
  }
}

/**
 * The worker's hooks with a fake model registered, read from an environment the
 * way `fake-worker.ts` reads the process's own. The environment says what the
 * fake model does:
 *
 * - `FAKE_SCRIPT`: a JSON array of responses, one per model call; an entry is
 *   `{ text, thinking?, cost?, noPrice?, hang?, gate?, endless?, toolCall? }`.
 *   `hang` never finishes until pi aborts it; `gate` waits for the file named by
 *   `FAKE_RELEASE`; `endless` streams its content and then never finishes.
 * - `FAKE_CONTEXT_FILE`: each call's messages are appended to it, one JSON
 *   line per call.
 * - `FAKE_CLOCK_STEP`: every reading of the clock moves on by this many milliseconds.
 * - `FAKE_PRUNE_CLOCK_STEP`: the same for the clock of the prune decision, which is a separate one. `FAKE_PRUNE_CLOCK_BASE` is its first reading, in epoch ms.
 * - `FAKE_RESOURCES_FILE`: each run's settings and resource loader options are
 *   appended to it, one JSON object per run.
 *
 * `log` gets `fake-stream-started` when a call begins.
 */

import { appendFileSync } from "node:fs";
import { waitForRelease } from "../../process/test/fake-lines.ts";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { WorkerHooks } from "../src/worker.ts";
import { FakeProvider, type FakeResponse, type FakeToolCall } from "./fake-provider.ts";

interface ScriptEntry {
  text: string;
  thinking?: string;
  cost?: number;
  noPrice?: boolean;
  hang?: boolean;
  /** Waits for the file named by `FAKE_RELEASE` to exist before it answers. */
  gate?: boolean;
  /** Streams its content and then never finishes; an abort ends it. */
  endless?: boolean;
  /** Fail the request with this provider message instead of answering. */
  error?: string;
  toolCall?: FakeToolCall;
}

export function fakeHooks(
  env: Readonly<Record<string, string | undefined>>,
  log: (text: string) => void = (text) => void process.stderr.write(text),
): WorkerHooks {
  const provider = new FakeProvider();
  const script = JSON.parse(env["FAKE_SCRIPT"] ?? "[]") as ScriptEntry[];
  for (const entry of script) {
    const response: FakeResponse = { text: entry.text };
    if (entry.thinking !== undefined) response.thinking = entry.thinking;
    if (entry.cost !== undefined) response.cost = entry.cost;
    if (entry.noPrice === true) response.noPrice = true;
    if (entry.toolCall !== undefined) response.toolCall = entry.toolCall;
    if (entry.hang === true) response.before = new Promise<void>(() => {});
    if (entry.gate === true) response.before = waitForRelease(env["FAKE_RELEASE"]);
    if (entry.endless === true) response.endless = true;
    if (entry.error !== undefined) response.error = entry.error;
    provider.enqueue(response);
  }

  const contextFile = env["FAKE_CONTEXT_FILE"];
  provider.onStream = () => {
    const context = provider.contexts.at(-1);
    if (contextFile !== undefined && context !== undefined) {
      appendFileSync(contextFile, `${JSON.stringify(context.messages)}\n`);
    }
    log("fake-stream-started\n");
  };
  provider.onEndless = () => log("fake-stream-endless\n");

  const step = Number(env["FAKE_CLOCK_STEP"] ?? "0");
  let reading = 1_700_000_000_000;
  const now = (): number => {
    const value = reading;
    reading += step;
    return value;
  };

  const pruneStep = Number(env["FAKE_PRUNE_CLOCK_STEP"] ?? "0");
  let pruneReading = Number(env["FAKE_PRUNE_CLOCK_BASE"] ?? "1700000000000");
  const pruneNow = (): number => {
    const value = pruneReading;
    pruneReading += pruneStep;
    return value;
  };

  const resourcesFile = env["FAKE_RESOURCES_FILE"];
  return {
    registerProviders: async (runtime: ModelRuntime): Promise<void> => {
      // `registerProvider` starts a model-store refresh in the background. Wait
      // for it here, so a run leaves no write that can outlive its test.
      const refresh = runtime.refresh.bind(runtime);
      const tracked = (...args: Parameters<ModelRuntime["refresh"]>): ReturnType<ModelRuntime["refresh"]> => {
        const running = refresh(...args);
        const pending = Promise.resolve(running).catch(() => undefined);
        pendingRefreshes.add(pending);
        void pending.finally(() => pendingRefreshes.delete(pending));
        return running;
      };
      Reflect.set(runtime, "refresh", tracked);
      provider.register(runtime);
      await settleFakeModelStore();
    },
    ...(step > 0 ? { now } : {}),
    ...(pruneStep > 0 || env["FAKE_PRUNE_CLOCK_BASE"] !== undefined ? { pruneNow } : {}),
    ...(resourcesFile === undefined
      ? {}
      : {
          observeResources: (seen) => {
            appendFileSync(resourcesFile, `${JSON.stringify(seen)}\n`);
          },
        }),
  };
}
