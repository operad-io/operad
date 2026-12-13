/**
 * Codex (a ChatGPT subscription): `codex app-server` answers
 * `account/rateLimits/read` with the two windows and the plan. The login stays
 * Codex's own; no token is read here.
 */

import { spawn } from "node:child_process";
import { isRecord } from "@operad-io/engine";
import { findProgram, hiddenWindowOptions } from "@operad-io/engine/platform";
import { clampPercent, labelOfMinutes, type Snapshot, type Source, type UsageWindow } from "../model.ts";
import { commandExists } from "./process.ts";

function windowOf(value: unknown, limited: boolean): UsageWindow | undefined {
  if (!isRecord(value)) return undefined;
  const { usedPercent, windowDurationMins, resetsAt } = value;
  if (typeof usedPercent !== "number") return undefined;
  return {
    label: typeof windowDurationMins === "number" ? labelOfMinutes(windowDurationMins) : "window",
    usedPercent: clampPercent(usedPercent),
    // The app-server gives seconds.
    ...(typeof resetsAt === "number" ? { resetsAt: resetsAt * 1000 } : {}),
    ...(limited && usedPercent >= 100 ? { limited: true } : {}),
  };
}

/** The snapshot in an `account/rateLimits/read` result. */
export function parseCodexRateLimits(result: unknown): Snapshot {
  const limits = isRecord(result) && isRecord(result.rateLimits) ? result.rateLimits : undefined;
  if (limits === undefined) return { windows: [], error: "codex gave no rate limits" };
  const reached = limits.rateLimitReachedType !== null && limits.rateLimitReachedType !== undefined;
  const windows = [windowOf(limits.primary, reached), windowOf(limits.secondary, reached)].filter(
    (window): window is UsageWindow => window !== undefined,
  );
  return {
    ...(typeof limits.planType === "string" ? { plan: limits.planType } : {}),
    windows,
    ...(windows.length === 0 ? { error: "codex gave no rate limit windows" } : {}),
  };
}

/** Asks one request of a fresh `codex app-server` and stops it. */
async function askAppServer(command: string, timeoutMs: number): Promise<Snapshot> {
  const program = findProgram(command);
  if (program === undefined) return { windows: [], error: "codex app-server could not be started" };
  const [file, ...before] = program.argv;
  if (file === undefined) return { windows: [], error: "codex app-server could not be started" };

  let child;
  try {
    child = spawn(file, [...before, "app-server"], {
      stdio: ["pipe", "pipe", "ignore"],
      ...hiddenWindowOptions(),
    });
  } catch {
    return { windows: [], error: "codex app-server could not be started" };
  }

  return await new Promise<Snapshot>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (snapshot: Snapshot): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      child.kill();
      resolve(snapshot);
    };
    timer = setTimeout(() => finish({ windows: [], error: "codex app-server took too long" }), timeoutMs);

    const send = (message: unknown): void => {
      if (done || child.stdin === null) return;
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const handle = (message: unknown): void => {
      if (!isRecord(message)) return;
      if (message.id === 1) {
        if (isRecord(message.error)) {
          finish({ windows: [], error: "codex app-server refused to start a session" });
          return;
        }
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
        return;
      }
      if (message.id !== 2) return;
      if (isRecord(message.error)) {
        const text = typeof message.error.message === "string" ? message.error.message.slice(0, 200) : "unknown error";
        finish({ windows: [], error: `codex: ${text}` });
        return;
      }
      finish(parseCodexRateLimits(message.result));
    };

    const stdout = child.stdout;
    if (stdout !== null) {
      stdout.setEncoding("utf8");
      let buffer = "";
      stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            // The app-server may print a warning; only JSON lines matter.
            continue;
          }
          handle(message);
        }
      });
    }
    child.on("error", () => finish({ windows: [], error: "codex app-server could not be started" }));
    child.on("exit", () => finish({ windows: [], error: "codex app-server ended without an answer" }));

    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "operad-usage", title: "operad usage", version: "0" } },
    });
  });
}

export const codex: Source = {
  id: "codex",
  title: "Codex",
  available: (env) => Promise.resolve(commandExists(env.codexCommand)),
  read: (env) => askAppServer(env.codexCommand, env.timeoutMs),
};
