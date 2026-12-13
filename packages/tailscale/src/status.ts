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
  readonly selfLogin?: string | undefined;
  readonly url?: string | undefined;
  readonly note?: string | undefined;
  readonly checkedAt?: number | undefined;
}

/** How the node is reachable on the tailnet. */
export interface ServeMode {
  readonly https: boolean;
  readonly port: 80 | 443;
  readonly fqdn: string;
  readonly url: string;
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
  const dnsSuffix = dnsNameOf(text(tailnet.MagicDNSSuffix) ?? text(raw.MagicDNSSuffix));
  const certDomains = strings(raw.CertDomains);
  const selfName = text(self.HostName);
  const addresses = strings(self.TailscaleIPs);
  const selfUserId = number(self.UserID);
  const selfLogin =
    users.find((user) => user.id !== undefined && user.id === selfUserId)?.loginName ??
    text(self.LoginName);
  return {
    backend: text(raw.BackendState) ?? "Stopped",
    ...(authUrl === undefined ? {} : { authUrl }),
    ...(tailnetName === undefined ? {} : { tailnetName }),
    ...(dnsSuffix === undefined ? {} : { dnsSuffix }),
    ...(certDomains.length === 0 ? {} : { certDomains }),
    ...(selfName === undefined ? {} : { selfName }),
    ...(dnsName === undefined ? {} : { selfDnsName: dnsName }),
    ...(addresses.length === 0 ? {} : { selfAddresses: addresses }),
    ...(selfUserId === undefined ? {} : { selfUserId }),
    ...(selfLogin === undefined ? {} : { selfLogin }),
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
  const tags = strings(node.Tags);
  if (
    userId === undefined &&
    loginName === undefined &&
    displayName === undefined &&
    nodeName === undefined &&
    tags.length === 0
  ) {
    return undefined;
  }
  return {
    ...(userId === undefined ? {} : { userId }),
    ...(loginName === undefined ? {} : { loginName }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(nodeName === undefined ? {} : { nodeName }),
    ...(tags.length === 0 ? {} : { tags }),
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
  const hostname = text(data.hostname);
  const authUrl = text(data.authUrl);
  const tailnetName = text(data.tailnetName);
  const selfName = text(data.selfName);
  const selfAddress = text(data.selfAddress);
  const selfUserId = number(data.selfUserId);
  const selfLogin = text(data.selfLogin);
  const url = text(data.url);
  const note = text(data.note);
  const checkedAt = number(data.checkedAt);
  return {
    state: stateOf(data.state),
    enabled: data.enabled === true,
    ...(hostname === undefined ? {} : { hostname }),
    ...(authUrl === undefined ? {} : { authUrl }),
    ...(tailnetName === undefined ? {} : { tailnetName }),
    ...(selfName === undefined ? {} : { selfName }),
    ...(selfAddress === undefined ? {} : { selfAddress }),
    ...(selfUserId === undefined ? {} : { selfUserId }),
    ...(selfLogin === undefined ? {} : { selfLogin }),
    ...(url === undefined ? {} : { url }),
    ...(note === undefined ? {} : { note }),
    ...(checkedAt === undefined ? {} : { checkedAt }),
  };
}

/** How a node on the tailnet is reached: HTTPS on 443 when it has certificates, else HTTP on 80. */
export function serveModeOf(status: TailscaleStatus): ServeMode | undefined {
  const dnsName = dnsNameOf(status.selfDnsName);
  if (dnsName === undefined) return undefined;
  const suffix = dnsNameOf(status.dnsSuffix);
  const fqdn =
    suffix !== undefined && !dnsName.endsWith(`.${suffix}`) ? `${dnsName}.${suffix}` : dnsName;
  const https = (status.certDomains?.length ?? 0) > 0;
  return {
    https,
    port: https ? 443 : 80,
    fqdn,
    url: `${https ? "https" : "http"}://${fqdn}`,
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
  const mode = serveModeOf(status);
  const selfUserId = status.selfUserId === undefined || status.selfUserId <= 0 ? undefined : status.selfUserId;
  return {
    state: stateOfStatus(status),
    enabled: options.enabled,
    hostname: options.hostname,
    ...(status.authUrl === undefined ? {} : { authUrl: status.authUrl }),
    ...(status.tailnetName === undefined ? {} : { tailnetName: status.tailnetName }),
    ...(mode === undefined ? {} : { selfName: mode.fqdn }),
    ...(status.selfAddresses?.[0] === undefined ? {} : { selfAddress: status.selfAddresses[0] }),
    ...(selfUserId === undefined ? {} : { selfUserId }),
    ...(status.selfLogin === undefined ? {} : { selfLogin: status.selfLogin }),
    ...(mode === undefined ? {} : { url: mode.url }),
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
    ...(previous.selfLogin === undefined ? {} : { selfLogin: previous.selfLogin }),
    ...(previous.url === undefined ? {} : { url: previous.url }),
    ...(options.note === undefined ? {} : { note: options.note }),
    checkedAt: options.checkedAt,
  };
}

/**
 * The line that says the tailnet has no HTTPS certificates, so a phone app
 * cannot use this address, or undefined when the tailnet has them.
 */
function httpsOffText(data: NodeData): string | undefined {
  if (data.state !== "running" || data.url === undefined) return undefined;
  if (!data.url.startsWith("http://")) return undefined;
  return "off in this tailnet; turn on HTTPS certificates in the Tailscale admin console under DNS for an https address";
}

/** The Markdown of the status section. */
export function statusMarkdown(data: NodeData): string {
  const lines = [`- State: ${data.state}`];
  if (data.tailnetName !== undefined) lines.push(`- Tailnet: ${data.tailnetName}`);
  if (data.selfName !== undefined) lines.push(`- Name: ${data.selfName}`);
  if (data.selfAddress !== undefined) lines.push(`- Address: ${data.selfAddress}`);
  if (data.url !== undefined) lines.push(`- URL: ${data.url}`);
  const httpsOff = httpsOffText(data);
  if (httpsOff !== undefined) lines.push(`- HTTPS: ${httpsOff}`);
  if (data.authUrl !== undefined) lines.push(`- Login: ${data.authUrl}`);
  if (data.note !== undefined) lines.push(`- Note: ${data.note}`);
  return `${lines.join("\n")}\n`;
}
