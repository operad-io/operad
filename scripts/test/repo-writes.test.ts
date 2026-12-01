// No test writes into the checkout the tests run from: every `operad serve`
// under test watches the code it loaded, so a file one test creates there
// reloads or ends the serves of the tests that run beside it. The sources are
// read, because a file that is written and removed again leaves nothing to find
// after a run.
//
// A write is found when its path is built, in the same file, from
// `import.meta`, `process.cwd()`, a relative string, a helper that returns one
// (a variable, a function, a property or a destructured name of an object
// literal) or a call such as `join`, `resolve` or `.replace()` on one. A path
// that arrives as a parameter or an import is not followed. A write is a call
// that changes a file, `open`/`openSync` with a writing flag, and
// `Bun.file(path)`'s writer, write, delete and unlink; a read is not.
// `.radian/` is allowed: the code watch skips directories whose name starts
// with a dot.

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

/** The calls that open a file, which only write when their flag says so. */
const OPENS = new Set(["open", "openSync"]);

/** The calls whose result is a path made of their arguments. */
const PATH_CALLS = new Set(["dirname", "fileURLToPath", "join", "normalize", "pathToFileURL", "realpathSync", "resolve"]);

/** The methods whose result is the path they are called on, changed. */
const PATH_METHODS = new Set(["replace", "replaceAll"]);

/** The methods of `Bun.file(path)` that change that file. */
const FILE_WRITES = new Set(["delete", "unlink", "write", "writer"]);

function calledName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  // `write` alone is any function or stream method; only Bun's writes a file by its path.
  if (ts.isIdentifier(callee)) return callee.text === "write" ? undefined : callee.text;
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  if (callee.name.text === "write" && callee.expression.getText() !== "Bun") return undefined;
  return callee.name.text;
}

/** Whether a path string names a place of its own rather than one under the checkout. */
function isAbsolutePath(text: string): boolean {
  return text.startsWith("/") || text.startsWith("\\") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(text);
}

/** Whether the flag argument of `open` allows the file to change. */
function opensForWriting(flags: ts.Node | undefined): boolean {
  if (flags === undefined) return false;
  if (ts.isStringLiteralLike(flags)) return /[wa+]/.test(flags.text);
  if (ts.isNumericLiteral(flags)) {
    const value = Number(flags.text);
    // O_WRONLY and O_RDWR are 1 and 2; O_CREAT, O_TRUNC and O_APPEND change the file too.
    return (value & (0o1 | 0o2 | 0o100 | 0o1000 | 0o2000)) !== 0;
  }
  // A flag computed elsewhere may write.
  return true;
}

/** The `Bun.file(path)` call that `node` is, if it is one. */
function bunFileCall(node: ts.Node): ts.CallExpression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (node.expression.name.text !== "file" || node.expression.expression.getText() !== "Bun") return undefined;
  return node;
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

  const declarationOf = (identifier: ts.Identifier): ts.Declaration | undefined => {
    const symbol = ts.isShorthandPropertyAssignment(identifier.parent)
      ? checker.getShorthandAssignmentValueSymbol(identifier.parent)
      : checker.getSymbolAtLocation(identifier);
    return symbol?.valueDeclaration;
  };

  /** The expression an object literal gives a name, if `literal` has that name. */
  const propertyInitializer = (literal: ts.ObjectLiteralExpression, property: string): ts.Expression | undefined => {
    for (const member of literal.properties) {
      if (ts.isPropertyAssignment(member)) {
        const named = ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name) ? member.name.text : undefined;
        if (named === property) return member.initializer;
      }
      if (ts.isShorthandPropertyAssignment(member) && member.name.text === property) return member.name;
    }
    return undefined;
  };

  /** The object literal an expression stands for, following the names of the file. */
  const objectLiteralOf = (node: ts.Node, seen: Set<ts.Node>): ts.ObjectLiteralExpression | undefined => {
    const unwrapped = ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
      ? node.expression
      : node;
    if (ts.isObjectLiteralExpression(unwrapped)) return unwrapped;
    if (ts.isIdentifier(unwrapped)) {
      const declaration = declarationOf(unwrapped);
      if (declaration === undefined || seen.has(declaration)) return undefined;
      if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return undefined;
      seen.add(declaration);
      const found = objectLiteralOf(declaration.initializer, seen);
      seen.delete(declaration);
      return found;
    }
    if (ts.isPropertyAccessExpression(unwrapped)) {
      const holder = objectLiteralOf(unwrapped.expression, seen);
      const initializer = holder === undefined ? undefined : propertyInitializer(holder, unwrapped.name.text);
      return initializer === undefined ? undefined : objectLiteralOf(initializer, seen);
    }
    return undefined;
  };

  /** The text of the path a declared name stands for, guarded against a cycle. */
  const declaredPath = (declaration: ts.Declaration, seen: Set<ts.Node>): string | undefined => {
    if (seen.has(declaration)) return undefined;
    seen.add(declaration);
    let found: string | undefined;
    if (ts.isVariableDeclaration(declaration)) {
      found = declaration.initializer === undefined ? undefined : fromCheckout(declaration.initializer, seen);
    } else if (ts.isBindingElement(declaration)) {
      const pattern = declaration.parent;
      const holder = pattern.parent;
      if (ts.isObjectBindingPattern(pattern) && ts.isVariableDeclaration(holder) && holder.initializer !== undefined) {
        const key = declaration.propertyName ?? declaration.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) found = propertyPath(holder.initializer, key.text, seen);
      }
    } else if (ts.isFunctionDeclaration(declaration) || ts.isFunctionExpression(declaration)) {
      found = returnedPath(declaration, seen);
    }
    seen.delete(declaration);
    return found;
  };

  /** The text of the path a property of an object literal stands for. */
  const propertyPath = (objectNode: ts.Node, property: string, seen: Set<ts.Node>): string | undefined => {
    const literal = objectLiteralOf(objectNode, seen);
    const initializer = literal === undefined ? undefined : propertyInitializer(literal, property);
    return initializer === undefined ? undefined : fromCheckout(initializer, seen);
  };

  /** The text of the first path a function of the file returns. */
  const returnedPath = (fn: ts.FunctionLikeDeclaration, seen: Set<ts.Node>): string | undefined => {
    const body = fn.body;
    if (body === undefined) return undefined;
    if (!ts.isBlock(body)) return fromCheckout(body, seen);
    let found: string | undefined;
    const walk = (node: ts.Node): void => {
      if (found !== undefined) return;
      if (ts.isReturnStatement(node)) {
        if (node.expression !== undefined) found = fromCheckout(node.expression, seen);
        return;
      }
      if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return;
      if (ts.isMethodDeclaration(node)) return;
      ts.forEachChild(node, walk);
    };
    walk(body);
    return found;
  };

  /** The text of a path built from the checkout, with what its names stand for; else undefined. */
  const fromCheckout = (node: ts.Node, seen: Set<ts.Node>): string | undefined => {
    const first = (nodes: readonly ts.Node[]): string | undefined => {
      const found = nodes.map((child) => fromCheckout(child, seen)).find((text) => text !== undefined);
      return found === undefined ? undefined : `${node.getText()} ${found}`;
    };
    if (ts.isStringLiteralLike(node)) {
      // An empty string names nothing; a full path or a URL names a place of its own.
      return node.text === "" || isAbsolutePath(node.text) ? undefined : node.getText();
    }
    if (ts.isMetaProperty(node)) return node.getText();
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      return declaration === undefined ? undefined : declaredPath(declaration, seen);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const held = propertyPath(node.expression, node.name.text, seen);
      return held === undefined ? first([node.expression]) : `${node.getText()} ${held}`;
    }
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression !== undefined && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
      const held = key === undefined ? undefined : propertyPath(node.expression, key, seen);
      return held === undefined ? first([node.expression]) : `${node.getText()} ${held}`;
    }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
      return first([node.expression]);
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return returnedPath(node, seen);
    if (ts.isBinaryExpression(node)) return first([node.left]);
    if (ts.isTemplateExpression(node)) {
      // Only what the path starts with says where it is.
      const start = node.templateSpans[0];
      return node.head.text === "" && start !== undefined ? first([start.expression]) : undefined;
    }
    if (ts.isNewExpression(node)) {
      // A URL or another wrapper is named by any of its arguments: a dynamic
      // relative name is resolved against the base that comes after it.
      return first(node.arguments ?? []);
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.getText() === "process.cwd") return node.getText();
      const called = calledName(node);
      if (called !== undefined && PATH_CALLS.has(called)) {
        // Only the first argument says where the path is.
        const [root] = node.arguments;
        return root === undefined ? undefined : first([root]);
      }
      if (called !== undefined && PATH_METHODS.has(called) && ts.isPropertyAccessExpression(node.expression)) {
        return first([node.expression.expression]);
      }
      // `Bun.file(path)` names the file of a write, not a path of its own.
      if (bunFileCall(node) !== undefined) {
        const [target] = node.arguments;
        return target === undefined ? undefined : first([target]);
      }
      // A helper of the file that returns such a path.
      return ts.isIdentifier(node.expression) ? first([node.expression]) : undefined;
    }
    return undefined;
  };

  /** Whether a call opens a file: `fs`'s `open`/`openSync`, or one imported from it. */
  const opensFile = (call: ts.CallExpression): boolean => {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) {
      if (!OPENS.has(callee.text)) return false;
      const declaration = declarationOf(callee);
      // A name of the file with no declaration is an import this scan does not resolve.
      return declaration === undefined || ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration);
    }
    if (!ts.isPropertyAccessExpression(callee) || !OPENS.has(callee.name.text)) return false;
    return ["fs", "fsp", "promises", "fs.promises", "fsp.promises"].includes(callee.expression.getText());
  };

  /** The arguments of a call that name a file it changes. */
  const writeTargets = (call: ts.CallExpression): readonly ts.Expression[] => {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee) && FILE_WRITES.has(callee.name.text)) {
      const file = bunFileCall(callee.expression);
      const target = file?.arguments[0];
      if (target !== undefined) return [target];
    }
    if (opensFile(call)) {
      const target = call.arguments[0];
      return opensForWriting(call.arguments[1]) && target !== undefined ? [target] : [];
    }
    const called = calledName(call);
    const indexes = called === undefined ? [] : WRITES.get(called) ?? [];
    return indexes.flatMap((index) => {
      const target = call.arguments[index];
      return target === undefined ? [] : [target];
    });
  };

  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // A rename names two files; a write into either one is found.
      for (const target of writeTargets(node)) {
        const found = fromCheckout(target, new Set());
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
      `function at(name: string) { return join(import.meta.dir, name); }\nrmSync(at("x"));`,
      `const CHECKOUT = { engine: join(import.meta.dir, "engine") };\nwriteFileSync(CHECKOUT.engine, "x");`,
      `const CHECKOUT = { engine: join(import.meta.dir, "engine") };\nconst { engine } = CHECKOUT;\nwriteFileSync(engine, "x");`,
      `const marker = fileURLToPath(new URL("../../../engine/marker.txt", import.meta.url));\nwriteFileSync(marker.replace(".txt", ".md"), "x");`,
      `cpSync(from, join(process.cwd(), "x"));`,
      `await Bun.write(\`\${import.meta.dir}/x\`, "x");`,
      `writeFileSync("packages/engine/x", "x");`,
      `writeFileSync(join("packages/engine", "x"), "x");`,
      `const fd = openSync(join(import.meta.dir, "x"), "w");`,
      `renameSync(join(tmpdir(), "a"), join(import.meta.dir, "b"));`,
      `writeFileSync(new URL(\`./fx/\${name}\`, import.meta.url), "x");`,
      `writeFileSync(new URL(name, import.meta.url), "x");`,
      `openSync(join(import.meta.dir, "x"), "a");`,
      `Bun.file(join(import.meta.dir, "x")).writer();`,
      `await Bun.file(join(import.meta.dir, "x")).delete();`,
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
      `const fd = openSync(join(import.meta.dir, "x"), "r");`,
      `await Bun.file(join(import.meta.dir, "x")).text();`,
      `const CHECKOUT = { engine: enginePath };\nwriteFileSync(CHECKOUT.engine, "x");`,
      `function at(name: string) { return name; }\nwriteFileSync(at(absolute), "x");`,
      `const under = join(tmpdir(), "x");\nwriteFileSync(under.replace("a", "b"), "x");`,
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
