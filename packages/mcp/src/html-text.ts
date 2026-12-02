/**
 * An HTML page as plain text: markup, scripts and styles go, blocks become
 * lines and a link keeps its address, so an agent can follow it. It reads the
 * page once from start to end, whatever the page holds.
 */

/** Elements whose content is not text a person reads. */
const HIDDEN = new Set(["script", "style", "template", "svg"]);

/** Elements that start and end a line. */
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "dd", "details", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main",
  "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "tfoot", "thead", "tr", "ul",
]);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•",
  copy: "©", reg: "®", trade: "™", times: "×", euro: "€", pound: "£",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{1,8});/gi, (whole: string, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const hex = name[1] === "x" || name[1] === "X";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Where the tag that opens at `start` ends: the first `>` outside a quoted value. */
function tagEnd(html: string, start: number): number {
  let quote = "";
  let valueNext = false;
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index] ?? "";
    if (quote !== "") {
      if (char === quote) quote = "";
    } else if (char === ">") {
      return index;
    } else if (valueNext && (char === '"' || char === "'")) {
      quote = char;
      valueNext = false;
    } else if (char === "=") {
      valueNext = true;
    } else if (!/\s/.test(char)) {
      valueNext = false;
    }
  }
  return -1;
}

function linkTarget(tag: string, base: URL): string | undefined {
  const found = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
  const href = decodeEntities(found?.[1] ?? found?.[2] ?? found?.[3] ?? "").trim();
  if (href === "" || href.startsWith("#")) return undefined;
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function htmlToText(
  html: string,
  base: URL,
  maxLinkChars = Number.POSITIVE_INFINITY,
): { readonly text: string; readonly title: string | undefined } {
  const parts: string[] = [];
  let atLineStart = true;
  let preformatted = false;
  let title: string | undefined;
  let link: string | undefined;
  let expandedLinkChars = 0;
  /** A list item's "- " is there and its first paragraph has not started yet. */
  let listItemPending = false;
  const put = (value: string): void => {
    if (value === "") return;
    parts.push(value);
    atLineStart = value.endsWith("\n");
  };
  const words = (raw: string): void => {
    const decoded = decodeEntities(raw);
    if (!preformatted && decoded.trim() !== "") listItemPending = false;
    if (preformatted) return put(decoded);
    const joined = decoded.replace(/\s+/g, " ");
    put(atLineStart ? joined.trimStart() : joined);
  };

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      words(html.slice(at));
      break;
    }
    // A `<` that starts no tag is text.
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      words(html.slice(at, open + 1));
      at = open + 1;
      continue;
    }
    words(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      at = close < 0 ? html.length : close + 3;
      continue;
    }
    const end = tagEnd(html, open);
    if (end < 0) break;
    const tag = html.slice(open, end + 1);
    at = end + 1;
    const named = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(tag);
    if (named === null) continue;
    const closing = named[1] === "/";
    const name = (named[2] ?? "").toLowerCase();
    if (!closing && (HIDDEN.has(name) || name === "title") && !tag.endsWith("/>")) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      const stop = found === null ? html.length : found.index;
      if (name === "title") title ??= decodeEntities(html.slice(at, stop)).replace(/\s+/g, " ").trim() || undefined;
      const after = html.indexOf(">", stop);
      at = after < 0 ? html.length : after + 1;
      continue;
    }
    if (name === "a") {
      if (!closing) link = linkTarget(tag, base);
      else if (link !== undefined) {
        const written = ` (${link})`;
        // A page full of links must not grow the text without a bound.
        if (expandedLinkChars + written.length <= maxLinkChars) {
          expandedLinkChars += written.length;
          put(written);
        }
        link = undefined;
      }
      continue;
    }
    if (BLOCKS.has(name)) {
      if (name === "pre") preformatted = !closing;
      if (listItemPending && !closing && (name === "p" || name === "div")) {
        // The item's own line starts with its text, not a block break.
        listItemPending = false;
        continue;
      }
      if (!atLineStart && !listItemPending) put("\n");
      if (!closing && name === "li") {
        parts.push("- ");
        atLineStart = false;
        listItemPending = true;
      } else if (!closing && (name === "p" || /^h[1-6]$/.test(name)) && !listItemPending) put("\n");
      else if (closing || name !== "li") listItemPending = false;
      continue;
    }
    if (name === "td" || name === "th") {
      if (!closing && !atLineStart) put(" ");
    }
  }
  const text = parts
    .join("")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, title };
}
