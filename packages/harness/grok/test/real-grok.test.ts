/**
 * One run against the real `grok agent stdio` and the owner's own Grok login.
 * It is skipped when `grok` is not on `PATH` or says it is not logged in, and
 * uses a little of the owner's quota, so it is one short prompt: a profile's
 * denied path holds a write back through the run's own `--deny` rule, and no
 * file is written.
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
    "a profile's denied path refuses a write",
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
          // Grok runs with its own permission mode, and only `full` is carried
          // (ADR 0022 D17), so the write is held by the run's own deny rule for
          // the path rather than by an ask.
          access: { level: "full", denyPaths: [join(root, "hello.txt")] } as never,
        },
      );
      expect(existsSync(join(root, "hello.txt"))).toBe(false);
      expect(result.result).not.toBe("interrupted");
      const data = (result.data ?? {}) as { log: string; usage: { costMicros: number | null } };
      expect(data.usage.costMicros).toBeNull();
      const log = await Bun.file(data.log).text();
      expect(log).toContain("hello.txt");
    },
    300_000,
  );
});
