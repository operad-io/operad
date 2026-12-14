/**
 * The `tailscale` plugin: an embedded tailnet node that forwards to this
 * home's serve. The node is off unless its `enabled` setting is true.
 */

import { rmSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };
import {
  definePlugin,
  messageOf,
  type ActionContext,
  type ActionTypeDefinition,
  type JsonValue,
  type ObjectTypeDefinition,
  type SectionContent,
  type SourceContext,
  type SourceHandle,
} from "@operad-io/engine";
import type { TailscaleBinding } from "./binding.ts";
import { findLibraryPath, libraryMissingMessage } from "./ffi.ts";
import type { RuntimeOptions } from "./runtime.ts";
import {
  clearControl,
  controlReplyPath,
  logoutStoredNode,
  runtimeIsLive,
  serveTarget,
  settingsFromConfig,
  stateDirectory,
  TailscaleRuntime,
  waitForControlReply,
  writeControlRequest,
} from "./runtime.ts";
import { AUTH_KEY_SECRET, defaultHostname, tailscaleSettings, TAILSCALE_SETTINGS } from "./settings.ts";
import {
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  STATUS_SECTION,
  statusMarkdown,
  stoppedData,
  type NodeData,
} from "./status.ts";

/** The running node per home, so an action in the serve process reaches it. */
const runtimes = new Map<string, TailscaleRuntime>();

/** The runtime of one home, for an action or a test. */
export function runtimeFor(home: string): TailscaleRuntime | undefined {
  return runtimes.get(home);
}

export interface TailscalePluginOptions {
  readonly binding?: TailscaleBinding | undefined;
  readonly clock?: (() => number) | undefined;
  readonly machine?: string | undefined;
  readonly target?: RuntimeOptions["target"] | undefined;
  /** How long a logout action waits for the running source's answer. */
  readonly controlTimeoutMs?: number | undefined;
  readonly controlClock?: (() => number) | undefined;
  readonly controlWait?: ((ms: number) => Promise<void>) | undefined;
}

function dataOf(settings: Readonly<Record<string, JsonValue>>, machine: string | undefined): NodeData {
  const values = tailscaleSettings(settings, machine);
  return {
    state: "stopped",
    enabled: values.enabled,
    hostname: values.hostname,
  };
}

/**
 * Writes `enabled`. The change names the value the file holds now, which is
 * absent while the setting is at its default, so it is read, not assumed.
 */
async function setEnabled(changes: NonNullable<ActionContext["changes"]>, enabled: boolean): Promise<void> {
  const preview = await changes.previewSetting("tailscale", "enabled", enabled);
  await changes.applySetting("tailscale", "enabled", {
    ...(preview.before === undefined ? {} : { before: preview.before }),
    after: enabled,
  });
}

/** The on and off actions change the setting and the running node. */
function switchAction(enabled: boolean, machine: string | undefined): ActionTypeDefinition {
  return {
    name: enabled ? "on" : "off",
    on: NODE_TYPE,
    rank: () => (enabled ? 0 : 10),
    when: (state) =>
      enabled ? state.enabled !== true || state.state === "stopped" : state.enabled === true || state.state !== "stopped",
    async run(ctx) {
      // Turning the node on again cancels a logout that is still being tried.
      if (enabled) clearControl(ctx.home);
      if ((ctx.settings.enabled === true) !== enabled) {
        if (ctx.changes === undefined) {
          throw new Error("this host cannot change a setting");
        }
        await setEnabled(ctx.changes, enabled);
      }
      const runtime = runtimes.get(ctx.home);
      if (runtime !== undefined) {
        await runtime.sync(
          await settingsFromConfig(ctx.home, { ...ctx.settings, enabled }, machine),
          { retry: true },
        );
        const data = runtime.data();
        if (enabled && data.state === "stopped" && data.note !== undefined) {
          return `Tailscale is on, but the device is not running: ${data.note}`;
        }
      } else {
        const stored = await ctx.store.get(NODE_TYPE, NODE_ID);
        const data = stored === undefined ? dataOf(ctx.settings, machine) : nodeDataOf(stored.data);
        const next = enabled
          ? { ...data, enabled }
          : stoppedData(data, {
              enabled: false,
              hostname: data.hostname ?? defaultHostname(machine),
              checkedAt: Date.now(),
            });
        await ctx.store.put(NODE_TYPE, NODE_ID, next, "tailscale/action");
      }
      return enabled ? "Tailscale is on." : "Tailscale is off.";
    },
  };
}

const loginAction: ActionTypeDefinition = {
  name: "login",
  on: NODE_TYPE,
  rank: () => 1,
  when: (state) => state.state === "needs login",
  async run(ctx) {
    const runtime = runtimes.get(ctx.home);
    if (runtime !== undefined) return await runtime.login();
    const data = nodeDataOf(ctx.object.data);
    if (data.authUrl !== undefined) return `Log in to Tailscale: ${data.authUrl}`;
    return data.state === "needs login"
      ? "Tailscale is waiting for a login; open its pending item."
      : "Tailscale is not waiting for a login.";
  },
};

function logoutAction(
  machine: string | undefined,
  options: TailscalePluginOptions,
): ActionTypeDefinition {
  const binding = options.binding;
  return {
    name: "logout",
    on: NODE_TYPE,
    rank: () => 20,
    when: (state) => state.state !== "stopped" || typeof state.selfName === "string",
    async run(ctx) {
      if (ctx.settings.enabled === true) {
        if (ctx.changes === undefined) throw new Error("this host cannot change a setting");
        await setEnabled(ctx.changes, false);
      }
      const runtime = runtimes.get(ctx.home);
      if (runtime !== undefined) return await runtime.logout();
      if (runtimeIsLive(ctx.home)) {
        writeControlRequest(ctx.home, "logout");
        const reply = await waitForControlReply(ctx.home, "logout", {
          ...(options.controlTimeoutMs === undefined ? {} : { timeoutMs: options.controlTimeoutMs }),
          ...(options.controlClock === undefined ? {} : { clock: options.controlClock }),
          ...(options.controlWait === undefined ? {} : { wait: options.controlWait }),
        });
        if (reply === undefined) {
          return "Tailscale logout is still pending; the running serve will try it again.";
        }
        rmSync(controlReplyPath(ctx.home), { force: true });
        return reply.message;
      }
      // No source holds the node here: open it from its state and log it out
      // before removing the state, so the device does not stay in the tailnet.
      const settings = await settingsFromConfig(
        ctx.home,
        { ...ctx.settings, enabled: false },
        machine,
      );
      await logoutStoredNode({
        home: ctx.home,
        ...(binding === undefined ? {} : { binding }),
        hostname: settings.hostname,
        ...(settings.controlUrl === undefined ? {} : { controlUrl: settings.controlUrl }),
      });
      try {
        rmSync(stateDirectory(ctx.home), { recursive: true, force: true });
      } catch (error) {
        throw new Error(`Tailscale could not remove its node state: ${messageOf(error)}`);
      }
      const data = nodeDataOf(ctx.object.data);
      await ctx.store.put(
        NODE_TYPE,
        NODE_ID,
        {
          state: "stopped",
          enabled: false,
          hostname: data.hostname ?? defaultHostname(machine),
          checkedAt: Date.now(),
        },
        "tailscale/action",
      );
      // No source will perform a request left by an earlier attempt, and the
      // node it named is gone: it must not log out a later node.
      clearControl(ctx.home);
      return "Tailscale forgot this node.";
    },
  };
}

/** The object type and its one page. */
function nodeObject(machine: string | undefined): ObjectTypeDefinition {
  return {
    name: NODE_TYPE,
    prepare: async ({ store, settings }) => {
      const stored = await store.get(NODE_TYPE, NODE_ID);
      if (stored !== undefined) return;
      await store.put(NODE_TYPE, NODE_ID, dataOf(settings, machine), "tailscale/ready");
    },
  };
}

/** Builds the plugin; a test gives its own binding, clock and machine. */
export function createTailscalePlugin(options: TailscalePluginOptions = {}) {
  return definePlugin({
    name: "tailscale",
    kind: "domain",
    version: pkg.version,
    settings: TAILSCALE_SETTINGS,
    objects: [nodeObject(options.machine)],
    actions: [
      switchAction(true, options.machine),
      switchAction(false, options.machine),
      loginAction,
      logoutAction(options.machine, options),
    ],
    views: {
      [NODE_TYPE]: {
        row: (object) => {
          const data = nodeDataOf(object.data);
          return {
            id: object.id,
            title: data.selfName ?? data.hostname ?? "Tailscale",
            state: data.state,
            ...(data.selfAddress === undefined ? {} : { note: data.selfAddress }),
            ...(data.state === "running" ? { mark: "running" as const } : {}),
            ...(data.state === "needs login" ? { waiting: true } : {}),
          };
        },
        sections: () => [{ id: STATUS_SECTION, title: "Status" }],
        load: (_ctx, object): SectionContent => ({
          markdown: statusMarkdown(nodeDataOf(object.data)),
        }),
      },
    },
    async standing(ctx) {
      const stored = await ctx.store.get(NODE_TYPE, NODE_ID);
      if (stored === undefined) return [];
      const data = nodeDataOf(stored.data);
      if (data.state !== "needs login" || data.authUrl === undefined) return [];
      return [
        {
          id: "login",
          prompt: `Open this link to log in to Tailscale: ${data.authUrl}`,
          object: { type: NODE_TYPE, id: NODE_ID },
          actions: ["tailscale:login", "tailscale:off"],
        },
      ];
    },
    async check() {
      if (findLibraryPath() !== undefined) {
        return { note: "the tailscale library is installed", missing: [] };
      }
      const missing = [
        {
          name: "library",
          description: libraryMissingMessage(),
        },
      ];
      return {
        note: libraryMissingMessage(),
        missing,
      };
    },
    onTick: (ctx) => {
      const runtime = runtimes.get(ctx.home);
      if (runtime === undefined) return;
      void runtime.syncSoon(settingsFromConfig(ctx.home, ctx.settings, options.machine));
    },
    async start(ctx: SourceContext): Promise<SourceHandle> {
      const settings = await settingsFromConfig(ctx.home, ctx.settings, options.machine);
      const runtime = new TailscaleRuntime(
        {
          home: ctx.home,
          store: ctx.store,
          logger: ctx.logger,
          ...(options.clock === undefined ? {} : { clock: options.clock }),
          ...(options.binding === undefined ? {} : { binding: options.binding }),
          target: options.target ?? (() => serveTarget(ctx.home)),
          readAuthKey: async () => (await ctx.secrets.get(AUTH_KEY_SECRET))?.reveal(),
        },
        settings,
      );
      runtimes.set(ctx.home, runtime);
      try {
        await runtime.start();
      } catch (error) {
        await ctx.logger.write(`tailscale: ${messageOf(error)}\n`).catch(() => undefined);
      }
      return {
        stop: async () => {
          await runtime.stop();
          if (runtimes.get(ctx.home) === runtime) runtimes.delete(ctx.home);
        },
      };
    },
  });
}

export default createTailscalePlugin();

export * from "./binding.ts";
export * from "./ffi.ts";
export * from "./native.ts";
export * from "./proxy.ts";
export * from "./runtime.ts";
export * from "./settings.ts";
export * from "./status.ts";
