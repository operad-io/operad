import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ObjectStore } from "@operad-io/engine";
import { chatData, chatViews, dropChannel, mainChatOf, withQueueLock } from "../src/index.ts";
import { cleanupRoots, reply, rig } from "./support.ts";

afterAll(cleanupRoots);

describe("a chat row's channels", () => {
  test("a bound chat's row lists its channels, and an unbound chat's has none", async () => {
    const r = await rig(async () => reply("ok"));
    const unbound = await r.store.get("chat", await r.chat());
    const bound = await r.store.get("chat", await r.chat({ channels: ["telegram:42"] }));
    if (unbound === undefined || bound === undefined) throw new Error("no chat");
    expect(chatViews.row(unbound).data?.channels).toBeUndefined();
    expect(chatViews.row(bound).data?.channels).toEqual(["telegram:42"]);
  });

  test("the chat plugin drops a gone topic channel, keeps the chat open, and it is never the main chat", async () => {
    const r = await rig(async () => reply("ok"));
    const topic = await r.chat({ parent: "bot:default", channels: ["telegram:42:7"] });
    const bound = await r.chat({ parent: "bot:default", channels: ["telegram:42"] });
    expect(await mainChatOf(r.store, "bot:default")).toBe(bound);

    expect(await dropChannel(join(r.root, "home"), r.store, "telegram:42:7", "test")).toBe(1);
    const after = await r.store.get("chat", topic);
    if (after === undefined) throw new Error("the topic chat is gone");
    expect(chatData(after.data).closed).toBe(false);
    expect(chatData(after.data).channels).toEqual([]);
    expect(chatData(after.data).topicLost).toBe(true);
    expect(await mainChatOf(r.store, "bot:default")).toBe(bound);

    const main = await r.store.get("chat", bound);
    if (main === undefined) throw new Error("the main chat is gone");
    await r.store.put("chat", bound, { ...main.data, closed: true }, "test");
    // With no chat bound any more, the chat that lost its topic is still not the main one.
    expect(await mainChatOf(r.store, "bot:default")).toBeUndefined();
  });

  test("the channel drop holds the chat's queue lock, so a reply's write cannot put the channel back", async () => {
    const r = await rig(async () => reply("ok"));
    const chat = await r.chat({ parent: "bot:default", channels: ["telegram:42:7"] });
    const home = join(r.root, "home");
    let pause = true;
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    let resume!: () => void;
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    // The drop reads the chat and then holds its lock while the test lets a
    // reply's own queue-locked write try to run. Without the lock that write
    // would finish first and put the chat's old data, channel included, back.
    const store: ObjectStore = new Proxy(r.store, {
      get(target, property) {
        if (property === "get") {
          return async (type: string, id: string) => {
            const value = target.get(type, id);
            if (pause && type === "chat" && id === chat) {
              pause = false;
              readStarted();
              await held;
            }
            return value;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const dropping = dropChannel(home, store, "telegram:42:7", "test");
    await started;

    let acquired = false;
    const replyWrite = withQueueLock(home, chat, () => {
      acquired = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(acquired).toBe(false);
    } finally {
      // Release the drop even when the lock is missing, so the failure is not a hang.
      resume();
      await dropping;
      await replyWrite;
    }
    expect(acquired).toBe(true);
    const after = await r.store.get("chat", chat);
    if (after === undefined) throw new Error("the chat is gone");
    expect(chatData(after.data).channels).toEqual([]);
    expect(chatData(after.data).topicLost).toBe(true);
  });
});
