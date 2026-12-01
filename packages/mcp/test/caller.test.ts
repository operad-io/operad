/**
 * The tools a chat's agent is given know the chat: the `command` tool passes it
 * to the plugin's command, which no argument of the agent's can set.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMcpTools } from "../src/index.ts";
import { callerFromArgs } from "../src/stdio.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function home(): string {
  const root = mkdtempSync(join(tmpdir(), "mcp-caller-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const plugin = join(root, "who.ts");
  writeFileSync(
    plugin,
    'export default { operadPlugin: 1, name: "who", kind: "domain", version: "0.0.0", commands: [{ name: "ami", args: "", agentMayRun: true, run: (ctx) => ctx.caller ?? "nobody" }, { name: "shut", args: "", run: () => "ran" }] };\n',
  );
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { who: { module: plugin } },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
      // What the owner lets a lead run; it opens nothing to an agent working on an object.
      mcp: { actions: ["who:shut"], confirmActions: [] },
    }),
  );
  return home;
}

async function asked(caller: string | undefined, verb = "ami"): Promise<string | undefined> {
  const tools = await openMcpTools({ home: home(), ...(caller === undefined ? {} : { caller }) });
  try {
    const result = await tools.call("command", { plugin: "who", verb });
    return result.content[0]?.text;
  } finally {
    await tools.close();
  }
}

describe("the chat the tools serve", () => {
  test("reaches the command the `command` tool runs", async () => {
    expect(await asked("chat:C-0007")).toContain("chat:C-0007");
    expect(await asked(undefined)).toContain("nobody");
  });

  test("runs a command that declares nothing for no object only", async () => {
    expect(await asked("chat:C-0007", "shut")).toBe(
      "an agent may not run this command, and nothing was changed; ask the person to run it: operad who shut",
    );
    expect(await asked(undefined, "shut")).toContain("ran");
  });

  test("is read from the server's --caller argument", () => {
    expect(callerFromArgs(["--caller", "chat:C-0007", "--home", "/h"])).toBe("chat:C-0007");
    expect(callerFromArgs(["--home", "/h"])).toBeUndefined();
  });
});
