/**
 * A plan or task a chat's agent made shows in that chat while it waits for a
 * person to confirm it (ADR 0030 D19, ADR 0026 D24). The chat holds a
 * reference; `dev`'s pending item stays the one that is answered.
 */

import { referInChat } from "@operad-io/chat";
import type { ActionContext, FactWriter, StoredObject } from "@operad-io/engine";
import { idOfKey, listAll, planData, storeKey, taskData } from "./model.ts";

/** The actions a person answers a draft plan or a proposed task with where a chat shows it. */
export const ANSWERS: readonly string[] = ["dev:confirm", "dev:cancel"];

/** Refers a chat to a plan or a task; again when it is decided, so the chat is read again. */
export async function referToWaiting(facts: FactWriter, chat: string, object: StoredObject): Promise<void> {
  await referInChat({ facts }, chat, { object: `${object.type}:${object.id}`, actions: ANSWERS });
}

/** The chats a plan was shown in: its own, and those of every task in it. */
async function chatsOfPlan(ctx: ActionContext, plan: StoredObject): Promise<string[]> {
  const data = planData(plan.data);
  const chats: string[] = data.originChat === undefined ? [] : [data.originChat];
  const tasks = await listAll(ctx.store, "task", {
    plan: idOfKey(plan.id),
    repository: data.repository,
  });
  for (const task of tasks) {
    const chat = taskData(task.data).originChat;
    if (chat !== undefined) chats.push(chat);
  }
  return chats;
}

/** After a plan or a task was confirmed or cancelled: every chat that showed it is read again. */
export async function rereadChats(ctx: ActionContext, object: StoredObject): Promise<void> {
  const chats = new Set<string>();
  if (object.type === "plan") {
    for (const chat of await chatsOfPlan(ctx, object)) chats.add(chat);
  } else {
    const task = taskData(object.data);
    if (task.originChat !== undefined) chats.add(task.originChat);
    // The plan the task is in may stop waiting too, so every chat that showed it is read again.
    const plan = await ctx.store.get("plan", storeKey(task.repository, task.plan));
    if (plan !== undefined) {
      for (const chat of await chatsOfPlan(ctx, plan)) chats.add(chat);
    }
  }
  for (const chat of chats) await referToWaiting(ctx.facts, chat, object);
}
