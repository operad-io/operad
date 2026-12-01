/**
 * A stand-in for the Windows launcher, for a test on a system without
 * kernel32. It speaks the same `ready` and `end <status>` control lines and
 * stays alive after the program ends, as the real launcher does.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";

const [, , , mode = "line", , ...rest] = process.argv;
const payload = rest[0] === "fallback" ? rest.slice(1) : rest;

function stay(): void {
  setInterval(() => undefined, 60_000);
}

if (mode === "line") {
  const [shell = "/bin/sh", line = "true"] = payload;
  process.stderr.write("ready\n");
  const child = spawn(shell, ["-c", line], {
    stdio: ["ignore", "inherit", 1],
    windowsHide: true,
  });
  child.once("exit", (code) => {
    process.stderr.write(`end ${code ?? 1}\n`);
    stay();
  });
  child.once("error", () => {
    process.stderr.write("end 127\n");
    stay();
  });
} else if (mode === "harness") {
  const [errorPath = "", program = "", ...args] = payload;
  process.stderr.write("ready\n");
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
  child.once("exit", (code) => {
    process.stderr.write(`end ${code ?? 1}\n`);
    stay();
  });
  child.once("error", () => {
    process.stderr.write("end 127\n");
    stay();
  });
} else {
  process.stderr.write("end 2\n");
  stay();
}
