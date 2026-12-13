/**
 * The chat plugin owns a chat's channels. A channel plugin that learns one of
 * its conversations is gone drops it through here, so the change is made where
 * the field lives and under the chat's own lock.
 */

import type { ObjectStore } from "@operad-io/engine";
import { CHAT_TYPE, chatData, isTopicChannel } from "./model.ts";
import { withQueueLock } from "./queue.ts";

/**
 * Removes `channel` from every chat bound to it; returns how many chats changed.
 * A topic channel leaves its chat marked as a topic whose binding is gone, so
 * the chat stays open in the apps and never becomes the main chat.
 */
export async function dropChannel(
  home: string,
  store: ObjectStore,
  channel: string,
  cause: string,
): Promise<number> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      if (chatData(object.data).channels.includes(channel)) ids.push(object.id);
    }
    cursor = page.next;
  } while (cursor !== undefined);

  let dropped = 0;
  for (const id of ids) {
    await withQueueLock(home, id, async () => {
      const fresh = await store.get(CHAT_TYPE, id);
      if (fresh === undefined) return;
      const channels = chatData(fresh.data).channels;
      if (!channels.includes(channel)) return;
      await store.put(
        CHAT_TYPE,
        id,
        {
          ...fresh.data,
          channels: channels.filter((value) => value !== channel),
          ...(isTopicChannel(channel) ? { topicLost: true } : {}),
        },
        cause,
      );
      dropped += 1;
    });
  }
  return dropped;
}
