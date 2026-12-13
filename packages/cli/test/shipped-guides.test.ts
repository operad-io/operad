// A person who uses only the desktop app has no command line, so no guide
// operad ships tells them to run an `operad` command, and each setup guide asks
// by choices and checks what was done (ADR 0010 D7).

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KERNEL_VERBS } from "@operad-io/engine";
import terminalStandIn from "../src/stand-in/terminal/plugin.ts";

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

/** The command line's verbs that are not in the kernel's list, and the plugins' names. */
const OTHER_VERBS: readonly string[] = [
  "act", "answer", "dismiss", "help", "running", "start",
  "agy", "bot", "chat", "claude", "codex", "cron", "dev", "memory", "pi", "pool", "radian", "shell", "telegram", "terminal",
  "usage",
];

const VERBS = [...KERNEL_VERBS, ...OTHER_VERBS].join("|");

/**
 * A command: `operad` and a word at the start of a code span, or anywhere
 * `operad` followed by a verb, an action name or a flag, also across a wrapped
 * line. "the operad `command` tool" and "operad's dev" are neither.
 */
const COMMAND = new RegExp(
  [
    "(?<=`)operad\\s+[a-z][\\w:-]*",
    `(?<![./\\w-])operad\\s+(?:[a-z-]+:[a-z-]+|(?:${VERBS})(?![\\w-])|--[a-z-]+)`,
  ].join("|"),
  "g",
);

function commandsIn(text: string): string[] {
  return [...text.matchAll(COMMAND)].map((found) => found[0].replace(/\s+/g, " "));
}

/** The text with every wrapped line joined, so a sentence is found however it wraps. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

/** What the guide of a plugin with a check says: a harness's and the terminal's. */
const CHECKED = {
  "offers Done and rechecks": 'form, with the choices "Done" and "I need help". On "Done", check again',
  "counts the steps at the start": "Start by saying how many steps are missing",
  "checks after each step": "After each step, check again: call the operad `command` tool with plugin `bot`, verb `setup`",
  "says how many steps are left": "Say how many steps are left.",
  "proposes a switch or a setting and waits for the approval":
    'ask me with the form to approve it, with the choices "Done" (I approved it) and "I rejected it". On "Done", check again.',
  "proposes turning the plugin on": "propose turning `",
};

/** A harness's guide also has a setting no client can change, which it proposes. */
const HARNESS = {
  ...CHECKED,
  "proposes the right command setting": "`set` and `command`, and as its input",
};

/** Each setup guide operad ships, with the sentences that carry how it talks. */
const SETUP_GUIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "cli/src/stand-in/claude/SKILL.md": HARNESS,
  "cli/src/stand-in/terminal/SKILL.md": CHECKED,
  "harness/claude/skills/setup/SKILL.md": HARNESS,
  "harness/codex/skills/setup/SKILL.md": HARNESS,
  "harness/agy/skills/setup/SKILL.md": HARNESS,
  "harness/grok/skills/setup/SKILL.md": HARNESS,
  "harness/pi/skills/setup/SKILL.md": HARNESS,
  "harness/radian/skills/setup/SKILL.md": HARNESS,
  "telegram/skills/setup/SKILL.md": {
    ...CHECKED,
    "keeps the token out of the chat": "never ask me for the token or to paste it into a message or into your form",
    "does not make the person look up an id": "Never ask me to look up a user id.",
    "asks for the approval by the form":
      'Ask me to approve it here, with the form and the choices "Done" (I approved it) and "I rejected it".',
  },
  "dev/skills/setup/SKILL.md": {
    "offers Done and rechecks": 'form, with the choices "Done" and "I need help". On "Done", check again.',
    "counts the steps at the start": "Start by saying how many steps are left for me",
    "checks after each step": "After each one, check it and say how many are left.",
    "asks for the approval by the form":
      'Ask me with the form to approve it, with the choices "Done" (I approved it), "Change something" and "I rejected it".',
    "checks the approval": 'On "Done", check: call the operad `command` tool',
    "checks the commit": 'On "Done", check that `git ls-files --error-unmatch .operad/dev.json >/dev/null && git diff --quiet HEAD -- .operad/dev.json` exits 0:'
  },
  "dev/skills/git/SKILL.md": {
    "offers Done and rechecks": 'form, with the choices "Done" and "I need help". On "Done", check again.',
    "counts the steps at the start": "After step 1, say how many steps are missing",
    "checks after each step": "After each, check it and say how many are left.",
    "checks the install": 'Ask with "Done" and "I need help", then run `git --version` again.',
    "asks for the name and email by the form":
      "Ask me with the form which to put on the commits, in one sentence: the first choice, the default, is the computer account's name; the other is my own, which I type into the form.",
    "asks for the approval by the form":
      'ask me with the form to approve it, with the choices "Done" (I approved it), "Change something" and "I rejected it".',
    "checks the approval": 'On "Done", check that `ls -a {target}` shows `.git`',
  },
};

/** Setup Operad Bot asks one form and acts on the answers: it leaves the person no step to check. */
const BOT_GUIDE = "bot/skills/setup/SKILL.md";

describe("the guides operad ships", () => {
  test("are the setup guides checked here and the memory skill, which asks nothing", () => {
    expect(guidesUnder("").sort()).toEqual(
      [...Object.keys(SETUP_GUIDES), BOT_GUIDE, "memory/skills/memory/SKILL.md"].sort(),
    );
  });

  test("Setup Operad Bot asks by the question tool", () => {
    expect(oneLine(readFileSync(join(PACKAGES, BOT_GUIDE), "utf8"))).toContain(
      "Ask everything missing in one form, with your question tool (`operad_ask`, or the one your agent has), and not as text in your reply.",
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
    expect(commandsIn("run `operad settings set pi.command <path>`")).toEqual(["operad settings"]);
    expect(commandsIn("run `operad secret set <name>`")).toEqual(["operad secret"]);
    expect(commandsIn("run `operad something-new`")).toEqual(["operad something-new"]);
    expect(commandsIn("run `operad usage`")).toEqual(["operad usage"]);
    expect(commandsIn("run `operad agy usage`")).toEqual(["operad agy"]);
    expect(commandsIn("Call the operad `command` tool; operad's dev; ~/.operad run; operad runs it")).toEqual([]);
  });

  test("every verb of the command line is a command outside a code span too", () => {
    for (const verb of [...KERNEL_VERBS, "start", "dismiss", "help"]) {
      expect(commandsIn(`then run operad ${verb} yourself`)).toEqual([`operad ${verb}`]);
    }
  });

  test("each setup guide names the form of every agent that has one", () => {
    for (const path of Object.keys(SETUP_GUIDES)) {
      const guide = readFileSync(join(PACKAGES, path), "utf8");
      for (const tool of ["AskUserQuestion", "request_user_input", "operad_ask"]) {
        expect({ path, tool, named: guide.includes(tool) }).toEqual({ path, tool, named: true });
      }
    }
  });
});

describe("the check of terminals whose package is not installed", () => {
  test("says to turn the plugin on again and names no operad command", async () => {
    expect(await terminalStandIn.check?.()).toMatchObject({
      missing: [
        {
          name: "install",
          description:
            "the terminal package is not installed; operad installs it when it starts, or turn the `terminal` plugin on again",
        },
      ],
    });
  });
});

describe("how a setup guide talks to the person", () => {
  for (const [path, sentences] of Object.entries(SETUP_GUIDES)) {
    for (const [behaviour, sentence] of Object.entries(sentences)) {
      test(`${path} ${behaviour}`, () => {
        expect(oneLine(readFileSync(join(PACKAGES, path), "utf8"))).toContain(sentence);
      });
    }
  }
});
