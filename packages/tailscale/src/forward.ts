/**
 * Forwarding one tailnet connection to the local HTTP listener that serve
 * runs, byte for byte, in both directions. The tailnet side is asynchronous
 * file I/O, so a slow reader never holds the main thread.
 */

import { closeSync, write as writeFile } from "node:fs";
import { connect as connectTcp, type Socket } from "node:net";

/** Where serve listens on this machine. */
export interface ServeTarget {
  readonly host: string;
  readonly port: number;
}

/** The tailnet connection's file descriptor operations. */
export interface TailnetIo {
  read(fd: number): AsyncIterable<Uint8Array>;
  write(fd: number, data: Uint8Array): Promise<void>;
  close(fd: number): void;
}

/** One connection to serve's local listener. */
export interface LocalConnection {
  write(data: Uint8Array): Promise<void>;
  /** Says no more will be written, and leaves the other direction open. */
  end(): void;
  close(): void;
}

/** What the local connection tells the forwarder while it runs. */
export interface LocalHandlers {
  readonly data: (chunk: Uint8Array) => void;
  readonly close: () => void;
  readonly error: (error: Error) => void;
}

/** Makes one local connection. A test supplies its own. */
export type LocalConnector = (target: ServeTarget, handlers: LocalHandlers) => Promise<LocalConnection>;

/** A connection being forwarded. */
export interface ForwardHandle {
  close(): void;
  readonly done: Promise<void>;
}

export interface ForwardOptions {
  readonly fd: number;
  readonly target: ServeTarget;
  readonly io?: TailnetIo | undefined;
  readonly connect?: LocalConnector | undefined;
  readonly onLog?: ((message: string) => void) | undefined;
}

/** The real tailnet fd: Bun reads it and the file system writes it asynchronously. */
export const REAL_TAILNET_IO: TailnetIo = {
  async *read(fd) {
    for await (const chunk of Bun.file(fd).stream()) {
      yield chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
    }
  },
  async write(fd, data) {
    let offset = 0;
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    while (offset < buffer.byteLength) {
      const bytesWritten = await new Promise<number>((resolve, reject) => {
        writeFile(fd, buffer, offset, buffer.byteLength - offset, (error, written) => {
          if (error !== null) reject(error);
          else resolve(written);
        });
      });
      if (bytesWritten === 0) throw new Error("the tailnet connection accepted no bytes");
      offset += bytesWritten;
    }
  },
  close(fd) {
    try {
      closeSync(fd);
    } catch {
      // Already closed by the other side.
    }
  },
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Connects to serve's local listener with a Node socket. */
export function connectLocal(target: ServeTarget, handlers: LocalHandlers): Promise<LocalConnection> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connectTcp({ host: target.host, port: target.port });
    socket.once("error", (error) => {
      reject(error);
      handlers.error(error);
    });
    socket.once("connect", () => {
      socket.on("data", (chunk: Buffer) => {
        handlers.data(new Uint8Array(chunk));
      });
      socket.once("close", handlers.close);
      socket.on("error", handlers.error);
      resolve({
        write(data) {
          return new Promise<void>((written, failed) => {
            socket.write(data, (error) => {
              if (error !== null && error !== undefined) failed(error);
              else written();
            });
          });
        },
        end() {
          socket.end();
        },
        close() {
          socket.destroy();
        },
      });
    });
  });
}

/**
 * Starts forwarding one connection. `done` settles when the connection is
 * closed, from either side or by {@link ForwardHandle.close}.
 */
export function startForward(options: ForwardOptions): ForwardHandle {
  const io = options.io ?? REAL_TAILNET_IO;
  const connect = options.connect ?? connectLocal;
  const log = options.onLog ?? (() => undefined);
  let local: LocalConnection | undefined;
  let closed = false;
  let writes: Promise<void> = Promise.resolve();
  let settle: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const finish = (): void => {
    if (closed) return;
    closed = true;
    io.close(options.fd);
    local?.close();
    settle?.();
    settle = undefined;
  };
  const fail = (error: unknown): void => {
    if (closed) return;
    log(`tailscale: connection ${options.fd} to ${options.target.host}:${options.target.port} failed: ${messageOf(error)}`);
    finish();
  };

  const run = async (): Promise<void> => {
    try {
      local = await connect(options.target, {
        data: (chunk) => {
          if (closed) return;
          // One write at a time keeps the tailnet side in order without
          // holding the thread that took the chunk.
          writes = writes.then(() => io.write(options.fd, chunk)).catch((error: unknown) => {
            fail(error);
          });
        },
        close: () => {
          finish();
        },
        error: (error) => {
          fail(error);
        },
      });
      for await (const chunk of io.read(options.fd)) {
        if (closed) break;
        await local.write(chunk);
      }
      if (!closed) {
        await writes.catch(() => undefined);
        local.end();
      }
    } catch (error) {
      fail(error);
    } finally {
      settle?.();
      settle = undefined;
    }
  };
  void run();

  return {
    close: finish,
    done,
  };
}
