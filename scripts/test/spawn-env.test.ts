// Bun gives a child it spawns without `env` the environment its own process
// started with, so the folders `operad` appends to `PATH` while it runs would
// not reach that child (ADR 0012 D8). Every spawn in a package names one.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

/** The text of the call that opens at `from`, up to its closing parenthesis. */
function callAt(text: string, from: number): string {
  let depth = 0;
  for (let index = text.indexOf("(", from); index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    if (text[index] === ")") depth -= 1;
    if (depth === 0 && text[index] === ")") return text.slice(from, index + 1);
  }
  return text.slice(from);
}

describe("a process a package starts", () => {
  test("is given an environment, so it sees PATH as it is now", () => {
    const sources = ["packages/*/src", "packages/harness/*/src"].flatMap((folder) => [
      ...new Bun.Glob(`${folder}/**/*.ts`).scanSync({ cwd: root }),
    ]);
    expect(sources.length).toBeGreaterThan(100);
    const missing: string[] = [];
    for (const file of sources) {
      const text = readFileSync(join(root, file), "utf8");
      for (const found of text.matchAll(/Bun\.spawn(?:Sync)?\(/g)) {
        // A named `env` property, not a spread that may leave it out.
        if (!/(?:^|[\s,{])env\s*[,:]/.test(callAt(text, found.index))) {
          missing.push(`${file}:${text.slice(0, found.index).split("\n").length}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
