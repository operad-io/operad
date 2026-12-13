/**
 * The running node: start it when the setting says on, keep its status on the
 * node object, set the node's Tailscale serve config to the loopback proxy,
 * and close everything when it is turned off or serve stops.
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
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
import { writeFileAtomicSync } from "@operad-io/engine/platform";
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

/** How long a failed logout waits before the first retry; each failure doubles it. */
const LOGOUT_BACKOFF_MS = 1_000;

/** The longest a failed logout waits before another try. */
const LOGOUT_BACKOFF_MAX_MS = 60_000;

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
  /** Called inside the atomic marker write before its rename, for a test. */
  readonly beforeMarkerRename?: ((temporary: string, file: string) => void) | undefined;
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
  /** When the source wrote it, so an answer nobody waited for can go. */
  readonly writtenAt: number;
}

/**
 * The file a source writes so a CLI action can tell it is running. It sits in
 * the home, not in the node's state, so a logout can remove the state without
 * hiding the running source.
 */
export function runtimeMarkerPath(home: string): string {
  return join(home, RUNTIME_FILE);
}

/** Leaves an action for the running source, without an old answer beside it. */
export function writeControlRequest(home: string, action: "logout"): void {
  rmSync(controlReplyPath(home), { force: true });
  // The id tells the source that this is a new ask: it starts the wait over
  // instead of sitting out the delay an earlier ask's failures built up.
  writeControlFile(controlRequestPath(home), { action, id: randomUUID() });
}

/** Removes a request and its answer, so turning the node on cancels it. */
export function clearControl(home: string): void {
  rmSync(controlRequestPath(home), { force: true });
  rmSync(controlReplyPath(home), { force: true });
}

/** Writes the running source's answer for the action that asked. */
function writeControlReply(home: string, reply: ControlReply): void {
  writeControlFile(controlReplyPath(home), reply);
}

/**
 * Writes one control file whole, so a reader in either process sees the old
 * file or the new one. A half-written file would read as unreadable, and the
 * other side would drop the ask or its answer.
 */
function writeControlFile(path: string, value: unknown): void {
  writeFileAtomicSync(path, `${JSON.stringify(value)}\n`);
}

/** Reads the answer to one action, if the running source wrote one. */
export function readControlReply(home: string, action: "logout"): ControlReply | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(controlReplyPath(home), "utf8"));
    if (
      !isRecord(raw) ||
      raw.action !== action ||
      typeof raw.ok !== "boolean" ||
      typeof raw.message !== "string" ||
      typeof raw.writtenAt !== "number"
    ) {
      return undefined;
    }
    return { action, ok: raw.ok, message: raw.message, writtenAt: raw.writtenAt };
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

/**
 * Logs a node that no source of this process holds out of the control server
 * through its state directory, so `logout` does not leave the device listed.
 */
export async function logoutStoredNode(options: {
  readonly home: string;
  readonly binding?: TailscaleBinding | undefined;
  readonly hostname: string;
  readonly controlUrl?: string | undefined;
}): Promise<void> {
  const directory = stateDirectory(options.home);
  if (!existsSync(directory)) return;
  let node: TailscaleNodeHandle | undefined;
  try {
    node = await (options.binding ?? createNativeBinding()).openNode({
      stateDir: directory,
      hostname: options.hostname,
      logPath: logPath(options.home),
      ...(options.controlUrl === undefined ? {} : { controlUrl: options.controlUrl }),
    });
    await node.logout();
  } catch (error) {
    throw new Error(
      `Tailscale could not log this device out of the control server, so its state was kept: ${messageOf(error)}`,
    );
  } finally {
    if (node !== undefined) {
      try {
        await node.close();
      } catch {
        // The logout failure, if any, is the one to report.
      }
    }
  }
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

/**
 * Whether config.json says the node is on right now. A settings value a tick
 * read earlier may have been overtaken by a logout that wrote it off, so this
 * reads the file again before a pending logout is cancelled.
 */
async function configSaysEnabled(home: string): Promise<boolean> {
  try {
    const config = await readConfig(home);
    const entry = config.plugins.find((plugin) => plugin.name === "tailscale");
    const section = prepareSettings(TAILSCALE_SETTINGS, entry?.settings ?? {}, "tailscale");
    return section.enabled === true;
  } catch {
    // A file that cannot be read is not a person turning the node on.
    return false;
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
  /** How many logout attempts in a row failed, and when the next one may run. */
  private logoutFailures = 0;
  private logoutRetryAt: number | undefined;
  /** The id of the request those failures belong to. */
  private logoutRequestId: string | undefined;
  private serial: Promise<unknown> = Promise.resolve();
  private syncSoonRun: Promise<void> | undefined;
  private syncSoonSettings: Promise<TailscaleSettings> | undefined;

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
      // What an earlier source learned about this node is still true: the state
      // directory on disk is the same node, so keep its name and address and
      // only say it is not running now.
      try {
        const stored = await this.options.store.get(NODE_TYPE, NODE_ID);
        if (stored !== undefined) {
          this.status = stoppedData(nodeDataOf(stored.data), {
            enabled: this.settings.enabled,
            hostname: this.settings.hostname,
            checkedAt: this.clock(),
          });
        }
      } catch {
        // The first state is the constructor's when the store cannot be read.
      }
      await this.publish(this.status);
      if (this.settings.enabled) {
        await this.dropControlWhenOn();
        await this.startNode();
      }
    });
  }

  /** Follows a config edit and any action another process left. */
  async sync(
    settings: TailscaleSettings,
    options: { readonly retry?: boolean | undefined } = {},
  ): Promise<void> {
    await this.queue(async () => {
      if (this.closing) return;
      // An answer no action is waiting for any more goes on any pass, whether
      // the node is on or off.
      this.dropStaleControlReply();
      // Turning the node on cancels a logout that is still being tried, also
      // when the setting was edited rather than changed by the action, and
      // also when the source only ever saw it on: a request left over must not
      // run on a later `off`.
      if (settings.enabled) await this.dropControlWhenOn();
      const previous = this.settings;
      this.settings = settings;
      // An action a person ran asks again even after a start failed, while a
      // tick that saw the same failure does not retry it on every pass.
      if (options.retry === true) {
        this.failedKey = undefined;
        this.logoutFailures = 0;
        this.logoutRetryAt = undefined;
      }
      if (!settings.enabled) {
        this.failedKey = undefined;
        // Try the open node first, then turn the device off even when the
        // logout failed; the request and its state stay for a later pass.
        await this.takeControl();
        const note = existsSync(controlRequestPath(this.options.home)) ? this.status.note : undefined;
        if (this.node !== undefined) await this.stopNode();
        await this.publish(
          stoppedData(this.status, {
            enabled: false,
            hostname: settings.hostname,
            checkedAt: this.clock(),
            ...(note === undefined ? {} : { note }),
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

  /**
   * Follows a config edit without making the caller wait on the node, and
   * keeps at most one more sync pending: a tick that arrives while a sync is
   * slow replaces the settings the next pass reads instead of adding a sync
   * to the queue.
   */
  syncSoon(settings: Promise<TailscaleSettings>): Promise<void> {
    this.syncSoonSettings = settings;
    if (this.syncSoonRun !== undefined) return this.syncSoonRun;
    const run = (async () => {
      try {
        while (this.syncSoonSettings !== undefined) {
          const next = this.syncSoonSettings;
          this.syncSoonSettings = undefined;
          try {
            await this.sync(await next);
          } catch (error) {
            await this.say(`tailscale: could not follow the settings: ${messageOf(error)}`);
          }
        }
      } finally {
        this.syncSoonRun = undefined;
      }
    })();
    this.syncSoonRun = run;
    return run;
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
      try {
        const message = await this.logoutNow();
        clearControl(this.options.home);
        return message;
      } catch (error) {
        // A logout that failed in the serve process is retried on a later pass
        // just like one another process asked for; the request it leaves has a
        // new id, so that pass starts the wait over.
        writeControlRequest(this.options.home, "logout");
        throw error;
      }
    });
  }

  private async logoutNow(): Promise<string> {
    try {
      await this.logoutAttempt();
    } catch (error) {
      const reason = messageOf(error);
      await this.say(`tailscale: could not log the node out: ${reason}`);
      await this.publish({
        ...this.status,
        enabled: this.settings.enabled,
        hostname: this.settings.hostname,
        note: reason,
        checkedAt: this.clock(),
      });
      throw error;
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
    return "Tailscale forgot this node.";
  }

  /** One logout attempt: the open node, or the node kept in the state directory. */
  private async logoutAttempt(): Promise<void> {
    const node = this.node;
    if (node !== undefined) {
      try {
        await node.logout();
      } catch (error) {
        throw new Error(
          `Tailscale could not log this device out of the control server, so its state was kept: ${messageOf(error)}`,
        );
      }
      return;
    }
    // The device can be off in a live source; open it from its state, so the
    // logout reaches the control server instead of only deleting the state.
    await logoutStoredNode({
      home: this.options.home,
      binding: this.options.binding ?? this.binding,
      hostname: this.settings.hostname,
      ...(this.settings.controlUrl === undefined ? {} : { controlUrl: this.settings.controlUrl }),
    });
  }

  /**
   * Cancels a logout a later pass would still try, while config.json says the
   * node is on. The settings a pass read may be older than the logout that
   * wrote it off, or older than a file that cannot be read at all, so the file
   * itself has the last word.
   */
  private async dropControlWhenOn(): Promise<void> {
    if (!existsSync(controlRequestPath(this.options.home))) return;
    if (await configSaysEnabled(this.options.home)) clearControl(this.options.home);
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

  /** Performs a request another process left; a failure keeps it for a later pass. */
  private async takeControl(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(controlRequestPath(this.options.home), "utf8"));
    } catch {
      // No request, or one another action already consumed.
      return;
    }
    if (!isRecord(raw) || raw.action !== "logout") {
      rmSync(controlRequestPath(this.options.home), { force: true });
      return;
    }
    // A new ask starts over: it is not held back by the wait an earlier ask's
    // failures built up, so a person who asks again gets an answer at once.
    const id = typeof raw.id === "string" ? raw.id : undefined;
    if (id !== undefined && id !== this.logoutRequestId) {
      this.logoutRequestId = id;
      this.logoutFailures = 0;
      this.logoutRetryAt = undefined;
    }
    // A logout that keeps failing waits longer before each new try, so a tick
    // every second does not open the stored node and log the same line again.
    if (this.logoutRetryAt !== undefined && this.clock() < this.logoutRetryAt) return;
    try {
      const message = await this.logoutNow();
      this.logoutRequestId = undefined;
      this.logoutFailures = 0;
      this.logoutRetryAt = undefined;
      try {
        writeControlReply(this.options.home, {
          action: "logout",
          ok: true,
          message,
          writtenAt: this.clock(),
        });
      } catch (error) {
        await this.say(`tailscale: could not answer the logout request: ${messageOf(error)}`);
      }
      rmSync(controlRequestPath(this.options.home), { force: true });
    } catch (error) {
      const message = messageOf(error);
      try {
        writeControlReply(this.options.home, {
          action: "logout",
          ok: false,
          message,
          writtenAt: this.clock(),
        });
      } catch (writeError) {
        await this.say(`tailscale: could not answer the logout request: ${messageOf(writeError)}`);
      }
      this.logoutFailures += 1;
      this.logoutRetryAt = this.clock() + logoutBackoffMs(this.logoutFailures);
      // The request and the device's state stay, so a later pass tries again.
    }
  }

  /** Removes an answer that no waiting action can read any more. */
  private dropStaleControlReply(): void {
    const path = controlReplyPath(this.options.home);
    if (!existsSync(path)) return;
    const reply = readControlReply(this.options.home, "logout");
    if (reply !== undefined && this.clock() - reply.writtenAt < CONTROL_TIMEOUT_MS) return;
    // Nothing waited this long for it, so no action will read it now.
    rmSync(path, { force: true });
  }

  private writeMarker(): void {
    const path = runtimeMarkerPath(this.options.home);
    try {
      const marker: RuntimeMarker = {
        pid: process.pid,
        state: this.status.state,
        ...(this.status.url === undefined ? {} : { url: this.status.url }),
      };
      const text = `${JSON.stringify(marker)}\n`;
      // Each tick publishes; an unchanged marker is left alone so a reader in
      // another process never sees needless churn.
      try {
        if (readFileSync(path, "utf8") === text) return;
      } catch {
        // No marker yet, or one that is not readable: write it.
      }
      writeFileAtomicSync(path, text, {
        ...(this.options.beforeMarkerRename === undefined
          ? {}
          : { beforeRename: this.options.beforeMarkerRename }),
      });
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

/** How long a logout that failed this many times in a row waits before another try. */
function logoutBackoffMs(failures: number): number {
  const doubled = LOGOUT_BACKOFF_MS * 2 ** Math.min(failures - 1, 16);
  return Math.min(LOGOUT_BACKOFF_MAX_MS, doubled);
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
