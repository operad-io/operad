/** How a test reads a `serve` that it expects to reload. */
import { diffFingerprints, fingerprintCode } from "@operad-io/engine";
import type { CodeSnapshot } from "../src/code-reload.ts";

/**
 * The address a serve prints after a reload that took up a settings change. The
 * line names every changed label in sorted order, so `settings` may follow
 * others ("cli, settings: ...").
 */
export const ADDRESS_AFTER_SETTINGS_RELOAD =
  /^reloading: (?:[^:\n]*, )?settings[,:][\s\S]*?^http (\S+)\n/m;

/**
 * True when code on disk differs from the snapshot. Settings files do not
 * count: the test writes those itself.
 */
export function codeChangedSince(snapshot: CodeSnapshot): boolean {
  const now = fingerprintCode(snapshot.roots, snapshot.cache);
  const change = diffFingerprints(snapshot.baseline, now);
  return change?.labels.some((label) => label !== "settings") ?? false;
}

/**
 * Reads everything a started serve writes. A wait ends with the line it waits
 * for, or fails as soon as serve says that line will not come. A serve that
 * kept a change tries it again once a code file changes, so after a change from
 * outside the test (`changedOutside`) the wait goes on.
 */
export function watchServe(
  child: {
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
  },
  changedOutside: () => boolean,
) {
  let out = "";
  let err = "";
  let ended = false;
  let wrote = Promise.withResolvers<void>();
  const signal = (): void => {
    wrote.resolve();
    wrote = Promise.withResolvers<void>();
  };
  const collect = async (stream: ReadableStream<Uint8Array>, add: (text: string) => void) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      add(decoder.decode(chunk, { stream: true }));
      signal();
    }
  };
  void Promise.all([
    collect(child.stdout, (text) => (out += text)),
    collect(child.stderr, (text) => (err += text)),
  ]).then(() => {
    ended = true;
    signal();
  });
  const output = (): string => `serve stdout:\n${out}serve stderr:\n${err}`;
  return {
    output,
    /** Waits until stdout matches `pattern`, and returns the address it captured. */
    async until(pattern: RegExp): Promise<string> {
      for (;;) {
        const url = pattern.exec(out)?.[1];
        if (url !== undefined) return url;
        if (err.includes("the old code keeps running") && !changedOutside()) {
          throw new Error(`serve did not reload\n${output()}`);
        }
        if (ended) throw new Error(`serve ended\n${output()}`);
        await wrote.promise;
      }
    },
  };
}
