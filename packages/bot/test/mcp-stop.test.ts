import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StdioServer } from "../src/mcp-client.ts";

const FIXTURE = join(import.meta.dir, "mcp-stop-fixture.ts");

test("an MCP server on Windows is asked to stop by closing its standard input, not by a signal", async () => {
  const root = mkdtempSync(join(tmpdir(), "operad-mcp-stop-"));
  const marker = join(root, "how");
  const server = new StdioServer({
    command: process.execPath,
    args: [FIXTURE, marker],
    cwd: root,
    env: { PATH: process.env.PATH ?? "" },
    platform: "win32",
    timeoutMs: 5_000,
  });
  try {
    await server.close();
    expect(readFileSync(marker, "utf8")).toBe("end");
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
