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
