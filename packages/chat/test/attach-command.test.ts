import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { definePlugin, type PluginStepResult } from "@operad-io/engine";
import { attachmentDir, attachmentUrl, messageOf, MAX_UPLOAD_BYTES } from "@operad-io/engine";
import {
  AGENT_FACT,
  allMessages,
  attachInstruction,
  ATTACH_FACT,
  agentHandover,
  MESSAGE_FACT,
  chatData,
  chatViews,
  attachedToReply,
  chatRef,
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

  test("a relative path resolves against the folder the reply runs in, not the last reply's", async () => {
    let during: (() => Promise<string>) | undefined;
    const r = await rig(async () => {
      await during?.();
      return reply("here it is");
    });
    const worktree = join(r.root, "worktree");
    const clone = join(r.root, "clone");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(worktree, "report.md"), "the new one");
    writeFileSync(join(clone, "report.md"), "the stale one");
    const chat = await r.chat({ cwd: worktree });
    const data = chatData((await r.store.get("chat", chat))?.data ?? {});
    await r.store.put("chat", chat, { ...data, contextCwd: clone }, "test");
    during = async () => (await attach(r, chat, ["--file", "report.md"])).line;
    await r.say(chat, "send the report");
    await r.round(chat);
    const stored = allMessages(r.store, chat).find((item) => item.role === "assistant")?.attachments[0];
    expect(stored?.name).toBe("report.md");
    expect(readFileSync(stored?.path ?? "", "utf8")).toBe("the new one");
  });

  test("a file attached after the harness returns still rides on the reply", async () => {
    let r: Rig;
    let chat = "";
    let source = "";
    const settings = definePlugin({
      name: "settings",
      kind: "domain",
      version: "0.0.0",
      steps: [
        {
          name: "refresh",
          results: ["done", "failed"],
          run(): PluginStepResult {
            return {
              result: "done",
              data: { cwd: r.root, access: {}, skills: [], after: "settings/record" },
            };
          },
        },
        {
          name: "record",
          results: ["done", "failed"],
          async run(): Promise<PluginStepResult> {
            // The harness has returned; the command still takes the file.
            await attach(r, chat, ["--file", source]);
            return { result: "done", data: {} };
          },
        },
      ],
    });
    r = await rig(() => reply("here"), undefined, undefined, "fake", [settings]);
    chat = await r.chat({ refresh: "settings/refresh", accessLevel: "full" });
    source = fileAt(r, "late.txt");
    await r.say(chat, "go");
    await r.round(chat);

    const message = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(message?.attachments.map((file) => file.name)).toEqual(["late.txt"]);
  });

  test("a file's type is its own, not another file's metadata beside it", async () => {
    let during: (() => Promise<string>) | undefined;
    const r = await rig(async () => {
      await during?.();
      return reply("here it is");
    });
    const chat = await r.chat();
    const dir = join(r.root, "files");
    mkdirSync(dir, { recursive: true });
    const source = join(dir, "notes.bin");
    writeFileSync(source, "data");
    writeFileSync(join(dir, ".meta.json"), JSON.stringify({ name: "other.png", type: "image/png", size: 4 }));
    during = async () => (await attach(r, chat, ["--file", source])).line;
    await r.say(chat, "send it");
    await r.round(chat);
    const stored = allMessages(r.store, chat).find((item) => item.role === "assistant")?.attachments[0];
    expect(stored?.type).toBe("application/octet-stream");
  });

  test("a nested git deny holds under a symlinked working directory", async () => {
    let r: Rig;
    let chat = "";
    let asked = "";
    r = await rig(async () => {
      try {
        await attach(r, chat, ["--file", asked]);
        return reply("it went");
      } catch (error) {
        return reply(`refused: ${messageOf(error)}`);
      }
    });
    const real = join(r.root, "real");
    mkdirSync(join(real, "sub", ".git"), { recursive: true });
    writeFileSync(join(real, "sub", ".git", "config"), "secret");
    symlinkSync(real, join(r.root, "link"));
    chat = await r.chat({ cwd: join(r.root, "link"), access: { denyPaths: [".git/config"] }, accessLevel: "full" });
    asked = join(real, "sub", ".git", "config");
    await r.say(chat, "send it");
    await r.round(chat);
    expect(allMessages(r.store, chat).find((item) => item.role === "assistant")?.text).toContain("may not read");
  });

  test("a relative path resolves against the folder the reply runs in now, not the chat's own", async () => {
    let during: (() => Promise<string>) | undefined;
    let r: Rig;
    let chat = "";
    const settings = definePlugin({
      name: "settings",
      kind: "domain",
      version: "0.0.0",
      steps: [
        {
          name: "refresh",
          results: ["done", "failed"],
          run(): PluginStepResult {
            return { result: "done", data: { cwd: join(r.root, "live"), access: {}, skills: [] } };
          },
        },
      ],
    });
    r = await rig(
      async () => {
        await during?.();
        return reply("here it is");
      },
      undefined,
      undefined,
      "fake",
      [settings],
    );
    mkdirSync(join(r.root, "live"), { recursive: true });
    mkdirSync(join(r.root, "stale"), { recursive: true });
    writeFileSync(join(r.root, "live", "report.md"), "the new one");
    writeFileSync(join(r.root, "stale", "report.md"), "the stale one");
    chat = await r.chat({
      cwd: join(r.root, "stale"),
      refresh: "settings/refresh",
      accessLevel: "full",
    });
    during = async () => (await attach(r, chat, ["--file", "report.md"])).line;
    await r.say(chat, "send the report");
    await r.round(chat);
    const stored = allMessages(r.store, chat).find((item) => item.role === "assistant")?.attachments[0];
    expect(readFileSync(stored?.path ?? "", "utf8")).toBe("the new one");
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
    chat = await r.chat({ access: { denyPaths: [join(r.root, "secret")] }, accessLevel: "full" });
    source = join(r.root, "secret", "private.txt");
    writeFileSync(source, "hidden");
    await r.say(chat, "send the file");
    await r.round(chat);
    const answer = allMessages(r.store, chat).find((item) => item.role === "assistant");
    expect(answer?.text).toContain("may not read");
    expect(answer?.attachments).toEqual([]);
  });

  test("a deny entry that is a link refuses the file behind it, and a link into a denied folder refuses too", async () => {
    /** Attaches `askedPath` inside a reply and answers with what the chat said. */
    const attempt = async (
      denyFor: (root: string) => string,
      askedFor: (root: string) => string,
    ): Promise<string> => {
      let r: Rig;
      let chat = "";
      r = await rig(async () => {
        try {
          await attach(r, chat, ["--file", askedFor(r.root)]);
          return reply("it went");
        } catch (error) {
          return reply(`refused: ${messageOf(error)}`);
        }
      });
      mkdirSync(join(r.root, "real"), { recursive: true });
      writeFileSync(join(r.root, "real", "k.txt"), "hidden");
      symlinkSync(join(r.root, "real"), join(r.root, "secret"));
      chat = await r.chat({ access: { denyPaths: [denyFor(r.root)] }, accessLevel: "full" });
      await r.say(chat, "send it");
      await r.round(chat);
      return allMessages(r.store, chat).find((item) => item.role === "assistant")?.text ?? "";
    };
    // The deny names the link; the file is reached through it.
    expect(await attempt((root) => join(root, "secret"), (root) => join(root, "secret", "k.txt"))).toContain("may not read");
    // The deny names the folder the link leads to; the file is asked for through the link.
    expect(await attempt((root) => join(root, "real"), (root) => join(root, "secret", "k.txt"))).toContain("may not read");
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

  test("a routine's run is told about the command in its first prompt", async () => {
    const r = await rig(() => reply("the result"));
    const chat = await r.chat();
    const data = chatData((await r.store.get("chat", chat))?.data ?? {});
    await r.store.put("chat", chat, { ...data, run: true }, "test");
    await r.say(chat, "make the digest");
    await r.round(chat);
    expect(String(r.calls[0]?.params.prompt)).toBe(`${attachInstruction(chat)}\n\nmake the digest`);
  });

  test("a later round of one run lists only the files attached after the reply before it", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    const file = (name: string) => ({ path: join(r.root, name), name, type: "text/plain", size: 1 });
    await r.store.append({ type: ATTACH_FACT, object: chatRef(chat), cause: "test", data: { runId: "run-1", attachment: file("before.txt") } });
    await r.store.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      cause: "test",
      data: {
        id: "m-first",
        role: "assistant",
        from: { via: "fake", id: "fake" },
        text: "the first round",
        attachments: [file("before.txt")],
        source: { kind: "fake", ref: null },
        runId: "run-1",
      },
    });
    await r.store.append({ type: ATTACH_FACT, object: chatRef(chat), cause: "test", data: { runId: "run-1", attachment: file("after.txt") } });
    const read = readChat(r.store, chat);
    expect(attachedToReply(read.facts, read.messages, "run-1").map((item) => item.name)).toEqual(["after.txt"]);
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

  test("a handover transcript does not carry the file an earlier reply attached", async () => {
    const r = await rig(() => reply("x"));
    const chat = await r.chat();
    const path = fileAt(r, "report.txt");
    await r.store.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      cause: "test",
      data: { id: "m-you", role: "user", from: { via: "cli", id: "me" }, text: "look", attachments: [], source: { kind: "cli", ref: null } },
    });
    await r.store.append({
      type: MESSAGE_FACT,
      object: chatRef(chat),
      cause: "test",
      data: {
        id: "m-reply",
        role: "assistant",
        from: { via: "fake", id: "fake" },
        text: "here it is",
        attachments: [{ path, name: "report.txt", type: "text/plain", size: 10 }],
        source: { kind: "fake", ref: null },
        runId: "run-0",
      },
    });
    await r.store.append({
      type: AGENT_FACT,
      object: chatRef(chat),
      cause: "test",
      data: { by: { via: "cli", id: "me" }, from: "fake", to: "pi" },
    });
    const read = readChat(r.store, chat);
    const stored = await r.store.get("chat", chat);
    const handover = agentHandover(read.messages, read.facts, chatData(stored?.data ?? {}));
    expect(handover?.text).toContain("[Earlier conversation in this chat]");
    expect(handover?.text).toContain("here it is");
    expect(handover?.text).not.toContain(path);
    expect(handover?.text).not.toContain("Attached files:");
  });
});
