/**
 * Processes that must outlive the one that starts them (ADR 0041 D10). Windows
 * ties an ordinary child's life to its parent's, so a run's process, a
 * replacement `serve`, a serve a client starts and a kept worker are started
 * detached and with no console window there. On macOS and Linux a detached
 * child would leave the caller's process group, which nothing asked to change,
 * so the same call keeps the old options there.
 */

import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";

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
}

/**
 * Starts a process that must outlive this one and unrefs it. The caller owns
 * the stdio entries it names, so they must stay open until the child has them.
 */
export function startDetachedProcess(options: DetachedProcessOptions): ChildProcess {
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
    ...detachedStartOptions(options.platform),
  });
  child.unref();
  return child;
}
