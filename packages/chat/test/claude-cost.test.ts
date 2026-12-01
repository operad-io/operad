/**
 * A claude chat's cost is the sum of its turns, not the sum of claude's
 * running session total. claude reports `total_cost_usd` cumulatively; the
 * worker takes the earlier total off before the chat records the reply.
 */

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryPluginStore, PluginRegistry } from "@operad-io/engine";
import { stopAllKeptWorkers } from "@operad-io/engine/platform";
import { createClaudeHarnessPlugin } from "../../harness/claude/src/index.ts";
import { assistant, result, systemInit, type FakeScript } from "../../harness/claude/test/fake-claude.ts";
import {
  CHAT_TYPE,
  chatData,
  chatRef,
  createChat,
  createChatPlugin,
  MESSAGE_FACT,
  newMessageId,
  syncQueued,
} from "../src/index.ts";

const FAKE_WORKER = fileURLToPath(new URL("../../harness/claude/test/fake-worker.ts", import.meta.url));
const roots: string[] = [];
const saved = new Map<string, string | undefined>();

afterAll(async () => {
  for (const root of roots.splice(0)) {
    await stopAllKeptWorkers({ home: root }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function setEnv(name: string, value: string): void {
  if (!saved.has(name)) saved.set(name, process.env[name]);
  process.env[name] = value;
}

/** Runs one chat turn for each scripted cumulative total and gives the chat's cost after each. */
async function runTurns(totals: readonly number[]): Promise<number[]> {
  const root = await mkdtemp(join(tmpdir(), "chat-claude-cost-"));
  roots.push(root);
  const turns: FakeScript["turns"] = totals.map((total, index) => [
    ...(index === 0 ? [{ say: systemInit() }] : []),
    { say: assistant(`m${index + 1}`, `answer ${index + 1}`) },
    { say: result({ result: `answer ${index + 1}`, total_cost_usd: total }) },
  ]);
  setEnv("FAKE_SCRIPT", JSON.stringify({ turns }));
  setEnv("FAKE_RECORD", join(root, "record.jsonl"));

  const home = join(root, "home");
  const store = new MemoryPluginStore({ root: join(root, "store") });
  const registry = new PluginRegistry(
    [
      createChatPlugin(),
      createClaudeHarnessPlugin({ command: process.execPath, args: [FAKE_WORKER] }),
    ],
    { home, cwd: root, store, onLog: () => undefined },
  );
  const chat = await createChat(store, { harness: "claude", cwd: root, title: "Cost" }, "test");
  const costs: number[] = [];
  for (let index = 0; index < totals.length; index += 1) {
    await store.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      cause: "test",
      data: {
        id: newMessageId(),
        role: "user",
        from: { via: "cli", id: "tester" },
        text: `question ${index + 1}`,
        attachments: [],
        source: { kind: "cli", ref: null },
      },
    });
    await syncQueued(store, home, chat, "test");
    const object = await store.get(CHAT_TYPE, chat);
    if (object === undefined) throw new Error("no chat");
    const outcome = await registry.runStep("chat/reply", {}, {
      runId: `run-${index + 1}`,
      object: { type: "chat", id: chat, data: object.data },
      signal: new AbortController().signal,
    });
    expect(outcome.result).toBe("done");
    costs.push(chatData((await store.get(CHAT_TYPE, chat))?.data ?? {}).costMicros ?? 0);
  }
  return costs;
}

test("a resumed claude session reports each turn, so its chat costs $0.25, not $0.35", async () => {
  expect(await runTurns([0.1, 0.25])).toEqual([100_000, 250_000]);
});

test("a running total that starts again after /clear still adds that turn", async () => {
  expect(await runTurns([0.1, 0.02])).toEqual([100_000, 120_000]);
});
