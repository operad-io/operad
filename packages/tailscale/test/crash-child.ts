/** Starts the plugin's runtime and leaves its loopback proxy listening until it is killed. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryPluginStore } from "@operad-io/engine";
import { TailscaleRuntime } from "../src/runtime.ts";
import { FakeBinding } from "./support.ts";

const ready = process.argv[2];
const home = process.argv[3];
if (ready === undefined || home === undefined) throw new Error("the crash child needs a ready file and a home");

const runtime = new TailscaleRuntime(
  {
    home,
    store: new MemoryPluginStore({ root: join(home, "store") }),
    logger: { write: async () => undefined },
    binding: new FakeBinding(),
    target: async () => ({ target: { host: "127.0.0.1", port: 1 } }),
    readAuthKey: async () => undefined,
  },
  { enabled: true, hostname: "operad-crash", controlUrl: undefined, allowUsers: [] },
);
await runtime.start();
const proxy = runtime.proxyUrl();
if (proxy === undefined) throw new Error("the crash child has no proxy");
writeFileSync(ready, `${JSON.stringify({ pid: process.pid, proxy })}\n`);
setInterval(() => undefined, 1_000);
