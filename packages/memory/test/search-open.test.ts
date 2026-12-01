import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGE_CACHE_KIB } from "@operad-io/engine/platform";
import { SqliteSearchBackend } from "../src/search/backend.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the search database opens with the platform page cache", () => {
  const root = mkdtempSync(join(tmpdir(), "memory-search-open-"));
  roots.push(root);
  const backend = new SqliteSearchBackend({ file: join(root, "search.sqlite") });
  try {
    expect(
      backend["db"].query<{ cache_size: number }, []>("PRAGMA cache_size").get()?.cache_size,
    ).toBe(-PAGE_CACHE_KIB);
  } finally {
    backend.close();
  }
});
