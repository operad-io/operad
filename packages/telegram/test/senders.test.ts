/** The senders a setup offers: newest first, bounded, with the name cut for reading. */

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryPluginStore, type CommandContext } from "@operad-io/engine";
import { SENDERS_SHOWN, SENDER_NAME_MAX, recordSender, runSenders } from "../src/index.ts";

test("lists the newest senders only, with a long name cut and no control characters", async () => {
  const root = await mkdtemp(join(tmpdir(), "telegram-senders-"));
  const store = new MemoryPluginStore({ root });
  try {
    for (let index = 1; index <= SENDERS_SHOWN + 2; index += 1) {
      await recordSender(store, { id: index, first_name: `Sender ${String(index)}` }, index);
    }
    const long = "A".repeat(SENDER_NAME_MAX + 20);
    await recordSender(store, { id: 99, first_name: `${long}\n\u202eB`, username: "long" }, 100);
    const text = await runSenders({ home: root, store } as unknown as CommandContext, []);
    expect(text).toContain("id 99:");
    expect(text).toContain(`"${"A".repeat(SENDER_NAME_MAX)}" (@long)`);
    expect(text).not.toContain("Sender 1:");
    expect(text).not.toContain("Sender 2:");
    expect(text).not.toContain("Sender 3:");
    expect(text).not.toContain("\u202e");
    expect(text).not.toContain("\n ");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
