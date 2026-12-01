import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { checkSleepStays, shellCandidates, type ShellJob } from "../windows-job-spike.ts";

const SPIKE = join(import.meta.dir, "..", "windows-job-spike.ts");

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

describe("the Windows spike's check of what Git's sh leaves behind", () => {
  const LAUNCHER = 10;
  const images: Readonly<Record<number, string>> = {
    [LAUNCHER]: "C:\\bun\\bun.exe",
    11: "C:\\Windows\\System32\\conhost.exe",
    12: "C:\\Git\\usr\\bin\\sh.exe",
    13: "C:\\Git\\usr\\bin\\SLEEP.EXE",
  };

  /** Runs the check on a job that lists the next of `listings` at each look, then the last one. */
  async function run(listings: readonly (readonly number[])[]) {
    const verdicts: boolean[] = [];
    let looks = 0;
    const job: ShellJob = {
      launcher: LAUNCHER,
      shellExited: Promise.resolve(),
      members: () => listings[Math.min(looks++, listings.length - 1)] ?? [],
      image: (pid) => images[pid],
      until: async (condition) => listings.some(() => condition()),
      check: (_fact, held) => verdicts.push(held),
    };
    const left = await checkSleepStays(job);
    return { verdicts, left };
  }

  test("holds when a sleep is in the job, and answers all but the launcher", async () => {
    expect(await run([[LAUNCHER, 11, 13]])).toEqual({ verdicts: [true], left: [11, 13] });
  });

  test("fails when only other processes are left, or one that Windows does not name", async () => {
    expect((await run([[LAUNCHER, 11, 12, 99]])).verdicts).toEqual([false]);
  });

  test("waits for a sleep that is still starting", async () => {
    expect((await run([[LAUNCHER, 12], [LAUNCHER, 13]])).verdicts).toEqual([true]);
  });

  test("does not look into the job before the shell has exited", async () => {
    const exit = Promise.withResolvers<void>();
    let looks = 0;
    const done = checkSleepStays({
      launcher: LAUNCHER,
      shellExited: exit.promise,
      members: () => {
        looks += 1;
        return [13];
      },
      image: (pid) => images[pid],
      until: async (condition) => condition(),
      check: () => undefined,
    });
    expect(looks).toBe(0);
    exit.resolve();
    await done;
    expect(looks).toBeGreaterThan(0);
  });

  test("its reporter writes the line only after the program has exited", async () => {
    // The program writes after a tick of its own, so a line written early comes first.
    const program = "setImmediate(() => process.stdout.write('last words\\n'))";
    const child = Bun.spawn({
      cmd: [process.execPath, SPIKE, "reporter", process.execPath, "-e", program],
      env: process.env,
      stdout: "pipe",
      stderr: "inherit",
    });
    expect(await new Response(child.stdout).text()).toBe("last words\n{}\n");
    expect(await child.exited).toBe(0);
  });
});
