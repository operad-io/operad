import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { chatData, chatViews, dropChannel, mainChatOf } from "../src/index.ts";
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
});
