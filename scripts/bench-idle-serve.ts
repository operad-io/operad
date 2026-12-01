/**
 * bench-idle-serve.ts: CPU of an idle `operad serve` on a large object store.
 *
 * It builds a synthetic home and store with ~1500 merged tasks whose briefs are
 * 10-50 KB, so the objects table has overflow pages, registers the repository
 * and a draft plan, and then runs the real `serve` command against it. The
 * fixture is built with the code of `--repo` too, so a base checkout's store
 * does not already hold an index its serve does not create. Nothing in the
 * fixture changes while it runs. The script reports the serve CPU during a
 * measured window and the time `operad pending` takes, and fails instead of
 * reporting a number when either measurement cannot be read.
 *
 * Example:
 *   bun scripts/bench-idle-serve.ts --repo /path/to/base --label before
 *   bun scripts/bench-idle-serve.ts --repo . --label after
 */

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

type EngineModule = typeof import("@operad-io/engine");
type DevModule = typeof import("@operad-io/dev");

interface Options {
  readonly repo: string;
  readonly label: string;
  readonly count: number;
  readonly durationMs: number;
  readonly warmupMs: number;
  readonly keep: boolean;
}

function usage(): string {
  return [
    "usage: bun scripts/bench-idle-serve.ts [options]",
    "  --repo <path>      checkout to build the fixture and run serve from (default: cwd)",
    "  --label <name>     name for this measurement (default: repo name)",
    "  --count <n>        tasks in the fixture (default: 1500)",
    "  --duration <ms>    measured idle time (default: 10000)",
    "  --warmup <ms>      settle time before measuring (default: 3000)",
    "  --keep             keep the temp home",
  ].join("\n");
}

function valueOf(argv: readonly string[], index: number, name: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

function parseArgs(argv: readonly string[]): Options {
  let repo = process.cwd();
  let label: string | undefined;
  let count = 1500;
  let durationMs = 10_000;
  let warmupMs = 3_000;
  let keep = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    const [name, inline] = arg.includes("=") ? arg.split("=", 2) : [arg, undefined];
    const value = (): string => inline ?? valueOf(argv, index, name);
    switch (name) {
      case "--repo":
        repo = value();
        if (inline === undefined) index += 1;
        break;
      case "--label":
        label = value();
        if (inline === undefined) index += 1;
        break;
      case "--count":
        count = Number(value());
        if (inline === undefined) index += 1;
        break;
      case "--duration":
        durationMs = Number(value());
        if (inline === undefined) index += 1;
        break;
      case "--warmup":
        warmupMs = Number(value());
        if (inline === undefined) index += 1;
        break;
      case "--keep":
        keep = true;
        break;
      case "--help":
        console.log(usage());
        process.exit(0);
        break;
      default:
        throw new Error(`unknown option ${arg}\n${usage()}`);
    }
  }
  if (!Number.isInteger(count) || count < 1) throw new Error("--count must be a positive integer");
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error("--duration must be positive");
  if (!Number.isFinite(warmupMs) || warmupMs < 0) throw new Error("--warmup must be zero or positive");
  const root = resolve(repo);
  return {
    repo: root,
    label: label ?? root.split("/").at(-1) ?? "idle",
    count,
    durationMs,
    warmupMs,
    keep,
  };
}

/** The engine and dev modules of the checkout the fixture and serve use. */
export async function repoCode(repo: string): Promise<{ engine: EngineModule; dev: DevModule }> {
  const load = async <T>(path: string): Promise<T> =>
    (await import(pathToFileURL(path).href)) as T;
  return {
    engine: await load<EngineModule>(join(repo, "packages/engine/src/index.ts")),
    dev: await load<DevModule>(join(repo, "packages/dev/src/index.ts")),
  };
}

function git(cwd: string, args: readonly string[]): void {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

async function makeRepository(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  git(path, ["init", "-q"]);
  git(path, ["remote", "add", "origin", "https://example.com/repo.git"]);
  await writeFile(join(path, "README.md"), "# idle serve fixture\n");
  git(path, ["add", "README.md"]);
  git(path, ["-c", "user.name=bench", "-c", "user.email=bench@example.com", "commit", "-qm", "start"]);
}

/** A brief of 10-50 KB, varied so the page mix is not one size. */
function briefFor(index: number): string {
  const size = 10_240 + ((index * 7919) % 40_960);
  return `# Task ${index}\n\n${"idle fixture line\n".repeat(Math.ceil(size / 18)).slice(0, size)}`;
}

export interface Fixture {
  readonly root: string;
  readonly home: string;
}

export async function makeFixture(
  options: { readonly count: number },
  code: { readonly engine: EngineModule; readonly dev: DevModule },
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "operad-idle-serve-"));
  const home = join(root, "home");
  const repository = join(root, "repository");
  const storeRoot = join(home, "store");
  await mkdir(storeRoot, { recursive: true });
  await makeRepository(repository);

  const log = await code.engine.openSqliteLogBackend(join(storeRoot, "log.sqlite"));
  await log.close();
  const store = new code.engine.SqlitePluginStore({ root: storeRoot, follow: false });
  try {
    const repo = await code.dev.addRepository(store, { path: repository });
    const plan = await code.dev.addPlan(store, {
      repository: repo,
      slug: "idle-fixture",
      title: "Idle fixture",
    });
    const planId = code.dev.idOfKey(plan.id);
    for (let index = 1; index <= options.count; index += 1) {
      const id = code.dev.formatId("task", index, `idle-${String(index)}`);
      const data = {
        repository: repo.name,
        plan: planId,
        title: `Idle task ${index}`,
        brief: briefFor(index),
        after: [],
        phase: "merged",
        attempts: 0,
        run: null,
      };
      store.put("task", code.dev.storeKey(repo.name, id), data, "bench seed");
    }
  } finally {
    store.close();
  }

  const config = {
    plugins: {
      claude: { module: "@operad-io/harness-claude", enabled: false, settings: {} },
      chat: { module: "@operad-io/chat", enabled: true, settings: {} },
      pool: { module: "@operad-io/pool", enabled: true, settings: {} },
      shell: { module: "@operad-io/shell", enabled: true, settings: {} },
      dev: { module: "@operad-io/dev", enabled: true, settings: {} },
    },
    store: { backend: "sqlite", path: join(storeRoot, "log.sqlite") },
    http: { enabled: true, port: 0, listen: ["127.0.0.1"] },
    notify: { enabled: false },
  };
  await writeFile(join(home, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  await writeFile(join(home, "triggers.json"), "[]\n");
  return { root, home };
}

/** The CPU time `ps -o time=` prints, as seconds; undefined when it is not a time. */
export function parseCpuTime(text: string): number | undefined {
  const value = text.trim().split("\n").at(-1) ?? "";
  const parts = value.split(":");
  if (parts.length < 2 || parts.length > 3) return undefined;
  const seconds = Number(parts.at(-1));
  const minutes = Number(parts.at(-2));
  const hours = parts.length === 3 ? Number(parts[0]) : 0;
  if (![seconds, minutes, hours].every(Number.isFinite)) return undefined;
  return hours * 3600 + minutes * 60 + seconds;
}

/** The serve CPU time between two `ps` reads; a read that failed is an error, not zero. */
export function cpuSecondsBetween(before: number | undefined, after: number | undefined): number {
  if (before === undefined || after === undefined) {
    throw new Error("cannot read the serve CPU time from ps; the measurement is not valid");
  }
  return Math.max(0, after - before);
}

function readCpuSeconds(pid: number): number | undefined {
  const result = Bun.spawnSync({
    cmd: ["ps", "-p", String(pid), "-o", "time="],
    stdout: "pipe",
    stderr: "ignore",
  });
  if (result.exitCode !== 0) return undefined;
  return parseCpuTime(result.stdout.toString());
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

class Output {
  text = "";
  private readonly waiters: Array<() => void> = [];
  constructor(child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
    for (const stream of [child.stdout, child.stderr]) {
      void (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of stream) {
          this.text += decoder.decode(chunk, { stream: true });
          for (const wake of this.waiters.splice(0)) wake();
        }
      })();
    }
    void child.exited.then(() => {
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  async until(pattern: RegExp, timeoutMs: number, what: string): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!pattern.test(this.text)) {
      if (performance.now() >= deadline) {
        throw new Error(`timed out waiting for ${what}; saw:\n${this.text}`);
      }
      await new Promise<void>((done) => {
        const timer = setTimeout(done, Math.max(1, deadline - performance.now()));
        this.waiters.push(() => {
          clearTimeout(timer);
          done();
        });
      });
    }
  }
}

/** A started `operad pending`, and what it printed when it ended. */
export interface PendingRun {
  readonly exited: Promise<number>;
  readonly stderr: Promise<string>;
}

/** How long a started `operad pending` took; a non-zero exit is an error, not a time. */
export async function pendingMs(
  run: PendingRun,
  started: number,
  clock: () => number = () => performance.now(),
): Promise<number> {
  const [code, stderr] = await Promise.all([run.exited, run.stderr]);
  if (code !== 0) {
    throw new Error(`operad pending exited with code ${code}: ${stderr.trim()}`);
  }
  return clock() - started;
}

async function runPending(repo: string, home: string): Promise<number> {
  const entry = join(repo, "packages/cli/bin/operad.ts");
  const started = performance.now();
  const child = Bun.spawn({
    cmd: [process.execPath, entry, "pending"],
    cwd: home,
    env: { ...process.env, OPERAD_HOME: home },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  return pendingMs({ exited: child.exited, stderr: new Response(child.stderr).text() }, started);
}

async function stop(child: Bun.Subprocess<"ignore", "pipe", "pipe">): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    child.exited.then(() => true),
    sleep(10_000).then(() => false),
  ]);
  if (!stopped && child.exitCode === null) {
    child.kill("SIGKILL");
    await child.exited;
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const fixture = await makeFixture(options, await repoCode(options.repo));
  const entry = join(options.repo, "packages/cli/bin/operad.ts");
  if (!existsSync(entry)) throw new Error(`no operad CLI at ${entry}`);
  const child = Bun.spawn({
    cmd: [process.execPath, entry, "serve"],
    cwd: fixture.home,
    env: { ...process.env, OPERAD_HOME: fixture.home },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = new Output(child);
  try {
    await output.until(/http http:\/\/\S+/, 30_000, "the http address");
    if (options.warmupMs > 0) await sleep(options.warmupMs);
    const before = readCpuSeconds(child.pid);
    const started = performance.now();
    await sleep(options.durationMs);
    const after = readCpuSeconds(child.pid);
    const elapsed = (performance.now() - started) / 1000;
    const cpuSeconds = cpuSecondsBetween(before, after);
    const pendings: number[] = [];
    for (let index = 0; index < 5; index += 1) pendings.push(await runPending(options.repo, fixture.home));
    pendings.sort((left, right) => left - right);
    const result = {
      kind: "operad-idle-serve-bench",
      version: 1,
      label: options.label,
      repo: options.repo,
      home: fixture.home,
      count: options.count,
      durationMs: options.durationMs,
      cpuSeconds: Math.round(cpuSeconds * 100) / 100,
      cpuPercent: Math.round((cpuSeconds / elapsed) * 1000) / 10,
      pendingP50Ms: Math.round((pendings[2] ?? 0) * 10) / 10,
    };
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await stop(child);
    const file = join(fixture.home, "store", "plugins.sqlite");
    if (existsSync(file)) {
      const database = new Database(file);
      try {
        database.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
      } catch {
        // A fixture the serve left closed is still a fixture.
      } finally {
        database.close();
      }
    }
    if (!options.keep) await rm(fixture.root, { recursive: true, force: true });
    else console.error(`kept ${fixture.root}`);
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
