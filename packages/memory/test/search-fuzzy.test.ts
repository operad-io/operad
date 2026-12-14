import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySearch, searchDatabasePath } from "../src/search/service.ts";
import { SearchError } from "../src/search/types.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Rig {
  readonly home: string;
  readonly botA: string;
  readonly botB: string;
  readonly search: MemorySearch;
}

function file(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

function rig(): Rig {
  const root = mkdtempSync(join(tmpdir(), "memory-search-fuzzy-"));
  roots.push(root);
  const home = join(root, "home");
  const botA = join(home, "bot", "default");
  const botB = join(home, "bot", "other");
  mkdirSync(join(home, "wiki", "notes"), { recursive: true });
  mkdirSync(join(botA, "memory"), { recursive: true });
  mkdirSync(join(botB, "memory"), { recursive: true });
  const search = new MemorySearch(home, {}, { file: searchDatabasePath(home) });
  return { home, botA, botB, search };
}

function note(title: string, body: string = "plain words"): string {
  return `---\ntitle: ${title}\n---\n\n${body}\n`;
}

describe("fuzzy title and path search", () => {
  test("a title word with one or two edits finds the note", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "operad.md"), note("Operad"));
    await r.search.refresh();

    for (const query of ["opread", "oprad"]) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual(["wiki:notes/operad.md"]);
    }
    r.search.close();
  });

  test("a typo of a path word finds the note when the title does not match", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "operad-guide.md"), note("Welcome"));
    await r.search.refresh();

    const found = r.search.search({ text: "opread", owner: r.botA, scopes: ["wiki"] });
    expect(found.hits.map((hit) => hit.id)).toEqual(["wiki:notes/operad-guide.md"]);
    r.search.close();
  });

  test("the title's letters in order with gaps, and query words out of order, find the note", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "overview.md"), note("Operad Overview"));
    await r.search.refresh();

    for (const query of ["opd", "oov", "overview operad"]) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual(["wiki:notes/overview.md"]);
    }
    r.search.close();
  });

  test("Chinese titles match by characters in order", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "memory.md"), note("我的记忆系统", "正文没有关键词。"));
    await r.search.refresh();

    for (const query of ["记统", "记忆", "记"]) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual(["wiki:notes/memory.md"]);
    }
    r.search.close();
  });

  test("full-text hits stay first, fuzzy hits fill in after them without duplicates", async () => {
    const r = rig();
    file(join(r.home, "wiki", "full.md"), note("Plain", "the operad engine appears here"));
    file(join(r.home, "wiki", "both.md"), note("Operad", "operad in the body too"));
    file(join(r.home, "wiki", "fuzzy.md"), note("Operad", "unrelated words"));
    await r.search.refresh();

    const found = r.search.search({ text: "operad", owner: r.botA, scopes: ["wiki"] });
    expect(found.hits).toHaveLength(3);
    expect(new Set(found.hits.map((hit) => hit.id)).size).toBe(3);
    expect(found.hits.at(-1)?.id).toBe("wiki:fuzzy.md");
    expect(found.hits.slice(0, 2).map((hit) => hit.id).sort()).toEqual(["wiki:both.md", "wiki:full.md"]);
    r.search.close();
  });

  test("the backend returns one hit per document when title and text both match", async () => {
    const r = rig();
    file(join(r.home, "wiki", "both.md"), note("Operad", "operad in the body too"));
    await r.search.refresh();

    const raw = r.search.backend.search({
      text: "operad",
      scopes: ["wiki"],
      owner: r.botA,
      limit: 10,
    });
    expect(raw.map((hit) => hit.id)).toEqual(["wiki:both.md"]);
    expect(raw[0]?.fuzzy).not.toBe(true);
    r.search.close();
  });

  test("fuzzy hits are ordered by score, with an exact title before a typo and a stable tie", async () => {
    const r = rig();
    file(join(r.home, "wiki", "a.md"), note("Operad"));
    file(join(r.home, "wiki", "b.md"), note("Opread"));
    file(join(r.home, "wiki", "tie-b.md"), note("Zeta"));
    file(join(r.home, "wiki", "tie-a.md"), note("Zeta"));
    await r.search.refresh();

    const typo = r.search.search({ text: "opread", owner: r.botA, scopes: ["wiki"] });
    expect(typo.hits.map((hit) => hit.id)).toEqual(["wiki:b.md", "wiki:a.md"]);

    const tie = r.search.search({ text: "zate", owner: r.botA, scopes: ["wiki"] });
    expect(tie.hits.map((hit) => hit.id)).toEqual(["wiki:tie-a.md", "wiki:tie-b.md"]);
    r.search.close();
  });

  test("an empty or one-character Latin query does not return the whole wiki", async () => {
    const r = rig();
    file(join(r.home, "wiki", "alpha.md"), note("Alpha", "content"));
    file(join(r.home, "wiki", "beta.md"), note("Beta", "content"));
    await r.search.refresh();

    expect(() => r.search.search({ text: "   ", owner: r.botA, scopes: ["wiki"] })).toThrow(SearchError);
    expect(r.search.search({ text: "a", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    r.search.close();
  });

  test("fuzzy hits honour scope, owner and frontmatter field filters", async () => {
    const r = rig();
    file(join(r.home, "wiki", "shared.md"), "---\ntitle: Operad\ntags: wiki\n---\n\nplain words\n");
    file(join(r.botA, "memory", "a.md"), "---\ntitle: Operad\ntags: active\n---\n\nplain words\n");
    file(join(r.botB, "memory", "b.md"), "---\ntitle: Operad\ntags: active\n---\n\nplain words\n");
    await r.search.refresh();

    const own = r.search.search({ text: "opread", owner: r.botA });
    expect(own.hits.map((hit) => hit.id).sort()).toEqual([
      `memory:${r.botA}:a.md`,
      "wiki:shared.md",
    ]);
    const filtered = r.search.search({
      text: "opread",
      owner: r.botA,
      scopes: ["memory"],
      fields: { tags: "active" },
    });
    expect(filtered.hits.map((hit) => hit.id)).toEqual([`memory:${r.botA}:a.md`]);
    const missing = r.search.search({
      text: "opread",
      owner: r.botA,
      scopes: ["memory"],
      fields: { tags: "other" },
    });
    expect(missing.hits).toEqual([]);
    r.search.close();
  });
});
