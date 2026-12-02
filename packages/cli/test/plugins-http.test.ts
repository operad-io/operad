import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENGINE_VERSION,
  loadPlugin,
  openConfigLog,
  readConfig,
  readHttpToken,
  startHttpServer,
  type HttpServerHandle,
  type InstallRunner,
  type PluginInstall,
} from "@operad-io/engine";
import { waitUntil } from "@operad-io/engine/testing";
import { OPTIONAL_PLUGINS } from "../src/defaults.ts";
import { PluginInstalls } from "../src/plugin-installs.ts";
import { main, openContext, pluginAdminFor, type CliIo } from "../src/main.ts";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";

afterAll(cleanupTempRoots);

const demoPath = fileURLToPath(
  new URL("../../engine/test/fixtures/plugins/presentation.ts", import.meta.url),
);
const notesPath = fileURLToPath(
  new URL("../../engine/test/fixtures/example-plugin/index.ts", import.meta.url),
);
const signedInPath = fileURLToPath(
  new URL("../../engine/test/fixtures/plugins/signed-in-harness.ts", import.meta.url),
);
const guidedPath = fileURLToPath(new URL("../../engine/test/fixtures/plugins/guided.ts", import.meta.url));
const modelHarnessPath = fileURLToPath(
  new URL("../../engine/test/fixtures/plugins/model-harness.ts", import.meta.url),
);

function capture(): { io: CliIo; out(): string; err(): string } {
  let out = "";
  let err = "";
  return {
    io: {
      write: (text) => {
        out += text;
      },
      error: (text) => {
        err += text;
      },
    },
    out: () => out,
    err: () => err,
  };
}

interface Rig {
  readonly home: string;
  readonly installs: PluginInstalls;
  readonly base: string;
  readonly token: string;
  readonly logs: string[];
  readonly loaded: string[];
  readonly cli: (...argv: string[]) => Promise<{ code: number; out: string; err: string }>;
  readonly configText: () => string;
  readonly startRun: () => Promise<void>;
  readonly globalFacts: () => Promise<{ kind: string; payload: unknown; cause: unknown }[]>;
}

async function withRig(
  body: (rig: Rig) => Promise<void>,
  installRun?: InstallRunner,
  extraPlugins: Record<string, { module: string; enabled: boolean; settings?: unknown }> = {},
  places: Parameters<typeof pluginAdminFor>[3] = {},
): Promise<void> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: {
        demo: { module: demoPath, enabled: true },
        notes: { module: notesPath, enabled: true },
        shell: { module: "@operad-io/shell", enabled: false },
        ...extraPlugins,
      },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const quiet = capture();
  const context = await openContext(home, quiet.io);
  const logs: string[] = [];
  const loaded: string[] = [];
  let server: HttpServerHandle | undefined;
  const installs = new PluginInstalls();
  try {
    server = await startHttpServer({
      home,
      config: { enabled: true, port: 0, listen: ["127.0.0.1"] },
      views: context.views,
      log: context.log,
      registry: context.registry,
      plugins: pluginAdminFor(
        context,
        (module, base, installed) => {
          loaded.push(module);
          return loadPlugin(module, base, installed);
        },
        installRun,
        places,
        installs,
      ),
      onLog: (message) => logs.push(message),
    });
    const token = (await readHttpToken(home))?.token ?? "";
    await body({
      home,
      installs,
      base: server.urls[0] ?? "",
      token,
      logs,
      loaded,
      cli: async (...argv) => {
        const out = capture();
        const code = await main(argv, { home, io: out.io });
        return { code, out: out.out(), err: out.err() };
      },
      configText: () => readFileSync(join(home, "config.json"), "utf8"),
      startRun: async () => {
        const log = openConfigLog(await readConfig(home));
        try {
          await log.startRun("review", "note:n1");
        } finally {
          await log.close();
        }
      },
      globalFacts: async () => {
        const facts: { kind: string; payload: unknown; cause: unknown }[] = [];
        for await (const fact of context.log.readGlobal()) {
          facts.push({ kind: fact.kind, payload: fact.payload, cause: fact.cause });
        }
        return facts;
      },
    });
  } finally {
    await server?.stop();
    context.views.close();
    await context.log.close();
  }
}

function call(rig: Rig, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${rig.base}/v1/plugins`, {
    method,
    headers: { authorization: `Bearer ${rig.token}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

interface Row {
  name: string;
  version: string | null;
  enabled: boolean;
  origin: string;
  signedIn?: boolean;
  accessLevels?: string[];
  progress?: string;
  guide?: boolean;
  description?: string;
  models?: {
    list: (string | { id: string })[];
    default: string | null;
    windows?: Record<string, number>;
    info?: Record<string, { id: string; name?: string; provider?: string; window?: number; capabilities?: string[] }>;
  };
}

interface Listing {
  plugins: Row[];
  installs: PluginInstall[];
}

async function listing(rig: Rig): Promise<Listing> {
  return (await (await call(rig, "GET")).json()) as Listing;
}

// The installs, once none is under way.
async function endedInstalls(rig: Rig): Promise<PluginInstall[]> {
  await rig.installs.settled();
  return (await listing(rig)).installs;
}

/** An install command that prints a line and ends when the test lets it. */
function heldInstall(then: InstallRunner): {
  readonly run: InstallRunner;
  readonly calls: string[];
  readonly release: () => void;
  /** The signal the last command was given. */
  readonly signal: () => AbortSignal | undefined;
} {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  let given: AbortSignal | undefined;
  return {
    signal: () => given,
    run: async (cwd, args, onProgress, signal) => {
      given = signal;
      calls.push(args[0] ?? "");
      onProgress?.("Resolving dependencies");
      await gate.promise;
      return then(cwd, args, onProgress, signal);
    },
    calls,
    release: () => gate.resolve(),
  };
}

const CLAUDE_PACKAGE = "@operad-io/harness-claude";

/** An install that brings claude's package. */
const claudeArrives: InstallRunner = (cwd) => {
  const directory = join(cwd, "node_modules", CLAUDE_PACKAGE);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: CLAUDE_PACKAGE, version: ENGINE_VERSION, exports: "./index.ts" }),
  );
  writeFileSync(join(directory, "index.ts"), "export default {};\n");
  return { exitCode: 0, stdout: "", stderr: "" };
};

const noNetwork: InstallRunner = () => ({
  exitCode: 1,
  stdout: "",
  stderr: "error: getaddrinfo ENOTFOUND registry.npmjs.org\n",
});

/** A directory from which no package of operad resolves, as in a published install. */
async function publishedInstall(): Promise<string> {
  // The empty node_modules keeps Bun from asking a registry.
  const bare = await tempRoot();
  mkdirSync(join(bare, "node_modules"), { recursive: true });
  return bare;
}

/** A `bun add` that writes the package a local registry would have put there. */
function fakeInstall(
  name: string,
  declared: string,
  version = "1.2.3",
  declaration?: string,
): InstallRunner {
  return (cwd, args) => {
    if (args[0] === "install") {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    const manifestPath = join(cwd, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
    };
    if (args[0] === "remove") {
      const name = args[1] ?? "";
      if (manifest.dependencies !== undefined) {
        delete manifest.dependencies[name];
        if (Object.keys(manifest.dependencies).length === 0) delete manifest.dependencies;
      }
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      rmSync(join(cwd, "node_modules", name), { recursive: true, force: true });
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    const target = args[1] ?? "";
    const at = target.startsWith("@") ? target.indexOf("@", 1) : target.indexOf("@");
    const asked = at > 0 ? target.slice(at + 1) : version;
    manifest.dependencies = { ...(manifest.dependencies ?? {}), [name]: asked };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const directory = join(cwd, "node_modules", name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name, version: asked, type: "module", exports: { ".": "./index.ts" } }),
    );
    writeFileSync(
      join(directory, "index.ts"),
      `${declaration ?? `export default { operadPlugin: 1, name: ${JSON.stringify(declared)}, kind: "domain", version: "2.0.0" };`}\n`,
    );
    return { exitCode: 0, stdout: "", stderr: "" };
  };
}

describe("plugins over HTTP", () => {
  test("GET /v1/plugins lists what `operad plugin list` prints, with where each comes from", async () => {
    await withRig(async (rig) => {
      const response = await call(rig, "GET");
      expect(response.status).toBe(200);
      const { plugins } = (await response.json()) as { plugins: Row[] };
      const cli = await rig.cli("plugin", "list");
      expect(cli.code).toBe(0);
      // The configured plugins come first; the shipped ones the file does not name follow.
      const configured = plugins.slice(0, 3);
      const lines = configured.map((row) => {
        const description = row.description === undefined ? "" : `  ${row.description}`;
        return `${row.name}  ${row.version ?? "-"}  ${row.enabled ? "enabled" : "disabled"}${description}`;
      });
      expect(`${lines.join("\n")}\n`).toBe(cli.out);
      expect(configured.map((row) => [row.name, row.origin])).toEqual([
        ["demo", "home"],
        ["notes", "home"],
        ["shell", "builtin"],
      ]);
      expect(plugins.find((row) => row.name === "notes")?.version).toBe("0.1.0");
      expect(plugins.find((row) => row.name === "shell")?.description).toBe(
        "run commands and checks as part of your flows",
      );
    });
  });

  test("GET /v1/plugins lists each shipped optional plugin the file does not name, off", async () => {
    await withRig(async (rig) => {
      const before = rig.configText();
      const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
      // `shell` is in the file, so it has its own row and is not offered again.
      expect(rows.map((row) => row.name)).toEqual([
        "demo",
        "notes",
        ...["shell", ...OPTIONAL_PLUGINS.filter((name) => name !== "shell")],
      ]);
      expect(rows.find((row) => row.name === "dev")).toEqual({
        name: "dev",
        version: ENGINE_VERSION,
        enabled: false,
        origin: "builtin",
        guide: true,
        description: "plans and tasks that agents work, check and merge",
      });
      for (const row of rows.slice(3)) {
        expect({ name: row.name, enabled: row.enabled, described: row.description !== undefined }).toEqual({
          name: row.name,
          enabled: false,
          described: true,
        });
      }
      expect(rig.configText()).toBe(before);
    });
  });

  test("a shipped plugin the file keys by another name is not offered again", async () => {
    await withRig(
      async (rig) => {
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
        expect(rows.filter((row) => row.name === "cron" || row.name === "timer").map((row) => row.name)).toEqual([
          "timer",
        ]);
      },
      undefined,
      { timer: { module: "@operad-io/source-cron", enabled: false } },
    );
  });

  test("turning on a plugin the file does not name adds it and what it needs, and off keeps it", async () => {
    await withRig(
      async (rig) => {
        const response = await call(rig, "POST", { name: "dev", enabled: true });
        expect(response.status).toBe(200);
        expect(((await response.json()) as { plugin: Row }).plugin).toMatchObject({
          name: "dev",
          enabled: true,
          origin: "builtin",
        });
        const entries = (): Record<string, unknown> =>
          (JSON.parse(rig.configText()) as { plugins: Record<string, unknown> }).plugins;
        expect(entries().dev).toEqual({ module: "@operad-io/dev", enabled: true });
        expect(entries().pool).toEqual({ module: "@operad-io/pool", enabled: true });
        expect(entries().shell).toMatchObject({ enabled: true });

        const off = await call(rig, "POST", { name: "dev", enabled: false, confirmed: true });
        expect(off.status).toBe(200);
        expect(entries().dev).toEqual({ module: "@operad-io/dev", enabled: false });
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
        expect(rows.filter((row) => row.name === "dev")).toMatchObject([{ enabled: false, version: null }]);
      },
      undefined,
      { chat: { module: "@operad-io/chat", enabled: true } },
    );
  });

  test("turning on claude answers before its install ends, and the list shows the line and then the end", async () => {
    const held = heldInstall(claudeArrives);
    await withRig(
      async (rig) => {
        const response = await call(rig, "POST", { name: "claude", enabled: true }, { "x-operad-client": "desktop" });
        expect(response.status).toBe(202);
        const installing = {
          package: `${CLAUDE_PACKAGE}@${ENGINE_VERSION}`,
          name: "claude",
          state: "installing" as const,
          progress: "Resolving dependencies",
        };
        const body = (await response.json()) as { install: PluginInstall; plugin: Row };
        expect(body.install).toEqual(installing);
        expect(body.plugin).toMatchObject({ name: "claude", enabled: false, progress: "Resolving dependencies" });
        // Nothing is written or recorded before the install has ended.
        expect(rig.configText()).not.toContain('"claude"');
        expect((await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched")).toEqual([]);
        const during = await listing(rig);
        expect(during.installs).toEqual([installing]);
        expect(during.plugins.find((row) => row.name === "claude")?.progress).toBe("Resolving dependencies");

        held.release();
        expect(await endedInstalls(rig)).toEqual([
          { package: `${CLAUDE_PACKAGE}@${ENGINE_VERSION}`, name: "claude", state: "installed" },
        ]);
        const after = (await listing(rig)).plugins.find((row) => row.name === "claude");
        expect(after?.enabled).toBe(true);
        expect(after?.progress).toBeUndefined();
        expect(held.calls).toEqual(["install"]);
        const plugins = (JSON.parse(rig.configText()) as { plugins: Record<string, unknown> }).plugins;
        expect(plugins.claude).toEqual({ module: CLAUDE_PACKAGE, enabled: true });
        const switched = (await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched");
        expect(switched).toMatchObject([{ payload: { name: "claude", enabled: true, actor: { via: "desktop" } } }]);
        expect(rig.logs.some((line) => line.includes('plugin "claude" enabled via desktop as '))).toBe(true);
      },
      held.run,
      {},
      { from: await publishedInstall() },
    );
  });

  test("a second request to turn a plugin on joins the install that is running", async () => {
    const held = heldInstall(claudeArrives);
    await withRig(
      async (rig) => {
        // Two at once, and one after the first was answered.
        const both = await Promise.all([
          call(rig, "POST", { name: "claude", enabled: true }),
          call(rig, "POST", { name: "claude", enabled: true }),
        ]);
        const third = await call(rig, "POST", { name: "claude", enabled: true });
        for (const response of [...both, third]) {
          expect(response.status).toBe(202);
          expect(((await response.json()) as { install: PluginInstall }).install.state).toBe("installing");
        }
        expect((await listing(rig)).installs).toHaveLength(1);
        held.release();
        await endedInstalls(rig);
        expect(held.calls).toEqual(["install"]);
        // One install, and a record of each request for it.
        expect((await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched")).toHaveLength(3);
      },
      held.run,
      {},
      { from: await publishedInstall() },
    );
  });

  test("each request that joins an install is recorded and logged with its caller", async () => {
    const held = heldInstall(claudeArrives);
    await withRig(
      async (rig) => {
        for (const client of ["desktop", "phone"]) {
          const response = await call(rig, "POST", { name: "claude", enabled: true }, { "x-operad-client": client });
          expect(response.status).toBe(202);
        }
        held.release();
        await endedInstalls(rig);
        expect(held.calls).toEqual(["install"]);
        const switched = (await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched");
        expect(switched).toMatchObject([
          { payload: { actor: { via: "desktop" } } },
          { payload: { actor: { via: "phone" } } },
        ]);
        for (const client of ["desktop", "phone"]) {
          expect(rig.logs.some((line) => line.includes(`plugin "claude" enabled via ${client} as `))).toBe(true);
        }
      },
      held.run,
      {},
      { from: await publishedInstall() },
    );
  });

  /** An install that runs until it is ended. */
  function endlessInstall(): { readonly run: InstallRunner; readonly started: Promise<void> } {
    const started = Promise.withResolvers<void>();
    return {
      run: async (_cwd, _args, onProgress, signal) => {
        onProgress?.("Resolving dependencies");
        const ended = Promise.withResolvers<void>();
        signal?.addEventListener("abort", () => ended.resolve(), { once: true });
        started.resolve();
        await ended.promise;
        return { exitCode: 1, stdout: "", stderr: "" };
      },
      started: started.promise,
    };
  }

  const OFF = { claude: { module: CLAUDE_PACKAGE, enabled: false } };

  test.each([
    { name: "a plugin the file names", plugins: OFF },
    { name: "a plugin the file does not name yet", plugins: {} },
  ])("turning off $name ends its install, and it stays off", async ({ plugins }) => {
    const endless = endlessInstall();
    await withRig(
      async (rig) => {
        expect((await call(rig, "POST", { name: "claude", enabled: true })).status).toBe(202);
        await endless.started;
        // Without the confirmation nothing ends.
        expect((await call(rig, "POST", { name: "claude", enabled: false })).status).toBe(409);
        expect(rig.installs.busy()).toBe(true);
        const off = await call(rig, "POST", { name: "claude", enabled: false, confirmed: true });
        expect(off.status).toBe(200);
        expect(((await off.json()) as { plugin: Row }).plugin).toMatchObject({ name: "claude", enabled: false });
        expect(rig.installs.busy()).toBe(false);
        const after = await listing(rig);
        expect(after.installs).toEqual([]);
        expect(after.plugins.find((row) => row.name === "claude")?.enabled).toBe(false);
        expect(rig.logs.some((line) => line.includes('"claude" was turned off while it was being installed'))).toBe(true);
        const switched = (await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched");
        expect(switched).toMatchObject([{ payload: { name: "claude", enabled: false } }]);
      },
      endless.run,
      plugins,
      { from: await publishedInstall() },
    );
  });

  /** The admin `serve` holds, on the rig's home, for what `serve` asks of it itself. */
  async function withAdmin(
    rig: Rig,
    installRun: InstallRunner,
    body: (admin: ReturnType<typeof pluginAdminFor>) => Promise<void>,
  ): Promise<void> {
    const context = await openContext(rig.home, capture().io);
    try {
      await body(pluginAdminFor(context, loadPlugin, installRun, { from: await publishedInstall() }, rig.installs));
    } finally {
      context.views.close();
      await context.log.close();
    }
  }
  const claudeEntry = (rig: Rig): unknown =>
    (JSON.parse(rig.configText()) as { plugins: Record<string, unknown> }).plugins["claude"];

  test("an agent serve adopts is installed, listed, and then written on", async () => {
    const held = heldInstall(claudeArrives);
    await withRig(async (rig) => {
      await withAdmin(rig, held.run, async (admin) => {
        await admin.adopt("claude");
        expect((await listing(rig)).installs).toMatchObject([{ name: "claude", state: "installing" }]);
        expect(claudeEntry(rig)).toBeUndefined();
        held.release();
        await rig.installs.settled();
        expect(held.calls).toEqual(["install"]);
        expect(claudeEntry(rig)).toEqual({ module: CLAUDE_PACKAGE, enabled: true });
      });
    });
  });

  test("an agent written off while serve adopts it stays off", async () => {
    const held = heldInstall(claudeArrives);
    await withRig(async (rig) => {
      await withAdmin(rig, held.run, async (admin) => {
        await admin.adopt("claude");
        const config = JSON.parse(rig.configText()) as { plugins: Record<string, unknown> };
        config.plugins["claude"] = OFF.claude;
        writeFileSync(join(rig.home, "config.json"), JSON.stringify(config));
        held.release();
        await rig.installs.settled();
        expect(claudeEntry(rig)).toEqual(OFF.claude);
      });
    });
  });

  test("an adoption whose install fails writes nothing", async () => {
    const held = heldInstall(noNetwork);
    await withRig(async (rig) => {
      await withAdmin(rig, held.run, async (admin) => {
        await admin.adopt("claude");
        held.release();
        await rig.installs.settled();
        expect(rig.installs.list()).toMatchObject([{ name: "claude", state: "failed" }]);
        expect(claudeEntry(rig)).toBeUndefined();
      });
    });
  });

  test.each([
    { there: "is on the machine", found: true, entry: OFF.claude },
    { there: "is not on the machine", found: false, entry: undefined },
  ])("claude turned off during its install, when it $there, leaves the right entry", async ({ found, entry }) => {
    const bin = await tempRoot();
    if (found) writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const previous = process.env.PATH;
    process.env.PATH = bin;
    const endless = endlessInstall();
    try {
      await withRig(
        async (rig) => {
          await call(rig, "POST", { name: "claude", enabled: true });
          await endless.started;
          expect((await call(rig, "POST", { name: "claude", enabled: false, confirmed: true })).status).toBe(200);
          expect(claudeEntry(rig)).toEqual(entry);
        },
        endless.run,
        {},
        { from: await publishedInstall() },
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("an install that ends well after its plugin was turned off turns nothing on", async () => {
    // A command that was past stopping when the switch came.
    const held = heldInstall(claudeArrives);
    await withRig(
      async (rig) => {
        expect((await call(rig, "POST", { name: "claude", enabled: true })).status).toBe(202);
        await waitUntil(() => held.calls.length === 1);
        const off = call(rig, "POST", { name: "claude", enabled: false, confirmed: true });
        await waitUntil(() => held.signal()?.aborted === true);
        held.release();
        expect((await off).status).toBe(200);
        expect((await listing(rig)).plugins.find((row) => row.name === "claude")?.enabled).toBe(false);
        expect((await listing(rig)).installs).toEqual([]);
      },
      held.run,
      // The file does not name it, so switching it off writes nothing over a late switch on.
      {},
      { from: await publishedInstall() },
    );
  });

  test("a failed install stays in the list with its reason until the plugin is asked for again", async () => {
    let attempts = 0;
    const run: InstallRunner = (cwd, args) => {
      attempts += 1;
      return attempts === 1 ? noNetwork(cwd, args) : claudeArrives(cwd, args);
    };
    await withRig(
      async (rig) => {
        expect((await call(rig, "POST", { name: "claude", enabled: true })).status).toBe(202);
        const failed = await endedInstalls(rig);
        expect(failed).toMatchObject([{ name: "claude", state: "failed" }]);
        expect(failed[0]?.reason).toContain("the package could not be downloaded");
        expect(failed[0]).not.toHaveProperty("progress");
        expect((await listing(rig)).plugins.find((row) => row.name === "claude")?.enabled).toBe(false);
        expect(rig.logs.some((line) => line.includes('plugin "claude" refused (422): '))).toBe(true);
        expect((await rig.globalFacts()).filter((fact) => fact.kind === "plugin_switched")).toEqual([]);
        // It stays through further lists.
        expect((await listing(rig)).installs).toEqual(failed);

        expect((await call(rig, "POST", { name: "claude", enabled: true })).status).toBe(202);
        expect(await endedInstalls(rig)).toMatchObject([{ name: "claude", state: "installed" }]);
        expect(attempts).toBe(2);
      },
      run,
      {},
      { from: await publishedInstall() },
    );
  });

  test("turning a plugin off drops how its install failed", async () => {
    await withRig(
      async (rig) => {
        await call(rig, "POST", { name: "claude", enabled: true });
        expect(await endedInstalls(rig)).toMatchObject([{ state: "failed" }]);
        expect((await call(rig, "POST", { name: "claude", enabled: false, confirmed: true })).status).toBe(200);
        expect((await listing(rig)).installs).toEqual([]);
      },
      noNetwork,
      { claude: { module: CLAUDE_PACKAGE, enabled: false } },
      { from: await publishedInstall() },
    );
  });

  test("a switch with nothing to install is answered with its end and leaves no install", async () => {
    await withRig(
      async (rig) => {
        // The package is in the home already.
        const project = join(rig.home, "plugins");
        mkdirSync(project, { recursive: true });
        writeFileSync(
          join(project, "package.json"),
          JSON.stringify({ dependencies: { [CLAUDE_PACKAGE]: ENGINE_VERSION } }),
        );
        await claudeArrives(project, ["install"]);
        const response = await call(rig, "POST", { name: "claude", enabled: true });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ plugin: { name: "claude", enabled: true } });
        expect((await listing(rig)).installs).toEqual([]);
      },
      noNetwork,
      {},
      { from: await publishedInstall() },
    );
  });

  test("a plugin whose package is not installed is listed with its stand-in's version", async () => {
    const module = "@operad-io/not-installed-anywhere";
    const standIn = join(await tempRoot(), "stand-in.ts");
    writeFileSync(
      standIn,
      'export default { operadPlugin: 1, name: "later", kind: "domain", version: "3.2.1" };\n',
    );
    await withRig(
      async (rig) => {
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
        expect(rows.find((row) => row.name === "later")?.version).toBe("3.2.1");
      },
      undefined,
      { later: { module, enabled: true } },
      { standIns: { [module]: standIn } },
    );
  });

  test("an entry the load skips is not listed as shipped, and its row says why", async () => {
    const module = "@operad-io/not-installed-anywhere";
    const note = join(await tempRoot(), "skipped.txt");
    writeFileSync(note, "old is not provided any more\n");
    await withRig(
      async (rig) => {
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
        expect(rows.find((row) => row.name === "old")).toEqual({
          name: "old",
          version: null,
          enabled: true,
          origin: "home",
          description: "old is not provided any more",
        });
        // Off, it is not skipped, so it has no line; it is still not shipped.
        expect(rows.find((row) => row.name === "off")).toEqual({
          name: "off",
          version: null,
          enabled: false,
          origin: "home",
        });
      },
      undefined,
      { old: { module, enabled: true }, off: { module, enabled: false } },
      { standIns: { [module]: note } },
    );
  });

  test("a skipped entry is not loaded by a list, so the next list reads a package that has arrived", async () => {
    const module = "@operad-io/not-installed-anywhere";
    const note = join(await tempRoot(), "skipped.txt");
    writeFileSync(note, "old is not provided any more\n");
    await withRig(
      async (rig) => {
        const old = async (): Promise<Row | undefined> =>
          ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins.find((row) => row.name === "old");
        expect((await old())?.version).toBeNull();
        expect(rig.loaded).not.toContain(module);
        // Another process puts the package into the home's project while `serve` runs.
        const project = join(rig.home, "plugins");
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, "package.json"), "{}");
        await fakeInstall(module, "old")(project, ["add", module]);
        const row = await old();
        expect(row?.version).toBe("2.0.0");
        expect(row).not.toHaveProperty("description");
      },
      undefined,
      { old: { module, enabled: true } },
      { standIns: { [module]: note } },
    );
  });

  test("a harness whose agent is not on the machine carries no access levels", async () => {
    const previous = process.env.PATH;
    process.env.PATH = await tempRoot();
    try {
      await withRig(
        async (rig) => {
          const rows = ((await (await call(rig, "GET")).json()) as { plugins: Row[] }).plugins;
          const claude = rows.find((row) => row.name === "claude");
          expect(claude?.enabled).toBe(true);
          expect(claude).not.toHaveProperty("accessLevels");
        },
        undefined,
        { claude: { module: "@operad-io/harness-claude", enabled: true } },
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("GET /v1/plugins carries a harness's signedIn answer, and leaves it out when it cannot tell", async () => {
    const listing = async (answer: boolean): Promise<Row[]> => {
      let rows: Row[] = [];
      await withRig(
        async (rig) => {
          const response = await call(rig, "GET");
          expect(response.status).toBe(200);
          rows = ((await response.json()) as { plugins: Row[] }).plugins;
        },
        undefined,
        { signed: { module: signedInPath, enabled: true, settings: { answer } } },
      );
      return rows;
    };
    expect((await listing(true)).find((row) => row.name === "signed")?.signedIn).toBe(true);
    expect((await listing(false)).find((row) => row.name === "signed")?.signedIn).toBe(false);
    const rows = await listing(true);
    expect(rows.find((row) => row.name === "demo")?.signedIn).toBeUndefined();
    expect(rows.find((row) => row.name === "shell")?.signedIn).toBeUndefined();
  });

  test("GET /v1/plugins carries a harness's models with what it knows about each", async () => {
    await withRig(
      async (rig) => {
        const response = await call(rig, "GET");
        expect(response.status).toBe(200);
        const rows = ((await response.json()) as { plugins: Row[] }).plugins;
        expect(rows.find((row) => row.name === "models")?.models).toEqual({
          list: ["fake-large", "fake-small", "fake-plain"],
          default: "fake-large",
          windows: { "fake-large": 200_000 },
          info: {
            "fake-large": {
              id: "fake-large",
              name: "Fake Large",
              provider: "fake",
              window: 200_000,
              capabilities: ["vision", "reasoning", "tools"],
            },
            "fake-small": { id: "fake-small", provider: "fake" },
          },
        });
        expect(rows.find((row) => row.name === "models")?.accessLevels).toEqual(["ask", "full"]);
        expect(rows.find((row) => row.name === "demo")?.models).toBeUndefined();
        expect(rows.find((row) => row.name === "demo")?.accessLevels).toBeUndefined();
      },
      undefined,
      { models: { module: modelHarnessPath, enabled: true } },
    );
  });

  test("GET /v1/plugins carries the line an install is on before the file names it", async () => {
    let started: () => void = () => undefined;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run: InstallRunner = async (cwd, _args, onProgress) => {
      onProgress?.("Resolving dependencies");
      started();
      await gate;
      const name = "@earendil-works/pi-coding-agent";
      const dir = join(cwd, "node_modules", name);
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name, version: "1.7.0", exports: { ".": "./dist/index.js" }, bin: { pi: "dist/cli.js" } }),
      );
      writeFileSync(join(dir, "dist", "index.js"), "export {};\n");
      writeFileSync(join(dir, "dist", "cli.js"), "#!/bin/sh\nexit 1\n");
      onProgress?.("Resolved, downloaded and extracted [7]");
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const empty = join(await tempRoot(), "empty");
    mkdirSync(empty, { recursive: true });
    const previous = process.env.PATH;
    process.env.PATH = empty;
    try {
      await withRig(
        async (rig) => {
          expect((await call(rig, "POST", { name: "pi", enabled: true })).status).toBe(202);
          await began;
          const during = await call(rig, "GET");
          expect(during.status).toBe(200);
          const plugins = ((await during.json()) as { plugins: Row[] }).plugins;
          const pi = plugins.find((row) => row.name === "pi");
          expect(pi?.progress).toBe("Resolving dependencies");
          release();
          expect(await endedInstalls(rig)).toMatchObject([{ name: "pi", state: "installed" }]);
          const after = (await listing(rig)).plugins;
          expect(after.find((row) => row.name === "pi")).toMatchObject({ enabled: true });
          expect(after.find((row) => row.name === "pi")?.progress).toBeUndefined();
        },
        // The file does not name pi: the line goes on the row that offers it.
        run,
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });

  test("a switch answers a harness's signedIn while it is enabled, and leaves it out when disabled", async () => {
    await withRig(
      async (rig) => {
        const on = await call(rig, "POST", { name: "signed", enabled: true });
        expect(on.status).toBe(200);
        expect(((await on.json()) as { plugin: Row }).plugin).toMatchObject({
          name: "signed",
          enabled: true,
          signedIn: true,
        });
        const off = await call(rig, "POST", { name: "signed", enabled: false, confirmed: true });
        expect(off.status).toBe(200);
        const plugin = ((await off.json()) as { plugin: Row }).plugin;
        expect(plugin.enabled).toBe(false);
        expect(plugin.signedIn).toBeUndefined();
      },
      undefined,
      { signed: { module: signedInPath, enabled: true, settings: { answer: true } } },
    );
  });

  test("an install answer leaves signedIn out while the new harness is off", async () => {
    const run = fakeInstall(
      "http-signed",
      "signed",
      "1.0.0",
      `export { default } from ${JSON.stringify(signedInPath)};`,
    );
    await withRig(async (rig) => {
      const response = await call(rig, "POST", { install: "http-signed@1.0.0", confirmed: true });
      expect(response.status).toBe(202);
      expect(await endedInstalls(rig)).toMatchObject([{ name: "signed", state: "installed" }]);
      const plugin = (await listing(rig)).plugins.find((row) => row.name === "signed");
      expect(plugin).toMatchObject({ name: "signed", enabled: false });
      expect(plugin?.signedIn).toBeUndefined();
    }, run);
  });

  test("disable and enable change the config the command line reads, and are recorded", async () => {
    await withRig(async (rig) => {
      const off = await call(rig, "POST", { name: "demo", enabled: false, confirmed: true }, { "x-operad-client": "tui" });
      expect(off.status).toBe(200);
      const body = (await off.json()) as { plugin: Row };
      expect(body.plugin).toMatchObject({ name: "demo", enabled: false, origin: "home" });
      expect((await rig.cli("plugin", "list")).out).toContain("demo  -  disabled\n");
      expect(rig.logs.some((line) => line.includes('plugin "demo" disabled via tui as '))).toBe(true);
      const disabled = (await rig.globalFacts()).find(
        (fact) =>
          fact.kind === "plugin_switched" &&
          (fact.payload as { name?: string; enabled?: boolean }).name === "demo" &&
          (fact.payload as { enabled?: boolean }).enabled === false,
      );
      expect(disabled?.payload).toMatchObject({
        name: "demo",
        enabled: false,
        actor: { via: "tui" },
      });
      expect(disabled?.cause).toBe("plugin:demo");

      const on = await call(rig, "POST", { name: "demo", enabled: true });
      expect(on.status).toBe(200);
      expect(((await on.json()) as { plugin: Row }).plugin).toMatchObject({ enabled: true, version: "0.0.1" });
      expect((await rig.cli("plugin", "list")).out).toContain("demo  0.0.1  enabled\n");
      expect(rig.logs.some((line) => line.includes('plugin "demo" enabled via http as '))).toBe(true);
    });
  });

  test("turning a plugin off asks to confirm, and writes nothing without it", async () => {
    await withRig(async (rig) => {
      const before = rig.configText();
      const refused = await call(rig, "POST", { name: "demo", enabled: false });
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: { message: string } }).error.message).toContain("confirmed");
      expect(rig.configText()).toBe(before);
    });
  });

  test("a plugin a run is using is refused with the command line's reason", async () => {
    await withRig(async (rig) => {
      await rig.startRun();
      const before = rig.configText();
      const refused = await call(rig, "POST", { name: "notes", enabled: false, confirmed: true });
      expect(refused.status).toBe(409);
      const message = ((await refused.json()) as { error: { message: string } }).error.message;
      expect(message).toMatch(/^cannot disable "notes": run "[^"]+" \(.+\) is active$/);
      const cli = await rig.cli("plugin", "disable", "notes");
      expect(cli.code).toBe(3);
      expect(cli.err).toContain(message);
      expect(rig.configText()).toBe(before);
    });
  });

  test("an unknown plugin is refused with the command line's reason", async () => {
    await withRig(async (rig) => {
      const refused = await call(rig, "POST", { name: "nope", enabled: true });
      expect(refused.status).toBe(404);
      const message = ((await refused.json()) as { error: { message: string } }).error.message;
      expect(message).toBe("plugins.nope: no such plugin");
      expect((await rig.cli("plugin", "enable", "nope")).err).toContain(message);
    });
  });

  test("POST enabling dev also enables the pool and shell it needs", async () => {
    await withRig(
      async (rig) => {
        const response = await call(rig, "POST", { name: "dev", enabled: true });
        expect(response.status).toBe(200);
        const config = JSON.parse(rig.configText()) as {
          plugins: Record<string, { enabled: boolean }>;
        };
        expect(config.plugins.dev?.enabled).toBe(true);
        expect(config.plugins.pool?.enabled).toBe(true);
        expect(config.plugins.shell?.enabled).toBe(true);
      },
      undefined,
      {
        chat: { module: "@operad-io/chat", enabled: true },
        pool: { module: "@operad-io/pool", enabled: false },
        dev: { module: "@operad-io/dev", enabled: false },
      },
    );
  });

  test("a body that is not name and enabled is a 400", async () => {
    await withRig(async (rig) => {
      expect((await call(rig, "POST", { name: "demo" })).status).toBe(400);
      expect((await call(rig, "POST", { enabled: true })).status).toBe(400);
      expect((await call(rig, "PUT", {})).status).toBe(405);
    });
  });

  test("the bearer token is required to list and to switch", async () => {
    await withRig(async (rig) => {
      const before = rig.configText();
      for (const authorization of [undefined, "Bearer wrong"]) {
        const headers: Record<string, string> = authorization === undefined ? {} : { authorization };
        const list = await fetch(`${rig.base}/v1/plugins`, { headers });
        expect(list.status).toBe(401);
        const set = await fetch(`${rig.base}/v1/plugins`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "demo", enabled: false, confirmed: true }),
        });
        expect(set.status).toBe(401);
      }
      expect(rig.configText()).toBe(before);
    });
  });

  test("a plugin filed under another key than its declared name is switched by either name", async () => {
    await withRig(async (rig) => {
      const file = join(rig.home, "keyed.ts");
      writeFileSync(
        file,
        `import { definePlugin } from ${JSON.stringify(join(import.meta.dir, "../../engine/src/index.ts"))};
export default definePlugin({ name: "declared", kind: "domain", version: "2.0.0", objects: [{ name: "thing" }] });
`,
      );
      const raw = JSON.parse(rig.configText()) as { plugins: Record<string, unknown> };
      raw.plugins.keyed = { module: file, enabled: false };
      writeFileSync(join(rig.home, "config.json"), JSON.stringify(raw));
      const byKey = await call(rig, "POST", { name: "keyed", enabled: true });
      expect(byKey.status).toBe(200);
      expect(((await byKey.json()) as { plugin: Row }).plugin).toMatchObject({ name: "declared", enabled: true });
      const byName = await call(rig, "POST", { name: "declared", enabled: false, confirmed: true });
      expect(byName.status).toBe(200);
      expect((JSON.parse(rig.configText()) as { plugins: { keyed: { enabled: boolean } } }).plugins.keyed.enabled).toBe(false);
    });
  });

  test("listing again does not load a plugin file again", async () => {
    await withRig(async (rig) => {
      await call(rig, "GET");
      const first = rig.loaded.length;
      expect(first).toBe(2);
      await call(rig, "GET");
      await call(rig, "GET");
      expect(rig.loaded.length).toBe(first);
    });
  });

  test("installing asks to confirm and writes nothing without it", async () => {
    const run = fakeInstall("http-fixture", "http-added");
    await withRig(async (rig) => {
      const before = rig.configText();
      const refused = await call(rig, "POST", { install: "http-fixture@1.2.3" });
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: { message: string } }).error.message).toContain("confirmed");
      expect(rig.configText()).toBe(before);
    }, run);
  });

  test("an install from npm answers before it ends, and a second request joins it", async () => {
    const held = heldInstall(fakeInstall("http-fixture", "http-added"));
    await withRig(async (rig) => {
      const before = rig.configText();
      const request = { install: "http-fixture@1.2.3", confirmed: true };
      const installing = {
        package: "http-fixture@1.2.3",
        state: "installing" as const,
        progress: "Resolving dependencies",
      };
      // The first answer comes before the command has printed anything.
      const first = await call(rig, "POST", request);
      expect(first.status).toBe(202);
      expect(await first.json()).toMatchObject({ install: { package: "http-fixture@1.2.3", state: "installing" } });
      await waitUntil(() => held.calls.length === 1);
      const second = await call(rig, "POST", request);
      expect(second.status).toBe(202);
      expect(await second.json()).toEqual({ install: installing });
      const during = await listing(rig);
      expect(during.installs).toEqual([installing]);
      expect(during.plugins.map((row) => row.name)).not.toContain("http-added");
      expect(rig.configText()).toBe(before);
      // A request that would join still asks to confirm.
      expect((await call(rig, "POST", { install: "http-fixture@1.2.3" })).status).toBe(409);

      held.release();
      await endedInstalls(rig);
      expect(held.calls).toEqual(["add"]);
      expect((await listing(rig)).plugins.map((row) => row.name)).toContain("http-added");
      expect(rig.logs.filter((line) => line.includes('plugin installed from "http-fixture@1.2.3"'))).toHaveLength(2);
    }, held.run);
  });

  test("an installed package is listed turned off, and stays off until enabled", async () => {
    const run = fakeInstall("http-fixture", "http-added");
    await withRig(async (rig) => {
      const response = await call(
        rig,
        "POST",
        { install: "http-fixture@1.2.3", confirmed: true },
        { "x-operad-client": "desktop" },
      );
      expect(response.status).toBe(202);
      expect(await endedInstalls(rig)).toEqual([
        { package: "http-fixture@1.2.3", name: "http-added", state: "installed" },
      ]);
      const plugin = (await listing(rig)).plugins.find((row) => row.name === "http-added");
      expect(plugin).toMatchObject({
        name: "http-added",
        version: null,
        enabled: false,
        origin: "home",
      });
      const config = JSON.parse(rig.configText()) as {
        plugins: Record<string, { module: string; enabled: boolean }>;
      };
      expect(config.plugins["http-added"]).toEqual({ module: "http-fixture", enabled: false });
      expect(rig.logs.some((line) => line.includes('plugin installed from "http-fixture@1.2.3" via desktop'))).toBe(true);

      const listed = await rig.cli("plugin", "list");
      expect(listed.out).toContain("http-added  -  disabled");

      const enabled = await call(rig, "POST", { name: "http-added", enabled: true });
      expect(enabled.status).toBe(200);
      expect(((await enabled.json()) as { plugin: Row }).plugin.enabled).toBe(true);
      expect(
        (JSON.parse(rig.configText()) as { plugins: { "http-added": { enabled: boolean } } }).plugins[
          "http-added"
        ].enabled,
      ).toBe(true);
    }, run);
  });

  test("an invalid install name is refused with its reason and writes nothing", async () => {
    const run = fakeInstall("http-fixture", "http-added");
    await withRig(async (rig) => {
      const before = rig.configText();
      const refused = await call(rig, "POST", { install: "Not A Name", confirmed: true });
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: { message: string } }).error.message).toContain(
        "not a valid npm package name",
      );
      expect(rig.configText()).toBe(before);
    }, run);
  });

  test("a package that is not an operad plugin fails in the list with its reason", async () => {
    const run = fakeInstall(
      "plain-http",
      "plain",
      "1.2.3",
      'export default { name: "plain", kind: "domain", version: "1.0.0" };',
    );
    await withRig(async (rig) => {
      const before = rig.configText();
      expect((await call(rig, "POST", { install: "plain-http", confirmed: true })).status).toBe(202);
      const failed = await endedInstalls(rig);
      expect(failed).toMatchObject([{ package: "plain-http", state: "failed" }]);
      expect(failed[0]?.reason).toContain("not an operad plugin");
      expect(rig.logs.some((line) => line.includes('plugin "plain-http" refused (422): '))).toBe(true);
      expect(rig.configText()).toBe(before);
    }, run);
  });

  test("a plugin file that fails to load is not imported on every list", async () => {
    await withRig(async (rig) => {
      const broken = join(rig.home, "broken.ts");
      writeFileSync(broken, "this is not a plugin\n");
      const raw = JSON.parse(rig.configText()) as { plugins: Record<string, unknown> };
      raw.plugins.broken = { module: broken, enabled: true };
      writeFileSync(join(rig.home, "config.json"), JSON.stringify(raw));
      expect((await call(rig, "GET")).status).toBe(200);
      expect((await call(rig, "GET")).status).toBe(200);
      expect(rig.loaded.filter((module) => module === broken)).toHaveLength(1);
    });
  });

  test("a plugin with a guide is marked on its row, and its setup says what is missing", async () => {
    await withRig(
      async (rig) => {
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: (Row & { guide?: boolean; guideTitle?: string })[] }).plugins;
        expect(rows.find((row) => row.name === "guided")?.guide).toBe(true);
        expect(rows.find((row) => row.name === "guided")?.guideTitle).toBe("Setup Guided Thing");
        expect(rows.find((row) => row.name === "demo")?.guide).toBeUndefined();
        const asked = await fetch(`${rig.base}/v1/plugins/guided/setup`, {
          headers: { authorization: `Bearer ${rig.token}` },
        });
        expect(asked.status).toBe(200);
        expect(await asked.json()).toEqual({
          setup: {
            plugin: "guided",
            enabled: true,
            missing: [
              { name: "token", description: "no token is stored" },
              { name: "user", description: "no user is listed" },
            ],
          },
        });
      },
      undefined,
      { guided: { module: guidedPath, enabled: true } },
    );
  });

  test("an off plugin's setup is readable and says it is off; one without a guide is not found", async () => {
    await withRig(
      async (rig) => {
        const rows = ((await (await call(rig, "GET")).json()) as { plugins: (Row & { guide?: boolean })[] }).plugins;
        expect(rows.find((row) => row.name === "guided")?.guide).toBe(true);
        const off = await fetch(`${rig.base}/v1/plugins/guided/setup`, {
          headers: { authorization: `Bearer ${rig.token}` },
        });
        const text = await off.text();
        expect(JSON.parse(text)).toEqual({
          setup: { plugin: "guided", enabled: false, missing: [{ name: "enable", description: 'the plugin "guided" is off' }] },
        });
        expect(text).not.toContain("Ask the person");
        const none = await fetch(`${rig.base}/v1/plugins/demo/setup`, {
          headers: { authorization: `Bearer ${rig.token}` },
        });
        expect(none.status).toBe(404);
        const post = await fetch(`${rig.base}/v1/plugins/guided/setup`, {
          method: "POST",
          headers: { authorization: `Bearer ${rig.token}` },
        });
        expect(post.status).toBe(405);
      },
      undefined,
      { guided: { module: guidedPath, enabled: false } },
    );
  });
});
