/**
 * Runs one command to its end and answers with what it printed. The command is
 * a program and its words: each word is quoted before the platform's `runLine`
 * starts it in a process group of its own, so a word holding a space or a quote
 * stays one word. Its stderr goes to a file of its own, so a failure reports
 * the command's first error line even when it also printed ordinary output.
 */

import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const folder = await mkdtemp(join(tmpdir(), "operad-usage-"));
  const output = join(folder, "stdout");
  const errors = join(folder, "stderr");
  const logger = {
    path: output,
    write: async (text: string): Promise<string> => {
      await appendFile(output, text);
      return output;
    },
  };
  try {
    const outcome = await runLine({
      line: `${words.map(shellWord).join(" ")} 2> ${shellWord(errors)}`,
      cwd: process.cwd(),
      signal: new AbortController().signal,
      timeoutMs,
      logger,
    });
    if (outcome.spawnError !== undefined) return { ok: false, reason: "the command could not be started" };
    if (outcome.timedOut) return { ok: false, reason: "the command took too long" };
    if (outcome.cancelled) return { ok: false, reason: "the command was stopped" };
    // The platform's tail is bounded; the logger keeps all that was printed.
    const stdout = await readFile(output, "utf8").catch(() => outcome.tail.join("\n"));
    if (outcome.exitCode !== 0) {
      const stderr = await readFile(errors, "utf8").catch(() => "");
      const first = (stderr.trim().length > 0 ? stderr : stdout).trim().split("\n")[0] ?? "";
      const code = outcome.exitCode === null ? "null" : String(outcome.exitCode);
      return { ok: false, reason: first.length > 0 ? first.slice(0, 200) : `the command ended with code ${code}` };
    }
    return { ok: true, stdout };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Whether a program name is on `PATH`, or a path names a program that can run. */
export function commandExists(command: string): boolean {
  return findProgram(command) !== undefined;
}
