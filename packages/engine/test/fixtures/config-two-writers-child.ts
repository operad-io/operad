/**
 * Enables or disables one plugin and stops just before the rename until the
 * parent releases the writers. It writes `ready` when it gets there, and
 * `<ready>.waiting` when it waits for another writer's config lock.
 * Usage: bun config-two-writers-child.ts <home> <plugin> <ready> <go>
 */
import { writeFileSync } from "node:fs";
import { waitForFile } from "@operad-io/engine/testing";
import { setPluginEnabled } from "../../src/index.ts";

const [home, name, ready, go] = process.argv.slice(2);
if (home === undefined || name === undefined || ready === undefined || go === undefined) {
  throw new Error("usage: config-two-writers-child <home> <plugin> <ready> <go>");
}
await setPluginEnabled(home, name, false, { optional: {} }, {
  beforeRename: async (temporary) => {
    writeFileSync(ready, temporary);
    await waitForFile(go);
  },
  wait: async () => {
    writeFileSync(`${ready}.waiting`, "waiting\n");
    await waitForFile(go);
  },
});
