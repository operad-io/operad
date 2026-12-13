import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeBinding } from "../src/native.ts";
import { findLibraryPath } from "../src/ffi.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.skipIf(findLibraryPath() === undefined)("the built library starts a node and reaches status", async () => {
  const home = mkdtempSync(join(tmpdir(), "tailscale-native-"));
  roots.push(home);
  const binding = createNativeBinding();
  const node = await binding.openNode({
    stateDir: join(home, "tailscale"),
    hostname: "operad-native-test",
    logPath: join(home, "tailscale", "tailscale.log"),
  });
  try {
    const status = await node.status();
    expect(typeof status.backend).toBe("string");
    expect(status.backend.length).toBeGreaterThan(0);

    // The accept Worker ends when the listener is closed, without a hang.
    const loop = node.openListener(80);
    await loop.ready();
    await loop.stop();
  } finally {
    await node.close();
  }
});
