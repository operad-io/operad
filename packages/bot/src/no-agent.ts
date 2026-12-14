/** The refusal when no agent is offered. */

/**
 * The harnesses a chat never falls back to: a person names one, as the bot's
 * `harness`, as a chat's agent, or in a routine. `agy` is Antigravity's
 * (ADR 0022 D15) and `grok` is Grok's (ADR 0022 D17); both are wanted for a
 * search rather than as a general worker, so no rule that picks an agent for a
 * chat chooses one (ADR 0030 D20).
 */
export const NAMED_ONLY_AGENTS: readonly string[] = ["agy", "grok"];

/**
 * `otherwise` when no harness is loaded; else how to set up each loaded one
 * whose agent is not on this machine (ADR 0022 D14).
 */
export function noAgent(missing: Readonly<Record<string, string>> | undefined, otherwise: string): string {
  const setup = Object.entries(missing ?? {}).map(([name, sentence]) => `${name}: ${sentence}`);
  return setup.length === 0 ? otherwise : `no agent is set up; ${setup.join("; ")}`;
}

/** Names as a sentence reads them: `agy`, `agy and grok`, `agy, grok and pi`. */
function namesSentence(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * The refusal when nothing chose an agent, which is not the same as no agent
 * being loaded: a harness a person has to name is loaded and is never chosen
 * for a chat (ADR 0030 D20), so a chat with only such agents says so instead of
 * claiming none is loaded.
 */
export function noAgentChosen(
  harnesses: readonly string[],
  missing: Readonly<Record<string, string>> | undefined,
  otherwise: string,
): string {
  const named = NAMED_ONLY_AGENTS.filter((name) => harnesses.includes(name) && missing?.[name] === undefined);
  if (named.length === 0) return noAgent(missing, otherwise);
  const one = named.length === 1;
  const list = namesSentence(named);
  const it = one ? "it" : "them";
  if (harnesses.filter((name) => !named.includes(name)).length > 0) {
    const used = one ? list : "them";
    return `${noAgent(missing, otherwise)}; ${list} ${one ? "is" : "are"} loaded too, and a chat uses ${used} only when a person names ${it}`;
  }
  return `${list} ${one ? "is" : "are"} loaded, and a chat uses ${it} only when a person names ${it}: set the bot's harness, or name the agent`;
}
