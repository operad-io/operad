/** The `tailscale` section of `config.json`, and what its values mean. */

import { hostname as machineHostname } from "node:os";
import type { ActionArgsSchema, JsonValue } from "@operad-io/engine";

/** The secret name that holds the auth key. It is never a setting. */
export const AUTH_KEY_SECRET = "authKey";

/** The JSON Schema of the `tailscale` section (also shipped as `tailscale.schema.json`). */
export const TAILSCALE_SETTINGS: ActionArgsSchema = {
  type: "object",
  properties: {
    enabled: {
      type: "boolean",
      title: "On",
      default: false,
      editable: true,
      description: "Whether the tailnet node runs while serve runs. The on and off actions change it.",
    },
    hostname: {
      type: "string",
      title: "Hostname",
      default: "",
      editable: true,
      personOnly: true,
      description: "The name this node asks the tailnet for. Empty uses operad-<machine name>.",
    },
    controlUrl: {
      type: "string",
      title: "Control server",
      default: "",
      editable: true,
      personOnly: true,
      description: "A Headscale control server. Empty uses Tailscale's own control server.",
    },
    allowUsers: {
      type: "array",
      title: "Other tailnet users",
      items: { type: "string", minLength: 1 },
      default: [],
      editable: true,
      personOnly: true,
      description: "Tailnet users, by login name or user id, and tags whose devices may reach serve besides the owner's own.",
    },
  },
  additionalProperties: false,
};

/** The settings as the node reads them, with every default filled. */
export interface TailscaleSettings {
  readonly enabled: boolean;
  readonly hostname: string;
  readonly controlUrl: string | undefined;
  readonly allowUsers: readonly string[];
}

/** The machine name without its domain, safe to use as a tailnet hostname. */
export function machineName(hostname: string = machineHostname()): string {
  const first = hostname.split(".")[0] ?? "";
  const clean = first.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length > 0 ? clean : "machine";
}

/** The hostname a node uses when its setting is empty. */
export function defaultHostname(hostname: string = machineHostname()): string {
  return `operad-${machineName(hostname)}`;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Reads a validated settings section; an empty setting takes its default. */
export function tailscaleSettings(
  settings: Readonly<Record<string, JsonValue>>,
  machine: string = machineHostname(),
): TailscaleSettings {
  const users = Array.isArray(settings.allowUsers)
    ? settings.allowUsers
        .map((value) => text(value))
        .filter((value): value is string => value !== undefined)
    : [];
  return {
    enabled: settings.enabled === true,
    hostname: text(settings.hostname) ?? defaultHostname(machine),
    controlUrl: text(settings.controlUrl),
    allowUsers: [...new Set(users)],
  };
}
