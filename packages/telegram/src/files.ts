/**
 * Files a person sends in Telegram: which media a message carries, and how each
 * one is fetched into the bound chat's own attachment directory. The file URL
 * holds the bot token, so this module never puts a URL into a name, a fact or a
 * line; the Bot API redacts anything it reports about a failed fetch.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { MAX_UPLOAD_BYTES, isRecord, safeFileName } from "@operad-io/engine";
import type { BotApi, TelegramDocument, TelegramMessage, TelegramPhotoSize } from "./api.ts";

/** The largest file a message may carry, as ADR 0027 D1 says. */
export const FILE_LIMIT_BYTES = MAX_UPLOAD_BYTES;

/** The limit as the line to the person writes it. */
export const FILE_LIMIT_LABEL = `${Math.floor(FILE_LIMIT_BYTES / (1024 * 1024))} MB`;

/** One file a message carries, before Telegram names its path. */
export interface TelegramMedia {
  readonly fileId: string;
  /** The name Telegram gives, when it gives one; a document does. */
  readonly name?: string | undefined;
  /** The size Telegram reports, when it does. */
  readonly size?: number | undefined;
  /** What it is, used when Telegram gives no name yet. */
  readonly kind: "photo" | "document" | "video" | "audio" | "voice";
}

/** The largest photo size: the one Telegram itself marks as the biggest. */
function largestPhoto(photo: readonly TelegramPhotoSize[]): TelegramPhotoSize | undefined {
  let largest: TelegramPhotoSize | undefined;
  for (const size of photo) {
    if (largest === undefined) {
      largest = size;
      continue;
    }
    const bySize = (size.file_size ?? 0) - (largest.file_size ?? 0);
    const byArea = size.width * size.height - largest.width * largest.height;
    if (bySize > 0 || (bySize === 0 && byArea > 0)) largest = size;
  }
  return largest;
}

function mediaOfFile(
  kind: TelegramMedia["kind"],
  file: TelegramDocument | undefined,
): TelegramMedia[] {
  if (file === undefined) return [];
  return [
    {
      fileId: file.file_id,
      ...(file.file_name === undefined ? {} : { name: file.file_name }),
      ...(file.file_size === undefined ? {} : { size: file.file_size }),
      kind,
    },
  ];
}

/** Every file a message carries, in the order the message gives them. */
export function mediaOf(message: TelegramMessage): readonly TelegramMedia[] {
  const found: TelegramMedia[] = [];
  const photo = message.photo === undefined ? undefined : largestPhoto(message.photo);
  if (photo !== undefined) {
    found.push({
      fileId: photo.file_id,
      ...(photo.file_size === undefined ? {} : { size: photo.file_size }),
      kind: "photo",
    });
  }
  found.push(...mediaOfFile("document", message.document));
  found.push(...mediaOfFile("video", message.video));
  found.push(...mediaOfFile("audio", message.audio));
  found.push(...mediaOfFile("voice", message.voice));
  return found;
}

/** The one line a person reads when a file is too large for an attachment. */
export function tooLargeLine(name: string): string {
  return `${safeFileName(name)} is larger than the ${FILE_LIMIT_LABEL} limit; it was not downloaded.`;
}

/** The one line a person reads when a file could not be fetched. */
export function failedLine(name: string): string {
  return `${safeFileName(name)} could not be downloaded.`;
}

/** What fetching one file came to. */
export type MediaOutcome =
  | { readonly ok: true; readonly path: string; readonly name: string }
  | { readonly ok: false; readonly reason: "too-large" | "failed"; readonly name: string };

/** A name that is free in `dir`, writing the file under it without replacing another. */
async function writeNew(dir: string, name: string, bytes: Uint8Array): Promise<string> {
  const clean = safeFileName(name);
  const extension = extname(clean);
  const stem = clean.slice(0, clean.length - extension.length);
  for (let number = 0; number < 1_000; number += 1) {
    const candidate = number === 0 ? clean : `${stem}-${number}${extension}`;
    const path = join(dir, candidate);
    try {
      await writeFile(path, bytes, { flag: "wx" });
      return path;
    } catch (error) {
      if (isRecord(error) && error.code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error(`no free name for ${clean}`);
}

/** A name Telegram gave, made safe and with a plain fallback. */
function nameOf(media: TelegramMedia, path: string | undefined, messageId: number): string {
  const given = media.name ?? (path === undefined ? undefined : basename(path));
  return safeFileName(given === undefined || given.length === 0 ? `${media.kind}-${messageId}` : given);
}

/** Fetches one file into `dir`; a failure keeps the rest of the message. */
export async function downloadMedia(options: {
  readonly api: BotApi;
  readonly dir: string;
  readonly media: TelegramMedia;
  readonly messageId: number;
  readonly signal: AbortSignal;
}): Promise<MediaOutcome> {
  const { api, dir, media, messageId, signal } = options;
  const before = nameOf(media, undefined, messageId);
  if (media.size !== undefined && media.size > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name: before };
  }
  let file: { readonly filePath: string; readonly fileSize?: number | undefined };
  try {
    file = await api.getFile({ fileId: media.fileId, signal });
  } catch {
    return { ok: false, reason: "failed", name: before };
  }
  const name = nameOf(media, file.filePath, messageId);
  const known = file.fileSize ?? media.size;
  if (known !== undefined && known > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name };
  }
  let bytes: Uint8Array;
  try {
    bytes = await api.downloadFile({ filePath: file.filePath, signal });
  } catch {
    return { ok: false, reason: "failed", name };
  }
  if (bytes.byteLength > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name };
  }
  try {
    await mkdir(dir, { recursive: true });
    return { ok: true, path: await writeNew(dir, name, bytes), name };
  } catch {
    return { ok: false, reason: "failed", name };
  }
}
