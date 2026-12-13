# Mutation records — `cli`

Rows whose mutation broke code in `packages/cli/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

## T-0020 — pairing, links and the notification hook

| id | file | mutation | failing test |
|---|---|---|---|
| T-0020-M5 | packages/cli/src/qr.ts | the format bits lost their `0x5412` mask | `qr encoder > the format bits for level M match the standard's table` |
| T-0020-M6 | packages/cli/src/qr.ts | version 8's block layout became four equal blocks | `qr encoder > every version round-trips at its capacity, and the next byte needs the next version` |
| T-0020-M7 | packages/cli/src/main.ts | `pair` stopped refusing a non-terminal without `--show-token` | `operad pair > refuses without a terminal and prints nothing of the token` |
| TK0008-M10 | `packages/cli/src/main.ts` | a typed history id resolved an object type no plugin declares | `operad command > history does not resolve an object type no plugin declares` |

| id | file | mutation | failing test |
|---|---|---|---|
| TK0016-M13 | packages/cli/src/main.ts | dropped the ambiguity check for an untyped object id | `operad command > history resolves a plugin object without mixing object types` |
| TK0016-M14 | packages/cli/src/main.ts | accepted arguments to `serve` | `operad command > serve rejects arguments as a usage error` |
| TK0025-M7 | packages/cli/src/main.ts | printed pending actions with `/` instead of `:` | `operad presentation commands > pending lists actions as plugin:action` |
| TK0025-M8 | packages/cli/src/main.ts | stopped colouring the two kernel flags | `operad presentation commands > colours follow only waiting and running` |
| TK0025-M10 | packages/cli/src/markdown.ts | made `renderMarkdown` ignore its `colour` option and always return plain text | `operad presentation commands > show styles Markdown for a terminal and stays plain otherwise` |
| TK0028-M12 | packages/cli/src/main.ts | restored the id-shaped-value heuristic in the action flag parser | `operad presentation commands > schema flags accept values that look like ids or negative numbers` |
| TK0029-M8 | packages/cli/src/main.ts | imported a disabled plugin while listing plugins | `operad command > plugin list does not import a disabled plugin` |
| TK0027-M6 | packages/cli/src/main.ts | printed `user` as the origin of every rule in the listing | `operad trigger rules > lists each rule with where it came from` |
| TK0024-M4 | packages/cli/src/main.ts | skipped resolving a scoped object id before reading history, so a task keyed by its repository had no run | `dogfood end to end > a task survives a killed run and reaches a merge with a history of every step` |
| TK0024-M6 | packages/cli/src/main.ts | wrote an internal word into the loop's own output | `dogfood end to end > a task survives a killed run and reaches a merge with a history of every step` |
| TK0024-M7 | packages/cli/src/main.ts | wrote an internal word into a `pending --json` page | `dogfood end to end > a task survives a killed run and reaches a merge with a history of every step` |
| TK0024-M8 | packages/cli/test/e2e.test.ts | installed no store watcher, so the wait only looked once instead of on each change | `dogfood end to end > a task survives a killed run and reaches a merge with a history of every step` |
| engine-followups-2-M3 | `packages/cli/src/main.ts` | a kernel action got the arguments with `--repo` still in them | `operad trigger > start and dismiss take --repo without counting it as an argument` |
| T-0026-M27 | packages/cli/src/main.ts | removed the `mcp` command branch, so `operad mcp` fell through to the action path | `initializes, lists the table and reads every tool on fixture objects` |
| T-0024-M15 | `packages/cli/src/main.ts` | the runner was not given `ask.graceSecs` from config.json | `ask.graceSecs in config.json > a grace of 0 sends the question to the person at once` |
| T-0030-M7 | packages/cli/src/main.ts | `tui --url` dropped the URL instead of handing it to the app | `operad tui > passes the url and token to the terminal app` |
| T-0030-M8 | packages/cli/src/main.ts | `tui` no longer refused a non-terminal without a runner | `operad tui > needs a terminal unless a runner is injected` |
| T-0028-M7 | packages/cli/src/main.ts | `mcp` enabled the channel whether or not `--claude-channel` was given | `without the flag there is no capability and no notification` |
| tui-autostart-M12 | packages/cli/src/main.ts | `--no-start` was not passed to the app | `operad tui > --no-start is passed on, and the app gets this process's entry and a way to print` |
| tui-autostart-M14 | packages/cli/src/main.ts | `serve` no longer checked the home lock before opening the HTTP port (superseded by M15: the lock is now taken first) | `operad command > exit codes: 1 unknown id, 2 usage, 4 lock held` |
| tui-autostart-M15 | packages/cli/src/main.ts | `serve` opened the config and store before it took the home lock, so a held home failed on the config, not with exit 4 | `a second operad serve > exits 4 on a held home before it reads the config, the store or the port` |
| serve-stop-M1 | packages/cli/src/serve-stop.ts | the command-line check was skipped, so a live process that is not a serve was signalled | `operad serve stop > refuses a live process that is not a serve, and never signals it` |
| serve-stop-M2 | packages/cli/src/serve-stop.ts | the command-line check matched `serve` anywhere in the text, not as a word | `operad serve stop > the command-line check wants serve as a word` |
| serve-stop-M3 | packages/cli/src/serve-stop.ts | a lock naming a dead process went on to the stop path | `operad serve stop > a stale lock: says so, exits 0, signals nothing and leaves the file` |
| serve-stop-M4 | packages/cli/src/serve-stop.ts | a serve still running after the timeout printed `stopped` | `operad serve stop > --timeout: a serve that ignores SIGTERM is an error that says how to force it` |
| serve-stop-M5 | packages/cli/src/serve-stop.ts | `--timeout 0` was accepted | `operad serve stop > --timeout takes a whole number of seconds, at least 1` |
| serve-stop-M6 | packages/cli/src/serve-stop.ts | the signal was SIGKILL, not SIGTERM | `operad serve stop > stops a real serve: the lock is gone and the process has exited`, `--timeout: a serve that ignores SIGTERM is an error that says how to force it` |
| pending-row-M7 | packages/cli/src/main.ts | `operad pending` did not print the row's title | `operad pending shows the object's title > a line with the title, the rest unchanged, and the row in --json` |

## T-0068 — `operad running` line

| id | file | mutation | failing test |
|---|---|---|---|
| T-0068-M1 | packages/cli/src/main.ts | the step time column showed the run age | `operad running line > object, step, step time, title, then the run age` |
| T-0048-M7 | packages/cli/src/main.ts | the hidden line printed only above 99 hidden rows | `operad presentation commands > list applies the default filter, --filter all shows everything, and a hidden line counts the rest` |
| T-0048-M8 | packages/cli/src/main.ts | `operad list` ignored the type's default filter | `operad presentation commands > list applies the default filter, --filter all shows everything, and a hidden line counts the rest` |
| T-0048-M9 | packages/cli/src/main.ts | the printed `next:` command dropped the `--where` predicates | `operad presentation commands > list filters on indexed fields and pages with --limit and --cursor` |
| T-0048-M10 | packages/cli/src/main.ts | the printed `next:` command left the `--repo` value unquoted | `operad presentation commands > the printed next: command shell-quotes the repo value` |
| serve-views-home-M1 | packages/cli/src/main.ts | serve opened its views in the directory it started in, so a bare id was scoped to that repository | `operad serve http > serve resolves ids from no directory: a bare id is not scoped to where serve started` |
| T-0052-M9 | packages/cli/src/main.ts | `list --root` was not passed to the views | `operad list hierarchy > --root and --parent list one level; show prints the parent` |
| T-0052-M10 | packages/cli/src/main.ts | `show` did not print the parent line | `operad list hierarchy > --root and --parent list one level; show prints the parent` |
| T-0052-M11 | packages/cli/src/main.ts | `list --parent` was not passed to the views | `operad list hierarchy > --root and --parent list one level; show prints the parent` |
| T-0077-M1 | packages/cli/src/main.ts | serve killed every run process it had started (SIGKILL) when it stopped, so the sentinel of the running check stopped its line | `a serve restart while a check runs > the check's command is not signalled and finishes with its exit code` |
| T-0096-M8 | packages/cli/src/main.ts | `operad flows` left the reason off the flow line | `operad command > flows shows a flow that cannot start, and why, on its line` |
| T-0079-M4 | packages/cli/src/main.ts | `show` passed the terminal width even when stdout was a pipe | `operad presentation commands > show lays a table out for the terminal's width; a pipe keeps the old output` |
| T-0098-M1 | packages/cli/src/code-reload.ts | `loadsAsWellAs` accepted any problem | `a serve picks up changed code > code that does not load leaves the old code running; fixing it reloads` |
| T-0098-M2 | packages/cli/src/code-reload.ts | a run's process did not wait out code that does not load | `a serve picks up changed code > code that does not load leaves the old code running; fixing it reloads` |
| T-0098-M3 | packages/cli/src/code-reload.ts | the wait ignored the settings files | `a serve picks up changed code > a settings file that does not read during a change is read again when it is fixed` |
| T-0098-M4 | packages/cli/src/main.ts | serve did not start again after it stopped for new code | `a serve picks up changed code > a running step finishes on the old code; the next step runs the new code` |
| T-0098-M5 | packages/cli/src/code-reload.ts | `problemKey` keyed a problem by its plugin name again, so a failure the running plugin logged matched a failed import | `what counts as loading > a problem is the same one only when it says the same thing` |
| T-0098-M6 | packages/cli/src/code-reload.ts | the supervisor ended with the child's reload exit code instead of starting the serve again | `a serve picks up changed code > a running step finishes on the old code; the next step runs the new code` |
| T-0098-M7 | packages/cli/src/main.ts | a serve that stopped for new code exited 0 instead of handing the restart to its supervisor | `a serve picks up changed code > a running step finishes on the old code; the next step runs the new code` |
| T-0098-M8 | packages/cli/src/main.ts | a supervised serve handled a stop signal once (`process.once`), so a repeated one ended it by the default action | `a serve picks up changed code > a stop signal that arrives twice after a reload still stops the serve gracefully` (caught in 3 of 4 runs: it depends on signals not being merged) |
| T-0098-M9 | packages/cli/src/main.ts | the serve did not count a triggers.json error at start among the problems it began with | `a serve picks up changed code > a triggers.json that did not read at start does not make code that loads look broken` |
| T-0108-M1 | packages/cli/src/serve-stop.ts | `serve stop` asked `ps` for the serve's command line only once, so an empty answer under load refused with exit 3 | `operad serve stop > a ps that answers nothing for a live serve is asked again, then the serve is stopped` |
| T-0128-M1 | packages/cli/src/code-reload.ts | problemKey kept newlines, so a multi-line known problem never matched its one-line form | `what counts as loading > a message that spans lines is the same problem as its one-line form` |
| T-0132-M1 | packages/cli/src/code-reload.ts | `takeSupervisedFlag` did not delete the flag from the environment | `a serve restart while a check runs > a supervised serve keeps the supervisor's flag from its run process and the commands it runs` |
| T-0132-M2 | packages/cli/test/reload.test.ts | `childEnv` passed the test's own `OPERAD_SERVE_SUPERVISED` on to the serve | `a serve picks up changed code > the same case passes when the test itself runs inside a supervised serve` |
| T-0090-M6 | packages/cli/src/main.ts | `--page` ignored a label and only took a number | `operad presentation commands > show --page prints one page by number or by label` |
| T-0080-M9 | packages/cli/src/main.ts | `settings set` took the value as a string and never parsed JSON | `operad settings > set parses JSON, falls back to a string, and keeps the rest of the file` |
| T-0080-M10 | packages/cli/src/main.ts | `settings set` ignored `--yes` | `operad settings > set refuses an invalid value, a read-only setting and a missing confirmation` |
| T-0080-M11 | packages/cli/src/code-reload.ts | `config.json` was not among the files a serve reloads on, so a changed setting never reached the plugin | `operad settings > a running serve answers GET and POST /v1/settings and sees what the CLI wrote` |
| T-0112-M12 | packages/cli/src/main.ts | an action not offered because its result is already true printed nothing | `operad with the dev plugin > the real binary registers, plans, lists, shows and confirms` |
| T-0127-M1 | packages/cli/src/main.ts | a serve that took over did not retry a failed bind, so the new code failed at once with a plain error | `a reload with two listen addresses > a bind that keeps failing leaves the old code serving both addresses, with one line in the log` |
| T-0127-M2 | packages/cli/src/code-reload.ts | the supervisor ignored the bind-failed exit and left no serve | `a reload with two listen addresses > a bind that keeps failing leaves the old code serving both addresses, with one line in the log` |
| T-0127-M3 | packages/cli/src/http-bind.ts | a wrong configuration was retried like a busy port | `startWithRetry > does not try again a configuration that is wrong` |
| T-0127-M4 | packages/cli/src/http-bind.ts | a reload that could not release its address ended the process without starting a replacement serve | `leaveStuck > a reload that cannot release ends the process, and a new serve starts first` |
| T-0127-M5 | packages/cli/src/http-bind.ts | a supervised serve that could not release ended with code 1, so the supervisor did not start the next one | `leaveStuck > under a supervisor the process ends with the reload code and starts nothing itself` |
| T-0148-M8 | packages/cli/src/main.ts | --page tried a label before a number again | `operad presentation commands > show --page takes a number as a position before a label` |
| T-0148-M10 | packages/cli/src/main.ts | `--page` of the first page read it again instead of reusing the read that gave the pages list | `operad presentation commands > show --page of the first page reads it once; another page costs one more read` |

## T-0205 — a wait backs a directory watch that misses the write

| id | file | mutation | failing test |
|---|---|---|---|
| T-0205-M5 | packages/cli/test/notify-serve.test.ts | `waitForLines` returned to waiting on the directory watch alone, with no 100 ms look | `waiting for a line another process writes > a watch that cannot see the directory is backed by the 100 ms look` (a directory that appears after the first look is never seen) |
| T-0125-M1 | packages/cli/src/main.ts | a write to a closed pipe was not recognised as EPIPE (the catch rethrew and the error event was not handled), so a stack trace reached stderr | `a reader that closes the pipe > list with more rows than the pipe holds: the reader reads one line and closes; status 141, nothing on stderr` |
| T-0208-M22 | packages/cli/src/main.ts | `store` accepted a missing or unknown store kind instead of a usage error | `store copy > it explains itself without internal words` |
| T-0122-M1 | packages/cli/src/main.ts | `show` did not print the object's children | `operad list hierarchy > show prints an object's children as rows between the row and the sections` |
| T-0239-M7 | packages/cli/src/main.ts | `operad running` did not show the queued time | `operad running line > a step that waited for a place shows its queued time after the step time` |
| T-0289-M1 | packages/cli/src/main.ts | `writeStream` wrote with `stream.write` again instead of a synchronous write on the descriptor, so a close during a large write went unseen and the status was 0 | `a reader that closes the pipe > list with more rows than the pipe holds: the reader reads one line and closes; status 141, nothing on stderr` (fails in a share of runs; found with `scripts/stress.sh --runs 20 --load 2`) |

## T-0297 — follow-ups from the flaky-test work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0297-M1 | packages/cli/src/serve-stop.ts | a process that died during the empty `ps` answers was refused as a non-serve instead of reported as no run | `operad serve stop > a process that dies during the empty answers is a lock with no serve, not a refusal` |
| T-0297-M2 | packages/cli/src/serve-stop.ts | an unanswered `ps` was still reported as `is not an operad serve` | `operad serve stop > a ps that never answers for a live process refuses without signalling` |
| T-0297-M3 | packages/cli/src/http-bind.ts | a start whose own address could not be released was retried like a busy port | `startWithRetry > does not try again a start whose own address could not be released` |
| T-0297-M4 | packages/tui/src/autostart.ts | the port-in-use line claimed an operad serve of this home still runs although the home lock was free | `ensureServer > a child that cannot listen because the port is taken says the port is in use` |
| T-0297-M5 | packages/cli/src/http-bind.ts | `takeReplacesFlag` read the replacement flag without deleting it | `takeReplacesFlag > takes the flag from the environment so the replacement does not pass it on` |
| T-0297-M6 | packages/cli/src/http-bind.ts | a serve started as a replacement did not turn on the bind retry | `serveStartFlags > a supervised serve retries its bind, and a replacement does too` |
| T-0297-M7 | packages/cli/src/http-bind.ts | the environment of a replacement left out `OPERAD_SERVE_REPLACES` | `serveStartFlags > a replacement's environment carries the flag main starts it with` |

## T-0273 — a run cancelled from the CLI records the CLI as its source

| id | file | mutation | failing test |
|---|---|---|---|
| T-0273-M1 | packages/cli/src/main.ts | `onCancelRun` recorded the cancel under the plugin's name `dev` again | `cancelling an object ends the run that waits on it > through the command line` |

## T-0311 — a row's badge prints after its state

| id | file | mutation | failing test |
|---|---|---|---|
| T-0311-M1 | packages/cli/src/main.ts | `rowLine` dropped every row's badge, so a plan list lost its auto level | `operad presentation commands > a row's badge prints after its state, and a row without one keeps its line` |

## T-0325 — every plugin the CLI offers resolves from it

| id | file | mutation | failing test |
|---|---|---|---|
| T-0325-M1 | packages/cli/package.json | removed the `@operad-io/bot` dependency, so a fresh install links no `node_modules/@operad-io/bot` | `plugins the CLI offers > bot (@operad-io/bot) is a dependency of the CLI and resolves from it` |
| T-0389-M1 | packages/cli/src/main.ts | `operad init` called `ensureConfig(home)` without the distribution's config, so a fresh file had no plugins and no `mcp.actions` | `operad command > init creates the home and prints each plugin check` and `operad command > init reports a missing radian and leaves a complete config` |

## T-0377 — npm packages and the claude install on enable

| id | file | mutation | failing test |
|---|---|---|---|
| T-0377-M3 | packages/cli/src/main.ts | `plugin enable claude` wrote the config without installing the package into the home's Bun project | `publishing and installing the packages > enabling claude from the packed tarballs installs the SDK without a platform package` |
| T-0377-M4 | packages/cli/src/main.ts | `plugin check claude` treated the optional plugin name as a path instead of naming the command that installs it | `publishing and installing the packages > the packed CLI installs into a prefix and runs help and init` |
| T-0377-M6 | packages/cli/package.json | removed `"license": "MIT"` from the CLI manifest | `the packages a publish needs > every publishable package has one version, the repository fields and the licence` |
| T-0377-M8 | packages/cli/src/main.ts | `loadTui` skipped `ensureInstalledPackage` and imported the package directly, so a published CLI never installed the terminal client into the home | `operad tui > installs the terminal client into the home when the CLI has no copy` |

## T-0388 — rework 5: a restored serve shows the item once and does not try the same change again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0388-M3 | packages/cli/src/code-reload.ts | `serveSnapshots` gave a restored serve the fresh disk snapshot instead of the one from the process's first start | `a serve restored after a restart could not listen > a changed engine file shows the item; …` (and the plugin one) |
| T-0388-M4 | packages/cli/src/main.ts | the restore callback of `superviseServe` ran `runOnce(false, true, false)`, so the restored serve took a fresh baseline | `a reload with two listen addresses > a bind that keeps failing leaves the old code serving both addresses, with one line in the log` (real serve and child processes; the item is missing) |
| T-0388-M5 | packages/cli/src/main.ts | the serve's code watch was not given `declined: context.code.tried`, so the restored serve reloaded on the same change again | same test (a second `reloading:` line, and the item is gone) |
| T-0388-M6 | packages/cli/src/main.ts | the serve's code watch did not report `onOlder` to the notice | same test (no `serve-older.json`) |
| T-0392-M1 | packages/cli/src/code-reload.ts | `listenForStop`'s release removed the handlers of a supervised serve too, so a late passed-on signal ended it with 130 | `the stop signal handlers of a serve > a supervised serve keeps them after its stop is done; another serve does not` |

## T-0399 — the supervised serve's stop listeners stay until it exits

| id | file | mutation | failing test |
|---|---|---|---|
| T-0399-M1 | packages/cli/src/main.ts | `commandServe` called `listenForStop(false, stop)`, so a supervised serve removed its SIGINT and SIGTERM listeners when its stop was done | `a supervised serve that has stopped > still listens for SIGINT and SIGTERM` |
## T-0398-open-framework-b-followups — a restored serve, the mcp install list, the older-code notice

| id | file | mutation | failing test |
|---|---|---|---|
| T-0398-M2 | packages/cli/src/code-reload.ts | `restoredBaseline` took the plugin files from the first snapshot too, so a plugin the restored serve imported again counted as changed | `a serve restored after a restart could not listen > a changed plugin file shows nothing: the restored serve imported the plugin again` |
| T-0398-M3 | packages/cli/src/main.ts | the `mcp` command did not pass `installOnEnable: INSTALL_ON_ENABLE` to `runMcpServer` | `the mcp command gets the same install-on-enable list as the other commands` |
| T-0398-M4 | packages/cli/src/defaults.ts | `dev:pause` was added to `DEFAULT_LEAD_ACTIONS` | `the actions \`operad init\` writes never include the owner's pause and resume` |
| T-0398-M5 | packages/cli/src/main.ts | `commandServe` did not clear the older-code notice at its start | `a serve picks up changed code > the older-code notice is cleared when serve starts and when it stops` |
| T-0398-M6 | packages/cli/src/main.ts | `commandServe` did not clear the older-code notice when it ended | same test |
| T-0398-M7 | packages/cli/src/main.ts | (re-check of T-0388-M5) the code watch was not given `declined: context.code.tried`; the end-to-end test could pass before the poll that finds the change ran, so a test now checks the wiring where the watch is built | `the serve command's code watch > is given the change a restart already tried and reports into the notice` |

## T-0398 rework 1 — a restored serve treats only what it imported again as loaded from the disk

| id | file | mutation | failing test |
|---|---|---|---|
| T-0398-M13 | packages/cli/src/code-reload.ts | `restoredBaseline` ignored the path plugins' entry files, so an entry file the restored serve imported again counted as changed | `what a restored serve counts as loaded again > the entry file of a path plugin is loaded again; its other files are not` |
| T-0398-M14 | packages/cli/src/code-reload.ts | files of a plugin not loaded at the first start came from the first snapshot (absent), not the disk | `what a restored serve counts as loaded again > a plugin enabled since the first start counts as loaded from the disk` |
| T-0398-M15 | packages/cli/src/code-reload.ts | every file labelled `plugin …` was taken from the disk (the earlier behaviour), so a package-name plugin or a path plugin's helper read as loaded again | `what a restored serve counts as loaded again > a plugin given by package name stays as the first start loaded it` |
| T-0415-M1 | packages/telegram/package.json | the telegram package's version set to `0.1.1` while the rest stayed `0.1.0` | `the packages a publish needs > every public package has the same version` |
| T-0423-M9 | packages/cli/src/main.ts | an empty user name was used as the actor id, so every CLI action was refused | `the CLI's actor > is the user name, and `cli` when the name is empty so the action is not refused` |

## T-0427 — the CLI reads its output streams only when it writes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0427-M1 | packages/cli/src/main.ts | the module hooked `process.stdout` and `process.stderr` again when it loaded, so importing it read the streams | `the CLI's module > does not touch process.stdout or process.stderr when it is imported` |
| T-0427-M2 | packages/cli/src/main.ts | `main` took the terminal from `process.stdout.isTTY` and `process.stdin.isTTY` again, so a command with injected output read the streams | `the CLI's main with injected output > list takes the terminal from the descriptors, not process.stdout` |
| T-0427-M3 | packages/cli/src/main.ts | `pair` took its terminal from `process.stdout.isTTY` again | `the CLI's main with injected output > pair takes the terminal from the descriptor, not process.stdout` |
| T-0427-M4 | packages/cli/src/main.ts | `stdoutColumns` read `process.stdout.columns` without checking that the descriptor is a terminal | `the CLI's main with injected output > show takes its width without reading process.stdout when it is not a terminal` |

## T-0428-flaky-cli-stdout-epoll-followups — interactive prompts do not read process streams

| id | file | mutation | failing test |
|---|---|---|---|
| T-0428-M1 | packages/cli/src/main.ts | `readLine` fell back to `process.stdin` and `process.stdout` for an injected io without `readLine`, so a note prompt read the streams | `the CLI's main with injected output > a note prompt does not read process.stdin when injected io has no readLine` |
| T-0428-M2 | packages/cli/src/main.ts | `readSecretValue` checked `process.stdin.isTTY` instead of the descriptor, so `secret set` read the stream even when stdin was a pipe | `the CLI's main with injected output > secret set does not read process.stdin when injected io has no readLine` |
| T-0428-M3 | packages/cli/src/main.ts | `readSecretValue` let an injected io without `readLine` read `process.stdin` when stdin was a terminal, so `secret set` touched the stream instead of stopping | `the CLI's main with injected output > secret set with a terminal stdin stops before reading process.stdin` |

## T-0430-fresh-home-runs-task — a fresh home has pool

| id | file | mutation | failing test |
|---|---|---|---|
| T-0430-M1 | packages/cli/src/defaults.ts | `pool` left out of `DEFAULT_PLUGINS`, so `operad init` did not install the plugin dev runs its workers through | `a fresh home follows the Quickstart > operad init, then the Quickstart's commands in order, start the task` (in `packages/dev/test/heavy/fresh-home.test.ts`) |

## T-0441-init-finds-agent — a new home enables the agents on PATH

| id | file | mutation | failing test |
|---|---|---|---|
| T-0441-M1 | packages/cli/src/main.ts | the harness list was always empty, so `operad init` never enabled claude or pi for a command on `PATH` | `\`operad init\` finds the agent on PATH > only claude is enabled, and its package is not a CLI dependency` and `... > only pi is enabled` |
| T-0441-M5 | packages/cli/src/main.ts | `init` installed claude only when it had just created the config, so a second init did not retry an install that failed after the config was written | `publishing and installing the packages > init retries a claude install that failed after config.json was written` |

## T-0445 — serve survives a busy store

| id | file | mutation | failing test |
|---|---|---|---|
| T-0445-M3 | packages/cli/src/main.ts | the serve context did not close its plugin store, so the process that became the supervisor kept `plugins.sqlite` open | `the process that becomes the supervisor closes the old plugin store on reload` |
## T-0446-init-finds-agent-followups — init leaves a claude entry with its own module

| id | file | mutation | failing test |
|---|---|---|---|
| T-0446-M1 | packages/cli/src/main.ts | `init` installed the default `@operad-io/harness-claude` for any enabled claude entry, ignoring the entry's own `module` | `publishing and installing the packages > init leaves a claude entry that names its own module without installing the default package` |
## T-0448-flaky-a-supervised-serve-that-has-stopped-still — the probe answer is written whole

| id | file | mutation | failing test |
|---|---|---|---|
| T-0448-M1 | packages/cli/test/heavy/reload.test.ts | the held plugin wrote `listeners` in place (truncate, then write) instead of renaming a finished file, so the test could read it empty | `a supervised serve that has stopped > still listens for SIGINT and SIGTERM` (seen as `Received: ""`; a race, so only under load) |

## T-0454-serve-busy-still-exits — a busy store never ends serve

| id | file | mutation | failing test |
|---|---|---|---|
| T-0454-M2 | packages/cli/src/main.ts | opening the stores at serve start (and after a reload) was not retried on a busy store | `serve opens and runs while another process holds a store's write lock > waits for the store to open, and goes on after a busy write outside a pass` |
| T-0454-M3 | packages/cli/src/main.ts | the handlers for a busy rejection outside a pass were not installed | `serve opens and runs while another process holds a store's write lock > waits for the store to open, and goes on after a busy write outside a pass` |
| T-0454-M4 | packages/cli/src/serve-guard.ts | `tolerateBusy` rethrew a busy store, so a busy close at the end of a serve context turned a reload into an exit | `a busy store does not end serve > a cleanup step that meets the lock is logged and the next step runs` |
| T-0454-M5 | packages/cli/src/main.ts | an error that ended serve printed only its message, without the operation, and wrote nothing to serve.log | `serve opens and runs while another process holds a store's write lock > an error that ends serve names its operation, with the stack in serve.log` |
| T-0454-M6 | packages/cli/src/serve-guard.ts | `isOwnFrame` lost its early return for `node_modules/@operad-io/`, so an installed operad's frames were dropped like any dependency's and serve.log held no frames | `the line an ending serve prints > keeps operad's frames and drops the runtime's and dependencies'` |
| T-0455-M1 | packages/cli/src/serve-guard.ts | `isOwnFrame` dropped any frame containing `native`, or read only forward-slash paths, so operad frames under `/alternative/` or a Windows install were lost | `the line an ending serve prints > keeps operad's frames and drops the runtime's and dependencies'` |
| T-0455-M2 | packages/cli/src/main.ts | `openContext` did not close the plugin store and the log when loading the registry failed, so each busy retry leaked two SQLite handles | `serve opens and runs while another process holds a store's write lock > an open that meets the lock closes the handles it opened` |
| T-0455-M3 | packages/cli/src/main.ts | the background busy guard was not installed before the stores open, so a busy rejection during the open retry ended serve | `serve opens and runs while another process holds a store's write lock > a busy rejection outside a pass while the stores open is logged, not fatal` |
| T-0459-M1 | packages/cli/src/main.ts | every plugin's origin was `home`, so a shipped package was not `builtin` | `plugins over HTTP > GET /v1/plugins lists what `operad plugin list` prints, with where each comes from` |
| T-0459-M2 | packages/cli/src/main.ts | the version was always `null` | `plugins over HTTP > GET /v1/plugins lists what `operad plugin list` prints, with where each comes from` |
| T-0459-M3 | packages/cli/src/main.ts | turning a plugin off did not ask for confirmation | `plugins over HTTP > turning a plugin off asks to confirm, and writes nothing without it` |
| T-0459-M4 | packages/cli/src/main.ts | a plugin a run is using could be turned off | `plugins over HTTP > a plugin a run is using is refused with the command line's reason` |
| T-0459-M5 | packages/cli/src/main.ts | an unknown plugin was a `400` instead of a `404` | `plugins over HTTP > an unknown plugin is refused with the command line's reason` |
| T-0459-M6 | packages/cli/src/main.ts | the list read the config `serve` loaded at its start, not the file now | `plugins over HTTP > disable and enable change the config the command line reads, and are recorded` |
| T-0459-M9 | packages/cli/src/main.ts | a switch looked the plugin up by the requested name only, so a plugin filed under another key than its declared name answered 404 after the write | `plugins over HTTP > a plugin filed under another key than its declared name is switched by either name` |
| T-0459-M10 | packages/cli/src/main.ts | the list loaded each enabled plugin file again on every call | `plugins over HTTP > listing again does not load a plugin file again` |

## T-0460 — plugin HTTP follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0460-M10 | packages/cli/src/main.ts | a plugin whose load failed was not cached, so every `GET /v1/plugins` imported it again | `plugins over HTTP > a plugin file that fails to load is not imported on every list` |

## T-0463 — a plain command keeps its name from an action

| id | file | mutation | failing test |
|---|---|---|---|
| T-0463-M11 | packages/cli/src/main.ts | `commandAction` did not let a plugin command keep a plain name an action also has, so `operad plan add` and `operad task add` ran the new actions instead of the commands | `operad with the dev plugin > the real binary registers and plans; list, show and confirm run in process` and the rest of that file's plan and task command tests |
## T-0462 — installing a plugin from npm

| id | file | mutation | failing test |
|---|---|---|---|
| T-0462-M5 | packages/cli/src/main.ts | an invalid npm package name was not refused | `plugin add > refuses a name npm does not allow and a version that is not exact` |
| T-0462-M6 | packages/cli/src/main.ts | a default export without a plugin declaration was not refused as such | `plugin add > refuses a package that is not an operad plugin` |
| T-0462-M7 | packages/cli/src/main.ts | the declared name was not checked against the configured plugins | `plugin add > refuses a declared name that a configured plugin already uses` |
| T-0462-M8 | packages/cli/src/main.ts | the refusal no longer said a package needed its install script | `plugin add > a package whose declaration needs its install script says so` |
| T-0462-M9 | packages/cli/src/main.ts | the plugin check before the config write was skipped | `plugin add > refuses a plugin declaration the check rejects` |
| T-0462-M10 | packages/cli/src/main.ts | an HTTP install was accepted without `"confirmed": true` | `plugins over HTTP > installing asks to confirm and writes nothing without it` |

## T-0470 — plugin npm install follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0470-M1 | packages/cli/src/main.ts | a refused package was left in the home's plugin project instead of being removed | `plugin add > a refused package does not stay in the home project` |
| T-0470-M2 | packages/cli/src/main.ts | a version that is not exact was accepted | `plugin add > refuses a version that is not exact` |
| T-0470-M3 | packages/cli/src/main.ts | npm names were limited to lowercase without a leading dot or underscore | `plugin add > accepts a legacy npm name with capitals or a leading dot or underscore` |
| T-0470-M6 | packages/cli/src/main.ts | a refusal removed a package the home project already named instead of putting its previous dependency back | `plugin add > a refused add leaves a package the project already had` |
## T-0465 — a harness reports whether its agent is signed in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0465-M2 | packages/cli/src/main.ts | the plugin list no longer asked the registry for a harness's `signedIn`, so `/v1/plugins` left the field out | `plugins over HTTP > GET /v1/plugins carries a harness's signedIn answer, and leaves it out when it cannot tell` |

## T-0472 — signedIn on the plugin switch

| id | file | mutation | failing test |
|---|---|---|---|
| T-0472-M4 | packages/cli/src/main.ts | a switch answer no longer carried an enabled harness's signedIn | `plugins over HTTP > a switch answers a harness's signedIn while it is enabled, and leaves it out when disabled` |
| T-0472-M5 | packages/cli/src/main.ts | signedIn was asked for a disabled harness, so its switch answer carried an answer it should not | `plugins over HTTP > a switch answers a harness's signedIn while it is enabled, and leaves it out when disabled` |

## T-0475 — settings titles in the command line

| id | file | mutation | failing test |
|---|---|---|---|
| T-0475-M3 | packages/cli/src/main.ts | `operad settings` printed a setting's description without its title | `operad settings > lists every setting, as text and as JSON` |

## T-0515 — a chat's worker is kept between replies

| id | file | mutation | failing test |
|---|---|---|---|
| T-0515-M8 | packages/cli/src/serve-stop.ts | `serve stop` no longer ended the home's kept workers when no serve was running | `kept workers of the home end even when no serve is running` |
| T-0515-M11 | packages/cli/src/main.ts | serve shutdown no longer ended the home's kept workers | `serve shutdown ends the home's kept workers` |

## T-0522 — a load check that does not end is ended and reported

| id | file | mutation | failing test |
|---|---|---|---|
| T-0522-M4 | packages/cli/src/code-reload.ts | a probe that hit its limit reported `finished: true`, so a check with no verdict counted as "does not load" | `a load check > that does not end is ended and reported, not waited for` |
| T-0522-M5 | packages/cli/src/main.ts | the serve's code watch was built without `onKept`, so a check that failed or did not finish said nothing on the error output | `the serve command's code watch > is given the change a restart already tried, a bounded check and a slow retry, and reports into the notice` |
| T-0522-M6 | packages/cli/src/code-reload.ts | `probeLoad` waited for the child without end, as before the fix | `a serve picks up changed code > a load check that does not finish leaves the old code, says so, and the next change is still taken up` (the output held only `serving …` for 45 s, as the owner's serve did for twelve hours) |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M4 | packages/cli/src/main.ts | `GET /v1/plugins` left out a loaded harness's models | `plugins over HTTP > GET /v1/plugins carries a harness's models with what it knows about each` |

## T-0548 — scheduled flows from a client

| id | file | mutation | failing test |
|---|---|---|---|
| T-0548-M1 | packages/cli/src/main.ts | `trigger rules` did not say a rule is paused | `operad trigger rules > lists each rule with where it came from` |

## T-0562 — a child's output is read from files, not pipes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0562-M1 | packages/cli/test/publish-install.test.ts | `run` sent a child's stdout to a pipe while reading the output file, so the captured answer was empty | `publishing and installing the packages > init retries a claude install that failed after config.json was written` |

## T-0591 — the memory plugin is one `plugin enable` offers

| id | file | mutation | failing test |
|---|---|---|---|
| T-0591-M1 | packages/cli/src/defaults.ts | `memory` was left out of `OPTIONAL_PLUGINS`, so `plugin enable memory` refused with `plugins.memory: no such plugin` | `plugin enable > memory is added from the shipped package and listed as enabled` |

## T-0607 — plugin and client calls name an object's type

| id | file | mutation | failing test |
|---|---|---|---|
| T-0607-M5 | packages/cli/src/main.ts | `show` listed a parent's children by the bare id again, so another type holding that id made the parent ambiguous | `operad list hierarchy > show lists a parent's children by its typed id even when another type holds the same id` |
| T-0607-M6 | packages/cli/src/main.ts | `history` kept only the resolved object's bare id, so a run of another type under the same id was shown | `operad command > history keeps a typed object's type when another type has a run under the same bare id` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M2 | packages/cli/src/main.ts | the run age subtracted a minute, so every run time was a minute short | `operad running line > object, step, step time, title, then the run age` |

## T-0675 — a new home starts with the assistant

| id | file | mutation | failing test |
|---|---|---|---|
| T-0675-M1 | packages/cli/src/defaults.ts | `defaultPluginsFor` returned the old `shell`, harnesses, `chat`, `pool` and `dev` list instead of the assistant's `chat`, `bot`, `memory` and the harnesses | `the distribution's defaults > a fresh home's config lists the assistant's plugins and the lead actions explicitly` |
| T-0675-M2 | packages/cli/src/defaults.ts | `dev:rework` was added back to `DEFAULT_LEAD_ACTIONS`, so a new home allowed an action of a plugin it leaves off | `the distribution's defaults > a fresh home's config lists the assistant's plugins and the lead actions explicitly` |
| T-0675-M3 | packages/cli/src/defaults.ts | `shell` and `dev` were left out of `OPTIONAL_PLUGINS`, so a home could not turn on plugins a new home leaves off | `plugin enable > the plugins a new home leaves off can be turned on` |

## T-0676 — a bare `operad` opens the default bot's new chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0676-M1 | packages/cli/src/main.ts | a bare `operad` passed no starting chat to the terminal client, so it opened the lists instead of the default bot's new chat | `operad with no command > creates the home and opens the default bot's new chat` |
| T-0676-M3 | packages/cli/src/main.ts | `operad init` did not print `created` before the claude install, so an install that failed left the line out | `publishing and installing the packages > init retries a claude install that failed after config.json was written` |

## T-0677 — operad installs pi when the machine has none

| id | file | mutation | failing test |
|---|---|---|---|
| T-0677-M4 | packages/cli/src/main.ts | a new home with no agent on `PATH` enabled no harness instead of `pi`, so init did not install one | `operad init finds the agent on PATH > no agent enables pi and installs operad's own copy, so init passes` |
| T-0677-M5 | packages/cli/src/main.ts | enabling `pi` installed operad's copy even when `pi` was on `PATH` | `operad init finds the agent on PATH > a new home with pi on PATH uses it and installs no pi of its own` |
| T-0677-M6 | packages/cli/src/main.ts | the HTTP plugin list never recorded an install line, so a client polling during the install saw no progress | `plugins over HTTP > GET /v1/plugins carries the line an install is on before the file names it` |

## T-0690 — an error does not print the whole usage

| id | file | mutation | failing test |
|---|---|---|---|
| T-0690-M1 | packages/cli/src/main.ts | an unknown command did not add the closest command | `a command line mistake > an unknown command names the closest command, then points at --help` (also the version and plugin command tests) |
| T-0690-M2 | packages/cli/src/main.ts | the catch dropped the command's own usage, so a missing argument printed no usage line | `a command line mistake > a missing argument prints the command's one-line usage` (also the missing subcommand test) |
| T-0690-M3 | packages/cli/src/main.ts | a usage error no longer ended with the line pointing at `operad --help` | `a command line mistake > an unknown command names the closest command, then points at --help` (and the other usage tests) |
| T-0690-M4 | packages/cli/src/main.ts | `resolveActionRequest` did not pass the action's one-line usage to `UsageError`, so a missing object id printed no usage line | `operad presentation commands > a missing object id prints the action's one-line usage` |
| T-0690-M5 | packages/cli/src/main.ts | the unknown-command candidates left out `registry.commandNames()`, so a mistyped plugin command named no closest command | `a command line mistake > a mistyped plugin command names the command it declares` |

## T-0691 — a command of a plugin that is off says so

| id | file | mutation | failing test |
|---|---|---|---|
| T-0691-M1 | packages/cli/src/main.ts | the check ignored `OPTIONAL_PLUGINS`, so a shipped plugin missing from the config was an unknown command | `a command line mistake > a shipped plugin the home has not turned on says it is off` |
| T-0691-M2 | packages/cli/src/main.ts | the check treated every name as off | `a command line mistake > a name no plugin has stays an unknown command` |

T-0691 rework: the two rows above were written without running the mutation. The rows below are the checks actually run, and replace them.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0691-M3 | packages/cli/src/main.ts | the check ignored `OPTIONAL_PLUGINS` (that clause replaced by `false`), so a shipped plugin missing from the config was an unknown command; replaces T-0691-M1 | `a command line mistake > a shipped plugin the home has not turned on says it is off` |
| T-0691-M4 | packages/cli/src/main.ts | `off` was always true; replaces T-0691-M2 | `a command line mistake > a name no plugin has stays an unknown command` (and eight others) |
| T-0691-M5 | packages/cli/src/main.ts | `off` ignored the loaded plugins (the `registry.names()` guard replaced by `true`), so a plugin that is on printed the disabled line | `a command line mistake > a plugin that is on still reaches its commands` |
| T-0691-M6 | packages/cli/src/main.ts | `off` was `disabled \|\| optional` with all three guards removed together | `a command line mistake > a plugin that is on still reaches its commands` |

Survived: replacing the `resolveCommand(...) === undefined` guard alone with `true`, or dropping `!enabledInConfig` alone, fails no test, because the `registry.names()` guard already covers a loaded plugin. Those two guards only matter when a plugin is enabled in the config but did not load.
| T-0694-M2 | packages/cli/src/main.ts | a pi entry without `module` skipped the install | `` `operad init` finds the agent on PATH > a pi entry written without a module still gets the install `` |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0692-M1 | packages/cli/src/main.ts | the loop over `PLUGIN_NEEDS[name]` was empty, so enabling dev turned on only dev | `plugin enable > enabling dev also enables pool and shell and names each` |
| T-0692-M2 | packages/cli/src/main.ts | the "already on" skip was removed, so a plugin already on was named again | `plugin enable > enabling dev also enables pool and shell and names each` |
| T-0695-M2 | packages/cli/src/main.ts | `pending` printed a standing item as `<plugin>:<item id>` again instead of its object | `Setup Dev on the command line > a piped dev.json proposes, and pending prints an id the item's actions take` |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0693-M1 | packages/cli/src/doctor.ts | a serve that does not answer was reported as answering (`serve.answering \|\| true`) | `operad doctor > serve not answering names operad serve` |
| T-0693-M2 | packages/cli/src/doctor.ts | a config.json that cannot be read still let the plugins load (`loadable = true` in the catch) | `operad doctor > a broken config.json is one problem and the rest is not loaded` |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0698-M1 | packages/cli/src/main.ts | the edit-distance limit was removed from `closestCommand` (`score > 99`) | `a command line mistake > a word nothing is near gets no closest line` |
| T-0698-M2 | packages/cli/src/doctor.ts | a setup problem whose prompt names a command in backticks lost its `next` | `operad doctor > dev on with pool off: the setup problem ends with the command to type` |
| T-0698-M3 | packages/cli/src/doctor.ts | the broken config.json problem's `next` went back to `operad doctor (after fixing config.json)` | `operad doctor > a broken config.json is one problem and the rest is not loaded` |
| T-0699-M1 | packages/cli/src/doctor.ts | an agent with a `loginBot` was given its own sign-in command again (`loginBot` ignored) | `operad doctor > an agent operad can log in gets operad bot:login, and --json carries the same next` |

## T-0743 — an agent that cannot carry a chat's level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0743-M1 | packages/cli/src/defaults.ts | `operad init` listed radian before claude and pi, so a new home preferred radian | `` `operad init` finds the agent on PATH > with radian, claude and pi on PATH, radian is not the first agent `` |
| T-0743-M5 | packages/cli/src/main.ts | the plugin list left out the access levels a harness carries | `plugins over HTTP > GET /v1/plugins carries a harness's models with what it knows about each` |

## T-0741 — serve stop reaches the supervisor

| id | file | mutation | failing test |
|---|---|---|---|
| T-0741-M1 | packages/cli/src/serve-stop.ts | `serve stop` ignored the supervisor file and signalled only the lock holder, so a stop during a reload signalled nothing and the supervisor started the next serve | `operad serve stop > a stop while a reload is in flight leaves no serve: the supervisor does not start the next one` |
| T-0749-M1 | packages/cli/src/serve-stop.ts | the supervisor record was trusted without checking its pid still runs a serve, so a reused pid was taken as the supervisor | `operad serve stop > a supervisor record whose pid is now another process is dropped, not signalled` |

## T-0730 — doctor says git is not installed

| id | file | mutation | failing test |
|---|---|---|---|
| T-0730-M1 | packages/cli/src/doctor.ts | the git line was added when git is installed instead of when it is not | `operad doctor > git not installed is an ok line with a note, and an installed git adds no line` |

## T-0787 — a serve context waits for work on its stores before they close

| id | file | mutation | failing test |
|---|---|---|---|
| T-0787-M7 | packages/cli/src/serve-close.ts | the serve context closed the stores without draining the views first, so standing work in flight met a closed store | `a serve context waits for standing work in flight before it closes the stores` |

## T-0791 — serve closes its context through one function

| id | file | mutation | failing test |
|---|---|---|---|
| T-0791-M2 | packages/cli/src/main.ts | serve closed the plugin store inline instead of calling `closeServeContext` | `serve ends its context through closeServeContext, not an inline close` |

## T-0802 — the cron source ships with the CLI

| id | file | mutation | failing test |
|---|---|---|---|
| T-0802-M1 | packages/cli/src/defaults.ts | `defaultPluginModule` no longer mapped `cron` to `@operad-io/source-cron`, so a fresh home named a package that does not exist | ``operad init` finds the agent on PATH > a fresh home loads cron from its package, so routines is a known command` |

## T-0809 — doctor names a listen address this machine does not have

| id | file | mutation | failing test |
|---|---|---|---|
| T-0809-M7 | packages/cli/src/doctor.ts | no line for a missing address while others were present | `a listen address this machine lacks is warned about, and is a problem only when none is left` |
| T-0809-M8 | packages/cli/src/doctor.ts | no problem line when no listen address was present | `a listen address this machine lacks is warned about, and is a problem only when none is left` |
| T-0809-M10 | packages/cli/src/main.ts | doctor asked serve on the first configured address, present or not | `a real home with a missing address listed first asks serve on the next one and warns` |
| T-0809-M11 | packages/cli/src/main.ts | the real doctor environment gave no listen addresses, so no warning was printed | `a real home with a missing address listed first asks serve on the next one and warns` |
| T-0809-M12 | packages/cli/src/main.ts | the listen addresses were checked with the HTTP interface turned off | `a real home with a missing address listed first asks serve on the next one and warns` |

## T-0811 — pair and doctor and the addresses serve skips

| id | file | mutation | failing test |
|---|---|---|---|
| T-0811-M5 | packages/cli/src/main.ts | pair took the first non-loopback address, present or not | `an address this machine lacks is passed over for the next one a phone can reach` |
| T-0811-M6 | packages/cli/src/main.ts | pair did not validate the listen entries | `an entry serve refuses is reported as refused, not as missing` |
| T-0811-M7 | packages/cli/src/doctor.ts | no line for an address serve does not answer on | `an address serve does not answer on is warned about, though this machine has it` |
| T-0811-M8 | packages/cli/src/main.ts | the real doctor did not report the silent addresses | `a real home names an address this machine has where serve does not listen` |
| T-0811-M9 | packages/cli/src/main.ts | doctor split the listen entries without validating them | `a real home with an entry serve refuses reports the refusal, not a missing address` |
| T-0811-M10 | packages/cli/src/doctor.ts | a refused entry was reported as a check that could not be made | `a real home with an entry serve refuses reports the refusal, not a missing address` |
| T-0811-M11 | packages/cli/src/main.ts | doctor took serve as answering only when the first address answered | `a real home names an address this machine has where serve does not listen` |
| T-0811-M13 | packages/cli/src/main.ts | doctor reported silent addresses with the HTTP interface turned off | `a real home with the interface off names no address where serve does not answer` |
## T-0812 — the plugin list offers the shipped plugins and describes each

| id | file | mutation | failing test |
|---|---|---|---|
| T-0812-M1 | packages/cli/src/main.ts | the list gave only the configured plugins | `GET /v1/plugins lists each shipped optional plugin the file does not name, off` |
| T-0812-M2 | packages/cli/src/main.ts | a shipped plugin the file keys by another name was offered again | `a shipped plugin the file keys by another name is not offered again` |
| T-0812-M3 | packages/cli/src/main.ts | an offered row had no version | `GET /v1/plugins lists each shipped optional plugin the file does not name, off` |
| T-0812-M4 | packages/cli/src/main.ts | enabling a plugin enabled none of the plugins it needs | `turning on a plugin the file does not name adds it and what it needs, and off keeps it` |
| T-0812-M5 | packages/cli/src/main.ts | a configured row had no description | ``GET /v1/plugins lists what `operad plugin list` prints, with where each comes from`` |
| T-0812-M6 | packages/cli/src/main.ts | an offered row had no description | `GET /v1/plugins lists each shipped optional plugin the file does not name, off` |
| T-0812-M7 | packages/cli/src/main.ts | `plugin list` printed no description | `memory is added from the shipped package and listed as enabled` |
| T-0812-M8 | packages/cli/src/main.ts | an install line was not put on the row being installed | `GET /v1/plugins carries the line an install is on before the file names it` |
| T-0812-M9 | packages/cli/src/main.ts | `serve` did not give the registry the optional plugins, so an offered row had no guide | `GET /v1/plugins lists each shipped optional plugin the file does not name, off` |
| T-0812-M10 | packages/cli/src/plugin-description.ts | a plugin not installed yet had no description | `a plugin installed on enable is described before its package is there, in the package's words` |
| T-0812-M11 | packages/cli/src/plugin-description.ts | the home's plugin project was not read | `a package in the home's plugin project gives its description on one line` |
| T-0812-M12 | packages/cli/src/plugin-description.ts | a loose path plugin took the `package.json` of the directory above | `a path plugin takes the package.json beside it or above its src, and no other` |
| T-0812-M13 | packages/dev/package.json | dev's description went back to naming itself | `every shipped plugin's package says in one line what it gives` |

## T-0810 — the terminal plugin behind serve

| id | file | mutation | failing test |
|---|---|---|---|
| T-0810-M64 | packages/cli/src/main.ts | serve did not hand its plugins' routes to the HTTP server | `a home that enables terminal serves it, and stopping serve ends its terminals` |
| T-0810-M65 | packages/cli/src/defaults.ts | `plugin enable terminal` was not offered | `a home that enables terminal serves it, and stopping serve ends its terminals` |

## T-0810 — enabling terminal installs its package

| id | file | mutation | failing test |
|---|---|---|---|
| T-0810-M66 | packages/cli/src/main.ts | only `claude` of the install-on-enable plugins was installed again, so enabling `terminal` installed nothing | `publishing and installing the packages > enabling terminal from the packed tarballs installs its package, which then loads` |
| T-0810-M67 | packages/cli/src/main.ts | only `claude`'s install omitted optional packages, so installing `terminal` brought back the other plugins' optional ones | `publishing and installing the packages > enabling terminal from the packed tarballs installs its package, which then loads` |

## T-0810 — terminal is described before it is installed

| id | file | mutation | failing test |
|---|---|---|---|
| T-0810-M68 | packages/cli/src/plugin-description.ts | `terminal` had no description for a home that has not installed it | `plugin descriptions > a plugin installed on enable is described before its package is there, in the package's words` |

## T-0813 — the guide of a plugin config.json does not name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0813-M1 | packages/cli/src/main.ts | opening the home did not share the optional plugins | `the tools opened in an agent's process answer it once the home was opened` |
| T-0813-M5 | packages/cli/src/main.ts | `operad mcp` did not pass the optional plugins to the tools server | ``operad mcp` answers it` |
## T-0814 — a question carries a command for the person to run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0814-M7 | packages/cli/src/main.ts | `operad pending` did not print the command on its own line | `operad pending shows a question's command > alone on its own line, and as the item's command in --json` |

## T-0814 rework 1 — `operad bot login` prints the command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0814-M9 | packages/cli/src/main.ts | `bot login` ended after its first line, without the question | `operad bot login > waits for the question serve asks and prints its command on its own line` |
| T-0814-M10 | packages/cli/src/login-command.ts | `bot login` waited with no `serve` running | `operad bot login > does not wait when no serve is running` |
| T-0814-M11 | packages/cli/src/login-command.ts | `bot login` went on waiting after the login ended | `operad bot login > stops waiting when the login ends without a question` |
| T-0814-M12 | packages/cli/src/login-command.ts | the end of the wait time did not end the command | `operad bot login > stops waiting after 30 seconds without a question` |
| T-0814-M13 | packages/cli/src/login-command.ts | the log was opened without change events, so the question `serve` asked was never seen | `operad bot login > waits for the question serve asks and prints its command on its own line` |
| | | | |
| T-0815-M6 | packages/cli/src/main.ts | serve gave its HTTP server no way to start a flow | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M7 | packages/cli/src/main.ts | `start home:<name>` was read as a pending id | `the run takes the params, reaches its end and records who started it`, `a flow already running is not started twice`, `a refused start says why and starts nothing` |
| T-0815-M8 | packages/cli/src/start-flow.ts | the params did not reach the run | `the run takes the params, reaches its end and records who started it`, `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M9 | packages/cli/src/start-flow.ts | a file that did not load gave no reason | `a refused start says why and starts nothing` |
| T-0815-M10 | packages/cli/src/start-flow.ts | a plugin's flow started by hand | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M11 | packages/cli/src/start-flow.ts | params that are not an object were accepted | `a refused start says why and starts nothing`, `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M12 | packages/cli/src/main.ts | params that are not JSON failed without naming `--params` | `a refused start says why and starts nothing` |
| T-0815-M13 | packages/cli/src/start-flow.ts | a flow that cannot start was not answered as a refusal | `a refused start says why and starts nothing` |
| T-0815-M14 | packages/cli/src/start-flow.ts | a flow already running was not refused as running | `a flow already running is not started twice` |
| T-0815-M16 | packages/cli/src/start-flow.ts | who started the run was not recorded | `the run takes the params, reaches its end and records who started it`, `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M18 | packages/cli/src/main.ts | extra arguments to a start were ignored | `a refused start says why and starts nothing` |
| | | | |
| T-0815-M21 | packages/cli/src/main.ts | the run process did not fail a run of a home flow that does not load | `a run of a flow whose file no longer loads fails, or is handed to its own process to fail` |

## T-0817 — what the reviews of the terminal tasks found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0817-M27 | packages/cli/src/main.ts | serve started no plugin when the trigger rules could not be loaded | `serve whose trigger rules cannot be loaded still serves terminals` |

## T-0819 — follow-ups of the home flows' listing and start

| id | file | mutation | failing test |
|---|---|---|---|
| T-0819-M1 | packages/cli/src/main.ts | only a first argument `home:` took the home-flow start, as before | `--params may come before the flow` |
| T-0819-M2 | packages/cli/src/main.ts | `operad history` left out who started the run | `the run's history says who started it` |
| T-0819-M3 | packages/cli/src/main.ts | the run process failed a run of a flow `serve` holds | `a run of a flow serve holds > is not failed while the file on disk does not load` |
| T-0819-M4 | packages/cli/src/main.ts | `serve` did not tell the run process it holds the flow | `a run serve starts from the flow it holds waits for a file that loads` |

## T-0820 — the login question says its command once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0820-M7 | packages/cli/src/main.ts | `operad pending` left the command out | `operad pending shows a question's command > alone on its own line, and as the item's command in --json` |
| T-0820-M8 | packages/cli/src/login-command.ts | `operad bot login` printed the prompt without the command | `operad bot login > waits for the question serve asks and prints its command on its own line` |

## T-0821 — a question's command in `history --json`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0821-M5 | packages/cli/src/main.ts | `history --json` left the command out | `the run's history shows a question's command, and --json carries it` |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M1 | packages/cli/src/defaults.ts | a new home left `telegram` off | `the distribution's defaults > a fresh home turns every shipped plugin on, and lists the lead actions explicitly` |
| T-0816-M2 | packages/cli/src/defaults.ts | `dev` came before `pool`, which it needs | `the distribution's defaults > every plugin a plugin of a fresh home needs is on and listed before it` |
| T-0816-M3 | packages/cli/src/defaults.ts | the agents found no longer came first among the harnesses | `the distribution's defaults > a fresh home puts the agents it finds first among the harnesses` |
| T-0816-M4 | packages/cli/src/main.ts | init installed pi's library beside another agent | ``operad init` finds the agent on PATH > a new home with another agent installs no pi` |
| T-0816-M5 | packages/cli/src/main.ts | doctor was not told of the agents that are not set up | `serve on a new home with nothing set up > with only a signed-in claude, nothing waits: the pi that is not there asks for no login` |
| T-0816-M6 | packages/cli/src/doctor.ts | a home with no agent set up passed doctor | `operad doctor > an agent that is not set up is no problem, unless no agent is set up` |

## T-0816 — terminal on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M33 | packages/cli/src/defaults.ts | a new home left `terminal` off | `the distribution's defaults > a fresh home turns every shipped plugin on, and lists the lead actions explicitly` |
| T-0816-M34 | packages/cli/src/main.ts | `init` waited for the package of `terminal`, so a failed download failed it | `terminal in a new home of the packed CLI > no start fails with a download that does, and the next start installs and loads it` |
| T-0816-M35 | packages/cli/src/main.ts | serve installed nothing after its start | `terminal in a new home of the packed CLI > no start fails with a download that does, and the next start installs and loads it` |
| T-0816-M36 | packages/cli/src/main.ts | serve did not reload after it installed | `terminal in a new home of the packed CLI > no start fails with a download that does, and the next start installs and loads it` |
| T-0816-M37 | packages/cli/src/after-start.ts | a failed install failed serve instead of being reported | `installing after the start > reports a failure as one line and goes on, without failing` |
| T-0816-M38 | packages/cli/src/after-start.ts | the next install started after a stop | `installing after the start > a stop ends it quietly: no report, and nothing more starts` |
| T-0816-M39 | packages/cli/src/stand-in/terminal/plugin.ts | the stand-in said it was set up | `terminal in a new home of the packed CLI > no start fails with a download that does, and the next start installs and loads it` |

## T-0826 — an agent signed out or too old is not set up

| id | file | mutation | failing test |
|---|---|---|---|
| T-0826-M9 | packages/cli/src/main.ts | doctor ignored what a passing check reports missing | `` `operad init` with an agent that needs the person > a claude older than the floor is not set up, init passes, and doctor lists a problem `` |
| T-0826-M10 | packages/cli/src/main.ts | init passed with an enabled plugin that did not load | `` `operad init` still fails on a real failure > a plugin that cannot load, beside plugins that load `` |
| T-0826-M11 | packages/cli/src/main.ts | init passed when no plugin at all loaded | `` `operad init` still fails on a real failure > a plugin that cannot load, as the only plugin `` |

## T-0835 — doctor's next command for an agent not set up

| id | file | mutation | failing test |
|---|---|---|---|
| T-0835-M1 | packages/cli/src/doctor.ts | doctor told an agent not set up to run `operad init` | `operad doctor > an agent that is not set up names the command its reason quotes, or says to set it up` |
| T-0835-M2 | packages/cli/src/main.ts | doctor did not mark an agent whose passing check reports it missing | `` `operad init` with an agent that needs the person ``; `serve on a new home with nothing set up > with only a signed-out claude, …` and `… a too old claude, …` |
## T-0831 — review findings of the offered shipped plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0831-M1 | packages/cli/src/plugin-description.ts | a `file:` module that names no file threw again | `plugin descriptions > a file: module that names no file here has no description` |
| T-0831-M2 | packages/cli/src/main.ts | an install over HTTP kept no progress line | `plugins over HTTP > turning on claude from its offered row installs it, shows the line it is on and adds it` |
| T-0831-M4 | packages/cli/src/main.ts | init skipped pi whenever another agent was there | ``operad init` finds the agent on PATH > a home with another agent still moves the pi it already names, and retries it` |
| T-0831-M5 | packages/cli/src/main.ts | a missing agent kept its access levels | `plugins over HTTP > a harness whose agent is not on the machine carries no access levels` |
| T-0831-M12 | packages/cli/src/defaults.ts | claude had no guide stand-in | `the claude guide operad carries is the package's own` |
| T-0831-M18 | packages/cli/src/main.ts | the plugin list loaded without the stand-in | `plugins over HTTP > a plugin whose package is not installed is listed with its stand-in's version` |

## T-0836 — serve moves operad's own pi to the pin

| id | file | mutation | failing test |
|---|---|---|---|
| T-0836-M1 | packages/cli/src/main.ts | serve installed only the `INSTALL_AFTER_START` entries, not a pi the home holds | `serve on a home with operad's pi at an older pin > moves it once it is serving, and reloads` |
| T-0836-M4 | packages/cli/src/main.ts | a bare operad moved the home's pi itself before it started | `` `operad init` finds the agent on PATH > a bare operad leaves an older copy for serve to move `` |
| T-0836-M5 | packages/cli/src/main.ts | a failed move of pi was logged as `not set up` | `serve on a home with operad's pi at an older pin > a failed move is logged, and serve goes on with the copy it has` |
| T-0836-M6 | packages/cli/src/main.ts | the pi install did not get the abort signal, so a stop of serve waited for the download | `serve on a home with operad's pi at an older pin > a stop of serve ends a move under way` (timed out) |
| T-0836-M7 | packages/cli/src/main.ts | serve counted only a completely installed pi as one the home holds, so a move left part done was not run again | `serve on a home with operad's pi at an older pin > runs a move that was left part done again` (timed out) |
| T-0839-M10 | packages/cli/src/main.ts | serve did not give the server the watch of started plugins | `serve before a plugin has started > says the plugin is starting, and an open stream gets its events once it runs` |
| T-0839-M11 | packages/cli/src/main.ts | serve counted only plugins awaiting an install as starting | `serve before a plugin has started > says the plugin is starting, and an open stream gets its events once it runs` |
| T-0839-M12 | packages/cli/src/after-start.ts | a plugin that is off counted as awaiting its install | `the plugins awaiting their install > are those that are on and have a stand-in loading for them` |
| T-0839-M13 | packages/cli/src/after-start.ts | a plugin with nothing to install stayed awaited | `the plugins awaiting their install > stay while a reload will load them, and leave when none will` |
| T-0839-M14 | packages/cli/src/after-start.ts | a plugin whose install failed stayed awaited | `the plugins awaiting their install > stay while a reload will load them, and leave when none will` |
| T-0839-M15 | packages/cli/src/main.ts | serve answered `404` for a plugin awaiting its install | `serve while it installs the terminal package > says terminals are starting, and that there are none once the install has failed` |
| T-0839-M16 | packages/cli/src/main.ts | serve did not tell the install which plugins await it, so a failed one stayed starting | `serve while it installs the terminal package > says terminals are starting, and that there are none once the install has failed` |
| T-0841-M1 | packages/cli/src/after-start.ts | an awaited plugin whose package another process installed was dropped and not reloaded | `the plugins awaiting their install > are loaded by a reload when another process installed their package` |
| T-0841-M2 | packages/cli/src/after-start.ts | a plugin that was not awaited and had nothing to install counted as arrived | `the plugins awaiting their install > are loaded by a reload when another process installed their package` |
| T-0841-M3 | packages/cli/src/main.ts | serve did not tell the install whether a package had arrived | `serve while it installs the terminal package > reloads when another process installed the package meanwhile` (timed out) |
| T-0841-M4 | packages/cli/src/main.ts | serve decided which plugins await an install after they had loaded | `serve while it installs the terminal package > reloads when the package arrived while the plugins were loading` (timed out) |
| T-0844-M7 | packages/cli/src/code-reload.ts | every failure to start the check counted as a missing runtime | `a reload whose runtime is missing > a runtime that is there and cannot start is reported at once` (packages/cli/test/code-reload.test.ts) |
| T-0844-M8 | packages/cli/src/code-reload.ts | a process that waits in place did not wait for a missing runtime | `a reload whose runtime is missing > a process that waits in place waits for it, then goes on with the change` (packages/cli/test/code-reload.test.ts) |
| T-0844-M9 | packages/cli/src/code-reload.ts | a process that waits in place waited for a missing runtime without end | `a reload whose runtime is missing > a process that waits in place fails once the retry period has passed` (packages/cli/test/code-reload.test.ts) |

## T-0846 — follow-ups to waiting for a missing runtime

| id | file | mutation | failing test |
|---|---|---|---|
| T-0846-M1 | packages/cli/src/code-reload.ts | the runtime was looked for only after the start had failed | `a reload whose runtime is missing > a runtime that appears right after the start failed is waited for` (packages/cli/test/code-reload.test.ts) |
| T-0846-M2 | packages/cli/src/code-reload.ts | a wait for a missing runtime did not read the files again | `a reload whose runtime is missing > a process that waits in place goes on when the change is reverted, runtime or not` (packages/cli/test/code-reload.test.ts) |
| T-0846-M3 | packages/cli/src/code-reload.ts | a process that waits in place ignored the retry period it was given | `a reload whose runtime is missing > a process that waits in place fails after the retry period it was given` (packages/cli/test/code-reload.test.ts) |
| T-0846-M4 | packages/cli/src/main.ts | a run's process was not given `OPERAD_RELOAD_RETRY_MS` | `the serve command's code watch > and a run's process waits for a missing runtime as long as serve does` (packages/cli/test/code-reload.test.ts) |
| T-0846-M5 | packages/cli/src/code-reload.ts | the timer of the retry period was left when the wait ended on a reverted change | `a reload whose runtime is missing > a process that waits in place goes on when the change is reverted, runtime or not` (packages/cli/test/code-reload.test.ts) |

## T-0851 — operad's own pi runs without Node

| id | file | mutation | test that fails |
| --- | --- | --- | --- |
| T-0851-M8 | packages/cli/src/doctor.ts | doctor named the bare `pi` sign-in command for an agent with a command line of its own | `operad doctor > an agent with a command line of its own signs in with it` |
| T-0851-M9 | packages/cli/src/main.ts | doctor was not given the agent's command line | `operad doctor > a real home with only operad's own pi and no bot names the command that runs it` |
## T-0849: operad no longer ships radian

| id | file | mutation | failing test |
|---|---|---|---|
| T-0849-M3 | packages/cli/src/main.ts | `init` counted a skipped plugin as one that did not load | `an installed operad over a home that has radian on > init passes, doctor lists no problem for it, and a load check finds nothing` |
| T-0849-M4 | packages/cli/src/main.ts | `doctor` was not told a plugin was skipped | `an installed operad over a home that has radian on > init passes, doctor lists no problem for it, and a load check finds nothing` |
| T-0849-M5 | packages/cli/src/doctor.ts | `doctor` listed a skipped plugin as one that did not load | `operad doctor > a plugin the load skips is an ok line that says why` |
| T-0849-M6 | packages/cli/src/main.ts | `plugin check` did not say the line of a skipped plugin | `an installed operad over a home that has radian on > plugin check says the line, and plugin add installs the package for the entry the file has` |
| T-0849-M7 | packages/cli/src/main.ts | `plugin add` refused the package of a skipped entry as a name already configured | `an installed operad over a home that has radian on > plugin check says the line, and plugin add installs the package for the entry the file has` |
| T-0849-M8 | packages/cli/src/main.ts | `plugin add` told the person to enable an entry that was already on | `an installed operad over a home that has radian on > plugin check says the line, and plugin add installs the package for the entry the file has` |
| T-0849-M9 | packages/cli/src/defaults.ts | radian had no stand-in, so a home naming it got an import failure | `an installed operad over a home that has radian on > init passes, doctor lists no problem for it, and a load check finds nothing` |
| T-0849-M10 | packages/cli/src/defaults.ts | a new home turned radian on | `the distribution's defaults > a fresh home turns every shipped plugin on, and lists the lead actions explicitly` |
| T-0849-M11 | packages/cli/src/defaults.ts | `init` counted a radian on `PATH` as an agent | ``` `operad init` finds the agent on PATH > a radian on PATH is no agent of a new home: init installs its own pi ``` |
| T-0849-M12 | packages/cli/package.json | the CLI depended on the radian harness again | `the packages a publish needs > the CLI depends on no package whose runtime code imports a third-party package` |
| T-0849-M16 | packages/cli/src/main.ts | `plugin add` of a skipped entry left `config.json` unwritten, so a running `serve` did not reload and no next step was printed | `an installed operad over a home that has radian on > a running serve takes up plugin add and then plugin enable, without a restart` |

## T-0853: follow-ups of dropping radian

T-0849-M6 and T-0849-M7 name their test without its `, turned off` ending; T-0853-M4 and T-0853-M5 run them again. T-0849-M8 broke behaviour that is gone: an entry already on is now turned off (T-0849-M16).

| id | file | mutation | failing test |
|---|---|---|---|
| T-0853-M1 | packages/cli/src/main.ts | `plugin add` took the package only for an entry the load had skipped, so an entry that was off was a name clash | `an installed operad over a home that has radian on > plugin add installs the package for an entry that is off, which the skip line also reaches` |
| T-0853-M2 | packages/cli/src/main.ts | a skipped entry's row had no line saying why | `an installed operad over a home that has radian on > init passes, doctor lists no problem for it, and a load check finds nothing` |
| T-0853-M3 | packages/cli/src/main.ts | a skipped entry was listed as shipped | `plugins over HTTP > an entry the load skips is not listed as shipped, and its row says why` |
| T-0853-M4 | packages/cli/src/main.ts | `plugin check` did not say the line of a skipped plugin | `an installed operad over a home that has radian on > plugin check says the line, and plugin add installs the package for the entry the file has, turned off` |
| T-0853-M5 | packages/cli/src/main.ts | `plugin add` took the package of a skipped entry only when the home did not lack it | `an installed operad over a home that has radian on > plugin check says the line, and plugin add installs the package for the entry the file has, turned off` |
| T-0853-M7 | packages/cli/src/main.ts | the plugin list loaded a skipped entry, so the failed load was cached and a package that arrived later stayed without a version | `plugins over HTTP > a skipped entry is not loaded by a list, so the next list reads a package that has arrived` |
## T-0854 — operad installs its own pi whenever none is on PATH

| id | file | mutation | caught by |
|---|---|---|---|
| T-0854-M1 | packages/cli/src/main.ts | serve ran the pi install only for the `INSTALL_AFTER_START` entries, so a home with a claude and no pi got none | ``` serve on a home with no pi of operad's own > installs it beside a claude on PATH once it is serving, and reloads ``` |
| T-0854-M2 | packages/cli/src/main.ts | the install ignored a `pi` on `PATH` | ``` serve on a home with no pi of operad's own > installs nothing when pi is on PATH ``` |
| T-0854-M3 | packages/cli/src/main.ts | `init` and a bare `operad` failed when the pi download failed | ``` `operad init` finds the agent on PATH > a pi download that fails says why and does not fail init, and init again installs it ``` |
| T-0854-M4 | packages/cli/src/main.ts | a `pi` turned off in `config.json` was installed all the same | ``` `operad init` finds the agent on PATH > a home where pi is off stays off, and nothing is installed ``` |
| T-0854-M5 | packages/cli/src/main.ts | `init` waited for the pi download in a new home with a claude | ``` `operad init` finds the agent on PATH > init does not wait for pi in a new home with another agent ``` |
| T-0854-M6 | packages/cli/src/main.ts | a failed first install of pi was reported as a copy not moved to the pin | ``` serve on a home with no pi of operad's own > goes on when the download fails, says why, and the next start installs it ``` |
| T-0855-M4 | packages/cli/src/main.ts | a bare `operad` beside a claude installed a pi the project named and had not completed | ``` `operad init` finds the agent on PATH > a bare operad beside a claude leaves a copy never completed to serve ``` |
| T-0855-M5 | packages/cli/src/main.ts | `init` took every failure of pi's install as a failed download | ``` `operad init` finds the agent on PATH > init fails on a plugins/package.json that is not valid ```, `> init fails on a plugins/package.json it may not read`, `> init fails when the pi install is refused a permission` |

## T-0856 — a client install is answered at once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0856-M1 | packages/cli/src/plugin-installs.ts | a started install did not answer its request | ``` plugins over HTTP > turning on claude answers before its install ends, and the list shows the line and then the end ``` |
| T-0856-M2 | packages/cli/src/plugin-installs.ts | a second request started its own install | ``` plugins over HTTP > a second request to turn a plugin on joins the install that is running ``` |
| T-0856-M3 | packages/cli/src/plugin-installs.ts | a failed install was dropped from the list | ``` plugins over HTTP > a failed install stays in the list with its reason until the plugin is asked for again ``` |
| T-0856-M4 | packages/cli/src/main.ts | an install from npm was answered only at its first line or its end | ``` plugins over HTTP > a package that is not an operad plugin fails in the list with its reason ``` |
| T-0856-M6 | packages/cli/src/main.ts | turning a plugin off kept how its install failed | ``` plugins over HTTP > turning a plugin off drops how its install failed ``` |
| T-0856-M7 | packages/cli/src/main.ts | the lines of a switch install were not kept | ``` plugins over HTTP > turning on claude answers before its install ends, and the list shows the line and then the end ``` |
| T-0856-M8 | packages/cli/src/main.ts | a reload did not wait for a client install | ``` serve while it runs an install a client asked for > keeps a change until the install has ended, and then reloads ``` |
| T-0856-M10 | packages/cli/src/main.ts | the reload after the own install of serve did not wait for a client install | ``` serve while it runs an install a client asked for > keeps the reload for its own install until the client's has ended ``` |
| T-0856-M12 | packages/cli/src/main.ts | a stop of serve did not end a client install | ``` serve while it runs an install a client asked for > ends the install when it is stopped ``` |

## T-0856 — a reload keeps the failed installs

| id | file | mutation | failing test |
|---|---|---|---|
| T-0856-M13 | packages/cli/src/main.ts | a reloading serve did not hand its failed installs on | ``` serve while it runs an install a client asked for > lists a failed install again after each reload ``` |
| T-0856-M14 | packages/cli/src/main.ts | a stopped serve handed its failed installs on too | ``` serve while it runs an install a client asked for > lists no failed install after a stop ``` |
| T-0856-M15 | packages/cli/src/plugin-installs.ts | a failure was taken over although the home had changed for it | ``` serve while it runs an install a client asked for > drops a failed install over a reload when the configuration of its package changed ``` |
| T-0856-M16 | packages/cli/src/main.ts | what the home holds for an install left out the package | ``` serve while it runs an install a client asked for > drops a failed install over a reload when its package has arrived ``` |

## T-0857 — follow-ups of the first-login reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0857-M4 | packages/cli/src/main.ts | `init` failed on a pi install that ended without the library or waited too long for another | ``` `operad init` finds the agent on PATH > a pi install that ends well without the library does not fail init ```, `> a pi install that waits too long for another install does not fail init` |
| T-0857-M5 | packages/cli/src/main.ts | turning a plugin off did not end the install that would turn it on | ``` plugins over HTTP > turning off a plugin the file names ends its install, and it stays off ``` |
| T-0857-M6 | packages/cli/src/main.ts | turning off a shipped plugin the file does not name was refused while it was being installed | ``` plugins over HTTP > turning off a plugin the file does not name yet ends its install, and it stays off ``` |
| T-0857-M7 | packages/cli/src/main.ts | an install that was ended still turned its plugin on | ``` plugins over HTTP > an install that ends well after its plugin was turned off turns nothing on ``` |
| T-0857-M8 | packages/cli/src/plugin-installs.ts | a request that joined a running install was not told how it ended | ``` plugins over HTTP > each request that joins an install is recorded and logged with its caller ``` |
| T-0857-M9 | packages/cli/src/main.ts | a successful install from npm was not handed over a reload | ``` serve while it runs an install a client asked for > lists an install from npm that succeeded after the reload it causes ``` |
| T-0857-M10 | packages/cli/src/plugin-installs.ts | the file of handed-on installs stayed after it was read | ``` serve while it runs an install a client asked for > removes the file of the failed installs once it has read it ``` |
| T-0857-M13 | packages/cli/src/main.ts | the install of a switch was not given the signal that a stop aborts | ``` serve while it runs an install a client asked for > ends the install of a switch when it is stopped ``` |

## T-0858 — lookups pass over the desktop app's pi wrapper

| id | file | mutation | failing test |
|---|---|---|---|
| T-0858-M7 | packages/cli/src/main.ts | a wrapper counted as a pi on PATH for the install of the home's copy | `` `operad init` finds the agent on PATH > the desktop app's pi wrapper is no pi: init installs its own, then moves it `` |
| T-0858-M8 | packages/cli/src/main.ts | the detection of agents counted a wrapper | `` `operad init` finds the agent on PATH > the desktop app's pi wrapper is no pi: init installs its own, then moves it `` |
| T-0865-M1 | packages/cli/test/publish-install.test.ts | `plugin enable claude` installed with the machine's cache again (`BUN_INSTALL_CACHE_DIR` removed from its environment) | `publishing and installing the packages > enabling claude from the packed tarballs installs the SDK without a platform package` |
| T-0865-M2 | packages/cli/test/heavy/fresh-home-serve.test.ts | `init` and `serve` installed with the machine's cache again (`BUN_INSTALL_CACHE_DIR` removed from their environment) | `serve on a new home with nothing set up > with no agent but operad's pi and no token, only the bot's login waits` |
| T-0865-M3 | packages/cli/test/init-agents.test.ts | `init` ran without the cache the test made (`BUN_INSTALL_CACHE_DIR` not set) | `` `operad init` finds the agent on PATH > with no agent, init installs its own pi and passes `` |

## T-0866 — flaky-tests review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0866-M2 | packages/cli/test/serve-file.ts | the wait did not look at whether serve had ended | `waiting for a file serve writes > throws once serve has exited without writing it` |
| T-0866-M3 | packages/cli/test/serve-file.ts | the wait ignored its deadline | `waiting for a file serve writes > throws once the deadline is past while serve still runs` |
| T-0866-M4 | packages/cli/test/publish-install.test.ts | `serve` was not told of the test's own cache (`BUN_INSTALL_CACHE_DIR` left as the file's) | `terminal in a new home of the packed CLI > init does not wait for the download, and a stop of serve ends it` |

## T-0869 — stdin of a plugin command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0869-M1 | packages/cli/src/main.ts | the text read from stdin was not passed to the command | `stdin of a plugin command > memory search finds by the text of a query given as JSON on stdin` |
| T-0869-M3 | packages/cli/src/main.ts | the real command did not look whether stdin is a terminal | `stdin of a plugin command > the real command reads nothing from a terminal` |
| T-0869-M4 | packages/cli/src/stdin.ts | a silent pipe gave an empty text, not no input | `stdin of a plugin command > a stream that stays silent is no input and is released` |
| T-0869-M5 | packages/cli/src/stdin.ts | a pipe that ended empty gave an empty text, not no input | `stdin of a plugin command > a stream is read to its end, and an empty one is no input` |

## T-0870 — follow-ups of plugin command stdin

| id | file | mutation | failing test |
|---|---|---|---|
| T-0870-M10 | packages/cli/src/stdin.ts | giving up on a silent stream was not reported | `stdin of a plugin command > a stream that stays silent is no input and is released` |
| T-0870-M11 | packages/cli/src/main.ts | the real command said nothing when it gave up on a silent pipe | `stdin of a plugin command > the real command reads a pipe, and ends on an empty or a silent one` |

## T-0876 — a quiet first run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0876-M1 | packages/cli/src/main.ts | `init` printed the checks that are only not set up | ``operad init` finds the agent on PATH > with no agent, init installs its own pi and passes` |
| T-0876-M2 | packages/cli/src/main.ts | `init` ended without the next step | ``operad init` says what to do next > a home with the bot off ends with a line that promises no chat` |
| T-0876-M3 | packages/cli/src/main.ts | a failed `init` also printed the next step | ``operad init` still fails on a real failure > a plugin that cannot load, beside plugins that load` |
| T-0876-M4 | packages/cli/src/main.ts | the next step promised a chat with the bot off | ``operad init` says what to do next > a home with the bot off ends with a line that promises no chat` |
| T-0894-M1 | packages/cli/test/heavy/http.test.ts | the test configured a port picked before serve started (the old way), and another listener held it when serve bound | `operad serve http > serve resolves ids from no directory: a bare id is not scoped to where serve started` (`the server never printed its address`, stderr `cannot listen on 127.0.0.1 port ...`) |

## T-0900 — serve startup review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0900-M4 | packages/cli/test/heavy/settings.test.ts | the GET asked the first serve's address after the reload had replaced that serve, as a late GET would | `operad settings > a running serve answers GET and POST /v1/settings and sees what the CLI wrote` (`ECONNREFUSED`) |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M12 | packages/cli/test/shipped-guides.test.ts | a word after `operad` at the start of a code span was no longer a command | `the guides operad ships > a command is told from the word operad in a sentence` |
| T-0873-M13 | packages/cli/test/shipped-guides.test.ts | the kernel's verbs were left out of the commands looked for | `the guides operad ships > every verb of the command line is a command outside a code span too` |
| T-0891-M1 | packages/cli/src/main.ts | `serve` never started the look for a claude installed later | `claude and a home's default bot > serve turns on a claude installed later; signed in, new chats use claude` (`packages/cli/test/heavy/serve-claude-install.test.ts`) |
| T-0891-M2 | packages/cli/src/agent-watch.ts | the look went on after it first found the agent | `the look for an agent installed later > adopts it at the look that first finds it, once` (`packages/cli/test/agent-watch.test.ts`) |
| T-0891-M3 | packages/cli/src/main.ts | `operad` added no install folder to `PATH` | `claude and a home's default bot > a home made with a signed-in claude in an install folder has it on and no login item` (`packages/cli/test/heavy/serve-claude-install.test.ts`) |
| T-0891-M4 | packages/cli/src/agent-path.ts | the install folders went before what `PATH` names | `the folders agents are usually installed in > follow what PATH names, once each` (`packages/cli/test/agent-path.test.ts`) |
| T-0891-M6 | packages/cli/src/main.ts | claude turned off during its install was not written off when it was on the machine | `plugins over HTTP > claude turned off during its install, when it is on the machine, leaves the right entry` (`packages/cli/test/plugins-http.test.ts`) |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M12 | packages/cli/test/shipped-guides.test.ts | a word after `operad` at the start of a code span was no longer a command | `the guides operad ships > a command is told from the word operad in a sentence` |
| T-0873-M13 | packages/cli/test/shipped-guides.test.ts | the kernel's verbs were left out of the commands looked for | `the guides operad ships > every verb of the command line is a command outside a code span too` |
| T-0902-M1 | packages/cli/src/code-reload.ts | the load check reported a problem, so the serve kept its old code | `operad settings > a running serve answers GET and POST /v1/settings and sees what the CLI wrote` (`serve did not reload`, with the serve's reason, in 0.8 s; the earlier test timed out after 30 s with no output) |
| T-0902-M2 | packages/cli/src/code-reload.ts | the supervisor waited 45 s before it started the new serve | `operad settings > a running serve answers GET and POST /v1/settings and sees what the CLI wrote` (timed out, and printed `stopped at the reload` with the serve's output) |

## T-0910 — follow-ups of the settings serve test

| id | file | mutation | failing test |
|---|---|---|---|
| T-0910-M1 | packages/cli/test/watch-serve.ts | the reload matched only when `settings` was the first changed label | `the address after a settings reload > is found wherever settings stands among the changed labels` |
| T-0910-M2 | packages/cli/test/watch-serve.ts | a kept change failed the wait although code had changed outside the test | `watching a serve > waits for the next try when code changed outside the test` |
| T-0910-M3 | packages/cli/test/watch-serve.ts | the test's own settings write counted as a change from outside | `code changed since a snapshot > counts code files, not settings files` |

| T-0913-M1 | packages/cli/test/heavy/reload.test.ts | the engine change wrote its marker into the checkout's engine package again | `no test writes into the checkout > no source of a test does it` |
| T-0913-M2 | packages/cli/test/heavy/reload.test.ts | the serve of the engine change ran from the checkout, not from the copy the marker is written into | `a reload with two listen addresses > a bind that keeps failing after a engine change leaves the old code serving both addresses; the next real change reloads` |

| T-0906-M8 | packages/cli/src/main.ts | the home directory was told as the folder | `operad with no command > tells the terminal app the folder it was started in, but not the home directory or the operad home` |
| T-0906-M9 | packages/cli/src/main.ts | the operad home and its folders were told | `operad with no command > tells the terminal app the folder it was started in, but not the home directory or the operad home` |

## T-0890 — a bot proposes plugin switches and settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M12 | packages/cli/src/main.ts | the command line switched no plugin for an approval | `a plugin change a bot's chat proposes > approved from the command line, with the plugins it needs, they are all turned on` |
| T-0890-M13 | packages/cli/src/main.ts | opening a home did not share what each plugin needs | `a plugin change a bot's chat proposes > the tools server a harness starts names the plugins that are turned on with one` |
| T-0890-M14 | packages/cli/src/main.ts | serve did not tell an approval that its install failed | `an approved switch in serve > is confirmed, says an install goes on, and tells one that failed` |

## T-0890 — review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M22 | packages/cli/src/stand-in/terminal/plugin.ts | terminals that are not installed named `operad` commands again | `the check of terminals whose package is not installed > says to turn the plugin on again and names no operad command` |
| T-0890-M23 | packages/cli/src/main.ts | `serve` did not look for a stand-in's package after its start, so one that arrived with `config.json` unchanged loaded at no reload | `serve while it installs the terminal package > reloads once an approved turn-on-again has installed the package, with config.json as it was` |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M1 | packages/cli/src/after-start.ts | a guide-only stand-in was not awaited, so installing the package reloaded nothing | `include a plugin whose stand-in is a guide alone` |

## T-0925 — follow-ups (2)

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M2 | packages/cli/src/after-start.ts | an arrival was counted while another process held the install lock | `count an arrival only after another process's install lock is released` |
| T-0925-M3 | packages/cli/src/after-start.ts | the single-package arrival check ignored another process's install lock | `count an arrival only after another process's install lock is released` |
## T-0923 — the task row leads the wait it announces

| id | file | mutation | failing test |
|---|---|---|---|
| T-0923-M1 | packages/cli/test/heavy/setup-dev-live.test.ts | the test waited for the task row and then read `pending` once, in the order the announce step does not guarantee; the announce step's gap between the row and the wait was held at 1 s, as load can | `a repository Setup Dev registers in a running serve > gets its confirmed task started without a restart, with dev off before approval` (seen as `Received: "nothing is waiting"`; a race, so only when the row leads the wait) |

## T-0917 — the Windows process layer, part 3

| id | file | mutation | failing test |
|---|---|---|---|
| T-0917-M1 | packages/cli/src/serve-stop.ts | the Windows stop request named the lock's holder but not a supervisor that answered | `operad serve stop on Windows > the request names the lock holder and the supervisor that answered` (`packages/cli/test/serve-stop-windows.test.ts`) |
| T-0917-M2 | packages/cli/src/code-reload.ts | a request naming the supervisor did not stop it from starting another serve | `a supervisor and the stop request file > a request naming the supervisor starts no further serve and waits for the one it has` (`packages/cli/test/supervise-request.test.ts`) |
| T-0917-M3 | packages/cli/src/main.ts | the serve pipe was not closed when the command returned | `serve on Windows > listens before the lock, watches the request, removes a foreign one and closes the pipe` (`packages/cli/test/serve-windows.test.ts`) |
| T-0917-M4 | packages/cli/src/serve-stop.ts | a serve about to supervise its reload did not record itself before releasing the lock | `a serve about to supervise its reload > records itself before the lock is released, but only when it reloads` (`packages/cli/test/serve-stop-windows.test.ts`) |
| T-0917-M5 | packages/cli/src/code-reload.ts | the Windows supervisor killed its child on a signal instead of letting the console reach it | `a supervisor and the stop request file > a signal on Windows stops the supervisor without killing its child` (`packages/cli/test/supervise-request.test.ts`) |
| T-0917-M6 | packages/cli/src/main.ts | a run was started with a plain attached `Bun.spawn` instead of the runtime's detached start | `a process serve starts that must outlive it > a run and a replacement both go through the runtime's detached start` (`packages/cli/test/serve-windows.test.ts`) |
| T-0917-M7 | packages/cli/src/main.ts | a replacement serve was started with a plain attached `Bun.spawn` instead of the runtime's detached start | `a process serve starts that must outlive it > a run and a replacement both go through the runtime's detached start` (`packages/cli/test/serve-windows.test.ts`) |
| T-0917-M8 | packages/cli/src/main.ts | the serve loop was not given the `beforeRelease` hook that records a reload supervisor before the lock is released | `a serve about to become the supervisor records itself before the lock is released` (`packages/cli/test/heavy/reload.test.ts`) |
| T-0917-M9 | packages/cli/src/main.ts | the `{ home }` option was not passed to the supervisor, so it would not watch `serve-stop.json` | `the supervisor main starts after a reload > is given the home whose stop request it watches` (`packages/cli/test/serve-windows.test.ts`) |

## T-0931 — the first task from a bot chat waits for its row after the merge wait

| id | file | mutation | failing test |
|---|---|---|---|
| T-0931-M1 | packages/cli/test/heavy/first-task-from-chat.test.ts | the test waited for the task row and then read `pending` once, in the order the announce step does not guarantee; the announce step's gap between the row and the wait was held at 1 s, as load can | `a bot chat that asks for a change > ends with a task waiting for a confirm in that chat, and confirming it there starts it` (seen as `Received: "nothing is waiting"`; a race, so only when the row leads the wait) |
## T-0929 — follow-ups of the Windows server review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0929-M27 | packages/cli/src/code-reload.ts | a signal already present when a child serve was spawned killed it on Windows too | `a signal already present when a serve is spawned does not kill it on Windows` (`packages/cli/test/supervise-request.test.ts`) |
| T-0929-M29 | packages/cli/src/main.ts | `commandServe` returned the raw reload outcome after a stop during its teardown | `a stop request during the reload teardown stops instead of reloading` (`packages/cli/test/serve-windows.test.ts`) |
| T-0929-M30 | packages/cli/src/main.ts | doctor's ssh probe lost the windowless start on Windows | `its ssh probe opens no console window on Windows` (`packages/cli/test/doctor.test.ts`) |
| T-0929-M37 | packages/cli/src/main.ts | a stop during the reload teardown no longer set the stopped flag | `a stop request during the reload teardown stops instead of reloading` (`packages/cli/test/serve-windows.test.ts`) |
| T-0929-M38 | packages/cli/src/main.ts | doctor's ssh start dropped the windowless options before it spawned | `the ssh probe it starts gets those options and this process's environment` (`packages/cli/test/doctor.test.ts`) |

| T-0919-M17 | packages/cli/test/heavy/fresh-home-serve.test.ts | the fresh home's Bun folder was made a separate temporary root outside the home's root | `serve on a new home with nothing set up > the fresh home's Bun folder is inside the root removed after the test` |
| T-0937-M2 | packages/cli/test/heavy/fresh-home-serve.test.ts | the cleanup no longer ended the processes that carry a home before it removed the roots | `serve on a new home with nothing set up > cleanup ends a process that outlived serve before it removes the root` |
| T-0937-M4 | packages/cli/test/heavy/fresh-home-serve.test.ts | `serve` was started detached again, outside the process group a stop of the test run signals | `serve on a new home with nothing set up > with no agent but operad's pi and no token, only the bot's login waits` |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/cli/src/main.ts | an init with no plugin checks returned without the line to run operad | `a home with no plugin checks still ends with the line to run operad` |
| T-0952-M2 | packages/cli/src/main.ts | an init with no ready agent ended with run operad and named no step | `a claude that is not signed in is not set up, init passes and names its next step, and doctor lists a problem` |
| T-0952-M3 | packages/cli/src/main.ts | an optional plugin the file did not name could not be turned off | `an optional plugin the file does not name can be turned off, so serve does not adopt it` |
| T-0952-M4 | packages/cli/src/doctor.ts | a plugin that was only not set up printed nothing | `a plugin that is only not set up is printed, and is no problem` |
| T-0952-M5 | packages/cli/src/main.ts | the plugin row carried no guide title | `a plugin with a guide is marked on its row, and its setup says what is missing` |

## T-0966 — the effective worker time limits in settings and doctor

| id | file | mutation | failing test |
|---|---|---|---|
| T-0966-M7 | packages/cli/src/main.ts | `operad settings` did not append the effective worker time rows | `dev settings through operad settings > lists the home's and the repository's settings with descriptions` (`packages/dev/test/heavy/settings-api.test.ts`) |
| T-0966-M8 | packages/cli/src/doctor.ts | the worker time checks were skipped | `operad doctor > each worker's wall and stall time is an ok line, naming the default` (`packages/cli/test/doctor.test.ts`) |

## T-0969 — pools and every worker in settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0969-M1 | packages/cli/src/worker-times.ts | the effective worker rows did not name the worker's `count` | `dev settings through operad settings > lists the home's and the repository's settings with descriptions` (`packages/dev/test/heavy/settings-api.test.ts`) |

## T-0972 — warnings for action entries no loaded plugin defines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0972-M4 | packages/cli/src/doctor.ts | doctor dropped the action-list warnings | `operad doctor > a real home warns about an allow-list entry no loaded plugin defines` (`packages/cli/test/doctor.test.ts`) |
## T-0973 — a section named in any case on the command line

| id | file | mutation | failing test |
|---|---|---|---|
| T-0973-M3 | packages/cli/src/main.ts | `show` checked the section id as typed, so `--section BRIEF` was refused before the read | `operad with the dev plugin > show takes the short id of a plan or task and a section in any case` (`packages/dev/test/heavy/cli.test.ts`) |

## T-0974 — a plugin's commands are findable

| id | file | mutation | failing test |
|---|---|---|---|
| T-0974-M1 | packages/cli/src/main.ts | the plugin and command help check returned before printing anything | `a plugin's help > a bare plugin and --help list every subcommand on its own line` |

## T-0976 — the command line answers an open question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0976-M4 | packages/cli/src/main.ts | `operad answer` ignored `--text`, so a one-question form could not take the person's words | `operad pending shows how to answer an open question > operad answer records a text answer for the same kernel path` (`packages/cli/test/pending-row.test.ts`) |
| T-0976-M5 | packages/cli/src/main.ts | `operad pending` printed no `answer:` line, so a client could not see how to answer | `operad pending shows how to answer an open question > a form of one question names the choices and the answer command` (`packages/cli/test/pending-row.test.ts`) |
## T-0978 — doctor, answer hints and an exact section

| id | file | mutation | failing test |
|---|---|---|---|
| T-0978-M1 | packages/cli/src/doctor.ts | an error from the worker list was reported as a plugins problem | `operad doctor > a worker list that cannot be read is a workers problem, not a plugins one` (`packages/cli/test/doctor.test.ts`) |
| T-0978-M2 | packages/cli/src/doctor.ts | a worker's line left out its count | `operad doctor > each worker's wall and stall time is an ok line, naming the default` (`packages/cli/test/doctor.test.ts`) |
| T-0978-M3 | packages/cli/src/main.ts | `operad pending` left out a required `--note` for a choice that needs one | `operad pending shows how to answer an open question > a choice that needs a note names --note` (`packages/cli/test/pending-row.test.ts`) |
| T-0978-M4 | packages/cli/src/main.ts | a form of several questions suggested free text for a question that does not take it | `operad pending shows how to answer an open question > a form of several questions suggests an answer for each, without free text where it is not allowed` (`packages/cli/test/pending-row.test.ts`) |
| T-0978-M5 | packages/cli/src/main.ts | a question that takes several choices was hinted with one `--choice` | `operad pending shows how to answer an open question > a question that takes several choices uses --answers, not one --choice` (`packages/cli/test/pending-row.test.ts`) |
| T-0978-M6 | packages/cli/src/worker-times.ts | a value from the harness settings was reported as the default | `a time a harness setting gives is reported as the harness's, not the default` (`packages/cli/test/worker-times.test.ts`) |
| T-0978-M7 | packages/cli/src/main.ts | doctor's worker list was not wired to the registered repositories | `operad doctor > a real home shows every registered repository's worker with its count` (`packages/cli/test/doctor.test.ts`) |
| T-0978-M8 | packages/cli/src/main.ts | a section id that differs only in case picked the first section instead of the exact id | `operad presentation commands > show takes the exact section id when two differ only in case` (`packages/cli/test/presentation.test.ts`) |

## T-0981 — the agy harness ships with operad

| id | file | mutation | failing test |
|---|---|---|---|
| T-0981-M1 | packages/cli/src/defaults.ts | `agy` was left out of `OPTIONAL_PLUGINS`, so `plugin enable` no longer offered it | `the distribution's defaults > a new home leaves agy off, and plugin enable offers it` (`packages/cli/test/plugin-resolve.test.ts`) |
| T-0981-M2 | packages/cli/src/defaults.ts | `agy` was left out of `HARNESS_PLUGINS`, so its module was named `@operad-io/agy` | `plugins the CLI offers > agy (@operad-io/harness-agy) is a dependency of the CLI and resolves from it` (`packages/cli/test/plugin-resolve.test.ts`) |
| T-0981-M3 | packages/cli/package.json | the CLI no longer depended on `@operad-io/harness-agy` | `plugins the CLI offers > agy (@operad-io/harness-agy) is a dependency of the CLI and resolves from it` (`packages/cli/test/plugin-resolve.test.ts`) |
| T-0981-M4 | packages/cli/src/doctor.ts | `agy` had no own sign-in command, so doctor said to sign in to it instead of naming `agy login` | `operad doctor > agy's own sign-in command is named for an agent its check does not mark as not ready` (`packages/cli/test/doctor.test.ts`) |

## T-0989 — the usage plugin ships with operad

| id | file | mutation | failing test |
|---|---|---|---|
| T-0989-M20 | packages/cli/src/defaults.ts | `usage` was left out of `OPTIONAL_PLUGINS`, so `plugin enable` no longer offered it | `the distribution's defaults > a new home leaves usage off, and plugin enable offers it` (`packages/cli/test/plugin-resolve.test.ts`) |
| T-0989-M21 | packages/cli/src/defaults.ts | `usage` was put into `NEW_HOME_PLUGINS`, so a new home turned it on | `the distribution's defaults > a new home leaves usage off, and plugin enable offers it` (`packages/cli/test/plugin-resolve.test.ts`) |

## T-0993 — usage needs chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0993-M9 | packages/cli/src/defaults.ts | `usage` was left out of `PLUGIN_NEEDS`, so enabling it no longer turned on `chat` first | `usage needs chat, and a new home has chat ready for it` (`packages/cli/test/plugin-resolve.test.ts`) |
| T-0995-M10 | packages/cli/src/main.ts | `pair` kept the LAN address instead of the running tailnet node's URL | `a running tailnet node's URL comes beside the LAN address, and the code carries it` (`packages/cli/test/pair.test.ts`) |
| T-0995-M11 | packages/cli/src/main.ts | `pair` no longer printed the LAN address beside a tailnet URL | `a running tailnet node's URL comes beside the LAN address, and the code carries it` (`packages/cli/test/pair.test.ts`) |
| T-0995-M12 | packages/cli/src/main.ts | `pair` used a tailnet node's plain `http` URL, which the app cannot use, and left out the LAN address | `a tailnet node with HTTPS off leaves the LAN address in the code` (`packages/cli/test/pair.test.ts`) |
