/**
 * The package installs `serve` runs for its clients (ADR 0012 D7). A request is
 * answered once its install starts; the install goes on here, a second request
 * for it joins it, and how it ended is kept until it is asked for again or
 * `serve` stops. A reload hands to the process that follows the failed ones,
 * and the successful ones whose request asks for that.
 */

import { readFileSync, rmSync } from "node:fs";
import { isRecord, messageOf, type PluginInfo, type PluginInstall, type PluginSwitchOptions } from "@operad-io/engine";
import { writeJsonAtomicSync } from "@operad-io/engine/platform";

/** What the work of one request tells while it runs. */
export interface InstallReport {
  /** Names what is to be installed. */
  readonly package: (specifier: string) => void;
  /** The install has started: the request is answered now. */
  readonly started: () => void;
  /** One line the install printed; the first one also answers the request. */
  readonly progress: (line: string) => void;
  readonly signal: AbortSignal;
}

/** The plugin the work gave when it had nothing to install, else the install it is on. */
export type InstallAnswer =
  | { readonly plugin: PluginInfo; readonly install?: undefined }
  | { readonly install: PluginInstall };

export interface InstallRequest {
  /** Requests with one key ask for one install. */
  readonly key: string;
  /** The plugin the request names, when it names one. */
  readonly name?: string | undefined;
  readonly work: (report: InstallReport) => Promise<PluginInfo>;
  /** Told how the install ended, as is that of each request that joins it. */
  readonly later?: PluginSwitchOptions["onLater"];
  /** A reload keeps that it succeeded, not only that it failed. */
  readonly handOnSuccess?: boolean | undefined;
}

/** An ended install as a reloading `serve` hands it on. */
export interface EndedInstall {
  readonly key: string;
  readonly install: PluginInstall;
  /** What the home held for it when it ended. */
  readonly held: string;
}

/** Says what the home holds for one install, so that a change since it failed shows. */
export type HomeState = (key: string, install: PluginInstall) => Promise<string>;

type Listener = NonNullable<PluginSwitchOptions["onLater"]>;

/** "started" for an install under way, else the plugin of work that needed none. */
type Answered = PluginInfo | "started";

interface Job {
  /** Absent until there is something to install. */
  state?: PluginInstall | undefined;
  /** Set for an ended install a reload hands on, when its home could be read. */
  held?: string | undefined;
  running: boolean;
  /** Ends this install alone. */
  readonly stop: AbortController;
  readonly listeners: Listener[];
  /** Settles when the work is over. */
  done?: Promise<void> | undefined;
  /** Settles when the install starts, or with the work when nothing was installed. */
  readonly answered: Promise<Answered>;
}

export class PluginInstalls {
  private readonly jobs = new Map<string, Job>();
  private readonly work = new Set<Promise<void>>();
  private readonly signal: AbortSignal;
  private readonly homeState: HomeState;

  /** An aborted signal ends the installs under way. */
  constructor(signal: AbortSignal = new AbortController().signal, homeState: HomeState = async () => "") {
    this.signal = signal;
    this.homeState = homeState;
  }

  /** True once the installs are being ended, as at a stop. */
  get stopping(): boolean {
    return this.signal.aborted;
  }

  list(): readonly PluginInstall[] {
    return [...this.jobs.values()].flatMap((job) => (job.state === undefined ? [] : [job.state]));
  }

  /** The ended installs, for the process that follows a reload. */
  ended(): readonly EndedInstall[] {
    return [...this.jobs].flatMap(([key, { state, held }]) =>
      state !== undefined && held !== undefined ? [{ key, install: state, held }] : [],
    );
  }

  /** Lists the installs handed on, apart from those the home has changed for since. */
  async takeOver(ended: readonly EndedInstall[]): Promise<void> {
    for (const { key, install, held } of ended) {
      if ((await this.heldNow(key, install)) !== held) continue;
      this.jobs.set(key, {
        state: install,
        held,
        running: false,
        stop: new AbortController(),
        listeners: [],
        answered: Promise.resolve("started"),
      });
    }
  }

  /** The latest line of a running install. */
  progressOf(key: string): string | undefined {
    return this.jobs.get(key)?.state?.progress;
  }

  /** Drops how an ended install ended; a running one stays. */
  forget(key: string): void {
    if (this.jobs.get(key)?.running === false) this.jobs.delete(key);
  }

  /** True while an install is under way for this key. */
  running(key: string): boolean {
    return this.jobs.get(key)?.running === true;
  }

  /** Ends the install under way for this key, which fails with `reason`, and waits for it. */
  async cancel(key: string, reason: Error): Promise<void> {
    const job = this.jobs.get(key);
    if (job?.running !== true) return;
    job.stop.abort(reason);
    await job.done;
  }

  busy(): boolean {
    return this.work.size > 0;
  }

  /** Resolves once no install is under way. */
  async settled(): Promise<void> {
    while (this.work.size > 0) await Promise.all(this.work);
  }

  /** Starts the work, or joins the one running under the same key. */
  async run(request: InstallRequest): Promise<InstallAnswer> {
    const running = this.jobs.get(request.key);
    if (running?.running === true && request.later !== undefined) running.listeners.push(request.later);
    const job = running?.running === true ? running : this.start(request);
    const answered = await job.answered;
    if (answered !== "started") return { plugin: answered };
    // A started install has a state, and keeps one when it ends.
    if (job.state === undefined) throw new Error(`${request.key}: the install has no state`);
    return { install: job.state };
  }

  /** Undefined when the home cannot be read. */
  private async heldNow(key: string, install: PluginInstall): Promise<string | undefined> {
    return await this.homeState(key, install).catch(() => undefined);
  }

  private start(request: InstallRequest): Job {
    const answer = Promise.withResolvers<Answered>();
    const job: Job = {
      running: true,
      answered: answer.promise,
      stop: new AbortController(),
      listeners: request.later === undefined ? [] : [request.later],
    };
    this.jobs.set(request.key, job);
    let specifier = request.key;
    let started = false;
    const named = request.name === undefined ? {} : { name: request.name };
    const announce = (progress?: string): void => {
      started = true;
      job.state = {
        package: specifier,
        ...named,
        state: "installing",
        ...(progress === undefined ? {} : { progress }),
      };
      answer.resolve("started");
    };
    const report: InstallReport = {
      package: (value) => {
        specifier = value;
        if (job.state !== undefined) job.state = { ...job.state, package: value };
      },
      started: () => announce(job.state?.progress),
      progress: announce,
      signal: AbortSignal.any([this.signal, job.stop.signal]),
    };
    // The loop also reaches a listener that joins while an earlier one is told.
    const tell = async (outcome: Parameters<Listener>[0]): Promise<void> => {
      for (const listener of job.listeners) await listener(outcome);
    };
    const done = (async () => {
      try {
        const plugin = await request.work(report);
        if (!started) {
          this.jobs.delete(request.key);
          answer.resolve(plugin);
          return;
        }
        const installed: PluginInstall = { package: specifier, name: request.name ?? plugin.name, state: "installed" };
        if (request.handOnSuccess === true) job.held = await this.heldNow(request.key, installed);
        // Told first, so an install that reads as ended is also recorded.
        await tell({ plugin });
        job.state = installed;
      } catch (thrown) {
        // What a cancelled command printed says less than why it was ended.
        const error: unknown = job.stop.signal.aborted ? job.stop.signal.reason : thrown;
        if (!started) {
          this.jobs.delete(request.key);
          answer.reject(error);
          return;
        }
        const failed: PluginInstall = { package: specifier, ...named, state: "failed", reason: messageOf(error) };
        job.held = await this.heldNow(request.key, failed);
        await tell({ error });
        job.state = failed;
      }
    })().finally(() => {
      job.running = false;
      this.work.delete(done);
    });
    this.work.add(done);
    job.done = done;
    return job;
  }
}

/** Leaves the ended installs in `file` for the next process; with none, no file stays. */
export function handOnEnded(file: string, ended: readonly EndedInstall[]): void {
  if (ended.length === 0) rmSync(file, { force: true });
  else writeJsonAtomicSync(file, ended);
}

/** Reads what the process before left and removes it; a file that cannot be read gives none. */
export function takeEnded(file: string): readonly EndedInstall[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    value = undefined;
  }
  rmSync(file, { force: true });
  return Array.isArray(value) ? value.filter(isEndedInstall) : [];
}

function isEndedInstall(value: unknown): value is EndedInstall {
  if (!isRecord(value) || !isRecord(value.install)) return false;
  return (
    typeof value.key === "string" &&
    typeof value.held === "string" &&
    typeof value.install.package === "string" &&
    (value.install.state === "failed" || value.install.state === "installed")
  );
}
