import { expect, test } from "bun:test";
import { splitCommandUsage } from "../../src/index.ts";

test("a usage is split at its top-level separators, never inside parentheses", () => {
  expect(splitCommandUsage("edit <id> | update <id>")).toEqual([
    "edit <id>",
    "update <id>",
  ]);
  expect(splitCommandUsage("list (--filter a | b) | show <id>")).toEqual([
    "list (--filter a | b)",
    "show <id>",
  ]);
  expect(splitCommandUsage("run")).toEqual(["run"]);
});
