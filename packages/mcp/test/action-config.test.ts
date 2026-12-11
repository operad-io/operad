/**
 * The home's MCP allow lists are read against the loaded plugins: an entry no
 * plugin defines is warned about at start, and the instructions promise only
 * the actions that exist.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, makeHome } from "@operad-io/engine/testing";
import { DEFAULT_MCP } from "@operad-io/engine";
import { PROTOCOL_VERSION } from "../src/index.ts";
import { actionConfigWarnings } from "../src/policy.ts";
import { openSession } from "./session.ts";

afterAll(cleanupTempRoots);

const DEMO = fileURLToPath(
  new URL("../../engine/test/fixtures/plugins/presentation.ts", import.meta.url),
);
const COMMAND = fileURLToPath(
  new URL("./fixtures/kernel-command.ts", import.meta.url),
);
const REFUSED = fileURLToPath(
  new URL("./fixtures/refused.ts", import.meta.url),
);

function instructionsOf(response: Record<string, unknown>): string {
  const result = response["result"];
  if (typeof result !== "object" || result === null || !("instructions" in result)) {
    throw new Error("the initialize result has no instructions");
  }
  return String(result.instructions);
}

describe("the MCP allow lists and the loaded plugins", () => {
  test("start warns about an entry no plugin defines and promises only the actions that exist", async () => {
    const { home } = await makeHome({
      plugins: [DEMO],
      extra: {
        mcp: {
          actions: ["demo:approve", "demo:ghost"],
          confirmActions: ["demo:ghost"],
        },
      },
    });
    const child = openSession(home);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      const instructions = instructionsOf(initialized);
      expect(instructions).toContain("demo:approve");
      expect(instructions).not.toContain("demo:ghost");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.err).toContain(
        'mcp.actions: "demo:ghost" is not defined by a loaded plugin',
      );
      expect(closed.err).toContain(
        'mcp.confirmActions: "demo:ghost" is not defined by a loaded plugin',
      );
    }
  });

  test("a plugin that did not load is named instead of its actions being called unknown", async () => {
    const { home } = await makeHome({
      plugins: { gone: { module: "/nonexistent/operad-gone/gone.ts" } },
      extra: {
        mcp: {
          actions: ["gone:hold"],
          confirmActions: [],
        },
      },
    });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.err).toContain(
        'mcp.actions: "gone:hold" belongs to plugin "gone", which did not load',
      );
      expect(closed.err).not.toContain(
        'mcp.actions: "gone:hold" is not defined by a loaded plugin',
      );
    }
  });

  test("a plugin the registry refused is named too", async () => {
    const { home } = await makeHome({
      plugins: [REFUSED],
      extra: {
        mcp: {
          actions: ["refused:hold"],
          confirmActions: [],
        },
      },
    });
    const child = openSession(home);
    try {
      await child.request(1, "initialize", { protocolVersion: PROTOCOL_VERSION });
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.err).toContain(
        'mcp.actions: "refused:hold" belongs to plugin "refused", which did not load',
      );
    }
  });

  test("a plugin the load skipped is named too, instead of its entry being called unknown", () => {
    const warnings = actionConfigWarnings({
      config: {
        plugins: [
          { name: "terminal", module: "@operad-io/terminal", enabled: true, settings: {} },
        ],
        mcp: { ...DEFAULT_MCP, actions: ["terminal:open"] },
      },
      registry: {
        names: () => [],
        actions: () => [],
        commandNames: () => [],
        refusals: () => [],
        skipped: () => [{ plugin: "terminal", message: "terminal is skipped" }],
      },
    });
    expect(warnings).toEqual([
      {
        key: "mcp.actions",
        entry: "terminal:open",
        message: 'mcp.actions: "terminal:open" belongs to plugin "terminal", which did not load',
      },
    ]);
  });

  test("a command grant in mcp.actions is defined, and no action is promised for it", async () => {
    const { home } = await makeHome({
      plugins: [COMMAND],
      extra: {
        mcp: {
          actions: ["echo:show"],
          confirmActions: [],
        },
      },
    });
    const child = openSession(home);
    try {
      const initialized = await child.request(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(instructionsOf(initialized)).not.toContain("echo:show");
    } finally {
      const closed = await child.close();
      expect(closed.code).toBe(0);
      expect(closed.err).not.toContain('mcp.actions: "echo:show"');
    }
  });
});
