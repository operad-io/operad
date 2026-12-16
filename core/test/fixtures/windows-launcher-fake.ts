/**
 * A stand-in for the Windows launcher, for a test on a system without
 * kernel32. It speaks the same `ready` and `end <status>` control lines and
 * stays alive after the program ends, as the real launcher does.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const [name = "", mode = "line", , noticePath = "", ...rest] = argv;
const fallback = rest[0] === "fallback";
const payload = fallback ? rest.slice(1) : rest;
const record = process.env.FAKE_LAUNCHER_RECORD;
if (record !== undefined) writeFileSync(record, JSON.stringify({ mode, payload }));

function stay(): void {
  setInterval(() => undefined, 60_000);
}

/** A named job that could not be joined says so before the program starts. */
function joinNotice(): void {
  if (name === "" || process.env.FAKE_LAUNCHER_FALLBACK !== "1") return;
  if (mode === "plain") {
    if (noticePath !== "") writeFileSync(noticePath, "fallback\n");
    return;
  }
  process.stderr.write("fallback\n");
}

if (mode === "line") {
  const [shell = "/bin/sh", line = "true"] = payload;
  joinNotice();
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
  joinNotice();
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
} else if (mode === "plain") {
  const [program = "", ...args] = payload;
  joinNotice();
  const child = spawn(program, args, {
    stdio: ["inherit", "inherit", "inherit"],
    windowsHide: true,
  });
  child.once("exit", (code) => process.exit(code ?? 1));
  child.once("error", () => process.exit(127));
} else {
  process.stderr.write("end 2\n");
  stay();
}
