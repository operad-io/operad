/**
 * The Worker that waits in the blocking `tailscale_accept`. It owns the
 * listener's fd and posts each accepted connection's fd and remote address to
 * the main thread, which closes the listener to end this loop.
 */

import { openNativeFfi } from "./ffi.ts";

declare var self: Worker;

interface Start {
  readonly sd: number;
  readonly port: number;
  readonly libraryPath: string;
}

interface StartMessage extends Start {
  readonly kind: "start";
}

type Message =
  | { readonly kind: "listening"; readonly listener: number }
  | { readonly kind: "connection"; readonly fd: number; readonly remoteAddress: string }
  | { readonly kind: "error"; readonly message: string };

self.onmessage = (event: MessageEvent<StartMessage>) => {
  const { sd, port, libraryPath } = event.data;
  try {
    const ffi = openNativeFfi(libraryPath);
    const listener = ffi.listen(sd, "tcp", `:${port}`);
    self.postMessage({ kind: "listening", listener } satisfies Message);
    for (;;) {
      let fd: number;
      try {
        fd = ffi.accept(listener, sd);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        self.postMessage({ kind: "error", message: reason } satisfies Message);
        return;
      }
      const remoteAddress = ffi.remoteAddress(listener, fd);
      self.postMessage({ kind: "connection", fd, remoteAddress } satisfies Message);
    }
  } catch (error) {
    self.postMessage({
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
    } satisfies Message);
  }
};
