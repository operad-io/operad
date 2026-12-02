// A plan or task a chat's agent made shows in that chat while it waits for a
// confirm (ADR 0030 D19).

import { afterAll, describe, expect, test } from "bun:test";
import { createChat, createChatPlugin, waitingInChat } from "@operad-io/chat";
import { createViews, definePlugin, PluginRegistry } from "@operad-io/engine";
import poolPlugin from "@operad-io/pool";
import { createShellPlugin } from "@operad-io/shell";
import plugin from "../../src/index.ts";
import { storeKey } from "../../src/model.ts";
import { addRepository, getPlan, getTask } from "../../src/service.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

/** Another plugin's action on a task, which holds for every task. */
const annotate = definePlugin({
  name: "notes",
  kind: "domain",
  version: "0.0.0",
  actions: [{ name: "annotate", on: "task", when: () => true, run: async () => undefined }],
});

async function setup() {
  const root = await tempRoot();
  const path = await makeGitRepository(root);
  const store = storeAt(root);
  const registry = new PluginRegistry([createChatPlugin(), plugin, poolPlugin, createShellPlugin(), annotate], {
    home: root,
    cwd: path,
    store,
    storeRoot: store.root,
  });
  const repository = await addRepository(store, { path });
  const name = repository.name;
  const chat = (): Promise<string> => createChat(store, { harness: "pi", cwd: path, title: "Chat" }, "test");
  /** Runs `dev <verb> add` as a chat's agent does, or as a person when no chat is given. */
  const add = async (verb: "plan" | "task", slug: string, from?: string, plan?: string): Promise<string> => {
    const args = ["add", "--repo", name, "--slug", slug, "--title", `The ${slug}`];
    const run = await registry.runCommand(["dev", verb, ...args, ...(plan === undefined ? [] : ["--plan", plan])], {
      cwd: root,
      input: "Do it.\n",
      ...(from === undefined ? {} : { caller: `chat:${from}` }),
    });
    return String(run?.value);
  };
  const act = async (action: string, object: string): Promise<void> => {
    const views = createViews({ registry, store, onLog: () => undefined });
    try {
      await views.act(action, object, { actor: { via: "ios", id: "me" }, yes: true });
    } finally {
      views.close();
    }
  };
  const factsOf = (id: string) => store.facts({ type: "chat", id }, { limit: 500 }).facts;
  /** The objects the chat shows as waiting now. */
  const shown = async (id: string) => (await waitingInChat(store, factsOf(id))).map((item) => item.object);
  /** Each pending item of a plan or task: what it covers besides tasks, and whether it is announced. */
  const items = async () =>
    (await registry.standing())
      .filter((item) => item.object?.type === "plan" || item.object?.type === "task")
      .map((item) => ({
        object: `${item.object?.type}:${item.object?.id}`,
        chats: (item.covers ?? []).filter((ref) => ref.startsWith("chat:")),
        announced: item.announce !== false,
      }));
  /** The actions each pending item of a plan or task offers, which a channel makes its buttons. */
  const offered = async () =>
    (await registry.standing())
      .filter((item) => item.object?.type === "plan" || item.object?.type === "task")
      .map((item) => item.actions.map((action) => `${action.plugin}:${action.action}`));
  const key = (id: string): string => storeKey(name, id);
  return { store, chat, add, act, shown, items, offered, factsOf, key };
}

describe("what a chat's agent asks dev for", () => {
  test("a new draft plan waits in that chat only once it has a task, until it is confirmed", async () => {
    const s = await setup();
    const chat = await s.chat();
    const other = await s.chat();
    const plan = await s.add("plan", "greeting", chat);
    expect(await s.shown(chat)).toEqual([]);
    const task = await s.add("task", "greet", chat, plan);

    const object = `plan:${s.key(plan)}`;
    expect(await s.shown(chat)).toEqual([object]);
    expect(await s.shown(other)).toEqual([]);
    expect(await s.items()).toEqual([{ object, chats: [`chat:${chat}`], announced: true }]);

    const before = s.factsOf(chat).length;
    await s.act("dev:confirm", object);
    expect(await s.shown(chat)).toEqual([]);
    expect(await s.items()).toEqual([]);
    // The chat itself changed, so a client that follows it reads it again.
    expect(s.factsOf(chat).length).toBe(before + 1);
    expect((await getPlan(s.store, s.key(plan))).data).not.toHaveProperty("state");
    expect((await getTask(s.store, s.key(task))).data).not.toHaveProperty("state");
  });

  test("a plan a chat made shows there when a person adds its task", async () => {
    const s = await setup();
    const chat = await s.chat();
    const plan = await s.add("plan", "greeting", chat);
    await s.add("task", "greet", undefined, plan);
    const object = `plan:${s.key(plan)}`;
    expect(await s.shown(chat)).toEqual([object]);
    expect(await s.items()).toEqual([{ object, chats: [`chat:${chat}`], announced: true }]);
  });

  test("cancelling the draft takes it out of the chat", async () => {
    const s = await setup();
    const chat = await s.chat();
    const plan = await s.add("plan", "greeting", chat);
    await s.add("task", "greet", chat, plan);
    const before = s.factsOf(chat).length;
    await s.act("dev:cancel", `plan:${s.key(plan)}`);
    expect(await s.shown(chat)).toEqual([]);
    expect(s.factsOf(chat).length).toBe(before + 1);
  });

  test("cancelling a task is read again in every chat that showed its plan", async () => {
    const s = await setup();
    const planChat = await s.chat();
    const taskChat = await s.chat();
    const plan = await s.add("plan", "greeting", planChat);
    const task = await s.add("task", "greet", taskChat, plan);
    const before = [s.factsOf(planChat).length, s.factsOf(taskChat).length];
    await s.act("dev:cancel", `task:${s.key(task)}`);
    expect(s.factsOf(planChat).length).toBe((before[0] ?? -1) + 1);
    expect(s.factsOf(taskChat).length).toBe((before[1] ?? -1) + 1);
  });

  test("a task in a confirmed plan waits on its own, until it is confirmed or cancelled", async () => {
    const s = await setup();
    const chat = await s.chat();
    const plan = await s.add("plan", "greeting");
    await s.add("task", "first", undefined, plan);
    await s.act("dev:confirm", `plan:${s.key(plan)}`);
    const kept = await s.add("task", "second", chat, plan);
    const dropped = await s.add("task", "third", chat, plan);

    const objects = [kept, dropped].map((id) => `task:${s.key(id)}`);
    expect(await s.shown(chat)).toEqual(objects);
    expect(await s.items()).toEqual(objects.map((object) => ({ object, chats: [`chat:${chat}`], announced: true })));

    const before = s.factsOf(chat).length;
    await s.act("dev:confirm", objects[0] ?? "");
    expect(await s.shown(chat)).toEqual(objects.slice(1));
    await s.act("dev:cancel", objects[1] ?? "");
    expect(await s.shown(chat)).toEqual([]);
    expect(s.factsOf(chat).length).toBe(before + 2);
  });

  test("a person's draft that a chat adds a task to shows there, and in each chat that added one", async () => {
    const s = await setup();
    const first = await s.chat();
    const second = await s.chat();
    const plan = await s.add("plan", "greeting");
    await s.add("task", "one", first, plan);
    await s.add("task", "two", second, plan);

    const object = `plan:${s.key(plan)}`;
    expect([await s.shown(first), await s.shown(second)]).toEqual([[object], [object]]);
    expect(await s.items()).toEqual([{ object, chats: [`chat:${first}`, `chat:${second}`], announced: true }]);

    const counts = [s.factsOf(first).length, s.factsOf(second).length];
    await s.act("dev:confirm", object);
    expect([s.factsOf(first).length, s.factsOf(second).length]).toEqual(counts.map((count) => count + 1));
  });

  test("a draft and a task a chat caused offer confirm and cancel only", async () => {
    const s = await setup();
    const chat = await s.chat();
    const plan = await s.add("plan", "greeting", chat);
    await s.add("task", "greet", chat, plan);
    expect(await s.offered()).toEqual([["dev:confirm", "dev:cancel"]]);

    await s.act("dev:confirm", `plan:${s.key(plan)}`);
    await s.add("task", "more", chat, plan);
    expect(await s.offered()).toEqual([["dev:confirm", "dev:cancel"]]);
  });

  test("a draft no chat caused still offers the plan's other actions", async () => {
    const s = await setup();
    const plan = await s.add("plan", "typed");
    await s.add("task", "typed", undefined, plan);
    const [actions] = await s.offered();
    expect(actions).toContain("dev:priority");
  });

  test("what a person or a run of a routine adds shows in no chat and is not announced", async () => {
    const s = await setup();
    const run = await s.chat();
    const stored = await s.store.get("chat", run);
    await s.store.put("chat", run, { ...stored?.data, run: true }, "test");
    for (const [slug, from] of [["typed", undefined], ["routine", run]] as const) {
      const plan = await s.add("plan", slug, from);
      await s.add("task", slug, from, plan);
    }
    expect((await s.items()).map(({ chats, announced }) => ({ chats, announced }))).toEqual([
      { chats: [], announced: false },
      { chats: [], announced: false },
    ]);
    expect(await s.shown(run)).toEqual([]);
  });
});
