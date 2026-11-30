import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("dev's git runs no configured file monitor, external diff or text conversion", async () => {
  const root = await mkdtemp(join(tmpdir(), "dev-git-commands-"));
  roots.push(root);
  const repository = join(root, "repo");
  const marker = join(root, "ran");
  const script = join(root, "run");
  writeFileSync(script, `#!/bin/sh\necho ran >> "${marker}"\n`);
  chmodSync(script, 0o755);
  expect(git(root, ["init", "-q", repository]).ok).toBe(true);
  writeFileSync(join(repository, "a.txt"), "one\n");
  writeFileSync(join(repository, ".gitattributes"), "*.txt diff=mark\n");
  expect(git(repository, ["add", "-A"]).ok).toBe(true);
  for (const key of ["core.fsmonitor", "diff.external", "diff.mark.textconv"]) {
    expect(git(repository, ["config", key, script]).ok).toBe(true);
  }
  writeFileSync(join(repository, "a.txt"), "two\n");
  expect(git(repository, ["status", "--porcelain"]).ok).toBe(true);
  expect(git(repository, ["diff"]).out).toContain("+two");
  expect(existsSync(marker)).toBe(false);
  // The settings do run for a git that turns nothing off.
  Bun.spawnSync({ cmd: ["git", "-C", repository, "status", "--porcelain"], stdout: "pipe", stderr: "pipe" });
  expect(existsSync(marker)).toBe(true);
});
