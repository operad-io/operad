import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const roots: string[] = [];
afterAll(() => {
  for (const path of roots) rmSync(path, { recursive: true, force: true });
});

/** git with no user or system configuration. */
function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1",
    },
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

function attributes(path: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of git(root, "check-attr", "text", "eol", "merge", "--", path).split("\n")) {
    const [, name, value] = line.split(": ");
    if (name !== undefined && value !== undefined) found[name] = value;
  }
  return found;
}

describe("the repository's .gitattributes", () => {
  test.each(["scripts/check-changed.sh", "scripts/changed-packages.ts"])("%s is text with LF", (path) => {
    expect(attributes(path)).toEqual({ text: "auto", eol: "lf", merge: "unspecified" });
  });

  test.each(["MUTATIONS.md", "packages/engine/MUTATIONS.md", "packages/harness/pi/MUTATIONS.md"])(
    "%s is text with LF and merges as a union",
    (path) => {
      expect(attributes(path)).toEqual({ text: "auto", eol: "lf", merge: "union" });
    },
  );

  test.each(["docs/assets/logo-dark.png", "packages/engine/test/fixtures/sse/frame-split-across-chunks.sse"])(
    "%s is never converted",
    (path) => {
      expect(attributes(path).text).toBe("unset");
    },
  );

  test("a checkout with core.autocrlf=true writes LF and keeps a fixture's CRLF", () => {
    const path = mkdtempSync(join(tmpdir(), "gitattributes-"));
    roots.push(path);
    git(path, "init", "-q", "-b", "main");
    git(path, "config", "core.autocrlf", "true");
    copyFileSync(join(root, ".gitattributes"), join(path, ".gitattributes"));
    writeFileSync(join(path, "script.sh"), "set -e\n");
    writeFileSync(join(path, "frame.sse"), "data: a\r\n\r\n");
    git(path, "add", ".");
    rmSync(join(path, "script.sh"));
    rmSync(join(path, "frame.sse"));
    git(path, "checkout", "--", "script.sh", "frame.sse");
    expect(readFileSync(join(path, "script.sh"), "utf8")).toBe("set -e\n");
    expect(readFileSync(join(path, "frame.sse"), "utf8")).toBe("data: a\r\n\r\n");
    expect(git(path, "show", ":frame.sse")).toBe("data: a\r\n\r\n");
  });
});
