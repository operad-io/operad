/**
 * Notices an agent that was installed after the home was made (ADR 0012 D8):
 * `serve` looks again and again until the command is there, then turns the
 * agent's plugin on, once. It looks the same way for the package of a plugin a
 * stand-in loaded for (ADR 0012 D4).
 */

/** How often `serve` looks, in milliseconds; `0` turns the looking off. */
export const AGENT_WATCH_ENV = "OPERAD_AGENT_WATCH_MS";

const DEFAULT_WATCH_MS = 5_000;

export interface AgentWatchOptions {
  /** Whether the agent's command is there now. */
  readonly present: () => boolean;
  /** Turns the plugin on; it reports its own failures. */
  readonly adopt: () => void;
  /** Calls `look` again and again until the returned function is called. */
  readonly every: (look: () => void) => () => void;
}

/** Looks at once and then at each call of the trigger; returns what ends the watch. */
export function watchForAgent(options: AgentWatchOptions): () => void {
  let done = false;
  let cancel: (() => void) | undefined;
  const stop = (): void => {
    done = true;
    cancel?.();
    cancel = undefined;
  };
  const look = (): void => {
    if (done || !options.present()) return;
    // One try per `serve`: a failed install waits for the next start.
    stop();
    options.adopt();
  };
  look();
  if (!done) cancel = options.every(look);
  return stop;
}

/** The timer `serve` looks with; undefined when the looking is off. */
export function watchTimer(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AgentWatchOptions["every"] | undefined {
  const text = env[AGENT_WATCH_ENV];
  const given = text === undefined || text === "" ? DEFAULT_WATCH_MS : Number(text);
  if (given === 0) return undefined;
  const ms = Number.isFinite(given) && given > 0 ? given : DEFAULT_WATCH_MS;
  return (look) => {
    const timer = setInterval(look, ms);
    return () => clearInterval(timer);
  };
}
