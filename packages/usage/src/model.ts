/**
 * What one subscription's usage looks like, whatever provider it came from.
 * Every value here is JSON, so a snapshot is stored as an object's data as it is.
 */

/** One metered window of a subscription, such as the five-hour one. */
export interface UsageWindow {
  /** A short name: `5h`, `7d`, `30d`, or the provider's own words. */
  readonly label: string;
  /** What the window meters when a subscription has several, such as a model family. */
  readonly group?: string;
  /** The share of the window already spent, 0 to 100. */
  readonly usedPercent: number;
  /** When the window starts over, in milliseconds since the epoch. */
  readonly resetsAt?: number;
  /** The provider says this window is exhausted. */
  readonly limited?: boolean;
}

/** One reading of a subscription. */
export interface Snapshot {
  /** The plan's name when the provider gives one. */
  readonly plan?: string;
  readonly windows: readonly UsageWindow[];
  /** Why there are no numbers, in one line a person reads. Never holds a credential. */
  readonly error?: string;
}

/** What a source needs from the machine; a test replaces each part. */
export interface SourceEnv {
  /** The program names or paths of the agents' own commands. */
  readonly agyCommand: string;
  readonly codexCommand: string;
  readonly grokCommand: string;
  readonly claudeCommand: string;
  /** The operad home, where the claude plugin installs the Agent SDK; undefined when it has none. */
  readonly claudeSdkHome: string | undefined;
  /** pi's credentials file, where the OpenCode Go key lives. */
  readonly piAuthFile: string;
  readonly opencodeGoUrl: string;
  readonly fetch: typeof fetch;
  /** How long one reading may take, in milliseconds. */
  readonly timeoutMs: number;
}

/** One place usage is read from. */
export interface Source {
  /** The object id, stable across versions. */
  readonly id: string;
  /** The name a person reads, before anything was read. */
  readonly title: string;
  /**
   * The title for a reading, when it says more than the name: Claude's plan, for
   * one. The static `title` stands when it is absent or gives nothing.
   */
  readonly titleOf?: (snapshot: Snapshot) => string;
  /** Whether this machine has the subscription set up at all. Cheap: no network, no model. */
  available(env: SourceEnv): Promise<boolean>;
  /** Reads the usage now. Never throws: a failure is a snapshot with `error`. */
  read(env: SourceEnv): Promise<Snapshot>;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** A window's label from its length in minutes: `5h`, `7d`, `30d`, else the minutes. */
export function labelOfMinutes(minutes: number): string {
  if (minutes > 0 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** Whether a snapshot says the subscription cannot be used right now. */
export function isLimited(snapshot: Snapshot): boolean {
  return snapshot.windows.some((window) => window.limited === true || window.usedPercent >= 100);
}
