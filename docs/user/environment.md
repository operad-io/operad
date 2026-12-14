---
description: Every OPERAD_ environment variable and the other variables operad reads, with defaults and when each applies.
---

# Environment variables

Every `OPERAD_*` variable that `operad` or its scripts read, or that a command it
starts receives, and the other variables `operad` reads. [config.json](config.md)
holds the settings that belong in a file; use the environment for a value that
changes per shell or per test host.

The tables give the type, the default, the values accepted and when the value is
read. A value outside the allowed set is either ignored or refused with the
message named in the row.

## What you set

| Variable | Type | Default | Allowed values | When it takes effect |
|---|---|---|---|---|
| `OPERAD_HOME` | path | `~/.operad` | A directory path | Every command: the home that holds `config.json`, the store, the secrets directory, `tui.json`, `keys.json`, `serve.lock`, `access-user.json` and `access-grants.json`. A relative path is resolved from the current directory. |
| `OPERAD_TAILSCALE_LIB` | path | the library in the platform package operad installed | A shared library path | When the `tailscale` plugin starts its device: load this library instead of the platform package's. A development checkout builds one with `scripts/build-libtailscale.sh`; the libraries are not committed. |
| `OPERAD_GLIBC_MAX` | version | `2.17` | a glibc version such as `2.28` | When `scripts/build-libtailscale.sh` builds a Linux library: the newest glibc the library may need. A library that needs a newer one is refused; build it on an older distribution or raise this value. |
| `OPERAD_SERVE_INTERVAL_MS` | integer | `1000` | milliseconds, more than 0 | When `operad serve` starts: the time between loop passes. A value that is not a finite positive number falls back to 1000. |
| `OPERAD_BIND_RETRY_MS` | integer | `10000` | milliseconds, more than 0 | When a `serve` that took over from another one opens its addresses: how long it keeps trying. A first start fails at once. A value that is not a positive number falls back to 10000. |
| `OPERAD_BIND_RETRY_STEP_MS` | integer | `250` | milliseconds, more than 0 | The wait between two tries of the same retry. A value that is not a positive number falls back to 250. |
| `OPERAD_RELOAD_QUIET_MS` | integer | `1000` | milliseconds, more than 0 | How long the files must be quiet before `serve` checks that changed code loads (see [Changed code](cli.md#changed-code)). A value that is not a positive number falls back to 1000. |
| `OPERAD_RELOAD_POLL_MS` | integer | `5000` | milliseconds, more than 0 | How often `serve` looks at the files for a change, and how often a run's process waits for code that does not load. A value that is not a positive number falls back to 5000. |
| `OPERAD_RELOAD_CHECK_MS` | integer | `90000` | milliseconds, more than 0 | How long `serve` waits for one check of changed code before it keeps the old code, says so and tries again (see [Changed code](cli.md#changed-code)). A value that is not a positive number falls back to 90000. |
| `OPERAD_RELOAD_PROBE_MS` | integer | `60000` | milliseconds, more than 0 | How long the fresh process that loads changed code may run before `serve` ends it and keeps the old code. A value that is not a positive number falls back to 60000. |
| `OPERAD_RELOAD_RETRY_MS` | integer | `300000` | milliseconds, more than 0 | How often `serve` offers a change it kept again when no file changed, so one bad moment cannot leave it on old code. Also how long `serve` and a run's process wait for a missing runtime before the check of changed code fails. A value that is not a positive number falls back to 300000. |
| `OPERAD_CHECK_BASE` | commit | the merge base of `HEAD` and `origin/main` | A commit name | When `check-changed.sh` picks the packages a change touches: the commit it compares with. A name git cannot resolve stops the script. |
| `OPERAD_CHECK_HOST` | ssh destination | unset: the check runs here | `user@host` | When `remote-check.sh` runs a command: with it set, the command runs on that host. Empty means here. |
| `OPERAD_CHECK_SLOTS` | integer | `1` | whole number, 1 or more | How many task checks run at once on the host; each slot has its own lock and tree. Any other value stops the script with a message that names the variable. |
| `OPERAD_CHECK_LANE` | string | unset | `integration` | `integration` takes the one integration slot instead of a task slot; any other value stops the script with a message that names the variable. |
| `OPERAD_CHECK_WAIT_SECS` | integer | `60` | a whole number of seconds, 1 or more | While `remote-check.sh` waits for a slot on the host: how often it prints the line that says it is waiting. Any other value falls back to 60. |
| `OPERAD_CHECK_TREE` | path | `Code/operad` | A path relative to the host's home | The clone on the host the checks run in; every other slot uses a worktree of it. |
| `OPERAD_CHECK_PATH` | list of directories | `$HOME/.bun-operad/bin:$HOME/.bun/bin` | Directories separated by `:` | Put first on the host's `PATH` before the check line runs, expanded on the host. |
| `OPERAD_CHECK_SSH` | command | `ssh -o BatchMode=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=4` | An ssh command line | When a check connects to its host. |
| `OPERAD_CHECK_SCP` | command | `scp -q -o BatchMode=yes` | An scp command line | When a check copies the bundle to its host. |
| `OPERAD_TEST_PARALLEL` | integer | `2` | whole number, 1 or more | When `run-tests.sh` starts: how many worker processes run test files. Any other value stops the script with `run-tests: OPERAD_TEST_PARALLEL must be a whole number of 1 or more, not '<value>'`. |
| `OPERAD_TEST_HEAVY_PARALLEL` | integer | `8` | whole number, 1 or more | When `run-tests.sh` starts: how many worker processes run the heavy test files (under `test/heavy/`). Any other value stops the script with a message that names the variable. |
| `OPERAD_TEST_OVERLAP` | integer | `1` | `1` runs the heavy step beside the light step; `0` runs it after the light step | When `run-tests.sh` starts. |
| `OPERAD_TEST_HEARTBEAT_SECS` | integer | `60` | a whole number of seconds, or `0` to turn it off | When `run-tests.sh` starts: how often it checks whether a step's report or output grew, and prints a heartbeat line when it did. A silent step prints nothing. |
| `OPERAD_TEST_TIMES` | path | `~/.operad-test-times` | A file path | Where each full test run appends one line of timings (`run-tests.sh` and `test-times.ts`). |

A `dev` task's gate, integration and rerun commands get `OPERAD_CHECK_HOST`
and `OPERAD_CHECK_SLOTS` from the home's `dev.testHost` and `dev.testSlots`
settings when `serve`'s own environment does not already have them. An explicit
variable wins, including an empty `OPERAD_CHECK_HOST`, which runs the check
here. Both settings are unset by default. See [config.json](config.md#dev).

## What operad sets

These are set for a command operad starts. Do not set them yourself; a value you
set is replaced or removed.

| Variable | Type | Default | Allowed values | When it takes effect |
|---|---|---|---|---|
| `OPERAD_ID` | string | always set | The waiting object's id, as `<type>:<id>` | In the environment of the [notify command](notifications.md). |
| `OPERAD_TITLE` | string | always set | The object's title, or its id when the title cannot be read | In the environment of the notify command. |
| `OPERAD_REASON` | string | always set | The question or reason it waits | In the environment of the notify command. |
| `OPERAD_LINK` | string | always set | An `operad://objects/<id>` link | In the environment of the notify command (see [Links](http.md#links)). |
| `OPERAD_TASK` | string | always set | A task id | In the environment of a `dev` cleanup or integration command. |
| `OPERAD_WORKTREE` | path | always set | The task's worktree | In the environment of a `dev` cleanup or integration command. |
| `OPERAD_REMOTE` | string | always set | The remote's name | In the environment of a `dev` cleanup or integration command. |
| `OPERAD_RUN` | string | always set | `<run id>:<step>` | In the environment of a step's process: it names the run and the step, so `serve` can find what a step left running. A child that removes it is not reaped. |
| `OPERAD_RUN_HOME` | path | always set | The home path | In the environment of a step's process, so two homes never meet. |
| `OPERAD_ROUTINE_NAME` | string | always set | The routine's name | In the environment of a [routine's check](chats-and-bots.md#a-routines-check). |
| `OPERAD_ROUTINE_PLANNED_AT` | ISO time | always set | The planned time of the firing, as `YYYY-MM-DDTHH:mm:ss.sssZ` | In the environment of a routine's check. |
| `OPERAD_PTY` | string | always set | A random id | In the environment of a [terminal](terminal.md)'s processes, so what an ended command left running can be found and stopped. A child that removes it is not found that way. |
| `OPERAD_OPTIONAL_PLUGINS` | JSON object | set by `operad` when it opens the home | Plugin names, each with its module | In the environment of what `operad` starts: the shipped optional plugins, so the tools an agent calls can read the setup guide of one that `config.json` does not name. |
| `OPERAD_STAND_IN_PLUGINS` | JSON object | set by `operad` when it opens the home | Package names, each with the path of a plugin module | In the environment of what `operad` starts: what loads in place of a shipped package that is not installed yet, such as `terminal` before `operad serve` installed it. |
| `OPERAD_PLUGIN_NEEDS` | JSON object | set by `operad` when it opens the home | Plugin names, each with the names of the plugins it needs | In the environment of what `operad` starts: what turning a plugin on also turns on, so a bot's proposal names those plugins. |
| `OPERAD_SERVE_SUPERVISED` | flag | not set | `1` | Set by the process that restarts `serve` on changed code; removed before the child sees its own environment. Do not set it yourself. |
| `OPERAD_SERVE_REPLACES` | flag | not set | `1` | Set on a `serve` that a stuck one started in its place; removed before the child sees its own environment. Do not set it yourself. |

## Other variables operad reads

| Variable | Type | Default | Allowed values | When it takes effect |
|---|---|---|---|---|
| `EDITOR` | command | unset | An editor command line | `operad dev task edit`, when stdin is a terminal or carries no brief: the editor opens the current brief. It is run through `/bin/sh -c '<editor> "$1"'`. A non-zero exit fails the command with `"<editor>" exited with code <n>`. |
| `VISUAL` | command | unset | An editor command line | Used only when `EDITOR` is unset. `EDITOR` set to an empty or blank value does not fall back to `VISUAL`; the command reports that no editor is set. |
| `HOME` | path | the account's home | A directory path | The default home (`~/.operad`) and `~` expansion. |
| `PATH` | list of directories | the account's `PATH` | Directories separated by `:` | Finding `pi`, `claude`, `codex`, `agy`, `grok`, git and the other programs a command starts. A command named without a `/` must be on `PATH`. `operad` appends `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin` and `/usr/local/bin` where `PATH` lacks them, for itself and the processes it starts. |
| `BASH_ENV` | path | unset | A file path | The pi worker deletes it from its own environment before it starts, so a shell startup file cannot change a tool call. |
| `ENV` | path | unset | A file path | Deleted by the pi worker for the same reason. |
| `TMPDIR` | path | the system temporary directory | A directory path | Passed to a bot's MCP server, so the server can find temporary files. |
| `LANG` | string | unset | A locale name | Passed to a bot's MCP server. |
| `STRESS_LOCK` | path | `$HOME/.operad-stress.lock` | A directory path | `scripts/stress.sh`: the lock shared by every stress run on the machine. Only a run that knows it is alone passes `--no-lock`. |
| `READELF` | command | `readelf`, then `llvm-readelf` | A readelf command | `scripts/build-libtailscale.sh`, when it builds a Linux library: reads the newest glibc the library needs. Without one the build stops instead of publishing an unchecked library. |
| `NODE_ENV` | string | unset | `test` | Internal: the plugin registry leaves out a test-only check when it is `test`. Do not set it for normal use. |
