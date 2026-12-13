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
  readonly selfName?: string | undefined;
  readonly selfDnsName?: string | undefined;
  readonly selfAddresses?: readonly string[] | undefined;
  readonly selfUserId?: number | undefined;
  readonly users?: readonly TailscaleUser[] | undefined;
}

/** What whois says about the device on one accepted connection. */
export interface TailscaleWhois {
  readonly userId?: number | undefined;
  readonly loginName?: string | undefined;
  readonly displayName?: string | undefined;
  readonly nodeName?: string | undefined;
}

/** The options one node starts with. */
export interface TailscaleNodeOptions {
  readonly stateDir: string;
  readonly hostname: string;
  readonly logPath: string;
  readonly authKey?: string | undefined;
  readonly controlUrl?: string | undefined;
}

/** One connection accepted from the tailnet. */
export interface TailscaleConnection {
  /** The fd of the pipe(2) that carries the connection's bytes. */
  readonly fd: number;
  /** The remote tailnet address, without its port. */
  readonly remoteAddress: string;
}

/** The accept side of a listening tailnet port. */
export interface TailscaleAcceptLoop {
  /** Resolves once the port listens; rejects when it cannot. */
  ready(): Promise<void>;
  /** Waits for the next connection; rejects when the listener ends. */
  next(): Promise<TailscaleConnection>;
  /** Closes the listener and ends the worker that waits in accept. */
  stop(): Promise<void>;
}

/** One running node. */
export interface TailscaleNodeHandle {
  /** Listens on a tailnet port; `port` is the number in `:80`. */
  openListener(port: number): TailscaleAcceptLoop;
  status(): Promise<TailscaleStatus>;
  /** Asks the control server for an interactive login link. */
  loginInteractive(): Promise<void>;
  /** Logs the node out; the next start needs a login. */
  logout(): Promise<void>;
  /** The whois answer for one remote address, or undefined when unknown. */
  whois(address: string): Promise<TailscaleWhois | undefined>;
  /** Closes the node; safe to call twice. */
  close(): Promise<void>;
}

/** The binding the plugin loads. */
export interface TailscaleBinding {
  openNode(options: TailscaleNodeOptions): Promise<TailscaleNodeHandle>;
  /** Closes a connection fd the plugin will not forward. */
  closeFd(fd: number): void;
}
