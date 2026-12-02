/**
 * The harness plugin's `signedIn`: it answers from `claude auth status`, keeps
 * the answer for a short time, and is absent when claude cannot be asked.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { inspectClaude } from "../src/claude-install.ts";
import { SIGNED_IN_CACHE_MS, createClaudeHarnessPlugin } from "../src/index.ts";

afterAll(cleanupTempRoots);

/** Writes an executable claude stand-in that runs `body` as a shell script. */
function script(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

describe("claude's signedIn answer", () => {
  test("is true when claude auth status says loggedIn true", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    script(command, `printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'`);
    const plugin = createClaudeHarnessPlugin();
    expect(await plugin.signedIn?.({ command })).toBe(true);
  });

  test("is false when claude auth status says loggedIn false", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    script(command, `printf '%s\\n' '{"loggedIn":false}'\nexit 1`);
    const plugin = createClaudeHarnessPlugin();
    expect(await plugin.signedIn?.({ command })).toBe(false);
  });

  test("is absent when a failing exit contradicts loggedIn true", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    script(command, `printf '%s\\n' '{"loggedIn":true}'
exit 1`);
    const plugin = createClaudeHarnessPlugin();
    expect(await plugin.signedIn?.({ command })).toBeUndefined();
  });

  test("is absent when claude is missing or the answer cannot be read", async () => {
    const root = await tempRoot();
    const missing = join(root, "no-claude");
    const malformed = join(root, "claude");
    script(malformed, `printf '%s\\n' 'not json'`);
    const plugin = createClaudeHarnessPlugin();
    expect(await plugin.signedIn?.({ command: missing })).toBeUndefined();
    expect(await plugin.signedIn?.({ command: malformed })).toBeUndefined();
  });

  test("two clients asking at once share one probe", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    const counter = join(root, "count");
    script(command, `printf x >> ${JSON.stringify(counter)}\nprintf '%s\\n' '{"loggedIn":true}'`);
    const plugin = createClaudeHarnessPlugin();
    const answers = await Promise.all([
      plugin.signedIn?.({ command }),
      plugin.signedIn?.({ command }),
    ]);
    expect(answers).toEqual([true, true]);
    expect(readFileSync(counter, "utf8").length).toBe(1);
  });

  test("asks claude once per cache period of minutes", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    const counter = join(root, "count");
    script(command, `printf '%s\\n' '{"loggedIn":true}'\nprintf x >> ${JSON.stringify(counter)}`);
    let clock = 1_000;
    const plugin = createClaudeHarnessPlugin({ now: () => clock });
    expect(await plugin.signedIn?.({ command })).toBe(true);
    expect(await plugin.signedIn?.({ command })).toBe(true);
    expect(existsSync(counter)).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    // A minute later the answer is still the same one: no child is spawned.
    clock += 60_000;
    expect(await plugin.signedIn?.({ command })).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(1);
    clock += SIGNED_IN_CACHE_MS - 60_000 + 1;
    expect(await plugin.signedIn?.({ command })).toBe(true);
    expect(readFileSync(counter, "utf8").length).toBe(2);
  });

  test("asks claude again inside the cache period when a fresh answer is asked for", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    script(command, `printf '%s\\n' '{"loggedIn":false}'\nexit 1`);
    const plugin = createClaudeHarnessPlugin({ now: () => 1_000 });
    expect(await plugin.signedIn?.({ command })).toBe(false);
    script(command, `printf '%s\\n' '{"loggedIn":true}'`);
    expect(await plugin.signedIn?.({ command })).toBe(false);
    expect(await plugin.signedIn?.({ command }, { fresh: true })).toBe(true);
    expect(await plugin.signedIn?.({ command })).toBe(true);
  });
});

describe("a claude whose interpreter is in a folder added to PATH while operad runs", () => {
  /** A `claude` script run by `env`, with its interpreter in a folder `PATH` did not start with. */
  async function launcher(): Promise<{ readonly command: string; readonly folder: string }> {
    const root = await tempRoot();
    const folder = join(root, "added");
    const command = join(root, "claude");
    mkdirSync(folder);
    script(
      join(folder, "claude-interpreter"),
      [
        'if [ "$2" = "--version" ]; then echo "2.1.319 (Claude Code)"; exit 0; fi',
        `printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'`,
      ].join("\n"),
    );
    writeFileSync(command, "#!/usr/bin/env claude-interpreter\n");
    chmodSync(command, 0o755);
    return { command, folder };
  }

  /** Runs `body` with `folder` appended to this process's `PATH`, as `operad` appends one. */
  async function withFolder(folder: string, body: () => Promise<void>): Promise<void> {
    const before = process.env.PATH;
    process.env.PATH = [before, folder].join(delimiter);
    try {
      await body();
    } finally {
      if (before === undefined) delete process.env.PATH;
      else process.env.PATH = before;
    }
  }

  test("answers its sign-in", async () => {
    const { command, folder } = await launcher();
    await withFolder(folder, async () => {
      expect(await createClaudeHarnessPlugin().signedIn?.({ command })).toBe(true);
    });
  });

  test("passes the check", async () => {
    const { command, folder } = await launcher();
    await withFolder(folder, async () => {
      expect(inspectClaude(command).version).toBe("2.1.319");
    });
  });
});

describe("claude's command for a person", () => {
  test("is the command setting as one shell word, and none without it", async () => {
    const plugin = createClaudeHarnessPlugin();
    expect(await plugin.interactiveCommand?.({ command: "/opt/my tools/claude" })).toBe(
      "'/opt/my tools/claude'",
    );
    expect(await plugin.interactiveCommand?.({})).toBeUndefined();
  });
});
