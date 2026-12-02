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

test("a write to a git directory outside the working directory is refused below full", () => {
  for (const level of ["plan", "ask", "edits"] as const) {
    const profile = withAccessLevel({}, level);
    for (const path of ["/srv/wiki/.git/config", "/srv/wiki/.GIT/hooks/pre-commit", "/srv/wiki/sub/.git/HEAD"]) {
      expect(isRefused(match(profile, { tool: "write", input: { path }, cwd: CWD }, { home: HOME }))).toBe(true);
      expect(isRefused(match(profile, { tool: "edit", input: { path }, cwd: CWD }, { home: HOME }))).toBe(true);
      expect(isRefused(match(profile, { tool: "bash", input: { command: `echo x > ${path}` }, cwd: CWD }, { home: HOME }))).toBe(true);
    }
    expect(match(profile, { tool: "read", input: { path: "/srv/wiki/.git/config" }, cwd: CWD }, { home: HOME }).allow).toBe(true);
  }
  expect(match(withAccessLevel({}, "full"), { tool: "write", input: { path: "/srv/wiki/.git/config" }, cwd: CWD }, { home: HOME }).allow).toBe(true);
});

test("a path named only as an exclusion is not a write to it", () => {
  const verdict = bash("edits", "tar --exclude=.git -czf out.tar .");
  expect(isRefused(verdict)).toBe(false);
  expect(verdict).toMatchObject({ allow: false, ask: true });
  expect(isRefused(bash("edits", "tar --exclude .GIT -czf out.tar ."))).toBe(false);
});

test("a deny compares a path the way the disk reads it", () => {
  const profile = { ...withAccessLevel({}, "edits"), denyPaths: ["/work/Bot/skills"] };
  const call = { tool: "write", input: { path: "/work/Bot/SKILLS/mine/SKILL.md" }, cwd: CWD } as const;
  expect(isRefused(match(profile, call, { home: HOME, caseInsensitive: true }))).toBe(true);
  expect(match(profile, call, { home: HOME, caseInsensitive: false }).allow).toBe(true);
  const read = match(profile, { tool: "read", input: { path: "/work/Bot/SKILLS/mine/SKILL.md" }, cwd: CWD }, { home: HOME, caseInsensitive: true });
  expect(read.allow).toBe(false);
});
