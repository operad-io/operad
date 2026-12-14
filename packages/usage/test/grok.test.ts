/**
 * Grok: `grok usage --json` becomes the plan and its one window, and every
 * failure — signed out, a team's own metering, a service too old, no answer at
 * all — is one `unknown` row with a reason and no numbers.
 */

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup } from "@operad-io/engine/testing";
import {
  SOURCES,
  parseGrokUsage,
  type Snapshot,
  type SourceEnv,
} from "../src/index.ts";
import { grok } from "../src/sources/grok.ts";

const fakes = join(import.meta.dir, "fakes");
const scratch = mkdtempSync(join(tmpdir(), "usage-grok-test-"));

afterAll(async () => {
  rmSync(scratch, { recursive: true, force: true });
  await cleanup();
});

function envWith(overrides: Partial<SourceEnv> = {}): SourceEnv {
  return {
    agyCommand: join(scratch, "missing"),
    codexCommand: join(scratch, "missing"),
    grokCommand: join(fakes, "grok"),
    claudeCommand: join(scratch, "missing"),
    claudeSdkHome: undefined,
    piAuthFile: join(scratch, "auth.json"),
    opencodeGoUrl: "https://example.invalid/usage",
    fetch: (() => Promise.reject(new Error("no network in a test"))) as unknown as typeof fetch,
    timeoutMs: 10_000,
    ...overrides,
  };
}

test("the plugin reads Grok among its subscriptions", () => {
  expect(SOURCES.find((source) => source.id === "grok")?.title).toBe("Grok");
});

test("grok usage becomes the plan and one weekly window", async () => {
  const snapshot = await grok.read(envWith());
  expect(snapshot).toEqual({
    plan: "Premium",
    windows: [{ label: "7d", usedPercent: 6, resetsAt: Date.parse("2026-12-17T04:24:25Z") }],
  });
  // The pay-as-you-go figure has no place in the model and is left out.
  expect(snapshot.windows).toHaveLength(1);
});

test("the Grok title names the plan the answer gives, and nothing more", () => {
  expect(grok.titleOf?.(parseGrokUsage(`{"status":"ok","plan":"Premium","period":"weekly","usedPercent":0}`))).toBe(
    "Grok Premium",
  );
  expect(grok.titleOf?.({ windows: [] })).toBe("Grok");
});

test("a period becomes the reply's label, and an unknown one keeps its own words", () => {
  const one = (period: string): Snapshot =>
    parseGrokUsage(`{"status":"ok","plan":"Premium","period":"${period}","usedPercent":1}`);
  expect(one("weekly").windows[0]?.label).toBe("7d");
  expect(one("daily").windows[0]?.label).toBe("1d");
  expect(one("monthly").windows[0]?.label).toBe("30d");
  expect(one("five-hour").windows[0]?.label).toBe("5h");
  expect(one("per release").windows[0]?.label).toBe("per release");
});

test("an answer without a reset keeps its window and leaves the reset out", () => {
  expect(parseGrokUsage(`{"status":"ok","period":"weekly","usedPercent":20,"resetsAt":null}`)).toEqual({
    windows: [{ label: "7d", usedPercent: 20 }],
  });
});

test("a signed-out grok gives its first error line and no numbers", async () => {
  const snapshot = await grok.read(envWith({ grokCommand: join(fakes, "grok-signed-out") }));
  expect(snapshot).toEqual({ windows: [], error: "grok usage: not signed in; run grok login" });
});

test("a team-managed plan says it has no limits to read, and gives no numbers", async () => {
  const snapshot = await grok.read(envWith({ grokCommand: join(fakes, "grok-team") }));
  expect(snapshot).toEqual({ windows: [], error: "grok usage printed no limits; is grok signed in?" });
});

test("text that is not an allowance, and a status other than ok, give no numbers", () => {
  const failures = [
    parseGrokUsage("not json at all"),
    parseGrokUsage("[]"),
    parseGrokUsage(`{"status":"error","plan":"Premium","period":"weekly","usedPercent":3}`),
    parseGrokUsage(`{"status":"ok","plan":"Premium","period":"weekly"}`),
    parseGrokUsage(`{"status":"ok","plan":"Premium","period":"","usedPercent":3}`),
  ];
  expect(failures.map((snapshot) => snapshot.error)).toEqual([
    "grok usage printed no limits; is grok signed in?",
    "grok usage printed no limits; is grok signed in?",
    "grok usage printed no limits; is grok signed in?",
    "grok gave usage in a shape this plugin does not know",
    "grok gave usage in a shape this plugin does not know",
  ]);
  expect(failures.every((snapshot) => snapshot.windows.length === 0)).toBe(true);
});

test("a reply that read only part of the plan gives its reason and no numbers", () => {
  const partial = (failure: string): Snapshot =>
    parseGrokUsage(
      `{"status":"ok","plan":"Premium","period":"weekly","usedPercent":3,"partialFailure":${failure}}`,
    );
  const reason = "grok gave only part of the plan's usage";
  expect(partial(`"the plan read timed out"`)).toEqual({ windows: [], error: reason });
  expect(partial(`{"why":"no answer"}`)).toEqual({ windows: [], error: reason });
  // The reading a whole answer gives is untouched by the field, present and null.
  expect(partial("null").windows).toHaveLength(1);
});

test("a grok that never answers is stopped and the reading says so", async () => {
  const started = Date.now();
  const snapshot = await grok.read(envWith({ grokCommand: join(fakes, "grok-stuck"), timeoutMs: 300 }));
  expect(snapshot).toEqual({ windows: [], error: "grok usage: the command took too long" });
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("a grok that is not on the machine is not a subscription", async () => {
  expect(await grok.available(envWith({ grokCommand: join(fakes, "missing") }))).toBe(false);
  expect(await grok.available(envWith())).toBe(true);
});
