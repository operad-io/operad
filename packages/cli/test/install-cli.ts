// A copy of the code that a test owns: what an installed operad has on disk.

import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";

const PACKAGES = join(import.meta.dir, "../..");

interface Manifest {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

function manifest(directory: string): Manifest {
  return JSON.parse(readFileSync(join(PACKAGES, directory, "package.json"), "utf8")) as Manifest;
}

/** Copies the CLI and every operad package it depends on into `<app>/node_modules`; returns the command. */
export function installCli(app: string): string {
  const directories = new Map(
    [PACKAGES, join(PACKAGES, "harness")]
      .flatMap((parent) => readdirSync(parent).map((name) => relative(PACKAGES, join(parent, name))))
      .filter((directory) => existsSync(join(PACKAGES, directory, "package.json")))
      .map((directory) => [manifest(directory).name, directory] as const),
  );
  const copied = new Set<string>();
  const queue = ["@operad-io/cli"];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const directory = directories.get(name);
    if (directory === undefined || copied.has(name)) continue;
    copied.add(name);
    cpSync(join(PACKAGES, directory), join(app, "node_modules", name), {
      recursive: true,
      filter: (source) => !["node_modules", "test"].includes(basename(source)),
    });
    queue.push(...Object.keys(manifest(directory).dependencies ?? {}));
  }
  return join(app, "node_modules", "@operad-io", "cli", "bin", "operad.ts");
}
