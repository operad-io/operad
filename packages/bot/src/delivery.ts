/**
 * How a routine's result reaches the bot's main chat (ADR 0030 D10, ADR 0026
 * D19). A result with content is one message in the main chat, headed with the
 * routine's name; a bound Telegram chat is sent it like any message of the
 * chat. It starts no reply: its summary, not its whole text, rides on the
 * chat's next message, and the whole run stays readable on demand.
 */

import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHAT_TYPE, deliverResult, mainChatOf, type Attachment } from "@operad-io/chat";
import { attachmentDir, safeFileName, type FactWriter, type ObjectStore } from "@operad-io/engine";
import { BOT_TYPE } from "./bot.ts";
import { ROUTINE_TYPE } from "./schedule.ts";

/** What a file's upload said it was; a dot name is never the file's own. */
const STORED_META = ".meta.json";

/** What a routine run hands over. */
export interface RoutineResult {
  readonly bot: string;
  /** The routine's bare object id, when it has one. */
  readonly routineId?: string | undefined;
  readonly title: string;
  readonly runId: string;
  readonly summary: string;
  readonly text: string;
  readonly failed: boolean;
  /** Files the run attached, which the delivery message carries (ADR 0027 D10). */
  readonly attachments?: readonly Attachment[] | undefined;
}

/**
 * The files of a run copied into the main chat's own attachment directory. A
 * run's record leaves the routine's history after 30 days and its files with
 * it; a delivery stays in the chat, so its links must outlive the run.
 */
async function copied(
  home: string,
  chat: string,
  files: readonly Attachment[],
  runId: string,
): Promise<readonly Attachment[]> {
  const kept: Attachment[] = [];
  for (const [index, file] of files.entries()) {
    const directory = join(attachmentDir(home, CHAT_TYPE, chat), `delivery-${safeFileName(runId)}`, String(index + 1));
    const name = safeFileName(file.name);
    const target = join(directory, name);
    try {
      await mkdir(directory, { recursive: true });
      await copyFile(file.path, target);
    } catch {
      // A file that is already gone cannot be handed over again.
      continue;
    }
    const size = (await stat(target)).size;
    await writeFile(join(directory, STORED_META), JSON.stringify({ name, type: file.type, size }));
    kept.push({
      path: target,
      name: file.name,
      type: file.type,
      size,
      ...(file.caption === undefined ? {} : { caption: file.caption }),
    });
  }
  return kept;
}

/**
 * Delivers one result to the bot's main chat. False when the bot has no open
 * chat, so there is nowhere to put it; true when the message is there, also
 * when an earlier call already put it.
 */
export async function deliverToMainChat(
  ctx: { readonly store: ObjectStore; readonly facts: FactWriter; readonly home?: string | undefined },
  bot: string,
  result: Omit<RoutineResult, "bot">,
): Promise<boolean> {
  const chat = await mainChatOf(ctx.store, `${BOT_TYPE}:${bot}`);
  if (chat === undefined) return false;
  const attached = result.attachments ?? [];
  const attachments =
    attached.length === 0
      ? attached
      : ctx.home === undefined
        ? attached
        : await copied(ctx.home, chat, attached, result.runId);
  await deliverResult(ctx, chat, {
    routine: result.title,
    ...(result.routineId === undefined || result.routineId.length === 0 ? {} : { routineId: `${ROUTINE_TYPE}:${result.routineId}` }),
    runId: result.runId,
    summary: result.summary,
    text: result.text,
    ...(result.failed ? { failed: true } : {}),
    ...(attachments.length === 0 ? {} : { attachments }),
    from: { via: "bot", id: result.title },
  });
  return true;
}
