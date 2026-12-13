import { afterAll, describe, expect, test } from "bun:test";
import { allMessages, chatViews, deliverResult, messageMarkdown, MESSAGE_FACT, readChat, RUN_FACT, type Delivery } from "../src/index.ts";
import { deliveriesToCarry } from "../src/model.ts";
import { cleanupRoots, reply, rig } from "./support.ts";

afterAll(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

const FULL = "Three items today. ".repeat(40).trim();

function delivery(runId: string, extra: Partial<Delivery> = {}): Delivery {
  return {
    routine: "Morning news",
    runId,
    summary: "Three items; the first is about rates.",
    text: FULL,
    from: { via: "bot", id: "Morning news" },
    ...extra,
  };
}

async function deliver(r: Rig, chat: string, item: Delivery): Promise<boolean> {
  return deliverResult({ store: r.store, facts: { append: async (input) => r.store.append({ ...input, cause: "test" }) } }, chat, item);
}

describe("a delivered result", () => {
  test("is a message of its own in the chat, headed with the routine, and starts no reply", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    expect(await deliver(r, chat, delivery("R-0001"))).toBe(true);
    const messages = allMessages(r.store, chat);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "delivery", text: FULL, delivery: { routine: "Morning news", runId: "R-0001" } });
    expect(r.calls).toHaveLength(0);
    const shown = messageMarkdown(messages[0] ?? (() => { throw new Error("no message"); })());
    expect(shown.split("\n")[0]).toContain("Routine · Morning news");
    expect(shown).toContain(FULL);
  });

  test("is recorded once for one run", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    expect(await deliver(r, chat, delivery("R-0001"))).toBe(true);
    expect(await deliver(r, chat, delivery("R-0001"))).toBe(false);
    expect(allMessages(r.store, chat)).toHaveLength(1);
  });

  test("rides on the next message as its summary, not its whole text, and only once", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    await deliver(r, chat, delivery("R-0001"));
    await deliver(r, chat, delivery("R-0002", { routine: "Dreaming", summary: "Tidied two notes." }));
    expect(r.calls).toHaveLength(1);
    await r.say(chat, "two");
    await r.round(chat);
    const prompt = String(r.calls[1]?.params.prompt);
    expect(prompt).toContain("[Routine results]");
    expect(prompt).toContain("Morning news, run R-0001: Three items; the first is about rates.");
    expect(prompt).toContain("Dreaming, run R-0002: Tidied two notes.");
    expect(prompt).toContain(`chat:<run>`);
    expect(prompt).not.toContain(FULL);
    expect(prompt.indexOf("[End of routine results]")).toBeLessThan(prompt.lastIndexOf("two"));
    await r.say(chat, "three");
    await r.round(chat);
    expect(String(r.calls[2]?.params.prompt)).not.toContain("Routine results");
  });

  test("a later round of the same run does not hide a result the run had not seen", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    const ref = { type: "chat", id: chat };
    const run = "run-two-facts";
    await r.store.append({ type: RUN_FACT, object: ref, cause: "test", data: { runId: run, agent: "pi" } });
    await r.store.append({
      type: MESSAGE_FACT,
      object: ref,
      cause: "test",
      data: {
        id: "m-answer",
        role: "assistant",
        from: { via: "pi", id: "pi" },
        text: "first answer",
        attachments: [],
        source: { kind: "pi", ref: null },
        runId: run,
      },
    });
    await deliver(r, chat, delivery("R-0001"));
    // The same run goes another round after a change of agent.
    await r.store.append({ type: RUN_FACT, object: ref, cause: "test", data: { runId: run, agent: "claude" } });
    const read = readChat(r.store, chat);
    const carried = deliveriesToCarry(read.messages, read.facts);
    expect(carried.map((message) => message.delivery.runId)).toEqual(["R-0001"]);
  });

  test("a failed run says so in the header and the carried line", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    await deliver(r, chat, delivery("R-0003", { failed: true, summary: "agent crashed", text: "agent crashed" }));
    const message = allMessages(r.store, chat)[0];
    if (message === undefined) throw new Error("no message");
    expect(messageMarkdown(message)).toContain("Routine · Morning news · failed");
    await r.say(chat, "hi");
    await r.round(chat);
    expect(String(r.calls[0]?.params.prompt)).toContain("Morning news (failed), run R-0003: agent crashed");
  });

  test("the transcript's data names the routine and the run of a delivery, and the header stays", async () => {
    const r = await rig(() => reply("ok", "s-1"));
    const chat = await r.chat();
    const file = { path: "/tmp/report.pdf", name: "report.pdf", type: "application/pdf", size: 3 };
    await deliver(r, chat, delivery("R-0001", { routineId: "bot-routine:RT-0001", attachments: [file] }));
    await deliver(r, chat, delivery("R-0002", { failed: true }));
    const object = await r.store.get("chat", chat);
    if (object === undefined) throw new Error("no chat");
    const shown = await chatViews.load(
      { store: r.store, settings: {}, plugin: "chat", home: "/tmp/none", sectionCapBytes: 256 * 1024 } as never,
      object,
      "transcript",
      {},
    );
    const data = shown.data as unknown as { deliveries?: readonly Record<string, unknown>[] };
    expect(data.deliveries).toHaveLength(2);
    expect(data.deliveries?.[0]).toMatchObject({
      routine: "Morning news",
      routineId: "bot-routine:RT-0001",
      runId: "R-0001",
      attachments: [file],
    });
    expect(data.deliveries?.[1]).toMatchObject({ runId: "R-0002", failed: true });
    expect(data.deliveries?.[1]?.routineId).toBeUndefined();
    expect(data.deliveries?.[1]?.attachments).toBeUndefined();
    expect(shown.markdown).toContain("**Routine · Morning news** ·");
  });
});
