import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { createAgySettingsDir, removeAgySettingsDir } from "../src/settings.ts";

afterAll(cleanupTempRoots);

describe("agy's per-run settings", () => {
  test("carry the profile's path rules and keep the user's own settings", async () => {
    const root = await tempRoot();
    const gemini = join(root, "gemini");
    const app = join(gemini, "antigravity-cli");
    mkdirSync(app, { recursive: true });
    writeFileSync(
      join(gemini, "settings.json"),
      JSON.stringify({ permissions: { allow: ["command(ls)"], deny: ["write_file(/old)"] }, colorScheme: "dark" }),
    );
    writeFileSync(
      join(app, "settings.json"),
      JSON.stringify({ permissions: { allow: ["command(cat)"], ask: ["read_file(/oldask)"] }, editor: "vim" }),
    );

    const dir = await createAgySettingsDir(
      { denyPaths: ["~/.ssh", ".git/config"], askPaths: ["~/.zshrc"] },
      { geminiDir: gemini, cwd: root },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        editor?: string;
        permissions?: { allow?: string[]; deny?: string[]; ask?: string[] };
      };
      expect(settings.editor).toBe("vim");
      expect(settings.permissions?.allow).toEqual(["command(cat)"]);
      const ssh = join(homedir(), ".ssh");
      expect(settings.permissions?.deny).toContain(`read_file(${ssh})`);
      expect(settings.permissions?.deny).toContain(`write_file(${ssh})`);
      expect(settings.permissions?.deny).toContain(`edit_file(${ssh})`);
      expect(settings.permissions?.deny).toContain(`read_file(${join(root, ".git", "config")})`);
      expect(settings.permissions?.ask).toContain("read_file(/oldask)");
      expect(settings.permissions?.ask).toContain(`write_file(${join(homedir(), ".zshrc")})`);
      expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toMatchObject({
        colorScheme: "dark",
      });
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("a read path below a denied directory lifts only its own subtree", async () => {
    const root = await tempRoot();
    const attachments = join(root, "attachments");
    const chat = join(attachments, "chat");
    const mine = join(chat, "c1");
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, "note.txt"), "mine\n");
    writeFileSync(join(attachments, "other.txt"), "other\n");
    writeFileSync(join(chat, "c2.txt"), "another chat\n");
    const dir = await createAgySettingsDir(
      { denyPaths: [attachments], readPaths: [mine] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[] };
      };
      const deny = settings.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${mine})`);
      expect(deny).not.toContain(`read_file(${join(mine, "note.txt")})`);
      expect(deny).toContain(`read_file(${join(attachments, "other.txt")})`);
      expect(deny).toContain(`read_file(${join(chat, "c2.txt")})`);
      expect(deny).toContain(`write_file(${attachments})`);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("a nested repository's git config and hooks are denied too", async () => {
    const root = await tempRoot();
    const work = join(root, "work");
    const hooks = join(work, "repo", ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(work, "repo", ".git", "config"), "[core]\n");
    const dir = await createAgySettingsDir(
      { denyPaths: [".git/config", ".git/hooks"] },
      { geminiDir: join(root, "absent"), cwd: work },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[] };
      };
      const deny = settings.permissions?.deny ?? [];
      expect(deny).toContain(`read_file(${join(work, "repo", ".git", "config")})`);
      expect(deny).toContain(`write_file(${join(work, "repo", ".git", "config")})`);
      expect(deny).toContain(`read_file(${hooks})`);
      expect(deny).toContain(`write_file(${hooks})`);
      expect(deny).toContain(`edit_file(${hooks})`);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("two read paths below one denied directory do not deny each other", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const first = join(skills, "a");
    const second = join(skills, "b");
    const third = join(skills, "c");
    for (const dir of [first, second, third]) mkdirSync(dir, { recursive: true });
    const dir = await createAgySettingsDir(
      { denyPaths: [skills, first, second], readPaths: [first, second] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[] };
      };
      const deny = settings.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${first})`);
      expect(deny).not.toContain(`read_file(${second})`);
      expect(deny).toContain(`read_file(${third})`);
      expect(deny).toContain(`write_file(${skills})`);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("a read path inside another read path stays readable", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const outer = join(skills, "a");
    const inner = join(outer, "b");
    const beside = join(outer, "c");
    for (const dir of [inner, beside]) mkdirSync(dir, { recursive: true });
    const dir = await createAgySettingsDir(
      { denyPaths: [skills], readPaths: [outer, inner] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[] };
      };
      const deny = settings.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${outer})`);
      expect(deny).not.toContain(`read_file(${inner})`);
      expect(deny).toContain(`read_file(${beside})`);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("a read path through a deny keeps the write deny but not the read deny", async () => {
    const root = await tempRoot();
    const dir = await createAgySettingsDir(
      { denyPaths: [join(root, "skills")], readPaths: [join(root, "skills")] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[] };
      };
      expect(settings.permissions?.deny).not.toContain(`read_file(${join(root, "skills")})`);
      expect(settings.permissions?.deny).toContain(`write_file(${join(root, "skills")})`);
      expect(settings.permissions?.deny).toContain(`edit_file(${join(root, "skills")})`);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });

  test("a profile with no path rules makes no deny or ask rule of its own", async () => {
    const root = await tempRoot();
    const dir = await createAgySettingsDir({}, { geminiDir: join(root, "absent") });
    try {
      const settings = JSON.parse(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")) as {
        permissions?: { deny?: string[]; ask?: string[] };
      };
      expect(settings.permissions?.deny).toEqual([]);
      expect(settings.permissions?.ask).toEqual([]);
    } finally {
      await removeAgySettingsDir(dir);
    }
  });
});
