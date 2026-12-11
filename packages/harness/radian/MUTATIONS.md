# Mutation records — `harness-radian`

Rows whose mutation broke code in `packages/harness/radian/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

## TK0002 — reviewer fallback and retry

| id | file | mutation | failing test |
|---|---|---|---|
| TK0002-M14 | packages/harness/radian/src/index.ts | `parseResult` dropped the Result's `model_error` | `harness-radian/agent > a Result record's model_error is passed through as data` and `dev/review hardening > a radian Result with a model_error makes the real harness report unavailable` |

## TK0014 — the shared harness process helper

| id | file | mutation | failing test |
|---|---|---|---|
| TK0014-M2 | packages/harness/radian/src/index.ts | mapped radian's `ToolExecutionStarted` to `"tool-end"` | `harness-radian/agent > an open tool call pauses the stall timer until it settles` |

| id | file | mutation | failing test |
|---|---|---|---|
| TK0018-M1 | packages/harness/radian/src/index.ts | skipped the non-zero exit check, so exit 1 became `done` | `harness-radian/agent > a non-zero exit is a failure that says so` |
| TK0018-M2 | packages/harness/radian/src/index.ts | defaulted an absent Result cost to `{ micros: 0 }` instead of `null` | `harness-radian/agent > a Result record without a cost leaves the cost unknown, not zero` |
| TK0018-M3 | packages/harness/radian/src/process.ts | marked the wall-time stop as a stall | `harness-radian/agent > wallTimeSecs stops a run that never ends` (removed) |
| TK0018-M4 | packages/harness/radian/src/index.ts | sent a 1 MB prompt through argv instead of stdin | `harness-radian/agent > a prompt over 1 MB goes through stdin unchanged` |
| TK0018-M6 | packages/harness/radian/src/process.ts | skipped the PATH lookup, so a missing radian became a spawn failure | `harness-radian/agent > a radian that is not on PATH fails with a clear reason` (removed) |
| TK0018-M7 | packages/harness/radian/src/index.ts | treated a zero exit without a Result as success | `harness-radian/agent > a zero exit without a Result record is a failure that says so` |
| TK0018-M8 | packages/harness/radian/src/index.ts | classified a cancelled run as a failure instead of `interrupted` | `harness-radian/agent > cancel stops the process group and reports interrupted` |
| TK0018-M9 | packages/harness/radian/src/process.ts | stopped resetting the stall timer on each output line | `harness-radian/agent > no new output line for stallSecs stops the group` (removed) |
| TK0018-M10 | packages/harness/radian/src/process.ts | `finish()` waited only for `exit`, which a failed spawn never emits | `harness-radian/agent > a spawn failure after the cwd check settles as a failure, not a hang` (timed out after 5000ms) (removed) |
| TK0018-M11 | packages/harness/radian/src/process.ts | multiplied the longest-line bound by 1024, removing any practical bound on an unterminated stream | `harness-radian/agent > an unterminated output stream is stopped, not buffered forever` (never settled; the buffer kept growing) (removed) |
| TK0018-M12 | packages/harness/radian/src/index.ts | recorded an over-long line as a signal exit instead of `line_too_long` | `harness-radian/agent > an unterminated output stream is stopped, not buffered forever` (`exit` instead of `line_too_long`) |
| TK0018-M13 | packages/harness/radian/src/jsonl-log.ts | `push` flushed a full buffer without returning the pending write, so the caller never waited | `jsonl log > a full buffer returns the write the caller must wait for` (removed) |
| TK0018-M14 | packages/harness/radian/src/process.ts | `Lines.push` delivered every line of a chunk without waiting for the line handler | `harness-radian/agent > a line handler that is still busy stops the reader from reading ahead` (removed) |
| TK0027-M5 | packages/harness/radian/src/index.ts | dropped the event note from a triggered prompt | `harness-radian:prompt > a trigger with summary and data appends one note that names both files` |
| TK0012-M5 | packages/harness/radian/src/process.ts | stopped pausing the stall timer while a tool call was open | `harness-radian/agent > an open tool call pauses the stall timer until it settles` (removed) |
| bun-fd-guard-M1 | packages/harness/radian/src/process.ts | the old code: the sentinel's `stdio` had a fourth pipe and the harness stderr went to `child.stdio[3]` | `harness process descriptors > running 30 harness commands next to open databases never closes a descriptor twice` (child exits 137, 3 of 3 runs) (removed) |
| bun-fd-guard-M2 | packages/harness/radian/src/process.ts | the stderr tail was not read back from the file (`stderrTail.push("")`) | `harness process descriptors > running 30 harness commands next to open databases never closes a descriptor twice` (tails `[""]` instead of `["oops"]`) (removed) |
| bun-fd-guard-M3 | packages/harness/radian/src/process.ts | the fixed code with `stdio` set back to four pipes, the fourth one unused | `harness process descriptors > running 30 harness commands next to open databases never closes a descriptor twice` (child exits 137) (removed) |
| bun-fd-guard-M4 | packages/harness/radian/src/process.ts | `stdio` set back to four pipes | `child process stdio > no source spawns with more than three stdio entries or reads stdio[3] or higher` (names `packages/harness/radian/src/process.ts:434` and bf3a73e) (removed) |
| TK0009-M8 | packages/harness/radian/test/support.ts | `processesUnder` returned nothing | `the guard sees a process whose command line names a temp directory` |
| T-0021-M10 | packages/harness/radian/src/index.ts | the limit key used the model alone, without `--provider` | `harness-radian/agent step limit > the key is harness-radian:<provider>/<model> from the step's args` |
| T-0022-M6 | packages/harness/radian/src/index.ts | the usage dropped radian's cost (`costMicros: null`) | `harness-radian/agent > a successful run records the Result record and writes the JSONL log` |
| T-0022-M8 | packages/harness/radian/src/index.ts | `parseResult` dropped radian's `incomplete` flag | `harness-radian/agent > an incomplete or estimated cost says so in the usage` |
| T-0022-M9 | packages/harness/radian/src/index.ts | `radianModel` prefixed a model that already names its provider | `harness-radian/agent > a model that already names its provider is not prefixed again` |
| T-0025-M8 | `packages/harness/radian/src/index.ts` | the step ran radian when the profile had a one-time permission it cannot enforce | `harness-radian/agent > a one-time permission is refused before radian runs, naming radian` |
| T-0025-M14 | `packages/harness/radian/src/index.ts` | a resumed run that answered with another session was accepted | `harness-radian/agent > a resumed run that answers with another session fails as session_missing` |
| T-0063-M1 | packages/harness/radian/src/index.ts | `radianLogLine` returned radian's raw line instead of the rewritten one | `harness-radian/agent > tool lines carry the command summary, the duration and an error's first line` |
| T-0063-M2 | packages/harness/radian/src/index.ts | `radianLogLine` summarized with an empty profile instead of the run's | `harness-radian/agent > a tool call the access profile refuses is only said to be denied in the log` |
| T-0063-M3 | packages/harness/radian/src/index.ts | `radianLogLine` ignored the store secrets | `harness-radian/agent > a secret of the operad store is masked in the logged command` |
| T-0063-M4 | packages/harness/radian/src/index.ts | `radianLogLine` logged the settled error of a denied call | `harness-radian/agent > a denied call's settled error is not logged` |
| T-0063-M35 | packages/harness/radian/src/index.ts | the settled line ignored `data.result.is_error` and its content text | `radian's nested failure result logs isError and its first error line` |
| T-0063-M36 | packages/harness/radian/src/index.ts | radian's `shell`, `patch` and `glob` were summarized under their own names, so the access profile did not judge them | `radian's own tool names are judged by the access profile: shell, patch, glob, list, other path tools` |
| T-0172-M1 | packages/harness/radian/test/support.ts | the marker wait returned to depending on a directory watch alone, so a watch armed after the marker was written never saw it | `a marker wait survives a directory that appears after it starts` |
| T-0188-M13 | packages/harness/radian/src/index.ts | radian was not given the MCP config | `harness-radian/agent > operad's tools are given to radian as an MCP config that starts the tools program with the home` |
| T-0188-M23 | packages/harness/radian/src/index.ts | a refused tool call did not end the run | `harness-radian/agent > a read-only working directory > a radian chat whose agent tries to write a file is refused with a reason, and the run ends` |
| T-0188-M26 | packages/harness/radian/src/index.ts | radian was not given the config that runs the profile's hook (replaces the run-ending check of T-0188-M23, which is gone) | `in radian itself a read-only profile stops the write tool before it runs, and without one the same call writes` |
| T-0188-M27 | packages/harness/radian/src/hook.ts | the hook exited 0 for a call the profile refuses | `the hook program denies with exit 2 and the reason for a write, a command that writes and a denied path` |
| T-0188-M29 | packages/harness/radian/src/refusal.ts | a `patch` was judged only on its own `path`, not on the paths of its edits | `the hook program denies a patch in every form, an unknown tool and a user's MCP tool in a read-only directory` |
| T-0188-M30 | packages/harness/radian/src/refusal.ts | a read-only directory let an unknown tool (a user's MCP server) run | `the hook program denies a patch in every form, an unknown tool and a user's MCP tool in a read-only directory` |

## T-0240 — rework: multi-line log commands and code spans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M10 | packages/harness/radian/src/index.ts | the logged shell command no longer kept its line breaks (`keepLines` removed) | `harness-radian/agent > a multi-line command keeps its lines in the logged summary` |

## T-0300 — the wall test read a marker before its pid was written

| id | file | mutation | failing test |
|---|---|---|---|
| T-0300-M1 | packages/harness/radian/test/plugin.test.ts | the wall test read the marker with `Number(readFileSync(...))` instead of `waitForPid`, so a read between the file's creation and its write took pid 0, which `kill -0` always finds | `radian/agent > wallTimeSecs stops a run that never ends` (the wait after the run throws after 2 s); on macOS the directory watch coalesces the create and the write, so this needs the marker created empty and filled later, as Linux's inotify does |
| T-0300-M2 | packages/harness/radian/test/support.ts | `waitForJson` parsed the marker once, so an empty file threw instead of being read again | `a marker wait reads JSON only once the file holds it` |


## T-0342 — a chat's effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0342-M9 | packages/harness/radian/src/index.ts | the plugin stopped declaring the empty effort list | `the efforts radian declares > none: it cannot honour an effort a chat picks` |
| T-0327-M12 | packages/harness/radian/src/refusal.ts | radian let an unlisted MCP tool run | `radian/agent > radian refuses another server's tool unless the profile lists it: it cannot ask` |
| T-0327-M13 | packages/harness/radian/src/index.ts | radian was not given a bot's MCP servers | `radian/agent > a bot's servers are written to radian's MCP config by name, with operad's server kept` |
| T-0358-M11 | packages/harness/radian/src/index.ts | the step did not hand its lines to the receiver | `radian/agent > a receiver gets each line the step writes to its log, as it is logged` |

## T-0465 — a harness reports whether its agent is signed in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0465-M5 | packages/harness/radian/src/index.ts | `hasCredential` counted an empty credentials object as a stored credential | `radian's signedIn answer > is false when the credentials file holds none` |
| T-0465-M14 | packages/harness/radian/src/index.ts | a missing credentials file answered absent instead of false | `radian's signedIn answer > is absent when the file cannot be read, and false when it is missing` |
| T-0465-M15 | packages/harness/radian/src/index.ts | a malformed credentials file answered false instead of absent | `radian's signedIn answer > is absent when the file cannot be read, and false when it is missing` |

## T-0486 — the session line and the step's durations

| id | file | mutation | failing test |
|---|---|---|---|
| T-0486-M4 | packages/harness/radian/src/index.ts | the step wrote no `session` line before radian's first output | `radian/agent > a receiver gets each line the step writes to its log, as it is logged` |
| T-0486-M9 | packages/harness/radian/src/index.ts | the step result was returned without its `timings` | `radian/agent > a scripted run gives the time to its session line, to the first tool line, and the whole step` |
## T-0498 — skills in the prompt for a harness that cannot load them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0498-M4 | packages/harness/radian/src/index.ts | the `skills` param was read but the prompt kept only the step's text | `radian/agent > given skills are listed in the prompt with their description and path, never their body` |

## T-0504 — the session line is written when radian starts

| id | file | mutation | failing test |
|---|---|---|---|
| T-0504-M1 | packages/harness/radian/src/index.ts | the `session` line waited for radian's first output instead of being written at its start | `radian/agent > the session line is written before radian's first output` |

## T-0532 — the built-in default access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0532-M8 | packages/harness/radian/src/index.ts | a step with no access profile wrote no hook config instead of using the built-in default | `radian/agent > a profile with rules > a step with no profile still gets the default's hook` |

## T-0533 — background profile
| id | file | mutation | failing test |
|---|---|---|---|
| T-0533-M8 | packages/harness/radian/src/index.ts | a background run passed no `background` marker to its hook profile | `radian/agent > a run no person started gives its hook a background profile` |

## T-0631 — radian reads the shared result mapping

| id | file | mutation | failing test |
|---|---|---|---|
| T-0631-M1 | packages/harness/radian/src/index.ts | kept radian's own `resultFor`, which checks the exit code before the missing result and has no signal branch (the old copy) | `radian/agent > radian's mapping and the shared one > a run killed by a signal is interrupted, as the shared mapping says` (`failed` instead of `interrupted`) and `radian/agent > radian's mapping and the shared one > a non-zero exit without a Result is no_result, as the shared mapping says` (`exit` instead of `no_result`) |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M19 | packages/harness/radian/src/index.ts | radian never said its agent was missing | `whether radian's agent is on this machine > with no radian on PATH it says how to set it up` |
| T-0816-M30 | packages/harness/radian/src/index.ts | radian declared no setup guide | ``a harness's setup guide > a harness whose agent is missing shows a guide and the missing item `agent` `` |
| T-0816-M31 | packages/harness/radian/skills/setup/SKILL.md | radian's guide lost its step for `agent` | `a harness's setup guide > each guide has a step for every item and its package ships it` |
| T-0816-M32 | packages/harness/radian/package.json | radian's package did not ship the guide | `a harness's setup guide > each guide has a step for every item and its package ships it` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M6 | packages/harness/radian/skills/setup/SKILL.md | the guide checked only at the end, not after each step | `how a setup guide talks to the person > harness/radian/skills/setup/SKILL.md checks after each step` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M6 | packages/harness/radian/skills/setup/SKILL.md | the guide checked only at the end, not after each step | `how a setup guide talks to the person > harness/radian/skills/setup/SKILL.md checks after each step` |

## T-0961 — radian over `radian acp`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0961-M1 | packages/harness/radian/src/index.ts | radian was started without `--tools core`, so it mounted every built-in tool | `radian/agent over ACP > starts `radian acp` with the core tools and the profile's asks, then reads the prompt answer` |
| T-0961-M2 | packages/harness/radian/src/index.ts | the step did not pass `resumeSession` to the ACP client, so it started a new session instead of loading one | `radian/agent over ACP > a continuation passes the session and adds the answered question paragraph` |
| T-0961-M3 | packages/harness/radian/src/index.ts | a loaded session that answered with another id was accepted | `radian/agent over ACP > a resumed run that answers with another session fails as session_missing` |
| T-0961-M4 | packages/harness/radian/src/index.ts | every permission request was allowed before the access profile was judged | `radian/agent over ACP > a permission request the profile denies is refused` |
| T-0961-M5 | packages/harness/radian/src/index.ts | an `ask_user` answer picked the first allow option instead of the person's choice | `radian/agent over ACP > an ask_user question becomes ctx.ask and the chosen option is the permission answer` |
| T-0961-M6 | packages/harness/radian/src/index.ts | cancel ended the process without sending `session/cancel` | `radian/agent over ACP > cancel sends session/cancel and reports interrupted` |
| T-0961-M7 | packages/harness/radian/src/index.ts | the failure text of an old radian was never read as a refusal of `--tools core` | `radian/agent over ACP > a radian too old for --tools core is not set up, never started with another tool set` |
| T-0961-M8 | packages/harness/radian/src/index.ts | the usage dropped `_meta.radian.metrics.input_uncached` | `radian/agent over ACP > starts `radian acp` with the core tools and the profile's asks, then reads the prompt answer` |
| T-0961-M9 | packages/harness/radian/src/index.ts | a `usage_update` was ignored, so the result carried no context size | `radian/agent over ACP > starts `radian acp` with the core tools and the profile's asks, then reads the prompt answer` |
| T-0961-M11 | packages/harness/radian/src/index.ts | the step ignored a one-time grant, so the matching call asked a person again | `radian/agent over ACP > a one-time grant lets its exact call run and is used up before the call` |
| T-0961-M12 | packages/harness/radian/src/index.ts | the check accepted a radian below the version floor | `radian check > reports a radian older than the floor as not set up` |
| T-0961-M13 | packages/harness/radian/src/index.ts | the plugin stopped declaring the access levels radian can carry | `the capabilities radian declares > every access level, no mid-run message` |
| T-0961-M14 | packages/harness/radian/src/index.ts | a bare title lost its tool name and fell back to `tool`, so an MCP call with no command or path was allowed instead of judged | `radian/agent over ACP > an MCP tool whose title has no command or path is judged by its server and tool` |
| T-0961-M15 | packages/harness/radian/src/index.ts | the asker was given no access-user layer, so `allow_always` wrote nothing | `radian/agent over ACP > allow_always writes the exact call to the user access file` |
| T-0961-M16 | packages/harness/radian/src/index.ts | `_meta.radian.error` was ignored, so a refused turn was not a model error | `radian/agent over ACP > a stopped turn with a model error is a failed model_error` |
| T-0961-M17 | packages/harness/radian/src/refusal.ts | an unknown tool name fell through to the matcher's ALLOW | `radian/agent over ACP > a permission request for a tool radian does not name is refused, not allowed` |

## T-0962 — a message during a radian run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0962-M1 | packages/harness/radian/src/index.ts | the inbox listener was never registered when radian advertised steer | `radian/agent over ACP > a message during a run is steered and counted as taken` (`packages/harness/radian/test/heavy/plugin.test.ts`) |
| T-0962-M3 | packages/harness/radian/src/index.ts | the listener was registered without checking `agentCapabilities._meta.radian.steer` | `radian/agent over ACP > a radian without the steer capability gets no inbox` (`packages/harness/radian/test/heavy/plugin.test.ts`) |
| T-0962-M5 | packages/harness/radian/src/index.ts | the plugin stopped declaring `takesMessagesMidRun`, so a chat never passed it an inbox | `the capabilities radian declares > every access level and a mid-run message` (`packages/harness/radian/test/heavy/plugin.test.ts`) |

## T-0963 — radian over ACP follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0963-M1 | packages/harness/radian/src/refusal.ts | an unknown tool with a `path` argument was mapped to `read`, so it was allowed instead of refused | `radian/agent over ACP > an unknown tool that names a path is refused, not judged as a read` (`allow_once` instead of `reject_once`) |

## T-0966 — the shared time limits and radian's model-call fuse

| id | file | mutation | failing test |
|---|---|---|---|
| T-0966-M2 | packages/harness/radian/src/index.ts | the agent step dropped `timeoutSecs: STEP_TIMEOUT_SECS`, so the engine's five-minute default ended the step | `radian/agent over ACP > with no wallTimeSecs the step uses the shared one-hour wall and the longer step timeout` |
| T-0966-M3 | packages/harness/radian/src/index.ts | the step stopped passing `--max-model-calls` | `radian/agent over ACP > passes the CLI model-call fuse, and an argument may choose another` |
| T-0966-M10 | packages/harness/radian/src/index.ts | the step's `wallTimeSecs > MAX_WALL_TIME_SECS` refusal was removed | `radian/agent over ACP > a wallTimeSecs above the shared maximum is refused` (`packages/harness/radian/test/heavy/plugin.test.ts`) |

## T-0976 — a radian open question takes the person's words

| id | file | mutation | failing test |
|---|---|---|---|
| T-0976-M8 | packages/harness/radian/src/index.ts | a radian open question was not marked free text, so its answer stayed a choice | `radian/agent over ACP > a radian text question is a free-text form put to the person as a wait` (`packages/harness/radian/test/heavy/plugin.test.ts`) |
## T-0978 — a late text answer reaches the resumed prompt

| id | file | mutation | failing test |
|---|---|---|---|
| T-0978-M1 | packages/harness/radian/src/index.ts | the resumed prompt left out the late answer, so a person's text never reached radian | `radian/agent over ACP > a late text answer reaches the resumed session in its prompt` (`packages/harness/radian/test/heavy/plugin.test.ts`) |
