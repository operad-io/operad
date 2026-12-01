/**
 * The store's checks on facts written with a put (ADR 0005 D3). Internal to
 * the stores: a plugin passes `PutOptions` to `put` and never calls these.
 */

import { requireName } from "../util.ts";
import { OBJECT_CHANGE_FACT, PUT_FACT_PREFIX } from "./object-facts.ts";
import type { ObjectData, PutFact, PutOptions } from "./types.ts";

/** Refuses a fact type a plugin may not append on its own. */
export function assertAppendableType(type: string): void {
  if (type.startsWith(PUT_FACT_PREFIX)) {
    throw new Error(`fact type: "${type}" begins with "${PUT_FACT_PREFIX}", which the store keeps for its own facts`);
  }
}

/**
 * The facts a put writes with its object, each type checked: it begins with
 * `PUT_FACT_PREFIX` and is not the change fact's type.
 */
export function putFactsOf(
  options: PutOptions,
  previous: ObjectData | undefined,
  data: ObjectData,
): readonly PutFact[] {
  const facts = options.facts?.(previous, data) ?? [];
  for (const fact of facts) {
    requireName(fact.type, "fact type");
    if (fact.type === OBJECT_CHANGE_FACT || !fact.type.startsWith(PUT_FACT_PREFIX)) {
      throw new Error(
        `fact type: "${fact.type}" must begin with "${PUT_FACT_PREFIX}" and not be "${OBJECT_CHANGE_FACT}"`,
      );
    }
  }
  return facts;
}
