import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SERVE_STOP_FILE,
  clearServeStopRequest,
  readServeStopRequest,
  requestNames,
  serveHomeToken,
  servePipeAnswers,
  servePipePath,
  serveRequestAction,
  serveStopRequestPath,
  startServePresence,
  watchServeStopRequest,
  writeServeStopRequest,
  type PipeHost,
  type PipeServer,
} from "../../src/platform/index.ts";

const directories: string[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "operad-presence-")));
  directories.push(path);
  return path;
}

class FakePipes implements PipeHost {
  readonly listening = new Map<string, () => void>();
  readonly opened: string[] = [];

  listen(name: string, onConnection: () => void): Promise<PipeServer> {
    if (this.listening.has(name)) return Promise.reject(new Error("in use"));
    this.listening.set(name, onConnection);
    return Promise.resolve({
      close: () => {
        this.listening.delete(name);
      },
    });
  }

  answers(name: string, _timeoutMs: number): Promise<boolean> {
    this.opened.push(name);
    const connection = this.listening.get(name);
    if (connection === undefined) return Promise.resolve(false);
    connection();
    return Promise.resolve(true);
  }
}

describe("the pipe that proves a serve is alive", () => {
  test("a home and a pid name one pipe, and the same real path names the same one", () => {
    const home = directory();
    const alias = join(home, ".");
    const one = servePipePath(home, 41);
    expect(one).toBe(servePipePath(alias, 41));
    expect(one).not.toBe(servePipePath(home, 42));
    expect(one).not.toBe(servePipePath(directory(), 41));
    expect(one).toStartWith("\\\\.\\pipe\\operad-serve-");
    expect(serveHomeToken(home)).toHaveLength(16);
  });

  test("a listener answers its own pipe and stops answering when it closes", async () => {
    const home = directory();
    const host = new FakePipes();
    let connections = 0;
    const presence = await startServePresence({
      home,
      pid: 71,
      platform: "win32",
      host,
      onConnection: () => {
        connections += 1;
      },
    });
    expect(presence.path).toBe(servePipePath(home, 71));
    expect(
      await servePipeAnswers({ home, pid: 71, platform: "win32", host }),
    ).toBe(true);
    expect(connections).toBe(1);
    expect(
      await servePipeAnswers({ home, pid: 72, platform: "win32", host }),
    ).toBe(false);
    presence.close();
    expect(
      await servePipeAnswers({ home, pid: 71, platform: "win32", host }),
    ).toBe(false);
  });

  test.skipIf(process.platform !== "win32")(
    "the real named pipe of this home answers while it listens",
    async () => {
      const home = directory();
      const presence = await startServePresence({ home, pid: process.pid });
      expect(await servePipeAnswers({ home, pid: process.pid })).toBe(true);
      presence.close();
      expect(await servePipeAnswers({ home, pid: process.pid })).toBe(false);
    },
  );

  test("a name the system refuses rejects, so the process does not start", async () => {
    const home = directory();
    const host = new FakePipes();
    await startServePresence({ home, pid: 81, platform: "win32", host });
    await expect(
      startServePresence({ home, pid: 81, platform: "win32", host }),
    ).rejects.toThrow("in use");
  });
});

describe("the stop request file", () => {
  test("is written whole and names each pid once, in order", () => {
    const home = directory();
    expect(readServeStopRequest(home)).toBeUndefined();
    writeServeStopRequest(home, [9, 4, 9]);
    expect(serveStopRequestPath(home)).toBe(join(home, SERVE_STOP_FILE));
    expect(readServeStopRequest(home)).toEqual([4, 9]);
    expect(requestNames(readServeStopRequest(home), 4)).toBe(true);
    expect(requestNames(readServeStopRequest(home), 5)).toBe(false);
    clearServeStopRequest(home);
    expect(readServeStopRequest(home)).toBeUndefined();
  });

  test("a broken or foreign file names nobody", () => {
    const home = directory();
    writeFileSync(serveStopRequestPath(home), "{");
    expect(readServeStopRequest(home)).toBeUndefined();
    writeFileSync(serveStopRequestPath(home), JSON.stringify({ pids: [0, "x"] }));
    expect(readServeStopRequest(home)).toBeUndefined();
  });

  test("a serve stops for its own or its supervisor's request, and removes a foreign one", () => {
    expect(serveRequestAction([8], 8, 9)).toBe("stop");
    expect(serveRequestAction([9], 8, 9)).toBe("stop");
    expect(serveRequestAction([7], 8, 9)).toBe("remove");
    expect(serveRequestAction(undefined, 8, 9)).toBe("remove");
  });

  test("a fallback read sees a request the watch missed, and a reissued one", () => {
    const home = directory();
    writeServeStopRequest(home, [12]);
    const seen: number[][] = [];
    let tick: (() => void) | undefined;
    let period: number | undefined;
    const stop = watchServeStopRequest(
      home,
      (pids) => seen.push([...pids]),
      {
        watch: () => () => undefined,
        repeat: (ms, callback) => {
          period = ms;
          tick = callback;
          return () => {
            tick = undefined;
          };
        },
        pollMs: 40,
      },
    );
    expect(period).toBe(40);
    expect(seen).toEqual([[12]]);
    // Removed by a stop that finished, then written again with the same pids:
    // a stop the watch never saw is still acted on.
    clearServeStopRequest(home);
    tick?.();
    writeServeStopRequest(home, [12]);
    tick?.();
    expect(seen).toEqual([[12], [12]]);
    stop();
    expect(tick).toBeUndefined();
  });

  test("a watcher looks once at start and again when the request changes", () => {
    const home = directory();
    writeServeStopRequest(home, [12]);
    const seen: number[][] = [];
    let changed: ((name: string | null) => void) | undefined;
    const stop = watchServeStopRequest(
      home,
      (pids) => seen.push([...pids]),
      {
        watch: (_directory, onChange) => {
          changed = onChange;
          return () => {
            changed = undefined;
          };
        },
      },
    );
    expect(seen).toEqual([[12]]);
    writeServeStopRequest(home, [12, 13]);
    changed?.(SERVE_STOP_FILE);
    expect(seen).toEqual([[12], [12, 13]]);
    // The same request read again is not a new one.
    changed?.(SERVE_STOP_FILE);
    expect(seen).toEqual([[12], [12, 13]]);
    stop();
    expect(changed).toBeUndefined();
  });
});
