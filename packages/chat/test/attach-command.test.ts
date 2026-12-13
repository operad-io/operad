import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachmentDir, attachmentUrl, messageOf, MAX_UPLOAD_BYTES } from "@operad-io/engine";
import {
  allMessages,
  attachInstruction,
  ATTACH_FACT,
  chatData,
  chatViews,
  readChat,
  REPLY_ATTACHMENTS_MAX,
  type Message,
} from "../src/index.ts";
import { cleanupRoots, reply, rig } from "./support.ts";

afterAll(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

/** Runs `chat attach` the way an agent's `command` tool does. */
async function attach(r: Rig, chat: string, args: readonly string[], caller: string | undefined = `chat:${chat}`) {
  const run = await r.registry.runCommand(["chat", "attach", chat, ...args], {
    ...(caller === undefined ? {} : { caller }),
  });
  return { line: String(run?.value ?? ""), run };
}

/** A file a test offers to attach. */
function fileAt(r: Rig, name: string, body = "the report"): string {
  const path = join(r.root, name);
  writeFileSync(path, body);
  return path;
}

describe("chat attach, the agent's own file command", () => {
  test("it is agent-only, no client offers it, and the first session names it", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    expect(r.registry.commandOpenToAgents(["chat", "attach", chat, "--file", "a.txt"], `chat:${chat}`)).toBe(true);
    expect(r.registry.commandOpenToAgents(["chat", "attach", chat, "--file", "a.txt"])).toBe(false);
    expect(r.registry.actions().filter((info) => info.on === "chat").map((info) => info.action)).not.toContain("attach");
    const line = attachInstruction(chat);
    expect(line).toContain("verb `attach`");
    expect(line).toContain(`chat ${chat}`);
    expect(line).toContain(`${REPLY_ATTACHMENTS_MAX} files`);
  });

  test("it refuses an agent that names another chat", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    const other = await r.chat();
    await expect(attach(r, chat, ["--file", fileAt(r, "a.txt")], `chat:${other}`)).rejects.toThrow(
      /its own chat's reply only/,
    );
  });
});

describe("chat attach while a reply is being written", () => {
  test("the file is copied into the chat's directory at once and the reply lists it, with its caption", async () => {
    let during: (() => Promise<string>) | undefined;
    const r = await rig(async () => {
      const line = await during?.();
      return reply("here is the report");
    });
    const chat = await r.chat();
    const source = fileAt(r, "report.txt");
    during = async () => (await attach(r, chat, ["--file", source, "--caption", "The numbers"])).line;
    await r.say(chat, "make a report");
    await r.round(chat);
    const message = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(message?.attachments).toHaveLength(1);
    const stored = message?.attachments[0];
    expect(stored).toMatchObject({ name: "report.txt", type: "text/plain", size: 10, caption: "The numbers" });
    expect(stored?.path).toStartWith(`${attachmentDir(join(r.root, "home"), "chat", chat)}/`);
    expect(existsSync(stored?.path ?? "")).toBe(true);
    // The file is copied, never moved.
    expect(existsSync(source)).toBe(true);
    // The comment is the stored file's, not a path the agent chose.
    const attachFacts = readChat(r.store, chat).facts.filter((fact) => fact.type === ATTACH_FACT);
    expect(attachFacts).toHaveLength(1);
  });

  test("the transcript shows it as an Attachment: link, data.replies carries the record, and the route serves it", async () => {
    let r: Rig;
    let chat = "";
    let source = "";
    r = await rig(async () => {
      await attach(r, chat, ["--file", source, "--caption", "The numbers"]);
      return reply("here it is");
    });
    chat = await r.chat();
    source = fileAt(r, "notes.pdf", "abc");
    await r.say(chat, "make it");
    await r.round(chat);
    const object = await r.store.get("chat", chat);
    if (object === undefined) throw new Error("no chat");
    const home = join(r.root, "home");
    const shown = await chatViews.load({ store: r.store, settings: {}, plugin: "chat", home } as never, object, "transcript", {});
    const message = allMessages(r.store, chat).find((item) => item.role === "assistant") as Message;
    const stored = message.attachments[0];
    if (stored === undefined) throw new Error("no attachment");
    expect(shown.markdown).toContain(`Attachment: [notes.pdf](${attachmentUrl(home, stored.path)}) — The numbers`);
    const replies = shown.data?.replies as readonly { readonly answer?: { readonly attachments?: readonly unknown[] } }[];
    expect(replies[0]?.answer?.attachments).toEqual([stored]);
    // The chat's own file hook serves exactly the files its records name.
    const parts = stored.path.slice(`${attachmentDir(home, "chat", chat)}/`.length).split("/");
    const ctx = { store: r.store, home } as never;
    expect(await chatViews.file?.(ctx, object, parts)).toBe(true);
    expect(await chatViews.file?.(ctx, object, [...parts.slice(0, -1), "not-named.pdf"])).toBe(false);
  });

  test("a call when no reply of that chat is written is refused", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    const source = fileAt(r, "a.txt");
    await expect(attach(r, chat, ["--file", source])).rejects.toThrow(/not writing a reply/);
  });

  test("a call after the reply finished is refused too", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    await r.say(chat, "hello");
    await r.round(chat);
    await expect(attach(r, chat, ["--file", fileAt(r, "later.txt")])).rejects.toThrow(/not writing a reply/);
  });
});

describe("chat attach refusals", () => {
  test("a path the run's access profile may not read is refused", async () => {
    let r: Rig;
    let chat = "";
    let source = "";
    r = await rig(async () => {
      try {
        await attach(r, chat, ["--file", source]);
        return reply("it went");
      } catch (error) {
        return reply(`refused: ${messageOf(error)}`);
      }
    });
    mkdirSync(join(r.root, "secret"), { recursive: true });
    chat = await r.chat({ access: { denyPaths: [realpathSync(join(r.root, "secret"))] }, accessLevel: "full" });
    source = join(r.root, "secret", "private.txt");
    writeFileSync(source, "hidden");
    await r.say(chat, "send the file");
    await r.round(chat);
    const answer = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(answer?.text).toContain("may not read");
    expect(answer?.attachments).toEqual([]);
  });

  test("a path that is not a regular file after links are resolved is refused", async () => {
    let r: Rig;
    let chat = "";
    let dir = "";
    r = await rig(async () => {
      try {
        await attach(r, chat, ["--file", dir]);
        return reply("it went");
      } catch (error) {
        return reply(`refused: ${messageOf(error)}`);
      }
    });
    chat = await r.chat();
    dir = join(r.root, "folder");
    mkdirSync(dir, { recursive: true });
    await r.say(chat, "send it");
    await r.round(chat);
    expect(allMessages(r.store, chat).find((item) => item.role === "assistant")?.text).toContain("not a regular file");
  });

  test("an empty file is refused", async () => {
    let r: Rig;
    let chat = "";
    let source = "";
    r = await rig(async () => {
      try {
        await attach(r, chat, ["--file", source]);
        return reply("it went");
      } catch (error) {
        return reply(`refused: ${messageOf(error)}`);
      }
    });
    chat = await r.chat();
    source = fileAt(r, "empty.txt", "");
    await r.say(chat, "send it");
    await r.round(chat);
    expect(allMessages(r.store, chat).find((item) => item.role === "assistant")?.text).toContain("is empty");
  });

  test("a file over the 20 MB limit is refused", async () => {
    let r: Rig;
    let chat = "";
    let source = "";
    r = await rig(async () => {
      try {
        await attach(r, chat, ["--file", source]);
        return reply("it went");
      } catch (error) {
        return reply(`refused: ${messageOf(error)}`);
      }
    });
    chat = await r.chat();
    source = fileAt(r, "big.bin", "");
    truncateSync(source, MAX_UPLOAD_BYTES + 1);
    await r.say(chat, "send it");
    await r.round(chat);
    expect(allMessages(r.store, chat).find((item) => item.role === "assistant")?.text).toContain("larger than the 20 MB limit");
  });

  test("more than 10 files in one reply is refused, and the first 10 stay in call order", async () => {
    let r: Rig;
    let chat = "";
    let files: string[] = [];
    const last: string[] = [];
    r = await rig(async () => {
      for (const file of files.slice(0, REPLY_ATTACHMENTS_MAX)) await attach(r, chat, ["--file", file]);
      try {
        await attach(r, chat, ["--file", files[REPLY_ATTACHMENTS_MAX] ?? ""]);
      } catch (error) {
        last.push(messageOf(error));
      }
      return reply("here they are");
    });
    chat = await r.chat();
    files = Array.from({ length: REPLY_ATTACHMENTS_MAX + 1 }, (_, index) => fileAt(r, `file-${index}.txt`, `${index}`));
    await r.say(chat, "send them all");
    await r.round(chat);
    const answer = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(answer?.attachments.map((file) => file.name)).toEqual(
      files.slice(0, REPLY_ATTACHMENTS_MAX).map((path) => path.split("/").at(-1) ?? ""),
    );
    expect(last[0]).toContain(`at most ${REPLY_ATTACHMENTS_MAX}`);
  });

  test("a routine's run attaches the same way", async () => {
    let during: (() => Promise<string>) | undefined;
    const r = await rig(async () => {
      await during?.();
      return reply("the run's result");
    });
    const chat = await r.chat();
    const data = chatData((await r.store.get("chat", chat))?.data ?? {});
    await r.store.put("chat", chat, { ...data, run: true }, "test");
    during = async () => (await attach(r, chat, ["--file", fileAt(r, "digest.txt", "digest")])).line;
    await r.say(chat, "run it");
    await r.round(chat);
    const answer = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(answer?.attachments.map((file) => file.name)).toEqual(["digest.txt"]);
  });
});

describe("an attached file stays out of the model's context", () => {
  test("the next prompt does not carry it", async () => {
    let during: (() => Promise<string>) | undefined;
    const r = await rig(async () => {
      await during?.();
      return reply("the report is attached", "s-1");
    });
    const chat = await r.chat();
    const source = fileAt(r, "report.txt");
    during = async () => (await attach(r, chat, ["--file", source])).line;
    await r.say(chat, "make a report");
    await r.round(chat);
    during = undefined;
    await r.say(chat, "and now something else");
    await r.round(chat);
    const prompt = String(r.calls[1]?.params.prompt);
    expect(prompt).toBe("and now something else");
    expect(prompt).not.toContain(source);
  });
});
