// A person who uses only the desktop app has no command line, so no guide
// operad ships tells them to run an `operad` command (ADR 0010 D7).

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGES = join(import.meta.dir, "../..");

/** Every `SKILL.md` under a folder, but for the fixtures of tests and what is installed. */
function guidesUnder(folder: string): string[] {
  return readdirSync(join(PACKAGES, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "test" ? [] : guidesUnder(path);
    }
    return entry.name === "SKILL.md" && existsSync(join(PACKAGES, path)) ? [path] : [];
  });
}

/**
 * `operad` followed by one of its commands or an action name, also across a
 * wrapped line. "the operad `command` tool" and "operad's dev" are neither.
 */
const COMMAND =
  /(?<![./\w-])operad\s+(?:[a-z-]+:[a-z-]+|(?:act|answer|bot|chat|cron|dev|doctor|history|init|list|mcp|memory|pair|pending|plugin|pool|run|serve|shell|show|telegram|terminal|tui)(?![\w-])|--[a-z-]+)/g;

function commandsIn(text: string): string[] {
  return [...text.matchAll(COMMAND)].map((found) => found[0].replace(/\s+/g, " "));
}

describe("the guides operad ships", () => {
  test("are found", () => {
    expect(guidesUnder("")).toEqual(
      expect.arrayContaining([
        "cli/src/stand-in/claude/SKILL.md",
        "cli/src/stand-in/terminal/SKILL.md",
        "dev/skills/git/SKILL.md",
        "dev/skills/setup/SKILL.md",
        "harness/claude/skills/setup/SKILL.md",
        "harness/codex/skills/setup/SKILL.md",
        "harness/pi/skills/setup/SKILL.md",
        "harness/radian/skills/setup/SKILL.md",
        "memory/skills/memory/SKILL.md",
      ]),
    );
  });

  test("name no operad command", () => {
    const found = guidesUnder("").flatMap((path) =>
      commandsIn(readFileSync(join(PACKAGES, path), "utf8")).map((command) => `${path}: ${command}`),
    );
    expect(found).toEqual([]);
  });

  test("a command is told from the word operad in a sentence", () => {
    expect(commandsIn("ask me to run `operad plugin enable pi`")).toEqual(["operad plugin"]);
    expect(commandsIn("stop it (`operad\n  serve stop`)")).toEqual(["operad serve"]);
    expect(commandsIn("I run `operad bot:login <bot>`")).toEqual(["operad bot:login"]);
    expect(commandsIn("Call the operad `command` tool; operad's dev; ~/.operad run; operad runs it")).toEqual([]);
  });

  test("each setup guide names the form of every agent that has one", () => {
    // The memory skill is no guide: it asks a person nothing.
    for (const path of guidesUnder("").filter((path) => !path.startsWith("memory/"))) {
      const guide = readFileSync(join(PACKAGES, path), "utf8");
      for (const tool of ["AskUserQuestion", "request_user_input", "operad_ask"]) {
        expect({ path, tool, named: guide.includes(tool) }).toEqual({ path, tool, named: true });
      }
    }
  });
});
