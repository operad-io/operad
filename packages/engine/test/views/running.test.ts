import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MemoryPluginStore,
  PluginRegistry,
  createViews,
  definePlugin,
  runTimes,
  listRunning,
  openLog,
  parseObjectId,
  scanAsks,
  scanLimits,
  type LogBackend,
  type Views,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../plugin/support.ts";

afterAll(cleanupTempRoots);

const opened: Views[] = [];
afterEach(() => {
  for (const views of opened.splice(0)) views.close();
});

const counts = { rows: 0 };

const plugin = definePlugin({
  name: "rows",
  kind: "domain",
  version: "0.0.1",
  objects: [{ name: "item", index: ["state"] }],
  views: {
    item: {
      row(object) {
        counts.rows += 1;
        if (object.data.mode === "throws") throw new Error("the row is broken");
        return {
          id: object.id,
          title: String(object.data.title ?? ""),
          state: "open",
          ...(object.data.selfRunning === true ? { running: true } : {}),
          ...(object.data.mark === "integrating" ? { mark: "integrating" as const } : {}),
        };
      },
      sections() {
        return [];
      },
      growthObjects: (_ctx, object) => {
        const follow = object.data.follow;
        const ref = typeof follow === "string" ? parseObjectId(follow) : undefined;
        return ref === undefined ? [] : [ref];
      },
      load() {
        return { markdown: "" };
      },
    },
  },
});

let now = 1_000_000;

async function env(): Promise<{
  store: MemoryPluginStore;
  log: LogBackend;
  views: Views;
}> {
  const root = await tempRoot();
  const store = new MemoryPluginStore({ root: join(root, "plugins") });
  const registry = new PluginRegistry([plugin], { store });
  const log = openLog({ path: join(root, "store", "log.sqlite"), clock: () => now });
  const views = createViews({ registry, store, log });
  opened.push(views);
  counts.rows = 0;
  return { store, log, views };
}

let seq = new Map<string, number>();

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

/** A log that counts the facts its readers take, to show a read is incremental. */
function countingReads(log: LogBackend): {
  readonly log: LogBackend;
  facts(): number;
  reads(): number;
} {
  let facts = 0;
  let reads = 0;
  const counted = new Proxy(log, {
    get(target, key, receiver) {
      if (key === "read") {
        return (runId: string, options?: Parameters<LogBackend["read"]>[1]) => {
          reads += 1;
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
  return { log: counted, facts: () => facts, reads: () => reads };
}

/** A log whose active run list can leave a run out, as a stale read would. */
function hidableRuns(log: LogBackend): {
  readonly log: LogBackend;
  hide(runId: string): void;
  show(runId: string): void;
} {
  const hidden = new Set<string>();
  const proxy = new Proxy(log, {
    get(target, key, receiver) {
      if (key === "runs") {
        return async (options?: Parameters<LogBackend["runs"]>[0]) => {
          const runs = await target.runs(options);
          return options?.active === true
            ? runs.filter((run) => !hidden.has(run.runId))
            : runs;
        };
      }
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as LogBackend;
  return {
    log: proxy,
    hide: (runId) => hidden.add(runId),
    show: (runId) => hidden.delete(runId),
  };
}

const enter = (step: string, visit = 1) => ({
  kind: "step_entered",
  payload: { step, visit, kind: "plugin" },
});
const request = (step: string, effectId: string, recovery = false) => ({
  kind: "effect_requested",
  payload: {
    effectId,
    effect: "run_plugin_step",
    step,
    replay: "safe",
    recovery,
    use: "x/y",
    params: {},
    check: null,
    due: null,
  },
});

describe("the running view names the object and times the step", () => {
  test("object, title and step time; the run age stays", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "one", { title: "First" }, "seed");
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    now = 1_060_000;
    await add(e.log, run.runId, [enter("work"), request("work", "work:1")]);

    const [item] = await listRunning(e.log, () => 1_100_000, e.views);
    expect(item).toMatchObject({
      runId: run.runId,
      object: "one",
      title: "First",
      stepStartedAt: 1_060_000,
      stepElapsedMs: 40_000,
      startedAt: 1_000_000,
      elapsedMs: 100_000,
    });
  });

  test("a run without an object has no object or title", async () => {
    seq = new Map();
    const e = await env();
    now = 1_000_000;
    const run = await e.log.startRun("flow", "flow:rows/flow");
    await add(e.log, run.runId, [enter("work")]);
    const [item] = await listRunning(e.log, () => 1_000_500, e.views);
    expect(item).toMatchObject({ object: null, title: null });
  });

  test("a throwing row leaves the title null", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "bad", { mode: "throws", title: "x" }, "seed");
    const run = await e.log.startRun("flow", "item:bad");
    await add(e.log, run.runId, [enter("work")]);
    const [item] = await listRunning(e.log, () => now, e.views);
    expect(item?.title).toBeNull();
    expect(item?.object).toBe("bad");
  });

  test("a views object that throws leaves the title null", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(e.log, run.runId, [enter("work")]);
    const broken = {
      rowsOf: () => Promise.reject(new Error("down")),
    } as unknown as Views;
    const [item] = await listRunning(e.log, () => now, broken);
    expect(item?.title).toBeNull();
  });

  test("step time resets on a new step and on a new attempt", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "one", { title: "First" }, "seed");
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    now = 1_010_000;
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    expect((await listRunning(e.log, () => 1_050_000))[0]?.stepStartedAt).toBe(1_010_000);

    now = 1_030_000;
    await add(e.log, run.runId, [enter("b"), request("b", "b:1")]);
    const second = (await listRunning(e.log, () => 1_050_000))[0];
    expect(second?.stepStartedAt).toBe(1_030_000);
    expect(second?.stepElapsedMs).toBe(20_000);

    now = 1_045_000;
    await add(e.log, run.runId, [
      { kind: "step_interrupted", payload: { effectId: "b:1" } },
      request("b", "b:1", true),
    ]);
    const third = (await listRunning(e.log, () => 1_050_000))[0];
    expect(third?.stepStartedAt).toBe(1_045_000);
    expect(third?.stepElapsedMs).toBe(5_000);
    expect(third?.elapsedMs).toBe(50_000);
  });

  test("a run's times: steps, a person wait of its own, and the run's end", async () => {
    seq = new Map();
    const e = await env();
    expect(await runTimes(e.log, "no-such-run")).toBeUndefined();
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    // Runs the caller already read are not read again.
    let reads = 0;
    const counting = new Proxy(e.log, {
      get: (target, key) => {
        if (key === "runs") return () => { reads += 1; return target.runs(); };
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const known = e.log.runs();
    await runTimes(counting, run.runId, known);
    await runTimes(counting, run.runId, known);
    expect(reads).toBe(0);
    now = 1_010_000;
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    expect(await runTimes(e.log, run.runId)).toEqual({
      startedAt: 1_000_000,
      endedAt: null,
      segments: [{ step: "a", person: false, from: 1_010_000, to: null }],
    });
    now = 1_020_000;
    await add(e.log, run.runId, [
      enter("ask"),
      {
        kind: "waiting_for_person",
        payload: { waitId: "ask:1", step: "ask", prompt: "p", choices: ["x"], waitKind: "step", effectId: null },
      },
    ]);
    now = 1_090_000;
    await add(e.log, run.runId, [{ kind: "run_ended", payload: { status: "cancelled", reason: null } }]);
    await e.log.endRun(run.runId);
    expect(await runTimes(e.log, run.runId)).toEqual({
      startedAt: 1_000_000,
      endedAt: 1_090_000,
      segments: [
        { step: "a", person: false, from: 1_010_000, to: 1_020_000 },
        { step: "ask", person: true, from: 1_020_000, to: 1_090_000 },
      ],
    });
  });

  test("titles come from one rowsOf call, one read per object", async () => {
    seq = new Map();
    const e = await env();
    for (let at = 0; at < 10; at += 1) {
      e.store.put("item", `o${at}`, { title: `T${at}` }, "seed");
      const run = await e.log.startRun("flow", `item:o${at}`);
      await add(e.log, run.runId, [enter("work")]);
    }
    counts.rows = 0;
    const items = await listRunning(e.log, () => now, e.views);
    expect(items.map((item) => item.title).sort()).toEqual(
      Array.from({ length: 10 }, (_, at) => `T${at}`).sort(),
    );
    expect(counts.rows).toBe(10);
  });

  test("an item carries its object's row mark, and none when the row has none", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "m", { title: "M", mark: "integrating" }, "seed");
    e.store.put("item", "p", { title: "P" }, "seed");
    for (const id of ["m", "p"]) {
      const run = await e.log.startRun("flow", `item:${id}`);
      await add(e.log, run.runId, [enter("work")]);
    }
    const items = await listRunning(e.log, () => now, e.views);
    const marked = items.find((item) => item.title === "M");
    const plain = items.find((item) => item.title === "P");
    expect(marked?.mark).toBe("integrating");
    expect(plain).toBeDefined();
    expect(plain !== undefined && "mark" in plain).toBe(false);
  });

  test("a plugin's own running flag marks a row running although no run is on the object", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "self", { title: "Self", selfRunning: true }, "seed");
    const listed = (await e.views.list("item")).rows.find((row) => row.id === "self");
    expect(listed).toMatchObject({ state: "open", running: true });
    expect((await e.views.get("item:self")).row.running).toBe(true);
  });

  test("a change of one object announces the other object its view names", async () => {
    seq = new Map();
    const e = await env();
    e.store.put("item", "child", { title: "Child", follow: "item:parent" }, "seed");
    const stream = e.views.events()[Symbol.asyncIterator]();
    try {
      await e.store.append({
        type: "test.growth",
        object: { type: "item", id: "child" },
        cause: "test",
        data: {},
      });
      const first = await stream.next();
      const second = await stream.next();
      expect([first.value?.id, second.value?.id]).toContain("parent");
    } finally {
      await stream.return?.();
    }
  });
});

describe("a view of an active run reads its history once", () => {
  test("a repeated running view reads no facts, and a new fact costs only itself", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const counted = countingReads(e.log);
    expect(await listRunning(counted.log, () => now)).toHaveLength(1);
    expect(counted.facts()).toBeGreaterThanOrEqual(1000);

    const factsAfterFirst = counted.facts();
    const readsAfterFirst = counted.reads();
    expect(await listRunning(counted.log, () => now)).toHaveLength(1);
    expect(counted.facts()).toBe(factsAfterFirst);
    expect(counted.reads()).toBe(readsAfterFirst);

    now += 1_000;
    await add(e.log, run.runId, [{ kind: "trigger_received", payload: { at: 1001 } }]);
    const beforeAppend = counted.facts();
    expect(await listRunning(counted.log, () => now)).toHaveLength(1);
    expect(counted.facts() - beforeAppend).toBeLessThanOrEqual(2);
  });

  test("a repeated limit scan reads no facts, and a new fact costs only itself", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const counted = countingReads(e.log);
    expect(await scanLimits(counted.log)).toEqual([]);
    expect(counted.facts()).toBeGreaterThanOrEqual(1000);

    const factsAfterFirst = counted.facts();
    expect(await scanLimits(counted.log)).toEqual([]);
    expect(counted.facts()).toBe(factsAfterFirst);

    now += 1_000;
    await add(e.log, run.runId, [{ kind: "trigger_received", payload: { at: 1001 } }]);
    const beforeAppend = counted.facts();
    expect(await scanLimits(counted.log)).toEqual([]);
    expect(counted.facts() - beforeAppend).toBe(1);
  });

  test("a repeated question scan reads no facts, and a new fact costs only itself", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const counted = countingReads(e.log);
    expect((await scanAsks(counted.log, run.runId)).asks.size).toBe(0);
    expect(counted.facts()).toBeGreaterThanOrEqual(1000);

    const factsAfterFirst = counted.facts();
    expect((await scanAsks(counted.log, run.runId)).asks.size).toBe(0);
    expect(counted.facts()).toBe(factsAfterFirst);

    now += 1_000;
    await add(e.log, run.runId, [
      {
        kind: "ask_opened",
        payload: { waitId: "w", effectId: "ask:1", step: "ask", prompt: "p", choices: ["yes"] },
      },
    ]);
    const fresh = await e.log.run(run.runId);
    if (fresh === undefined) throw new Error("the run is gone");
    const beforeAppend = counted.facts();
    const scanned = await scanAsks(counted.log, run.runId, fresh.lastSeq);
    expect(scanned.asks.size).toBe(1);
    expect(counted.facts() - beforeAppend).toBe(1);
  });

  test("a kept read is dropped when its run leaves the active list", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const hidable = hidableRuns(e.log);
    const counted = countingReads(hidable.log);
    expect(await listRunning(counted.log, () => now)).toHaveLength(1);
    const first = counted.facts();
    expect(first).toBeGreaterThanOrEqual(1000);

    // The run is active still, but an active list does not name it: its
    // kept read is dropped, so naming it again reads the history again.
    hidable.hide(run.runId);
    expect(await listRunning(counted.log, () => now)).toEqual([]);
    hidable.show(run.runId);
    // Warm the limit scan, so only the running view's kept read can read now.
    await scanLimits(counted.log);
    const second = counted.facts();
    expect(await listRunning(counted.log, () => now)).toHaveLength(1);
    expect(counted.facts() - second).toBeGreaterThanOrEqual(1000);
  });

  test("a kept limit scan is dropped when its run leaves the active list", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const hidable = hidableRuns(e.log);
    const counted = countingReads(hidable.log);
    expect(await scanLimits(counted.log)).toEqual([]);
    const first = counted.facts();
    expect(first).toBeGreaterThanOrEqual(1000);

    hidable.hide(run.runId);
    expect(await scanLimits(counted.log)).toEqual([]);
    hidable.show(run.runId);
    expect(await scanLimits(counted.log)).toEqual([]);
    expect(counted.facts() - first).toBeGreaterThanOrEqual(1000);
  });

  test("two views that start together read the history once", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const alone = countingReads(e.log);
    await listRunning(alone.log, () => now);
    const one = alone.facts();

    const together = countingReads(e.log);
    await Promise.all([
      listRunning(together.log, () => now),
      listRunning(together.log, () => now),
    ]);
    expect(together.facts()).toBe(one);
  });

  test("two limit scans that start together read the history once", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const alone = countingReads(e.log);
    await scanLimits(alone.log);
    const one = alone.facts();

    const together = countingReads(e.log);
    await Promise.all([scanLimits(together.log), scanLimits(together.log)]);
    expect(together.facts()).toBe(one);
  });

  test("two question scans that start together read the history once", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(
      e.log,
      run.runId,
      Array.from({ length: 1000 }, (_, at) => ({
        kind: "trigger_received",
        payload: { at },
      })),
    );
    const alone = countingReads(e.log);
    await scanAsks(alone.log, run.runId);
    const one = alone.facts();

    const together = countingReads(e.log);
    await Promise.all([
      scanAsks(together.log, run.runId),
      scanAsks(together.log, run.runId),
    ]);
    expect(together.facts()).toBe(one);
  });

  test("one run snapshot names both the step and the queued place", async () => {
    seq = new Map();
    const e = await env();
    const run = await e.log.startRun("flow", "item:one");
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    const stale = await e.log.runs({ active: true });
    let calls = 0;
    const oneSnapshot = new Proxy(e.log, {
      get(target, key, receiver) {
        if (key === "runs") {
          return async (options?: Parameters<LogBackend["runs"]>[0]) => {
            calls += 1;
            return options?.active === true ? stale : target.runs(options);
          };
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as LogBackend;
    // A warm read covers the snapshot the run list names.
    await listRunning(oneSnapshot, () => now);

    // A newer step was queued after the snapshot was read.
    await add(e.log, run.runId, [
      { kind: "step_queued", payload: { step: "b", effectId: "b:1", key: "k", concurrent: 1 } },
      request("b", "b:1"),
    ]);
    calls = 0;
    const [item] = await listRunning(oneSnapshot, () => now);
    expect(calls).toBe(1);
    expect(item?.step).toBe("a");
    expect(item?.queued).toBeNull();
  });

  test("a queue newer than the run list is not paired with an older step", async () => {
    seq = new Map();
    const e = await env();
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    const snapshot = await e.log.runs({ active: true });
    // The queue is written after the run list was read, before the scan runs.
    await add(e.log, run.runId, [
      request("b", "b:1"),
      { kind: "step_queued", payload: { step: "b", effectId: "b:1", key: "k", concurrent: 1 } },
    ]);
    const stale = new Proxy(e.log, {
      get(target, key, receiver) {
        if (key === "runs") {
          return async (options?: Parameters<LogBackend["runs"]>[0]) =>
            options?.active === true ? snapshot : target.runs(options);
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as LogBackend;

    const [item] = await listRunning(stale, () => now);
    expect(item?.step).toBe("a");
    expect(item?.queued).toBeNull();
  });

  test("a kept scan already past the run list does not add a queue", async () => {
    seq = new Map();
    const e = await env();
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    now = 1_010_000;
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    const earlier = await e.log.runs({ active: true });
    now = 1_020_000;
    await add(e.log, run.runId, [
      request("b", "b:1"),
      { kind: "step_queued", payload: { step: "b", effectId: "b:1", key: "k", concurrent: 1 } },
    ]);
    let active = await e.log.runs({ active: true });
    const scanning = new Proxy(e.log, {
      get(target, key, receiver) {
        if (key === "runs") {
          return async (options?: Parameters<LogBackend["runs"]>[0]) =>
            options?.active === true ? active : target.runs(options);
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as LogBackend;
    // Another request, or a grant, scans the run past the earlier list.
    await scanLimits(scanning);

    active = earlier;
    const [item] = await listRunning(scanning, () => 1_030_000);
    expect(item?.step).toBe("a");
    expect(item?.queued).toBeNull();
    expect(item?.stepStartedAt).toBe(1_010_000);
    expect(item?.stepElapsedMs).toBe(20_000);
  });

  test("a queued step and its step time come from one snapshot", async () => {
    seq = new Map();
    const e = await env();
    now = 1_000_000;
    const run = await e.log.startRun("flow", "item:one");
    await add(e.log, run.runId, [enter("a"), request("a", "a:1")]);
    await add(e.log, run.runId, [
      request("b", "b:1"),
      { kind: "step_queued", payload: { step: "b", effectId: "b:1", key: "k", concurrent: 1 } },
    ]);
    const snapshot = await e.log.runs({ active: true });
    const from = snapshot[0]?.lastSeq;
    if (from === undefined) throw new Error("the run is gone");

    // The first read is the limit scan. It ends, then the place is granted,
    // before the running view reads the step.
    let granted = false;
    const interleaved = new Proxy(e.log, {
      get(target, key, receiver) {
        if (key === "runs") {
          return async (options?: Parameters<LogBackend["runs"]>[0]) =>
            options?.active === true ? snapshot : target.runs(options);
        }
        if (key === "read") {
          return (runId: string, options?: Parameters<LogBackend["read"]>[1]) => {
            const inner = target.read(runId, options);
            return (async function* () {
              for await (const fact of inner) yield fact;
              if (!granted) {
                granted = true;
                await target.append(runId, from, [
                  { kind: "step_slot", payload: { effectId: "b:1", key: "k" }, cause: "test" },
                ]);
              }
            })();
          };
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as LogBackend;

    const [item] = await listRunning(interleaved, () => now);
    expect(granted).toBe(true);
    expect(item?.queued).toEqual({ key: "k", ahead: 0 });
    expect(item?.stepStartedAt).toBeNull();
    expect(item?.stepElapsedMs).toBe(0);

    // A later request sees the grant in both halves: not queued, step timed.
    const [later] = await listRunning(e.log, () => now);
    expect(later?.queued).toBeNull();
    expect(later?.stepStartedAt).not.toBeNull();
  });
});

describe("a view's run times read only the run it names", () => {
  test("the run times do not list every run", async () => {
    seq = new Map();
    const root = await tempRoot();
    const store = new MemoryPluginStore({ root: join(root, "plugins") });
    const timing = definePlugin({
      name: "timing",
      kind: "domain",
      version: "0.0.1",
      objects: [{ name: "job" }],
      views: {
        job: {
          row(object) {
            return { id: object.id, title: String(object.data.title ?? ""), state: "open" };
          },
          sections() {
            return [{ id: "main", title: "Main" }];
          },
          async load(ctx, object) {
            const runId = object.data.runId;
            if (typeof runId !== "string" || ctx.runTimes === undefined) {
              return { markdown: "" };
            }
            // A view may ask twice; the run's history is still read once.
            const first = await ctx.runTimes(runId);
            const second = await ctx.runTimes(runId);
            const steps = (first?.segments ?? []).map((item) => item.step).join(",");
            return { markdown: `${steps}|${(second?.segments ?? []).length}` };
          },
        },
      },
    });
    const registry = new PluginRegistry([timing], { store });
    const log = openLog({ path: join(root, "store", "log.sqlite") });
    const run = await log.startRun("flow", "job:one");
    await add(log, run.runId, [enter("work"), request("work", "work:1")]);
    store.put("job", "one", { title: "One", runId: run.runId }, "seed");

    let unfiltered = 0;
    let reads = 0;
    const counted = new Proxy(log, {
      get(target, key, receiver) {
        if (key === "runs") {
          return async (options?: Parameters<LogBackend["runs"]>[0]) => {
            if (options === undefined) unfiltered += 1;
            return target.runs(options);
          };
        }
        if (key === "read") {
          return (runId: string, options?: Parameters<LogBackend["read"]>[1]) => {
            reads += 1;
            return target.read(runId, options);
          };
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as LogBackend;
    const views = createViews({ registry, store, log: counted });
    opened.push(views);
    try {
      const section = await views.section("job:one", "main");
      expect(section.markdown).toBe("work|1");
      expect(unfiltered).toBe(0);
      expect(reads).toBe(1);
    } finally {
      views.close();
      opened.splice(opened.indexOf(views), 1);
    }
  });
});
