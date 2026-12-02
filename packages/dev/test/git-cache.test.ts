/**
 * Git answers that only read refs or configuration are kept until the files
 * they read change. Work-tree queries are never kept: a file can change with no
 * ref moving.
 */

import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { gitOrThrow, silentGit } from "./git-support.ts";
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


/** A `git` first on PATH that counts each run and answers without the real git. */
async function fakeGit(root: string): Promise<Counter> {
  const bin = join(root, "fake-git");
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "log");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nprintf x >> '${log}'\necho x\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    calls: () => readFileSync(log, "utf8").length,
  };
}

test("an empty answer git retried is not kept, so the next ask can answer", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const commit = gitOrThrow(path, ["rev-parse", "HEAD"]);
  const stub = silentGit(root, "rev-parse HEAD", 5);
  try {
    const empty = git(path, ["rev-parse", "HEAD"]);
    expect(empty.ok).toBe(false);
    expect(empty.err).toContain("printed nothing");
    expect(git(path, ["rev-parse", "HEAD"])).toEqual({ ok: true, out: commit, err: "" });
    expect(stub.calls()).toBe(6);
  } finally {
    stub.restore();
  }
});

test("a missing git is not kept, so a git installed at that PATH is found next time", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const bin = join(root, "empty-bin");
  mkdirSync(bin);
  const env = { ...process.env, PATH: bin };
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "linux", configurable: true });
  try {
    expect(git(path, ["rev-parse", "HEAD"], { env })).toEqual({
      ok: false,
      out: "",
      err: "git is not installed",
    });
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho found\n");
    chmodSync(join(bin, "git"), 0o755);
    expect(git(path, ["rev-parse", "HEAD"], { env })).toEqual({
      ok: true,
      out: "found",
      err: "",
    });
  } finally {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
  }
});

test("the answer cache keeps at most 512 entries and drops the oldest", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const counter = await fakeGit(root);
  const first = ["rev-parse", "--verify", "--quiet", "refs/heads/cache-0"] as const;
  expect(git(path, first, { env: counter.env }).out).toBe("x");
  for (let index = 1; index < 513; index += 1) {
    expect(
      git(path, ["rev-parse", "--verify", "--quiet", `refs/heads/cache-${index}`], {
        env: counter.env,
      }).out,
    ).toBe("x");
  }
  expect(counter.calls()).toBe(513);
  expect(git(path, first, { env: counter.env }).out).toBe("x");
  expect(counter.calls()).toBe(514);
});

test("a failed object lookup is not kept, so a fetched object is found next time", async () => {
  const root = await tempRoot();
  const source = await makeGitRepository(root, "source");
  const destination = await makeGitRepository(root, "destination");
  writeFileSync(join(source, "fetched.txt"), "fetched\n");
  gitOrThrow(source, ["add", "fetched.txt"]);
  gitOrThrow(source, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "a fetched commit",
  ]);
  const fetched = gitOrThrow(source, ["rev-parse", "HEAD"]);

  expect(git(destination, ["cat-file", "-e", fetched]).ok).toBe(false);
  gitOrThrow(destination, ["fetch", source, "HEAD"]);
  expect(git(destination, ["cat-file", "-e", fetched])).toEqual({
    ok: true,
    out: "",
    err: "",
  });
});

test("an answer about a branch is reused until that branch itself moves", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const first = gitOrThrow(path, ["rev-parse", "HEAD"]);
  writeFileSync(join(path, "second.txt"), "second\n");
  gitOrThrow(path, ["add", "second.txt"]);
  gitOrThrow(path, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "second",
  ]);
  const second = gitOrThrow(path, ["rev-parse", "HEAD"]);
  gitOrThrow(path, ["branch", "work/topic", first]);
  expect(git(path, ["rev-parse", "refs/heads/work/topic"]).out).toBe(first);

  // The branch file changes in place; its directory's mtime does not.
  gitOrThrow(path, ["update-ref", "refs/heads/work/topic", second]);
  expect(git(path, ["rev-parse", "refs/heads/work/topic"]).out).toBe(second);
});

test("a range answer follows a nested branch that moves in place", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const first = gitOrThrow(path, ["rev-parse", "HEAD"]);
  writeFileSync(join(path, "second.txt"), "second\n");
  gitOrThrow(path, ["add", "second.txt"]);
  gitOrThrow(path, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "second",
  ]);
  const second = gitOrThrow(path, ["rev-parse", "HEAD"]);
  gitOrThrow(path, ["branch", "work/topic", first]);
  const before = git(path, ["rev-parse", "HEAD..work/topic"]);
  expect(before.ok).toBe(true);

  gitOrThrow(path, ["update-ref", "refs/heads/work/topic", second]);
  const after = git(path, ["rev-parse", "HEAD..work/topic"]);
  expect(after.ok).toBe(true);
  expect(after.out).not.toBe(before.out);
});

test("an answer that reads every ref follows a nested branch that moves in place", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const first = gitOrThrow(path, ["rev-parse", "HEAD"]);
  writeFileSync(join(path, "second.txt"), "second\n");
  gitOrThrow(path, ["add", "second.txt"]);
  gitOrThrow(path, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "second",
  ]);
  const second = gitOrThrow(path, ["rev-parse", "HEAD"]);
  gitOrThrow(path, ["branch", "work/topic", first]);
  const before = git(path, ["rev-parse", "--all"]);
  expect(before.ok).toBe(true);

  gitOrThrow(path, ["update-ref", "refs/heads/work/topic", second]);
  const after = git(path, ["rev-parse", "--all"]);
  expect(after.ok).toBe(true);
  expect(after.out).not.toBe(before.out);
});

// A `git` that fails its first run and then calls the real one, without touching the repository.
async function failingOnceGit(root: string): Promise<Counter> {
  const real = Bun.which("git");
  if (real === undefined) throw new Error("git is not on PATH");
  const bin = join(root, "failing-once-git");
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "log");
  const failed = join(bin, "failed");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      `printf x >> '${log}'`,
      `if [ -f '${failed}' ]; then exec '${real}' "$@"; fi`,
      `touch '${failed}'`,
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git"), 0o755);
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    calls: () => readFileSync(log, "utf8").length,
  };
}

test("a failed object lookup is asked again even when no file moved", async () => {
  const root = await tempRoot();
  const path = await makeGitRepository(root, "repo");
  const commit = gitOrThrow(path, ["rev-parse", "HEAD"]);
  const stub = await failingOnceGit(root);
  const args = ["cat-file", "-e", commit] as const;
  expect(git(path, args, { env: stub.env }).ok).toBe(false);
  expect(git(path, args, { env: stub.env })).toEqual({ ok: true, out: "", err: "" });
  expect(stub.calls()).toBe(2);
});
