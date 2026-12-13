/**
 * The Bot API calls the source makes, behind a small interface so a test gives
 * it a fake. Only `getUpdates` is needed here; the token reaches no log, fact
 * or error.
 */

import { isRecord, messageOf, type Secret } from "@operad-io/engine";

/** Who sent a Telegram message. */
export interface TelegramUser {
  readonly id: number;
  /** The names the account shows, as its owner wrote them. */
  readonly first_name?: string | undefined;
  readonly last_name?: string | undefined;
  readonly username?: string | undefined;
}

/** The chat a Telegram message is in. */
export interface TelegramChat {
  readonly id: number;
  /** `private`, `group`, `supergroup` or `channel`. */
  readonly type: string;
}

/** One file Telegram names, while the message still points at it. */
export interface TelegramDocument {
  readonly file_id: string;
  readonly file_size?: number | undefined;
  readonly file_name?: string | undefined;
  readonly mime_type?: string | undefined;
}

/** One size of a photo; a message carries several, largest last. */
export interface TelegramPhotoSize {
  readonly file_id: string;
  readonly file_size?: number | undefined;
  readonly width: number;
  readonly height: number;
}

/** One Telegram message, as far as the source reads it. */
export interface TelegramMessage {
  readonly message_id: number;
  readonly date: number;
  readonly chat: TelegramChat;
  readonly from?: TelegramUser | undefined;
  readonly text?: string | undefined;
  readonly caption?: string | undefined;
  /** Updates of one album share it; one chat message takes all of them. */
  readonly media_group_id?: string | undefined;
  readonly photo?: readonly TelegramPhotoSize[] | undefined;
  readonly document?: TelegramDocument | undefined;
  readonly video?: TelegramDocument | undefined;
  readonly audio?: TelegramDocument | undefined;
  readonly voice?: TelegramDocument | undefined;
  // The topic thread this message belongs to; absent in the user's own chat.
  readonly message_thread_id?: number | undefined;
  // True when the message is in a topic (ADR 0033 D5).
  readonly is_topic_message?: true | undefined;
  // The service message that says a topic was made and what it is called.
  readonly forum_topic_created?: { readonly name: string } | undefined;
  // The service message that says a topic's name or icon changed.
  readonly forum_topic_edited?: { readonly name?: string | undefined } | undefined;
  // The service message that says a topic was closed.
  readonly forum_topic_closed?: Record<string, never> | undefined;
  // The service message that says a topic was reopened.
  readonly forum_topic_reopened?: Record<string, never> | undefined;
  /** The message this one replies to, when it is a reply. */
  readonly reply_to_message?: { readonly message_id: number } | undefined;
}

/** Where Telegram keeps a file, and how large it says that file is. */
export interface GetFileRequest {
  readonly fileId: string;
  readonly signal?: AbortSignal | undefined;
}

/** What `getFile` answers: the path the file URL needs and its size when known. */
export interface TelegramFile {
  readonly filePath: string;
  readonly fileSize?: number | undefined;
}

/** One file's bytes, fetched from the file URL. */
export interface DownloadFileRequest {
  readonly filePath: string;
  readonly signal?: AbortSignal | undefined;
}

/** A tap on an inline-keyboard button. */
export interface TelegramCallback {
  readonly id: string;
  readonly from: TelegramUser;
  /** The message the button was on; absent for a message too old to carry it. */
  readonly message?: { readonly message_id: number; readonly chat: TelegramChat; readonly message_thread_id?: number | undefined } | undefined;
  readonly data?: string | undefined;
}

/** One update from `getUpdates`. */
export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: TelegramMessage | undefined;
  readonly callback_query?: TelegramCallback | undefined;
}

/** One long-poll request. */
export interface GetUpdatesRequest {
  /** The first update id to ask for. */
  readonly offset: number;
  /** How long Telegram may hold the request open. */
  readonly timeoutSecs: number;
  readonly signal?: AbortSignal | undefined;
}

/** One message to send. */
export interface SendMessageRequest {
  readonly chatId: number;
  readonly text: string;
  /** `HTML` when the text is already Telegram HTML; absent for plain text. */
  readonly parseMode?: "HTML" | undefined;
  /** An inline keyboard: rows of buttons, each carrying the data a tap returns. */
  readonly keyboard?: readonly (readonly InlineButton[])[] | undefined;
  // The topic thread to send into; absent for the user's own chat.
  readonly messageThreadId?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** One file to send: its bytes, the name Telegram shows and the type it carries. */
export interface SendFileRequest {
  readonly chatId: number;
  /** The base name Telegram shows; never a host path. */
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly type: string;
  /** The plain text shown under the file; at most 1024 characters, untransformed. */
  readonly caption?: string | undefined;
  // The topic thread to send into; absent for the user's own chat.
  readonly messageThreadId?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** One message to react to. */
export interface SetMessageReactionRequest {
  readonly chatId: number;
  readonly messageId: number;
  /** The emoji to set; `👀` is the only reaction this plugin sets. */
  readonly reaction: string;
  readonly signal?: AbortSignal | undefined;
}

/** One inline-keyboard button. */
export interface InlineButton {
  readonly text: string;
  /** What `callback_query.data` carries when the button is tapped; at most 64 bytes. */
  readonly data: string;
}

/** A message's new text and what it offers; a new keyboard replaces the old one. */
export interface EditMessageRequest {
  readonly chatId: number;
  readonly messageId: number;
  readonly text: string;
  /** `HTML` when the text is already Telegram HTML; absent for plain text. */
  readonly parseMode?: "HTML" | undefined;
  /** The new inline keyboard; absent removes the one the message has. */
  readonly keyboard?: readonly (readonly InlineButton[])[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** One message to remove. */
export interface DeleteMessageRequest {
  readonly chatId: number;
  readonly messageId: number;
  readonly signal?: AbortSignal | undefined;
}

/** The answer to a button tap, shown to the person who tapped. */
export interface AnswerCallbackRequest {
  readonly callbackId: string;
  readonly text?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** One command of a bot's menu. */
export interface BotCommand {
  /** The name typed after `/`: lowercase letters, digits and underscores, at most 32 characters. */
  readonly command: string;
  /** The one line shown beside the name. */
  readonly description: string;
}

/** The menu of a bot. */
export interface SetMyCommandsRequest {
  readonly commands: readonly BotCommand[];
  readonly signal?: AbortSignal | undefined;
}

/** What a chat shows of the bot while a reply is written. */
export interface SendChatActionRequest {
  readonly chatId: number;
  /** `typing` is the only action this plugin sends. */
  readonly action: "typing";
  // The topic thread to show the action in; absent for the user's own chat.
  readonly messageThreadId?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Why a Bot API call failed, and whether trying again can help. */
export class BotApiError extends Error {
  /** False for a refusal that will not change (a bad request, a blocked bot). */
  readonly retryable: boolean;
  /** How long Telegram asked to wait, in seconds, when it said. */
  readonly retryAfterSecs?: number | undefined;
  /** Telegram could not read the markup of the text. */
  readonly badMarkup: boolean;
  // Telegram refused because the topic thread the send named no longer exists.
  readonly threadGone: boolean;
  /** The HTTP status Telegram answered with, when a response came back. */
  readonly status?: number | undefined;

  constructor(
    message: string,
    options: { retryable: boolean; retryAfterSecs?: number | undefined; badMarkup?: boolean; threadGone?: boolean; status?: number | undefined },
  ) {
    super(message);
    this.name = "BotApiError";
    this.retryable = options.retryable;
    this.retryAfterSecs = options.retryAfterSecs;
    this.badMarkup = options.badMarkup === true;
    this.threadGone = options.threadGone === true || THREAD_GONE.test(message);
    this.status = options.status;
  }
}

// Telegram's words for a send whose topic thread is no longer there.
const THREAD_GONE = /(?:thread|topic).*(?:not found|invalid)|TOPIC_ID_INVALID/i;

// Whether a failed send says the topic thread is gone.
export function isThreadGone(error: unknown): boolean {
  if (error instanceof BotApiError) return error.threadGone;
  const message = error instanceof Error ? error.message : String(error);
  return THREAD_GONE.test(message);
}

/** What the plugin needs of Telegram. */
export interface BotApi {
  /** The bot the token belongs to; a refused token is a `BotApiError` that is not retryable. */
  getMe(request?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly username: string }>;
  getUpdates(request: GetUpdatesRequest): Promise<readonly TelegramUpdate[]>;
  /** Finds where Telegram keeps a file; the path goes to `downloadFile`, never to a fact or a line. */
  getFile(request: GetFileRequest): Promise<TelegramFile>;
  /** Fetches one file's bytes from the file URL, which holds the token. */
  downloadFile(request: DownloadFileRequest): Promise<Uint8Array>;
  /** Sends one text message; returns its Telegram `message_id`. */
  sendMessage(request: SendMessageRequest): Promise<number>;
  /** Sends one file as a photo; returns its Telegram `message_id`. */
  sendPhoto(request: SendFileRequest): Promise<number>;
  /** Sends one file as a document; returns its Telegram `message_id`. */
  sendDocument(request: SendFileRequest): Promise<number>;
  /** Sets one emoji reaction on a message. */
  setMessageReaction(request: SetMessageReactionRequest): Promise<void>;
  /** Replaces a message's text; its inline keyboard goes, or becomes the one given. */
  editMessage(request: EditMessageRequest): Promise<void>;
  /** Sets the bot's command menu. */
  setMyCommands(request: SetMyCommandsRequest): Promise<void>;
  /** Removes one message. */
  deleteMessage(request: DeleteMessageRequest): Promise<void>;
  /** Tells Telegram the tap was seen, with a short note for the person. */
  answerCallback(request: AnswerCallbackRequest): Promise<void>;
  /** Shows what the bot is doing in a chat, such as that it is typing. */
  sendChatAction(request: SendChatActionRequest): Promise<void>;
}

export interface BotApiOptions {
  readonly token: Secret<string>;
  /** The API origin; a test may point it at a local fake. */
  readonly baseUrl?: string | undefined;
  /** The request function; a test gives a fake that never reaches the network. */
  readonly fetch?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;
  /** How long a send, edit or answer may take before it counts as failed; 30 seconds by default. */
  readonly sendTimeoutMs?: number | undefined;
  /** How long a file transfer may take before it counts as failed; 5 minutes by default. */
  readonly fileTimeoutMs?: number | undefined;
  /** Makes the signal that ends a send after its time; a test gives one it aborts itself. */
  readonly timeoutSignal?: ((ms: number) => AbortSignal) | undefined;
}

/** Hides the token from anything a caller may log or throw. */
export function redactToken(text: string, token: string): string {
  return token.length === 0 ? text : text.split(token).join("[redacted]");
}

function failure(detail: string | undefined, token: string): Error {
  const suffix = detail === undefined || detail.length === 0 ? "" : `: ${redactToken(detail, token)}`;
  return new Error(`the Telegram Bot API did not answer the update request${suffix}`);
}

function sendFailure(
  detail: string,
  token: string,
  options: { retryable: boolean; retryAfterSecs?: number | undefined; badMarkup?: boolean; threadGone?: boolean; status?: number | undefined },
): BotApiError {
  return new BotApiError(
    `the Telegram Bot API did not send the message: ${redactToken(detail, token)}`,
    { ...options, threadGone: options.threadGone === true || THREAD_GONE.test(detail) },
  );
}

function callbackOf(value: unknown): TelegramCallback | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.from) || typeof value.from.id !== "number") {
    return undefined;
  }
  const message = value.message;
  const chat = isRecord(message) ? message.chat : undefined;
  return {
    id: value.id,
    from: { id: value.from.id },
    ...(isRecord(message) &&
    typeof message.message_id === "number" &&
    isRecord(chat) &&
    typeof chat.id === "number" &&
    typeof chat.type === "string"
      ? {
          message: {
            message_id: message.message_id,
            chat: { id: chat.id, type: chat.type },
            ...(typeof message.message_thread_id === "number" ? { message_thread_id: message.message_thread_id } : {}),
          },
        }
      : {}),
    ...(typeof value.data === "string" ? { data: value.data } : {}),
  };
}

function userOf(value: Record<string, unknown>, id: number): TelegramUser {
  return {
    id,
    ...(typeof value.first_name === "string" ? { first_name: value.first_name } : {}),
    ...(typeof value.last_name === "string" ? { last_name: value.last_name } : {}),
    ...(typeof value.username === "string" ? { username: value.username } : {}),
  };
}

function fileOf(value: unknown): TelegramDocument | undefined {
  if (!isRecord(value) || typeof value.file_id !== "string" || value.file_id.length === 0) return undefined;
  return {
    file_id: value.file_id,
    ...(typeof value.file_size === "number" ? { file_size: value.file_size } : {}),
    ...(typeof value.file_name === "string" ? { file_name: value.file_name } : {}),
    ...(typeof value.mime_type === "string" ? { mime_type: value.mime_type } : {}),
  };
}

function photoOf(value: unknown): readonly TelegramPhotoSize[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: TelegramPhotoSize[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.file_id !== "string" ||
      item.file_id.length === 0 ||
      typeof item.width !== "number" ||
      typeof item.height !== "number"
    ) {
      continue;
    }
    found.push({
      file_id: item.file_id,
      width: item.width,
      height: item.height,
      ...(typeof item.file_size === "number" ? { file_size: item.file_size } : {}),
    });
  }
  return found.length === 0 ? undefined : found;
}

function updateOf(value: unknown): TelegramUpdate | undefined {
  if (!isRecord(value) || typeof value.update_id !== "number" || !Number.isInteger(value.update_id)) {
    return undefined;
  }
  const callback = callbackOf(value.callback_query);
  if (callback !== undefined) return { update_id: value.update_id, callback_query: callback };
  const message = value.message;
  if (!isRecord(message)) return { update_id: value.update_id };
  const chat = message.chat;
  if (
    typeof message.message_id !== "number" ||
    typeof message.date !== "number" ||
    !isRecord(chat) ||
    typeof chat.id !== "number" ||
    typeof chat.type !== "string"
  ) {
    return { update_id: value.update_id };
  }
  const from = message.from;
  return {
    update_id: value.update_id,
    message: {
      message_id: message.message_id,
      date: message.date,
      chat: { id: chat.id, type: chat.type },
      ...(isRecord(from) && typeof from.id === "number" ? { from: userOf(from, from.id) } : {}),
      ...(typeof message.text === "string" ? { text: message.text } : {}),
      ...(typeof message.caption === "string" ? { caption: message.caption } : {}),
      ...(typeof message.media_group_id === "string" ? { media_group_id: message.media_group_id } : {}),
      ...(typeof message.message_thread_id === "number" ? { message_thread_id: message.message_thread_id } : {}),
      ...(message.is_topic_message === true ? { is_topic_message: true as const } : {}),
      ...(isRecord(message.forum_topic_created) && typeof message.forum_topic_created.name === "string"
        ? { forum_topic_created: { name: message.forum_topic_created.name } }
        : {}),
      ...(isRecord(message.forum_topic_edited)
        ? {
            forum_topic_edited: {
              ...(typeof message.forum_topic_edited.name === "string" ? { name: message.forum_topic_edited.name } : {}),
            },
          }
        : {}),
      ...(isRecord(message.forum_topic_closed) ? { forum_topic_closed: {} } : {}),
      ...(isRecord(message.forum_topic_reopened) ? { forum_topic_reopened: {} } : {}),
      ...(photoOf(message.photo) === undefined ? {} : { photo: photoOf(message.photo) }),
      ...(fileOf(message.document) === undefined ? {} : { document: fileOf(message.document) }),
      ...(fileOf(message.video) === undefined ? {} : { video: fileOf(message.video) }),
      ...(fileOf(message.audio) === undefined ? {} : { audio: fileOf(message.audio) }),
      ...(fileOf(message.voice) === undefined ? {} : { voice: fileOf(message.voice) }),
      ...(isRecord(message.reply_to_message) && typeof message.reply_to_message.message_id === "number"
        ? { reply_to_message: { message_id: message.reply_to_message.message_id } }
        : {}),
    },
  };
}

/** The Bot API's inline keyboard for rows of buttons. */
function keyboardMarkup(
  keyboard: readonly (readonly InlineButton[])[] | undefined,
): readonly (readonly { readonly text: string; readonly callback_data: string }[])[] {
  return (keyboard ?? []).map((row) => row.map((button) => ({ text: button.text, callback_data: button.data })));
}

/** The Bot API over `fetch`; no runtime package is needed. */
export function createBotApi(options: BotApiOptions): BotApi {
  const token = options.token.reveal();
  const origin = options.baseUrl ?? "https://api.telegram.org";
  const request = options.fetch ?? fetch;
  const sendTimeoutMs = options.sendTimeoutMs ?? 30_000;
  const fileTimeoutMs = options.fileTimeoutMs ?? 300_000;
  /** A time limit, and whether it is the one that fired. */
  const deadline = (ms: number, signal: AbortSignal | undefined): { readonly signal: AbortSignal; readonly timedOut: () => boolean } => {
    const timeout = (options.timeoutSignal ?? AbortSignal.timeout.bind(AbortSignal))(ms);
    return {
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      timedOut: () => timeout.aborted && !(signal?.aborted ?? false),
    };
  };
  /** The caller's signal joined with a send's own time limit. */
  const limited = (signal: AbortSignal | undefined): AbortSignal => deadline(sendTimeoutMs, signal).signal;
  /** One Bot API call whose result nobody reads. */
  const post = async (method: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<void> => {
    let response: Response;
    try {
      response = await request(`${origin}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: limited(signal),
      });
    } catch (error) {
      throw sendFailure(messageOf(error), token, { retryable: true });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw sendFailure(`HTTP ${response.status} with no JSON`, token, {
        retryable: response.status >= 500 || response.status === 429,
        status: response.status,
      });
    }
    if (isRecord(body) && body.ok === true) return;
    const description =
      isRecord(body) && typeof body.description === "string" ? body.description : `HTTP ${response.status}`;
    throw sendFailure(description, token, {
      retryable: response.status === 429 || response.status >= 500,
      status: response.status,
    });
  };
  /** One file as a multipart body, as `sendPhoto` and `sendDocument` take it. */
  const postFile = async (
    method: "sendPhoto" | "sendDocument",
    field: "photo" | "document",
    input: SendFileRequest,
  ): Promise<number> => {
    const form = new FormData();
    form.append("chat_id", String(input.chatId));
    if (input.messageThreadId !== undefined) form.append("message_thread_id", String(input.messageThreadId));
    if (input.caption !== undefined) form.append("caption", input.caption);
    form.append(field, new Blob([input.bytes], { type: input.type }), input.name);
    let response: Response;
    const limit = deadline(fileTimeoutMs, input.signal);
    try {
      response = await request(`${origin}/bot${token}/${method}`, {
        method: "POST",
        body: form,
        signal: limit.signal,
      });
    } catch (error) {
      // A file Telegram may have taken before the limit ended the upload must
      // not be sent again: only the caller's own stop or a reply the server gave
      // (below) can be tried again.
      if (limit.timedOut()) {
        throw sendFailure("the upload took too long", token, { retryable: false });
      }
      throw sendFailure(messageOf(error), token, { retryable: true });
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw sendFailure(`HTTP ${response.status} with no JSON`, token, {
        retryable: response.status >= 500 || response.status === 429,
        status: response.status,
      });
    }
    if (isRecord(body) && body.ok === true && isRecord(body.result) && typeof body.result.message_id === "number") {
      return body.result.message_id;
    }
    const description =
      isRecord(body) && typeof body.description === "string" ? body.description : `HTTP ${response.status}`;
    const parameters = isRecord(body) && isRecord(body.parameters) ? body.parameters : undefined;
    const retryAfter =
      parameters !== undefined && typeof parameters.retry_after === "number" ? parameters.retry_after : undefined;
    throw sendFailure(description, token, {
      retryable: response.status === 429 || response.status >= 500,
      retryAfterSecs: retryAfter,
      status: response.status,
    });
  };
  return {
    async getMe(input) {
      let response: Response;
      let body: unknown;
      try {
        response = await request(`${origin}/bot${token}/getMe`, { method: "GET", signal: limited(input?.signal) });
        body = await response.json();
      } catch (error) {
        throw new BotApiError(`Telegram could not be reached: ${redactToken(messageOf(error), token)}`, {
          retryable: true,
        });
      }
      if (isRecord(body) && body.ok === true && isRecord(body.result) && typeof body.result.username === "string") {
        return { username: body.result.username };
      }
      const description =
        isRecord(body) && typeof body.description === "string" ? body.description : `HTTP ${response.status}`;
      throw new BotApiError(`Telegram refused the token: ${redactToken(description, token)}`, {
        retryable: response.status === 429 || response.status >= 500,
      });
    },
    async editMessage(input) {
      await post(
        "editMessageText",
        {
          chat_id: input.chatId,
          message_id: input.messageId,
          text: input.text,
          ...(input.parseMode === undefined ? {} : { parse_mode: input.parseMode }),
          reply_markup: { inline_keyboard: keyboardMarkup(input.keyboard) },
          link_preview_options: { is_disabled: true },
        },
        input.signal,
      );
    },
    async setMyCommands(input) {
      await post(
        "setMyCommands",
        { commands: input.commands.map((command) => ({ command: command.command, description: command.description })) },
        input.signal,
      );
    },
    async deleteMessage(input) {
      await post(
        "deleteMessage",
        { chat_id: input.chatId, message_id: input.messageId },
        input.signal,
      );
    },
    async answerCallback(input) {
      await post(
        "answerCallbackQuery",
        {
          callback_query_id: input.callbackId,
          ...(input.text === undefined ? {} : { text: input.text }),
        },
        input.signal,
      );
    },
    async sendChatAction(input) {
      await post(
        "sendChatAction",
        {
          chat_id: input.chatId,
          action: input.action,
          ...(input.messageThreadId === undefined ? {} : { message_thread_id: input.messageThreadId }),
        },
        input.signal,
      );
    },
    async setMessageReaction(input) {
      await post(
        "setMessageReaction",
        {
          chat_id: input.chatId,
          message_id: input.messageId,
          reaction: [{ type: "emoji", emoji: input.reaction }],
        },
        input.signal,
      );
    },
    async getFile(input) {
      const query = new URLSearchParams({ file_id: input.fileId });
      const url = `${origin}/bot${token}/getFile?${query.toString()}`;
      let response: Response;
      let body: unknown;
      try {
        response = await request(url, { method: "GET", signal: limited(input.signal) });
        body = await response.json();
      } catch (error) {
        throw new BotApiError(`Telegram could not give the file: ${redactToken(messageOf(error), token)}`, {
          retryable: true,
        });
      }
      const result = isRecord(body) && body.ok === true ? body.result : undefined;
      if (isRecord(result) && typeof result.file_path === "string" && result.file_path.length > 0) {
        return {
          filePath: result.file_path,
          ...(typeof result.file_size === "number" ? { fileSize: result.file_size } : {}),
        };
      }
      const description =
        isRecord(body) && typeof body.description === "string" ? body.description : `HTTP ${response.status}`;
      throw new BotApiError(`Telegram refused the file: ${redactToken(description, token)}`, {
        retryable: response.status === 429 || response.status >= 500,
      });
    },
    async downloadFile(input) {
      const parts = input.filePath.split("/");
      if (parts.some((part) => part.length === 0 || part === "." || part === ".." || part.includes("\\"))) {
        throw new BotApiError("Telegram gave a file path that is not one file", { retryable: false });
      }
      const url = `${origin}/file/bot${token}/${parts.map(encodeURIComponent).join("/")}`;
      let response: Response;
      try {
        response = await request(url, { method: "GET", signal: deadline(fileTimeoutMs, input.signal).signal });
      } catch (error) {
        throw new BotApiError(`Telegram could not send the file: ${redactToken(messageOf(error), token)}`, {
          retryable: true,
        });
      }
      if (!response.ok) {
        throw new BotApiError(`Telegram did not send the file: HTTP ${response.status}`, {
          retryable: response.status === 429 || response.status >= 500,
        });
      }
      try {
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        throw new BotApiError(`Telegram's file ended early: ${redactToken(messageOf(error), token)}`, {
          retryable: true,
        });
      }
    },
    async getUpdates(input) {
      const query = new URLSearchParams({
        offset: String(input.offset),
        timeout: String(input.timeoutSecs),
        allowed_updates: JSON.stringify(["message", "callback_query"]),
      });
      const url = `${origin}/bot${token}/getUpdates?${query.toString()}`;
      let response: Response;
      try {
        response = await request(url, {
          method: "GET",
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
      } catch (error) {
        throw failure(messageOf(error), token);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw failure(`HTTP ${response.status} with no JSON`, token);
      }
      if (!isRecord(body) || body.ok !== true) {
        const description = isRecord(body) && typeof body.description === "string" ? body.description : undefined;
        throw failure(description ?? `HTTP ${response.status}`, token);
      }
      if (!Array.isArray(body.result)) {
        throw failure("the result is not an array of updates", token);
      }
      const updates: TelegramUpdate[] = [];
      for (const value of body.result) {
        const update = updateOf(value);
        if (update !== undefined) updates.push(update);
      }
      return updates;
    },
    async sendPhoto(input) {
      return postFile("sendPhoto", "photo", input);
    },
    async sendDocument(input) {
      return postFile("sendDocument", "document", input);
    },
    async sendMessage(input) {
      const url = `${origin}/bot${token}/sendMessage`;
      const payload = {
        chat_id: input.chatId,
        text: input.text,
        ...(input.parseMode === undefined ? {} : { parse_mode: input.parseMode }),
        ...(input.keyboard === undefined ? {} : { reply_markup: { inline_keyboard: keyboardMarkup(input.keyboard) } }),
        ...(input.messageThreadId === undefined ? {} : { message_thread_id: input.messageThreadId }),
        link_preview_options: { is_disabled: true },
      };
      let response: Response;
      try {
        response = await request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: limited(input.signal),
        });
      } catch (error) {
        throw sendFailure(messageOf(error), token, { retryable: true });
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw sendFailure(`HTTP ${response.status} with no JSON`, token, {
          retryable: response.status >= 500 || response.status === 429,
        });
      }
      if (isRecord(body) && body.ok === true && isRecord(body.result) && typeof body.result.message_id === "number") {
        return body.result.message_id;
      }
      const description =
        isRecord(body) && typeof body.description === "string" ? body.description : `HTTP ${response.status}`;
      const parameters = isRecord(body) && isRecord(body.parameters) ? body.parameters : undefined;
      const retryAfter =
        parameters !== undefined && typeof parameters.retry_after === "number" ? parameters.retry_after : undefined;
      throw sendFailure(description, token, {
        retryable: response.status === 429 || response.status >= 500,
        retryAfterSecs: retryAfter,
        badMarkup: response.status === 400 && /can't parse entities/i.test(description),
        status: response.status,
      });
    },
  };
}
