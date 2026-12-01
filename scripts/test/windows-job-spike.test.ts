import { describe, expect, test } from "bun:test";
import { shellCandidates } from "../windows-job-spike.ts";

describe("where the Windows spike looks for Git's sh", () => {
  const shell = "C:\\Git\\bin\\sh.exe";

  test.each(["C:\\Git\\cmd\\git.exe", "C:\\Git\\bin\\git.exe"])("beside %s", (git) => {
    expect(shellCandidates(git)).toEqual([shell]);
  });

  test.each(["mingw64", "mingw32", "clangarm64", "MinGW64"])("two levels above a git in %s", (system) => {
    expect(shellCandidates(`C:\\Git\\${system}\\bin\\git.exe`)).toContain(shell);
  });

  test("never outside the folder of an installation that has git in cmd", () => {
    expect(shellCandidates("C:\\Tools\\Git\\cmd\\git.exe")).not.toContain("C:\\Tools\\bin\\sh.exe");
  });
});
