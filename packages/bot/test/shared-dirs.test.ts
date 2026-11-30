import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { openChat } from "../src/index.ts";
import { readBots, resolveBot } from "../src/bot.ts";
import { proposeSettings } from "../src/proposals.ts";
import { cleanupRoots, rig, writeBotConfig } from "./support.ts";

afterEach(cleanupRoots);

type Rig = Awaited<ReturnType<typeof rig>>;

async function problem(r: Rig, bot: string): Promise<unknown> {
  return (await r.store.get("bot", bot))?.data.problem;
}

function resolving(r: Rig, bot: string): () => unknown {
  return () => resolveBot(r.home, bot, readBots(r.home)[bot] ?? {});
}

/** A rig whose config names directories under the rig's own root. */
async function configured(bots: (root: string) => Record<string, unknown>) {
  const first = await rig();
  return rig(bots(first.root), undefined, undefined, [], { root: first.root });
}

describe("bots with directories of their own", () => {
  test("a bot whose directory holds another bot's is refused at load, and so is the other one", async () => {
    const r = await configured((root) => ({
      outer: { cwd: join(root, "work") },
      inner: { cwd: join(root, "work", "inner") },
      apart: { cwd: join(root, "workshop") },
    }));
    const message = (name: string, other: string) =>
      new RegExp(`bot "${name}": its working directory .* of bot "${other}" are the same or one holds the other`);
    expect(await problem(r, "outer")).toMatch(message("outer", "inner"));
    expect(await problem(r, "inner")).toMatch(message("inner", "outer"));
    expect(await problem(r, "apart")).toBeUndefined();
    expect(await problem(r, "default")).toBeUndefined();
    await expect(
      openChat({ store: r.store, home: r.home, settings: {}, harnesses: ["claude"], bot: "outer", cause: "test" }),
    ).rejects.toThrow(message("outer", "inner"));
  });

  test("two bots with one directory are refused, a link to it included", async () => {
    const r = await rig();
    const shared = join(r.root, "shared");
    mkdirSync(shared, { recursive: true });
    symlinkSync(shared, join(r.root, "link"));
    writeBotConfig(r.home, { a: { cwd: shared }, b: { cwd: join(r.root, "link") } });
    expect(resolving(r, "a")).toThrow('of bot "b" are the same');
    expect(resolving(r, "b")).toThrow('of bot "a" are the same');
  });

  test("a bot whose directory holds every bot's is refused with the default one", async () => {
    const r = await rig();
    writeBotConfig(r.home, { all: { cwd: join(r.home, "bot") } });
    expect(resolving(r, "all")).toThrow('of bot "default"');
    expect(resolving(r, "default")).toThrow('of bot "all"');
  });

  test("a settings change that would share a directory is refused when proposed", async () => {
    const r = await rig({ a: {}, b: {} });
    await expect(proposeSettings(r.store, r.home, "b", { cwd: join(r.home, "bot", "a", "sub") })).rejects.toThrow(
      'of bot "a"',
    );
    await expect(proposeSettings(r.store, r.home, "b", { cwd: join(r.root, "own") })).resolves.toBeString();
  });
});
