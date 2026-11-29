/**
 * When the kept model list is asked for again before its age says so (ADR 0023
 * D4): it is empty, or pi's credentials changed after it was asked for.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MemoryPluginStore, PluginRegistry } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot, waitForFile } from "../../process/test/support.ts";
import { createPiHarnessPlugin } from "../src/index.ts";
import { PI_LIST_RETRY_MS, piModelListPath, refreshPiModelList } from "../src/model-list.ts";

afterAll(cleanupTempRoots);

/** A fake clock in the present, so a file's real time can be set around it. */
const NOW = 1_800_000_000_000;

const CATALOGUE_BODY = [
  "cat <<'EOT'",
  "provider      model        context  max-out  thinking  images",
  "openai-codex  gpt-6.2-sol  400K     128K     yes       yes",
  "EOT",
].join("\n");

const CATALOGUE = ["openai-codex/gpt-6.2-sol"];

interface Env {
  readonly root: string;
  readonly fake: string;
  readonly asked: string;
}

/** A fake pi: a shell script that records each ask and then runs `body`. */
async function fakePi(body: string): Promise<Env> {
  const root = await tempRoot();
  const fake = join(root, "pi");
  const asked = join(root, "asked");
  writeFileSync(fake, `#!/bin/sh\necho x >> "${asked}"\n${body}\n`);
  chmodSync(fake, 0o755);
  return { root, fake, asked };
}

/** Writes the list a previous process kept under the operad home. */
function writeKept(env: Env, list: readonly string[], at: number): void {
  const path = piModelListPath(env.root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ at, list }));
}

function writeAuth(env: Env, changedAt: number): void {
  const path = join(env.root, "auth.json");
  writeFileSync(path, "{}");
  utimesSync(path, changedAt / 1000, changedAt / 1000);
}

function askedTimes(env: Env): number {
  return existsSync(env.asked) ? readFileSync(env.asked, "utf8").trim().split("\n").length : 0;
}

function registryFor(env: Env, now: () => number): PluginRegistry {
  const plugin = createPiHarnessPlugin({
    piSettingsPath: join(env.root, "pi-settings.json"),
    // pi's own folder, so no test reaches the user's.
    piAgentDir: env.root,
    now,
  });
  return new PluginRegistry([plugin], {
    home: env.root,
    cwd: env.root,
    store: new MemoryPluginStore({ root: join(env.root, "store") }),
    settings: {
      pi: { command: env.fake, authPath: join(env.root, "auth.json"), modelsPath: join(env.root, "models.json") },
    },
    onLog: () => undefined,
  });
}

describe("the kept model list", () => {
  test("is asked again when the credentials changed after it, and a waiting reader gets the new one", async () => {
    const env = await fakePi(CATALOGUE_BODY);
    writeKept(env, ["kept/one"], NOW);
    writeAuth(env, NOW + 5_000);
    const registry = registryFor(env, () => NOW + 10_000);
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(CATALOGUE);
    // The new list is later than the credentials, so it stays.
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(CATALOGUE);
    expect(askedTimes(env)).toBe(1);
  });

  test("after changed credentials, a reader that does not wait starts the refresh", async () => {
    const env = await fakePi(`: > "$(dirname "$0")/started"\n${CATALOGUE_BODY}`);
    writeKept(env, ["kept/one"], NOW);
    writeAuth(env, NOW + 5_000);
    const registry = registryFor(env, () => NOW + 10_000);
    expect(registry.loadedModels().pi?.list).toEqual(["kept/one"]);
    await waitForFile(join(env.root, "started"));
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(CATALOGUE);
    expect(askedTimes(env)).toBe(1);
  });

  test("a reader after a sign-in does not take the answer to an older question", async () => {
    // The first ask answers only once released, with the list from before the sign-in.
    const env = await fakePi(
      [
        'dir="$(dirname "$0")"',
        'if [ "$(wc -l < "$dir/asked")" -eq 1 ]; then',
        '  while [ ! -f "$dir/release" ]; do sleep 0.01; done',
        "  printf 'provider model\\nold one\\n'",
        "  exit 0",
        "fi",
        CATALOGUE_BODY,
      ].join("\n"),
    );
    writeAuth(env, NOW - 5_000);
    let now = NOW;
    const registry = registryFor(env, () => now);
    const before = registry.loadedModelsReady();
    await waitForFile(env.asked);
    writeAuth(env, NOW + 5_000);
    now = NOW + 10_000;
    const after = registry.loadedModelsReady();
    writeFileSync(join(env.root, "release"), "");
    expect((await before).pi?.list).toEqual(["old/one"]);
    expect((await after).pi?.list).toEqual(CATALOGUE);
    expect(askedTimes(env)).toBe(2);
  });

  test("once an ask made after a sign-in failed, its rows answer a new process at once", async () => {
    // The first ask fails; a later one answers only once released.
    const env = await fakePi(
      [
        'dir="$(dirname "$0")"',
        'if [ "$(wc -l < "$dir/asked")" -eq 1 ]; then exit 3; fi',
        'while [ ! -f "$dir/release" ]; do sleep 0.01; done',
        CATALOGUE_BODY,
      ].join("\n"),
    );
    writeKept(env, ["kept/one"], NOW);
    writeAuth(env, NOW + 5_000);
    let now = NOW + 10_000;
    const registry = registryFor(env, () => now);
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(["kept/one"]);
    // Past the retry time this process remembers no more than a new one does.
    now += PI_LIST_RETRY_MS;
    try {
      expect((await registry.loadedModelsReady()).pi?.list).toEqual(["kept/one"]);
    } finally {
      writeFileSync(join(env.root, "release"), "");
    }
    await refreshPiModelList({ home: env.root, command: env.fake, now: () => now });
    expect(registry.loadedModels().pi?.list).toEqual(CATALOGUE);
    expect(askedTimes(env)).toBe(2);
  });

  test("a sign-in after a failed ask makes a waiting reader wait for the next one", async () => {
    const env = await fakePi(
      ['if [ "$(wc -l < "$(dirname "$0")/asked")" -eq 1 ]; then exit 3; fi', CATALOGUE_BODY].join("\n"),
    );
    writeKept(env, ["kept/one"], NOW);
    writeAuth(env, NOW + 5_000);
    let now = NOW + 10_000;
    const registry = registryFor(env, () => now);
    await registry.loadedModelsReady();
    now += PI_LIST_RETRY_MS;
    writeAuth(env, now - 1);
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(CATALOGUE);
  });

  test("stays when the credentials are older than it", async () => {
    const env = await fakePi(CATALOGUE_BODY);
    writeKept(env, ["kept/one"], NOW);
    writeAuth(env, NOW - 5_000);
    const registry = registryFor(env, () => NOW + 10_000);
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(["kept/one"]);
    expect(askedTimes(env)).toBe(0);
  });

  test("is as old as the question, so a sign-in made while pi answers outdates it", async () => {
    // pi's answer is slow enough for a sign-in: the file gets a later time.
    const env = await fakePi(`touch -t 203001010000 "$(dirname "$0")/auth.json"\n${CATALOGUE_BODY}`);
    writeAuth(env, NOW - 5_000);
    // 2030-01-01 lies between the question's time and the time of the answer.
    const before = new Date(2029, 11, 31).getTime();
    const after = new Date(2030, 0, 2).getTime();
    const registry = registryFor(env, () => (askedTimes(env) === 0 ? before : after));
    await registry.loadedModelsReady();
    await registry.loadedModelsReady();
    expect(askedTimes(env)).toBe(2);
  });

  test("an empty one is asked again on the next read", async () => {
    const env = await fakePi(CATALOGUE_BODY);
    writeKept(env, [], NOW);
    const registry = registryFor(env, () => NOW + 1);
    expect((await registry.loadedModelsReady()).pi?.list).toEqual(CATALOGUE);
    expect(askedTimes(env)).toBe(1);
  });

  test("an empty answer is asked again only after the retry time", async () => {
    const env = await fakePi("true");
    let now = NOW;
    const registry = registryFor(env, () => now);
    await registry.loadedModelsReady();
    now += PI_LIST_RETRY_MS - 1;
    await registry.loadedModelsReady();
    expect(askedTimes(env)).toBe(1);
    now += 1;
    await registry.loadedModelsReady();
    expect(askedTimes(env)).toBe(2);
  });
});
