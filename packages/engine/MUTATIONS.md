# Mutation records — `engine`

Rows whose mutation broke code in `packages/engine/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

## TK0012 — rework 2: wait for the writer without polling

| id | file | mutation | failing test |
|---|---|---|---|
| TK0012-M9 | `packages/engine/src/platform/sqlite-open.ts` | `enableWal` rethrew `SQLITE_BUSY` instead of waiting for the other writer through the busy handler | `switching to WAL waits while another process holds the database` (TK0008 replaced the 100 ms hold with a release the test sends once the opener reports SQLITE_BUSY; the old name was `opening waits while another process holds the store`) |

## TK0016 — rework 4: a failure is never recorded as a success result

| id | file | mutation | failing test |
|---|---|---|---|
| TK0016-M18 | packages/engine/src/runner/runner.ts | removed the `preferInterrupted` early return from `chooseFailure`, so a failed check was named "failed", which a wait step does not accept; the failure was never recorded and the run stayed blocked (re-recorded in TK0008: it does not report a success result) | `runner > a check that throws is not recorded as ready` |

## TK0017 — rework 3: bounded cleanup and injected time

| id | file | mutation | failing test |
|---|---|---|---|
| TK0017-M12 | packages/engine/src/platform/process-group.ts | sent the grace SIGKILL without checking `sentinelExited()` (the check replaced the removed `groupExists` one; re-recorded in TK0008, with the test it never had) | `process groups > nothing is signaled after the sentinel exits` |

## T-0019-http-api — the HTTP interface of serve

| id | file | mutation | failing test |
|---|---|---|---|
| T-0019-http-api-M1 | packages/engine/src/http/token.ts | `tokensEqual` returned true without comparing | `http server > refuses a missing, a wrong and a rotated token` |
| T-0019-http-api-M2 | packages/engine/src/http/token.ts | `rotateHttpToken` kept the current token instead of generating a new one | `http server > refuses a missing, a wrong and a rotated token` |
| T-0019-http-api-M3 | packages/engine/src/http/address.ts | accepted every `172.x` address as RFC 1918 instead of `172.16.0.0/12` | `http server > classifies every listen address class and refuses a wildcard` |
| T-0019-http-api-M4 | packages/engine/src/http/server.ts | mapped a section timeout to `400` instead of `504` | `http server > lists types and objects, gets one object, and pages a section` |
| T-0019-http-api-M5 | packages/engine/src/http/server.ts | recorded the token itself as the HTTP actor id | `http server > acts with a note, refuses without one, and needs confirmed for a confirm action`; `http server > never writes the token to the store, its facts or history` |
| T-0019-http-api-M6 | packages/engine/src/http/server.ts | ignored `Last-Event-ID`, so a reconnect replayed nothing | `http server > streams changes, resumes from Last-Event-ID and resets an old id` |
| T-0019-http-api-M7 | packages/engine/src/config/config.ts | ignored `http.enabled` and always kept the interface off | `operad config > reads http options and applies their defaults` |
| T-0019-http-api-M8 | packages/engine/src/http/server.ts | skipped the listen-address check before binding | `operad serve http > refuses a wildcard at start and names the entry` |

## T-0019-http-api — rework 3: SSE ids, stream limits, rotation and the HTTP confirm hint

| id | file | mutation | failing test |
|---|---|---|---|
| T-0019-http-api-M10 | packages/engine/src/http/server.ts | the resume check ignored the boot id, so an id from an earlier serve looked current | `http server > a Last-Event-ID from an earlier serve gets one reset` |
| T-0019-http-api-M11 | packages/engine/src/http/server.ts | `push` accepted every event, so a client that stopped reading kept an unbounded queue | `http server > ends a client that stops reading instead of growing without bound` |
| T-0019-http-api-M12 | packages/engine/src/http/server.ts | the token watcher noticed a rotation but did not end the open streams | `http server > rotating the token ends the event streams opened with the old one` |
| T-0019-http-api-M13 | packages/engine/src/http/server.ts | `Bun.serve` got a body limit eight times the protocol's | `http server > refuses a request body larger than one mebibyte` |
| T-0019-http-api-M14 | packages/engine/src/views/presentation.ts | the confirm refusal always said `pass --yes`, also over HTTP | `http server > acts with a note, refuses without one, and needs confirmed for a confirm action` |

## T-0019-http-api — rework 5: the act body's optional id

| id | file | mutation | failing test |
|---|---|---|---|
| T-0019-http-api-M16 | packages/engine/src/http/server.ts | made `POST /v1/act` require an id again, so the handler answered `400` before the views could name the missing object | `http server > accepts an act body without an id and lets the views name the missing object` |

## T-0020 — pairing, links and the notification hook

| id | file | mutation | failing test |
|---|---|---|---|
| T-0020-M1 | packages/engine/src/notify/notify.ts | dropped the `recorded.has(key)` skip, so every pass notified again | `notify > a restart of serve does not notify again for the same wait` |
| T-0020-M2 | packages/engine/src/notify/notify.ts | the notification key left out the wait id | `notify > a new wait on the same run notifies again` |
| T-0020-M3 | packages/engine/src/notify/notify.ts | a cancelled command was recorded as sent | `notify > stopping serve cancels a running command and records nothing` |
| T-0020-M4 | packages/engine/src/http/link.ts | `objectLink` stopped URL-encoding the id | `http server > an object carries its link, URL-encoded, and so does its pending item` |
| T-0020-M8 | packages/engine/src/notify/notify.ts | `OPERAD_LINK` left out of the command's environment | `notify > a waiting task runs the command once with the four variables` |
| T-0020-M9 | packages/engine/src/config/config.ts | `notify.on` accepted any value | `operad config > rejects a malformed notify section` |
| TK0008-M2 | `packages/engine/src/platform/sqlite-open.ts` | `enableWal` returned whatever mode SQLite answered instead of failing when it is not wal | `a database that cannot be WAL is an error, not a loop` |
| TK0008-M3 | `packages/engine/src/flow/validate.ts` | wrote a step's `next` edges with `next[result] = target`, which drops a result named `__proto__` | `validateFlow > accepts a result named __proto__` |
| TK0008-M4 | `packages/engine/src/log/jsonl.ts` | `parseFact` stopped checking that a fact line carries a JSON payload | `a fact line without a payload is a corrupt log, not a fact with no payload` |
| TK0008-M5 | `packages/engine/src/plugin/registry.ts` | accepted a plugin command named like a kernel verb | `plugin registry validation > refuses a plugin command that shares a name with a kernel verb` |
| TK0008-M6 | `packages/engine/src/plugin/registry.ts` | `pending` skipped a waiting run whose object is missing from the store | `plugin registry validation > pending keeps a waiting run whose object is missing from the store` |
| TK0008-M7 | `packages/engine/src/runner/service.ts` | `parseObjectKey` read `flow:<plugin>/<flow>` as a real object | `serve loop > a run started without an object has no object` |
| TK0008-M8 | `packages/engine/src/config/config.ts` | `init` no longer added the default plugins to a config that names none | `operad config > init adds the default plugins to a config that names none` |
| TK0008-M9 | `packages/engine/src/config/config.ts` | an older config's moved module name was not mapped | `operad config > an older config's moved module name still loads` |
| TK0008-M11 | `packages/engine/src/views/presentation.ts` | the named repository was not handed to a type's resolver | `operad with the dev plugin > show and an action take --repo for a bare id from outside any repository` |
| TK0008-M12 | `packages/engine/src/trigger/kernel.ts` | `realizeStart` dropped the access profile when it created the run | `run access profile > a run a plugin starts on tick records the profile in the log` |
| TK0008-M13 | `packages/engine/src/kernel/decide.ts` | the poll_check effect left out the wait's params | `decide: tick > a poll_check effect carries the wait's check params` |
| TK0008-M14 | `packages/engine/src/kernel/decide.ts` | an unexpected result dropped what the step said | `decide: step_result > an undeclared result keeps what the step said` |
| TK0008-M15 | `packages/engine/src/runner/runner.ts` | `WORKER_ABORT_GRACE_MS` back to 1000 ms, not above two process-group graces | `runner > an aborted worker gets longer than the slowest process-group stop` |

| id | file | mutation | failing test |
|---|---|---|---|
| TK0013-M1 | packages/engine/src/flow/validate.ts | inverted the missing-edge check (`!hasOwn` → `hasOwn`) | `validateFlow > names a result with no edge` |
| TK0013-M2 | packages/engine/src/flow/validate.ts | unknown plugin step type fell back to an empty result list instead of an error | `validateFlow > names an unknown plugin step type` |
| TK0013-M3 | packages/engine/src/flow/validate.ts | disabled the unreachable-step check | `validateFlow > names an unreachable step` |
| TK0013-M4 | packages/engine/src/flow/load.ts | dropped the file name from the import-error message | `loadFlow > names the file when a module throws on import` |
| TK0013-M5 | packages/engine/src/flow/define-flow.ts | removed the `wait_person` result-name check | `tsc -b`: `define-flow.test.ts(51,7): Unused '@ts-expect-error' directive` |
| TK0013-M6 | packages/engine/src/flow/validate.ts | disabled the duplicate-id check | `validateFlow > names duplicate step ids` |
| TK0013-M7 | packages/engine/src/flow/validate.ts | restored the fallback from `dev/command` to the unqualified `command` | `validateFlow > matches a plugin step type by its full name only` |
| TK0011-M1 | `packages/engine/src/log/jsonl.ts` | `truncateTornLine` returned immediately, so a torn final line stayed on disk | `log backend: jsonl > a torn last line is cut off on open` |
| TK0011-M2 | `packages/engine/src/log/jsonl.ts` | `append` skipped the `expectedSeq` comparison | `log backend: jsonl > append assigns sequence numbers, enforces expectedSeq, and accepts an empty batch` |
| TK0011-M3 | `packages/engine/src/log/secret.ts`, `packages/engine/src/log/json-value.ts` | `Secret.toJSON` returned the value and the JSON walker stopped rejecting `Secret` | `log backend: jsonl > a Secret never reaches the log` |
| TK0011-M4 | `packages/engine/src/log/jsonl.ts` | `recordInput` ignored the dedupe index | `log backend: jsonl > recordInput stores one record per (source, sourceKey)` |
| TK0011-M5 | `packages/engine/src/log/jsonl.ts` | `startRun` stopped refusing an active flow/object pair | `log backend: jsonl > startRun keeps one active run per flow and object` |
| TK0011-M6 | `packages/engine/src/log/jsonl.ts` | `ensureSchema` stopped refusing a newer `schema_version` | `log backend: jsonl > a newer schema_version is refused with a clear error` |
| TK0011-M7 | `packages/engine/src/log/jsonl.ts` | `#rebuildInputs` recorded the file size from `statSync` instead of the bytes it had read | `opening a store does not miss an input appended during the rebuild` |
| TK0011-M8 | `packages/engine/src/log/json-value.ts` | the JSON walker stopped rejecting a callable `toJSON` | `log backend: jsonl > a payload with a toJSON method is refused and writes nothing` |
| TK0014-M1 | `packages/engine/src/kernel/decide.ts` | made the visit limit unreachable (`visit > Number.MAX_SAFE_INTEGER`) | `decide: visits > ends the run when a step is entered past the default maxVisits` |
| TK0014-M2 | `packages/engine/src/kernel/decide.ts` | changed the crash-loop stop from `>=` to `>` | `decide: recover > requests a safe step again and stops after three recoveries` |
| TK0014-M3 | `packages/engine/src/kernel/decide.ts` | treated every step as replay-safe on recover | `decide: recover > interrupts an unsafe step and leaves it` |
| TK0014-M4 | `packages/engine/src/kernel/decide.ts` | skipped the declared-result check | `decide: step_result > turns an undeclared result into an interrupted failure` |
| TK0014-M5 | `packages/engine/src/kernel/decide.ts` | inverted the timed-wait comparison (`now > due` returned early) | `decide: tick > does nothing before a timed wait is due` |
| TK0014-M6 | `packages/engine/src/kernel/decide.ts` | removed the step_result effect id/status/step guard | `decide: step_result > ignores a result for an unknown effect` |
| TK0014-M7 | `packages/engine/src/kernel/state.ts` | recorded a completed result as still `outstanding` | `evolve: each fact kind > step_result records the result once` |
| TK0012-M1 | `packages/engine/src/log/sqlite.ts` | `append` skipped the `expectedSeq` comparison | `log backend: sqlite > append assigns sequence numbers, enforces expectedSeq, and accepts an empty batch` |
| TK0012-M2 | `packages/engine/src/log/sqlite.ts` | `startRun` stopped refusing an active flow/object pair; the partial unique index still rejected the insert | `log backend: sqlite > startRun keeps one active run per flow and object` |
| TK0012-M3 | `packages/engine/src/log/sqlite.ts` | `ensureSchema` stopped refusing a newer `schema_version` | `log backend: sqlite > a newer schema_version is refused with a clear error` |
| TK0012-M4 | `packages/engine/src/log/sqlite.ts` | `recordInput` used `INSERT OR REPLACE`, so a duplicate reported `duplicate: false` | `log backend: sqlite > recordInput stores one record per (source, sourceKey)` |
| TK0012-M5 | `packages/engine/src/log/sqlite.ts` | `read` stopped reporting a missing run | `log backend: sqlite > a run file deleted by hand makes read fail without touching other runs` |
| TK0012-M6 | `packages/engine/src/log/sqlite.ts` | `read` ordered facts newest first | `log backend: sqlite > append assigns sequence numbers, enforces expectedSeq, and accepts an empty batch` |
| TK0012-M7 | `packages/engine/src/log/sqlite.ts` | open errors were rethrown unwrapped, so a read-only directory surfaced a raw SQLite error | `opening a store in a read-only directory fails with a clear error` |
| TK0012-M8 | `packages/engine/src/log/sqlite.ts` | `endRun` threw on an already-ended run | `log backend: sqlite > endRun is idempotent, unknown runs fail, and an ended run takes no facts` |
| TK0012-M9 | `packages/engine/src/platform/sqlite-open.ts` | `enableWal` rethrew `SQLITE_BUSY` instead of waiting for the other writer through the busy handler | `opening waits while another process holds the store` |
| TK0015-M1 | packages/engine/src/plugin/registry.ts | removed the duplicate plugin-name check | `plugin registry validation > rejects two plugins with the same name` |
| TK0015-M2 | packages/engine/src/plugin/registry.ts | removed the try/catch around an action's `when` | `plugin registry validation > hides and logs an action whose when throws` |
| TK0015-M3 | packages/engine/src/plugin/registry.ts | called the flow loader without the loaded step types | `plugin registry > gives the flow loader the loaded step types` |
| TK0015-M4 | packages/engine/src/plugin/registry.ts | removed the `operadPlugin` version check | `plugin registry validation > rejects a plugin with an unsupported API version` |
| TK0015-M5 | packages/engine/src/plugin/registry.ts | disabled the short-command clash check between plugins | `plugin registry validation > rejects two plugins that declare the same short command` |
| TK0015-M6 | packages/engine/src/plugin/registry.ts | skipped the check that a step returned a declared result | `plugin registry validation > rejects a step that returns a result it did not declare` |
| TK0015-M7 | packages/engine/src/plugin/store.ts | stopped appending a fact when an object is put | `plugin registry > runs the test plugin's step, command and action end to end` |
| TK0016-M1 | packages/engine/src/runner/service.ts | dropped the run id from the input key, so the second run's start was a duplicate | `operad command > pending, running and history answer in user words` |
| TK0016-M2 | packages/engine/src/runner/runner.ts | returned `ok` from the wall-time branch instead of a declared failure | `runner > a step that never ends becomes a failed result` |
| TK0016-M3 | packages/engine/src/runner/lock.ts | treated every existing lock as held, ignoring a dead PID | `runner > the run lock keeps one runner per run and clears a stale pid` |
| TK0016-M4 | packages/engine/src/loop/serve.ts | removed the due-time check, so a wait was woken early | `serve loop > does not wake a wait before it is due` |
| TK0016-M5 | packages/engine/src/views/history.ts | dropped the words for an interrupted unsafe step | `serve loop > recovers an unsafe run into a person wait, and an action ends it` |
| TK0016-M6 | packages/engine/src/views/pending.ts | suppressed the plugin actions on a waiting run | `operad command > pending, running and history answer in user words` |
| TK0016-M7 | packages/engine/src/config/config.ts | ignored the sqlite backend and always chose jsonl | `operad config > reads plugins and a sqlite store with a relative path` |
| TK0016-M8 | packages/engine/src/runner/service.ts | stopped ending the log run when the run ended | `runner > drives a run to the end, one batch per input` |
| TK0016-M9 | packages/engine/src/runner/service.ts | treated every recorded input as applied, even when no fact used it | `runner > an input recorded before a crash is applied on recovery` |
| TK0016-M10 | packages/engine/src/runner/runner.ts | replaced the wall-time message with a generic one | `runner > a synchronous step is stopped by the wall time` |
| TK0016-M11 | packages/engine/src/config/config.ts | installed no default plugin | `operad command > init creates the home and prints each plugin check` |
| TK0016-M12 | packages/engine/src/loop/serve.ts | stopped listening for the abort while sleeping | `serve loop > a sleeping loop ends as soon as the signal aborts` |
| TK0016-M15 | packages/engine/src/plugin/file-store.ts | stopped refreshing a reader from the file | `the file plugin store > a second reader sees facts another writer appended` |
| TK0016-M16 | packages/engine/src/plugin/builtin/shell.ts | reported a non-zero exit as success | `the base shell plugin > a command that exits non-zero is a failed result` (removed) |
| TK0016-M17 | packages/engine/src/runner/runner.ts | made `chooseFailure` fall back to the step's first declared result instead of naming the failure | `runner > a step that throws is not recorded as its success result` |
| TK0026-M1 | packages/engine/src/trigger/kernel.ts | ignored the stored result of a duplicate event and routed it again | `the kernel start entry > the same event twice records one input and starts one run` |
| TK0026-M2 | packages/engine/src/trigger/kernel.ts | stopped writing the event into the active run's history | `the kernel start entry > an event for an object with an active run goes into that run's history` |
| TK0026-M3 | packages/engine/src/trigger/kernel.ts | used the literal `$event.object` instead of the event's object | `the kernel start entry > a rule takes the event's object and its params reach the flow` |
| TK0026-M4 | packages/engine/src/plugin/registry.ts, packages/engine/src/trigger/kernel.ts | removed the step event type prefix check in both places | `the kernel start entry > ctx.emit starts a matched flow and a bad type is refused` |
| TK0026-M5 | packages/engine/src/kernel/decide.ts | disabled the hop-limit skip fact when a run ends | `the kernel start entry > hops stop after the ninth event and the history says why` |
| TK0026-M7 | packages/engine/src/trigger/rules.ts | disabled the flow-exists check at load | `trigger rules > a rule whose flow does not exist is refused at load` |
| TK0026-M8 | packages/engine/src/trigger/kernel.ts | dropped the input id from the start metadata | `the kernel start entry > the start fact is caused by the recorded event` |
| TK0026-M9 | packages/engine/src/loop/serve.ts | started the tick request with `log.startRun` instead of the kernel entry | `serve loop > starts a run a plugin asks for on tick` |
| TK0026-M10 | packages/engine/src/loop/serve.ts, packages/engine/src/trigger/kernel.ts | emitted the run-end event before ending the run, and stopped ending it inside the emitter | `the kernel start entry > a recovered run emits its end event once and starts the chained flow` |
| TK0026-M11 | packages/engine/src/trigger/kernel.ts | dropped the global `trigger_observed` fact for an observed event | `the kernel start entry > observe records what it would have started` |
| TK0026-M12 | packages/engine/src/log/sqlite.ts | disabled the migration of a legacy `inputs.run_id TEXT NOT NULL` table | `a store from before global inputs is migrated on open` |
| TK0026-M13 | packages/engine/src/loop/serve.ts | skipped loading `triggers.json` for a kernel built inside `serveOnce` | `serve loop > recovery starts a run-end chain without a kernel argument` |
| TK0026-M14 | packages/engine/src/runner/service.ts | marked the run ended before recording its end event | `run-end recovery > a crash after the run is ended still records its end event` |
| TK0017-M6 | packages/engine/src/platform/process-group.ts | kept 20 000 lines in the fact instead of 20 | `shell/command > megabytes of output land in the log and only the tail is in the fact` |
| TK0017-M7 | packages/engine/src/kernel/decide.ts | dropped the check params from the poll effect | `decide: tick > keeps a check's params in the poll effect` |
| TK0017-M8 | packages/engine/src/runner/runner.ts | ran a wait check without its params | `a flow through the runner > waits on shell/probe with its params` |
| TK0017-M9 | packages/engine/src/platform/process-group.ts | signaled only the process group leader, not the group | `shell/command > a child that outlives the line is in the group and is stopped` |
| TK0017-M10 | packages/engine/src/runner/runner.ts | terminated a cancelled worker without asking it to stop its processes | `a flow through the runner > a run cancel stops the command's process group in a worker` |
| TK0017-M11 | packages/engine/src/platform/process-group.ts | dropped the drain limit and waited for the output pipes to close | `shell/command > a child that leaves the group cannot hold the command open` (timed out) |
| TK0017-M12 | packages/engine/src/platform/process-group.ts | sent the grace SIGKILL without checking that the group still exists | `process groups > the grace SIGKILL is not sent to a group that ended` |
| TK0017-M15 | packages/engine/src/platform/process-group.ts | dropped the sentinel from the wrapper, so the group ends when the line exits | `process groups > the group outlives a finished line until the grace SIGKILL` |
| TK0017-M16 | packages/engine/src/platform/process-group.ts | left the line's stderr out of the log instead of folding it into the command's output | `shell/command > a non-zero exit is a failure with its code and output path` |
| TK0017-M17 | packages/engine/src/platform/process-group.ts | passed only the step's `env` to the command, dropping the host environment | `shell/command > the host environment is still there when env is given` |
| TK0017-M19 | packages/engine/src/platform/process-group.ts | removed the sentinel's TERM trap, so the stop's SIGTERM ends the group before the grace | `process groups > the sentinel survives the stop's SIGTERM` |
| TK0017-M20 | packages/engine/src/platform/process-group.ts | removed the wait for the sentinel's `ready` before the stop's first signal | `process groups > a stop before ready waits for the sentinel's trap` |
| TK0025-M1 | packages/engine/src/views/presentation.ts | disabled the Promise check on `row` | `presentation views > a Promise or a slow row becomes an error row, not a crash` |
| TK0025-M2 | packages/engine/src/views/presentation.ts | wrapped a timed-out `load` in a generic section error | `presentation views > a section over the timeout and over the cap is reported` |
| TK0025-M3 | packages/engine/src/views/presentation.ts | removed the required-note check in `act` | `presentation views > runs actions with a required note and with confirmation` |
| TK0025-M4 | packages/engine/src/views/presentation.ts | removed the confirmation check in `act` | `presentation views > runs actions with a required note and with confirmation` |
| TK0025-M5 | packages/engine/src/plugin/registry.ts | dropped the warning for two plugins' clashing default keys | `presentation views > a key clash drops the later default and the action still runs` |
| TK0025-M6 | packages/engine/src/views/presentation.ts | removed the event stream's bound | `presentation views > events coalesce a repeated id and stay bounded for a slow consumer` |
| TK0025-M9 | packages/engine/src/views/presentation.ts | only added the kernel history section when the plugin was loaded | `presentation views > an unknown id and an unloaded plugin's object are clear` |
| TK0025-M11 | packages/engine/src/plugin/file-store.ts | stopped watching the store directory, leaving subscriptions process-local | `presentation views > events reach a reader when another store writes the object` |
| TK0025-M12 | packages/engine/src/log/jsonl.ts | stopped watching the runs directory, leaving subscriptions process-local | `presentation views > events reach a reader when another jsonl log appends` |
| TK0025-M13 | packages/engine/src/log/sqlite.ts | stopped watching the database directory, leaving subscriptions process-local | `presentation views > events reach a reader when another sqlite log appends` |
| TK0025-M14 | packages/engine/src/views/presentation.ts | measured a row with `Date.now` instead of the injected clock | `presentation views > a Promise or a slow row becomes an error row, not a crash` |
| TK0025-M15 | packages/engine/src/views/presentation.ts | sliced the section at an arbitrary byte instead of a UTF-8 boundary | `presentation views > a truncated section keeps every multibyte character whole` |
| TK0025-M16 | packages/engine/src/log/sqlite.ts | never started the `PRAGMA data_version` poll | `sqlite.test.ts > a subscription learns of a write when the watch never fires` |
| TK0025-M17 | packages/engine/src/log/jsonl.ts | never started the run-file poll | `jsonl.test.ts > a subscription learns of a write when the watch never fires` |
| TK0025-M18 | packages/engine/src/log/sqlite.ts | reported every poll as unchanged instead of comparing `data_version` | `sqlite.test.ts > a subscription learns of a write when the watch never fires` |
| TK0025-M19 | packages/engine/test/fixtures/append-fact-child.ts | made the child write a different object, so only an in-process write could satisfy the reader | `presentation views > events reach a reader when another sqlite log appends` |
| TK0019-M4 | packages/engine/src/plugin/registry.ts | made the action name alone its identity, so plan and task actions clashed | `dev actions > confirm is one name on a plan and on a task` |
| TK0019-M6 | packages/engine/src/config/config.ts | installed only the shell plugin by default | `operad config > the default plugins are the shell plugin and dev` |
| TK0019-M14 | packages/engine/src/platform/file-lock.ts | release deleted the renamed lock before checking whose nonce it held | `the lock file > release never deletes another process's lock` |
| TK0019-M15 | packages/engine/src/platform/file-lock.ts | takeover deleted the renamed lock without comparing its nonce with the dead record's (also T-0065-M4) | `the lock file > a newer live lock renamed during a takeover is put back` |
| TK0019-M16 | packages/engine/src/platform/file-lock.ts | wrote the record to `dev.lock` before the link, so a crash between the two left a lock | `the lock file > a crash between the tmp write and the link leaves no lock` |
| TK0019-M17 | packages/engine/src/views/presentation.ts | skipped the plugin's `resolve` hook before the suffix lookup | `operad with the dev plugin > a bare id resolves in the repository of the current directory` |
| TK0019-M18 | packages/engine/src/platform/file-lock.ts | treated an unreadable lock as dead immediately instead of after 30 s | `the lock file > an unparsable lock is live until its mtime is 30 seconds old` |
| TK0019-M19 | packages/engine/src/plugin/file-store.ts | kept only the directory watch in a subscription and dropped the poll fallback | `the file plugin store > a subscription still reports a write the watch does not` |
| TK0019-M20 | packages/engine/src/platform/watch.ts | left the wait's directory watch and fallback timer open when it finished | `the lock file > a real wait closes its watch and its timer` |
| TK0026-M15 | packages/engine/src/loop/serve.ts | stopped adopting a pending start before spawning a run | `the kernel start entry > a crash after the run is created keeps the event that started it` |
| TK0026-M16 | packages/engine/src/trigger/kernel.ts | removed the log lookup that finds the run an input started | `event receipt recovery > a crash after startRun in auto mode keeps one outcome` |
| TK0026-M17 | packages/engine/src/log/jsonl.ts | made `recordOutcome` always append instead of returning the stored outcome | `event receipt recovery > two concurrent receives in observe mode keep one outcome` |
| TK0026-M18 | packages/engine/src/trigger/kernel.ts | moved a candidate's start before its resolve claim | `event receipt recovery > dismiss and startCandidate race; exactly one wins` |
| TK0018-M5 | packages/engine/src/runner/runner.ts | passed no flow params to a step | `harness-radian:prompt > runs the fake once with the prompt unchanged and ends with its result` |
| TK0028-M1 | packages/engine/src/plugin/paging.ts | made `matchesWhere` accept every object | `object list > filters on an indexed field (jsonl)` |
| TK0028-M2 | packages/engine/src/plugin/file-store.ts | stopped comparing a list cursor`s object type | `object list > refuses a cursor from another object type (jsonl)` |
| TK0028-M3 | packages/engine/src/plugin/action-schema.ts | skipped the enum check in `validateActionArgs` | `operad presentation commands > an enum argument is listed in help and validated` |
| TK0028-M4 | packages/engine/src/kernel/decide.ts | wrote `actor: null` into `person_answered` | `decide: person_answer > records who answered in person_answered` |
| TK0028-M5 | packages/engine/src/plugin/file-store.ts | made `subscribeFacts` ignore its cursor | `object facts > a subscription after a cursor gets only later facts (jsonl)` |
| TK0028-M6 | packages/engine/src/plugin/registry.ts | left the actor out of the action`s fact | `plugin registry > records who asked in the action's fact` |
| TK0028-M7 | packages/engine/src/plugin/file-store.ts | made a fact unsubscribe remove only the listener, never stopping the shared watcher | `store lifecycle and concurrency > stops the watcher when the last fact subscription ends` |
| TK0028-M8 | packages/engine/src/plugin/sqlite-store.ts | treated a declared empty index as an undeclared type | `store lifecycle and concurrency > refuses any filter when the type declares an empty index (sqlite)` |
| TK0028-M9 | packages/engine/src/runner/step-worker.ts | opened a JSONL store in the worker instead of the configured backend | `runner > a worker step writes to the configured sqlite store` |
| TK0028-M10 | packages/engine/src/plugin/file-store.ts | removed the append lock and took the next sequence from the stale entry count | `store lifecycle and concurrency > two jsonl writers assign unique, contiguous sequences` |
| TK0028-M11 | packages/engine/src/plugin/sqlite-store.ts | stopped polling for facts another connection committed | `store lifecycle and concurrency > a sqlite subscription sees a fact another connection appended` |
| TK0028-M13 | packages/engine/src/plugin/action-schema.ts | accepted a `role: "note"` property without type `"string"` | `plugin registry validation > rejects a note property that is not a string` |
| TK0028-M14 | packages/engine/src/plugin/registry.ts | left the actor out of the action context | `plugin registry > an action receives the person's actor` |
| TK0029-M1 | packages/engine/src/plugin/settings.ts | stopped filling declared defaults into an absent settings field | `plugin settings > fills declared defaults and gives the step a read-only section` |
| TK0029-M2 | packages/engine/src/plugin/settings.ts | made `deepFreeze` return the value without freezing it | `plugin settings > fills declared defaults and gives the step a read-only section` |
| TK0029-M3 | packages/engine/src/plugin/secrets.ts | wrote the secret file with mode 0644 instead of 0600 | `plugin secrets > set/get round-trips and writes 0600 in a 0700 directory` |
| TK0029-M4 | packages/engine/src/plugin/registry.ts | skipped every `requires` check | `plugin requires > refuses a plugin whose required plugin is missing` |
| TK0029-M5 | packages/engine/src/plugin/registry.ts | accepted every access profile field instead of refusing an unenforced one | `run access profile > refuses a field no step of the flow enforces, naming the field and step` |
| TK0029-M6 | packages/engine/src/plugin/load.ts | loaded a plugin even when its config entry said `enabled: false` | `plugin enable and disable > a disabled plugin is not loaded and its objects return after enable` |
| TK0029-M7 | packages/engine/src/kernel/decide.ts | dropped the access profile from the `run_started` fact | `run access profile > accepts a field one step of the flow enforces and gives it to every step` |
| TK0029-M9 | packages/engine/src/log/sqlite.ts | left a schema_version 1 store refused instead of adding `runs.access` | `opens a schema_version 1 store and adds the access column` |
| TK0029-M10 | packages/engine/src/log/jsonl.ts | left a schema_version 1 store refused instead of upgrading the marker | `opens a schema_version 1 store and upgrades the marker` |
| TK0029-M11 | packages/engine/src/config/config.ts | turned a null settings section into `{}` | `plugin settings > a null settings section refuses the plugin instead of becoming an empty object` |
| TK0029-M12 | packages/engine/src/plugin/registry.ts | accepted a null access profile as absent | `run access profile > refuses a null profile, which is not an access object` |
| TK0029-M13 | packages/engine/test/fixtures/plugins/secret-notes.ts | wrote the secret value into the step's fact | `plugin secrets > a run that uses a secret leaves it out of facts, history, environment and log files` |
| TK0026-M19 | packages/engine/src/trigger/kernel.ts | derived the emitting plugin from the event type instead of the caller | `the kernel start entry > emitStep checks the type against the caller's plugin, not the type` |
| TK0026-M20 | packages/engine/src/log/jsonl.ts | skipped the unique-key lookup, so a duplicate observe appended a second fact | `event receipt recovery > two processes delivering the same observe event write one fact (jsonl)` |
| TK0026-M21 | packages/engine/src/log/sqlite.ts | skipped the unique-key lookup, so a duplicate observe hit the unique index | `event receipt recovery > two processes delivering the same observe event write one fact (sqlite)` |
| TK0027-M1 | packages/engine/src/trigger/rules.ts | stopped removing plugin rules whose source and type a user rule names | `trigger rules > a user rule replaces every plugin rule with the same source and type` |
| TK0027-M2 | packages/engine/src/trigger/rules.ts | kept a later plugin's rule for a pair an earlier plugin already owns | `trigger rules > a later plugin's rule for the same pair is skipped and both are named` |
| TK0027-M3 | packages/engine/src/plugin/registry.ts | skipped validating the rules a plugin ships | `trigger rules > an invalid plugin rule is refused at load with the plugin name and index` |
| TK0027-M4 | packages/engine/src/plugin/registry.ts | stopped checking that a plugin rule's flow is loaded | `trigger rules > a plugin rule whose flow does not exist is refused at load` |
| TK0027-M7 | packages/engine/src/trigger/rules.ts | cast a rule's `start.params` without the log's JSON-value check | `trigger rules > a plugin rule whose params are not JSON is refused at load with the plugin name and index` |
| TK0027-M8 | packages/engine/src/trigger/rules.ts | joined source and type with a NUL instead of a JSON pair | `trigger rules > distinct source and type pairs are not confused when they contain a NUL` |
| TK0027-M9 | packages/engine/src/trigger/rules.ts | treated an explicitly undefined `start.params` as if the key were absent | `trigger rules > a plugin rule with an explicitly undefined params is refused at load` |
| TK0027-M10 | packages/engine/src/trigger/rules.ts | checked `start.params` through a second property read instead of the captured value | `trigger rules > a plugin rule's params are read once and the checked value is the one kept` |
| TK0027-M11 | packages/engine/src/trigger/rules.ts | checked the params but returned the original, accessor-bearing object | `trigger rules > a nested getter's params are frozen into a plain JSON snapshot at load` |
| TK0029-M14 | packages/engine/src/plugin/load.ts | treated every access error as a missing config file, not just `ENOENT` | `loadPluginRegistry > reports an unreadable config file instead of loading nothing` |
| TK0030-M1 | `packages/engine/test/fixtures/sqlite-hold.ts` | removed the holder's busy timeout, so its `COMMIT` returned `SQLITE_BUSY` when the opener's busy handler briefly held a shared lock | `opening waits while another process holds the store` (1 failure in 50 runs under load) |
| TK0024-M3 | packages/engine/src/config/config.ts | left `harness-radian` out of the plugins a new home installs | `operad config > the default plugins are shell, the radian harness and dev` |
| step-timeout-M1 | packages/engine/src/runner/runner.ts | `timeoutMsFor` ignored the step type's `timeoutSecs` and always used the runner's step timeout | `runner > a step's own timeoutSecs replaces the runner's step timeout` |
| TK0012-M1 | packages/engine/src/flow/validate.ts | stopped counting `interrupted` as a possible result of an unsafe step | `validateFlow > requires an interrupted edge for every unsafe step` |
| TK0012-M3 | packages/engine/src/loop/serve.ts | treated every `running` run as a crash, so a freshly requested effect was recovered instead of run | `serve loop > a recorded answer runs the next step in serve's process` |
| TK0012-M6 | packages/engine/src/runner/runner.ts | recorded pid 0 on the step-start fact instead of the executing process | `operad with the dev plugin > dev:reject from the CLI records, and serve runs the next step` |
| waiting-notices-M3 | packages/engine/src/views/presentation.ts | the History section skipped the actions people ran | `operad with the dev plugin > a plan shows its auto level and priority, and its history shows who confirmed and set it` |
| waiting-notices-M5 | packages/engine/src/views/presentation.ts | `show` with no id listed the oldest changes first | `operad with the dev plugin > show without an id lists the ten latest changes; an unknown id lists the five closest` |
| waiting-notices-M6 | packages/engine/src/views/presentation.ts | an unknown id listed the farthest ids instead of the closest | `operad with the dev plugin > show without an id lists the ten latest changes; an unknown id lists the five closest` |
| waiting-notices-M7 | packages/engine/src/trigger/kernel.ts | an event recorded in a run lost its summary text | `dev.waiting > work did nothing: one event, once, also when the step runs again` |
| TK0005-M1 | packages/engine/src/platform/sqlite-open.ts | `setBusyTimeout` installed no busy timeout | `the busy timeout is installed on the connection` |
| TK0005-M3 | packages/engine/src/platform/file-lock.ts | `linkExclusive` reported success when the target already existed | `the lock file > a live holder blocks until the deadline and names its pid` (and six more in that file) |
| TK0005-M4 | packages/engine/src/platform/process-group.ts | the shared stop never sent the grace SIGKILL | `process groups` and the harness-radian tests (timed out) |
| TK0005-M5 | packages/engine/src/platform/sqlite-open.ts | `enableWal` rethrew `SQLITE_BUSY` instead of waiting (also TK0008-M1) | `switching to WAL waits while another process holds the database` |
| TK0005-M6 | packages/engine/src/platform/watch.ts | `resolveSubscriptionWatch` ignored an injected watch | `the injected watch, timer and period replace the defaults` |
| TK0005-M7 | packages/engine/test/platform/no-copies.test.ts | dropped the `process.kill(-` pattern from the scan | `the platform module is the only copy > the scan finds each forbidden call outside platform/` |
| TK0009-M1 | packages/engine/src/platform/process-group.ts | the drain grace used `globalThis.setTimeout` instead of the injected clock | `shell/command > a child that leaves the group cannot hold the command open` (timed out) |
| TK0009-M2 | packages/engine/src/platform/process-group.ts | a finished line took the TERM/grace stop instead of a direct SIGKILL | `process groups > a finished line is stopped with a single SIGKILL` |
| TK0009-M3 | packages/engine/src/platform/process-group.ts | the sentinel looped forever instead of watching the host process | `the sentinel's host > a sentinel whose host was killed ends when its line finishes` |
| TK0009-M4 | packages/engine/src/platform/process-group.ts | `exitFromStatus` mapped status 130 to a signal and dropped the code | `shell/command > a command that exits 130 keeps the exit code in the fact` |
| TK0009-M5 | packages/engine/src/platform/process-group.ts | `ControlReader.destroy()` set closed before the stream close could resolve the waiter | `the control reader > destroy resolves a pending read` (timed out) |
| T-0021-M1 | packages/engine/src/runner/limits.ts | `grant` compared `held > concurrent` instead of `held >= concurrent`, giving one place too many | `step limits (memory) > two steps run, the third starts when one ends` |
| T-0021-M2 | packages/engine/src/runner/limits.ts | `compareQueue` ordered the queue newest first | `step limits (memory) > a queue is first come, first served across four` |
| T-0021-M3 | packages/engine/src/runner/limits.ts | `grant` counted the places held under every key, not just the key being granted | `step limits (memory) > different keys do not block each other and no key is never limited` |
| T-0021-M4 | packages/engine/src/plugin/registry.ts | a step started with `ctx.runStep` took no place under its key | `step limits (memory) > a step a step starts counts against the key` |
| T-0021-M5 | packages/engine/src/loop/serve.ts | a `serve` pass no longer granted free places | `step limits survive a crash > after the result, before the next is granted: the next gets the slot on restart` |
| T-0021-M6 | packages/engine/src/runner/limits.ts | `acquire` wrote `step_queued` again for a step that already had its place | `step limits survive a crash > after step_slot, before the step starts: the step runs holding its slot` |
| T-0021-M7 | packages/engine/src/plugin/registry.ts | stopped checking that `limit.key` is a function | `plugin registry validation > step limits > refuses a declaration of the wrong shape, naming plugin and step type` |
| T-0021-M8 | packages/engine/src/runner/limits.ts | `queuedSteps` counted one more step ahead than there was | `step limits (memory) > two steps run, the third starts when one ends` |
| T-0021-M11 | packages/engine/src/runner/limits.ts | a `step_queued` after a `step_released` for the same effect was ignored again | `step limits after a released place > a step queued again after its release gets a place` |
| T-0022-M1 | packages/engine/src/plugin/usage.ts | `validateUsage` skipped the last token field | `validateUsage > refuses each wrong field and names it` |
| T-0022-M2 | packages/engine/src/plugin/usage.ts | `readUsage` read an old fact's `cache_write` as `cacheread` | `readUsage > reads a fact stored before the standard field existed` |
| T-0022-M3 | packages/engine/src/plugin/registry.ts | the harness result check never ran | `end results > the plugin check refuses a harness step that declares another name` |
| T-0022-M4 | packages/engine/src/plugin/usage.ts | `END_RESULTS` lost `nothing`, so the manual's table no longer matched | `end results > the manual's table lists exactly the exported results` |
| T-0022-M12 | packages/engine/src/plugin/usage.ts | `readUsage` did not report a malformed usage | `readUsage > a malformed standard usage is reported once, naming the field` |
| T-0022-M13 | packages/engine/src/plugin/usage.ts | `readUsage` read an old `incomplete` cost as exact | `readUsage > reads a fact stored before the standard field existed` |
| engine-followups-2-M1 | `packages/engine/src/runner/runner.ts` | `timer.unref()` put back on the in-process step timeout timer (the test child had top-level await, which Bun keeps alive, so it hid the missing timer; the child now runs from a plain function) | `runner > a step that never settles still times out in a memory-backed process` |
| engine-followups-2-M2 | `packages/engine/src/config/config.ts` | `addDefaultPlugins` wrote the config file in place instead of a temp file and rename | `operad config > a failed write leaves the existing config whole` |
| engine-followups-2-M4 | `packages/engine/src/plugin/registry.ts` | a run whose object is missing got `at: 0` instead of the run's last time | `plugin registry validation > a waiting run with no object shows its own last time and is logged once` |
| engine-followups-2-M5 | `packages/engine/src/plugin/registry.ts` | the missing object was logged on every call, not once per run | `plugin registry validation > a waiting run with no object shows its own last time and is logged once` |
| T-0027-M6 | packages/engine/src/config/config.ts | `readMcp` dropped `confirmActions` and returned an empty list | `operad config > reads mcp actions and applies their defaults` |
| TK0009-M11 | `packages/engine/src/platform/process-group.ts` | the shell's own exit replaced the status in its end record when the exit event came first | `a line's end record > a status the shell wrote survives the shell's exit arriving first` |
| TK0009-M12 | `packages/engine/src/platform/process-group.ts` | the sentinel did not watch its host while the line ran | `the sentinel's host > a line still running when its host dies is stopped with its sentinel` |
| TK0009-M13 | `packages/engine/src/platform/process-group.ts` | a control pipe that closed while the sentinel lived was followed by a wait for the sentinel's exit with no stop | `a control pipe that closes early > the group is stopped instead of waited for` |
| T-0024-M1 | `packages/engine/src/runner/ask.ts` | a second claim for the same question was not refused as already answered | `ctx.ask > of two answers at once one wins and the other is refused` |
| T-0024-M2 | `packages/engine/src/runner/ask.ts` | a claimed answer without its fact was never written by the waiting step | `ctx.ask > an answer claimed by a process that stopped before the fact is still delivered` |
| T-0024-M3 | `packages/engine/src/runner/ask.ts` | the grace took the first value that was set (the call over the config) instead of the narrowest | `ctx.ask > the grace is the narrowest of the call, the step param and the config` |
| T-0024-M4 | `packages/engine/src/runner/ask.ts` | asking again after a crash wrote a second `ask_opened` | `ctx.ask survives a crash > after ask_opened, before the answer: asked again, one item` |
| T-0024-M5 | `packages/engine/src/runner/ask.ts` | an answer to a question whose step ended without closing it was taken | `ctx.ask survives a crash > an answer to a question whose step ended without closing it is refused and recorded` |
| T-0024-M6 | `packages/engine/src/kernel/decide.ts` | the flow wait after a timed-out ask took a new wait id | `ctx.ask (memory) > an answer after the timeout goes through the flow wait with one item` |
| T-0024-M7 | `packages/engine/src/views/pending.ts` | a question a step waits on was not listed as pending | `ctx.ask (memory) > an answer within the grace goes to the waiting step` |
| T-0024-M8 | `packages/engine/src/flow/validate.ts` | a `waiting` edge to a step that is not a wait_person step was accepted | `validateFlow > a step that can end waiting needs a waiting edge to a wait_person step` |
| T-0024-M9 | `packages/engine/src/plugin/registry.ts` | `onTimeout: "reject_once"` ended the step waiting | `ctx.ask > reject_once returns to the step with rejected` |
| T-0024-M10 | `packages/engine/src/runner/runner.ts` | the step's own timeout kept running while a question was open | `ctx.ask > the step's own timeout does not run while it waits for an answer` |
| T-0024-M11 | `packages/engine/src/runner/runner.ts` | the runner told a worker's question it was refused | `ctx.ask (file) > an answer within the grace goes to the waiting step` |
| T-0024-M12 | `packages/engine/src/runner/ask.ts` | a question already timed out was waited for again after a crash | `ctx.ask survives a crash > after the timeout, before the flow wait: the wait is reached with the same id` |
| T-0024-M13 | `packages/engine/src/runner/ask.ts` | a question already answered was not delivered from the fact after a crash | `ctx.ask survives a crash > after ask_answered, before the step reads it: delivered from the fact` |
| T-0024-M14 | `packages/engine/src/config/config.ts` | `ask.graceSecs` without a value read as 1 instead of 600 | `operad config > reads ask.graceSecs and rejects a malformed ask section` |
| T-0024-M16 | `packages/engine/src/plugin/registry.ts` | `ctx.ask` with onTimeout waiting did not check that the step declares `waiting` | `ctx.ask > a step that asks with onTimeout waiting must declare waiting` |
| T-0024-M17 | `packages/engine/src/config/config.ts` | `ask.graceSecs` above the timer limit was accepted | `operad config > reads ask.graceSecs and rejects a malformed ask section` |
| T-0024-M18 | `packages/engine/src/runner/ask.ts` | a second question at once in one step was not refused | `ctx.ask > a second question at once in one step is refused` |
| T-0024-M19 | `packages/engine/src/runner/answer.ts` | an answer without a wait id went to the newest open question even when its step was dead | `ctx.ask survives a crash > an old open question does not change the error for an answer` |
| T-0024-M20 | `packages/engine/src/runner/ask.ts` | a duplicate claim was not refused, so two processes could both win | `ctx.ask answers from two processes > of two processes answering one question exactly one wins` |
| T-0024-M21 | `packages/engine/src/plugin/registry.ts` | a call's grace above the timer limit was accepted | `ctx.ask > a grace above the timer limit is refused` |
| T-0023-M1 | `packages/engine/src/runner/runner.ts` | the in-process step timeout used real timers, not the runner's `timers` | `runFlow > with a fake clock a step timeout ends interrupted` |
| T-0023-M2 | `packages/engine/src/testing/world.ts` | `answer` accepted any wait id | `runFlow > a person wait is answered by id, and only with a choice it offers` |
| T-0023-M3 | `packages/engine/src/testing/clock.ts` | `advance` left out a timer due exactly at the target | `runFlow > a step timeout does not fire before the clock passes it` |
| T-0023-M4 | `packages/engine/src/testing/index.ts` | `emit` reported an unmatched event as started | `emit > an event no rule matches starts nothing` |
| T-0023-M5 | `packages/engine/src/testing/world.ts` | the world made one pass only, so a run started by a run's end was never run | `one world across calls > a run that ends by itself starts the next run, and it is run` |
| T-0023-M6 | `packages/engine/src/testing/world.ts` | a plugin given by path ran against a memory store, so its steps stayed in the test's process | `isolation > a plugin given by path runs its steps in a worker, as serve does` |
| T-0023-M7 | `packages/engine/src/testing/world.ts` | a repeated event key was reported as started | `one world across calls > the same key arriving twice starts one run` |
| T-0023-M8 | `packages/engine/src/runner/runner.ts` | a worker step's timeout used real timers, not the runner's `timers` | `isolation > a fake clock times out a step in a worker too` |
| T-0025-M1 | `packages/engine/src/runner/grants.ts` | `useGrant` did not look for an earlier `grant_used`, so a used permission could be used again | `a one-time permission survives a crash > using a permission twice, from two callers, succeeds once` |
| T-0025-M2 | `packages/engine/src/plugin/registry.ts` | a step with `resumable: false` kept the `onTimeout` the call asked for | `ask resume (memory) > a step that cannot resume has its question forced to reject_once` |
| T-0025-M3 | `packages/engine/src/kernel/decide.ts` | a grant that named the approving choice was given for any choice | `decide: an answered question returns to the step > a grant that names the approving choice is not given for another` |
| T-0025-M4 | `packages/engine/src/runner/grants.ts` | `useGrant` returned true without writing `grant_used` | `a one-time permission survives a crash > a crash right after grant_used does not give the permission twice` |
| T-0025-M10 | `packages/engine/src/kernel/decide.ts` | any choice approved a grant (no named choice, no `approve` default) | `decide: an answered question returns to the step > with no named choice only "approve" gives the permission` |
| T-0025-M11 | `packages/engine/src/kernel/decide.ts` | the answer reached only a step the wait edge pointed to directly | `decide: an answered question returns to the step > the answer reaches the step that asked through a step in between` |
| T-0025-M12 | `packages/engine/src/plugin/registry.ts` | `ctx.ask` accepted a grant with no approving choice for a question with choices | `a question that offers a permission is checked before anyone is asked > a question with choices needs the grant to name the choice that approves` |
| T-0025-M13 | `packages/engine/src/plugin/registry.ts` | a step with `grants: false` could ask for a permission | `a question that offers a permission is checked before anyone is asked > a step that cannot enforce a permission cannot ask for one` |
| tui-autostart-M1 | packages/engine/src/config/config.ts | `DEFAULT_HTTP` was disabled again | `operad config > a missing config means jsonl at <home>/store` |
| tui-autostart-M2 | packages/engine/src/config/config.ts | an `http` section without `enabled` meant off | `operad config > reads http options and applies their defaults` |
| tui-autostart-M19 | packages/engine/src/loop/serve.ts | `serve()` took its own lock instead of the one handed to it | `a second operad serve > exits 4 on a held home before it reads the config, the store or the port` (the first serve failed against its own lock) |
| pending-row-M1 | packages/engine/src/views/pending.ts | the rows were built but not put on the items | `pending items carry their object's row > the row is the one the list shows, with the run flags` and the others in that file |
| pending-row-M2 | packages/engine/src/views/pending.ts | a candidate carried an object, so it got a row | `pending items carry their object's row > a candidate has no row` |
| pending-row-M3 | packages/engine/src/views/presentation.ts | the error row for a gone object had no `no object` message | `pending items carry their object's row > an object deleted after the run started gets an error row, and the rest are listed` |
| pending-row-M4 | packages/engine/src/views/presentation.ts | a built row lost its waiting flag, so it differed from the list's | `pending items carry their object's row > the row is the one the list shows, with the run flags` |
| T-0048-M1 | packages/engine/src/plugin/filters.ts | an error row was judged by the filter's states like any other | `object type filters > an error row is shown by every filter` |
| T-0048-M2 | packages/engine/src/views/presentation.ts | a row the filter left out was not counted in `hidden` | `object type filters > a filter keeps matching rows and counts the rest as hidden`, `a filter that hides every row returns no rows and the total` |
| T-0048-M3 | packages/engine/src/views/presentation.ts | a filtered page never gave a `next` cursor | `object type filters > paging works within the filtered list and never returns a short page early` |
| T-0048-M4 | packages/engine/src/plugin/registry.ts | a plugin could declare a filter named `all` | `object type filters > plugin loading refuses a malformed declaration with the field path` |
| T-0048-M5 | packages/engine/src/http/server.ts | `GET /v1/objects` without `filter` ignored the type's default | `filters over HTTP > /v1/types lists filters and /v1/objects applies them` |
| T-0032-M1 | packages/engine/src/http/server.ts | `GET /v1/keys` reported every binding as `plugin`, hiding the person's override | `http server > GET /v1/keys lists the plugin defaults and the person's overrides` |

## T-0047 — a qualified id and `--repo` must agree

| id | file | mutation | failing test |
|---|---|---|---|
| T-0047-M6 | packages/engine/src/views/presentation.ts | show accepted `--repo` that differs from a qualified id | `dev` cli test `a qualified id with an unknown repository, or a conflicting --repo, is refused` |
| T-0043-M8 | packages/engine/src/plugin/registry.ts | a nested step did not pass the parent's event destination on | `dev/work with workers > a rework waits for its worker while another worker is free` (`pool.waiting` could not be sent) |
| T-0069-M1 | packages/engine/src/views/presentation.ts | the mark check never rejected a value | `presentation views > an unknown mark is an error row naming the allowed marks` |
| T-0069-M2 | packages/engine/src/views/presentation.ts | the badge limit refused 16 characters instead of 17 | `presentation views > a badge over 16 characters or over several lines is an error row` |
| T-0069-M3 | packages/engine/src/views/presentation.ts | a valid mark was left off the row | `presentation views > a valid mark and badge pass through list and get; a plain row is unchanged` |

## T-0068 — the running view names the object and times the step

| id | file | mutation | failing test |
|---|---|---|---|
| T-0068-M1 | packages/engine/src/views/running.ts | a new attempt (`effect_requested`) no longer reset the step time | `the running view names the object and times the step > step time resets on a new step and on a new attempt` |
| T-0068-M2 | packages/engine/src/views/running.ts | an error row's message was returned as the title | `the running view names the object and times the step > a throwing row leaves the title null` |
| typed-bare-id-M1 | packages/engine/src/views/presentation.ts | a typed bare id (`task:T-0043-x`) skipped the scoped lookup | `presentation views > a typed bare id finds a scoped object of its type, as the app opens a row` |

## T-0065 — a cancelled line never hangs, and a lock takeover keeps one holder

| id | file | mutation | failing test |
|---|---|---|---|
| T-0065-M1 | packages/engine/src/platform/process-group.ts | the stop sent its last SIGKILL once and did not look for a child the signal missed | `process groups > a straggler that missed the SIGKILL is killed again while the group exists`, `a child forked as the group is signaled does not outlive the stop` |
| T-0065-M2 | packages/engine/src/platform/process-group.ts | the stop that gave up on `ready` sent its SIGKILL once and did not look for a missed child | `process groups > a stop that gave up on ready also kills a straggler again`, `a stop before ready waits for the sentinel's trap` |
| T-0065-M3 | packages/engine/src/platform/process-group.ts | the look for a straggler found it and did not signal the group again | `process groups > a straggler that missed the SIGKILL is killed again while the group exists`, `a stop that gave up on ready also kills a straggler again` |
| T-0065-M5 | packages/engine/src/platform/process-group.ts | the sweep signalled the group id after the sentinel was reaped, when an unrelated group could own it | `process groups > no signal goes to the group id once the sentinel is reaped` |
| T-0065-M6 | packages/engine/src/platform/process-group.ts | the sweep ran although the first SIGKILL reported the group already gone, when an unrelated group could own the id | `process groups > a SIGKILL that finds no group starts no sweep` |

## T-0064 — mcp.channel config

| id | file | mutation | failing test |
|---|---|---|---|
| T-0064-M8 | packages/engine/src/config/config.ts | an unknown mcp.channel.notify entry was accepted | `operad config > rejects a malformed mcp section and keeps it when written` |
| T-0064-M6 | packages/engine/src/views/presentation.ts | the list row dropped the plugin's final flag | `the channel's sources > what the default sends > a plan-like object reaching its final state sends with reason ended` |

## T-0089 — fences per CommonMark

| id | file | mutation | failing test |
|---|---|---|---|
| T-0089-M1 | packages/engine/src/markdown.ts | an opening fence accepted only exactly three backticks (`{3}`), so `````diff` lost its language | `markdown fences > a four-backtick fence reads its language and colours a diff` |
| T-0089-M2 | packages/engine/src/markdown.ts | a closing fence ignored its length (any fence of the same character closed) | `markdown fences > a ``` line inside a ```` fence is content` |
| T-0089-M3 | packages/engine/src/markdown.ts | a closing fence ignored its character (a backtick fence closed a tilde fence) | `markdown fences > closing needs the same character and a length at least the opening's` |
| T-0089-M4 | packages/engine/src/markdown.ts | the language was the whole info string, not its first word | `markdown fences > only the first word of the info string is the language` |
| T-0089-M5 | packages/engine/src/markdown.ts | `---`/`+++` diff headers were drawn bold again instead of red/green | `markdown > a four-backtick diff colours + and - lines and keeps indentation` |
| T-0094-M8 | packages/engine/src/views/pending.ts | the pending view left out the plugins' standing items | `standing pending items > a plugin's items join the pending view, wait on no run and go when the plugin stops reporting them` |
| T-0094-M9 | packages/engine/src/plugin/registry.ts | a standing hook that threw was raised instead of logged | `standing pending items > a plugin's items join the pending view, wait on no run and go when the plugin stops reporting them` |
| T-0052-M1 | packages/engine/src/views/presentation.ts | `root` kept the rows that have a parent instead of those without | `row parent > root lists only rows with no parent, across types in type order` |
| T-0052-M2 | packages/engine/src/views/presentation.ts | a parent id matched only as written, not as the resolved `type:id` or bare id | `row parent > parent= lists only that parent's children and the row carries parent` |
| T-0052-M3 | packages/engine/src/views/presentation.ts | the level list ignored the type's filter, so no row was hidden | `row parent > the default filter applies under parent= and hidden counts the filtered rows` |
| T-0052-M4 | packages/engine/src/views/presentation.ts | a list without a type walked the types in reverse order | `row parent > root lists only rows with no parent, across types in type order` |
| T-0052-M5 | packages/engine/src/views/presentation.ts | the kernel dropped the row's `parent` | `row parent > parent= lists only that parent's children and the row carries parent` |
| T-0052-M6 | packages/engine/src/views/presentation.ts | a level cursor was accepted for a different parent | `row parent > pages keep the order and a cursor cannot be moved to another list` |
| T-0052-M7 | packages/engine/src/http/server.ts | `/v1/types` left out each type's plugin | `hierarchy over HTTP > /v1/types names the plugin and /v1/objects takes root and parent` |
| T-0052-M8 | packages/engine/src/http/server.ts | `/v1/objects` ignored `parent=` | `hierarchy over HTTP > /v1/types names the plugin and /v1/objects takes root and parent` |
| T-0074-M1 | packages/engine/src/views/history.ts | `runHistoryLines` kept the "moving to" reason for plain results (dropped the PLAIN_RESULTS check) | `readable run history > one line per step attempt with time, outcome and duration` |
| T-0074-M2 | packages/engine/src/views/history.ts | a running step's time so far was measured from its own start (always 0s) | `readable run history > a running step shows how long so far, a person's answer keeps its line` |
| T-0074-M3 | packages/engine/src/views/history.ts | the date line was never written | `readable run history > a new day gets a date line` |
| T-0074-M4 | packages/engine/src/views/history.ts | `oneLine` cut details even with `full` | `readable run history > details are cut to one line, and --full keeps them` |
| T-0074-M5 | packages/engine/src/views/presentation.ts | the run id was printed in the heading as well as at the end | `shows a row, the section directory, the kernel history and actions` |
| T-0074-M6 | packages/engine/src/views/history.ts | an entered end step opened an attempt line (the end-step skip removed) | `readable run history > a run that ends on an end step has no line for that step` |
| T-0053-M8 | packages/engine/src/views/presentation.ts | a list did not run the types' `prepare` first | `object type prepare > a list and a get see objects the type brings up to date first, once` |
| T-0075-M20 | packages/engine/src/views/running.ts | a run waiting for a person counted as running, so a plugin view saw a current step | `the running view names the object and times the step > the current step of a run is what the running view reports, and nothing once it waits or ends` |
| T-0075-M24 | packages/engine/src/views/running.ts | an ended run reported the step it ended in even when it was waiting for a person | `the running view names the object and times the step > an ended run reports the step it was in, but not a person wait` |
| T-0075-M25 | packages/engine/src/views/running.ts | an ended run was read after its end, so no step was in flight | `the running view names the object and times the step > an ended run reports the step it was in, but not a person wait` |
| T-0096-M1 | packages/engine/src/plugin/registry.ts | `startProblem` did not follow a step's `calls` | `a start whose called step is not loaded > absent: the plugin is not loaded at all` |
| T-0096-M2 | packages/engine/src/plugin/registry.ts | a disabled plugin was reported as not loaded | `a start whose called step is not loaded > disabled: refused with the step, the plugin and the command` |
| T-0096-M3 | packages/engine/src/trigger/kernel.ts | `realizeStart` did not refuse a flow with a missing step | `a start whose called step is not loaded > absent: the plugin is not loaded at all` |
| T-0096-M4 | packages/engine/src/loop/serve.ts | serve spawned a child for a run whose called step is missing | `a start whose called step is not loaded > recovery leaves a run whose called step went missing, and says why` |
| T-0096-M5 | packages/engine/src/plugin/registry.ts | a nested call was never checked against `calls` | `calls > a call the step did not declare fails in tests` |
| T-0096-M6 | packages/engine/src/plugin/registry.ts | every nested call to a harness step was refused | `calls > a call a step of a harness plugin needs no declaration` |
| T-0053-M10 | packages/engine/src/views/presentation.ts | a tree list did not run the types' `prepare` first | `object type prepare > a root list called first sees them too` |
| T-0079-M1 | packages/engine/src/markdown.ts | number columns were shrinkable like text columns | `table fit > squeezed hard, text columns give way and number columns keep their width` |
| T-0079-M2 | packages/engine/src/markdown.ts | numbers, durations and money were left-aligned | `table fit > numbers, durations and money are right-aligned` |
| T-0079-M3 | packages/engine/src/markdown.ts | the column gap was three spaces instead of two | `table fit > a table narrower than the width keeps its content, without pipes` |
| T-0079-M6 | packages/engine/src/markdown.ts | cell widths were counted in code points, not display columns | `table fit > wide characters are measured in columns, so a CJK title fits` |
| T-0106-M1 | packages/engine/test/fixtures/plugins/testing-isolation.ts | `resetCalls` did nothing, so the in-process count kept growing across reruns | `isolation > in process, module state is shared: faster, not isolated` (fails on rerun 2 of `--rerun-each`) |
| T-0098-M1 | packages/engine/src/loop/code-watch.ts | `diffFingerprints` ignored a removed file | `code fingerprints > a changed, added or removed file differs; the same text written again does not` |
| T-0098-M2 | packages/engine/src/loop/code-watch.ts | an event during the quiet period no longer restarted it | `a code watch > acts once, a quiet period after the last event` |
| T-0098-M3 | packages/engine/src/loop/code-watch.ts | an event while the answer was pending started a quiet period | `a code watch > a reload ends the watch; a change during the answer does nothing more` |
| T-0098-M4 | packages/engine/src/loop/code-watch.ts | a kept change was offered again for the same files | `a code watch > a kept change is not offered again until the files change again` |
| T-0098-M5 | packages/engine/src/loop/code-watch.ts | a changed settings file no longer made a kept change be offered again | `a code watch > a settings file changing after a kept change is offered again` |
| T-0098-M6 | packages/engine/src/loop/code-watch.ts | `stop` left the directory watches open | `a code watch > a stopped watch ignores events and leaves no timers` |
| T-0098-M7 | packages/engine/src/loop/code-watch.ts | `stop` left the fallback timer set | `a code watch > a stopped watch ignores events and leaves no timers` |
| T-0098-M8 | packages/engine/src/runner/runner.ts | a hand-over wrote no line for history | `a run's process between steps > hands over after a step, says so in history, and a fresh process finishes without repeating it` |
| T-0098-M9 | packages/engine/src/runner/runner.ts | a hand-over was asked for when the run had ended | `a run's process between steps > goes on when nothing asks for a hand-over` |
| T-0096-M9 | packages/engine/src/trigger/kernel.ts | `refusedStarts` listed nothing for a refused start | `a start whose called step is not loaded > enabling the plugin and starting again works; the event was kept` |
| T-0096-M10 | packages/engine/src/trigger/kernel.ts | `startCandidate` recorded the person's choice before refusing, so the candidate left the pending view | `a candidate started while its plugin is disabled > stays pending with the reason, and starts after the plugin is enabled` |
| T-0096-M11 | packages/engine/src/trigger/kernel.ts | `refusedStarts` skipped a candidate whose choice was recorded | `a candidate started while its plugin is disabled > a choice recorded before the refusal is listed with the reason` |
| T-0107-M3 | packages/engine/src/platform/process-group.ts | a passed line no longer got the SIGKILL to its group, so a backgrounded child lived on | `shell/command > a child that outlives the line is in the group and is stopped` (child now `sleep 30`, longer than `waitForGone` waits) |
| T-0107-M4 | packages/engine/src/platform/process-group.ts | a cancelled command was sent no signal at all | `a flow through the runner > a run cancel stops the command's process group in a worker` (line now `sleep 30`) |
| T-0090-M1 | packages/engine/src/views/presentation.ts | a section result dropped the plugin's `pages` | `presentation views > reads sections, pages with next and grows a live section` |
| T-0146-M1 | packages/engine/src/plugin/registry.ts | a step that ended did not sweep the processes carrying its marker | `what a step leaves behind > a detached loop in a new process group is gone when the step ends` |
| T-0146-M2 | packages/engine/src/platform/step-reap.ts | the sweep picked every marked process of the home, not just the step's marker | `what a step leaves behind > a process of another run, and one with no marker, are not touched` |
| T-0146-M3 | packages/engine/src/platform/step-reap.ts | the sweep ignored the home in the marker | `what a step leaves behind > a process of the same run and step in another home is not touched` |
| T-0146-M4 | packages/engine/src/platform/process-group.ts | `runLine` no longer put the marker in the command's environment | `what a step leaves behind > a detached loop in a new process group is gone when the step ends` |
| T-0146-M5 | packages/engine/src/platform/step-reap.ts | the serve-start sweep stopped processes of active runs too | `serve loop > serve start stops marked processes of runs that are not active, and says so once` |
| T-0146-M6 | packages/engine/src/loop/serve.ts | `serve` did not run the start sweep | `serve loop > serve start stops marked processes of runs that are not active, and says so once` |
| T-0146-M7 | packages/engine/src/platform/step-reap.ts | the first of two steps with one marker swept when it ended | `what a step leaves behind > of two steps with one marker at once, only the last to end sweeps` |
| T-0146-M8 | packages/engine/src/platform/step-reap.ts | the sweep no longer climbed from a marked process to the shell that started it | `what a step leaves behind > a system shell that starts the marked process again is stopped with it` |
| T-0146-M9 | packages/engine/src/platform/process-group.ts | `runLine` no longer told the platform its sentinel, so nothing below it was followed | `what a step leaves behind > a system shell loop left in the background is stopped, though the system hides its environment` |
| T-0080-M1 | packages/engine/src/views/settings.ts | `setSetting` skipped the schema validation | `settings > an invalid value is refused with the schema's reason and nothing is written` |
| T-0080-M2 | packages/engine/src/views/settings.ts | a confirm setting was written without `confirmed` | `settings > a confirm setting needs confirmed` |
| T-0080-M3 | packages/engine/src/views/settings.ts | a setting not marked editable could be changed | `settings > a setting that is not editable, or unknown, is refused` |
| T-0080-M4 | packages/engine/src/views/settings.ts | `writeFileAtomic` wrote part of the text into the target before the rename | `settings > a writer killed before the rename leaves the old file whole` |
| T-0080-M5 | packages/engine/src/views/settings.ts | the write replaced the file with only the changed key | `settings > the rest of the file keeps its keys, order and indent` |
| T-0080-M6 | packages/engine/src/views/settings.ts | a project setting was written to `config.json` instead of the repository's `.operad/` file | `settings > project scope names the repository and writes its own file` |
| T-0080-M7 | packages/engine/src/http/server.ts | `POST /v1/settings` treated every request as confirmed | `http server > GET and POST /v1/settings list, change and refuse settings` |
| T-0080-M8 | packages/engine/src/plugin/action-schema.ts | the `editable` and `confirm` marks were not checked to be booleans | `settings declarations > editable and confirm must be booleans` |
| T-0123-M1 | packages/engine/src/views/presentation.ts | the row no longer carried the plugin's `after` | `hierarchy over HTTP > /v1/types names the plugin and /v1/objects takes root and parent` |
| T-0123-M2 | packages/engine/src/views/presentation.ts | `after` entries were not checked, so a non-string or empty id passed | `hierarchy over HTTP > /v1/types names the plugin and /v1/objects takes root and parent` |
| T-0112-M7 | packages/engine/src/views/presentation.ts | an action whose result is already true still ran its refusal path instead of succeeding with the line | `an action that cannot run > a result that is already true succeeds with the plugin's line and runs nothing` |
| T-0112-M8 | packages/engine/src/views/presentation.ts | an unknown action said "no loaded plugin declares action" instead of naming the object first | `an action that cannot run > the kernel's own refusals have the same shape: the object first, then what to do` |
| T-0112-M9 | packages/engine/src/http/server.ts | a refused action left no status in the server log | `http server > acts with a note, refuses without one, and needs confirmed for a confirm action` |
| T-0127-M1 | packages/engine/src/http/server.ts | `stop` waited for the listeners with no bound, so one that never stops hung the hand-over | `http server > stop does not wait for ever on a listener that will not stop, and names its address` |
| T-0127-M2 | packages/engine/src/http/server.ts | `stop` did not report the addresses that failed to release | `http server > stop does not wait for ever on a listener that will not stop, and names its address` |
| T-0146-M10 | packages/engine/src/platform/step-reap.ts | a fork seen by the watch no longer made the tracker look at the forking process's children | `what a step leaves behind > loops a command's shell left in the background are stopped, though the system hides their environment` |
| T-0146-M11 | packages/engine/src/platform/step-reap.ts | a member of a followed process group was taken whatever its start time | `what a step leaves behind > a process group id that was reused later is not taken for the step's` |
| T-0146-M12 | packages/engine/src/platform/step-reap.ts | a group leader that ended was never noted as gone | `what a step leaves behind > a process group id that was reused later is not taken for the step's` |
| T-0129-M1 | packages/engine/src/views/presentation.ts | a bare id still collected matches from the facts after a declared type matched | `presentation views > a bare id found in a declared type wins over a type only the facts remember` |
| T-0114-M3 | packages/engine/src/views/running.ts | a wait for a person was not a stretch of its own (the `person` flag always false) | `the running view names the object and times the step > a run's times: steps, a person wait of its own, and the run's end` |
| T-0150-M2 | packages/engine/src/platform/step-reap.ts | `lastValue` returned the first match instead of the last | `the ps -E command column > an argument that spells the variables does not override the environment` |
| T-0085-M4 | packages/engine/src/views/settings.ts | a listed setting left out its allowed values | `settings > lists every setting with value, default, description and marks` |
| T-0161-M1 | packages/engine/src/views/running.ts | a running item dropped its object's row mark | `the running view names the object and times the step > an item carries its object's row mark, and none when the row has none` |

## T-0158 — the pending view leaves out a wait its plugin answers itself

| id | file | mutation | failing test |
|---|---|---|---|
| T-0158-M3 | packages/engine/src/views/pending.ts | a marked wait stayed in the pending view when `withAuto` was not given | `the pending view and the plugin's automatic answer > a marked wait is left out of the pending view unless asked for` (packages/mcp/test/channel.test.ts) |
| T-0175-M1 | packages/engine/src/views/presentation.ts | the dependents of a shown object listed the objects that do not follow it | `operad mcp > show of a task lists the tasks after it` (packages/mcp/test/server.test.ts) |

## T-0116 — main action order

| id | file | mutation | failing test |
|---|---|---|---|
| T-0116-M2 | packages/engine/src/views/presentation.ts | the views listed actions in plugin order (the sort by rank removed) | `the order of the actions > the views list a confirmed plan's actions in the same order, auto first` (packages/dev/test/action-order.test.ts) |
## T-0060 — a repository flow keeps its graph

| id | file | mutation | failing test |
|---|---|---|---|
| T-0060-M3 | packages/engine/src/plugin/registry.ts | a second declaration of a name replaced the graph instead of keeping the first | `a name already used keeps the graph it got first` |

## T-0177 — a standing item carries the actions of its object

| id | file | mutation | failing test |
|---|---|---|---|
| T-0177-M6 | packages/engine/src/plugin/registry.ts | a standing item's object came with no actions (`actions: []` instead of `actionsHolding`) | `a proposed task is pending > a task added by \`task add\` is pending with confirm and cancel, drawn waiting, and leaves on confirm` (packages/dev/test/proposed-pending.test.ts) |
| T-0153-M1 | packages/engine/test/wait-for-file.ts | the wait looked once, then waited on the directory watch alone, with no 100 ms look | `store lifecycle and concurrency > two jsonl writers assign unique, contiguous sequences` (timed out 20 of 200 stressed runs with the old watch-only wait; not deterministic) |

## T-0207 — one-shot commands set no directory watch

| id | file | mutation | failing test |
|---|---|---|---|
| T-0207-M1 | packages/engine/src/plugin/file-store.ts | `ensureWatch` started the watch even when the store was opened without following | `the file plugin store > a store opened for one-shot use sets no watch or timer on subscribe` |
| T-0207-M2 | packages/engine/src/plugin/sqlite-store.ts | `ensurePolling` started the timer even when the store was opened without following | `store lifecycle and concurrency > a sqlite store opened for one-shot use starts no timer` |
| T-0207-M3 | packages/engine/src/platform/watch.ts | `followsChanges` returned true for every caller | `a log opened for a one-shot command starts no watch or timer` |
| T-0207-M4 | packages/engine/src/views/presentation.ts | a view subscribed to its store and log even when it was opened for a one-shot command | `object type prepare > a one-shot view adds no change listener` |

## T-0205 — process groups and code fingerprints on Linux

| id | file | mutation | failing test |
|---|---|---|---|
| T-0205-M2 | packages/engine/src/platform/process-group.ts | the sentinel killed its group with `kill -KILL -- "-$$"`, which dash rejects, so a line whose host died stayed running | `the sentinel's host > a line still running when its host dies is stopped with its sentinel` (Linux) |
| T-0205-M3 | packages/engine/src/loop/code-watch.ts | `hashFile` trusted a size and mtime cache key again, even for a file written within the millisecond | `a code watch > the timer finds a change no event reported` (Linux; the same stale hash made the other watch tests miss a same-size rewrite in some runs) |
| T-0205-M4 | packages/engine/src/loop/code-watch.ts | the cache trusted a hash whenever the key matched and the stamp was old, including a hash read while the stamp was still fresh | `code fingerprints > a hash read while its stamps were fresh is read again after they are old` |

## T-0165 — a queued step is not failed by a slow grant

| id | file | mutation | failing test |
|---|---|---|---|
| T-0165-M1 | packages/engine/src/runner/limits.ts | `locked` took the file lock without first serializing the grants of one process | `step limits > a step cancelled while it waits leaves the queue` (3 of 20 stressed runs at `--load 2`; not deterministic) |

## T-0165 — the pid-file wait keeps a timer look

| id | file | mutation | failing test |
|---|---|---|---|
| T-0165-M2 | packages/engine/test/platform/step-reap.test.ts | the pid-file wait used the directory watch alone, with no timer look | `what a step leaves behind > a system shell that starts the marked process again is stopped with it` (timed out at 30 s in the check; 0 of 200 stressed runs at `--load 2`; not deterministic) |
| T-0207-M5 | packages/engine/src/plugin/file-store.ts | `ensureWatch` stopped before starting the shared watch even for a following store | `the file plugin store > a following store watches and polls once for all its listeners` |

## T-0206 — the plugin store reads only past its offset

| id | file | mutation | failing test |
|---|---|---|---|
| T-0206-M1 | packages/engine/src/plugin/file-store.ts | read the facts from byte 0 instead of from `this.offset`, so every refresh read the whole file | `the file plugin store > a second reader sees facts another writer appended`; `the file plugin store > refresh reads only past its offset, and a torn multi-byte line waits for its newline` |
| T-0206-M2 | packages/engine/src/plugin/file-store.ts | treated the bytes after the last newline as complete, so a torn line was consumed before its newline landed | `the file plugin store > refresh reads only past its offset, and a torn multi-byte line waits for its newline` |
| T-0208-M1 | packages/engine/src/store-copy/copy.ts | skipped the check that the new store's files do not exist | `store copy > it refuses a target that already exists` |
| T-0208-M2 | packages/engine/src/store-copy/copy.ts | took no home lock, so a running serve did not stop the copy | `store copy > it refuses while serve or a run has the store open, and writes nothing` |
| T-0208-M3 | packages/engine/src/store-copy/copy.ts | did not look at the run locks | `store copy > it refuses while serve or a run has the store open, and writes nothing` |
| T-0208-M4 | packages/engine/src/store-copy/copy.ts | wrote every plugin object version as a plain fact, never as an object | `store copy > a store with a finished, a waiting and a failed run answers the same from its copy` |
| T-0208-M5 | packages/engine/src/store-copy/copy.ts | dropped the unique key of each global fact | `store copy > a store with a finished, a waiting and a failed run answers the same from its copy`; `store copy > jsonl to sqlite to jsonl gives equal facts` |
| T-0208-M6 | packages/engine/src/store-copy/copy.ts | copied runs newest first, so a waiting run started before the older run of the same flow and object | `store copy > jsonl to sqlite to jsonl gives equal facts` |
| T-0208-M7 | packages/engine/src/log/sqlite.ts | `startRun` ignored the `runId` option | `log backend: sqlite > the runId option names the runs it starts` |
| T-0208-M8 | packages/engine/src/log/jsonl.ts | `readGlobal` left out the unique key | `log backend: jsonl > readGlobal returns the unique key a fact was written with` |
| T-0208-M9 | packages/engine/src/store-copy/copy.ts | opened the jsonl source itself instead of a snapshot, so its recovery cut the torn tail | `store copy > a store with a finished, a waiting and a failed run answers the same from its copy` |
| T-0208-M10 | packages/engine/src/store-copy/copy.ts | `useStore` did not look at the run locks | `store copy > use refuses while a run holds the store` |
| T-0208-M11 | packages/engine/src/store-copy/copy.ts | the run-lock check called `lockHeld`, which removes a stale lock file from the source | `store copy > copy and use change nothing under the source directory` |
| T-0208-M12 | packages/engine/src/store-copy/copy.ts | opened the source's plugin objects in place instead of from the snapshot, which makes `plugins/` | `store copy > copy and use change nothing under the source directory` |

## T-0210 — follow-ups from the flow-stops reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0210-M7 | packages/engine/src/notify/notify.ts | the person notifier sent a notice for a wait its plugin answers automatically | `notify > a wait the plugin answers itself sends no notice and is noticed later if it stays` |
| T-0210-M8 | packages/engine/src/views/presentation.ts | show listed a task of another repository with the same bare id in `after` as a dependent | `operad mcp > show of a task lists the tasks after it` (packages/mcp) |
| T-0210-M11 | packages/engine/src/plugin/registry.ts | a hook that throws counted as an automatic answer | `answeredAutomatically > a hook that throws counts as no and is logged` |

## T-0160 — settings follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0160-M1 | packages/engine/src/views/settings.ts | ran the read-modify-write without the lock file, so concurrent sets lost updates | `settings > sets at the same moment all land, and the file keeps its mode` |
| T-0160-M2 | packages/engine/src/views/settings.ts | dropped the chmod of the temporary file, so the config lost its mode on rename | `settings > sets at the same moment all land, and the file keeps its mode` |
| T-0188-M7 | packages/engine/src/plugin/registry.ts | an action could send an event whose source is operad | `ctx.emit in an action > the source operad is reserved for the kernel` |
| T-0188-M20 | packages/engine/src/plugin/registry.ts | the action context's harness list named plugins of another kind | `ctx.harnesses in an action > names the loaded plugins of kind harness` |
| T-0208-M13 | packages/engine/src/runner/runner.ts | a run ignored the store's move lock after taking its own lock | `store copy > a run that starts while the store is being copied is refused` |
| T-0208-M14 | packages/engine/src/store-copy/copy.ts | left the `locks/` directory the copy made in the source store | `store copy > a copy of a store with no locks directory leaves none behind` |
| T-0208-M15 | packages/engine/src/store-copy/copy.ts | skipped the check that the source did not change while it was copied | `store copy > a write that reaches the source after it was read makes the copy fail and leaves no target` |
| T-0208-M16 | packages/engine/src/log/jsonl.ts | removed the store-move check from every jsonl log write | `store copy > an answer or a plugin write while the store is being moved is refused` |
| T-0208-M17 | packages/engine/src/plugin/file-store.ts | removed the store-move check from the plugin store's append | `store copy > an answer or a plugin write while the store is being moved is refused` |
| T-0208-M18 | packages/engine/src/store-copy/copy.ts | took the snapshot without the locks the source's writers hold | `store copy > a plugin write under way when the copy starts is in the copy` |
| T-0208-M19 | packages/engine/src/store-copy/copy.ts | `useStore` did not compare the source with what the copy recorded | `store copy > use refuses a copy that is older than its source, and switching back is allowed` |
| T-0208-M20 | packages/engine/src/log/sqlite.ts | removed the store-move check from every sqlite log write | `store copy > a sqlite store refuses writes while a move holds it` |
| T-0208-M21 | packages/engine/src/plugin/sqlite-store.ts | removed the store-move check from the sqlite plugin store's writes | `store copy > a sqlite store refuses writes while a move holds it` |
| T-0131-M4 | packages/engine/src/views/history.ts | dropped the retry-step half of the pair check, so an alternating pair never folded | `folded repeats in run history > 37 unavailable reviews with their waits fold into one line` |
| T-0131-M5 | packages/engine/src/views/history.ts | left the outcome out of the fold signature, so a different outcome in between folded | `folded repeats in run history > the same step ending differently is not folded with the others` |
| T-0131-M6 | packages/engine/src/views/history.ts | normalized every number in the detail instead of only ISO times | `folded repeats in run history > attempts whose reasons differ by more than a time are not folded` |
| T-0131-M7 | packages/engine/src/views/history.ts | folded any two alternating steps, not only a step and its `_retry` step | `folded repeats in run history > two different steps that alternate are not a step and its retry` |

## T-0216 — a caller may observe the events of a step it runs

| id | file | mutation | failing test |
|---|---|---|---|
| T-0216-M3 | packages/engine/src/plugin/registry.ts | a step's events were not given to the caller's `observe` | `a step's events > a caller that observes a step sees its events besides the destination` |

## T-0211 — a run ended elsewhere stops the step that is running

| id | file | mutation | failing test |
|---|---|---|---|
| T-0211-M1 | packages/engine/src/runner/runner.ts | the watch for the run's end did not abort the step's signal | `pause and cancel stop what the step started > pause while the check command runs ends its processes and frees the place` (packages/dev) |
| T-0211-M2 | packages/engine/src/runner/runner.ts | a result recorded on an ended run was thrown, not dropped | `pause and cancel stop what the step started > pause while the worker step runs ends its processes` (packages/dev) |
| T-0251-M1 | packages/engine/src/trigger/kernel.ts | `recoverUnrouted` forgot its input position (reset to 0 each pass), so every pass read all inputs again | `a tick over a large history (sqlite) > reads what changed, not every input, answer and outcome ever recorded` |
| T-0251-M2 | packages/engine/src/loop/serve.ts | the recorded-answer reader forgot its input position (reset to 0 each pass) | `a tick over a large history (sqlite) > reads what changed, not every input, answer and outcome ever recorded` |
| T-0251-M3 | packages/engine/src/loop/serve.ts | an answer for a run that is no longer active stayed waiting and was looked at every pass | `a tick over a large history (jsonl) > reads what changed, not every input, answer and outcome ever recorded` |
| T-0251-M4 | packages/engine/src/plugin/sqlite-store.ts | `list` re-read and re-parsed every object, ignoring the remembered copy | `listing objects of a large type > an object that did not change is not read or parsed again` |
| T-0251-M5 | packages/engine/src/runner/ask.ts | the claimed-answer lookup used the wrong input id (run and wait swapped) | `ctx.ask > an answer claimed by a process that stopped before the fact is still delivered` |
| T-0251-M6 | packages/engine/src/log/jsonl.ts | `findInput` read the line at the wrong offset (start + 1) | `reading by position and by id (jsonl) > inputs after a position, one input by id, and outcomes after a sequence` |
| T-0251-M7 | packages/engine/src/log/jsonl.ts | `readOutcomesAfter` filtered every remembered outcome instead of bisecting the sequence-ordered list | `the jsonl backend over a large history > a lookup or a quiet read does not read the whole files` |
| T-0251-M8 | packages/engine/src/log/jsonl.ts | `findInput` read the whole inputs file besides using its remembered place | `the jsonl backend over a large history > a lookup or a quiet read does not read the whole files` |
| T-0251-M9 | packages/engine/src/log/jsonl.ts | the active-only run listing opened every ended run again | `the jsonl backend over a large history > listing the active runs does not open the logs of ended runs` |
| T-0251-M11 | packages/engine/src/log/jsonl.ts | the subscription poll listed the runs directory and statted every run, ended ones too | `the jsonl backend over a large history > a quiet tick costs the same with many ended runs: directory and file calls are counted` |
| T-0250-M1 | packages/engine/src/plugin/sqlite-store.ts | the constructor skipped `setBusyTimeout`, so a write met SQLITE_BUSY at once | `a write waits for another process's write transaction and succeeds after it commits` |
| T-0250-M3 | packages/engine/src/plugin/sqlite-store.ts | the constructor set `PRAGMA busy_timeout = 0` instead of the platform timeout | `the store's own connection has the platform busy timeout and WAL` (and `a write waits for another process's write transaction and succeeds after it commits`) |
| T-0250-M4 | packages/engine/src/store-copy/copy.ts | the copy's writer-hold opener skipped `enableWal` | `store copy > copying out of a sqlite home in rollback-journal mode leaves its databases in WAL` (packages/cli/test/store-copy.test.ts) |
| T-0251-M10 | packages/engine/src/log/jsonl.ts | `startRun` did not append its line to the runs index, so another handle never saw the run | `the jsonl backend over a large history > a quiet listing of the active runs does not list the runs directory` |
| T-0251-M12 | packages/engine/src/log/jsonl.ts | a runs index cut shorter than what was read was not rebuilt from the directory | `the jsonl backend over a large history > a missing or cut runs index is rebuilt from one read of the directory` |
| T-0251-M13 | packages/engine/src/log/jsonl.ts | a runs index ending in half a line was accepted instead of rebuilt | `the jsonl backend over a large history > a missing or cut runs index is rebuilt from one read of the directory` |
| T-0251-M14 | packages/engine/src/log/jsonl.ts | an index that cannot be opened threw instead of falling back to the directory | `the jsonl backend over a large history > a missing or cut runs index is rebuilt from one read of the directory` |
| T-0239-M1 | packages/engine/src/views/running.ts | the running view did not count the time a step spent queued | `reported waits (memory) > two steps that report a wait show queued with the right ahead, then running` (packages/engine/test/runner/limits.test.ts) |
| T-0239-M2 | packages/engine/src/plugin/registry.ts | a step got no `ctx.queued`, so a plugin could not report a wait | `reported waits (file) > two steps that report a wait show queued with the right ahead, then running` (packages/engine/test/runner/limits.test.ts) |

## T-0242-history-no-run-id — the History section shows no run id

| id | file | mutation | failing test |
|---|---|---|---|
| T-0242-history-no-run-id-M1 | packages/engine/src/views/presentation.ts | put `lines.push(`<sub>run ${run.runId}</sub>`)` back at the end of each run in the history section | `presentation > the history of an object with two runs shows no tag and no run id` |
| T-0211-M3 | packages/engine/src/runner/runner.ts | the second aborted check after the object is read was removed | not covered by a test: the window is one await wide and no test can hold it open without a hook |
| T-0244-M1 | packages/engine/src/store-copy/copy.ts | the copy did not compare what a sqlite source holds after the copy with what it held at the snapshot | `store copy > a write to a sqlite source after it was read makes the copy back fail and leaves no target` |

## T-0240 — rework: multi-line log commands and code spans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M11 | packages/engine/src/markdown.ts | a code span with a longer backtick fence was not read as one span | `markdown fences > inline code written with a longer backtick fence is one span` |
| T-0259-M2 | packages/engine/src/store-copy/copy.ts | the source fingerprint counted an empty `-wal` file as different from none, so a sqlite source in rollback-journal mode failed the copy on Linux | `store copy > copying out of a sqlite home in rollback-journal mode leaves its databases in WAL` (fails on the Linux check host) |
| T-0189-M5 | packages/engine/src/plugin/registry.ts | the test-only call-declaration guard ignored `callsNamedByData`, so a step that calls steps named by data was refused | `calls > a step that calls steps named by data needs no declaration, and still starts without them` |

## T-0292 — check-load follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0292-M2 | packages/engine/src/plugin/sqlite-store.ts | `declare` wrote without looking for the store-move lock (the `assertStoreNotMoving` call removed) | `a sqlite plugin store refuses a declaration or a write while the store is being moved` (packages/cli/test/store-copy.test.ts) |

## T-0281 — settings set with a choice of forms

| id | file | mutation | failing test |
|---|---|---|---|
| T-0281-M1 | packages/engine/src/plugin/action-schema.ts | a `oneOf` accepted a value only when it fitted its first branch (the check of the other branches removed) | `settings with a choice of forms > a set keeps the object form of a check command and every other value` (packages/engine/test/views/settings-schema.test.ts) |

## T-0295-check-places-fifo — a reported wait shows the ahead count its plugin gives

| id | file | mutation | failing test |
|---|---|---|---|
| T-0295-M7 | packages/engine/src/runner/limits.ts | the running view counted ahead from the order of the reports, ignoring the `ahead` the plugin reported | `reported waits with a plugin count (memory) > a late report of the earlier waiter does not change the ahead the later one reported` |
| T-0237-M3 | packages/engine/src/views/presentation.ts | a hidden row no longer added its count to its mark role, so `hiddenCounts` stayed zero | `object type filters > a filter keeps matching rows and counts the rest as hidden` |

## T-0297 — follow-ups from the flaky-test work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0297-M1 | packages/engine/src/http/server.ts | a failed start ignored the addresses its own cleanup could not release and rethrew the original bind error | `a start that fails after binding reports an address it could not release` |
## T-0299 — a loaded plugin's package reloads serve

| id | file | mutation | failing test |
|---|---|---|---|
| T-0299-M1 | packages/engine/src/loop/code-watch.ts | a bare plugin module name was resolved against the operad home again, so a home outside the workspace found no plugin package | `code roots > a plugin named by its package is found where the loader imports it` |

## T-0293 — a flow a plugin declares runs in the run's own process

| id | file | mutation | failing test |
|---|---|---|---|
| T-0293-M1 | packages/engine/src/plugin/registry.ts | the registry did not load the flows an earlier process declared | `a declaration is found by a later process from the same store` (packages/engine/test/plugin/declare-flow.test.ts) |
| T-0293-M2 | packages/engine/src/loop/serve.ts | a run whose flow was not loaded was spawned again instead of failing | `serve loop > a run whose flow is not loaded fails, names it, and is not spawned` (packages/engine/test/loop/serve.test.ts) |
| T-0293-M3 | packages/engine/src/runner/cancel.ts | a cancel left an idle run active | `runner > cancelling a run that never started ends it, even with no flow loaded` (packages/engine/test/runner/runner.test.ts) |
| T-0293-M5 | packages/engine/src/runner/service.ts | `endRunDirectly` skipped its ending fact for an idle run, so the run stayed idle after its cancel | `runner > cancelling a run that never started ends it, even with no flow loaded` (packages/engine/test/runner/runner.test.ts) |
| T-0298-M7 | packages/engine/src/http/server.ts | a refusal the views make was not logged with its status | `http server > acts with a note, refuses without one, and needs confirmed for a confirm action` |
| T-0298-M8 | packages/engine/src/views/running.ts | runTimes read the log's runs again although the caller passed them | `the running view names the object and times the step > a run's times: ...` |
| T-0302-M5 | packages/engine/src/views/presentation.ts | the row after check used `some` on the array itself, which skips holes | `hierarchy over HTTP > /v1/types names the plugin and /v1/objects takes root and parent` |

## T-0275 — sqlite is the only store

| id | file | mutation | failing test |
|---|---|---|---|
| T-0275-M1 | packages/engine/src/config/config.ts | the default config (and a `store` without a path) named `<home>/store` instead of `<home>/store/log.sqlite` | `operad config > a missing config means sqlite at <home>/store/log.sqlite` and `a config with no store gets sqlite at <home>/store/log.sqlite` |
| T-0275-M2 | packages/engine/src/config/config.ts | `readStore` stopped refusing a `store.backend` other than `"sqlite"` | `operad config > any backend but sqlite is a config error naming the field and the one value` |
| T-0275-M3 | packages/engine/src/plugin/sqlite-store.ts | `pollFacts` queried a database whose directory was removed | `store lifecycle and concurrency > a poll after the store's directory was removed does nothing` |
## T-0310 — a removed facts file is not a refresh error

| id | file | mutation | failing test |
|---|---|---|---|
| T-0310-M2 | packages/engine/src/plugin/file-store.ts | a missing facts file was rethrown from `refresh` instead of read as nothing | `the file plugin store > a facts file removed while the store refreshes reads nothing` |

## T-0313 — a project file named after its plugin omits the repeated name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0313-M1 | packages/engine/src/views/settings.ts | the prefix always added the file name again, so a plugin-named file was `demo.demo` and no longer met another file's names | `settings > a project file named after its plugin uses the plugin name alone`; `settings > a name two project files would claim is refused instead of picking one` |

## T-0328 — an action says which object it created

| id | file | mutation | failing test |
|---|---|---|---|
| T-0328-M1 | packages/engine/src/http/server.ts | `/v1/act` dropped `opens` from its response | `http server > an action's opens passes through /v1/act when it names an existing object, and is dropped with a log line when not` |
| T-0328-M2 | packages/engine/src/views/presentation.ts | `existingOpens` returned the resolved stored id (`item:repo/scoped`) instead of the `opens` the action gave (`item:scoped`) | `http server > an action's opens passes through /v1/act when it names an existing object, and is dropped with a log line when not` |
| T-0321-M1 | packages/engine/src/config/config.ts | `DEFAULT_MCP.confirmActions` no longer named `chat:close`, so the default policy refused it | `the default policy lets a lead run the confirmed chat:close, and still refuses an unlisted confirmed action` (packages/mcp/test/entry.test.ts) and `operad config > reads mcp actions and applies their defaults` |
## T-0331 — code slimming follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0331-M1 | packages/engine/src/plugin/load.ts | the error for a key the module does not provide went back to "the module declares the name" | `a plugin key the module does not provide > is an unknown-plugin error, not a name mismatch` |

## T-0350 — a plugin-store writer is not starved into SQLITE_BUSY

| id | file | mutation | failing test |
|---|---|---|---|
| T-0350-M1 | packages/engine/src/platform/sqlite-open.ts | `writeImmediate` rethrew every SQLITE_BUSY instead of retrying while another connection committed | `store lifecycle and concurrency > a writer waits out a busy store while another process keeps committing, and fails when none does` |
## T-0336 — a pending question is answered by its wait id

| id | file | mutation | failing test |
|---|---|---|---|
| T-0336-M1 | packages/engine/src/views/presentation.ts | `Views.answer` returned before recording the answer, so the choice was dropped | `actions against the in-process server > a pending question whose choices are not actions offers them and answers` |
| T-0336-M2 | packages/engine/src/views/presentation.ts | `Views.answer` skipped the action path for a wait whose choices are actions, so its note was not required and its object update was lost | `http server > answers a wait whose choices are actions through the action, keeping its note` |
| T-0336-M4 | packages/engine/src/views/presentation.ts | `Views.answer` hard-coded `yes: false`, so a confirmed action choice could never be answered | `answering a dev wait through /v1/answer > merge asks for confirmation, then confirmed runs the merge action` |

## T-0352 — `list --json` no longer waits for the write lock

| id | file | mutation | failing test |
|---|---|---|---|
| T-0352-M1 | packages/engine/src/plugin/sqlite-store.ts | `declare` wrote the declaration on every call again (the old code), so a command that only reads waited out the busy timeout while another process held the write lock and failed with "database is locked" | `operad list --json while another process holds the store's write lock > prints the whole page with code 0 instead of failing with 'database is locked'` (packages/cli/test/list-json-locked.test.ts, through `main`; also `declaring an object type > a declaration the store already holds takes no write lock`) |
| T-0339-M1 | packages/engine/src/views/uploads.ts | `save` took a file of any size | `http server > file arguments > a streamed upload above the limit is cut off while it is read` |
| T-0339-M2 | packages/engine/src/views/uploads.ts | `take` copied the upload instead of moving it, so a reference worked again | `http server > file arguments > a reference works once; a second use is refused with the reason` |
| T-0339-M3 | packages/engine/src/views/presentation.ts | `takeFiles` left the upload reference in the action's args instead of the stored path | `http server > file arguments > an action gets the stored path under the object's attachment directory` |
| T-0339-M4 | packages/engine/src/views/uploads.ts | `sweep` removed no upload however old | `http server > file arguments > an upload no action used is removed once it is old enough` |
| T-0339-M5 | packages/engine/src/http/server.ts | a JSON body was held to a limit a thousand times larger | `http server > file arguments > a json body above its limit is refused with a message` |
| T-0339-M6 | packages/engine/src/plugin/action-schema.ts | `fileProperties` ignored a list of files | `an action declares a file argument as a string, or a list of strings, with format file` |
| T-0339-M23 | packages/engine/src/views/uploads.ts | the attachment route served the type file kept beside a stored file | `http server > file arguments > a stored file is served to a client with the type its upload gave, behind the token` |
| T-0339-M26 | packages/engine/src/views/uploads.ts | `take` kept no type beside the stored file | `http server > file arguments > a stored file is served to a client with the type its upload gave, behind the token` |
| T-0347-M1 | packages/engine/src/plugin/registry.ts | a plugin command named like a kernel verb threw at startup again instead of losing only its short form | `plugin commands named like kernel verbs or each other > the CLI starts, the kernel verb runs and the plugin command runs through its plugin` |
| T-0355-M1 | packages/engine/src/plugin/registry.ts | a plugin command named like a kernel verb logged a line at load again, which serve's reload probe read as a load problem | `plugin commands named like kernel verbs or each other > the CLI starts, the kernel verb runs and the plugin command runs through its plugin` |

## T-0354 — opening a current log takes no write lock

| id | file | mutation | failing test |
|---|---|---|---|
| T-0354-M1 | packages/engine/src/log/sqlite.ts | `ensureSchema` took the final immediate transaction on every open again (the old code), so a command that only reads waited out the busy timeout while another process held the log's write lock and failed with "database is locked" | `operad list and running while another process holds the log's write lock > both answer with code 0 instead of failing with 'database is locked'` (packages/cli/test/list-json-locked.test.ts, through `main`) |
| T-0354-M2 | packages/engine/src/log/sqlite.ts | `schemaNeedsWork` stopped checking the base `runs`, `facts` and `inputs` tables and the `runs_one_active` index, so a current-version store missing one of them was opened without repairing it | `a current store missing a base table or index is repaired on open` (packages/engine/test/sqlite.test.ts) |


## T-0342 — a chat's effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0342-M1 | packages/engine/src/plugin/registry.ts | `actionEnv` left the loaded harness efforts out | `a harness plugin's efforts > are offered to actions by plugin name, with their flag` |
| T-0342-M2 | packages/engine/src/plugin/validate.ts | an `efforts.default` outside the list was accepted | `a harness plugin's efforts > a default outside the list is refused` |
| T-0342-M3 | packages/engine/src/plugin/validate.ts | an empty `efforts.flag` was accepted | `a harness plugin's efforts > a flag that is not a non-empty string is refused` |
| T-0342-M4 | packages/engine/src/plugin/validate.ts | a domain plugin could declare `efforts` | `a harness plugin's efforts > only a harness declares them` |

## T-0361 — a live section reads what follows a mark, with a tail

| id | file | mutation | failing test |
|---|---|---|---|
| T-0361-M1 | packages/engine/src/views/presentation.ts | `finishSection` dropped the section's `mark` and `tail` from the answer | `presentation views > a read carries mark and tail, and after returns only what follows (T-0361)` |
| T-0361-M2 | packages/engine/src/views/presentation.ts | the `load` call no longer passed `after` to the plugin | `presentation views > a read carries mark and tail, and after returns only what follows (T-0361)` |
| T-0361-M3 | packages/engine/src/views/presentation.ts | every read with `after` was reported as a delta, even when the plugin sent the whole page | `presentation views > a plugin that ignores after is reported as a whole page (T-0361)` |
| T-0361-M4 | packages/engine/src/views/presentation.ts | a mark was not checked against the section and object it was made for | `presentation views > a mark from another section or object is refused (T-0361)` |
| T-0361-M5 | packages/engine/src/views/presentation.ts | the size cap counted only `markdown`, not `tail` | `presentation views > the section cap counts the tail too (T-0361)` |
| T-0361-M6 | packages/engine/src/views/presentation.ts | growth was announced on every run change instead of once per 250 ms | `presentation views > a growing section announces an object at most once per 250 ms (T-0361)` |
| T-0361-M7 | packages/engine/src/http/server.ts | the section call ignored `after=` in the query | `http server > lists types and objects, gets one object, and pages a section` |
| T-0361-M10 | packages/engine/src/views/presentation.ts | a growth held back by the rate window was dropped instead of announced when the window ended | `presentation views > a held-back growth is announced when the window ends (T-0361)` |
| T-0361-M11 | packages/engine/src/views/presentation.ts | the size cap cut the tail instead of shortening the finished page | `presentation views > a tail larger than the cap stays whole (T-0361)` |
| T-0361-M12 | packages/engine/src/views/presentation.ts | the cap counted neither the note nor a tail that no longer fits with it, so the answer went over the cap | `presentation views > the cap refuses when even the tail and the note do not fit (T-0361)` |
| T-0358-M12 | packages/engine/src/plugin/registry.ts | the step context did not carry the caller's receiver | `a step's line receiver > the receiver a caller gives reaches the step, and a call without one has none` |

## T-0366 — more than one approving answer

| id | file | mutation | failing test |
|---|---|---|---|
| T-0366-M8 | packages/engine/src/kernel/decide.ts | a grant's `choices` list was ignored, so a second approving answer gave no permission | `decide: an answered question returns to the step > a grant that lists approving choices gives the permission for either answer` |
| T-0366-M12 | packages/engine/src/kernel/decide.ts | a person wait ignored the timed-out question's choices and always added its late choices, so a background run offered `allow_always` | `decide: an answered question returns to the step > a timed-out question offers its own choices, and a late choice only when the step hands one over` |
| T-0368-M1 | packages/engine/src/views/presentation.ts | a row over the limit was an error on its first measure, with no second measure | `presentation views > a row slow once only is not an error: it is measured again (T-0368)` |
| T-0365-M8 | packages/engine/src/plugin/registry.ts | a function `models` was called without the plugin's settings | `a harness plugin's models > a function is called with the plugin's settings each time the list is read` |

## T-0377 — a plugin package installed into the operad home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0377-M1 | packages/engine/src/plugin/install.ts | `ensureInstalledPackage` no longer passed `--omit=optional` to `bun install`, so the claude SDK's platform packages would be installed | `ensuring a package is installed in the home > writes the project, skips optional dependencies and returns the package file` (also the failed-install message test) |
| T-0377-M2 | packages/engine/src/plugin/load.ts | `loadPlugin` no longer fell back to the package file in the home when the module name did not resolve | `ensuring a package is installed in the home > the loader falls back to the package in the home` |
| T-0377-M7 | packages/engine/src/plugin/install.ts | `ensureInstalledPackage` always passed `--omit=optional`, so the terminal client's native optional packages would be skipped too | `ensuring a package is installed in the home > an install that needs its optional packages keeps them on` |
## T-0381 — resolving an id never reads the whole fact list

| id | file | mutation | failing test |
|---|---|---|---|
| T-0381-M1 | packages/engine/src/views/presentation.ts | the undeclared-type lookup in `resolve` read the whole fact list again | `presentation views > resolving an id never reads the whole fact list (T-0381) > memory: scoped, typed, undeclared, ambiguous and unknown ids` |
| T-0381-M2 | packages/engine/src/plugin/store.ts | the memory store did not record an object's type by id when a fact was tracked, so `objectTypesOf` was empty | `presentation views > resolving an id never reads the whole fact list (T-0381) > memory: scoped, typed, undeclared, ambiguous and unknown ids` |
| T-0389-M1 | packages/engine/src/config/config.ts | `DEFAULT_MCP.actions` named `chat:close` again, so a config without `mcp.actions` allowed an action | `operad config > a config without mcp allows no action` and `the engine's defaults name no plugin and allow no action` |
| T-0389-M2 | packages/engine/src/config/config.ts | `setPluginEnabled` read the offered module without an own-property check, so `constructor` counted as offered | `operad config > plugin enable adds an offered plugin and refuses one that is not offered` |

## T-0388 — the code watch reports that serve runs older code

| id | file | mutation | failing test |
|---|---|---|---|
| T-0388-M1 | packages/engine/src/loop/code-watch.ts | `check` reported "not older" even when the files differed from the baseline | `serve runs older code than the files on disk > a loaded file that changed while the restart is deferred shows one item, gone after the restart` |
| T-0388-M2 | packages/engine/src/loop/older-code.ts | `servesOlderCode` ignored who holds the serve lock, so a notice of another process counted | `serve runs older code than the files on disk > a notice left by a serve that is no longer the lock holder shows nothing` |
| T-0388-M7 | packages/engine/src/loop/code-watch.ts | `start` ignored the `declined` option, so a watch started on already-tried files offered them again | `a code watch > a watch that starts on files already tried is older at once and offers only a later change` |
## T-0384 — indexed run reads

| id | file | mutation | failing test |
|---|---|---|---|
| T-0384-M1 | packages/engine/src/log/sqlite.ts | `runs()` reported 0 as the last sequence of every run | `runs can be listed by object, each with its last sequence` |
| T-0384-M2 | packages/engine/src/log/sqlite.ts | `runs()` ignored the `object` option | `runs can be listed by object, each with its last sequence` |
| T-0384-M3 | packages/engine/src/log/sqlite.ts | the directory watch took a snapshot without comparing the data version | `a watch event with an unchanged data version takes no snapshot` |
| T-0384-M4 | packages/engine/src/log/sqlite.ts | `schemaNeedsWork` did not look for `runs_object`, so an older store never gained the index | `a store without the object index gains it on open` |
| T-0384-M5 | packages/engine/src/views/presentation.ts | history asked for every run instead of one object's | `presentation views > history asks the log for one object's runs` |
| T-0384-M6 | packages/engine/src/views/presentation.ts | `hasRun` read every run and filtered by object in JS | `presentation views > naming an object that only has a run asks the log for that object's runs` |
## T-0385 — object facts hold only changes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0385-M1 | packages/engine/src/plugin/sqlite-store.ts | a put wrote the whole object as `changed` on every change again | `object facts hold changes > put records only changed and removed fields (sqlite)` |
| T-0385-M2 | packages/engine/src/plugin/sqlite-store.ts | an unchanged put returned the old object and wrote no fact, losing the cause dev reads | `object facts hold changes > a put that changes nothing keeps an empty change fact (sqlite)` |
| T-0385-M3 | packages/engine/src/plugin/object-facts.ts | folding ignored the removed field names | `object facts hold changes > folding gives every version and matches the object table after random puts` |
| T-0385-M4 | packages/engine/src/plugin/object-facts.ts | folding no longer read a fact written as an old full snapshot | `dev views > the answer section gives the same output from old full snapshots as from changes` |
| T-0385-M5 | packages/engine/src/plugin/sqlite-store.ts | the migration returned without rewriting any full snapshot | `object facts hold changes > an old full-snapshot store is migrated once, keeping facts and appended data` |
| T-0385-M10 | packages/engine/src/plugin/sqlite-store.ts | a put read the previous version before taking the write lock, so a concurrent commit was missing from its change | `object facts hold changes > a put diffs against the version committed while it waited for the lock` |

## T-0390-boundary-and-example — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0390-M2 | packages/engine/src/util.ts | a string literal `"@operad-io/shell"` was put back in the engine | `the kernel boundary > the engine's source has no shipped plugin's name or action name` |

## T-0397 — bare-id fast follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0397-M1 | packages/engine/src/plugin/sqlite-store.ts | the poll loop told object listeners only of facts with `fact.type === fact.object.type`, not of `object.changed` | `a sqlite object listener wakes for a put made by another connection` |
| T-0397-M2 | packages/engine/src/plugin/sqlite-store.ts | the check that refuses a newer `schema_version` was removed | `a store with a newer schema_version is refused` |
| T-0397-M3 | packages/engine/src/plugin/sqlite-store.ts | the migration ran only while `schema_version` was below the current one | `a full snapshot an older process appends after the migration is rewritten on the next open` |

## T-0398-open-framework-b-followups — the older-code item only when serve keeps the old code

| id | file | mutation | failing test |
|---|---|---|---|
| T-0398-M1 | packages/engine/src/loop/code-watch.ts | `setOlder(true)` ran before `onChange` decided, so the item also showed during a reload that succeeds | `a code watch > older code is reported only when serve keeps it, never while a reload is decided or after it succeeds` |

## T-0402-check-stall-limit — a gate command's stall limit

| id | file | mutation | failing test |
|---|---|---|---|
| T-0402-M1 | packages/engine/src/platform/process-group.ts | a new output line armed another stall timer without clearing the previous one, so a line that kept printing was still stopped by the old timer | `shell/check > a check that keeps printing is not stopped by the stall limit` (the second `advance` fired 2 timers instead of 0) |
## T-0405 — the client API in a source plugin's `start`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0405-M1 | packages/engine/src/views/presentation.ts | `act` skipped the check that the call names an actor (`{ via, id }`), so a call without one ran | `a source plugin's start gets the client API > act without an actor is refused and answers nothing` |
| T-0405-M2 | packages/engine/src/views/presentation.ts | `pending` passed no candidate source to `listPending`, so trigger candidates were missing | `a source plugin's start gets the client API > pending shows the trigger candidates HTTP shows` |

## T-0406 — the source's `answer` needs its actor

| id | file | mutation | failing test |
|---|---|---|---|
| T-0406-M6 | packages/engine/src/views/presentation.ts | `answer` skipped the check that the call names an actor (`{ via, id }`), so a call without one was recorded | `a source plugin's start gets the client API > answer without an actor is refused and answers nothing` |
| T-0423-M8 | packages/engine/src/http/token.ts | an empty token label was used as the actor id, so every action over HTTP was refused | `a source plugin's start gets the client API > an empty token label acts under the default label, so its actions are not refused` |

## T-0440 — a lock waiter can be given a longer timeout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0440-M2 | packages/engine/src/platform/file-lock.ts | `withLockFile` ignored `timeoutMs` and used the 10 s default | `the lock file > a waiter given a longer timeout outlasts the default one (T-0440)` |
## T-0445 — serve survives a busy store

| id | file | mutation | failing test |
|---|---|---|---|
| T-0445-M1 | packages/engine/src/loop/serve.ts | a pass that met `SQLITE_BUSY` rethrew it (the old code), so the CLI's last-resort handler ended serve | `serve while another process holds the store's write lock > logs the busy pass, keeps running, and serves the next run after the lock is released` |
| T-0445-M2 | packages/engine/src/plugin/sqlite-store.ts | the background poll rethrew `SQLITE_BUSY` instead of skipping the turn | `a poll that meets a busy store skips its turn instead of throwing` |
| T-0445-M4 | packages/engine/src/log/sqlite.ts | log writes used `transaction(work).immediate()` again instead of the platform's `writeImmediate`, so they gave up at the busy timeout while another process kept committing | `a log write waits past the busy timeout while another process commits` |
| T-0454-M1 | packages/engine/src/platform/sqlite-open.ts | `isBusy` matched only the exact code `SQLITE_BUSY` and ignored a wrapped `cause`, so an extended code (`SQLITE_BUSY_SNAPSHOT`) or a wrapped busy error escaped every busy catch | `isBusy recognises an extended busy code and a busy error that was wrapped` |

## T-0452 — serve-survives-busy-store follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0452-M1 | packages/engine/src/plugin/registry.ts | `takeStartedRuns(count)` ignored `count` and drained everything | `takeStartedRuns(count) drains only the oldest requests` |
| T-0452-M2 | packages/engine/src/platform/sqlite-open.ts | `isBusy` matched only the exact `SQLITE_BUSY` code again | `isBusy recognises only a SQLITE_BUSY error` |
| T-0456-M1 | packages/engine/src/views/settings.ts | a deeper setting name skipped the parent setting's `confirm` rule | `set with a deeper name follows the same schema, confirm and editable rules` |
| T-0456-M2 | packages/engine/src/views/settings.ts | a deeper setting name was accepted under a parent that is not editable | `set with a deeper name follows the same schema, confirm and editable rules` |
| T-0456-M3 | packages/engine/src/views/settings.ts | a `null` value at a deeper name wrote `null` instead of removing the entry | `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0456-M4 | packages/engine/src/views/settings.ts | a deeper setting name wrote the whole parent map built from the request instead of only the named entry, dropping the other entries | `set with a deeper name changes one entry and keeps the others` and `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0456-M5 | packages/engine/src/views/settings.ts | a deeper setting name accepted `__proto__`, `constructor` or `prototype` as a key, so a write reached `Object.prototype` | `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0456-M6 | packages/engine/src/views/settings.ts | a deeper setting name with a path the schema has no entry for was not refused with `not-found` | `set with a deeper name follows the same schema, confirm and editable rules` and `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0458-M1 | packages/engine/src/views/settings.ts | a project settings file's own `check` was never run before a write, so a flow dev refuses was saved | `dev.flows and dev.flowList in settings > a save that breaks a rule is refused with dev's reason and writes nothing` and `the command line lists and saves flows, and refuses with dev's reason` |
| T-0458-M2 | packages/engine/src/views/settings.ts | the values a project settings file derives (`dev.flowList`) were left out of the listing | `dev.flows and dev.flowList in settings > flowList reads dev.json, TypeScript and refused TypeScript flows` |

## T-0457 — an object shows how its last run ended

| id | file | mutation | failing test |
|---|---|---|---|
| T-0457-M1 | packages/engine/src/views/presentation.ts | `lastRun.outcome` was always `done` | `how an object's last run ended, over HTTP > a reply that fails shows outcome failed` |
| T-0457-M2 | packages/engine/src/views/presentation.ts | the recorded reason was left out of `lastRun` | `how an object's last run ended, over HTTP > a run ended with a reason carries the reason line` |
| T-0457-M3 | packages/engine/src/views/presentation.ts | the oldest run was read instead of the newest | `how an object's last run ended, over HTTP > a newer run that is still going hides the earlier ending` |
| T-0457-M4 | packages/engine/src/views/presentation.ts | `lastRun.endedAt` was 0 instead of the ending fact's time | `how an object's last run ended, over HTTP > a reply that ends shows outcome done and when` |
| T-0457-M5 | packages/engine/src/views/presentation.ts | a failure that recorded no reason of its own did not take the failed step's message | `how an object's last run ended, over HTTP > a reply that fails shows outcome failed` |
| T-0459-M7 | packages/engine/src/http/server.ts | a switch was not recorded with the client and token label | `plugins over HTTP > disable and enable change the config the command line reads, and are recorded` |
| T-0459-M8 | packages/engine/src/http/server.ts | `GET /v1/plugins` answered an empty list | `plugins over HTTP > GET /v1/plugins lists what `operad plugin list` prints, with where each comes from` |
| T-0458-M6 | packages/engine/src/http/server.ts | a refusal by a plugin's own settings check (`refused`) was answered `400` instead of `422` | `dev.flows and dev.flowList in settings > over HTTP a refusal is 422 with dev's reason, and the file is unchanged` |

## T-0460 — settings follow-ups, lastRun reading and plugin HTTP edges

| id | file | mutation | failing test |
|---|---|---|---|
| T-0460-M1 | packages/engine/src/views/settings.ts | a deeper name under a setting that is not editable was answered `not-found` instead of `not-available` | `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0460-M2 | packages/engine/src/views/settings.ts | `entrySchema` read an inherited name such as `toString` from `Object.prototype` instead of checking the schema's own properties | `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0460-M3 | packages/engine/src/views/settings.ts | a deeper name checked its value before `confirm`, so an invalid and unconfirmed value answered differently from a setting | `an invalid value that is also unconfirmed answers confirm at both depths` |
| T-0460-M4 | packages/engine/src/views/settings.ts | a derived project value overrode a stored one instead of filling only a property with no stored value | `a stored project value wins over a derived one` |
| T-0460-M7 | packages/engine/src/http/server.ts | a settings value the schema refused was answered `400` instead of `422` | `POST /v1/settings with a deeper name changes one entry and keeps a concurrent change` |
| T-0460-M8 | packages/engine/src/views/presentation.ts | every GET read the newest ended run's facts again instead of keeping what it already read | `the ending of a run is read once, not on every object read` |
| T-0460-M9 | packages/engine/src/http/server.ts | a plugin switch was not kept in the run log with the client and token label | `plugins over HTTP > disable and enable change the config the command line reads, and are recorded` (in `packages/cli/test/plugins-http.test.ts`) |
| T-0460-M11 | packages/engine/src/http/server.ts | `POST /v1/plugins` stopped checking that `enabled` is true or false | `plugins over HTTP > a body that is not name and enabled is a 400` (in `packages/cli/test/plugins-http.test.ts`) |
| T-0460-M12 | packages/engine/src/http/server.ts | `POST /v1/plugins` accepted a method other than GET or POST | `plugins over HTTP > a body that is not name and enabled is a 400` (in `packages/cli/test/plugins-http.test.ts`) |
| T-0460-M13 | packages/engine/src/views/settings.ts | a project file that could not be read skipped its `derived` hook, so a read-only list it could still explain disappeared | `dev.flows and dev.flowList in settings > a dev.json that cannot be read still lists flows and says why` (in `packages/dev/test/heavy/flows-over-settings.test.ts`) |

## T-0462 — installing a plugin from npm

| id | file | mutation | failing test |
|---|---|---|---|
| T-0462-M1 | packages/engine/src/plugin/install.ts | `bun add` ran without `--ignore-scripts` | `adding a package to the home project > asks Bun for the exact version, or the latest, with scripts off` |
| T-0462-M2 | packages/engine/src/plugin/install.ts | the requested exact version was dropped from the package spec | `adding a package to the home project > asks Bun for the exact version, or the latest, with scripts off` |
| T-0462-M3 | packages/engine/src/config/config.ts | a newly added plugin was written enabled instead of off | `plugin add > installs an npm package, prints it, and leaves it off until enable` |
| T-0462-M4 | packages/engine/src/http/server.ts | the `install` form was not read, so the endpoint asked for a name instead | `plugins over HTTP > installing answers the new entry turned off, and it stays off until enabled` |
## T-0464 — an action that targets no object

| id | file | mutation | failing test |
|---|---|---|---|
| T-0464-M8 | packages/engine/src/views/presentation.ts | `act` without an object id no longer ran an action that targets no object | `registering a repository through dev:repo-add over HTTP > it asks to confirm, registers a git work tree with a bare remote, and the repo object lists` (and every other case in that file) |

## T-0470 — plugin npm install follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0470-M4 | packages/engine/src/plugin/install.ts | `removePackage` left the package in the project | `adding a package to the home project > removing a package takes the dependency and its files out again` |
| T-0470-M5 | packages/engine/src/config/config.ts | `addPluginEntry` took a lock only its own process held, so it did not wait for another writer | `operad config > adding a plugin entry waits for the config lock and keeps the other writer's change` |
| T-0470-M7 | packages/engine/src/plugin/install.ts | `removePackage` ignored the dependency the project had before the add and removed the package instead of putting the previous spec back | `adding a package to the home project > putting back a dependency the project already named does not remove it` |
## T-0465 — a harness reports whether its agent is signed in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0465-M1 | packages/engine/src/plugin/registry.ts | `signedInFor` returned undefined instead of asking the loaded harness's `signedIn` with its settings | `a harness plugin's signedIn > passes true and false through, and gives undefined when it cannot tell`, `a harness plugin's signedIn > reads the plugin's settings each time` |

## T-0472 — targetless action follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0472-M1 | packages/engine/src/views/presentation.ts | a targetless action with a file argument skipped the refusal and ran with the reference unstored | `an action that targets no object > refuses a file argument, because there is no object to store it under` |
| T-0472-M2 | packages/engine/src/views/presentation.ts | a targetless action whose when was false lost its action name from the refusal | `an action that targets no object > says it cannot run now when its when is false` |
| T-0472-M3 | packages/engine/src/plugin/validate.ts | two targetless actions with one name reported a plain duplicate instead of saying they target no object | `loading targetless actions > refuses two actions with one name that both target no object` |

## T-0475 — settings titles reach clients

| id | file | mutation | failing test |
|---|---|---|---|
| T-0475-M1 | packages/engine/src/plugin/action-schema.ts | a schema's `title` was dropped while normalizing, so a plugin's title never reached the registry | `http server > GET and POST /v1/settings list, change and refuse settings` |
| T-0475-M2 | packages/engine/src/views/settings.ts | a listed setting left the schema's `title` out, so `/v1/settings` carried no title | `http server > GET and POST /v1/settings list, change and refuse settings` |

## T-0479 — the default HTTP port

| id | file | mutation | failing test |
|---|---|---|---|
| T-0479-M1 | packages/engine/src/config/config.ts | `DEFAULT_HTTP.port` kept the old default instead of 8765 | `operad config > a missing config means sqlite at <home>/store/log.sqlite`, `operad config > reads http options and applies their defaults` |

## T-0484 — an attachment is served only from the real attachment root

| id | file | mutation | failing test |
|---|---|---|---|
| T-0484-M1 | packages/engine/src/views/uploads.ts | `findAttachment` stopped checking that the resolved file is inside the resolved attachment root, so a link out of the root was served | `http server > file arguments > a file link out of the attachment root is refused, while a normal file beside it serves`, `http server > file arguments > a directory link out of the attachment root is refused` |
| T-0484-M2 | packages/engine/src/views/uploads.ts | `findAttachment` compared the resolved file with the unresolved attachment root, so a root reached through a link was refused | `http server > file arguments > the attachment root may itself be reached through a link` |
## T-0483 — an event source that fails or ends restarts instead of going silent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0483-M1 | packages/engine/src/http/server.ts | `restart` stayed false after the source threw, so the pump stopped instead of re-opening it | `http server > reopens a source that throws, resets the open stream and lets a reconnect resume` |
| T-0483-M2 | packages/engine/src/http/server.ts | a source that ended normally was not re-opened | `http server > reopens a source that ends early and keeps sending changes after the reset` |
| T-0483-M3 | packages/engine/src/http/server.ts | `notify` called every subscriber without catching, so one throwing callback stopped delivery to the others | `http server > a subscriber callback that throws is dropped without stopping another` |
| T-0483-M4 | packages/engine/src/http/server.ts | `restart` left `resetFrom` at 0, so an id from before the break looked resumable and skipped the gap | `http server > reopens a source that throws, resets the open stream and lets a reconnect resume` |
| T-0483-M5 | packages/engine/src/http/server.ts | the pump no longer awaited the restart delay, so a source that failed on every open was re-opened at once | `http server > a source that fails on every open backs off through the injected clock and resets once` |
| T-0483-M6 | packages/engine/src/http/server.ts | `restart` notified a reset on every failure instead of once per outage, so clients re-read their state once per retry | `http server > a source that fails on every open backs off through the injected clock and resets once` |

## T-0497 — a harness declares the capabilities it has

| id | file | mutation | failing test |
|---|---|---|---|
| T-0497-M1 | packages/engine/src/plugin/validate.ts | the capability check no longer refused a plugin of another kind | `harness capabilities > a capability only a harness has is refused on another kind` |

## T-0502 — a served link keeps its own type

| id | file | mutation | failing test |
|---|---|---|---|
| T-0502-M3 | packages/engine/src/views/uploads.ts | `findAttachment` read the type beside the link's target instead of beside the name the request asked for, so a link served a name and a type that describe two different files | `http server > file arguments > a link inside the root serves the type of the name it was asked under` |

## T-0502 — a source that dies young keeps backing off

| id | file | mutation | failing test |
|---|---|---|---|
| T-0502-M4 | packages/engine/src/http/server.ts | a delivered event reset the backoff, so a source that delivers one event and then dies on every open retried at the minimum | `http server > a source that fails on every open backs off through the injected clock and resets once` |
## T-0491 — chat commands as actions

| id | file | mutation | failing test |
|---|---|---|---|
| T-0491-M5 | packages/engine/src/plugin/registry.ts | `command` was left out of the action list, so a client had no description or menu entry | `an action that a chat may run as a command > its one-line description is in the action list, and an empty one is refused` |
| T-0491-M6 | packages/engine/src/plugin/registry.ts | `runActionChecked` ran an action that asks to confirm without the `yes` | `an action that a chat may run as a command > runActionChecked checks availability, arguments and confirmation before it records anything` |
| T-0491-M12 | packages/engine/src/plugin/registry.ts | `command: true` did not take the args description or action name, so the action had no command line | `an action that a chat may run as a command > command true takes its line from the args description, else the action name` |
| T-0491-M13 | packages/engine/src/plugin/validate.ts | the `command` check no longer refused a blank description | `an action that a chat may run as a command > its one-line description is in the action list, and an empty one is refused` |
## T-0503 — a harness's model list is read when the plugins load

| id | file | mutation | failing test |
|---|---|---|---|
| T-0503-M5 | packages/engine/src/plugin/load.ts | `loadPluginRegistry` no longer read the models once, so a lazy harness's first list came from its cache only | `loadPluginRegistry > reads each harness's model list once during the load` |

## T-0492 — the run control says whether it cancelled

| id | file | mutation | failing test |
|---|---|---|---|
| T-0492-M1 | packages/engine/src/runner/cancel.ts | `cancelRun` reported `false` after it cancelled an active run | `runner > cancelRun says whether it ended an active run` |

## T-0501 — an action's schema can read the home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0501-M7 | packages/engine/src/plugin/registry.ts | `actionEnv` no longer gave the action checks the operad home, so the creation choices could not be read | `bot:create offers what the home already knows > the skill and server choices are the ones the bots and the standard directory know` |

## T-0496 — a harness says it takes messages mid-run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0496-M4 | packages/engine/src/plugin/validate.ts | the capability check still knew only `loadsSkills`, so `takesMessagesMidRun` was refused | `harness capabilities > a harness declares that it takes messages mid-run, and the registry exposes it` |

## T-0506 — an action knows which actions are available, and the run control says a run ended

| id | file | mutation | failing test |
|---|---|---|---|
| T-0506-M1 | packages/engine/src/plugin/registry.ts | the actions an action receives were all marked available, so `/help` listed unavailable commands | `commands in chat:send > /help leaves out a command that is unavailable now` |
| T-0506-M2 | packages/engine/src/plugin/registry.ts | the run control's `active` always said it could not tell, so a crashed run was still called writing | `chat:status > a run a crash left without an ending entry is not called writing` |

## T-0507 — a shaped question keeps its own resume

| id | file | mutation | failing test |
|---|---|---|---|
| T-0507-M7 | packages/engine/src/plugin/registry.ts | a timeout threw away the resume the asker shaped and used the original request's | `ctx.ask > an asker that shaped the question gives the wait its own resume` |

## T-0510 — a live tail announces growth without a fact

| id | file | mutation | failing test |
|---|---|---|---|
| T-0510-M1 | packages/engine/src/views/live-logs.ts | the watch callback no longer announced the run's object | `a live log that grows without a fact > an appended line announces the run's object` |
| T-0510-M2 | packages/engine/src/views/presentation.ts | the watcher announced growth without the rate limit, so every append was an event | `a live log that grows without a fact > many appends in one window give one event, and the last when it ends` |
| T-0510-M3 | packages/engine/src/views/live-logs.ts | `close` no longer stopped the watch and the fallback timer | `a live log that grows without a fact > closing the views stops the watch and the fallback check` |
| T-0510-M4 | packages/engine/src/views/live-logs.ts | a run directory that did not exist yet was recorded as watched, so it was never retried | `a live log that grows without a fact > a run with no log directory is picked up when it appears` |
| T-0510-M5 | packages/engine/src/views/live-logs.ts | a refresh no longer forgot a run that had ended | `a live log that grows without a fact > no event arrives after the run ended` |
| T-0510-M6 | packages/engine/src/views/live-logs.ts | every active run was watched, whether or not its object had a live section | `a live log that grows without a fact > a run whose object has no live section is not watched` |
| T-0510-M7 | packages/engine/src/views/presentation.ts | a run log change no longer asked the watcher to re-read the active runs | `a live log that grows without a fact > a run the log says ended is no longer watched, without the timer` |

## T-0511 — a load asks no harness for its model list

| id | file | mutation | failing test |
|---|---|---|---|
| T-0511-M6 | packages/engine/src/plugin/load.ts | the load read every harness's model list again instead of leaving it for the client | `loadPluginRegistry > does not read any harness's model list during the load` |

## T-0514 — a section can carry a status

| id | file | mutation | failing test |
|---|---|---|---|
| T-0514-M1 | packages/engine/src/views/presentation.ts | a plugin's status was dropped instead of passed through | `presentation views > a read carries mark and tail, and after returns only what follows (T-0361)` |

## T-0515 — a chat's worker is kept between replies

| id | file | mutation | failing test |
|---|---|---|---|
| T-0515-M5 | packages/engine/src/platform/kept-workers.ts | `stopAllKeptWorkers` returned before it ended any worker | `serve stop ends every kept worker` |

## T-0515 — a serve start ends kept workers

| id | file | mutation | failing test |
|---|---|---|---|
| T-0515-M10 | packages/engine/src/loop/serve.ts | serve start no longer ended the home's kept workers | `serve start ends every kept worker of the home, even without a run marker` |

## T-0522 — a check that stops must not stop the watch

| id | file | mutation | failing test |
|---|---|---|---|
| T-0522-M1 | packages/engine/src/loop/code-watch.ts | `answerWithin` installed no limit, so a check that never finished held `busy` and the watch never looked again | `a code watch > a check that does not finish is given up: it says why, shows older code, and a later change is offered again` (and `serve runs older code than the files on disk > a check that does not finish still shows the item`) |
| T-0522-M2 | packages/engine/src/loop/code-watch.ts | `planRetry` returned at once, so a kept change was offered again only when the files changed | `a code watch > a kept change is offered again on the slow timer with no file change` (and `a watch started on files already tried offers them again on the slow timer`) |
| T-0522-M3 | packages/engine/src/loop/code-watch.ts | a handler that rejected was kept without a reason, so nothing said why the old code stayed | `a code watch > a check that fails says why and is offered again when the files change` |

## T-0523 — a question's choices say what they are

| id | file | mutation | failing test |
|---|---|---|---|
| T-0523-M1 | packages/engine/src/views/pending.ts | the pending item no longer carried the wait's `choiceInfo` | `pending items carry a question's choice info > a flow wait's info is in the item, and a wait without it is unchanged` |
| T-0523-M2 | packages/engine/src/plugin/choice-info.ts | a `choiceInfo` key that was not a choice was accepted | `choice info validation > a key that is not a choice is refused by name` |

## T-0525 — chat access levels

| id | file | mutation | failing test |
|---|---|---|---|
| T-0525-M9 | packages/engine/src/plugin/validate.ts | a declared `accessLevels` list was dropped from the harness capabilities | `harness capabilities > a harness declares the access levels it carries, and an absent list carries none` |

## T-0528 — a step that started no process is not swept

| id | file | mutation | failing test |
|---|---|---|---|
| T-0528-M1 | packages/engine/src/platform/step-reap.ts | `enterStep` started a tracker again, so a step that started no process read the process table when it ended | `a step that started no process reads no process table` |

## T-0526 — a poll whose database was removed does not throw

| id | file | mutation | failing test |
|---|---|---|---|
| T-0526-M7 | packages/engine/src/plugin/sqlite-store.ts | a poll that met a missing database after its check threw the error instead of doing nothing | `a poll whose database is removed while it queries does nothing` |

## T-0529 — a chat shows how full the context is

| id | file | mutation | failing test |
|---|---|---|---|
| T-0529-M8 | packages/engine/src/views/presentation.ts | the object view dropped the plugin's context | `a chat's context usage > the reply records the last call's context and the model's window, and the view shows both` |
| T-0529-M9 | packages/engine/src/views/presentation.ts | a section read dropped the plugin's context | `a chat's context usage > the reply records the last call's context and the model's window, and the view shows both` |
| T-0529-M10 | packages/engine/src/plugin/validate.ts | a context window for a model not in the list was accepted | `a harness plugin's models > a window for a model not in the list, or not a positive whole number, is refused` |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M1 | packages/engine/src/plugin/validate.ts | a description in `models.list` was not carried into the models' `info` | `a harness plugin's models > a model may describe its id, name, provider, window and capabilities` |

## T-0536 — the value an action offers as current, and efforts from settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0536-M1 | packages/engine/src/plugin/action-schema.ts | `current` was not a keyword of an action's args schema | `plugin registry validation > an action schema carries the value a field has now` |
| T-0536-M2 | packages/engine/src/plugin/registry.ts | a harness's efforts function was called with no settings | `a harness plugin's efforts > a function reads the default from the plugin's settings` |

## T-0543 — a step that leaves nothing is not swept as if it left something

| id | file | mutation | failing test |
|---|---|---|---|
| T-0543-M1 | packages/engine/src/platform/process-group.ts | the stop after a line that reported its own status sent one SIGKILL and never looked again for a child forked as it went out | `process groups > a child forked as a line that ended is signaled does not outlive it` |
| T-0543-M2 | packages/engine/src/platform/step-reap.ts | the process table kept a process that had ended and waited to be reaped | `what a step leaves behind > a process that ended and waits to be reaped is not in the table` |
## T-0534 — the flow definition reaches a step, and a late answer carries who answered

| id | file | mutation | failing test |
|---|---|---|---|
| T-0534-M1 | packages/engine/src/runner/runner.ts | a step run in this process got no flow definition | `run access profile > accepts a field one step of the flow enforces and gives it to every step` |
| T-0534-M2 | packages/engine/src/kernel/decide.ts | a resumed step's `askAnswer` dropped the actor who answered | `decide: an answered question returns to the step > the step runs again with its params, the session, the answer and a grant` |
| T-0534-M3 | packages/engine/src/runner/step-worker.ts | the worker got no flow definition from the run | `step worker in this process > a worker step gets the flow definition the run executes` |

## T-0546 — a domain plugin that is also a source

| id | file | mutation | failing test |
|---|---|---|---|
| T-0546-M1 | packages/engine/src/plugin/registry.ts | `startSources` started only `kind: "source"`, so a domain plugin's `start` never ran | `plugin registry > a domain plugin that declares start is started as a source` |

## T-0548 — scheduled flows from a client

| id | file | mutation | failing test |
|---|---|---|---|
| T-0548-M1 | packages/engine/src/trigger/rules.ts | `paused` was no longer a rule field, so a paused rule could not be read after a restart | `scheduled flows > pause stops ticks and survives a reload, and resume starts them again` |
| T-0548-M2 | packages/engine/src/http/server.ts | `POST /v1/commands` matched no path and answered `404` | `http server > POST /v1/commands runs a plugin verb, and a missing verb or a refusal is named` |
| T-0548-M3 | packages/engine/src/plugin/registry.ts | a command got no loaded flow names, so it refused every flow | `operad scheduled > adds a flow, lists it, and refuses an unknown flow` |

## T-0553 — scheduled gaps from the desktop and iOS reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0553-M1 | packages/engine/src/views/presentation.ts | a row dropped the plugin's `data` instead of passing it through | `presentation views > a row's plugin data passes through list and get, and is absent otherwise` |
## T-0552 — a poll of a store that went away stops and does not throw

| id | file | mutation | failing test |
|---|---|---|---|
| T-0552-M1 | packages/engine/src/plugin/sqlite-store.ts | `gone` checked only the database file, so removing its `-wal` and `-shm` left a store that looked live | `a poll stops when the store's -wal and -shm are removed` |
| T-0552-M2 | packages/engine/src/plugin/sqlite-store.ts | a poll that met a gone store returned without stopping its timer | `a poll stops when the store's directory is removed, so its timer does not outlive it` |
| T-0552-M3 | packages/engine/src/plugin/sqlite-store.ts | a poll swallowed an I/O error from a store whose files were still there | `a poll reports an I/O error from a store that is still there` |
| T-0552-M4 | packages/engine/src/plugin/sqlite-store.ts | the pre-query check treated a missing `-wal`/`-shm` as a store that went away, so a live store stopped polling before it delivered facts | `a live store whose -wal is absent before a poll keeps delivering facts` |

## T-0558 — a question rechecked under the new level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0558-M4 | packages/engine/src/runner/ask.ts | a rechecked question wrote no note when it was answered `allow_once` | `ctx.ask > a question checked again and no longer needed is answered allow_once with its note` |

## T-0561 — a removed store's journals stop a poll that meets an I/O error

| id | file | mutation | failing test |
|---|---|---|---|
| T-0561-M1 | packages/engine/src/plugin/sqlite-store.ts | `gone` checked only the database file, so an I/O error after the `-wal` and `-shm` were removed did not stop the poll | `a poll stops when the store's -wal and -shm are removed` |

## T-0570 — a running reply is pushed over the event stream

| id | file | mutation | failing test |
|---|---|---|---|
| T-0570-M1 | packages/engine/src/http/server.ts | `EventHub` treated a live part as a normal change, so the stream carried no `live` event | `http server > a live part is its own event and is not part of the resume window` |
| T-0570-M2 | packages/engine/src/plugin/validate.ts | `normalizeViews` dropped a type's `live` function, so the registry never pushed its live part | `a running reply is pushed over the event stream > text, thinking and a tool call are the same tail the section returns` |

## T-0570 rework — the pushed tail's window, staleness and failures

| id | file | mutation | failing test |
|---|---|---|---|
| T-0570-M3 | packages/engine/src/http/server.ts | `EventHub` treated a pushed tail as a normal change, so the stream carried no `tail` event | `http server > a pushed tail is its own event and is not part of the resume window` |
| T-0570-M4 | packages/engine/src/views/presentation.ts | `publishLive` and `flushLive` ignored the 50 ms per-object window, so the second growth called the tail function at once | `a live log that grows without a fact > a pushed tail is held to one per object per 50 ms and the last growth wins` |
| T-0570-M5 | packages/engine/src/views/presentation.ts | `pushLive` no longer dropped a tail whose growth had been overtaken | `a live log that grows without a fact > a pushed tail overtaken by a newer growth is dropped` |
| T-0570-M6 | packages/engine/src/views/presentation.ts | a plugin with no `tail` function still got a pushed tail | `a live log that grows without a fact > a plugin without a tail function sends only the change event` |
| T-0570-M7 | packages/engine/src/views/presentation.ts | a failing `tail` function sent a tail anyway | `a live log that grows without a fact > a pushed tail that fails leaves the stream alone` |
| T-0570-M8 | packages/engine/src/views/presentation.ts | the `tail` timeout no longer rejected, so a hung function held the push | `a live log that grows without a fact > a pushed tail that does not answer in time is dropped` |
| T-0570-M9 | packages/engine/src/plugin/validate.ts | `normalizeViews` no longer refused a non-function `tail` | `plugin registry validation > rejects a views tail that is not a function` |
| T-0570-M10 | packages/engine/src/plugin/validate.ts | `normalizeViews` dropped a type's `tail` function, so the registry never pushed its tail | `a live log that grows without a fact > a pushed tail is held to one per object per 50 ms and the last growth wins` |
## T-0569 — a question's form, with an answer per question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0569-M1 | packages/engine/src/plugin/question-form.ts | `normalizeAnswers` dropped a question's picked labels, so an answer read as skipped | `a form a step asks > the pending item carries the questions and their choices` |
| T-0569-M2 | packages/engine/src/kernel/decide.ts | `wait_person` left `questions` out of the `waiting_for_person` payload, so the item lost its form after the grace | `a form a step asks > a form the grace passed keeps its questions and reaches the step again` |
| T-0569-M3 | packages/engine/src/runner/ask.ts | the ask host kept no choices for a form instead of the one question's labels | `a form a step asks > the pending item carries the questions and their choices` |
| T-0569-M4 | packages/engine/src/runner/ask.ts | `answerAsk` ignored what `answersProblem` said and recorded an answer the form did not offer | `a form a step asks > a form of two questions needs one answer per question` |
| T-0569-M11 | packages/engine/src/runner/answer.ts | a recorded form answer carried `choice: undefined`, which a fact payload cannot hold, so `/v1/answer` refused the answer | `http server > a form is answered through /v1/answer with one answer per question` |
| T-0569-M13 | packages/engine/src/views/presentation.ts | a form's answer went through the action path when every label matched an action name, so a question whose label was `drop` ran `webtest:drop` | `http server > a form is answered as a form even when a label names an action` |
| T-0569-M14 | packages/engine/src/runner/answer.ts | the flow wait's answer check was looser than a running question's, so a plain choice for a form of several questions, or an answer for a question of choices, was accepted and then dropped by `decide` with nobody told | `a form a step asks > a form the grace passed refuses an answer that does not fill it, and records nothing` and `http server > a plain choice is refused for a form of several questions, and the item stays pending` |
| T-0569-M15 | packages/engine/src/views/history.ts | `answersLine` was not read for a form's answer, so History said `you chose an answer` instead of what the person answered | `a form a step asks > a form answer says in history what the person answered` |

## T-0573 — a plan review's Markdown and a form through a worker

| id | file | mutation | failing test |
|---|---|---|---|
| T-0573-M1 | packages/engine/src/plugin/question-form.ts | `normalizeQuestions` dropped a question's `body`, so the plan's Markdown never reached the pending item | `a form a step asks > a question's Markdown body reaches the item while it runs and after the grace` |
| T-0573-M2 | packages/engine/src/runner/step-worker.ts | the ask request sent to the parent left `questions` out, so a step in a worker lost its form | `step worker in this process > a form and its Markdown body reach the parent` |
## T-0574 — a retry is a live transcript item

| id | file | mutation | failing test |
|---|---|---|---|
| T-0574-M1 | packages/engine/src/views/presentation.ts | `retryOf` dropped a sound `retry` item from a section read and a pushed tail | `a live log that grows without a fact > a retry item is passed through on a read and a pushed tail` |
| T-0574-M2 | packages/engine/src/views/presentation.ts | a pushed tail left out the `retry` item the plugin returned | `a live log that grows without a fact > a retry item is passed through on a read and a pushed tail` |

## T-0572 — structured data beside a section

| id | file | mutation | failing test |
|---|---|---|---|
| T-0572-M1 | packages/engine/src/views/presentation.ts | a section read dropped the plugin's `data` instead of passing it through | `structured data beside a section > a read carries the plugin's data, and so does a read after a mark` |
## T-0575 — an action's `when` reads its object, and a refusal prints the plugin's line

| id | file | mutation | failing test |
|---|---|---|---|
| T-0575-M1 | packages/engine/src/plugin/registry.ts | `actionEnv` left the object out, so a `when` saw no object to read facts for | `an action that a chat may run as a command > a when reads the object it works on, and a refusal prints the why line` |
| T-0575-M2 | packages/engine/src/plugin/registry.ts | `runActionChecked` refused with the plain line instead of the plugin's `why` | `an action that a chat may run as a command > a when reads the object it works on, and a refusal prints the why line` |
| T-0575-M3 | packages/engine/src/views/presentation.ts | the offer check left the object out of the env, so a `when` could not read the object's facts | `chat:retry is offered only when it would start a reply > a reply being written does not offer it, even after a failed attempt` |

## T-0571 — a section carries the plugin's structured data

| id | file | mutation | failing test |
|---|---|---|---|
| T-0571-M5 | packages/engine/src/views/presentation.ts | `section` left the plugin's `data` out of its answer | `structured data beside a section > a read carries the plugin's data, and so does a read after a mark` |

## T-0571 rework — a section's data and the pushed tail

| id | file | mutation | failing test |
|---|---|---|---|
| T-0571-M13 | packages/engine/src/views/presentation.ts | `finishSection` left `data` out of the size cap | `the size cap with structured data > data is counted with the Markdown, and a full read leaves both whole` |
| T-0571-M14 | packages/engine/src/views/presentation.ts | `liveEvent` left the plugin's `data` out of the pushed tail | `a live log that grows without a fact > a pushed tail carries the live section's data` |

## T-0576 — chat friction follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0576-M1 | packages/engine/src/views/presentation.ts | `pushLive` sent nothing when a tail function had nothing left to say, so a client that renders only from push kept the last tail | `a live log that grows without a fact > a pushed tail that has nothing left to say clears the client's tail` |
| T-0576-M2 | packages/engine/src/runner/ask.ts | `resolveAnswer` let any choice through when the wait had no choices, so `decide` dropped the recorded answer and `/v1/answer` answered success | `http server > a choice for a wait with no choices is refused and records nothing` |

The T-0570 rows earlier in this file predate the rename of the `live` hook and
`live` event to `tail`; their current tests are `a live log that grows without a
fact > a pushed tail is held to one per object per 50 ms and the last growth
wins` and `http server > a pushed tail is its own event and is not part of the
resume window`. Rows are append-only, so the old lines stay as history.

## T-0577 — the attachment route serves only a chat's recorded files

| id | file | mutation | failing test |
|---|---|---|---|
| T-0577-M1 | packages/engine/src/views/presentation.ts | `file` skipped the plugin's record check and served any file under the attachment directories | `the attachment route refuses a file the chat does not name, and one outside the chat` |
| T-0577-M2 | packages/engine/src/plugin/validate.ts | a `file` view hook that was not a function passed validation | `plugin registry validation > rejects a views file check that is not a function` |

## T-0579 — a line written before its run's log directory is watched

| id | file | mutation | failing test |
|---|---|---|---|
| T-0579-M1 | packages/engine/src/views/live-logs.ts | `ensureDirectories` took the directory's whole content as its baseline, so lines written before the watch opened were never announced | `a live log that grows without a fact > lines written before a missing directory is watched are announced when it appears` |

## T-0588 — a harness's background model and the source's view of it

| id | file | mutation | failing test |
|---|---|---|---|
| T-0588-M12 | packages/engine/src/plugin/registry.ts | the source context no longer offered `harnessCapabilities` | `a source plugin's start gets the client API > it sees the loaded harness names and their declared capabilities` |
| T-0588-M13 | packages/engine/src/plugin/validate.ts | an empty `capabilities.backgroundModel` passed validation | `harness capabilities > an empty or non-string background model is refused` |

## T-0590 — memory v1 follow-ups, a cheap chat revision

| id | file | mutation | failing test |
|---|---|---|---|
| T-0590-M24 | packages/engine/src/plugin/store.ts | the in-memory store's `latestFactSequence` always returned 0 | `the latest fact sequence of an object > the in-memory store follows the object from no facts to two` |
| T-0590-M25 | packages/engine/src/plugin/sqlite-store.ts | the SQLite store's `latestFactSequence` always returned 0 | `the latest fact sequence of an object > the SQLite store follows the object from no facts to two` |

## T-0607 — a plugin's client calls name an object's type

| id | file | mutation | failing test |
|---|---|---|---|
| T-0607-M7 | packages/engine/test/plugin/client-ids.test.ts | the scan took a typed id for a bare one and a bare id for a typed one, so no bare client call was reported | `a plugin's client calls name a typed object id > the scan finds a bare id on act, get, section and a list parent` |

## T-0608 — follow-ups to the typed object id guard

| id | file | mutation | failing test |
|---|---|---|---|
| T-0608-M1 | packages/engine/test/plugin/client-ids.test.ts | the alias scan ignored a variable or property assigned from the client, so a bare id through another receiver name was not caught | `a plugin's client calls name a typed object id > the scan follows an alias and a ClientApi property to a client call` |
| T-0608-M2 | packages/engine/test/plugin/client-ids.test.ts | a declared `object` field was trusted whatever its type said, so an untyped `object` field slipped through as a typed id | `a plugin's client calls name a typed object id > the scan allows a written id, a typed template and a declared typed object` |

## T-0609 — an SSE event size every client can rely on

| id | file | mutation | failing test |
|---|---|---|---|
| T-0609-M1 | packages/engine/src/http/server.ts | an oversized live part was pushed as a `tail` event instead of becoming the object's change event, so its line went over the limit | `SSE event size > a tail one byte over is replaced by the change event that asks for a reread` |
| T-0609-M2 | packages/engine/src/http/server.ts | the line check used `<` instead of `<=`, so a tail exactly at the limit was replaced instead of sent | `SSE event size > a tail at the line limit goes through as one tail event` |
| T-0609-M3 | packages/engine/src/http/server.ts | the line check counted UTF-16 code units instead of UTF-8 bytes, so a multi-byte tail over the byte limit was sent | `SSE event size > no line of a random tail exceeds the limit, including multi-byte UTF-8` |
| T-0609-M4 | packages/engine/src/http/server.ts | `formatEvent` skipped the line check, so an object id too long for one line was written whole | `SSE event size > a change id too long to fit becomes a reset instead of a long line` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M1 | packages/engine/src/util.ts | `formatElapsed` treated a value under one second as `0s` instead of `<1s` | `formatElapsed > matches the shared sample table` |
| T-0635-M9 | packages/engine/src/views/history.ts | a step attempt's duration added a minute, so `8m 1s` read `9m 1s` | `readable run history > one line per step attempt with time, outcome and duration` |
## T-0634 — follow-ups to the SSE event size

| id | file | mutation | failing test |
|---|---|---|---|
| T-0634-M1 | packages/engine/src/views/presentation.ts | an oversized live part was announced as a tail again, so each push sent a part over one event line | `a live log that grows without a fact > a live part too large for one event line is not pushed as a tail` |
| T-0634-M2 | packages/engine/src/http/server.ts | an oversized live part became a replayable change entry again, so each push added a new seq and filled the window | `SSE event size > a tail one byte over is dropped, and the growth change asks for the reread` and `SSE event size > no line of a random tail exceeds the limit, including multi-byte UTF-8` |
## T-0610 — the pending list reads only its open routes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0610-M1 | packages/engine/src/log/sqlite.ts | `openCandidateRoutes` stopped excluding a candidate route whose input has a resolve outcome | `log backend: sqlite > openCandidateRoutes keeps the candidate routes with no resolve` |
| T-0610-M2 | packages/engine/src/log/sqlite.ts | `startRoutesWithoutRun` stopped excluding a start route whose input already has a run | `log backend: sqlite > startRoutesWithoutRun keeps start routes whose input has no run` |
| T-0610-M3 | packages/engine/src/trigger/kernel.ts | `candidates` read every input and outcome again instead of the open candidate routes | `candidates reads only the unresolved candidates after many resolved inputs` |

## T-0620 — one harness model listing per request

| id | file | mutation | failing test |
|---|---|---|---|
| T-0620-M1 | packages/engine/src/plugin/registry.ts | `loadedModelFor` built every harness's models to return one | `a harness plugin's models > one harness's models are read without reading another harness's` |
## T-0612 — run lookup and the start input filter

| id | file | mutation | failing test |
|---|---|---|---|
| T-0612-M1 | packages/engine/src/log/sqlite.ts | `run` looked the row up and then returned undefined, so a known run could not be read by id | `log backend: sqlite > run reads one run by id` |
| T-0612-M2 | packages/engine/src/log/sqlite.ts | `runs` ignored `startInputId`, so the filter returned every run | `log backend: sqlite > runs can be filtered by the input that started them` |
| T-0612-M3 | packages/engine/src/log/sqlite.ts | `schemaNeedsWork` no longer checked the start input index, so an older store kept it missing | `a store without the start input index gains it on open` |
## T-0617 — every secret value from one read

| id | file | mutation | failing test |
|---|---|---|---|
| T-0617-M6 | packages/engine/src/plugin/secrets.ts | `FileSecretStore.values` returned no values | `plugin secrets > set/get round-trips and writes 0600 in a 0700 directory` |

## T-0633 — one context for the command line and MCP

| id | file | mutation | failing test |
|---|---|---|---|
| T-0633-M1 | packages/engine/src/plugin/context.ts | `settings` was left out of `KERNEL_VERBS`, so the MCP command tool reached a plugin with that name | `operad mcp > command refuses settings, tui and check-load too` |
| T-0633-M2 | packages/engine/src/runner/answer.ts | `recordAnswer` read the state of an unknown run instead of refusing with `no run`, so MCP answered a run the log does not know | `operad mcp > answer refuses a run the log does not know` |
| T-0633-M3 | packages/engine/src/plugin/context.ts | the registry got no `onEvent`, so an action through MCP had no emit and sent no event | `operad mcp > act routes an event an action emits through the opened kernel` |
| T-0633-M4 | packages/engine/src/plugin/context.ts | the registry got no `onRunActive`, so an action through MCP saw every run as not active | `operad mcp > act sees whether a run is active, as the command line does` |
| T-0633-M5 | packages/engine/src/plugin/context.ts | the kernel opened without the views as its client, so a source could not start | `opening a home > the kernel it opens gives its sources the same views the client uses` |

## T-0613 — incremental run state

| id | file | mutation | failing test |
|---|---|---|---|
| T-0613-M1 | packages/engine/src/log/sqlite.ts | `read` ignored `after` and always read the run from its first fact | `read after a sequence returns only the facts that follow it` |
| T-0613-M2 | packages/engine/src/runner/service.ts | `readState` never returned the kept state of a run whose last sequence was unchanged | `an unchanged run reads no fact on the second readState` |
| T-0613-M3 | packages/engine/src/runner/service.ts | `readState` read the run without passing the kept sequence as `after` | `an unchanged run reads no fact on the second readState` |
| T-0613-M4 | packages/engine/src/runner/limits.ts | `appendFact` read the whole run to find its last sequence instead of taking it from the run info | `a reported wait takes its next sequence from the run info` |
| T-0613-M5 | packages/engine/src/runner/grants.ts | `useGrant` took its last sequence from the fact scan instead of the run info | `a grant uses the run's latest sequence when its fact scan is stale` |
| T-0613-M6 | packages/engine/src/runner/service.ts | `appendInput` evolved the decision's input facts instead of the facts the log returned | `appendInput keeps the facts the log appended` |
| T-0613-M7 | packages/engine/src/runner/runner.ts | `markStarted` returned a fresh read of the run instead of evolving the facts the log returned | `markStarted keeps the facts the log appended` |

## T-0644 — refused starts and the kept run state

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | packages/engine/src/trigger/kernel.ts | `refusedStarts` read the whole runs table again instead of trusting the start-route query | `refusedStarts reads only the start routes without a run` |
| T-0644-M2 | packages/engine/src/runner/service.ts | `appendInput` did not keep the state it had just evolved from the appended facts | `appendInput keeps the state it appended` |
| T-0644-M3 | packages/engine/src/runner/service.ts | `readState` kept returning an ended run's cached state | `an ended run's state is not kept` |

## T-0625 — one atomic write across the workspace

| id | file | mutation | failing test |
|---|---|---|---|
| T-0625-M1 | packages/engine/src/config/config.ts | `setPluginEnabled` wrote config.json with a plain `writeFile` instead of the atomic write | `enabling a plugin writes config.json whole > a writer killed before the rename leaves the old config whole` |
| T-0625-M2 | packages/engine/src/platform/atomic-write.ts | the temporary name dropped the pid and the random value, so two writers shared `${file}.tmp` | `enabling a plugin writes config.json whole > two writers at once both leave valid JSON` |

## T-0627 — a version text for the shared comparison

| id | file | mutation | failing test |
|---|---|---|---|
| T-0627-M5 | packages/engine/src/plugin/semver.ts | `compareVersionText` stopped after the core and made every prerelease equal to its release | `compareVersionText > puts a prerelease below its release` |

## T-0655 — config writes the reviews found untested

| id | file | mutation | failing test |
|---|---|---|---|
| T-0655-M1 | packages/engine/src/config/config.ts | `addPluginEntry` wrote config.json with a plain `writeFile` instead of the atomic write | `writing config.json whole > adding a plugin entry writes the file atomically` |
| T-0655-M2 | packages/engine/src/config/config.ts | `addDefaultPlugins` wrote config.json with a plain `writeFile` instead of the atomic write | `writing config.json whole > filling a missing plugins section writes the file atomically` |

## T-0652 — a read does not block a write of the same log

| id | file | mutation | failing test |
|---|---|---|---|
| T-0652-M1 | packages/engine/src/log/sqlite.ts | `#read` yielded each fact while the statement was still open, so the read transaction held between facts made the next write fail with `SQLITE_BUSY_SNAPSHOT` | `a write on a log succeeds while a read of the same log is still open` |
| T-0652-M2 | packages/engine/src/platform/file-lock.ts | a waiter treated any live pid as the holder, ignoring the start time in the record, so a reused pid kept a dead lock | `the lock file > a lock whose pid now belongs to another process is taken over` |
## T-0649 — a store close that waits for a later collection

| id | file | mutation | failing test |
|---|---|---|---|
| T-0649-M1 | packages/engine/src/plugin/sqlite-store.ts | the migration's prepared statements were left to a later collection instead of being finalized | `closing a store closes its connection at once, not at a later collection` |

## T-0681 — a source gets the run control

| id | file | mutation | failing test |
|---|---|---|---|
| T-0681-M2 | packages/engine/src/plugin/registry.ts | a source's context carried no run control, so the tidy could not tell a dead run from a live one | `plugin registry > a source receives the run control, so it can tell a live run from one that ended` |

## T-0682 — an action's checks get the run control

| id | file | mutation | failing test |
|---|---|---|---|
| T-0682-M6 | packages/engine/src/plugin/registry.ts | `actionEnv` carried no run control, so `when` and `why` could not tell an ended run from a live one | `plugin registry > an action's checks receive the run control, so an offer can tell a live run from one that ended` |
## T-0677 — an install reports its lines and a network failure says so

| id | file | mutation | failing test |
|---|---|---|---|
| T-0677-M1 | packages/engine/src/plugin/install.ts | the package runner was called without the progress callback, so an install printed nothing while it ran | `ensuring a package is installed in the home > the install reports each line the command prints while it runs` |
| T-0677-M2 | packages/engine/src/plugin/install.ts | `looksLikeNetworkFailure` always answered false, so a download failure lost the network reason and the retry hint | `ensuring a package is installed in the home > a network failure says the package could not be downloaded and to retry` |

## T-0678 — a question's address, code and secret answer

| id | file | mutation | failing test |
|---|---|---|---|
| T-0678-M1 | packages/engine/src/runner/ask.ts | a secret answer's text was written into the answer fact like any other answer | `a question with an address, a code and a secret answer > the item carries the address and the code, and the secret text reaches the step but not the log` |
| T-0678-M2 | packages/engine/src/plugin/registry.ts | a secret question was allowed to wait past its grace, where its text cannot reach the step | `a question with an address, a code and a secret answer > a secret question that would wait past its grace is refused before anyone is asked` |
| T-0678-M3 | packages/engine/src/runner/ask.ts | an answer that carried no text for a secret question was accepted | `a question with an address, a code and a secret answer > an answer that drops the secret text is refused while the step runs` |
| T-0678-M4 | packages/engine/src/plugin/question-form.ts | a question's address was not checked, so a `javascript:` address passed | `a question's address, code and secret > an address must be an absolute http or https one` |

## T-0697-first-run-followups-2 — a served command never reads the serve stdin

| id | file | mutation | failing test |
|---|---|---|---|
| T-0697-first-run-followups-2-M1 | packages/engine/src/http/server.ts | passed `input` through unchanged, so an omitted input reached the command as undefined and it could read the serve process's stdin | `http server > POST /v1/commands gives a command an empty input when the body has none, never the serve stdin` |

## T-0696 — a plugin ships a setup guide and a check that reports what is missing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0696-M1 | packages/engine/src/plugin/registry.ts | a missing item named twice was accepted | `a check that reports what is missing (ADR 0010 D7) > a malformed or repeated item is a failed check` |
| T-0696-M2 | packages/engine/src/plugin/registry.ts | an off plugin reported no missing item instead of `enable` | `the setup reader > an off plugin's guide is read from its module and reports the one item enable` |
| T-0696-M3 | packages/engine/src/plugin/registry.ts | the guide's front matter was kept in its text | `guideBody > drops the front matter and keeps text that has none` |
| T-0696-M4 | packages/engine/src/http/server.ts | the setup answer carried the guide's text | `plugins over HTTP > an off plugin's setup is readable and says it is off; one without a guide is not found` |
| T-0696-M5 | packages/engine/src/plugin/load.ts | an offered plugin that `config.json` does not name was not counted as off | `the setup reader > an offered plugin that config.json does not name yet has its guide readable; a named one that is on does not` |

## T-0714 — the dev list is titled Projects

| id | file | mutation | failing test |
|---|---|---|---|
| T-0714-M2 | packages/engine/src/views/types.ts | the types listing did not copy the plugin's `listTitle` into `pluginTitle` (the spread gave `{}`) | `the types listing > a plugin's list title is served as pluginTitle on each of its types, and absent otherwise` |

## T-0728 — the git program finder

| id | file | mutation | failing test |
|---|---|---|---|
| T-0728-M1 | packages/engine/src/platform/git-program.ts | the macOS branch returned `/usr/bin/git` without asking `xcode-select -p` | `findGit > macOS: the stub is refused when xcode-select -p fails` |
| T-0728-M2 | packages/engine/src/platform/git-program.ts | the Windows places were not looked at when PATH has no git | `findGit > Windows: the usual places are looked at when PATH has no git` |
| T-0728-M3 | packages/engine/src/platform/git-program.ts | the first answer was kept in a module variable, so a git installed later was not found | `findGit > a git program put on PATH later is found on the next call` |
| T-0728-M4 | packages/engine/src/platform/git-program.ts | `xcode-select` was run by name through PATH instead of `/usr/bin/xcode-select` | `findGit > macOS: xcode-select runs by absolute path, so a fake earlier on PATH is not used` |

## T-0762-flaky-log-backend-sqlite-two-processes-racing-st — the WAL switch waits while the other writer commits

| id | file | mutation | failing test |
|---|---|---|---|
| T-0762-flaky-log-backend-sqlite-two-processes-racing-st-M1 | `packages/engine/src/platform/sqlite-open.ts` | `waitForWriter` used a plain immediate transaction again, so one busy timeout ended the wait even while the other writer kept committing | `switching to WAL keeps waiting while the other writer keeps committing` |
| T-0781-M1 | packages/engine/src/views/presentation.ts | the plain list (the `all` filter) kept rows in an unlisted state | `a run record is in no list > not in open, closed or all, in the tree, and still read by its id` |
| T-0784-M1 | packages/engine/src/plugin/registry.ts | `flow(name)` no longer looked in the flows of the home, so a routine or run could not find `home:<file>` | `a flow file of the home loads as home:<file> and can call a plugin's step` |
| T-0784-M2 | packages/engine/src/plugin/home-flows.ts | a file that did not load ended the whole read instead of being refused alone | `a bad file is refused with its name and the other files still load` |
| T-0784-M3 | packages/engine/src/loop/code-watch.ts | the home's flows directory was left out of the code roots, so `serve` did not reload on a change to it | `the flows directory is code a process watches` |
| T-0784-M4 | packages/engine/src/plugin/context.ts | a refused flow file went to the load problems, which keep older code on reload | `flows in the home > a refused file is not a load problem that keeps older code` (cli) |
| T-0784-M5 | packages/engine/src/plugin/registry.ts | a read again did not clear the earlier flows first, so each file clashed with itself | `a read again after a change takes up the new files and drops the removed ones` |
| T-0784-M6 | packages/engine/src/plugin/home-flows.ts | the home was not given the link to the running engine, so a flow file importing `@operad-io/engine` from a home outside the checkout could not load | `the example of the docs loads from a home outside the checkout, with no absolute import path` (cli) |
| T-0784-M7 | packages/engine/src/plugin/home-flows.ts | a link pointing at another place was kept instead of renewed | `the home gets a link to the running engine, renewed when it points elsewhere` |
| T-0786-M3 | packages/engine/src/plugin/sqlite-store.ts | the SQLite `remove` deleted no row | `sqlite store remove > removes the object and its index entries but keeps the facts; a missing object is a no-op` |
| T-0787-M1 | packages/engine/src/plugin/registry.ts | a standing failure after the drain was logged again | `work that ends after the wait, on a closed store, is dropped without a log line` |
| T-0787-M2 | packages/engine/src/plugin/registry.ts | standing work was not counted as in flight, so the drain did not wait | `standing work in flight is waited for and its items are right` |
| T-0787-M3 | packages/engine/src/views/presentation.ts | a resolve that failed after the drain was logged again | `a resolve in flight is waited for, and a late one is dropped without a log line` |
| T-0787-M4 | packages/engine/src/views/presentation.ts | the drain did not wait for resolves in flight | `a resolve in flight is waited for, and a late one is dropped without a log line` |
| T-0787-M5 | packages/engine/src/http/server.ts | stop did not wait for requests in flight | `a stop waits for a request in flight, and a request that meets the closed store is answered, not logged` |
| T-0787-M6 | packages/engine/src/http/server.ts | a request that met the closed store was logged as a failure | `a stop waits for a request in flight, and a request that meets the closed store is answered, not logged` |

## T-0791 — a late standing failure keeps the items already read

| id | file | mutation | failing test |
|---|---|---|---|
| T-0791-M1 | packages/engine/src/plugin/registry.ts | a standing failure after the drain returned an empty list again | `a late failure keeps the items earlier plugins already gave` |

## T-0805 — a command on a pseudo terminal

| id | file | mutation | failing test |
|---|---|---|---|
| T-0805-M1 | packages/engine/src/platform/pty.ts | the output bytes were not passed to `onData` | `spawnPty > the output of printf arrives, all of it before the exit settles` |
| T-0805-M2 | packages/engine/src/platform/pty.ts | `write` dropped the input | `spawnPty > input written is echoed by cat` |
| T-0805-M3 | packages/engine/src/platform/pty.ts | `resize` did not set the size | `spawnPty > the size is the one given, and a resize is seen by stty` |
| T-0805-M4 | packages/engine/src/platform/pty.ts | the child started in this process's directory instead of `cwd` | `spawnPty > the child starts in the directory, with the variables over this environment` |
| T-0805-M5 | packages/engine/src/platform/pty.ts | the given variables were left out of the child's environment | `spawnPty > the child starts in the directory, with the variables over this environment` |
| T-0805-M6 | packages/engine/src/platform/pty.ts | the exit code was reported as 0 | `spawnPty > the exit code is reported` |
| T-0805-M7 | packages/engine/src/platform/pty.ts | the signal was reported as null | `spawnPty > a child that a signal ended is reported with the signal` |
| T-0805-M8 | packages/engine/src/platform/pty.ts | the stop signaled the leader alone instead of its process group | `spawnPty > kill ends the process group, a grandchild that ignores TERM included` |
| T-0805-M9 | packages/engine/src/platform/pty.ts | the group counted as gone once its leader had exited | `spawnPty > what the child left in its group is stopped when it exits` |
| T-0805-M10 | packages/engine/src/platform/pty.ts | the group was not stopped when the leader exited | `spawnPty > what the child left in its group is stopped when it exits` |
| T-0805-M11 | packages/engine/src/platform/pty.ts | the spawn passed a fourth stdio pipe | `spawnPty > there are three stdio entries and the child gets no fourth descriptor` |
| T-0805-M12 | packages/engine/src/platform/pty.ts | `write` wrote to a closed terminal | `spawnPty > after the exit, input, a resize and a kill do nothing` |
| T-0805-M13 | packages/engine/src/platform/pty.ts | `exited` did not wait for the end of the output | `spawnPty > a terminal that never reports its end is waited for only so long` |
| T-0805-M14 | packages/engine/src/platform/pty.ts | the wait for the end of the output had no limit | `spawnPty > a terminal that never reports its end is waited for only so long` |
| T-0805-M15 | packages/engine/src/platform/pty.ts | a child started without a terminal was not killed | `spawnPty > a Bun that gives no terminal throws and the child is killed` |
| T-0805-M16 | packages/engine/src/platform/pty.ts | the child did not get the step's marker | `spawnPty > a child started by a step carries its marker and is stopped with it` |
| T-0805-M17 | packages/engine/src/platform/pty.ts | the child was not named to the step's tracker | `spawnPty > a child started by a step carries its marker and is stopped with it` |

## T-0809 — serve skips a listen address this machine does not have

| id | file | mutation | failing test |
|---|---|---|---|
| T-0809-M1 | packages/engine/src/http/server.ts | every configured address was bound, the missing one included | `an address that is not on this machine is skipped with a warning` |
| T-0809-M2 | packages/engine/src/http/server.ts | a skipped address was not logged | `an address that is not on this machine is skipped with a warning` |
| T-0809-M3 | packages/engine/src/http/server.ts | a start with no address left went on instead of failing | `a start with no address left on this machine fails and says why` |
| T-0809-M4 | packages/engine/src/http/server.ts | a failed bind passed on the runtime's error without the address | `a port taken on an address this machine has fails and names the address` |
| T-0809-M5 | packages/engine/src/http/address.ts | loopback counted as present only when an interface listed it | `an address that is not on this machine is skipped with a warning` |
| T-0809-M6 | packages/engine/src/http/address.ts | addresses were compared as written, so another spelling of an IPv6 address counted as missing | `an address that is not on this machine is skipped with a warning` |

## T-0810 — plugin routes and events, folder holds, hang up

| id | file | mutation | failing test |
|---|---|---|---|
| T-0810-M45 | packages/engine/src/http/server.ts | no request reached a plugin | `a running plugin's routes > are answered under its name, with the decoded path, the body and where it came from` |
| T-0810-M46 | packages/engine/src/http/server.ts | a built-in endpoint with another method was handed to a plugin | `a running plugin's routes > never answer a built-in endpoint` |
| T-0810-M47 | packages/engine/src/http/server.ts | a plugin's refusal of a stream was ignored | `a running plugin's events > join a stream that names the plugin, and stop when the client goes` |
| T-0810-M48 | packages/engine/src/http/server.ts | a closed stream did not close the plugin's part | `a running plugin's events > join a stream that names the plugin, and stop when the client goes`, `a running plugin's events > a stream holds more events than the change window, up to a byte limit` |
| T-0810-M49 | packages/engine/src/http/server.ts | plugin events counted against the kernel's own queue | `a running plugin's events > a stream holds more events than the change window, up to a byte limit` |
| T-0810-M50 | packages/engine/src/http/server.ts | unread plugin events had no limit | `a running plugin's events > a stream holds more events than the change window, up to a byte limit` |
| T-0810-M51 | packages/engine/src/http/address.ts | a forwarding header did not matter | `a running plugin's routes > are answered under its name, with the decoded path, the body and where it came from`, `a request from this machine > is not one from another address, to another name, or through a proxy` |
| T-0810-M52 | packages/engine/src/http/address.ts | the host a request names did not matter | `a request from this machine > is not one from another address, to another name, or through a proxy` |
| T-0810-M53 | packages/engine/src/http/address.ts | any peer counted as this machine | `a request from this machine > is not one from another address, to another name, or through a proxy` |
| T-0810-M54 | packages/engine/src/plugin/registry.ts | a source context listed no repositories | `starting a terminal > runs the command in the folder, passes output on, and takes input`, `starting a terminal > resize reaches the program, the list and the readers` |
| T-0810-M55 | packages/engine/src/trigger/kernel.ts | the kernel gave no running plugin's routes | `starting a terminal > runs the command in the folder, passes output on, and takes input`, `starting a terminal > resize reaches the program, the list and the readers` |
| T-0810-M56 | packages/engine/src/platform/pty.ts | `hangUp` signaled only the leader's group | `a terminal that hangs up > stops a job in another process group that ignores TERM and HUP` |
| T-0810-M57 | packages/engine/src/platform/folder-holds.ts | a release marked the hold and signaled nothing | `folder holds > releasing a folder stops the trees held in it and below it, and tells their holders`, `folder holds > a release never fails: no list, a broken entry or an unreadable table` |
| T-0810-M58 | packages/engine/src/platform/folder-holds.ts | a release did not tell the holder | `folder holds > releasing a folder stops the trees held in it and below it, and tells their holders` |
| T-0810-M59 | packages/engine/src/platform/folder-holds.ts | a release stopped a process that is not its holder's child | `folder holds > a hold whose process is not its holder's child is dropped, and nothing is signaled` |
| T-0810-M60 | packages/engine/src/platform/folder-holds.ts | a release matched folders by name prefix | `folder holds > releasing a folder stops the trees held in it and below it, and tells their holders` |
| T-0810-M61 | packages/engine/src/platform/folder-holds.ts | a release that failed threw | `folder holds > a release never fails: no list, a broken entry or an unreadable table` |

## T-0813 — the guide of a plugin config.json does not name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0813-M6 | packages/engine/src/plugin/load.ts | an offered plugin the file does not name was not counted as off | `an offered plugin that config.json does not name yet has its guide readable; a named one that is on does not` |
| T-0813-M7 | packages/engine/src/plugin/load.ts, registry.ts | a name neither configured nor offered got an offered module's guide | `an offered plugin that config.json does not name yet has its guide readable; a named one that is on does not` |
## T-0814 — a question carries a command for the person to run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0814-M3 | packages/engine/src/views/pending.ts | the pending item of an open question dropped the command | `ctx.ask (memory) > a question's command is on the pending item while it is open and after its grace` |
| T-0814-M4 | packages/engine/src/kernel/decide.ts | the wait after the grace dropped the command | `ctx.ask (memory) > a question's command is on the pending item while it is open and after its grace` |
| T-0814-M5 | packages/engine/src/plugin/registry.ts | a command was not checked before the question was asked | `command validation > an empty, many-line, escaped or overlong command is refused before anyone is asked` |
| T-0814-M6 | packages/engine/src/runner/step-worker.ts | a step in a worker thread did not pass the command on | `ctx.ask (file) > a question's command is on the pending item while it is open and after its grace` |

## T-0818 — follow-ups of the question's command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0818-M2 | packages/engine/src/testing/world.ts | a testing run's wait left out the command | `runFlow > a wait carries the command its question asked the person to run` |
| T-0818-M3 | packages/engine/src/kernel/decide.ts | an unreadable command in a step's result was kept on the wait | `runFlow > a command a step's result carries that cannot be read is left off the wait` |
| T-0818-M4 | packages/engine/src/runner/ask.ts | an unreadable command in a logged question was kept | `ctx.ask (memory) > an open question whose stored command cannot be read stays pending without it` |
| T-0818-M5 | packages/engine/src/plugin/ask-command.ts | a command with a format character was accepted | `command validation > an empty, many-line, escaped, disguised or overlong command is refused before anyone is asked` |
| T-0815-M1 | packages/engine/src/views/flows.ts | the list left out where each step goes next | `flows --json gives a home flow and a plugin flow with their steps` |
| T-0815-M2 | packages/engine/src/plugin/registry.ts | a home flow's path was only its file name | `flows --json gives a home flow and a plugin flow with their steps`, `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M3 | packages/engine/src/views/flows.ts | a wait that checks a condition named no plugin step | `flows --json gives a home flow and a plugin flow with their steps` |
| T-0815-M4 | packages/engine/src/views/flows.ts | the list did not say why a flow cannot start | `a flow that cannot start says why` |
| T-0815-M5 | packages/engine/src/http/server.ts | `GET /v1/flows` was not routed | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M15 | packages/engine/src/trigger/kernel.ts | a start with no event answered started for a flow already running | `a flow already running is not started twice` |
| T-0815-M17 | packages/engine/src/http/server.ts | an HTTP start did not carry the client's name as the actor | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0815-M19 | packages/engine/src/loop/serve.ts | serve failed a run of a home flow it had not read, as before | `serve runs a flow added after it read the home to its end`, `a run of a flow whose file no longer loads fails, or is handed to its own process to fail` |
| T-0815-M20 | packages/engine/src/plugin/registry.ts | a home flow with no file counted as having one | `a run of a flow whose file no longer loads fails, or is handed to its own process to fail` |
| | | | |
| T-0815-M22 | packages/engine/src/http/server.ts | `flows` was not a built-in endpoint, so a plugin of that name answered under `/v1/flows` | `never answer a built-in endpoint` |

## T-0817 — what the reviews of the terminal tasks found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0817-M4 | packages/engine/src/platform/pty.ts | a hang up looked only below the shell, not for what carries the marker | `after the shell exited > a hang up stops the job it left in another process group` |
| T-0817-M5 | packages/engine/src/platform/folder-holds.ts | a release ignored a hold's marker | `after the shell exited > a release stops the job held by the terminal's marker` |
| T-0817-M6 | packages/engine/src/platform/process-tree.ts | daemons were stopped with the rest | `after the shell exited > a process that left the terminal to be a daemon is not stopped` |
| T-0817-M7 | packages/engine/src/platform/pty.ts | a hang up that could not list the processes left the group running | `after the shell exited > a hang up that cannot read the processes still stops the group, and is tried again` |
| T-0817-M8 | packages/engine/src/platform/pty.ts | a rejected hang up was kept | `after the shell exited > a hang up that cannot read the processes still stops the group, and is tried again` |
| T-0817-M16 | packages/engine/src/http/server.ts | a snapshot event counted toward the byte limit | `what a reader is given on joining > is held whatever its size, and does not count toward the byte limit` |
| T-0817-M23 | packages/engine/src/plugin/registry.ts | a source was given no way to ask for a harness's command | `serve without trigger rules > starts only the plugins that say they need none, which can ask for a harness's command` |
| T-0817-M24 | packages/engine/src/plugin/registry.ts | every plugin started without trigger rules | `serve without trigger rules > starts only the plugins that say they need none, which can ask for a harness's command` |
| T-0817-M25 | packages/engine/src/plugin/validate.ts | a plugin of any kind could declare `interactiveCommand` | `a harness plugin's interactiveCommand > only a harness plugin declares one` |
| T-0817-M28 | packages/engine/src/http/address.ts | `Via` was not a forwarding header | `a request from this machine > is not one from another address, to another name, or through a proxy` |
| T-0817-M29 | packages/engine/src/http/address.ts | `X-Forwarded-*` and `CF-*` were not forwarding headers | `a request from this machine > is not one from another address, to another name, or through a proxy` |

## T-0819 — follow-ups of the home flows' listing and start

| id | file | mutation | failing test |
|---|---|---|---|
| T-0819-M5 | packages/engine/src/views/presentation.ts | the History section left out who started the run | `the run's history says who started it` |
| T-0819-M6 | packages/engine/src/loop/serve.ts | `serve` did not read an unread home flow for its active run | `it applies an answer to the flow's run and can cancel it`, `it gives no process to a run of the flow while a step it needs is missing` |
| T-0819-M7 | packages/engine/src/loop/serve.ts | a run process was not said to be of a held flow | `a run of a flow serve holds > is not failed while the file on disk does not load` |
| T-0819-M8 | packages/engine/src/plugin/registry.ts | reading one flow did not link the engine into the home | `one flow added after the read is read on its own, into a home that had none` |
| T-0819-M9 | packages/engine/src/plugin/registry.ts | a flow read later kept its refusal | `a file read half written adds nothing and is read once it is whole` |
| T-0819-M10 | packages/engine/src/http/server.ts | a start's body that is not an object was not refused as such | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0819-M11 | packages/engine/src/http/server.ts | a start with no flow was not refused for it | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0819-M12 | packages/engine/src/http/server.ts | `/v1/flows` took any method | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0819-M13 | packages/engine/src/http/server.ts | `/v1/flows/start` took any method | `serve lists the flows over HTTP and runs one a client starts to its end` |
| T-0819-M14 | packages/engine/src/loop/serve.ts | a recorded answer did not read its run's unread home flow | `it applies an answer to the flow's run and can cancel it` |
| T-0819-M15 | packages/engine/src/loop/serve.ts | the pass over active runs did not read an unread home flow | `it gives no process to a run of the flow while a step it needs is missing` |
| T-0819-M16 | packages/engine/src/loop/serve.ts | each pass listed the active runs once more to read their home flows | `a tick over a large history (sqlite) > reads what changed, not every input, answer and outcome ever recorded` |

## T-0821 — a question's command in history

| id | file | mutation | failing test |
|---|---|---|---|
| T-0821-M1 | packages/engine/src/views/history.ts | an entry did not carry the question's command | `a question's command is a line of its own, whole, where the question is` |
| T-0821-M2 | packages/engine/src/views/history.ts | the printed entry left the command out | `a question's command is a line of its own, whole, where the question is` |
| T-0821-M3 | packages/engine/src/views/history.ts | the History section left the command out | `a question's command is a line of its own, whole, where the question is` |
| T-0821-M4 | packages/engine/src/views/history.ts | the section's fence was three backticks whatever the command held | `a question's command is a line of its own, whole, where the question is` |
## T-0822 — a secret answer reaches the step

| id | file | mutation | failing test |
|---|---|---|---|
| T-0822-M1 | packages/engine/src/runner/ask.ts | the step did not read the hand-over, so it got no text from another process | `a secret answer over HTTP reaches the step, is never recorded, and a second is refused`, `the pi login over HTTP saves the key and ends logged in` |
| T-0822-M2 | packages/engine/src/runner/ask.ts | the answerer removed the text when the step had already written the fact from its claim | `a secret answer's hand-over > it is kept when the step writes the answer's fact before the answerer does` |
| T-0822-M3 | packages/engine/src/views/presentation.ts | an answer over HTTP named no home | `the pi login over HTTP saves the key and ends logged in`, `a secret answer over HTTP reaches the step, is never recorded, and a second is refused` |
| T-0822-M4 | packages/engine/src/runner/ask.ts | an answer that lost the claim was not refused | `a secret answer's hand-over > a second answer that loses the claim is refused and leaves the first one's text` |
| T-0822-M5 | packages/engine/src/runner/ask.ts | an answer that lost the claim removed every text of the question | `a secret answer's hand-over > a second answer that loses the claim is refused and leaves the first one's text` |
| T-0822-M6 | packages/engine/src/runner/ask.ts | an answer that lost the claim left its own text | `a secret answer's hand-over > a second answer that loses the claim is refused and leaves the first one's text` |
| T-0822-M7 | packages/engine/src/runner/secret-answers.ts | the file was written with the default mode | `a secret answer's hand-over > only the owner can read what waits for the step` |
| T-0822-M8 | packages/engine/src/runner/ask.ts | an answer refused because the question closed left its text | `a secret answer's hand-over > an answer the question closed before leaves nothing behind` |
| T-0822-M9 | packages/engine/src/runner/ask.ts | a step that stopped waiting left the question's texts | `a secret answer's hand-over > a step that stops waiting removes an answer that was never claimed` |
| T-0822-M10 | packages/engine/src/runner/ask.ts | a secret answer with no home was taken as success without reaching the step | `a secret answer's hand-over > an answer that cannot name a home to hand it through is refused before it is claimed` |
| T-0822-M11 | packages/engine/src/loop/serve.ts | `serve` did not remove left-over texts when it started | `a secret answer's hand-over > a left-over answer is removed once it is stale, by a sweep and when serve starts` |
| T-0822-M12 | packages/engine/src/runner/secret-answers.ts | the sweep removed a text that was not stale yet | `a secret answer's hand-over > a left-over answer is removed once it is stale, by a sweep and when serve starts` |

## T-0823 — a lost secret answer, and the sweep of a running serve

| id | file | mutation | failing test |
|---|---|---|---|
| T-0823-M1 | packages/engine/src/runner/ask.ts | a step whose claimed text was gone got the redacted answer, as before the fix | `a secret answer's hand-over > a step whose claimed answer is gone fails instead of reading it as skipped` |
| T-0823-M2 | packages/engine/src/loop/serve.ts | `serve` removed left-over texts only when it started, as before the fix | `a secret answer's hand-over > a running serve removes a left-over answer within a sweep of it turning stale` |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0824-M1 | packages/engine/src/runner/step-worker.ts | a worker's question did not tell the runner it has a `recheck`, as before the fix | `step worker in this process > runs a question's recheck when the parent asks and sends back what it says`; `pi/login > a login program that ends while the key question is open closes it and gives its reason` (packages/harness/pi, timed out) |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0825-M1 | packages/engine/src/runner/runner.ts | any message from a settled step's worker ended the worker, as before the fix | `a cancelled step in a worker > finishes its cleanup while it withdraws a question and gives a place back` |
| T-0825-M2 | packages/engine/src/runner/runner.ts | a settled step's worker was not served the place its cleanup gives back | `a cancelled step in a worker > finishes its cleanup while it withdraws a question and gives a place back` |

## T-0827 — the install's environment

| id | file | mutation | failing test |
|---|---|---|---|
| T-0827-M1 | packages/engine/src/plugin/install.ts | the install child got the environment the process started with, as before the fix | `adding a package to the home project > the install uses the cache the process names when it runs` |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M7 | packages/engine/src/config/config.ts | init overwrote an existing `config.json` | ``operad init` finds the agent on PATH > a home with a config.json keeps its plugins and switches on upgrade` |
| T-0816-M8 | packages/engine/src/plugin/registry.ts | a harness whose agent is missing was still offered | `a harness plugin whose agent is missing > is not offered as an agent, though its step stays loaded` |
| T-0816-M9 | packages/engine/src/plugin/registry.ts | a missing agent was asked for its sign-in | `a harness plugin whose agent is missing > is not asked for its sign-in or its models` |
| T-0816-M10 | packages/engine/src/plugin/registry.ts | a missing agent was asked for its models | `a harness plugin whose agent is missing > is not asked for its sign-in or its models` |
| T-0816-M11 | packages/engine/src/plugin/registry.ts | a missing agent's own check ran | `a harness plugin whose agent is missing > passes its check as not set up, and the plugin's own check does not run` |
| T-0816-M12 | packages/engine/src/plugin/validate.ts | any kind of plugin could declare `agentMissing` | `a harness plugin whose agent is missing > only a harness plugin declares it` |

## T-0816 — terminal on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M40 | packages/engine/src/plugin/install.ts | a stop did not end the install command | `terminal in a new home of the packed CLI > init does not wait for the download, and a stop of serve ends it` |
| T-0816-M41 | packages/engine/src/plugin/load.ts | the stand-in was not loaded for a package that is not installed | `the stand-in of a package that is not installed > loads in its place, with its check and guide and no load problem` |
| T-0816-M42 | packages/engine/src/plugin/load.ts | the stand-in hid an installed package that fails to load | `the stand-in of a package that is not installed > does not hide an installed package that fails to load` |
| T-0816-M43 | packages/engine/src/plugin/load.ts | a plugin that is off had no guide from its stand-in | `the stand-in of a package that is not installed > gives its guide while the plugin is off` |
| T-0833-M1 | packages/engine/test/views/plugin-http.test.ts | `readUntil` searched only the new chunk, without the end of what came before | `reading a response until a text > finds a text that arrives in several chunks, and reads no further` |

## T-0831 — review findings of the offered shipped plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0831-M7 | packages/engine/src/plugin/registry.ts | a source's harnesses were read once | `a harness plugin whose agent is missing > is seen by a source that is already running once the agent is there` |
| T-0831-M10 | packages/engine/src/plugin/load.ts | a guide-only stand-in was imported as a plugin | `the stand-in of a package that is not installed > a guide alone is the guide while the plugin is off` |
| T-0831-M11 | packages/engine/src/plugin/load.ts | an off plugin's guide ignored the package in the home | `the stand-in of a package that is not installed > an installed package that is off gives its own guide from the home` |
| T-0831-M14 | packages/engine/src/plugin/install.ts | an entry without its dependencies counted as installed | `an install that did not finish > a package without one of its dependencies is not installed, and is installed again` |
| T-0831-M15 | packages/engine/src/plugin/install.ts | installs took no lock | `two installs in one home > the second waits for the first, says so, and keeps both dependencies` |
| T-0831-M16 | packages/engine/src/plugin/install.ts | a stop did not end the wait for the lock | `two installs in one home > a stop ends the wait` |
| T-0831-M17 | packages/engine/src/plugin/install.ts | a failed install kept its dependency | `an install that did not finish > a failed install that is to be forgotten leaves the project naming what it named` |

## T-0836 — a failed upgrade is tried again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0836-M2 | packages/engine/src/plugin/install.ts | a package counted as installed once the project named the wanted version | `ensuring a package is installed in the home > a failed upgrade is tried again, though the project already names the new version` |
| T-0836-M3 | packages/engine/src/plugin/install.ts | an install that left another version behind passed | `ensuring a package is installed in the home > an install that leaves another version behind fails` |
| T-0839-M1 | packages/engine/src/trigger/kernel.ts | open streams were not told that a plugin started | `a stream opened before a plugin starts > gets a reset and then the plugin's events once it runs` |
| T-0839-M2 | packages/engine/src/http/server.ts | a part joined late with no `reset` before it | `a stream opened before a plugin starts > gets a reset and then the plugin's events once it runs` |
| T-0839-M3 | packages/engine/src/http/server.ts | a stream kept the part of a plugin that stopped | `a stream opened before a plugin starts > leaves a plugin that stops and joins it again when it starts` |
| T-0839-M4 | packages/engine/src/trigger/kernel.ts | started plugins were published only once the last one had started | `a stream opened before a plugin starts > does not wait for a slower plugin, and joins only the plugins it names` |
| T-0839-M5 | packages/engine/src/http/server.ts | a stream joined a started plugin it did not name | `a stream opened before a plugin starts > does not wait for a slower plugin, and joins only the plugins it names` |
| T-0839-M6 | packages/engine/src/http/server.ts | a stream stayed open when a plugin refused to join it late | `a stream opened before a plugin starts > ends when the plugin refuses its part, so the next one is told why` |
| T-0839-M7 | packages/engine/src/http/server.ts | a stream stayed open when a late part could not be opened | `a stream opened before a plugin starts > ends when the plugin's part cannot be opened, and the other plugins still start` |
| T-0839-M8 | packages/engine/src/http/server.ts | the routes of a plugin about to start were not answered `503` | `the routes of a plugin that is not running > say it is starting, with when to ask again, until it runs` |
| T-0839-M9 | packages/engine/src/trigger/kernel.ts | a plugin whose start failed or was skipped still counted as starting | `the routes of a plugin that is not running > are not found when its start failed or is not tried` |
| T-0841-M5 | packages/engine/src/trigger/kernel.ts | a plugin skipped for want of the rules counted as starting until the start loop reached it | `the routes of a plugin that is not running > are not found when it is not tried, while an earlier plugin is still starting` |
| T-0844-M1 | packages/engine/src/loop/code-watch.ts | a missing runtime was a failed check like any other | `a reload whose runtime is missing > says nothing, tries again after each quiet period, and reloads once it is there` (packages/cli/test/code-reload.test.ts) |
| T-0844-M2 | packages/engine/src/loop/code-watch.ts | a check that found no runtime was not offered again after the quiet period | `a reload whose runtime is missing > says nothing, tries again after each quiet period, and reloads once it is there` (packages/cli/test/code-reload.test.ts) |
| T-0844-M3 | packages/engine/src/loop/code-watch.ts | the retry period of a missing runtime never ended | `a reload whose runtime is missing > is reported once, after the retry period, when it never appears` (packages/cli/test/code-reload.test.ts) |
| T-0844-M4 | packages/engine/src/loop/code-watch.ts | a runtime still missing was reported at every later offer | `a reload whose runtime is missing > is reported once, after the retry period, when it never appears` (packages/cli/test/code-reload.test.ts) |
| T-0844-M5 | packages/engine/src/loop/code-watch.ts | the retry period was kept after the change it was missing for was gone | `a reload whose runtime is missing > gets a whole new period after the change it was missing for is gone` (packages/cli/test/code-reload.test.ts) |
| T-0844-M6 | packages/engine/src/loop/code-watch.ts | a stopped watch left the timer of the retry period | `a reload whose runtime is missing > leaves no timer when the watch stops during the wait` (packages/cli/test/code-reload.test.ts) |

## T-0845 — a run loads the plugins installed into the home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0845-M1 | packages/engine/src/plugin/load.ts | the registry told a step's worker each configured module name, not what was imported | `a run of an installed operad > loads the plugins installed into the home, and the reply is written` |
| T-0845-M2 | packages/engine/src/plugin/load.ts | a package loaded from its file in the home was still reported by its module name | `the stand-in of a package that is not installed > a package found only in the home is told to another thread by its file there` |
| T-0845-M3 | packages/engine/src/runner/runner.ts | the runner never called a step's `onNoResult` | `a step that gave no result > is told why before the run records the failure, when it threw` |
| T-0845-M4 | packages/engine/src/runner/runner.ts | the failure was recorded before the hook ran | `a step that gave no result > is told why before the run records the failure, when it threw` |
| T-0845-M5 | packages/engine/src/runner/runner.ts | only a throw counted, not a step that overran its time | `a step that gave no result > is told when it overran its time` |
| T-0845-M6 | packages/engine/src/runner/runner.ts | a cancelled step's hook ran | `a step that gave no result > is not told when it was cancelled` |
| T-0845-M7 | packages/engine/src/runner/runner.ts | any `failed` result called the hook, also one the step returned | `a step that gave no result > is not told of a failed result it returned` |
| T-0845-M8 | packages/engine/src/plugin/registry.ts | a hook that threw ended the run's process | `a step that gave no result > a hook that fails is reported, and the run still records the failure` |
| T-0845-M9 | packages/engine/src/plugin/validate.ts | an `onNoResult` that is no function was accepted | `a step that gave no result > a declaration whose hook is no function is refused` |

## T-0847 — follow-ups to the plugin loading of a run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0847-M1 | packages/engine/src/plugin/load.ts | the registry was not told the configured module names, so flows were listed under the file loaded | `the stand-in of a package that is not installed > is listed with its flows under the module that is configured, not the file loaded` |
| T-0847-M2 | packages/engine/src/runner/runner.ts | a wait's check that gave no result did not call `onNoResult` | `a step that gave no result > is told when the check a wait asks threw` |
| T-0847-M3 | packages/engine/src/runner/runner.ts | the time limit of `onNoResult` aborted nothing | `a step that gave no result > a hook that never settles is left at its time limit, and the run records the failure` |
| T-0847-M4 | packages/engine/src/runner/runner.ts | a cancel did not reach a running `onNoResult` | `a step that gave no result > a hook that never settles is left when the run is cancelled` |
| T-0847-M5 | packages/engine/src/plugin/registry.ts | the hook's context got a signal that never aborts | `a step that gave no result > a hook that never settles is left at its time limit, and the run records the failure` |

## T-0849: operad no longer ships radian

| id | file | mutation | failing test |
|---|---|---|---|
| T-0849-M1 | packages/engine/src/plugin/load.ts | an entry with a `.txt` stand-in was imported instead of skipped | ``an entry whose package has a `.txt` stand-in > is skipped with the file's line while the package is absent, and is no load problem`` (packages/engine/test/plugin/skipped.test.ts) |
| T-0849-M2 | packages/engine/src/plugin/context.ts | the line of a skipped entry counted as a load problem | ``an entry whose package has a `.txt` stand-in > is skipped with the file's line while the package is absent, and is no load problem`` (packages/engine/test/plugin/skipped.test.ts) |

## T-0853: the plugin switch takes the config lock

| id | file | mutation | failing test |
|---|---|---|---|
| T-0853-M6 | packages/engine/src/config/config.ts | `setPluginEnabled` did not share the config lock with other writers | `writing config.json whole > a second writer waits for the first, and both changes are kept` (packages/engine/test/heavy/config.test.ts) |
| T-0855-M6 | packages/engine/src/plugin/install.ts | Bun's own `downloading package manifest` and `GET <url> - <status>` errors were not a failed download | `ensuring a package is installed in the home > Bun's own words for a registry that refuses are a failed download` (packages/engine/test/plugin/install.test.ts) |
| T-0855-M7 | packages/engine/src/plugin/install.ts | a refused permission during a download counted as a failed download | `ensuring a package is installed in the home > is not a failed download: error: AccessDenied downloading tarball fixture@0.0.1` (packages/engine/test/plugin/install.test.ts) |

## T-0856 — a client install is answered at once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0856-M5 | packages/engine/src/http/server.ts | a switch that ended after its answer was not recorded | ``` plugins over HTTP > turning on claude answers before its install ends, and the list shows the line and then the end ``` |
| T-0856-M9 | packages/engine/src/loop/code-watch.ts | `offerAgain` did not offer the kept change | ``` serve while it runs an install a client asked for > keeps a change until the install has ended, and then reloads ``` |
| T-0856-M11 | packages/engine/src/plugin/install.ts | `addPackage` did not pass its signal to the command | ``` serve while it runs an install a client asked for > ends the install when it is stopped ``` |

## T-0857 — follow-ups of the first-login reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0857-M1 | packages/engine/src/plugin/install.ts | a package name, URL or path that spells a local fault's code made a download a local fault | `ensuring a package is installed in the home > is a failed download though it spells a local fault: error: ConnectionRefused downloading package manifest eperm` (packages/engine/test/plugin/install.test.ts) |
| T-0857-M2 | packages/engine/src/plugin/install.ts | a registry's 404 told the person to check the network | `ensuring a package is installed in the home > a registry that does not have it says to check the name, not the network: error: GET http://127.0.0.1:4873/fixture - 404` (packages/engine/test/plugin/install.test.ts) |
| T-0857-M3 | packages/engine/src/plugin/install.ts | a command that ended well without the package threw a plain error | `ensuring a package is installed in the home > a command that ends well without the package is an incomplete install` (packages/engine/test/plugin/install.test.ts) |
| T-0857-M11 | packages/engine/src/http/server.ts | the refusal of a background install from npm was not logged | ``` plugins over HTTP > a package that is not an operad plugin fails in the list with its reason ``` |
| T-0857-M12 | packages/engine/src/http/server.ts | a background install from npm that succeeded was not logged as installed | ``` plugins over HTTP > an installed package is listed turned off, and stays off until enabled ``` |

## T-0858 — lookups pass over the desktop app's pi wrapper

| id | file | mutation | failing test |
|---|---|---|---|
| T-0858-M1 | packages/engine/src/platform/path-program.ts | a file that only began with the two lines counted as a wrapper | `the desktop app's wrapper > is a file whose first two lines are exactly the mark` |
| T-0858-M2 | packages/engine/src/platform/path-program.ts | a lookup that met a wrapper did not go on to the next directory of PATH | `a program looked up past the wrapper > is the next one on PATH, named by its full path` |
| T-0865-M4 | packages/engine/test/plugin/install.test.ts | the file's installs ran without the cache the file made (`BUN_INSTALL_CACHE_DIR` not set) | `adding a package to the home project > installs a local tarball and runs none of its install script` |

## T-0869 — stdin of a plugin command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0869-M2 | packages/engine/src/plugin/registry.ts | every command counted as one that takes stdin | `stdin of a plugin command > stdin is not read for a command that takes none` |
| T-0869-M6 | packages/engine/src/plugin/validate.ts | a `stdin` that is not a boolean was not refused | `plugin registry validation > rejects a command stdin that is not a boolean` |

## T-0870 — follow-ups of plugin command stdin

| id | file | mutation | failing test |
|---|---|---|---|
| T-0870-M1 | packages/engine/src/plugin/registry.ts | a `stdin` function counted as true whatever the arguments | `stdin of a plugin command > a command that decides by its arguments reads stdin only when they ask for it` |
| T-0870-M2 | packages/engine/src/plugin/validate.ts | a `stdin` function was refused | `stdin of a plugin command > a command that decides by its arguments reads stdin only when they ask for it` |

## T-0876 — a quiet first run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0876-M5 | packages/engine/src/plugin/registry.ts | a standing item's list of actions was ignored | `standing pending items > an item that names its actions offers those of them that hold, and the object keeps all` |

## T-0872: proposals and the login item in the chat that caused them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M1 | packages/engine/src/plugin/registry.ts | a command's context dropped the caller | `the chat the tools serve > reaches the command the `command` tool runs` |
| T-0872-M11 | packages/engine/src/plugin/registry.ts | a standing item's `actions` was ignored | `a message to a bot that is not logged in > puts the login item in that chat, offering the login alone, until the agent is signed in` |

## T-0885: a login's questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0885-M1 | packages/engine/src/views/pending.ts | a run's question in its grace period carried no covers | `the questions a login asks > cover the chats that wait for it, and an answer continues the login without showing the key` |
| T-0885-M3 | packages/engine/src/plugin/registry.ts | a throwing waitCovers hook failed the whole read | `what a waiting run's item covers > is what every plugin names, once each; a hook that throws is logged and names none` |
| T-0885-M9 | packages/engine/src/views/pending.ts | a flow's wait for a person carried no covers | `what a waiting run's item covers > is carried on the item of a flow's wait for a person` |
| T-0885-M10 | packages/engine/src/plugin/validate.ts | a `waitCovers` that is not a function was accepted | `what a waiting run's item covers > a hook that is not a function is refused` |
## T-0879 — Setup Operad Bot

| id | file | mutation | failing test |
|---|---|---|---|
| T-0879-M14 | packages/engine/src/plugin/registry.ts | a source was not told whether an agent is signed in | `serve starts the source, which opens the chat` (`packages/bot/test/first-chat.test.ts`) |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0896-M1 | packages/engine/src/platform/file-lock.ts | `ps` was asked for a start time without `TZ: "UTC"`, so a holder and a waiter in different zones read different times and the waiter took over a live lock (the old code fails the same test) | `the lock file > a holder in another time zone keeps its lock` |
| T-0896-M2 | packages/engine/src/platform/file-lock.ts | `ps` was asked without `LC_ALL: "C"`, so a holder in another locale recorded another start time | `the lock file > a holder in another locale keeps its lock` |
| T-0896-M3 | packages/engine/src/platform/file-lock.ts | the old code compared an older record's local `startedAt` with a freshly read time and took over a live holder | `the lock file > without /proc, a live holder an older version recorded keeps its lock` |

## T-0900 — serve startup review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0900-M1 | packages/engine/src/platform/file-lock.ts | an older record without `/proc` counted as live while its pid was, whenever the lock was written (the old behaviour) | `the lock file > without /proc, an older version's lock written an hour before the process started is taken over: true` |
| T-0900-M2 | packages/engine/src/platform/file-lock.ts | no room was left for a clock set back (`CLOCK_STEP_MS` 0) | `the lock file > without /proc, an older version's lock written 30 seconds before the process started is taken over: false` |
| T-0900-M3 | packages/engine/src/platform/file-lock.ts | `ps` was asked without `TZ: "UTC"`; the test now reaches `ps` through `withoutProc`, also where `/proc` exists | `the lock file > a holder in another time zone keeps its lock` |

| T-0891-M5 | packages/engine/src/config/config.ts | adding an offered plugin overwrote an entry written meanwhile | `plugins over HTTP > an agent written off while serve adopts it stays off` (`packages/cli/test/plugins-http.test.ts`) |
| T-0891-M13 | packages/engine/src/plugin/registry.ts | an action was not told which agent is signed in | `a bot that names no agent > uses claude once it is signed in, offers it and has no login item; an old chat keeps its agent` (`packages/bot/test/agent-choice.test.ts`) |

| T-0891-M20 | packages/engine/src/plugin/registry.ts | a source was not given the models of a harness | `Setup Operad Bot in the first chat (ADR 0030 D18) > a bot with no agent and a model claude lists opens on a signed-in claude, past a signed-out pi` (`packages/bot/test/first-chat.test.ts`) |
| T-0891-M21 | packages/engine/src/plugin/registry.ts | a source was not given the efforts of a harness | `Setup Operad Bot in the first chat (ADR 0030 D18) > a bot with no agent and an effort claude lists opens on a signed-in claude, past a signed-out pi` (`packages/bot/test/first-chat.test.ts`) |

| T-0901-M5 | packages/engine/src/plugin/registry.ts | a waiting run's item offered an action declared `offeredOnWaits: false` | `plugin registry > an action declared off waits is left out of a waiting run's item and kept by a standing item that names it` |
| T-0905-M2 | packages/engine/src/plugin/sqlite-store.ts | a later put left a changed `title` out of the change it recorded in history | `2 000 random operations rebuild from history every time` (`packages/dev/test/heavy/replay.test.ts`) |
| T-0898-M15 | packages/engine/src/plugin/registry.ts | a command was not told which agents are loaded | `a model is checked when it is set (ADR 0030 D10) > a proposed add or edit with a model the agent does not offer is refused and proposes nothing` (`packages/bot/test/routine-agent.test.ts`) |
| T-0898-M19 | packages/engine/src/plugin/registry.ts | a command was given no reader that waits for a model list | `a model list that is only there after a wait (ADR 0030 D10) > is waited for by a proposal, which refuses a model it lacks` (`packages/bot/test/routine-agent.test.ts`) |
| T-0898-M20 | packages/engine/src/plugin/registry.ts | an action was given no reader that waits for a model list | `a model list that is only there after a wait (ADR 0030 D10) > is waited for by the owner's add and edit` (`packages/bot/test/routine-agent.test.ts`) |
| T-0903-M10 | packages/engine/src/plugin/registry.ts | an action's `signedIn` dropped the request for a fresh answer | `the claude sign-in item > done asks claude again past the kept answer, and the item goes once it is signed in` (`packages/bot/test/claude-sign-in.test.ts`) |

| T-0895-M4 | packages/engine/src/plugin/object-facts.ts | a field set to undefined was not recorded as removed (the old code) | `a flow hold that cleared leaves no waiting note in the rebuilt history` (`packages/dev/test/heavy/replay.test.ts`), `object facts hold changes > a field set to undefined is recorded as removed (sqlite)` |
| T-0895-M5 | packages/engine/src/plugin/validate.ts | a command's `agentMayRun` of any type was accepted | `plugin registry validation > rejects a command agentMayRun that is not a boolean or a function` |

| T-0906-M1 | packages/engine/src/http/server.ts | `/v1/act` did not pass `startedIn` to the action | `the folder the person started operad in > rides on a new chat's first message and on a later message of the same session` (`packages/bot/test/started-in.test.ts`) |
| T-0906-M2 | packages/engine/src/http/server.ts | a relative `startedIn` was accepted | `the folder the person started operad in > must be an absolute path` (`packages/bot/test/started-in.test.ts`) |
| T-0909-M5 | packages/engine/src/plugin/registry.ts | a `noGrant` function counted as true whatever the arguments | `the command tool > keeps a repository the owner did not let it remove` |

## T-0890 — a bot proposes plugin switches and settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M1 | packages/engine/src/views/settings.ts | a setting's name and new value were no longer read for access, grant or secret words | `a bot proposes a plugin's setting > a setting that says who or what may be reached, or holds a secret, is refused` |
| T-0890-M2 | packages/engine/src/views/settings.ts | a `personOnly` mark on a setting above the named one was ignored | `a bot proposes a plugin's setting > a setting that says who or what may be reached, or holds a secret, is refused` |
| T-0890-M3 | packages/engine/src/views/settings.ts | a proposed value was not checked against the schema | `a bot proposes a plugin's setting > a value the schema refuses, an unknown setting and an unloaded plugin are refused when proposed` |
| T-0890-M4 | packages/engine/src/views/settings.ts | approving wrote over a setting that had changed since the proposal | `a bot proposes a plugin's setting > approving is refused when the setting changed after it was proposed` |
| T-0890-M5 | packages/engine/src/plugin/registry.ts | a plugin that is on and set up could be proposed on again | `a bot proposes turning a plugin on or off > a change that changes nothing, an unknown plugin and a chat's own plugins are refused` |
| T-0890-M6 | packages/engine/src/plugin/registry.ts | a switch did not name the plugins turned on with it | `a bot proposes turning a plugin on or off > the review names the plugins that are turned on with it` |

## T-0890 — review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M19 | packages/engine/src/plugin/registry.ts | a process without a plugin switch, such as an agent's tools server, answered an approval as switched instead of refusing it | `a plugin change a bot's chat proposes > an agent the owner lets approve switches no plugin from its tools process` |

## T-0918

| id | file | mutation | failing test |
|---|---|---|---|
| T-0918-M1 | packages/engine/src/views/presentation.ts | a plugin's own running flag was dropped from a list row | `the running view names the object and times the step > a plugin's own running flag marks a row running although no run is on the object` (`packages/engine/test/views/running.test.ts`) |
| T-0918-M2 | packages/engine/src/views/presentation.ts | a plugin's own running flag was dropped from a page row | `the running view names the object and times the step > a plugin's own running flag marks a row running although no run is on the object` (`packages/engine/test/views/running.test.ts`) |
| T-0918-M3 | packages/engine/src/views/presentation.ts | a change did not announce the other objects its view names | `the running view names the object and times the step > a change of one object announces the other object its view names` (`packages/engine/test/views/running.test.ts`) |
| T-0918-M4 | packages/engine/src/plugin/validate.ts | a view's `growthObjects` of any type was accepted | `plugin registry validation > rejects a views growthObjects that is not a function` (`packages/engine/test/plugin/validate.test.ts`) |

## T-0921 — serve CPU reads the same history again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0921-M1 | packages/engine/src/views/running.ts | the running view reset its kept read to sequence 0 on every call, so it read the whole run history again | `a view of an active run reads its history once > a repeated running view reads no facts, and a new fact costs only itself` |
| T-0921-M2 | packages/engine/src/runner/limits.ts | the limit scan reset its kept read to sequence 0 on every call, so a grant pass read every active run's whole history again | `a view of an active run reads its history once > a repeated limit scan reads no facts, and a new fact costs only itself` |
| T-0921-M3 | packages/engine/src/runner/ask.ts | the question scan reset its kept read to sequence 0 on every call, so the pending view read every running run's whole history again | `a view of an active run reads its history once > a repeated question scan reads no facts, and a new fact costs only itself` |

## T-0921 — rework 1: run listing and snapshots follow history

| id | file | mutation | failing test |
|---|---|---|---|
| T-0921-M4 | packages/engine/src/log/sqlite.ts | the active run list kept the parameter that made SQLite unable to use the active partial index, so it scanned every run | `the active run list and change snapshot read indexes, not every run` |
| T-0921-M5 | packages/engine/src/log/sqlite.ts | a change snapshot read every run again instead of only the active runs and the rows newer than the last snapshot | `the active run list and change snapshot read indexes, not every run` |

## T-0915 — the Windows process layer, part 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0915-M1 | packages/engine/src/platform/job-object.ts | every signal ended the tree instead of only `SIGKILL` | `a Windows tree > SIGKILL ends its job; every other signal sends nothing and only reports liveness` |
| T-0915-M2 | packages/engine/src/platform/process-group.ts | a Windows stop sent `SIGTERM` instead of ending the job at once | `a Windows stop > ends the tree at once with SIGKILL, with no TERM and no grace` |
| T-0915-M3 | packages/engine/src/platform/step-reap.ts | `trackRoot` no longer remembered a Windows job tree for the step | `a Windows step > ends the jobs it started and logs their processes without a process table` |
| T-0915-M4 | packages/engine/src/platform/process-group.ts | `runLine` did not take the Windows launcher path | `a Windows tree > runLine's Windows branch starts the launcher and reads its control lines` |
| T-0915-M5 | packages/engine/src/platform/job-object.ts | a tree with no job was ended without `taskkill` | `a Windows tree > a tree with no job is ended with taskkill, and only by SIGKILL` |
| T-0915-M6 | packages/engine/src/platform/windows-run.ts | the launcher was started without the flags that keep it from reading the folder's `.env` and `bunfig.toml` | `a Windows launcher > does not read the folder's .env or bunfig.toml` |
| T-0915-M7 | packages/engine/src/platform/job-object.ts | the launcher registered a callback console handler instead of `SetConsoleCtrlHandler(NULL, TRUE)` and the signal listeners | `the console control handler > calls SetConsoleCtrlHandler with NULL, TRUE and registers the signal listeners` |
| T-0915-M8 | packages/engine/src/platform/windows-run.ts | a job that could not be made fell back to `taskkill` without saying so | `a Windows launcher > says once when the job cannot be made, and the fallback ends by pid` |
| T-0915-M9 | packages/engine/src/platform/process-group.ts | a launcher that could not join its job said nothing to the owner | `a Windows launcher > says once when the launcher cannot join a job that exists` |
| T-0915-M10 | packages/engine/src/platform/windows-run.ts | Git's `sh` was looked up as a bare name instead of from the installed git | `Git for Windows' sh > is resolved from the installed git, not a bare name on PATH` |
| T-0915-M11 | packages/engine/src/platform/windows-launcher.ts | the program started before the launcher joined its job | `a Windows launcher > joins the job before it starts anything, and reports a join failure` |
| T-0915-M12 | packages/engine/src/platform/windows-launcher.ts | a launcher with no job did not watch its owner | `a Windows launcher > watches its owner and ends its own tree when the owner is gone` |
| T-0915-M13 | packages/engine/src/platform/step-reap.ts | `reapStale` read the process table on Windows | `a Windows step > serve start looks for nothing on Windows` |
| T-0915-M14 | packages/engine/src/platform/windows-run.ts | a plain launcher's join failure was not turned into the owner's notice | `a Windows launcher > says once when a plain launcher cannot join a job, without writing to the server's stderr` |
| T-0915-M15 | packages/engine/src/platform/windows-launcher.ts | a plain launcher wrote its join failure to the control pipe (the server's stderr) instead of its notice file | `a Windows launcher > writes a plain join failure to its notice file, not the control pipe` |
## T-0927 — review findings of the serve CPU work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0927-M1 | packages/engine/src/runner/ask.ts | kept questions of a run that left the active list were not dropped, so a long-lived serve kept every scanned run's questions | `a run that is no longer active keeps no questions` (`packages/engine/test/views/pending-reads.test.ts`) |
| T-0927-M2 | packages/engine/src/views/pending.ts | a question scan was given the run list's older last sequence instead of the state just read, so a warm scan missed a newer question | `a question newer than the run list is one pending item` (`packages/engine/test/views/pending-reads.test.ts`) |
| T-0927-M3 | packages/engine/src/views/running.ts | the queued places came from a newer run snapshot than the steps, so one item could pair a stale step with a newer queue | `a view of an active run reads its history once > one run snapshot names both the step and the queued place` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M4 | packages/engine/src/views/running.ts | a kept read of a run the active list no longer named was kept, so a long-lived serve kept every run it read | `a view of an active run reads its history once > a kept read is dropped when its run leaves the active list` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M5 | packages/engine/src/runner/limits.ts | a kept limit scan of a run the active list no longer named was kept | `a view of an active run reads its history once > a kept limit scan is dropped when its run leaves the active list` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M6 | packages/engine/src/views/running.ts | a second read of one run no longer waited for the read in flight, so both read the whole history | `a view of an active run reads its history once > two views that start together read the history once` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M7 | packages/engine/src/runner/limits.ts | a second limit scan no longer waited for the scan in flight, so both read the whole history | `a view of an active run reads its history once > two limit scans that start together read the history once` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M8 | packages/engine/src/runner/ask.ts | a second question scan no longer waited for the scan in flight, so both read the whole history | `a view of an active run reads its history once > two question scans that start together read the history once` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M10 | packages/engine/src/log/sqlite.ts | the snapshot read its active runs and its new rows as two statements, so a run inserted between them was new in one and missing from the other | `a run inserted while a snapshot is taken is in both halves` (`packages/engine/test/heavy/sqlite.test.ts`) |
| T-0927-M11 | packages/engine/src/log/sqlite.ts | a snapshot no longer reported an active run that disappeared | `a run ended between two snapshots is reported ended` (`packages/engine/test/heavy/sqlite.test.ts`) |
| T-0927-M12 | packages/engine/src/log/sqlite.ts | a snapshot no longer reported a run whose row appeared and ended between two snapshots | `a run started and ended between two snapshots is reported` (`packages/engine/test/heavy/sqlite.test.ts`) |
| T-0927-M13 | packages/engine/src/views/presentation.ts | a view's run times listed every run again instead of reading the run it named | `a view's run times read only the run it names > the run times do not list every run` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M14 | packages/engine/src/views/presentation.ts | the run times of one run were read again on the second ask instead of kept for the view context | `a view's run times read only the run it names > the run times do not list every run` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M15 | packages/engine/src/views/running.ts | a kept run read passed the run list's snapshot, so a later step_slot paired a queued entry with a running step time | `a view of an active run reads its history once > a queued step and its step time come from one snapshot` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M16 | packages/engine/src/runner/limits.ts | a limit scan passed the run list's snapshot, so a queue from a newer fact was paired with the older step | `a view of an active run reads its history once > a queue newer than the run list is not paired with an older step` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M17 | packages/engine/src/runner/limits.ts | a scan that was already past the run list returned its newer queue instead of cutting entries to the run list's last sequence | `a view of an active run reads its history once > a kept scan already past the run list does not add a queue` (`packages/engine/test/views/running.test.ts`) |
| T-0927-M18 | packages/engine/src/runner/ask.ts | a question scan that was already past its target returned the newer question instead of cutting questions to the target's sequence | `a question newer than the scan's target is left out` (`packages/engine/test/views/pending-reads.test.ts`) |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0901-M11 | packages/engine/src/plugin/validate.ts | an action's `offeredOnWaits` of any type was accepted | `plugin registry > an action declared off waits is left out of a waiting run's item and kept by a standing item that names it` |
| T-0925-M1 | packages/engine/src/plugin/registry.ts | a nested step did not inherit the caller's `forms` flag | `passes the caller's forms flag to a nested step` |
| T-0925-M2 | packages/engine/src/views/settings.ts | only the proposed value was checked for a person-only name, not the stored one | `a stored object that holds such a name cannot be removed or replaced either` (`packages/bot/test/plugin-proposals.test.ts`) |
| T-0925-M3 | packages/engine/src/views/settings.ts | `tokens` was not a person-only word | `a setting that says who or what may be reached, or holds a secret, is refused` (`packages/bot/test/plugin-proposals.test.ts`) |
## T-0916 — the Windows process layer, part 2

| id | file | mutation | failing test |
|---|---|---|---|
| T-0916-M1 | packages/engine/src/platform/command-program.ts | a Windows name with no extension was not tried with `PATHEXT`, so a path written with `\` did not find its `.EXE` | `finding a command > a Windows path may use a backslash and gets PATHEXT when it has no extension` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0916-M2 | packages/engine/src/platform/command-program.ts | a `.cmd` shim was returned as the program instead of the script entry it names | `finding a command > an npm .cmd shim is followed to the script entry it starts, never run itself` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0916-M3 | packages/engine/src/platform/kept-workers.ts | a kept worker's job name kept only the first character of its token | `a kept worker's job > is named from its token and joined before the first reply starts` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0916-M4 | packages/engine/src/platform/kept-workers.ts | a Windows stop removed the record instead of opening the job named from its token and ending it | `a kept worker's job > a stop finds the job by its token and ends the tree without a pid or a command line` (`packages/engine/test/platform/windows-job.test.ts`) |

## T-0916 — rework 4: a shim's text names a script before an interpreter

| id | file | mutation | failing test |
|---|---|---|---|
| T-0916-M15 | packages/engine/src/platform/command-program.ts | a shim that names an interpreter and a script chose the native interpreter first, starting it without the script | `finding a command > a shim's text resolves a script entry with the interpreter before it` (`packages/engine/test/platform/command-program.test.ts`) |

## T-0916 — rework 5: a shim's interpreter must exist

| id | file | mutation | failing test |
|---|---|---|---|
| T-0916-M16 | packages/engine/src/platform/command-program.ts | a shim's `%dp0%\node.exe` interpreter was used without checking that the file exists, so a standard npm shim started a missing node | `finding a command > a shim's node.exe is used only when that file exists` (`packages/engine/test/platform/command-program.test.ts`) |


## T-0926 — a hidden file is not code a serve watches

| id | file | mutation | failing test |
|---|---|---|---|
| T-0926-M1 | packages/engine/src/loop/code-watch.ts | `isCodeFile` counted a hidden file such as `.page.md.<pid>` as code, so a page packed through a temporary name looked like a code change | `a hidden temporary file beside a page is not code; a .ts change still is` (`packages/engine/test/loop/code-watch.test.ts`) |

## T-0917 — the Windows process layer, part 3

| id | file | mutation | failing test |
|---|---|---|---|
| T-0917-M1 | packages/engine/src/platform/serve-presence.ts | a stop request named no pid, so neither a serve nor its supervisor could see it | `the stop request file > is written whole and names each pid once, in order` (`packages/engine/test/platform/serve-presence.test.ts`) |
| T-0917-M2 | packages/engine/src/platform/pty.ts | a Windows terminal's ended program closed its job even when a process it started was still running | `a terminal on Windows > the program's exit leaves the job and what it started running` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0917-M3 | packages/engine/src/platform/folder-holds.ts | a hold that named a job did not open and end it | `a hold on Windows names the tree's job > a release opens the job by name, ends it and drops the hold` (`packages/engine/test/platform/folder-holds.test.ts`) |
| T-0917-M4 | packages/engine/src/platform/detached.ts | a process that must outlive its starter was not detached and hidden on Windows | `a process that outlives its starter > is detached and has no console window on Windows only` (`packages/engine/test/platform/detached.test.ts`) |
| T-0917-M5 | packages/engine/src/platform/job-object.ts | `endJobByName` waited for the job to end without terminating it | `a hold on Windows names the tree's job > a release opens the job by name, ends it and drops the hold` (`packages/engine/test/platform/folder-holds.test.ts`) |
| T-0917-M6 | packages/engine/src/platform/job-object.ts | a plain launcher left the inherited ignore-Ctrl+C attribute on its program | `the console control handler > a plain launcher stops ignoring the console before it starts its program` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0917-M7 | packages/engine/src/platform/detached.ts | a program below a detached process was not hidden on Windows | `a process that outlives its starter > a program below a detached process opens no window on Windows` (`packages/engine/test/platform/detached.test.ts`) |
| T-0917-M8 | packages/engine/src/loop/serve.ts | `beforeRelease` ran after the home lock was released, so a reload supervisor was named too late | `serve loop > beforeRelease runs before the home lock is released` (`packages/engine/test/heavy/serve.test.ts`) |
| T-0917-M9 | packages/engine/src/platform/detached.ts | a detached start skipped the synchronous check, so a missing command failed as an unhandled error event | `a process that outlives its starter > a command or directory that is gone fails the start synchronously` (`packages/engine/test/platform/detached.test.ts`) |
| T-0917-M10 | packages/engine/src/platform/detached.ts | the `error` listener that keeps an asynchronous start failure from ending the starter was removed | `a process that outlives its starter > an asynchronous start failure is handled instead of ending the starter` (`packages/engine/test/platform/detached.test.ts`) |
| T-0917-M11 | packages/engine/src/platform/pty.ts | a Windows terminal ran a POSIX shell name as given instead of through the found Git `sh` | `a terminal on Windows > a POSIX shell name runs through the resolved Git shell` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0917-M12 | packages/engine/src/platform/windows-run.ts | a POSIX shell name with no resolved Git sh dropped the program instead of leaving argv unchanged | `Git for Windows' sh > a terminal's POSIX shell name is run through that sh` (`packages/engine/test/platform/windows-job.test.ts`) |

## T-0938 — an idle serve does not scan every object

| id | file | mutation | failing test |
|---|---|---|---|
| T-0938-M1 | packages/engine/src/plugin/sqlite-store.ts | `objects_meta` indexed only `(type, id)`, so the list query had to read the table row for `version`, `cause` and `at` instead of a covering index | `object metadata > the list query is planned from the covering index` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0938-M2 | packages/engine/src/plugin/sqlite-store.ts | the plugin store opened without `setPageCache`, leaving SQLite's default 2 MiB page cache | `the store's own connection has the platform busy timeout, page cache and WAL` (`packages/engine/test/heavy/sqlite-store-open.test.ts`) |
| T-0938-M3 | packages/engine/src/plugin/sqlite-store.ts | `list` cleared its metadata cache on every call, so an idle pass scanned every object again | `object metadata > an idle list does not scan the object table again` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`), `an idle tick of the dev plugin issues no object list scan` (`packages/dev/test/heavy/idle-tick.test.ts`) |
## T-0929 — follow-ups of the Windows server review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0929-M1 | packages/engine/src/platform/process-group.ts | a Windows stop returned at once when the launcher exited, leaving what its job still held | `a launcher that exited on its own still has its job ended` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M2 | packages/engine/src/platform/step-reap.ts | a step's tree was looked up by launcher pid only, so a reused pid ended another step's tree | `a reused launcher pid does not end another step's tree` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M3 | packages/engine/src/platform/job-object.ts | `readJobMembers` gave up on `ERROR_MORE_DATA` instead of growing the buffer | `a job with more members than the first buffer is read whole` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M4 | packages/engine/src/platform/job-object.ts | `killWindowsTree` ignored `launcherLive`, so an exited launcher's reused pid was taskkilled | `an exited launcher's reused pid is not taskkilled` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M5 | packages/engine/src/platform/windows-run.ts | the launcher notice was read but never warned about | `says once when a plain launcher cannot join a job, without writing to the server's stderr` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M6 | packages/engine/src/platform/windows-launcher.ts | the launcher's entry point no longer ignored console events | `the launcher's entry point ignores console events and reports a join failure` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M7 | packages/engine/src/platform/windows-launcher.ts | the launcher's entry point dropped its watch wiring | `the launcher's entry point ignores console events and reports a join failure` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M8 | packages/engine/src/platform/windows-launcher.ts | a plain launcher skipped restoring the console before it started its program | `a plain launcher restores the console before it starts its program` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M9 | packages/engine/src/platform/job-object.ts | `ignoreConsoleEvents` listened for the console's close again, which keeps a closing console alive | `calls SetConsoleCtrlHandler with NULL, TRUE and registers the signal listeners` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0929-M10 | packages/engine/src/platform/command-program.ts | a script run by Bun got none of the flags that stop it reading the folder's environment | `a script given as a path runs on Bun on Windows` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0929-M11 | packages/engine/src/platform/command-program.ts | a shim's `%VAR%` was deleted instead of read from the environment | `a shim's variables come from the environment it runs in` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0929-M12 | packages/engine/src/platform/command-program.ts | variable names were matched without case off Windows too | `the PATH variable is matched without case on Windows only` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0929-M13 | packages/engine/src/platform/detached.ts | an asynchronous start failure was swallowed instead of reported | `an asynchronous start failure is handled and reported instead of ending the starter` (`packages/engine/test/platform/detached.test.ts`) |
| T-0929-M14 | packages/engine/src/platform/folder-holds.ts | a job hold was marked released after the job ended, so an owner's drop could be written back | `the hold is released before the job ends, so the owner's drop is not undone` (`packages/engine/test/platform/folder-holds.test.ts`) |
| T-0929-M15 | packages/engine/src/platform/pty.ts | a Windows terminal no longer set `CHERE_INVOKING`, so Git's login shell can move to HOME | `the terminal's environment keeps Git's login shell in its folder` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M16 | packages/engine/src/platform/pty.ts | the terminal call site dropped the `findGitShell` fallback | `a POSIX shell name finds Git's shell when none was given` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M17 | packages/engine/src/platform/pty.ts | a Windows terminal never watched for a launcher that could not join | `says once when the launcher cannot join the job, before the program ends` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M18 | packages/engine/src/platform/pty.ts | a launcher outside its terminal's job was not taskkilled when the terminal closed | `a launcher outside its job is found by taskkill when the terminal closes` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M19 | packages/engine/src/platform/serve-presence.ts | a removed request left the last signature, so a reissued request with the same pids was ignored | `a fallback read sees a request the watch missed, and a reissued one` (`packages/engine/test/platform/serve-presence.test.ts`) |
| T-0929-M25 | packages/engine/src/platform/command-program.ts | a shim that names Bun itself was not recognized as running on Bun | `a shim that names Bun itself gets the flags node files need` (`packages/engine/test/platform/command-program.test.ts`) |
| T-0929-M31 | packages/engine/src/platform/serve-presence.ts | the request watcher had no fallback timer, so a stop whose directory event was missed was never read | `a fallback read sees a request the watch missed, and a reissued one` (`packages/engine/test/platform/serve-presence.test.ts`) |
| T-0929-M32 | packages/engine/src/platform/pty.ts | a Windows terminal no longer set `OPERAD_PTY` to its marker | `the terminal's environment keeps Git's login shell in its folder` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M33 | packages/engine/src/platform/pty.ts | the terminal's close taskkilled an exited launcher's reused pid | `an exited launcher's reused pid is not taskkilled when the terminal closes` (`packages/engine/test/platform/pty-windows.test.ts`) |
| T-0929-M34 | packages/engine/src/platform/pty.ts | a Windows terminal tracked its step before its tree was remembered, so the step never swept it | `a step's terminal tree is swept when the step ends` (`packages/engine/test/platform/pty-windows.test.ts`) |

## T-0919 — tests remove the temporary folders they make

| id | file | mutation | failing test |
|---|---|---|---|
| T-0919-M1 | packages/engine/src/testing/fs.ts | `tempRootSync` made a directory but did not register it for `cleanupTempRoots` | `the testing helpers' temporary directories > tempRootSync registers its directory for cleanupTempRoots` (`packages/engine/test/testing-temp-roots.test.ts`) |
| T-0919-M2 | packages/engine/src/testing/world.ts | `cleanup` closed the worlds but kept the default memory store's directory | `the testing helpers' temporary directories > cleanup removes the directory a memory store's step logs go in` (`packages/engine/test/testing-temp-roots.test.ts`) |
| T-0919-M7 | packages/engine/src/platform/windows-run.ts | `startWindowsProgram` removed its launcher directory only on the child's `close` event, so a launcher that exited while its stdio stayed open kept the directory | `a Windows launcher > removes the launcher's directory when the launcher exits, not only on close` (`packages/engine/test/platform/windows-job.test.ts`) |
| T-0919-M9 | packages/harness/pi/src/worker.ts | `settleRuntimeCredentials` stopped awaiting the credential store's `settled()` promise | `the worker waits for pi's pending credential write` (`packages/harness/pi/test/heavy/model-choice.test.ts`) |
| T-0919-M10 | packages/harness/pi/src/worker.ts | `settleRuntimeCredentials` did not await `settleCredentialWrites()` | `the worker waits for pi's pending credential write` (`packages/harness/pi/test/heavy/model-choice.test.ts`) |
| T-0919-M11 | packages/harness/pi/src/worker.ts | `runWorker` no longer awaited an async `registerProviders`, so the provider refresh's auth read could outlive the run | `model-choice.test.ts` leaves its temporary root under `scripts/run-tests.sh` (60 isolated runs leave none) |
| T-0919-M12 | packages/harness/pi/src/worker.ts | `runWorker` no longer awaited `settleRuntimeCredentials(runtime)`, so it returned before a pending credential write and its test hangs until the test timeout. Replaces T-0919-M9, T-0919-M10 and T-0919-M11. | `the worker waits for pi's pending credential write` (`packages/harness/pi/test/heavy/model-choice.test.ts`) |
| T-0919-M13 | packages/harness/pi/src/worker.ts | the fallback in `settleRuntimeCredentials` no longer awaited `credentials.settled()`, so a runtime without `settleCredentialWrites` could return first | `the credential fallback waits for settled()` (`packages/harness/pi/test/heavy/model-choice.test.ts`) |
| T-0919-M14 | packages/harness/pi/src/worker.ts | `runWorker` no longer awaited an async `registerProviders`, so the provider hook was still waiting when the run went on. Replaces T-0919-M11. | `runWorker waits for an async provider hook before it goes on` (`packages/harness/pi/test/heavy/model-choice.test.ts`) |
| T-0937-M1 | packages/engine/src/testing/fs.ts | `endEnvCarriers` returned without killing the processes it listed | `the testing helpers' temporary directories > endEnvCarriers ends a process in a group of its own before it returns` (`packages/engine/test/testing-temp-roots.test.ts`) |

## FACTS — step 1: a put writes facts with its change

| id | file | mutation | failing test |
|---|---|---|---|
| FACTS-M1 | packages/engine/src/plugin/sqlite-store.ts | a put's own facts were inserted in a second transaction after the object and its change committed | `facts written with a put > a fact that fails to store rolls back the object and its change (sqlite)` (`packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M2 | packages/engine/src/plugin/store.ts | the in-process store dropped the facts a put returned | `facts written with a put > follow the change in order, with the put's object and cause (memory)` (`packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M3 | packages/engine/src/plugin/sqlite-store.ts | `append` accepted a type with the store's `object.` prefix | `facts written with a put > append refuses a type the store keeps for put facts (sqlite)` (`packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M4 | packages/engine/src/views/presentation.ts | an object's history listed the facts written with a put as changes of their own | `facts written with a put > an object's history leaves out the facts written with a put` (`packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M5 | packages/engine/src/plugin/object-facts.ts | a put fact's type was not checked against the `object.` prefix and the change fact's type | `facts written with a put > a fact type outside the store's prefix is refused and writes nothing` (memory and sqlite, `packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M20 | packages/engine/src/plugin/object-facts.ts | a field that is an object in both versions was recorded whole, not by its changed keys | `a change fact > a one-value change inside a field records that value alone` (`packages/engine/test/plugin/object-facts.test.ts`) |
| FACTS-M21 | packages/engine/src/plugin/object-facts.ts | a key over 1 KB one level down was recorded with its content | `a change fact > a value over 1 KB is recorded by name only, at the top or one level down` (`packages/engine/test/plugin/object-facts.test.ts`) |
| FACTS-M22 | packages/engine/src/plugin/object-facts.ts | a large new object was recorded by name only, losing its small keys | `a change fact > a large new object keeps its small keys` (`packages/engine/test/plugin/object-facts.test.ts`) |
| FACTS-M23 | packages/engine/src/plugin/object-facts.ts | applying a change one level down changed the previous version's field in place | `a change fact > applying a change one level down leaves the previous value alone` (`packages/engine/test/plugin/object-facts.test.ts`) |
| FACTS-M24 | packages/engine/src/plugin/put-facts.ts | a put fact was stored without `change`, the sequence of its change fact | `facts written with a put > follow the change in order, with the put's object and cause` (memory and sqlite, `packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M25 | packages/engine/src/plugin/store-migration.ts | an older store was migrated without its copy to `plugins.sqlite.v2-backup` | `migrating a version 2 store > opening copies the store aside, says where, and waits for the type to be declared` (`packages/engine/test/heavy/store-migration.test.ts`) |
| FACTS-M26 | packages/engine/src/plugin/store-migration.ts | migrating a declared type wrote none of the type's own facts | `migrating a version 2 store > declaring the type rewrites its changes small and writes its facts, each at its change` (`packages/engine/test/heavy/store-migration.test.ts`) |
| FACTS-M27 | packages/engine/src/plugin/store-migration.ts | migrating a type kept the put facts written before, next to the ones it writes | `the sections that read a task's history > a version 2 task with content facts from step 1 on every write renders the same after its migration` (`packages/dev/test/heavy/content-facts-readers.test.ts`) |
| FACTS-M28 | packages/engine/src/plugin/sqlite-store.ts | a put of a type still waiting for its migration wrote small changes, losing what the migration needs | `migrating a version 2 store > opening copies the store aside, says where, and waits for the type to be declared` (`packages/engine/test/heavy/store-migration.test.ts`) |
| FACTS-M29 | packages/engine/src/plugin/sqlite-store.ts | the refusal of a newer store no longer said to upgrade operad | `store lifecycle and concurrency > a store with a newer schema_version is refused` (`packages/engine/test/heavy/object-store.test.ts`) |
| FACTS-M30 | packages/engine/src/plugin/store-migration.ts | the move to schema version 3 ran outside one transaction | `migrating a version 2 store > a failure while migrating the store leaves version 2 as it was` (`packages/engine/test/heavy/store-migration.test.ts`) |
| FACTS-M31 | packages/engine/src/plugin/registry.ts | the registry declared an object type without its `facts` | `facts written with a put > the registry gives the store each object type's declared facts` (`packages/engine/test/plugin/put-facts.test.ts`) |
| FACTS-M32 | packages/engine/src/plugin/validate.ts | an object type's `facts` was not checked to be a function | `facts written with a put > an object type's facts must be a function` (`packages/engine/test/plugin/put-facts.test.ts`) |

## T-0941 — follow-ups of the idle serve startup review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0941-M1 | packages/engine/src/plugin/sqlite-store.ts | `put` cleared its type's list cache only after the transaction, so a listener that listed inside it read the rows before the put | `object metadata > a listener that lists during a put sees that put` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0941-M2 | packages/engine/src/plugin/sqlite-store.ts | `put` did not clear the list cache after a transaction that rolled back, so rows cached inside it survived the rollback | `object metadata > a put that rolls back leaves no cached list behind` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0941-M3 | packages/engine/src/plugin/sqlite-store.ts | `put` no longer cleared its type's list scan, so a list after a write through the store read the old rows | `object metadata > a write through this store invalidates that type's list cache` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0941-M4 | packages/engine/src/plugin/sqlite-store.ts | `list` no longer compared `PRAGMA data_version`, so another connection's commit left its cached scan in place | `object metadata > another connection's commit invalidates the list cache` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0941-M5 | packages/engine/src/log/sqlite.ts | the log's `configure` no longer called `setPageCache`, leaving its connection at SQLite's default 2 MiB | `the store's own connection has the platform page cache` (`packages/engine/test/heavy/sqlite.test.ts`) |

## T-0944 — a serve pass reads only the open tasks and plans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0944-M1 | packages/engine/src/plugin/sqlite-store.ts | `list` matched the filter in JS over every object instead of reading the declared index | `listing through an index > a filter reads only the objects that match, however many others exist` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0944-M2 | packages/engine/src/plugin/sqlite-store.ts | an object's computed index value was read from its data instead of the declared `indexValues` function | `listing through an index > a declared value computed from other fields is indexed and moves with the object` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0944-M3 | packages/engine/src/plugin/sqlite-store.ts | opening a store without its object index kept the "built" marker, so the index was not built from its objects | `listing through an index > a store opened without its object index builds it from the objects once` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0944-M4 | packages/engine/src/plugin/sqlite-store.ts | a put no longer replaced the object's index rows | `object list > filters on an indexed field (sqlite)`, `> an indexed field change moves an object between filters (sqlite)` (`packages/engine/test/heavy/object-store.test.ts`) |
| T-0944-M12 | packages/engine/src/plugin/sqlite-store.ts | a put in a store that did not declare removed every computed index row the declaring process had written | `listing through an index > a store without a declaration keeps a computed index row on put` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0946-M12 | packages/engine/src/plugin/registry.ts | an agent step that cannot enforce a one-time permission was not exposed as a capability | `harness capabilities > an agent step that cannot enforce a one-time permission shows it as a capability` (`packages/engine/test/plugin/capabilities.test.ts`) |

## T-0943 — a long-lived store notices a newer schema

| id | file | mutation | failing test |
|---|---|---|---|
| T-0943-M1 | packages/engine/src/platform/sqlite-schema.ts | `SchemaVersionGuard` compared the version with `supported + 1`, so a newer schema written by another process was not refused | `store lifecycle and concurrency > a long-lived store refuses a newer schema another process migrated` (`packages/engine/test/heavy/object-store.test.ts`), `a long-lived log refuses a newer schema another connection wrote` (`packages/engine/test/heavy/sqlite.test.ts`) |
## T-0942 — a terminal child cannot exit before its spawn returns

| id | file | mutation | failing test |
|---|---|---|---|
| T-0942-M1 | packages/engine/src/platform/pty.ts | the start gate was removed, so `Bun.spawn` started the command itself again | `a command starts only after its terminal has been returned` (`packages/engine/test/platform/pty.test.ts`) |
| T-0942-M2 | packages/engine/src/platform/pty.ts | the version check was dropped, so a fixed macOS Bun still used the start gate | `a macOS Bun with the fix starts the command directly` (`packages/engine/test/platform/pty.test.ts`) |
| T-0942-M3 | packages/engine/src/platform/pty-start-gate.ts | the start gate no longer stopped when its parent was gone or its short limit passed, and kept its temporary directory | `a gate whose parent is killed removes itself instead of waiting for ever` (`packages/engine/test/platform/pty.test.ts`) |
| T-0942-M4 | packages/engine/src/platform/pty-start-gate.ts | `Bun.which` looked for a relative program from this process's directory instead of the terminal's | `a relative program is found in the terminal's directory` (`packages/engine/test/platform/pty.test.ts`) |

## T-0937 — corrections to T-0919's mutation rows

The fallback in T-0919-M9 is caught by `the credential fallback waits for settled()`, and
T-0919-M11 by `runWorker waits for an async provider hook before it goes on`, both in
`packages/harness/pi/test/heavy/model-choice.test.ts`.

## T-0942 — note on the moved gate

T-0942-M2's version check now sits in `packages/engine/src/platform/pty-start-gate.ts`; the same test still fails.

## T-0948 — the serve startup follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0948-M1 | packages/engine/src/plugin/sqlite-store.ts | a put in a store without the declaration dropped the type's index marker again | `listing through an index > a store without a declaration keeps the built marker and only refreshes what it changed` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0948-M2 | packages/engine/src/plugin/sqlite-store.ts | a declaring store did not refresh the objects a non-declaring store marked stale | `listing through an index > a store without a declaration keeps the built marker and only refreshes what it changed` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0948-M3 | packages/engine/src/plugin/sqlite-store.ts | follow polling did not re-check the schema guard | `store lifecycle and concurrency > a long-lived subscription refuses a newer schema another process wrote` (`packages/engine/test/heavy/object-store.test.ts`) |
| T-0948-M4 | packages/engine/src/plugin/sqlite-store.ts | the older-build test hook ran the current v3 migration for any supported version | `store lifecycle and concurrency > the older-build test hook does not run the current migration` (`packages/engine/test/heavy/object-store.test.ts`) |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/engine/src/plugin/registry.ts | the plugin's guide title was not exposed to a client | `a plugin with a guide is marked on its row, and its setup says what is missing` |
| T-0952-M2 | packages/engine/src/plugin/registry.ts | `agentMayRun` was not consulted for a lead's call | `the command tool > keeps a repository the owner did not let it remove` |

The T-0909-M5 row above is part of this file at the check base; rows are append-only, so it stays. T-0952-M2 names the mutation that test catches.

## T-0954 — a cancelled proposed task leaves pending

| id | file | mutation | failing test |
|---|---|---|---|
| T-0954-M1 | packages/engine/src/plugin/sqlite-store.ts | the objects update trigger no longer marked the object's index stale, so a write from a store opened before the index left its old index rows in place | `a proposed task is pending > a task cancelled by a store opened before the index leaves pending on the next read` (`packages/dev/test/heavy/proposed-pending.test.ts`), `listing through an index > a write that skips the index marks its object for the next list` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |

## T-0955 — cancelled task pending follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0955-M1 | packages/engine/src/plugin/sqlite-store.ts | the stale triggers dropped the condition that the write indexed the row, so every declared put marked its own object and then took the mark back | `listing through an index > a declared put writes no stale mark for the store to take back`, and `listing through an index > a store kept without the indexed version column gains it and the new triggers` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |
| T-0955-M2 | packages/engine/src/plugin/sqlite-store.ts | a store whose triggers predate the indexed version column kept them instead of gaining the column and the new triggers | `listing through an index > a store kept without the indexed version column gains it and the new triggers` (`packages/engine/test/plugin/sqlite-list-reads.test.ts`) |

## T-0956 — an undeclared type is type-not-loaded

| id | file | mutation | failing test |
|---|---|---|---|
| T-0956-M1 | packages/engine/src/views/presentation.ts | the filtered list checked the filters before whether any loaded plugin shows the type, so an undeclared type still answered `filter` | `a type no loaded plugin shows is type-not-loaded, and names an offered plugin` (`packages/engine/test/heavy/filters.test.ts`) |

## T-0964 — a repo filter for the Claude Code channel

| id | file | mutation | failing test |
|---|---|---|---|
| T-0964-M9 | packages/engine/src/config/config.ts | a channel's repo list was read as an empty list | `operad config > reads mcp.channel and keeps it when written` (`packages/engine/test/config.test.ts`) |
| T-0964-M10 | packages/engine/src/views/presentation.ts | `scopeOf` returned no namespace, so a channel could not see an object's repository | `a view can read an object row's scope > scopeOf reads it without adding it to the object a get returns` (`packages/engine/test/views/get-scope.test.ts`) |

## T-0965 — follow-ups of the channel's repo filter

| id | file | mutation | failing test |
|---|---|---|---|
| T-0965-M1 | packages/engine/src/config/config.ts | a repo name was checked with `trim()` but stored with its surrounding spaces | `operad config > trims the names in mcp.channel.repos` (`packages/engine/test/config.test.ts`) |

## T-0966 — one default wall and stall time for every harness

| id | file | mutation | failing test |
|---|---|---|---|
| T-0966-M1 | packages/engine/src/plugin/harness.ts | `DEFAULT_AGENT_WALL_TIME_SECS` was 300 again instead of 3600 | `radian/agent over ACP > with no wallTimeSecs the step uses the shared one-hour wall and the longer step timeout` (`packages/harness/radian/test/heavy/plugin.test.ts`) |

## T-0973 — a section id without regard to case

| id | file | mutation | failing test |
|---|---|---|---|
| T-0973-M2 | packages/engine/src/views/presentation.ts | the section directory was searched by exact id again, so `MAIN` did not read `main` | `the name of a section > is matched without regard to case, and the plugin sees its own id` (`packages/engine/test/views/section-name.test.ts`) |

## T-0977 — an old section id reads another section

| id | file | mutation | failing test |
|---|---|---|---|
| T-0977-M1 | packages/engine/src/views/presentation.ts | an alias's cursor was ignored, so an old run link opened the first Runs page instead of its run | `the name of a section > an old id reads the section its type names, at the cursor it gives` (`packages/engine/test/views/section-name.test.ts`) |
| T-0977-M2 | packages/engine/src/views/presentation.ts | an alias kept the `after` mark made for the old section, so the target refused it | `the name of a section > an alias drops an after mark made for the old section` (`packages/engine/test/views/section-name.test.ts`) |
| T-0977-M3 | packages/engine/src/plugin/validate.ts | a views `sectionAlias` that was not a function was accepted | `plugin registry validation > rejects a views sectionAlias that is not a function` (`packages/engine/test/plugin/validate.test.ts`) |
## T-0976 — a grant to answer a worker's open question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0976-M1 | packages/engine/src/config/config.ts | `mcp.answers` was read as the default empty list, so the owner's grant was lost | `operad config > reads mcp actions and applies their defaults` (`packages/engine/test/config.test.ts`) |
## T-0978 — an exact section and one usage split

| id | file | mutation | failing test |
|---|---|---|---|
| T-0978-M1 | packages/engine/src/views/presentation.ts | a section id was matched only without regard to case, so the second of two ids differing only in case could not be read | `the name of a section > an exact id wins when two sections differ only in case` (`packages/engine/test/views/section-name.test.ts`) |
| T-0978-M2 | packages/engine/src/plugin/commands.ts | the usage split ignored parentheses, so a separator inside them became a subcommand | `a usage is split at its top-level separators, never inside parentheses` (`packages/engine/test/plugin/command-usage.test.ts`) |
| T-0987-M1 | packages/engine/src/views/uploads.ts | a `.meta.json` beside a file gave its type whatever file it named | `a file's type is its own, not another file's metadata beside it` (`packages/chat/test/attach-command.test.ts`) |

## T-0993 — a type's prepare runs for that type

| id | file | mutation | failing test |
|---|---|---|---|
| T-0993-M8 | packages/engine/src/views/presentation.ts | a typed list ran every type's `prepare`, so reading another type read the usage providers | `a list of one type runs only that type's prepare, and a shared one once` (`packages/engine/test/views/prepare.test.ts`) |
| T-0993-M13 | packages/engine/src/views/presentation.ts | a typed get ran every type's `prepare`, so opening a typed object read the usage providers | `a typed get runs only that type's prepare` (`packages/engine/test/views/prepare.test.ts`) |

## T-1004 — a temporary root a file forgets

| id | file | mutation | failing test |
|---|---|---|---|
| T-1004-M10 | packages/engine/src/testing/fs.ts | `cleanupTempRoots` removed only the roots a test tracked, so a root its caller asked to clean itself outlived the file | `the testing helpers' temporary directories > cleanupTempRoots removes a root its caller did not track` (`packages/engine/test/testing-temp-roots.test.ts`) |
| T-1004-M11 | packages/engine/src/testing/fs.ts | `cleanupTempRoots` no longer removed a root a late child write recreated, so the root outlived the file | `the testing helpers' temporary directories > cleanupTempRoots removes a root a late write recreates` (`packages/engine/test/testing-temp-roots.test.ts`) |
