import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stageTrail } from "./stage-trail.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

/** A trail on a clock the test moves, and what it wrote. */
function trailWith(ioPressure: string) {
  const seen = { at: 1_000, out: "" };
  const trail = stageTrail({
    now: () => seen.at,
    write: (text) => {
      seen.out += text;
    },
    ioPressure,
  });
  return { seen, trail };
}

describe("the stage trail", () => {
  test("a test that did not reach its end reports its stages and when each started", async () => {
    const root = await tempRoot();
    const { seen, trail } = trailWith(join(root, "none"));
    seen.at = 1_200;
    trail.mark("verify");
    seen.at = 1_900;
    trail.mark("review");
    seen.at = 31_000;
    trail.report(root);
    expect(seen.out).toBe(
      "the test did not reach its end, +30000ms after it began; stages:\n+200ms verify\n+900ms review\n",
    );
  });

  test("the report ends every log under the root, a named file and the disk wait", async () => {
    const root = await tempRoot();
    const runs = join(root, ".hidden", "runs", "verify-run");
    mkdirSync(runs, { recursive: true });
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    writeFileSync(join(runs, "check.log"), `${lines.join("\n")}\n`);
    const pressure = join(root, "pressure");
    writeFileSync(pressure, "some avg10=12.00\n");
    const missing = join(root, "review-test");
    const { seen, trail } = trailWith(pressure);
    trail.report(root, [missing]);
    expect(seen.out).toContain(`--- ${join(runs, "check.log")}\nline 11\n`);
    expect(seen.out).not.toContain("line 10\n");
    expect(seen.out).toContain("line 40\n");
    expect(seen.out).toContain(`--- ${missing}: not written\n`);
    expect(seen.out).toContain(`--- ${pressure}\nsome avg10=12.00\n`);
  });

  test("a file that cannot be read is named as such, and the rest is still reported", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "check.log"), "checked\n");
    // A directory exists and cannot be read, whoever runs the test.
    const unreadable = join(root, "unreadable");
    const pressure = join(root, "pressure");
    mkdirSync(unreadable);
    mkdirSync(pressure);
    const { seen, trail } = trailWith(pressure);
    trail.mark("verify");
    trail.report(root, [unreadable]);
    expect(seen.out).toContain("+0ms verify\n");
    expect(seen.out).toContain(`--- ${join(root, "check.log")}\nchecked\n`);
    expect(seen.out).toContain(`--- ${unreadable}: not read: `);
    expect(seen.out).toContain(`--- ${pressure}: not read: `);
  });

  test("a test that reached its end reports nothing", async () => {
    const root = await tempRoot();
    const { seen, trail } = trailWith(join(root, "none"));
    trail.mark("verify");
    trail.end();
    trail.report(root);
    expect(seen.out).toBe("");
  });
});
