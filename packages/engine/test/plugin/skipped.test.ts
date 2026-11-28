import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openHome } from "../../src/plugin/context.ts";
import { loadConfiguredPlugins, standInModule } from "../../src/plugin/load.ts";
import { cleanupTempRoots, tempRoot } from "./support.ts";

afterAll(cleanupTempRoots);

const LINE = "old is not provided any more";

/** A home that enables one package, with a `.txt` stand-in that names it. */
async function homeNaming(module: string) {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const note = join(root, "skipped.txt");
  writeFileSync(note, `${LINE}\n`);
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { old: { module } },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  return { home, standIns: { [module]: note } };
}

describe("an entry whose package has a `.txt` stand-in", () => {
  test("is skipped with the file's line while the package is absent, and is no load problem", async () => {
    const { home, standIns } = await homeNaming("operad-no-such-package");
    const said: string[] = [];
    const opened = await openHome({ home, standIns, onLog: (message) => said.push(message) });
    try {
      expect(said).toEqual([LINE]);
      expect(opened.problems).toEqual([]);
      expect(opened.registry.names()).toEqual([]);
      expect(opened.registry.skipped()).toEqual([{ plugin: "old", message: LINE }]);
      expect(standInModule(home, "operad-no-such-package", standIns)).toBeUndefined();
    } finally {
      opened.views.close();
      await opened.log.close();
    }
  });

  test("loads as usual once the home's project holds the package", async () => {
    const { home, standIns } = await homeNaming("operad-no-such-package");
    const project = join(home, "plugins");
    const directory = join(project, "node_modules", "operad-no-such-package");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(project, "package.json"), "{}");
    writeFileSync(join(directory, "package.json"), JSON.stringify({ main: "index.js" }));
    writeFileSync(
      join(directory, "index.js"),
      `export default { operadPlugin: 1, name: "old", kind: "domain", version: "1.0.0" };\n`,
    );
    const configured = await loadConfiguredPlugins({ home, standIns });
    expect(configured.errors).toEqual([]);
    expect(configured.skipped).toEqual([]);
    expect(configured.loaded.map((loaded) => loaded.entry.name)).toEqual(["old"]);
  });
});
