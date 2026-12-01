import { describe, expect, test } from "bun:test";
import { serveSpawnOptions } from "../src/autostart.ts";

describe("a serve the TUI starts", () => {
  test("is detached everywhere and has no console window on Windows", () => {
    expect(serveSpawnOptions("win32")).toEqual({ detached: true, windowsHide: true });
    expect(serveSpawnOptions("darwin")).toEqual({ detached: true, windowsHide: false });
    expect(serveSpawnOptions("linux")).toEqual({ detached: true, windowsHide: false });
  });
});
