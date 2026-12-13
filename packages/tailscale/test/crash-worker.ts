/** A Worker that listens on a real TCP port, so a killed process has a port to leave behind. */

import { createServer } from "node:net";

declare var self: Worker;

const server = createServer((socket) => socket.end("ok"));
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the crash worker has no port");
  self.postMessage({ kind: "listening", port: address.port });
});
