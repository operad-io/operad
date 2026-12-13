import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { createAgySettingsDir, removeAgySettingsDir, agyPermissionRules } from "../src/settings.ts";

afterAll(cleanupTempRoots);

interface Settings {
  readonly editor?: string;
  readonly colorScheme?: string;
  readonly permissions?: { allow?: string[]; deny?: string[]; ask?: string[] };
}

/** The settings a run's temporary directory carries, and the directory itself. */
async function rulesOf(
  profile: Parameters<typeof createAgySettingsDir>[0],
  options: { readonly cwd: string; readonly geminiDir: string | undefined },
): Promise<{ readonly dir: string; readonly settings: Settings; readonly app: Settings }> {
  const dir = await createAgySettingsDir(profile, {
    ...(options.geminiDir === undefined ? {} : { geminiDir: options.geminiDir }),
    cwd: options.cwd,
  });
  const read = (path: string): Settings => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Settings;
    } catch {
      return {};
    }
  };
  return {
    dir,
    settings: read(join(dir, "settings.json")),
    app: read(join(dir, "antigravity-cli", "settings.json")),
  };
}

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

    const { dir, settings, app: appSettings } = await rulesOf(
      { denyPaths: ["~/.ssh", ".git/config"], askPaths: ["~/.zshrc"] },
      { geminiDir: gemini, cwd: root },
    );
    try {
      expect(appSettings.editor).toBe("vim");
      // The user's own allow rules are left out: a call they pre-approved reaches the profile.
      expect(appSettings.permissions?.allow).toBeUndefined();
      expect(appSettings.permissions?.ask).toContain("read_file(/oldask)");
      const ssh = join(homedir(), ".ssh");
      expect(appSettings.permissions?.deny).toContain(`read_file(${ssh})`);
      expect(appSettings.permissions?.deny).toContain(`write_file(${ssh})`);
      expect(appSettings.permissions?.deny).toContain(`edit_file(${ssh})`);
      expect(appSettings.permissions?.deny).toContain(`read_file(${join(root, ".git", "config")})`);
      expect(appSettings.permissions?.ask).toContain(`write_file(${join(homedir(), ".zshrc")})`);
      expect(settings.colorScheme).toBe("dark");
      expect(settings.permissions?.allow).toBeUndefined();
    } finally {
      await removeAgySettingsDir(dir, gemini);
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
    const { dir, app } = await rulesOf(
      { denyPaths: [attachments], readPaths: [mine] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${mine})`);
      expect(deny).not.toContain(`read_file(${join(mine, "note.txt")})`);
      expect(deny).toContain(`read_file(${join(attachments, "other.txt")})`);
      expect(deny).toContain(`read_file(${join(chat, "c2.txt")})`);
      expect(deny).toContain(`write_file(${attachments})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a nested repository's git config and hooks are denied too", async () => {
    const root = await tempRoot();
    const work = join(root, "work");
    const hooks = join(work, "repo", ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(work, "repo", ".git", "config"), "[core]\n");
    const { dir, app } = await rulesOf({ denyPaths: [".git/config", ".git/hooks"] }, {
      geminiDir: join(root, "absent"),
      cwd: work,
    });
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).toContain(`read_file(${join(work, "repo", ".git", "config")})`);
      expect(deny).toContain(`write_file(${join(work, "repo", ".git", "config")})`);
      expect(deny).toContain(`read_file(${hooks})`);
      expect(deny).toContain(`write_file(${hooks})`);
      expect(deny).toContain(`edit_file(${hooks})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a nested repository inside node_modules is denied like any other", async () => {
    const root = await tempRoot();
    const work = join(root, "work");
    const git = join(work, "node_modules", "package", ".git");
    mkdirSync(git, { recursive: true });
    writeFileSync(join(git, "config"), "[core]\n");
    const { dir, app } = await rulesOf({ denyPaths: [".git/config"] }, {
      geminiDir: join(root, "absent"),
      cwd: work,
    });
    try {
      expect(app.permissions?.deny).toContain(`write_file(${join(git, "config")})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("the repository the working directory is in is denied, above a subdirectory", async () => {
    const root = await tempRoot();
    const repository = join(root, "repository");
    const sub = join(repository, "src", "deep");
    mkdirSync(join(repository, ".git", "hooks"), { recursive: true });
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(repository, ".git", "config"), "[core]\n");
    const { dir, app } = await rulesOf({ denyPaths: [".git/config", ".git/hooks"] }, {
      geminiDir: join(root, "absent"),
      cwd: sub,
    });
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).toContain(`write_file(${join(repository, ".git", "config")})`);
      expect(deny).toContain(`edit_file(${join(repository, ".git", "hooks")})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a linked worktree's own and common git directories are denied", async () => {
    const root = await tempRoot();
    const main = join(root, "main");
    const worktree = join(main, ".operad-worktrees", "T-1");
    const gitDir = join(main, ".git", "worktrees", "T-1");
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(main, ".git", "config"), "[core]\n");
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    const { dir, app } = await rulesOf({ denyPaths: [".git/config", ".git/hooks"] }, {
      geminiDir: join(root, "absent"),
      cwd: worktree,
    });
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).toContain(`write_file(${join(main, ".git", "config")})`);
      expect(deny).toContain(`write_file(${join(main, ".git", "hooks")})`);
      expect(deny).toContain(`write_file(${join(gitDir, "config")})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("two read paths below one denied directory do not deny each other", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const first = join(skills, "a");
    const second = join(skills, "b");
    const third = join(skills, "c");
    for (const dir of [first, second, third]) mkdirSync(dir, { recursive: true });
    const { dir, app } = await rulesOf(
      { denyPaths: [skills, first, second], readPaths: [first, second] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${first})`);
      expect(deny).not.toContain(`read_file(${second})`);
      expect(deny).toContain(`read_file(${third})`);
      expect(deny).toContain(`write_file(${skills})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a read path inside another read path is readable whole", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const outer = join(skills, "a");
    const inner = join(outer, "b");
    const beside = join(outer, "c");
    for (const dir of [inner, beside]) mkdirSync(dir, { recursive: true });
    const { dir, app } = await rulesOf({ denyPaths: [skills], readPaths: [outer, inner] }, {
      geminiDir: join(root, "absent"),
      cwd: root,
    });
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${outer})`);
      expect(deny).not.toContain(`read_file(${inner})`);
      expect(deny).not.toContain(`read_file(${beside})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a read path whose own directory is missing leaves the other one readable", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const here = join(skills, "here");
    mkdirSync(here, { recursive: true });
    const { dir, app } = await rulesOf(
      { denyPaths: [skills], readPaths: [join(skills, "gone", "deeper"), here] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      const deny = app.permissions?.deny ?? [];
      expect(deny).not.toContain(`read_file(${here})`);
      expect(deny).not.toContain(`read_file(${skills})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a read path through a deny keeps the write deny but not the read deny", async () => {
    const root = await tempRoot();
    const skills = join(root, "skills");
    const { dir, app } = await rulesOf(
      { denyPaths: [skills], readPaths: [skills] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      expect(app.permissions?.deny).not.toContain(`read_file(${skills})`);
      expect(app.permissions?.deny).toContain(`write_file(${skills})`);
      expect(app.permissions?.deny).toContain(`edit_file(${skills})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("a write under a read path asks, even at full access", async () => {
    const root = await tempRoot();
    const wiki = join(root, "wiki");
    const { dir, app } = await rulesOf(
      { level: "full", readPaths: [wiki] },
      { geminiDir: join(root, "absent"), cwd: root },
    );
    try {
      expect(app.permissions?.ask).toContain(`write_file(${wiki})`);
      expect(app.permissions?.ask).toContain(`edit_file(${wiki})`);
    } finally {
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });

  test("the profile's own askPaths ask below full and not at full", async () => {
    const root = await tempRoot();
    const file = join(root, ".zshrc");
    const below = await rulesOf({ askPaths: [file] }, { geminiDir: join(root, "absent"), cwd: root });
    try {
      expect(below.app.permissions?.ask).toContain(`write_file(${file})`);
    } finally {
      await removeAgySettingsDir(below.dir, join(root, "absent"));
    }
    const full = await rulesOf({ level: "full", askPaths: [file] }, {
      geminiDir: join(root, "absent"),
      cwd: root,
    });
    try {
      expect(full.app.permissions?.ask ?? []).not.toContain(`write_file(${file})`);
    } finally {
      await removeAgySettingsDir(full.dir, join(root, "absent"));
    }
  });

  test("what the agent creates in the temporary directory is kept", async () => {
    const root = await tempRoot();
    const gemini = join(root, "gemini");
    mkdirSync(join(gemini, "antigravity-cli"), { recursive: true });
    writeFileSync(join(gemini, "antigravity-cli", "history.json"), "{}\n");
    const { dir } = await rulesOf({}, { geminiDir: gemini, cwd: root });
    writeFileSync(join(dir, "installation.json"), "{\"id\":\"new\"}\n");
    writeFileSync(join(dir, "antigravity-cli", "session.json"), "{\"turn\":1}\n");
    // The agent replaced a mirrored file by renaming a new one over it.
    rmSync(join(dir, "antigravity-cli", "history.json"));
    writeFileSync(join(dir, "antigravity-cli", "history.json"), "[{\"turn\":1}]\n");
    await removeAgySettingsDir(dir, gemini);
    expect(readFileSync(join(gemini, "installation.json"), "utf8")).toContain("new");
    expect(readFileSync(join(gemini, "antigravity-cli", "session.json"), "utf8")).toContain("turn");
    expect(readFileSync(join(gemini, "antigravity-cli", "history.json"), "utf8")).toContain("turn");
    // The run's own settings file is not written back over the user's.
    expect(() => readFileSync(join(gemini, "antigravity-cli", "settings.json"), "utf8")).toThrow();
  });

  test("a settings file the step cannot read costs the run only its own entries", async () => {
    const root = await tempRoot();
    const gemini = join(root, "gemini");
    mkdirSync(join(gemini, "antigravity-cli"), { recursive: true });
    // Gemini CLI allows comments, and an empty file is valid for a person to leave.
    writeFileSync(join(gemini, "settings.json"), '{\n  // my colour\n  "colorScheme": "dark"\n}\n');
    writeFileSync(join(gemini, "antigravity-cli", "settings.json"), "");
    const file = join(root, ".zshrc");
    const { dir, app } = await rulesOf({ askPaths: [file] }, { geminiDir: gemini, cwd: root });
    try {
      expect(app.permissions?.ask).toContain(`write_file(${file})`);
    } finally {
      await removeAgySettingsDir(dir, gemini);
    }
  });

  test("a copy the step took is not written over the user's file at the end", async () => {
    const root = await tempRoot();
    const gemini = join(root, "gemini");
    mkdirSync(join(gemini, "antigravity-cli"), { recursive: true });
    writeFileSync(join(gemini, "antigravity-cli", "history.json"), "start\n");
    const { dir } = await rulesOf({}, { geminiDir: gemini, cwd: root });
    // The platform could not link, so the entry is a copy and the run recorded it.
    rmSync(join(dir, "antigravity-cli", "history.json"));
    writeFileSync(join(dir, "antigravity-cli", "history.json"), "start\n");
    writeFileSync(join(dir, ".operad-copies.json"), JSON.stringify([join("antigravity-cli", "history.json")]));
    // The user's own agy writes to it meanwhile.
    writeFileSync(join(gemini, "antigravity-cli", "history.json"), "start\nlater\n");
    await removeAgySettingsDir(dir, gemini);
    expect(readFileSync(join(gemini, "antigravity-cli", "history.json"), "utf8")).toBe("start\nlater\n");
  });

  test("the nested git walk stops when the run was cancelled", async () => {
    const root = await tempRoot();
    const work = join(root, "work");
    mkdirSync(join(work, "repo", ".git"), { recursive: true });
    const controller = new AbortController();
    controller.abort();
    const rules = await agyPermissionRules({ denyPaths: [".git/config"] }, work, {
      signal: controller.signal,
    });
    expect(rules.deny).not.toContain(`write_file(${join(work, "repo", ".git", "config")})`);
  });

  test("the nested git walk is bounded", async () => {
    const root = await tempRoot();
    const work = join(root, "work");
    mkdirSync(join(work, "repo", ".git"), { recursive: true });
    const rules = await agyPermissionRules({ denyPaths: [".git/config"] }, work, { maxGitDirs: 0 });
    expect(rules.deny).not.toContain(`write_file(${join(work, "repo", ".git", "config")})`);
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
      await removeAgySettingsDir(dir, join(root, "absent"));
    }
  });
});
