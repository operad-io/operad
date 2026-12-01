/**
 * A bot proposes turning a plugin on or off and changing a plugin's setting
 * (ADR 0030 D24): the change is checked when it is proposed, shown whole, and
 * made only when a person approves it.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createViews,
  definePlugin,
  setPluginEnabled,
  type PluginRegistryOptions,
  type PluginSwitch,
  type PluginSwitchRequest,
} from "@operad-io/engine";
import { PROPOSAL_TYPE, proposalData, proposalReview } from "../src/index.ts";
import { cleanupRoots, rig, writePlugins } from "./support.ts";

afterAll(cleanupRoots);

/** A plugin with settings a proposal may change and settings only the person may. */
function gadget() {
  return definePlugin({
    name: "gadget",
    kind: "domain",
    version: "0.0.0",
    settings: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1, default: "gadget" },
        retries: { type: "integer", minimum: 1 },
        limits: { type: "object", additionalProperties: { type: "integer", minimum: 1 } },
        users: { type: "array", items: { type: "integer" }, personOnly: true },
        accessLevel: { type: "string" },
        denyPaths: { type: "array", items: { type: "string" } },
        apiKey: { type: "string" },
        apiTokens: { type: "string" },
        authPath: { type: "string" },
        maxTurns: { type: "integer" },
        sandbox: { type: "object", properties: { allow: { type: "array", items: { type: "string" } } } },
        guarded: { type: "object", properties: { folder: { type: "string", personOnly: true } } },
        options: { type: "object" },
        locked: { type: "object", personOnly: true, properties: { folder: { type: "string" } } },
      },
      additionalProperties: false,
    },
  });
}

/** A plugin that is on and not set up. */
function unready() {
  return definePlugin({
    name: "unready",
    kind: "domain",
    version: "0.0.0",
    check: () => ({ missing: [{ name: "install", description: "its package is not installed" }] }),
  });
}

interface Switched {
  readonly plugin: string;
  readonly enabled: boolean;
  readonly request: PluginSwitchRequest;
}

const OFFERED = { codex: "@operad-io/harness-codex", dev: "@operad-io/dev", pool: "@operad-io/pool" };

async function setup(options: { readonly switchPlugin?: PluginSwitch } = {}) {
  const switched: Switched[] = [];
  let home = "";
  const registry: Partial<PluginRegistryOptions> = {
    off: ["codex", "dev", "pool"],
    needs: { dev: ["pool", "shell"] },
    switchPlugin: async (plugin, enabled, request) => {
      switched.push({ plugin, enabled, request });
      if (options.switchPlugin !== undefined) return options.switchPlugin(plugin, enabled, request);
      await setPluginEnabled(home, plugin, enabled, { optional: OFFERED });
      return { installing: false };
    },
    settings: { gadget: { command: "gadgit" } },
  };
  const r = await rig({}, ["claude", "pi"], undefined, [gadget(), unready()], {}, registry);
  home = r.home;
  writePlugins(r.home, {
    chat: { module: "@operad-io/chat", enabled: true },
    bot: { module: "@operad-io/bot", enabled: true },
    gadget: { module: "gadget", enabled: true, settings: { command: "gadgit", limits: { a: 1 } } },
    shell: { module: "@operad-io/shell", enabled: true },
    pi: { module: "@operad-io/harness-pi", enabled: false },
    unready: { module: "unready", enabled: true },
  });
  const chat = await r.open("default");
  await r.say(chat, "set it up");
  await r.reply(chat);

  /** What the chat's agent runs through operad's `command` tool. */
  const proposes = async (args: readonly string[], input = ""): Promise<string> => {
    const run = await r.registry.runCommand(["bot", "plugin", "default", ...args], {
      cwd: r.root,
      input,
      caller: `chat:${chat}`,
    });
    return String(run?.value);
  };
  const config = (): Record<string, { enabled?: boolean; settings?: Record<string, unknown> }> =>
    (
      JSON.parse(readFileSync(join(r.home, "config.json"), "utf8")) as {
        plugins: Record<string, { enabled?: boolean; settings?: Record<string, unknown> }>;
      }
    ).plugins;
  /** The pending items the chat shows: those that cover it. */
  const waiting = async () =>
    (await r.registry.standing()).filter((item) => item.covers?.includes(`chat:${chat}`) === true);
  const tail = async (): Promise<string | undefined> => {
    const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
    try {
      return (await views.section(`chat:${chat}`, "transcript")).tail;
    } finally {
      views.close();
    }
  };
  /** Answers the one proposal in the chat, as any client does. */
  const answer = async (action: "approve" | "reject"): Promise<string> => {
    const [item] = await waiting();
    if (item?.object === undefined) throw new Error("the chat shows nothing");
    const views = createViews({ registry: r.registry, store: r.store, onLog: () => undefined });
    try {
      const done = await views.act(`bot:${action}`, `${PROPOSAL_TYPE}:${item.object.id}`, {
        actor: { via: "ios", id: "me" },
      });
      return JSON.stringify(done);
    } finally {
      views.close();
    }
  };
  const proposals = async () => (await r.store.list(PROPOSAL_TYPE)).objects;
  return { r, chat, switched, proposes, config, waiting, tail, answer, proposals };
}

describe("a bot proposes turning a plugin on or off", () => {
  test("the chat shows the change, and approving it there turns the plugin on", async () => {
    const s = await setup();
    const said = await s.proposes(["codex", "on"]);
    expect(said).toContain('proposed "Plugin codex: off → on"');
    expect(s.config().codex).toBeUndefined();

    const [item] = await s.waiting();
    expect(item?.prompt).toBe("Plugin codex: off → on, proposed by bot default, is waiting for your review");
    // A client that draws no card, as the terminal's, shows this text.
    expect(await s.tail()).toStartWith("**Pending:** Plugin codex: off → on\n");

    expect(await s.answer("approve")).toContain("applied proposal");
    expect(s.config().codex?.enabled).toBe(true);
    expect(s.switched.map(({ plugin, enabled, request }) => ({ plugin, enabled, actor: request.actor }))).toEqual([
      { plugin: "codex", enabled: true, actor: { via: "ios", id: "me" } },
    ]);
    expect(await s.waiting()).toEqual([]);
    expect(await s.tail()).toBeUndefined();
  });

  test("turning one off is proposed and approved the same way, and rejecting changes nothing", async () => {
    const s = await setup();
    await s.proposes(["gadget", "off"]);
    await s.answer("reject");
    expect(s.config().gadget?.enabled).toBe(true);
    expect(s.switched).toEqual([]);
    await s.proposes(["gadget", "off"]);
    await s.answer("approve");
    expect(s.config().gadget?.enabled).toBe(false);
  });

  test("the review names the plugins that are turned on with it", async () => {
    const s = await setup();
    await s.proposes(["dev", "on"]);
    const [proposal] = await s.proposals();
    if (proposal === undefined) throw new Error("no proposal");
    // `shell` is on already, so only `pool` is added.
    expect(proposalReview(proposal)).toContain("- Plugin: dev\n- Before: off\n- After: on\n- Also turned on, because it needs them: pool");
    expect((await s.waiting())[0]?.prompt).toContain("Plugin dev: off → on (also turns on pool)");
  });

  test("a change that changes nothing, an unknown plugin and a chat's own plugins are refused", async () => {
    const s = await setup();
    await expect(s.proposes(["gadget", "on"])).rejects.toThrow('the plugin "gadget" is already on');
    await expect(s.proposes(["pi", "off"])).rejects.toThrow('the plugin "pi" is already off');
    await expect(s.proposes(["ghost", "on"])).rejects.toThrow('there is no plugin "ghost"');
    await expect(s.proposes(["bot", "off"])).rejects.toThrow("only the person does that");
    await expect(s.proposes(["chat", "off"])).rejects.toThrow("only the person does that");
    await expect(s.proposes(["gadget", "toggle"])).rejects.toThrow("usage: operad bot plugin");
    expect(await s.proposals()).toEqual([]);
  });

  test("a plugin that is on and not set up can be turned on again", async () => {
    const s = await setup();
    await s.proposes(["unready", "on"]);
    expect((await s.waiting())[0]?.prompt).toStartWith("Plugin unready: on → on again, proposed by bot default");
    const [proposal] = await s.proposals();
    if (proposal === undefined) throw new Error("no proposal");
    expect(proposalReview(proposal)).toContain("It is on already: this installs what it misses again.");
    await s.answer("approve");
    expect(s.switched.map(({ plugin, enabled }) => [plugin, enabled])).toEqual([["unready", true]]);
  });

  test("a switch that is refused when approved leaves the proposal waiting", async () => {
    const s = await setup({
      switchPlugin: async () => {
        throw new Error('cannot disable "gadget": run "r-1" (gadget/work) is active');
      },
    });
    await s.proposes(["gadget", "off"]);
    await expect(s.answer("approve")).rejects.toThrow("is active");
    expect(await s.waiting()).toHaveLength(1);
  });

  test("an install that fails after the approval makes the proposal wait again, with why", async () => {
    const s = await setup({ switchPlugin: async () => ({ installing: true }) });
    await s.proposes(["codex", "on"]);
    expect(await s.answer("approve")).toContain("codex is being installed");
    expect(await s.waiting()).toEqual([]);

    await s.switched[0]?.request.onFailed("no network");
    expect(await s.waiting()).toHaveLength(1);
    expect(await s.tail()).toStartWith("**Pending:** Plugin codex: off → on\n");
    const [proposal] = await s.proposals();
    if (proposal === undefined) throw new Error("no proposal");
    expect(proposalData(proposal).state).toBe("pending");
    expect(proposalReview(proposal)).toContain("The last approval did not finish: no network");
  });

  test("an install that fails before the approval is recorded still leaves the proposal waiting", async () => {
    let failed: Promise<void> | undefined;
    const s = await setup({
      switchPlugin: async (_plugin, _enabled, request) => {
        failed = request.onFailed("no network");
        return { installing: true };
      },
    });
    await s.proposes(["codex", "on"]);
    await s.answer("approve");
    await failed;
    expect(await s.waiting()).toHaveLength(1);
  });
});

describe("a bot proposes a plugin's setting", () => {
  test("the card shows the old and new value, and approving writes it and keeps the rest", async () => {
    const s = await setup();
    await s.proposes(["gadget", "set", "command"], '"gadget"');
    expect(s.config().gadget?.settings?.command).toBe("gadgit");
    const [item] = await s.waiting();
    expect(item?.prompt).toBe(
      'Setting gadget.command: "gadgit" → "gadget", proposed by bot default, is waiting for your review',
    );
    expect(await s.tail()).toStartWith('**Pending:** Setting gadget.command: "gadgit" → "gadget"\n');
    const [proposal] = await s.proposals();
    if (proposal === undefined) throw new Error("no proposal");
    expect(proposalReview(proposal)).toContain(
      '- Plugin: gadget\n- Setting: command\n- Before: `"gadgit"`\n- After: `"gadget"`',
    );

    await s.answer("approve");
    expect(s.config().gadget).toEqual({
      module: "gadget",
      enabled: true,
      settings: { command: "gadget", limits: { a: 1 } },
    } as never);
  });

  test("an unwritten setting shows its default, an entry of a map is set, and null removes one", async () => {
    const s = await setup();
    await s.proposes(["gadget", "set", "limits.b"], "3");
    expect((await s.waiting())[0]?.prompt).toContain("Setting gadget.limits.b: not set → 3");
    await s.answer("approve");
    expect(s.config().gadget?.settings?.limits).toEqual({ a: 1, b: 3 });

    await s.proposes(["gadget", "set", "command"], "null");
    const pending = (await s.proposals()).find((item) => item.data.state === "pending");
    if (pending === undefined) throw new Error("no proposal");
    expect(proposalReview(pending)).toContain('- After: not set (default `"gadget"`)');
    await s.answer("approve");
    expect(s.config().gadget?.settings).toEqual({ limits: { a: 1, b: 3 } });
  });

  test("a long value is whole in the title and in the pending text", async () => {
    const s = await setup();
    const long = `/opt/${"x".repeat(80)}`;
    await s.proposes(["gadget", "set", "command"], JSON.stringify(long));
    const [proposal] = await s.proposals();
    if (proposal === undefined) throw new Error("no proposal");
    expect(proposalData(proposal).title).toContain(long);
    expect((await s.waiting())[0]?.prompt).toContain(long);
  });

  test("a value the schema refuses, an unknown setting and an unloaded plugin are refused when proposed", async () => {
    const s = await setup();
    await expect(s.proposes(["gadget", "set", "retries"], '"many"')).rejects.toThrow("gadget.retries");
    await expect(s.proposes(["gadget", "set", "retries"], "0")).rejects.toThrow("gadget.retries");
    await expect(s.proposes(["gadget", "set", "limits.b"], "0")).rejects.toThrow("gadget.limits.b");
    await expect(s.proposes(["gadget", "set", "colour"], '"red"')).rejects.toThrow('no setting "gadget.colour"');
    await expect(s.proposes(["codex", "set", "command"], '"codex"')).rejects.toThrow("is not loaded");
    await expect(s.proposes(["gadget", "set", "command"], "gadget")).rejects.toThrow("give the new value as JSON");
    await expect(s.proposes(["gadget", "set", "command"], '"gadgit"')).rejects.toThrow('is already "gadgit"');
    await expect(s.proposes(["gadget", "set", "retries"], "null")).rejects.toThrow("is not set");
    expect(await s.proposals()).toEqual([]);
  });

  test("a setting that says who or what may be reached, or holds a secret, is refused", async () => {
    const s = await setup();
    const refusals: readonly (readonly [string, string])[] = [
      ["users", "[1]"],
      ["accessLevel", '"full"'],
      ["denyPaths", "[]"],
      ["apiKey", '"k"'],
      ["apiTokens", '"t"'],
      ["authPath", '"/tmp/a"'],
      ["sandbox.allow", '["rm"]'],
      ["sandbox", '{"allow":["rm"]}'],
      ["sandbox", "null"],
      ["guarded.folder", '"/"'],
      ["guarded", "{}"],
      ["locked.folder", '"/"'],
      ["options", '{"grants":["all"]}'],
      ["options", '{"inner":[{"token":"t"}]}'],
    ];
    for (const [key, value] of refusals) {
      await expect(s.proposes(["gadget", "set", key], value)).rejects.toThrow(
        `a proposal cannot change "gadget.${key}": it says who or what may be reached, or holds a secret, so only the person changes it`,
      );
    }
    await expect(s.proposes(["bot", "set", "bots.default.accessLevel"], '"full"')).rejects.toThrow(
      "the bot plugin's settings hold each bot's access",
    );
    expect(await s.proposals()).toEqual([]);
    // A name that only holds such a word inside another is an ordinary setting.
    await s.proposes(["gadget", "set", "maxTurns"], "3");
    expect(await s.proposals()).toHaveLength(1);
  });

  test("a stored object that holds such a name cannot be removed or replaced either", async () => {
    const s = await setup();
    writePlugins(s.r.home, {
      chat: { module: "@operad-io/chat", enabled: true },
      bot: { module: "@operad-io/bot", enabled: true },
      gadget: { module: "gadget", enabled: true, settings: { options: { inner: [{ token: "t" }] } } },
      shell: { module: "@operad-io/shell", enabled: true },
    });
    for (const value of ["{}", "null"]) {
      await expect(s.proposes(["gadget", "set", "options"], value)).rejects.toThrow(
        'a proposal cannot change "gadget.options": it says who or what may be reached, or holds a secret, so only the person changes it',
      );
    }
    expect(await s.proposals()).toEqual([]);
  });

  test("approving is refused when the switch changed after it was proposed", async () => {
    const s = await setup();
    await s.proposes(["codex", "on"]);
    writePlugins(s.r.home, { codex: { module: "@operad-io/harness-codex", enabled: true } });
    await expect(s.answer("approve")).rejects.toThrow('has changed since this was proposed');
    expect(s.switched).toEqual([]);
    expect(await s.waiting()).toHaveLength(1);
  });

  test("approving is refused when the setting changed after it was proposed", async () => {
    const s = await setup();
    await s.proposes(["gadget", "set", "command"], '"gadget"');
    writePlugins(s.r.home, { gadget: { module: "gadget", settings: { command: "other" } } });
    await expect(s.answer("approve")).rejects.toThrow("has changed since this was proposed");
    expect(s.config().gadget?.settings?.command).toBe("other");
    expect(await s.waiting()).toHaveLength(1);
  });

  test("approving checks the value again, against the file as it is", async () => {
    const s = await setup();
    await s.proposes(["gadget", "set", "retries"], "2");
    const path = join(s.r.home, "config.json");
    writeFileSync(path, JSON.stringify({ plugins: { gadget: { module: "gadget", settings: { colour: "red" } } } }));
    await expect(s.answer("approve")).rejects.toThrow("colour");
    expect(s.config().gadget?.settings).toEqual({ colour: "red" });
  });

  test("a bot chat starts with the line that says how these are proposed", async () => {
    const s = await setup();
    const prompt = String(s.r.calls[0]?.params.prompt ?? "");
    expect(prompt).toContain("verb `plugin`");
    expect(prompt).toContain("`null` removes the setting");
  });
});
