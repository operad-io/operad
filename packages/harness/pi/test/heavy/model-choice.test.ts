/**
 * The model of a run that names none (ADR 0023 D4): the worker, with the real pi
 * library, picks one of a provider pi's auth file holds a credential for. The
 * providers' streams are replaced, so nothing reaches the network.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../../../process/test/support.ts";
import { loadPi, findPi, type PiLibrary } from "../../src/pi-install.ts";
import type { WorkerInput } from "../../src/protocol.ts";
import { runWorker, serveWorker, settleRuntimeCredentials, type WorkerHooks } from "../../src/worker.ts";
import { FakeProvider } from "../fake-provider.ts";

const madeRoots: string[] = [];

/** pi runs in this process, so its writes have settled when the tests return. */
async function cleanupRoots(): Promise<void> {
  await cleanupTempRoots();
  for (const root of madeRoots) rmSync(root, { recursive: true, force: true });
}

afterAll(cleanupRoots);

const DEV_PI = fileURLToPath(new URL("../../node_modules/.bin/pi", import.meta.url));

const OAUTH = { type: "oauth", access: "a-token", refresh: "a-refresh", expires: 4_000_000_000_000, accountId: "x" };
const KEY = { type: "api_key", key: "a-key" };

type Register = Parameters<FakeProvider["register"]>[0]["registerProvider"];
type Stream = NonNullable<Parameters<Register>[1]>;

async function setup(auth: Record<string, unknown>): Promise<Record<string, unknown>> {
  const dir = await tempRoot();
  madeRoots.push(dir);
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "work");
  mkdirSync(agentDir);
  mkdirSync(cwd);
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
  return {
    prompt: "hello",
    piCommand: DEV_PI,
    cwd,
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    sessionDir: join(dir, "sessions"),
  };
}

interface Run {
  readonly session: Record<string, unknown> | undefined;
  readonly result: Record<string, unknown>;
  /** The provider/id of each model a request went to. */
  readonly asked: readonly string[];
}

async function providerHooks(asked: string[]): Promise<WorkerHooks> {
  const fake = new FakeProvider();
  fake.enqueue({ text: "hi" });
  // The fake's stream, taken from its registration and put in place of each real
  // provider's.
  const taken: { config?: Stream } = {};
  fake.register({
    registerProvider: (_id: string, config: Stream) => {
      taken.config = config;
    },
  } as unknown as Parameters<FakeProvider["register"]>[0]);
  return {
    async registerProviders(runtime) {
      // registerProvider starts an untracked refresh that reads auth.json.
      const refreshes: Promise<unknown>[] = [];
      const refresh = Reflect.get(runtime, "refresh") as (options: unknown) => Promise<unknown>;
      Reflect.set(runtime, "refresh", (options: unknown) => {
        const started = refresh.call(runtime, options);
        refreshes.push(started.catch(() => undefined));
        return started;
      });
      for (const [provider, api] of [
        ["openai-codex", "openai-codex-responses"],
        ["anthropic", "anthropic-messages"],
      ] as const) {
        runtime.registerProvider(provider, {
          api,
          streamSimple: (model, context, options) => {
            asked.push(`${model.provider}/${model.id}`);
            const stream = taken.config?.streamSimple;
            if (stream === undefined) throw new Error("no fake stream");
            return stream(model, context, options);
          },
        });
      }
      await Promise.all(refreshes);
    },
  };
}

async function run(input: Record<string, unknown>): Promise<Run> {
  const asked: string[] = [];
  const hooks = await providerHooks(asked);
  let written = "";
  await serveWorker(
    new Blob([JSON.stringify(input)]).stream(),
    { write: (text) => void (written += text), log: () => undefined },
    new AbortController().signal,
    hooks,
  );
  const lines = written
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const result = lines.at(-1);
  if (result === undefined) throw new Error("the program wrote no line");
  return { session: lines.find((line) => line["type"] === "session"), result, asked };
}

describe("a run that names no model", () => {
  test("with pi signed in to ChatGPT only, replies with pi's default codex model", async () => {
    const done = await run(await setup({ "openai-codex": OAUTH }));
    expect(done.result).toMatchObject({
      result: "done",
      finalMessage: "hi",
      model: "openai-codex/gpt-6.2-sol",
      chosenModel: "openai-codex/gpt-6.2-sol",
    });
    expect(done.session?.["model"]).toBe("openai-codex/gpt-6.2-sol");
    expect(done.asked).toEqual(["openai-codex/gpt-6.2-sol"]);
  });

  test("starts with the provider signed in last", async () => {
    const codexLast = await run(await setup({ anthropic: KEY, "openai-codex": OAUTH }));
    expect(codexLast.asked).toEqual(["openai-codex/gpt-6.2-sol"]);
    const anthropicLast = await run(await setup({ "openai-codex": OAUTH, anthropic: KEY }));
    expect(anthropicLast.asked).toEqual(["anthropic/claude-opus-5-5"]);
  });

  test("starts with the preferred provider when it is signed in", async () => {
    const input = await setup({ anthropic: KEY, "openai-codex": OAUTH });
    expect((await run({ ...input, preferProvider: "anthropic" })).asked).toEqual(["anthropic/claude-opus-5-5"]);
    expect((await run({ ...input, preferProvider: "google" })).asked).toEqual(["openai-codex/gpt-6.2-sol"]);
  });

  test("takes a model the models setting offers before one it leaves out", async () => {
    const input = await setup({ anthropic: KEY, "openai-codex": OAUTH });
    const offered = await run({ ...input, offeredModels: ["anthropic/claude-sonnet-4-5", "google/none"] });
    expect(offered.asked).toEqual(["anthropic/claude-sonnet-4-5"]);
    expect(offered.result["chosenModel"]).toBe("anthropic/claude-sonnet-4-5");
  });

  test("with no usable model the models setting offers, chooses as without it", async () => {
    const input = await setup({ "openai-codex": OAUTH });
    const done = await run({ ...input, offeredModels: ["anthropic/claude-sonnet-4-5"] });
    expect(done.asked).toEqual(["openai-codex/gpt-6.2-sol"]);
    expect(done.result["chosenModel"]).toBe("openai-codex/gpt-6.2-sol");
  });

  test("a resumed session keeps its model and chooses none", async () => {
    const input = await setup({ anthropic: KEY, "openai-codex": OAUTH });
    const first = await run({ ...input, preferProvider: "anthropic" });
    const next = await run({ ...input, resumeSession: first.result["sessionId"] });
    expect(next.asked).toEqual(["anthropic/claude-opus-5-5"]);
    expect(next.result["model"]).toBe("anthropic/claude-opus-5-5");
    expect(next.result["chosenModel"]).toBeUndefined();
  });

  test("with nothing signed in, fails as not signed in", async () => {
    const failed = await run(await setup({}));
    expect(failed.result).toMatchObject({ result: "failed", reason: "model_error" });
    expect(String(failed.result["message"])).toStartWith("No API key found for the selected model.");
    expect(String(failed.result["signInCommand"])).not.toContain("auth login");
    expect(failed.result["chosenModel"]).toBeUndefined();
    expect(failed.asked).toEqual([]);
  });

  test("a named model is used as it is and is not called chosen", async () => {
    const input = await setup({ "openai-codex": OAUTH });
    const done = await run({ ...input, model: "openai-codex/gpt-6-sol" });
    expect(done.asked).toEqual(["openai-codex/gpt-6-sol"]);
    expect(done.result["model"]).toBeUndefined();
    expect(done.result["chosenModel"]).toBeUndefined();
  });
});

test("the worker waits for pi's pending credential write", async () => {
  const input = await setup({ "openai-codex": OAUTH });
  const asked: string[] = [];
  const hooks = await providerHooks(asked);
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let begin = (): void => {};
  const settling = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const real = await loadPi(findPi(DEV_PI));
  const realRuntime = Reflect.get(real, "ModelRuntime") as {
    create(options: object): Promise<object>;
  };
  const fake = {
    ...real,
    ModelRuntime: {
      async create(options: object): Promise<object> {
        const runtime = await realRuntime.create(options);
        return new Proxy(runtime, {
          get(target, property) {
            if (property === "settleCredentialWrites") {
              return async (): Promise<void> => {
                begin();
                await gate;
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    },
  } as PiLibrary;
  let returned = false;
  const running = runWorker(
    input as unknown as WorkerInput,
    { line: () => undefined, log: () => undefined },
    new AbortController().signal,
    { ...hooks, pi: fake },
  ).then((code) => {
    returned = true;
    return code;
  });
  await settling;
  await Promise.resolve();
  await Promise.resolve();
  expect(returned).toBe(false);
  release();
  expect(await running).toBe(0);
  expect(returned).toBe(true);
  expect(asked.length).toBeGreaterThan(0);
});

test("runWorker waits for an async provider hook before it goes on", async () => {
  const input = { ...(await setup({ "openai-codex": OAUTH })), model: "openai-codex/gpt-6-sol" };
  const base = await providerHooks([]);
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let begin = (): void => {};
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const hooks: WorkerHooks = {
    ...base,
    async registerProviders(runtime) {
      await base.registerProviders?.(runtime);
      begin();
      await gate;
    },
  };
  const real = await loadPi(findPi(DEV_PI));
  const realRuntime = Reflect.get(real, "ModelRuntime") as {
    create(options: object): Promise<object>;
  };
  let wentOn = false;
  const fake = {
    ...real,
    ModelRuntime: {
      async create(options: object): Promise<object> {
        const runtime = await realRuntime.create(options);
        return new Proxy(runtime, {
          get(target, property) {
            if (property === "getModel") wentOn = true;
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    },
  } as PiLibrary;
  const running = runWorker(
    input as unknown as WorkerInput,
    { line: () => undefined, log: () => undefined },
    new AbortController().signal,
    { ...hooks, pi: fake },
  );
  await started;
  expect(wentOn).toBe(false);
  release();
  expect(await running).toBe(0);
  expect(wentOn).toBe(true);
});

test("the credential fallback waits for settled()", async () => {
  let release = (): void => {};
  const write = new Promise<void>((resolve) => {
    release = resolve;
  });
  let written = false;
  const runtime = {
    credentials: {
      async settled(): Promise<void> {
        await write;
        written = true;
      },
    },
  };
  let finished = false;
  const settling = settleRuntimeCredentials(runtime).then(() => {
    finished = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect({ finished, written }).toEqual({ finished: false, written: false });
  release();
  await settling;
  expect(written).toBe(true);
});
