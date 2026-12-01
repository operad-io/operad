// Test preload (bunfig.toml): a stale install stops `bun test` with one line,
// no test reaches the package registry unless it asks to, and no test finds an
// agent this machine installed outside `PATH` or has `serve` turn one on.
import { dirname } from "node:path";
import { requireFreshInstall } from "./check-install.ts";
import { keepTestsOffTheMachineAgents } from "./test-agents.ts";
import { keepTestsOffTheRegistry } from "./test-registry.ts";

requireFreshInstall(dirname(import.meta.dir));
// First, so that the environment kept for a child holds these too.
keepTestsOffTheMachineAgents();
keepTestsOffTheRegistry();
