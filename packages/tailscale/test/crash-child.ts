/** Starts the plugin's runtime and leaves a real Worker listening until it is killed. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryPluginStore } from "@operad-io/engine";
import type {
  TailscaleAcceptLoop,
  TailscaleBinding,
  TailscaleNodeHandle,
} from "../src/binding.ts";
import { TailscaleRuntime } from "../src/runtime.ts";

const ready = process.argv[2];
const pid = process.argv[3];
if (ready === undefined || pid === undefined) throw new Error("the crash child needs a ready file and a pid file");

const worker = new Worker(new URL("./crash-worker.ts", import.meta.url).href);
let port: number | undefined;
const loop: TailscaleAcceptLoop = {
  ready: () =>
    new Promise<void>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<{ kind: string; port?: number }>) => {
        if (event.data.kind !== "listening" || event.data.port === undefined) {
          reject(new Error("the crash worker did not listen"));
          return;
        }
        port = event.data.port;
        resolve();
      };
      worker.onerror = (event) => reject(new Error(event.message));
    }),
  next: () => new Promise(() => undefined),
  stop: async () => {
    await worker.terminate();
  },
};
const node: TailscaleNodeHandle = {
  openListener: () => loop,
  status: async () => ({
    backend: "Running",
    tailnetName: "example.ts.net",
    selfName: "operad-crash",
    selfDnsName: "operad-crash.example.ts.net",
    selfAddresses: ["100.64.0.9"],
    selfUserId: 7,
  }),
  loginInteractive: async () => undefined,
  logout: async () => undefined,
  whois: async () => undefined,
  close: async () => {
    await worker.terminate();
  },
};
const binding: TailscaleBinding = {
  openNode: async () => node,
  closeFd: () => undefined,
};

const home = process.argv[4] ?? ".";
const runtime = new TailscaleRuntime(
  {
    home,
    store: new MemoryPluginStore({ root: join(home, "store") }),
    logger: { write: async () => undefined },
    binding,
    target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
    readAuthKey: async () => undefined,
  },
  { enabled: true, hostname: "operad-crash", controlUrl: undefined, allowUsers: [] },
);
await runtime.start();
if (port === undefined) throw new Error("the crash worker has no port");
writeFileSync(pid, String(process.pid));
writeFileSync(ready, String(port));
setInterval(() => undefined, 1_000);
