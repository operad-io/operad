/**
 * operad's own docs as an agent reads them (ADR 0030 D22): where the pages are,
 * the `operad-docs:` address of the `read` tool, and each plugin's page.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** What the address of a docs page starts with. */
export const DOCS_SCHEME = "operad-docs:";

/** The most characters one read returns; the same as a web page. */
export const DOCS_MAX_CHARS = 50_000;

/** A page of the docs that cannot be read; its message goes to the agent. */
export class DocsError extends Error {}

/**
 * The directory holding `user/` and `plugins/` for the package at `root`: a
 * checkout's own `docs/`, else the copy packing put in the package.
 */
export function docsDirectory(root: string = fileURLToPath(new URL("..", import.meta.url))): string {
  const at = resolve(root);
  return basename(dirname(at)) === "packages" ? join(at, "..", "..", "docs") : join(at, "docs");
}

/** Where each plugin operad ships is described; a section where it has no page of its own. */
const PLUGIN_PAGES: Readonly<Record<string, string>> = {
  agy: "dev.md#the-agy-settings",
  bot: "chats-and-bots.md#bot-commands",
  chat: "chats-and-bots.md#chats",
  claude: "dev.md#the-claude-settings",
  codex: "dev.md#the-codex-settings",
  dev: "dev.md",
  grok: "dev.md#the-grok-settings",
  memory: "memory.md",
  pi: "dev.md#the-pi-settings",
  pool: "dev.md#sharing-agents-between-flows-the-pool-plugin",
  telegram: "telegram.md",
  terminal: "terminal.md",
  usage: "usage.md",
};

/** The address of the page about a plugin; the index when it has none. */
export function pluginDocs(plugin: string): string {
  const page = Object.hasOwn(PLUGIN_PAGES, plugin) ? PLUGIN_PAGES[plugin] : undefined;
  return `${DOCS_SCHEME}${page ?? "index.md"}`;
}

/** Whether an id of the `read` tool names a docs page. */
export function isDocsAddress(id: string): boolean {
  return id.toLowerCase().startsWith(DOCS_SCHEME);
}

/** A page's name: a user page, or a plugin page under `plugins/`. Nothing else is a page. */
const PAGE_NAME = /^(?:plugins\/)?[a-z0-9][a-z0-9-]*\.md$/;

function pageNames(directory: string): readonly string[] {
  const under = (folder: string, prefix: string): string[] => {
    const path = join(directory, folder);
    if (!existsSync(path)) return [];
    return readdirSync(path)
      .map((name) => `${prefix}${name}`)
      .filter((name) => PAGE_NAME.test(name));
  };
  return [...under("user", ""), ...under("plugins", "plugins/")].sort();
}

/** A heading's anchor, as a link between the pages writes it. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

interface Heading {
  /** The line the heading is on, starting at 1. */
  readonly line: number;
  readonly level: number;
  readonly anchor: string;
}

function headings(lines: readonly string[]): readonly Heading[] {
  const found: Heading[] = [];
  const seen = new Map<string, number>();
  let fenced = false;
  for (const [at, line] of lines.entries()) {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    const match = fenced ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (match === null) continue;
    const base = slug(match[2] ?? "");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    found.push({
      line: at + 1,
      level: (match[1] ?? "").length,
      // GitHub adds -1, -2 to a heading that appears again.
      anchor: count === 0 ? base : `${base}-${count}`,
    });
  }
  return found;
}

/** Part of one page. */
export interface DocsPage {
  /** The page's address, without a heading. */
  readonly id: string;
  readonly from: number;
  readonly to: number;
  /** The lines the whole page has. */
  readonly lines: number;
  readonly text: string;
  /** The line to read from next, when the text was cut. */
  readonly next?: number | undefined;
}

/**
 * The page an `operad-docs:` address names: the whole page, the section of its
 * `#heading`, or the lines `from` to `to` of either.
 */
export function readDocs(
  address: string,
  range: { readonly from?: number; readonly to?: number } = {},
  directory: string = docsDirectory(),
): DocsPage {
  const [written = "", anchor = ""] = address.slice(DOCS_SCHEME.length).split("#", 2);
  // A link as a page writes it (`../plugins/index.md`) names the same page.
  const named = written.trim().replace(/^(?:\.{0,2}\/)+/, "").replace(/^user\//, "");
  const pages = pageNames(directory);
  // A sibling link on a plugin page names the plugin page of that name.
  const sibling = named === "" || named.includes("/") || pages.includes(named) ? undefined : `plugins/${named}`;
  const name = named === "" ? "index.md" : sibling !== undefined && pages.includes(sibling) ? sibling : named;
  if (!pages.includes(name)) {
    if (pages.length === 0) throw new DocsError(`operad's docs are not in this install (${directory})`);
    throw new DocsError(
      `there is no docs page "${name}"; the pages are ${pages.map((page) => `${DOCS_SCHEME}${page}`).join(", ")}`,
    );
  }
  const path = name.startsWith("plugins/") ? join(directory, name) : join(directory, "user", name);
  const all = readFileSync(path, "utf8").replace(/\n$/, "").split("\n");
  let first = 1;
  let last = all.length;
  if (anchor.trim() !== "") {
    const found = headings(all);
    const wanted = slug(anchor);
    const at = found.findIndex((heading) => heading.anchor === wanted);
    const heading = found[at];
    if (heading === undefined) {
      throw new DocsError(
        `${DOCS_SCHEME}${name} has no heading "${anchor}"; its headings are ${found.map((item) => `#${item.anchor}`).join(", ")}`,
      );
    }
    first = heading.line;
    const after = found.slice(at + 1).find((item) => item.level <= heading.level);
    last = after === undefined ? all.length : after.line - 1;
  }
  const from = Math.max(1, range.from ?? first);
  const end = Math.min(all.length, range.to ?? last);
  if (from > end) {
    throw new DocsError(`${DOCS_SCHEME}${name} has no lines ${from} to ${end} to read; it has ${all.length} lines`);
  }
  let to = from;
  let size = (all[from - 1] ?? "").length;
  while (to < end && size + 1 + (all[to] ?? "").length <= DOCS_MAX_CHARS) {
    size += 1 + (all[to] ?? "").length;
    to += 1;
  }
  return {
    id: `${DOCS_SCHEME}${name}`,
    from,
    to,
    lines: all.length,
    text: all.slice(from - 1, to).join("\n"),
    ...(to < end ? { next: to + 1 } : {}),
  };
}

/** A docs page as the agent reads it. */
export function docsText(page: DocsPage): string {
  const linkHint = page.id.startsWith(`${DOCS_SCHEME}plugins/`)
    ? `A link to a sibling page on this plugin page is read as ${DOCS_SCHEME}plugins/<page>, and a link into the user docs as ${DOCS_SCHEME}<page>.`
    : `A link to another page is read as ${DOCS_SCHEME}<page>.`;
  const head = `${page.id}, lines ${page.from}-${page.to} of ${page.lines}. ${linkHint}`;
  const cut = page.next === undefined ? "" : `\n\n(cut here; read on with from=${page.next})`;
  return `${head}\n\n${page.text}${cut}\n`;
}
