// Keeps `bun test` off the package registry (ADR 0036 D6). `serve` installs pi
// by itself when no `pi` is on PATH, so a test's serve would otherwise download
// it and reload in the middle of the case.

/** A registry that cannot answer: the discard port refuses the connection. */
export const UNREACHABLE_REGISTRY = "http://127.0.0.1:9/";

/** Set to `1` in a child's environment by a test that wants the real registry. */
export const REAL_REGISTRY_OPT_IN = "TEST_REAL_REGISTRY";

// Bun takes the first of these that is set.
const REGISTRY_NAMES = ["BUN_CONFIG_REGISTRY", "NPM_CONFIG_REGISTRY", "npm_config_registry"];

type Env = Readonly<Record<string, unknown>>;

function onThisMachine(registry: string): boolean {
  const host = URL.parse(registry)?.hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

/**
 * True for a command that starts `serve` (not `serve stop`) with an environment
 * that lets an install reach a registry the test did not ask for.
 */
export function serveMayReachRegistry(command: readonly string[], env: Env): boolean {
  // `operad serve`, or `bun <script> serve`.
  const at = [1, 2].find((index) => command[index] === "serve");
  if (at === undefined || command[at + 1] === "stop") return false;
  if (env[REAL_REGISTRY_OPT_IN] === "1") return false;
  const registry = REGISTRY_NAMES.map((name) => env[name]).find((value) => typeof value === "string" && value !== "");
  return typeof registry !== "string" || !onThisMachine(registry);
}

function isRecord(value: unknown): value is Env {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Throws when the arguments of a `Bun.spawn` call start such a `serve`. */
function checkSpawn(args: readonly unknown[], startEnv: Env): void {
  const [first, second] = args;
  const options = Array.isArray(first) ? second : first;
  const command: unknown = Array.isArray(first) ? first : isRecord(first) ? first["cmd"] : undefined;
  if (!Array.isArray(command)) return;
  const words = command.map(String);
  // With no `env`, Bun gives a child the environment this process started with.
  const given = isRecord(options) ? options["env"] : undefined;
  if (!serveMayReachRegistry(words, isRecord(given) ? given : startEnv)) return;
  throw new Error(
    `a test serve may reach the package registry: \`${words.join(" ")}\` has no registry on this machine in its environment. ` +
      `Build the environment from process.env, or opt in with ${REAL_REGISTRY_OPT_IN}=1`,
  );
}

/**
 * Names the unreachable registry for this process and the children that inherit
 * its environment, and refuses a `serve` started without it.
 */
export function keepTestsOffTheRegistry(): void {
  const startEnv: Env = { ...process.env };
  process.env.BUN_CONFIG_REGISTRY = UNREACHABLE_REGISTRY;
  const guard = <Spawn extends object>(spawn: Spawn): Spawn =>
    new Proxy(spawn, {
      apply(target, self, args: unknown[]): unknown {
        checkSpawn(args, startEnv);
        return Reflect.apply(target as (...all: unknown[]) => unknown, self, args);
      },
    });
  Bun.spawn = guard(Bun.spawn);
  Bun.spawnSync = guard(Bun.spawnSync);
}
