/**
 * The `chat attach` command: the agent's own way to hand a file to the person
 * (ADR 0027 D10). The file is copied at once into the chat's attachment
 * directory and the reply being written lists it; a routine's run attaches the
 * same way and the files ride on its delivery message (ADR 0026 D19).
 */

import { randomUUID } from "node:crypto";
import { copyFile, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  attachmentDir,
  MAX_UPLOAD_BYTES,
  messageOf,
  safeFileName,
  storedType,
  type CommandContext,
} from "@operad-io/engine";
import { match, readLiveAccess, withAccessLevel, type AccessProfile } from "@operad-io/access-match";
import {
  accessLevelPath,
  ATTACH_FACT,
  attachedToReply,
  CHAT_TYPE,
  chatData,
  chatRef,
  mediaTypeOf,
  readChat,
  REPLY_ATTACHMENTS_MAX,
  writingReplyNow,
} from "./model.ts";
import { withQueueLock } from "./queue.ts";

/** The command's own line when its arguments do not fit. */
export const ATTACH_USAGE =
  "usage: operad chat attach <chat> --file <path> [--caption <text>]";

/** The fact type the `.meta.json` beside a stored file uses; a dot name is never the file's own. */
const STORED_META = ".meta.json";

/**
 * The line a chat's first session carries, so the agent knows how to hand a
 * file to the person without guessing (ADR 0027 D10).
 */
export function attachInstruction(chat: string): string {
  return `To send a file with the reply you are writing in this chat (chat ${chat}), attach it: call the operad \`command\` tool with plugin \`chat\`, verb \`attach\`, args [\`${chat}\`, \`--file\`, <the file's path>, \`--caption\`, <a few words, optional>]. The file is copied into this chat's attachments and the reply carries it; one reply carries at most ${REPLY_ATTACHMENTS_MAX} files of at most ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB each.`;
}

/** The file's path, as the person or agent named it, and the caption when one was given. */
interface AttachArgs {
  readonly file: string;
  readonly caption?: string | undefined;
}

function options(argv: readonly string[]): { readonly chat: string; readonly args: AttachArgs } {
  const positional: string[] = [];
  const given: Record<string, string> = {};
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (word === undefined) continue;
    if (word.startsWith("--")) {
      const name = word.slice(2);
      if (name !== "file" && name !== "caption") {
        throw new Error(`there is no option ${word}; ${ATTACH_USAGE}`);
      }
      const value = argv[at + 1];
      if (value === undefined) throw new Error(`${word} needs a value; ${ATTACH_USAGE}`);
      given[name] = value;
      at += 1;
      continue;
    }
    positional.push(word);
  }
  const chat = positional[0];
  const file = given.file;
  if (chat === undefined || positional.length > 1 || file === undefined || file.length === 0) {
    throw new Error(ATTACH_USAGE);
  }
  const caption = given.caption?.trim();
  return { chat, args: { file, ...(caption === undefined || caption.length === 0 ? {} : { caption }) } };
}

/** The profile the reply of this chat runs with now, from its live level file, else the chat's own fields. */
function profileOf(ctx: CommandContext, chat: string, data: Readonly<Record<string, unknown>>): AccessProfile {
  const live = readLiveAccess(accessLevelPath(ctx.home, chat));
  if (live !== undefined) return withAccessLevel(live.access, live.level);
  const stored = chatData(data);
  return withAccessLevel(stored.access, stored.accessLevel ?? "ask");
}

/** The file's type: what an upload said it was, else its name's extension. */
function typeOf(path: string, name: string): string {
  return storedType(path) ?? mediaTypeOf(name);
}

/**
 * Copies the file into the chat's attachment directory under a directory of its
 * own, so two files with one name stay apart, and records the type beside it for
 * the route that serves it.
 */
async function store(ctx: CommandContext, chat: string, path: string, caption: string | undefined) {
  const directory = join(attachmentDir(ctx.home, CHAT_TYPE, chat), `att-${randomUUID()}`);
  const name = safeFileName(basename(path));
  const type = typeOf(path, name);
  await mkdir(directory, { recursive: true });
  const target = join(directory, name);
  await copyFile(path, target);
  const size = (await stat(target)).size;
  await writeFile(join(directory, STORED_META), JSON.stringify({ name, type, size }));
  return { path: target, name, type, size, ...(caption === undefined ? {} : { caption }) };
}

/** The file a path names once its links are resolved, or the plain reason it cannot be attached. */
async function resolvedFile(cwd: string, asked: string): Promise<string> {
  const path = resolve(cwd, asked);
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    throw new Error(`the file ${path} is not there`);
  }
  let info;
  try {
    info = await stat(real);
  } catch {
    throw new Error(`the file ${path} is not there`);
  }
  if (!info.isFile()) throw new Error(`${path} is not a regular file`);
  if (info.size === 0) throw new Error(`the file ${path} is empty`);
  if (info.size > MAX_UPLOAD_BYTES) {
    throw new Error(`the file ${path} is larger than the ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`);
  }
  return real;
}

/** `chat attach`: what the chat's agent calls to hand a file to the person. */
export async function runAttachCommand(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  const { chat, args } = options(argv);
  // An agent attaches only to its own chat's reply; a person's command has no caller.
  if (ctx.caller !== undefined && ctx.caller !== `${CHAT_TYPE}:${chat}`) {
    throw new Error(`an agent attaches files to its own chat's reply only, not to chat ${chat}`);
  }
  const stored = await ctx.store.get(CHAT_TYPE, chat);
  if (stored === undefined) throw new Error(`there is no chat ${chat}`);
  const data = stored.data;
  const cwd = chatData(data).contextCwd ?? chatData(data).cwd;
  const real = await resolvedFile(cwd, args.file);

  const profile = profileOf(ctx, chat, data);
  const verdict = match(profile, { tool: "read", input: { path: real }, cwd }, { home: ctx.home });
  if (!verdict.allow) {
    throw new Error(`the access profile of this reply may not read ${real}`);
  }
  return withQueueLock(ctx.home, chat, async () => {
    const read = readChat(ctx.store, chat);
    const writing = await writingReplyNow(read.facts, read.messages, read.entries, ctx.runs);
    if (writing === undefined) {
      throw new Error(`chat ${chat} is not writing a reply; a file is attached only to the reply being written`);
    }
    const carried = attachedToReply(read.facts, read.messages, writing.runId);
    if (carried.length >= REPLY_ATTACHMENTS_MAX) {
      throw new Error(
        `the reply being written already carries ${REPLY_ATTACHMENTS_MAX} files; a reply carries at most ${REPLY_ATTACHMENTS_MAX}`,
      );
    }
    const attachment = await store(ctx, chat, real, args.caption).catch((error: unknown) => {
      throw new Error(`the file ${real} could not be copied: ${messageOf(error)}`);
    });
    await ctx.facts.append({ type: ATTACH_FACT, object: chatRef(chat), data: { runId: writing.runId, attachment } });
    return `attached ${attachment.name} to the reply being written`;
  });
}
