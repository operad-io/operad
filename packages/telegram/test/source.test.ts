/** The long poll stops only after the read in flight has returned. */

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceContext } from "@operad-io/engine";
import { TelegramSource, type BotApi, type TelegramUpdate } from "../src/index.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("stop waits for the read in flight, so no old loop writes its offset after a new source", async () => {
  const home = mkdtempSync(join(tmpdir(), "telegram-source-"));
  roots.push(home);
  let release: ((updates: readonly TelegramUpdate[]) => void) | undefined;
  let opened: (() => void) | undefined;
  const called = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const api = {
    getUpdates: () =>
      new Promise<readonly TelegramUpdate[]>((resolve) => {
        release = resolve;
        opened?.();
      }),
  } as unknown as BotApi;
  const ctx = {
    home,
    settings: {},
    signal: new AbortController().signal,
    clock: () => 0,
    logger: { write: async () => undefined },
  } as unknown as SourceContext;
  const source = new TelegramSource(ctx, { api, wait: async () => undefined }).start();
  await called;

  let stopped = false;
  const stopping = Promise.resolve(source.stop()).then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  release?.([]);
  await stopping;
  expect(stopped).toBe(true);
});
