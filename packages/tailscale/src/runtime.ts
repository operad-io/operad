/**
 * The running node: start it when the setting says on, keep its status on the
 * node object, set the node's Tailscale serve config to the loopback proxy,
 * and close everything when it is turned off or serve stops.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import { waitForChange } from "@operad-io/engine/platform";
import {
  isRecord,
  messageOf,
  prepareSettings,
  readConfig,
  type JsonValue,
  type ObjectStore,
} from "@operad-io/engine";
import type {
  TailscaleBinding,
  TailscaleNodeHandle,
  TailscaleServeConfig,
  TailscaleStatus,
  TailscaleWhois,
} from "./binding.ts";
import { createNativeBinding } from "./native.ts";
import {
  forwardedAddress,
  loginAllowed,
  startTailscaleProxy,
  tailscaleLogin,
  whoisAllowed,
  type ServeTarget,
  type TailscaleProxy,
} from "./proxy.ts";
import { tailscaleSettings, TAILSCALE_SETTINGS, type TailscaleSettings } from "./settings.ts";
import {
  dataOfStatus,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  serveModeOf,
  stateOfStatus,
  stoppedData,
  type NodeData,
  type ServeMode,
} from "./status.ts";

/** The cause written on each status change of the node object. */
const CAUSE = "tailscale/status";

/** The request a CLI action leaves for the running source. */
const CONTROL_FILE = "tailscale-control.json";

/** The answer the running source leaves for the action that asked. */
const CONTROL_REPLY_FILE = "tailscale-control-reply.json";

/** How long a CLI action waits for the running source's answer. */
export const CONTROL_TIMEOUT_MS = 5_000;

/** How often a waiting CLI action checks for the answer. */
const CONTROL_POLL_MS = 50;

/** What the running source records so an action can tell it is there. */
const RUNTIME_FILE = "tailscale-runtime.json";

/** What the manager writes its log through. */
export interface RuntimeLogger {
  write(text: string): Promise<unknown>;
}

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

/** The file an action writes for the running source. */
export function controlRequestPath(home: string): string {
  return join(home, CONTROL_FILE);
}

/** The file the running source answers the action in. */
export function controlReplyPath(home: string): string {
  return join(home, CONTROL_REPLY_FILE);
}

/** What the running source answered a logout action. */
export interface ControlReply {
  readonly action: "logout";
  readonly ok: boolean;
  readonly message: string;
}

/** What one logout attempt did. */
interface LogoutOutcome {
  readonly ok: boolean;
  readonly message: string;
}

/** The file a source writes so a CLI action can tell it is running. */
export function runtimeMarkerPath(home: string): string {
  return join(stateDirectory(home), RUNTIME_FILE);
}

/** Leaves an action for the running source, without an old answer beside it. */
export function writeControlRequest(home: string, action: "logout"): void {
  rmSync(controlReplyPath(home), { force: true });
  writeFileSync(controlRequestPath(home), `${JSON.stringify({ action })}\n`);
}

/** Removes a request and its answer, so turning the node on cancels it. */
export function clearControl(home: string): void {
  rmSync(controlRequestPath(home), { force: true });
  rmSync(controlReplyPath(home), { force: true });
}

/** Writes the running source's answer for the action that asked. */
function writeControlReply(home: string, reply: ControlReply): void {
  writeFileSync(controlReplyPath(home), `${JSON.stringify(reply)}\n`);
}

/** Reads the answer to one action, if the running source wrote one. */
export function readControlReply(home: string, action: "logout"): ControlReply | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(controlReplyPath(home), "utf8"));
    if (
      !isRecord(raw) ||
      raw.action !== action ||
      typeof raw.ok !== "boolean" ||
      typeof raw.message !== "string"
    ) {
      return undefined;
    }
    return { action, ok: raw.ok, message: raw.message };
  } catch {
    return undefined;
  }
}

/** What a waiting action may inject: its deadline, timer and clock. */
export interface ControlWaitOptions {
  readonly timeoutMs?: number | undefined;
  readonly pollMs?: number | undefined;
  readonly clock?: (() => number) | undefined;
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * Waits for the running source to answer an action, for a limited time. An
 * action that gets no answer says the request is still pending and leaves it
 * for a later source pass.
 */
export async function waitForControlReply(
  home: string,
  action: "logout",
  options: ControlWaitOptions = {},
): Promise<ControlReply | undefined> {
  const clock = options.clock ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? CONTROL_TIMEOUT_MS;
  const pollMs = options.pollMs ?? CONTROL_POLL_MS;
  const wait =
    options.wait ??
    ((ms: number) => waitForChange(home, basename(controlReplyPath(home)), ms));
  const deadline = clock() + timeoutMs;
  for (;;) {
    const reply = readControlReply(home, action);
    if (reply !== undefined) return reply;
    if (clock() >= deadline) return undefined;
    await wait(Math.max(1, Math.min(pollMs, deadline - clock())));
  }
}

/** What the running source records, for an action or `pair` in another process. */
interface RuntimeMarker {
  readonly pid: number;
  readonly state?: string | undefined;
  readonly url?: string | undefined;
}

function readMarker(home: string): RuntimeMarker | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(runtimeMarkerPath(home), "utf8"));
    if (!isRecord(raw) || typeof raw.pid !== "number" || !Number.isInteger(raw.pid) || raw.pid <= 1) {
      return undefined;
    }
    return {
      pid: raw.pid,
      ...(typeof raw.state === "string" ? { state: raw.state } : {}),
      ...(typeof raw.url === "string" && raw.url.length > 0 ? { url: raw.url } : {}),
    };
  } catch {
    return undefined;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether a source of this home is still running in another process. */
export function runtimeIsLive(home: string): boolean {
  const marker = readMarker(home);
  return marker !== undefined && processIsAlive(marker.pid);
}

/**
 * The tailnet URL a client can pair with, while the node of this home runs. It is
 * undefined when no source runs, when the node is not running yet, or when it
 * knows no tailnet name.
 */
export function tailnetUrlFor(home: string): string | undefined {
  const marker = readMarker(home);
  if (marker === undefined || marker.state !== "running" || marker.url === undefined) return undefined;
  return processIsAlive(marker.pid) ? marker.url : undefined;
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
    return { problem: `serve's config cannot be read: ${messageOf(error)}` };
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

/** The Tailscale serve config that sends the tailnet to one proxy. */
export function serveConfigFor(mode: ServeMode, proxyUrl: string): TailscaleServeConfig {
  return {
    TCP: { [String(mode.port)]: mode.https ? { HTTPS: true } : { HTTP: true } },
    Web: {
      [`${mode.fqdn}:${mode.port}`]: {
        Handlers: { "/": { Proxy: proxyUrl } },
      },
    },
  };
}

/** The running node and the object it publishes to. */
export class TailscaleRuntime {
  private readonly options: RuntimeOptions;
  private readonly clock: () => number;
  private settings: TailscaleSettings;
  private node: TailscaleNodeHandle | undefined;
  private binding: TailscaleBinding | undefined;
  private target: ServeTarget | undefined;
  private proxy: TailscaleProxy | undefined;
  private status: NodeData;
  private closing = false;
  private serveConfigured = false;
  private serveAttemptedFor: string | undefined;
  private failedKey: string | undefined;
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

  /** The loopback proxy, once the node has one. */
  proxyUrl(): string | undefined {
    return this.proxy?.url;
  }

  /** Starts the node when the setting says on, and publishes the first state. */
  async start(): Promise<void> {
    await this.queue(async () => {
      this.writeMarker();
      await this.publish(this.status);
      if (this.settings.enabled) await this.startNode();
    });
  }

  /** Follows a config edit and any action another process left. */
  async sync(settings: TailscaleSettings): Promise<void> {
    await this.queue(async () => {
      if (this.closing) return;
      // A logout that failed stays in force: its request is tried again on this
      // pass, and the node keeps its state until it succeeds or someone turns
      // the node on again.
      if (await this.takeControl()) return;
      const previous = this.settings;
      this.settings = settings;
      if (!settings.enabled) {
        this.failedKey = undefined;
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
      if (this.node === undefined) {
        if (this.failedKey === this.settingsKey()) return;
        await this.startNode();
      } else {
        await this.refresh(this.node);
      }
    });
  }

  /** Closes the serve config, the proxy and the node. */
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
      this.clearMarker();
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
        await this.publishStatus(status);
        if (stateOfStatus(status) === "needs login" && status.authUrl === undefined) {
          await node.loginInteractive();
          status = await node.status();
          await this.publishStatus(status);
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
      const outcome = await this.logoutNow();
      if (outcome.ok) {
        clearControl(this.options.home);
      } else {
        // A logout that failed in the serve process is retried on a later pass
        // just like one another process asked for.
        writeControlRequest(this.options.home, "logout");
      }
      return outcome.message;
    });
  }

  private async logoutNow(): Promise<LogoutOutcome> {
    const node = this.node;
    if (node !== undefined) {
      try {
        await node.logout();
      } catch (error) {
        const reason = messageOf(error);
        await this.say(`tailscale: could not log the node out: ${reason}`);
        const note = `could not log the node out: ${reason}`;
        await this.publish({
          ...this.status,
          enabled: this.settings.enabled,
          hostname: this.settings.hostname,
          note,
          checkedAt: this.clock(),
        });
        return {
          ok: false,
          message: `Tailscale could not log this node out: ${reason}; it will try again later.`,
        };
      }
    }
    await this.stopNode();
    try {
      rmSync(stateDirectory(this.options.home), { recursive: true, force: true });
    } catch (error) {
      await this.say(`tailscale: could not remove the node's state: ${messageOf(error)}`);
    }
    this.settings = { ...this.settings, enabled: false };
    this.status = {
      state: "stopped",
      enabled: false,
      hostname: this.settings.hostname,
      checkedAt: this.clock(),
    };
    await this.publish(this.status);
    return { ok: true, message: "Tailscale forgot this node." };
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.serial.then(work, work);
    this.serial = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private settingsKey(): string {
    return JSON.stringify({
      enabled: this.settings.enabled,
      hostname: this.settings.hostname,
      controlUrl: this.settings.controlUrl ?? "",
    });
  }

  private async startNode(): Promise<void> {
    if (this.node !== undefined || this.closing) return;
    this.writeMarker();
    const key = this.settingsKey();
    try {
      let binding = this.options.binding ?? this.binding;
      if (binding === undefined) binding = createNativeBinding();
      this.binding = binding;
      const found = await this.options.target();
      const target = found.target;
      if (target === undefined) {
        throw new Error(found.problem ?? "serve's local HTTP listener is not there");
      }
      let authKey: string | undefined;
      try {
        authKey = await this.options.readAuthKey();
      } catch (error) {
        await this.say(`tailscale: could not read the auth key: ${messageOf(error)}`);
      }
      const node = await binding.openNode({
        stateDir: stateDirectory(this.options.home),
        hostname: this.settings.hostname,
        logPath: logPath(this.options.home),
        ...(authKey === undefined ? {} : { authKey }),
        ...(this.settings.controlUrl === undefined ? {} : { controlUrl: this.settings.controlUrl }),
      });
      this.node = node;
      this.target = target;
      this.proxy = await startTailscaleProxy({
        target,
        authorize: (request) => this.authorize(request),
        onLog: (line) => {
          void this.say(line);
        },
      });
      await this.refresh(node);
      if (this.status.state === "needs login" && this.status.authUrl === undefined) {
        try {
          await node.loginInteractive();
          await this.refresh(node);
        } catch (error) {
          await this.say(`tailscale: could not ask for a login link: ${messageOf(error)}`);
        }
      }
      this.failedKey = undefined;
    } catch (error) {
      await this.stopNode();
      this.failedKey = key;
      await this.problem(`the node did not start: ${messageOf(error)}`);
    }
  }

  private async refresh(node: TailscaleNodeHandle): Promise<void> {
    try {
      const status = await node.status();
      await this.publishStatus(status);
      if (stateOfStatus(status) === "running") await this.configureServe(node, status);
    } catch (error) {
      await this.say(`tailscale: could not read the node's status: ${messageOf(error)}`);
    }
  }

  private async configureServe(node: TailscaleNodeHandle, status: TailscaleStatus): Promise<void> {
    const proxy = this.proxy;
    const mode = serveModeOf(status);
    if (proxy === undefined || mode === undefined) return;
    const key = JSON.stringify({ mode, proxy: proxy.url });
    // Only a config that reached the node counts as attempted, so a LocalAPI
    // error that did not is tried again on a later tick instead of leaving the
    // node running with nothing served until it is turned off and on.
    if (this.serveConfigured && this.serveAttemptedFor === key) return;
    try {
      await node.setServeConfig(serveConfigFor(mode, proxy.url));
      this.serveConfigured = true;
      this.serveAttemptedFor = key;
    } catch (error) {
      this.serveConfigured = false;
      this.serveAttemptedFor = undefined;
      await this.say(`tailscale: could not set the node's serve config: ${messageOf(error)}`);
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

  private async authorize(request: Request): Promise<boolean> {
    const node = this.node;
    if (node === undefined) return false;
    const login = tailscaleLogin(request.headers.get("tailscale-user-login"));
    if (login !== undefined && loginAllowed(login, this.status.selfLogin, this.settings.allowUsers)) {
      return true;
    }
    const address = forwardedAddress(request.headers.get("x-forwarded-for"));
    if (address === undefined) {
      await this.say(
        login === undefined
          ? "tailscale: refused a connection with no tailnet identity"
          : `tailscale: refused a connection from ${login}`,
      );
      return false;
    }
    let who: TailscaleWhois | undefined;
    try {
      who = await node.whois(address);
    } catch (error) {
      await this.say(
        `tailscale: refused a connection from ${login ?? address}: whois failed: ${messageOf(error)}`,
      );
      return false;
    }
    const allowed = whoisAllowed(who, this.settings.allowUsers, this.status.selfUserId);
    if (!allowed) {
      await this.say(`tailscale: refused a connection from ${login ?? describe(who, address)}`);
    }
    return allowed;
  }

  private async stopNode(): Promise<void> {
    const node = this.node;
    const proxy = this.proxy;
    this.node = undefined;
    this.proxy = undefined;
    this.target = undefined;
    this.serveAttemptedFor = undefined;
    if (node !== undefined && this.serveConfigured) {
      try {
        await node.setServeConfig({});
      } catch (error) {
        await this.say(`tailscale: could not clear the node's serve config: ${messageOf(error)}`);
      }
    }
    this.serveConfigured = false;
    if (proxy !== undefined) {
      try {
        await proxy.stop();
      } catch (error) {
        await this.say(`tailscale: could not stop the loopback proxy: ${messageOf(error)}`);
      }
    }
    if (node !== undefined) {
      try {
        await node.close();
      } catch (error) {
        await this.say(`tailscale: could not close the node: ${messageOf(error)}`);
      }
    }
  }

  private async publish(data: NodeData): Promise<void> {
    this.status = data;
    // The marker follows the status, so an action or `pair` in another process
    // reads the state and the tailnet URL of the node that is really running.
    this.writeMarker();
    let previous: NodeData | undefined;
    try {
      const stored = await this.options.store.get(NODE_TYPE, NODE_ID);
      previous = stored === undefined ? undefined : nodeDataOf(stored.data);
    } catch {
      previous = undefined;
    }
    if (
      previous !== undefined &&
      JSON.stringify({ ...previous, checkedAt: undefined }) ===
        JSON.stringify({ ...data, checkedAt: undefined })
    ) {
      return;
    }
    await this.options.store.put(NODE_TYPE, NODE_ID, data, CAUSE);
  }

  /** Performs a request another process left; true while a failed one remains. */
  private async takeControl(): Promise<boolean> {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(controlRequestPath(this.options.home), "utf8"));
    } catch {
      // No request, or one another action already consumed.
      return false;
    }
    if (!isRecord(raw) || raw.action !== "logout") {
      rmSync(controlRequestPath(this.options.home), { force: true });
      return false;
    }
    const outcome = await this.logoutNow();
    try {
      writeControlReply(this.options.home, { action: "logout", ok: outcome.ok, message: outcome.message });
    } catch (error) {
      await this.say(`tailscale: could not answer the logout request: ${messageOf(error)}`);
    }
    if (outcome.ok) {
      rmSync(controlRequestPath(this.options.home), { force: true });
      return false;
    }
    return true;
  }

  private writeMarker(): void {
    try {
      mkdirSync(stateDirectory(this.options.home), { recursive: true });
      const marker: RuntimeMarker = {
        pid: process.pid,
        state: this.status.state,
        ...(this.status.url === undefined ? {} : { url: this.status.url }),
      };
      writeFileSync(runtimeMarkerPath(this.options.home), `${JSON.stringify(marker)}\n`);
    } catch (error) {
      void this.say(`tailscale: could not record the running source: ${messageOf(error)}`);
    }
  }

  private clearMarker(): void {
    try {
      rmSync(runtimeMarkerPath(this.options.home), { force: true });
    } catch {
      // A marker that cannot be removed is a later action's false positive.
    }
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
  if (who.tags !== undefined && who.tags.length > 0) return `${who.tags.join(", ")} (${address})`;
  const name = who.loginName ?? who.displayName;
  const id = who.userId === undefined ? undefined : String(who.userId);
  const label = name ?? (id === undefined ? undefined : `user ${id}`);
  return label === undefined ? address : `${label} (${address})`;
}
