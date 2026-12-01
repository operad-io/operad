/**
 * The `command` tool answers a verb it does not know with the plugin's verbs and
 * their usage, so an agent need not guess (ADR 0013 D6).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMcpTools, type ToolResult } from "../src/index.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function called(plugin: string, verb: string, args: readonly string[] = []): Promise<ToolResult> {
  const root = mkdtempSync(join(tmpdir(), "mcp-help-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const module = join(root, "who.ts");
  writeFileSync(
    module,
    'const ran = () => { throw new Error("ran"); };\nexport default { operadPlugin: 1, name: "who", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", agentMayRun: true, run: ran }, { name: "rename", args: "<id> edit [--name <name>]", agentMayRun: true, run: ran }] };\n',
  );
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { who: { module } },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const tools = await openMcpTools({ home });
  try {
    return await tools.call("command", { plugin, verb, args: [...args] });
  } finally {
    await tools.close();
  }
}

const PAGE = "Read operad-docs:index.md with the `read` tool.";
const VERBS = `the verbs of plugin "who":\n- who ami\n- who rename <id> edit [--name <name>]\n${PAGE}`;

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

  test("of a plugin that is not loaded names the plugins that declare verbs", async () => {
    const result = await called("routine", "edit");
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('no verbs for plugin "routine"; the plugins that declare verbs are: who');
  });
});
