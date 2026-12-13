import { describe, expect, test } from "bun:test";
import { acpToolEvent } from "../src/acp-harness.ts";

function line(update: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update } });
}

describe("an ACP tool update for the stall timer", () => {
  test("a tool_call starts a call", () => {
    expect(acpToolEvent(line({ sessionUpdate: "tool_call", toolCallId: "t1", status: "in_progress" }))).toBe("tool-start");
  });

  test("pending and in_progress updates keep it open", () => {
    expect(acpToolEvent(line({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "pending" }))).toBeUndefined();
    expect(acpToolEvent(line({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" }))).toBeUndefined();
  });

  test("completed, failed and declined updates end it", () => {
    for (const status of ["completed", "failed", "declined", "cancelled"]) {
      expect(acpToolEvent(line({ sessionUpdate: "tool_call_update", toolCallId: "t1", status }))).toBe("tool-end");
    }
  });
});
