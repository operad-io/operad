import { afterEach, describe, expect, test } from "bun:test";
import { waitUntil } from "@operad-io/engine/testing";
import {
  startForward,
  type LocalConnection,
  type LocalHandlers,
  type ServeTarget,
  type TailnetIo,
} from "../src/forward.ts";

const target: ServeTarget = { host: "127.0.0.1", port: 8765 };

/** A tailnet fd the test feeds, with no real file descriptor. */
class FakeTailnet implements TailnetIo {
  readonly writes: string[] = [];
  readonly closed: number[] = [];
  private readonly chunks: Uint8Array[] = [];
  private readonly waiters: (() => void)[] = [];
  private ended = false;

  constructor(chunks: readonly string[] = []) {
    for (const chunk of chunks) this.push(chunk);
  }

  push(text: string): void {
    this.chunks.push(new TextEncoder().encode(text));
    this.wake();
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  async *read(_fd: number): AsyncIterable<Uint8Array> {
    for (;;) {
      const chunk = this.chunks.shift();
      if (chunk !== undefined) {
        yield chunk;
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }

  async write(_fd: number, data: Uint8Array): Promise<void> {
    this.writes.push(new TextDecoder().decode(data));
  }

  close(fd: number): void {
    this.closed.push(fd);
  }

  private wake(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }
}

/** A local connection whose writes the test can hold or record. */
class FakeLocal implements LocalConnection {
  readonly writes: string[] = [];
  ended = false;
  closed = false;
  private readonly hold: Promise<void> | undefined;
  private release: (() => void) | undefined;

  constructor(hold = false) {
    if (hold) {
      this.hold = new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
  }

  async write(data: Uint8Array): Promise<void> {
    await this.hold;
    this.writes.push(new TextDecoder().decode(data));
  }

  end(): void {
    this.ended = true;
  }

  close(): void {
    this.closed = true;
  }

  letGo(): void {
    this.release?.();
  }
}

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

describe("forwarding one tailnet connection", () => {
  test("carries bytes both ways and closes the tailnet fd", async () => {
    const io = new FakeTailnet(["hello"]);
    const local = new FakeLocal();
    let handlers: LocalHandlers | undefined;
    const handle = startForward({
      fd: 9,
      target,
      io,
      connect: async (_target, given) => {
        handlers = given;
        return local;
      },
    });
    running.push(() => {
      handle.close();
      io.end();
    });

    await waitUntil(() => local.writes.includes("hello"));
    handlers?.data(new TextEncoder().encode("world"));
    await waitUntil(() => io.writes.includes("world"));
    expect(local.writes).toEqual(["hello"]);
    expect(io.writes).toEqual(["world"]);

    handlers?.close();
    await handle.done;
    io.end();
    expect(io.closed).toEqual([9]);
    expect(local.closed).toBe(true);
  });

  test("a slow local reader does not hold another connection", async () => {
    const slowIo = new FakeTailnet(["one"]);
    const fastIo = new FakeTailnet(["two"]);
    const slow = new FakeLocal(true);
    const fast = new FakeLocal();
    const first = startForward({
      fd: 11,
      target,
      io: slowIo,
      connect: async () => slow,
    });
    const second = startForward({
      fd: 12,
      target,
      io: fastIo,
      connect: async () => fast,
    });
    running.push(() => {
      first.close();
      second.close();
      slowIo.end();
      fastIo.end();
    });

    await waitUntil(() => fast.writes.includes("two"));
    expect(slow.writes).toEqual([]);
    slow.letGo();
    await waitUntil(() => slow.writes.includes("one"));

    first.close();
    second.close();
    slowIo.end();
    fastIo.end();
    await Promise.all([first.done, second.done]);
  });


  test("forwards a real request to a local HTTP listener and keeps the bytes", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => new Response(`served ${new URL(request.url).pathname}\n`),
    });
    const io = new FakeTailnet([
      "GET /v1/types HTTP/1.1\r\nHost: example\r\nConnection: close\r\n\r\n",
    ]);
    const handle = startForward({
      fd: 21,
      target: { host: "127.0.0.1", port: server.port ?? 0 },
      io,
    });
    running.push(() => {
      handle.close();
      io.end();
      void server.stop(true);
    });
    try {
      await waitUntil(() => io.writes.join("").includes("served /v1/types"));
      expect(io.writes.join("")).toContain("HTTP/1.1 200");
    } finally {
      handle.close();
      io.end();
      await handle.done;
      await server.stop(true);
    }
  });

  test("a failed local connection closes the tailnet fd and logs once", async () => {
    const io = new FakeTailnet();
    const lines: string[] = [];
    const handle = startForward({
      fd: 13,
      target,
      io,
      onLog: (line) => lines.push(line),
      connect: async () => {
        throw new Error("no serve there");
      },
    });
    running.push(() => {
      handle.close();
      io.end();
    });
    await handle.done;
    expect(io.closed).toEqual([13]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("no serve there");
  });
});
