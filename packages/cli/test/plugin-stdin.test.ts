import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnPty } from "@operad-io/engine/platform";
import { makeHome } from "@operad-io/engine/testing";
import { main, type CliIo } from "../src/main.ts";
import { readPipedInput } from "../src/stdin.ts";
import { cleanupTempRoots } from "../../engine/test/plugin/support.ts";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../bin/operad.ts", import.meta.url));
const MEMORY = fileURLToPath(new URL("../../memory/src/index.ts", import.meta.url));
const CHAT = fileURLToPath(new URL("../../chat/src/index.ts", import.meta.url));
const BOT = fileURLToPath(new URL("../../bot/src/index.ts", import.meta.url));

/** A plugin whose commands answer with the input they were given. */
const ECHO = `
const run = (ctx) => JSON.stringify({ input: ctx.input ?? null });
export default {
  operadPlugin: 1,
  name: "echo",
  version: "1.0.0",
  kind: "domain",
  commands: [
    { name: "takes", args: "", stdin: true, run },
    { name: "none", args: "", run },
    { name: "bare", args: "[word]", stdin: (argv) => argv.length === 0, run },
  ],
};
`;

async function echoHome(): Promise<string> {
  const root = (await makeHome({ plugins: [] })).home;
  const path = join(root, "echo.ts");
  writeFileSync(path, ECHO);
  return (await makeHome({ plugins: [path] })).home;
}

/** An injected io whose stdin is `input`; undefined is a terminal's. */
function capture(input: string | undefined): { io: CliIo; text(): string; reads(): number } {
  let out = "";
  let reads = 0;
  const write = (text: string): void => {
    out += text;
  };
  return {
    io: {
      write,
      error: write,
      readInput: async () => {
        reads += 1;
        return input;
      },
    },
    text: () => out,
    reads: () => reads,
  };
}

/** A home whose wiki holds one note, with the memory plugin. */
async function memoryHome(): Promise<string> {
  const { home } = await makeHome({ plugins: [MEMORY] });
  mkdirSync(join(home, "wiki"), { recursive: true });
  writeFileSync(join(home, "wiki", "flags.md"), "# Flags\n\nPass --limit 3 to cap results.\n");
  return home;
}

describe("stdin of a plugin command", () => {
  test("a command that takes stdin receives it as its input", async () => {
    const home = await echoHome();
    const output = capture('{"a":1}');
    expect(await main(["echo", "takes"], { home, io: output.io })).toBe(0);
    expect(JSON.parse(output.text())).toEqual({ input: '{"a":1}' });
  });

  test("a terminal stdin gives no input", async () => {
    const home = await echoHome();
    const output = capture(undefined);
    expect(await main(["echo", "takes"], { home, io: output.io })).toBe(0);
    expect(JSON.parse(output.text())).toEqual({ input: null });
  });

  test("stdin is not read for a command that takes none", async () => {
    const home = await echoHome();
    const output = capture("text");
    expect(await main(["echo", "none"], { home, io: output.io })).toBe(0);
    expect(JSON.parse(output.text())).toEqual({ input: null });
    expect(output.reads()).toBe(0);
  });

  test("a command that decides by its arguments reads stdin only when they ask for it", async () => {
    const home = await echoHome();
    const bare = capture("text");
    expect(await main(["echo", "bare"], { home, io: bare.io })).toBe(0);
    expect(JSON.parse(bare.text())).toEqual({ input: "text" });
    const worded = capture("text");
    expect(await main(["echo", "bare", "word"], { home, io: worded.io })).toBe(0);
    expect(JSON.parse(worded.text())).toEqual({ input: null });
    expect(worded.reads()).toBe(0);
  });

  test("memory search and read leave stdin unread when the command line has the arguments", async () => {
    const home = await memoryHome();
    for (const argv of [["memory", "search", "limit"], ["memory", "read", "wiki:flags.md"]]) {
      const output = capture('{"query":"nothing","id":"wiki:none.md"}');
      expect(await main(argv, { home, io: output.io })).toBe(0);
      expect(output.text()).toContain("wiki:flags.md");
      expect(output.reads()).toBe(0);
    }
  });

  test("memory search finds by the text of a query given as JSON on stdin", async () => {
    const home = await memoryHome();
    const output = capture('{"query":"--limit 3","scope":"wiki","limit":8}');
    expect(await main(["memory", "search"], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain("wiki:flags.md");
  });

  test("memory read takes the document id from JSON on stdin", async () => {
    const home = await memoryHome();
    const output = capture('{"id":"wiki:flags.md","from":3,"to":3}');
    expect(await main(["memory", "read"], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain("Pass --limit 3 to cap results.");
  });

  test("bot setting takes the change from stdin", async () => {
    const { home } = await makeHome({ plugins: [CHAT, BOT] });
    const output = capture('{"speaker":"Nova"}');
    expect(await main(["bot", "setting", "default"], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain("proposed");
  });

  test("bot skill takes the SKILL.md from stdin", async () => {
    const { home } = await makeHome({ plugins: [CHAT, BOT] });
    const output = capture('{"skill_md":"---\\nname: brain\\n---\\nWrite notes.\\n"}');
    expect(await main(["bot", "skill", "default", "brain"], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain('proposed skill "brain"');
  });

  test("bot skill --from leaves stdin unread", async () => {
    const { home } = await makeHome({ plugins: [CHAT, BOT] });
    const from = join(home, "brain");
    mkdirSync(from);
    writeFileSync(join(from, "SKILL.md"), "---\nname: brain\n---\nWrite notes.\n");
    const output = capture("text");
    expect(await main(["bot", "skill", "default", "brain", "--from", from], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain('proposed skill "brain"');
    expect(output.reads()).toBe(0);
  });

  test("bot mcp takes a pasted entry from stdin, and reads none when given a command", async () => {
    const { home } = await makeHome({ plugins: [CHAT, BOT] });
    const pasted = capture('{"url":"https://example.com/mcp"}');
    expect(await main(["bot", "mcp", "default", "notes"], { home, io: pasted.io })).toBe(1);
    expect(pasted.text()).toContain("remote server");
    const worded = capture("text");
    expect(await main(["bot", "mcp", "default", "notes", "no-such-program-t0870"], { home, io: worded.io })).toBe(1);
    expect(worded.reads()).toBe(0);
  });

  test("bot setup-dev and setup-git take their proposal from stdin", async () => {
    const { home } = await makeHome({ plugins: [CHAT, BOT] });
    for (const verb of ["setup-dev", "setup-git"]) {
      const output = capture("not json");
      expect(await main(["bot", verb, "default", home], { home, io: output.io })).toBe(1);
      expect(output.reads()).toBe(1);
      expect(output.text()).toContain("JSON");
    }
  });

  test("a stream that stays silent is no input and is released", async () => {
    let destroyed = false;
    let told = 0;
    const silent = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<string>>(() => undefined),
      }),
      destroy: () => {
        destroyed = true;
      },
    };
    expect(await readPipedInput(silent, Promise.resolve(), () => (told += 1))).toBeUndefined();
    expect(told).toBe(1);
    expect(destroyed).toBe(true);
  });

  test("a stream is read to its end, and an empty one is no input", async () => {
    async function* chunks(): AsyncGenerator<string> {
      yield "one ";
      yield "two";
    }
    async function* empty(): AsyncGenerator<string> {}
    const never = new Promise<void>(() => undefined);
    let told = 0;
    const tell = (): void => {
      told += 1;
    };
    expect(await readPipedInput(chunks(), never, tell)).toBe("one two");
    expect(await readPipedInput(empty(), never, tell)).toBeUndefined();
    expect(told).toBe(0);
  });

  async function spawned(
    home: string,
    stdin: "pipe" | "ignore" | Blob,
  ): Promise<{ readonly value: unknown; readonly err: string }> {
    const child = Bun.spawn([process.execPath, CLI_ENTRY, "echo", "takes"], {
      env: { ...process.env, OPERAD_HOME: home },
      stdin,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(await child.exited).toBe(0);
    return { value: JSON.parse(out), err };
  }

  test("the real command reads nothing from a terminal", async () => {
    const home = await echoHome();
    let seen = "";
    let answered = (_line: string): void => undefined;
    const answer = new Promise<string>((resolve) => {
      answered = resolve;
    });
    const pty = spawnPty({
      argv: [process.execPath, CLI_ENTRY, "echo", "takes"],
      cwd: home,
      env: { OPERAD_HOME: home },
      cols: 80,
      rows: 24,
      onData: (bytes) => {
        seen += Buffer.from(bytes).toString("utf8");
        const line = /(\{"input":.*\})\r?\n/.exec(seen)?.[1];
        if (line !== undefined) answered(line);
      },
    });
    try {
      // A line and an end of input wait in the terminal: a command that read it
      // would answer with that line.
      pty.write("typed\n\u0004");
      expect(JSON.parse(await answer)).toEqual({ input: null });
      expect((await pty.exited).code).toBe(0);
    } finally {
      await pty.kill();
    }
  });

  test("the real command reads a pipe, and ends on an empty or a silent one", async () => {
    const home = await echoHome();
    expect(await spawned(home, new Blob(['{"a":1}']))).toEqual({ value: { input: '{"a":1}' }, err: "" });
    expect(await spawned(home, "ignore")).toEqual({ value: { input: null }, err: "" });
    // The pipe is left open with nothing written: the command still ends, and says why it has no input.
    expect(await spawned(home, "pipe")).toEqual({
      value: { input: null },
      err: "operad: nothing arrived on stdin within 2 seconds; continuing without input\n",
    });
  });
});
