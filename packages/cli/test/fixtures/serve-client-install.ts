// `operad serve` with the package command replaced by installs the test ends: a
// client's `add` runs until the file `end-add` is in the home, and ends as a
// download that did not happen, so it changes no configuration, unless the file
// `arrive-add` is there, when it brings a plugin. Every other install, such as
// serve's own after its start, runs until `end-pi` is there and brings pi. What
// the commands do is said on stdout.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitUntil } from "@operad-io/engine/testing";
import { PI_CODING_AGENT_PACKAGE, PI_CODING_AGENT_VERSION } from "../../src/defaults.ts";
import { main } from "../../src/main.ts";

const home = process.env.OPERAD_HOME ?? "";

process.exitCode = await main(["serve"], {
  pluginInstall: async (cwd, args, _onProgress, signal) => {
    const kind = args[0] === "add" ? "add" : "pi";
    process.stdout.write(`${kind} started\n`);
    await waitUntil(() => signal?.aborted === true || existsSync(join(home, `end-${kind}`)), 60_000);
    if (signal?.aborted === true) {
      process.stdout.write(`${kind} aborted\n`);
      return { exitCode: 1, stdout: "", stderr: "" };
    }
    process.stdout.write(`${kind} ended\n`);
    if (kind === "add") {
      if (!existsSync(join(home, "arrive-add"))) return { exitCode: 1, stdout: "", stderr: "error: no such package\n" };
      const manifest = join(cwd, "package.json");
      const project = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
      writeFileSync(manifest, JSON.stringify({ ...project, dependencies: { "client-package": "1.0.0" } }));
      const added = join(cwd, "node_modules", "client-package");
      mkdirSync(added, { recursive: true });
      writeFileSync(
        join(added, "package.json"),
        JSON.stringify({ name: "client-package", version: "1.0.0", type: "module", exports: "./index.js" }),
      );
      writeFileSync(
        join(added, "index.js"),
        'export default { operadPlugin: 1, name: "client-added", kind: "domain", version: "1.0.0" };\n',
      );
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    const directory = join(cwd, "node_modules", PI_CODING_AGENT_PACKAGE);
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(join(directory, "dist", "index.js"), "export {};\n");
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        name: PI_CODING_AGENT_PACKAGE,
        version: PI_CODING_AGENT_VERSION,
        exports: { ".": "./dist/index.js" },
      }),
    );
    return { exitCode: 0, stdout: "", stderr: "" };
  },
});
