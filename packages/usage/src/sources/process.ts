/**
 * Runs one command to its end and answers with what it printed. The command is
 * a program and its words, never a line of shell: each word is quoted before
 * the platform's `runLine` starts it in a process group of its own, so a word
 * holding a space or a quote stays one word.
 */

import { findProgram, runLine } from "@operad-io/engine/platform";

/** One word as `sh` reads it back unchanged. */
function shellWord(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** The result of a command that ran: its output, or the reason it gave none. */
export type CommandRun =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly reason: string };

/** Runs `argv` to its end and gives its output; a slow one is stopped. */
export async function runCommand(argv: readonly string[], timeoutMs: number): Promise<CommandRun> {
  const [program, ...args] = argv;
  if (program === undefined) return { ok: false, reason: "the command could not be started" };
  // The same lookup that says a program is there says what to start: the real
  // program behind a Windows shim, with an interpreter before a script entry.
  const found = findProgram(program);
  const words = found === undefined ? [program, ...args] : [...found.argv, ...args];
  const outcome = await runLine({
    line: words.map(shellWord).join(" "),
    cwd: process.cwd(),
    signal: new AbortController().signal,
    timeoutMs,
  });
  if (outcome.spawnError !== undefined) return { ok: false, reason: "the command could not be started" };
  if (outcome.timedOut) return { ok: false, reason: "the command took too long" };
  if (outcome.cancelled) return { ok: false, reason: "the command was stopped" };
  const stdout = outcome.tail.join("\n");
  if (outcome.exitCode !== 0) {
    const first = stdout.trim().split("\n")[0] ?? "";
    const code = outcome.exitCode === null ? "null" : String(outcome.exitCode);
    return { ok: false, reason: first.length > 0 ? first.slice(0, 200) : `the command ended with code ${code}` };
  }
  return { ok: true, stdout };
}

/** Whether a program name is on `PATH`, or a path names a program that can run. */
export function commandExists(command: string): boolean {
  return findProgram(command) !== undefined;
}
