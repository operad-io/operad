import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const CORE = join(ROOT, "core");

const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bimport\.meta\.resolve\s*\(\s*|\bnew\s+URL\s*\(\s*)["']([^"']+)["']/g;

const REGEX_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

function startsRegex(last: string): boolean {
  if (last === "" || REGEX_KEYWORDS.has(last)) return true;
  return last !== "value" && last !== ")" && last !== "]" && last !== "}";
}

/** `text` with its comments removed, so a comment does not look like an import. */
function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  let last = "";
  while (i < text.length) {
    const char = text[i] ?? "";
    if (char === "/") {
      const next = text[i + 1] ?? "";
      if (next === "/") {
        const end = text.indexOf("\n", i + 2);
        if (end === -1) break;
        out += "\n";
        i = end + 1;
        continue;
      }
      if (next === "*") {
        const end = text.indexOf("*/", i + 2);
        if (end === -1) break;
        out += "\n";
        i = end + 2;
        continue;
      }
      if (startsRegex(last)) {
        out += char;
        i += 1;
        let inClass = false;
        while (i < text.length) {
          const current = text[i] ?? "";
          out += current;
          i += 1;
          if (current === "\\" && i < text.length) {
            out += text[i] ?? "";
            i += 1;
            continue;
          }
          if (current === "\n") break;
          if (current === "[") inClass = true;
          else if (current === "]") inClass = false;
          else if (current === "/" && !inClass) break;
        }
        last = "value";
        continue;
      }
      out += char;
      i += 1;
      last = "/";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      out += char;
      i += 1;
      while (i < text.length) {
        const current = text[i] ?? "";
        out += current;
        i += 1;
        if (current === "\\" && i < text.length) {
          out += text[i] ?? "";
          i += 1;
          continue;
        }
        if (current === char) break;
      }
      last = "value";
      continue;
    }
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      out += char;
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = i;
      while (i < text.length && /[\w$]/.test(text[i] ?? "")) i += 1;
      const word = text.slice(start, i);
      out += word;
      last = REGEX_KEYWORDS.has(word) ? word : "value";
      continue;
    }
    if (/[0-9]/.test(char)) {
      const start = i;
      while (i < text.length && /[\w.]/.test(text[i] ?? "")) i += 1;
      out += text.slice(start, i);
      last = "value";
      continue;
    }
    out += char;
    i += 1;
    last = char;
  }
  return out;
}

/** Forbidden imports in `files`, whose keys are relative to `root`. */
export function violations(root: string, files: ReadonlyMap<string, string>): string[] {
  const found: string[] = [];
  for (const [file, text] of files) {
    const uncommented = withoutComments(text);
    for (const match of uncommented.matchAll(SPECIFIER)) {
      const spec = match[1] ?? "";
      if (spec.startsWith("@operad-io/")) {
        found.push(`${file}: imports ${spec}`);
        continue;
      }
      if (!spec.startsWith(".")) continue;
      const target = relative(root, resolve(root, dirname(file), spec)).split(sep).join("/");
      if (target === "packages" || target.startsWith("packages/")) {
        found.push(`${file}: imports ${spec} (${target})`);
      }
    }
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".tsbuild" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) files.push(path);
  }
  return files;
}

function coreSources(): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of sourceFiles(CORE)) {
    files.set(relative(ROOT, path).split(sep).join("/"), readFileSync(path, "utf8"));
  }
  return files;
}

describe("core imports nothing from the old packages", () => {
  test("no file under core/ imports @operad-io or a relative path into packages/", () => {
    const files = coreSources();
    expect(files.size).toBeGreaterThan(20);
    expect(violations(ROOT, files)).toEqual([]);
  });

  test("the guard finds an @operad-io import and a relative path into packages/", () => {
    const inCore = "core/src/example.ts";
    const forbiddenPackage = ["@operad-", "io/engine"].join("");
    const packageImport = `import { x } from "${forbiddenPackage}";\n`;
    const relativePath = ["..", "..", "packages", "engine", "src", "index.ts"].join("/");
    const relativeImport = `import { y } from "${relativePath}";\n`;
    const sample = new Map([
      [inCore, packageImport],
      ["core/test/example.test.ts", relativeImport],
      ["core/src/ok.ts", 'import { join } from "node:path";\nimport { lock } from "./platform/file-lock.ts";\n'],
      ["core/src/comment.ts", `// import { x } from "${forbiddenPackage}";\n`],
    ]);
    expect(violations(ROOT, sample)).toEqual([
      `${inCore}: imports ${forbiddenPackage}`,
      `core/test/example.test.ts: imports ${relativePath} (packages/engine/src/index.ts)`,
    ]);
  });
});
