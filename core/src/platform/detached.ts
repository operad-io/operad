/**
 * Processes that must outlive the one that starts them (ADR 0041 D10). Windows
 * ties an ordinary child's life to its parent's, so a run's process, a
 * replacement `serve`, a serve a client starts and a kept worker are started
 * detached and with no console window there. On macOS and Linux a detached
 * child would leave the caller's process group, which nothing asked to change,
 * so the same call keeps the old options there.
 */

import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute } from "node:path";

/** The spawn options that make a process outlive its starter. */
export interface DetachedOptions {
  readonly detached?: true | undefined;
  readonly windowsHide?: true | undefined;
}

/** Detach and hide on Windows only; nothing changes elsewhere. */
export function detachedStartOptions(
  platform: NodeJS.Platform = process.platform,
): DetachedOptions {
  return platform === "win32" ? { detached: true, windowsHide: true } : {};
}

/**
 * A console program started by a process with no console must open no window
 * of its own (ADR 0041 D10). A detached process and every program below it use
 * this; elsewhere it adds nothing.
 */
export function hiddenWindowOptions(
  platform: NodeJS.Platform = process.platform,
): { readonly windowsHide: boolean } {
  return { windowsHide: platform === "win32" };
}

/** A kept worker is detached on every system; Windows also hides its window. */
export function keptWorkerStartOptions(
  platform: NodeJS.Platform = process.platform,
): { readonly detached: true; readonly windowsHide?: true | undefined } {
  return platform === "win32"
    ? { detached: true, windowsHide: true }
    : { detached: true };
}

export interface DetachedProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdio: StdioOptions;
  readonly platform?: NodeJS.Platform | undefined;
  /**
   * Where a failure that comes after the synchronous checks goes. Without it
   * the message is written to this process's error output, since nothing the
   * caller does could be told: a detached start cannot throw into it.
   */
  readonly onError?: ((error: Error) => void) | undefined;
}

/**
 * A path that no longer exists fails a start synchronously, where node's
 * `spawn` would otherwise report it later as an unhandled error event.
 */
function assertStartable(options: DetachedProcessOptions): void {
  const command = options.command;
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    accessSync(command, constants.X_OK);
  }
  if (!statSync(options.cwd).isDirectory()) {
    throw new Error(`the start directory "${options.cwd}" is not a directory`);
  }
}

/**
 * Starts a process that must outlive its starter and unrefs it. The caller owns
 * the stdio entries it names, so they must stay open until the child has them.
 * A start that fails after the preflight is not an unhandled error event: the
 * child is detached, and a failure to start one must not end its starter.
 */
export function startDetachedProcess(options: DetachedProcessOptions): ChildProcess {
  assertStartable(options);
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
    ...detachedStartOptions(options.platform),
  });
  child.once("error", (error) => {
    if (options.onError !== undefined) {
      options.onError(error);
      return;
    }
    console.error(`operad: a process that outlives this one did not start: ${error.message}`);
  });
  child.unref();
  return child;
}
