import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeHome } from "@operad-io/engine/testing";
import { main, type CliIo } from "../src/main.ts";
import { readPipedInput } from "../src/stdin.ts";
import { cleanupTempRoots } from "../../engine/test/plugin/support.ts";

afterAll(cleanupTempRoots);

const CLI_ENTRY = fileURLToPath(new URL("../bin/operad.ts", import.meta.url));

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

  test("memory search finds by the text of a query given as JSON on stdin", async () => {
    const memory = fileURLToPath(new URL("../../memory/src/index.ts", import.meta.url));
    const { home } = await makeHome({ plugins: [memory] });
    mkdirSync(join(home, "wiki"), { recursive: true });
    writeFileSync(join(home, "wiki", "flags.md"), "# Flags\n\nPass --limit 3 to cap results.\n");
    const output = capture('{"query":"--limit 3","scope":"wiki","limit":8}');
    expect(await main(["memory", "search"], { home, io: output.io })).toBe(0);
    expect(output.text()).toContain("wiki:flags.md");
  });

  test("a stream that stays silent is no input and is released", async () => {
    let destroyed = false;
    const silent = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<string>>(() => undefined),
      }),
      destroy: () => {
        destroyed = true;
      },
    };
    expect(await readPipedInput(silent, Promise.resolve())).toBeUndefined();
    expect(destroyed).toBe(true);
  });

  test("a stream is read to its end, and an empty one is no input", async () => {
    async function* chunks(): AsyncGenerator<string> {
      yield "one ";
      yield "two";
    }
    async function* empty(): AsyncGenerator<string> {}
    const never = new Promise<void>(() => undefined);
    expect(await readPipedInput(chunks(), never)).toBe("one two");
    expect(await readPipedInput(empty(), never)).toBeUndefined();
  });

  async function spawned(
    home: string,
    stdin: "pipe" | "ignore" | Blob,
  ): Promise<unknown> {
    const child = Bun.spawn([process.execPath, CLI_ENTRY, "echo", "takes"], {
      env: { ...process.env, OPERAD_HOME: home },
      stdin,
      stdout: "pipe",
      stderr: "inherit",
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return JSON.parse(out);
  }

  test("the real command reads a pipe, and ends on an empty or a silent one", async () => {
    const home = await echoHome();
    expect(await spawned(home, new Blob(['{"a":1}']))).toEqual({ input: '{"a":1}' });
    expect(await spawned(home, "ignore")).toEqual({ input: null });
    // The pipe is left open with nothing written: the command still ends.
    expect(await spawned(home, "pipe")).toEqual({ input: null });
  });
});
