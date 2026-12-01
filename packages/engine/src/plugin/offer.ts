/**
 * The offered optional plugins (ADR 0010 D7), handed to the processes this one
 * starts: a tools server a harness opens is not started by the distribution,
 * and without the list it has no guide for a plugin `config.json` does not
 * name.
 */

import { isRecord } from "../util.ts";

/** The variable that carries the list, as a JSON object of name to module. */
export const OPTIONAL_PLUGINS_ENV = "OPERAD_OPTIONAL_PLUGINS";

/** Reads the list from its text; undefined when there is none or it is not one. */
export function parseOptionalPlugins(text: string | undefined): Readonly<Record<string, string>> | undefined {
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const found: Record<string, string> = {};
  for (const [name, module] of Object.entries(value)) {
    if (typeof module === "string") found[name] = module;
  }
  return found;
}

/** Makes this process and the ones it starts hold the list. */
export function shareOptionalPlugins(
  optional: Readonly<Record<string, string>>,
  env: Record<string, string | undefined> = process.env,
): void {
  env[OPTIONAL_PLUGINS_ENV] = JSON.stringify(optional);
}

/** The list this process was handed; undefined when none was. */
export function sharedOptionalPlugins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, string>> | undefined {
  return parseOptionalPlugins(env[OPTIONAL_PLUGINS_ENV]);
}

/**
 * The variable that carries the stand-ins of packages not installed yet, as a
 * JSON object of module name to path, so a tools server loads what its parent
 * loads.
 */
export const STAND_IN_PLUGINS_ENV = "OPERAD_STAND_IN_PLUGINS";

/** Makes this process and the ones it starts hold the stand-ins. */
export function shareStandInPlugins(
  standIns: Readonly<Record<string, string>>,
  env: Record<string, string | undefined> = process.env,
): void {
  env[STAND_IN_PLUGINS_ENV] = JSON.stringify(standIns);
}

/** The stand-ins this process was handed; undefined when none were. */
export function sharedStandInPlugins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, string>> | undefined {
  return parseOptionalPlugins(env[STAND_IN_PLUGINS_ENV]);
}

/**
 * The variable that carries the plugins each plugin needs, as a JSON object of
 * name to names, so a tools server says what turning one on also turns on.
 */
export const PLUGIN_NEEDS_ENV = "OPERAD_PLUGIN_NEEDS";

/** Makes this process and the ones it starts hold the needs. */
export function sharePluginNeeds(
  needs: Readonly<Record<string, readonly string[]>>,
  env: Record<string, string | undefined> = process.env,
): void {
  env[PLUGIN_NEEDS_ENV] = JSON.stringify(needs);
}

/** The needs this process was handed; undefined when none were. */
export function sharedPluginNeeds(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, readonly string[]>> | undefined {
  return parsePluginNeeds(env[PLUGIN_NEEDS_ENV]);
}

/** Reads the needs from their text; undefined when there are none or it is not them. */
export function parsePluginNeeds(text: string | undefined): Readonly<Record<string, readonly string[]>> | undefined {
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const found: Record<string, readonly string[]> = {};
  for (const [name, needs] of Object.entries(value)) {
    if (Array.isArray(needs)) found[name] = needs.filter((item): item is string => typeof item === "string");
  }
  return found;
}
