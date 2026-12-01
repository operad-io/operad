import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { createViews, guideBody } from "@operad-io/engine";
import { PROPOSAL_TYPE, proposalData, renderGuide } from "../src/index.ts";
import { setupGitOptions } from "../src/setup-dev.ts";
import { cleanupRoots, rig } from "./support.ts";

afterAll(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

function repository(r: Rig, remote = true): string {
  const path = join(r.root, "repo");
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]): void => {
    execFileSync("git", ["-C", path, ...args], { stdio: "ignore" });
  };
  git("init", "-q");
  if (remote) git("remote", "add", "origin", "https://example.com/repo.git");
  return path;
}

const DEV_JSON = JSON.stringify({ name: "repo", remote: "origin", mainBranch: "main", gate: { commands: ["bun test"] } });

function plugins(r: Rig): Record<string, { enabled?: boolean }> {
  return (JSON.parse(readFileSync(join(r.home, "config.json"), "utf8")) as { plugins: Record<string, { enabled?: boolean }> })
    .plugins;
}

async function proposalId(r: Rig): Promise<string> {
  const id = (await r.registry.standing())[0]?.object?.id;
  if (id === undefined) throw new Error("no proposal item");
  return id;
}

describe("Setup Dev", () => {
  test("a git process opens no console window on Windows", () => {
    expect(setupGitOptions().windowsHide).toBe(true);
  });

  test("with no dev.json the command answers the steps and proposes nothing", async () => {
    const r = await rig();
    const path = repository(r);
    const steps = String(await r.command("bot", "setup-dev", ["default", path]));
    expect(steps).toContain(path);
    expect(steps).toContain("verb `setup-dev`");
    expect(await r.registry.standing()).toEqual([]);
  });

  test("a bot chat starts with the line that says how Setup Dev is proposed", async () => {
    const r = await rig();
    const chat = await r.open("default");
    await r.say(chat, "hello");
    await r.reply(chat);
    const prompt = String(r.calls[0]?.params.prompt ?? "");
    expect(prompt).toContain("Setup Dev");
    expect(prompt).toContain("verb `setup-dev`");
  });

  test("the action opens a chat that shows its title and gives the agent the prepared prompt", async () => {
    const r = await rig();
    const path = repository(r);
    const text = String(await r.act("bot", "default", "setup-dev", { path }));
    const chat = /C-\d+/.exec(text)?.[0];
    if (chat === undefined) throw new Error(`no chat in ${text}`);
    const messages = (await r.store.facts().filter((fact) => fact.object?.id === chat && fact.type === "chat.message"))
      .map((fact) => fact.data as { text?: unknown; instruction?: unknown });
    expect(messages).toHaveLength(1);
    const title = `Setup Dev (${basename(path)})`;
    expect(messages[0]?.text).toBe(title);
    expect(String(messages[0]?.instruction)).toContain(`Set up operad's dev for the repository at ${path}`);
    expect(String(messages[0]?.instruction)).toContain("arguments `default`");
    await r.reply(chat);
    const sent = String(r.calls[0]?.params.prompt ?? "");
    expect(sent).toContain(`${title}\n\n`);
    expect(sent).toContain(String(messages[0]?.instruction));
    expect(sent.indexOf(title)).toBeLessThan(sent.indexOf("Set up operad's dev"));
  });

  test("a proposal turns nothing on and writes nothing; its review shows what approve does", async () => {
    const r = await rig();
    const path = repository(r);
    const said = await r.command("bot", "setup-dev", ["default", path], DEV_JSON);
    expect(String(said)).toContain("proposed Setup Dev");
    expect(existsSync(join(path, ".operad"))).toBe(false);
    expect(Object.keys(plugins(r))).toEqual(["bot"]);
    expect(existsSync(join(r.home, "dev-register"))).toBe(false);

    const id = await proposalId(r);
    const proposal = await r.store.get(PROPOSAL_TYPE, id);
    if (proposal === undefined) throw new Error("no proposal");
    expect(proposalData(proposal).kind).toBe("dev");
    const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
    try {
      const review = await views.section(`${PROPOSAL_TYPE}:${id}`, "review", undefined, { full: true });
      expect(review.markdown).toContain("dev, shell, pool");
      expect(review.markdown).toContain('"bun test"');
    } finally {
      views.close();
    }
  });

  test("approve turns dev, shell and pool on, writes dev.json and leaves the request; reject leaves nothing", async () => {
    const r = await rig();
    const path = repository(r);
    await r.command("bot", "setup-dev", ["default", path], DEV_JSON);
    const id = await proposalId(r);
    await r.act(PROPOSAL_TYPE, id, "approve");
    expect(plugins(r).dev?.enabled).toBe(true);
    expect(plugins(r).shell?.enabled).toBe(true);
    expect(plugins(r).pool?.enabled).toBe(true);
    expect(plugins(r).bot).toBeDefined();
    expect(JSON.parse(readFileSync(join(path, ".operad", "dev.json"), "utf8")).gate.commands).toEqual(["bun test"]);
    const requests = readdirSync(join(r.home, "dev-register"));
    expect(requests).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(r.home, "dev-register", requests[0] ?? ""), "utf8")).path).toContain("repo");

    const other = await rig();
    const otherPath = repository(other);
    await other.command("bot", "setup-dev", ["default", otherPath], DEV_JSON);
    await other.act(PROPOSAL_TYPE, await proposalId(other), "reject");
    expect(existsSync(join(otherPath, ".operad"))).toBe(false);
    expect(Object.keys(plugins(other))).toEqual(["bot"]);
  });

  test("it refuses a subfolder of a repository naming the root, text that is not a JSON object and a registered repository", async () => {
    const r = await rig();
    const bare = repository(r, false);
    mkdirSync(join(bare, "sub"));
    await expect(r.command("bot", "setup-dev", ["default", join(bare, "sub")], DEV_JSON)).rejects.toThrow(
      `is inside the git repository at "${realpathSync(bare)}"`,
    );
    execFileSync("git", ["-C", bare, "remote", "add", "origin", "https://example.com/repo.git"], { stdio: "ignore" });
    const real = bare;
    await expect(r.command("bot", "setup-dev", ["default", real], "[1]")).rejects.toThrow("must be a JSON object");
    await expect(r.command("bot", "setup-dev", ["default", real], "not json")).rejects.toThrow("not JSON");
    await r.store.put("repo", "repo", { name: "repo", path: realpathSync(real) }, "test");
    await expect(r.command("bot", "setup-dev", ["default", real], DEV_JSON)).rejects.toThrow("already registered");
  });
});

describe("Setup Dev and the way of working", () => {
  /** Proposes `workIn: "branch"` for a repository with this `dev.json`, approves it and reads the file. */
  async function approvedOver(
    existing: Record<string, unknown> | undefined,
    flags: readonly string[] = [],
    text: Record<string, unknown> = { name: "repo", mainBranch: "main", workIn: "branch" },
  ): Promise<Record<string, unknown>> {
    const r = await rig();
    const path = repository(r);
    if (existing !== undefined) {
      mkdirSync(join(path, ".operad"));
      writeFileSync(join(path, ".operad", "dev.json"), JSON.stringify(existing));
    }
    await r.command("bot", "setup-dev", ["default", path, ...flags], JSON.stringify(text));
    await r.act(PROPOSAL_TYPE, await proposalId(r), "approve");
    return JSON.parse(readFileSync(join(path, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
  }

  test("a dev.json that already works in separate folders keeps doing so in the proposal", async () => {
    expect((await approvedOver({ name: "repo", workIn: "worktree" })).workIn).toBe("worktree");
  });

  test("a dev.json that sets no workIn keeps working in separate folders", async () => {
    expect((await approvedOver({ name: "repo" })).workIn).toBe("worktree");
  });

  test("a folder with no dev.json takes the proposed way", async () => {
    expect((await approvedOver(undefined)).workIn).toBe("branch");
  });

  test("a dev.json that cannot be read keeps separate folders, not the text's branch", async () => {
    expect((await approvedOver({ name: "repo", workIn: "nowhere" })).workIn).toBe("worktree");
  });

  test("a file that works in a branch leaves out the text's concurrency", async () => {
    const written = await approvedOver({ name: "repo", workIn: "branch" }, [], {
      name: "repo",
      mainBranch: "main",
      workIn: "worktree",
      concurrency: 2,
    });
    expect(written.workIn).toBe("branch");
    expect("concurrency" in written).toBe(false);
  });

  test("the way the person asked for replaces the file's and the text's", async () => {
    const separate = { name: "repo", workIn: "worktree", concurrency: 2 };
    const inPlace = await approvedOver({ name: "repo", workIn: "worktree" }, ["--work-in", "branch"], separate);
    expect(inPlace.workIn).toBe("branch");
    expect("concurrency" in inPlace).toBe(false);
    expect((await approvedOver({ name: "repo", workIn: "branch" }, ["--work-in", "worktree"])).workIn).toBe("worktree");
    expect((await approvedOver({ name: "repo" }, ["--work-in", "branch"])).workIn).toBe("branch");
    expect((await approvedOver(undefined, ["--work-in", "worktree"])).workIn).toBe("worktree");
  });

  test("a requested branch with workers adding up to more than one is refused, and one worker is proposed", async () => {
    const r = await rig();
    const path = repository(r);
    const worker = { use: "claude/agent", args: [] };
    for (const workers of [{ one: { ...worker, count: 2 } }, { one: worker, two: worker }]) {
      await expect(
        r.command("bot", "setup-dev", ["default", path, "--work-in", "branch"], JSON.stringify({ workers })),
      ).rejects.toThrow('the workers of pool "default" add up to 2');
    }
    // Another invalid field must not hide the branch's worker count.
    await expect(
      r.command(
        "bot",
        "setup-dev",
        ["default", path, "--work-in", "branch"],
        JSON.stringify({ workers: { one: { ...worker, count: 2 } }, flows: { broken: { stages: [] } } }),
      ),
    ).rejects.toThrow('the workers of pool "default" add up to 2');
    expect(await r.registry.standing()).toEqual([]);
    const one = await approvedOver({ workIn: "worktree" }, ["--work-in", "branch"], { workers: { one: worker } });
    expect(one.workIn).toBe("branch");
  });

  test("a way that is neither of the two is answered with the usage", async () => {
    const r = await rig();
    const path = repository(r);
    for (const flags of [["--work-in", "folder"], ["--work-in"], ["--other", "branch"]]) {
      await expect(r.command("bot", "setup-dev", ["default", path, ...flags], DEV_JSON)).rejects.toThrow("usage:");
    }
    expect(await r.registry.standing()).toEqual([]);
  });

  test("separate folders without git are refused", async () => {
    const r = await rig();
    const plain = join(r.root, "plain");
    mkdirSync(plain);
    await expect(
      r.command("bot", "setup-dev", ["default", plain, "--work-in", "worktree"], DEV_JSON),
    ).rejects.toThrow("has no git");
    expect(await r.registry.standing()).toEqual([]);
  });
});

describe("Setup Dev without a remote", () => {
  test("a git repository with no remote is proposed, and the file written names no remote", async () => {
    const r = await rig();
    const path = repository(r, false);
    await r.command("bot", "setup-dev", ["default", path], DEV_JSON);
    await r.act(PROPOSAL_TYPE, await proposalId(r), "approve");
    const written = JSON.parse(readFileSync(join(path, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
    expect("remote" in written).toBe(false);
    expect(written.mainBranch).toBe("main");
  });
});


function refusingGit(root: string): { restore(): void } {
  const real = Bun.which("git");
  if (real === undefined) throw new Error("git is not on PATH");
  const bin = join(root, "refusing-git");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      'case "$*" in *"rev-parse --show-toplevel"*)',
      "  echo 'fatal: detected dubious ownership in repository at /somewhere' >&2",
      "  exit 128;;",
      "esac",
      `exec '${real}' "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git"), 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previous ?? ""}`;
  return {
    restore() {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    },
  };
}

describe("Setup Dev without git", () => {
  test("a repository git refuses is refused with git's message, not set up as a folder", async () => {
    const r = await rig();
    const path = repository(r, false);
    const stub = refusingGit(r.root);
    try {
      await expect(r.command("bot", "setup-dev", ["default", path], DEV_JSON)).rejects.toThrow(
        "fatal: detected dubious ownership in repository",
      );
    } finally {
      stub.restore();
    }
    expect(await r.registry.standing()).toEqual([]);
  });

  test("a folder with no git is proposed, and the file written works in place with no remote", async () => {
    const r = await rig();
    const path = join(r.root, "plain");
    mkdirSync(path);
    const text = JSON.stringify({ name: "plain", remote: "origin", workIn: "worktree", concurrency: 2, mainBranch: "main" });
    await r.command("bot", "setup-dev", ["default", path], text);
    await r.act(PROPOSAL_TYPE, await proposalId(r), "approve");
    const written = JSON.parse(readFileSync(join(path, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
    expect("remote" in written).toBe(false);
    expect("concurrency" in written).toBe(false);
    expect(written.workIn).toBe("branch");
    expect(existsSync(join(path, ".git"))).toBe(false);
  });

  test("the guide does not ask about git, and stops for a subfolder", () => {
    const guide = readFileSync(join(import.meta.dir, "../../dev/skills/setup/SKILL.md"), "utf8");
    const body = renderGuide(guideBody(guide), "default", "/repo");
    expect(body).toContain("do not run `git` in a folder that is not a");
    expect(body).toContain("do not ask me about git");
    expect(body).toContain("inside another git repository, tell me that repository's folder and stop");
  });
});

describe("the Setup Dev page", () => {
  test("shows the prompt the bot is given", () => {
    const page = readFileSync(join(import.meta.dir, "../../../docs/user/setup-prompt.md"), "utf8");
    const guide = readFileSync(join(import.meta.dir, "../../dev/skills/setup/SKILL.md"), "utf8");
    expect(page).toContain(
      renderGuide(guideBody(guide), "default", "<repository directory>"),
    );
  });

  test("the guide proposes no auto level, so new plans start at the default", () => {
    const guide = readFileSync(join(import.meta.dir, "../../dev/skills/setup/SKILL.md"), "utf8");
    const body = renderGuide(guideBody(guide), "default", "/repo");
    expect(body).not.toContain('"autoDefault"');
    expect(body).toContain("Leave `autoDefault` out");
  });

  test("the guide does not ask which way to work, keeps today's way and passes on a requested one", () => {
    const guide = readFileSync(join(import.meta.dir, "../../dev/skills/setup/SKILL.md"), "utf8");
    const body = renderGuide(guideBody(guide), "default", "/repo").replace(/\s+/g, " ");
    expect(body).toContain('"workIn": "branch",');
    expect(body).toContain('keep how it works now: the file\'s value, or `"worktree"` when the file sets none');
    expect(body).toContain('Only when there is no such file, it is `"branch"`');
    expect(body).toContain("Only when I asked in this chat to work the other way, add the arguments `--work-in`");
    expect(body).toContain("With `branch`, the workers of each pool must add up to 1");
    expect(body).toContain("Do not ask me which way to work.");
    expect(body.replace("Do not ask me which way to work.", "")).not.toMatch(/ask[^.]*which way/i);
    expect(body).not.toContain("Offer two ways");
    expect(body).not.toContain("choose how to work");
  });

  test("the guide's result says which way was chosen and how to switch later", () => {
    const guide = readFileSync(join(import.meta.dir, "../../dev/skills/setup/SKILL.md"), "utf8");
    const body = renderGuide(guideBody(guide), "default", "/repo").replace(/\s+/g, " ");
    const report = body.slice(body.indexOf("Report."), body.indexOf("Ask me with the form to approve it"));
    expect(report).toContain("which way of working is in use and how to switch later");
    expect(report).toContain("so that work happens in my folder, one thing at a time");
    expect(report).toContain("work happens on a new branch in my folder, one thing at a time");
    expect(report).toContain("ask you to change `workIn` in `.operad/dev.json`");
    expect(report).toContain("each piece of work gets its own separate folder");
    expect(report).toContain("Do not use the words clone, worktree or concurrency");
  });
});
