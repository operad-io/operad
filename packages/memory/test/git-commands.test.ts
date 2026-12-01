import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitChanges } from "../src/commit.ts";
import { ensureRepository, memoryGit, memoryGitStartOptions } from "../src/memory.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A real repository whose own settings try to run commands that leave a marker. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "memory-git-"));
  roots.push(root);
  const directory = join(root, "memory");
  const made = ensureRepository(directory);
  const marker = join(root, "ran");
  /** A script that records its run; it lives outside the repository. */
  const script = (name: string, body = ""): string => {
    const path = join(root, name);
    writeFileSync(path, `#!/bin/sh\necho ${name} >> "${marker}"\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  // The person's git, with nothing turned off: it shows the setting does run.
  const plain = (...args: string[]) => Bun.spawnSync({ cmd: ["git", "-C", directory, ...args], stdout: "pipe", stderr: "pipe" });
  const set = (key: string, value: string): void => {
    expect(plain("config", key, value).exitCode).toBe(0);
  };
  return { root, directory, made, marker, script, plain, set };
}

describe("operad's git calls in a memory directory", () => {
  test("a git process opens no console window on Windows", () => {
    expect(memoryGitStartOptions({}).windowsHide).toBe(true);
  });

  test("a file monitor written into the repository's settings does not run", async () => {
    const r = await repository();
    r.set("core.fsmonitor", r.script("monitor"));
    writeFileSync(join(r.directory, "note.md"), "one\n");
    expect(commitChanges(r.made, r.directory, "memory: one")).toBeDefined();
    expect(existsSync(r.marker)).toBe(false);
    r.plain("status", "--porcelain");
    expect(existsSync(r.marker)).toBe(true);
  });

  test("a hook does not run, in the hooks directory or in one the settings name", async () => {
    const r = await repository();
    r.script("memory/.git/hooks/post-commit");
    writeFileSync(join(r.directory, "note.md"), "one\n");
    commitChanges(r.made, r.directory, "memory: one");
    r.script("post-commit");
    r.set("core.hooksPath", r.root);
    writeFileSync(join(r.directory, "note.md"), "two\n");
    commitChanges(r.made, r.directory, "memory: two");
    expect(existsSync(r.marker)).toBe(false);
  });

  test("an external diff and a text conversion do not run", async () => {
    const r = await repository();
    writeFileSync(join(r.directory, "note.md"), "one\n");
    commitChanges(r.made, r.directory, "memory: one");
    writeFileSync(join(r.directory, ".gitattributes"), "*.md diff=mark\n");
    r.set("diff.external", r.script("external"));
    r.set("diff.mark.textconv", r.script("textconv", 'cat "$1"'));
    writeFileSync(join(r.directory, "note.md"), "two\n");
    expect(memoryGit(r.directory, ["diff"]).out).toContain("+two");
    expect(existsSync(r.marker)).toBe(false);
  });

  test("a filter of the repository's own settings does not run, and its file is not stored unfiltered", async () => {
    const r = await repository();
    writeFileSync(join(r.directory, ".gitattributes"), "*.md filter=mark=x\n");
    r.set("filter.mark=x.clean", r.script("clean", "cat"));
    writeFileSync(join(r.directory, "note.md"), "secret\n");
    expect(() => commitChanges(r.made, r.directory, "memory: one")).toThrow(/filter/);
    expect(existsSync(r.marker)).toBe(false);
    expect(memoryGit(r.directory, ["ls-files", "--", "note.md"]).out).toBe("");
  });
});
