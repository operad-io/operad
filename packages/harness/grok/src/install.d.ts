/**
 * The user's own Grok Build CLI: found, never bundled (ADR 0022 D6, D14).
 * `inspectGrok` is what `operad plugin check` runs: it reads `grok --version`,
 * refuses one older than this client was read from, and asks `grok whoami`,
 * whose answer says whether the person is signed in. Credentials belong to the
 * user's own Grok login; operad never reads or writes them.
 */
/** How long `grok whoami` may take when a client asks for the login state. */
export declare const SIGNED_IN_PROBE_TIMEOUT_MS = 10000;
/** Grok's own command that signs a person in; operad runs none (ADR 0022 D6). */
export declare const SIGN_IN_COMMAND = "grok login";
/**
 * The oldest Grok Build this client was read from: 2.0.21 is the only version
 * whose ACP shapes were verified on the machine this harness was written on.
 */
export declare const GROK_FLOOR = "2.0.21";
/** The check could not pass; the message says what to do. */
export declare class GrokInstallError extends Error {
    constructor(message: string);
}
/** The CLI is there, and the person has to upgrade it or log in first. */
export declare class GrokNotReadyError extends GrokInstallError {
    constructor(message: string);
}
/**
 * The words that start the user's `grok`, from the `command` setting or the
 * `grok` of PATH. The setting is a list, as agy's is: a test can replace the
 * program without changing PATH.
 */
export declare function commandOf(setting: unknown): readonly string[];
/**
 * What a `grok whoami` answer says about the login: true for a signed-in
 * person, false for Grok's own "not logged in", undefined when it says
 * neither. Grok answers a signed-out person with a zero exit too, so the words
 * are what is read.
 */
export declare function loginStateOf(stdout: string, stderr: string): boolean | undefined;
/** Whether a message Grok wrote says the person is signed out, such as its ACP `Authentication required`. */
export declare function signedOutMessage(message: string): boolean;
/**
 * Whether `grok whoami` says the person is signed in. It never blocks the
 * event loop, starts no session and reads no account detail: only the words
 * Grok prints.
 */
export declare function grokSignedIn(command: readonly string[]): Promise<boolean | undefined>;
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
export declare function inspectGrok(command: readonly string[]): GrokInstall;
