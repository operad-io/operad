# Mutation records — `dev`

Rows whose mutation broke code in `packages/dev/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

## TK0002 — reviewer fallback and retry

| id | file | mutation | failing test |
|---|---|---|---|
| TK0002-M1 | packages/dev/src/gate.ts | `failureOutcome` stopped treating a model error or HTTP 429 as unavailable | `dev/review fallback and retry > a 429 falls back once, and the round passes without a rework` |
| TK0002-M2 | packages/dev/src/gate.ts | a second timeout ended as `failed` instead of waiting for a person | `dev/review fallback and retry > a second timeout waits for a person with the note` |
| TK0002-M3 | packages/dev/src/gate.ts | an unavailable round counted itself as a finished review | `dev/review fallback and retry > no fallback and a 429 wait for retrySecs, then run the review only` |
| TK0002-M4 | packages/dev/src/gate.ts | a model run was not written to the task before the round continued | `dev/review crash recovery > a crash after the first run resumes the same round on the fallback` |
| TK0002-M5 | packages/dev/flows/dev.flow.ts | sent an unavailable review to the person wait instead of the retry wait | `the dev flow > loads with the gate and the rework edges` |
| TK0002-M6 | packages/dev/src/settings.ts | ignored `reviewer.retrySecs` and always used the 120-second default | `dev/review fallback and retry > a fallback that is also unavailable waits without a rework` |
| TK0002-M7 | packages/dev/src/gate.ts | let a retry after the wait choose the fallback again in the same round | `dev/review fallback and retry > a retry after the wait does not use the fallback a second time` |
| TK0002-M8 | packages/dev/src/gate.ts | removed the chunk bound from `runReviewDue`, so it asked for the whole remaining wait in one step | `dev/review fallback and retry > a retry longer than the step timeout waits in pieces and reruns only when due` |
| TK0002-M9 | packages/dev/src/gate.ts | stopped writing a reviewer's outcome beside the report, so a crash after the answer repeated the model run | `dev/review crash recovery > a crash after the first result reuses it instead of asking again` |
| TK0002-M10 | packages/dev/flows/dev.flow.ts | left `maxVisits` at the engine default, so a long review wait hit the visit limit | `the dev flow > a review wait longer than ten pieces keeps waiting` |
| TK0002-M11 | packages/dev/src/actions.ts | reverify kept the old round's `reviewRuns` and `reviewPending` | `dev/review hardening > reverify starts review round 1 again and asks the reviewer` |
| TK0002-M12 | packages/dev/src/gate.ts | treated any `429` in the stderr tail as unavailable | `dev/review hardening > a 429 only in a stderr line or a number is not unavailable` |
| TK0002-M13 | packages/dev/src/gate.ts | judged the harness outcome before reading the report, dropping a valid report from a failed exit | `dev/review hardening > a valid report from a reviewer that then failed (report-then-exit) is used and kept` |
| TK0002-M15 | packages/dev/src/gate.ts | removed the cap on unavailable waits (also T-0163-M1) | `dev/review hardening > an unavailable model waits at most MAX_REVIEW_WAITS times, across a restart` |
| TK0002-M16 | packages/dev/src/gate.ts | started a reviewer run that cannot end inside the step deadline | `dev/review hardening > runs that cannot fit in the step deadline are skipped and a person decides` |
| TK0002-M17 | packages/dev/src/actions.ts | offered merge, reject, rework and reverify during the review model wait | `dev:rework and dev:reverify > a review waiting for its model offers no merge, reject, rework or reverify` |
| TK0002-M18 | packages/dev/flows/dev.flow.ts | set the flow's visit bound to 10, below the review waits | `the dev flow > loads with the gate and the rework edges` |

## T-0019-http-api — rework 4: lead actions claim the version they were offered

| id | file | mutation | failing test |
|---|---|---|---|
| T-0019-http-api-M15 | packages/dev/src/actions.ts | claimed at the version read inside the action instead of the version the action was offered on, so two lead actions both won | `dev:rework and dev:reverify > an action offered a stale object loses even while the task still waits` |

## T-0020 — pairing, links and the notification hook

| id | file | mutation | failing test |
|---|---|---|---|
| TK0008-M16 | `packages/dev/src/steps.ts` | a worker model error went to a person instead of waiting | `dev/work > unavailable: a model error waits for the model instead of a person` |
| TK0008-M17 | `packages/dev/src/steps.ts` | removed the bound on work waits (also T-0148-M9, T-0102-M5, T-0167-M1) | `dev/work > unavailable: after the allowed waits the failure goes to a person` |

## T-0109 — stale install check

| id | file | mutation | failing test |
|---|---|---|---|
| T-0109-M4 | packages/dev/bunfig.toml | emptied the package's test preload | `scripts/check-install.ts > bun test run from a package directory stops on the same line` |

| id | file | mutation | failing test |
|---|---|---|---|
| TK0019-M1 | packages/dev/src/model.ts | stopped skipping headings inside a fenced block | `dev model > a fenced Rework heading is text, not a section` |
| TK0019-M2 | packages/dev/src/service.ts | took no repository lock, so two adds read the same next number | `dev plans and tasks > two task adds at once get distinct ids and lose nothing` |
| TK0019-M3 | packages/dev/src/service.ts | allowed a plan with no tasks to be confirmed | `dev plans and tasks > confirming a plan readies its proposed tasks; an empty plan is refused` |
| TK0019-M5 | packages/dev/src/service.ts | stopped collecting a running task's run id when a plan was cancelled | `dev plans and tasks > cancelling a plan cancels a running task and asks the kernel to cancel its run` |
| TK0019-M7 | packages/dev/src/commands.ts | looked a task up by its bare id instead of the repository's store key in `task edit`/`task update` | `operad with the dev plugin > task edit and update resolve the repository like every other command` |
| TK0019-M8 | packages/dev/src/service.ts | dropped the cancelled-plan recheck inside `addTask`'s lock | `dev checks inside the lock > task add rechecks that its plan is not cancelled` |
| TK0019-M9 | packages/dev/src/service.ts | dropped the open-task recheck inside `removeRepository`'s lock | `dev checks inside the lock > repo remove rechecks that no task is open` |
| TK0019-M10 | packages/dev/src/service.ts | let `repositoryOf` return a repository marked removed | `dev checks inside the lock > a write refuses a repository that was removed` |
| TK0019-M11 | packages/dev/src/model.ts | made `storeKey` return the bare id, so two repositories shared one key | `dev per-repository ids > two repositories may both hold TK0001-work under different keys` |
| TK0019-M12 | packages/dev/src/service.ts | skipped the takeover of a lock whose pid is dead | `the lock file > a lock left by a dead pid is taken over` (timed out) |
| TK0019-M13 | packages/dev/src/service.ts | removed the source-checkout wording from `repo add`'s refusal | `repo add never writes into the operad checkout > the operad source checkout is refused` |
| TK0019-M21 | packages/dev/src/model.ts | parsed the namespaced store key instead of the bare id when choosing the next number | `dev per-repository ids > ids count up across different slugs in one repository` |
| TK0020-M1 | packages/dev/src/steps.ts | skipped merging the latest main into a reused worktree | `dev/worktree > reuses the worktree and merges the latest main into it` |
| TK0020-M2 | packages/dev/src/steps.ts | treated a plain directory at the worktree path as a worktree | `dev/worktree > a directory that is not a worktree is refused, not reused` |
| TK0020-M3 | packages/dev/src/steps.ts | ignored uncommitted changes after the harness | `dev/work > failed: uncommitted changes are named` |
| TK0020-M4 | packages/dev/src/steps.ts | skipped pushing the task branch | `dev/work > done: new commits and a clean tree are pushed` |
| TK0020-M5 | packages/dev/src/settings.ts | stopped rejecting a non-string `remote` | `dev/worktree > settings errors name the field` |
| TK0020-M6 | packages/dev/src/steps.ts | counted a replay of the same run as a new attempt | `dev/worktree > a replay of the same run reuses the attempt number` |
| TK0020-M7 | packages/dev/src/steps.ts | treated a worktree visit after `work` as a replay of the same run | `dev/work > a failed work and a new worktree visit in the same run count a new attempt` |
| TK0020-M8 | packages/dev/src/settings.ts | accepted a `worktreeRoot` that is absolute or outside the repository | `dev/worktree > a worktreeRoot outside the repository is refused` |
| TK0020-M9 | packages/dev/src/settings.ts | rejected the `worktrees` and `sandbox` fields of settings from an earlier version | `dev/worktree > settings written by an earlier version still load` |
| TK0020-M10 | packages/dev/src/steps.ts | compared HEAD with the base for equality instead of checking ancestry | `dev/work > nothing: a reset below the base is not new work` |
| TK0020-M11 | packages/dev/src/settings.ts | made `assertInsideRepository` return before resolving any real path | `dev/worktree > a worktreeRoot that is a symlink out of the repository is refused` |
| TK0020-M12 | packages/dev/src/steps.ts | returned `ready` after checking out a remote work branch without merging the fetched main | `dev/worktree > a remote work/<id> branch is reused after merging the latest main` |
| TK0020-M13 | packages/dev/src/steps.ts | omitted an empty `worker.args` from the harness params, so the flow's args were used | `dev/work > an empty worker.args is passed, not the flow's args` |
| TK0020-M14 | packages/dev/src/steps.ts | read the changed files only when the harness reported `done` | `dev/work > failed: a failed harness still names the files it left` |
| TK0021-M1 | packages/dev/src/gate.ts | recorded every verify as `pass` | `dev/verify > a failing command records the command and its log` |
| TK0021-M2 | packages/dev/src/gate.ts | made `atOrAbove` always true, so a minor finding failed a major gate | `dev/review > a minor finding under a major fix level passes` |
| TK0021-M3 | packages/dev/src/gate.ts | stopped marking a finding on an untouched file pre-existing | `dev/review > a finding on a file the change did not touch is pre-existing and does not count` |
| TK0021-M4 | packages/dev/src/gate.ts | skipped the whole-diff size check | `dev/review > 2 MB of real code fails before a reviewer starts and records the size` |
| TK0021-M5 | packages/dev/src/gate.ts | made every rework auto-rework, never asking a person | `dev/rework > two failures rework and the third waits for a person` |
| TK0021-M6 | packages/dev/src/gate.ts | dropped verify's replay reuse, so a moved branch was verified again | `dev/verify > a replay of the same run keeps the first verified commit` |
| TK0021-M7 | packages/dev/src/gate.ts | returned no attributes, so a vendored 3 MB script entered the diff | `dev/review > a vendored 3 MB script is listed once and the code is reviewed` |
| TK0021-M8 | packages/dev/src/gate.ts | removed the second reviewer attempt after invalid JSON | `dev/review > invalid JSON is retried once and the second report passes` |
| TK0021-M9 | packages/dev/src/gate.ts | accepted a FIFO as the review report instead of refusing it | `dev/review > a FIFO at the report path fails instead of blocking the gate` |
| TK0021-M10 | packages/dev/src/gate.ts | re-ran a rework instead of reusing the one the run recorded | `dev/rework > a replay of the same rework run appends and counts nothing` |
| TK0021-M11 | packages/dev/src/steps.ts | kept the rework mark when the worktree started a new attempt | `dev/rework > a new attempt in the same flow run appends the next rework` |
| TK0021-M12 | packages/dev/src/gate.ts | filled a missing finding line with 0 instead of refusing the report | `dev/review > a finding without a line is an invalid report and is retried` |
| TK0021-M13 | packages/dev/src/gate.ts | counted the retry as a new review, so the first review's retry got `args` instead of `firstArgs` | `dev/review > the retry after an invalid report keeps the round's arguments` |
| TK0022-M1 | packages/dev/src/integrate.ts | removed the replay check against the remote's main, so a recovery pushed the candidate again | `dev/integrate > a kill after the push recovers with no second push` |
| TK0022-M2 | packages/dev/src/integrate.ts | made `headMoved` always false, so a branch that moved past the verified sha was not recorded | `dev/integrate > the verified sha is merged even after the branch head moves` |
| TK0022-M3 | packages/dev/src/integrate.ts | treated a merge conflict as a plain failure instead of `conflict` | `dev/integrate > a conflict appends the conflict rework and leaves main alone` |
| TK0022-M4 | packages/dev/src/actions.ts | removed the waiting-phase check from `merge` and `reject` | `dev actions > merge and reject refuse a running task` |
| TK0022-M5 | packages/dev/src/integrate.ts | stopped recording a failing cleanup hook | `dev/cleanup > a failing hook is recorded and the task stays merged` |
| TK0022-M6 | packages/dev/src/integrate.ts | removed the check that the remote's main contains the candidate after a failed push, so a push that landed was rebuilt and pushed again | `dev/integrate > a push that lands and reports an error is not pushed again` |
| TK0023-M1 | packages/dev/src/schedule.ts | dropped the repository concurrency limit, leaving only the plan limit | `dev scheduling > concurrency 2 starts two tasks and the repository limit still wins` |
| TK0023-M2 | packages/dev/src/schedule.ts | made `dependencyState` always ready | `dev scheduling > a task starts only after every task it follows has merged` |
| TK0023-M3 | packages/dev/src/schedule.ts | removed the review-pass check before auto merge answered a wait | `dev scheduling > auto merge answers a passed review once and never answers other waits` |
| TK0023-M4 | packages/dev/src/schedule.ts | removed priority from the plan order | `dev scheduling > the highest priority plan starts first` |
| TK0023-M5 | packages/dev/src/schedule.ts | treated a cancelled dependency as merely unmerged, so the dependent task stayed ready | `dev scheduling > a cancelled dependency leaves the dependent task as a person wait` |
| TK0023-M6 | packages/dev/src/schedule.ts | stopped checking `finishedReported`, so every tick reported a finished plan | `dev scheduling > a finished plan is reported once` |
| TK0023-M7 | packages/dev/src/actions.ts | made `dev:auto` always set `off` instead of the requested level | `dev actions > auto and priority actions move the plan` |
| TK0023-M8 | packages/dev/src/schedule.ts | ignored `startRequested`, so a manual start never started | `dev scheduling > start starts one ready task while its plan is at auto off` |
| TK0023-M9 | packages/dev/src/gate.ts | set a failed verify back to `running` instead of `review` | `dev/verify > a failing command records the command and its log` |
| TK0023-M10 | packages/dev/src/schedule.ts | removed the per-attempt auto-merge marker, so a second tick answered again | `dev scheduling > auto merge answers a passed review once and never answers other waits` |
| TK0023-M11 | packages/dev/src/schedule.ts | removed the claim recovery, so a task left running with no run stayed stranded (also TK0023-M16) | `dev scheduling > a claim whose start never landed returns to ready and starts again` |
| TK0023-M12 | packages/dev/src/schedule.ts | let the manual-start pass reset both concurrency counters | `dev scheduling > start still respects the repository concurrency` |
| TK0023-M13 | packages/dev/src/schedule.ts | skipped the dependency check for a requested start | `dev scheduling > start still respects a dependency` |
| TK0023-M14 | packages/dev/src/gate.ts | set the early verify failure back to `running` instead of `review` | `dev/verify > a verify with no branch still records the review phase` |
| TK0023-M15 | packages/dev/src/steps.ts | ignored the flow's `blockedBy` parameter, so a cancelled dependency prepared a worktree instead of a person wait | `dev scheduling > a cancelled dependency leaves the dependent task as a person wait` |
| TK0023-M17 | packages/dev/src/service.ts | cleared `startRequested` when the claim was taken instead of when the run recorded itself | `dev scheduling > a manual start survives a crash before the run records itself` |
| TK0023-M18 | packages/dev/src/steps.ts | let a cancelled task through the claim check | `dev scheduling > a cancelled task never starts work` |
| TK0023-M19 | packages/dev/src/schedule.ts | printed `waiting -> merged` when answering the merge instead of waiting for the integrate result | `dev scheduling reports the integration transition > a refused push prints integrating -> waiting, never merged` |
| TK0023-M20 | packages/dev/src/steps.ts | skipped the claim-token comparison, so an older run could write a newer claim's task | `dev/worktree > a run whose token does not match the claim writes nothing` |
| TK0023-M21 | packages/dev/src/steps.ts | checked the caller's stale task data instead of re-reading the task under the repository lock, so a concurrent cancel was overwritten | `dev/worktree > a cancel that lands between the guard and the write is not overwritten` |
| TK0032-M1 | packages/dev/src/check.ts | ignored a failed `git ls-remote` and reported a missing branch instead of an unreachable remote | `dev init check > an unreachable remote is a failed check with git's message` |
| TK0032-M2 | packages/dev/src/check.ts | treated a reachable remote with any branch as having the main branch | `dev init check > a reachable remote without the main branch is a failed check that writes nothing` |
| TK0032-M3 | packages/dev/src/check.ts | passed the fetch URL to `git ls-remote` instead of the remote name | `dev init check > the check asks through the remote name, not its URL` |
| TK0032-M4 | packages/dev/src/views.ts | left the failed integration out of the task's note while it waits | `dev/integrate > a remote that refuses the push is failed with git's message` |
| TK0032-M5 | packages/dev/src/check.ts | reported only the first line of git's stderr for an unreachable remote | `dev init check > an unreachable remote keeps every line of git's stderr` |
| reviewer-stall-M1 | packages/dev/src/gate.ts | stopped passing `reviewer.stallSecs` to the review harness step | `dev/review > reviewer.stallSecs reaches the harness step, and is absent when unset` |
| TK0012-M2 | packages/dev/flows/dev.flow.ts | removed the `worktree` step's `interrupted` edge | `the dev flow > loads with the gate and the rework edges` |
| TK0012-M4 | packages/dev/src/schedule.ts | stopped reconciling a waiting task with the runs in the log, so an orphaned task was never repaired | `dev scheduling > serve repairs a task whose run ended without an edge, and reject runs again` |
| TK0011-M9 | packages/dev/src/model.ts | `parseId` rejected the old `PL`/`TK` form, so an old id in two repositories was ambiguous | `operad with the dev plugin > show and dev:confirm take an old id, and an id is matched exactly` |
| TK0011-M10 | packages/dev/src/model.ts | `numberById` skipped ids in the old form, so allocation started from 1 instead of the highest old number | `dev per-repository ids > new ids count past old ids in either form` |
| TK0011-M11 | packages/dev/src/model.ts | `formatId` emitted the old `PL`/`TK` form for new objects | `dev per-repository ids > ids count up across different slugs in one repository` |
| lead-actions-M1 | packages/dev/src/service.ts | the claim ignored the version it was given and checked only the phase | `dev:rework and dev:reverify > rework racing merge in two processes: exactly one wins` |
| lead-actions-M2 | packages/dev/src/actions.ts | `dev:rework` did not reset the count of automatic reworks | `dev:rework and dev:reverify > a lead rework resets the streak of automatic reworks, and numbers on` |
| lead-actions-M3 | packages/dev/src/actions.ts | `dev:reverify` kept the old verify result, so the verify step would replay it | `dev:rework and dev:reverify > reverify from a gate failure clears the gate results and answers reverify` |
| lead-actions-M4 | packages/dev/src/actions.ts | a failed answer left the claim (the lead section) on the task | `dev:rework and dev:reverify > an answer that fails gives the claim back` |
| lead-actions-M5 | packages/dev/src/actions.ts | `dev:reverify` accepted a task that never worked | `dev:rework and dev:reverify > reverify of a task that never worked refuses and leaves it alone` |
| lead-actions-M6 | packages/dev/flows/dev.flow.ts | the `reverify` choice had no edge to `verify` | `the dev flow > loads with the gate and the rework edges` |
| waiting-notices-M1 | packages/dev/src/announce.ts | the event key carried a random part, so a replayed step emitted a second event | `dev.waiting > work did nothing: one event, once, also when the step runs again` |
| waiting-notices-M2 | packages/dev/src/views.ts | a plan row left out its auto level and priority | `dev views > a plan row shows the derived state and merged/total` |
| waiting-notices-M4 | packages/dev/src/actions.ts | `dev:merge` accepted a task with no verified commit | `dev actions > merge refuses a task whose head was never verified, and says why` |
| waiting-notices-M8 | packages/dev/src/views.ts | lists never named the repository | `operad with the dev plugin > lists name the repository once more than one is registered` |
| waiting-notices-M9 | packages/dev/flows/dev.flow.ts | a worker that did nothing went to the wait without an announce step | `the dev flow > loads with the gate and the rework edges` |
| waiting-notices-M10 | packages/dev/src/announce.ts | a stopped run returned `done`, so the wait lost the step that stopped | `dev.waiting > a stopped worktree step names the step that stopped: one event, once, also when the step runs again` |
| waiting-notices-M11 | packages/dev/src/actions.ts | `dev:priority` on a plan with auto off printed nothing | `dev actions > priority on a plan whose auto level is off says the scheduler will not start it` |
| waiting-notices-M12 | packages/dev/src/views.ts | a long diff was not paged by file | `dev views > the diff section is the stat and the diff, and pages by file when long` |
| review-did-not-finish-M1 | packages/dev/src/announce.ts | named the reason `review failed` again | `dev.waiting > a review that did not finish: one event, once, also when the step runs again` |
| TK0005-M2 | packages/dev/src/lock.ts | did not map `LockTimeoutError` to the dev lock error | `the repository lock > a live holder past the deadline is a dev lock error naming its pid` |
| TK0006-M1 | packages/dev/src/service.ts | `claimTaskStart` skipped the area check under the lock | `two schedulers on one store never start two tasks of one area` |
| TK0006-M2 | packages/dev/src/service.ts | `areaHolder` ignored tasks in the review phase | `a claim is refused while a task of the area is running or reviewing` |
| TK0006-M3 | packages/dev/src/service.ts | `areaHolder` ignored the repository | `the same area in another repository does not block` (and the two-scheduler test) |
| T-0027-M5 | packages/dev/src/stdin.ts | a supplied `input` became an empty string instead of the command's stdin text | `command runs plugin verbs with input and refuses a kernel verb` |
| T-0022-M5 | packages/dev/src/steps.ts | `harnessReading` ignored the usage's cost | `dev/work > the standard usage gives the row's cost and the tokens` (and the old-fact test) |
| T-0022-M14 | packages/dev/src/views.ts | `costNote` left the cost quality out | `dev views > a task row reads the phase and the cost` |
| TK0009-M7 | packages/dev/src/service.ts | the generated dev.json left out `$schema` | `dev repositories > add writes settings and excludes, list reads it, remove refuses open tasks` |
| T-0034-M1 | `packages/dev/src/gate.ts` | numstat read without rename detection | `dev/review > renames and deletions > a rename with no edit is one line` |
| T-0034-M2 | `packages/dev/src/gate.ts` | a deleted file carried its removed lines | `dev/review > renames and deletions > a deleted file is one line with its length and how to read it` |
| T-0034-M3 | `packages/dev/src/gate.ts` | a rename with no edit carried a patch | `dev/review > renames and deletions > a rename with no edit is one line` |
| T-0034-M4 | `packages/dev/src/gate.ts` | a rename with edits was diffed by its new path only | `dev/review > renames and deletions > a rename with an edit carries only the edit` |

## dirty-names — the changed-file list keeps whole names

| id | file | mutation | failing test |
|---|---|---|---|
| dirty-names-M1 | packages/dev/src/steps.ts | `git()` trimmed the output even when `raw` was set | `changedFiles > a modified tracked file that comes first keeps its whole name` |
| dirty-names-M2 | packages/dev/src/steps.ts | `changedFiles` did not ask for raw output | `changedFiles > a modified tracked file that comes first keeps its whole name` |
| dirty-names-M3 | packages/dev/src/steps.ts | a rename's old path was listed as a file | `changedFiles > a rename reports the new path only, whole` |
| dirty-names-M4 | packages/dev/src/steps.ts | the name was cut at column 2 instead of 3 | `changedFiles > a modified tracked file that comes first keeps its whole name` |
| dirty-names-M5 | packages/dev/src/steps.ts | `-z` left out of the status call | `changedFiles > a modified tracked file that comes first keeps its whole name` |
| T-0048-M6 | packages/dev/src/model.ts | the task `done` filter also listed cancelled | `the task filters come from the phase list`, `docs/user/dev.md lists the dev filters with the states the code declares` |

## T-0047 — repository hints and qualified ids

| id | file | mutation | failing test |
|---|---|---|---|
| T-0047-M1 | packages/dev/src/service.ts | the error listed no registered repositories | `outside every repository: the error says where, ...` |
| T-0047-M2 | packages/dev/src/service.ts | a qualified id ignored its prefix and used the directory | `outside every repository: ...` (qualified start) |
| T-0047-M3 | packages/dev/src/service.ts | a `--repo` that differs from the qualified id was accepted | `a qualified id with an unknown repository, or a conflicting --repo, is refused` |
| T-0047-M4 | packages/dev/src/service.ts | a bare id outside a repository took the first repository that has it instead of refusing several | `outside every repository: ...` (ambiguous start) |
| T-0047-M5 | packages/dev/src/service.ts | a repository with no path on disk was not marked missing | `a qualified id with an unknown repository, or a conflicting --repo, is refused` |
| T-0047-M6 | packages/dev/src/service.ts | `resolveDevKey` swallowed the repository hint error | `outside every repository: ...` (show / dev action with an id nowhere) |
| T-0047-M7 | packages/dev/src/service.ts | a qualified id skipped the registered-repository check | `outside every repository: ...` (unknown repository in show / dev action) |
| T-0047-M8 | packages/engine/src/views/presentation.ts | a qualified id that matches a stored object skipped the registered-repository check | `a qualified id whose repository was removed is refused though its object is stored` |
| T-0046-M1 | packages/dev/src/service.ts | the upper bound of a plan's concurrency was 100 instead of 16 | `dev actions > addPlan takes a concurrency and refuses one out of range` |
| T-0046-M2 | packages/dev/src/service.ts | `setConcurrency` did not refuse a cancelled plan | `dev actions > concurrency is refused on a cancelled plan` |
| T-0046-M3 | packages/dev/src/service.ts | `addPlan` ignored the given concurrency | `operad with the dev plugin > plan add takes --concurrency and dev:concurrency takes --count` |
| T-0046-M4 | packages/dev/src/views.ts | the plan row left out the concurrency | `dev actions > concurrency sets the plan's count and the view shows it` |
| T-0046-M5 | packages/dev/src/service.ts | `setConcurrency` accepted a finished plan | `dev actions > concurrency is refused on a finished plan` |
| T-0046-M6 | packages/dev/src/actions.ts | `dev:concurrency` was available on a finished plan | `dev actions > concurrency is refused on a finished plan` |
| T-0045-M5 | packages/dev/test/gate.test.ts | the FIFO the fake reviewer made was not removed after the test | `dev/review > the FIFO the previous test made is gone, and it was made outside the repository` |
| T-0057-M1 | packages/dev/src/actions.ts | `dev:rework` answered the wait with the choice `reject` again | `dev actions > rework answers the wait with the choice rework and the note` |
| T-0054-M1 | packages/dev/src/rerun.ts | a timeout was rerun like any other failure | `dev/verify > a timeout is not rerun` |
| T-0054-M2 | packages/dev/src/rerun.ts | the rerun loop ran one time too many | `dev/verify > a check that fails twice is a fail` |
| T-0054-M3 | packages/dev/src/rerun.ts | a pass on the rerun carried no note | `dev/verify > a check that fails once and then passes is a pass with a note` |
| T-0054-M4 | packages/dev/src/rerun.ts | the separator was not drawn between the two runs in the log | `dev/verify > a check that fails once and then passes is a pass with a note` |
| T-0054-M5 | packages/dev/src/integrate.ts | the merged task left out the rerun note | `dev/integrate > a key command that fails once and then passes lands with a note` |
| T-0058-M1 | packages/dev/src/mainclone.ts | the clean-tree check was skipped | `dev/integrate main clone > a dirty clone is left alone with the note` |
| T-0058-M2 | packages/dev/src/mainclone.ts | the branch check was skipped | `dev/integrate main clone > a clone on another branch is left alone` |
| T-0058-M3 | packages/dev/src/mainclone.ts | the install ran when bun.lock did not change and not when it did | `dev/integrate main clone > a lockfile change runs the install in the clone, once, after the fast-forward` |
| T-0055-M1 | packages/dev/src/steps.ts | the base stayed the head before the merge of main, so the merge counted as the worker's work | `dev/work after main moved > a clean merge and no change by the worker is nothing` |
| T-0055-M2 | packages/dev/src/steps.ts | the Changes section did not say what was merged | `dev/work after main moved > a rework gets main's commit, and the attempt and Changes say so` |
| T-0055-M3 | packages/dev/src/steps.ts | the conflict prompt did not say resolving the merge is part of the attempt | `dev/work after main moved > a conflicting main is left for the worker and the prompt names the files` |
| T-0043-M1 | packages/dev/src/steps.ts | the work never asked for the previous attempt's worker | `dev/work with workers > a rework goes back to the worker that ran the attempt before` |
| T-0043-M2 | packages/dev/src/steps.ts | the work result did not say the earlier worker is no longer in the pool | `dev/work with workers > a worker removed from dev.json is replaced and the change is recorded` |
| T-0043-M3 | packages/dev/src/settings.ts | `concurrency` did not cap the sum of the default pool's counts | `the running-task cap > concurrency, when set, caps it further and never raises it` |
| T-0043-M4 | packages/dev/src/steps.ts | the settings were read from the task's worktree instead of the main clone | `dev/work with workers > the work reads the main clone's dev.json, not the worktree's older copy` |
| T-0043-M5 | packages/dev/src/settings.ts | `worker` together with `workers` was accepted | `dev.json workers and pools > worker and workers together refuse the file` |
| T-0043-M6 | packages/dev/src/steps.ts | the attempt did not record `fallbackFrom` | `dev/work with workers > a fallback attempt records the worker that ran, and the rework goes to it` |
| T-0043-M7 | packages/dev/src/steps.ts | an attempt that never reached a worker dropped the earlier worker | `dev/work with workers > an attempt that never reached a worker passes the earlier worker on` |
| T-0043-M8 | packages/dev/src/steps.ts | poolParams sent no `resumeSession` on a rework | `dev/work with workers > a rework resumes the session of the worker it goes back to` |
| T-0043-M9 | packages/dev/src/steps.ts | a fallback worker outside the default pool counted as removed | `dev/work with workers > a fallback outside the default pool is still the worker a rework goes back to` |
| T-0056-M1 | packages/dev/src/places.ts | allowed one more place than `checks` | `check places > three checks with a limit of 2: two run, the third waits until one ends` |
| T-0056-M2 | packages/dev/src/places.ts | a waiting check wrote nothing to the step log | `check places > three checks with a limit of 2: two run, the third waits until one ends` |
| T-0056-M3 | packages/dev/src/places.ts | a cancelled step kept waiting for a place | `check places > a cancelled step stops waiting for a place` |
| T-0056-M4 | packages/dev/src/rerun.ts | the check ran without taking a place | `check places > a check waits for a place before its command starts` |
| T-0056-M5 | packages/dev/src/places.ts | a taken place made the taker wait for its holder instead of trying the next place | `check places > a killed check releases its place` |
| T-0058-M4 | packages/dev/src/mainclone.ts | the clean-tree check ignored untracked files | `dev/integrate main clone > an untracked file makes the clone dirty and it is left alone` |
| T-0063-M1 | packages/dev/src/views.ts | a call without an end line was not marked running | `dev views > a call without an end line is marked running, with its start time` |
| T-0063-M2 | packages/dev/src/views.ts | a log of two agents showed the first one only, unlabelled | `dev views > the log section says which agent each block is from when it mixes them` |
| T-0069-M1 | packages/dev/src/marks.ts | a ready task behind a prior task was `todo`, not `blocked` | `task marks > ready behind a prior task`, `dev scheduling > a task behind a prior task is blocked until that task merges; the plan counts its active tasks` |
| T-0069-M2 | packages/dev/src/marks.ts | a task given up after the auto rework limit was `rework_pending` | `task marks > waiting, given up after the auto rework limit` |
| T-0069-M3 | packages/dev/src/marks.ts | the badge read the task's attempt count only | `task badge > follows the attempt` |
| T-0069-M4 | packages/dev/src/marks.ts | a task whose work is done drew `running`, not `checking` | `task marks > running, work done, verify next` |
| T-0069-M5 | packages/dev/src/marks.ts | read the integrating mark from the integration record, not from the step's own marker | `task marks > waiting while integrate builds the candidate` |
| T-0069-M6 | packages/dev/src/integrate.ts | kept the integrating marker after a conflict or a refused push | `dev/integrate > a conflict appends the conflict rework and leaves main alone` |
| T-0069-M7 | packages/dev/src/marks.ts | had no paused plan mapping | `plan marks > each plan state maps` |
| T-0069-M8 | packages/dev/src/marks.ts | classified a given-up rework by a hard-coded streak instead of the limit in force | `task marks > waiting, given up with a limit of 0` |
| T-0059-M5 | packages/dev/src/gate.ts | the Grading section's text was altered instead of given verbatim | `dev/review > review.json > the prompt carries the flow's grading verbatim` |
| T-0059-M6 | packages/dev/src/gate.ts | review.json's fixLevel was ignored | `dev/review > review.json > fixLevel in review.json decides whether a minor finding fails` |
| T-0059-M7 | packages/dev/src/gate.ts | an invalid review.json was swallowed instead of failing the step | `dev/review > review.json > an invalid file fails the review step naming the file` |
| T-0063-M3 | packages/dev/src/views.ts | a radian `Result` line lost its stop reason, tokens and cost | `a radian Result line shows its stop reason, tokens and cost` |

## T-0086 — rerun only the failed tests

| id | file | mutation | failing test |
|---|---|---|---|
| T-0086-M1 | packages/dev/src/rerun.ts | the limit on failed names was ignored | `dev/verify reruns only the failed tests > more names than max fails without a rerun` |
| T-0086-M2 | packages/dev/src/rerun.ts | any failure, a timeout too, was searched for names | `dev/verify reruns only the failed tests > a timeout is not rerun` |
| T-0086-M3 | packages/dev/src/rerun.ts | the pattern kept " > " instead of a space | `dev/verify reruns only the failed tests > the pattern is anchored and joins describe names with a space, as bun test -t does` |
| T-0086-M4 | packages/dev/src/rerun.ts | the shell quoting of a name was dropped | `dev/verify reruns only the failed tests > names with quotes and regex characters reach the rerun intact` |
| T-0086-M5 | packages/dev/src/rerun.ts | a failed rerun counted as a pass | `dev/verify reruns only the failed tests > a rerun that fails fails the check` |
| T-0086-M6 | packages/dev/src/reruns.ts | the count was set to 1 instead of added to | `dev/verify reruns only the failed tests > the count accumulates across tasks` |
| T-0063-M4 | packages/dev/src/views.ts | a radian `Result` with a stop reason dropped its assistant text | `a radian Result line with text keeps the assistant text and the metadata` |

## T-0064 — final states

| id | file | mutation | failing test |
|---|---|---|---|
| T-0064-M7 | packages/dev/src/model.ts | a finished plan was not a final state | `dev views > a plan row shows the derived state and merged/total` |

## T-0066 — reverify merges main first

| id | file | mutation | failing test |
|---|---|---|---|
| T-0066-M1 | packages/dev/src/steps.ts | the clean-merge history line lost "main" and "checking again" | `dev/reverify > a branch behind a non-conflicting main merges it and goes to verify, no work` |
| T-0066-M2 | packages/dev/src/steps.ts | the reverify step opened a new attempt number | `dev/reverify > a branch behind a non-conflicting main merges it and goes to verify, no work` |
| T-0066-M3 | packages/dev/flows/dev.flow.ts | the wait's reverify edge went straight to verify again | `the dev flow > loads with the gate and the rework edges` |
| T-0094-M1 | packages/dev/src/settings.ts | an invalid file threw again instead of returning the last valid settings | `a repository whose dev.json becomes invalid > a step in its own process finishes with the old settings, the log says it once, and pending clears when fixed` |
| T-0094-M2 | packages/dev/src/schedule.ts | the settings problem was logged on every tick, not once per change | `a repository whose dev.json becomes invalid > a step in its own process finishes with the old settings, the log says it once, and pending clears when fixed` |
| T-0094-M3 | packages/dev/src/schedule.ts | a ready task started although a plugin dev needs is not loaded | `a plugin dev needs that the home does not load > a pending item names the plugin and the command, and ready tasks stay ready` |
| T-0094-M4 | packages/dev/src/standing.ts | the restart item counted merges older than the running serve | `a followed merge and the code serve has loaded > a merge that touches packages/dev/src raises the item once; docs alone do not` |
| T-0094-M7 | packages/dev/src/settings.ts | the home kept no copy of the last valid settings | `a repository whose dev.json becomes invalid > a process that starts while the file is invalid reads the copy the home kept` |
| T-0063-M12 | `packages/dev/src/views.ts` | a radian Result text was not cut at 300 characters | `a radian Result text is cut at 300 characters` |
| T-0063-M13 | `packages/dev/src/views.ts` | a message_end text was not cut at 300 characters | `a message_end text longer than 300 characters is cut at 300` |
| T-0044-M1 | packages/dev/src/views.ts | a long worker name was not cut in the row | `dev views > a task row shows the last attempt's worker, short, and nothing before pools` |
| T-0044-M2 | packages/dev/src/views.ts | an attempt with no worker got a row named "undefined" | `dev views > the metrics section splits cost, time and first pass by worker` |
| T-0044-M3 | packages/dev/src/views.ts | a pass in a later review round counted as first pass | `dev views > the metrics section splits cost, time and first pass by worker` |
| T-0094-M10 | packages/dev/src/schedule.ts | the once-per-change key was the message alone, not the file text | `a repository whose dev.json becomes invalid > a step in its own process finishes with the old settings, the log says it once, and pending clears when fixed` |
| T-0094-M11 | packages/dev/src/standing.ts | a plugin configured by a path to a package was not counted as loaded | `a followed merge and the code serve has loaded > a plugin loaded by a path to a package of the clone counts as loaded` |
| T-0094-M12 | packages/dev/src/standing.ts | a plugin entry given as a module string was not counted as loaded | `a followed merge and the code serve has loaded > string and array plugin entries count as loaded too` |
| T-0094-M13 | packages/dev/src/schedule.ts | the repair of a stopped task started the flow although a needed plugin is missing | `a stopped task when a plugin dev needs is missing > is not started again by the repair, and is while the plugin is loaded` |

## T-0067 — review report in the workspace, no deletion

| id | file | mutation | failing test |
|---|---|---|---|
| T-0067-M1 | packages/dev/src/gate.ts | a link in place of `.operad` or `.operad/review` was accepted as a plain directory | `dev/review report in the workspace > a symlinked operad is not followed and the review fails with the reason`, `... a symlinked review ...` |
| T-0067-M2 | packages/dev/src/gate.ts | every call got try number 0, so a retry reused the first path | `dev/review report in the workspace > a retry after an invalid report uses a new path and never reads the old file` |
| T-0067-M3 | packages/dev/src/gate.ts | a finished call with no file was labelled an invalid report | `dev/review report in the workspace > a missing report and an invalid report have different labels` |
| T-0067-M4 | packages/dev/src/gate.ts | the report was not copied from the old worktree before it was replaced | `dev/review crash before the store copy > a crash after the report was written and before its copy resumes by copying it` |
| T-0067-M5 | packages/dev/src/gate.ts | a failed store write was swallowed and the report counted | `dev/review report in the workspace > a failed store write fails the step and leaves the workspace report` |
| T-0067-M6 | packages/dev/src/gate.ts | the store path was not read when the workspace had no file | `dev/review report in the workspace > a report at the store path from an older prompt is read when the workspace has none` |
| T-0067-M7 | packages/dev/src/gate.ts | the folders were not looked at again after the call | `dev/review report in the workspace > a review folder swapped for a link during the call is not read through` |
| T-0067-M8 | packages/dev/src/gate.ts | a non-done call with no file kept its plain failure message | `dev/review report in the workspace > a reviewer that exits without a report is labelled as unable to write it` |
| T-0067-M9 | packages/dev/src/gate.ts | a failed run with no report file stayed outcome `failed` | `dev/review report in the workspace > a reviewer that exits without a report is labelled as unable to write it` |
| T-0067-M10 | packages/dev/src/gate.ts | the crash salvage and the resumed read skipped the folder check | `dev/review report in the workspace > a report found through a link swapped in after a crash is not read` |
| T-0067-M11 | packages/dev/src/gate.ts | the report read did not check the folders again, or the file identity, after opening it | `dev/review report in the workspace > a folder swapped for a link while the report is read is not accepted` |

## T-0073 — Changes tells the story

| id | file | mutation | failing test |
|---|---|---|---|
| T-0073-M1 | packages/dev/src/model.ts | no date line began a new day | `the Changes story > an entry shows its local time, and a date line starts each day` |
| T-0073-M2 | packages/dev/src/model.ts | a conflict rework was named by its section source, not "conflict" | `dev/integrate > a conflict appends the conflict rework and leaves main alone` |
| T-0073-M3 | packages/dev/src/announce.ts | the stopped-step lookup ignored the entry's time prefix | `dev scheduling > serve repairs a task whose run ended without an edge, and reject runs again` |
| T-0073-M4 | packages/dev/src/model.ts | a reason was not cut to one short line | `the Changes story > a rework names who asked and the first finding, cut to one line` |
| T-0073-M5 | packages/dev/src/gate.ts | the review and verify rework lost their reason | `dev/rework > a review failure appends the findings at or above the fix level` |
| T-0094-M14 | packages/dev/src/standing.ts | the kernel packages' dependencies (cli lists the tui) were counted as loaded code | `a followed merge and the code serve has loaded > a package serve does not load, tests and a merge in another repository raise nothing` |

## T-0076 — repository check places

| id | file | mutation | failing test |
|---|---|---|---|
| T-0076-M1 | packages/dev/src/places.ts | the repository place was never taken | `repository check places > two checks of a repository with places 1 take turns while another repository runs beside them` |
| T-0076-M2 | packages/dev/src/places.ts | the home place was never taken | `repository check places > the home limit holds with repository limits that would allow more` |
| T-0076-M3 | packages/dev/src/places.ts | every repository shared one set of place files | `repository check places > a check waiting for its repository does not hold a home place` |
| T-0063-M14 | `packages/dev/src/views.ts` | MessageAppended and ModelUsageRecorded journal lines were left to the fallback | `radian journal lines show the agent's text and each turn's usage; empty tool-call messages show nothing` |
| T-0092-M1 | packages/dev/src/flaky.ts | a test crossed the threshold one pass early | `a flaky test proposes a task > the threshold proposes exactly one task with the expected brief` |
| T-0092-M2 | packages/dev/src/flaky.ts | the count did not restart after the task ended | `a flaky test proposes a task > after a merge the count restarts at 0` |
| T-0092-M3 | packages/dev/src/flaky.ts | a proposal ignored an open task that names the test | `a flaky test proposes a task > an open task that already names the test stops a proposal` |
| T-0092-M4 | packages/dev/src/flaky.ts | a finished plan could receive the task | `a flaky test proposes a task > a finished plan is passed over for an older unfinished one` |
| T-0092-M5 | packages/dev/src/flaky.ts | flakyTask 0 did not turn the proposal off | `a flaky test proposes a task > flakyTask 0 proposes nothing` |
| T-0092-M6 | packages/dev/src/flaky.ts | the no-plan notice was recorded on every call | `a flaky test proposes a task > a repository without a confirmed plan records a notice and proposes nothing` |
| T-0092-M7 | packages/dev/src/flaky.ts | the failure excerpt held 31 lines before the (fail) line | `a flaky test proposes a task > the failure excerpt holds the (fail) line and up to 30 lines before it` |
| T-0092-M8 | packages/dev/src/flaky.ts | `operad reruns` showed the task of an ended fix | `a flaky test proposes a task > operad reruns shows the task beside its test while it is open` |
| T-0067-M12 | packages/dev/src/gate.ts | a file that fails validation was named no_report instead of invalid | `dev/review report in the workspace > harness failed with invalid file is invalid` |

## T-0075 — narrow metrics

| id | file | mutation | failing test |
|---|---|---|---|
| T-0075-M1 | packages/dev/src/views.ts | tokens switched to k from 1k, not 10k | `dev views > per-attempt lines leave out steps that did not run, and tokens show in k from 10k` |
| T-0075-M2 | packages/dev/src/views.ts | the total row left out the attempts' time | `dev views > the metrics summary has at most four columns, a row per attempt and a total` |
| T-0075-M3 | packages/dev/src/views.ts | a step that did not run was listed as `<1s` | `dev views > per-attempt lines leave out steps that did not run, and tokens show in k from 10k` |
| T-0075-M4 | packages/dev/src/views.ts | a conflict attempt showed no result | `dev views > how an attempt ended: merged, verify failed, conflict, cancelled` |
| T-0075-M5 | packages/dev/src/views.ts | the total row's cost kept only the last attempt's cost | `dev views > the total row sums the cost of every attempt` |
| T-0075-M15 | packages/dev/src/views.ts | the running step was taken only while the task's phase said running or review | `metrics follow the run's own step > an integrate in flight while the task waits` |
| T-0075-M16 | packages/dev/src/views.ts | the running step's time dropped what its earlier records already hold (a retried review lost its first visit) | `metrics follow the run's own step > a retried review: the retry wait runs, then the review with its pending run` |
| T-0075-M17 | packages/dev/src/views.ts | a worktree, reverify or work step that failed showed no result | `metrics follow the run's own step > a failed worktree ends the run: nothing runs and no later step is shown` |
| T-0075-M18 | packages/dev/src/views.ts | a current step that is not a recorded one (rework, a retry wait) was not shown | `metrics follow the run's own step > a failed gate: the rework step runs, then the person wait shows the failure` |
| T-0075-M19 | packages/dev/src/views.ts | a cancelled task did not show cancelled | `dev views > how an attempt ended: merged, verify failed, conflict, cancelled` |

## T-0087 — rework-round review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0087-M1 | packages/dev/src/rework.ts | a review of the same commit as the previous one was a rework round | `dev/review rework rounds > a review of the same commit as the previous review gets the first prompt` |
| T-0087-M2 | packages/dev/src/rework.ts | the change window was 4 lines, not 3 | `pre-existing rules > (a) 4 lines away is moved` |
| T-0087-M3 | packages/dev/src/rework.ts | a critical finding far from the change was moved | `pre-existing rules > (c) critical far away stays` |
| T-0087-M5 | packages/dev/src/gate.ts | a resumed call built its prompt again instead of reading the recorded one | `dev/review rework rounds > a rework round resumed after a crash asks with the prompt it recorded` |
| T-0087-M7 | packages/dev/src/rework.ts | a pure deletion marked no line, so its hunk left the increment | `dev/review rework rounds > a rework that only deletes a line keeps its hunk in the increment` |
| T-0087-M8 | packages/dev/src/gate.ts | the rework-round line was not added to the task's Changes | `dev/review rework rounds > the first review gets the whole diff; a rework round gets the previous findings and the increment` |
| T-0092-M9 | packages/dev/src/flaky.ts | the failure excerpt kept secret values | `a flaky test proposes a task > secrets in a failure excerpt are masked in the record and the brief` |
| T-0092-M10 | packages/dev/src/flaky.ts | the log was cut at the first rerun heading before the failure was searched | `a flaky test proposes a task > a failure after an earlier command's rerun keeps its excerpt and file` |
| T-0092-M11 | packages/dev/src/flaky.ts | an existing open task that names the test was not linked to the record | `a flaky test proposes a task > an open task that already names the test stops a proposal` |
| T-0092-M12 | packages/dev/src/flaky.ts | a task's Changes section counted as naming the test | `a flaky test proposes a task > a task whose Changes only say the test passed on rerun does not stop the proposal` |
| T-0092-M13 | packages/dev/src/flaky.ts | the no-plan notice was not returned to the check step | `a flaky test proposes a task > a repository without a confirmed plan records a notice and proposes nothing` |
| T-0092-M14 | packages/dev/src/flaky.ts | an open task naming the test was linked only once the threshold was reached | `a flaky test proposes a task > an open task naming the test is linked on the first pass, so its end restarts the count` |
| T-0092-M15 | packages/dev/src/flaky.ts | any open task containing the test name as a substring counted as naming it | `a flaky test proposes a task > an unrelated open task that only contains a short test name is not its task` |
| T-0092-M16 | packages/dev/src/flaky.ts | a brief line equal to the name inside a fenced block counted as naming the test | `a flaky test proposes a task > which open task names a test` |
| T-0092-M18 | packages/dev/src/flaky.ts | a brief line that merely contains the name counted as naming the test | `a flaky test proposes a task > which open task names a test` |
| T-0092-M17 | packages/dev/src/integrate.ts | a failing integration check left out the no-plan notice | `dev/integrate > a failing integration check still says why no flaky task was proposed` |
| T-0092-M19 | packages/dev/src/flaky.ts | the task title cut the test name at 120 characters | `a flaky test proposes a task > two long names that share their first 120 characters each get their own task with the full name` |
| T-0087-M4 | packages/dev/src/rework.ts | a hunk in the previous diff never matched, so every hunk was new | `increment > no change since the previous review` |
| T-0087-M6 | packages/dev/src/rework.ts | the previous review was any report, not one for another commit | `dev/review rework rounds > reverify of the same commit: the first prompt, and a far finding is moved` |
| T-0087-M9 | packages/dev/src/rework.ts | context lines counted as changed lines when matching hunks | `dev/review rework rounds > a main change near the task's change is not in the increment` |
| T-0087-M10 | packages/dev/src/rework.ts | a hunk gone since the previous review was not listed as removed | `increment > a reverted hunk is listed as removed` |
| T-0087-M11 | packages/dev/src/rework.ts | a hunk was matched on its first changed line only, so a subset of a previous hunk was unchanged | `increment > a hunk that is a subset of a previous hunk is new` |
| T-0087-M12 | packages/dev/src/rework.ts | a pure deletion marked no line as changed | `lines the task's change touched > a pure deletion marks the lines either side of the cut` |
| T-0053-M1 | packages/dev/src/views.ts | a plan row left out its `parent` | `dev views > a plan row shows the derived state and merged/total` |
| T-0053-M2 | packages/dev/src/views.ts | a task row's `parent` named the bare plan id, which two repositories share | `the repo type > parent=<plan> lists its tasks, and another repository's plan with the same id does not leak` |
| T-0053-M3 | packages/dev/src/views.ts | a repo row showed 0 open tasks whatever the stored count | `the repo type > the row counts open plans and open tasks as they change` |
| T-0053-M4 | packages/dev/src/service.ts | a plan write no longer refreshed its repository's open counts | `the repo type > the row counts open plans and open tasks as they change` |
| T-0053-M5 | packages/dev/src/views.ts | a removed repository's row said `active`, so the default filter kept it | `the repo type > a repository added or removed after start fires an event and appears or disappears` |
| T-0053-M6 | packages/dev/src/service.ts | repositories stored under the old `repository` type were not carried over to `repo` | `the repo type > a repository stored before dev declared repo shows up as a repo object` |
| T-0053-M7 | packages/dev/src/views.ts | the Overview named `main` instead of the repository's configured default branch | `the repo type > the Overview names the path, the default branch, dev.json, worker and reviewer` |
| T-0095-M1 | packages/dev/src/gate.ts | verify did not run the prepare commands in the gate checkout | `prepare > runs once per checkout, before verify and before review, and the review prompt says so` |
| T-0095-M2 | packages/dev/src/gate.ts | review did not run the prepare commands in the recreated gate checkout | `prepare > a failing prepare fails review before a reviewer starts` |
| T-0095-M3 | packages/dev/src/gate.ts | the review prompt did not say the checkout is prepared | `prepare > runs once per checkout, before verify and before review, and the review prompt says so` |
| T-0095-M4 | packages/dev/src/gate.ts | the gate checkout did not link its own workspace packages when no prepare is set | `prepare > a change spanning two packages > with no prepare command the checkout still links its own packages` |
| T-0095-M5 | packages/dev/src/steps.ts | the worker's worktree was not prepared | `dev/worktree > prepare runs in the new worktree before the visit reports ready` |
| T-0095-M6 | packages/dev/src/integrate.ts | the integration checkout was not prepared | `dev/integrate > prepare runs in the integration checkout before the key commands` |
| T-0095-M7 | packages/dev/src/prepare.ts | a failing prepare command counted as a pass | `prepare > a failing prepare fails verify with its reason and log, and no gate command runs` |
| T-0095-M8 | packages/dev/src/gate.ts | review did not prepare its recreated checkout, so the test a reviewer runs there could not resolve the branch's package | `prepare > a change spanning two packages > with a prepare command that installs, the test passes in the review checkout` |
| T-0053-M9 | packages/dev/src/index.ts | the repo type declared no `prepare`, so a list in a fresh process hid repositories stored under the old type | `the repo type > a repository stored before dev declared repo shows up as a repo object` |
| T-0075-M21 | packages/dev/src/views.ts | a cancelled task's attempt ended at its last step record, not at the cancel | `metrics follow the run's own step > a task cancelled while its worker runs keeps the time up to the cancel, step included` |
| T-0075-M22 | packages/dev/src/views.ts | the step in flight at a cancel added nothing to its line | `metrics follow the run's own step > a task cancelled while its worker runs keeps the time up to the cancel, step included` |
| T-0075-M23 | packages/dev/src/views.ts | a task's time ignored the run's own end (the line and the row disagreed after a cancel) | `metrics follow the run's own step > a task cancelled while its review is in flight counts the review up to the cancel` |
| T-0075-M26 | packages/dev/src/views.ts | a cancelled task's run was read from `task.run` only, which the real cancel clears | `metrics follow the run's own step > a task cancelled while its worker runs keeps the time up to the cancel, step included` |
| T-0097-M1 | packages/dev/src/retry.ts | the retry was never spent: a second stop in the same attempt retried again | `an environment failure of the work step > a second stop in the same attempt waits for a person and says why` |
| T-0097-M2 | packages/dev/src/stops.ts | a recovered run (the interrupted edge) was classed as the task's | `classifyStop > a recovered run is environment` |
| T-0097-M3 | packages/dev/src/retry.ts | the wait ignored its bound and never expired | `an environment failure of the work step > the wait runs out: the task waits for a person, and the line names what is not loaded` |
| T-0097-M4 | packages/dev/src/steps.ts | a harness killed by a signal was recorded as the harness's own failure | `a real process killed by a signal > the work retries once by itself` |
| T-0097-M5 | packages/dev/src/retry.ts | the wait treated every step as loaded | `the night of 2026-11-08 at 08:01 > nine tasks start while pool is disabled; when it is enabled every task continues by itself` |
| T-0097-M6 | packages/dev/src/steps.ts | the host's not-loaded error kind was not read, so the failure looked like the task's | `an environment failure of the work step > a step that is not loaded: the retry waits until it is, then the work runs` |
| T-0097-M7 | packages/dev/src/steps.ts | a repair run that only asks a person was not marked, so the retry step ran the stopped step again | `dev scheduling > serve repairs a task whose run ended without an edge, and reject runs again` |
| T-0097-M8 | packages/dev/src/retry.ts | a stopped run was retried at once although the settings still could not be read | `settings that cannot be read > a stopped run whose settings still cannot be read waits for them instead of spending its retry` |
| T-0097-M9 | packages/dev/flows/dev.flow.ts | the worktree retry held onto itself instead of a wait for the settings | `settings that cannot be read, in the worktree step > a recovered worktree step waits for the settings, then runs again` |
| T-0096-M7 | packages/dev/src/index.ts | `work` did not declare `pool/agent` in `calls` | `dev/work > done: new commits and a clean tree are pushed (cost from the old fields of an old fact)` (the undeclared call fails in tests) |
| T-0088-M1 | packages/dev/src/followups.ts | a finding seen in an earlier round was listed again | `review follow-ups > collects the findings of every round and task, deduplicated, grouped by task, duplicates kept once within a task` |
| T-0088-M2 | packages/dev/src/followups.ts | a crash between the proposal and the marks left the tasks collectable again | `review follow-ups > a crash between the proposal and the marks proposes exactly one` |
| T-0088-M3 | packages/dev/src/followups.ts | a follow-up task's own findings were marked for collection | `review follow-ups > a follow-up is not collected` |
| T-0088-M4 | packages/dev/src/followups.ts | a follow-up was proposed while a task of the plan was open | `review follow-ups > nothing is proposed while a task is open` |
| T-0088-M5 | packages/dev/src/followups.ts | `reviewer.followups: false` did not stop the collection | `review follow-ups > followups false turns the mark and the collection off` |
| T-0088-M6 | packages/dev/src/followups.ts | the follow-up's `after` followed id order, not merge order | `review follow-ups > the merge order, not the id order, orders after` |
| T-0088-M7 | packages/dev/src/gate.ts | a review round recorded no notes for findings that did not fail it | `dev/review > a finding that did not fail the round is kept as a note of the round` |
| T-0088-M8 | packages/dev/src/integrate.ts | a merge did not mark the task for collection | `dev/integrate > a merge marks a task that has notes, unless followups is false` |

## T-0099 — a work step that runs out of time leaves something behind

| id | file | mutation | failing test |
|---|---|---|---|
| T-0099-M1 | packages/dev/src/steps.ts | the wrap-up message was never sent at its share of the limit | `a work step that runs out of time > the wrap-up message arrives at the share of the limit, not before` |
| T-0099-M2 | packages/dev/src/steps.ts | a timed-out step's work-in-progress commit was never made | `a work step that runs out of time > a step that ignores the message and times out gets a work-in-progress commit and its note kept` |
| T-0099-M3 | packages/dev/src/steps.ts | the work-in-progress commit took the progress note with it | `a work step that runs out of time > a step that ignores the message and times out gets a work-in-progress commit and its note kept` |
| T-0099-M4 | packages/dev/src/steps.ts | a new attempt did not carry the attempt before's progress | `a work step that runs out of time > the next attempt's prompt starts with the note and the commits, and the worktree keeps them` |
| T-0099-M5 | packages/dev/src/steps.ts | the progress note counted as an uncommitted change | `a work step that runs out of time > a step that commits and writes its note before the limit keeps the note in the history` |
| T-0099-M6 | packages/dev/src/steps.ts | a run the harness's own wall time ended was not treated as a timeout | `a work step that runs out of time > a run the harness's own wall time ended is a timeout too: committed, and the next attempt continues` |
| T-0099-M7 | packages/dev/src/announce.ts | a timed-out task waited with the reason `work failed` | `the reason a timed-out task waits > work timed out, with the step's message as the detail` |
| T-0099-M8 | packages/dev/src/steps.ts | the previous attempt's note and commits were left out of the prompt | `a work step that runs out of time > the next attempt's prompt starts with the note and the commits, and the worktree keeps them` |
| T-0099-M9 | packages/dev/src/steps.ts | an old note was not removed before a new attempt's work | `a work step that runs out of time > the next attempt's prompt starts with the note and the commits, and the worktree keeps them` |
| T-0099-M10 | packages/dev/src/steps.ts | a note the worker committed anyway stayed in the branch | `a work step that runs out of time > a note the worker committed anyway is taken out of the branch and still read` |
| T-0099-M11 | packages/dev/src/steps.ts | the wrap-up share ignored `work.wrapUpAt` | `work.wrapUpAt > the share moves the wrap-up message` |
| T-0099-M12 | packages/dev/src/steps.ts | the harness got the kernel's signal, not the step's own, so the step could not stop it at its limit | `a work step that runs out of time > a step that ignores the message and times out gets a work-in-progress commit and its note kept` |
| T-0099-M13 | packages/dev/src/settings.ts | `work.wrapUpAt` accepted 0 and 1 | `work.wrapUpAt > defaults to 0.85, takes a share between 0 and 1, and refuses anything else` |

## T-0099 — rework 1: the limit is the run's own

| id | file | mutation | failing test |
|---|---|---|---|
| T-0099-M14 | packages/dev/src/steps.ts | the wrap-up and stop ignored the wall time the harness reported and used the step's limit | `the limit a harness reports > a harness that reports a shorter wall time is wrapped up and stopped by that wall, not the step's limit` |
| T-0099-M15 | packages/dev/src/steps.ts | no timer was kept from the step's start as a backstop | `the limit a harness reports > a harness that never reports a run leaves only the backstop` |

## T-0144 — one integration of a repository at a time, and batching

| id | file | mutation | failing test |
|---|---|---|---|
| T-0144-M1 | packages/dev/src/integrate.ts | the step took the turn without waiting in the queue | `integration queue > two tasks of one repository integrate one after the other, the second on the first's main, with no restart` |
| T-0144-M2 | packages/dev/src/integration-queue.ts | a ticket of a dead process was never dropped | `integration queue > a turn is given back when its process dies` |
| T-0144-M3 | packages/dev/src/integration-queue.ts | a turn claimed no queued task for a batch | `integration queue > with integration.batch 3 and three queued tasks, the key commands run once and three merge commits land in order` |
| T-0144-M4 | packages/dev/src/integrate.ts | the batch's merges were built in reverse queue order | `integration queue > with integration.batch 3 and three queued tasks, the key commands run once and three merge commits land in order` |
| T-0144-M5 | packages/dev/src/integrate.ts | a failing key command in a batch did not fall back | `integration queue > a failing key command in a batch falls back, and only that task goes back to its worker` |
| T-0144-M6 | packages/dev/src/settings.ts | `integration.batch` accepted anything | `integration.batch setting > is an integer of 1 or more, and 1 when unset` |
| T-0090-M2 | packages/dev/src/views.ts | a file's page entry pointed at the previous file's cursor | `dev views > the diff section is the stat and the diff, and pages by file when long` |
| T-0145-M1 | packages/dev/src/gate.ts | left the gate commands out of the review prompt's checks section | `prepare > the review prompt names the gate commands and says not to run them again` |
| T-0124-M1 | packages/dev/src/views.ts | `costNote` swapped the `~` and `≥` symbols | `dev views > a task row reads the phase and the cost` |
| T-0124-M2 | packages/dev/src/model.ts | a task's cost change added its full new amount to the plan total instead of the difference | `dev views > a plan note shows the cost of its tasks at the weakest quality` |
| T-0124-M3 | packages/dev/src/model.ts | the plan cost took the strongest quality of its tasks, not the weakest | `dev views > a plan note shows the cost of its tasks at the weakest quality` |
| T-0124-M4 | packages/dev/src/model.ts | the plan note's total counted cancelled tasks | `dev views > the plan note by auto level, and the total leaves cancelled tasks out` |
| T-0124-M5 | packages/dev/src/views.ts | a task with no cost had no `$0.00` first part | `dev views > a task note is cost, worker, area, then a refused push` |
| T-0124-M6 | packages/dev/src/views.ts | a refused push's message came before the area instead of last | `dev views > a task note is cost, worker, area, then a refused push` |
| T-0124-M7 | packages/dev/src/service.ts | a plan stored without a cost total was never given one on refresh | `dev views > a plan stored without a total gets one when its tasks are refreshed` |

## T-0144 — rework 1: a claimed task that leaves

| id | file | mutation | failing test |
|---|---|---|---|
| T-0144-M7 | packages/dev/src/integrate.ts | a batch did not check that its claimed tasks were still queued before it pushed | `a task that leaves a batch > a claimed task that is cancelled is not merged, and the others land one by one` |
| T-0144-M8 | packages/dev/src/integration-queue.ts | a fallback wrote the claimed task's ticket back with the leader's pid | `a claimed task that leaves the queue > a batch that falls back does not write its ticket back` |

## T-0118 — pre-existing by kind of review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0118-M1 | packages/dev/src/rework.ts | a same-commit reverify applied the line rules (the kind check for `reverify` removed) | `pre-existing by kind of review > reverify: far, in a touched file` and `dev/review rework rounds > what moves as pre-existing, by kind of review > same-commit reverify` |

## T-0119 — review settings by round

| id | file | mutation | failing test |
|---|---|---|---|
| T-0119-M1 | packages/dev/src/rework.ts | a rework round or reverify also read the `first` block (the `kind === "first"` guard removed) | `review settings by round > only a first review reads the first block, value by value` and `dev/review rework rounds > settings by round > the first review reads the first block; a rework round and a same-commit reverify read the default block` |
| T-0119-M2 | packages/dev/src/gate.ts | the harness call kept the reviewer's `timeoutSecs` instead of the round's | `dev/review rework rounds > settings by round > the first review reads the first block; a rework round and a same-commit reverify read the default block` |
| T-0119-M3 | packages/dev/src/rework.ts | `firstArgs` applied only to a round of kind first, so the first review of a later attempt got `args` | `review settings by round > firstArgs still belongs to the first review of every attempt, rework round included` |
| T-0120-M1 | packages/dev/src/followups.ts | a finding was dropped when another task had listed it | `review follow-ups > collects the findings of every round and task, deduplicated, grouped by task, duplicates kept once within a task` |
| T-0120-M2 | packages/dev/src/followups.ts | two findings that differ only in whitespace were both kept | `review follow-ups > collects the findings of every round and task, deduplicated, grouped by task, duplicates kept once within a task` |
| T-0124-M8 | packages/dev/src/views.ts | the metrics total row dropped the quality symbol of the summed attempts | `dev views > the total row marks its weakest quality with a symbol, never a word` |
| T-0120-M3 | packages/dev/src/followups.ts | a leading tag that repeats the level was kept, so the finding was listed twice | `review follow-ups > a leading tag that repeats the level does not make a finding different, and prints once` |
| T-0081-M1 | packages/dev/src/places.ts | verify ignored the home's `checks` setting and used the default | `dev/verify > a checks setting changed with operad settings set is used by the next verify` |
| T-0081-M2 | packages/dev/src/project-settings.ts | review.json's `fixLevel` lost its list of levels, so any text was accepted | `dev settings through operad settings > an invalid review.json level is refused and nothing is written; a valid one needs --yes` |
| T-0123-M1 | packages/dev/src/views.ts | a task row dropped its `after` | `dev views > a task row carries the tasks it waits for, and none when it waits for none` |
| T-0081-M3 | packages/dev/src/project-settings.ts | `gate.commands` lost its items schema, so a list dev would refuse was written | `dev settings through operad settings > a command list dev would refuse is refused and nothing is written` |
| T-0081-M4 | packages/dev/src/commands.ts | `plan add` ignored `autoDefault` and started every plan at off | `dev settings through operad settings > a new plan starts at the auto level the repository sets` |
| T-0114-M1 | packages/dev/src/views.ts | an attempt's time kept the time it waited for a person (`to - from - waited` became `to - from`) | `metrics times come from the run's own facts > cancelled while the task waits for a person: the wait is its own line, up to the cancel` |
| T-0114-M2 | packages/dev/src/views.ts | an attempt's end ignored its run's end fact and ran to now | `metrics times come from the run's own facts > cancelled while a step is in flight: the attempt and the step end at the run's end` |
| T-0112-M1 | packages/dev/src/actions.ts | dev:confirm on a task ignored its plan and was offered while the plan is a draft | `the table agrees with what each action does > a task action is offered, settled or refused exactly as its line says` |
| T-0112-M2 | packages/dev/src/refusals.ts | merge on a merged task became a refusal instead of "already merged; nothing to do" | `the table agrees with what each action does > the results that are already true, each in its own words` |
| T-0112-M3 | packages/dev/src/actions.ts | dev:concurrency set to the value already set was not recognised | `the table agrees with what each action does > a value a plan already has is settled, and another value is not` |
| T-0112-M4 | packages/dev/src/model.ts | a refusal put its field name in front of the line again | `dev actions > the same action name runs on its own object type` |
| T-0112-M5 | packages/dev/src/refusals.ts | a line said "phase", an internal word | `the table of refusal lines > every line is one plain sentence with no internal word and no trailing ';'` |
| T-0112-M6 | packages/dev/src/service.ts | confirming a task skipped the plan check, so a draft plan's task was confirmed | `dev actions > the same action name runs on its own object type` |
| T-0112-M14 | packages/dev/src/actions.ts | dev:confirm was offered on a draft plan with no tasks | `the table agrees with what each action does > a draft plan with no task is not offered confirm, and says when it works` |
| T-0112-M15 | packages/dev/src/service.ts | a claim that lost a race to a cancel or merge gave no line for where the task is | `dev:rework and dev:reverify > a claim on a task that left the wait says where it is, in the table's words` |
| T-0112-M16 | packages/dev/src/service.ts | a merge that lost the race to another merge failed instead of succeeding with "already merged; nothing to do" | `dev:rework and dev:reverify > a merge that loses the race to another merge succeeds with the already-merged line` |
| T-0142-M1 | packages/dev/src/flaky.ts | the file came from the last `(fail)` line and the summary was not skipped, so bun's repeat after a third file's header named that file | `a flaky test proposes a task > two files' failures repeated in bun's summary after a third file's header each get their own file, area and command` |
| T-0142-M2 | packages/dev/src/flaky.ts | a finished `check.flakyPlan` was still used instead of the flaky-tests plan | `a flaky test proposes a task > a finished or cancelled flakyPlan, or one that does not exist, falls back to flaky-tests, made once` |
| T-0142-M3 | packages/dev/src/flaky.ts | the search of the test files by name was dropped, so a file the log did not give stayed unknown | `a flaky test proposes a task > a test whose file the log does not give is found by name in the test files, else the file is unknown` |

## T-0151 — review-after-arc follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0151-M1 | packages/dev/src/followups.ts | a repeated finding kept its oldest copy instead of the newest | `review follow-ups > collects the findings of every round and task, deduplicated, grouped by task, duplicates kept once within a task` |
| T-0151-M2 | packages/dev/src/rework.ts | an argument list from `firstArgs` was recorded as coming from `first` | `review settings by round > firstArgs still belongs to the first review of every attempt, rework round included` |
| T-0114-M4 | packages/dev/src/views.ts | a group of the run with no recorded attempt was dropped (the pending attempt was never made) | `metrics times come from the run's own facts > a rework whose worktree is still being prepared: the next attempt is already running it` |
| T-0150-M1 | packages/dev/src/integration-queue.ts | `turn()` checked the abort signal before it read a leader's result | `a claimed task aborted after the leader's push > reports the merge that is on main, not a cancel` |

## T-0151 — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0151-M3 | packages/dev/src/gate.ts | a review whose followed commit is missing was given the settings of a first review (the `rework` mapping removed) | `dev/review rework rounds > settings by round > a review whose followed commit is missing from the checkout is a later review for its settings` |
| T-0151-M4 | packages/dev/src/gate.ts | a report from the fallback was recorded with the primary's harness and arguments (the fallback block switched off) | `dev/review fallback and retry > a 429 falls back once, and the round passes without a rework` |

## T-0159 — scheduling by turns

| id | file | mutation | failing test |
|---|---|---|---|
| T-0159-M1 | packages/dev/src/schedule.ts | the last free slot followed priority like the others (the oldest-plan order switched off) | `dev scheduling > the last free slot goes to the plan that waited longest, whatever its priority` |
| T-0159-M2 | packages/dev/src/schedule.ts | plans of one priority ignored who started last (the turn tie-break removed) | `dev scheduling > plans of one priority take turns` |
| T-0159-M3 | packages/dev/src/schedule.ts | the area queue counted no task ahead (`aheadOf` returned 0) | `dev scheduling > a waiting task counts the tasks ahead of it in its area` |

## T-0158 — a merge wait at auto merge is marked as answered automatically

| id | file | mutation | failing test |
|---|---|---|---|
| T-0158-M4 | packages/dev/src/schedule.ts | the mark did not require the plan to be at auto merge | `dev scheduling > a merge wait is marked as answered automatically only at auto merge` |
| T-0158-M5 | packages/dev/src/schedule.ts | a refused integrate still counted as a wait the scheduler answers | `dev scheduling > auto merge answers a passed review once and never answers other waits`, `dev scheduling > a merge wait is marked as answered automatically only at auto merge` |

## T-0163 — flaky review hardening tests

| id | file | mutation | failing test |
|---|---|---|---|
| T-0156-M1 | packages/dev/src/steps.ts | a paused task still let the step that was running write the task (the claim check ignored `paused`) | `dev:pause and dev:resume > pause stops the running step, keeps the branch and commits, and frees the slot` |
| T-0156-M2 | packages/dev/src/schedule.ts | a paused dependency was treated as cancelled, so its dependent went into a person wait | `dev:pause and dev:resume > a paused ready task is not started, and its dependent stays queued` |
| T-0156-M3 | packages/dev/src/service.ts | resume left the task paused instead of making it ready | `dev:pause and dev:resume > resume makes the task ready and the next run continues on its branch` |
| T-0156-M4 | packages/dev/src/service.ts | task update never released a task waiting on a cancelled dependency | `dev:pause and dev:resume > task update --after releases a task waiting on a cancelled dependency` |
| T-0156-M5 | packages/dev/src/service.ts | pause did not ask the kernel to cancel the task's run | `dev:pause and dev:resume > pause stops the running step, keeps the branch and commits, and frees the slot` |
| T-0156-M6 | packages/dev/src/service.ts | pause dropped the task's attempt record | `dev:pause and dev:resume > pause stops the running step, keeps the branch and commits, and frees the slot` |

## T-0162 — repository row mark

| id | file | mutation | failing test |
|---|---|---|---|
| T-0162-M1 | packages/dev/src/service.ts | the repository refresh ignored a change in the running-task count (the `activeTasks` comparison replaced by `true`) | `the repo type > the row mark follows the repository's work > a task starting and ending its run changes the mark` |

## T-0157 — review failed twice in a row

| id | file | mutation | failing test |
|---|---|---|---|
| T-0157-M1 | packages/dev/src/gate.ts | a verify failure kept the previous review failure (`reviewFailed` set for every source) | `dev/rework after two review failures in a row > review fail, verify fail, review fail reworks again` |

## T-0164 — integrate and cleanup run again after a kill

| id | file | mutation | failing test |
|---|---|---|---|
| T-0164-M1 | packages/dev/src/integrate.ts | the rerun after the merge was recorded added its "merged as" lines again (the `previous.result === "merged"` check replaced by `false`) | `dev/integrate rerun after a kill > merge: a kill at merged-saved, then a rerun, merges once` |
| T-0164-M2 | packages/dev/src/settings.ts | the default hook that removes the gate worktree ran without checking the worktree exists | `dev/cleanup rerun after a kill > a kill after hook 2, then a rerun, leaves nothing behind` |

## T-0163 — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0163-M2 | packages/dev/test/gate.test.ts | the hook remover deleted a hook it had not installed (identity check replaced by `true`) | `review test hooks > a test that ends late removes only the hooks it installed` |
| T-0163-M3 | packages/dev/test/gate.test.ts | the out-of-time test's clock moved on a call its own reviewer did not make (own-call check removed) | `dev/review hardening > runs that cannot fit in the step deadline are skipped and a person decides` |

## T-0159 — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0159-M4 | packages/dev/src/schedule.ts | every refill of the last free slot went by turn (the check for a running oldest-plan-slot task removed) | `dev scheduling > once the repository is full, a freed slot goes by priority; only the reserved slot goes by turn` |
| T-0170-M1 | packages/dev/src/actions.ts | the old action name `hold` was still declared next to `pause` | `dev:pause and dev:resume > dev:hold and dev:release are no longer actions` |

## T-0164 rework 1 — a batch leader killed after the push

| id | file | mutation | failing test |
|---|---|---|---|
| T-0164-M3 | packages/dev/src/integrate.ts | a task whose merge a dead leader already landed was not looked up on main (`alreadyOnMain` result ignored), so it merged its commit again and reported someone else's sha | `a batch leader killed after the push > the leader and the tasks queued behind it each end merged once, on a fast-forwarded main clone` |
| T-0164-M4 | packages/dev/src/integrate.ts | the leader's replay dropped the "integrated in a batch with" line (`previousBatch.length === 0` replaced by `true`) | `a batch leader killed after the push > the leader and the tasks queued behind it each end merged once, on a fast-forwarded main clone` |

## T-0173 — TUI follow-ups 2

| id | file | mutation | failing test |
|---|---|---|---|
| T-0173-M1 | packages/dev/src/service.ts | the one-time pass left a repository without `activeTasks` uncounted (the `undefined` check replaced by `false`) | `the repo type > a repository stored without a running-task count shows running for a task already running` |

## T-0181 — MUTATIONS.md merges as a union

| id | file | mutation | failing test |
|---|---|---|---|
| T-0181-M1 | .gitattributes | the `merge=union` lines emptied out | `dev/integrate > two branches that each append a row to a MUTATIONS.md table merge, keeping both rows` |
## T-0164 rework 3 — the batch result is left before the push

| id | file | mutation | failing test |
|---|---|---|---|
| T-0164-M5 | packages/dev/src/integrate.ts | the candidate-with-main's-tree guard never fired (condition replaced by `false`) | `a candidate with nothing left to merge > merge: a change already on main under another message is already on main, not merged again` (and the squash one) |
| T-0164-M6 | packages/dev/src/integrate.ts, packages/dev/src/integration-queue.ts | a dead leader's pending result was never taken as landed and the subject lookup was off (`landed` returns `false`, `alreadyOnMain` ignored) | `a batch leader killed after the push > merge: the leader and the tasks queued behind it each end merged once, on a fast-forwarded main clone` (and the squash one) |
| T-0175-M2 | packages/dev/src/commands.ts | a task edit with an empty command input opened the editor instead of refusing | `operad mcp > task edit takes the new brief as command input and refuses an empty one` (packages/mcp/test/server.test.ts; the run hangs on the editor and times out) |

## T-0116 — main action order

| id | file | mutation | failing test |
|---|---|---|---|
| T-0116-M1 | packages/dev/src/actions.ts | `merge` ranked first in every waiting state (the ready-to-merge check removed) | `the order of the actions > a waiting for a rework answer task offers dev:rework first` |
| T-0116-M2 | packages/engine/src/views/presentation.ts | the views listed actions in plugin order (the sort by rank removed) | `the order of the actions > the views list a confirmed plan's actions in the same order, auto first` (packages/dev/test/action-order.test.ts) |
## T-0176 — repository throughput

| id | file | mutation | failing test |
|---|---|---|---|
| T-0176-M1 | packages/dev/src/throughput.ts | the percentile took the floor of the rank instead of the ceiling | `repository metrics > percentiles use the nearest rank` |
| T-0176-M2 | packages/dev/src/throughput.ts | the time waiting for a turn was not taken out of the integrate time | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0176-M3 | packages/dev/src/throughput.ts | a task merged before the window but written again inside it was counted | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0176-M4 | packages/dev/src/throughput.ts | every write of a waiting task counted as a new stop (the check for an already waiting task removed) | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0176-M5 | packages/dev/src/throughput.ts | the last-24-hours count began 23 hours back instead of 24 | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0176-M6 | packages/dev/src/throughput.ts | the cost per merge used the task's last cost and not the sum of its attempts | `repository metrics > a reworked task costs every attempt, and a stop keeps the reason dev recorded` |
| T-0176-M7 | packages/dev/src/throughput.ts | a spent retry was reported as `retry` instead of its recorded cause | `repository metrics > a reworked task costs every attempt, and a stop keeps the reason dev recorded` |
| T-0176-M8 | packages/dev/src/throughput.ts | the hourly buckets went back to including their start and not their end, so a merge at `now` was in the summary and in no row | `repository metrics > the last-24-hours count is the sum of the hourly rows at both ends of the window` |
## T-0194 — `--after` across plans and repositories

| id | file | mutation | failing test |
|---|---|---|---|
| T-0194-M1 | packages/dev/src/schedule.ts | the dependency lookup was limited to the repository's own tasks | `--after across plans and repositories > a task of another repository blocks until it merges and the note names the repository` |
| T-0194-M2 | packages/dev/src/service.ts | the cycle walk ignored the tasks of other repositories | `--after across plans and repositories > a task cannot follow itself or close a cycle; an unknown task is refused` |

## T-0060 — the dev flow compiler

| id | file | mutation | failing test |
|---|---|---|---|
| T-0060-M1 | packages/dev/src/flow-compiler.ts | a failed stage returned to the first work entry instead of the nearest work stage before it | `a failed review returns to the nearest work stage before it` |
| T-0060-M2 | packages/dev/src/settings.ts | removed the rule that a flow's last stage is human | `both hard rules refuse the flow by name` |

## T-0201 — rerun reads only this command's log

| id | file | mutation | failing test |
|---|---|---|---|
| T-0201-M1 | packages/dev/src/rerun.ts | read the failed names from byte 0 instead of the command's `logStart` (also T-0206-M3) | `dev/verify reruns only the failed tests > an earlier attempt's names in the run log do not stop this attempt's rerun` |

## T-0177

| id | file | mutation | failing test |
|---|---|---|---|
| T-0177-M1 | packages/dev/src/standing.ts | only a proposed task with an `openedBy` was a pending item | `a proposed task is pending > a task added by \`task add\` is pending with confirm and cancel, drawn waiting, and leaves on confirm` |
| T-0177-M2 | packages/dev/src/marks.ts | a confirmed plan never read `waitingCount` (threshold raised to 99) | `a proposed task is pending > a task waiting at a stop also turns the plan row waiting` |
| T-0177-M3 | packages/dev/src/service.ts | `confirmTask` did not refresh the plan's counts | `a proposed task is pending > a task added by \`task add\` is pending with confirm and cancel, drawn waiting, and leaves on confirm` |

## T-0177 — rework 2

| id | file | mutation | failing test |
|---|---|---|---|
| T-0177-M5 | packages/dev/src/standing.ts | a draft plan's proposed tasks were listed as task items again (draft grouping skipped) | `a proposed task is pending > a draft plan keeps its own mark and note` |

## T-0206 — the check log and the worker log read only their tails

| id | file | mutation | failing test |
|---|---|---|---|
| T-0206-M4 | packages/dev/src/views.ts | started the worker-log tail at the end of the file, so the log section was empty | `dev views > the log section is the tail of the current attempt's worker log` |

## T-0110 — a git query that exits 0 with no output is asked again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0110-M1 | packages/dev/src/service.ts | `gitPrinting` stopped rerunning a git query that exited 0 with no output | `git that succeeds without printing > repo add runs a query again when git exits 0 and prints nothing` |
| T-0110-M2 | packages/dev/src/service.ts | `addRepository` dropped git's stderr from the "not a git work tree" refusal | `repo add reports git's stderr > a failing rev-parse puts its stderr in the refusal` |

## T-0147 — git that exits 0 and prints nothing is run again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0147-M1 | packages/dev/src/git.ts | the empty-output rerun loop never ran (`attempt < 1`) | `git that exits 0 and prints nothing > headOf returns the commit after empty answers` (also the `dev/work` no-worktree test and the two `repo add` tests) |
| T-0147-M2 | packages/dev/src/git.ts | every command was treated as one that must print (`printsOnSuccess` returned true) | `git that exits 0 and prints nothing > a query allowed to print nothing is run once` |
| T-0147-M3 | packages/dev/src/git.ts | the rerun bound was one too many (`attempt <= GIT_EMPTY_ATTEMPTS`) | `git that exits 0 and prints nothing > a query that never prints fails with git's words and says it was empty` |

## T-0210 — follow-ups from the flow-stops reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0210-M1 | packages/dev/src/steps.ts | a step of a paused and resumed run could still write the ready task (the no-claim check allowed it) | `dev:pause and dev:resume > a step of the paused run cannot write the task after it was resumed` |
| T-0210-M2 | packages/dev/src/followups.ts | `paused` was not an open phase, so follow-ups were proposed while a task was paused | `review follow-ups > nothing is proposed while a task is open` |
| T-0210-M3 | packages/dev/src/steps.ts | a merge conflict met by the worktree step kept the review-failed count | `dev/worktree > a conflict with main resets the review-failed count; a clean merge keeps it` |
| T-0210-M4 | packages/dev/src/schedule.ts | a merge wait stayed marked as answered automatically when the repository's settings are invalid | `dev scheduling > a merge wait is marked as answered automatically only at auto merge` |
| T-0210-M5 | packages/dev/src/schedule.ts | a task that left running kept the mark of the reserved slot | `dev scheduling > a task that waits gives up the reserved slot, so a resumed task does not hold it twice` |
| T-0210-M6 | packages/dev/src/model.ts | a task stored with the old phase `held` was not read as paused | `dev:pause and dev:resume > a task stored with the old phase held reads as paused and can be resumed` |
| T-0210-M10 | packages/dev/src/service.ts | the release in task update did not refresh the plan's cached counts | `dev:pause and dev:resume > task update --after releases a task waiting on a cancelled dependency` |
| T-0210-M12 | packages/dev/src/service.ts | the plan start was written from the plan read before the repository lock, losing a change made while it waited | `dev scheduling > recording a plan start keeps a plan change made while it waits for the lock` |
| T-0210-M13 | packages/dev/src/schedule.ts | the area queue always followed the turn order, ignoring the kept slot's order | `dev scheduling > the tasks ahead follow the order of the kept slot when it is the next start` |
| T-0194-M3 | packages/dev/src/service.ts | a cross-repository `--after` change took only its own repository's lock | `--after validation under races and removed repositories > two cross-repository updates at once cannot close a cycle` (a race; it failed in 3 of 3 runs) |
| T-0194-M4 | packages/dev/src/service.ts | a dependency's repository was no longer required to be registered | `--after validation under races and removed repositories > a task of a removed repository cannot be named` |
| T-0188-M9 | packages/dev/src/chat.ts | the worktree step moved the chat's directory again when it already had a worktree (both already-moved checks removed) | `dev/chat_worktree > opens work/chat-<id>, moves the working directory there once, and it is writable there` |
| T-0188-M10 | packages/dev/src/chat.ts | dev:chat made the chat writable in the main clone | `dev:chat > creates a chat under the repository, in the main clone, read-only` |

## T-0060 — rework 3: named flows, beforeAttempt, the human rule

| id | file | mutation | failing test |
|---|---|---|---|
| T-0060-M4 | packages/dev/src/schedule.ts | every task started the repository's `default` flow, ignoring its plan's `flow` | `a plan's flow selects a named repository flow` |
| T-0060-M5 | packages/dev/src/steps.ts | `beforeAttempt: "merge-main"` did nothing before the worker ran | `dev/work > beforeAttempt merge-main merges the latest main; none leaves it alone` |
| T-0060-M6 | packages/dev/src/settings.ts | required a flow's last user stage to be human again | `a flow with no human stage is valid and ends at integrate` |

## T-0060 — rework 6: a non-final human stage is valid

| id | file | mutation | failing test |
|---|---|---|---|
| T-0060-M7 | packages/dev/src/settings.ts | restored the removed rule that a flow's last user stage must be human, so a non-final human stage was refused | `[human, check] loads and compiles human -> check -> integrate` |
| T-0131-M1 | packages/dev/src/gate.ts | used the flat `retrySecs` for every wait instead of `reviewWaitMs` | `dev/review hardening > each further wait of an unavailable model doubles` |
| T-0131-M2 | packages/dev/src/timeouts.ts | removed the 30-minute cap in `reviewWaitMs` | `review waits > double from retrySecs and stop at the cap` |
| T-0131-M3 | packages/dev/src/timeouts.ts | set `MAX_REVIEW_WAITS` back to 36 | `review waits > the give-up point is about the time it was (about 90 minutes at the default)` |

## T-0228 — a resumed branch with unchecked work goes on to verify

| id | file | mutation | failing test |
|---|---|---|---|
| T-0228-M1 | packages/dev/src/steps.ts | work that added no commit always ended `nothing`, even on a branch with unchecked commits | `work that ends with no new commit > a branch with unchecked work goes on to verify, and says why` |
## T-0227 — a cancelled task ends its run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0227-M1 | packages/dev/src/schedule.ts | the tick did not end a run still active on a cancelled task | `a run still active on a cancelled task is ended by the tick` |
| T-0227-M3 | packages/dev/src/service.ts | cancel did not pass the task's stored flow graph to the run control | `cancelling a task through MCP ends a run of the flow the task stored` |
## T-0061 — choosing a flow

| id | file | mutation | failing test |
|---|---|---|---|
| T-0061-M1 | packages/dev/src/service.ts | `task update --flow` was allowed after the task's first attempt | `a flow changes only before the first attempt` |
| T-0061-M2 | packages/dev/src/schedule.ts | every task started the repository's `default` flow, ignoring its own and its plan's `--flow` | `a task takes its own flow, then its plan's, then default` |
| T-0061-M3 | packages/dev/src/schedule.ts | a ready task with an undefined flow was given no reason on its row and its plan's row | `an undefined flow does not start, and the rows say why` |
| T-0061-M4 | packages/dev/src/schedule.ts | rows named the flow even when the repository defines only the default one | `rows and the brief name the flow only when the repository defines more than one` |
| T-0061-M5 | packages/dev/src/schedule.ts | the flow label was not kept for a cancelled task, so its row and Brief named no flow | `a task cancelled before any tick still names its flow` |

## T-0062 — stage settings and TS flows

| id | file | mutation | failing test |
|---|---|---|---|
| T-0062-M1 | packages/dev/src/gate.ts | a review stage's `later` args were never used | `dev/review > stage parameters > a review stage's later args are used from the second round, and only then` |
| T-0062-M2 | packages/dev/src/gate.ts | a check stage's `rerun` was ignored and `check.rerun` always used | `dev/review > stage parameters > a check stage's rerun overrides check.rerun and falls back without it` |
| T-0062-M3 | packages/dev/src/steps.ts | a work stage's `brief` was not appended to the worker's prompt | `dev/work > a work stage's brief ends the prompt; a stage without one adds nothing` |
| T-0062-M4 | packages/dev/src/gate.ts | a review stage's `grading` was ignored and the flow's own entry always read | `dev/review > stage parameters > a review stage's grading names the review.json entry; without it the flow's own is read` |
| T-0062-M5 | packages/dev/src/project-flows.ts | a name defined in dev.json and as a TS file was accepted | `a name defined in dev.json and as a TS file is refused, and plan add says so` |
| T-0062-M6 | packages/dev/src/project-flows.ts | a step other than integrate could lead to the end of a TS flow | `a TS flow that leads to the end from another step than integrate is refused` |
| T-0062-M7 | packages/dev/src/schedule.ts | the scheduler did not declare the repository's TS flows | `a ready task of a plan that names a TS flow starts it` |
| T-0062-M8 | packages/dev/src/commands.ts | `--flow default` returned before the refusal of a clashing TS default flow was read | `--flow default is refused when a TS default flow clashes with dev.json` |
| T-0062-M9 | packages/dev/src/project-flows.ts | a TS flow's review step got no grading of the flow's name | `a TS flow's review step reads the grading of the flow's name unless it names one` |
## T-0224 — a result that is not the code goes to the machine's load, not to the worker

| id | file | mutation | failing test |
|---|---|---|---|
| T-0224-M1 | packages/dev/src/notcode.ts | a result counted as a test timeout when only one failed test (not every one) reached the timeout | `classifyCheck > one failed test that was quick: the code` |
| T-0224-M2 | packages/dev/src/gate.ts | verify never told the flaky-test count that the machine was busy, so passes under load counted toward a task | `a test that passes on rerun under load is recorded and proposes no task` |
| T-0224-M3 | packages/dev/src/steps.ts | a work step that ended on a dropped model connection was recorded as an ordinary harness failure | `a dropped model connection is retried once by dev/retry, not sent to a person` |
| T-0224-M4 | packages/dev/src/integrate.ts | an integration check that was not the code twice was sent back to work as a rework | `an integration check killed by a signal twice waits for a person, not for the worker` |
| T-0224-M5 | packages/dev/src/notcode.ts | let the wait for a quiet machine end while the load was still high | `runCheckSteadily > a second timeout goes to a person, after the load stayed high past an hour` |
| T-0224-M6 | packages/dev/src/integrate.ts | a batch check that was not the code twice fell back to the one-by-one path instead of waiting for a person | `dev/integrate > a batch check that is not the code twice waits for a person and does not fall back` |
| T-0188-M18 | packages/dev/src/chat.ts | `dev:chat` accepted a harness that is not loaded | `dev:chat > the harness must be loaded: one that is not is refused and the loaded ones are named` |
| T-0188-M19 | packages/dev/src/chat.ts | the chat profile did not deny the `operad` command | `dev:chat > the profile keeps the agent out of the operad command` |
| T-0188-M28 | packages/dev/src/chat.ts | `dev:chat` no longer refused harness-radian by name | `dev:chat > harness-radian is refused with the reason, whether given or the only one loaded` |
| T-0152-M1 | packages/dev/src/service.ts | `recordMergeReported` stopped checking the mark under the lock, so every caller claimed it | `a scheduler line prints once > the merge mark goes to one claimant, as when another process races a pass` |
| T-0152-M2 | packages/dev/src/service.ts | `recordPlanFinishedReported` stopped checking the mark under the lock | `a scheduler line prints once > the finished mark goes to one claimant` |
| T-0152-M3 | packages/dev/src/schedule.ts | `runScheduler` ran every asked pass at once instead of one after another | `a scheduler line prints once > a pass asked for while one runs runs once after it, never beside it` |

## T-0216 — a rework's wait for its worker is shown

| id | file | mutation | failing test |
|---|---|---|---|
| T-0216-M2 | packages/dev/src/marks.ts | a task waiting for its worker kept the `running` mark | `dev/work with workers > a rework whose worker is busy shows the wait and the holding task until it is released` |
| T-0250-M2 | packages/dev/src/service.ts | `refreshPlanCounts` rethrew SQLITE_BUSY after the task was already written | `a task that was written is not reported as failed when the plan counts hit a busy store` |
| T-0250-M5 | packages/dev/src/service.ts | `writePlan` rethrew SQLITE_BUSY from the repository-count refresh after the plan was written | `a plan that was confirmed is not reported as failed when the repository counts hit a busy store` |

## T-0260 — a verify and a review run on the worker's last commit

| id | file | mutation | failing test |
|---|---|---|---|
| T-0260-M1 | packages/dev/src/steps.ts | the work step kept the earlier verify result when the worker had committed past the verified commit | `work that ends with no new commit > a commit the worker makes last is verified, not answered by the verify of the commit before it` |
## T-0240 — the Log section is readable

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M1 | packages/dev/src/views.ts | a leading `cd <worktree>` was kept in a shown command | `dev views > a leading cd into the task's worktree is dropped, and its paths are relative; other cd targets stay` |
| T-0240-M2 | packages/dev/src/views.ts | the worktree path inside a command stayed absolute | `dev views > a leading cd into the task's worktree is dropped, and its paths are relative; other cd targets stay` |
| T-0240-M3 | packages/dev/src/views.ts | a multi-line command lost its `(+N lines)` count | `dev views > a multi-line command shows its first line and the count of lines left; a long one-liner is cut` |
| T-0240-M4 | packages/dev/src/views.ts | a long one-line command was not cut at 160 characters | `dev views > a multi-line command shows its first line and the count of lines left; a long one-liner is cut` |
| T-0240-M5 | packages/dev/src/views.ts | the command was not set in inline code | `dev views > a tool call is one line with what ran and how long it took` |
| T-0240-M6 | packages/dev/src/views.ts | a turn end without agent text was shown | `dev views > a run of tool turns shows no turn end; a turn end after the agent's text and the result stay` |

## T-0240 — rework: multi-line log commands and code spans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M13 | packages/dev/src/views.ts | blank lines of a command were not counted in the lines left | `dev views > a multi-line command shows its first line and the count of lines left; a long one-liner is cut` |
## T-0246 — a cancelled task's run ends when the settings cannot be read

| id | file | mutation | failing test |
|---|---|---|---|
| T-0246-M1 | packages/dev/src/schedule.ts | the sweep of cancelled tasks' runs ran after the settings were read, so unreadable settings skipped it | `a run on a cancelled task is ended even when the repository's settings cannot be read` |
| T-0122-M2 | packages/dev/src/views.ts | a plan listed a Tasks section again | `dev views > a plan loads its request and has no tasks section` |
| T-0260-M2 | packages/dev/src/gate.ts | review accepted a report whose sha was not the checked commit | `dev/review > a report whose sha is not the checked commit is refused` |

## T-0240 — rework 10: turn ends and blank command lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M14 | packages/dev/src/views.ts | a turn end with stop reason `tool_use` was shown when the agent had text | `dev views > the agent's text, a tool error's first line and a turn's end are shown; tool output is not` |
| T-0240-M15 | packages/dev/src/views.ts | leading and trailing blank lines of a command were trimmed away before the count | `dev views > a multi-line command shows its first line and the count of lines left; a long one-liner is cut` |
| T-0240-M17 | packages/dev/src/views.ts | the cd prefix pattern matched across line breaks (`\s*`), eating a blank line after it | `dev views > a multi-line command shows its first line and the count of lines left; a long one-liner is cut` |
| T-0239-M3 | packages/dev/src/marks.ts | a task whose step waits for a check place kept the `checking` mark | `dev views > a task whose check waits for a place says so, with how many are ahead, until it takes the place` |
| T-0239-M4 | packages/dev/src/places.ts | a check that took its place did not end its report to the kernel before the command started | `check places > a waiting check tells the kernel and the task its place group until it takes the place` |
| T-0239-M8 | packages/dev/src/place-wait.ts | counting the waiters and saving the wait record was not one locked turn, so two checks reaching a held place together both showed 0 ahead | `dev views > a task whose check waits for a place says so, with how many are ahead, until it takes the place` |
| T-0260-M3 | packages/dev/src/gate.ts | review accepted a report that named no commit | `dev/review > a report that names no commit is refused` |

## T-0174 — a failed test seen under load opens no flaky task

| id | file | mutation | failing test |
|---|---|---|---|
| T-0174-M1 | packages/dev/src/flaky.ts | `busyLoad` ignored the start reading and looked only at the end | `a flaky test proposes a task > a failure seen above the load limit opens no task and says it was skipped` |
| T-0174-M2 | packages/dev/src/flaky.ts | the default limit was the core count instead of twice it | `a flaky test proposes a task > a failure below the load limit opens the flaky task as before` |
| T-0174-M3 | packages/dev/src/settings.ts | `check.flakyLoadLimit` was accepted but not read from the settings | `a flaky test proposes a task > check.flakyLoadLimit is read and validated` |
| T-0174-M4 | packages/dev/src/notcode.ts | the end reading was the start reading, so a check that ended quiet looked busy | `runCheckSteadily records the load > the start and the end of the command, each as it was read` |
| T-0174-M5 | packages/dev/src/flaky.ts | the skipped failure was left out of the check's own log | `dev/verify tells a result that is not the code from one that is > a test that passes on rerun under load is recorded and proposes no task` |
## T-0116 — rework 2

| id | file | mutation | failing test |
|---|---|---|---|
| T-0116-M3 | packages/tui/src/actions.ts | the main action was the first action again (the skip of ending actions removed) | `the main key skips an action that ends the object, and says none is available when only it is left` (packages/tui/test/actions.test.ts) |

## T-0288 — a stopped run's task waits

| id | file | mutation | failing test |
|---|---|---|---|
| T-0288-M1 | packages/dev/src/announce.ts | the announce step no longer marked a running or review task waiting | `dev.waiting > a task still in review says it waits once its wait is announced` (packages/dev/test/waiting.test.ts) |
| T-0288-M2 | packages/dev/src/retry.ts | a recovered run that gave up kept the phase it had | `a spent retry hands the task to a person > a recovered run that gives up says waiting, not the phase it had` (packages/dev/test/retry.test.ts) |
| T-0288-M3 | packages/dev/src/schedule.ts | a review task whose run waited for a person was left in review | `a task in review follows its run > a run waiting for a person makes it waiting` (packages/dev/test/schedule.test.ts) |
| T-0288-M4 | packages/dev/src/service.ts | reopening a task refused a review task whose run ended | `a task in review follows its run > a run that ended is repaired like a running task's` (packages/dev/test/schedule.test.ts) |
| T-0288-M5 | packages/dev/src/service.ts | releasing a claim refused a review task with no run | `a task in review follows its run > with no run at all it goes back to ready` (packages/dev/test/schedule.test.ts) |
## T-0292 — check-load follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0292-M1 | packages/dev/src/mainclone.ts | a rerun that finds the sha already in HEAD never compared the lock marker, so it skipped the missed install (the marker check replaced by `false`) | `a kill between the fast-forward and the install is repaired by the rerun` (packages/dev/test/mainclone.test.ts) |

## T-0130 — the actions a waiting task offers

| id | file | mutation | failing test |
|---|---|---|---|
| T-0130-M1 | packages/dev/src/actions.ts | `dev:reverify` was offered on every waiting task instead of only on a wait that takes it | `the actions a waiting task offers > the default flow: a task offers exactly the actions its wait takes` |
| T-0130-M2 | packages/dev/src/flow-compiler.ts | `wait_review_unavailable` took `reverify` in its choices but had no edge for it | `reverify from wait_review_unavailable > runs the reverify step, then verify, then review` |
| T-0130-M3 | packages/dev/src/refusals.ts | an action the current wait did not take got no line, so the action ran and answered the wait | `an action the current wait does not take > is refused in the task's words, naming what it can do, with no run id` |
| T-0130-M4 | packages/dev/src/waits.ts | the wait a task records was ignored, so an ordinary wait after a timed-out review was named by the older review record | `an action the current wait does not take > a generic wait after a stopped timed-out review takes reverify too` |
## T-0294 — the flaky-task gate test reads an injected quiet load

| id | file | mutation | failing test |
|---|---|---|---|
| T-0294-M1 | packages/dev/test/gate.test.ts | the injected load was a busy one (18 on 10 cores) again, so the rerun passes never counted | `dev/verify reruns only the failed tests > a test that reaches check.flakyTask is proposed in the flaky-tests plan, with no notice` (packages/dev/test/gate.test.ts) |
| T-0174-M6 | packages/dev/src/flaky.ts | the proposal loop ignored which tests this check saw under load, so an older idle count could still open a task | `a flaky test proposes a task > a failure seen under load opens no task from an earlier idle count` |

## T-0295-check-places-fifo — checks take places in the order they began to wait

| id | file | mutation | failing test |
|---|---|---|---|
| T-0295-M1 | packages/dev/src/places.ts | a check took a free place even when an earlier check still waited | `check places are served in the order checks began to wait > a, b, c take places in the order they began to wait, even when c looks first` |
| T-0295-M2 | packages/dev/src/place-order.ts | an entry whose process is dead still counted as waiting | `check places are served in the order checks began to wait > a waiter whose process is dead is skipped and its entry removed` |
| T-0295-M3 | packages/dev/src/places.ts | a cancelled check kept its entry until it looked again | `check places are served in the order checks began to wait > a cancelled waiter leaves the order at once` |
| T-0295-M4 | packages/dev/src/places.ts | the ahead count passed to the task's row was always 0 | `check places are served in the order checks began to wait > a, b, c take places in the order they began to wait, even when c looks first` |
| T-0295-M5 | packages/dev/src/places.ts | the repository's pool ignored the order | `check places are served in the order checks began to wait > the repository's own pool follows the order too` |
| T-0295-M6 | packages/dev/src/places.ts | a waiting check reported itself to the kernel without the number of checks ahead of it in the disk order | `check places are served in the order checks began to wait > a waiting check tells the kernel how many are ahead of it in the order` |
| T-0267-M1 | packages/dev/src/commands.ts | re-broke TK0019-M7 (`task edit`/`task update` looked a task up by its bare id) with the in-process cli tests | `operad with the dev plugin > task edit and update resolve the repository like every other command` (also three more in cli.test.ts) |
| T-0267-M2 | packages/dev/src/model.ts | re-broke TK0011-M9 (`PLAN_ID`/`TASK_ID` rejected the old `PL`/`TK` form) | `operad with the dev plugin > show and dev:confirm take an old id, and an id is matched exactly` |
| T-0267-M3 | packages/dev/src/views.ts | re-broke waiting-notices-M8 (`showRepository` always false) | `operad with the dev plugin > lists name the repository once more than one is registered` |
## T-0290 — verify checks the branch's current head

| id | file | mutation | failing test |
|---|---|---|---|
| T-0290-M1 | packages/dev/src/gate.ts | the replay of a same-run result no longer compared the recorded commit with the branch head (`attempt.verified === sha` replaced by `true`) | `dev/verify > a commit that lands after a pass in the same run is checked, not replayed (T-0290)` (packages/dev/test/gate.test.ts) |

## T-0297 — follow-ups from the flaky-test work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0297-M1 | packages/dev/src/git.ts | `emptyIsSuccess` no longer accepted an empty `ls-remote` as a real answer | `dev init check > a reachable remote without the main branch is a failed check that writes nothing` |
| T-0297-M2 | packages/dev/src/git.ts | `ls-remote` was no longer treated as a query whose output is expected | `dev init check > an empty answer from the remote query is asked again` |
| T-0297-M3 | packages/dev/src/git.ts | `remote` with no arguments was again treated as a query whose output is expected | `git that exits 0 and prints nothing > a repository with no remote is not asked five times` |
| T-0297-M4 | packages/dev/src/flaky.ts | `noticed` was written but no longer checked before returning a proposal notice | `a flaky test proposes a task > a proposal that keeps failing returns its notice only once for the same count` |
| T-0297-M5 | packages/dev/src/flaky.ts | a missing `check.flakyPlan` fell back to the flaky-tests plan with no notice | `a flaky test proposes a task > check.flakyPlan that names no plan says so and still proposes in flaky-tests` |
| T-0297-M6 | packages/dev/src/flaky.ts | the test-file search descended into `node_modules` again | `a flaky test proposes a task > a test whose file the log does not give is found by name in the test files, else the file is unknown` |
| T-0297-M7 | packages/dev/src/check.ts | the init check used a git runner of its own that did not ask again after an empty success | `dev init check > an empty answer from the remote query is asked again` |
| T-0291-M1 | packages/dev/src/schedule.ts | auto merge answered a human-stage wait whose check had failed | `dev scheduling > auto merge answers the wait of a configured human stage in a flow without review` |
| T-0291-M2 | packages/dev/src/schedule.ts | auto merge answered a wait after a later review had failed, taking it for the human stage | `dev scheduling > auto merge answers a human stage that a later review follows, until that review has run` |

## T-0278 — the repository chat's harness is a choice

| id | file | mutation | failing test |
|---|---|---|---|
| T-0278-M1 | packages/dev/src/chat.ts | the harness argument dropped its `enum`, so a free-text name reached the run's refusal instead of the schema | `dev:chat > a harness outside the choice is refused by the schema before the run` |

## T-0301 — a task opened from a chat works in the chat's worktree

| id | file | mutation | failing test |
|---|---|---|---|
| T-0301-M1 | packages/dev/src/steps.ts | the work worktree step prepared a worktree named by the task id, not the chat worktree the task names | `task add --chat > the task's worktree step uses the chat's worktree and branch` |
| T-0301-M2 | packages/dev/src/chat.ts | `chatWorktreeOf` no longer refused a chat that has no worktree yet | `task add --chat > a chat without a worktree, or one that does not exist, is refused and adds no task` |
| T-0301-M3 | packages/dev/src/chat.ts | `chatWorktreeOf` accepted a chat whose recorded worktree no longer exists | `task add --chat > a chat whose recorded worktree was removed is refused` |
| T-0301-M4 | packages/dev/src/integrate.ts | cleanup exported the chat worktree as the task's worktree, so the after-merge hook removed it | `task add --chat > cleanup after the merge leaves the chat's worktree and branch` |

`packages/harness/claude/acceptance/` was removed by T-0266, so the finding about it has no code left to mutate.
## T-0293 — a task whose run is gone and flow is missing waits

| id | file | mutation | failing test |
|---|---|---|---|
| T-0293-M4 | packages/dev/src/schedule.ts | a task whose run was gone and whose flow was not defined stayed running | `dev scheduling > a task in review follows its run > a run that is gone and a flow that is not defined leave it waiting for a person` (packages/dev/test/schedule.test.ts) |
| T-0293-M6 | packages/dev/src/views.ts | the waiting task's row showed only the ready task's flow hold, so a waiting task with no run lost the note that names its missing flow | `dev scheduling > a task in review follows its run > a run that is gone and a flow that is not defined leave it waiting for a person` (packages/dev/test/schedule.test.ts) |
| T-0298-M1 | packages/dev/src/service.ts | cancelTask threw on a result that was already true instead of succeeding | `dev plans and tasks > a task added to a confirmed plan waits for its own confirm` |
| T-0298-M2 | packages/dev/src/views.ts | an older run's unrecorded group became a phantom attempt numbered past the later ones | `dev views > a group nobody recorded in an older run is not numbered past a later attempt` |
| T-0298-M3 | packages/dev/src/views.ts | the total row showed `0s` when no attempt's run could be read | `dev views > the total row shows a dash when no attempt's run can be read` |
| T-0298-M4 | packages/dev/src/refusals.ts | confirming a finished plan was refused instead of already true | `a finished plan > is a confirmed plan: confirming it again is already true, not a refusal` |

## T-0268 — no incident replays

| id | file | mutation | failing test |
|---|---|---|---|
| T-0268-M1 | packages/dev/src/retry.ts | a retry that waits for a step to be loaded set the task's phase to waiting, as if a person were asked | `a step that is not loaded, for several tasks > within the bound every task stays running and nothing waits for a person; once loaded each continues` |
| T-0302-M4 | packages/dev/src/service.ts | a recount kept the stored cost total instead of recomputing it from the tasks | `dev views > a refresh heals a plan total that drifted, and a malformed total shows no cost` |

## T-0306 — a task whose integrate step works shows integrating and offers only cancel

| id | file | mutation | failing test |
|---|---|---|---|
| T-0306-M1 | packages/dev/src/model.ts | `isIntegrating` no longer read the attempt's integrate mark, so the row state stayed `waiting` and the four wait actions stayed offered | `a task while its integrate step works > shows integrating and offers only cancel, then waits for answer again when the mark clears` |

## T-0310 — an integrating task stays in the active task filter

| id | file | mutation | failing test |
|---|---|---|---|
| T-0310-M1 | packages/dev/src/model.ts | the active filter was built from `TASK_PHASES` again, so an integrating row matched no declared filter | `every state a task row can show is in exactly one declared task filter` |
## T-0311 — a plan's auto level shows once, in the badge

| id | file | mutation | failing test |
|---|---|---|---|
| T-0311-M1 | packages/dev/src/model.ts | `planNote` put `plan.auto` back in the note, so a plan row showed the level twice | `dev views > the plan note leaves the auto level to the badge, and the total leaves cancelled tasks out` |

## T-0316 — a ready task held by a slot limit says what holds it

| id | file | mutation | failing test |
|---|---|---|---|
| T-0316-M1 | packages/dev/src/views.ts | `waitNote` no longer returned the task's `slotHeld`, so a ready task held by its plan's slot showed no reason | `a ready task says what holds it back > the plan's slot names the running task and then how many more` |
## T-0315 — a review does not pass with a major finding

| id | file | mutation | failing test |
|---|---|---|---|
| T-0315-M1 | packages/dev/src/rework.ts | a first review moved a non-critical finding in an untouched file out of the failing set again (the per-file rule back) | `dev/review rework rounds > a major finding in a file the change does not touch fails the first review (T-0315)` and four more |
| T-0315-M2 | packages/dev/src/gate.ts | a flow whose grading sets no fixLevel kept dev.json's level instead of the strictest the repository configures (`strictestElsewhere` removed) | `dev/review > review.json > a flow with no level of its own never reviews with a weaker one (T-0315)` |

## T-0317 — the worker's final message is readable in full

| id | file | mutation | failing test |
|---|---|---|---|
| T-0317-M1 | packages/dev/src/steps.ts | the work step no longer copied the harness's `finalMessage` onto the attempt | `dev/work > the worker's final message is kept whole on the attempt (T-0317)` |

## T-0272 — dev links no workspace packages itself

| id | file | mutation | failing test |
|---|---|---|---|
| T-0272-M1 | packages/dev/src/gate.ts | a checkout made with no `prepare` was given `node_modules` links to its workspace packages again | `a change spanning two packages > no prepare: the review checkout is a plain checkout with no links of its own` |
| T-0318-M1 | packages/dev/src/views.ts | the task row's `wait` field left out (the wait text only in the note) | `dev views > the wait reason is its own field, whole, and a row that waits for nothing has none (T-0318)` and the integrate wait test |
## T-0274 — dev's finished rows carry a mark

| id | file | mutation | failing test |
|---|---|---|---|
| T-0274-M5 | packages/dev/src/marks.ts | a removed repository returned `todo` instead of `cancelled`, so a finished row had no finished mark | `task badge > every finished row carries the mark that says how it ended` |

## T-0341 — task edit waits for standard input only as long as it says

| id | file | mutation | failing test |
|---|---|---|---|
| T-0341-M1 | packages/dev/src/commands.ts | `task edit` read an open standard input without its deadline, as before | `operad with the dev plugin > task edit uses $EDITOR when stdin stays open past its wait` (the test timed out after 30 s on the old code) |
| T-0341-M2 | packages/dev/src/commands.ts | a bounded read that timed out and had no editor fell through to the editor error instead of naming the standard-input wait | `operad with the dev plugin > task edit with an open stdin and no editor fails naming the wait` |
| T-0341-M3 | packages/dev/src/lock.ts | the repository lock error no longer said how long it waited before giving up | `the repository lock > a live holder past the deadline is a dev lock error naming its pid` |
## T-0340 — the real-binary CLI test stays under its timeout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0340-M1 | packages/dev/src/refusals.ts | the plan's second confirm said "nothing more to do", so the in-process confirm check no longer matched | `operad with the dev plugin > the real binary registers, plans, lists, shows and confirms` |

## T-0343 — integration checks take a freed place before verify checks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0343-M1 | packages/dev/src/place-order.ts | the kind was ignored in the wait order, so an integration queued behind a verify again | `check places are served in the order checks began to wait > integration checks take a freed place before verify checks, each first come first served` |
## T-0345 — a git that never exits is killed and named

| id | file | mutation | failing test |
|---|---|---|---|
| T-0345-M1 | packages/dev/src/git.ts | `runOnce` passed no timeout to `Bun.spawnSync`, so a git that never exits blocked as before | `a git that never exits > is killed at its limit and the error names the command, the directory and the time` |

## T-0343 — rework 1: the passed-over line survives the integration leaving the queue

| id | file | mutation | failing test |
|---|---|---|---|
| T-0343-M2 | packages/dev/src/places.ts | a verify no longer read the integration's last place grant, so it missed the passed-over line when the integration left the wait order first | `check places are served in the order checks began to wait > a verify says it was passed over when the integration leaves the wait order before the next look` |
## T-0333 — a chat's choice is called an agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0333-M1 | packages/dev/src/chat.ts | `dev:chat` still read its argument under the old `harness` name, so `--agent pi` was ignored and the first loaded agent was used | `dev:chat > the agent is the one given, else the first offered one that is loaded` |


## T-0342 — a chat's effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0342-M19 | packages/dev/src/chat.ts | `dev:chat` ignored the effort asked for | `dev:chat and the effort > a new chat starts with the agent's default effort, or the one asked for from that agent's list` |
| T-0342-M20 | packages/dev/src/chat.ts | `dev:chat` dropped the effort enum of the offered agents | `dev:chat and the effort > the effort argument is an enum of the offered agents' efforts` |
| T-0349-M2 | packages/dev/src/steps.ts | the work step did not wait for a worker-status note still being written before its final save, so the note could overwrite the step's result | `a work step that holds a worker's place and does not start it (T-0349) > a note still being written when the step ends does not overwrite the step's result` |

## T-0353 — a task cancelled in the integrate step ends cancelled

| id | file | mutation | failing test |
|---|---|---|---|
| T-0353-M1 | packages/dev/src/model.ts | `isIntegrating` ignored the task's phase, so a cancelled task whose attempt still carried the integrate mark showed `integrating` | `a task cancelled in the integrate step > cancelled while queued behind another integration ends cancelled and merges nothing` and `... cancelled while its integration check runs ends cancelled and merges nothing` |

## T-0356 — a finished standard-input read drops its deadline

| id | file | mutation | failing test |
|---|---|---|---|
| T-0356-M1 | packages/dev/src/stdin.ts | a read that finished before its deadline left the wait running instead of stopping it | `a standard-input read with a deadline > a read that finishes first stops the deadline's wait` |

## T-0360 — the shared process lines leave dev's log alone

| id | file | mutation | failing test |
|---|---|---|---|
| T-0360-M11 | packages/dev/src/views.ts | the shared text, thinking and tool output lines were read as agent text again | `dev views > the shared process lines add nothing to the log` |
## T-0359 — a task's log ignores the chat's live increment lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0359-M10 | packages/dev/src/views.ts | the live increment and tool output line types were no longer skipped, so they appeared in a task's Log | `the agent's text, a tool error's first line and a turn's end are shown; tool output is not` |

## T-0369 — the new-chat form narrows model and effort by agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0369-M5 | packages/dev/src/chat.ts | `dev:chat` left the `allOf` conditionals out of its schema | `dev:chat per-agent conditionals > one if/then per offered agent carries its lists and defaults` |
| T-0378-M17 | packages/dev/src/steps.ts | an unknown harness cost was read as 0 | `dev/work > an unknown cost (a subscription login) does not stop or block the work, and is not recorded as 0` |

## T-0376 — a started task waiting in a queue shows retry_wait

| id | file | mutation | failing test |
|---|---|---|---|
| T-0376-M1 | packages/dev/src/marks.ts | `runningMark` returned `blocked` again for `workerWait` | `task marks > running, work step waits for a worker another task holds` |

## T-0386 — flaky tasks take their rule, command and excerpt from the settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0386-M1 | packages/dev/src/flaky.ts | the excerpt was found by bun's `(fail) name [` prefix instead of the command's `failed.match` | `a repository with no bun, no scripts and no CLAUDE.md gets its excerpt, command and rule from its settings` |
| T-0386-M2 | packages/dev/src/flaky.ts | the brief wrote the "Reproduce it" block (a `bun test --rerun-each` line) when `failed.stress` was not set | `without stress the brief has no command and no sentence about <N>` |
| T-0386-M3 | packages/dev/src/flaky.ts | the rule file's path was not held inside the repository, so `../outside.md` was quoted | `without rule, or with a missing, empty or outside rule file, the brief quotes the built-in sentence` |
| T-0386-M4 | packages/dev/src/flaky.ts | the task was proposed with an area taken from `packages/<name>/` again | `the threshold proposes exactly one task with the expected brief` |
## T-0379 — a work stage's pool and per-pool task caps

| id | file | mutation | failing test |
|---|---|---|---|
| T-0379-M1 | packages/dev/src/settings.ts | `flowPool` always answered `default`, so every task counted against the code pool | `each pool counts its own running tasks > a full code pool does not stop an image task, and the other way round` |
| T-0379-M2 | packages/dev/src/settings.ts | `poolCap` ignored the pool's `concurrency` | `pool caps and the work stage's pool > a pool's cap is its workers' counts, or its concurrency when smaller` |
| T-0379-M3 | packages/dev/src/settings.ts | a work stage naming an unknown pool was accepted | `pool caps and the work stage's pool > a work stage's pool is read, and an unknown pool is refused with the field named` |
| T-0379-M4 | packages/dev/src/steps.ts | `poolParams` always took workers from `default` | `dev/work with workers > a pool without a fallback waits on usage_limit and never takes another pool's worker` |
| T-0379-M5 | packages/dev/src/schedule.ts | `canStart` ignored the pool's cap | `each pool counts its own running tasks > a pool's concurrency limits it below its workers' counts` |
| T-0379-M6 | packages/dev/src/flow-compiler.ts | `workParams` left the stage's pool out of the work step's params | `a work stage's pool reaches the compiled work step` |
| T-0379-M7 | packages/dev/src/schedule.ts | `poolOf` read the pool from current dev.json instead of the task's stored graph | `each pool counts its own running tasks > a running task keeps the pool of the graph it started with when dev.json changes` |
| T-0379-M8 | packages/dev/src/steps.ts | `poolParams` left out `countPrefix`, so each pool counted a shared worker separately | `dev/work with workers > a worker shared by two pools has one count, whichever pool asks` |
| T-0379-M9 | packages/dev/src/schedule.ts | `storedGraphPool` looked for step ids `work`, `work_<n>` again instead of the step's `dev/work` call | `each pool counts its own running tasks > a renamed work step still gives the task its pool` |

## T-0380 — work stage `workerBrief` and `commit`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0380-M1 | packages/dev/src/steps.ts | `readWorkerBrief` ignored the stage's file and read the repository's | `a work stage's workerBrief replaces the repository's brief (T-0380)` |
| T-0380-M2 | packages/dev/src/steps.ts | the commit ran whatever `flowCommit` said | `a work stage with commit false leaves the worktree untouched (T-0380)` |
| T-0380-M3 | packages/dev/src/steps.ts | the commit message left out the task id | `a work stage with commit true commits what the worker wrote (T-0380)` |
| T-0380-M4 | packages/dev/src/settings.ts | loading accepted a `workerBrief` file that does not exist | `a work stage's workerBrief file must exist (T-0380)` |
| T-0380-M5 | packages/dev/src/flow-compiler.ts | `workParams` dropped `flowCommit` | `a work stage's workerBrief and commit reach the compiled work step (T-0380)` |
## T-0386 rework 1 — the newest pass decides the settings; {file} is quoted in place

| id | file | mutation | failing test |
|---|---|---|---|
| T-0386-M5 | packages/dev/src/flaky.ts | the brief took `stress` from the newest occurrence that had one, not from the newest occurrence | `the command that reached the threshold decides the stress command and the rule` |
| T-0386-M6 | packages/dev/src/flaky.ts | `{file}` was replaced by a space and the quoted file, so `--file={file}` split | `{file} is quoted in place, also when it follows an option` |

## T-0385 — reading object facts as changes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0385-M6 | packages/dev/src/views.ts | the Answer section read a change fact as if it were a whole snapshot | `dev views > the answer section gives the same output from old full snapshots as from changes` |
| T-0385-M7 | packages/dev/src/views.ts | the attempts table read a change fact as if it were a whole snapshot | `dev views > the metrics summary has at most four columns, a row per attempt and a total` |
| T-0385-M8 | packages/dev/src/throughput.ts | a task's history in Metrics was read as whole snapshots instead of folded changes | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0385-M9 | packages/dev/src/service.ts | `rebuildObjects` kept only facts whose type equaled the object type, dropping every change | `2 000 random operations rebuild from history every time` |
## T-0387-main-clone-prepare — the main clone runs `prepare`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0387-M1 | packages/dev/src/mainclone.ts | a failing prepare line no longer stopped the lines after it | `a failing line gives the note, stops the rest and keeps the fast-forward` |
| T-0387-M2 | packages/dev/src/mainclone.ts | a fast-forwarded clone ran no prepare line | `a fast-forwarded clone runs each prepare line in order in the clone` |
| T-0387-M3 | packages/dev/src/mainclone.ts | removed the empty-`prepare` early return, so a repository without `prepare` still ran a command | `no prepare lines run no command` |
| T-0387-M4 | packages/dev/src/mainclone.ts | a clone already at the target ran the prepare lines too | `a clone that did not move runs nothing` |

## T-0390-boundary-and-example — the boundary test and the non-JavaScript example

| id | file | mutation | failing test |
|---|---|---|---|
| T-0390-M1 | packages/dev/src/gate.ts | a comment naming `bun test` and `packages/dev` was put back | `the kernel boundary > the dev plugin's source has no bun, bun.lock, scripts/, CLAUDE.md or packages/` |
## T-0394 — test slimming follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0394-M1 | packages/dev/test/fixtures/hold.ts | the watcher no longer checked that its owner was alive, so a hold whose owner was killed ran to its lifetime | `a task cancelled in the integrate step > its check's hold ends when the process that owns it is killed` |
| T-0394-M2 | packages/dev/test/fixtures/hold.ts | the lifetime backstop reported itself as the owner check | `the hold fixture > ends at its lifetime even when its owner lives` |
| T-0394-M3 | packages/dev/test/fixtures/hold.ts | the wait used bash's `read -t`/`read -u` again, which dash rejects, so it spun instead of reading the fifo | `the hold fixture > blocks under POSIX sh until the release line arrives` |

## T-0395-flaky-dev-verify-reruns-only-the-failed-tests-a — the rerun tests read an injected load

| id | file | mutation | failing test |
|---|---|---|---|
| T-0395-M1 | packages/dev/test/heavy/gate.test.ts | the load injected for `dev/verify reruns only the failed tests` was the busy one the failing checks saw (33.92 on 16 cores) instead of a quiet one | `dev/verify reruns only the failed tests > a failed test that passes alone passes the check, is reported and counted` and `... an earlier attempt's names in the run log do not stop this attempt's rerun` |

## T-0398-open-framework-b-followups — corrections

| id | file | mutation | failing test |
|---|---|---|---|
| T-0398-M8 | packages/dev/src/mainclone.ts | correction of T-0387-M3: without the empty-`prepare` early return no command runs either; the outcome becomes `{ updated: true, prepared: true, note: "prepare done" }` instead of `{ updated: true }` | `no prepare lines run no command` (its `toEqual({ updated: true })`) |
| T-0398-M9 | packages/dev/src/standing.ts | void: T-0094-M4 names dev code and a test that T-0388 deleted | none (void) |
| T-0398-M10 | packages/dev/src/standing.ts | void: T-0094-M11 names dev code and a test that T-0388 deleted | none (void) |
| T-0398-M11 | packages/dev/src/standing.ts | void: T-0094-M12 names dev code and a test that T-0388 deleted | none (void) |
| T-0398-M12 | packages/dev/src/standing.ts | void: T-0094-M14 names dev code and a test that T-0388 deleted | none (void) |

## T-0402-check-stall-limit — the gate and integration stall settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0402-M1 | packages/dev/src/gate.ts | verify left the check's `reason` out of its record, so a stall reached the worker without saying it was one | `dev/verify > a gate command that stops writing fails as a stall and its last lines go to the worker` (expected `stall`, received `undefined`) |
| T-0402-M2 | packages/dev/src/integrate.ts | integration key commands did not pass `gate.stallSecs`, so a silent command ran to its own end instead of being stopped | `dev/integrate > a key command that stops writing fails as a stall, is not rerun, and sends the task back` (expected `fail`, received `merged`) |
| T-0402-M3 | packages/dev/src/rerun.ts | a stall was rerun like an ordinary failure, doubling the wait before the worker saw it | `dev/integrate > a key command that stops writing fails as a stall, is not rerun, and sends the task back` (the command ran 2 times instead of 1) |
## T-0401-timeout-alone-is-code — a test timeout alone under a quiet machine is the code

| id | file | mutation | failing test |
|---|---|---|---|
| T-0401-M1 | packages/dev/src/notcode.ts | `timeoutAlone` ignored the load and treated every alone-rerun timeout as code | `a test that timed out when run alone > under a load above the flaky limit it waits and runs again, as before` |
| T-0401-M2 | packages/dev/src/notcode.ts | `timeoutAlone` was never called, so an alone-rerun timeout under low load waited as not code | `a test that timed out when run alone > under a load below the flaky limit it is the code: one run, a rework note, no wait` |
## T-0400-integrating-counts-as-running — an integrating task is active, not waiting for a person

| id | file | mutation | failing test |
|---|---|---|---|
| T-0400-M1 | packages/dev/src/service.ts | `isActiveTask` leaves out `isIntegrating(task)`, so the plan and the repository do not count an integrating task as active | `an integrating task counts as running, not as waiting for a person > integrating: running marks and no waiting note` |
| T-0400-M2 | packages/dev/src/refusals.ts | `needsPerson` no longer returns false for an integrating task, so the plan note says "1 waiting" and its mark is waiting | `an integrating task counts as running, not as waiting for a person > integrating: running marks and no waiting note` |

## T-0403-review-fallback-list — reviewer.fallback may be a list

| id | file | mutation | failing test |
|---|---|---|---|
| T-0403-M1 | packages/dev/src/gate.ts | `nextFallback` returns `undefined` after the first fallback (index `+ 1` becomes `+ 99`), so a list stops at its first entry | `dev/review fallback and retry > a list of fallbacks is tried in order until one writes the report` |
| T-0403-M2 | packages/dev/src/gate.ts | a fallback's second timeout returns `wait-timed-out` instead of passing to the next fallback | `dev/review fallback and retry > a fallback that times out twice passes to the next one` |
| T-0403-M3 | packages/dev/src/gate.ts | `sameRunner` compares only the role, so the first run of the next fallback counts as a repeat of the previous fallback's failure and gets no retry | `dev/review fallback and retry > every fallback of a list failing without a report ends the review, naming each reason` |
| T-0414-M1 | packages/dev/src/gate.ts | the guard for a fallback index past the end of the list never fires (`>= list.length + 99`), so a shortened list retries with the primary's harness | `the next review run with a list of fallbacks > a recorded fallback index past the end of a shortened list ends the round` |
| T-0414-M2 | packages/dev/src/gate.ts | `runPhrase` leaves out the list place of a later fallback | `dev/review fallback and retry > every fallback of a list failing without a report ends the review, naming each reason` |
| T-0414-M3 | packages/dev/src/settings.ts | an empty `reviewer.fallback` list is accepted | `reviewer.fallback as a list > an empty list is refused and an entry's fields are named by index` |
| T-0414-M5 | packages/dev/src/notcode.ts | `timeoutAlone` treats a load equal to the limit as busy again (`>` becomes `>=`) | `a test that timed out when run alone > a load equal to the flaky limit is not busy: the timeout is the code` |
| T-0414-M6 | packages/dev/src/notcode.ts | the load in the note is rounded to a whole number again | `a test that timed out when run alone > a fractional load shows with one decimal, not rounded up to the limit` |

## T-0401-timeout-alone-is-code — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0401-M3 | packages/dev/src/rerun.ts | `runCheckCommands` passed `false` for `aloneRerun` when the failed test failed again alone | `a failed test that fails again when run alone > the result says it was the test's own rerun, and a quiet machine makes it the code` |

## T-0432-batch-cancel-window — a withdrawal and the leader's push take one lock

| id | file | mutation | failing test |
|---|---|---|---|
| T-0432-M1 | packages/dev/src/integration-queue.ts | `withLandLock` ran its work without the lock, so a withdrawal slipped between the leader's last check and its push | `a follower cancelled while the leader may push > a cancel that waits behind the push reports the merge, not a cancel` |
| T-0432-M2 | packages/dev/src/integration-queue.ts | `withdraw` read only a claimed follower's result, so a cancel of the leader while it pushed still removed its ticket and marked it cancelled | `a follower cancelled while the leader may push > a cancel that waits behind the leader's own push reports the leader merged` |
## T-0430-fresh-home-runs-task — the Quickstart starts the task

| id | file | mutation | failing test |
|---|---|---|---|
| T-0430-M2 | packages/dev/src/schedule.ts | the scheduler's start of a ready task whose plan's auto level is not `off` never matched (`plan.auto !== "off"` became `plan.auto === "never"`), so `dev:auto --level run` started nothing | `a fresh home follows the Quickstart > operad init, then the Quickstart's commands in order, start the task` |

## T-0436 — the settings API cases run the cli in this process

| id | file | mutation | failing test |
|---|---|---|---|
| T-0436-M1 | packages/dev/src/commands.ts | `plan add` no longer read the repository's `autoDefault` (`auto: "off"`), so a new plan started at off | `dev settings through operad settings > a new plan starts at the auto level the repository sets` (its `expect(line).toContain("  run  ")`) |
## T-0433-prepare-after-restart — an interrupted merge runs its prepare on replay

| id | file | mutation | failing test |
|---|---|---|---|
| T-0433-M1 | packages/dev/src/mainclone.ts | the is-ancestor branch returned before looking at the prepare marker, so a replay whose clone already held the commit skipped prepare | `dev/integrate main clone > a kill after the fast-forward and before prepare ends runs prepare once on the rerun` (expected `["one", "two"]`, received `[]`) |

## T-0441-init-finds-agent — the default worker follows the home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0441-M2 | packages/dev/src/settings.ts | `defaultAgentUse` returned `radian/agent` before reading the home's config | `the agent of a repository that names no worker > is the first enabled harness in the fixed order`, `... > comes from the home's config, and the reviewer follows it`, `... > also applies when dev.json is missing` and `... > an enabled codex is still a harness` |
| T-0441-M3 | packages/dev/src/service.ts | `repo add` wrote `worker: { "use": "radian/agent", "args": [] }` into a new `.operad/dev.json` again, so the repository did not follow the home | `dev/worktree > a missing settings file means the documented defaults` |
## T-0440 — the prepare left due is kept; the land lock waits for a push

| id | file | mutation | failing test |
|---|---|---|---|
| T-0440-M1 | packages/dev/src/integrate.ts | a merged record always wrote `prepareDue: false`, even when the clone did not move | `dev/integrate main clone > a rerun that finds the clone dirty keeps the prepare the killed run left due (T-0440)` |
| T-0440-M3 | packages/dev/src/integrate.ts | `prepareMarker` ignored the `prepareDue` a killed run left (`\|\| leftDue` removed) | `dev/integrate main clone > a rerun whose fetch fails keeps the prepare the killed run left due (T-0440)` (expected `["one", "two"]`, received `[]`) |
| T-0440-M4 | packages/dev/src/integrate.ts | the push callback returned false after a push that errored but landed, instead of settling it inside the land lock | `a follower cancelled while the leader may push > a plan cancel that waits behind a push that reported an error but landed says what merged (T-0440)` |
| T-0440-M5 | packages/dev/src/integrate.ts | `recordBatched` left `batchHead` and `batch` out of the follower's record | `a follower cancelled while the leader may push > a plan cancel that waits behind a push that reported an error but landed says what merged (T-0440)` (the follower's record assertions) |
| T-0440-M6 | packages/dev/src/actions.ts | the plan cancel action returned nothing for the tasks a batch had pushed | `dev actions > cancel of a plan says which tasks a batch had already pushed (T-0440)` |
| T-0440-M7 | packages/dev/src/service.ts | a cancel without `home` guessed the home from the store's path again | `dev actions > a cancel called without the home does not look at the integration queue (T-0440)` |

## T-0437 — the real-binary CLI test starts the binary twice

| id | file | mutation | failing test |
|---|---|---|---|
| T-0437-M1 | packages/dev/src/refusals.ts | the plan's second confirm said "already done", so the in-process confirm check no longer matched | `operad with the dev plugin > the real binary registers, plans, lists, shows and confirms` |

## T-0442 — one shared in-process runner; the in-process confirm is checked

| id | file | mutation | failing test |
|---|---|---|---|
| T-0442-M1 | packages/dev/src/service.ts | `confirmPlan` stopped writing the `ready` change line into each task it released, a first confirm that runs in process | `operad with the dev plugin > the real binary registers and plans; list, show and confirm run in process` (expected `/- \d\d:\d\d {2}ready/`, received only the `created` line) |
| T-0441-M4 | packages/dev/src/settings.ts | the array form of `plugins` passed each whole entry to `harnessPlugin` and ignored `enabled: false`, so an object entry never named its harness | `the agent of a repository that names no worker > reads the array form and skips an entry with enabled false` |
| T-0458-M3 | packages/dev/src/project-settings.ts | dev's check of a dev.json value was skipped, so a flow with only `work` stages was written | `dev.flows and dev.flowList in settings > a save that breaks a rule is refused with dev's reason and writes nothing` and `the command line lists and saves flows, and refuses with dev's reason` |
| T-0458-M4 | packages/dev/src/project-settings.ts | a `dev.json` flow whose name a TypeScript flow also has was written | `dev.flows and dev.flowList in settings > a save that breaks a rule is refused with dev's reason and writes nothing` |
| T-0458-M5 | packages/dev/src/project-flows.ts | a TypeScript flow dev refuses was listed without dev's reason | `dev.flows and dev.flowList in settings > flowList reads dev.json, TypeScript and refused TypeScript flows` |

## T-0460 — settings follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0460-M5 | packages/dev/src/project-settings.ts | dev checked every dev.json setting, so an invalid flow already in the file blocked an unrelated setting | `dev.flows and dev.flowList in settings > an invalid flow already written does not block an unrelated setting` |
| T-0460-M6 | packages/dev/src/project-settings.ts | a dev.json that could not be read left `dev.flowList` with no value and no reason | `dev.flows and dev.flowList in settings > a dev.json that cannot be read still lists flows and says why` |

## T-0463 — plan and task creation actions

| id | file | mutation | failing test |
|---|---|---|---|
| T-0463-M1 | packages/dev/src/create-actions.ts | `dev:plan` dropped the request before it called the command's creation path | `dev:plan and dev:task > over HTTP a plan and a task take their flow, request, brief and after` |
| T-0463-M2 | packages/dev/src/create-actions.ts | `dev:task` dropped `after` before it called the command's creation path | `dev:plan and dev:task > over HTTP a plan and a task take their flow, request, brief and after` |
| T-0463-M3 | packages/dev/src/project-flows.ts | `flowNamesOf` no longer moved `default` to the front of the flow list | `dev:plan and dev:task > the schemas list the repository's flows default first and the plan's tasks` |
| T-0463-M4 | packages/dev/src/create-actions.ts | `dev:plan` stopped asking for confirmation | `dev:plan and dev:task > the plan action asks before it creates` |
| T-0463-M5 | packages/dev/src/create-actions.ts | the task action's `after` choices were always empty, so a valid `after` was refused by the schema | `dev:plan and dev:task > over HTTP a plan and a task take their flow, request, brief and after` and `dev:plan and dev:task > the schemas list the repository's flows default first and the plan's tasks` |
| T-0463-M6 | packages/dev/src/model.ts | `slugFromTitle` kept the title's case and punctuation instead of making a slug | `dev:plan and dev:task > over HTTP a plan and a task take their flow, request, brief and after` and `dev:plan and dev:task > a slug left out comes from the title` |
| T-0463-M7 | packages/dev/src/create-actions.ts | the plan action's `flow` had no `enum`, so an unknown flow reached the run instead of being refused by the schema | `dev:plan and dev:task > the schemas list the repository's flows default first and the plan's tasks` and `dev:plan and dev:task > refusals are the command's: unknown flow, bad slug, cancelled plan` |
| T-0463-M8 | packages/dev/src/commands.ts | `createPlan` ignored the given slug and always derived one from the title | `dev:plan and dev:task > over HTTP a plan and a task take their flow, request, brief and after` and `dev:plan and dev:task > refusals are the command's: unknown flow, bad slug, cancelled plan` |
| T-0463-M9 | packages/dev/src/service.ts | `addTask` and `addTaskLocked` no longer refused a cancelled plan | `dev:plan and dev:task > refusals are the command's: unknown flow, bad slug, cancelled plan` |
| T-0463-M10 | packages/dev/src/model.ts | `validateSlug` stopped refusing a slug with a space and capitals | `dev:plan and dev:task > refusals are the command's: unknown flow, bad slug, cancelled plan` |
| T-0463-M12 | packages/dev/src/create-actions.ts | the task creation action had no rank, so it sorted before the plan's own actions | `the order of the actions > a confirmed, auto off plan offers dev:auto first`, `... > a confirmed, auto on plan offers dev:priority first`, `... > a paused plan offers dev:auto first`, `... > a finished plan offers dev:priority first` and `... > the views list a confirmed plan's actions in the same order, auto first` |
| T-0463-M13 | packages/dev/src/create-actions.ts | `dev:plan`'s `when` returned true for a removed repository | `dev:plan and dev:task > a removed repository offers no plan action and creates no plan` |
## T-0461-flowlist-default-stages — the built-in default lists its stages

| id | file | mutation | failing test |
|---|---|---|---|
| T-0461-M1 | packages/dev/src/project-flows.ts | `defaultFlowStages` left the check commands and the reviewer args out, so the built-in default listed bare stages | `dev.flows and dev.flowList in settings > the built-in default lists the stages its worker, reviewer and gate give it` |
| T-0461-M2 | packages/dev/src/project-flows.ts | `listRepositoryFlows` added the built-in default even when `dev.json` defined `default` | `dev.flows and dev.flowList in settings > a dev.json default is listed instead of the built-in one` |
## T-0464 — the repo-add action over HTTP

| id | file | mutation | failing test |
|---|---|---|---|
| T-0464-M1 | packages/dev/src/actions.ts | `repo-add` did not ask for confirmation | `registering a repository through dev:repo-add over HTTP > it asks to confirm, registers a git work tree with a bare remote, and the repo object lists` |
| T-0464-M2 | packages/dev/src/actions.ts | `repo-add` registered the serve's directory instead of the path it was given | `registering a repository through dev:repo-add over HTTP > it asks to confirm, registers a git work tree with a bare remote, and the repo object lists` (and the four other cases) |
| T-0464-M3 | packages/dev/src/service.ts | the not-a-git-work-tree refusal no longer said "git work tree" | `registering a repository through dev:repo-add over HTTP > a directory that is not a git work tree is refused in the command's words` |
| T-0464-M4 | packages/dev/src/service.ts | the no-remote refusal no longer said "has no remote" | `registering a repository through dev:repo-add over HTTP > a git work tree with no remote is refused in the command's words` |
| T-0464-M5 | packages/dev/src/service.ts | the already-registered refusal no longer said "is already registered" | `registering a repository through dev:repo-add over HTTP > a repository that is already registered is refused in the command's words` |
| T-0464-M6 | packages/dev/src/actions.ts | `repo-add` ignored the optional name and registered under the folder name | `registering a repository through dev:repo-add over HTTP > the path is the one on the serve's machine and the name is optional` |
| T-0464-M7 | packages/dev/src/actions.ts | `repo-add` no longer required a path | `registering a repository through dev:repo-add over HTTP > a body without a path is refused by the action's schema` |

## T-0471 — a removed repository is registered again under its name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0471-M1 | packages/dev/src/service.ts | a removed repository was registered again as a new one, losing its counters | `dev repositories > add, remove, add again under the same name at another path keeps plans and tasks and uses the new path` (the `openPlans` assertion) |
| T-0471-M2 | packages/dev/src/service.ts | registering a removed repository again kept its old path | `dev repositories > add, remove, add again under the same name at another path keeps plans and tasks and uses the new path` (the `path` assertion) |
| T-0471-M3 | packages/dev/src/service.ts | an active repository was registered again under its name, instead of being refused | `dev repositories > add again under the name of an active repository is refused` |
| T-0471-M4 | packages/dev/src/service.ts | a path registered under another active name was accepted | `dev repositories > add at a path registered under another active name is refused` |
## T-0466 — dev's lock lives outside the working tree

| id | file | mutation | failing test |
|---|---|---|---|
| T-0466-M1 | packages/dev/src/lock.ts | `repositoryLockPath` returned `.operad/dev.lock` inside the working tree again, so a held lock made the main clone dirty and blocked the fast-forward | `the repository lock > the lock lives in the operad home, not the working tree, and is gone afterwards` and `... > a main clone whose lock dev holds is clean and fast-forwards` |
| T-0466-M2 | packages/dev/src/lock.ts | `repositoryKey` added the process id, so two dev processes took different lock files and did not exclude each other | `the repository lock > two processes still exclude each other` |
| T-0466-M3 | packages/dev/src/lock.ts | the legacy cleanup returned whenever `.operad/dev.lock` existed, so an unheld old lock stayed in the working tree | `the repository lock > a legacy in-tree lock is removed when nobody holds it` |
| T-0466-M4 | packages/dev/src/lock.ts | the legacy cleanup unlinked `.operad/dev.lock` without checking whether an older dev held it | `the repository lock > a held legacy in-tree lock is left alone` |
| T-0466-M5 | packages/dev/src/lock.ts | `commonGitDirectory` used the worktree's own path instead of reading the `.git` file and its `commondir`, so a linked worktree took a different lock from its repository | `the repository lock > a linked worktree shares its repository's lock` |

## T-0473 — dev's lock tests use a scratch home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0473-M1 | packages/dev/src/lock.ts | `withRepositoryLock` ignored the home it was given and took the lock in the default home | `the repository lock > a live holder past the deadline is a dev lock error naming its pid` and `... > the lock lives in the operad home, not the working tree, and is gone afterwards` |
## T-0468 — main's MUTATIONS rows stay first

| id | file | mutation | failing test |
|---|---|---|---|
| T-0468-M1 | packages/dev/src/steps.ts | `mainFirst` returned the union-merged file unchanged | `dev/worktree > a merge with main keeps main's MUTATIONS.md rows before the task's` |
| T-0468-M2 | packages/dev/src/steps.ts | the conflict branch did not stage the rewritten MUTATIONS.md, so the worker's merge commit kept the union order | `dev/worktree > a conflict the worker resolves keeps main's MUTATIONS.md rows first` |
| T-0468-M3 | packages/dev/src/steps.ts | the work step did not rewrite the MUTATIONS.md the worker committed | `dev/work > a worker's conflict commit keeps main's MUTATIONS.md rows first` |

## T-0474 — review follow-up for main's MUTATIONS rows

| id | file | mutation | failing test |
|---|---|---|---|
| T-0474-M1 | packages/dev/src/steps.ts | `mainFirst` took only the merged file's extras and ignored the lines the task appended, so a task table header identical to main's was dropped | `dev/worktree > a merge keeps a task section whose table lines are also in main's section` |

## T-0476 — distinct setting titles and shipped schema files

| id | file | mutation | failing test |
|---|---|---|---|
| T-0476-M1 | packages/dev/src/project-settings.ts | dev.json's `reviewer.fixLevel` took the review file's "Rework threshold" title again | `plugin versions > a plugin's settings have distinct titles` (packages/cli/test/plugin-versions.test.ts) |

## T-0478 — a merged task's diff

| id | file | mutation | failing test |
|---|---|---|---|
| T-0478-M1 | packages/dev/src/views.ts | the diff ignored the task's merged phase and compared the deleted branch again | `dev views > a merged task shows the change its merge brought after its branch is deleted` |
| T-0478-M2 | packages/dev/src/views.ts | a cancelled task with no branch was diffed anyway instead of saying the branch is gone | `dev views > a cancelled task whose branch is gone says so, without git's error` |
| T-0478-M3 | packages/dev/src/views.ts | a merged task with no recorded merge commit got an empty section instead of `_Merged._` | `dev views > a merged task with no recorded merge commit says it merged, without git's error` |
| T-0478-M4 | packages/dev/src/views.ts | the fallback dropped the recorded sha when the commit was not in the local repository, saying only `_Merged._` | `dev views > a merged task whose commit is not here says it merged, with a GitHub link` |
| T-0478-M5 | packages/dev/src/views.ts | `mergedMarkdown` ignored the GitHub remote and showed the commit without a link | `dev views > a merged task whose commit is not here says it merged, with a GitHub link` |
| T-0478-M6 | packages/dev/src/views.ts | `mergedMarkdown` used the full sha instead of the short one | `dev views > a merged task whose commit is not here says it merged, with a GitHub link` |

## T-0481 — merged task diff follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0481-M1 | packages/dev/src/views.ts | `mergedCommitOf` compared an already-on-main candidate with itself, showing main's own change instead of `_Merged._` | `dev views > a merged task whose change was already on main says it merged, without showing main's own change` |
| T-0481-M2 | packages/dev/src/views.ts | only a cancelled task checked for its missing branch, so a proposed or ready task named the branch and main in a no-diff sentence | `dev views > a proposed or ready task whose branch is missing says so, without naming its refs` |
## T-0480 — a new task is offered only the plan's open tasks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0480-M1 | packages/dev/src/create-actions.ts | the task action's `after` enum listed every task of the plan again, finished ones included | `dev:plan and dev:task > the task action offers only the plan's tasks that are not finished` |

## T-0500 — repository chat skills

| id | file | mutation | failing test |
|---|---|---|---|
| T-0500-M1 | packages/dev/src/chat.ts | `repositoryChatSkills` found the listed directories but added none of the skills inside them | `a repository's skills > \`.agents/skills\` gives its own chat the skill, and another repository's chat none` |
| T-0500-M2 | packages/dev/src/chat.ts | the reply refresh always read the main clone, never the chat's worktree | `a repository's skills > a worktree chat reads the worktree's copy, not the main clone's` |
| T-0500-M3 | packages/dev/src/settings.ts | a skill path was accepted as written instead of being checked as relative to the repository | `a repository's skills > a path outside the repository is refused` |
| T-0500-M4 | packages/dev/src/chat.ts | a chat's access profile did not deny its skill directories for writing | `a repository's skills > \`.agents/skills\` gives its own chat the skill, and another repository's chat none` |
| T-0500-M5 | packages/dev/src/chat.ts | a worktree chat still denied writing its skill directories instead of changing them like other repository files | `a repository's skills > a worktree chat reads the worktree's copy, not the main clone's` |

## T-0508 — a worktree yes answers again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0508-M4 | packages/dev/src/chat.ts | opening the worktree recorded no transcript line saying the chat moved | `dev/chat_worktree > a live yes says the chat moved, and asks for the same message to be answered there` |
| T-0508-M5 | packages/dev/src/chat.ts | a live yes did not ask for the message to be answered again after opening the worktree | `dev/chat_worktree > a live yes says the chat moved, and asks for the same message to be answered there` |
| T-0508-M7 | packages/dev/src/chat.ts | a late yes was treated like a live one, so it started a second reply | `dev/chat_worktree > a late yes opens the worktree once and starts no reply` |

## T-0509 — late worktree marker

| id | file | mutation | failing test |
|---|---|---|---|
| T-0509-M6 | packages/dev/src/chat.ts | the late marker in the event data was ignored, so a late yes started a second reply | `dev/chat_worktree > a yes marked late in its event data opens the worktree and starts no reply` |

## T-0513 — a repository chat starts with its agent files

| id | file | mutation | failing test |
|---|---|---|---|
| T-0513-M1 | packages/dev/src/chat.ts | the instruction file preferred `CLAUDE.md` over `AGENTS.md` | `a repository chat's starting text > uses AGENTS.md, CLAUDE.md only without it, and a link to the other once` |
| T-0513-M2 | packages/dev/src/chat.ts | a file over 32 KB was handed over whole, with no cut and no path line | `a repository chat's starting text > cuts a file over 32 KB at a line end and says where the whole file is` |
| T-0513-M3 | packages/dev/src/chat.ts | the path list kept files inside a skill directory the chat already loads | `a repository chat's starting text > lists other agent files by tracked path, leaving out untracked files and loaded skills` |
| T-0513-M4 | packages/dev/src/chat.ts | the worktree wording was replaced by the read-only wording | `a repository chat's starting text > names where it is and what is refused` |
| T-0513-M5 | packages/dev/src/chat.ts | an instruction file that left the repository through a link was read | `a repository chat's starting text > skips a link that leaves the repository, for both the text and the path list` |

## T-0523 — a task question says why it waits

| id | file | mutation | failing test |
|---|---|---|---|
| T-0523-M1 | packages/dev/src/waits.ts | merge was marked `primary` even when the wait was not the ready-to-merge question | `every task wait says what its choices are, and its prompt is the reason` |
| T-0523-M2 | packages/dev/src/announce.ts | the no-change question returned the old list of choices instead of saying what changed | `the question an announce step hands over > a failed work question says why, keeps the choices and names no primary` |

## older-graph — a recorded graph an older dev wrote does not stop scheduling

| id | file | mutation | failing test |
|---|---|---|---|
| older-graph-M1 | packages/dev/src/schedule.ts | the code before the fix: every task's recorded graph, of every repository and phase, declared with a refusal thrown | `graphs an older dev recorded > a refused graph on a cancelled task does not stop the repository` |
| older-graph-M2 | packages/dev/src/schedule.ts | `startOne` kept a recorded graph today's steps refuse | `graphs an older dev recorded > a refused graph on an open task is said once and the task starts on the repository's flow` |
| older-graph-M3 | packages/dev/src/service.ts | a start on a built-in flow kept the task's old recorded graph | `graphs an older dev recorded > a refused graph on an open task is said once and the task starts on the repository's flow` |
| older-graph-M4 | packages/dev/src/flow-compiler.ts | the flow name hashed the stages, not the compiled graph | `a flow's name follows its compiled graph, so a dev that compiles other steps names it anew` |

## T-0525 — chat access levels

| id | file | mutation | failing test |
|---|---|---|---|
| T-0525-M14 | packages/dev/src/chat.ts | a new repository chat started at `ask` instead of `plan` | `dev:chat > creates a chat under the repository, in the main clone, read-only` |

## T-0526 — a repository chat opens its worktree when raised to edits or full

| id | file | mutation | failing test |
|---|---|---|---|
| T-0526-M1 | packages/dev/src/chat.ts | the `dev/chat_access` action returned success instead of opening the chat's worktree | `a repository chat's access level > /access edits opens work/chat-<id>, moves the chat there, and a write passes without a question` (and `/access full does the same`, and the failed open) |
| T-0526-M2 | packages/dev/src/chat.ts | the `dev/chat_access` action opened a worktree for every level, not only `edits` and `full` | `a repository chat's access level > ask and plan in the main clone open no worktree` |
| T-0526-M6 | packages/dev/src/chat.ts | `dev/chat_access` was offered to clients instead of only while `chat:access` calls it | `a repository chat's access level > /access edits opens work/chat-<id>, moves the chat there, and a write passes without a question` |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M8 | packages/dev/src/chat.ts | `dev:chat` left out the descriptions of the models it offers | `dev:chat and the model > the model argument carries what each agent knows about each model` |

## T-0532 — the built-in default access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0532-M4 | packages/dev/src/chat.ts | a repository chat's profile did not start from the built-in default | `a repository chat's access level > at full it still refuses credentials and sudo, and asks before git push` |

## T-0535 — a task worker starts from the default's denies, not its asks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0535-M4 | packages/dev/src/steps.ts | `dev/work` passed the run's access profile to the worker without `defaultAsks: false` | `dev/work > a task worker keeps the default's denies, not its asks` |

## T-0533 — background push
| id | file | mutation | failing test |
|---|---|---|---|
| T-0533-M10 | packages/dev/src/integrate.ts | the integrate push no longer asked before it ran | `dev/integrate > a scheduled run asks before the push, naming the remote and branch` |

## T-0534 — listing target grants, and the integrate push

| id | file | mutation | failing test |
|---|---|---|---|
| T-0534-M1 | packages/dev/src/access-grants.ts | the `allow` action did not remove a target | `dev actions > allow lists the always-allowed outward targets and removes one` |
| T-0534-M2 | packages/dev/src/integrate.ts | the integrate push got no flow, so it could not use or record a target grant | `dev/integrate > always for this flow and target records the push target for a scheduled run` |

## T-0544 — every step a dev task runs keeps the default's denies, not its asks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0544-M1 | packages/dev/src/prepare.ts | `stepOptions` passed the run's access profile on without `defaultAsks: false` | `dev/review > a reviewer gets a task's profile: the default's denies, not its asks` (and `prepare > a prepare call gets a task's profile: the default's denies, not its asks`) |

## T-0539 — a worker's question waits for a person and resumes the same worker

| id | file | mutation | failing test |
|---|---|---|---|
| T-0539-M2 | packages/dev/src/steps.ts | a resumed question did not ask the pool for the worker that ran, so the first free worker took it | `dev/work with workers > a worker's question is pending on the task, and the answer resumes the same worker and finishes the work` |
| T-0539-M3 | packages/dev/src/flow-compiler.ts | the work step had no `waiting` edge to its question wait | `the built-in default keeps today's ids and edges` (packages/dev/test/heavy/flow-compiler.test.ts) |
| T-0539-M4 | packages/dev/src/steps.ts | `dev/work` read the resume from the run's start params instead of the step's own, so the session and the answer were not passed on | `dev/work with workers > a resume's session and answer in the step's params reach the worker` |
| T-0539-M5 | packages/dev/src/project-flows.ts | counted a worker's own question wait as the check, review or human step a flow must have | `a TS flow with no check, review or human step is refused` (packages/dev/test/heavy/project-flows.test.ts) |

## T-0580 — a bare `git remote` that printed nothing is not "no remote"

| id | file | mutation | failing test |
|---|---|---|---|
| T-0580-M1 | packages/dev/src/service.ts | `addRepository` believed one empty `git remote` and refused the repository | `git that succeeds without printing > repo add still registers when \`git remote\` prints nothing` |

## T-0582 — a remote-named setting is not a remote

| id | file | mutation | failing test |
|---|---|---|---|
| T-0582-M1 | packages/dev/src/service.ts | the fallback matched `^remote\.` again, so `remote.pushDefault` counted as a remote | `dev repositories > a remote-named setting is not a remote` (packages/dev/test/heavy/service.test.ts) |

## T-0583 — dev stage names `code` and `test`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0583-M1 | packages/dev/src/flow-compiler.ts | `canonicalStage` kept the older names, so `work` and `code` compiled to different flows | `the older and new stage names load to the same compiled flow` |
| T-0583-M2 | packages/dev/src/settings.ts | `useNewStageNames` returned before rewriting, so a settings write stored `work` and `check` | `a valid flow is saved whole or by name, and shows in the list` |
| T-0583-M3 | packages/dev/src/project-flows.ts | `defaultFlowStages` kept the older stage names, so the built-in default listed them | `the built-in default lists the stages its worker, reviewer and gate give it` |
| T-0583-M4 | packages/dev/src/flow-compiler.ts | `namedStages` took a stage's step id from its new kind, so it no longer recorded `work` and `check` | `a run started before the rename resumes on a dev.json that names the new stages` |
| T-0583-M5 | packages/dev/src/settings.ts | the hard-rule refusal kept the older words `check, review or human` | `a save that breaks a rule is refused with dev's reason and writes nothing` |
| T-0583-M6 | packages/dev/src/settings.ts | `stageOf` kept an older name instead of returning the new one | `the older and new stage names load to the same compiled flow` |
| T-0583-M7 | packages/dev/src/project-flows.ts | `flowProblem` kept the older words `check, review or human` | `a TS flow with no test, review or human step is refused` |
| T-0583-M8 | packages/dev/dev.schema.json | the schema dropped the older `work` name instead of accepting it as an older name | `the dev schema accepts both stage names and marks the older ones` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M6 | packages/dev/src/views.ts | an attempt's time subtracted a second | `metrics times come from the run's own facts > a normal run to its person wait: the wait is its own line, inside no attempt or step` |
| T-0635-M10 | packages/dev/src/throughput.ts | the step time table's median subtracted a second, so `20m` read `19m 59s` | `repository metrics > counts per hour and per day, cost per merge, and step times` |
| T-0635-M11 | packages/dev/src/views.ts | a tool call's duration added a second | `dev views > a tool call is one line with what ran and how long it took` |
| T-0635-M12 | packages/dev/src/views.ts | the time a person waited added a second, so `16m 48s` read `16m 49s` | `metrics times come from the run's own facts > a normal run to its person wait: the wait is its own line, inside no attempt or step` |
| T-0635-M13 | packages/dev/src/views.ts | a worker's total time added a second | `dev views > the metrics section splits cost, time and first pass by worker` |
## T-0636 — the check host is a setting and a missing host is loud

| id | file | mutation | failing test |
|---|---|---|---|
| T-0636-M1 | packages/dev/src/check-host.ts | `checkEnvironment` let the setting override an explicit `OPERAD_CHECK_HOST` | `the check host and slots from the home's settings > an explicit variable in serve's own environment wins, including an empty host` |
| T-0636-M2 | packages/dev/src/check-host.ts | `checkHostWarning` always returned undefined, so a missing host was silent | `a check command that uses scripts/remote-check.sh without a check host > says one line naming the script and how to set the host` |
| T-0636-M3 | packages/dev/src/gate.ts | the gate's `shell/check` lost the home settings' environment | `the check host and slots of the home's settings > a gate command gets the host and slots from the setting` |
| T-0636-M4 | packages/dev/src/integrate.ts | the integration's key commands lost the home settings' environment | `dev/integrate > an integration check gets the check host and slots from the home's settings` |
| T-0636-M5 | packages/dev/src/standing.ts | the pending list stopped showing the missing check host | `a check command that uses remote-check.sh without a check host > the log says it once and pending shows it; a local command says nothing` |

## T-0614 — the scheduler's repeated pass

| id | file | mutation | failing test |
|---|---|---|---|
| T-0614-M1 | packages/dev/src/schedule.ts | a plan's task signature was ignored, so an unchanged finished plan always looked changed | `the dev scheduler's repeated pass > a plan whose task changed is recounted` |
| T-0614-M2 | packages/dev/src/schedule.ts | the finished-and-reported plan was recounted instead of skipped | `the dev scheduler's repeated pass > a second pass with nothing changed writes no plan, gets no task and lists tasks once` |
| T-0614-M3 | packages/dev/src/service.ts | `setFlowNote` read the task again instead of comparing the listed one | `the dev scheduler's repeated pass > a second pass with nothing changed writes no plan, gets no task and lists tasks once` |
| T-0614-M4 | packages/dev/src/settings.ts | the parsed settings were returned even when the file text changed | `the dev scheduler's repeated pass > a changed dev.json is picked up on the next pass` |
| T-0614-M5 | packages/dev/src/settings.ts | the skill and workerBrief path checks moved inside the parse cache | `the dev scheduler's repeated pass > an unchanged settings text still checks a referenced workerBrief file` |
| T-0614-M6 | packages/dev/src/schedule.ts | the compiled flows were kept for every settings text, not only the unchanged one | `choosing a flow > an undefined flow does not start, and the rows say why` |
| T-0614-M7 | packages/dev/src/schedule.ts | the declared-name set was not checked, so every pass declared a content-addressed flow again | `the dev scheduler's repeated pass > a content-addressed flow is declared once, while dev and a refused graph are tried each pass` |
| T-0614-M8 | packages/dev/src/schedule.ts | every flow name counted as content-addressed, so the built-in `dev` was remembered as declared | `the dev scheduler's repeated pass > a content-addressed flow is declared once, while dev and a refused graph are tried each pass` |
| T-0614-M9 | packages/dev/src/schedule.ts | a content-addressed name was remembered before the kernel accepted its graph, so a refused graph was not retried | `the dev scheduler's repeated pass > a content-addressed flow is declared once, while dev and a refused graph are tried each pass` |

## T-0644 — in-memory declarations and a bounded settings read

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | packages/dev/src/schedule.ts | only a file store remembered a declared content-addressed flow, so an in-memory store declared it every pass | `the dev scheduler's repeated pass > an in-memory store declares a content-addressed flow once too` |
| T-0644-M2 | packages/dev/src/settings.ts | the settings text was read again even when the file's stat had not changed | `the dev scheduler's repeated pass > an unchanged settings file is not read again` |
| T-0644-M3 | packages/dev/src/settings.ts | the parse cache returned one shared settings object to every caller | `the dev scheduler's repeated pass > a settings read does not hand out the cached object to be changed` |
| T-0644-M4 | packages/dev/src/model.ts | `listAll` ignored its `where` filter, so a repository's ids counted another repository's objects | `dev per-repository ids > two repositories may both hold T-0001-work under different keys` |

## T-0646 — dev notices a task that changed the main checkout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0646-M1 | packages/dev/src/steps.ts | `newCheckoutChanges` dropped every new status entry, so a change in the main checkout was not noticed | `dev/work > a new change in the main checkout is reported and left alone` |

## T-0650 — a review of a task that changed the main checkout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0650-M1 | packages/dev/src/gate.ts | dev added no major finding of its own, so a reviewer that passed an attempt with a main-checkout change let it through | `dev/review and the main checkout > an attempt that changed the main checkout fails with that major finding` |
| T-0650-M2 | packages/dev/src/gate.ts | the review prompt left out the main-checkout line and the instruction to call it a major finding | `dev/review and the main checkout > an attempt that changed the main checkout fails with that major finding` |

## T-0651 — follow-ups from the worktree-escape reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0651-M1 | packages/dev/src/steps.ts | `newCheckoutChanges` compared only the status letters and path, so a further edit to a file the main checkout already called changed was not noticed | `dev/work > a further edit to a file the main checkout already had changed is reported` |
| T-0651-M2 | packages/dev/src/gate.ts | the empty-diff path added no major finding of its own, so an attempt with no diff and a main-checkout change passed unread | `dev/review and the main checkout > an empty diff with a main-checkout change still fails` |

## T-0654 — a model's retry-after decides the wait

| id | file | mutation | failing test |
|---|---|---|---|
| T-0654-M1 | packages/dev/src/model-error.ts | `modelWaitsForPerson` never said a usage limit or a long retry-after goes to a person | `dev/work > usage_limit: a retry-after goes to a person and does not retry` and `dev/review fallback and retry > a usage limit with no fallback waits for a person instead of retrying` |
| T-0654-M2 | packages/dev/src/steps.ts | the work wait took `reviewer.retrySecs` even when the model gave a retry-after | `dev/work > unavailable: a short retry-after is the wait, not retrySecs` |
| T-0654-M3 | packages/dev/src/gate.ts | the review wait took `reviewer.retrySecs` even when the model gave a retry-after | `dev/review fallback and retry > an unavailable review waits the retry-after it was given, not retrySecs` |
| T-0654-M4 | packages/dev/src/model-error.ts | `modelWaitsForPerson` ignored a retry-after longer than the bound, so a long outage was retried instead of going to a person | `dev/work > unavailable: a retry-after past the bound goes to a person` |

## T-0656 — a retry-after counts from when the model reported it

| id | file | mutation | failing test |
|---|---|---|---|
| T-0656-M1 | packages/dev/src/steps.ts | the work wait counted the retry-after from when the step read the result, not when the model reported it | `dev/work > unavailable: a retry-after is counted from when the model reported it` |
| T-0656-M2 | packages/dev/src/steps.ts | the reset line counted from when the step read the result, not when the model reported it | `dev/work > usage_limit: the reset time is counted from when the model reported it` |
| T-0656-M3 | packages/dev/src/gate.ts | the review wait counted the retry-after from when the step read the result, not when the model reported it | `dev/review fallback and retry > an unavailable review waits the retry-after it was given, not retrySecs` |
| T-0656-M4 | packages/dev/src/gate.ts | the exhausted review reset line counted from when the step read the result, not when the model reported it | `dev/review hardening > a usage limit's reset time is counted from when the model reported it` |

## T-0645 — the check host settings are named test host

| id | file | mutation | failing test |
|---|---|---|---|
| T-0645-M1 | packages/dev/src/check-host.ts | `hostSetting` read `settings.checkHost` instead of `settings.testHost`, so the test host setting was ignored | `the test host and slots from the home's settings > a setting becomes the command's environment when serve's environment names neither` |

## T-0660 — dev judges the load of the machine the check ran on

| id | file | mutation | failing test |
|---|---|---|---|
| T-0660-M1 | packages/dev/src/check-load.ts | `underLoad` left the host out of the line, so a host reading looked local | `a flaky test proposes a task > a failure seen above the load limit on the test host names it` |
| T-0660-M2 | packages/dev/src/notcode.ts | `loadOfRun` ignored the remote load lines and kept the local readings | `a remote check reads the host's load > a timeout alone uses the host's quiet reading, not this machine's load` |
| T-0660-M3 | packages/dev/src/notcode.ts | `loadOfRun` fell back to the local reading when the host said unknown | `a remote check reads the host's load > a timeout alone on an unknown host load is the code and says so` |
| T-0660-M5 | packages/dev/src/flaky.ts | `overLimit` treated an unknown host reading as busy instead of quiet | `a flaky test proposes a task > an unknown host load is judged as quiet, not against this machine` |
| T-0660-M6 | packages/dev/src/notcode.ts | a remote check still waited on this machine's load instead of skipping the local wait | `a remote check reads the host's load > a second timeout names the host and does not wait on this machine` |
| T-0660-M9 | packages/dev/src/notcode.ts | `timeoutAlone` treated an unknown host reading as busy instead of quiet | `a remote check reads the host's load > a timeout alone on an unknown host load is the code and says so` |

## T-0667 — check load follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0667-M1 | packages/dev/src/check-load.ts | an unknown line made the whole run unknown and discarded a known reading | `the load lines remote-check.sh writes > one unknown reading does not discard the other` |
| T-0667-M2 | packages/dev/src/notcode.ts | `loadOfRun` read the log from its start instead of the run's first command offset, so a late line from an earlier run became the start reading | `a remote check reads the host's load > a run's load begins where its first command did, not at a stale size or its last rerun` |
| T-0667-M3 | packages/dev/src/rerun.ts | a whole-list rerun reported the rerun's own `logStart` instead of where the first command began | `the log offset a check run reports > a whole-list rerun keeps where its first command began` |
| T-0667-M4 | packages/dev/src/rerun.ts | a command with failed-test reruns reported the alone rerun's `logStart` instead of where the first command began | `a remote check reads the host's load > a run's load begins where its first command did, not at a stale size or its last rerun` |

## T-0673 — the review names deleted files instead of their lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0673-M1 | packages/dev/src/gate.ts | the first-review prompt left out the sentence that deleted files are listed by name and read at the base commit | `dev/review > renames and deletions > a big deleted file and a small edit stay under the limit and list the deleted file` |
| T-0673-M2 | packages/dev/src/gate.ts | a file deleted whole carried its removed lines instead of one summary line | `dev/review > renames and deletions > a big deleted file and a small edit stay under the limit and list the deleted file` |
| T-0673-M3 | packages/dev/src/gate.ts | the review skipped the whole-diff size check | `dev/review > renames and deletions > kept edits over the limit still fail with today's message` |
| T-0673-M4 | packages/dev/src/gate.ts | a rename with edits was summarised as one line instead of carrying its diff | `dev/review > renames and deletions > a rename with an edit over the limit keeps its diff` |
| T-0673-M5 | packages/dev/src/gate.ts | a rework round listed no deleted files, because the increment has no hunk for a whole deletion | `dev/review > renames and deletions > a rework round lists the files it deletes whole` |
| T-0679-M4 | packages/dev/src/register-requests.ts | a registered repository's request file was left in place | `a request to register a repository (Setup Dev) > is registered on a tick and its file is removed` |
| T-0679-M5 | packages/dev/src/register-requests.ts | a request that could not be registered was deleted instead of kept with its reason | `a request to register a repository (Setup Dev) > one that cannot be registered stays with its reason, and is a pending item until fixed` |
| T-0694-M1 | packages/dev/src/register-requests.ts | an unreadable request directory threw out of the tick instead of reading as empty | `a request to register a repository (Setup Dev) > an unreadable request directory is empty and does not throw` |

## T-0696 — a plugin ships a setup guide and a check that reports what is missing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0696-M9 | packages/dev/src/check.ts | dev's check reported no missing repository | `dev init check > dev ships Setup Dev as its guide, and a registered repository leaves nothing missing` |

## T-0707 — a running codex worker's log shows in the Log section

| id | file | mutation | failing test |
|---|---|---|---|
| T-0707-M1 | packages/dev/src/views.ts | the log path ignored the placed worker's harness step and used the default worker's | `the log of a running work step whose stage has its own pool > shows the log of the pool's codex worker while it runs, not the default worker's` |
| T-0707-M2 | packages/dev/src/steps.ts | the work step did not record the worker the pool placed | `the log of a running work step whose stage has its own pool > shows the log of the pool's codex worker while it runs, not the default worker's` |
| T-0707-M3 | packages/dev/src/views.ts | text deltas left at the end of the log were not shown | `dev views > a codex log's text deltas are joined into the agent's text where a tool call follows (T-0707)` |
| T-0707-M4 | packages/dev/src/views.ts | a `message_end` with its text did not drop the deltas it repeats | `dev views > deltas that a message_end repeats in full are shown once (T-0707)` |

## T-0716 — the workIn setting

| id | file | mutation | failing test |
|---|---|---|---|
| T-0716-M1 | packages/dev/src/settings.ts | the branch checks were skipped at load | `dev.json workIn > branch with concurrency above 1 is refused, naming what to change` |
| T-0716-M2 | packages/dev/src/settings.ts | `repositoryTaskCap` did not return 1 for branch | `dev.json workIn > repositoryTaskCap is 1 for branch whatever the pools say` |
| T-0716-M3 | packages/dev/src/settings.ts | a branch repository with `concurrency` 2 was accepted | `dev.json workIn > branch with concurrency above 1 is refused, naming what to change` |
| T-0716-M4 | packages/dev/src/settings.ts | a pool whose workers add up to 2 was accepted for branch | `dev.json workIn > branch with workers that add up to more than 1 in a pool is refused` |
| T-0716-M5 | packages/dev/src/steps.ts | `taskContext` read the file again instead of the attempt's recorded text | `dev/worktree > a later step of the attempt reads the recorded dev.json, not the file (T-0716)` |
| T-0716-M6 | packages/dev/src/steps.ts | the worktree step did not record the text on the attempt | `dev/worktree > dev.json is recorded when an attempt starts and a replay keeps it (T-0716)` |
| T-0716-M7 | packages/dev/src/steps.ts | a replay of the worktree step read the file instead of keeping the attempt's record | `dev/worktree > dev.json is recorded when an attempt starts and a replay keeps it (T-0716)` |
| T-0724-M1 | packages/dev/src/steps.ts | the work step read `flowCommit` from the run's params instead of the stage's own params | `dev/work > commit true from the step's own params commits every attempt, including a later one (T-0724)` |
| T-0737-M1 | packages/dev/src/steps.ts | the failed commit's reason was dropped from the "uncommitted changes" message | `dev/work > a commit the stage asked for that fails is reported with git's reason (T-0737)` |
| T-0717-M1 | packages/dev/src/chat.ts | `runChatAccess` opened a worktree for `edits` in a `workIn` `branch` repository | `a repository chat with workIn branch > at edits and full it works in the main clone: no worktree question, no work/chat branch, writes allowed there` |
| T-0717-M2 | packages/dev/src/chat.ts | `dev/chat_settings` gave a `branch` chat the read-only profile | `a repository chat with workIn branch > the first reply's context no longer says read-only` |
| T-0717-M3 | packages/dev/src/chat.ts | the starting text of a `branch` chat still said read-only | `a repository chat with workIn branch > the first reply's context no longer says read-only` |

## T-0718 — the worktree step of a branch repository

| id | file | mutation | failing test |
|---|---|---|---|
| T-0718-M1 | packages/dev/src/steps.ts | a main clone with uncommitted changes was switched anyway | `dev/worktree with workIn branch > a clone with uncommitted changes refuses to start and names the files` |
| T-0718-M2 | packages/dev/src/steps.ts | the start branch was not recorded before the switch | `dev/worktree with workIn branch > a crash before the switch: the same run records the start, then switches` |
| T-0718-M3 | packages/dev/src/steps.ts | main was merged into a dirty tree on the task's branch | `dev/worktree with workIn branch > a crash before the step saved its result, with edits already in the tree, keeps the edits` |
| T-0718-M4 | packages/dev/src/steps.ts | a clone moved to another branch than the recorded start was switched anyway | `dev/worktree with workIn branch > the person moving the clone to another branch between visits is not overridden` |
| T-0718-M5 | packages/dev/src/steps.ts | dev did not commit what the worker left in a branch repository | `dev/work with workIn branch > runs in the main clone on the task branch; dev commits what the worker left` |
| T-0718-M6 | packages/dev/src/gate.ts | a main-checkout line was held against an attempt that works in the main clone | `dev/review and the main checkout > an attempt that works in the main clone is not held to a main-checkout line (T-0718)` |
| T-0718-M7 | packages/dev/src/steps.ts | the progress note was not excluded from the clone's status | `dev/worktree with workIn branch > the progress note never shows in the clone's status` |
| T-0718-M8 | packages/dev/src/steps.ts | the work step ran with the clone on another branch than the task's | `dev/work with workIn branch > the work step refuses when the clone is not on the task's branch` |
| T-0718-M9 | packages/dev/src/steps.ts | a later visit forgot the start branch an earlier attempt recorded | `dev/worktree with workIn branch > a second visit with the clone on the task's branch merges main again and keeps the start` |
| T-0718-M10 | packages/dev/src/steps.ts | `workPath` gave a worktree path in branch mode | `dev/worktree with workIn branch > switches the main clone to work/<id> from main and records where it started` |
| T-0718-M11 | packages/dev/src/flow-compiler.ts | `commit: false` was not passed to the work step | `a work stage that says commit false reaches the work step, so a branch repository does not commit for it (T-0718)` |
| T-0718-M12 | packages/dev/src/steps.ts | dev committed in a branch repository although the stage said the worker commits | `dev/work with workIn branch > a stage that says the worker commits itself gets no commit from dev` |
| T-0718-M13 | packages/dev/src/steps.ts | a clone on no branch was switched | `dev/worktree with workIn branch > a clone that is not on a branch refuses to start` |
| T-0718-M14 | packages/dev/src/steps.ts | `dev/reverify` prepared a worktree instead of the clone's branch in a branch repository | `dev/reverify with workIn branch > merges the moved main into the task's branch in the clone and keeps the start (T-0718)` |
| T-0718-M15 | packages/dev/src/steps.ts | the work step took the snapshot of the main checkout for an attempt that works in it | `dev/work with workIn branch > the main checkout is not read before and after the worker (T-0718)` |
| T-0718-M16 | packages/dev/src/steps.ts | the work step compared the main checkout after the worker for an attempt that works in it | `dev/work with workIn branch > the main checkout is not read before and after the worker (T-0718)` |
| T-0718-M17 | packages/dev/src/steps.ts | `dev/reverify` did not pass the attempt's recorded start branch to the branch preparation | `dev/reverify with workIn branch > merges the moved main into the task's branch in the clone and keeps the start (T-0718)` |
| T-0719-M1 | packages/dev/src/integrate.ts | `followMain` did not switch the clone back to the starting branch before the fast-forward | `integrate in branch mode > the clone goes back to the starting branch and follows main` (and each kill-and-rerun test) |
| T-0719-M2 | packages/dev/src/mainclone.ts | `switchBackToStart` switched a clone with uncommitted changes | `integrate in branch mode > a clone with uncommitted changes stays on the task branch and the note says so` |
| T-0719-M3 | packages/dev/src/settings.ts | the default cleanup hook ran `git branch -D` on a branch the clone has checked out | `integrate in branch mode > a clone with uncommitted changes stays on the task branch and the note says so` |
| T-0720-M1 | packages/dev/src/schedule.ts | a task whose attempt works in the clone held no slot while it waited, was paused or was ready | `a branch-mode task holds the main clone until it ends > a waiting task keeps a second task from starting` (and the paused and ready ones) |
| T-0720-M2 | packages/dev/src/schedule.ts | a ready task that holds the clone counted against its own start | `a branch-mode task holds the main clone until it ends > a ready task that already holds the clone is not held by itself` |
| T-0720-M3 | packages/dev/src/service.ts | cancel did not switch the clone back to the starting branch | `cancel in branch mode > switches the clone back to the starting branch and keeps the task branch` and `> a dirty clone stays where it is and the task says so` |
| T-0720-M4 | packages/dev/src/project-settings.ts | a dev.json save was allowed while a task held the clone | `dev.json in branch mode > a save is refused while a task holds the clone, and allowed once it ends` |
| T-0720-M5 | packages/dev/src/steps.ts | a later attempt read dev.json from the clone, which is on the task branch | `dev.json in branch mode > the next attempt reads the starting branch's dev.json, not the task branch's` |
| T-0721-M1 | packages/dev/src/chat.ts | a repository chat's reply stayed writable while a task held the main clone | `a task that holds the main clone makes a repository chat read-only > the reply is read-only, offers no worktree, and its context says why and what to do` |
| T-0721-M2 | packages/dev/src/steps.ts | a task started while a chat reply that can write in the clone was being written | `a task does not start while a chat reply that can write is live > a edits reply being written refuses the start and names the chat` |
| T-0721-M3 | packages/dev/src/clone-chat.ts | a read-only (plan) reply counted as a writer and stopped a task | `a task does not start while a chat reply that can write is live > a read-only reply (plan) does not stop the start` |
| T-0721-M4 | packages/dev/src/steps.ts | a start refused before the clone moved was recorded as holding the clone | `a task does not start while a chat reply that can write is live > a refused start holds nothing: the chat stays writable and the next start is checked again` |

## T-0739 — a commit on the main clone during an attempt

| id | file | mutation | failing test |
|---|---|---|---|
| T-0739-M1 | packages/dev/src/steps.ts | a moved HEAD of the main clone was not compared, only its status | `dev/work > a commit on the main clone's branch with a clean tree is reported (T-0739)` |
| T-0739-M2 | packages/dev/src/gate.ts | a moved-HEAD entry was reported as a changed file | `dev/review and the main checkout > a moved main clone is a major finding about the commit, not a file (T-0739)` |
| T-0739-M3 | packages/dev/src/announce.ts | the "work did nothing" reason dropped the main-checkout note | `a visit that changed nothing carries the main-checkout note (T-0739)` |
| T-0739-M4 | packages/dev/src/steps.ts | a moved HEAD was reported for every gained commit, not only those not on the remote's main | `dev/work > a commit pushed to the remote's main during work is not a finding (T-0739)` and `dev/work > dev's own fast-forward of the main clone during work is not a finding (T-0739)` |

## T-0745 — a chat that moved to its worktree

| id | file | mutation | failing test |
|---|---|---|---|
| T-0745-M1 | packages/dev/src/chat.ts | opening the worktree left the chat at level `plan`, so the reply there was still read-only | `dev/chat_worktree > the worktree takes the chat off plan: its level moves to edits and the chat says so, so the agent can write there` |
| T-0745-M2 | packages/dev/src/chat.ts | a reply that ended because the chat had already moved was not answered again | `dev/chat_worktree > a reply that ended because the chat moved meanwhile is answered again, though the worktree was already open` |
| T-0722-M1 | packages/dev/src/git.ts | a repository with no remote still fetched (`fetchRemote` ran `git fetch` for an absent remote) | `a repository with no remote > worktree, work and verify never fetch or push, and the branch stays local` |
| T-0722-M2 | packages/dev/src/integrate.ts | with no remote, the clone that has main checked out got only its ref moved, not its files | `a repository with no remote > integrate moves the local main branch and the clone on it follows` |
| T-0722-M3 | packages/dev/src/settings.ts | a settings file that names no remote kept `origin` for a repository that has none | `a repository with no remote > add writes settings that name no remote, and the settings read as none` |
| T-0722-M4 | packages/dev/src/settings.ts | the default cleanup hook pushed a branch delete to an empty remote name | `a repository with no remote > integrate moves the local main branch and the clone on it follows` (its cleanup step must record no failure) |
| T-0722-M5 | packages/dev/src/service.ts | `addRepository` refused a repository with no remote again | `a repository with no remote > add writes settings that name no remote, and the settings read as none` |
| T-0722-M6 | packages/dev/src/check.ts | the init check no longer looked for the local main branch when there is no remote | `a repository with no remote > the init check passes when main exists locally and fails when it does not` |
| T-0722-M7 | packages/dev/src/steps.ts | `runWork` pushed the task branch to `origin` when the repository has no remote | `a repository with no remote > worktree, work and verify never fetch or push, and the branch stays local` |
| T-0722-M8 | packages/dev/src/integrate.ts | `pushAllowed` asked a scheduled run before a merge that only moves the local main branch | `a repository with no remote > a scheduled integrate asks nothing: no push leaves the machine` |
| T-0722-M9 | packages/dev/src/integrate.ts | `landOnMain` moved the ref with `update-ref` where the clone has main checked out, so a change that cannot fast-forward was not refused | `a repository with no remote > a main that does not fast-forward is refused, not overwritten` (the same break as M2) |
| T-0722-M10 | packages/dev/src/views.ts | the task diff compared with `undefined/main` when there is no remote | `a repository with no remote > the diff of a task is read against the local main branch` |

## T-0747 — dev clip findings (server side)

| id | file | mutation | failing test |
|---|---|---|---|
| T-0747-M1 | packages/dev/src/mainclone.ts | the fast-forward's status check counted untracked files again (`--untracked-files=normal`) | `an untracked file elsewhere does not stop the fast-forward (T-0747)` and `an untracked file at a path the merge adds is refused with the reason (T-0747)` |
| T-0747-M2 | packages/dev/src/mainclone.ts | a refusal over untracked files did not name them | `an untracked file at a path the merge adds is refused with the reason (T-0747)` |
| T-0747-M3 | packages/dev/src/views.ts | a call the access profile denied was shown as the raw denied/failed lines | `dev views > a call the access profile stopped reads as a normal guard, not a failure (T-0747)` |
| T-0747-M4 | packages/dev/src/views.ts | the Review section did not escape the reviewer's text | `dev views > the Review section shows the latest round and reaches earlier ones, safe as Markdown (T-0747)` |
| T-0750-M1 | packages/dev/src/views.ts | the Review section's fix level was read from the repository's current dev.json, not the one recorded with the round | `dev views > the Review section shows the latest round and reaches earlier ones, safe as Markdown (T-0747)` |
| T-0750-M2 | packages/dev/src/views.ts | the Review section listed oldest round first (sort reversed) | `dev views > the Review section shows the latest round and reaches earlier ones, safe as Markdown (T-0747)` |
| T-0750-M3 | packages/dev/src/views.ts | the Review section offered no pages or next cursor for several rounds, or showed for a task with no review | `dev views > the Review section shows the latest round and reaches earlier ones, safe as Markdown (T-0747)` |

## T-0752 — an empty change after failed work does not pass

| id | file | mutation | failing test |
|---|---|---|---|
| T-0752-M1 | packages/dev/src/gate.ts | the review passed an empty diff even when the work never reported done (condition `workDone === false` removed) | `an empty diff after work that did not finish goes back to work, not to a pass (T-0752)` |
| T-0752-M2 | packages/dev/src/actions.ts | `dev:reverify` accepted a task whose work did not finish | `reverify after work that did not finish refuses and says to rework (T-0752)` |
| T-0752-M3 | packages/dev/src/steps.ts | the work step recorded `workDone` true for every result | `dev/work > a failed work and a new worktree visit in the same run count a new attempt` |

## T-0729 — gitStateOf

| id | file | mutation | failing test |
|---|---|---|---|
| T-0729-M1 | packages/dev/src/git-state.ts | compared the top level with the folder without resolving links | `gitStateOf > a folder reached through a symlink to the root is the root` |
| T-0729-M2 | packages/dev/src/git-state.ts | answered `ready` without looking for a commit | `gitStateOf > no commit: an unborn branch is named as git names it` |
| T-0729-M3 | packages/dev/src/git-state.ts | identity counted as set with only a name | `gitStateOf > identity needs both the name and the email` |
| T-0729-M4 | packages/dev/src/git-state.ts | an empty `user.email` counted as a value | `gitStateOf > a repository's own configuration wins and an empty value is unset` |
| T-0729-M5 | packages/dev/src/git-state.ts | the branch was read without `--short`, giving `refs/heads/<name>` | `gitStateOf > ready, with the current branch` |
| T-0754-M1 | packages/dev/src/gate.ts | the empty-diff refusal fired only when `workDone === false`, so an attempt with no recorded `workDone` passed | `an empty diff with no record of the work finishing goes back to work (T-0754)` |

## T-0730 — adding a folder without git

| id | file | mutation | failing test |
|---|---|---|---|
| T-0730-M1 | packages/dev/src/service.ts | a subfolder of a repository was no longer refused | `dev repositories > a subfolder of a repository is refused, naming the root` |
| T-0730-M2 | packages/dev/src/service.ts | a folder without git was written without `workIn` `"branch"` | `dev repositories > a folder with no git is added as it is, working in place with no remote` |
| T-0730-M3 | packages/dev/src/service.ts | the exclude file was written for a folder with no repository too | `dev repositories > a folder with no git is added as it is, working in place with no remote` |
| T-0730-M4 | packages/dev/src/check.ts | the check did not skip a folder that is not ready | `dev init check > a folder without git is skipped and never reported as missing git` |

## T-0730 rework — a failed git call is not "no repository"

| id | file | mutation | failing test |
|---|---|---|---|
| T-0730-M5 | packages/dev/src/git-state.ts | a refused `rev-parse --show-toplevel` read as `no repository` instead of an error | `gitStateOf > a folder git refuses is an error with git's message, not no repository` |
| T-0730-M6 | packages/dev/src/git-state.ts | any failure of the question counted as git saying "no repository" | `gitStateOf > a folder git refuses is an error with git's message, not no repository` |
| T-0730-M7 | packages/dev/src/git-state.ts | git's messages were not forced to English | `git that succeeds without printing > git's message in another language is still read as no repository` |
| T-0730-M8 | packages/dev/src/check.ts | `checkDev` skipped a folder git could not judge | `dev init check > a folder git refuses is a failed check with git's message` |

## T-0731 — chat in a folder without git

| id | file | mutation | failing test |
|---|---|---|---|
| T-0731-M1 | packages/dev/src/chat.ts | `openChatWorktree` did not refuse a folder that is not ready, so the step and the access change went on to git | `a chat in a folder without git > a worktree is refused, by the step and by the access change, and the chat stays` |
| T-0731-M2 | packages/dev/src/chat.ts | the chat context never said the folder has no git | `a chat in a folder without git > opens, and its context says there is no git and the chat may change files` |

## T-0732 — creating a task needs git

| id | file | mutation | failing test |
|---|---|---|---|
| T-0732-M1 | packages/dev/src/service.ts | `addPlan` did not check that git is ready | `a task needs git > no repository: dev:plan and dev plan add refuse in plain words and leave nothing` |
| T-0732-M2 | packages/dev/src/service.ts | `addTaskLocked` did not check that git is ready | `a task needs git > dev:task and task add refuse when git went away after the plan was made` |
| T-0732-M3 | packages/dev/src/steps.ts | `prepareWorktree` did not refuse a folder without git | `a task needs git > the worktree step refuses with the same sentence` |
| T-0732-M4 | packages/dev/src/git-state.ts | the no-commit state said the no-repository sentence | `a task needs git > no commit: the refusal asks for the first commit` |
| T-0732-M5 | packages/dev/src/git-state.ts | the subfolder sentence did not name the root or the add command | `a task needs git > a subfolder names the root and the command` |
| T-0732-M6 | packages/dev/src/steps.ts | `prepareBranch` did not refuse a folder without git | `a task needs git > the branch-mode step refuses with the same sentence` |
| T-0733-M1 | packages/dev/src/setup-git.ts | `gitignoreProblem` never reported a secret name that the text lets in | `the .gitignore text check > accepts the defaults and refuses text that lets a secret in, a null byte or a huge text` |
| T-0733-M2 | packages/dev/src/setup-git.ts | `applyLocked` did not empty the index before adding the approved paths | `applySetupGit > what was staged before is not in the commit` |
| T-0733-M3 | packages/dev/src/setup-git.ts | `applyLocked` ran `git add -A` instead of adding the approved paths | `applySetupGit > makes a branch-mode repository without a remote, committing only the approved paths` |
| T-0733-M4 | packages/dev/src/setup-git.ts | the identity of the request was not written to the repository's git configuration | `applySetupGit > makes a branch-mode repository without a remote, committing only the approved paths` |
| T-0733-M5 | packages/dev/src/setup-git.ts | `refuseUnsafeFolder` did not refuse the home folder | `the file list for the first commit > the home folder and a disk root are refused` |
| T-0733-M6 | packages/dev/src/setup-git.ts | `updateSettings` kept `remote` in `dev.json` | `applySetupGit > makes a branch-mode repository without a remote, committing only the approved paths` |
| T-0733-M7 | packages/dev/src/setup-git.ts | a folder with `git init` done and no commit was taken for finished | `applySetupGit > a process killed after git init and before the commit is finished by the next run` |
| T-0733-M8 | packages/dev/src/register-requests.ts | a failed setup request was rewritten with only its path and error | `a request to set up git, carried by the request file > one that fails stays whole with its reason and is a pending item` |
| T-0733-M9 | packages/dev/src/git.ts | `printsOnSuccess` expected output from `symbolic-ref HEAD refs/heads/<name>` | `applySetupGit > again after it ended does nothing more` |
| T-0733-M10 | packages/dev/src/setup-git.ts | `firstCommitList` raised the large-folder threshold to twice the limit | `the file list for the first commit > above the limit it says to check the .gitignore` |
| T-0733-M11 | packages/dev/src/setup-git.ts | `firstCommitList` did not set nested repositories apart from the files | `the file list for the first commit > is made without writing anything into the folder, honours the text, and lists nested repositories apart` |
| T-0733-M12 | packages/dev/src/setup-git.ts | `firstCommitList` did not leave dev's own folders (`.operad-worktrees/`, `.radian-sandbox/`) out | `the file list for the first commit > is made without writing anything into the folder, honours the text, and lists nested repositories apart` |
| T-0733-M13 | packages/dev/src/setup-git.ts | `applyLocked` did not refuse a subfolder naming the root | `applySetupGit > refuses the home folder, a subfolder (naming the root), a bad .gitignore and a machine without git` |
| T-0733-M14 | packages/dev/src/setup-git.ts | `applyLocked` did not refuse a machine without git | `applySetupGit > refuses the home folder, a subfolder (naming the root), a bad .gitignore and a machine without git` |
| T-0733-M15 | packages/dev/src/setup-git.ts | `applyLocked` did not refuse a first commit without a name and email | `applySetupGit > without a name and email anywhere it refuses and leaves no repository` |
| T-0733-M16 | packages/dev/src/setup-git.ts | `validPaths` accepted `..` and `.git` paths | `applySetupGit > paths outside the folder are refused` |
| T-0733-M17 | packages/dev/src/register-requests.ts | the standing item of a failed setup request used the registration wording | `a request to set up git, carried by the request file > one that fails stays whole with its reason and is a pending item` |
| T-0733-M18 | packages/dev/src/setup-git.ts | `applyLocked` did not refuse a `.gitignore` text that drops a line of the folder's own file | `a folder that already has a .gitignore > a text that drops a line is refused and nothing in the folder changes` |
| T-0733-M19 | packages/dev/src/setup-git.ts | `firstCommitList` did not return the folder's own `.gitignore` text | `a folder that already has a .gitignore > the list returns its text, and a proposal that keeps every line commits and keeps the line` |
| T-0733-M20 | packages/dev/src/setup-git.ts | `firstCommitList` did not refuse a text that drops a line of the folder's own `.gitignore` | `a folder that already has a .gitignore > a text that drops a line is refused and nothing in the folder changes` |
| T-0757-M1 | packages/dev/src/steps.ts | `looseTaskContext` read dev.json from the file and ignored the attempt's recorded text | `dev/worktree > a step that can retry reads the recorded dev.json too, and a recorded text this build refuses falls back to the file (T-0757)` |
| T-0757-M2 | packages/dev/src/steps.ts | `recordedSettings` let the error of a recorded text this build refuses escape instead of falling back to the file | `dev/worktree > a step that can retry reads the recorded dev.json too, and a recorded text this build refuses falls back to the file (T-0757)` |
| T-0800-M1 | packages/dev/src/views.ts | `repoViews.row` did not use the singular "task" for one open task | `the repo type > the row counts open plans and open tasks as they change` |

## T-0810 — cleanup releases a worktree first

| id | file | mutation | failing test |
|---|---|---|---|
| T-0810-M62 | packages/dev/src/integrate.ts | cleanup released no worktree | `a removed folder > dev's cleanup stops a task worktree's terminals before it removes the worktree` |
| T-0810-M63 | packages/dev/src/integrate.ts | cleanup released the worktree only after its hooks ran | `a removed folder > dev's cleanup stops a task worktree's terminals before it removes the worktree` |

## T-0817 — what the reviews of the terminal tasks found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0817-M1 | packages/dev/src/integrate.ts | a hook that runs `git worktree remove` without the variable released nothing | `a removed folder > dev's cleanup stops both worktrees' terminals before a hook that runs git worktree remove` |
| T-0817-M2 | packages/dev/src/integrate.ts | cleanup did not release the checking worktree | `a removed folder > dev's cleanup stops both worktrees' terminals before a hook that names $OPERAD_WORKTREE`, `a removed folder > dev's cleanup stops both worktrees' terminals before a hook that runs git worktree remove` |
| T-0817-M3 | packages/dev/src/gate.ts | the checking worktree was made again without releasing it | `a removed folder > dev making a checking worktree again stops its terminals first` |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M20 | packages/dev/src/settings.ts | the default worker ignored which agent is on the machine | `the agent of a repository that names no worker > passes over an enabled harness whose agent is not on the machine` |

## T-0831 — review findings of the offered shipped plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0831-M9 | packages/dev/src/settings.ts | the agent's own name as `command` counted as present | `the agent of a repository that names no worker > the agent's own name as `command` does not make claude or pi count as there` |
## T-0837 — the cost of asking whether a task can be created

| id | file | mutation | failing test |
|---|---|---|---|
| T-0837-M1 | packages/dev/src/git-state.ts | the refusal check read the whole git state again, identity and branch included | `taskRefusalOf > a ready folder costs two git runs, for the root and the commit` |

## T-0849: operad no longer ships radian

| id | file | mutation | failing test |
|---|---|---|---|
| T-0849-M13 | packages/dev/src/settings.ts | radian stayed first in the order of default agents | `the agent of a repository that names no worker > is never radian, which operad does not ship, even with radian on PATH` |
| T-0849-M14 | packages/dev/src/settings.ts | a home with no agent enabled defaulted to `radian/agent` | `the agent of a repository that names no worker > is pi when the home enables no harness` |
| T-0849-M15 | packages/dev/src/chat.ts | the description of `dev:chat` named radian again | `dev:chat > the action lists its agent choices, keeps the field optional, says nothing of radian and has no harness alias` |

## T-0858 — lookups pass over the desktop app's pi wrapper

| id | file | mutation | failing test |
|---|---|---|---|
| T-0858-M9 | packages/dev/src/settings.ts | the default agent counted a wrapper as pi | `the agent of a repository that names no worker > does not take the desktop app's pi wrapper for pi, unless the home holds pi` |

## T-0863 — a hung two-package prepare test says where it was

| id | file | mutation | failing test |
|---|---|---|---|
| T-0863-M1 | packages/dev/test/stage-trail.ts | the report was written even after the test reached its end | `the stage trail > a test that reached its end reports nothing` |
| T-0863-M2 | packages/dev/test/stage-trail.ts | the report printed each log whole, not its last lines | `the stage trail > the report ends every log under the root, a named file and the disk wait` |
| T-0863-M3 | packages/dev/test/heavy/gate.test.ts | the two-package test's `bun install` ran with the shared cache again (`BUN_INSTALL_CACHE_DIR` removed from the prepare line) | `prepare > a change spanning two packages > with a prepare command that installs, the test passes in the review checkout` |

## T-0866 — flaky-tests review findings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0866-M1 | packages/dev/test/stage-trail.ts | a file that could not be read threw out of the report again | `the stage trail > a file that cannot be read is named as such, and the rest is still reported` |
| T-0874-M8 | packages/dev/src/git.ts | the file monitor was not turned off | `dev's git runs no configured file monitor, external diff or text conversion` |
| T-0874-M9 | packages/dev/src/git.ts | a diff ran the configured external diff and text conversion | `dev's git runs no configured file monitor, external diff or text conversion` |

| T-0880-M1 | packages/dev/src/settings.ts | the default auto level of a new plan was `off` again | `a new plan's auto level > is run, and confirming the plan starts its task` |
| T-0880-M2 | packages/dev/src/commands.ts | a new plan ignored the repository's `autoDefault` and started at `run` | `a new plan's auto level > is off in a repository whose dev.json says so, and confirming starts nothing` |
| T-0880-M3 | packages/dev/src/flaky.ts | the flaky-tests plan of a repository with no confirmed plan started at `off`, not the repository's level | `a flaky test proposes a task > a repository without any plan gets the flaky-tests plan, once, at the default level` |
| T-0880-M4 | packages/dev/src/index.ts | the tick no longer registered the repositories Setup Dev asked for | `a repository Setup Dev registers in a running serve > gets its confirmed task started without a restart, with dev on before approval` |
| T-0880-M5 | packages/dev/skills/setup/SKILL.md | the guide told the bot to keep `autoDefault` at `off` | `the Setup Dev page > the guide proposes no auto level, so new plans start at the default` |
| T-0886-M1 | packages/dev/src/service.ts | a recount wrote the counts of the tasks its caller had read, not of those read under the lock | `a write that lands while a pass holds older reads > a task added during a pass stays counted and its plan can be confirmed` |
| T-0886-M2 | packages/dev/src/service.ts | a recount wrote the plan without the repository lock | `a write that lands while a pass holds older reads > a recount waits for the repository lock and keeps what its holder wrote` |
| T-0886-M3 | packages/dev/src/service.ts | the finished mark was written without looking for open tasks | `a write that lands while a pass holds older reads > a plan given a new task during a pass is not marked finished` |
| T-0886-M4 | packages/dev/src/actions.ts | `dev:priority` on a plan at auto off suggested `--level merge` again | `dev actions > priority on a plan whose auto level is off says the scheduler will not start it` |
| T-0886-M5 | packages/dev/src/service.ts | a recount that gave up on a held repository lock failed its caller | `a write that lands while a pass holds older reads > a recount that gives up on a held lock leaves the counts and does not fail` |
| T-0886-M6 | packages/dev/src/service.ts | a recount of a removed repository's plan failed its caller | `a write that lands while a pass holds older reads > a recount of a removed repository's plan leaves the counts and does not fail` |
| T-0889-M1 | packages/dev/src/schedule.ts | a pass recorded a plan's task signature when its recount gave up | `a write that lands while a pass holds older reads > a finished plan whose recount gave up is counted by a later pass` |
| T-0889-M2 | packages/dev/src/schedule.ts | a pass went on to the next plan after a recount gave up | `a write that lands while a pass holds older reads > a pass waits for a held lock once, not once for each plan to recount` |
| T-0889-M3 | packages/dev/src/service.ts | the finished mark was written without checking that the plan is still confirmed | `a write that lands while a pass holds older reads > a plan cancelled during a pass is not marked finished` |
| T-0882-M1 | packages/dev/src/standing.ts | the draft plan's item did not cover the chats | `what a chat's agent asks dev for > a new draft plan waits in that chat only once it has a task, until it is confirmed` |
| T-0882-M2 | packages/dev/src/standing.ts | a proposed task's item did not cover its chat | `what a chat's agent asks dev for > a task in a confirmed plan waits on its own, until it is confirmed or cancelled` |
| T-0882-M3 | packages/dev/src/standing.ts | a draft a chat caused was not announced | `what a chat's agent asks dev for > a new draft plan waits in that chat only once it has a task, until it is confirmed` |
| T-0882-M4 | packages/dev/src/standing.ts | a task a chat caused was not announced | `what a chat's agent asks dev for > a task in a confirmed plan waits on its own, until it is confirmed or cancelled` |
| T-0882-M5 | packages/dev/src/commands.ts | `task add` did not refer the chat to what waits | `what a chat's agent asks dev for > a person's draft that a chat adds a task to shows there, and in each chat that added one` |
| T-0882-M6 | packages/dev/src/service.ts | a draft plan was not stored as waiting | `what a chat's agent asks dev for > a new draft plan waits in that chat only once it has a task, until it is confirmed` |
| T-0882-M7 | packages/dev/src/service.ts | a proposed task was not stored as waiting | `what a chat's agent asks dev for > a task in a confirmed plan waits on its own, until it is confirmed or cancelled` |
| T-0882-M8 | packages/dev/src/actions.ts | confirming a plan did not have the chat read again | `what a chat's agent asks dev for > a new draft plan waits in that chat only once it has a task, until it is confirmed` |
| T-0882-M9 | packages/dev/src/actions.ts | confirming a task did not have the chat read again | `what a chat's agent asks dev for > a task in a confirmed plan waits on its own, until it is confirmed or cancelled` |
| T-0882-M10 | packages/dev/src/actions.ts | cancelling a plan did not have the chat read again | `what a chat's agent asks dev for > cancelling the draft takes it out of the chat` |
| T-0882-M11 | packages/dev/src/actions.ts | cancelling a task did not have the chat read again | `what a chat's agent asks dev for > a task in a confirmed plan waits on its own, until it is confirmed or cancelled` |
| T-0882-M14 | packages/dev/src/commands.ts | `plan add` did not refer the chat to the plan | `what a chat's agent asks dev for > a plan a chat made shows there when a person adds its task` |
| T-0882-M15 | packages/dev/src/standing.ts | the draft's item left out the chat that made the plan | `what a chat's agent asks dev for > a plan a chat made shows there when a person adds its task` |
| T-0882-M16 | packages/dev/src/service.ts | a plan or task that stopped waiting kept its mark's key, set to undefined | `2 000 random operations rebuild from history every time` |
| T-0882-M17 | packages/dev/src/standing.ts | a draft a chat caused offered every action that holds | `what a chat's agent asks dev for > a draft and a task a chat caused offer confirm and cancel only` |
| T-0882-M18 | packages/dev/src/standing.ts | a task a chat caused offered every action that holds | `what a chat's agent asks dev for > a draft and a task a chat caused offer confirm and cancel only` |
| T-0882-M19 | packages/dev/src/standing.ts | a draft no chat caused was limited to confirm and cancel | `what a chat's agent asks dev for > a draft no chat caused still offers the plan's other actions` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M8 | packages/dev/skills/setup/SKILL.md | the approval was asked for without the form | `how a setup guide talks to the person > dev/skills/setup/SKILL.md asks for the approval by the form` |
| T-0873-M9 | packages/dev/skills/setup/SKILL.md | the guide no longer said at the start how many steps are left | `how a setup guide talks to the person > dev/skills/setup/SKILL.md counts the steps at the start` |
| T-0873-M10 | packages/dev/skills/git/SKILL.md | the guide took the person's word that they approved | `how a setup guide talks to the person > dev/skills/git/SKILL.md checks the approval` |
| T-0873-M11 | packages/dev/skills/git/SKILL.md | the install of git was not offered Done and checked again | `how a setup guide talks to the person > dev/skills/git/SKILL.md checks the install` |
| T-0873-M14 | packages/dev/skills/setup/SKILL.md | the guide asked which way to work again | `the Setup Dev page > the guide does not ask which way to work and always works on a branch in the folder` |
| T-0873-M15 | packages/dev/skills/setup/SKILL.md | the result no longer said how to switch later | `the Setup Dev page > the guide's result says which way was chosen and how to switch later` |
| T-0873-M16 | packages/dev/skills/git/SKILL.md | the name and email were asked for without the form | `how a setup guide talks to the person > dev/skills/git/SKILL.md asks for the name and email by the form` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M8 | packages/dev/skills/setup/SKILL.md | the approval was asked for without the form | `how a setup guide talks to the person > dev/skills/setup/SKILL.md asks for the approval by the form` |
| T-0873-M9 | packages/dev/skills/setup/SKILL.md | the guide no longer said at the start how many steps are left | `how a setup guide talks to the person > dev/skills/setup/SKILL.md counts the steps at the start` |
| T-0873-M10 | packages/dev/skills/git/SKILL.md | the guide took the person's word that they approved | `how a setup guide talks to the person > dev/skills/git/SKILL.md checks the approval` |
| T-0873-M11 | packages/dev/skills/git/SKILL.md | the install of git was not offered Done and checked again | `how a setup guide talks to the person > dev/skills/git/SKILL.md checks the install` |
| T-0873-M14 | packages/dev/skills/setup/SKILL.md | the guide asked which way to work again | `the Setup Dev page > the guide does not ask which way to work and always works on a branch in the folder` |
| T-0873-M15 | packages/dev/skills/setup/SKILL.md | the result no longer said how to switch later | `the Setup Dev page > the guide's result says which way was chosen and how to switch later` |
| T-0873-M16 | packages/dev/skills/git/SKILL.md | the name and email were asked for without the form | `how a setup guide talks to the person > dev/skills/git/SKILL.md asks for the name and email by the form` |
| T-0901-M3 | packages/dev/skills/setup/SKILL.md | the guide passed `--work-in` without the person asking for the other way | `the Setup Dev page > the guide does not ask which way to work, keeps today's way and passes on a requested one` |
| T-0901-M10 | packages/dev/skills/setup/SKILL.md | the guide no longer limited the workers of a pool with `branch` | `the Setup Dev page > the guide does not ask which way to work, keeps today's way and passes on a requested one` |
| T-0905-M1 | packages/dev/src/git-state.ts | the readiness check ignored the test hook and asked git about the known folder | `a task needs git > the test hook answers ready for its one folder only` (`packages/dev/test/heavy/task-needs-git.test.ts`) |

| T-0895-M2 | packages/dev/src/commands.ts | every use of `repo` was open to agents | `the command tool of a chat's agent > refuses to remove a repository, and the person's command line still removes it` (`packages/cli/test/heavy/agent-command.test.ts`) |
| T-0895-M3 | packages/dev/src/commands.ts | `plan add` was closed to agents | `the command tool of a chat's agent > still adds a plan and its task, and may not change or start the task` (`packages/cli/test/heavy/agent-command.test.ts`) |

| T-0909-M6 | packages/dev/src/commands.ts | `repo` read its first argument as the subcommand, not the one the parser reads | `the command tool > keeps a repository the owner did not let it remove` |

## T-0909 — which calls need no grant

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M23 | packages/dev/src/commands.ts | `dev plan add` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M24 | packages/dev/src/commands.ts | `dev task add` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M25 | packages/dev/src/commands.ts | `dev reruns` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |

## T-0922 — the hold's ready event comes after the fifo is open

| id | file | mutation | failing test |
|---|---|---|---|
| T-0922-M1 | packages/dev/test/fixtures/hold.ts | the ready event ran before the fifo was opened, so a release sent on it was dropped | `the hold fixture > a release written as soon as the hold says it is ready is not lost` |
## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M6 | packages/dev/skills/setup/SKILL.md | the guide asked which way to work again (the T-0873-M14 row names the test's old name) | `the Setup Dev page > the guide does not ask which way to work, keeps today's way and passes on a requested one` |

## T-0925 — follow-ups (2)

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M7 | packages/dev/src/gate.ts | the reviewer was not told it cannot ask a person | `dev/review > a reviewer gets a task's profile: the default's denies, not its asks` (`packages/dev/test/heavy/gate.test.ts`) |
| T-0925-M8 | packages/dev/src/index.ts | `testHost` lost its personOnly mark | `the test host is personOnly` |
| T-0925-M9 | packages/dev/skills/setup/SKILL.md | the commit check went back to `git status --porcelain .operad/dev.json`, so an ignored, staged-only or uncommitted file passes | `how a setup guide talks to the person > dev/skills/setup/SKILL.md checks the commit` |

## T-0932 — a prompt's scratch path is not repository text

| id | file | mutation | failing test |
|---|---|---|---|
| T-0932-M1 | packages/dev/test/heavy/example-repo.test.ts | a prompt's scratch path was read as repository text (the `state.root` normalization was removed) | `a repository that is not JavaScript > a plan and a task go from add through work, check, review and merge without bun or its conventions` |
## T-0931 — the committed dev.json's separate claude pool

| id | file | mutation | failing test |
|---|---|---|---|
| T-0931-M2 | packages/dev/test/dogfood-config.test.ts | the check looked only at the default pool, so a worker in its own pool was not counted | `this repository's committed dev.json > validates as it is, with a default pool and every worker in a pool` |
| T-0931-M3 | packages/dev/test/dogfood-config.test.ts | the single-worker form kept a flow that names a pool the form no longer has | `this repository's dev.json with the pi worker > worker.use pi/agent validates and the dev flow resolves it` |

## FACTS — step 1: dev writes a task's content facts

| id | file | mutation | failing test |
|---|---|---|---|
| FACTS-M6 | packages/dev/src/followups.ts | the follow-ups write of a task left out `TASK_PUT_OPTIONS` | `every task write in the dev source passes the content facts option` (`packages/dev/test/heavy/content-facts.test.ts`) |
| FACTS-M7 | packages/dev/src/service.ts | the central task write (`putTaskKeepingPlanCost`) left out `TASK_PUT_OPTIONS` | `content facts of a task's writes > creating, moving, reworking and cancelling a task record each brief change once`, `> the reject action's rework is recorded with the task's write`, `> an answer and a review round are each recorded once, after the change that wrote them`, `every task write in the dev source passes the content facts option` (`packages/dev/test/heavy/content-facts.test.ts`), `dev/work > the worker's final message is kept whole on the attempt (T-0317)` (`packages/dev/test/heavy/work.test.ts`) |
| FACTS-M8 | packages/dev/src/content-facts.ts | an answer was recorded on every write instead of only when it differs from the version before | `task content facts > an answer is recorded once, cleared once, and again for a new attempt` (`packages/dev/test/content-facts.test.ts`), `content facts of a task's writes > an answer and a review round are each recorded once, after the change that wrote them` (`packages/dev/test/heavy/content-facts.test.ts`) |
| FACTS-M9 | packages/dev/src/content-facts.ts | a review round's record was never recorded | `task content facts > a review round is recorded when its record changes, keyed by attempt and round` (`packages/dev/test/content-facts.test.ts`), `dev/review fallback and retry > a 429 falls back once, and the round passes without a rework` (`packages/dev/test/heavy/gate.test.ts`) |
| FACTS-M10 | packages/dev/src/content-facts.ts | the brief replacement's start could fall between the two UTF-16 units of one character | `brief splice > a character of two UTF-16 units is never cut in half` (`packages/dev/test/content-facts.test.ts`) |
| FACTS-M11 | packages/dev/src/followups.ts | the follow-ups write of a task left out `TASK_PUT_OPTIONS` (the scan now covers every package's `src`) | `every task write in packages/*/src passes TASK_PUT_OPTIONS` (`packages/dev/test/task-puts.test.ts`) |

## FACTS — step 2: the sections read a task's content facts

| id | file | mutation | failing test |
|---|---|---|---|
| FACTS-M12 | packages/dev/src/content-facts.ts | `foldTaskFacts` passed over answer facts | `folding a task's facts > a version takes its attempt's answer and review from the facts written with it` (`packages/dev/test/content-facts.test.ts`), `the sections that read a task's history > an answer and a review come from the content facts, not the change` (`packages/dev/test/heavy/content-facts-readers.test.ts`) |
| FACTS-M13 | packages/dev/src/content-facts.ts | `foldTaskFacts` passed over review facts | the same two tests as FACTS-M12 |
| FACTS-M14 | packages/dev/src/content-facts.ts | an attempt's answer fact was laid over a version whose change holds no answer | `folding a task's facts > an attempt with no answer or review keeps none, and another attempt's facts do not apply` (`packages/dev/test/content-facts.test.ts`) |
| FACTS-M15 | packages/dev/src/content-facts.ts | a version was yielded before the facts written with it were read | `folding a task's facts > a version takes its attempt's answer and review from the facts written with it` (`packages/dev/test/content-facts.test.ts`), `the sections that read a task's history > a task with content facts renders the same`, `> an answer and a review come from the content facts, not the change` (`packages/dev/test/heavy/content-facts-readers.test.ts`) |
| FACTS-M16 | packages/dev/src/views.ts | the Answer section dropped the content facts before folding | `the sections that read a task's history > an answer and a review come from the content facts, not the change` (`packages/dev/test/heavy/content-facts-readers.test.ts`, its Answer assertion) |
| FACTS-M17 | packages/dev/src/views.ts | the Review section dropped the content facts before folding | the same test (its Review assertion) |
| FACTS-M18 | packages/dev/src/views.ts | the task's Metrics dropped the content facts before folding | the same test (its Metrics row assertion) |
| FACTS-M19 | packages/dev/src/throughput.ts | the repository's throughput dropped the content facts before folding | the same test (its stopped-for-a-person assertion) |
| FACTS-M33 | packages/dev/src/content-facts.ts | a task write recorded no verify or integration result | `task content facts > an attempt's verify and integration results are recorded when they change` (`packages/dev/test/content-facts.test.ts`) |
| FACTS-M34 | packages/dev/src/content-facts.ts | folding a task's facts ignored the outcome facts | `the sections that read a task's history > an answer, a review and a result come from the content facts, not the change` (`packages/dev/test/heavy/content-facts-readers.test.ts`) |
| FACTS-M35 | packages/dev/src/content-facts.ts | a content fact was placed at the last change before it, not at the change it names | `folding a task's facts > a content fact is placed by its change, wherever it sits in the history` (`packages/dev/test/content-facts.test.ts`) |
| FACTS-M36 | packages/dev/src/content-facts.ts | the Answer section kept an attempt's answer after it was cleared | `folding a task's facts > the answers are each attempt's last, and a cleared one is gone` (`packages/dev/test/content-facts.test.ts`) |
| FACTS-M37 | packages/dev/src/views.ts | the Review section left out the rounds its review facts recorded | `the sections that read a task's history > a task written now renders as the readers rendered it before content facts` (`packages/dev/test/heavy/content-facts-readers.test.ts`) |
| FACTS-M38 | packages/dev/src/index.ts | the task type did not declare its content facts | `the task type declares taskContentFacts` (`packages/dev/test/task-puts.test.ts`) |

## T-0935 — a rerun keeps a leftover failure

| id | file | mutation | failing test |
|---|---|---|---|
| T-0935-M1 | packages/dev/src/rerun.ts | a run with no failed test names dropped the leftover and returned the command's ordinary exit failure | `a check that leaves entries in its temporary directory > only a leftover fails with the run-tests line and is not rerun` (`packages/dev/test/rerun.test.ts`) |
| T-0935-M2 | packages/dev/src/rerun.ts | a whole-list rerun ignored the leftover and ran the command a second time | `a check that leaves entries in its temporary directory > a whole-list rerun does not rerun a run that left a leftover` (`packages/dev/test/rerun.test.ts`) |
| T-0935-M3 | packages/dev/src/rerun.ts | a failed test that passed alone replaced the leftover failure with a pass | `a check that leaves entries in its temporary directory > a failed test that passes alone still leaves the check failed for the leftover` (`packages/dev/test/rerun.test.ts`) |
| T-0935-M4 | packages/dev/src/rerun.ts | a failed test with no leftover was not rerun alone | `a check that leaves entries in its temporary directory > only a failed test that passes alone is still rerun-passed`, and the two `a failed test that fails again when run alone` rerun tests (`packages/dev/test/rerun.test.ts`) |

## T-0944 — a serve pass reads only the open tasks and plans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0944-M5 | packages/dev/src/schedule.ts | the pass snapshot read every task instead of only the open ones | `an idle pass and a pass after one write read only the open tasks` (`packages/dev/test/heavy/pass-open-tasks.test.ts`) |
| T-0944-M6 | packages/dev/src/model.ts | `taskFinished` counted only merged and left cancelled tasks open | `every final task phase is excluded and a reopened task comes back` (`packages/dev/test/heavy/pass-open-tasks.test.ts`) |
| T-0944-M7 | packages/dev/src/model.ts | a plan that ended but was not reported yet was left out of the pass | `dev scheduling > a finished plan is reported once` (`packages/dev/test/heavy/schedule.test.ts`) |
| T-0944-M8 | packages/dev/src/model.ts | `mergeReportPending` was never true, so a merged task's integration result was not reported | `dev scheduling > auto merge answers a passed review once and never answers other waits` (`packages/dev/test/heavy/schedule.test.ts`) |
| T-0944-M9 | packages/dev/src/model.ts | `followupPending` was never true, so marked merged tasks were not collected | `review follow-ups > collects the findings of every round and task, deduplicated, grouped by task, duplicates kept once within a task` (`packages/dev/test/heavy/followups.test.ts`) |
| T-0944-M10 | packages/dev/src/service.ts | a plan's counts were always recounted from all its tasks instead of its open tasks and cached counts | `an idle pass and a pass after one write read only the open tasks` (`packages/dev/test/heavy/pass-open-tasks.test.ts`) |
| T-0944-M11 | packages/dev/src/service.ts | a final task write no longer kept the flow label its repository's multiple flows name | `a finished task keeps its flow label > a task cancelled before any tick still names its flow` (`packages/dev/test/heavy/flow-choice.test.ts`) |

## T-0945 — serve CPU: cache git answers that only read refs or configuration

| id | file | mutation | failing test |
|---|---|---|---|
| T-0945-M1 | packages/dev/src/git.ts | a cached answer was never returned, so every query spawned git again | `a reference answer is reused until HEAD moves` and `a configuration answer is reused until the configuration changes` (`packages/dev/test/git-cache.test.ts`) |
| T-0945-M2 | packages/dev/src/git.ts | a reference answer was keyed on configuration only, so a moved HEAD kept the old commit | `a reference answer is reused until HEAD moves` (`packages/dev/test/git-cache.test.ts`) |
| T-0945-M6 | packages/dev/src/git.ts | an empty answer git had already retried was kept, so the next ask returned the failure instead of asking again | `an empty answer git retried is not kept, so the next ask can answer` (`packages/dev/test/git-cache.test.ts`) |
| T-0945-M7 | packages/dev/src/git.ts | a `git is not installed` answer was kept, so a git installed at the same PATH was not found | `a missing git is not kept, so a git installed at that PATH is found next time` (`packages/dev/test/git-cache.test.ts`) |
| T-0945-M8 | packages/dev/src/git.ts | the answer cache never dropped its oldest entry, so it grew without the 512-entry bound | `the answer cache keeps at most 512 entries and drops the oldest` (`packages/dev/test/git-cache.test.ts`) |
| T-0945-M9 | packages/dev/src/git.ts | a work-tree command was cached like a ref query, so a changed file kept the old status | `a work-tree answer is asked again because a file can change without a ref` (`packages/dev/test/git-cache.test.ts`) |

## T-0922 — follow-up: an announce is bounded too

| id | file | mutation | failing test |
|---|---|---|---|
| T-0922-M2 | packages/dev/test/fixtures/hold.ts | the announcement ran before the owner watcher and was not ended by it, so a blocked announce outlived its owner | `the hold fixture > an announce that blocks does not outlive its owner` (`packages/dev/test/heavy/hold.test.ts`) |

## T-0935 — follow-up: the leftover has its own exit status

| id | file | mutation | failing test |
|---|---|---|---|
| T-0935-M5 | packages/dev/src/rerun.ts | a leftover was detected from its line even when the run exited with an ordinary failure status | `a check that leaves entries in its temporary directory > an ordinary exit with a leftover-looking line is not a leftover` (`packages/dev/test/rerun.test.ts`) |
| T-0935-M6 | packages/dev/src/rerun.ts | the leftover exit status alone was not detected without its line in the log | `a check that leaves entries in its temporary directory > a leftover exit status alone is enough` (`packages/dev/test/rerun.test.ts`) |

## T-0931 — note on the rows above

The committed-config check in T-0931-M2 and T-0931-M3 came to main with c80f2bad;
this branch does not change that check.

## T-0948 — the serve startup follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0948-M1 | packages/dev/src/git.ts | a failed object lookup was kept, so a git that answered the second time still saw the old failure | `a failed object lookup is asked again even when no file moved` (`packages/dev/test/git-cache.test.ts`) |
| T-0948-M2 | packages/dev/src/git.ts | a cached ref query no longer stamped the ref file it names, so an update in place kept the old answer | `an answer about a branch is reused until that branch itself moves` (`packages/dev/test/git-cache.test.ts`) |
| T-0948-M3 | packages/dev/src/git.ts | a range argument was treated as one ref name, so neither endpoint was stamped and a moved nested branch kept the old answer | `a range answer follows a nested branch that moves in place` (`packages/dev/test/git-cache.test.ts`) |
| T-0948-M4 | packages/dev/src/git.ts | a query that reads every ref was not noticed, so it kept the full-walk stamp out and missed a moved nested branch | `an answer that reads every ref follows a nested branch that moves in place` (`packages/dev/test/git-cache.test.ts`) |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/dev/src/chat-confirm.ts | cancelling a task re-read only its own chat, not the chats that showed its plan | `cancelling a task is read again in every chat that showed its plan` (`packages/dev/test/heavy/chat-confirm.test.ts`) |
| T-0952-M6 | packages/dev/src/commands.ts | `repo` read the subcommand the parser resolves, so `--name list remove` was open to agents | `the command tool > keeps a repository the owner did not let it remove` |

The blank lines and the T-0909-M6 row above are part of this file at the check base; rows are append-only, so they stay. T-0952-M6 names the mutation that test catches.

## T-0966 — a run its time limit ended is a timeout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0966-M4 | packages/dev/src/steps.ts | `warned` was dropped from `timedOutRun`, so a run that wrapped up after the warning was not a timeout | `a work step that runs out of time > a wrap-up that changes nothing is a timeout with the limit, never changed nothing` (`packages/dev/test/heavy/wrap-up.test.ts`) |
| T-0966-M5 | packages/dev/src/announce.ts | `workTimedOut` was checked after `nothing`, so a timed-out attempt could still say `work did nothing` | `the reason a timed-out task waits > a timed-out attempt is a timeout even when its edge says nothing` (`packages/dev/test/heavy/wrap-up.test.ts`) |
| T-0966-M9 | packages/dev/src/steps.ts | `outcomeData.reason === "stall"` was dropped from `timedOutRun`, so a stall waited as `work failed` | `a work step that runs out of time > a run the harness's own stall limit ended is a timeout with that limit too` (`packages/dev/test/heavy/wrap-up.test.ts`) |

## T-0967 — a worker's uncommitted changes are saved, not failed

| id | file | mutation | failing test |
|---|---|---|---|
| T-0967-M1 | packages/dev/src/steps.ts | a worker that ended normally with uncommitted changes failed the work instead of committing them | `dev/work > done: uncommitted changes are committed and the work reaches the check` (`packages/dev/test/heavy/work.test.ts`) |
| T-0967-M2 | packages/dev/src/steps.ts | a step that merges main no longer committed what was left in a dirty worktree first, so the merge failed | `dev/work after main moved > a rework on a dirty worktree commits what was left and merges main` (`packages/dev/test/heavy/work.test.ts`) |
| T-0967-M3 | packages/dev/src/steps.ts | the progress note was neither excluded from the worktree's status nor kept out of the commit | `dev/work > a worker's progress note is not committed with the changes it left` (`packages/dev/test/heavy/work.test.ts`) |
| T-0967-M4 | packages/dev/src/steps.ts | `mergeLatest` tried to commit leftovers before noticing a merge already in progress, so a conflicted rework failed instead of reaching the worker | `dev/work > beforeAttempt merge-main hands an open conflict to the worker instead of failing` (`packages/dev/test/heavy/work.test.ts`) |
| T-0967-M5 | packages/dev/src/steps.ts | the progress note was left staged, so the new leftover commit swept it in | `dev/work > a worker's progress note is not committed with the changes it left` (`packages/dev/test/heavy/work.test.ts`) |

## T-0969 — the workers are the limit a person sees

| id | file | mutation | failing test |
|---|---|---|---|
| T-0969-M2 | packages/dev/src/project-flows.ts | the built-in `default` flow listed only the first worker of its pool | `dev settings through operad settings > shows every worker of every pool with its count and the time limits in effect` (`packages/dev/test/heavy/settings-api.test.ts`) |
| T-0969-M3 | packages/dev/src/schedule.ts | a full pool always said the repository's slot, even when its workers were the limit | `a ready task says what holds it back > the workers are named as the limit when the concurrency would allow more` (`packages/dev/test/heavy/slot-note.test.ts`) |
| T-0969-M4 | packages/dev/src/standing.ts | `operad pending` did not repeat a ready task's wait for a worker | `a ready task says what holds it back > the workers are named as the limit when the concurrency would allow more` (`packages/dev/test/heavy/slot-note.test.ts`) |
| T-0969-M5 | packages/dev/src/actions.ts | `dev:concurrency` on a repository did not say where a repository's concurrency is set | `operad with the dev plugin > plan add takes --concurrency and dev:concurrency takes --count` (`packages/dev/test/heavy/cli.test.ts`) |

## T-0971 — the review diff leaves out files not worth reading

| id | file | mutation | failing test |
|---|---|---|---|
| T-0971-M1 | packages/dev/src/gate.ts | `isMinified` returned false, so a 3 MB minified bundle counted toward the review limit and the review failed | `dev/review > a large minified bundle is left out and the code is reviewed` |
| T-0971-M2 | packages/dev/src/gate.ts | the left-out line dropped the file size, so the reviewer was not told how large a skipped file is | `dev/review > a large minified bundle is left out and the code is reviewed` |
| T-0971-M3 | packages/dev/src/gate.ts | the over-limit message named neither the largest files nor the `.gitattributes` marks | `dev/review > renames and deletions > kept edits over the limit still fail with the size and the hint` |
| T-0971-M4 | packages/dev/src/gate.ts | the minified name rule matched a `min` part in any language, so `min_heap.py`, `min-max.ts` and `min.go` were left out of the review | `dev/review > a large minified bundle is left out and the code is reviewed` |
## T-0968 — a rework's bounded wait for its original worker

| id | file | mutation | failing test |
|---|---|---|---|
| T-0968-M2 | packages/dev/src/steps.ts | the waiting reason dropped how long the rework waits for its original worker | `dev/work with workers > a rework whose worker is busy shows the wait and the holding task until it is released` (`packages/dev/test/heavy/work.test.ts`) |
| T-0968-M3 | packages/dev/src/steps.ts | the attempt did not record that the work changed hands because the original worker stayed busy past its wait | `dev/work with workers > a rework goes to another free worker after its rework wait (T-0968)` (`packages/dev/test/heavy/work.test.ts`) |

## T-0968 — rework 2: a fallback after the asked worker is not a wait timeout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0968-M4 | packages/dev/src/steps.ts | a rework that ran its asked worker and then that worker's fallback was recorded as if the asked worker did not free in time | `dev/work with workers > a rework that runs its asked worker and then its fallback did not wait out the worker` (`packages/dev/test/heavy/work.test.ts`) |

## T-0968 — rework 3: a fallback after the taking worker keeps the wait record

| id | file | mutation | failing test |
|---|---|---|---|
| T-0968-M5 | packages/dev/src/steps.ts | `workerWaitExpired` was cleared whenever any fallback ran, hiding that the asked worker did not free before the taking worker fell back | `dev/work with workers > a rework whose wait expired and whose taking worker fell back still records it` (`packages/dev/test/heavy/work.test.ts`) |

## T-0973 — the short id, a section in any case and what a merge returns

| id | file | mutation | failing test |
|---|---|---|---|
| T-0973-M1 | packages/dev/src/service.ts | `resolveIdIn` refused a slug-less id instead of finding the object with its number | `operad with the dev plugin > show takes the short id of a plan or task and a section in any case` (`packages/dev/test/heavy/cli.test.ts`) |
| T-0973-M4 | packages/dev/src/actions.ts | `dev:merge` returned no result, so the caller did not learn that integration started or how to follow it | `dev actions > merge answers the task's wait and is offered only while it waits` (`packages/dev/test/heavy/actions.test.ts`) |

## T-0974 — a started task refuses edit and update

| id | file | mutation | failing test |
|---|---|---|---|
| T-0974-M3 | packages/dev/src/service.ts | `requireEditable` accepted a started task, so edit and update changed it | `operad mcp > task update changes a not-yet-started task, and edit and update refuse one that started` (`packages/mcp/test/heavy/server.test.ts`) |

## T-0975 — an unattended worker changes code and commits early

| id | file | mutation | failing test |
|---|---|---|---|
| T-0975-M1 | packages/dev/src/steps.ts | the worker prompt left out operad's instruction to change code and commit early, so a repository brief that says to read first stood alone | `dev/work > every worker prompt says to change code and commit early, whatever the repository brief` (`packages/dev/test/heavy/work.test.ts`) |
| T-0975-M2 | packages/dev/src/steps.ts | no timer sent the half-time message, so a worker learned nothing until the wrap-up | `a work step that runs out of time > the half-time and wrap-up messages arrive at their shares of the limit, not before` (`packages/dev/test/heavy/wrap-up.test.ts`) |
| T-0975-M3 | packages/dev/src/steps.ts | a half timer was set even when the wrap-up was at or before half, so two messages fired together or the half-time message came after the wrap-up | `work.wrapUpAt > a wrap-up at or below half sends only its own message` (`packages/dev/test/heavy/wrap-up.test.ts`) |
| T-0975-M4 | packages/dev/src/steps.ts | the half-time message counted half the wall time instead of the time until the wrap-up, so a 1h run was told 30m when it had 21m | `a work step that runs out of time > the half-time message says how long is left until the wrap-up, not half the wall time` (`packages/dev/test/heavy/wrap-up.test.ts`) |
## T-0978 — the comonad feedback follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0978-M1 | packages/dev/src/steps.ts | `warned` alone made every later end a timeout, so a person's cancel and a model that became unavailable were reported as timeouts | `a work step that runs out of time > a person's cancel after the warning is a stopped run, not a timeout` and `... > a model that becomes unavailable after the warning runs again, not as a timeout` (`packages/dev/test/heavy/wrap-up.test.ts`) |
| T-0978-M2 | packages/dev/src/steps.ts | `mergeLatest` saved the worker's leftovers but did not report them in the step result or the task's Changes | `dev/work after main moved > a rework on a dirty worktree commits what was left and merges main` (`packages/dev/test/heavy/work.test.ts`) |
| T-0978-M3 | packages/dev/src/gate.ts | a file whose size git could not read was left out with `0 bytes` | `dev/review > a file whose size git could not read is left out without a zero size` (`packages/dev/test/heavy/gate.test.ts`) |
| T-0978-M4 | packages/dev/src/gate.ts | the minified name rule no longer recognised a `.js.map` name, so `mermaid.min.js.map` stayed in the review | `dev/review > a large minified bundle is left out and the code is reviewed` (`packages/dev/test/heavy/gate.test.ts`) |
| T-0978-M5 | packages/dev/src/schedule.ts | an unset `concurrency` was treated as allowing more than the workers, so every default repository with a queue reported a worker limit | `a ready task says what holds it back > an unset concurrency does not make the workers a second limit to report` (`packages/dev/test/heavy/slot-note.test.ts`) |
| T-0978-M6 | packages/dev/src/standing.ts | pending found worker-limited tasks by searching the note text for `worker count` instead of the task's record | `a ready task says what holds it back > pending finds worker-limited tasks by their record, not by the note's words` (`packages/dev/test/heavy/slot-note.test.ts`) |
| T-0978-M7 | packages/dev/src/schedule.ts | a single pool whose own concurrency was below its worker count was reported as the repository's slot | `a ready task says what holds it back > a pool concurrency below its worker count names the pool, not the repository` (`packages/dev/test/heavy/slot-note.test.ts`) |
| T-0978-M8 | packages/dev/src/project-flows.ts | the built-in default put `workers` back inside its code stage, so its stages were no longer a valid `dev.json` flow | `dev.flows and dev.flowList in settings > the built-in default lists the stages its worker, reviewer and gate give it` (`packages/dev/test/heavy/flows-over-settings.test.ts`) |
| T-0978-M9 | packages/dev/src/actions.ts | merge said `started` twice and named the CLI `operad running` for every client | `dev actions > merge answers the task's wait and is offered only while it waits` (`packages/dev/test/heavy/actions.test.ts`) |
| T-0978-M10 | packages/dev/src/service.ts | a short id qualified by its repository resolved to nothing | `dev per-repository ids > a short id qualified by its repository names the same object` (`packages/dev/test/heavy/service.test.ts`) |

## T-0981 — agy comes after the default harnesses

| id | file | mutation | failing test |
|---|---|---|---|
| T-0981-M1 | packages/dev/src/settings.ts | `agy` was left out of `DEFAULT_HARNESS_ORDER`, so an enabled agy was never the default worker | `the agent of a repository that names no worker > uses agy only when it is the enabled harness left` (`packages/dev/test/default-agent.test.ts`) |
| T-0988-M1 | packages/dev/src/settings.ts | `agy` was put back among the harnesses the default worker chooses from, so an enabled agy nobody named became the default worker | `the agent of a repository that names no worker > never picks agy, even when it is the only enabled harness` (`packages/dev/test/default-agent.test.ts`) |

## T-0993 — a plan read carries repositories over

| id | file | mutation | failing test |
|---|---|---|---|
| T-0993-M11 | packages/dev/src/index.ts | `plan` no longer shared the repositories' prepare, so reading a plan did not carry a legacy repository over first | `the repo type > reading a plan carries a legacy repository over first` (`packages/dev/test/heavy/repo-type.test.ts`) |
