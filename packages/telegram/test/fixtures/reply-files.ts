/**
 * A real process for the restart test of a reply's files. MODE=write polls one
 * update, so a chat exists, writes two files and an assistant reply carrying
 * them; MODE=send sweeps the bound chats once against a fake Bot API that
 * appends each file it takes to a file, says so and stays alive.
 * TELEGRAM_HOLD=1 makes the second file's send wait forever: the first file was
 * sent and written down, so killing the process leaves the second for the next
 * run. The test kills it either way.
 */

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chatRef, CHAT_TYPE, MESSAGE_FACT } from "@operad-io/chat";
import { FakeApi, createTelegramWorld, update } from "../support.ts";
import { ReplySender } from "../../src/replies.ts";
import { TelegramSource } from "../../src/source.ts";

const root = process.env.TELEGRAM_ROOT;
const mode = process.env.MODE;
const log = process.env.TELEGRAM_SENT;
if (root === undefined || log === undefined || (mode !== "write" && mode !== "send")) {
  console.error("usage: TELEGRAM_ROOT=... TELEGRAM_SENT=... MODE=write|send bun reply-files.ts");
  process.exit(2);
}

const world = await createTelegramWorld({ root, users: [42] });
const api = new FakeApi();
api.beforeFile = async (method, request, count) => {
  if (process.env.TELEGRAM_HOLD === "1" && count === 2) {
    process.stdout.write("held\n");
    await new Promise<never>(() => undefined);
  }
  appendFileSync(log, `${JSON.stringify({ method, name: request.name })}\n`);
};
const sender = new ReplySender(world.ctx, { api, wait: async () => undefined });

const first = join(root, "first.txt");
const second = join(root, "second.png");
writeFileSync(first, "first");
writeFileSync(second, new Uint8Array([1]));

if (mode === "write") {
  const bound = new FakeApi();
  bound.updates = [update(100, 42, 555, "hello")];
  await new TelegramSource(world.ctx, { api: bound }).poll();
  const chat = (await world.store.list(CHAT_TYPE)).objects[0];
  if (chat === undefined) throw new Error("no chat was opened");
  await world.ctx.facts.append({
    type: MESSAGE_FACT,
    object: chatRef(chat.id),
    data: {
      id: "m-reply-files",
      role: "assistant",
      from: { via: "agent", id: "default" },
      text: "",
      attachments: [
        { path: first, name: "first.txt", type: "text/plain", size: 5 },
        { path: second, name: "second.png", type: "image/png", size: 1 },
      ],
      source: { kind: "agent", ref: null },
    },
  });
  process.stdout.write("written\n");
} else {
  await sender.sweepAll();
  const lines = readFileSync(log, "utf8").trim().split("\n").filter((line) => line.length > 0);
  process.stdout.write(`files ${lines.length}\n`);
}
await new Promise<never>(() => undefined);
