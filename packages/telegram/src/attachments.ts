/**
 * The files a reply or a delivery carries, and how each one goes to Telegram: a
 * PNG, JPEG or WebP of at most 10 MB as a photo, everything else as a document,
 * with the caption its record has cut to the 1024 characters a file takes. A
 * name that reaches a message is a base name only; no host path does.
 */

import { basename } from "node:path";
import type { Attachment } from "@operad-io/chat";
import { safeFileName } from "@operad-io/engine";

/** The largest image Telegram takes as a photo, in bytes. */
export const PHOTO_LIMIT_BYTES = 10 * 1024 * 1024;

/** The most caption characters one file takes. */
export const CAPTION_MAX_CHARS = 1024;

/** The image types Telegram shows as a photo. */
const PHOTO_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

/** Whether a file goes as a photo: one of Telegram's image types within its photo limit. */
export function isPhoto(type: string, size: number): boolean {
  return PHOTO_TYPES.includes(type) && size <= PHOTO_LIMIT_BYTES;
}

/** The caption one file carries: plain text, cut to Telegram's limit, absent when empty. */
export function telegramCaption(caption: string | undefined): string | undefined {
  if (caption === undefined) return undefined;
  const text = caption.trim();
  if (text.length === 0) return undefined;
  if (text.length <= CAPTION_MAX_CHARS) return text;
  const cut = text.slice(0, CAPTION_MAX_CHARS);
  // Never cut the two halves of a surrogate pair in two.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** The base name a file is named by in a message: never a host path. */
export function fileBaseName(name: string): string {
  return safeFileName(basename(name));
}

/** The one line a person reads when a file is no longer on disk. */
export function goneLine(name: string): string {
  return `${fileBaseName(name)} is no longer there; it was not sent.`;
}

/** The one line a person reads when Telegram refuses a file. */
export function refusedLine(name: string): string {
  return `${fileBaseName(name)} could not be sent.`;
}
