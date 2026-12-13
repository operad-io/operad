import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tempRoot, cleanupTempRoots } from "../../process/test/support.ts";
import { grokDenyRules, grokGlobalArgs, grokRunEnv, grokRunsUnasked } from "../src/settings.ts";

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

  test("a denied command Grok runs without asking becomes a rule, and one it asks about does not", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ denyCommands: ["cat", "make test", "sudo"] }, root);
    expect(rules).toContain("Bash(cat)");
    expect(rules).not.toContain("Bash(make test)");
    expect(rules).not.toContain("Bash(sudo)");
  });

  test("Grok's own unprompted commands are recognised: mkdir, touch and git branch", async () => {
    const root = await tempRoot();
    expect(grokRunsUnasked("mkdir out")).toBe(true);
    expect(grokRunsUnasked("touch notes.txt")).toBe(true);
    expect(grokRunsUnasked("git branch -D topic")).toBe(true);
    expect(grokRunsUnasked("git branch")).toBe(true);
    expect(grokRunsUnasked("make test")).toBe(false);
    expect(grokRunsUnasked("git commit -m x")).toBe(false);
    const rules = await grokDenyRules({ denyCommands: ["touch a", "mkdir out", "git branch -D topic", "make test"] }, root);
    expect(rules).toContain("Bash(touch a)");
    expect(rules).toContain("Bash(mkdir out)");
    expect(rules).toContain("Bash(git branch -D topic)");
    expect(rules).not.toContain("Bash(make test)");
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
