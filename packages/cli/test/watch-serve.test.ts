import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeChange, fingerprintCode, newHashCache } from "@operad-io/engine";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { ADDRESS_AFTER_SETTINGS_RELOAD, codeChangedSince, watchServe } from "./watch-serve.ts";

afterAll(cleanupTempRoots);

/** The two streams of a serve, written by the test. */
function fakeServe() {
  const open = () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (made) => {
        controller = made;
      },
    });
    return {
      stream,
      write: (text: string) => controller?.enqueue(new TextEncoder().encode(text)),
      close: () => controller?.close(),
    };
  };
  const out = open();
  const err = open();
  return {
    child: { stdout: out.stream, stderr: err.stream },
    out: out.write,
    err: err.write,
    end: () => {
      out.close();
      err.close();
    },
  };
}

const KEPT = "operad: code changed (settings: a.json) but does not load; the old code keeps running: x\n";

describe("the address after a settings reload", () => {
  const reloadFor = (...labels: string[]): string =>
    `http old\nreloading: ${describeChange({ labels, files: ["a.ts"] })}\nhttp new\n`;

  test("is found wherever settings stands among the changed labels", () => {
    for (const labels of [
      ["settings"],
      ["cli", "settings"],
      ["engine", "plugin webtest", "settings"],
      ["settings", "zeta"],
    ]) {
      expect(ADDRESS_AFTER_SETTINGS_RELOAD.exec(reloadFor(...labels))?.[1]).toBe("new");
    }
  });

  test("is not taken from a reload that only names a file after settings", () => {
    const other = "reloading: cli: src/settings, settings: x\nhttp new\n";
    expect(ADDRESS_AFTER_SETTINGS_RELOAD.test(other)).toBe(false);
  });
});

describe("watching a serve", () => {
  test("fails as soon as serve keeps a change and no code changed outside", async () => {
    const serve = fakeServe();
    const waiting = watchServe(serve.child, () => false).until(ADDRESS_AFTER_SETTINGS_RELOAD);
    serve.err(KEPT);
    await expect(waiting).rejects.toThrow("serve did not reload");
  });

  test("waits for the next try when code changed outside the test", async () => {
    const serve = fakeServe();
    const asked = Promise.withResolvers<void>();
    const waiting = watchServe(serve.child, () => {
      asked.resolve();
      return true;
    }).until(ADDRESS_AFTER_SETTINGS_RELOAD);
    serve.err(KEPT);
    // A wait that fails never asks; its failure must end this test too.
    await Promise.race([asked.promise, waiting]);
    serve.out("reloading: engine, settings: a.ts\nhttp new\n");
    expect(await waiting).toBe("new");
  });

  test("fails when serve ends", async () => {
    const serve = fakeServe();
    const waiting = watchServe(serve.child, () => true).until(ADDRESS_AFTER_SETTINGS_RELOAD);
    serve.err(KEPT);
    serve.end();
    await expect(waiting).rejects.toThrow("serve ended");
  });
});

describe("code changed since a snapshot", () => {
  test("counts code files, not settings files", async () => {
    const root = await tempRoot();
    const code = join(root, "code");
    const config = join(root, "config.json");
    mkdirSync(code);
    writeFileSync(join(code, "a.ts"), "1");
    writeFileSync(config, "1");
    const roots = [
      { label: "engine", path: code },
      { label: "settings", path: config },
    ];
    const cache = newHashCache();
    const snapshot = { roots, cache, baseline: fingerprintCode(roots, cache) };

    expect(codeChangedSince(snapshot)).toBe(false);
    writeFileSync(config, "22");
    expect(codeChangedSince(snapshot)).toBe(false);
    writeFileSync(join(code, "a.ts"), "22");
    expect(codeChangedSince(snapshot)).toBe(true);
  });
});
