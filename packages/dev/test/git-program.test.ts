import { afterAll, expect, test } from "bun:test";
import { git } from "../src/git.ts";
import { cleanupTempRoots, tempRootSync } from "@operad-io/engine/testing";

afterAll(cleanupTempRoots);

test("git() returns a result and does not throw when PATH has no git", () => {
  const dir = tempRootSync("nogit-dev-");
  const result = git(dir, ["--version"], { env: { PATH: dir } });
  // A machine that keeps git in a usual place outside PATH still finds it;
  // without one the answer is the plain refusal and nothing was spawned.
  if (!result.ok) expect(result.err).toBe("git is not installed");
});
