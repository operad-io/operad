// Test preload (bunfig.toml): a stale install stops `bun test` with one line,
// and no test reaches the package registry unless it asks to.
import { dirname } from "node:path";
import { requireFreshInstall } from "./check-install.ts";
import { keepTestsOffTheRegistry } from "./test-registry.ts";

requireFreshInstall(dirname(import.meta.dir));
keepTestsOffTheRegistry();
