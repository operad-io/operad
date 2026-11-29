import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../../process/test/support.ts";
import { CLAUDE_MODELS, createClaudeHarnessPlugin, type ClaudeHarnessOptions } from "../src/index.ts";
import {
  CLAUDE_LIST_CACHE_MS,
  CLAUDE_LIST_RETRY_MS,
  CLAUDE_MODELS_PROBE,
  claudeModelListPath,
  claudeModelName,
} from "../src/models.ts";
import { claudeContextWindow } from "../src/protocol.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fake-claude-process.ts", import.meta.url));
const FAKE_PROBE = fileURLToPath(new URL("./fake-models-probe.ts", import.meta.url));
const SHORT_COMMAND = fileURLToPath(new URL("./short-models-command.ts", import.meta.url));

const ALIASES = ["opus", "sonnet", "haiku", "opus[1m]", "sonnet[1m]"];

/** Rows as claude lists them, with versions the table does not have. */
const ROWS = [
  { value: "default", resolvedModel: "claude-opus-6-1" },
  { value: "opus", resolvedModel: "claude-opus-6-1" },
  { value: "claude-fable-5-2[1m]", resolvedModel: "claude-fable-5-2" },
  { value: "sonnet", resolvedModel: "claude-sonnet-6" },
  { value: "haiku", resolvedModel: "claude-haiku-6-0-20270101" },
];

const TABLE_NAMES = [
  "Claude Opus 5.5",
  "Claude Sonnet 5.5",
  "Claude Haiku 5.5",
  "Claude Opus 5.5 · 1M context",
  "Claude Sonnet 5.5 · 1M context",
];

afterAll(cleanupTempRoots);
afterEach(() => {
  delete process.env["FAKE_CLAUDE_MODELS"];
});

interface Probe {
  /** The folder the stand-in reads and writes. */
  readonly dir: string;
  readonly argv: readonly string[];
  /** Sets what the next asks print; undefined makes them fail. */
  answer(rows: readonly unknown[] | undefined): void;
  /** The arguments of each ask so far. */
  asked(): string[];
}

/** A stand-in for the program that lists claude's models. */
async function fakeProbe(rows: readonly unknown[] | undefined): Promise<Probe> {
  const dir = await tempRoot();
  const log = join(dir, "asked");
  const probe: Probe = {
    dir,
    argv: [process.execPath, FAKE_PROBE, dir],
    answer(next) {
      writeFileSync(join(dir, "answer"), next === undefined ? "not json" : JSON.stringify(next));
    },
    asked: () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []),
  };
  if (rows !== undefined) probe.answer(rows);
  return probe;
}

/** The harness's model hooks in one home; each call makes the plugin a new process would. */
async function harness(options: ClaudeHarnessOptions, home?: string) {
  const plugin = createClaudeHarnessPlugin(options);
  const context = { home: home ?? (await tempRoot()), log: () => undefined };
  const { models, modelsReady } = plugin;
  if (typeof models !== "function" || modelsReady === undefined) throw new Error("claude declares no model hooks");
  return {
    home: context.home,
    read: (settings: Record<string, string> = {}) => models(settings, context),
    ready: async (settings: Record<string, string> = {}) => await modelsReady(settings, context),
  };
}

function names(models: { readonly info?: Readonly<Record<string, { readonly name?: string | undefined }>> | undefined }) {
  return ALIASES.map((id) => models.info?.[id]?.name);
}

/** Reads until the condition holds; each read may start the ask that is due. */
async function readUntil(read: () => unknown, done: () => boolean): Promise<void> {
  while (!done()) {
    read();
    await Bun.sleep(5);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the models claude declares", () => {
  test("the aliases a chat may pick, with the default among them", () => {
    expect([...CLAUDE_MODELS.list]).toEqual(ALIASES);
    expect(CLAUDE_MODELS.default).toBe("sonnet");
  });

  test("each model's context window is declared, including the 1M variants", () => {
    expect(CLAUDE_MODELS.windows.sonnet).toBe(200_000);
    expect(CLAUDE_MODELS.windows.opus).toBe(200_000);
    expect(CLAUDE_MODELS.windows.haiku).toBe(200_000);
    expect(CLAUDE_MODELS.windows["sonnet[1m]"]).toBe(1_000_000);
    expect(CLAUDE_MODELS.windows["opus[1m]"]).toBe(1_000_000);
  });

  test("every model is Anthropic's, with vision, reasoning and tools", () => {
    expect(Object.keys(CLAUDE_MODELS.info).sort()).toEqual([...ALIASES].sort());
    for (const [index, id] of ALIASES.entries()) {
      expect(CLAUDE_MODELS.info[id]).toEqual({
        id,
        name: TABLE_NAMES[index],
        provider: "Anthropic",
        window: CLAUDE_MODELS.windows[id],
        capabilities: ["vision", "reasoning", "tools"],
      });
    }
  });

  test("a full model id spells its product name; another shape spells none", () => {
    expect(claudeModelName("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(claudeModelName("claude-sonnet-5")).toBe("Claude Sonnet 5");
    expect(claudeModelName("claude-haiku-4-5-20251001")).toBe("Claude Haiku 4.5");
    expect(claudeModelName("claude-sonnet-4-20250514")).toBe("Claude Sonnet 4");
    expect(claudeModelName("us.anthropic.claude-opus-5-5-v1:0")).toBeUndefined();
  });
});

describe("the names claude's own list gives", () => {
  test("name each alias by the model it stands for, with the ids unchanged", async () => {
    const probe = await fakeProbe(ROWS);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(models.list.slice(0, ALIASES.length)).toEqual(ALIASES);
    for (const id of ALIASES) expect(models.info?.[id]?.id).toBe(id);
    expect(names(models)).toEqual([
      "Claude Opus 6.1",
      "Claude Sonnet 6",
      "Claude Haiku 6.0",
      "Claude Opus 6.1 · 1M context",
      "Claude Sonnet 6 · 1M context",
    ]);
    expect(models.default).toBe("sonnet");
  });

  test("add the full model ids claude offers under the aliases, and nothing else", async () => {
    const probe = await fakeProbe(ROWS);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(models.list).toEqual([...ALIASES, "claude-fable-5-2[1m]"]);
    expect(models.info?.["claude-fable-5-2[1m]"]).toEqual({
      id: "claude-fable-5-2[1m]",
      name: "Claude Fable 5.2 · 1M context",
      provider: "Anthropic",
      window: 1_000_000,
      capabilities: ["vision", "reasoning", "tools"],
    });
    expect(models.windows?.["claude-fable-5-2[1m]"]).toBe(1_000_000);
  });

  test("a full id that does not name the 1M context has no window", async () => {
    const probe = await fakeProbe([{ value: "claude-fable-5-2" }]);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(models.info?.["claude-fable-5-2"]?.name).toBe("Claude Fable 5.2");
    expect(models.info?.["claude-fable-5-2"]?.window).toBeUndefined();
    expect(Object.keys(models.windows ?? {})).not.toContain("claude-fable-5-2");
    expect(claudeContextWindow("claude-fable-5-2[1m]")).toBe(1_000_000);
    expect(claudeContextWindow("claude-fable-5-2")).toBeUndefined();
  });

  test("a 1M alias claude lists itself is named by its own row", async () => {
    const probe = await fakeProbe([
      { value: "opus", resolvedModel: "claude-opus-6-1" },
      { value: "opus[1m]", resolvedModel: "claude-opus-6[1m]" },
    ]);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(models.info?.["opus[1m]"]?.name).toBe("Claude Opus 6 · 1M context");
  });

  test("an alias claude leaves out takes the table's name, one it cannot be read for takes none", async () => {
    const probe = await fakeProbe([{ value: "opus", resolvedModel: "us.anthropic.claude-opus-v9" }, { value: "haiku" }]);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(names(models)).toEqual([
      undefined,
      "Claude Sonnet 5.5",
      "Claude Haiku 5.5",
      undefined,
      "Claude Sonnet 5.5 · 1M context",
    ]);
  });

  test.each([
    ["its 1M row", "opus[1m]", "claude-opus-7[1m]"],
    ["default", "default", "claude-opus-7"],
  ])("name an alias with no row of its own from %s", async (_what, value, resolvedModel) => {
    const probe = await fakeProbe([{ value, resolvedModel }]);
    const models = await (await harness({ modelsProbe: probe.argv })).ready();
    expect(models.info?.["opus"]?.name).toBe("Claude Opus 7");
    expect(models.info?.["opus[1m]"]?.name).toBe("Claude Opus 7 · 1M context");
    // `default` names only the family it is a model of.
    expect(models.info?.["sonnet"]?.name).toBe("Claude Sonnet 5.5");
  });

  test("are asked of the claude the command setting names", async () => {
    const probe = await fakeProbe(ROWS);
    const claude = await harness({ modelsProbe: probe.argv, modelsTimeoutMs: 1234 });
    await claude.ready();
    await claude.ready({ command: "/opt/my claude" });
    expect(probe.asked()).toEqual(["--timeout-ms 1234", "--timeout-ms 1234 /opt/my claude"]);
  });
});

describe("when claude cannot list its models", () => {
  test("the table answers", async () => {
    for (const rows of [undefined, []]) {
      const probe = await fakeProbe(rows);
      expect(await (await harness({ modelsProbe: probe.argv })).ready()).toEqual(CLAUDE_MODELS);
      expect(probe.asked().length).toBe(1);
    }
  });

  test("a waiter ends a probe that outlives its time limit, and the table answers", async () => {
    const probe = await fakeProbe(ROWS);
    writeFileSync(join(probe.dir, "hold"), "");
    try {
      const claude = await harness({ modelsProbe: probe.argv, modelsTimeoutMs: 1, modelsKillGraceMs: 1 });
      expect(await claude.ready()).toEqual(CLAUDE_MODELS);
    } finally {
      writeFileSync(join(probe.dir, "release"), "");
    }
  });

  test("the table answers a probe that cannot be started", async () => {
    const root = await tempRoot();
    expect(await (await harness({ modelsProbe: [join(root, "none")] })).ready()).toEqual(CLAUDE_MODELS);
  });

  test("it is asked again only after the retry time", async () => {
    const probe = await fakeProbe(undefined);
    let clock = 1_000;
    const claude = await harness({ modelsProbe: probe.argv, now: () => clock });
    await claude.ready();
    clock += CLAUDE_LIST_RETRY_MS - 1;
    await claude.ready();
    expect(probe.asked().length).toBe(1);
    probe.answer(ROWS);
    clock += 1;
    expect(names(await claude.ready())[0]).toBe("Claude Opus 6.1");
    expect(probe.asked().length).toBe(2);
  });

  test("a new process asks again only after the retry time", async () => {
    const probe = await fakeProbe(undefined);
    const first = await harness({ modelsProbe: probe.argv, now: () => 1_000 });
    await first.ready();
    probe.answer(ROWS);
    const soon = await harness({ modelsProbe: probe.argv, now: () => 999 + CLAUDE_LIST_RETRY_MS }, first.home);
    expect(await soon.ready()).toEqual(CLAUDE_MODELS);
    expect(probe.asked().length).toBe(1);
    const later = await harness({ modelsProbe: probe.argv, now: () => 1_000 + CLAUDE_LIST_RETRY_MS }, first.home);
    expect(names(await later.ready())[0]).toBe("Claude Opus 6.1");
    expect(probe.asked().length).toBe(2);
  });

  test("a failed refresh keeps the last list claude gave", async () => {
    const probe = await fakeProbe(ROWS);
    let clock = 1_000;
    const claude = await harness({ modelsProbe: probe.argv, now: () => clock });
    await claude.ready();
    probe.answer(undefined);
    clock += CLAUDE_LIST_CACHE_MS;
    await readUntil(claude.read, () => probe.asked().length === 2);
    // A third ask starts only once the failed second one has ended.
    await readUntil(
      () => {
        clock += CLAUDE_LIST_RETRY_MS;
        claude.read();
      },
      () => probe.asked().length === 3,
    );
    expect(names(claude.read())[0]).toBe("Claude Opus 6.1");
  });
});

describe("the kept list", () => {
  test("a read never waits, and readers share one ask", async () => {
    const probe = await fakeProbe(ROWS);
    const claude = await harness({ modelsProbe: probe.argv });
    expect(claude.read()).toEqual(CLAUDE_MODELS);
    const [first, second] = await Promise.all([claude.ready(), claude.ready()]);
    expect(first).toEqual(second);
    expect(names(claude.read())[0]).toBe("Claude Opus 6.1");
    expect(probe.asked().length).toBe(1);
  });

  test("is asked again once it is old, and not before", async () => {
    const probe = await fakeProbe(ROWS);
    let clock = 1_000;
    const claude = await harness({ modelsProbe: probe.argv, now: () => clock });
    await claude.ready();
    probe.answer([{ value: "opus", resolvedModel: "claude-opus-7" }]);
    clock += CLAUDE_LIST_CACHE_MS - 1;
    expect(names(await claude.ready())[0]).toBe("Claude Opus 6.1");
    expect(probe.asked().length).toBe(1);
    clock += 1;
    await readUntil(claude.read, () => claude.read().info?.["opus"]?.name === "Claude Opus 7");
    expect(probe.asked().length).toBe(2);
  });

  test("nothing is asked when a test replaced the worker or the command", async () => {
    expect(await (await harness({ args: ["unused"] })).ready()).toEqual(CLAUDE_MODELS);
    expect(await (await harness({ command: "unused" })).ready()).toEqual(CLAUDE_MODELS);
  });
});

describe("the list kept under the home", () => {
  test("answers a new process at once, a listed full id among it", async () => {
    const probe = await fakeProbe(ROWS);
    const first = await harness({ modelsProbe: probe.argv, now: () => 1_000 });
    await first.ready();
    const next = await harness({ modelsProbe: probe.argv, now: () => 2_000 }, first.home);
    expect(next.read().list).toContain("claude-fable-5-2[1m]");
    expect(probe.asked().length).toBe(1);
  });

  test("stays when a new process's ask fails", async () => {
    const probe = await fakeProbe(ROWS);
    const first = await harness({ modelsProbe: probe.argv, now: () => 1_000 });
    await first.ready();
    probe.answer(undefined);
    const next = await harness({ modelsProbe: probe.argv, now: () => 1_000 + CLAUDE_LIST_CACHE_MS }, first.home);
    expect((await next.ready()).list).toContain("claude-fable-5-2[1m]");
    await readUntil(next.read, () => probe.asked().length === 2);
    expect(next.read().list).toContain("claude-fable-5-2[1m]");
  });

  test("is not another command's", async () => {
    const probe = await fakeProbe(ROWS);
    const claude = await harness({ modelsProbe: probe.argv });
    await claude.ready();
    expect(claude.read({ command: "/opt/claude" })).toEqual(CLAUDE_MODELS);
    expect(await claude.ready({ command: "/opt/claude" })).not.toEqual(CLAUDE_MODELS);
    expect(probe.asked().length).toBe(2);
  });

  /** Runs a process that reads the models once, and returns what it printed. */
  async function shortCommand(how: "read" | "ready", home: string, probe: Probe): Promise<unknown> {
    const child = Bun.spawn([process.execPath, SHORT_COMMAND, how, home, ...probe.argv], {
      stdout: "pipe",
      stderr: "inherit",
    });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    expect(code).toBe(0);
    return JSON.parse(out);
  }

  test("a command that only reads ends while claude is still asked, and the answer is kept", async () => {
    const probe = await fakeProbe(ROWS);
    const home = await tempRoot();
    writeFileSync(join(probe.dir, "hold"), "");
    try {
      // The probe is held until after the command has ended.
      expect(await shortCommand("read", home, probe)).toEqual(ALIASES);
      expect(existsSync(claudeModelListPath(home))).toBe(false);
    } finally {
      writeFileSync(join(probe.dir, "release"), "");
    }
    while (!existsSync(claudeModelListPath(home))) await Bun.sleep(5);
  });

  test("a command that waits for the first list gets it before it ends", async () => {
    const probe = await fakeProbe(ROWS);
    expect(await shortCommand("ready", await tempRoot(), probe)).toEqual([...ALIASES, "claude-fable-5-2[1m]"]);
  });
});

describe("the program that lists claude's models", () => {
  /** An executable claude stand-in, as the `command` setting names one. */
  async function fakeClaude(): Promise<string> {
    const path = join(await tempRoot(), "claude");
    writeFileSync(path, readFileSync(FAKE_CLAUDE));
    chmodSync(path, 0o755);
    return path;
  }

  test("reads the Agent SDK's answer from the user's claude", async () => {
    process.env["FAKE_CLAUDE_MODELS"] = JSON.stringify(
      ROWS.map((row) => ({ ...row, displayName: "A model", description: "A model" })),
    );
    const models = await (await harness({})).ready({ command: await fakeClaude() });
    expect(models.list).toEqual([...ALIASES, "claude-fable-5-2[1m]"]);
    expect(names(models)[0]).toBe("Claude Opus 6.1");
  });

  test("an answer with no model is not kept, and counts as a failed ask", async () => {
    process.env["FAKE_CLAUDE_MODELS"] = "[]";
    const claude = await harness({ now: () => 1_000 });
    const command = await fakeClaude();
    expect(await claude.ready({ command })).toEqual(CLAUDE_MODELS);
    expect(existsSync(claudeModelListPath(claude.home))).toBe(false);
    const failed = join(dirname(claudeModelListPath(claude.home)), "model-list-failed.json");
    expect(JSON.parse(readFileSync(failed, "utf8"))).toEqual({ at: 1_000, command });
  });

  test.each([
    ["exits with an error", "#!/bin/sh\nexit 1\n"],
    ["is not there", undefined],
  ])("a probe that outlives its command records its own failure when claude %s", async (_what, script) => {
    const home = await tempRoot();
    const command = join(await tempRoot(), "claude");
    if (script !== undefined) {
      writeFileSync(command, script);
      chmodSync(command, 0o755);
    }
    const probe = Bun.spawn(
      [...CLAUDE_MODELS_PROBE, "--timeout-ms", "10000", "--at", "7", "--out", claudeModelListPath(home), command],
      { stdout: "ignore", stderr: "ignore" },
    );
    expect(await probe.exited).toBe(1);
    const failed = join(dirname(claudeModelListPath(home)), "model-list-failed.json");
    expect(JSON.parse(readFileSync(failed, "utf8"))).toEqual({ at: 7, command });
  });

  test("a claude that is not there leaves the table", async () => {
    const root = await tempRoot();
    expect(await (await harness({})).ready({ command: join(root, "claude") })).toEqual(CLAUDE_MODELS);
  });

  test("a claude that never answers is given up on, and ended", async () => {
    const root = await tempRoot();
    const command = join(root, "claude");
    const pidFile = join(root, "pid");
    writeFileSync(command, `#!/bin/sh\necho $$ > ${JSON.stringify(pidFile)}\nexec sleep 60\n`);
    chmodSync(command, 0o755);
    expect(await (await harness({ modelsTimeoutMs: 1_000 })).ready({ command })).toEqual(CLAUDE_MODELS);
    const pid = Number(readFileSync(pidFile, "utf8"));
    while (isAlive(pid)) await Bun.sleep(5);
  });
});
