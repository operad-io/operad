/**
 * The child that reads the display names of pi's providers (ADR 0022 D11). The
 * hub starts it with one JSON argument and reads one JSON line back. It imports
 * the pi library, which the hub never does, asks nothing and reaches no network.
 */

import { findPi, loadPi } from "./pi-install.ts";
import type { ProviderNamesStart } from "./model-list.ts";

const text = process.argv[2];
if (text === undefined) process.exit(1);
const start = JSON.parse(text) as ProviderNamesStart;
const pi = await loadPi(findPi(start.command, { home: start.home, cwd: start.cwd }));
const runtime = await pi.ModelRuntime.create({
  // A name needs no credential, and pi's file store creates a missing file.
  credentials: {
    read: async () => undefined,
    list: async () => [],
    modify: async () => undefined,
    delete: async () => undefined,
  },
  ...(start.modelsPath === undefined ? {} : { modelsPath: start.modelsPath }),
  allowModelNetwork: false,
  refreshOnCreate: false,
});
const providers = runtime.getProviders().map((provider) => ({ id: provider.id, name: provider.name }));
// Something the library left open must not keep the child alive.
process.stdout.write(`${JSON.stringify({ providers })}\n`, () => process.exit(0));
