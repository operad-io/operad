/**
 * Run when `@operad-io/mcp` is packed (ADR 0030 D22): copies the repository's
 * `docs/user` and `docs/plugins` into the package, so an install has them. Each
 * file is replaced whole and no current page is removed first, so another pack
 * of the same checkout never reads a page that is half there.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

for (const folder of ["user", "plugins"]) {
  const source = join(root, "..", "..", "docs", folder);
  const target = join(root, "docs", folder);
  const pages = readdirSync(source).filter((name) => name.endsWith(".md"));
  if (pages.length === 0) throw new Error(`${source}: there are no pages to pack`);
  mkdirSync(target, { recursive: true });
  // The parts are written outside the packed folder, so a concurrent pack or a
  // killed one never leaves a half page where it would be read or packed.
  const staging = mkdtempSync(join(root, `.pack-${folder}-`));
  try {
    for (const name of pages) {
      const part = join(staging, name);
      writeFileSync(part, readFileSync(join(source, name)));
      renameSync(part, join(target, name));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  // A page the repository no longer has is not shipped.
  for (const name of readdirSync(target)) {
    if (name.endsWith(".md") && !pages.includes(name)) rmSync(join(target, name), { force: true });
  }
}
