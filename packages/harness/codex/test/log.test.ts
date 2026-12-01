/** The stall timer's view of a question the app-server refused for holding no usable question. */

import { expect, test } from "bun:test";
import { CodexLog } from "../src/log.ts";

function log(): CodexLog {
  return new CodexLog({
    write: () => undefined,
    now: () => 1,
    cwd: "/tmp",
    profile: {},
    secrets: [],
    active: () => true,
  });
}

test("a refused request for input does not pause the stall timer", () => {
  const found = log();
  expect(
    found.toolEvent(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "item/tool/requestUserInput",
        params: { questions: [{ question: "no id?" }] },
      }),
    ),
  ).toBeUndefined();
  expect(
    found.toolEvent(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "item/tool/requestUserInput",
        params: { questions: [{ id: "loader", question: "How?" }] },
      }),
    ),
  ).toBe("tool-start");
  expect(
    found.toolEvent(JSON.stringify({ jsonrpc: "2.0", method: "serverRequest/resolved", params: { requestId: 8 } })),
  ).toBe("tool-end");
});
