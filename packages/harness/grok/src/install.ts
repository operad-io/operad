/**
 * The user's own Grok Build CLI: found, never bundled (ADR 0022 D6, D14).
 * `inspectGrok` is what `operad plugin check` runs: it reads `grok --version`,
 * refuses one older than this client was read from, and asks `grok whoami`,
 * whose answer says whether the person is signed in. Credentials belong to the
 * user's own Grok login; operad never reads or writes them.
 */

import { hiddenWindowOptions } from "@operad-io/engine/platform";
import { versionAtLeast } from "@operad-io/harness-process";

/** How long one check command may take. */
const PROBE_TIMEOUT_MS = 30_000;

/** How long `grok whoami` may take when a client asks for the login state. */
export const SIGNED_IN_PROBE_TIMEOUT_MS = 10_000;

/** Grok's own command that signs a person in; operad runs none (ADR 0022 D6). */
export const SIGN_IN_COMMAND = "grok login";

/** The words Grok uses to say the person is signed out. */
const SIGN_IN_HINT = /not logged in|not signed in|not authenticated|authentication required|run [`'"]?grok login/i;

/** The words `grok whoami` uses to say the person is signed in. */
const SIGNED_IN_HINT = /logged in as|✓/i;

/**
 * The oldest Grok Build this client was read from: 2.0.21 is the only version
 * whose ACP shapes were verified on the machine this harness was written on.
 */
export const GROK_FLOOR = "2.0.21";

/** The check could not pass; the message says what to do. */
export class GrokInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrokInstallError";
  }
}

/** The CLI is there, and the person has to upgrade it or log in first. */
export class GrokNotReadyError extends GrokInstallError {
  constructor(message: string) {
    super(message);
    this.name = "GrokNotReadyError";
  }
}

/**
 * The words that start the user's `grok`, from the `command` setting or the
 * `grok` of PATH. The setting is a list, as agy's is: a test can replace the
 * program without changing PATH.
 */
export function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return ["grok"];
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new GrokInstallError("settings.command: must be a non-empty list of strings: the program and its arguments");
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

/**
 * What a `grok whoami` answer says about the login: true for a signed-in
 * person, false for Grok's own "not logged in", undefined when it says
 * neither. Grok answers a signed-out person with a zero exit too, so the words
 * are what is read.
 */
export function loginStateOf(stdout: string, stderr: string): boolean | undefined {
  const printed = `${stdout}\n${stderr}`;
  if (SIGN_IN_HINT.test(printed)) return false;
  return SIGNED_IN_HINT.test(printed) ? true : undefined;
}

/** Whether a message Grok wrote says the person is signed out, such as its ACP `Authentication required`. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** The version `grok --version` prints; undefined when it cannot be read. */
function versionOf(stdout: string): string | undefined {
  const printed = stdout.trim();
  const found = /\d+\.\d+\.\d+\S*/.exec(printed);
  return found?.[0];
}

/**
 * Whether `grok whoami` says the person is signed in. It never blocks the
 * event loop, starts no session and reads no account detail: only the words
 * Grok prints.
 */
export async function grokSignedIn(command: readonly string[]): Promise<boolean | undefined> {
  const signal = AbortSignal.timeout(SIGNED_IN_PROBE_TIMEOUT_MS);
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([...command, "whoami"], {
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
    return loginStateOf(stdout, stderr);
  } catch {
    return undefined;
  }
}

/** What `operad plugin check` learns about the install. */
export interface GrokInstall {
  readonly version: string;
  /** True when `grok whoami` answered; false is reported as not set up by the check. */
  readonly signedIn: boolean | undefined;
}

/**
 * Reads the installed version, refuses one below the floor, and asks whether
 * the person is signed in. A version that cannot be read, or a sign-in answer
 * that cannot be read, is a failed check; an explicit sign-out is the person's
 * next step and is reported as not set up.
 */
export function inspectGrok(command: readonly string[]): GrokInstall {
  const ran = run(command, ["--version"]);
  const version = ran.exitCode === 0 ? versionOf(ran.stdout) : undefined;
  if (version === undefined) {
    throw new GrokInstallError(`\`${command.join(" ")} --version\` did not print a version this check can read`);
  }
  if (!versionAtLeast(version, GROK_FLOOR)) {
    throw new GrokNotReadyError(
      `grok ${version} is older than the floor ${GROK_FLOOR}; upgrade Grok Build ` +
        `(this harness was read from grok ${GROK_FLOOR})`,
    );
  }
  const whoami = run(command, ["whoami"]);
  const signedIn = whoami.exitCode === 0 ? loginStateOf(whoami.stdout, whoami.stderr) : undefined;
  if (signedIn === false) {
    throw new GrokNotReadyError("grok is not signed in; run `grok login` first");
  }
  if (signedIn === undefined) {
    throw new GrokInstallError(
      `\`${command.join(" ")} whoami\` did not give a sign-in answer this check can read`,
    );
  }
  return { version, signedIn };
}
