import { afterAll, afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MemoryPluginStore,
  PluginRegistry,
  createViews,
  definePlugin,
  listPending,
  openLog,
  scanAsks,
  type LogBackend,
  type Views,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const opened: Views[] = [];
afterEach(() => {
  for (const views of opened.splice(0)) views.close();
});

const plugin = definePlugin({
  name: "rows",
  kind: "domain",
  version: "0.0.1",
  objects: [{ name: "item" }],
  views: {
    item: {
      row(object) {
        return { id: object.id, title: String(object.data.title ?? ""), state: "open" };
      },
      sections() {
        return [];
      },
      load() {
        return { markdown: "" };
      },
    },
  },
});

let seq = new Map<string, number>();

async function env(): Promise<{
  store: MemoryPluginStore;
  log: LogBackend;
  registry: PluginRegistry;
}> {
  const root = await tempRoot();
  const store = new MemoryPluginStore({ root: join(root, "plugins") });
  const registry = new PluginRegistry([plugin], { store });
  const log = openLog({ path: join(root, "store", "log.sqlite") });
  const views = createViews({ registry, store, log });
  opened.push(views);
  seq = new Map();
  return { store, log, registry };
}

async function add(
  log: LogBackend,
  runId: string,
  facts: { kind: string; payload: Record<string, unknown> }[],
): Promise<void> {
  const from = seq.get(runId) ?? 0;
  await log.append(
    runId,
    from,
    facts.map((fact) => ({
      kind: fact.kind,
      payload: fact.payload as never,
      cause: "test",
    })),
  );
  seq.set(runId, from + facts.length);
}

/** A log that counts the facts its readers take. */
function countingReads(log: LogBackend): {
  readonly log: LogBackend;
  facts(): number;
} {
  let facts = 0;
  const counted = new Proxy(log, {
    get(target, key, receiver) {
      if (key === "read") {
        return (runId: string, options?: Parameters<LogBackend["read"]>[1]) => {
          const inner = target.read(runId, options);
          return (async function* () {
            for await (const fact of inner) {
              facts += 1;
              yield fact;
            }
          })();
        };
      }
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as LogBackend;
  return { log: counted, facts: () => facts };
}

const entered = {
  kind: "step_entered",
  payload: { step: "ask", visit: 1, kind: "plugin" },
};
const asked = {
  kind: "effect_requested",
  payload: {
    effectId: "ask:1",
    effect: "run_plugin_step",
    step: "ask",
    replay: "safe",
    recovery: false,
    use: "x/y",
    params: {},
    check: null,
    due: null,
  },
};
const opened_ = {
  kind: "ask_opened",
  payload: {
    waitId: "w",
    effectId: "ask:1",
    step: "ask",
    prompt: "Approve?",
    choices: ["yes"],
  },
};

test("a question newer than the run list is one pending item", async () => {
  const e = await env();
  const run = await e.log.startRun("flow", "item:one");
  await add(e.log, run.runId, [entered, asked]);
  // The run list was read before the question was written.
  const stale = await e.log.runs({ active: true });
  const staleList = new Proxy(e.log, {
    get(target, key, receiver) {
      if (key === "runs") {
        return async () => stale;
      }
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as LogBackend;
  // A warm question scan covers the run list's snapshot and no more.
  expect(await listPending(staleList, e.registry)).toEqual([]);

  await add(e.log, run.runId, [opened_]);
  const items = await listPending(staleList, e.registry);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ runId: run.runId, waitId: "w", prompt: "Approve?" });
});

test("a question newer than the scan's target is left out", async () => {
  const e = await env();
  const run = await e.log.startRun("flow", "item:one");
  await add(e.log, run.runId, [
    { kind: "trigger_received", payload: { at: 1 } },
  ]);
  const target = (await e.log.run(run.runId))?.lastSeq;
  if (target === undefined) throw new Error("the run is gone");
  await add(e.log, run.runId, [opened_]);
  // The kept scan is read to the head, past the target it is asked about.
  expect((await scanAsks(e.log, run.runId)).asks.size).toBe(1);
  expect((await scanAsks(e.log, run.runId, target)).asks.size).toBe(0);
});

test("a run that is no longer active keeps no questions", async () => {
  const e = await env();
  const run = await e.log.startRun("flow", "item:one");
  await add(e.log, run.runId, [entered, asked, opened_]);
  const counted = countingReads(e.log);
  expect((await scanAsks(counted.log, run.runId)).asks.size).toBe(1);
  const first = counted.facts();
  expect(first).toBeGreaterThan(0);

  await e.log.endRun(run.runId);
  expect(await listPending(counted.log, e.registry)).toEqual([]);
  // The ended run's kept questions were dropped, so asking again reads its
  // whole history rather than answering from the kept scan.
  await scanAsks(counted.log, run.runId);
  expect(counted.facts() - first).toBe(first);
});
