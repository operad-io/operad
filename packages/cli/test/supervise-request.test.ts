import { describe, expect, test } from "bun:test";
import {
  RELOAD_EXIT,
  superviseServe,
  type SupervisedChild,
  type SupervisorSignals,
} from "../src/code-reload.ts";

function deferred(): { promise: Promise<number>; resolve: (code: number) => void } {
  let resolve: (code: number) => void = () => undefined;
  const promise = new Promise<number>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("a supervisor and the stop request file", () => {
  test("a request naming the supervisor starts no further serve and waits for the one it has", async () => {
    const child = deferred();
    let spawned = 0;
    let request: ((pids: readonly number[]) => void) | undefined;
    let released = false;
    const result = superviseServe(
      undefined,
      () => undefined,
      {
        home: "/tmp/home",
        platform: "win32",
        spawn: (): SupervisedChild => {
          spawned += 1;
          // A second start would end at once, so a broken supervisor returns
          // instead of reloading for ever.
          return {
            exited: spawned === 1 ? child.promise : Promise.resolve(0),
            kill: () => undefined,
          };
        },
        watchStopRequest: (_home, onRequest) => {
          request = onRequest;
          return () => {
            released = true;
          };
        },
      },
    );
    // The first serve is running; the request reaches the supervisor, then the
    // serve stops for new code. The supervisor waits it out and starts nothing.
    while (request === undefined) await Promise.resolve();
    request?.([process.pid]);
    child.resolve(RELOAD_EXIT);
    expect(await result).toBe(0);
    expect(spawned).toBe(1);
    expect(released).toBe(true);
  });

  test("a request that names another process does not stop the next serve", async () => {
    const first = deferred();
    const second = deferred();
    let spawned = 0;
    let request: ((pids: readonly number[]) => void) | undefined;
    const result = superviseServe(
      undefined,
      () => undefined,
      {
        home: "/tmp/home",
        platform: "win32",
        spawn: (): SupervisedChild => {
          spawned += 1;
          return { exited: spawned === 1 ? first.promise : second.promise, kill: () => undefined };
        },
        watchStopRequest: (_home, onRequest) => {
          request = onRequest;
          return () => undefined;
        },
      },
    );
    while (request === undefined) await Promise.resolve();
    request?.([999_999]);
    first.resolve(RELOAD_EXIT);
    while (spawned < 2) await Promise.resolve();
    second.resolve(0);
    expect(await result).toBe(0);
    expect(spawned).toBe(2);
  });

  test("a signal on Windows stops the supervisor without killing its child", async () => {
    const child = deferred();
    let killed = 0;
    const handlers = new Map<NodeJS.Signals, () => void>();
    const signals: SupervisorSignals = {
      on: (signal, listener) => {
        handlers.set(signal, listener);
      },
      removeListener: (signal) => {
        handlers.delete(signal);
      },
    };
    const result = superviseServe(
      undefined,
      () => undefined,
      {
        platform: "win32",
        signals,
        spawn: (): SupervisedChild => ({
          exited: child.promise,
          kill: () => {
            killed += 1;
          },
        }),
      },
    );
    handlers.get("SIGTERM")?.();
    child.resolve(0);
    expect(await result).toBe(0);
    expect(killed).toBe(0);
  });

  test("a signal already present when a serve is spawned does not kill it on Windows", async () => {
    let killed = 0;
    const signals: SupervisorSignals = {
      on: (_signal, listener) => listener(),
      removeListener: () => undefined,
    };
    const result = await superviseServe(undefined, () => undefined, {
      platform: "win32",
      signals,
      spawn: (): SupervisedChild => ({
        exited: Promise.resolve(0),
        kill: () => {
          killed += 1;
        },
      }),
    });
    expect(result).toBe(0);
    expect(killed).toBe(0);
  });

  test("a signal already present when a serve is spawned is passed on elsewhere", async () => {
    let killed = 0;
    const signals: SupervisorSignals = {
      on: (_signal, listener) => listener(),
      removeListener: () => undefined,
    };
    const result = await superviseServe(undefined, () => undefined, {
      platform: "darwin",
      signals,
      spawn: (): SupervisedChild => ({
        exited: Promise.resolve(0),
        kill: () => {
          killed += 1;
        },
      }),
    });
    expect(result).toBe(0);
    expect(killed).toBe(1);
  });

  test("a request that arrived before the first serve starts starts none", async () => {
    let spawned = 0;
    const result = await superviseServe(
      undefined,
      () => undefined,
      {
        home: "/tmp/home",
        platform: "win32",
        spawn: (): SupervisedChild => {
          spawned += 1;
          return { exited: Promise.resolve(0), kill: () => undefined };
        },
        watchStopRequest: (_home, onRequest) => {
          onRequest([process.pid]);
          return () => undefined;
        },
      },
    );
    expect(result).toBe(0);
    expect(spawned).toBe(0);
  });
});
