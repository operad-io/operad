/**
 * The small interface between the plugin and the libtailscale shared library.
 * Every FFI call lives behind this interface, so every test but the one that
 * loads a built library can use a fake.
 */

/** One tailnet user, as a status or a whois answer names it. */
export interface TailscaleUser {
  readonly id?: number | undefined;
  readonly loginName?: string | undefined;
  readonly displayName?: string | undefined;
}

/** What the node's LocalAPI status says, in the fields the plugin reads. */
export interface TailscaleStatus {
  /** `NeedsLogin`, `Running`, `Stopped`, `Starting`, or another backend state. */
  readonly backend: string;
  readonly authUrl?: string | undefined;
  readonly tailnetName?: string | undefined;
  readonly dnsSuffix?: string | undefined;
  readonly certDomains?: readonly string[] | undefined;
  readonly selfName?: string | undefined;
  readonly selfDnsName?: string | undefined;
  readonly selfAddresses?: readonly string[] | undefined;
  readonly selfUserId?: number | undefined;
  readonly selfLogin?: string | undefined;
  readonly users?: readonly TailscaleUser[] | undefined;
}

/** What whois says about the device behind one forwarded request. */
export interface TailscaleWhois {
  readonly userId?: number | undefined;
  readonly loginName?: string | undefined;
  readonly displayName?: string | undefined;
  readonly nodeName?: string | undefined;
  readonly tags?: readonly string[] | undefined;
}

/** The options one node starts with. */
export interface TailscaleNodeOptions {
  readonly stateDir: string;
  readonly hostname: string;
  readonly logPath: string;
  readonly authKey?: string | undefined;
  readonly controlUrl?: string | undefined;
}

/** One TCP port handler in a Tailscale serve config. */
export interface TailscalePortHandler {
  readonly HTTP?: true | undefined;
  readonly HTTPS?: true | undefined;
}

/** One HTTP handler in a Tailscale serve config. */
export interface TailscaleHttpHandler {
  readonly Proxy?: string | undefined;
}

/** The part of a Tailscale serve config the plugin sets. */
export interface TailscaleServeConfig {
  readonly TCP?: Readonly<Record<string, TailscalePortHandler>> | undefined;
  readonly Web?: Readonly<
    Record<string, { readonly Handlers: Readonly<Record<string, TailscaleHttpHandler>> }>
  > | undefined;
}

/** One running node. */
export interface TailscaleNodeHandle {
  status(): Promise<TailscaleStatus>;
  /** Asks the control server for an interactive login link. */
  loginInteractive(): Promise<void>;
  /** Logs the node out; the next start needs a login. */
  logout(): Promise<void>;
  /** The whois answer for one remote address, or undefined when unknown. */
  whois(address: string): Promise<TailscaleWhois | undefined>;
  /** Sets the node's serve config; an empty object clears it. */
  setServeConfig(config: TailscaleServeConfig): Promise<void>;
  /** Reads the serve config, for a test. */
  getServeConfig(): Promise<unknown>;
  /** Closes the node; safe to call twice. */
  close(): Promise<void>;
}

/** The binding the plugin loads. */
export interface TailscaleBinding {
  openNode(options: TailscaleNodeOptions): Promise<TailscaleNodeHandle>;
}
