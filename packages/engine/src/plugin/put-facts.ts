/**
 * The store's checks on the facts a put writes with its object (ADR 0005 D3).
 * Internal to the stores: a plugin names a `facts` function on its object
 * type and never calls these.
 */

import { requireName } from "../util.ts";
import { OBJECT_CHANGE_FACT, PUT_FACT_PREFIX } from "./object-facts.ts";
import type { ObjectData, ObjectFactsFunction, ObjectRef, PutFact, StoreFactInput } from "./types.ts";

/** Refuses a fact type a plugin may not append on its own. */
export function assertAppendableType(type: string): void {
  if (type.startsWith(PUT_FACT_PREFIX)) {
    throw new Error(`fact type: "${type}" begins with "${PUT_FACT_PREFIX}", which the store keeps for its own facts`);
  }
}

/**
 * The facts a put writes with its object, each checked: its type begins with
 * `PUT_FACT_PREFIX` and is not the change fact's type, and its data leaves
 * `change` to the store.
 */
export function putFactsOf(
  facts: ObjectFactsFunction | undefined,
  previous: ObjectData | undefined,
  data: ObjectData,
): readonly PutFact[] {
  const made = facts?.(previous, data) ?? [];
  for (const fact of made) {
    requireName(fact.type, "fact type");
    if (fact.type === OBJECT_CHANGE_FACT || !fact.type.startsWith(PUT_FACT_PREFIX)) {
      throw new Error(
        `fact type: "${fact.type}" must begin with "${PUT_FACT_PREFIX}" and not be "${OBJECT_CHANGE_FACT}"`,
      );
    }
    if (Object.hasOwn(fact.data, "change")) {
      throw new Error(`fact "${fact.type}": "change" is the store's field`);
    }
  }
  return made;
}

/** A put fact as the store appends it: on the put's object and cause, placed at its change. */
export function storedPutFact(
  fact: PutFact,
  object: ObjectRef,
  cause: string,
  change: number,
): StoreFactInput {
  return { type: fact.type, object, cause, data: { ...fact.data, change } };
}
