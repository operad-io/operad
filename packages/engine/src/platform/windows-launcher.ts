/**
 * The Windows launcher: the first process of a tree. It joins the tree's job
 * before it starts anything, so no child can be born outside it. For a command
 * line and a harness run it speaks the `sh` sentinel's `ready` and `end
 * <status>` lines on stderr and stays until the tree is ended; for a program
 * that owns its own output it writes nothing of its own and exits with it.
 *
 * It is a Bun program of the platform module and is started by `windows-run.ts`;
 * nothing imports it for its side effects.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { constants as osConstants } from "node:os";
import {
  ignoreConsoleEvents,
  realJobKernel,
  type JobKernel,
} from "./job-object.ts";

function signalNumber(signal: NodeJS.Signals | null): number {
  if (signal === null) return 1;
  return osConstants.signals[signal] ?? 1;
}

function statusOf(code: number | null, signal: NodeJS.Signals | null): number {
  return code ?? 128 + signalNumber(signal);
}

function stay(): void {
  setInterval(() => undefined, 60_000);
}

function watchOwner(kernel: JobKernel, owner: number): void {
  if (owner <= 0) return;
  setInterval(() => {
    if (kernel.isProcessLive(owner)) return;
    if (!kernel.taskkillTree(process.pid)) process.exit(1);
  }, 1_000);
}

function joinJob(kernel: JobKernel, name: string): boolean {
  if (name === "") return false;
  try {
    const job = kernel.open(name);
    if (job === undefined) return false;
    try {
      kernel.assign(job, process.pid);
    } finally {
      kernel.close(job);
    }
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const [name = "", mode = "line", ownerText = "0"] = process.argv.slice(2);
  let payload = process.argv.slice(5);
  if (payload[0] === "fallback") payload = payload.slice(1);
  const owner = Number(ownerText);
  const kernel = realJobKernel();
  ignoreConsoleEvents();
  const joined = joinJob(kernel, name);
  // Even without a job the program runs (ADR 0041 D12). The owner still ends
  // the launcher by its pid, and the launcher ends itself when the owner is gone.
  if (!joined) watchOwner(kernel, owner);

  const writeControl = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };

  if (mode === "plain") {
    const [program, ...args] = payload;
    if (program === undefined) throw new Error("the launcher has no program");
    const child = spawn(program, args, {
      stdio: ["inherit", "inherit", "inherit"],
      windowsHide: true,
    });
    child.once("exit", (code, signal) => process.exit(statusOf(code, signal)));
    child.once("error", () => process.exit(127));
    return;
  }

  if (mode === "line") {
    const [shell, line] = payload;
    if (shell === undefined || line === undefined) throw new Error("the launcher has no line");
    writeControl("ready");
    const child = spawn(shell, ["-c", line], {
      // A line's standard error goes to its standard output; the control pipe
      // on the launcher's stderr stays the sentinel's.
      stdio: ["ignore", "inherit", 1],
      windowsHide: true,
    });
    child.once("exit", (code, signal) => {
      writeControl(`end ${statusOf(code, signal)}`);
      stay();
    });
    child.once("error", () => {
      writeControl("end 127");
      stay();
    });
    return;
  }

  const [errorPath, program, ...args] = payload;
  if (errorPath === undefined || program === undefined) {
    throw new Error("the launcher has no harness program");
  }
  writeControl("ready");
  const errorFile = openSync(errorPath, "w");
  let child: ChildProcess;
  try {
    child = spawn(program, args, {
      stdio: ["inherit", "inherit", errorFile],
      windowsHide: true,
    });
  } finally {
    closeSync(errorFile);
  }
  child.once("exit", (code, signal) => {
    writeControl(`end ${statusOf(code, signal)}`);
    stay();
  });
  child.once("error", () => {
    writeControl("end 127");
    stay();
  });
}

if (import.meta.main) main();
