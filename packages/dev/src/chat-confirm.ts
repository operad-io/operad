/**
 * A plan or task a chat's agent made shows in that chat while it waits for a
 * person to confirm it (ADR 0030 D19, ADR 0026 D24). The chat holds a
 * reference; `dev`'s pending item stays the one that is answered.
 */

import { referInChat } from "@operad-io/chat";
import type { ActionContext, FactWriter, StoredObject } from "@operad-io/engine";
import { idOfKey, listAll, planData, taskData } from "./model.ts";

/** The actions a person answers a draft plan or a proposed task with where a chat shows it. */
export const ANSWERS: readonly string[] = ["dev:confirm", "dev:cancel"];

/** Refers a chat to a plan or a task; again when it is decided, so the chat is read again. */
export async function referToWaiting(facts: FactWriter, chat: string, object: StoredObject): Promise<void> {
  await referInChat({ facts }, chat, { object: `${object.type}:${object.id}`, actions: ANSWERS });
}

/** After a plan or a task was confirmed or cancelled: every chat that showed it is read again. */
export async function rereadChats(ctx: ActionContext, object: StoredObject): Promise<void> {
  const chats = new Set<string>();
  if (object.type === "plan") {
    const plan = planData(object.data);
    if (plan.originChat !== undefined) chats.add(plan.originChat);
    const tasks = await listAll(ctx.store, "task", {
      plan: idOfKey(object.id),
      repository: plan.repository,
    });
    for (const task of tasks) {
      const data = taskData(task.data);
      if (data.originChat !== undefined) chats.add(data.originChat);
    }
  } else {
    const chat = taskData(object.data).originChat;
    if (chat !== undefined) chats.add(chat);
  }
  for (const chat of chats) await referToWaiting(ctx.facts, chat, object);
}
