/**
 * The running node: start it when the setting says on, keep its status on the
 * node object, check each caller, forward the connections it accepts, and
 * close everything when it is turned off or serve stops.
 */

import { rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  prepareSettings,
  readConfig,
  type JsonValue,
  type ObjectStore,
} from "@operad-io/engine";
import type {
  TailscaleAcceptLoop,
  TailscaleBinding,
  TailscaleConnection,
  TailscaleNodeHandle,
  TailscaleStatus,
  TailscaleWhois,
} from "./binding.ts";
import { startForward, type ForwardHandle, type ServeTarget } from "./forward.ts";
import { createNativeBinding } from "./native.ts";
import { tailscaleSettings, TAILSCALE_SETTINGS, type TailscaleSettings } from "./settings.ts";
import {
  dataOfStatus,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  stateOfStatus,
  stoppedData,
  type NodeData,
} from "./status.ts";

/** The cause written on each status change of the node object. */
const CAUSE = "tailscale/status";

/** What the manager writes its log through. */
export interface RuntimeLogger {
  write(text: string): Promise<unknown>;
}

/** A connection forwarder; a test supplies one that records the call. */
export type ConnectionForwarder = (
  connection: TailscaleConnection,
  target: ServeTarget,
) => ForwardHandle;

export interface RuntimeOptions {
  readonly home: string;
  readonly store: ObjectStore;
  readonly logger: RuntimeLogger;
  readonly clock?: (() => number) | undefined;
  readonly machine?: string | undefined;
  /** The real binding unless a test gives a fake one. */
  readonly binding?: TailscaleBinding | undefined;
  /** The local listener serve runs, or why there is none. */
  readonly target: () => Promise<{ readonly target?: ServeTarget | undefined; readonly problem?: string | undefined }>;
  /** The optional auth key, read from the plugin's secrets. */
  readonly readAuthKey: () => Promise<string | undefined>;
  readonly forward?: ConnectionForwarder | undefined;
  /** Another place a line goes, such as a test's array. */
  readonly onLog?: ((message: string) => void) | undefined;
}

/** The node's state directory and log file. */
export function stateDirectory(home: string): string {
  return join(home, "tailscale");
}

export function logPath(home: string): string {
  return join(stateDirectory(home), "tailscale.log");
}

/** The settings a config edit leaves in force, with defaults filled. */
export async function settingsFromConfig(
  home: string,
  fallback: Readonly<Record<string, JsonValue>>,
  machine?: string,
): Promise<TailscaleSettings> {
  try {
    const config = await readConfig(home);
    const entry = config.plugins.find((plugin) => plugin.name === "tailscale");
    const section = prepareSettings(TAILSCALE_SETTINGS, entry?.settings ?? {}, "tailscale");
    return tailscaleSettings(section, machine);
  } catch {
    return tailscaleSettings(fallback, machine);
  }
}

/** The local listener serve runs, or why there is none. */
export async function serveTarget(
  home: string,
): Promise<{ readonly target?: ServeTarget | undefined; readonly problem?: string | undefined }> {
  let config;
  try {
    config = await readConfig(home);
  } catch (error) {
    return { problem: `serve's config cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!config.http.enabled) return { problem: "serve's HTTP interface is off" };
  if (config.http.port === 0) return { problem: "serve's HTTP port is 0; set http.port in config.json" };
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address)),
  );
  const host = config.http.listen.find((address) => own.has(address)) ?? config.http.listen[0];
  if (host === undefined) {
    return { problem: `serve listens on no address this machine has (${config.http.listen.join(", ")})` };
  }
  return { target: { host, port: config.http.port } };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The running node and the object it publishes to. */
export class TailscaleRuntime {
  private readonly options: RuntimeOptions;
  private readonly clock: () => number;
  private settings: TailscaleSettings;
  private node: TailscaleNodeHandle | undefined;
  private loop: TailscaleAcceptLoop | undefined;
  private binding: TailscaleBinding | undefined;
  private target: ServeTarget | undefined;
  private readonly active = new Set<ForwardHandle>();
  private status: NodeData;
  private closing = false;
  private nodeStopping = false;
  private serial: Promise<unknown> = Promise.resolve();

  constructor(options: RuntimeOptions, settings: TailscaleSettings) {
    this.options = options;
    this.clock = options.clock ?? (() => Date.now());
    this.settings = settings;
    this.status = {
      state: "stopped",
      enabled: settings.enabled,
      hostname: settings.hostname,
      checkedAt: this.clock(),
    };
  }

  /** The last status published. */
  data(): NodeData {
    return this.status;
  }

  /** Starts the node when the setting says on, and publishes the first state. */
  async start(): Promise<void> {
    await this.queue(async () => {
      await this.publish(this.status);
      if (this.settings.enabled) await this.startNode();
    });
  }

  /** Follows a config edit: on starts, off stops, a renamed node restarts. */
  async sync(settings: TailscaleSettings): Promise<void> {
    await this.queue(async () => {
      if (this.closing) return;
      const previous = this.settings;
      this.settings = settings;
      if (!settings.enabled) {
        if (this.node !== undefined) await this.stopNode();
        await this.publish(
          stoppedData(this.status, {
            enabled: false,
            hostname: settings.hostname,
            checkedAt: this.clock(),
          }),
        );
        return;
      }
      const moved =
        previous.hostname !== settings.hostname || previous.controlUrl !== settings.controlUrl;
      if (this.node !== undefined && moved) await this.stopNode();
      if (this.node === undefined) await this.startNode();
      else await this.refresh(this.node);
    });
  }

  /** Closes the listener, every connection and the node. */
  async stop(): Promise<void> {
    this.closing = true;
    await this.queue(async () => {
      await this.stopNode();
      await this.publish(
        stoppedData(this.status, {
          enabled: this.settings.enabled,
          hostname: this.settings.hostname,
          checkedAt: this.clock(),
        }),
      );
    });
  }

  /** The line the login action shows. */
  async login(): Promise<string> {
    return this.queue(async () => {
      if (this.node === undefined) {
        return this.status.authUrl === undefined
          ? "Tailscale is off."
          : `Log in to Tailscale: ${this.status.authUrl}`;
      }
      const node = this.node;
      try {
        let status = await node.status();
        await this.publish(
          dataOfStatus(status, {
            enabled: this.settings.enabled,
            hostname: this.settings.hostname,
            checkedAt: this.clock(),
          }),
        );
        if (stateOfStatus(status) === "needs login" && status.authUrl === undefined) {
          await node.loginInteractive();
          status = await node.status();
          await this.publish(
            dataOfStatus(status, {
              enabled: this.settings.enabled,
              hostname: this.settings.hostname,
              checkedAt: this.clock(),
            }),
          );
        }
        if (status.authUrl !== undefined) return `Log in to Tailscale: ${status.authUrl}`;
        return stateOfStatus(status) === "needs login"
          ? "Tailscale is waiting for a login; open its pending item."
          : `Tailscale is ${stateOfStatus(status)}.`;
      } catch (error) {
        await this.say(`tailscale: could not show a login link: ${messageOf(error)}`);
        return `Tailscale could not show a login link: ${messageOf(error)}`;
      }
    });
  }

  /** Logs out, closes the node and deletes its state, so the next start is new. */
  async logout(): Promise<string> {
    return this.queue(async () => {
      const node = this.node;
      if (node !== undefined) {
        try {
          await node.logout();
        } catch (error) {
          await this.say(`tailscale: could not log the node out: ${messageOf(error)}`);
        }
      }
      await this.stopNode();
      try {
        rmSync(stateDirectory(this.options.home), { recursive: true, force: true });
      } catch (error) {
        await this.say(`tailscale: could not remove the node's state: ${messageOf(error)}`);
      }
      this.status = {
        state: "stopped",
        enabled: this.settings.enabled,
        hostname: this.settings.hostname,
        checkedAt: this.clock(),
      };
      await this.publish(this.status);
      return "Tailscale forgot this node.";
    });
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.serial.then(work, work);
    this.serial = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async startNode(): Promise<void> {
    if (this.node !== undefined || this.closing) return;
    let binding = this.options.binding ?? this.binding;
    if (binding === undefined) {
      try {
        binding = createNativeBinding();
      } catch (error) {
        await this.problem(messageOf(error));
        return;
      }
    }
    this.binding = binding;
    const found = await this.options.target();
    const target = found.target;
    if (target === undefined) {
      await this.problem(found.problem ?? "serve's local HTTP listener is not there");
      return;
    }
    let authKey: string | undefined;
    try {
      authKey = await this.options.readAuthKey();
    } catch (error) {
      await this.say(`tailscale: could not read the auth key: ${messageOf(error)}`);
    }
    try {
      const node = await binding.openNode({
        stateDir: stateDirectory(this.options.home),
        hostname: this.settings.hostname,
        logPath: logPath(this.options.home),
        ...(authKey === undefined ? {} : { authKey }),
        ...(this.settings.controlUrl === undefined ? {} : { controlUrl: this.settings.controlUrl }),
      });
      this.node = node;
      this.target = target;
      const loop = node.openListener(80);
      this.loop = loop;
      await loop.ready();
      this.nodeStopping = false;
      void this.accept(loop, node);
      await this.refresh(node);
      if (this.status.state === "needs login" && this.status.authUrl === undefined) {
        try {
          await node.loginInteractive();
          await this.refresh(node);
        } catch (error) {
          await this.say(`tailscale: could not ask for a login link: ${messageOf(error)}`);
        }
      }
    } catch (error) {
      await this.say(`tailscale: the node did not start: ${messageOf(error)}`);
      await this.stopNode();
      await this.problem(`the node did not start: ${messageOf(error)}`);
    }
  }

  private async refresh(node: TailscaleNodeHandle): Promise<void> {
    try {
      const status = await node.status();
      await this.publishStatus(status);
    } catch (error) {
      await this.say(`tailscale: could not read the node's status: ${messageOf(error)}`);
    }
  }

  private async publishStatus(status: TailscaleStatus): Promise<void> {
    await this.publish(
      dataOfStatus(status, {
        enabled: this.settings.enabled,
        hostname: this.settings.hostname,
        checkedAt: this.clock(),
      }),
    );
  }

  private async problem(message: string): Promise<void> {
    await this.say(`tailscale: ${message}`);
    await this.publish(
      stoppedData(this.status, {
        enabled: this.settings.enabled,
        hostname: this.settings.hostname,
        checkedAt: this.clock(),
        note: message,
      }),
    );
  }

  private async accept(loop: TailscaleAcceptLoop, node: TailscaleNodeHandle): Promise<void> {
    try {
      while (!this.nodeStopping && this.node === node) {
        const connection = await loop.next();
        void this.handle(connection, node);
      }
    } catch (error) {
      if (!this.nodeStopping) {
        await this.say(`tailscale: the listener ended: ${messageOf(error)}`);
      }
    }
  }

  private async handle(connection: TailscaleConnection, node: TailscaleNodeHandle): Promise<void> {
    if (this.node !== node || this.nodeStopping || this.closing) {
      this.binding?.closeFd(connection.fd);
      return;
    }
    let who: TailscaleWhois | undefined;
    try {
      who = await node.whois(connection.remoteAddress);
    } catch (error) {
      await this.say(
        `tailscale: whois failed for ${connection.remoteAddress}: ${messageOf(error)}`,
      );
    }
    if (!this.allowed(who)) {
      this.binding?.closeFd(connection.fd);
      await this.say(`tailscale: refused a connection from ${describe(who, connection.remoteAddress)}`);
      return;
    }
    const target = this.target;
    if (target === undefined) {
      this.binding?.closeFd(connection.fd);
      return;
    }
    const forward =
      this.options.forward ??
      ((accepted: TailscaleConnection, at: ServeTarget) =>
        startForward({
          fd: accepted.fd,
          target: at,
          onLog: (line) => {
            void this.say(line);
          },
        }));
    const handle = forward(connection, target);
    this.active.add(handle);
    void handle.done.finally(() => {
      this.active.delete(handle);
    });
  }

  private allowed(who: TailscaleWhois | undefined): boolean {
    if (who === undefined) return false;
    const owner = this.status.selfUserId;
    if (owner !== undefined && who.userId === owner) return true;
    const login = who.loginName?.toLowerCase();
    const id = who.userId === undefined ? undefined : String(who.userId);
    return this.settings.allowUsers.some((user) => {
      const named = user.toLowerCase();
      return named === login || user === id;
    });
  }

  private async stopNode(): Promise<void> {
    this.nodeStopping = true;
    const loop = this.loop;
    const node = this.node;
    this.loop = undefined;
    this.node = undefined;
    this.target = undefined;
    if (loop !== undefined) {
      try {
        await loop.stop();
      } catch (error) {
        await this.say(`tailscale: could not stop the listener: ${messageOf(error)}`);
      }
    }
    for (const handle of [...this.active]) handle.close();
    this.active.clear();
    if (node !== undefined) {
      try {
        await node.close();
      } catch (error) {
        await this.say(`tailscale: could not close the node: ${messageOf(error)}`);
      }
    }
    this.nodeStopping = false;
  }

  private async publish(data: NodeData): Promise<void> {
    this.status = data;
    let previous: NodeData | undefined;
    try {
      const stored = await this.options.store.get(NODE_TYPE, NODE_ID);
      previous = stored === undefined ? undefined : nodeDataOf(stored.data);
    } catch {
      previous = undefined;
    }
    if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return;
    await this.options.store.put(NODE_TYPE, NODE_ID, data, CAUSE);
  }

  private async say(message: string): Promise<void> {
    this.options.onLog?.(message);
    try {
      await this.options.logger.write(`${message}\n`);
    } catch {
      // The node's own log file is the place that must not stop it.
    }
  }
}

/** The description of a caller for the one refusal line. */
function describe(who: TailscaleWhois | undefined, address: string): string {
  if (who === undefined) return address;
  const name = who.loginName ?? who.displayName;
  const id = who.userId === undefined ? undefined : String(who.userId);
  const label = name ?? (id === undefined ? undefined : `user ${id}`);
  return label === undefined ? address : `${label} (${address})`;
}
