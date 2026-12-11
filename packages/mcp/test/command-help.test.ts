/**
 * The `command` tool answers a verb it does not know with the plugin's verbs and
 * their usage, so an agent need not guess (ADR 0013 D6).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMcpTools, type ToolResult } from "../src/index.ts";
import { openSession } from "./session.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function called(plugin: string, verb: string, args: readonly string[] = [], caller?: string): Promise<ToolResult> {
  const root = mkdtempSync(join(tmpdir(), "mcp-help-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const module = join(root, "who.ts");
  writeFileSync(
    module,
    'const ran = () => { throw new Error("ran"); };\nexport default { operadPlugin: 1, name: "who", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", agentMayRun: true, run: ran }, { name: "rename", args: "<id> edit [--name <name>]", agentMayRun: true, run: ran }, { name: "close", args: "<id>", run: ran }, { name: "change", args: "add (--a | --b) | edit <id> | remove <id>", agentMayRun: true, run: ran }] };\n',
  );
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { who: { module } },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const tools = await openMcpTools({ home, ...(caller === undefined ? {} : { caller }) });
  try {
    return await tools.call("command", { plugin, verb, args: [...args] });
  } finally {
    await tools.close();
  }
}

test("the stdio server reads config.json again when it changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mcp-stdio-reload-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const module = join(root, "later.ts");
  writeFileSync(module, 'export default { operadPlugin: 1, name: "later", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", run: () => "here" }] };\n');
  const store = { backend: "sqlite", path: join(root, "store", "log.sqlite") };
  writeFileSync(join(home, "config.json"), JSON.stringify({ plugins: {}, store }));
  const textOf = (response: Record<string, unknown>): string => {
    const result = response.result;
    const content = typeof result === "object" && result !== null && "content" in result ? result.content : undefined;
    const first = Array.isArray(content) ? (content[0] as { text?: unknown } | undefined) : undefined;
    return typeof first?.text === "string" ? first.text : "";
  };
  const session = openSession(home);
  try {
    const before = textOf(await session.request(1, "tools/call", { name: "command", arguments: { plugin: "later", verb: "help" } }));
    expect(before).not.toContain("later ami");
    writeFileSync(join(home, "config.json"), JSON.stringify({ plugins: { later: { module } }, store }));
    const after = textOf(await session.request(2, "tools/call", { name: "command", arguments: { plugin: "later", verb: "help" } }));
    expect(after).toContain("later ami");
  } finally {
    await session.close();
  }
});

const PAGE = "Read operad-docs:index.md with the `read` tool.";
const VERBS = `the verbs of plugin "who":\n- who ami\n- who rename <id> edit [--name <name>]\n- who close <id>\n- who change add (--a | --b)\n- who change edit <id>\n- who change remove <id>\n${PAGE}`;

test("the tools read config.json again when it changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mcp-reload-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const module = join(root, "later.ts");
  writeFileSync(module, 'export default { operadPlugin: 1, name: "later", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", run: () => "here" }] };\n');
  const store = { backend: "sqlite", path: join(root, "store", "log.sqlite") };
  writeFileSync(join(home, "config.json"), JSON.stringify({ plugins: {}, store }));
  const tools = await openMcpTools({ home });
  try {
    const before = await tools.call("command", { plugin: "later", verb: "help" });
    expect(before.content[0]?.text).not.toContain("later ami");
    writeFileSync(join(home, "config.json"), JSON.stringify({ plugins: { later: { module } }, store }));
    const after = await tools.call("command", { plugin: "later", verb: "help" });
    expect(after.isError).toBeUndefined();
    expect(after.content[0]?.text).toContain("later ami");
  } finally {
    await tools.close();
  }
});

describe("the `command` tool and a verb it does not know", () => {
  test("is refused with the plugin's verbs, each with its usage", async () => {
    const result = await called("who", "routine");
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(`no loaded plugin "who" declares the verb "routine"\n${VERBS}`);
  });

  test("`help`, `--help` and `-h` answer the verbs without an error", async () => {
    for (const verb of ["help", "--help", "-h"]) {
      const result = await called("who", verb);
      expect(result.isError).toBeUndefined();
      expect(result.content[0]?.text).toBe(`${VERBS}\n`);
    }
  });

  test("`--help` as a declared verb's only argument answers its usage and runs nothing", async () => {
    const result = await called("who", "rename", ["--help"]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(`usage:\n- who rename <id> edit [--name <name>]\n${PAGE}\n`);
    // With another argument the command runs as typed.
    expect((await called("who", "rename", ["x", "--help"])).content[0]?.text).toContain("ran");
  });

  test("a verb's help lists each subcommand on its own line", async () => {
    const result = await called("who", "change", ["--help"]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(
      `usage:\n- who change add (--a | --b)\n- who change edit <id>\n- who change remove <id>\n${PAGE}\n`,
    );
  });

  test("a caller bound to a chat still gets the usage of a closed command", async () => {
    const result = await called("who", "close", ["--help"], "chat:C-0001");
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain("- who close <id>");
  });

  test("of a plugin that is not loaded names the plugins that declare verbs", async () => {
    const result = await called("routine", "edit");
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('no verbs for plugin "routine"; the plugins that declare verbs are: who');
  });
});
