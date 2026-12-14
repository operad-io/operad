import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tempRoot, cleanupTempRoots } from "../../process/test/support.ts";
import { defaultAccess } from "@operad-io/access-match";
import { grokDenyRules, grokGlobalArgs, grokRunEnv } from "../src/settings.ts";

afterAll(cleanupTempRoots);

/**
 * Grok's own rule matching: a pattern with no `*` is a character-for-character
 * prefix and has no word boundary; one with a `*` is a glob over the whole
 * command.
 */
function group(rules: readonly string[], name: string): string[] {
  const found: string[] = [];
  for (const rule of rules) {
    const match = new RegExp(`^${name}\\((.*)\\)$`).exec(rule);
    if (match?.[1] !== undefined) found.push(match[1]);
  }
  return found;
}

function grokDenies(rules: readonly string[], command: string): boolean {
  return group(rules, "Bash").some((pattern) => {
    if (!pattern.includes("*")) return command.startsWith(pattern);
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`).test(command);
  });
}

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
    for (const pattern of ["sudo *", "git *push*--force*", "launchctl *", "pkill *"]) {
      expect(group(rules, "Bash")).toContain(pattern);
    }
    // Grok's rules refuse the commands the profile denies, wherever the flag is.
    expect(grokDenies(rules, "sudo rm -rf /")).toBe(true);
    expect(grokDenies(rules, "git push origin main --force")).toBe(true);
    expect(grokDenies(rules, "launchctl unload a")).toBe(true);
    expect(grokDenies(rules, "pkill -9 node")).toBe(true);
    // And they refuse no more than the profile: `Bash(su)` would match every
    // command starting `su`, and `rm -rf /` must not catch `rm -rf /tmp/build`.
    expect(grokDenies(rules, "supabase status")).toBe(false);
    expect(grokDenies(rules, "rm -rf /tmp/build")).toBe(false);
    // A rule Grok's own rule text cannot hold is left out, not written wrongly.
    expect(rules.some((rule) => rule.startsWith("Bash(curl"))).toBe(false);
  });

  test("a denied command Grok would run without asking is a rule too", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules(
      { level: "full", denyCommands: ["touch", "mkdir out", "git branch -D topic"] },
      root,
    );
    expect(grokDenies(rules, "touch x")).toBe(true);
    expect(grokDenies(rules, "mkdir out")).toBe(true);
    expect(grokDenies(rules, "git branch -D topic")).toBe(true);
  });

  test("below full, a write Grok runs without asking is refused by a rule", async () => {
    const root = await tempRoot();
    for (const level of ["plan", "ask", "edits"] as const) {
      const rules = await grokDenyRules({ level }, root);
      expect({ level, git: grokDenies(rules, "git branch -D topic") }).toEqual({ level, git: true });
      expect({ level, mkdir: grokDenies(rules, "mkdir out") }).toEqual({ level, mkdir: true });
      expect({ level, touch: grokDenies(rules, "touch notes.txt") }).toEqual({ level, touch: true });
      // A read of the branch list is not a write, and the rule leaves it alone.
      expect({ level, list: grokDenies(rules, "git branch --show-current") }).toEqual({ level, list: false });
      expect({ level, all: grokDenies(rules, "git branch -a") }).toEqual({ level, all: false });
      expect({ level, push: grokDenies(rules, "git push origin my-branch") }).toEqual({ level, push: false });
      expect({ level, commit: grokDenies(rules, 'git commit -m "fix branch name"') }).toEqual({
        level,
        commit: false,
      });
      // A listing and its long flags are reads the profile allows.
      expect({ level, merged: grokDenies(rules, "git branch --merged") }).toEqual({ level, merged: false });
      // Every spelling of a delete is refused, wherever the flag sits.
      for (const command of [
        "git branch -r -d origin/old",
        "git branch -q -D topic",
        "git branch -rD origin/x",
        "git branch --quiet --delete t",
      ]) {
        expect({ level, command, denied: grokDenies(rules, command) }).toEqual({ level, command, denied: true });
      }
      // A rename and a copy are writes too.
      expect({ level, rename: grokDenies(rules, "git branch -m new-name") }).toEqual({ level, rename: true });
      expect({ level, copy: grokDenies(rules, "git branch --copy other") }).toEqual({ level, copy: true });
    }
    const readOnly = await grokDenyRules({ readOnly: true }, root);
    expect(grokDenies(readOnly, "git branch -D topic")).toBe(true);
    // At full the profile asks about none of them, so no rule refuses them.
    expect(await grokDenyRules({ level: "full" }, root)).toEqual([]);
  });

  test("a one-word deny refuses the bare command too", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ level: "full", denyCommands: ["reboot", "shutdown", "killall"] }, root);
    for (const command of ["reboot", "shutdown", "killall"]) {
      expect({ command, denied: grokDenies(rules, command) }).toEqual({ command, denied: true });
    }
    expect(grokDenies(rules, "reboot --force")).toBe(true);
    // A program whose name starts the denied one is left alone where a prefix
    // rule would refuse it: `su` is written with its arguments alone.
    expect(grokDenies(rules, "supabase status")).toBe(false);
    const letters = await grokDenyRules({ level: "full", denyCommands: ["su"] }, root);
    expect(grokDenies(letters, "supabase status")).toBe(false);
    expect(grokDenies(letters, "sum /dev/null")).toBe(false);
    expect(grokDenies(letters, "su - root")).toBe(true);
  });

  test("a rule inside a pipeline or a whole-path word is left out, not written wrongly", async () => {
    const root = await tempRoot();
    const rules = await grokDenyRules({ denyCommands: ["curl … | sh", "rm -rf /", "rm -rf ~"] }, root);
    expect(group(rules, "Bash")).toEqual([]);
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
