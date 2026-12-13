/** The refusal when no agent is offered. */

/**
 * `otherwise` when no harness is loaded; else how to set up each loaded one
 * whose agent is not on this machine (ADR 0022 D14).
 */
export function noAgent(missing: Readonly<Record<string, string>> | undefined, otherwise: string): string {
  const setup = Object.entries(missing ?? {}).map(([name, sentence]) => `${name}: ${sentence}`);
  return setup.length === 0 ? otherwise : `no agent is set up; ${setup.join("; ")}`;
}

/**
 * The refusal when nothing chose an agent, which is not the same as no agent
 * being loaded: `agy` is loaded and is used only when a person names it
 * (ADR 0030 D20), so a chat with only `agy` says so instead of claiming none is
 * loaded.
 */
export function noAgentChosen(
  harnesses: readonly string[],
  missing: Readonly<Record<string, string>> | undefined,
  otherwise: string,
): string {
  if (!harnesses.includes("agy") || missing?.["agy"] !== undefined) return noAgent(missing, otherwise);
  if (harnesses.filter((name) => name !== "agy").length > 0) {
    return `${noAgent(missing, otherwise)}; agy is loaded too, and a chat uses agy only when a person names it`;
  }
  return "agy is loaded, and a chat uses it only when a person names it: set the bot's harness, or name the agent";
}
