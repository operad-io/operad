import { describe, expect, test } from "bun:test";
import { operadToolsOf, readOperadTools, serverCommand } from "../src/index.ts";

describe("operad's tools of a chat", () => {
  test("keep the chat from a step's params to the server a harness starts", () => {
    const given = { home: "/h", caller: "chat:C-0007" };
    const read = readOperadTools({ operadTools: given });
    expect(read).toEqual({ ok: true, value: given });
    const tools = operadToolsOf(given);
    expect(tools).toEqual(given);
    const args = tools === undefined ? [] : serverCommand(tools).args;
    expect(args.slice(-4)).toEqual(["--caller", "chat:C-0007", "--home", "/h"]);
  });

  test("name no chat when none is given", () => {
    expect(operadToolsOf({ home: "/h" })).toEqual({ home: "/h" });
    expect(serverCommand({ home: "/h" }).args).not.toContain("--caller");
  });
});
