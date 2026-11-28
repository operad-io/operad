/**
 * The package installs `serve` runs for its clients (ADR 0012 D7). A request is
 * answered once its install starts; the install goes on here, a second request
 * for it joins it, and how it ended is kept until it is asked for again or this
 * process ends.
 */

import { messageOf, type PluginInfo, type PluginInstall, type PluginSwitchOptions } from "@operad-io/engine";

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
  readonly later?: PluginSwitchOptions["onLater"];
}

/** "started" for an install under way, else the plugin of work that needed none. */
type Answered = PluginInfo | "started";

interface Job {
  /** Absent until there is something to install. */
  state?: PluginInstall | undefined;
  running: boolean;
  /** Settles when the install starts, or with the work when nothing was installed. */
  readonly answered: Promise<Answered>;
}

export class PluginInstalls {
  private readonly jobs = new Map<string, Job>();
  private readonly work = new Set<Promise<void>>();
  private readonly signal: AbortSignal;

  /** An aborted signal ends the installs under way. */
  constructor(signal: AbortSignal = new AbortController().signal) {
    this.signal = signal;
  }

  list(): readonly PluginInstall[] {
    return [...this.jobs.values()].flatMap((job) => (job.state === undefined ? [] : [job.state]));
  }

  /** The latest line of a running install. */
  progressOf(key: string): string | undefined {
    return this.jobs.get(key)?.state?.progress;
  }

  /** Drops how an ended install ended; a running one stays. */
  forget(key: string): void {
    if (this.jobs.get(key)?.running === false) this.jobs.delete(key);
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
    const job = running?.running === true ? running : this.start(request);
    const answered = await job.answered;
    if (answered !== "started") return { plugin: answered };
    // A started install has a state, and keeps one when it ends.
    if (job.state === undefined) throw new Error(`${request.key}: the install has no state`);
    return { install: job.state };
  }

  private start(request: InstallRequest): Job {
    const answer = Promise.withResolvers<Answered>();
    const job: Job = { running: true, answered: answer.promise };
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
      signal: this.signal,
    };
    const done = (async () => {
      try {
        const plugin = await request.work(report);
        if (!started) {
          this.jobs.delete(request.key);
          answer.resolve(plugin);
          return;
        }
        // Told first, so an install that reads as ended is also recorded.
        await request.later?.({ plugin });
        job.state = { package: specifier, name: request.name ?? plugin.name, state: "installed" };
      } catch (error) {
        if (!started) {
          this.jobs.delete(request.key);
          answer.reject(error);
          return;
        }
        await request.later?.({ error });
        job.state = { package: specifier, ...named, state: "failed", reason: messageOf(error) };
      }
    })().finally(() => {
      job.running = false;
      this.work.delete(done);
    });
    this.work.add(done);
    return job;
  }
}
