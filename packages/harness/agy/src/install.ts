/**
 * The user's own Antigravity CLI: found, never bundled (ADR 0022 D6, D14).
 * `inspectAgy` is what `operad plugin check` runs: it reads `agy --version`,
 * refuses one older than this client was read from, and asks `agy models`,
 * whose answer says whether the person is signed in. Credentials belong to the
 * user's own Antigravity login; operad never reads or writes them.
 */

import { hiddenWindowOptions } from "@operad-io/engine/platform";
import { versionAtLeast } from "@operad-io/harness-process";

/** How long one check command may take. */
const PROBE_TIMEOUT_MS = 30_000;

/** How long `agy models` may take when a client asks for the login state. */
export const SIGNED_IN_PROBE_TIMEOUT_MS = 10_000;

/** Antigravity's own command that signs a person in; operad runs none (ADR 0022 D6). */
export const SIGN_IN_COMMAND = "agy login";

/** The words Antigravity uses to say the person is signed out. */
const SIGN_IN_HINT =
  /please sign in|not currently signed in|not signed in|authentication required|run [`'"]?agy login|sign in to view/i;

/**
 * The oldest Antigravity this client was read from: 1.5.30 is the only version
 * whose ACP shapes were verified on the machine this harness was written on.
 */
export const AGY_FLOOR = "1.5.30";

/** The check could not pass; the message says what to do. */
export class AgyInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgyInstallError";
  }
}

/** The CLI is there, and the person has to upgrade it or log in first. */
export class AgyNotReadyError extends AgyInstallError {
  constructor(message: string) {
    super(message);
    this.name = "AgyNotReadyError";
  }
}

/**
 * The words that start the user's `agy`, from the `command` setting or the
 * `agy` of PATH. The setting is a list, as codex's is: a test can replace the
 * program without changing PATH.
 */
export function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return ["agy"];
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new AgyInstallError("settings.command: must be a non-empty list of strings: the program and its arguments");
  }
  return setting.filter((word): word is string => typeof word === "string");
}

interface Ran {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(command: readonly string[], args: readonly string[]): Ran {
  try {
    const ran = Bun.spawnSync([...command, ...args], {
      stdin: "ignore",
      env: { ...process.env },
      stdout: "pipe",
      stderr: "pipe",
      timeout: PROBE_TIMEOUT_MS,
      ...hiddenWindowOptions(),
    });
    return {
      exitCode: ran.exitCode,
      stdout: ran.stdout.toString("utf8"),
      stderr: ran.stderr.toString("utf8"),
    };
  } catch {
    return { exitCode: null, stdout: "", stderr: "" };
  }
}

/** What an `agy models` answer says about the login: true, false, or undefined when it cannot tell. */
export function loginStateOf(exitCode: number | null, stdout: string, stderr: string): boolean | undefined {
  if (exitCode === 0) return true;
  return SIGN_IN_HINT.test(`${stdout}\n${stderr}`) ? false : undefined;
}

/** Whether a message Antigravity wrote says the person is signed out, such as its ACP `Authentication required`. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** The version `agy --version` prints; undefined when it cannot be read. */
function versionOf(stdout: string): string | undefined {
  const printed = stdout.trim();
  const found = /\d+\.\d+\.\d+\S*/.exec(printed);
  return found?.[0];
}

/**
 * Whether `agy models` says the user is signed in. True on a zero exit; false
 * on the agent's own sign-in sentence; undefined when agy is absent or cannot
 * answer. It never blocks the event loop and reads no account detail.
 */
export async function agySignedIn(command: readonly string[]): Promise<boolean | undefined> {
  const signal = AbortSignal.timeout(SIGNED_IN_PROBE_TIMEOUT_MS);
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([...command, "models"], {
      stdin: "ignore",
      env: { ...process.env },
      stdout: "pipe",
      stderr: "pipe",
      signal,
      ...hiddenWindowOptions(),
    });
  } catch {
    return undefined;
  }
  try {
    const stdoutStream = child.stdout;
    const stderrStream = child.stderr;
    if (!(stdoutStream instanceof ReadableStream) || !(stderrStream instanceof ReadableStream)) {
      await child.exited;
      return undefined;
    }
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(stdoutStream).text(),
      new Response(stderrStream).text(),
      child.exited,
    ]);
    if (signal.aborted || exitCode === null) return undefined;
    return loginStateOf(exitCode, stdout, stderr);
  } catch {
    return undefined;
  }
}

/** What `operad plugin check` learns about the install. */
export interface AgyInstall {
  readonly version: string;
  /** True when `agy models` answered; false is reported as not set up by the check. */
  readonly signedIn: boolean | undefined;
}

/**
 * Reads the installed version, refuses one below the floor, and asks whether
 * the person is signed in. A version that cannot be read, or a sign-in answer
 * that cannot be read, is a failed check; an explicit sign-in sentence is the
 * person's next step and is reported as not set up.
 */
export function inspectAgy(command: readonly string[]): AgyInstall {
  const ran = run(command, ["--version"]);
  const version = ran.exitCode === 0 ? versionOf(ran.stdout) : undefined;
  if (version === undefined) {
    throw new AgyInstallError(`\`${command.join(" ")} --version\` did not print a version this check can read`);
  }
  if (!versionAtLeast(version, AGY_FLOOR)) {
    throw new AgyNotReadyError(
      `agy ${version} is older than the floor ${AGY_FLOOR}; upgrade Antigravity ` +
        `(this harness was read from agy ${AGY_FLOOR})`,
    );
  }
  const models = run(command, ["models"]);
  const signedIn = loginStateOf(models.exitCode, models.stdout, models.stderr);
  if (signedIn === false) {
    throw new AgyNotReadyError("agy is not signed in; run `agy login` first");
  }
  if (signedIn === undefined) {
    throw new AgyInstallError(
      `\`${command.join(" ")} models\` did not give a sign-in answer this check can read`,
    );
  }
  return { version, signedIn };
}
