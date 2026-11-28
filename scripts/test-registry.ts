// Keeps `bun test` off the package registry (ADR 0036 D6). `serve` installs pi
// by itself when no `pi` is on PATH, so a test's serve would otherwise download
// it and reload in the middle of the case. `node:child_process`, and `spawn`
// imported from "bun" after the preload, go through the two functions it wraps.

/** A registry that cannot answer: the discard port refuses the connection. */
export const UNREACHABLE_REGISTRY = "http://127.0.0.1:9/";

/** Set to `1` in a child's environment by a test that wants the real registry. */
export const REAL_REGISTRY_OPT_IN = "TEST_REAL_REGISTRY";

/**
 * Where the preload leaves the `BUN_CONFIG_REGISTRY` the test process was
 * started with, unset when it had none: what a child that opts in is given, so
 * that it asks the registry the machine configures.
 */
export const MACHINE_REGISTRY = "TEST_MACHINE_REGISTRY";

// Bun takes the first of these that is set.
const REGISTRY_NAMES = ["BUN_CONFIG_REGISTRY", "NPM_CONFIG_REGISTRY", "npm_config_registry"];

type Env = Readonly<Record<string, unknown>>;

/** Where `serve` stands in a command, after the program, its flags and a script; else -1. */
function serveWord(command: readonly string[]): number {
  const at = command.findIndex(
    (word, index) => index > 0 && !word.startsWith("-") && word !== "run" && !/\/|\.[cm]?[jt]sx?$/.test(word),
  );
  return command[at] === "serve" ? at : -1;
}

function onThisMachine(registry: string): boolean {
  const host = URL.parse(registry)?.hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

/**
 * True for a command that starts `serve` (not `serve stop`) with an environment
 * that lets an install reach a registry the test did not ask for.
 */
export function serveMayReachRegistry(command: readonly string[], env: Env): boolean {
  // `operad serve`, or `bun [flags] <script> serve`.
  const at = serveWord(command);
  if (at === -1 || command[at + 1] === "stop") return false;
  if (env[REAL_REGISTRY_OPT_IN] === "1") return false;
  const registry = REGISTRY_NAMES.map((name) => env[name]).find((value) => typeof value === "string" && value !== "");
  return typeof registry !== "string" || !onThisMachine(registry);
}

function isRecord(value: unknown): value is Env {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The arguments to run a `Bun.spawn` call with. With no `env`, Bun gives a child
 * the environment this process started with, so such a child gets that and the
 * unreachable registry. Throws for a `serve` whose own `env` lets it reach
 * another.
 */
function checkedSpawn(args: unknown[], startEnv: Env): unknown[] {
  const [first, second] = args;
  const options = Array.isArray(first) ? second : first;
  const command: unknown = Array.isArray(first) ? first : isRecord(first) ? first["cmd"] : undefined;
  if (!Array.isArray(command)) return args;
  const words = command.map(String);
  const given = isRecord(options) ? options["env"] : undefined;
  if (!isRecord(given)) {
    const env = { ...startEnv, BUN_CONFIG_REGISTRY: UNREACHABLE_REGISTRY };
    const filled = { ...(isRecord(options) ? options : {}), env };
    return Array.isArray(first) ? [first, filled] : [filled];
  }
  if (!serveMayReachRegistry(words, given)) return args;
  throw new Error(
    `a test serve may reach the package registry: \`${words.join(" ")}\` has no registry on this machine in its environment. ` +
      `Build the environment from process.env, or opt in with ${REAL_REGISTRY_OPT_IN}=1`,
  );
}

/**
 * Names the unreachable registry for this process and the children it starts,
 * and refuses a `serve` started with an environment that reaches another.
 */
export function keepTestsOffTheRegistry(): void {
  const startEnv: Env = { ...process.env };
  const machine = startEnv["BUN_CONFIG_REGISTRY"];
  // A test process another test started has been told already.
  if (typeof machine === "string" && machine !== UNREACHABLE_REGISTRY) process.env[MACHINE_REGISTRY] = machine;
  process.env.BUN_CONFIG_REGISTRY = UNREACHABLE_REGISTRY;
  const guard = <Spawn extends object>(spawn: Spawn): Spawn =>
    new Proxy(spawn, {
      apply(target, self, args: unknown[]): unknown {
        return Reflect.apply(target as (...all: unknown[]) => unknown, self, checkedSpawn(args, startEnv));
      },
    });
  Bun.spawn = guard(Bun.spawn);
  Bun.spawnSync = guard(Bun.spawnSync);
}
