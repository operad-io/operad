import { expect, test } from "bun:test";
import { defaultAccess, match, withAccessLevel, type AccessLevel, type Verdict } from "../src/index.ts";

const CWD = "/work";
const HOME = "/home/me";

function write(level: AccessLevel, path: string): Verdict {
  return match(withAccessLevel({}, level), { tool: "write", input: { path }, cwd: CWD }, { home: HOME });
}

function bash(level: AccessLevel, command: string): Verdict {
  return match(withAccessLevel({}, level), { tool: "bash", input: { command }, cwd: CWD }, { home: HOME });
}

const refused = { allow: false } as const;

function isRefused(verdict: Verdict): boolean {
  return !verdict.allow && verdict.ask !== true;
}

test("a nested git config or hook is refused at every level, reads included", () => {
  for (const level of ["plan", "ask", "edits", "full"] as const) {
    for (const path of ["memory/.git/config", "a/b/.git/hooks/post-commit", "/work/memory/.GIT/Config"]) {
      expect(write(level, path)).toMatchObject(refused);
      expect(isRefused(write(level, path))).toBe(true);
    }
    expect(isRefused(match(withAccessLevel({}, level), { tool: "read", input: { path: "memory/.git/config" }, cwd: CWD }, { home: HOME }))).toBe(true);
    expect(isRefused(bash(level, "cat memory/.git/config"))).toBe(true);
    expect(isRefused(bash(level, "echo x > memory/.git/config"))).toBe(true);
    expect(isRefused(bash(level, "cd memory && echo x > .git/config"))).toBe(true);
  }
});

test("a profile with no level keeps the default deny at any depth", () => {
  const profile = defaultAccess();
  const call = { tool: "write", input: { path: "sub/.git/config" }, cwd: CWD };
  expect(isRefused(match(profile, call, { home: HOME }))).toBe(true);
  expect(match(profile, { ...call, input: { path: "sub/.git/info/exclude" } }, { home: HOME }).allow).toBe(true);
});

test("below full every write to a git directory or file is refused; reading stays", () => {
  for (const level of ["plan", "ask", "edits"] as const) {
    for (const path of [".git", "sub/.git", ".git/info/attributes", "sub/.git/HEAD"]) {
      expect(isRefused(write(level, path))).toBe(true);
    }
    expect(isRefused(bash(level, "echo x > sub/.git/info/attributes"))).toBe(true);
    expect(isRefused(bash(level, "rm -r sub/.git"))).toBe(true);
    expect(bash(level, "cat sub/.git/HEAD").allow).toBe(true);
    expect(match(withAccessLevel({}, level), { tool: "read", input: { path: "sub/.git/HEAD" }, cwd: CWD }, { home: HOME }).allow).toBe(true);
  }
  expect(write("full", "sub/.git/HEAD").allow).toBe(true);
  expect(write("edits", "sub/.gitignore").allow).toBe(true);
});

test("an always-allowed entry does not lift the git refusal", () => {
  const profile = {
    ...withAccessLevel({}, "edits"),
    alwaysAllow: [{ kind: "path" as const, tool: "write", value: "sub/.git/config", cwd: CWD }],
  };
  expect(isRefused(match(profile, { tool: "write", input: { path: "sub/.git/config" }, cwd: CWD }, { home: HOME }))).toBe(true);
});
