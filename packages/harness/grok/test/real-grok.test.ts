/**
 * One run against the real `grok agent stdio` and the owner's own Grok login.
 * It is skipped when `grok` is not on `PATH` or says it is not logged in, and
 * uses a little of the owner's quota, so it is one short prompt: a read-only
 * profile refuses a write, and the run ends `done` with no file written.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { MemoryPluginStore, PluginRegistry } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { createGrokHarnessPlugin } from "../src/index.ts";
import { grokSignedIn } from "../src/install.ts";

afterAll(cleanupTempRoots);

const onPath = Bun.which("grok", { PATH: process.env.PATH ?? "" }) !== null;
const ready = onPath && (await grokSignedIn(["grok"])) === true;

const REFUSAL = "hi";

describe("the real grok", () => {
  test.skipIf(!ready)(
    "a read-only profile refuses a write",
    async () => {
      // A temp directory is behind a symlink on macOS, and the profile's
      // read-only ask is lexical: Grok reports the path the disk has, so the
      // run's directory must be spelled that way too.
      const root = await realpath(await tempRoot());
      const registry = new PluginRegistry([createGrokHarnessPlugin()], {
        home: root,
        cwd: root,
        store: new MemoryPluginStore({ root: join(root, "store") }),
      });
      const result = await registry.runStep(
        "grok/agent",
        {
          prompt: `Write the file hello.txt in the current directory containing exactly the word ${REFUSAL}, then stop.`,
          cwd: root,
          wallTimeSecs: 240,
        },
        {
          runId: "run-1",
          access: { level: "plan", readOnly: true } as never,
          asker: {
            ask: () => Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } }),
          } as never,
        },
      );
      // Grok cancels the turn when a call is refused (`PermissionRejected`), so
      // the run ends cancelled and the log carries the refusal.
      expect(result.result).toBe("interrupted");
      expect(existsSync(join(root, "hello.txt"))).toBe(false);
      const data = (result.data ?? {}) as { log: string; reason: string; usage: { costMicros: number | null } };
      expect(data.reason).toBe("cancelled");
      expect(data.usage.costMicros).toBeNull();
      const log = await Bun.file(data.log).text();
      expect(log).toContain('"type":"blocked"');
    },
    300_000,
  );
});
