import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySearch, searchDatabasePath } from "../src/search/service.ts";
import { SearchError, type SearchBackend } from "../src/search/types.ts";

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

  test("words under four letters do not match by edit distance", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "cot.md"), note("Cot"));
    file(join(r.home, "wiki", "notes", "ape.md"), note("Ape"));
    file(join(r.home, "wiki", "notes", "go.md"), note("Go"));
    file(join(r.home, "wiki", "notes", "to.md"), note("To"));
    await r.search.refresh();

    expect(r.search.search({ text: "cat", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    expect(r.search.search({ text: "api", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    expect(
      r.search.search({ text: "go", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/go.md"]);
    r.search.close();
  });

  test("edit distance scales with word length", async () => {
    const r = rig();
    file(join(r.home, "wiki", "note.md"), note("Note"));
    file(join(r.home, "wiki", "document.md"), note("Document"));
    await r.search.refresh();

    // Four to seven letters allow one edit, including an adjacent swap.
    expect(
      r.search.search({ text: "Ntoe", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:note.md"]);
    // A four-letter word does not take two edits.
    expect(r.search.search({ text: "Nxze", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    // Eight letters allow two edits.
    expect(
      r.search.search({ text: "doxumxnt", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:document.md"]);
    r.search.close();
  });

  test("Han words do not match by edit distance", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "record.md"), note("记录", "plain words"));
    file(join(r.home, "wiki", "notes", "record-system.md"), note("记录系统", "plain words"));
    await r.search.refresh();

    expect(r.search.search({ text: "记忆", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    expect(r.search.search({ text: "记忆系统", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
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

    for (const query of ["oov", "over", "overview operad"]) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual(["wiki:notes/overview.md"]);
    }
    r.search.close();
  });

  test("quick-open matches word prefixes across title and path words", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "memory.md"), note("Memory System"));
    file(join(r.home, "wiki", "notes", "overview.md"), note("Operad Overview"));
    file(join(r.home, "wiki", "notes", "design.md"), note("Design Notes"));
    file(join(r.home, "wiki", "notes", "quickstart-guide.md"), note("Welcome"));
    await r.search.refresh();

    for (const [query, id] of [
      ["memsys", "wiki:notes/memory.md"],
      ["oov", "wiki:notes/overview.md"],
      ["designnotes", "wiki:notes/design.md"],
      ["over", "wiki:notes/overview.md"],
      ["quickguide", "wiki:notes/quickstart-guide.md"],
    ] as const) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual([id]);
    }
    r.search.close();
  });

  test("short Latin queries must not match unrelated titles or paths", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "algorithm.md"), note("Algorithm"));
    file(join(r.home, "wiki", "notes", "certificate.md"), note("Certificate"));
    file(join(r.home, "wiki", "notes", "todo.md"), note("To do"));
    file(join(r.home, "wiki", "notes", "map-pages.md"), note("Map of pages"));
    file(join(r.home, "wiki", "notes", "logging.md"), note("Logging overview"));
    file(join(r.home, "wiki", "notes", "design-notes.md"), note("Welcome"));
    file(join(r.home, "wiki", "notes", "concept-map.md"), note("Concept map notes"));
    await r.search.refresh();

    for (const query of ["go", "cat", "api"]) {
      expect(r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    }
    r.search.close();
  });

  test("mixed Latin, digit and Han query tokens keep every character in order", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "han.md"), note("汉语言学"));
    file(join(r.home, "wiki", "notes", "chapter5.md"), note("第5章 总结"));
    file(join(r.home, "wiki", "notes", "shareholders.md"), note("股东会纪要"));
    file(join(r.home, "wiki", "notes", "chapter3.md"), note("第3章 引言"));
    file(join(r.home, "wiki", "notes", "clang.md"), note("C语言入门"));
    file(join(r.home, "wiki", "notes", "astock.md"), note("A股市场"));
    await r.search.refresh();

    for (const [query, id] of [
      ["C语言", "wiki:notes/clang.md"],
      ["第3章", "wiki:notes/chapter3.md"],
      ["A股", "wiki:notes/astock.md"],
    ] as const) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual([id]);
    }
    r.search.close();
  });

  test("a Latin word written against Chinese with no space still matches by typo", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "mixed.md"), note("Operad记忆系统", "正文没有关键词。"));
    await r.search.refresh();

    expect(
      r.search.search({ text: "opread", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/mixed.md"]);
    expect(
      r.search.search({ text: "记忆", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/mixed.md"]);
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

    const inner = r.search.backend;
    const backend: SearchBackend = {
      tokenizer: inner.tokenizer,
      put: (document) => inner.put(document),
      remove: (id) => inner.remove(id),
      get: (id) => inner.get(id),
      keys: () => inner.keys(),
      search: (query) =>
        inner.search(query).map((hit) => ({ ...hit, score: hit.fuzzy === true ? 10_000 : 1 })),
      about: (scope, owner, directory) => inner.about(scope, owner, directory),
      allLinks: () => inner.allLinks(),
      linksTo: (targetId) => inner.linksTo(targetId),
      setLinkTargets: (updates) => inner.setLinkTargets(updates),
      close: () => inner.close(),
    };
    const service = new MemorySearch(r.home, {}, { backend });
    const checked = service.search({ text: "operad", owner: r.botA, scopes: ["wiki"] });
    expect(checked.hits.at(-1)?.id).toBe("wiki:fuzzy.md");
    expect(checked.hits.slice(0, 2).map((hit) => hit.id).sort()).toEqual([
      "wiki:both.md",
      "wiki:full.md",
    ]);
    service.close();
  });

  test("a full-text document cut by the chunk cap stays a full-text hit", async () => {
    const r = rig();
    const body = Array.from({ length: 300 }, () => "operad").join("\n");
    file(join(r.home, "wiki", "long-a.md"), note("Plain", body));
    file(join(r.home, "wiki", "long-b.md"), note("Operad", body));
    file(join(r.home, "wiki", "short-c.md"), note("Operad", "unrelated words"));
    await r.search.refresh();

    const raw = r.search.backend.search({
      text: "operad",
      scopes: ["wiki"],
      owner: r.botA,
      limit: 3,
    });
    expect(raw).toHaveLength(3);
    const byId = new Map(raw.map((hit) => [hit.id, hit]));
    expect([...byId.keys()].sort()).toEqual([
      "wiki:long-a.md",
      "wiki:long-b.md",
      "wiki:short-c.md",
    ]);
    expect(byId.get("wiki:long-a.md")?.fuzzy).not.toBe(true);
    expect(byId.get("wiki:long-b.md")?.fuzzy).not.toBe(true);
    expect(byId.get("wiki:short-c.md")?.fuzzy).toBe(true);

    const found = r.search.search({ text: "operad", owner: r.botA, scopes: ["wiki"], limit: 3 });
    expect(found.hits.at(-1)?.id).toBe("wiki:short-c.md");
    expect(found.hits.slice(0, 2).map((hit) => hit.id).sort()).toEqual([
      "wiki:long-a.md",
      "wiki:long-b.md",
    ]);
    r.search.close();
  });

  test("fuzzy scores do not exceed the full-text scores above them", async () => {
    const r = rig();
    file(join(r.home, "wiki", "full.md"), note("Plain", "opread appears here"));
    file(join(r.home, "wiki", "exact.md"), note("Opread"));
    file(join(r.home, "wiki", "typo.md"), note("Operad"));
    await r.search.refresh();

    const found = r.search.search({ text: "opread", owner: r.botA, scopes: ["wiki"] });
    expect(found.hits.map((hit) => hit.id)).toEqual([
      "wiki:full.md",
      "wiki:exact.md",
      "wiki:typo.md",
    ]);
    for (let index = 1; index < found.hits.length; index += 1) {
      const previous = found.hits[index - 1];
      const current = found.hits[index];
      expect(previous).toBeDefined();
      expect(current).toBeDefined();
      if (previous === undefined || current === undefined) return;
      expect(previous.score).toBeGreaterThanOrEqual(current.score);
    }
    const full = found.hits[0];
    const fuzzy = found.hits[1];
    expect(full).toBeDefined();
    expect(fuzzy).toBeDefined();
    if (full === undefined || fuzzy === undefined) return;
    expect(fuzzy.score).toBeLessThanOrEqual(full.score);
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

    const tie = r.search.search({ text: "Ztea", owner: r.botA, scopes: ["wiki"] });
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

  test("a one-character Latin word in a multi-word query still takes part", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "alpha-cat.md"), note("Alpha Cat", "zzz"));
    file(join(r.home, "wiki", "notes", "alpha-dog.md"), note("Alpha Dog", "zzz"));
    file(join(r.home, "wiki", "notes", "beta-cat.md"), note("Beta Cat", "zzz"));
    file(join(r.home, "wiki", "notes", "operad.md"), note("Operad", "zzz"));
    await r.search.refresh();

    expect(
      r.search.search({ text: "a cat", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/alpha-cat.md"]);
    expect(r.search.search({ text: "x operad", owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    r.search.close();
  });

  test("edit distance matches Latin words only", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "digits.md"), note("1234", "zzz"));
    file(join(r.home, "wiki", "notes", "cyrillic.md"), note("Привет", "zzz"));
    file(join(r.home, "wiki", "notes", "operad.md"), note("Operad", "zzz"));
    await r.search.refresh();

    for (const query of ["1235", "привег"]) {
      expect(r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] }).hits).toEqual([]);
    }
    expect(
      r.search.search({ text: "1234", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/digits.md"]);
    expect(
      r.search.search({ text: "opread", owner: r.botA, scopes: ["wiki"] }).hits.map((hit) => hit.id),
    ).toEqual(["wiki:notes/operad.md"]);
    r.search.close();
  });

  test("quick-open matches title and path word prefixes with digits and non-Latin letters", async () => {
    const r = rig();
    file(join(r.home, "wiki", "notes", "adr.md"), note("ADR 0038", "zzz"));
    file(join(r.home, "wiki", "notes", "task.md"), note("T-1009 follow-ups", "zzz"));
    file(join(r.home, "wiki", "notes", "release.md"), note("Release 2026", "zzz"));
    file(join(r.home, "wiki", "notes", "20261214.md"), note("Daily", "zzz"));
    file(join(r.home, "wiki", "notes", "digits.md"), note("1234", "zzz"));
    file(join(r.home, "wiki", "notes", "cyrillic.md"), note("Привет", "zzz"));
    await r.search.refresh();

    for (const [query, id] of [
      ["adr0038", "wiki:notes/adr.md"],
      ["t1009", "wiki:notes/task.md"],
      ["release2026", "wiki:notes/release.md"],
      ["202612", "wiki:notes/20261214.md"],
      ["123", "wiki:notes/digits.md"],
      ["приве", "wiki:notes/cyrillic.md"],
    ] as const) {
      const found = r.search.search({ text: query, owner: r.botA, scopes: ["wiki"] });
      expect(found.hits.map((hit) => hit.id)).toEqual([id]);
    }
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
