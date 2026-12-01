/**
 * Every write of a task in the shipped source passes `TASK_PUT_OPTIONS`, so it
 * records the task's content facts with it (ADR 0005 D4). A write that left
 * the option out would skip them without any error. Like the platform-rule
 * test, it reads the sources of every package.
 */

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";

const ROOT = join(import.meta.dir, "..", "..", "..");

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path));
    else if (name.endsWith(".ts")) found.push(path);
  }
  return found;
}

/** Every `src` tree in the workspace: the code that ships. */
function sourceTrees(): string[] {
  const packages = join(ROOT, "packages");
  const dirs = readdirSync(packages).flatMap((name) => {
    const path = join(packages, name);
    // A group directory (packages/harness/) holds packages one level down.
    return name === "harness" ? readdirSync(path).map((child) => join(path, child)) : [path];
  });
  return dirs
    .map((dir) => join(dir, "src"))
    .filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
}

/** The object type argument of a task write, as the source spells it. */
const TASK_TYPE_ARGUMENTS = new Set(['"task"', "'task'", "`task`", "TASK_TYPE"]);

interface TaskPut {
  readonly where: string;
  readonly options: string | undefined;
}

/** Each `.put(` call whose object type is a task, with its options argument. */
export function taskPuts(path: string, text: string): TaskPut[] {
  const found: TaskPut[] = [];
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "put"
    ) {
      const first = node.arguments[0];
      if (first !== undefined && TASK_TYPE_ARGUMENTS.has(first.getText(file))) {
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
        found.push({ where: `${path}:${line}`, options: node.arguments[4]?.getText(file) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("the scan finds a task write and reads its options", () => {
  const text = [
    'await store.put("task", id, data, "dev:x", TASK_PUT_OPTIONS);',
    "await ctx.store.put(TASK_TYPE, id, data, cause);",
    'await store.put("plan", id, data, cause);',
  ].join("\n");
  expect(taskPuts("example.ts", text)).toEqual([
    { where: "example.ts:1", options: "TASK_PUT_OPTIONS" },
    { where: "example.ts:2", options: undefined },
  ]);
});

test("every task write in packages/*/src passes TASK_PUT_OPTIONS", () => {
  const puts = sourceTrees().flatMap((tree) =>
    sourceFiles(tree).flatMap((path) => taskPuts(relative(ROOT, path), readFileSync(path, "utf8"))),
  );
  expect(puts.length).toBeGreaterThan(0);
  expect(puts.filter((put) => put.options !== "TASK_PUT_OPTIONS").map((put) => put.where)).toEqual([]);
});
