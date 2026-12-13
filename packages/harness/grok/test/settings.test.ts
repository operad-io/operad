import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tempRoot, cleanupTempRoots } from "../../process/test/support.ts";
import { defaultAccess } from "@operad-io/access-match";
import { grokDenyRules, grokGlobalArgs, grokRunEnv } from "../src/settings.ts";

afterAll(cleanupTempRoots);

describe("grok's per-run deny rules", () => {
  test("a denied path denies a write and a read of it and of its subtree", async () => {
    const root = await tempRoot();
    const secret = join(root, "secret.txt");
    const rules = await grokDenyRules({ denyPaths: [secret] }, root);
    expect(rules).toContain(`Edit(${secret})`);
    expect(rules).toContain(`Edit(${secret}/**)`);
    expect(rules).toContain(`Read(${secret})`);
    expect(rules).toContain(`Read(${secret}/**)`);
    expect(rules).toContain(`Grep(${secret})`);
  });

  test("a read path at the denied directory lifts the read denies and keeps the write deny", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    const rules = await grokDenyRules({ denyPaths: [vault], readPaths: [vault] }, root);
    expect(rules).toContain(`Edit(${vault})`);
    expect(rules).toContain(`Edit(${vault}/**)`);
    expect(rules).not.toContain(`Read(${vault})`);
    expect(rules).not.toContain(`Read(${vault}/**)`);
  });

  test("a read path below a denied directory keeps only its own subtree readable", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    const wanted = join(vault, "skills");
    await Bun.write(join(vault, "other", "key.txt"), "secret");
    await Bun.write(join(wanted, "SKILL.md"), "read me");
    const rules = await grokDenyRules({ denyPaths: [vault], readPaths: [wanted] }, root);
    expect(rules).not.toContain(`Read(${wanted})`);
    expect(rules).not.toContain(`Read(${wanted}/**)`);
    const other = join(vault, "other");
    expect(rules).toContain(`Read(${other})`);
    expect(rules).toContain(`Read(${other}/**)`);
    expect(rules).toContain(`Grep(${other}/**)`);
    // The read path's own directory is not denied whole.
    expect(rules).not.toContain(`Read(${vault})`);
  });

  test("two read paths beside each other do not deny each other", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    const first = join(vault, "one");
    const second = join(vault, "two");
    await Bun.write(join(first, "a.txt"), "a");
    await Bun.write(join(second, "b.txt"), "b");
    const rules = await grokDenyRules({ denyPaths: [vault], readPaths: [first, second] }, root);
    expect(rules.some((rule) => rule.startsWith(`Read(${first})`))).toBe(false);
    expect(rules.some((rule) => rule.startsWith(`Read(${second})`))).toBe(false);
  });

  test("a read path inside another read path is readable whole", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    const outer = join(vault, "skills");
    const inner = join(outer, "weather");
    await Bun.write(join(outer, "other", "note.txt"), "kept");
    await Bun.write(join(inner, "SKILL.md"), "read me");
    const rules = await grokDenyRules({ denyPaths: [vault], readPaths: [outer, inner] }, root);
    expect(rules.some((rule) => rule.includes(`${outer}/other`))).toBe(false);
    expect(rules.some((rule) => rule.includes(`${outer})`))).toBe(false);
  });

  test("a read path whose own directory is missing leaves the other one readable", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    const present = join(vault, "present");
    const missing = join(vault, "missing");
    await Bun.write(join(present, "note.txt"), "kept");
    const rules = await grokDenyRules({ denyPaths: [vault], readPaths: [present, missing] }, root);
    expect(rules.some((rule) => rule.startsWith(`Read(${present})`))).toBe(false);
    expect(rules).not.toContain(`Read(${vault}/**)`);
  });

  test("the walk stops when the run was cancelled, keeping the whole deny", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    await Bun.write(join(vault, "other", "key.txt"), "secret");
    const controller = new AbortController();
    controller.abort();
    const rules = await grokDenyRules(
      { denyPaths: [vault], readPaths: [join(vault, "skills")] },
      root,
      { signal: controller.signal },
    );
    expect(rules).toContain(`Read(${vault}/**)`);
  });

  test("the walk is bounded", async () => {
    const root = await tempRoot();
    const vault = join(root, "vault");
    await Bun.write(join(vault, "other", "key.txt"), "secret");
    const rules = await grokDenyRules(
      { denyPaths: [vault], readPaths: [join(vault, "skills")] },
      root,
      { maxDirs: 0 },
    );
    expect(rules).toContain(`Read(${vault}/**)`);
  });

  test("a `.git` part of the default is denied at any depth", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ denyPaths: [".git/config", ".git/hooks"] }, root);
    for (const tool of ["Read", "Edit", "Grep"]) {
      expect(rules).toContain(`${tool}(**/.git/config)`);
      expect(rules).toContain(`${tool}(**/.git/hooks/**)`);
    }
    expect(rules).toContain(`Edit(${join(root, ".git/config")})`);
  });

  test("every denied command is a rule, so a person's own allow rule cannot run it", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules(defaultAccess(), root, {});
    for (const command of ["Bash(sudo)", "Bash(git push --force*)", "Bash(launchctl)", "Bash(pkill)"]) {
      expect(rules).toContain(command);
    }
    // A rule Grok's own rule text cannot hold is left out, not written wrongly.
    expect(rules.some((rule) => rule.startsWith("Bash(curl"))).toBe(false);
    expect(rules.every((rule) => rule === "Bash(sudo)" || !rule.includes("\n"))).toBe(true);
  });

  test("a denied command Grok would run without asking is a rule too", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ denyCommands: ["touch a", "mkdir out", "git branch -D topic"] }, root);
    expect(rules).toContain("Bash(touch a)");
    expect(rules).toContain("Bash(mkdir out)");
    expect(rules).toContain("Bash(git branch -D topic)");
  });

  test("a read-only working directory denies a write there by rule", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ readOnly: true }, root);
    expect(rules).toContain(`Edit(${root})`);
    expect(rules).toContain(`Edit(${root}/**)`);
    const plan = await grokDenyRules({ level: "plan", readOnly: true }, root);
    expect(plan).toContain(`Edit(${root}/**)`);
    // At a level that lets a write in the working directory pass, nothing denies it.
    expect(await grokDenyRules({ level: "edits" }, root)).not.toContain(`Edit(${root}/**)`);
  });

  test("an MCP server the profile does not list is denied by rule below full", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ level: "edits", allowMcp: [] }, root, { mcpServers: ["notes", "operad"] });
    expect(rules).toContain("MCPTool(notes__*)");
    // Operad's own server runs outside the profile.
    expect(rules).not.toContain("MCPTool(operad__*)");
    // At full an unlisted MCP tool does not ask, so nothing is denied.
    expect(await grokDenyRules({ level: "full", allowMcp: [] }, root, { mcpServers: ["notes"] })).not.toContain(
      "MCPTool(notes__*)",
    );
    // A server whose list names one of its tools cannot be expressed, so no rule.
    expect(
      await grokDenyRules({ level: "edits", allowMcp: ["notes.echo"] }, root, { mcpServers: ["notes"] }),
    ).not.toContain("MCPTool(notes__*)");
  });

  test("a path a rule cannot spell is not written as one", async () => {
    const root = await tempRoot();
    const odd = join(root, "a(b).txt");
    const rules = await grokDenyRules({ denyPaths: [odd] }, root);
    expect(rules).toEqual([]);
  });

  test("the run's flags put the mode and the three switches before the deny rules", () => {
    expect(grokGlobalArgs(["Read(/w/x)"])).toEqual([
      "--permission-mode",
      "default",
      "--no-memory",
      "--no-subagents",
      "--deny",
      "Read(/w/x)",
    ]);
    expect(grokGlobalArgs([])).not.toContain("--always-approve");
    expect(grokRunEnv()).toEqual({ DISABLE_TELEMETRY: "1" });
  });
});
