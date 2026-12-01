/**
 * The pages a bot's agent is sent to are pages the `read` tool has (ADR 0030 D22).
 */

import { describe, expect, test } from "bun:test";
import { DOCS_INSTRUCTION } from "@operad-io/bot";
import { readDocs } from "@operad-io/mcp";

describe("the docs index a bot chat starts with", () => {
  test("names only pages and headings that can be read", () => {
    const named = [...DOCS_INSTRUCTION.matchAll(/`([a-z/-]+\.md(?:#[a-z-]+)?)`/g)].map((match) => match[1] ?? "");
    expect(named.length).toBeGreaterThanOrEqual(9);
    for (const page of named) {
      expect(() => readDocs(`operad-docs:${page}`), page).not.toThrow();
    }
  });
});
