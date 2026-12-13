import { addAgentFolders } from "./agent-path.ts";
import { watchForAgent, watchTimer } from "./agent-watch.ts";
import {
  ADOPTED_AGENT,
  INIT_HARNESS_PLUGINS,
  INSTALL_AFTER_START,
  INSTALL_ON_ENABLE,
  OPTIONAL_PLUGINS,
  PLUGIN_NEEDS,
  PI_CODING_AGENT_PACKAGE,
  PI_CODING_AGENT_VERSION,
  defaultPluginModule,
  distributionConfig,
  pluginOffer,
  SHIPPED_PLUGINS,
  standInPlugins,
} from "./defaults.ts";
import { arrivedPlugins, awaitedPlugins, installAfterStart, packageArrived } from "./after-start.ts";
import { handOnEnded, PluginInstalls, takeEnded, type InstallReport } from "./plugin-installs.ts";
import { pluginDescription } from "./plugin-description.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ConfigError,
  FileSecretStore,
  addPackage,
  addPluginEntry,
  OPERAD_PLUGIN_VERSION,
  isRecord,
  Kernel,
  LockHeldError,
  acquireLock,
  type LockHandle,
  MemoryPluginStore,
  PluginRegistry,
  Runner,
  StateError,
  ViewError,
  defaultOperadHome,
  ensureConfig,
  DownloadError,
  IncompleteInstallError,
  ensureInstalledPackage,
  standInModule,
  pluginProjectManifestPath,
  pluginProjectPath,
  formatHistoryEntry,
  historyEntry,
  historyEntries,
  handStarts,
  runFacts,
  type HistoryFact,
  type SpawnRun,
  installedPackageFile,
  installedPackageVersion,
  listPending,
  listFlows,
  type AskQuestionAnswer,
  type AskTimer,
  listRunning,
  HOME_FLOW_PREFIX,
  type RunningItem,
  loadConfiguredPlugins,
  loadPlugin,
  createPluginLogger,
  loadPluginRegistry,
  loadSourcedTriggerRules,
  loadTriggerRules,
  lockHeld,
  definitionName,
  messageOf,
  splitCommandUsage,
  Notifier,
  CodeWatch,
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_RETRY_MS,
  describeChange,
  olderCodeNotice,
  ensureHttpToken,
  listenAddressKind,
  splitListenAddresses,
  validateListenAddresses,
  type NetworkInterfaceList,
  pairLink,
  openHome,
  openPluginStore,
  KERNEL_VERBS,
  formatElapsed,
  parseObjectKey,
  readConfig,
  readState,
  readStoredStart,
  runningFromWorkspace,
  readStoredTrigger,
  renderMarkdown,
  removePackage,
  rotateHttpToken,
  serve,
  serveLockPath,
  addOfferedPlugin,
  setPluginEnabled,
  shareOptionalPlugins,
  sharePluginNeeds,
  type PluginSwitch,
  shareStandInPlugins,
  skippedPluginNote,
  splitActionName,
  startHttpServer,
  storeRootOf,
  ENGINE_VERSION,
  type AddedPackage,
  type ActionArgsSchema,
  type ActionArgSchema,
  type ActionInfo,
  type Actor,
  type PluginAdmin,
  type PluginInfo,
  type LogBackend,
  type GlobalFact,
  HttpStopError,
  type HttpServerHandle,
  type InstallRunner,
  type OperadConfig,
  type OpenedHome,
  type RunInfo,
  type TriggerEvent,
  type TriggerRule,
  type ViewAction,
  type ViewObject,
  type ViewRow,
} from "@operad-io/engine";
import { flowStarterFor } from "./start-flow.ts";
import { loginAction, loginBotFor } from "@operad-io/bot";
import { tailnetUrlFor } from "@operad-io/tailscale";
import {
  findGit,
  findOnPath,
  hiddenWindowOptions,
  LockTimeoutError,
  serveRequestAction,
  stopAllKeptWorkers,
} from "@operad-io/engine/platform";
import {
  actionConfigWarnings,
  ChannelRepoError,
  ChannelTypeError,
  runMcpServer,
} from "@operad-io/mcp";
import {
  guardBackgroundBusy,
  recordServeFailure,
  retryWhileBusy,
  serveStage,
} from "./serve-guard.ts";
import { closeServeContext } from "./serve-close.ts";
import {
  BIND_FAILED_EXIT,
  codeChecker,
  PROBE_TIMEOUT_MS,
  RELOAD_EXIT,
  superviseServe,
  listenForStop,
  settingsRoots,
  takeCodeSnapshot,
  serveSnapshots,
} from "./code-reload.ts";
import type { CodeSnapshot } from "./code-reload.ts";
import { formatDoctor, runDoctor, type DoctorAgent, type DoctorEnv, type DoctorReport } from "./doctor.ts";
import { listWorkerTimeLimits, workerTimeSettings } from "./worker-times.ts";
import {
  BindFailed,
  HandOverStuck,
  leaveStuck,
  replacementEnv,
  serveStartFlags,
  startWithRetry,
} from "./http-bind.ts";
import { realLoginTimer, showLoginCommand } from "./login-command.ts";
import { QrTooLongError, encodeQr, renderQr } from "./qr.ts";
import {
  DEFAULT_STOP_TIMEOUT_SECS,
  parseStopTimeout,
  recordReloadSupervisor,
  recordSupervisor,
  serveStop,
} from "./serve-stop.ts";
import { readPipedInput } from "./stdin.ts";
import { realServeRuntime, type ServeRuntime } from "./serve-runtime.ts";

/** Where a command writes. Tests pass a collector instead of the process. */
export interface CliIo {
  write(text: string): void;
  error(text: string): void;
  /** Reads one line, for a prompt in a terminal. Tests inject it. */
  readLine?(prompt: string): Promise<string | undefined>;
  /**
   * The text on stdin, for a plugin command that takes it; undefined when
   * stdin is a terminal or delivers nothing. Tests inject it.
   */
  readInput?(): Promise<string | undefined>;
}

/** The exit status of a command whose reader closed the pipe: 128 + SIGPIPE. */
export const EXIT_CLOSED_PIPE = 141;

let outputClosed = false;

/** True once stdout or stderr reported EPIPE; later writes are dropped. */
export function outputWasClosed(): boolean {
  return outputClosed;
}

function isClosedPipe(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "EPIPE"
  );
}

/** stdout's width when it is a terminal; a stream that cannot be read leaves it unknown. */
function stdoutColumns(): number | undefined {
  if (!isatty(1)) return undefined;
  try {
    return process.stdout.columns;
  } catch {
    return undefined;
  }
}

const hookedStreams = new WeakSet<NodeJS.WriteStream>();

function hookStream(stream: NodeJS.WriteStream): void {
  if (hookedStreams.has(stream)) return;
  hookedStreams.add(stream);
  // A write that fails later arrives as an error event; EPIPE ends output the
  // same way, anything else stays an unhandled error as it was.
  stream.on("error", (error) => {
    if (isClosedPipe(error)) {
      outputClosed = true;
      return;
    }
    throw error;
  });
}

/**
 * Writes to a process stream. A closed pipe (EPIPE) stops all output without a
 * message; any other write error is thrown as before. The write is synchronous
 * on the descriptor: Bun reports a write queued behind a full pipe as done and
 * drops it at exit, so a reader that closes meanwhile went unseen and the
 * status was 0.
 *
 * The stream is read only here, not when the module loads: under
 * `bun test --isolate`, Bun can leave a stale epoll registration for a stdio
 * stream of an earlier file, so merely reading process.stdout fails with
 * EEXIST before this command writes anything (oven-sh/bun#37968).
 */
function writeStream(fd: 1 | 2, text: string): void {
  if (outputClosed) return;
  hookStream(fd === 2 ? process.stderr : process.stdout);
  try {
    const bytes = Buffer.from(text);
    let offset = 0;
    while (offset < bytes.length) {
      try {
        offset += writeSync(fd, bytes, offset);
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EAGAIN") throw error;
        // A non-blocking pipe is full: wait for the reader to take some.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
  } catch (error) {
    if (!isClosedPipe(error)) throw error;
    outputClosed = true;
  }
}

const STDIO: CliIo = {
  write: (text) => writeStream(1, text),
  error: (text) => writeStream(2, text),
  readInput: async () =>
    isatty(0)
      ? undefined
      : await readPipedInput(process.stdin, undefined, () =>
          writeStream(2, "operad: nothing arrived on stdin within 2 seconds; continuing without input\n"),
        ),
};

/** A command line mistake; exit code 2. */
export class UsageError extends Error {
  /** The one-line usage of the command that was misused, when it is known. */
  readonly usage: string | undefined;

  constructor(message: string, usage?: string | undefined) {
    super(message);
    this.name = "UsageError";
    this.usage = usage;
  }
}

export interface MainOptions {
  /** The operad home; defaults to `$OPERAD_HOME` or `~/.operad`. */
  readonly home?: string | undefined;
  readonly io?: CliIo | undefined;
  /** Whether prompts and colours are available; defaults to the real terminal. */
  readonly isTTY?: boolean | undefined;
  /** The terminal's width in columns; defaults to stdout's. */
  readonly columns?: number | undefined;
  /** Replaces the OpenTUI app in a test; the real one is imported only by `tui`. */
  readonly tui?: TuiRunner | undefined;
  /** The network interfaces `pair` reads in a test; default `os.networkInterfaces`. */
  readonly interfaces?: NetworkInterfaceList | undefined;
  /** Replaces what `operad doctor` asks the machine; a test supplies the facts. */
  readonly doctor?: DoctorEnv | undefined;
  /** Replaces the `bun add` command in a test for `plugin add`; defaults to Bun. */
  readonly pluginInstall?: InstallRunner | undefined;
  /** Replaces the timer of `bot login`'s wait for its question in a test. */
  readonly loginTimer?: AskTimer | undefined;
  /** The folder a bare `operad` was started in; defaults to the process's own. */
  readonly cwd?: string | undefined;
  /** The person's home directory; defaults to `$HOME`. */
  readonly userHome?: string | undefined;
  /** The serve pipe, request watch and detached starts; a test supplies its own. */
  readonly serveRuntime?: ServeRuntime | undefined;
  /** Replaces the supervisor in a test; the real one starts the next serve. */
  readonly supervise?: typeof superviseServe | undefined;
}

/** What the CLI hands the terminal app. */
export interface TuiCommand {
  readonly home: string;
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  /** `--no-start`: never start `operad serve`. */
  readonly noStart?: boolean | undefined;
  /** `--theme`: the colour theme for this session. */
  readonly theme?: string | undefined;
  /** The entry file a started `operad serve` runs: this process's own. */
  readonly serveEntry?: string | undefined;
  /** The parent whose new chat opens first: `bot:default` for a bare `operad`. */
  readonly startChat?: string | undefined;
  /** The folder a bare `operad` was started in, told to the server with what the person does. */
  readonly startedIn?: string | undefined;
  /** Prints a line before the full screen opens. */
  readonly write?: ((line: string) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
  /** What the app logged while the screen was open. */
  readonly onLog?: ((message: string) => void) | undefined;
}

export type TuiRunner = (command: TuiCommand) => Promise<number>;

const HELP = [
  "usage: operad <command> [options]",
  "",
  "  init                 create the operad home and check the plugins",
  "  doctor [--json]      check the home, plugins, agents and serve; changes nothing",
  "  serve                run the kernel loop for this home",
  "  serve stop [--timeout <secs>]",
  "                       stop this home's serve (SIGTERM; default timeout 30)",
  "  pending [--json]     things waiting for a person",
  "  answer <runId> <waitId> [--choice <choice>] [--text <text>] [--answers <json>] [--note <text>]",
  "                       answer an open question a pending item names",
  "  list <type>          objects of one type (--filter <name>, --repo <name>, --parent <id>, --root)",
  "  show <id>            one object, its sections and its actions (--section <id> --page <label or number>)",
  "  history <id> [--json] steps of a run, or of a plugin object's runs",
  "  running              runs in progress",
  "  flows                loaded flows and where they come from",
  "  plugin list          plugins with their version and whether they are enabled",
  "  plugin add <npm package> install a plugin from npm, off until it is enabled",
  "  plugin enable <name> load a plugin again at the next command",
  "  plugin disable <name> stop loading a plugin at the next command",
  "  plugin check <path>  validate a plugin declaration without starting it",
  "  secret set <plugin> <name>   store a secret (value from the terminal or stdin)",
  "  secret list <plugin>         secret names, never values",
  "  secret delete <plugin> <name>",
  "  settings [--repo <name>] [--json]",
  "                       every setting with its value, default and whether it can be changed",
  "  settings set <name> <value> [--repo <name>] [--yes]",
  "                       change a setting (the value is JSON, or a plain string)",
  "  http token rotate    replace the token the operad app uses",
  "  pair [--url <url>] [--show-token]",
  "                       show the address and token as a QR code for the operad app",
  "  tui [--url <url>] [--token <token>] [--no-start] [--theme <name>]",
  "                       open the terminal client; starts serve when none answers",
  "  mcp [--claude-channel] [--types t,...] [--repos r,...]",
  "                       run the MCP server on stdio; --claude-channel",
  "                       pushes object changes to Claude Code",
  "  trigger <source> <key> [--type t] [--object o] [--summary text] [--data file]",
  "                       send one event through the rules",
  "  trigger rules        the rules in force, with where each came from",
  "  operad:start <id>    start a pending event",
  "  operad:dismiss <id>  dismiss a pending event",
  "  start home:<name> [--params <json>]",
  "                       start a flow of the home once; serve runs it",
  "  <plugin>:<action>    an action on one object",
  "  <plugin> <verb>      a verb a loaded plugin declares",
  "",
].join("\n");

/** One command a mistyped word can be measured against. */
interface CommandCandidate {
  readonly name: string;
  readonly summary?: string | undefined;
}

const COMMAND_CANDIDATES: readonly CommandCandidate[] = [
  { name: "init", summary: "create the operad home and check the plugins" },
  { name: "doctor", summary: "check the home, plugins, agents and serve" },
  { name: "serve", summary: "run the serve process for this home" },
  { name: "serve stop", summary: "stop this home's serve" },
  { name: "pending", summary: "things waiting for a person" },
  { name: "answer", summary: "answer an open question" },
  { name: "list", summary: "objects of one type" },
  { name: "show", summary: "one object, its sections and its actions" },
  { name: "history", summary: "steps of a run, or of an object's runs" },
  { name: "running", summary: "runs in progress" },
  { name: "flows", summary: "loaded flows and where they come from" },
  { name: "plugin", summary: "list, add, enable, disable or check plugins" },
  { name: "secret", summary: "set, list or delete a plugin's secrets" },
  { name: "settings", summary: "every setting with its value and default" },
  { name: "http token rotate", summary: "replace the token the operad app uses" },
  { name: "pair", summary: "show the address and token as a QR code" },
  { name: "tui", summary: "open the terminal client" },
  { name: "mcp", summary: "run the MCP server on stdio" },
  { name: "trigger", summary: "send one event through the rules" },
  { name: "operad:start", summary: "start a pending event" },
  { name: "operad:dismiss", summary: "dismiss a pending event" },
  { name: "start", summary: "start a pending event" },
  { name: "dismiss", summary: "dismiss a pending event" },
  { name: "help", summary: "print the whole command table" },
  { name: "--version", summary: "print the operad version" },
  { name: "--help", summary: "print the whole command table" },
];

function editDistance(left: string, right: string): number {
  const rows: number[][] = [];
  for (let row = 0; row <= left.length; row += 1) {
    rows.push(
      Array.from({ length: right.length + 1 }, (_, column) =>
        row === 0 ? column : column === 0 ? row : 0,
      ),
    );
  }
  for (let row = 1; row <= left.length; row += 1) {
    const above = rows[row - 1] ?? [];
    const current = rows[row] ?? [];
    for (let column = 1; column <= right.length; column += 1) {
      const same = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(
        (above[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (above[column - 1] ?? 0) + same,
      );
    }
  }
  return rows[left.length]?.[right.length] ?? 0;
}

/** The command nearest to a word that matched nothing, nearest first. */
function closestCommand(
  wanted: string,
  extra: readonly CommandCandidate[] = [],
): CommandCandidate | undefined {
  const lower = wanted.toLowerCase();
  if (lower.length === 0) return undefined;
  // A word further from every command than this is not a mistyping of any.
  const limit = lower.length <= 3 ? 1 : lower.length <= 5 ? 2 : 3;
  let best: { readonly score: number; readonly candidate: CommandCandidate } | undefined;
  for (const candidate of [...COMMAND_CANDIDATES, ...extra]) {
    const text = candidate.name.toLowerCase();
    // A short word matches inside many names; only a longer one counts.
    const near =
      (lower.length >= 3 && text.includes(lower)) || (text.length >= 3 && lower.includes(text));
    const score = near ? 0 : editDistance(lower, text);
    if (score > limit) continue;
    if (
      best === undefined ||
      score < best.score ||
      (score === best.score && candidate.name.localeCompare(best.candidate.name) < 0)
    ) {
      best = { score, candidate };
    }
  }
  return best?.candidate;
}

/** The lines after an unknown command's message: the closest command, if any. */
function closestCommandLines(
  wanted: string,
  extra: readonly CommandCandidate[] = [],
): string {
  const near = closestCommand(wanted, extra);
  if (near === undefined) return "";
  const summary = near.summary === undefined ? "" : `  ${near.summary}`;
  return `\nclosest:\n  ${near.name}${summary}`;
}

/** The one-line usage of the command a mistake came from, when it has one. */
function commandUsage(args: readonly string[]): string | undefined {
  const command = args[0];
  const sub = args[1];
  switch (command) {
    case "init":
      return "usage: operad init";
    case "doctor":
      return "usage: operad doctor [--json]";
    case "serve":
      return sub === "stop"
        ? "usage: operad serve stop [--timeout <secs>]"
        : "usage: operad serve";
    case "pending":
      return "usage: operad pending [--json]";
    case "answer":
      return "usage: operad answer <runId> <waitId> [--choice <choice>] [--text <text>] [--answers <json>] [--note <text>]";
    case "list":
      return "usage: operad list <type> [options]";
    case "show":
      return "usage: operad show [<id>] [options]";
    case "history":
      return "usage: operad history <id> [--json]";
    case "running":
      return "usage: operad running [--json]";
    case "flows":
      return "usage: operad flows [--json]";
    case "plugin": {
      switch (sub) {
        case "list":
          return "usage: operad plugin list";
        case "add":
          return "usage: operad plugin add <npm package>";
        case "enable":
          return "usage: operad plugin enable <name>";
        case "disable":
          return "usage: operad plugin disable <name>";
        case "check":
          return "usage: operad plugin check <path>";
        default:
          return "usage: operad plugin <list|add|enable|disable|check>";
      }
    }
    case "secret": {
      switch (sub) {
        case "set":
          return "usage: operad secret set <plugin> <name>";
        case "list":
          return "usage: operad secret list <plugin>";
        case "delete":
          return "usage: operad secret delete <plugin> <name>";
        default:
          return "usage: operad secret <set|list|delete>";
      }
    }
    case "settings":
      return sub === "set"
        ? "usage: operad settings set <name> <value> [--repo <name>] [--yes]"
        : "usage: operad settings [--repo <name>] [--json]";
    case "http":
      return "usage: operad http token rotate";
    case "pair":
      return "usage: operad pair [--url <url>] [--show-token]";
    case "tui":
      return "usage: operad tui [--url <url>] [--token <token>] [--no-start] [--theme <name>]";
    case "mcp":
      return "usage: operad mcp [--claude-channel] [--types t,...] [--repos r,...]";
    case "trigger":
      return sub === "rules"
        ? "usage: operad trigger rules"
        : "usage: operad trigger <source> <key> [--type t] [--object o] [--summary text] [--data file]";
    case "operad:start":
    case "start":
      return sub?.startsWith(HOME_FLOW_PREFIX) === true
        ? `usage: operad ${command} home:<name> [--params <json>]`
        : `usage: operad ${command} <id>`;
    case "operad:dismiss":
    case "dismiss":
      return `usage: operad ${command} <id>`;
    case "help":
      return "usage: operad help";
    case "--help":
      return "usage: operad --help";
    case "--version":
      return "usage: operad --version";
    default:
      return undefined;
  }
}

/** A command's usage, as one line per subcommand it lists and one line otherwise. */
interface CommandUsageEntry {
  readonly plugin: string;
  readonly name: string;
  readonly args: string;
}

function commandUsageLines(base: string, args: string): readonly string[] {
  return splitCommandUsage(args).map(
    (part) => `  ${base}${part.length === 0 ? "" : ` ${part}`}`,
  );
}

function commandHelpText(base: string, args: string): string {
  const parts = splitCommandUsage(args);
  if (parts.length === 1) {
    return `usage: operad ${base}${args.length === 0 ? "" : ` ${args}`}\n`;
  }
  return [`usage: operad ${base} <command> [options]`, "", ...commandUsageLines(base, args)].join("\n") + "\n";
}

/**
 * Help for a plugin, or one of its commands, when the words ask for it: a bare
 * plugin or command name, or `--help` after one. A command with no subcommands
 * stays an ordinary missing-argument mistake unless `--help` asks for it.
 */
function pluginCommandHelp(
  registry: PluginRegistry,
  argv: readonly string[],
): string | undefined {
  const help = splitFlag(argv, "--help");
  const words = help.args;
  const first = words[0];
  if (first === undefined) return undefined;
  const usages: readonly CommandUsageEntry[] = registry.commandUsages();
  const own = usages.filter((usage) => usage.plugin === first);
  if (own.length > 0) {
    if (words.length === 1) {
      const lines = [`usage: operad ${first} <command> [options]`, ""];
      for (const usage of own) {
        lines.push(...commandUsageLines(`${first} ${usage.name}`, usage.args));
      }
      return `${lines.join("\n")}\n`;
    }
    const verb = words[1];
    if (verb === undefined || words.length > 2) return undefined;
    const found = own.find((usage) => usage.name === verb);
    if (found === undefined) return undefined;
    if (!help.present && splitCommandUsage(found.args).length === 1) {
      return undefined;
    }
    return commandHelpText(`${first} ${verb}`, found.args);
  }

  // The short form, such as `operad task --help`.
  if (words.length !== 1) return undefined;
  const resolved = registry.resolveCommand(words);
  if (resolved === undefined) return undefined;
  const found = usages.find(
    (usage) =>
      usage.plugin === resolved.plugin && usage.name === resolved.command,
  );
  if (found === undefined) return undefined;
  if (!help.present && splitCommandUsage(found.args).length === 1) {
    return undefined;
  }
  return commandHelpText(first, found.args);
}

/** What every usage mistake ends with, so the whole table stays out of the error. */
const HELP_POINTER = "run `operad --help` for all commands";

const COLOUR = {
  reset: "\x1b[0m",
  attention: "\x1b[33m",
  running: "\x1b[34m",
} as const;

function paintState(row: ViewRow, text: string, tty: boolean): string {
  if (!tty) return text;
  if (row.waiting) return `${COLOUR.attention}${text}${COLOUR.reset}`;
  if (row.running) return `${COLOUR.running}${text}${COLOUR.reset}`;
  return text;
}

/** One row's line: name, state, badge when it has one, title, then the note. */
function rowLine(row: ViewRow, tty: boolean): string {
  const state = paintState(row, row.state, tty);
  const badge = row.badge === undefined ? "" : `  ${row.badge}`;
  const note = row.note === undefined ? "" : `  ${row.note}`;
  const name = row.scope === undefined ? row.id : `${row.scope}/${row.id}`;
  return `${name}  ${state}${badge}  ${row.title}${note}`;
}

interface Context extends OpenedHome {
  /** The code this process loaded, when the caller asked to keep track. */
  readonly code: CodeSnapshot | undefined;
  /** The plugins that were to load as a stand-in, by name (ADR 0029 D4). */
  readonly standingIn: ReadonlySet<string>;
  /** Hands the switch of an approved change to `serve`'s plugin switch, as `useKernelForEvents` does. */
  usePluginSwitch(next: PluginSwitch): void;
}

/**
 * An approved plugin switch (ADR 0030 D24) through the switch a client of
 * `serve` uses: an install goes on after the answer, and one that fails is told.
 */
export function switchThroughAdmin(admin: Pick<PluginAdmin, "set">): PluginSwitch {
  return async (name, enabled, request) => {
    const answer = await admin.set(name, enabled, {
      // The person's approval is the confirmation.
      confirmed: true,
      actor: request.actor,
      onLater: async (outcome) => {
        if (outcome.error !== undefined) await request.onFailed(messageOf(outcome.error));
      },
    });
    return { installing: answer.install !== undefined };
  };
}

interface OpenContextOptions {
  /** A namespace named explicitly, handed to each type's `resolve`. */
  readonly scope?: string | undefined;
  /** Where view ids resolve; defaults to this process's directory. */
  readonly viewsCwd?: string | undefined;
  /** Whether to snapshot the code this process loaded. */
  readonly trackCode?: boolean | undefined;
  /**
   * Whether this process follows changes. A command that answers once and
   * exits leaves this false; a long-lived process passes true.
   */
  readonly follow?: boolean | undefined;
}

/** Drops the plugin store's database handle; a memory store has none. */
function closePluginStore(store: unknown): void {
  if (typeof store !== "object" || store === null || !("close" in store)) return;
  const close = store.close;
  if (typeof close === "function") close.call(store);
}

export async function openContext(
  home: string,
  io: CliIo,
  options: OpenContextOptions = {},
): Promise<Context> {
  const { scope, viewsCwd, trackCode = false, follow = false } = options;
  const cwd = process.cwd();
  const config = await readConfig(home);
  // Taken before anything loads: a file that changes while loading then
  // counts as changed, never as loaded.
  const code = trackCode ? takeCodeSnapshot(home, config.plugins) : undefined;
  // The kernel that emitted events use. `serve` and each command that builds
  // a kernel with rules hands it over, so serve does not build a second one.
  let eventKernel: Kernel | undefined;
  let opened: OpenedHome | undefined;
  let serveSwitch: PluginSwitch | undefined;
  const { optional } = pluginOffer(home);
  // The tools server a harness opens for an agent reads the same lists.
  shareOptionalPlugins(optional);
  sharePluginNeeds(PLUGIN_NEEDS);
  const standIns = standInPlugins();
  shareStandInPlugins(standIns);
  // Also before anything loads: a package that arrives while loading is then
  // still awaited, and a reload loads it.
  const standingIn = awaitedPlugins(home, config.plugins, standIns);
  const context = await openHome({
    home,
    cwd,
    config,
    follow,
    installOnEnable: INSTALL_ON_ENABLE,
    optional,
    offered: SHIPPED_PLUGINS,
    standIns,
    ...(scope === undefined ? {} : { scope }),
    ...(viewsCwd === undefined ? {} : { viewsCwd }),
    cancelSource: "cli",
    onLog: (message) => io.error(`${message}\n`),
    switchPlugin: async (name, enabled, request) => {
      if (serveSwitch !== undefined) return serveSwitch(name, enabled, request);
      if (opened === undefined) throw new StateError("the home is not open yet");
      // A command waits for the install and says its lines, as `plugin enable` does.
      const fresh: Context = {
        ...opened,
        config: await readConfig(home),
        code,
        standingIn,
        usePluginSwitch: () => undefined,
      };
      await changePlugin(fresh, name, enabled, COMMAND_REFUSALS, undefined, {
        onProgress: (plugin, line) => io.write(`${plugin}: ${line}\n`),
      });
      return { installing: false };
    },
    afterAnswer: async () => {
      if (!lockHeld(serveLockPath(home))) {
        io.write("recorded; it runs when `operad serve` is running\n");
      }
    },
    onEvent: async (event) => {
      if (eventKernel !== undefined) {
        await eventKernel.receive(event);
        return;
      }
      if (opened === undefined) return;
      const rules = await loadTriggerRules({
        home,
        registry: opened.registry,
        onLog: (message) => io.error(`${message}\n`),
      });
      const kernel = new Kernel({
        log: opened.log,
        registry: opened.registry,
        home,
        storeRoot: opened.storeRoot,
        rules,
        onLog: (message) => io.error(`${message}\n`),
      });
      await kernel.receive(event);
    },
  });
  opened = context;
  return {
    ...context,
    code,
    standingIn,
    useKernelForEvents(kernel: Kernel): void {
      eventKernel = kernel;
    },
    usePluginSwitch(next: PluginSwitch): void {
      serveSwitch = next;
    },
  };
}

function kernelFor(
  context: Context,
  io: CliIo,
  rules: readonly TriggerRule[],
): Kernel {
  const kernel = new Kernel({
    log: context.log,
    registry: context.registry,
    home: context.home,
    storeRoot: context.storeRoot,
    rules,
    client: context.views,
    onLog: (message) => io.error(`${message}\n`),
  });
  // A source plugin's `pending` shows the candidates HTTP shows.
  context.views.useCandidates(kernel);
  context.useKernelForEvents(kernel);
  return kernel;
}

function splitFlag(
  argv: readonly string[],
  flag: string,
): { readonly args: string[]; readonly present: boolean } {
  const args: string[] = [];
  let present = false;
  for (const arg of argv) {
    if (arg === flag) present = true;
    else args.push(arg);
  }
  return { args, present };
}

function printValue(io: CliIo, value: unknown): void {
  if (value === undefined) return;
  if (typeof value === "string") {
    io.write(`${value}\n`);
    return;
  }
  io.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** True when an agent command is a path that exists, or a name on `PATH`. */
function commandPresent(command: string): boolean {
  if (command.includes("/") || command.includes("\\")) return existsSync(resolve(command));
  return findOnPath(command, process.env.PATH ?? "") !== undefined;
}

/** What installing a plugin's package needs beyond the plugin itself. */
interface PluginInstallOptions {
  readonly home: string;
  readonly entry: OperadConfig["plugins"][number];
  /** A test replaces the command; defaults to Bun. */
  readonly run?: InstallRunner | undefined;
  /** Receives each install line with the plugin it belongs to. */
  readonly onProgress?: ((name: string, line: string) => void) | undefined;
  /** Ends the install when aborted. */
  readonly signal?: AbortSignal | undefined;
  /** Called when a plugin's package has to be installed. */
  readonly onInstall?: (() => void) | undefined;
  /** Receives the `<package>@<version>` the plugin needs, before it is looked for. */
  readonly onPackage?: ((specifier: string) => void) | undefined;
  /** Where the CLI's own packages resolve from; a test names another place. */
  readonly from?: string | undefined;
}

/**
 * Installs what an enabled plugin needs beyond its own package (ADR 0012 D4,
 * ADR 0023 D9): the package of a plugin in `INSTALL_ON_ENABLE`, and pi's
 * library when the machine has no pi of its own. A plugin whose config names
 * another module is left alone.
 */
async function installPluginPackage(options: PluginInstallOptions): Promise<void> {
  const name = options.entry.name;
  if (name === undefined || !options.entry.enabled) return;
  // A config entry written without `module` is normalised to the plugin's
  // name, which is as much the default as the package name.
  if (options.entry.module !== defaultPluginModule(name) && options.entry.module !== name) return;
  const report =
    options.onProgress === undefined
      ? undefined
      : (line: string) => options.onProgress?.(name, line);
  if (INSTALL_ON_ENABLE.includes(name)) {
    // Not a CLI dependency: a home that enables it gets its package and what
    // that depends on. Optional packages are skipped for each one, because the
    // home's plugins share one project and claude's SDK names platform
    // binaries operad does not use.
    options.onPackage?.(`${defaultPluginModule(name)}@${ENGINE_VERSION}`);
    await ensureInstalledPackage({
      home: options.home,
      specifier: defaultPluginModule(name),
      version: ENGINE_VERSION,
      from: options.from ?? import.meta.dir,
      omitOptional: true,
      ...(options.run === undefined ? {} : { run: options.run }),
      ...(report === undefined ? {} : { onProgress: report }),
      signal: options.signal,
      onInstall: options.onInstall,
      // `init`, `serve` and `plugin enable` name it again when they retry.
      forgetOnFailure: true,
    });
    return;
  }
  if (name === "pi") {
    // pi is the user's own when PATH has one; otherwise operad installs its
    // pinned copy into the home (ADR 0023 D9).
    const settings = isRecord(options.entry.settings) ? options.entry.settings : {};
    const command =
      typeof settings["command"] === "string" && settings["command"] !== ""
        ? settings["command"]
        : "pi";
    if (commandPresent(command)) return;
    options.onPackage?.(`${PI_CODING_AGENT_PACKAGE}@${PI_CODING_AGENT_VERSION}`);
    await ensureInstalledPackage({
      home: options.home,
      specifier: PI_CODING_AGENT_PACKAGE,
      version: PI_CODING_AGENT_VERSION,
      ...(options.run === undefined ? {} : { run: options.run }),
      ...(report === undefined ? {} : { onProgress: report }),
      signal: options.signal,
      onInstall: options.onInstall,
    });
  }
}

/**
 * True when the home's plugin project holds operad's own pi: at any version,
 * and also one an install left part done.
 */
function homeHoldsPi(home: string): boolean {
  return existsSync(join(pluginProjectPath(home), "node_modules", PI_CODING_AGENT_PACKAGE, "package.json"));
}

/**
 * True for an entry whose install `serve` runs once it is serving: those of
 * `INSTALL_AFTER_START`, and pi, whose copy in the home may be missing or older
 * than the pin (ADR 0023 D9). An entry that is off, or a pi on `PATH`, installs
 * nothing.
 */
function installsAfterStart(entry: OperadConfig["plugins"][number]): boolean {
  if (entry.name === undefined) return false;
  return INSTALL_AFTER_START.includes(entry.name) || entry.name === "pi";
}

/** What became of a pi whose install failed: a copy the home holds stays in use. */
function piFailureState(home: string): string {
  return homeHoldsPi(home) ? `not moved to ${PI_CODING_AGENT_VERSION}` : "not set up";
}

/** True when the home's plugin project names `name` as a dependency. */
function pluginProjectDependsOn(home: string, name: string): boolean {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(pluginProjectManifestPath(home), "utf8"));
  } catch {
    // No project, or one that cannot be read.
    return false;
  }
  return isRecord(manifest) && isRecord(manifest.dependencies) && Object.hasOwn(manifest.dependencies, name);
}

/**
 * Makes sure the home has the distribution's configuration, and installs what
 * its enabled plugins need. `operad init` and a bare `operad` both start here;
 * only `init` prints the checks.
 */
async function ensureHomeConfig(
  home: string,
  onConfig?: ((made: {
    readonly created: boolean;
    readonly path: string;
    readonly harnesses: readonly string[];
    readonly noAgent: boolean;
  }) => void) | undefined,
  options: {
    readonly run?: InstallRunner | undefined;
    readonly onProgress?: ((name: string, line: string) => void) | undefined;
    /**
     * A bare `operad`: it installs pi only when it has no other agent and no
     * installed copy, and leaves the rest to `serve`.
     */
    readonly leavePiToServe?: boolean | undefined;
  } = {},
): Promise<{
  readonly created: boolean;
  readonly path: string;
  readonly config: OperadConfig;
  readonly harnesses: readonly string[];
}> {
  // A new home turns on every shipped plugin, with the agents this machine has
  // first. With none, operad installs its own pi, so a first run needs no agent
  // installed beforehand (ADR 0012 D2, ADR 0022 D6).
  const path = process.env.PATH ?? "";
  const found = INIT_HARNESS_PLUGINS.filter(
    (name) => findOnPath(name, path) !== undefined,
  );
  const noAgent = found.length === 0;
  const harnesses = noAgent ? ["pi"] : found;
  const ensured = await ensureConfig(home, distributionConfig(home, found));
  onConfig?.({ created: ensured.created, path: ensured.path, harnesses, noAgent });
  // Reading the config first makes a second init retry an install that failed
  // after the config was written.
  const hasOtherAgent = ensured.config.plugins.some(
    (entry) => entry.enabled && entry.name !== "pi" && found.some((name) => name === entry.name),
  );
  // A pi the home's project already names, installed or failed, is still moved
  // to the pinned version or tried again.
  const namesPi = pluginProjectDependsOn(home, PI_CODING_AGENT_PACKAGE);
  for (const entry of ensured.config.plugins) {
    // A home with another agent does not wait for pi's library: `serve`
    // installs it once it is serving (ADR 0023 D9). A bare `operad` does not
    // wait even when the project names it, as `serve` may be installing it.
    if (entry.name === "pi" && hasOtherAgent && (!namesPi || options.leavePiToServe === true)) continue;
    // `serve` installs these once it is serving, so no start waits for them.
    if (entry.name !== undefined && INSTALL_AFTER_START.includes(entry.name)) continue;
    if (
      options.leavePiToServe === true &&
      entry.name === "pi" &&
      installedPackageFile(home, PI_CODING_AGENT_PACKAGE) !== undefined
    ) {
      continue;
    }
    try {
      await installPluginPackage({
        home,
        entry,
        ...(options.run === undefined ? {} : { run: options.run }),
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      });
    } catch (error) {
      // A download of pi that fails, as with no network, fails no start, and
      // neither does an install that waited too long for another or did not
      // end whole: the next one tries again. A fault of this machine or home
      // fails it.
      const passing =
        error instanceof DownloadError ||
        error instanceof IncompleteInstallError ||
        error instanceof LockTimeoutError;
      if (entry.name !== "pi" || !passing) throw error;
      const reason = messageOf(error).replace(/\s+/g, " ").trim();
      options.onProgress?.("pi", `${piFailureState(home)}: ${reason}`);
    }
  }
  return {
    created: ensured.created,
    path: ensured.path,
    config: ensured.config,
    harnesses,
  };
}

async function commandInit(home: string, io: CliIo, installRun?: InstallRunner): Promise<number> {
  const ensured = await ensureHomeConfig(
    home,
    (made) => {
      io.write(`${made.created ? "created" : "using"} ${made.path}\n`);
      if (made.created && made.noAgent) {
        io.write(
          "no agent found on PATH: installing operad's own pi for this home (it needs the network once)\n",
        );
      }
    },
    {
      ...(installRun === undefined ? {} : { run: installRun }),
      onProgress: (name, line) => io.write(`${name}: ${line}\n`),
    },
  );
  const config = ensured.config;
  const storeRoot = storeRootOf(config);
  const registry = await loadPluginRegistry({
    installOnEnable: INSTALL_ON_ENABLE,
    offered: SHIPPED_PLUGINS,
    standIns: standInPlugins(),
    home,
    cwd: home,
    store: openPluginStore({
      root: storeRoot,
      follow: false,
    }),
    kernelVerbs: KERNEL_VERBS,
    onLog: (message) => io.error(`${message}\n`),
  });

  // The load has said why on stderr; a plugin the home enables and does not
  // load is a failure of the whole command, except one the load skips on
  // purpose. Each enabled entry loads one plugin, and an entry of a `plugins`
  // list has no name to look for.
  const enabled = config.plugins.filter((entry) => entry.enabled).length;
  let failed = registry.names().length + registry.skipped().length < enabled;
  const checks = await registry.checks();
  const harnesses = new Set(registry.loadedHarnesses());
  if (checks.length === 0) io.write("no plugins loaded\n");
  for (const check of checks) {
    if (!check.ok) failed = true;
    // A plugin that is only not set up asks nothing of the person (ADR 0012 D2).
    else if ((check.missing?.length ?? 0) > 0) continue;
    io.write(`${check.plugin}: ${check.message}\n`);
  }
  if (failed) return 1;
  // With no agent ready, the person must act before `operad` can chat: name that step.
  const agentReady = checks.some(
    (check) => harnesses.has(check.plugin) && check.ok && (check.missing?.length ?? 0) === 0,
  );
  if (harnesses.size > 0 && !agentReady) {
    for (const check of checks) {
      if (harnesses.has(check.plugin) && check.ok && (check.missing?.length ?? 0) > 0) {
        io.write(`${check.plugin}: ${check.message}\n`);
      }
    }
  }
  io.write(`run \`operad\` to ${registry.names().includes("bot") ? "start chatting" : "start"}\n`);
  return 0;
}

/** Asks the machine, not a test, each fact `operad doctor` prints. */
function systemDoctorEnv(home: string, io: CliIo): DoctorEnv & { close(): Promise<void> } {
  let opened: Promise<Context> | undefined;
  const context = (): Promise<Context> => {
    opened ??= openContext(home, { ...io, error: () => undefined });
    return opened;
  };
  return {
    close: async () => {
      if (opened === undefined) return;
      const ctx = await opened;
      ctx.views.close();
      await ctx.log.close();
    },
    homeExists: () => existsSync(home),
    config: async () => {
      if (!existsSync(join(home, "config.json"))) return { present: false };
      await readConfig(home);
      return { present: true };
    },
    plugins: async () => {
      const { config, registry, problems } = await context();
      const names = new Set(registry.names());
      const checks = await registry.checks();
      const harnesses = new Set(registry.loadedHarnesses());
      return config.plugins
        .filter((entry) => entry.enabled)
        .map((entry) => {
          const name = entry.name ?? entry.module;
          if (names.has(name)) {
            // A non-harness plugin that is only not set up is no problem here.
            const check = checks.find((item) => item.plugin === name);
            const missing = check?.ok === true ? (check.missing ?? []) : [];
            const notSetUp =
              !harnesses.has(name) && missing.length > 0
                ? missing.map((item) => item.description).join("; ")
                : undefined;
            return { name, loaded: true, ...(notSetUp === undefined ? {} : { notSetUp }) };
          }
          const skipped = registry.skipped().find((item) => item.plugin === name);
          if (skipped !== undefined) return { name, loaded: false, skipped: skipped.message };
          const refusal = registry.refusals().find((item) => item.plugin === name);
          const logged = problems.find((line) => line.includes(`"${name}"`) || line.includes(entry.module));
          return {
            name,
            loaded: false,
            problem: refusal?.message ?? logged ?? "it was not loaded",
          };
        });
    },
    actionWarnings: async () => {
      const { config, registry, problems } = await context();
      return actionConfigWarnings({ config, registry, problems });
    },
    agents: async () => {
      const { registry } = await context();
      const checks = await registry.checks();
      const agents: DoctorAgent[] = [];
      const loaded = registry.loadedHarnesses();
      const written = registry.settingsFor("bot").bots;
      const bots: Record<string, unknown> = isRecord(written) ? { ...written } : {};
      bots.default ??= {};
      // The bot whose agent operad can log in: `default` first, then the others.
      const loginBotOf = (name: string): string | undefined =>
        registry.names().includes("bot")
          ? loginBotFor(name, bots, loaded, (item) => registry.stepLoaded(`${item}/login`))
          : undefined;
      for (const name of loaded) {
        const check = checks.find((item) => item.plugin === name);
        const version = check?.message.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0];
        const loginBot = loginBotOf(name);
        const command = await registry.interactiveCommandFor(name);
        // A check that passes and reports something missing still needs the person.
        const missing = check?.missing ?? [];
        const problem =
          check !== undefined && !check.ok
            ? check.message
            : missing.length > 0
              ? missing.map((item) => item.description).join("; ")
              : undefined;
        agents.push({
          name,
          ...(version === undefined ? {} : { version }),
          signedIn: await registry.signedInFor(name),
          ...(loginBot === undefined ? {} : { loginBot }),
          ...(command === undefined ? {} : { command }),
          ...(problem === undefined ? {} : { problem }),
          ...(check?.ok === true && problem !== undefined ? { notReady: true } : {}),
        });
      }
      for (const missing of registry.missingAgents()) {
        agents.push({ name: missing.name, notSetUp: missing.description });
      }
      return agents;
    },
    serve: async () => {
      if (!lockHeld(serveLockPath(home))) return { answering: false };
      const config = await readConfig(home);
      if (config.http.port === 0) return { answering: false };
      // serve skips an address the machine lacks, so ask the ones it has.
      const asked = await Promise.all(
        splitListenAddresses(config.http.listen).present.map(async (address) => {
          const host = address.includes(":") ? `[${address}]` : address;
          try {
            // Any answer proves serve is up; the token is not needed, so none is read or made.
            await fetch(`http://${host}:${config.http.port}/v1/types`, {
              signal: AbortSignal.timeout(2_000),
            });
            return { address, answered: true };
          } catch {
            return { address, answered: false };
          }
        }),
      );
      const answering = asked.some((item) => item.answered);
      if (!answering || !config.http.enabled) return { answering };
      // A zoned address cannot be written in a URL, so silence from it says nothing.
      const silent = asked
        .filter((item) => !item.answered && !item.address.includes("%"))
        .map((item) => item.address);
      return { answering, silent };
    },
    listenAddresses: async () => {
      const { http } = await readConfig(home);
      if (!http.enabled) return { present: [], missing: [] };
      // An entry serve refuses is not a missing one: say why it is refused.
      validateListenAddresses(http.listen);
      return splitListenAddresses(http.listen);
    },
    gitInstalled: () => findGit() !== undefined,
    testHost: async () => {
      const { registry } = await context();
      const fromEnv = process.env.OPERAD_CHECK_HOST;
      const setting = registry.settingsFor("dev").testHost;
      const host = fromEnv ?? (typeof setting === "string" ? setting : "");
      if (host.length === 0) return undefined;
      const probe = startSshProbe(host);
      return { host, reachable: (await probe.exited) === 0 };
    },
    workers: async () => {
      const { registry, store } = await context();
      return await listWorkerTimeLimits({ registry, store });
    },
    setup: async () => {
      const ctx = await context();
      const pending = await listPending(
        ctx.log,
        ctx.registry,
        kernelFor(ctx, { ...io, error: () => undefined }, []),
        ctx.views,
      );
      return pending
        .filter((item) => item.kind === "standing" && item.object === undefined)
        .map((item) => ({ id: item.runId, prompt: item.prompt }));
    },
  };
}

/** Starts doctor's ssh probe with the process's current environment. */
export function startSshProbe(
  host: string,
  start: typeof Bun.spawn = Bun.spawn,
  platform: NodeJS.Platform = process.platform,
): ReturnType<typeof Bun.spawn> {
  return start(
    ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", host, "true"],
    { env: process.env, ...sshProbeOptions(platform) },
  );
}

/** The start options of doctor's ssh probe: quiet, and windowless on Windows. */
export function sshProbeOptions(
  platform: NodeJS.Platform = process.platform,
): {
  readonly stdin: "ignore";
  readonly stdout: "ignore";
  readonly stderr: "ignore";
  readonly windowsHide: boolean;
} {
  return {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    ...hiddenWindowOptions(platform),
  };
}

/** `operad doctor [--json]`: read-only; exits 1 when any line is a problem. */
async function commandDoctor(
  home: string,
  io: CliIo,
  args: readonly string[],
  env?: DoctorEnv,
): Promise<number> {
  const { args: rest, present } = splitFlag(args, "--json");
  if (rest.length > 0) throw new UsageError("doctor takes no arguments");
  // The system's environment opens the home only when a check asks, so an
  // injected one leaves it closed and `close` has nothing to do.
  const system = systemDoctorEnv(home, io);
  let report: DoctorReport;
  try {
    report = await runDoctor(env ?? system);
  } finally {
    await system.close();
  }
  io.write(present ? `${JSON.stringify(report, null, 2)}\n` : formatDoctor(report));
  return report.ok ? 0 : 1;
}

/** What `operad pending` prints as the way to answer one item. */
function answerHint(item: {
  readonly runId: string;
  readonly waitId?: string | undefined;
  readonly choices: readonly string[];
  readonly choiceInfo?:
    | Readonly<Record<string, { readonly note?: "optional" | "required" | undefined }>>
    | undefined;
  readonly questions?:
    | readonly {
        readonly id: string;
        readonly choices?: readonly { readonly label: string }[] | undefined;
        readonly multiple?: boolean | undefined;
        readonly freeText?: boolean | undefined;
      }[]
    | undefined;
}): string | undefined {
  if (item.waitId === undefined) return undefined;
  const at = `operad answer ${item.runId} ${item.waitId}`;
  const noteRequired =
    item.choiceInfo !== undefined &&
    Object.values(item.choiceInfo).some((info) => info.note === "required");
  const note = noteRequired ? ' --note "<your note>"' : "";
  const questions = item.questions;
  if (questions !== undefined && questions.length > 1) {
    const sample = questions.map((question) => {
      const labels = question.choices?.map((choice) => choice.label) ?? [];
      const fields = [`"id":${JSON.stringify(question.id)}`];
      if (labels.length > 0) {
        fields.push(
          labels.length === 1
            ? `"choices":[${JSON.stringify(labels[0])}]`
            : `"choices":["<one of: ${labels.join(", ")}>"]`,
        );
      }
      if (labels.length === 0 || question.freeText === true) {
        fields.push('"text":"<your answer>"');
      }
      return `{${fields.join(",")}}`;
    });
    return `${at} --answers '[${sample.join(",")}]'${note}`;
  }
  const question = questions?.[0];
  if (question !== undefined) {
    const labels = question.choices?.map((choice) => choice.label) ?? [];
    if (question.multiple === true && labels.length > 0) {
      const picked =
        labels.length === 1
          ? JSON.stringify(labels[0])
          : `<one of: ${labels.join(", ")}>`;
      return `${at} --answers '[{"id":${JSON.stringify(question.id)},"choices":[${picked}]}]'${note}`;
    }
    const choice =
      labels.length === 0
        ? undefined
        : labels.length === 1
          ? `--choice ${JSON.stringify(labels[0])}`
          : `--choice "<one of: ${labels.join(", ")}>"`;
    const text =
      labels.length === 0 || question.freeText === true
        ? '--text "<your answer>"'
        : undefined;
    if (choice !== undefined && text !== undefined) return `${at} ${choice} or ${text}${note}`;
    if (choice !== undefined) return `${at} ${choice}${note}`;
    if (text !== undefined) return `${at} ${text}${note}`;
  }
  if (item.choices.length === 1) {
    return `${at} --choice ${JSON.stringify(item.choices[0])}${note}`;
  }
  if (item.choices.length > 1) {
    return `${at} --choice "<one of: ${item.choices.join(", ")}>"${note}`;
  }
  return undefined;
}

async function commandAnswer(
  context: Context,
  io: CliIo,
  argv: readonly string[],
): Promise<void> {
  const yes = splitFlag(argv, "--yes");
  let rest = yes.args;
  const choiceFlag = takeValueFlag(rest, "--choice");
  rest = choiceFlag.args;
  const textFlag = takeValueFlag(rest, "--text");
  rest = textFlag.args;
  const answersFlag = takeValueFlag(rest, "--answers");
  rest = answersFlag.args;
  const noteFlag = takeValueFlag(rest, "--note");
  rest = noteFlag.args;
  const runId = rest[0];
  const waitId = rest[1];
  if (runId === undefined || waitId === undefined) {
    throw new UsageError("answer needs a run id and a wait id");
  }
  if (rest.length > 2) throw new UsageError("answer takes one run id and one wait id");
  const pending = await listPending(
    context.log,
    context.registry,
    kernelFor(context, io, []),
    context.views,
  );
  const item = pending.find(
    (candidate) => candidate.runId === runId && candidate.waitId === waitId,
  );
  if (item === undefined) {
    throw new StateError(`run ${runId} has no open question "${waitId}"`);
  }
  let answers: readonly AskQuestionAnswer[] | undefined;
  if (answersFlag.value !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(answersFlag.value);
    } catch (error) {
      throw new UsageError(`--answers is not valid JSON: ${messageOf(error)}`);
    }
    if (!Array.isArray(parsed)) throw new UsageError("--answers must be a JSON list");
    answers = parsed as readonly AskQuestionAnswer[];
  }
  if (textFlag.value !== undefined) {
    if (answers !== undefined) throw new UsageError("use --text or --answers, not both");
    const question = item.questions?.[0];
    if (item.questions === undefined || item.questions.length !== 1 || question === undefined) {
      throw new UsageError("--text answers a question that has exactly one question; use --answers");
    }
    answers = [{ id: question.id, text: textFlag.value }];
  }
  if (choiceFlag.value === undefined && answers === undefined) {
    throw new UsageError("answer needs --choice, --text or --answers");
  }
  await context.views.answer({
    runId,
    waitId,
    choice: choiceFlag.value,
    ...(answers === undefined ? {} : { answers }),
    ...(noteFlag.value === undefined ? {} : { note: noteFlag.value }),
    ...(yes.present ? { confirmed: true } : {}),
    surface: "cli",
    actor: actorOfCli(),
  });
  io.write(`answered ${waitId}\n`);
  if (!lockHeld(serveLockPath(context.home))) {
    io.write("recorded; it runs when `operad serve` is running\n");
  }
}

async function commandPending(
  context: Context,
  io: CliIo,
  json: boolean,
): Promise<void> {
  const pending = await listPending(
    context.log,
    context.registry,
    kernelFor(context, io, []),
    context.views,
  );
  if (json) {
    io.write(`${JSON.stringify(pending, null, 2)}\n`);
    return;
  }
  if (pending.length === 0) {
    io.write("nothing is waiting\n");
    return;
  }
  for (const item of pending) {
    // A standing item is named by its object, which its actions take; a run is named by its id.
    const name = item.kind === "standing" && item.object !== undefined ? item.object : item.runId;
    io.write(`${name}  ${item.flow}  ${item.step ?? "-"}\n`);
    if (item.row !== undefined) io.write(`  ${item.row.title}\n`);
    io.write(`  waiting: ${item.prompt}\n`);
    // Alone on its line, so it can be copied whole.
    if (item.command !== undefined) io.write(`    ${item.command}\n`);
    if (item.choices.length > 0) {
      io.write(`  choices: ${item.choices.join(", ")}\n`);
    }
    const hint = answerHint(item);
    if (hint !== undefined) io.write(`  answer: ${hint}\n`);
    if (item.actions.length > 0) {
      io.write(
        `  actions: ${item.actions
          .map((action) => `${action.plugin}:${action.action}`)
          .join(", ")}\n`,
      );
    }
  }
}

/**
 * Resolves what `history <id>` names: a run id, a typed plugin object such as
 * `task:42`, or an untyped object id. A bare id that only one declared object
 * type owns resolves to that type; one owned by several is ambiguous.
 */
function takeValueFlag(
  argv: readonly string[],
  flag: string,
): { readonly args: string[]; readonly value: string | undefined; readonly present: boolean } {
  const args: string[] = [];
  let value: string | undefined;
  let present = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === flag) {
      present = true;
      const next = argv[index + 1];
      if (next === undefined) {
        throw new UsageError(`${flag} needs a value`);
      }
      value = next;
      index += 1;
      continue;
    }
    if (arg.startsWith(`${flag}=`)) {
      present = true;
      value = arg.slice(flag.length + 1);
      continue;
    }
    args.push(arg);
  }
  return { args, value, present };
}

function takeRepeatedFlag(
  argv: readonly string[],
  flag: string,
): { readonly args: string[]; readonly values: string[] } {
  const args: string[] = [];
  const values: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === flag) {
      const next = argv[index + 1];
      if (next === undefined) throw new UsageError(`${flag} needs a value`);
      values.push(next);
      index += 1;
      continue;
    }
    if (arg.startsWith(`${flag}=`)) {
      values.push(arg.slice(flag.length + 1));
      continue;
    }
    args.push(arg);
  }
  return { args, values };
}

/** A `--where` value keeps its text unless it is an obvious JSON scalar. */
function whereValue(text: string): unknown {
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null") return null;
  if (/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text)) return Number(text);
  return text;
}

function parseWhere(values: readonly string[]): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  for (const value of values) {
    const at = value.indexOf("=");
    if (at <= 0) {
      throw new UsageError(`--where needs field=value, got "${value}"`);
    }
    where[value.slice(0, at)] = whereValue(value.slice(at + 1));
  }
  return where;
}

function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError(`--limit needs a positive integer, got "${value}"`);
  }
  return parsed;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

async function commandList(
  context: Context,
  io: CliIo,
  type: string,
  json: boolean,
  tty: boolean,
  options: {
    readonly where: readonly string[];
    readonly limit: string | undefined;
    readonly cursor: string | undefined;
    readonly filter: string | undefined;
    readonly repo: string | undefined;
    readonly parent: string | undefined;
    readonly root: boolean;
  },
): Promise<void> {
  const limit = parseLimit(options.limit);
  if (options.root && options.parent !== undefined) {
    throw new UsageError("list takes --root or --parent, not both");
  }
  const filter = options.filter ?? context.views.defaultFilterOf(type);
  const page = await context.views.list(type, {
    ...(options.root ? { root: true } : {}),
    ...(options.parent === undefined ? {} : { parent: options.parent }),
    ...(filter === undefined ? {} : { filter }),
    ...(options.where.length === 0 && options.repo === undefined
      ? {}
      : {
          where: {
            ...parseWhere(options.where),
            ...(options.repo === undefined ? {} : { repository: options.repo }),
          },
        }),
    ...(limit === undefined ? {} : { limit }),
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
  });
  if (json) {
    io.write(`${JSON.stringify(page, null, 2)}\n`);
    return;
  }
  if (page.rows.length === 0) {
    io.write(`no objects of type "${type}"\n`);
  } else {
    for (const row of page.rows) {
      io.write(`${rowLine(row, tty)}\n`);
    }
  }
  if (page.next !== undefined) {
    const withFilter = options.filter === undefined ? "" : ` --filter ${shellQuote(options.filter)}`;
    const withRepo = options.repo === undefined ? "" : ` --repo ${shellQuote(options.repo)}`;
    const withLevel = options.root
      ? " --root"
      : options.parent === undefined
        ? ""
        : ` --parent ${shellQuote(options.parent)}`;
    const withWhere = options.where.map((item) => ` --where ${shellQuote(item)}`).join("");
    io.write(`next: operad list ${type}${withLevel}${withFilter}${withRepo}${withWhere} --cursor ${page.next}\n`);
  }
  if (page.hidden !== undefined && page.hidden > 0) {
    io.write(`${page.hidden} hidden (--filter all to show)\n`);
  }
}

/** The object's children as rows, the same line `list` prints, when it has any. */
async function writeChildren(
  context: Context,
  io: CliIo,
  object: { readonly type: string; readonly id: string },
  tty: boolean,
): Promise<void> {
  let cursor: string | undefined;
  let hidden = 0;
  for (;;) {
    // The parent's type is known here; another type may hold the same bare id.
    const page = await context.views.listTree(undefined, {
      parent: `${object.type}:${object.id}`,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const row of page.rows) {
      io.write(`${rowLine(row, tty)}\n`);
    }
    hidden = page.hidden ?? hidden;
    if (page.next === undefined) break;
    cursor = page.next;
  }
  if (hidden > 0) io.write(`${hidden} hidden (operad list --parent ${shellQuote(object.id)} --filter all)\n`);
}

function firstSection(object: ViewObject): string | undefined {
  return object.sections[0]?.id;
}

/** The section an id names, whatever its case; the id as typed when none matches. */
function sectionIdOf(object: ViewObject, requested: string | undefined): string | undefined {
  if (requested === undefined) return firstSection(object);
  const exact = object.sections.find((section) => section.id === requested);
  if (exact !== undefined) return exact.id;
  const wanted = requested.toLowerCase();
  return object.sections.find((section) => section.id.toLowerCase() === wanted)?.id ?? requested;
}

function actionArgFlags(action: Pick<ActionInfo, "args">): string[] {
  const args: string[] = [];
  for (const [name, property] of Object.entries(action.args?.properties ?? {})) {
    if (property.enum !== undefined) {
      args.push(`--${name} ${property.enum.map((item) => String(item)).join("|")}`);
    } else {
      args.push(`--${name} <${property.type ?? "value"}>`);
    }
  }
  return args;
}

function actionLine(action: ViewAction): string {
  const key = action.key === undefined ? "" : ` (${action.key})`;
  const needs: string[] = [];
  if (action.noteRequired) needs.push("needs a note");
  if (action.confirm) needs.push("asks to confirm");
  const args = actionArgFlags(action);
  const suffix = needs.length === 0 ? "" : `  ${needs.join(", ")}`;
  const list = args.length === 0 ? "" : `  ${args.join(" ")}`;
  return `${action.name}${key}${suffix}${list}`;
}

/** `show` with no id: the objects that changed last, and how to open one. */
async function showRecent(
  context: Context,
  io: CliIo,
  json: boolean,
): Promise<void> {
  const recent = await context.views.recent(10);
  if (json) {
    io.write(`${JSON.stringify(recent, null, 2)}\n`);
    return;
  }
  for (const entry of recent) {
    io.write(`${entry.type}  ${entry.id}  ${entry.state}  ${entry.title}\n`);
  }
  io.write("operad show <id>\n");
}

async function commandShow(
  context: Context,
  io: CliIo,
  argv: readonly string[],
  tty: boolean,
  columns?: number | undefined,
): Promise<void> {
  let rest = [...argv];
  const sectionFlag = takeValueFlag(rest, "--section");
  rest = sectionFlag.args;
  const cursorFlag = takeValueFlag(rest, "--cursor");
  rest = cursorFlag.args;
  const pageFlag = takeValueFlag(rest, "--page");
  rest = pageFlag.args;
  const full = splitFlag(rest, "--full");
  rest = full.args;
  const raw = splitFlag(rest, "--raw");
  rest = raw.args;
  const json = splitFlag(rest, "--json");
  rest = json.args;

  const id = rest[0];
  if (id === undefined) {
    await showRecent(context, io, json.present);
    return;
  }
  if (rest.length > 1) throw new UsageError("show takes one object id");

  let object: ViewObject;
  try {
    object = await context.views.get(id);
  } catch (error) {
    if (error instanceof ViewError && error.kind === "not-found") {
      const near = await context.views.closest(id, 5);
      if (near.length === 0) throw error;
      throw new ViewError(
        "not-found",
        `${error.message}\nclosest:\n${near
          .map((entry) => `  ${entry.id}  (${entry.type})`)
          .join("\n")}`,
        { cause: error },
      );
    }
    throw error;
  }
  const requested = sectionIdOf(object, sectionFlag.value);

  let cursor = cursorFlag.value;
  let preloaded: Awaited<ReturnType<typeof context.views.section>> | undefined;
  if (pageFlag.value !== undefined) {
    if (cursor !== undefined) throw new UsageError("--page and --cursor cannot be used together");
    if (requested === undefined) throw new Error(`object "${id}" has no section to page`);
    // The table of contents is only sent with a section read (the section API
    // has no read of the contents alone), so one read of the first page comes
    // first. The page asked for is read again, unless it is that first page.
    const first = await context.views.section(id, requested, undefined, { full: false });
    const pages = first.pages;
    if (pages === undefined || pages.length === 0) {
      throw new Error(`section "${requested}" of "${id}" has no pages`);
    }
    // A number is the page at that position, even when another page is labelled with it.
    const number = /^[0-9]+$/.test(pageFlag.value) ? Number(pageFlag.value) : undefined;
    const chosen =
      (number === undefined ? undefined : pages[number - 1]) ??
      pages.find((entry) => entry.label === pageFlag.value);
    if (chosen === undefined) {
      throw new Error(
        `section "${requested}" of "${id}" has no page "${pageFlag.value}"; it has ${pages.length}: ${pages
          .map((entry, at) => `${at + 1} ${entry.label}`)
          .join(", ")}`,
      );
    }
    cursor = chosen.cursor;
    if (cursor === undefined && !full.present) preloaded = first;
  }
  const readSection = (section: string) =>
    preloaded !== undefined && cursor === undefined && !full.present
      ? Promise.resolve(preloaded)
      : context.views.section(id, section, cursor, { full: full.present });

  if (json.present) {
    if (requested === undefined) {
      io.write(`${JSON.stringify(object, null, 2)}\n`);
      return;
    }
    const content = await readSection(requested);
    io.write(`${JSON.stringify({ ...object, section: content }, null, 2)}\n`);
    return;
  }

  if (requested !== undefined) {
    const exists = object.sections.some((section) => section.id === requested);
    if (!exists) {
      throw new Error(`object "${id}" has no section "${requested}"`);
    }
  }

  if (raw.present) {
    if (requested === undefined) {
      io.write("");
      return;
    }
    const content = await readSection(requested);
    io.write(`${content.markdown.replace(/\n?$/, "\n")}`);
    return;
  }

  io.write(`${rowLine(object.row, tty)}\n`);
  if (object.row.parent !== undefined) io.write(`parent: ${object.row.parent}\n`);
  if (object.dependents !== undefined) {
    io.write(`after this one: ${object.dependents.join(", ")}\n`);
  }
  if (object.unavailable !== undefined) {
    io.error(`operad: ${object.unavailable}\n`);
  }
  await writeChildren(context, io, object, tty);
  io.write(
    `sections: ${object.sections.map((section) => (section.live === true ? `${section.title} (live)` : section.title)).join(", ")}\n`,
  );
  io.write(
    `actions: ${object.actions.length === 0 ? "none" : object.actions.map(actionLine).join(", ")}\n`,
  );
  if (object.skills !== undefined) {
    io.write(
      `skills: ${object.skills.length === 0 ? "none" : object.skills.map((skill) => `/${skill.name}${skill.description === undefined ? "" : ` (${skill.description})`}`).join(", ")}\n`,
    );
  }
  if (requested === undefined) return;

  const content = await readSection(requested);
  io.write(`\n${renderMarkdown(content.markdown, {
    colour: tty,
    width: tty ? columns : undefined,
  })}`);
  if (content.next !== undefined) {
    io.write(
      `next: operad show ${id} --section ${requested} --cursor ${content.next}\n`,
    );
  }
}

interface ActionArguments {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string | true>;
  readonly yes: boolean;
}

/** The action an argv names, found before its flags are classified. */
function actionInfoForArgv(
  context: Context,
  argv: readonly string[],
): ActionInfo | undefined {
  const actions = context.registry.actions();
  const tokens = argv.filter((arg) => !arg.startsWith("--"));
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const split = splitActionName(token);
    if (split !== undefined) {
      const found = actions.find(
        (info) => info.plugin === split.plugin && info.action === split.action,
      );
      if (found !== undefined) return found;
    }
    const next = tokens[index + 1];
    if (next !== undefined) {
      const found = actions.find(
        (info) => info.plugin === token && info.action === next,
      );
      if (found !== undefined) return found;
    }
    const candidates = actions.filter((info) => info.action === token);
    if (candidates.length === 1) return candidates[0];
  }
  return undefined;
}

/** Reads `--flag value`, `--flag=value` and a bare boolean `--flag`. */
function parseActionArguments(
  argv: readonly string[],
  args?: ActionArgsSchema,
): ActionArguments {
  const positionals: string[] = [];
  const values = new Map<string, string | true>();
  const properties = args?.properties ?? {};
  const note = noteField(args);
  let yes = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (!arg.startsWith("--") || arg === "--") {
      positionals.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const at = body.indexOf("=");
    if (at >= 0) {
      values.set(body.slice(0, at), body.slice(at + 1));
      continue;
    }
    if (body === "yes") {
      yes = true;
      continue;
    }
    const next = argv[index + 1];
    const property = properties[body];
    if (property?.type === "boolean") {
      if (next === "true" || next === "false") {
        values.set(body, next);
        index += 1;
      } else {
        values.set(body, true);
      }
      continue;
    }
    const takesValue = property !== undefined || (note !== undefined && body === "note");
    if (!takesValue) {
      // An unknown flag stays bare, so a following object id is not swallowed.
      values.set(body, true);
      continue;
    }
    // A schema value may look like an object id or a negative number.
    if (next === undefined || next.startsWith("--")) {
      values.set(body, true);
      continue;
    }
    values.set(body, next);
    index += 1;
  }
  return { positionals, values, yes };
}

/** Turns one flag's text into the value the schema's type names. */
function actionArgValue(
  name: string,
  property: ActionArgSchema,
  raw: string | true,
): unknown {
  if (property.type === "boolean") {
    if (raw === true || raw === "true") return true;
    if (raw === "false") return false;
    throw new UsageError(`--${name}: expected true or false, got "${String(raw)}"`);
  }
  if (raw === true) {
    throw new UsageError(`--${name}: needs a value`);
  }
  if (property.type === "integer" || property.type === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value) || (property.type === "integer" && !Number.isInteger(value))) {
      throw new UsageError(`--${name}: expected a ${property.type}, got "${raw}"`);
    }
    return value;
  }
  if (property.type === "array" || property.type === "object") {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new UsageError(`--${name}: expected JSON, got "${raw}"`);
    }
  }
  return raw;
}

function actionArgsFromFlags(
  action: ViewAction,
  values: ReadonlyMap<string, string | true>,
): Record<string, unknown> {
  const properties = action.args?.properties ?? {};
  const known = new Set(Object.keys(properties));
  const copied = new Map(values);
  const note = noteField(action.args);
  if (note !== undefined && note !== "note" && copied.has("note") && !copied.has(note)) {
    copied.set(note, copied.get("note") ?? true);
    copied.delete("note");
  }

  const args: Record<string, unknown> = {};
  for (const [name, raw] of copied) {
    if (name === "yes") continue;
    if (!known.has(name)) {
      const hint =
        note !== undefined && name === "note"
          ? ` (the note argument is --${note})`
          : "";
      throw new UsageError(
        `action "${action.name}" has no argument "--${name}"${hint}`,
      );
    }
    const property = properties[name];
    if (property === undefined) continue;
    args[name] = actionArgValue(name, property, raw);
  }
  return args;
}

function noteField(args: ActionArgsSchema | undefined): string | undefined {
  for (const [name, property] of Object.entries(args?.properties ?? {})) {
    if (property.role === "note") return name;
  }
  return undefined;
}

/** Who the CLI acts as; an empty user name would be refused as an actor, so it falls back to `cli`. */
export function actorOfCli(username: string = userInfo().username): Actor {
  return { via: "cli", id: username.length === 0 ? "cli" : username };
}

function actionCandidates(
  context: Context,
  name: string,
): readonly { readonly name: string; readonly on?: string | undefined }[] {
  return context.registry
    .actions()
    .filter((info) => info.action === name);
}

function resolveActionRequest(
  context: Context,
  positionals: readonly string[],
  usage?: string | undefined,
): { readonly name: string; readonly id: string } | undefined {
  const first = positionals[0];
  if (first === undefined) return undefined;

  if (splitActionName(first) !== undefined) {
    const id = positionals[1];
    if (id === undefined) {
      throw new UsageError(`action "${first}" needs an object id`, usage);
    }
    if (positionals.length > 2) {
      throw new UsageError(`action "${first}" takes one object id`, usage);
    }
    return { name: first, id };
  }

  const second = positionals[1];
  if (
    second !== undefined &&
    context.registry.actions().some(
      (info) => info.plugin === first && info.action === second,
    )
  ) {
    const id = positionals[2];
    if (id === undefined) {
      throw new UsageError(`action "${first}:${second}" needs an object id`, usage);
    }
    if (positionals.length > 3) {
      throw new UsageError(`action "${first}:${second}" takes one object id`, usage);
    }
    return { name: `${first}:${second}`, id };
  }

  const candidates = actionCandidates(context, first);
  if (candidates.length === 0) return undefined;
  if (second === undefined) {
    throw new UsageError(`action "${first}" needs an object id`, usage);
  }
  if (candidates.length > 1) {
    throw new UsageError(
      `action "${first}" is offered by ${candidates
        .map((candidate) => `"${candidate.name}"`)
        .join(", ")}; use "<plugin>:<action>"`,
      usage,
    );
  }
  if (positionals.length > 2) {
    throw new UsageError(`action "${first}" takes one object id`, usage);
  }
  return { name: candidates[0]?.name ?? first, id: second };
}

async function promptNote(io: CliIo): Promise<string> {
  const lines: string[] = [];
  for (;;) {
    const line = await readLine(io, lines.length === 0 ? "note: " : "      ");
    if (line === undefined || line.length === 0) break;
    lines.push(line);
  }
  return lines.join("\n");
}

async function readLine(io: CliIo, prompt: string): Promise<string | undefined> {
  if (io.readLine !== undefined) return io.readLine(prompt);
  // Only the real command reads the process streams. A caller that injected
  // its io supplies readLine when it wants prompts; reading the streams there
  // could hit Bun's stale epoll registration (oven-sh/bun#37968).
  if (io !== STDIO) return undefined;
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

async function promptConfirm(io: CliIo, name: string): Promise<boolean> {
  const answer = await readLine(io, `${name}: confirm? [y/N] `);
  return /^y(es)?$/i.test((answer ?? "").trim());
}

function actionUsageLine(action: Pick<ActionInfo, "name" | "args" | "confirm">): string {
  const flags = actionArgFlags(action);
  if (action.confirm) flags.push("--yes");
  const suffix = flags.length === 0 ? "" : ` ${flags.map((flag) => `[${flag}]`).join(" ")}`;
  return `usage: operad ${action.name} <id>${suffix}`;
}

function actionUsage(action: ActionInfo): string {
  return `${actionUsageLine(action)}\n`;
}

async function commandAction(
  context: Context,
  io: CliIo,
  argv: readonly string[],
  tty: boolean,
  loginTimer: AskTimer,
): Promise<boolean> {
  // A plugin command and an action may share a plain name (`plan` is both a
  // dev command and the action that creates a plan). The command keeps the
  // plain name; its action is still reached as `dev:plan`.
  if (context.registry.resolveCommand(argv) !== undefined) return false;
  const help = splitFlag(argv, "--help");
  if (help.present) {
    const info = actionInfoForArgv(context, help.args);
    if (info === undefined) return false;
    io.write(actionUsage(info));
    return true;
  }

  const info = actionInfoForArgv(context, argv);
  const args = parseActionArguments(argv, info?.args);
  const request = resolveActionRequest(
    context,
    args.positionals,
    info === undefined ? undefined : actionUsageLine(info),
  );
  if (request === undefined) return false;

  const object = await context.views.get(request.id);
  const available = object.actions.find((action) => action.name === request.name);
  if (available === undefined) {
    // Let the kernel say why: unavailable now, or not declared at all.
    // A result that is already true succeeds with its line instead.
    const run = await context.views.act(request.name, request.id, {
      args: {},
      yes: args.yes,
      actor: actorOfCli(),
    });
    printValue(io, run.value);
    return true;
  }

  const actionArgs = actionArgsFromFlags(available, args.values);
  const usage = actionUsageLine(available);
  const note = noteField(available.args);
  if (
    note !== undefined &&
    available.noteRequired &&
    (actionArgs[note] === undefined ||
      (typeof actionArgs[note] === "string" &&
        (actionArgs[note] as string).trim().length === 0))
  ) {
    if (!tty) {
      throw new UsageError(
        `action "${request.name}" needs a note; pass --${note} <text>`,
        usage,
      );
    }
    const text = await promptNote(io);
    if (text.trim().length === 0) {
      throw new UsageError(`action "${request.name}" needs a note`, usage);
    }
    actionArgs[note] = text;
  }

  if (available.confirm && args.yes !== true) {
    if (!tty) {
      throw new UsageError(
        `action "${request.name}" needs confirmation; pass --yes`,
        usage,
      );
    }
    if (!(await promptConfirm(io, request.name))) {
      io.write("cancelled\n");
      return true;
    }
  }

  const run = await context.views.act(request.name, request.id, {
    args: actionArgs,
    yes: args.yes || available.confirm,
    actor: actorOfCli(),
  });
  printValue(io, run.value);
  if (run.plugin === "bot" && run.action === loginAction.name) {
    await showLoginCommand({
      home: context.home,
      config: context.config,
      registry: context.registry,
      object: `${object.type}:${object.row.id}`,
      write: (text) => io.write(text),
      timer: loginTimer,
    });
  }
  return true;
}

async function findHistoryRuns(
  log: LogBackend,
  objectTypes: readonly string[],
  id: string,
): Promise<readonly RunInfo[]> {
  const exact = await log.run(id);
  if (exact !== undefined) return [exact];

  const parsed = parseObjectKey(id);
  if (parsed !== undefined) {
    // A type no loaded plugin declares is unknown, as it is for a bare id.
    if (!objectTypes.includes(parsed.type)) return [];
    return log.runs({ object: `${parsed.type}:${parsed.id}` });
  }

  const plain = await log.runs({ object: id });
  if (plain.length > 0) return plain;

  const byType = new Map<string, RunInfo[]>();
  for (const type of objectTypes) {
    const list = await log.runs({ object: `${type}:${id}` });
    if (list.length > 0) byType.set(type, list);
  }
  if (byType.size > 1) {
    const names = [...byType.keys()].sort();
    throw new Error(
      `"${id}" is ambiguous: use ${names.map((type) => `${type}:${id}`).join(", ")}`,
    );
  }
  return byType.values().next().value ?? [];
}

async function streamEntriesJson(
  log: LogBackend,
  runId: string,
  start: HistoryFact | undefined,
  io: CliIo,
  indent: string,
): Promise<void> {
  let first = true;
  for await (const entry of historyEntries(runFacts(start, log.read(runId)))) {
    if (!first) io.write(",\n");
    first = false;
    io.write(
      `${indent}${JSON.stringify({
        time: new Date(entry.time).toISOString(),
        step: entry.step,
        what: entry.what,
        why: entry.why,
        ...(entry.command === undefined ? {} : { command: entry.command }),
        ...(entry.actor === undefined ? {} : { actor: entry.actor }),
      })}`,
    );
  }
}

async function commandTrigger(
  context: Context,
  io: CliIo,
  argv: readonly string[],
): Promise<void> {
  if (argv[0] === "rules") {
    if (argv.length > 1) throw new UsageError("trigger rules takes no arguments");
    const rules = await loadSourcedTriggerRules({
      home: context.home,
      registry: context.registry,
      onLog: (message) => io.error(`${message}\n`),
    });
    if (rules.length === 0) {
      io.write("no trigger rules\n");
      return;
    }
    for (const entry of rules) {
      const rule = entry.rule;
      const schedule = rule.schedule === undefined ? "" : ` every ${rule.schedule}`;
      const paused = rule.paused === true ? " paused" : "";
      io.write(
        `${rule.source} ${rule.type} -> ${rule.start.flow} on ${rule.object} (${rule.mode})${schedule}${paused}  from ${entry.from}\n`,
      );
    }
    return;
  }

  const flags = parseValueFlags(argv, ["--type", "--object", "--summary", "--data"]);
  const source = flags.positionals[0];
  const key = flags.positionals[1];
  if (source === undefined || key === undefined) {
    throw new UsageError("trigger needs a source and a key");
  }
  if (flags.positionals.length > 2) {
    throw new UsageError("trigger takes one source and one key");
  }
  if (source === "operad") {
    throw new UsageError('trigger: the source "operad" is reserved');
  }

  const dataFile = flags.values.get("--data");
  let data: string | undefined;
  if (dataFile !== undefined) {
    try {
      data = readFileSync(dataFile, "utf8");
    } catch (error) {
      throw new UsageError(`trigger: cannot read ${dataFile}: ${String(error)}`);
    }
  }

  const rules = await loadTriggerRules({
    home: context.home,
    registry: context.registry,
    onLog: (message) => io.error(`${message}\n`),
  });
  const kernel = kernelFor(context, io, rules);
  const type = flags.values.get("--type") ?? "event";
  const object = flags.values.get("--object");
  const summary = flags.values.get("--summary");
  const event: TriggerEvent = {
    source,
    key,
    type,
    hops: 0,
    ...(object === undefined ? {} : { object }),
    ...(summary === undefined ? {} : { summary }),
    ...(data === undefined ? {} : { data }),
  };
  const result = await kernel.receive(event);
  if (result.kind === "started" && result.runId !== undefined) {
    io.write(`started ${result.runId}\n`);
  } else if (result.kind === "candidate" && result.pendingId !== undefined) {
    io.write(`waiting ${result.pendingId}\n`);
  } else if (result.kind === "active" && result.runId !== undefined) {
    io.write(`recorded in ${result.runId}\n`);
  } else if (result.kind === "observed") {
    io.write(`observed ${result.flow ?? ""} on ${result.object ?? ""}\n`);
  } else if (result.kind === "skipped") {
    io.write(`not started: ${result.reason ?? "the chain is too deep"}\n`);
  } else {
    io.write(`recorded ${result.inputId}\n`);
  }
}

interface ValueFlags {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
}

function parseValueFlags(argv: readonly string[], allowed: readonly string[]): ValueFlags {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    if (!allowed.includes(arg)) {
      throw new UsageError(`unknown option "${arg}"`);
    }
    const value = argv[index + 1];
    if (value === undefined) {
      throw new UsageError(`${arg} needs a value`);
    }
    values.set(arg, value);
    index += 1;
  }
  return { positionals, values };
}

function kernelAction(
  command: string,
  registry: PluginRegistry,
): "start" | "dismiss" | undefined {
  if (command === "operad:start") return "start";
  if (command === "operad:dismiss") return "dismiss";
  if (command !== "start" && command !== "dismiss") return undefined;
  return registry.resolveCommand([command]) === undefined ? command : undefined;
}

/** `start home:<name> [--params <json>]`: a flow of the home, once, now. */
async function commandStartFlow(
  context: Context,
  io: CliIo,
  argv: readonly string[],
): Promise<void> {
  const given = takeValueFlag(argv, "--params");
  const [flow = "", ...rest] = given.args;
  if (rest.length > 0) throw new UsageError("start takes one flow and --params <json>");
  let params: unknown;
  if (given.value !== undefined) {
    try {
      params = JSON.parse(given.value);
    } catch (error) {
      throw new ViewError("args", `--params is not valid JSON: ${messageOf(error)}`);
    }
  }
  const starter = flowStarterFor(kernelFor(context, io, []), (message) => io.error(`${message}\n`));
  const started = await starter.start(flow, params, actorOfCli());
  io.write(`started ${started.runId}\n`);
}

async function commandKernelAction(
  context: Context,
  io: CliIo,
  action: "start" | "dismiss",
  argv: readonly string[],
): Promise<void> {
  if (
    action === "start" &&
    takeValueFlag(argv, "--params").args[0]?.startsWith(HOME_FLOW_PREFIX) === true
  ) {
    await commandStartFlow(context, io, argv);
    return;
  }
  const id = argv[0];
  if (id === undefined) throw new UsageError(`${action} needs a pending id`);
  if (argv.length > 1) throw new UsageError(`${action} takes one pending id`);
  const kernel = kernelFor(context, io, []);
  if (action === "dismiss") {
    await kernel.dismiss(id);
    io.write(`dismissed ${id}\n`);
    return;
  }
  const result = await kernel.startCandidate(id);
  if (result.kind !== "started") {
    throw new StateError(`pending item "${id}" could not be started`);
  }
  io.write(`started ${result.runId}\n`);
}

async function commandHistory(
  context: Context,
  io: CliIo,
  id: string,
  json: boolean,
): Promise<void> {
  const types = context.registry.objectTypes().map((entry) => entry.type);
  let runs = await findHistoryRuns(context.log, types, id);
  // A plugin may scope a bare id to a namespace of its own, as `dev` does for
  // a repository. Resolve through the views so the run's object key matches,
  // and keep the type with the id: another type may hold the same bare id.
  let resolved: string | undefined;
  if (runs.length === 0) {
    try {
      const found = await context.views.get(id);
      resolved = `${found.type}:${found.id}`;
    } catch {
      resolved = undefined;
    }
    if (resolved !== undefined && resolved !== id) {
      runs = await findHistoryRuns(context.log, types, resolved);
    }
  }
  if (runs.length === 0) {
    // An observed event belongs to no run; its fact is in the global log.
    const globals: GlobalFact[] = [];
    for await (const fact of context.log.readGlobal()) {
      if (fact.cause === id) globals.push(fact);
    }
    if (globals.length > 0) {
      if (json) {
        io.write("[\n");
        for (const [index, fact] of globals.entries()) {
          if (index > 0) io.write(",\n");
          const entry = historyEntry(fact);
          io.write(
            `  ${JSON.stringify({
              time: new Date(entry.time).toISOString(),
              step: entry.step,
              what: entry.what,
              why: entry.why,
            })}`,
          );
        }
        io.write("\n]\n");
        return;
      }
      for (const fact of globals) {
        io.write(`${formatHistoryEntry(historyEntry(fact))}\n`);
      }
      return;
    }
    // An object that never had a run still has the actions people ran on it.
    let own: readonly string[] = [];
    try {
      own = await context.views.objectHistory(resolved ?? id);
    } catch {
      own = [];
    }
    if (own.length > 0) {
      if (json) {
        io.write(`${JSON.stringify(own.map((what) => ({ what })), null, 2)}\n`);
        return;
      }
      for (const line of own) io.write(`${line}\n`);
      return;
    }
    throw new Error(`no run or object "${id}"`);
  }
  const ordered = [...runs].sort(
    (left, right) => left.startedAt - right.startedAt,
  );

  const starts = await handStarts(context.log, ordered);

  if (json && ordered.length === 1) {
    const run = ordered[0];
    if (run === undefined) return;
    io.write("[\n");
    await streamEntriesJson(context.log, run.runId, starts.get(run.runId), io, "  ");
    io.write("\n]\n");
    return;
  }

  if (json) {
    io.write("[\n");
    for (const [index, run] of ordered.entries()) {
      if (index > 0) io.write(",\n");
      io.write(
        `${JSON.stringify({ id: run.runId, flow: run.flow }).slice(0, -1)},"entries":[\n`,
      );
      await streamEntriesJson(context.log, run.runId, starts.get(run.runId), io, "    ");
      io.write("\n  ]}");
    }
    io.write("\n]\n");
    return;
  }

  for (const [index, run] of ordered.entries()) {
    if (index > 0) io.write("\n");
    if (ordered.length > 1) {
      io.write(`run ${run.runId} (${run.flow})\n`);
    }
    const facts = runFacts(starts.get(run.runId), context.log.read(run.runId));
    for await (const entry of historyEntries(facts)) {
      io.write(`${formatHistoryEntry(entry)}\n`);
    }
  }
}

async function commandRunning(
  context: Context,
  io: CliIo,
  json: boolean,
): Promise<void> {
  const running = await listRunning(context.log, undefined, context.views);
  if (json) {
    io.write(`${JSON.stringify(running, null, 2)}\n`);
    return;
  }
  if (running.length === 0) {
    io.write("nothing is running\n");
    return;
  }
  for (const item of running) {
    io.write(
      `${runningLine(item)}\n`,
    );
  }
}

/** One `operad running` line: object (run id without one), step, step time, title, run age. */
export function runningLine(item: RunningItem): string {
  const parts = [
    item.object ?? item.runId,
    item.stepLabel ?? "-",
    item.stepElapsedMs === null ? "-" : formatElapsed(item.stepElapsedMs),
  ];
  if (item.queuedMs !== undefined && item.queuedMs > 0) parts.push(`queued ${formatElapsed(item.queuedMs)}`);
  if (item.title !== null) parts.push(item.title);
  parts.push(`run ${formatElapsed(item.elapsedMs)}`);
  if (item.note !== undefined && item.note !== null) parts.push(item.note);
  return parts.join("  ");
}

function commandFlows(context: Context, io: CliIo, json: boolean): void {
  const flows = listFlows(context.registry);
  if (json) {
    io.write(`${JSON.stringify(flows, null, 2)}\n`);
    return;
  }
  if (flows.length === 0) {
    io.write("no flows loaded\n");
    return;
  }
  for (const entry of flows) {
    const source =
      entry.source === null || entry.source === entry.plugin ? "" : `  (${entry.source})`;
    const problem = entry.problem === undefined ? "" : `  ${entry.problem}`;
    io.write(`${entry.name}  ${entry.plugin}${source}${problem}\n`);
  }
}

const CLI_ENTRY = fileURLToPath(new URL("../bin/operad.ts", import.meta.url));

export function spawnChild(
  home: string,
  storeRoot: string,
  startDetached: ServeRuntime["startDetached"],
): SpawnRun {
  return (runId, options) => {
    const directory = join(storeRoot, "logs", "runs");
    mkdirSync(directory, { recursive: true });
    const output = join(directory, `${runId}.out`);
    const fd = openSync(output, "a");
    try {
      // A run process outlives the serve that starts it (ADR 0041 D10):
      // detached and with no console window on Windows.
      startDetached({
        command: process.execPath,
        args: [
          CLI_ENTRY,
          "run-internal",
          runId,
          ...(options.recover ? ["--recover"] : []),
          ...(options.held === true ? ["--held"] : []),
        ],
        cwd: home,
        env: { ...process.env, OPERAD_HOME: home },
        stdio: ["ignore", fd, fd],
      });
    } finally {
      closeSync(fd);
    }
  };
}

/** Starts the replacement serve that outlives this one (ADR 0041 D10). */
export function startServeReplacement(
  runtime: ServeRuntime,
  argv: readonly string[] = process.argv,
): void {
  runtime.startDetached({
    command: process.execPath,
    args: [...argv.slice(1)],
    cwd: process.cwd(),
    env: replacementEnv(),
    stdio: ["ignore", "inherit", "inherit"],
  });
}

/** A stop that arrived during the reload teardown wins over the reload. */
export function reloadAfterStop(
  stopped: boolean,
  outcome: "stopped" | "reload",
): "stopped" | "reload" {
  return stopped ? "stopped" : outcome;
}

async function commandServe(
  context: Context,
  io: CliIo,
  lock: LockHandle,
  supervised: boolean,
  retryBind: boolean,
  installRun: InstallRunner | undefined,
  runtime: ServeRuntime,
): Promise<"stopped" | "reload"> {
  const interval = process.env.OPERAD_SERVE_INTERVAL_MS;
  const parsed = interval === undefined ? Number.NaN : Number(interval);
  const controller = new AbortController();
  // A stop that arrives while the serve is already leaving for a reload must
  // win over the reload, or the stop times out waiting for a process that
  // starts again.
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    controller.abort();
  };
  const releaseStop = listenForStop(supervised, stop);
  // A request names the serve or its supervisor; either stops this serve the
  // way a signal does. A request that names neither is from an older start and
  // is removed, so it cannot stop this one later (ADR 0041 D11).
  const releaseRequest = runtime.watch(context.home, (pids) => {
    if (serveRequestAction(pids, process.pid, process.ppid) === "stop") stop();
    else runtime.clearRequest(context.home);
  });

  let rules: readonly TriggerRule[] = [];
  let rulesLoaded = true;
  serveStage("loading the trigger rules");
  try {
    rules = await loadTriggerRules({
      home: context.home,
      registry: context.registry,
      onLog: (message) => {
        context.problems.push(message);
        io.error(`${message}\n`);
      },
    });
  } catch (error) {
    rulesLoaded = false;
    const message = messageOf(error);
    context.problems.push(message);
    io.error(`operad: ${message}\n`);
  }
  // What did not load at start; later log lines are failures of a running
  // plugin, not a measure of what the process loaded.
  const startProblems = [...context.problems];
  const kernel = kernelFor(context, io, rules);
  const notifier = new Notifier({
    home: context.home,
    config: context.config.notify,
    log: context.log,
    titleOf: async (type, id) => (await context.views.get(`${type}:${id}`)).row.title,
    answeredAutomatically: (object) => context.registry.answeredAutomatically(object),
    onLog: (message) => io.error(`${message}\n`),
  });
  let http: HttpServerHandle | undefined;
  let outcome = "stopped" as "stopped" | "reload";
  let unreleased: HttpStopError | undefined;
  let watch: CodeWatch | undefined;
  let stopAgentWatch: (() => void) | undefined;
  let stopArrivalWatch: (() => void) | undefined;
  const installStop = new AbortController();
  let installing: Promise<void> | undefined;
  // What clients asked to install. A reload would end it, so a reload waits.
  const clientInstalls = new PluginInstalls(installStop.signal, (key, install) =>
    installHomeState(context.home, key, install.package),
  );
  // The ended installs a reloading serve leaves for the one that follows it.
  const endedFile = join(context.storeRoot, "ended-installs.json");
  const plugins = pluginAdminFor(context, loadPlugin, installRun, {}, clientInstalls);
  // An approval answered in this process switches as a client's request does.
  context.usePluginSwitch(switchThroughAdmin(plugins));
  const olderNotice = olderCodeNotice(context.home);
  olderNotice.clear();
  const afterStart = context.config.plugins.filter(installsAfterStart);
  // Their routes say they are starting until the install here is done with them.
  const awaited = new Set(
    afterStart.flatMap(({ name }) => (name !== undefined && context.standingIn.has(name) ? [name] : [])),
  );
  /** A package that arrived is loaded by a fresh process, as changed code is. */
  const reloadFor = (installed: readonly string[]): void => {
    io.write(`reloading: installed ${installed.join(", ")}\n`);
    outcome = "reload";
    controller.abort();
  };
  const watchArrivals = (): void => {
    const every = watchTimer();
    if (every === undefined || context.standingIn.size === 0 || controller.signal.aborted) return;
    const arrived = (): readonly string[] =>
      arrivedPlugins(context.home, context.config.plugins, standInPlugins(), context.standingIn);
    stopArrivalWatch = watchForAgent({
      every,
      // A reload would end an install under way, so it waits for them; arrived()
      // is empty while another process still holds the home's install lock.
      present: () => !clientInstalls.busy() && arrived().length > 0,
      adopt: () => reloadFor(arrived()),
    });
  };
  try {
    await clientInstalls.takeOver(takeEnded(endedFile));
    serveStage("starting the http server");
    if (context.config.http.enabled) {
      const startHttp = (): Promise<HttpServerHandle> =>
        startHttpServer({
          home: context.home,
          config: context.config.http,
          views: context.views,
          log: context.log,
          registry: context.registry,
          kernel,
          plugins,
          flows: flowStarterFor(kernel, (message) => io.error(`${message}\n`)),
          pluginHttp: (name) => kernel.pluginHttp(name),
          pluginStarting: (name) => awaited.has(name) || kernel.pluginStarting(name),
          watchPlugins: (watcher) => kernel.watchPlugins(watcher),
          onListen: (url) => io.write(`http ${url}\n`),
          onLog: (message) => io.error(`${message}\n`),
        });
      // A serve that took over from another one tries again for a while: the
      // old code released its addresses, the system may be slow to hand them
      // back. A first start fails at once, as before.
      http = retryBind
        ? await startWithRetry(startHttp, {
            retryMs: envNumber("OPERAD_BIND_RETRY_MS", 10_000),
            stepMs: envNumber("OPERAD_BIND_RETRY_STEP_MS", 250),
            now: () => Date.now(),
            wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
          })
        : await startHttp();
    }
    serveStage("starting the sources");
    await kernel.startSources({ rulesLoaded });

    serveStage("serving");
    io.write(`serving ${context.home}\n`);
    if (context.code !== undefined) {
      const check = codeChecker({
        home: context.home,
        snapshot: context.code,
        known: startProblems,
        probeTimeoutMs: envNumber("OPERAD_RELOAD_PROBE_MS", PROBE_TIMEOUT_MS),
        onProblem: (message) => io.error(`operad: ${message}\n`),
      });
      watch = new CodeWatch({
        roots: context.code.roots,
        alsoWatch: settingsRoots(context.home),
        baseline: context.code.baseline,
        declined: context.code.tried,
        quietMs: envNumber("OPERAD_RELOAD_QUIET_MS", 1_000),
        pollMs: envNumber("OPERAD_RELOAD_POLL_MS", 5_000),
        checkTimeoutMs: envNumber("OPERAD_RELOAD_CHECK_MS", DEFAULT_CHECK_TIMEOUT_MS),
        retryMs: envNumber("OPERAD_RELOAD_RETRY_MS", DEFAULT_RETRY_MS),
        onOlder: olderNotice.report,
        // A check that fails or does not finish keeps the old code; say so,
        // once, and the slow timer tries it again.
        onKept: (change, reason) =>
          io.error(
            `operad: code changed (${describeChange(change)}) but ${reason}; the old code keeps running\n`,
          ),
        onChange: async () => {
          // The change is offered again once the installs under way have ended.
          const afterInstalls = (): "keep" => {
            void clientInstalls.settled().then(() => watch?.offerAgain());
            return "keep";
          };
          if (clientInstalls.busy()) return afterInstalls();
          const what = await check();
          // A stop that came while the new code was tried is not started again.
          if (what === undefined || controller.signal.aborted) return "keep";
          // One may have started while the new code was tried.
          if (clientInstalls.busy()) return afterInstalls();
          io.write(`reloading: ${what}\n`);
          outcome = "reload";
          controller.abort();
          return "reload";
        },
      });
      watch.start();
      // A stop that is under way (a signal) ends the watch: a change then does nothing more.
      const watching = watch;
      controller.signal.addEventListener("abort", () => watching.stop(), { once: true });
    }
    // A stop ends an install under way, as the end of the loop does below.
    controller.signal.addEventListener("abort", () => installStop.abort(), { once: true });
    if (controller.signal.aborted) installStop.abort();
    installing = installAfterStart({
      entries: afterStart,
      awaited,
      arrived: (entry) => packageArrived(context.home, entry, standInPlugins()),
      signal: installStop.signal,
      install: async (entry) => {
        let installed = false;
        await installPluginPackage({
          home: context.home,
          entry,
          signal: installStop.signal,
          ...(installRun === undefined ? {} : { run: installRun }),
          onInstall: () => {
            installed = true;
          },
        });
        return installed;
      },
      onFailure: async (name, reason) => {
        const state = name === "pi" ? piFailureState(context.home) : "not set up";
        await createPluginLogger(context.storeRoot, name, "install").write(`${state}: ${reason}`);
      },
    }).then(async (installed) => {
      // Only then, so a package this install brings is reloaded for once.
      if (installed.length === 0) return watchArrivals();
      await clientInstalls.settled();
      if (controller.signal.aborted) return;
      reloadFor(installed);
    });
    const every = watchTimer();
    const namesAgent = context.config.plugins.some(
      (entry) => entry.name === ADOPTED_AGENT || entry.module === defaultPluginModule(ADOPTED_AGENT),
    );
    if (every !== undefined && !namesAgent && !controller.signal.aborted) {
      stopAgentWatch = watchForAgent({
        every,
        present: () => commandPresent(ADOPTED_AGENT),
        // The write of config.json is what reloads serve, once the install is over.
        adopt: () => {
          plugins.adopt(ADOPTED_AGENT).catch((error: unknown) => {
            io.error(`operad: ${messageOf(error)}\n`);
          });
        },
      });
    }
    await serve({
      home: context.home,
      lock,
      log: context.log,
      registry: context.registry,
      lockRoot: context.storeRoot,
      kernel,
      spawnRun: spawnChild(context.home, context.storeRoot, runtime.startDetached),
      onLog: (message) => io.error(`${message}\n`),
      intervalMs: Number.isFinite(parsed) && parsed > 0 ? parsed : 1_000,
      signal: controller.signal,
      clock: () => Date.now(),
      // Before the lock is released: a serve about to become the supervisor
      // of its reload is named all through the reload (ADR 0041 D11). A stop
      // that arrived during the teardown cancels the reload.
      beforeRelease: () =>
        recordReloadSupervisor(context.home, supervised, reloadAfterStop(stopped, outcome)),
      // The command can take 30 seconds; the loop must not wait for it.
      onPass: () => {
        notifier.pass().catch((error: unknown) => {
          io.error(`notify: ${messageOf(error)}\n`);
        });
      },
    });
  } finally {
    serveStage("stopping");
    stopAgentWatch?.();
    installStop.abort();
    await installing?.catch((error: unknown) => {
      io.error(`operad: ${messageOf(error)}\n`);
    });
    stopArrivalWatch?.();
    await clientInstalls.settled();
    watch?.stop();
    olderNotice.clear();
    // A kept worker would keep running the code this serve loaded.
    await stopAllKeptWorkers({ home: context.home }).catch(() => undefined);
    await notifier.stop();
    if (http !== undefined) {
      try {
        await http.stop();
      } catch (error) {
        // An address that did not release cannot be handed over, and this
        // process may not go on serving only some of its addresses.
        if (!(error instanceof HttpStopError)) throw error;
        unreleased = error;
      }
    }
    // No request reaches an install from here on.
    await clientInstalls.settled();
    if (outcome === "reload") {
      try {
        handOnEnded(endedFile, clientInstalls.ended());
      } catch (error) {
        io.error(`operad: ${messageOf(error)}\n`);
      }
    }
    await kernel.stopSources();
    releaseRequest?.();
    releaseStop();
  }
  if (unreleased !== undefined) throw new HandOverStuck(unreleased, outcome === "reload" && !stopped);
  return reloadAfterStop(stopped, outcome);
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function commandRunInternal(
  context: Context,
  io: CliIo,
  argv: readonly string[],
): Promise<void> {
  const recover = splitFlag(argv, "--recover");
  // `serve` says it holds this run's flow, perhaps as older code than the files.
  const held = splitFlag(recover.args, "--held");
  const runId = held.args[0];
  if (runId === undefined) throw new UsageError("run-internal needs a run id");

  const run = await context.log.run(runId);
  if (run === undefined) throw new Error(`no run "${runId}"`);
  const found = context.registry.flow(run.flow);
  const missing = `flow "${run.flow}" is not loaded`;
  // A flow `serve` holds is not failed here: this process exits and the run
  // waits for a file that loads.
  if (found === undefined && (held.present || !run.flow.startsWith(HOME_FLOW_PREFIX))) {
    throw new StateError(`run "${runId}": ${missing}`);
  }
  const problem = context.registry.startProblem(run.flow);
  if (problem !== undefined) throw new StateError(`run "${runId}": ${problem}`);
  const object = parseObjectKey(run.object);
  let rules: readonly TriggerRule[] = [];
  try {
    rules = await loadTriggerRules({
      home: context.home,
      registry: context.registry,
      onLog: (message) => {
        context.problems.push(message);
        io.error(`${message}\n`);
      },
    });
  } catch (error) {
    // The run still has to finish; a broken rule file is not a run error.
    const message = messageOf(error);
    context.problems.push(message);
    io.error(`${message}\n`);
  }
  const startProblems = [...context.problems];
  const kernel = kernelFor(context, io, rules);
  // serve does not hold this flow of the home and left it to this process, which
  // read the file now: when it does not load here either, the run fails.
  if (found === undefined) {
    io.error(`run ${runId}: ${missing}\n`);
    await kernel.failRun(runId, missing);
    return;
  }
  // A start that died after creating its run left no start files; restore
  // them so this runner starts from the input and event that were recorded.
  kernel.adoptStart(run);
  const startInput = readStoredStart(context.storeRoot, runId);
  const trigger = readStoredTrigger(context.storeRoot, runId);
  const runner = new Runner({
    log: context.log,
    flow: found.flow,
    runId,
    registry: context.registry,
    lockRoot: context.storeRoot,
    askGraceSecs: context.config.ask.graceSecs,
    recover: recover.present,
    ...(run.access === undefined ? {} : { access: run.access }),
    ...(object === undefined ? {} : { object }),
    ...(startInput === undefined ? {} : { startInput }),
    ...(trigger === undefined ? {} : { trigger }),
    onEnded: async (endedRunId, state) => {
      await kernel.emitRunEnd(endedRunId, state);
    },
    emit: async (plugin, event) => {
      await kernel.emitStep(runId, plugin, event, run.object);
    },
    ...(context.code === undefined
      ? {}
      : {
          handover: codeChecker({
            home: context.home,
            snapshot: context.code,
            known: startProblems,
            onProblem: (message) => io.error(`operad: ${message}\n`),
            waitPollMs: envNumber("OPERAD_RELOAD_POLL_MS", 5_000),
            retryMs: envNumber("OPERAD_RELOAD_RETRY_MS", DEFAULT_RETRY_MS),
          }),
        }),
  });
  await runner.run();
}

function definitionVersion(value: unknown): string | undefined {
  if (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof (value as { version?: unknown }).version === "string"
  ) {
    return (value as { version: string }).version;
  }
  return undefined;
}

/** What loading a plugin gave: the name and version it declares. */
type PluginIdentity = { readonly name: string | undefined; readonly version: string | undefined };

/** `loadPlugin`, or what a test puts in its place. */
type PluginLoader = (module: string, home: string, installed?: string | undefined) => Promise<unknown>;

/** One configured plugin as `plugin list` prints it, with the key `config.json` files it under. */
async function pluginRows(
  home: string,
  plugins: OperadConfig["plugins"],
  loaded?: Map<string, PluginIdentity | null>,
  load: PluginLoader = loadPlugin,
  standIns: Readonly<Record<string, string>> = standInPlugins(),
): Promise<(PluginInfo & { readonly key: string })[]> {
  const rows: (PluginInfo & { readonly key: string })[] = [];
  for (const entry of plugins) {
    let identity: PluginIdentity | null | undefined;
    // An entry the load skips is not loaded here either, and nothing is cached
    // for it: its package may arrive while `serve` runs.
    const skipped = skippedPluginNote(home, entry.module, standIns);
    if (entry.enabled && skipped === undefined) {
      // `serve` passes a cache: loading a path plugin again imports a new copy
      // of it each time, which a long-running process must not do per request.
      // A failed load is cached too, as null, so a broken file is not imported
      // again on every list.
      identity = loaded?.get(entry.module);
      if (identity === undefined) {
        try {
          const standIn = standInModule(home, entry.module, standIns);
          const definition = await load(standIn ?? entry.module, home, installedPackageFile(home, entry.module));
          identity = { name: definitionName(definition), version: definitionVersion(definition) };
          loaded?.set(entry.module, identity);
        } catch {
          identity = null;
          loaded?.set(entry.module, null);
        }
      }
    }
    rows.push({
      key: entry.name ?? entry.module,
      name: identity?.name ?? entry.name ?? entry.module,
      version: identity?.version ?? null,
      enabled: entry.enabled,
      origin: entry.module.startsWith("@operad-io/") && skipped === undefined ? "builtin" : "home",
      ...(entry.enabled && skipped !== undefined ? { description: skipped } : describedBy(entry.module, home)),
    });
  }
  return rows;
}

/** The `description` field of a plugin's row, absent when its package says none. */
function describedBy(module: string, home: string): { readonly description?: string } {
  const description = pluginDescription(module, home);
  return description === undefined ? {} : { description };
}

/**
 * A row, off, for each shipped optional plugin the file does not name: neither
 * `rows` nor a configured module is that plugin.
 */
function offeredRows(
  home: string,
  plugins: OperadConfig["plugins"],
  rows: readonly (PluginInfo & { readonly key: string })[],
): (PluginInfo & { readonly key: string })[] {
  return OPTIONAL_PLUGINS.filter(
    (name) =>
      !rows.some((row) => row.key === name || row.name === name) &&
      !plugins.some((entry) => entry.module === defaultPluginModule(name)),
  ).map((name) => ({
    key: name,
    name,
    version: ENGINE_VERSION,
    enabled: false,
    origin: "builtin",
    ...describedBy(defaultPluginModule(name), home),
  }));
}

async function commandPluginList(context: Context, io: CliIo): Promise<number> {
  if (context.config.plugins.length === 0) {
    io.write("no plugins configured\n");
    return 0;
  }
  for (const row of await pluginRows(context.home, context.config.plugins)) {
    const description = row.description === undefined ? "" : `  ${row.description}`;
    io.write(`${row.name}  ${row.version ?? "-"}  ${row.enabled ? "enabled" : "disabled"}${description}\n`);
  }
  return 0;
}

/**
 * The active runs that would be affected by switching a plugin off: a run of
 * a flow that declares one of the plugin's steps, or is in one now.
 */
async function activeRunsUsingPlugin(
  context: Context,
  name: string,
): Promise<readonly { readonly runId: string; readonly step: string }[]> {
  const prefix = `${name}/`;
  const affected: { runId: string; step: string }[] = [];
  const runs = await context.log.runs({ active: true });
  for (const run of runs) {
    const found = context.registry.flow(run.flow);
    if (found === undefined) continue;
    const state = await readState(context.log, run.runId);
    const uses: string[] = [];
    const effectUse = state.effect?.use;
    if (typeof effectUse === "string" && effectUse.startsWith(prefix)) {
      uses.push(effectUse);
    }
    const effectCheck = state.effect?.check;
    if (typeof effectCheck === "string" && effectCheck.startsWith(prefix)) {
      uses.push(effectCheck);
    }
    for (const step of found.flow.steps) {
      if (step.kind !== "plugin") continue;
      const use = (step.params as { readonly use?: unknown }).use;
      if (typeof use === "string" && use.startsWith(prefix)) {
        uses.push(`${step.id} (${use})`);
      }
    }
    if (uses.length > 0) affected.push({ runId: run.runId, step: uses[0] ?? prefix });
  }
  return affected;
}

/** True when `specifier` resolves from the package at `from`. */
function resolvableFrom(specifier: string, from: string): boolean {
  try {
    Bun.resolveSync(specifier, join(from, "package.json"));
    return true;
  } catch {
    return false;
  }
}

/** What checking one plugin declaration against the configured plugins found. */
interface PluginCheckResult {
  readonly ok: boolean;
  readonly message: string;
}

/** Validates one loaded plugin with the configured plugins, without starting a run. */
async function validateLoadedDefinition(
  context: Context,
  name: string,
  definition: unknown,
): Promise<PluginCheckResult> {
  const configured = await loadConfiguredPlugins({ home: context.home, installOnEnable: INSTALL_ON_ENABLE });
  const others = configured.loaded
    .map((loaded) => loaded.definition)
    .filter((item) => definitionName(item) !== name);
  let registry: PluginRegistry;
  try {
    registry = new PluginRegistry([...others, definition], {
      home: context.home,
      cwd: context.home,
      store: new MemoryPluginStore({ root: join(context.storeRoot, "plugin-check") }),
      settings: {},
      validateSettings: false,
      onLog: () => undefined,
    });
  } catch (error) {
    return { ok: false, message: `${name}: ${messageOf(error)}` };
  }
  if (!registry.names().includes(name)) {
    const refusal = registry.refusals().find((item) => item.plugin === name);
    return { ok: false, message: refusal?.message ?? `${name}: not loaded` };
  }
  return { ok: true, message: `${name}: ok` };
}

/** Validates one loaded plugin with the configured plugins, without starting a run. */
async function checkLoadedDefinition(
  context: Context,
  io: CliIo,
  name: string,
  definition: unknown,
): Promise<number> {
  const checked = await validateLoadedDefinition(context, name, definition);
  io.write(`${checked.message}\n`);
  return checked.ok ? 0 : 1;
}

/** What refuses a plugin change; the command line and `serve` word the same reasons their own way. */
interface PluginRefusals {
  unknown(message: string): Error;
  active(message: string): Error;
}

const COMMAND_REFUSALS: PluginRefusals = {
  unknown: (message) => new ConfigError(message),
  active: (message) => new StateError(message),
};

/** What refuses a plugin `add`; the command line and `serve` word the same reasons their own way. */
interface PluginAddRefusals {
  invalid(message: string): Error;
  refused(message: string): Error;
}

const COMMAND_ADD_REFUSALS: PluginAddRefusals = {
  invalid: (message) => new UsageError(message),
  refused: (message) => new ConfigError(message),
};

const HTTP_ADD_REFUSALS: PluginAddRefusals = {
  invalid: (message) => new ViewError("args", message),
  refused: (message) => new ViewError("refused", message),
};

/** An exact npm version: no range, tag or leading v. */
const EXACT_NPM_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Characters npm keeps in a package name; capitals and these were allowed for old packages. */
const NPM_NAME_PART = /^[A-Za-z0-9._~!()*'-]+$/;

function isNpmNamePart(value: string): boolean {
  const lowered = value.toLowerCase();
  return (
    value.length > 0 &&
    value.length <= 214 &&
    NPM_NAME_PART.test(value) &&
    value !== "." &&
    value !== ".." &&
    !value.startsWith("-") &&
    lowered !== "node_modules" &&
    lowered !== "favicon.ico"
  );
}

/** The npm rules a package name follows: one part, or `@scope/name`. */
function isNpmPackageName(name: string): boolean {
  if (name.length === 0 || name.length > 214) return false;
  const scoped = name.startsWith("@");
  const parts = (scoped ? name.slice(1) : name).split("/");
  if (scoped ? parts.length !== 2 : parts.length !== 1) return false;
  return parts.every(isNpmNamePart);
}

/** Splits `<package>[@version]`, refusing a name npm does not allow and a version that is not exact. */
function parsePluginPackageSpec(
  raw: string,
  refusals: PluginAddRefusals,
): { readonly name: string; readonly version?: string | undefined } {
  const at = raw.startsWith("@") ? raw.indexOf("@", 1) : raw.indexOf("@");
  const name = at > 0 ? raw.slice(0, at) : raw;
  const version = at > 0 ? raw.slice(at + 1) : undefined;
  if (!isNpmPackageName(name)) {
    throw refusals.invalid(`"${raw}": not a valid npm package name`);
  }
  if (version !== undefined && !EXACT_NPM_VERSION.test(version)) {
    throw refusals.invalid(
      `"${raw}": not an exact version; name a version like 1.2.3, or leave it out for the latest`,
    );
  }
  return {
    name,
    ...(version === undefined ? {} : { version }),
  };
}

function withInstallScriptHint(message: string, hasInstallScript: boolean): string {
  return hasInstallScript
    ? `${message}; its package declares an install script, and installing runs none of the package scripts, so a package that needs one cannot be added`
    : message;
}

/** What `plugin add` installed and the name the plugin declares. */
interface AddedPlugin {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly declaredName: string;
  readonly declaredVersion: string;
}

/** Installs one npm package, checks it, and adds it to `config.json` turned off. */
async function addPlugin(
  context: Context,
  spec: string,
  refusals: PluginAddRefusals,
  run?: InstallRunner,
  watching: {
    readonly onProgress?: ((line: string) => void) | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<AddedPlugin> {
  const parsed = parsePluginPackageSpec(spec, refusals);
  // Asked before the install, which is what ends the lack.
  const wasLacking = skippedPluginNote(context.home, parsed.name, standInPlugins()) !== undefined;
  let added: AddedPackage;
  try {
    added = await addPackage({
      home: context.home,
      specifier: parsed.name,
      ...(parsed.version === undefined ? {} : { version: parsed.version }),
      ...(run === undefined ? {} : { run }),
      ...watching,
    });
  } catch (error) {
    throw refusals.refused(`${parsed.name}: ${messageOf(error)}`);
  }

  try {
    let definition: unknown;
    try {
      definition = await loadPlugin(added.file, context.home, added.file);
    } catch (error) {
      throw refusals.refused(
        withInstallScriptHint(
          `${parsed.name}: not an operad plugin: ${messageOf(error)}`,
          added.hasInstallScript,
        ),
      );
    }
    if (!isRecord(definition) || definition.operadPlugin !== OPERAD_PLUGIN_VERSION) {
      throw refusals.refused(
        withInstallScriptHint(
          `${parsed.name}: not an operad plugin: its default export declares no operadPlugin`,
          added.hasInstallScript,
        ),
      );
    }
    const declaredName = definitionName(definition);
    if (declaredName === undefined) {
      throw refusals.refused(
        withInstallScriptHint(
          `${parsed.name}: not an operad plugin: its declaration has no name`,
          added.hasInstallScript,
        ),
      );
    }

    const fresh = await readConfig(context.home);
    const configured = new Set(
      fresh.plugins
        .map((entry) => entry.name)
        .filter((name): name is string => name !== undefined),
    );
    // An entry, on or off, that a load skips for want of this very package is
    // not a clash: the package is what it lacks.
    const lacking = wasLacking
      ? fresh.plugins.find((entry) => entry.name === declaredName && entry.module === added.name)
      : undefined;
    if (
      lacking === undefined &&
      (configured.has(declaredName) || context.registry.names().includes(declaredName))
    ) {
      throw refusals.refused(
        `plugin "${declaredName}": already configured; the package's declared plugin name clashes with it`,
      );
    }

    const checked = await validateLoadedDefinition(context, declaredName, definition);
    if (!checked.ok) {
      throw refusals.refused(withInstallScriptHint(checked.message, added.hasInstallScript));
    }

    if (lacking === undefined) {
      await addPluginEntry(context.home, declaredName, added.name);
    } else {
      // Off like any added plugin. The file has to change here: a running
      // `serve` does not watch the home's project, and reloads on this.
      await setPluginEnabled(context.home, declaredName, false);
    }
    return {
      packageName: added.name,
      packageVersion: added.version,
      declaredName,
      declaredVersion: definitionVersion(definition) ?? "",
    };
  } catch (error) {
    return await removeRefusedPackage(context, added, error, refusals, run);
  }
}

/** Takes a package a refused `add` installed back out, and keeps the refusal. */
async function removeRefusedPackage(
  context: Context,
  added: AddedPackage,
  refusal: unknown,
  refusals: PluginAddRefusals,
  run?: InstallRunner,
): Promise<never> {
  try {
    await removePackage({
      home: context.home,
      name: added.name,
      ...(added.previousVersion === undefined ? {} : { previous: added.previousVersion }),
      ...(run === undefined ? {} : { run }),
    });
  } catch (error) {
    throw refusals.refused(
      `${messageOf(refusal)}; the package stayed in the home's plugin project: ${messageOf(error)}`,
    );
  }
  throw refusal;
}

/** Refuses what `plugin enable` or `plugin disable` refuses, before anything is written or installed. */
async function checkPluginChange(
  context: Context,
  name: string,
  enable: boolean,
  refusals: PluginRefusals,
): Promise<void> {
  const entry = context.config.plugins.find((item) => item.name === name);
  if (entry === undefined && !OPTIONAL_PLUGINS.includes(name)) {
    throw refusals.unknown(`plugins.${name}: no such plugin`);
  }
  if (!enable) {
    const affected = await activeRunsUsingPlugin(context, name);
    if (affected.length > 0) {
      const named = affected.map((run) => `"${run.runId}" (${run.step})`).join(", ");
      throw refusals.active(`cannot disable "${name}": run ${named} is active`);
    }
  }
}

/** Turns one plugin on or off in `config.json`, installing what it needs first. */
async function changePlugin(
  context: Context,
  name: string,
  enable: boolean,
  refusals: PluginRefusals = COMMAND_REFUSALS,
  /** Runs once the change is allowed, before anything is installed or written. */
  beforeWrite?: () => void | Promise<void>,
  options: {
    readonly run?: InstallRunner | undefined;
    readonly onProgress?: ((name: string, line: string) => void) | undefined;
    readonly from?: string | undefined;
    readonly onPackage?: ((specifier: string) => void) | undefined;
    readonly onInstall?: (() => void) | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<readonly string[]> {
  await checkPluginChange(context, name, enable, refusals);
  await beforeWrite?.();
  // Turning an offered plugin off writes the entry, so `serve` does not adopt it later.
  if (!enable && !context.config.plugins.some((item) => item.name === name)) {
    await addOfferedPlugin(context.home, name, false, pluginOffer(context.home));
    return [name];
  }
  const turnedOn: string[] = [];
  if (enable) {
    for (const needed of PLUGIN_NEEDS[name] ?? []) {
      if (context.config.plugins.some((item) => item.name === needed && item.enabled)) continue;
      await changePlugin(context, needed, true, refusals, undefined, options);
      turnedOn.push(needed);
    }
  }
  const entry = context.config.plugins.find((item) => item.name === name);
  if (enable) {
    const target = entry === undefined
      ? { name, module: defaultPluginModule(name), enabled: true, settings: {} }
      : { ...entry, enabled: true };
    await installPluginPackage({
      home: context.home,
      entry: target,
      ...(options.run === undefined ? {} : { run: options.run }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      from: options.from,
      onPackage: options.onPackage,
      onInstall: options.onInstall,
      signal: options.signal,
    });
  }
  // An install that was ended meanwhile turns nothing on.
  options.signal?.throwIfAborted();
  await setPluginEnabled(context.home, name, enable, pluginOffer(context.home));
  return [...turnedOn, name];
}

/**
 * The plugin list and switch `serve` gives its HTTP clients. It reads
 * `config.json` at each call, because the file changes while `serve` runs,
 * and refuses with the command line's reasons. A switch or an install that has
 * a package to install is answered when that starts, and goes on here.
 */
export function pluginAdminFor(
  context: Context,
  load: PluginLoader = loadPlugin,
  installRun?: InstallRunner,
  /** A test replaces where packages resolve from, or what stands in for them. */
  places: {
    readonly from?: string | undefined;
    readonly standIns?: Readonly<Record<string, string>> | undefined;
  } = {},
  /** Holds the installs; `serve` waits for them before a reload and ends them at a stop. */
  installs: PluginInstalls = new PluginInstalls(),
): PluginAdmin & {
  /** Installs a shipped plugin the file does not name and turns it on (ADR 0012 D8). */
  readonly adopt: (name: string) => Promise<void>;
} {
  const loaded = new Map<string, PluginIdentity | null>();
  /** The configured plugins, then the shipped optional ones the file does not name. */
  const rowsNow = async (): Promise<(PluginInfo & { readonly key: string })[]> => {
    const { plugins } = await readConfig(context.home);
    const rows = await pluginRows(context.home, plugins, loaded, load, places.standIns);
    return [...rows, ...offeredRows(context.home, plugins, rows)];
  };
  const publicRow = ({ key: _key, ...row }: PluginInfo & { readonly key: string }): PluginInfo => row;
  // The plugin list already reaches every client; a harness adds its agent's
  // login and its models there, so a client never needs a session to know them.
  const withHarness = async (row: PluginInfo): Promise<PluginInfo> => {
    if (!row.enabled) return row;
    const signedIn = await context.registry.signedInFor(row.name);
    const models = context.registry.loadedModels()[row.name];
    // An agent that is not on the machine can carry no chat (ADR 0022 D14).
    const missing = context.registry.missingAgents().some((item) => item.name === row.name);
    const capabilities = missing ? undefined : context.registry.loadedCapabilities()[row.name];
    return {
      ...row,
      ...(signedIn === undefined ? {} : { signedIn }),
      ...(models === undefined ? {} : { models }),
      ...(capabilities === undefined ? {} : { accessLevels: capabilities.accessLevels ?? [] }),
    };
  };
  /** The rows, with the install line on a plugin that is being installed. */
  const rowsPublic = async (): Promise<PluginInfo[]> =>
    Promise.all(
      (await rowsNow()).map(async ({ key, ...row }) => {
        const answered = await withHarness(row);
        const progress = installs.progressOf(switchKey(key));
        return progress === undefined ? answered : { ...answered, progress };
      }),
    );
  const withGuides = async (): Promise<PluginInfo[]> => {
    const rows = await rowsPublic();
    const guides = await context.registry.setupReader().list();
    return rows.map((row) => {
      const guide = guides.find((item) => item.plugin === row.name);
      if (guide === undefined) return row;
      const title = context.registry.guideTitleOf(row.name);
      return { ...row, guide: true as const, ...(title === undefined ? {} : { guideTitle: title }) };
    });
  };
  return {
    list: withGuides,
    setup: async (name) => {
      const found = await context.registry.setupReader().get(name);
      if (found === undefined) return undefined;
      return { plugin: found.plugin, enabled: found.enabled, missing: found.missing };
    },
    installs: () => installs.list(),
    adopt: async (name) => {
      const failed = async (error: unknown): Promise<void> => {
        if (installs.stopping) return;
        const reason = messageOf(error).replace(/\s+/g, " ").trim();
        await createPluginLogger(context.storeRoot, name, "install").write(`not set up: ${reason}`);
      };
      await installs
        .run({
          key: switchKey(name),
          name,
          later: async (outcome) => {
            if ("error" in outcome) await failed(outcome.error);
          },
          work: async (report) => {
            await installPluginPackage({
              home: context.home,
              entry: { name, module: defaultPluginModule(name), enabled: true, settings: {} },
              ...(installRun === undefined ? {} : { run: installRun }),
              from: places.from,
              onPackage: report.package,
              onInstall: report.started,
              onProgress: (_plugin, line) => report.progress(line),
              signal: report.signal,
            });
            report.signal.throwIfAborted();
            // A person's own entry, written meanwhile, stands.
            await addOfferedPlugin(context.home, name, true, pluginOffer(context.home));
            const row = (await rowsNow()).find((item) => item.key === name);
            if (row === undefined) throw new ViewError("not-found", `plugins.${name}: no such plugin`);
            return publicRow(row);
          },
        })
        .catch(failed);
    },
    install: async (specifier, options) => {
      if (!options.confirmed) {
        throw new ViewError(
          "confirm",
          `installing "${specifier}" writes config.json; send "confirmed": true to install it`,
        );
      }
      // A name npm does not allow is refused now, before anything starts.
      parsePluginPackageSpec(specifier, HTTP_ADD_REFUSALS);
      const answer = await installs.run({
        key: `add:${specifier}`,
        later: options.onLater,
        // No row names the package, so only the install says it succeeded.
        handOnSuccess: true,
        work: async (report) => {
          report.package(specifier);
          report.started();
          const added = await addPlugin(context, specifier, HTTP_ADD_REFUSALS, installRun, {
            onProgress: report.progress,
            signal: report.signal,
          });
          const row = (await rowsNow()).find((item) => item.key === added.declaredName);
          if (row === undefined) {
            throw new ViewError("not-found", `plugins.${added.declaredName}: no such plugin`);
          }
          // A new install is off and not in the registry yet, so it has no login to report.
          return publicRow(row);
        },
      });
      return answer;
    },
    set: async (name, enabled, options) => {
      const fresh: Context = { ...context, config: await readConfig(context.home) };
      // The list names a plugin by what it declares, and the file may key it
      // differently; either name finds the entry.
      const before = await rowsNow();
      const target = before.find((row) => row.key === name) ?? before.find((row) => row.name === name);
      const key = target?.key ?? name;
      const refusals: PluginRefusals = {
        unknown: (message) => new ViewError("not-found", message),
        active: (message) => new ViewError("unavailable", message),
      };
      const confirmOff = (): void => {
        // Turning a plugin off takes its commands, actions and automatic work
        // away for every client at the next load, so a client says it meant it.
        if (!options.confirmed) {
          throw new ViewError(
            "confirm",
            `turning off "${name}" removes its commands, actions and automatic work at the next load; send "confirmed": true to turn it off`,
          );
        }
      };
      /** Ends an install that would turn the plugin on after it was turned off. */
      const endInstall = (): Promise<void> =>
        installs.cancel(
          switchKey(key),
          new ViewError("unavailable", `"${name}" was turned off while it was being installed`),
        );
      const change = async (report?: InstallReport): Promise<PluginInfo> => {
        await changePlugin(
          fresh,
          key,
          enabled,
          refusals,
          async () => {
            if (enabled) return;
            confirmOff();
            await endInstall();
          },
          {
            ...(installRun === undefined ? {} : { run: installRun }),
            from: places.from,
            ...(report === undefined
              ? {}
              : {
                  onPackage: report.package,
                  onInstall: report.started,
                  onProgress: (_plugin: string, line: string) => report.progress(line),
                  signal: report.signal,
                }),
          },
        );
        const row = (await rowsNow()).find((item) => item.key === key);
        if (row === undefined) throw new ViewError("not-found", `plugins.${name}: no such plugin`);
        return withHarness(publicRow(row));
      };
      if (!enabled) {
        // A shipped plugin the file does not name yet has nothing to write.
        const unwritten =
          target !== undefined &&
          installs.running(switchKey(key)) &&
          !fresh.config.plugins.some((entry) => entry.name === key)
            ? target
            : undefined;
        if (unwritten !== undefined) {
          confirmOff();
          await endInstall();
          // `serve` would turn this one on again, so the switch off is written.
          if (key === ADOPTED_AGENT && commandPresent(key)) {
            await addOfferedPlugin(context.home, key, false, pluginOffer(context.home));
          }
        }
        const plugin = unwritten === undefined ? await change() : publicRow(unwritten);
        installs.forget(switchKey(key));
        return { plugin };
      }
      const answer = await installs.run({
        key: switchKey(key),
        name: target?.name ?? key,
        later: options.onLater,
        work: change,
      });
      if (answer.install === undefined) return answer;
      const row = (await rowsPublic()).find((item) => item.name === answer.install.name);
      return { install: answer.install, ...(row === undefined ? {} : { plugin: row }) };
    },
  };
}

/** The key the install of turning one plugin on is held under; `key` is its name in `config.json`. */
function switchKey(key: string): string {
  return `switch:${key}`;
}

/**
 * What the home holds for one install of `specifier`: the entries in
 * `config.json` it is for, and the version of the package when it is there.
 */
async function installHomeState(home: string, key: string, specifier: string): Promise<string> {
  const at = specifier.lastIndexOf("@");
  const name = at > 0 ? specifier.slice(0, at) : specifier;
  const entries = (await readConfig(home)).plugins.filter(
    (entry) => switchKey(entry.name ?? entry.module) === key || entry.module === name,
  );
  return JSON.stringify([entries, installedPackageVersion(home, name) ?? null]);
}

async function commandPluginAdmin(
  context: Context,
  io: CliIo,
  argv: readonly string[],
  installRun?: InstallRunner,
): Promise<number> {
  const sub = argv[0];
  if (sub === "list") {
    if (argv.length > 1) throw new UsageError("plugin list takes no arguments");
    return commandPluginList(context, io);
  }
  if (sub === "add") {
    const spec = argv[1];
    if (spec === undefined) throw new UsageError("plugin add needs an npm package");
    if (argv.length > 2) throw new UsageError("plugin add takes one npm package");
    const added = await addPlugin(context, spec, COMMAND_ADD_REFUSALS, installRun);
    const version = added.declaredVersion.length === 0 ? "" : ` ${added.declaredVersion}`;
    io.write(
      `installed ${added.packageName}@${added.packageVersion} (plugin ${added.declaredName}${version})\n`,
    );
    io.write(
      `\`operad plugin enable ${added.declaredName}\` turns it on; it stays off until then\n`,
    );
    return 0;
  }
  if (sub === "enable" || sub === "disable") {
    const name = argv[1];
    if (name === undefined) throw new UsageError(`plugin ${sub} needs a plugin name`);
    if (argv.length > 2) throw new UsageError(`plugin ${sub} takes one plugin name`);
    const changed = await changePlugin(context, name, sub === "enable", COMMAND_REFUSALS, undefined, {
      ...(installRun === undefined ? {} : { run: installRun }),
      onProgress: (plugin, line) => io.write(`${plugin}: ${line}\n`),
    });
    for (const plugin of changed) io.write(`${plugin}: ${sub === "enable" ? "enabled" : "disabled"}\n`);
    return 0;
  }
  if (sub === "check") {
    const asked = argv[1];
    if (asked === undefined) throw new UsageError("plugin check needs a path");
    if (argv.length > 2) throw new UsageError("plugin check takes one path");
    const configured = context.config.plugins.find((item) => item.name === asked);
    const module =
      configured?.module ??
      (OPTIONAL_PLUGINS.includes(asked) ? defaultPluginModule(asked) : undefined);
    if (module !== undefined) {
      const note = skippedPluginNote(context.home, module, standInPlugins());
      if (note !== undefined) {
        io.write(`${note}\n`);
        return 1;
      }
      const installed = installedPackageFile(context.home, module);
      if (
        installed === undefined &&
        !(runningFromWorkspace() && resolvableFrom(module, import.meta.dir))
      ) {
        io.write(`${asked}: not installed; run \`operad plugin enable ${asked}\` to install it\n`);
        return 1;
      }
      const source = installed !== undefined && !runningFromWorkspace() ? installed : module;
      const definition = await loadPlugin(source, context.home, installed);
      return await checkLoadedDefinition(context, io, definitionName(definition) ?? module, definition);
    }
    const definition = await loadPlugin(asked, context.home);
    return await checkLoadedDefinition(context, io, definitionName(definition) ?? asked, definition);
  }
  throw new UsageError("plugin needs list, enable, disable or check");
}

/** Reads a secret without echo in a terminal, or the first line of stdin. */
async function readSecretValue(io: CliIo): Promise<string> {
  if (io.readLine !== undefined) {
    const line = await io.readLine("secret value: ");
    if (line === undefined) throw new UsageError("secret set: no value was read");
    return line.replace(/\r?\n$/, "");
  }
  if (!isatty(0)) {
    const text = await Bun.stdin.text();
    const line = text.split(/\r?\n/, 1)[0];
    if (line === undefined) throw new UsageError("secret set: no value was read");
    return line;
  }
  // As in readLine, a caller that injected its io and wants a secret prompt
  // supplies readLine; only the real command reads the process streams.
  if (io !== STDIO) throw new UsageError("secret set: no value was read");
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: true,
  });
  const muted = rl as unknown as { _writeToOutput?: (text: string) => void };
  muted._writeToOutput = () => undefined;
  writeStream(2, "secret value: ");
  try {
    return (await rl.question("")).replace(/\r?\n$/, "");
  } finally {
    rl.close();
    writeStream(2, "\n");
  }
}

async function commandSecret(
  home: string,
  io: CliIo,
  argv: readonly string[],
): Promise<number> {
  const sub = argv[0];
  if (sub === "set") {
    const plugin = argv[1];
    const name = argv[2];
    if (plugin === undefined || name === undefined) {
      throw new UsageError("secret set needs a plugin and a secret name");
    }
    if (argv.length > 3) throw new UsageError("secret set takes a plugin and a name");
    const value = await readSecretValue(io);
    await new FileSecretStore({ home, plugin }).set(name, value);
    io.write(`secret "${name}" set for plugin "${plugin}"\n`);
    return 0;
  }
  if (sub === "list") {
    const plugin = argv[1];
    if (plugin === undefined) throw new UsageError("secret list needs a plugin");
    if (argv.length > 2) throw new UsageError("secret list takes one plugin");
    const names = await new FileSecretStore({ home, plugin }).names();
    if (names.length === 0) {
      io.write(`no secrets for plugin "${plugin}"\n`);
    } else {
      for (const name of names) io.write(`${name}\n`);
    }
    return 0;
  }
  if (sub === "delete") {
    const plugin = argv[1];
    const name = argv[2];
    if (plugin === undefined || name === undefined) {
      throw new UsageError("secret delete needs a plugin and a secret name");
    }
    if (argv.length > 3) throw new UsageError("secret delete takes a plugin and a name");
    await new FileSecretStore({ home, plugin }).delete(name);
    io.write(`secret "${name}" deleted for plugin "${plugin}"\n`);
    return 0;
  }
  throw new UsageError("secret needs set, list or delete");
}

function settingsCell(value: unknown): string {
  return value === undefined ? "-" : JSON.stringify(value);
}

/** `operad settings` and `operad settings set`: the views' two settings calls. */
async function commandSettings(
  home: string,
  io: CliIo,
  args: readonly string[],
): Promise<number> {
  const repoFlag = takeValueFlag(args, "--repo");
  const jsonFlag = splitFlag(repoFlag.args, "--json");
  const yesFlag = splitFlag(jsonFlag.args, "--yes");
  const rest = yesFlag.args;
  const setting = rest[0] === "set";
  const context = await openContext(home, io);
  try {
    if (!setting) {
      if (rest.length > 0) throw new UsageError("settings takes no arguments");
      if (yesFlag.present) throw new UsageError("settings does not take --yes");
      const settings = [
        ...(await context.views.settings(repoFlag.value)),
      ];
      try {
        settings.push(...workerTimeSettings(await listWorkerTimeLimits(context, repoFlag.value)));
      } catch {
        // A store or plugin that stops the worker lookup must not hide the
        // settings a person asked for; doctor reports what is wrong there.
      }
      if (jsonFlag.present) {
        io.write(`${JSON.stringify(settings, null, 2)}\n`);
        return 0;
      }
      if (settings.length === 0) {
        io.write("no settings\n");
        return 0;
      }
      for (const item of settings) {
        const marks = [
          item.editable ? "editable" : "read-only",
          ...(item.confirm ? ["confirm"] : []),
        ].join(",");
        io.write(
          [
            item.scope,
            item.name,
            settingsCell(item.value),
            `default ${settingsCell(item.default)}`,
            marks,
            ...(item.title === undefined ? [] : [item.title]),
            ...(item.description === undefined ? [] : [item.description]),
          ].join("  ") + "\n",
        );
      }
      return 0;
    }
    const [, name, raw, ...extra] = rest;
    if (name === undefined || raw === undefined) {
      throw new UsageError("settings set needs a name and a value");
    }
    if (extra.length > 0) throw new UsageError("settings set takes a name and one value");
    if (jsonFlag.present) throw new UsageError("settings set does not take --json");
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    try {
      const changed = await context.views.set(name, value, {
        ...(repoFlag.value === undefined ? {} : { scope: repoFlag.value }),
        confirmed: yesFlag.present,
      });
      io.write(
        `${changed.name} = ${settingsCell(changed.value)}${
          changed.scope === "global" ? "" : ` (${changed.scope})`
        }\n`,
      );
      return 0;
    } catch (error) {
      if (error instanceof ViewError && error.kind === "confirm") {
        throw new ViewError("confirm", `${error.message}; pass --yes to change it`);
      }
      throw error;
    }
  } finally {
    context.views.close();
    await context.log.close();
  }
}

async function commandHttp(
  home: string,
  io: CliIo,
  argv: readonly string[],
): Promise<number> {
  if (argv.length !== 2 || argv[0] !== "token" || argv[1] !== "rotate") {
    throw new UsageError("http needs `token rotate`");
  }
  await rotateHttpToken(home);
  io.write("http token rotated\n");
  return 0;
}

/** The `--url` a person named, as the base URL it spells. */
function givenBaseUrl(given: string): string {
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new UsageError("--url must be an http or https URL");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new UsageError("--url must be an http or https URL without credentials or a query");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The base URL of the first address of `http.listen` a phone can reach. */
function lanBaseUrl(
  config: OperadConfig,
  interfaces: NetworkInterfaceList | undefined,
): string {
  validateListenAddresses(config.http.listen);
  const reachable = config.http.listen.filter(
    (entry) => listenAddressKind(entry) !== "loopback",
  );
  if (reachable.length === 0) {
    throw new UsageError(
      "http.listen has only loopback addresses, which a phone cannot reach; add one or pass --url",
    );
  }
  const { present, missing } = splitListenAddresses(reachable, interfaces);
  const address = present[0];
  if (address === undefined) {
    const verb = missing.length === 1 ? "is" : "are";
    throw new UsageError(
      `${missing.join(", ")} ${verb} not on this machine now, so a phone cannot reach it; connect that network or pass --url`,
    );
  }
  if (config.http.port === 0) {
    throw new UsageError('http.port is 0; set a port in config.json or pass --url');
  }
  const host = address.includes(":") ? `[${address}]` : address;
  return `http://${host}:${config.http.port}`;
}

/** What `pair` prints: the URL the code carries, and the LAN address beside it. */
interface PairUrls {
  readonly url: string;
  readonly lan?: string | undefined;
}

/**
 * The URLs `pair` offers. `--url` wins. Otherwise a running tailnet node's URL
 * is the one the code carries, but only once it is an `https` one: with HTTPS
 * off on the tailnet the node's name is plain `http`, which the app cannot use,
 * so the LAN address stays the URL. When the node's URL is used, the LAN
 * address is named beside it; without a usable tailnet URL the LAN address is
 * the URL, as before.
 */
function pairUrls(
  config: OperadConfig,
  given: string | undefined,
  interfaces: NetworkInterfaceList | undefined,
  tailnet: string | undefined,
): PairUrls {
  if (!config.http.enabled) {
    throw new UsageError('pair needs "http.enabled" in config.json');
  }
  if (given !== undefined) return { url: givenBaseUrl(given) };
  let lan: string | undefined;
  let refusal: UsageError | undefined;
  try {
    lan = lanBaseUrl(config, interfaces);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    refusal = error;
  }
  const usable = tailnet?.startsWith("https://") === true ? tailnet : undefined;
  if (usable !== undefined) {
    return lan === undefined ? { url: usable } : { url: usable, lan };
  }
  if (lan === undefined) throw refusal;
  return { url: lan };
}

async function commandPair(
  home: string,
  io: CliIo,
  argv: readonly string[],
  terminal: boolean,
  interfaces: NetworkInterfaceList | undefined,
): Promise<number> {
  let given: string | undefined;
  let showToken = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--show-token") {
      showToken = true;
    } else if (arg === "--url") {
      given = argv[index + 1];
      index += 1;
      if (given === undefined) throw new UsageError("--url needs a value");
    } else if (arg.startsWith("--url=")) {
      given = arg.slice("--url=".length);
    } else {
      throw new UsageError(`pair: unknown argument "${arg}"`);
    }
  }
  if (!terminal && !showToken) {
    throw new UsageError(
      "pair prints the token and needs a terminal; pass --show-token to print it anyway",
    );
  }
  const config = await readConfig(home);
  const urls = pairUrls(
    config,
    given,
    interfaces,
    given === undefined ? tailnetUrlFor(home) : undefined,
  );
  const { token } = await ensureHttpToken(home);
  const link = pairLink(urls.url, token);

  io.write(`url ${urls.url}\n`);
  if (urls.lan !== undefined) io.write(`lan ${urls.lan}\n`);
  io.write(`token ${token}\n`);
  if (!terminal) {
    io.write(`link ${link}\n`);
    return 0;
  }
  try {
    io.write(`\nScan this in the operad app:\n\n${renderQr(encodeQr(link))}`);
  } catch (error) {
    if (!(error instanceof QrTooLongError)) throw error;
    io.write("\nThe link is too long for a QR code; enter the url and token by hand.\n");
  }
  return 0;
}

/** Where `loadTui` installs from and how a test replaces the install. */
export interface LoadTuiOptions {
  /** A package directory to resolve the workspace copy from; defaults to the CLI. */
  readonly from?: string | undefined;
  /** A test replaces the install command. */
  readonly run?: InstallRunner | undefined;
}

/**
 * The terminal client: the workspace's own copy in a checkout, otherwise the
 * copy installed into the home's Bun project. The client's UI library is a
 * third-party package, so the CLI does not depend on it; its install keeps the
 * optional packages the UI library needs.
 */
export async function loadTui(home: string, options: LoadTuiOptions = {}): Promise<TuiRunner> {
  const installed = await ensureInstalledPackage({
    home,
    specifier: "@operad-io/tui",
    version: ENGINE_VERSION,
    from: options.from ?? import.meta.dir,
    ...(options.run === undefined ? {} : { run: options.run }),
  });
  // A string variable keeps the type checker from requiring the package,
  // which the CLI deliberately does not depend on.
  const entry: string = "@operad-io/tui/app";
  const loaded = (
    installed === undefined
      ? await import(entry)
      : await import(pathToFileURL(installed).href)
  ) as { readonly runTui: TuiRunner };
  return loaded.runTui;
}

/**
 * The folder the person started operad in, when it says something: not their
 * home directory, and neither the operad home nor a folder in it.
 */
function startedFolder(cwd: string | undefined, userHome: string | undefined, home: string): string | undefined {
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  let folder: string;
  try {
    folder = real(cwd ?? process.cwd());
  } catch {
    // The shell's folder was removed: there is nothing to tell.
    return undefined;
  }
  if (folder === real(userHome ?? process.env.HOME ?? homedir())) return undefined;
  const own = real(home);
  return folder === own || folder.startsWith(`${own}${sep}`) ? undefined : folder;
}

/** `operad tui [--url <url>] [--token <token>] [--no-start] [--theme <name>]`. */
async function commandTui(
  home: string,
  io: CliIo,
  argv: readonly string[],
  tty: boolean,
  injected: TuiRunner | undefined,
  bare: Pick<TuiCommand, "startChat" | "startedIn"> = {},
): Promise<number> {
  let url: string | undefined;
  let token: string | undefined;
  let noStart = false;
  let theme: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--no-start") {
      noStart = true;
    } else if (arg === "--url" || arg === "--token" || arg === "--theme") {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      if (arg === "--url") url = value;
      else if (arg === "--theme") theme = value;
      else token = value;
      index += 1;
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg.startsWith("--token=")) {
      token = arg.slice("--token=".length);
    } else if (arg.startsWith("--theme=")) {
      theme = arg.slice("--theme=".length);
    } else {
      throw new UsageError(`tui: unknown argument "${arg}"`);
    }
  }
  if (injected === undefined && !tty) {
    throw new UsageError("tui needs a terminal");
  }
  const runner: TuiRunner =
    injected ??
    (async (command) => {
      const runTui = await loadTui(home);
      return await runTui(command);
    });
  return await runner({
    home,
    ...(url === undefined ? {} : { url }),
    ...(token === undefined ? {} : { token }),
    ...(noStart ? { noStart } : {}),
    ...(theme === undefined ? {} : { theme }),
    ...(bare.startChat === undefined ? {} : { startChat: bare.startChat }),
    ...(bare.startedIn === undefined ? {} : { startedIn: bare.startedIn }),
    serveEntry: CLI_ENTRY,
    write: (line) => io.write(`${line}\n`),
    onError: (message) => {
      io.error(`operad: ${message}\n`);
    },
    onLog: (message) => io.error(`${message}\n`),
  });
}

async function commandPlugin(
  context: Context,
  io: CliIo,
  argv: readonly string[],
): Promise<boolean> {
  const input = context.registry.commandTakesStdin(argv)
    ? await io.readInput?.()
    : undefined;
  const run = await context.registry.runCommand(argv, {
    cwd: context.cwd,
    input,
  });
  if (run === undefined) return false;
  printValue(io, run.value);
  return true;
}

/**
 * The `operad` command. Returns the exit code; the caller sets it and exits.
 * 0 ok, 1 error, 2 usage, 3 state does not allow it, 4 a lock is held.
 */
export async function main(
  args: readonly string[],
  options: MainOptions = {},
): Promise<number> {
  const io = options.io ?? STDIO;
  const home = options.home ?? defaultOperadHome();
  const tty = options.isTTY ?? (isatty(1) && isatty(0));
  const command = args[0];
  // Before anything looks for an agent, here or in a process this one starts.
  addAgentFolders();

  try {
    if (command === "--version" || command === "-V") {
      io.write(`operad ${ENGINE_VERSION}\n`);
      return 0;
    }
    if (command === undefined) {
      const ensured = await ensureHomeConfig(
        home,
        (made) => {
          io.write(`${made.created ? "created" : "using"} ${made.path}\n`);
          if (made.created && made.noAgent) {
            io.write(
              "no agent found on PATH: installing operad's own pi for this home (it needs the network once)\n",
            );
          }
        },
        {
          ...(options.pluginInstall === undefined ? {} : { run: options.pluginInstall }),
          onProgress: (name, line) => io.write(`${name}: ${line}\n`),
          // The person's other agent, or the old copy, works meanwhile.
          leavePiToServe: true,
        },
      );
      const startChat = ensured.config.plugins.some(
        (entry) => entry.name === "bot" && entry.enabled,
      )
        ? "bot:default"
        : undefined;
      const startedIn = startedFolder(options.cwd, options.userHome, home);
      return await commandTui(home, io, [], tty, options.tui, {
        ...(startChat === undefined ? {} : { startChat }),
        ...(startedIn === undefined ? {} : { startedIn }),
      });
    }
    if (command === "help" || command === "--help") {
      io.write(HELP);
      return 0;
    }

    if (command === "doctor") {
      return await commandDoctor(home, io, args.slice(1), options.doctor);
    }

    if (command === "init") {
      return await commandInit(home, io, options.pluginInstall);
    }

    if (command === "mcp") {
      let claudeChannel = false;
      let types: string[] | undefined;
      let repos: string[] | undefined;
      const rest = args.slice(1);
      for (let index = 0; index < rest.length; index += 1) {
        const arg = rest[index] ?? "";
        if (arg === "--claude-channel") {
          claudeChannel = true;
          continue;
        }
        if (arg === "--types" || arg.startsWith("--types=")) {
          const value =
            arg === "--types" ? rest[index + 1] : arg.slice("--types=".length);
          if (value === undefined || value.startsWith("--")) {
            throw new UsageError("mcp --types needs a comma-separated list of object types");
          }
          if (arg === "--types") index += 1;
          const names = value
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name.length > 0);
          if (names.length === 0) {
            throw new UsageError("mcp --types needs at least one object type");
          }
          types = [...new Set([...(types ?? []), ...names])];
          continue;
        }
        if (arg === "--repos" || arg.startsWith("--repos=")) {
          const value =
            arg === "--repos" ? rest[index + 1] : arg.slice("--repos=".length);
          if (value === undefined || value.startsWith("--")) {
            throw new UsageError("mcp --repos needs a comma-separated list of repositories");
          }
          if (arg === "--repos") index += 1;
          const names = value
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name.length > 0);
          if (names.length === 0) {
            throw new UsageError("mcp --repos needs at least one repository");
          }
          repos = [...new Set([...(repos ?? []), ...names])];
          continue;
        }
        throw new UsageError(`mcp does not take "${arg}"`);
      }
      try {
        await runMcpServer({
          home,
          cwd: process.cwd(),
          write: (text) => io.write(text),
          error: (text) => io.error(text),
          installOnEnable: INSTALL_ON_ENABLE,
          optional: pluginOffer(home).optional,
          standIns: standInPlugins(),
          ...(claudeChannel ? { claudeChannel: true } : {}),
          ...(types === undefined ? {} : { types }),
          ...(repos === undefined ? {} : { repos }),
        });
      } catch (error) {
        if (error instanceof ChannelTypeError || error instanceof ChannelRepoError) {
          throw new UsageError(error.message);
        }
        throw error;
      }
      return 0;
    }

    if (command === "secret") {
      return await commandSecret(home, io, args.slice(1));
    }

    if (command === "settings") {
      return await commandSettings(home, io, args.slice(1));
    }

    if (command === "http") {
      return await commandHttp(home, io, args.slice(1));
    }

    if (command === "pair") {
      return await commandPair(
        home,
        io,
        args.slice(1),
        options.isTTY ?? isatty(1),
        options.interfaces,
      );
    }

    if (command === "tui") {
      return await commandTui(home, io, args.slice(1), tty, options.tui);
    }

    if (command === "plugin") {
      const context = await openContext(home, io);
      try {
        return await commandPluginAdmin(context, io, args.slice(1), options.pluginInstall);
      } finally {
        context.views.close();
        await context.log.close();
      }
    }

    if (command === "check-load") {
      // What a fresh process would not load, one line each, for a process that
      // wants to know before it gives up the code it runs.
      const context = await openContext(home, { ...io, error: () => undefined });
      try {
        try {
          await loadTriggerRules({
            home,
            registry: context.registry,
            onLog: (message) => context.problems.push(message),
          });
        } catch (error) {
          context.problems.push(messageOf(error));
        }
        for (const line of context.problems) io.write(`${line.replace(/\n/g, " ")}\n`);
      } finally {
        context.views.close();
        await context.log.close();
      }
      return 0;
    }

    if (command === "run-internal") {
      const context = await openContext(home, io, {
        trackCode: true,
        follow: true,
      });
      try {
        await commandRunInternal(context, io, args.slice(1));
      } finally {
        context.views.close();
        await context.log.close();
      }
      return 0;
    }

    if (command === "serve" && args[1] === "stop") {
      let timeoutSecs = DEFAULT_STOP_TIMEOUT_SECS;
      const rest = args.slice(2);
      for (let index = 0; index < rest.length; index += 1) {
        const arg = rest[index] ?? "";
        if (arg === "--timeout" || arg.startsWith("--timeout=")) {
          const value =
            arg === "--timeout" ? rest[index + 1] : arg.slice("--timeout=".length);
          if (value === undefined) throw new UsageError("serve stop --timeout needs a value");
          if (arg === "--timeout") index += 1;
          try {
            timeoutSecs = parseStopTimeout(value);
          } catch (error) {
            throw new UsageError(messageOf(error));
          }
          continue;
        }
        throw new UsageError(`serve stop does not take "${arg}"`);
      }
      await serveStop({ home, timeoutSecs, write: (text) => io.write(text) });
      return 0;
    }

    if (command === "serve") {
      if (args.length > 1) throw new UsageError("serve takes no arguments");
      const serveRuntime = options.serveRuntime ?? realServeRuntime();
      // The pipe is listened on before the lock or the supervisor's record: a
      // pid is a live serve exactly when its pipe answers (ADR 0041 D11). A
      // process that cannot listen does not start, and every return closes it.
      const presence = await serveRuntime.listen(home);
      try {
      // The home lock comes first, before the store, the plugins or the port:
      // a second serve fails here, with exit 4, and touches nothing. The lock
      // is handed to `serve`, so there is no check and then act.
      const { supervised, replaces, retryBind } = serveStartFlags();
      // What this process loaded when it first served: a serve restored here runs that code.
      const snapshotOf = serveSnapshots();
      const runChecked = async (
        isSupervised: boolean,
        retryBind: boolean,
        restored: boolean,
      ): Promise<"stopped" | "reload"> => {
        const lock = acquireLock(serveLockPath(home));
        // `serve stop` reaches the supervisor too, so it can stop a reload that is in flight.
        if (isSupervised) recordSupervisor(home);
        // Held across a reload's wait for the stores, so a busy write that
        // work of the old context left running is never unguarded.
        const unguard = guardBackgroundBusy({
          home,
          log: (message) => io.error(`${message}\n`),
        });
        try {
          // serve answers clients that are in no directory: a bare id must not
          // be scoped to the repository serve happened to start in, so its
          // views resolve ids from the home, outside every repository.
          // A store another process holds is waited for again, not a reason to
          // end: this is also how new code starts after a reload.
          serveStage("opening the stores");
          const opened = await retryWhileBusy(
            "opening the stores",
            () =>
              openContext(home, io, {
                viewsCwd: home,
                trackCode: true,
                follow: true,
              }),
            { log: (message) => io.error(`${message}\n`) },
          );
          const context =
            opened.code === undefined
              ? opened
              : { ...opened, code: snapshotOf(opened.code, restored) };
          let outcome: "stopped" | "reload";
          try {
            outcome = await commandServe(
              context,
              io,
              lock,
              isSupervised,
              retryBind,
              options.pluginInstall,
              serveRuntime,
            );
          } finally {
            await closeServeContext(context, closePluginStore);
          }
          return outcome;
        } finally {
          unguard();
          lock.release();
        }
      };
      const startReplacement = (): void => startServeReplacement(serveRuntime);
      const runOnce = async (
        isSupervised: boolean,
        retryBind: boolean,
        restored = false,
      ): Promise<"stopped" | "reload"> => {
        try {
          return await runChecked(isSupervised, retryBind, restored);
        } catch (error) {
          // The lock is released by now; see leaveStuck.
          if (!(error instanceof HandOverStuck)) throw error;
          return leaveStuck(error, {
            supervised: isSupervised,
            log: (message) => io.error(message),
            exit: (code) => process.exit(code),
            startReplacement,
          });
        }
      };
      let result: "stopped" | "reload";
      try {
        result = await runOnce(supervised, retryBind);
      } catch (error) {
        if (error instanceof BindFailed) {
          if (supervised) {
            // One line, then the process that started the serve serves again.
            io.error(
              `reload: the new code could not listen (${error.message}); the old code tries every address again\n`,
            );
            return BIND_FAILED_EXIT;
          }
          if (replaces) {
            // There is no supervisor to restore the old code: try once more in
            // a new process rather than leave the home with no serve.
            io.error(
              `reload: the new code could not listen (${error.message}); starting another serve\n`,
            );
            startReplacement();
            return BIND_FAILED_EXIT;
          }
        }
        throw error;
      }
      // The home lock and the port are free; the same command line starts
      // again under the process that was started: a supervised serve hands
      // the restart back with a code, the first one becomes the supervisor.
      if (result === "reload") {
        const supervise = options.supervise ?? superviseServe;
        return supervised
          ? RELOAD_EXIT
          : await supervise(
              () => runOnce(false, true, true),
              (message) => io.error(message),
              { home },
            );
      }
      return 0;
      } finally {
        presence?.close();
      }
    }

    if (command === "trigger") {
      const context = await openContext(home, io);
      try {
        await commandTrigger(context, io, args.slice(1));
      } finally {
        await context.log.close();
      }
      return 0;
    }

    if (
      command === "answer" ||
      command === "pending" ||
      command === "history" ||
      command === "running" ||
      command === "flows" ||
      command === "list" ||
      command === "show"
    ) {
      // `show` accepts `--repo <name>` to say where a bare id lives.
      const showRepo =
        command === "show" ? takeValueFlag(args.slice(1), "--repo") : undefined;
      const context = await openContext(home, io, {
        ...(showRepo?.value === undefined ? {} : { scope: showRepo.value }),
      });
      try {
        if (command === "answer") {
          await commandAnswer(context, io, args.slice(1));
          return 0;
        }
        if (command === "pending") {
          const { args: rest, present } = splitFlag(args.slice(1), "--json");
          if (rest.length > 0) {
            throw new UsageError("pending takes no arguments");
          }
          await commandPending(context, io, present);
          return 0;
        }
        if (command === "history") {
          const { args: rest, present } = splitFlag(args.slice(1), "--json");
          const id = rest[0];
          if (id === undefined) throw new UsageError("history needs a run id");
          if (rest.length > 1) throw new UsageError("history takes one id");
          await commandHistory(context, io, id, present);
          return 0;
        }
        if (command === "running") {
          const { args: rest, present } = splitFlag(args.slice(1), "--json");
          if (rest.length > 0) {
            throw new UsageError("running takes no arguments");
          }
          await commandRunning(context, io, present);
          return 0;
        }
        if (command === "list") {
          let rest = args.slice(1);
          const jsonFlag = splitFlag(rest, "--json");
          rest = jsonFlag.args;
          const whereFlag = takeRepeatedFlag(rest, "--where");
          rest = whereFlag.args;
          const limitFlag = takeValueFlag(rest, "--limit");
          rest = limitFlag.args;
          const cursorFlag = takeValueFlag(rest, "--cursor");
          rest = cursorFlag.args;
          const filterFlag = takeValueFlag(rest, "--filter");
          rest = filterFlag.args;
          const repoFlag = takeValueFlag(rest, "--repo");
          rest = repoFlag.args;
          const parentFlag = takeValueFlag(rest, "--parent");
          rest = parentFlag.args;
          const rootFlag = splitFlag(rest, "--root");
          rest = rootFlag.args;
          const type = rest[0];
          if (type === undefined) throw new UsageError("list needs an object type");
          if (rest.length > 1) throw new UsageError("list takes one object type");
          await commandList(context, io, type, jsonFlag.present, tty, {
            where: whereFlag.values,
            limit: limitFlag.value,
            cursor: cursorFlag.value,
            filter: filterFlag.value,
            repo: repoFlag.value,
            parent: parentFlag.value,
            root: rootFlag.present,
          });
          return 0;
        }
        if (command === "show") {
          await commandShow(context, io, showRepo?.args ?? args.slice(1), tty, options.columns ?? stdoutColumns());
          return 0;
        }
        const { args: rest, present } = splitFlag(args.slice(1), "--json");
        if (rest.length > 0) throw new UsageError("flows takes no arguments");
        commandFlows(context, io, present);
        return 0;
      } finally {
        context.views.close();
        await context.log.close();
      }
    }

    // An action takes `--repo <name>` to say where a bare id lives; a plugin
    // command reads its own `--repo`, so it still gets the arguments whole.
    const actionRepo = takeValueFlag(args, "--repo");
    const context = await openContext(home, io, {
      ...(actionRepo.value === undefined ? {} : { scope: actionRepo.value }),
    });
    try {
      const action = kernelAction(command, context.registry);
      if (action !== undefined) {
        await commandKernelAction(context, io, action, actionRepo.args.slice(1));
        return 0;
      }
      const attempted = splitActionName(command ?? "")?.plugin ?? command ?? "";
      // A shipped optional plugin a home has not turned on is not in the
      // config at all, so its name comes from the distribution's list.
      const enabledInConfig = context.config.plugins.some(
        (entry) => entry.name === attempted && entry.enabled,
      );
      const off =
        !context.registry.names().includes(attempted) &&
        context.registry.resolveCommand(actionRepo.args) === undefined &&
        (context.disabled.includes(attempted) ||
          (OPTIONAL_PLUGINS.includes(attempted) && !enabledInConfig));
      if (off) {
        throw new StateError(
          `plugin "${attempted}" is disabled; turn it on with \`operad plugin enable ${attempted}\``,
        );
      }
      const help = pluginCommandHelp(context.registry, actionRepo.args);
      if (help !== undefined) {
        io.write(help);
        return 0;
      }
      const loginTimer = options.loginTimer ?? realLoginTimer;
      if (await commandAction(context, io, actionRepo.args, tty, loginTimer)) return 0;
      if (await commandPlugin(context, io, args)) return 0;
      const candidates: CommandCandidate[] = [
        ...context.registry
          .actions()
          .map((info) => ({
            name: info.name,
            ...(info.command === undefined ? {} : { summary: info.command }),
          })),
        ...context.registry.commandNames().map((name) => ({ name })),
      ];
      throw new UsageError(
        `unknown command "${command ?? ""}"${closestCommandLines(command ?? "", candidates)}`,
      );
    } finally {
      context.views.close();
      await context.log.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      const usage = error.usage ?? commandUsage(args);
      const usageLine = usage === undefined ? "" : `${usage}\n`;
      io.error(`operad: ${error.message}\n${usageLine}${HELP_POINTER}\n`);
      return 2;
    }
    if (error instanceof ViewError) {
      if (
        error.kind === "note" ||
        error.kind === "confirm" ||
        error.kind === "ambiguous" ||
        error.kind === "args" ||
        error.kind === "refused" ||
        error.kind === "where" ||
        error.kind === "cursor"
      ) {
        io.error(`operad: ${error.message}\n`);
        return 2;
      }
      if (
        error.kind === "action" ||
        error.kind === "not-available" ||
        error.kind === "unavailable"
      ) {
        io.error(`operad: ${error.message}\n`);
        return 3;
      }
      io.error(`operad: ${error.message}\n`);
      return 1;
    }
    if (error instanceof LockHeldError) {
      io.error(`operad: ${error.message}\n`);
      return 4;
    }
    if (error instanceof StateError) {
      io.error(`operad: ${error.message}\n`);
      return 3;
    }
    if (error instanceof ConfigError) {
      io.error(`operad: ${error.message}\n`);
      return 1;
    }
    if (command === "serve" && args[1] !== "stop") {
      // The line names the operation; the stack's first frames go to serve.log.
      io.error(`operad: ${recordServeFailure(home, serveStage(), error)}\n`);
      return 1;
    }
    io.error(
      `operad: ${messageOf(error)}\n`,
    );
    return 1;
  }
}
