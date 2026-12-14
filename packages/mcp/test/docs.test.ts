/**
 * An agent reads operad's own docs through the `read` tool, and is shown the
 * verbs and the page when it gets a verb wrong (ADR 0030 D22).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { docsDirectory, DOCS_MAX_CHARS, openMcpTools, pluginDocs, readDocs } from "../src/index.ts";

const repository = fileURLToPath(new URL("../../..", import.meta.url));

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "mcp-docs-"));
  roots.push(root);
  return root;
}

/** A home with one plugin that has two verbs and one that has none, and no memory plugin. */
function home(): string {
  const root = scratch();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const verbs = join(root, "bot.ts");
  writeFileSync(
    verbs,
    'export default { operadPlugin: 1, name: "bot", kind: "domain", version: "0.0.0", commands: [{ name: "schedule", args: "<bot> add|edit|remove <name>", run: () => "ran" }, { name: "tidy", args: "", run: () => "ran" }] };\n',
  );
  const quiet = join(root, "quiet.ts");
  writeFileSync(quiet, 'export default { operadPlugin: 1, name: "quiet", kind: "domain", version: "0.0.0" };\n');
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { bot: { module: verbs }, quiet: { module: quiet } },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  return home;
}

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }> {
  const tools = await openMcpTools({ home: home() });
  try {
    const result = await tools.call(name, args);
    return { text: result.content[0]?.text ?? "", error: result.isError === true };
  } finally {
    await tools.close();
  }
}

const page = (name: string): string => readFileSync(join(repository, "docs", name), "utf8");

describe("the read tool and operad's docs", () => {
  test("reads a user page and a plugin page, with no memory plugin loaded", async () => {
    const user = await call("read", { id: "operad-docs:telegram.md" });
    expect(user.error).toBe(false);
    expect(user.text).toContain(page("user/telegram.md").trimEnd());
    const plugin = await call("read", { id: "operad-docs:plugins/define-plugin.md" });
    expect(plugin.error).toBe(false);
    expect(plugin.text).toContain(page("plugins/define-plugin.md").trimEnd());
  });

  test("no page named is the index, and a link as a page writes it names the same page", () => {
    expect(readDocs("operad-docs:").id).toBe("operad-docs:index.md");
    expect(readDocs("operad-docs:../plugins/index.md").id).toBe("operad-docs:plugins/index.md");
    expect(readDocs("operad-docs:./config.md").id).toBe("operad-docs:config.md");
  });

  test("a sibling link on a plugin page names the plugin page, and a repeated heading gets -1", () => {
    const root = scratch();
    mkdirSync(join(root, "user"), { recursive: true });
    mkdirSync(join(root, "plugins"), { recursive: true });
    writeFileSync(join(root, "user", "index.md"), "# User index\n");
    writeFileSync(join(root, "plugins", "index.md"), "# Plugin index\n");
    writeFileSync(join(root, "plugins", "flows.md"), "# Flows\n");
    writeFileSync(join(root, "user", "dup.md"), "# Dup\n\n## Same\n\nfirst\n\n## Same\n\nsecond\n");
    expect(readDocs("operad-docs:flows.md", {}, root).id).toBe("operad-docs:plugins/flows.md");
    expect(readDocs("operad-docs:dup.md#same-1", {}, root).text).toBe("## Same\n\nsecond");
    expect(readDocs("operad-docs:index.md", {}, root).id).toBe("operad-docs:index.md");
  });

  test("a heading gives its section alone, however the heading is capitalised", async () => {
    const section = await call("read", { id: "operad-docs:chats-and-bots.md#Routines" });
    expect(section.error).toBe(false);
    expect(section.text).toContain("\n\n### Routines\n");
    expect(section.text).not.toContain("### Follow-ups\n");
    expect(section.text).not.toContain("### Bot commands\n");
  });

  test("a line range is read as asked", async () => {
    const lines = await call("read", { id: "operad-docs:config.md", from: 3, to: 4 });
    expect(lines.text).toContain("lines 3-4 of ");
    expect(lines.text).toEndWith(`\n\n${page("user/config.md").split("\n").slice(2, 4).join("\n")}\n`);
  });

  test("a long page is cut at the limit and read on from the line it names", () => {
    const first = readDocs("operad-docs:dev.md");
    expect(first.text.length).toBeLessThanOrEqual(DOCS_MAX_CHARS);
    expect(first.next).toBe(first.to + 1);
    const second = readDocs("operad-docs:dev.md", { from: first.next ?? 0 });
    expect(`${first.text}\n${second.text}`).toBe(
      page("user/dev.md").split("\n").slice(0, second.to).join("\n"),
    );
  });

  test("the rest of the install is not readable", async () => {
    for (const id of [
      "operad-docs:../src/tools.ts",
      "operad-docs:../../package.json",
      "operad-docs:../../README.md",
      "operad-docs:plugins/../../AGENTS.md",
      "operad-docs:adr/README.md",
      `operad-docs:${join(repository, "AGENTS.md")}`,
      `file://${join(repository, "AGENTS.md")}`,
      join(repository, "AGENTS.md"),
    ]) {
      const result = await call("read", { id });
      expect({ id, error: result.error }).toEqual({ id, error: true });
      expect(result.text).not.toContain("operad agent instructions");
    }
  });

  test("an unknown page or heading names the ones there are", async () => {
    const missing = await call("read", { id: "operad-docs:routines.md" });
    expect(missing.error).toBe(true);
    expect(missing.text).toContain("operad-docs:chats-and-bots.md");
    const heading = await call("read", { id: "operad-docs:chats-and-bots.md#nothing" });
    expect(heading.error).toBe(true);
    expect(heading.text).toContain("#routines");
  });

  test("an install reads the pages inside the package, a checkout its own docs", () => {
    expect(docsDirectory(join(repository, "packages", "mcp"))).toBe(join(repository, "docs"));
    const installed = join(scratch(), "node_modules", "@operad-io", "mcp");
    cpSync(join(repository, "docs", "user"), join(installed, "docs", "user"), { recursive: true });
    expect(docsDirectory(installed)).toBe(join(installed, "docs"));
    expect(readDocs("operad-docs:telegram.md", {}, docsDirectory(installed)).id).toBe("operad-docs:telegram.md");
    expect(() => readDocs("operad-docs:telegram.md", {}, join(installed, "gone"))).toThrow("not in this install");
  });

  test("packing again removes a page the repository no longer has", () => {
    // A repository of its own, so the script writes nothing into this checkout.
    const root = scratch();
    const packed = join(root, "packages", "mcp");
    mkdirSync(join(packed, "src"), { recursive: true });
    cpSync(join(repository, "packages", "mcp", "src", "docs-pack.ts"), join(packed, "src", "docs-pack.ts"));
    for (const folder of ["user", "plugins"]) {
      mkdirSync(join(root, "docs", folder), { recursive: true });
      writeFileSync(join(root, "docs", folder, "kept.md"), `# Kept ${folder}\n`);
      writeFileSync(join(root, "docs", folder, "renamed.md"), "# Before\n");
    }
    const pack = (): number => Bun.spawnSync({ cmd: [process.execPath, "src/docs-pack.ts"], cwd: packed }).exitCode;
    expect(pack()).toBe(0);
    for (const folder of ["user", "plugins"]) rmSync(join(root, "docs", folder, "renamed.md"));
    expect(pack()).toBe(0);
    expect(readdirSync(packed).filter((name) => name.startsWith(".pack-"))).toEqual([]);
    for (const folder of ["user", "plugins"]) {
      expect(readdirSync(join(packed, "docs", folder))).toEqual(["kept.md"]);
      expect(readFileSync(join(packed, "docs", folder, "kept.md"), "utf8")).toBe(`# Kept ${folder}\n`);
    }
  });

  test("the page named for each plugin operad ships exists", () => {
    const shipped = ["agy", "bot", "chat", "claude", "codex", "dev", "grok", "memory", "pi", "pool", "telegram", "terminal", "usage"];
    for (const plugin of shipped) {
      const address = pluginDocs(plugin);
      expect(address).not.toBe("operad-docs:index.md");
      expect(() => readDocs(address)).not.toThrow();
    }
    expect(pluginDocs("someone-elses")).toBe("operad-docs:index.md");
    expect(pluginDocs("constructor")).toBe("operad-docs:index.md");
    expect(readdirSync(join(repository, "docs", "user"))).toContain("index.md");
  });
});

const BOT_HELP = [
  'the verbs of plugin "bot":',
  "- bot schedule <bot> add|edit|remove <name>",
  "- bot tidy",
  "Read operad-docs:chats-and-bots.md#bot-commands with the `read` tool.",
].join("\n");

describe("a verb the command tool does not know", () => {
  test("is refused with the plugin's verbs and its page", async () => {
    const result = await call("command", { plugin: "bot", verb: "routine" });
    expect(result.error).toBe(true);
    expect(result.text).toBe(`no loaded plugin "bot" declares the verb "routine"\n${BOT_HELP}`);
  });

  test("that is a kernel's name is refused with the same list", async () => {
    const result = await call("command", { plugin: "bot", verb: "list" });
    expect(result.error).toBe(true);
    expect(result.text).toBe(`"list" is a kernel verb; it is not reachable through MCP\n${BOT_HELP}`);
  });

  test("help answers with the same and is no error", async () => {
    const result = await call("command", { plugin: "bot", verb: "help" });
    expect(result).toEqual({ error: false, text: `${BOT_HELP}\n` });
  });

  test("of a plugin without verbs says so", async () => {
    const result = await call("command", { plugin: "quiet", verb: "help" });
    expect(result.text).toBe(
      'no verbs for plugin "quiet"; the plugins that declare verbs are: bot\nRead operad-docs:index.md with the `read` tool.\n',
    );
  });

  test("of no loaded plugin names the plugins that have verbs", async () => {
    const result = await call("command", { plugin: "routine", verb: "add" });
    expect(result.error).toBe(true);
    expect(result.text).toContain('no verbs for plugin "routine"; the plugins that declare verbs are: bot');
    expect(result.text).toContain("operad-docs:index.md");
  });
});
