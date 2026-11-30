import { join } from "node:path";
import { Glob } from "bun";
const root = join(import.meta.dir, "..");
export const engineRoots = [...new Glob("packages/{*,harness/*}/package.json").scanSync({ cwd: root })].map((m) => ({
  label: m,
  path: join(root, m, ".."),
}));
