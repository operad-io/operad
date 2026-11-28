import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Puts a `pi` in `bin` that a new home counts as its agent, so `init` installs
 * none: the check reads the package beside the command, it never runs it.
 */
export function fakePi(root: string, bin: string): void {
  const directory = join(root, "pi", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(directory, "dist", "bundle"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.5.0",
      exports: { ".": "./dist/index.js" },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(directory, "dist", "index.js"), "export const marker = \"fake pi\";\n");
  const command = join(directory, "dist", "bundle", "cli.js");
  writeFileSync(command, "#!/bin/sh\nexit 1\n");
  chmodSync(command, 0o755);
  symlinkSync(command, join(bin, "pi"));
}
