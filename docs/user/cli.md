---
description: Every operad command and option, its arguments, output and exit code.
---

# The command line

`operad help` prints the command table; this page says what each command does,
which options it takes and what it prints. The commands of the `dev` plugin are
also on [its page](dev.md); the terminal client is on [its page](tui.md),
`pair` on [the app page](app.md), `mcp` on [the MCP page](mcp.md), and the
environment variables on [the environment page](environment.md).

## Why it exists

`operad` is the one way to reach a home from a terminal, a script or an agent: set it up, start `serve`, see what is pending, answer it, and run the commands the plugins declare. The CLI does not hard-code what a plugin can do. A plugin declares its object types, actions and verbs, and the CLI builds `operad <plugin>:<action>` and its flags from that declaration, so a new plugin is usable from the command line without a change to the CLI. Most commands read and write the home directly, so they work whether or not `serve` is running; `serve` is the process that carries runs forward, and the CLI never does that work itself.

## How it works

1. The command finds the home: `$OPERAD_HOME`, otherwise `~/.operad`. It opens the store and loads the plugins that `config.json` enables. Nothing needs to be running for this.
2. It routes the words. A kernel command (`pending`, `list`, `show`, `history`, `settings`, `plugin`, `secret`, `trigger` and the rest of the [Commands](#commands) table) is handled by the CLI. `<plugin>:<action> <id>` runs an action on an object; `<plugin> <verb>` runs a verb that plugin declares, and the bare `<verb>` works when only one plugin declares it. See [Actions](#actions).
3. A read command prints rows and sections that the plugins produced. Output is text for a terminal, or JSON with `--json`; see [Filtering a list](#filtering-a-list) and [The History section](#the-history-section).
4. A command that changes something, such as an action or an answer to a pending item, records it in the home. A running `serve` picks the record up and continues the steps the run asks for. With no `serve`, an answer prints `recorded; it runs when `operad serve` is running`.
5. `operad serve` takes the home lock (`serve.lock`) before it opens the store or the port, so a second `serve` for the same home exits with code `4` and changes nothing. `operad serve stop` signals the process named in that lock; see [Stopping serve](#stopping-serve).
6. Every command ends with one of the [exit codes](#exit-codes), so a script can tell an error (`1`) from a usage mistake (`2`) and from a state that does not allow the command (`3`).

## Exit codes

| Code | Meaning |
|---|---|
| `0` | The command did what it was asked, or had nothing to do. |
| `1` | An error: a bad id, a config or plugin that does not load, a refused check, an editor that failed. |
| `2` | A usage error: an unknown command or option, a missing argument, a bad value. The message names the closest command when one is near, prints that command's one-line usage when an argument is missing, and ends with a line pointing at `operad --help`. |
| `3` | The state does not allow it: a plugin is disabled, a run is active, a task phase does not allow the change, a `serve` did not stop in time. |
| `4` | Another process holds the home lock, or a second `serve` for the same home. |
| `141` | The reader closed the pipe (128 + SIGPIPE). Later output is dropped. |

## Commands

The commands the CLI owns accept `--help` after the command name where it is
noted below; a plugin verb receives its arguments unchanged. `operad --help`
and `operad help` print the whole table.

`memory search`, `memory read`, `bot skill` (without `--from`), `bot mcp` (with
no command), `bot setting`, `bot plugin` (with `set`), `bot setup-dev` and
`bot setup-git` take text on
stdin when it is not a terminal. They wait 2 seconds for its first bytes: when
none arrive, the command says so on stderr and goes on without input, and what
arrives later is not read. So a program that is slow to start writing needs its
output saved to a file first, then `< file`.

| Command | Arguments | What it does and prints |
|---|---|---|
| `operad` | none | Creates the home when it has none, starts `serve` when none answers, and opens [the terminal client](tui.md) on the default bot's main chat: the chat bound to Telegram when there is one, else its latest open chat (a chat a scheduled prompt opened does not count). With no open chat it opens a new chat with the cursor in its input, and the first message creates it. A new chat is `bot:chat` on the bot. |
| `operad doctor` | `[--json]` | Checks the home and changes nothing in it. Prints one line per check, `ok` or `problem`: the home and `config.json`, each enabled plugin, each agent with its version and whether it is signed in (or an `ok` line saying it is not set up, a `problem` only when no agent is), whether `serve` answers, an `ok` line for each `http.listen` address this machine lacks or where an answering `serve` does not answer (a `problem` when it lacks them all or `serve` would refuse an entry), an `ok` line saying so when git is not installed (chat works without it; a task needs it), an `ok` line for each `mcp.actions` or `mcp.confirmActions` entry no loaded plugin defines, the test host when `dev.testHost` is set, and what `operad pending` reports as a setup problem. An agent that is on this machine and not set up (signed out, or too old) is a `problem` line here, `agent <name> cannot be used:` with what to do. A `problem` line ends with the command to type next. For a signed-out agent that is `operad bot:login <bot>` when operad can log in to that agent, else the agent's own command. For an old one it is the update command its line quotes (such as `claude update`), or `set up <name>, then operad doctor` when the line quotes none. Exits `1` when any line is a problem. `--json` prints `{ "ok", "checks": [{ "id", "ok", "message", "next" }] }`. |
| `operad init` | none | Creates `config.json` when it is missing and checks each loaded plugin. Prints `created <file>` or `using <file>`, then a `<plugin>: <result>` line for each check, except those of plugins that are only not set up, and last, when nothing failed, ``run `operad` to start chatting`` (``run `operad` to start`` when `bot` is off). A new home enables `chat`, `bot`, `memory`, `cron`, `shell`, `pool`, `dev`, `telegram`, `terminal`, `pi` and `codex`, and `claude` when `claude` is found on `PATH`; it then also installs `@operad-io/harness-claude` and its SDK in the home. It leaves `agy`, `grok` and `usage` off and offers them, so a person turns one on with `operad plugin enable agy`, `operad plugin enable grok` or `operad plugin enable usage`. With no `pi` found it installs operad's own pinned pi in the home, which needs the network once: at once when no `claude` is found either, and otherwise `operad serve` installs it once it is serving. A download of pi that fails does not fail `init`: it prints `pi: not set up: <reason>`, and the next start tries again. `init` does not wait for the package of `terminal`: `operad serve` installs it once it is serving, and until then it is not set up. The checks of the enabled plugins: `shell` is ready when it is on, each enabled harness finds its agent on `PATH` or, for `pi`, the copy operad installed, and `dev` reaches each registered repository's remote when it is on (see [dev commands](#dev-commands)). A harness whose agent is not there, `telegram` without a token or an allowed user, `terminal` before its package is installed and `dev` with no registered repository are not set up: that is not a failure, and `init` prints no line for them. Nor does it for `claude`, `codex`, `agy` and `grok` when the agent is not signed in, or for `claude`, `codex`, `agy`, `grok` and `pi` when it is older than the version operad needs (`pi`'s check does not ask for a login); `operad doctor` says what to do about an agent. `init` exits `0` when nothing else is wrong. It exits non-zero for a real failure: a `config.json` that is not valid, an enabled plugin that does not load (the reason is on stderr), or a failed check. |
| `operad serve` | none | Runs the loop for this home: starts waits, runs steps, serves HTTP and runs notify. Prints `http <url>` for each listen address and `serving <home>`. Exit `4` when another `serve` holds the home. |
| `operad serve stop` | `--timeout <secs>` | Stops this home's `serve` with SIGTERM; see [Stopping serve](#stopping-serve). |
| `operad pending` | `--json` | Lists what waits for a person: the run, the step, the object's title, the prompt, the choices, the actions and an `answer:` line with the `operad answer` command that answers it, including a question's own text and choices. Prints `nothing is waiting` when empty. |
| `operad answer <run> <wait>` | `--choice <choice>`, `--text <text>`, `--answers <json>`, `--note <text>`, `--yes` | Answers the open question an item names, through the same path as a client of `serve`: `--choice` picks one of its choices, `--text` answers a one-question form in the person's own words, and `--answers` answers a form of several questions with the same list `POST /v1/answer` takes. Prints `answered <waitId>`; with no serve running it also prints `recorded; it runs when operad serve is running`. |
| `operad list <type>` | `--filter <name>`, `--repo <name>`, `--parent <id>`, `--root`, `--where <field=value>`, `--limit <n>`, `--cursor <c>`, `--json` | Lists the rows of one object type. See [Filtering a list](#filtering-a-list) and [Levels](#levels). Prints `no objects of type "<type>"` when empty, `next: operad list … --cursor …` when more follows, and `N hidden (--filter all to show)` when the filter left rows out. A type no loaded plugin shows is refused with `no loaded plugin shows <type> objects`, followed by `; turn on the plugin that does, as with operad plugin enable <type>` when operad ships or offers a plugin of that name. |
| `operad show [<id>]` | `--section <id>`, `--page <label or number>`, `--cursor <c>`, `--full`, `--raw`, `--json`, `--repo <name>` | With an id: prints the row, its parent, its children, the section names and the available actions, then the first section (or `--section`). With no id: the ten objects that changed last and `operad show <id>`. A plan or task's short id (`P-0001`, `T-0031`) works too. |
| `operad history <id>` | `--json` | Prints the steps of a run, or every run of an object, in the [History](#the-history-section) form. A bare id that several object types own is refused as ambiguous. |
| `operad running` | `--json` | Lists the runs in progress: object, step, step time, title, run age and queued time. Prints `nothing is running` when empty. |
| `operad flows` | `--json` | Lists the loaded flows (including the files of [`<home>/flows`](home-flows.md), as `home:<file>`), the plugin each belongs to (`home` for those), and why one cannot start. Prints `no flows loaded` when empty. `--json` prints each flow with its steps, and the file of a flow of the home, the same entries as [`GET /v1/flows`](http.md#flows). |
| `operad start home:<name>` | `--params <json object>` | Starts a flow of the home once, now; `serve` runs it. Prints `started <run>`. Refuses, with the reason, a flow that is not loaded, cannot start or is already running, a flow that is not of the home, and params that are not a JSON object. See [starting one by hand](home-flows.md#starting-one-by-hand). |
| `operad plugin list` | none | Lists the configured plugins with their version, `enabled` or `disabled`, and a line saying what the plugin gives (left out when its package says none). A shipped plugin the config does not name is not listed; `operad plugin enable <name>` adds it. An entry that is on for a package operad no longer ships (radian), while the home lacks it, shows the line that says why and what to do. |
| `operad plugin add <package>` | none | Installs an npm plugin into the home's plugin directory with its install scripts off. `<package>` is a valid npm name with an exact `@version`, or no version for the latest. Runs the same check as `operad plugin check`, then adds it to `config.json` turned off. Prints the package, its version, the plugin's declared name and version, and the `operad plugin enable` line. Refuses a name npm does not allow, a version that is not exact, a package that is not an operad plugin, and a declared name a configured plugin already uses. The exception is an entry, on or off, for a package operad no longer ships (radian) while the home lacks it: the package is installed for that entry, which keeps its settings and is left turned off. |
| `operad plugin enable <name>` | none | Enables a plugin at the next command; a shipped plugin that is not in the config is added. Also enables the shipped plugins it needs that are off (`dev` needs `pool` and `shell`). Prints the lines a package install prints while it runs, then one `<name>: enabled` line for each plugin it turned on, the needed ones first; one already on gets no line. Disabling is per plugin: `plugin disable pool` leaves `dev` on. Enabling `claude` or `terminal` installs its package; enabling `pi` installs operad's own pinned pi when `PATH` has no `pi`. A failed download says so, and running the command again retries it. |
| `operad plugin disable <name>` | none | Disables a plugin at the next command. Refuses with exit `3` while a run uses one of its steps. Prints `<name>: disabled`. |
| `operad plugin check <path>` | none | Loads a plugin declaration without starting a run. Prints `<name>: ok` or the problem; exit `1` on a problem. |
| `operad secret set <plugin> <name>` | none | Reads the value from the terminal without echo, or the first line of stdin, and stores it. Prints `secret "<name>" set for plugin "<plugin>"`; the value is never printed. |
| `operad secret list <plugin>` | none | Prints the secret names of one plugin, one per line, never a value. Prints `no secrets for plugin "<plugin>"`. |
| `operad secret delete <plugin> <name>` | none | Deletes one secret. Prints `secret "<name>" deleted for plugin "<plugin>"`. |
| `operad settings` | `--repo <name>`, `--json` | Lists every setting: scope, name, value, default, `editable` or `read-only`, whether it asks to confirm, its title and its description. |
| `operad settings set <name> <value>` | `--repo <name>`, `--yes` | Changes one setting. The value is JSON when it parses, otherwise a plain string. A setting that asks to confirm needs `--yes`. Prints `<name> = <value>`. For a setting that holds a map, such as `bot.bots`, the name may go deeper (`bot.bots.<name>` or `bot.bots.<name>.<field>`) to change one entry and keep the others; the same rules apply, and `null` removes the entry. |
| `operad http token rotate` | none | Replaces the bearer token at once. Prints `http token rotated`. |
| `operad pair` | `--url <url>`, `--show-token` | Shows the address and token for the app as a QR code; with the `tailscale` plugin's device running and its URL an `https` one, the code carries the device's tailnet name and the LAN address is printed as `lan`. See [Pairing](app.md#pairing-the-app). |
| `operad tui` | `--url <url>`, `--token <token>`, `--no-start`, `--theme <name>` | Opens the terminal client and starts `serve` when none answers; see [the terminal client](tui.md). |
| `operad mcp` | `--claude-channel`, `--types <t,…>`, `--repos <r,…>` | Runs the MCP server on stdio for a lead agent; see [the MCP page](mcp.md). |
| `operad trigger <source> <key>` | `--type <type>`, `--object <id>`, `--summary <text>`, `--data <file>` | Sends one event through the rules. Prints `started <run>`, `waiting <pending id>`, `recorded in <run>`, `observed <flow> on <object>`, `not started: <reason>` or `recorded <id>`. |
| `operad trigger rules` | none | Prints the rules in force, with the file each came from. Prints `no trigger rules`. |
| `operad routines list` | `--json` | Lists the routines (flows that start on a schedule) in `triggers.json`: each id, flow, cron schedule, object, mode, next run and the result and run id of its last run. A routine that runs a command shows `command "<line>"` in place of the flow; a command that failed (non-zero exit or timeout) shows as `last failed <run id>: the command exited 3`, and its output tail is in `operad history`. Prints `no routines` when empty. `--json` prints the entries as JSON for a client. |
| `operad routines add` | `--flow <flow>`, `--command <line>`, `--cwd <dir>`, `--schedule <expression>`, `--params <json>`, `--object <id>`, `--mode <mode>` | Adds a cron rule that starts a loaded flow; the object defaults to `flow:<flow>` and the mode to `auto`. Refuses an unknown flow or a bad cron expression with the reason. A blank `--params ""` adds none. `--command "<line>"` instead of `--flow` runs one command line on the schedule (`--cwd` sets its directory; the default is the operad home) with the `shell` plugin's timeout, output and access rules, and it does not take `--flow` or `--params`; it is the same rule as `--flow shell:command --params '{"command":"<line>"}'`. With `shell` off it is refused and names `operad plugin enable shell`. Prints the new routine and its id. |
| `operad routines to-flow <id>` | `--name <name>` | Turns a routine that runs a command into a flow file you can edit: writes `<home>/flows/<name>.flow.ts` (default name `routine-<id>`), a flow that runs the same command in the same directory, with comments showing how to add a step, wait for a person, or branch on the exit code. Then the routine starts `home:<name>` instead. Refuses when the file already exists, when the routine does not run a command, or when the name is not a valid file name. See [flows in the home](home-flows.md). A client reaches the same thing as the action `cron:to-flow`, which targets no object and takes `routine` (the id) and optionally `name`, sent to `POST /v1/act` without an `id`. |
| `operad routines edit <id>` | `--flow`, `--schedule`, `--params`, `--object`, `--mode` | Changes one routine and keeps the others. A changed schedule starts fresh. `--params ""` clears the flow's parameters. Prints `edited <flow> (<id>)`. |
| `operad routines pause <id>` | none | Stops the routine's ticks; the pause is written in `triggers.json` and survives a restart. Prints `paused <flow>`. |
| `operad routines resume <id>` | none | Resumes a paused routine at its next planned minute. Prints `resumed <flow>`. |
| `operad routines remove <id>` | none | Deletes the routine's rule. Prints `removed <flow> (<id>)`. |
| `operad:start <id>` | none | Starts the pending item an event created. Prints `started <run>`. |
| `operad:dismiss <id>` | none | Dismisses the pending item an event created. Prints `dismissed <id>`. |
| `operad <plugin>:<action> <id>` | the action's arguments, `--yes`, `--repo <name>` | Runs one action on one object; see [Actions](#actions). |
| `operad <plugin> <verb>` | the verb's arguments | Runs a verb a plugin declares. `<verb>` alone works when exactly one plugin declares it and no kernel command has that name. |
| `operad dev repo add <path>` | `--name <name>` | Registers a repository; see [dev commands](#dev-commands). |
| `operad dev repo list` | none | Lists the registered repositories. |
| `operad dev repo remove <name>` | none | Removes a registered repository. |
| `operad dev plan add` | `--slug`, `--title`, `--concurrency`, `--flow`, `--repo` | Creates a plan and prints its id. |
| `operad dev task add` | `--plan`, `--slug`, `--title`, `--after`, `--area`, `--flow`, `--repo`, `--chat` | Creates a task and prints its id. |
| `operad dev task edit <id>` | `--repo` | Replaces a proposed or ready task's brief with stdin or `$EDITOR`. Prints the task id. |
| `operad dev task update <id>` | `--title`, `--after`, `--area`, `--flow`, `--repo` | Changes a task and prints its id. |
| `operad dev start <task>` | `--repo` | Asks for a ready task to start. Prints `start requested for <id>`. |
| `operad dev reruns` | none | Lists tests that passed only on a rerun, with the task they are attached to. |
| `operad bot skill <bot> <name>` | `--from <dir>` | Proposes a new or changed skill; a person approves it. |
| `operad bot mcp <bot> <name> [<command> [args…]]` | none of its own; the command's words are the server's | Proposes a local MCP server; nothing is started until a person approves. With no command, reads a pasted `mcpServers` entry from stdin. |
| `operad bot setting <bot>` | none | Proposes a settings change for one bot from JSON on stdin; a person approves it. |
| `operad bot plugin <bot> <plugin> on\|off`, `operad bot plugin <bot> <plugin> set <setting>` | `< value.json` with `set` | Proposes turning a plugin on or off, or changing one of its settings to the JSON value on stdin (`null` removes it); a person approves it. See [Turn a plugin on or off, or change its setting](chats-and-bots.md#turn-a-plugin-on-or-off-or-change-its-setting). |
| `operad bot setup-dev <bot> <repository directory> [--work-in branch\|worktree]` | `< dev.json` | Setup Dev: with no input it prints the steps for the agent; with the repository's `dev.json` on stdin it proposes turning `dev` on for that repository, and a person approves it. `--work-in` sets where work is done, when the person asked for it. |
| `operad bot setup-git <bot> <folder>` | `< {"gitignore", "identity"}` | Set up git here, for a bot's agent: with no input it prints the steps (install git when it is missing, with each command an approved pending item, then the proposal); with a JSON object on stdin (`{}` for the defaults) it proposes the first commit of a folder that has no git or no commit: the `.gitignore`, the list of files and the name and email (prefilled from the computer account), and a person approves it in Pending. A folder inside another git repository, the home folder and a disk root are refused. |
| `operad bot setup <bot> <plugin> [target]` | | Setup <name>: prints what the plugin's own check finds missing and the steps of its setup guide, for a bot's agent to follow. In a bot chat, `/setup <plugin> [target]` sends the same to the chat. |
| `operad bot telegram-user <bot> <user id>` | | For a bot's agent: proposes adding to `telegram.users` an account that wrote to the Telegram bot; a person approves it. An id that never wrote to the bot is refused. See [Set it up](telegram.md#set-it-up). |
| `operad telegram connect` | none | For a bot's agent: asks you for the Telegram bot token in a hidden field, in the calling chat and in Pending; `serve` shows it within a few seconds. |
| `operad telegram senders` | none | For a bot's agent: prints the connected Telegram bot's name and the newest five accounts that wrote to it while no user was allowed. |
| `operad bot schedule <bot> add\|edit\|remove <name>` | `--words <text>`, `--schedule <cron>`, `--prompt <text>`, `--agent <agent>`, `--model <model>`, `--effort <effort>`, `--check <json>` | Proposes adding, changing or removing a routine; a person approves it. |
| `operad bot follow-up <chat> --at <time> --do <sentence>` | `--at <time>`, `--do <sentence>` | Sets a Follow-up in a bot chat; it takes effect at once. For the chat's agent; see [Follow-ups](chats-and-bots.md#follow-ups). |
| `operad bot follow-ups <chat>` | `--cancel <id>` | Lists the chat's follow-ups, or cancels one with `--cancel`. |
| `operad chat attach <chat> --file <path>` | `--caption <text>` | For the chat's agent: hands a file to the person in the reply being written, with an optional caption. The file is copied into the chat's attachment directory and refused when no reply is being written, when the run's access profile may not read it, or when the file is empty, not a regular file, over 20 MB, or the eleventh of the reply. See [Chats and bots](chats-and-bots.md#chats). |
| `operad memory search <query>` | `--scope <scope>`, `--field <name>=<value>`, `--limit <n>` | Searches the shared wiki, the bot's memory and the bot's chats. Prints each result's document id, title, line range and snippet, then the directory notes that came back with it. `--scope` takes `wiki`, `memory` or `chats`; `--field` narrows by frontmatter; `--limit` caps the results. With no arguments, they may be given as JSON on stdin when it is not a terminal. |
| `operad memory read <id>` | `from`, `to`, `--json` | Reads one document a search returned, or the line range named by `from` and `to` (both 1-based). A read of a note another note links to ends with its `Backlinks`, each with the linking note's path, line and an excerpt. Prints text by default; `--json` gives the same result, including a `backlinks` array. With no arguments, the id and range may be given as JSON on stdin when it is not a terminal. |
| `operad memory score` | `--cases <dir>`, `--bot <name>`, `--memory <dir>`, `--window <n>`, `--no-record`, `--answer-with <program>` | Runs the memory regression set against the bot's current memory and appends the score to `memory-scores.jsonl` in the home. Prints the score, the change since the last run of the same set, and each case that fails. See [the regression set](memory.md#the-regression-set). |
| `operad memory propose` | `--chat <id>` | Finds corrections in the chat record and stores each as a pending item; approving one with the phrases a right answer states adds a case. Prints how many were proposed. |

The routines verb is also reached with its plugin name as `operad cron routines ...`; the short `operad routines ...` is the same command.

A client of `serve` does the same over HTTP with `GET /v1/plugins` and `POST /v1/plugins`, including installing with the `"install"` form; see [Plugins](http.md#plugins).

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--help` | the commands the CLI owns | Prints the usage of that command. A plugin verb gets its arguments as they are, so `--help` is passed to the plugin and may be refused as an unknown option; use `operad help` for the command table. `operad --help` prints the whole table. |
| `--version`, `-V` | `operad` | Prints `operad <version>`. |
| `--timeout <secs>` | `serve stop` | How long to wait for the stopped `serve`: a whole number from 1, default 30. `0`, a missing value or a non-number is a usage error. |
| `--json` | `pending`, `history`, `running`, `flows`, `list`, `show`, `settings`, `routines list`, `memory read` | Prints JSON instead of lines. `settings set` does not take it. |
| `--filter <name>` | `list` | The filter to use; `all` shows every row. A type without filters refuses it. |
| `--repo <name>` | `list`, `show`, `settings`, `settings set`, actions, plugin commands | Keeps the list to one repository, or says which repository a bare id lives in. |
| `--where <field=value>` | `list` | One exact match on a field the type's rows carry; may be repeated. |
| `--limit <n>` | `list`, `memory search` | How many rows one page holds, or how many search results to return. |
| `--cursor <c>` | `list`, `show` | The `next` cursor of an earlier page. |
| `--parent <id>` | `list` | The rows whose parent is that object. Cannot be used with `--root`. |
| `--root` | `list` | The rows with no parent. Cannot be used with `--parent`. |
| `--section <id>` | `show` | The section to print, matched without regard to case; `history` is always the last one. |
| `--page <label or number>` | `show` | A page of a section that has pages. Cannot be used with `--cursor`. |
| `--full` | `show` | Skips the section size cap. |
| `--raw` | `show` | Prints the section Markdown as it is, with no colours. |
| `--yes` | actions, `answer`, `settings set` | Answers a confirmation with yes, or answers a confirmation the action asks. |
| `--choice <choice>` | `answer` | One of the pending question's choices. |
| `--text <text>` | `answer` | The person's own words for a form of one question. |
| `--answers <json>` | `answer` | A form of several questions: the `answers` list `POST /v1/answer` takes. |
| `--note <text>` | `answer` | The note for the whole question or form. |
| `--type <type>` | `trigger` | The event type; `event` when absent. |
| `--object <id>` | `trigger` | The object the event is about. |
| `--summary <text>` | `trigger` | A one-line summary of the event. |
| `--data <file>` | `trigger` | The event's data, read from a file. |
| `--claude-channel` | `mcp` | Turns the one-way Claude Code channel on. |
| `--types <t,…>` | `mcp` | Limits the channel to these object types, separated by commas. |
| `--repos <r,…>` | `mcp` | Limits the channel to these repositories, separated by commas, overriding `mcp.channel.repos`. Objects with no repository still send. |
| `--url <url>` | `pair`, `tui` | The address to name. For `pair` it must be `http` or `https`, without credentials, query or fragment. |
| `--show-token` | `pair` | Prints `url`, `token` and `link` as plain lines, with no QR code, even when the output is not a terminal. A `lan` line joins them when the code carries a tailnet address and `http.listen` names a LAN address a phone can reach. |
| `--token <token>` | `tui` | The bearer token of the running `serve`. |
| `--no-start` | `tui` | Never starts `operad serve`. |
| `--theme <name>` | `tui` | The theme for this session; beats `tui.json`. |
| `--name <name>` | `dev repo add` | The name to register the repository under. |
| `--slug <slug>` | `dev plan add`, `dev task add` | The short name in the new id. |
| `--title <title>` | `dev plan add`, `dev task add`, `dev task update` | The title. |
| `--concurrency <n>` | `dev plan add` | How many of the plan's tasks run at once, a whole number from 1 to 16 (default 1). |
| `--flow <name>` | `dev plan add`, `dev task add`, `dev task update` | The flow of the plan or task. |
| `--plan <plan>` | `dev task add` | The plan the task belongs to. |
| `--after <task>` | `dev task add`, `dev task update` | A task to wait for; may be repeated. `--after ""` clears them. |
| `--area <area>` | `dev task add`, `dev task update` | The task's area; `--area ""` clears it. |
| `--chat <id>` | `dev task add` | The chat whose worktree the task uses. |
| `--from <dir>` | `bot skill` | The directory to read the skill from. |
| `--words <text>` | `bot schedule` | The schedule in words, shown in the proposal next to the cron expression. |
| `--schedule <cron>` | `bot schedule` | A five-field cron expression in the machine's local time zone. |
| `--prompt <text>` | `bot schedule` | The first message of the chat a firing opens. |
| `--agent <agent>` | `bot schedule` | The agent a routine's run uses, such as `claude` or `pi`; `--agent ""` clears it, and the bot's agent is used. |
| `--model <model>` | `bot schedule` | The model a firing's chat uses, one the routine's agent lists; `--model ""` clears it. |
| `--effort <effort>` | `bot schedule` | The effort a firing's chat uses; `--effort ""` clears it. |
| `--check <json>` | `bot schedule` | The command to run before the agent, as a JSON command array or an object with `command` and `timeoutSecs`; `--check ""` clears it. |
| `--at <time>` | `bot follow-up` | When the follow-up is due: `2026-12-01 09:00` (local time) or relative, such as `+2h`. At most 30 days ahead. |
| `--do <sentence>` | `bot follow-up` | One sentence of what to do when it is due. |
| `--cancel <id>` | `bot follow-ups` | The follow-up to cancel. |
| `--file <path>` | `chat attach` | The file to hand to the person in the reply being written. |
| `--caption <text>` | `chat attach` | A few words shown with the attachment in the transcript. |
| `--scope <scope>` | `memory search` | The part of the index to search: `wiki`, `memory` or `chats`. The default is all three; a comma-separated list is accepted. |
| `--field <name>=<value>` | `memory search` | One frontmatter field a result must have; may be repeated. A frontmatter field with several values matches any of them. |
| `--cases <dir>` | `memory score` | The directory of cases; the default is `memory-cases` in the home. |
| `--bot <name>` | `memory score` | The bot whose memory is used; the default is `default`. |
| `--memory <dir>` | `memory score` | A memory directory used in place of the bot's own. |
| `--window <n>` | `memory score` | How many recent messages stay whole, as after a compaction; the default is 6. |
| `--no-record` | `memory score` | Prints the score without adding it to the history. |
| `--answer-with <program> [args]` | `memory score` | Scores the answers of a program instead of what the bot is shown; it takes everything after it. |

The flags of an action are made from its arguments: an argument named `note`
becomes `--note <text>`, a boolean becomes `--flag` or `--flag=true`, and an
array or object takes JSON. An action that declares `creates` is not offered on
a parent's page; it is run from the new-object entry or the command line.

## Stopping serve

`operad serve stop [--timeout <secs>]` stops the `serve` of the current
`OPERAD_HOME`. It reads `serve.lock`:

- With no lock, or a lock whose process is gone, it prints
  `no operad serve runs for <home>` and exits 0. It signals nothing and does not
  delete a stale lock; the next `serve` replaces it.
- With a live process it first checks that the process is a `serve`: it asks
  the OS for the process's command line (`ps -p <pid> -o command=`, the same on
  macOS and Linux) and requires `serve` as a word of it. The lock alone is not
  enough, because a PID can be reused after a `serve` died. When the process is
  not a `serve` the command prints an error naming the PID, signals nothing and
  exits 3.
- Otherwise it sends SIGTERM, the stop `serve` already handles, prints
  `stopping operad serve (pid <pid>)`, waits until the process is gone or the
  lock is released, prints `stopped` and exits 0. It never sends SIGKILL.

`--timeout <secs>` is how long it waits: a whole number of seconds, at least 1,
default 30. If the `serve` is still running after that, it prints an error that
it did not stop, with `kill -9 <pid>` as the way to force it, and exits 3. A
`--timeout` of 0, one with no value, or one that is not a whole number, is a
usage error (exit 2). `operad serve` with no subcommand runs the loop as before.

What happens to running work: SIGTERM ends the loop after its current pass, then
`serve` stops the notifier, the HTTP server and the trigger sources, releases
the lock and exits. It does not kill a step. A step that is running in its own
process when `serve` stops keeps running, and the next `serve` for the home
picks the run up again. Nothing starts new work or advances waits and timers
while no `serve` runs; `operad serve` or `operad tui` resumes it.

A step cleans up after itself: when it ends, every process it started that is
still running (a loop a worker left in the background, for example) is stopped,
and the step's log lists them. At start, `serve` does the same for the steps of
runs that are no longer active. See "What a step cleans up" in `packages/dev/REFERENCE.md`
for how processes are found and what it cannot find.

A restart does not disturb a check or command that is running. Each run is a
process of its own, and the command a step starts is held by that run, not by
`serve`: stopping and starting `serve` sends no signal to it, does not stop its
line and does not run it a second time. The command ends on its own, and the run
records its exit code as if nothing had happened. Only the death of the run's
own process stops its command (and the next `serve` then starts the step
again).

## Changed code

`serve` and each run's process keep running the code they loaded only until the
files change. `serve` watches the kernel's code (`engine`, `cli`), the flow files of the home, each loaded
plugin's package (source, flows, schemas) and the workspace packages that
package depends on. After the files have been quiet for a second it starts a
fresh process to check that the new code loads. If it does, `serve` stops the
way `operad serve stop` does, prints `reloading: <what changed>` and starts again
from the same command line and environment, under the process you started (it stays
in your terminal, passes Ctrl-C on, and ends with the serve's exit code). A step that is running keeps the
code it started with and finishes; a run's process looks at the files between
steps, and when they changed it stops so that a new process takes the next step.
`operad history` shows one line, `continuing on updated code`, for that.

New code that does not load (a syntax error, an invalid schema) takes nothing
down. `serve` keeps running the old code and prints `code changed (...) but
does not load; the old code keeps running: <problems>` on its error output; it
reloads when the files load again, also when it was a settings file
(`config.json`, `triggers.json`, `keys.json`) that did not read and was fixed. A
run's process does not take its next step on code that does not load: it prints
the same line into the run's log (`<store>/logs/runs/<run id>.out`) and waits for
the files to load. Settings files are read again at their next use; a change to
them alone does not restart `serve`.

A check does not run without end. When it does not finish in time (60 seconds
for the fresh process that loads the code, 90 for the whole check) `serve`
keeps the old code, prints `code changed (...) but the check did not finish; the
old code keeps running: <why>`, and shows the item below. A change that was kept
is offered again when the files change and, without a change, once every five
minutes, so a check that failed once cannot leave `serve` on old code for good.

While `serve` runs older code than the files on disk, `operad pending` shows one
item: `serve runs older code than the files on disk: restart serve to load them
(operad serve stop, then operad serve)`. It appears when the new code does not
load (see above), or when the restart could not listen on its addresses and the
old code serves again. It has no actions, and it leaves when `serve` runs the
code on disk again: after the files load and `serve` reloads, or after you
restart it, or when the files go back to what `serve` loaded.

When the restart could not listen and the old code serves again, that serve does
not try the same change again. What it still runs from before is `operad` itself
and the plugins given by package name (and the files a path plugin imports), so a
change to those leaves the item above showing. A plugin given as a path, and a
plugin enabled since `serve` first started, are loaded again from the files on
disk, so a change to those alone shows nothing. The next different change goes
through the load check and reloads as usual.

## The History section

Every object has a History section (`operad show <id> --section history`, the
last tab in the web page and the terminal screen). It groups by run, then by
attempt of each step. A run's heading names the flow and when it started; the
run id comes once at the end of the run's block, in small text, for support.
A step attempt is one line: the local time of the host that serves it, the step,
the attempt when it is above 1, why it started when that is not the plain next
step (`after fail`, `after reverify`), the outcome, how long it took (a running
step shows `running` and how long so far) and the outcome's detail cut to one
line with `…`. People's answers and events keep their own line. A date line
starts each new day.

```
## dev run · started 21:38
**2026-11-08**
- 21:38:41  worktree  ready  1s
- 21:38:44  work  done  41m
- 22:20:01  review  fail  58s  packages/dev/src/gate.ts:1059 major …
- 22:21:01  work  attempt 2  after fail  done  1m
- 22:22:02  confirm  reverify  8m
- 22:30:02  you chose merge: via plugin, as dev
- 22:30:04  verify  after reverify  running  2m
```

`operad show <id> --section history --full` keeps each detail whole.
`operad history <id>` prints every step with a UTC time; `--json` prints one
object per step, or one object per run when the id names several runs. A
question that asked you to run a command shows it on a line of its own under
`asked you` or `waiting for you`, never cut; `--json` carries it as `command`.

## Levels

A plugin can arrange its objects in levels. A row may carry `parent`: the id of
the object one level up, either a full id (`plan:repo/P-0001`) or a bare id
that resolves the way `operad show` resolves it. The kernel passes it through
and never makes one up. A row without `parent` is at the top level.

- `operad list <type> --root` lists the rows of that type with no parent;
  `operad list <type> --parent <id>` lists the rows whose parent is that
  object. Plain `operad list <type>` stays flat.
- `GET /v1/objects?root` and `GET /v1/objects?parent=<id>` do the same. `type`
  is optional with them. Without `type` they list across the types of all
  plugins in a stable order: the types in the order `GET /v1/types` gives them
  (plugin load order, then the order each plugin declares its types), and
  within a type the rows in the order a plain list of that type has (by id).
  `next` pages through that whole order. `root` and `parent` cannot be used
  together.
- The type's filters apply inside the level: a request with `type` uses the
  named filter or the type's default; without `type` each type uses its own
  default (or the named filter, where the type has it). `hidden` counts the
  rows of that level the filters left out.
- A `parent` that names no object is not an error: the list is empty. A row
  whose `parent` names an object that does not exist still lists under
  `parent=<that id>`, and not under `root`.
- `operad show <id>` prints `parent: <id>` under the row when it has one.
- The MCP `list` tool takes `root` and `parent` too; see [the MCP page](mcp.md).

## Filtering a list

A plugin can give an object type filters, so a list does not show every old
object. In the plugin, the object type has an optional `filters` field, an
ordered list of `{ "name": string, "states": string[], "default"?: boolean }`:

```ts
objects: [
  {
    name: "task",
    filters: [
      { name: "active", states: ["proposed", "ready", "running"], default: true },
      { name: "done", states: ["merged"] },
    ],
  },
],
```

A filter is data: a row matches when its `state` is one of `states`. A row whose
`state` is `error` (its view failed) is shown by every filter, so a broken row
is never hidden. At most one filter has `default: true`; with none marked, the
first is the default. Loading the plugin refuses an empty or duplicate name, two
defaults, an empty `states`, and the name `all`, and names the field.

The kernel adds the filter `all`, which tests no state, right after the
default. The tasks above list as `active`, `all`, `done`.

`operad list <type> [--filter <name>] [--repo <name>]` uses the type's default
filter when it has one and `--filter` is not given. `--filter all` lists
everything. When the filter left rows out, the last line is
`N hidden (--filter all to show)`. `--repo` keeps the objects of one
repository, and works together with `--filter`. A type without filters refuses
`--filter` with "this type has no filters". The HTTP interface takes the same
choice as `filter` (see the endpoints below).

The `dev` plugin declares these filters (`all` follows `active`):

| Type | Filter | States |
|---|---|---|
| task | `active` (default) | proposed, ready, running, review, integrating, waiting, paused |
| task | `done` | merged |
| task | `cancelled` | cancelled |
| plan | `active` (default) | draft, confirmed, paused |
| plan | `done` | finished |
| plan | `cancelled` | cancelled |
| repo | `active` (default) | active |
| repo | `removed` | removed |

The `chat` plugin declares `open` (default) and `closed`; `all` follows `open`.
The `bot` plugin declares `open` (default) and `removed`; `all` follows `open`.
The `bot` proposal type declares `pending` (default), `applied` and `rejected`.

## Actions

An action is run as `<plugin>:<action> <id>`, or as `<plugin> <action> <id>`,
or as `<action> <id>` when only one plugin offers that action. The command line
builds one flag per argument the action declares:

```sh
operad dev:reject T-0003 --note "cover concurrent writers"
operad dev confirm T-0003 --yes
operad chat:send C-0001 --note "why does the gate fail on main?"
operad chat:agent C-0001 --agent claude
operad chat:model C-0001 --model sonnet
```

A required note with no `--note` is asked for in a terminal, and refused in a
pipe; a `confirm: true` action asks `[y/N]`, and `--yes` skips the question.
The action's record is printed when it returns a value. An action that opens an
object (`opens`) only prints its line; the terminal and the app open the object.
An action that records an answer prints `recorded; it runs when `operad serve`
is running` when no `serve` holds the home.

## dev commands

`operad dev repo add <path> [--name <name>]` registers a directory. The directory
needs no git, and the machine needs no git program: such a folder is added as it
is, with `.operad/dev.json` set to work in place and naming no remote, and git is
needed only when a task is created. A repository with no remote is fine, and its
merges stay in its local main branch. It refuses, and writes nothing, a
directory inside a git repository (`"<dir>" is inside the git repository at
"<root>"; add "<root>" instead`), whose name is already
registered and not removed, or whose path is already registered under another
active name, and prints the reason. It writes `.operad/dev.json` when the
repository has none. A name whose repository was removed is registered again at
the new path, keeping its plans and tasks: to move a repository's folder, remove
the repository, move the folder, then add it again under the same name.
`operad init` checks, for each registered repository that has a commit, that its
remote can be reached and has the main branch published (a folder without git is
skipped); it asks the remote read-only and
pushes nothing. `operad dev repo list` prints `no repositories` or one
`<name>  <path>` line per repository. `operad dev repo remove <name>` prints
`removed <name>`. It refuses a repository that has an open task
(`repository "<name>" has <n> open task(s)`); merge or cancel those tasks first.

`operad dev plan add --slug <slug> --title <title> [--concurrency <n>]
[--flow <name>] [--repo <name>]` creates a plan and prints its id. The request
is read from stdin when there is any. `--concurrency` is a whole number from 1
to 16 and defaults to 1 when it is left out.

`operad dev task add --plan <plan> --slug <slug> --title <title> [--after
<task>]… [--area <area>] [--flow <name>] [--repo <name>] [--chat <id>]` creates
a task in the named plan and prints its id. The brief is read from stdin when
there is any. `--after` may be repeated; the task waits until each named task
is merged. A task of another repository is named `<repository>/<task id>`. A
task cannot follow itself or close a cycle. `--chat` uses the worktree that chat
asked for.

`operad dev task edit <id> [--repo <name>]` replaces the brief of a proposed or
ready task. The new brief is the text on stdin when it is not a terminal and
carries some, otherwise what you save in `$EDITOR` (or `$VISUAL` when `EDITOR`
is unset). With no editor and no input the command fails and says so. It prints
the task id.

`operad dev task update <id> [--title <title>] [--after <task>]… [--area
<area>] [--flow <name>] [--repo <name>]` changes a task and prints its id.
`--after ""` clears the tasks it waits for; `--area ""` clears the area. The
flow can change only before the first attempt; after that the command refuses.

`operad dev start <task> [--repo <name>]` asks for a ready task to start and
prints `start requested for <id>`; the next `serve` pass claims it.

`operad dev reruns` prints one line per test that passed only on a rerun:
`<count>  <test name>  <task id>`; it prints `no test has passed on a rerun yet`
when there is none.

The short forms `operad repo …`, `operad plan …`, `operad task …`,
`operad start …` and `operad reruns` work because only `dev` declares those
verbs.

## bot commands

`operad bot skill <bot> <name> [--from <dir>]` proposes a new or changed skill.
Without `--from`, stdin is a JSON object with `skill_md` and `files`; with it,
the directory's files are read. The skill needs a `SKILL.md`. Nothing is written
until a person approves the proposal in pending.

`operad bot mcp <bot> <name> <command> [args…]` proposes registering a local MCP
server and runs nothing. The first approval starts it and reads its tool list; a
second approval, of the item that shows the tools, adds it to the bot (see
[Bot commands](chats-and-bots.md#bot-commands)). With no command, stdin is a
pasted `mcpServers` entry. A package command (`npx`, `bunx`, `uvx`, `pipx`) must
name an exact version, as `name@1.2.3`; a tag or range is refused. A remote server (an address) cannot be registered yet.

`operad bot setting <bot>` reads a JSON object from stdin and proposes the
change. A bot can tighten the default access profile, never loosen it. MCP
servers are not changed here; use `bot mcp`.

`operad bot schedule <bot> add|edit|remove <name>` proposes adding, changing
or removing one routine. `add` takes `--schedule`, `--words` and
`--prompt`; `edit` takes the field or fields to change and `--words`;
`remove` takes `--words`. Optional `--agent`, `--model` and `--effort` set or
clear those fields, and an agent or model that could not run is refused.
`--check` sets the command the routine runs before its agent, as a JSON command
array or an object with `command` and `timeoutSecs`; `--check ""` clears it. The
proposal shows the schedule in words and as cron, the prompt, the agent, the
model, the effort and the whole check command, and nothing runs until a person
approves it.

## Runnable examples

Each command below works in a fresh home and is run by the documentation test.

```sh runnable
operad --version
operad pending
operad running
operad flows
operad plugin list
operad settings
operad show
operad trigger rules
```
