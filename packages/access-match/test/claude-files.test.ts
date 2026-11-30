import { expect, test } from "bun:test";
import { match, withAccessLevel, type AccessLevel, type Verdict } from "../src/index.ts";

const CWD = "/work";
const HOME = "/home/me";

function write(level: AccessLevel, path: string): Verdict {
  return match(withAccessLevel({}, level), { tool: "write", input: { path }, cwd: CWD }, { home: HOME });
}

test("claude's own configuration asks at edits and below, and not at full", () => {
  const paths = [".claude/settings.json", "a/.claude/settings.local.json", ".claude", ".mcp.json", "a/b/.mcp.json", ".Claude/settings.json"];
  for (const path of paths) {
    for (const level of ["plan", "ask", "edits"] as const) {
      expect(write(level, path)).toMatchObject({ allow: false, ask: true });
    }
    expect(write("full", path).allow).toBe(true);
  }
  expect(write("edits", "notes/claude/settings.json").allow).toBe(true);
  expect(write("edits", "mcp.json").allow).toBe(true);
});
