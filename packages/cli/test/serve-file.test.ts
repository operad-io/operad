import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";
import { waitForServeFile } from "./serve-file.ts";

afterAll(cleanupTempRoots);

const running = { exitCode: null, signalCode: null };

/** A clock that moves one step at each look, so a wait that misses an exit still ends. */
function ticking(): () => number {
  let at = 0;
  return () => ++at;
}

describe("waiting for a file serve writes", () => {
  test("ends when the file is written", async () => {
    const path = join(await tempRoot(), "install.log");
    const waited = waitForServeFile(path, running, 1, () => 0);
    writeFileSync(path, "done\n");
    await waited;
  });

  test("finds a file that is there after serve ended and the time passed", async () => {
    const path = join(await tempRoot(), "install.log");
    writeFileSync(path, "done\n");
    await waitForServeFile(path, { exitCode: 1, signalCode: null }, 0, () => 1);
  });

  test("throws once serve has exited without writing it", async () => {
    const path = join(await tempRoot(), "install.log");
    const serve = Bun.spawn({ cmd: [process.execPath, "-e", "process.exit(3)"] });
    await serve.exited;
    await expect(waitForServeFile(path, serve, 10, ticking())).rejects.toThrow(`serve ended (3) and wrote no ${path}`);
  });

  test("throws once a signal has ended serve", async () => {
    const path = join(await tempRoot(), "install.log");
    const serve = Bun.spawn({ cmd: [process.execPath, "-e", "setInterval(() => {}, 1000)"] });
    serve.kill("SIGKILL");
    await serve.exited;
    await expect(waitForServeFile(path, serve, 10, ticking())).rejects.toThrow("serve ended (SIGKILL)");
  });

  test("throws once the deadline is past while serve still runs", async () => {
    const path = join(await tempRoot(), "install.log");
    let at = 0;
    // It reports an exit long after the deadline, so a wait that misses the deadline still ends.
    const serve = {
      get exitCode() {
        return at > 10 ? 0 : null;
      },
      signalCode: null,
    };
    await expect(waitForServeFile(path, serve, 2, () => ++at)).rejects.toThrow(`timed out waiting for ${path}`);
    expect(at).toBe(3);
  });
});
