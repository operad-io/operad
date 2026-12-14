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
      let asked = 0;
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
          // A denied path: the run's own `--deny Edit(<path>)` rule holds the
          // write, so Grok refuses it whatever the person's own allow rules say
          // (ADR 0022 D17). A read-only profile is refused at the start instead.
          access: { level: "full", denyPaths: [join(root, "hello.txt")] } as never,
          asker: {
            ask: () => {
              asked += 1;
              return Promise.resolve({ kind: "answered", answer: { choice: "reject_once" } });
            },
          } as never,
        },
      );
      expect(existsSync(join(root, "hello.txt"))).toBe(false);
      // The refusal itself, not a substring of the log: Grok refuses the call
      // with its own deny rule, without asking operad at all. The model may call
      // another tool first, so the write is found wherever it is.
      const data = (result.data ?? {}) as {
        log: string;
        reason?: string;
        usage: { costMicros: number | null };
      };
      expect(data.usage.costMicros).toBeNull();
      const log = await Bun.file(data.log).text();
      const lines = log
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const write = lines.find(
        (line) =>
          line["type"] === "tool_execution_start" &&
          String(line["toolName"] ?? "").includes("write") &&
          String(line["input"] ?? "").includes("hello.txt"),
      );
      expect(write).toBeDefined();
      const ended = lines.find(
        (line) => line["type"] === "tool_execution_end" && line["toolCallId"] === write?.["toolCallId"],
      );
      // The refusal is the call ending as an error with the rule's reason; the
      // model is told and the turn then ends on its own word.
      expect(ended?.["isError"]).toBe(true);
      // Nobody was asked: the deny rule held it, not the run's permission bridge.
      expect(asked).toBe(0);
      expect(result.result).toBe("done");
    },
    300_000,
  );
});
