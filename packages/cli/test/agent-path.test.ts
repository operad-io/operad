import { describe, expect, test } from "bun:test";
import { delimiter } from "node:path";
import { addAgentFolders, AGENT_DIRS_ENV } from "../src/agent-path.ts";

const path = (...folders: string[]): string => folders.join(delimiter);

describe("the folders agents are usually installed in", () => {
  test("follow what PATH names, once each", () => {
    const env: Record<string, string | undefined> = { HOME: "/home/me", PATH: path("/usr/bin", "/usr/local/bin") };
    addAgentFolders(env);
    addAgentFolders(env);
    expect(env.PATH).toBe(
      path("/usr/bin", "/usr/local/bin", "/home/me/.local/bin", "/home/me/.claude/local", "/opt/homebrew/bin"),
    );
  });

  test("are replaced by the variable, and none when it is empty", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin", [AGENT_DIRS_ENV]: path("/a", "/b") };
    addAgentFolders(env);
    expect(env.PATH).toBe(path("/usr/bin", "/a", "/b"));
    const none: Record<string, string | undefined> = { PATH: "/usr/bin", [AGENT_DIRS_ENV]: "" };
    addAgentFolders(none);
    expect(none.PATH).toBe("/usr/bin");
  });
});
