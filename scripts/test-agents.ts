// Keeps `bun test` apart from the agents of the machine it runs on (ADR 0012 D8):
// the usual install folders are named empty, and `serve` does not look for an
// agent to turn on. A test that wants either sets the variable for its child.
// The names are those of `packages/cli`, written here so that the preload loads
// in a checkout whose packages do not resolve (scripts/check-install.ts).

export function keepTestsOffTheMachineAgents(): void {
  process.env["OPERAD_AGENT_DIRS"] = "";
  process.env["OPERAD_AGENT_WATCH_MS"] = "0";
}
