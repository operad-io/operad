import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Views, type PluginStepResult } from "@operad-io/engine";
import { allMessages, CHAT_TYPE, chatData, chatViews, MODEL_FACT, startingModel } from "../src/index.ts";
import { queueLockPath } from "../src/queue.ts";
import { cleanupRoots, reply, rig } from "./support.ts";

afterAll(cleanupRoots);

const MODELS = { list: ["small", "large"], default: "small" } as const;

type Rig = Awaited<ReturnType<typeof rig>>;

async function act(r: Rig, chat: string, args: Record<string, unknown>) {
  const object = await r.store.get(CHAT_TYPE, chat);
  if (object === undefined) throw new Error("no chat");
  return r.registry.runAction("chat/model", args, {
    object: { type: CHAT_TYPE, id: chat, data: object.data },
    actor: { via: "cli", id: "me" },
  });
}

async function offered(r: Rig, chat: string) {
  const views = new Views({ registry: r.registry, store: r.store, onLog: () => undefined });
  return (await views.get(`${CHAT_TYPE}:${chat}`)).actions.find((a) => a.name === "chat:model");
}

describe("chat:model", () => {
  test("the next reply uses the changed model, and the history says who changed it and to what", async () => {
    const r = await rig(() => reply("ok"), MODELS);
    const chat = await r.chat({ model: "small" });
    await r.say(chat, "one");
    await r.round(chat);
    expect(r.calls[0]?.params.args).toEqual(["--model", "small"]);

    await act(r, chat, { model: "large" });
    await r.say(chat, "two");
    await r.round(chat);
    expect(r.calls[1]?.params.args).toEqual(["--model", "large"]);

    const facts = r.store.facts({ type: CHAT_TYPE, id: chat }).facts.filter((fact) => fact.type === MODEL_FACT);
    expect(facts.map((fact) => fact.data)).toEqual([{ by: { via: "cli", id: "me" }, from: "small", to: "large" }]);
    expect(chatViews.row((await r.store.get(CHAT_TYPE, chat)) as never).note).toBe("fake · large");
  });

  test("a model the agent does not list is refused by name", async () => {
    const r = await rig(() => reply("ok"), MODELS);
    const chat = await r.chat({ model: "small" });
    await expect(act(r, chat, { model: "huge" })).rejects.toThrow(/huge/);
  });

  test("the argument is an enum of the agent's models", async () => {
    const r = await rig(() => reply("ok"), MODELS);
    const chat = await r.chat({ model: "small" });
    const action = await offered(r, chat);
    expect(action?.args?.properties?.model?.enum).toEqual(["small", "large"]);
  });

  test("the argument carries what the agent knows about each model", async () => {
    const r = await rig(() => reply("ok"), {
      list: ["small", "large"],
      default: "small",
      windows: { large: 200_000 },
      info: {
        small: { id: "small", name: "Small", provider: "fake", capabilities: ["vision"] },
        large: { id: "large", name: "Large", provider: "fake", window: 200_000, capabilities: ["reasoning", "tools"] },
      },
    });
    const chat = await r.chat({ model: "small" });
    const action = await offered(r, chat);
    expect(action?.args?.properties?.model?.info).toEqual({
      small: { id: "small", name: "Small", provider: "fake", capabilities: ["vision"] },
      large: { id: "large", name: "Large", provider: "fake", window: 200_000, capabilities: ["reasoning", "tools"] },
    });
  });

  test("a closed chat does not offer it", async () => {
    const r = await rig(() => reply("ok"), MODELS);
    const chat = await r.chat({ model: "small" });
    await r.registry.runAction("chat/close", {}, {
      object: { type: CHAT_TYPE, id: chat, data: (await r.store.get(CHAT_TYPE, chat))?.data ?? {} },
      actor: { via: "cli", id: "me" },
    });
    const object = await r.store.get(CHAT_TYPE, chat);
    expect(chatData(object?.data ?? {}).closed).toBe(true);
    expect(await offered(r, chat)).toBeUndefined();
    await expect(act(r, chat, { model: "large" })).rejects.toThrow(/closed/);
  });
});

describe("the reply and the model", () => {
  test("a model the agent cannot take fails the reply naming it, and the agent is never called", async () => {
    const r = await rig(() => reply("ok"), MODELS);
    const chat = await r.chat({ model: "huge" });
    await r.say(chat, "hi");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(JSON.stringify(result.data)).toContain("huge");
    expect(r.calls).toHaveLength(0);
    expect(allMessages(r.store, chat).filter((m) => m.role === "assistant")).toHaveLength(0);
  });

  test("a chat that stores no model passes none", async () => {
    const r = await rig(() => reply("ok"));
    const chat = await r.chat();
    await r.say(chat, "hi");
    await r.round(chat);
    expect(r.calls[0]?.params.args).toBeUndefined();
  });

  test("a first reply with a named model waits for the list, then passes by it", async () => {
    let release: (value: typeof MODELS) => void = () => undefined;
    const waiting = new Promise<typeof MODELS>((resolve) => {
      release = resolve;
    });
    let seen: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      seen = resolve;
    });
    const r = await rig(
      () => reply("ok"),
      undefined,
      undefined,
      "fake",
      [],
      undefined,
      async () => {
        seen();
        return await waiting;
      },
    );
    const chat = await r.chat({ model: "large" });
    await r.say(chat, "hi");
    const round = r.round(chat);
    await started;
    expect(r.calls).toHaveLength(0);
    release(MODELS);
    expect((await round).result).toBe("done");
    expect(r.calls[0]?.params.args).toEqual(["--model", "large"]);
  });

  test("a first reply waits for the list, then fails by name when it lacks the model", async () => {
    const r = await rig(
      () => reply("ok"),
      undefined,
      undefined,
      "fake",
      [],
      undefined,
      async () => ({ list: ["small"], default: "small" }),
    );
    const chat = await r.chat({ model: "huge" });
    await r.say(chat, "hi");
    const result = await r.round(chat);
    expect(result.result).toBe("failed");
    expect(JSON.stringify(result.data)).toContain("huge");
    expect(r.calls).toHaveLength(0);
  });
});

describe("a model the agent chose", () => {
  const chose = (model: string): PluginStepResult => {
    const done = reply("ok");
    return { ...done, data: { ...(done.data as Record<string, unknown>), chosenModel: model } };
  };
  const modelOf = async (r: Rig, chat: string) => chatData((await r.store.get(CHAT_TYPE, chat))?.data ?? {}).model;
  const changes = (r: Rig, chat: string) =>
    r.store
      .facts({ type: CHAT_TYPE, id: chat })
      .facts.filter((fact) => fact.type === MODEL_FACT)
      .map((fact) => fact.data);

  test("is recorded as the chat's model, and the next reply names it", async () => {
    const r = await rig(() => chose("large"), MODELS);
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBe("large");
    expect(changes(r, chat)).toEqual([{ by: { via: "fake", id: "fake" }, from: null, to: "large" }]);

    await r.say(chat, "two");
    await r.round(chat);
    expect(r.calls[1]?.params.args).toEqual(["--model", "large"]);
    expect(changes(r, chat)).toHaveLength(1);
  });

  /** A done reply of session `session` that `model` answered. */
  const answered = (model: string, session = "s-1"): PluginStepResult => ({
    result: "done",
    data: { finalMessage: "ok", sessionId: session, usage: { model } },
  });
  /** An agent whose list lacks the chosen model until `offer` adds it. */
  const growing = async (script: () => PluginStepResult) => {
    let list: readonly string[] = ["small"];
    const r = await rig(script, MODELS_SMALL, undefined, "fake", [], undefined, async () => ({ list, default: "small" }));
    return {
      r,
      offer: () => {
        list = ["small", "large"];
      },
    };
  };
  const MODELS_SMALL = { list: ["small"], default: "small" } as const;

  test("that the list lacked is recorded by a later reply of the session it answers", async () => {
    let next: PluginStepResult = answered("large");
    next = { ...next, data: { ...(next.data as Record<string, unknown>), chosenModel: "large" } };
    const { r, offer } = await growing(() => next);
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBeUndefined();

    // The session is resumed, so the agent chooses nothing now.
    offer();
    next = answered("large");
    await r.say(chat, "two");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBe("large");
    expect(changes(r, chat)).toEqual([{ by: { via: "fake", id: "fake" }, from: null, to: "large" }]);
  });

  test.each([
    ["another model of the session", answered("small")],
    ["the model in another session", answered("large", "s-2")],
  ])("that the list lacked is not taken from %s", async (_what, later) => {
    let next: PluginStepResult = {
      result: "done",
      data: { finalMessage: "ok", sessionId: "s-1", usage: { model: "large" }, chosenModel: "large" },
    };
    const { r, offer } = await growing(() => next);
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    offer();
    next = later;
    await r.say(chat, "two");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBeUndefined();
  });

  test("the agent's record and a person's are each written under the chat's lock", async () => {
    const r = await rig(() => chose("large"), MODELS);
    const chat = await r.chat();
    const lock = queueLockPath(join(r.root, "home"), chat);
    const held: boolean[] = [];
    const stop = r.store.subscribe({ type: CHAT_TYPE, id: chat }, {}, (fact) => {
      if (fact.type === MODEL_FACT) held.push(existsSync(lock));
    });
    await r.say(chat, "one");
    await r.round(chat);
    await act(r, chat, { model: "small" });
    stop();
    expect(held).toEqual([true, true]);
    expect(changes(r, chat)).toEqual([
      { by: { via: "fake", id: "fake" }, from: null, to: "large" },
      { by: { via: "cli", id: "me" }, from: "large", to: "small" },
    ]);
  });

  test("does not replace the model a chat has", async () => {
    const r = await rig(() => chose("large"), MODELS);
    const chat = await r.chat({ model: "small" });
    await r.say(chat, "one");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBe("small");
    expect(changes(r, chat)).toEqual([]);
  });

  test("is not kept when the agent does not offer it", async () => {
    const r = await rig(() => chose("huge"), MODELS);
    const chat = await r.chat();
    await r.say(chat, "one");
    await r.round(chat);
    expect(await modelOf(r, chat)).toBeUndefined();
    expect(changes(r, chat)).toEqual([]);
  });
});

describe("startingModel", () => {
  test("asked, else preferred, else the default; an unlisted one is refused", () => {
    expect(startingModel("fake", MODELS, "large", "small")).toBe("large");
    expect(startingModel("fake", MODELS, undefined, "large")).toBe("large");
    expect(startingModel("fake", MODELS, undefined)).toBe("small");
    expect(startingModel("fake", undefined, undefined)).toBeUndefined();
    expect(() => startingModel("fake", MODELS, "huge")).toThrow(/huge/);
  });
});
