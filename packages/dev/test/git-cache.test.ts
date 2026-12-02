/**
 * Git answers that only read refs or configuration are kept until the files
 * they read change. Work-tree queries are never kept: a file can change with no
 * ref moving.
 */

import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { gitOrThrow } from "./git-support.ts";
import { cleanupTempRoots, makeGitRepository, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

interface Counter {
  readonly env: NodeJS.ProcessEnv;
  calls(): number;
}

/** A `git` first on PATH that counts each run and then calls the real git. */
async function countingGit(root: string): Promise<Counter> {
  const real = Bun.which("git");
  if (real === undefined) throw new Error("git is not on PATH");
  const bin = join(root, "counting-git");
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "log");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nprintf x >> '${log}'\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    calls: () => readFileSync(log, "utf8").length,
  };
}

test("a reference answer is reused until HEAD moves", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const counter = await countingGit(root);
  const first = git(path, ["rev-parse", "HEAD"], { env: counter.env });
  expect(git(path, ["rev-parse", "HEAD"], { env: counter.env })).toEqual(first);
  expect(counter.calls()).toBe(1);

  gitOrThrow(path, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-qm",
    "second",
  ]);
  const next = git(path, ["rev-parse", "HEAD"], { env: counter.env });
  expect(next.ok).toBe(true);
  expect(next.out).not.toBe(first.out);
  expect(counter.calls()).toBe(2);
});

test("a configuration answer is reused until the configuration changes", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const counter = await countingGit(root);
  const args = ["config", "--local", "--get", "remote.origin.url"] as const;
  expect(git(path, args, { env: counter.env }).out).toBe("https://example.com/repo.git");
  expect(git(path, args, { env: counter.env }).out).toBe("https://example.com/repo.git");
  expect(counter.calls()).toBe(1);

  gitOrThrow(path, ["remote", "set-url", "origin", "https://example.com/other.git"]);
  expect(git(path, args, { env: counter.env }).out).toBe("https://example.com/other.git");
  expect(counter.calls()).toBe(2);
});

test("a work-tree answer is asked again because a file can change without a ref", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const counter = await countingGit(root);
  expect(git(path, ["status", "--porcelain"], { env: counter.env })).toEqual({
    ok: true,
    out: "",
    err: "",
  });
  writeFileSync(join(path, "new.txt"), "new\n");
  expect(git(path, ["status", "--porcelain"], { env: counter.env }).out).toBe("?? new.txt");
  expect(counter.calls()).toBe(2);
});
