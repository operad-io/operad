/**
 * What waits for a person because of a chat (ADR 0026 D24): another plugin's
 * object that its agent caused, such as a bot's proposal. The chat records a
 * reference, never a copy: whether it still waits and what it is called are
 * read from the object at every read, so it cannot drift from the pending item
 * the object's plugin shows.
 */

import { isRecord, parseObjectId, type CommandContext, type FactWriter, type JsonValue, type ObjectStore, type PluginFact } from "@operad-io/engine";
import { CHAT_TYPE, chatData, chatRef } from "./model.ts";

/** The fact that refers a chat to an object; written again when the object is decided, so the chat is read again. */
export const PENDING_FACT = "chat.pending";

/** A reference a chat records. */
export interface ChatReference {
  /** The object that waits, as `<type>:<id>`. It waits while its `state` is `pending`, under its `title`. */
  readonly object: string;
  /** The actions a person answers it with, as `<plugin>:<action>`. */
  readonly actions: readonly string[];
}

/** One thing the chat shows as waiting now, as the transcript's `data.pending` names it. */
export interface ChatPending extends ChatReference {
  readonly [key: string]: JsonValue;
  readonly object: string;
  readonly title: string;
  readonly actions: string[];
}

/**
 * The chat whose agent runs this command (ADR 0013 D4). Undefined when a person
 * or another client runs it, and for a run of a routine, which is not a chat.
 */
export async function callingChat(ctx: Pick<CommandContext, "caller" | "store">): Promise<string | undefined> {
  const prefix = `${CHAT_TYPE}:`;
  if (ctx.caller === undefined || !ctx.caller.startsWith(prefix)) return undefined;
  const chat = ctx.caller.slice(prefix.length);
  const stored = await ctx.store.get(CHAT_TYPE, chat);
  return stored === undefined || chatData(stored.data).run === true ? undefined : chat;
}

/** Records that `reference` was caused by chat `chatId`, or that it changed. */
export async function referInChat(
  ctx: { readonly facts: FactWriter },
  chatId: string,
  reference: ChatReference,
): Promise<void> {
  await ctx.facts.append({
    type: PENDING_FACT,
    object: chatRef(chatId),
    data: { object: reference.object, actions: [...reference.actions] },
  });
}

function referenceOf(data: unknown): ChatReference | undefined {
  if (!isRecord(data) || typeof data.object !== "string" || !Array.isArray(data.actions)) return undefined;
  return {
    object: data.object,
    actions: data.actions.filter((name): name is string => typeof name === "string"),
  };
}

/** The referred objects that wait now, in the order the chat first referred to them. */
export async function waitingInChat(store: ObjectStore, facts: readonly PluginFact[]): Promise<readonly ChatPending[]> {
  const references = new Map<string, ChatReference>();
  for (const fact of facts) {
    const reference = fact.type === PENDING_FACT ? referenceOf(fact.data) : undefined;
    if (reference !== undefined) references.set(reference.object, reference);
  }
  const waiting: ChatPending[] = [];
  for (const reference of references.values()) {
    const ref = parseObjectId(reference.object);
    const object = ref === undefined ? undefined : await store.get(ref.type, ref.id);
    if (object === undefined || object.data.state !== "pending") continue;
    waiting.push({
      object: reference.object,
      title: typeof object.data.title === "string" ? object.data.title : object.id,
      actions: [...reference.actions],
    });
  }
  return waiting;
}

/** One waiting thing as text: its title, and the commands that answer it. */
function itemMarkdown(item: ChatPending): string {
  const id = parseObjectId(item.object)?.id ?? item.object;
  const commands = item.actions.map((action) => `\`operad ${action} ${id}\``).join(" · ");
  const title = item.title.replace(/\s+/g, " ").replace(/[\\`*_[\]<>]/g, "\\$&");
  return `**Pending:** ${title}${commands.length === 0 ? "" : `\n\n${commands}`}`;
}

/** The text a client that reads no `data.pending` shows at the end of the transcript's tail. */
export function pendingMarkdown(items: readonly ChatPending[]): string {
  return items.map(itemMarkdown).join("\n\n");
}

/** A tail with {@link pendingMarkdown} appended. */
export function withPending(tail: string | undefined, items: readonly ChatPending[]): string | undefined {
  if (items.length === 0) return tail;
  return [...(tail === undefined || tail.length === 0 ? [] : [tail]), pendingMarkdown(items)].join("\n\n");
}

/**
 * A tail without what {@link withPending} appended, for a client that shows the
 * waiting items another way (Telegram sends each with its buttons).
 */
export function withoutPending(tail: string, data: Readonly<Record<string, unknown>> | undefined): string {
  const listed = data?.pending;
  if (!Array.isArray(listed)) return tail;
  const items = listed.flatMap((item): ChatPending[] => {
    const reference = referenceOf(item);
    if (reference === undefined || !isRecord(item) || typeof item.title !== "string") return [];
    return [{ object: reference.object, title: item.title, actions: [...reference.actions] }];
  });
  const added = pendingMarkdown(items);
  if (added.length === 0 || !tail.endsWith(added)) return tail;
  return tail.slice(0, tail.length - added.length).trimEnd();
}
