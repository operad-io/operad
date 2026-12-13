/** The node object: what the running node last published, and how it reads. */

import { isRecord } from "@operad-io/engine";
import type { TailscaleStatus, TailscaleUser, TailscaleWhois } from "./binding.ts";

/** The object type the plugin owns. */
export const NODE_TYPE = "tailscale";

/** The one node object's id. */
export const NODE_ID = "tailscale";

/** The section that shows the node's status. */
export const STATUS_SECTION = "status";

/** The states a person reads. */
export type NodeState = "stopped" | "needs login" | "running";

/** The last status the node published, stored on the node object. */
export interface NodeData extends Readonly<Record<string, unknown>> {
  readonly state: NodeState;
  readonly enabled: boolean;
  readonly hostname?: string | undefined;
  readonly authUrl?: string | undefined;
  readonly tailnetName?: string | undefined;
  readonly selfName?: string | undefined;
  readonly selfAddress?: string | undefined;
  readonly selfUserId?: number | undefined;
  readonly url?: string | undefined;
  readonly note?: string | undefined;
  readonly checkedAt?: number | undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

/** A DNS name as a URL and a product show it, without the final dot. */
export function dnsNameOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

function userOf(value: unknown): TailscaleUser | undefined {
  if (!isRecord(value)) return undefined;
  const id = number(value.ID);
  const loginName = text(value.LoginName);
  const displayName = text(value.DisplayName);
  if (id === undefined && loginName === undefined && displayName === undefined) return undefined;
  return {
    ...(id === undefined ? {} : { id }),
    ...(loginName === undefined ? {} : { loginName }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

/** Reads the JSON of the LocalAPI status into the fields the plugin uses. */
export function parseTailscaleStatus(raw: unknown): TailscaleStatus {
  if (!isRecord(raw)) return { backend: "Stopped" };
  const self = isRecord(raw.Self) ? raw.Self : {};
  const tailnet = isRecord(raw.CurrentTailnet) ? raw.CurrentTailnet : {};
  const users = isRecord(raw.User)
    ? Object.values(raw.User)
        .map(userOf)
        .filter((user): user is TailscaleUser => user !== undefined)
    : [];
  const dnsName = dnsNameOf(text(self.DNSName));
  const authUrl = text(raw.AuthURL);
  const tailnetName = text(tailnet.Name) ?? text(raw.MagicDNSSuffix);
  const selfName = text(self.HostName);
  const addresses = strings(self.TailscaleIPs);
  const selfUserId = number(self.UserID);
  return {
    backend: text(raw.BackendState) ?? "Stopped",
    ...(authUrl === undefined ? {} : { authUrl }),
    ...(tailnetName === undefined ? {} : { tailnetName }),
    ...(selfName === undefined ? {} : { selfName }),
    ...(dnsName === undefined ? {} : { selfDnsName: dnsName }),
    ...(addresses.length === 0 ? {} : { selfAddresses: addresses }),
    ...(selfUserId === undefined ? {} : { selfUserId }),
    ...(users.length === 0 ? {} : { users }),
  };
}

/** Reads the JSON of a LocalAPI whois answer. */
export function parseTailscaleWhois(raw: unknown): TailscaleWhois | undefined {
  if (!isRecord(raw)) return undefined;
  const node = isRecord(raw.Node) ? raw.Node : {};
  const profile = isRecord(raw.UserProfile) ? raw.UserProfile : {};
  const userId = number(profile.ID) ?? number(node.User);
  const loginName = text(profile.LoginName);
  const displayName = text(profile.DisplayName);
  const nodeName = dnsNameOf(text(node.Name));
  if (userId === undefined && loginName === undefined && displayName === undefined && nodeName === undefined) {
    return undefined;
  }
  return {
    ...(userId === undefined ? {} : { userId }),
    ...(loginName === undefined ? {} : { loginName }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(nodeName === undefined ? {} : { nodeName }),
  };
}

/** The state word a person reads for a backend state. */
export function stateOfStatus(status: TailscaleStatus): NodeState {
  return status.backend === "Running"
    ? "running"
    : status.backend === "NeedsLogin"
      ? "needs login"
      : "stopped";
}

/** The state the data carries, or stopped when it carries none. */
function stateOf(value: unknown): NodeState {
  return value === "running" || value === "needs login" ? value : "stopped";
}

/** The node data of a stored object, with every missing field defaulted. */
export function nodeDataOf(raw: unknown): NodeData {
  const data = isRecord(raw) ? raw : {};
  return {
    state: stateOf(data.state),
    enabled: data.enabled === true,
    ...(text(data.hostname) === undefined ? {} : { hostname: text(data.hostname) }),
    ...(text(data.authUrl) === undefined ? {} : { authUrl: text(data.authUrl) }),
    ...(text(data.tailnetName) === undefined ? {} : { tailnetName: text(data.tailnetName) }),
    ...(text(data.selfName) === undefined ? {} : { selfName: text(data.selfName) }),
    ...(text(data.selfAddress) === undefined ? {} : { selfAddress: text(data.selfAddress) }),
    ...(number(data.selfUserId) === undefined ? {} : { selfUserId: number(data.selfUserId) }),
    ...(text(data.url) === undefined ? {} : { url: text(data.url) }),
    ...(text(data.note) === undefined ? {} : { note: text(data.note) }),
    ...(number(data.checkedAt) === undefined ? {} : { checkedAt: number(data.checkedAt) }),
  };
}

/** What the node object says for a status that just arrived. */
export function dataOfStatus(
  status: TailscaleStatus,
  options: {
    readonly enabled: boolean;
    readonly hostname: string;
    readonly checkedAt: number;
  },
): NodeData {
  const selfDnsName = status.selfDnsName;
  const url = selfDnsName === undefined ? undefined : `http://${selfDnsName}`;
  return {
    state: stateOfStatus(status),
    enabled: options.enabled,
    hostname: options.hostname,
    ...(status.authUrl === undefined ? {} : { authUrl: status.authUrl }),
    ...(status.tailnetName === undefined ? {} : { tailnetName: status.tailnetName }),
    ...(status.selfDnsName === undefined ? {} : { selfName: status.selfDnsName }),
    ...(status.selfAddresses?.[0] === undefined ? {} : { selfAddress: status.selfAddresses[0] }),
    ...(status.selfUserId === undefined || status.selfUserId <= 0 ? {} : { selfUserId: status.selfUserId }),
    ...(url === undefined ? {} : { url }),
    checkedAt: options.checkedAt,
  };
}

/** A stopped node, with what was learned before whenever it is still true. */
export function stoppedData(
  previous: NodeData,
  options: {
    readonly enabled: boolean;
    readonly hostname: string;
    readonly checkedAt: number;
    readonly note?: string | undefined;
  },
): NodeData {
  return {
    state: "stopped",
    enabled: options.enabled,
    hostname: options.hostname,
    ...(previous.tailnetName === undefined ? {} : { tailnetName: previous.tailnetName }),
    ...(previous.selfName === undefined ? {} : { selfName: previous.selfName }),
    ...(previous.selfAddress === undefined ? {} : { selfAddress: previous.selfAddress }),
    ...(previous.selfUserId === undefined ? {} : { selfUserId: previous.selfUserId }),
    ...(previous.url === undefined ? {} : { url: previous.url }),
    ...(options.note === undefined ? {} : { note: options.note }),
    checkedAt: options.checkedAt,
  };
}

/** The Markdown of the status section. */
export function statusMarkdown(data: NodeData): string {
  const lines = [`- State: ${data.state}`];
  if (data.tailnetName !== undefined) lines.push(`- Tailnet: ${data.tailnetName}`);
  if (data.selfName !== undefined) lines.push(`- Name: ${data.selfName}`);
  if (data.selfAddress !== undefined) lines.push(`- Address: ${data.selfAddress}`);
  if (data.url !== undefined) lines.push(`- URL: ${data.url}`);
  if (data.authUrl !== undefined) lines.push(`- Login: ${data.authUrl}`);
  if (data.note !== undefined) lines.push(`- Note: ${data.note}`);
  return `${lines.join("\n")}\n`;
}
