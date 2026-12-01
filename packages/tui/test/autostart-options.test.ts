import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { spawn } from "node:child_process";
import { serveSpawnOptions, spawnServe } from "../src/autostart.ts";

describe("a serve the TUI starts", () => {
  test("is detached everywhere and has no console window on Windows", () => {
    expect(serveSpawnOptions("win32")).toEqual({ detached: true, windowsHide: true });
    expect(serveSpawnOptions("darwin")).toEqual({ detached: true, windowsHide: false });
    expect(serveSpawnOptions("linux")).toEqual({ detached: true, windowsHide: false });
  });

  test("spawnServe passes those options to the real spawn", () => {
    const root = mkdtempSync(join(tmpdir(), "operad-autostart-"));
    try {
      const calls: { command: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
      const start = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
        calls.push({ command, args, options });
        return {
          pid: 123,
          once: () => undefined,
          unref: () => undefined,
        };
      }) as unknown as typeof spawn;
      const spawner = spawnServe(root, join(root, "operad.ts"), start);
      const started = spawner(join(root, "serve.log"));
      expect(started.pid).toBe(123);
      expect(calls).toHaveLength(1);
      const call = calls[0];
      expect(call?.command).toBe(process.execPath);
      expect(call?.args).toEqual([join(root, "operad.ts"), "serve"]);
      expect(call?.options["detached"]).toBe(true);
      expect(call?.options["windowsHide"]).toBe(process.platform === "win32");
      expect(call?.options["cwd"]).toBe(root);
      expect(call?.options["stdio"]).toHaveLength(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
