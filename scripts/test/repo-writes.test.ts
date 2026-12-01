// No test writes into the checkout the tests run from: every `operad serve`
// under test watches the code it loaded, so a file one test creates there
// reloads or ends the serves of the tests that run beside it. The sources are
// read, because a file that is written and removed again leaves nothing to find
// after a run.
//
// A write is found when its path is built, in the same file, from
// `import.meta`, `process.cwd()` or a relative string. A path that arrives as a
// parameter or an import is not followed. `.radian/` is allowed: the code watch
// skips directories whose name starts with a dot.

import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..");

/** The calls that change files, and which of their arguments name what changes. */
const WRITES = new Map<string, readonly number[]>(Object.entries({
  appendFile: [0], appendFileSync: [0], chmod: [0], chmodSync: [0], copyFile: [1], copyFileSync: [1],
  cp: [1], cpSync: [1], createWriteStream: [0], link: [1], linkSync: [1], mkdir: [0], mkdirSync: [0],
  mkdtemp: [0], mkdtempSync: [0], rename: [0, 1], renameSync: [0, 1], rm: [0], rmSync: [0], rmdir: [0],
  rmdirSync: [0], symlink: [1], symlinkSync: [1], truncate: [0], truncateSync: [0], unlink: [0],
  unlinkSync: [0], utimes: [0], utimesSync: [0], write: [0], writeFile: [0], writeFileSync: [0],
}));

/** The calls whose result is a path made of their arguments. */
const PATH_CALLS = new Set(["dirname", "fileURLToPath", "join", "normalize", "pathToFileURL", "realpathSync", "resolve"]);

function calledName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  // `write` alone is any function or stream method; only Bun's writes a file by its path.
  if (ts.isIdentifier(callee)) return callee.text === "write" ? undefined : callee.text;
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  if (callee.name.text === "write" && callee.expression.getText() !== "Bun") return undefined;
  return callee.name.text;
}

/** The lines of `source` that write to a path in the checkout. */
export function repoWrites(source: string): number[] {
  const name = "/scanned.ts";
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  // One file and no library: the checker only has to say which declaration a name means.
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost({}),
    getSourceFile: (path) => (path === name ? file : undefined),
  };
  const checker = ts.createProgram([name], { noLib: true, noResolve: true }, host).getTypeChecker();

  /** The text of a path built from the checkout, with what its names stand for; else undefined. */
  const fromCheckout = (node: ts.Node, seen: Set<ts.Node>): string | undefined => {
    const first = (nodes: readonly ts.Node[]): string | undefined => {
      const found = nodes.map((child) => fromCheckout(child, seen)).find((text) => text !== undefined);
      return found === undefined ? undefined : `${node.getText()} ${found}`;
    };
    if (ts.isMetaProperty(node)) return node.getText();
    if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration;
      if (declaration === undefined || seen.has(declaration)) return undefined;
      if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return undefined;
      seen.add(declaration);
      const found = fromCheckout(declaration.initializer, seen);
      seen.delete(declaration);
      return found;
    }
    if (ts.isPropertyAccessExpression(node)) return first([node.expression]);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return first([node.expression]);
    if (ts.isArrowFunction(node)) return ts.isBlock(node.body) ? undefined : first([node.body]);
    if (ts.isBinaryExpression(node)) return first([node.left]);
    if (ts.isTemplateExpression(node)) {
      // Only what the path starts with says where it is.
      const start = node.templateSpans[0];
      return node.head.text === "" && start !== undefined ? first([start.expression]) : undefined;
    }
    if (ts.isNewExpression(node)) return first([...(node.arguments ?? [])]);
    if (ts.isCallExpression(node)) {
      if (node.expression.getText() === "process.cwd") return node.getText();
      const called = calledName(node);
      if (called !== undefined && PATH_CALLS.has(called)) return first([...node.arguments]);
      // A helper of the file that returns such a path.
      return ts.isIdentifier(node.expression) ? first([node.expression]) : undefined;
    }
    return undefined;
  };

  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      for (const index of WRITES.get(calledName(node) ?? "") ?? []) {
        const target = node.arguments[index];
        if (target === undefined) continue;
        const relative = ts.isStringLiteralLike(target) && !target.text.startsWith("/");
        const found = relative ? target.getText() : fromCheckout(target, new Set());
        if (found === undefined || found.includes(".radian")) continue;
        lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
        break;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

describe("no test writes into the checkout", () => {
  test("a write to a path of the checkout is found", () => {
    const found = [
      `const marker = fileURLToPath(new URL("../../../engine/marker.txt", import.meta.url));\nwriteFileSync(marker, "x");`,
      `const ROOT = join(import.meta.dir, "..");\nconst made = join(ROOT, "made");\nfs.mkdirSync(made);`,
      `const at = (name: string) => join(import.meta.dir, name);\nrmSync(at("x"));`,
      `cpSync(from, join(process.cwd(), "x"));`,
      `await Bun.write(\`\${import.meta.dir}/x\`, "x");`,
      `writeFileSync("packages/engine/x", "x");`,
    ];
    for (const source of found) expect({ source, lines: repoWrites(source).length }).toEqual({ source, lines: 1 });
  });

  test("a write elsewhere, a read of the checkout and the ignored directory pass", () => {
    const passed = [
      `const root = mkdtempSync(join(tmpdir(), "x-"));\nwriteFileSync(join(root, "x"), "x");`,
      `const FIXTURE = join(import.meta.dir, "fixture");\ncpSync(FIXTURE, join(root, "copy"));\nreadFileSync(FIXTURE);`,
      `const TEST_ROOT = resolve(import.meta.dir, "..", ".radian", "test-tmp");\nmkdirSync(TEST_ROOT);`,
      `const path = import.meta.dir;\nfunction put(path: string) { writeFileSync(path, "x"); }`,
      `process.stdout.write("x");\nwriteFileSync(join(home, "x"), readFileSync(join(import.meta.dir, "x")));`,
    ];
    for (const source of passed) expect({ source, lines: repoWrites(source) }).toEqual({ source, lines: [] });
  });

  test("no source of a test does it", () => {
    const sources = ["packages/**/test/**/*.{ts,tsx}", "scripts/test/**/*.ts"].flatMap((pattern) =>
      [...new Glob(pattern).scanSync({ cwd: ROOT })].filter((path) => !path.includes("node_modules")),
    );
    expect(sources).toContain(join("packages", "cli", "test", "heavy", "reload.test.ts"));
    const found = sources
      .sort()
      .flatMap((path) => repoWrites(readFileSync(join(ROOT, path), "utf8")).map((line) => `${path}:${line}`));
    expect(found).toEqual([]);
  });
});
