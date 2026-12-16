# Mutation records

Each package keeps its mutation checks in `MUTATIONS.md`; a row names the broken file, what was broken and the failing test, with an id like `T-0001-M1`.

- [access-match](packages/access-match/MUTATIONS.md)
- [bot](packages/bot/MUTATIONS.md)
- [chat](packages/chat/MUTATIONS.md)
- [cli](packages/cli/MUTATIONS.md)
- [dev](packages/dev/MUTATIONS.md)
- [engine](packages/engine/MUTATIONS.md)
- [harness/claude](packages/harness/claude/MUTATIONS.md)
- [harness/codex](packages/harness/codex/MUTATIONS.md)
- [harness/pi](packages/harness/pi/MUTATIONS.md)
- [harness/process](packages/harness/process/MUTATIONS.md)
- [harness/radian](packages/harness/radian/MUTATIONS.md)
- [mcp](packages/mcp/MUTATIONS.md)
- [pool](packages/pool/MUTATIONS.md)
- [review-grading](packages/review-grading/MUTATIONS.md)
- [shell](packages/shell/MUTATIONS.md)
- [source-cron](packages/source-cron/MUTATIONS.md)
- [telegram](packages/telegram/MUTATIONS.md)
- [tui](packages/tui/MUTATIONS.md)
- [terminal](packages/terminal/MUTATIONS.md)

## Outside packages
| id | file | mutation | failing test |
|---|---|---|---|
| T-0091-M1 | scripts/stress.sh | the final exit status ignored failures | `scripts/stress.sh > a fixture failing every third run reports the counts and exits 1` |
| T-0091-M2 | scripts/stress.sh | `stop_helpers` no longer killed the helpers | `scripts/stress.sh > --load starts busy helpers and none is left after exit` |
| T-0091-M3 | scripts/stress.sh | removed the cap of `--load` at the CPU count | `scripts/stress.sh > --load never starts more helpers than there are CPUs` |
| T-0115-M1 | scripts/stress.sh | the helper loops no longer checked that the script is alive | `scripts/stress.sh > SIGKILL of the script leaves no helper alive` |
| T-0115-M2 | scripts/test/stress-group.ts | the runner's SIGTERM handler no longer killed the stress group | `scripts/stress.sh > SIGTERM to the test runner mid-test leaves no stress.sh or helper` |
| T-0115-M3 | scripts/stress.sh | `STRESS_CPUS` was ignored | `scripts/stress.sh > --load never starts more helpers than there are CPUs` |
| T-0115-M4 | scripts/stress.sh | the script no longer stopped when its starting process was gone | `scripts/stress.sh > SIGKILL to the test runner mid-test leaves no stress.sh or helper` |
| T-0143-M1 | scripts/stress.sh | a held lock was treated as free, so a second run did not wait | `scripts/stress.sh > the machine-wide lock > a second run waits while the first holds the lock, and starts when it ends` |
| T-0143-M2 | scripts/stress.sh | a holder was always taken for alive, so a dead pid's lock was never taken over | `scripts/stress.sh > the machine-wide lock > a lock held by a dead pid is taken over` |
| T-0143-M3 | scripts/stress.sh | the exit trap no longer released the lock | `scripts/stress.sh > the machine-wide lock > SIGTERM leaves no helper or test process and releases the lock` |
| T-0143-M4 | scripts/stress.sh | `--no-lock` still took the lock | `scripts/stress.sh > the machine-wide lock > --no-lock runs while another run holds the lock` |
| T-0109-M1 | scripts/check-install.ts | the link-exists test never reported a missing link | `scripts/check-install.ts > a worktree with the access-match link removed fails fast with the bun install line` |
| T-0109-M2 | scripts/stress.sh | removed the `check-install.ts` call | `scripts/check-install.ts > scripts/stress.sh refuses to start on a stale install` |
| T-0109-M3 | bunfig.toml | emptied the test preload | `scripts/check-install.ts > bun test in such a worktree stops on the same line before running a test` |
| LEAD-REMOTE-CLEAN-M1 | scripts/remote-check.sh | `git clean` kept every `node_modules` again (`-fdx -e node_modules`), so a package directory from an earlier commit stayed behind | `remote-check.sh > a package directory left from an earlier commit is removed, root node_modules is kept` |
| T-0238-M1 | scripts/remote-check.sh | a task check tried only slot 1 whatever `OPERAD_CHECK_SLOTS` said | `remote-check.sh > slots and the integration lane > with two slots two checks run at once in different trees and a third waits` |
| T-0238-M2 | scripts/remote-check.sh | the integration lane took the task slots | `remote-check.sh > slots and the integration lane > with every task slot taken an integration check runs at once, in its own tree` |
| T-0238-M3 | scripts/remote-check.sh | ran the command before validating `OPERAD_CHECK_SLOTS` and `OPERAD_CHECK_LANE` when no host is set | `remote-check.sh > slots and the integration lane > a bad OPERAD_CHECK_SLOTS or OPERAD_CHECK_LANE stops the check even with no host` |
| T-0234-M1 | scripts/remote-check.sh | the `--` form joined its words with a plain space instead of quoting each, so a word with a quote or `$` was split or run by the host shell | `remote-check.sh > the -- form > a word with quotes, backquotes, $ and a regex arrives byte for byte and is not run` |
| T-0259-M1 | .operad/dev.json | the rerun no longer ran `bun install --frozen-lockfile` before the test | `remote-check.sh > the -- form > a rerun after a checkout that changes the workspace packages installs first and reaches the test` |
| T-0255-M1 | scripts/test/remote-check.test.ts | the tests passed the surrounding check's `OPERAD_CHECK_*` settings on to the script again | `remote-check.sh > slots and the integration lane > a task check never takes the integration slot, and a second integration waits for the first` (run with `OPERAD_CHECK_LANE=integration OPERAD_CHECK_SLOTS=2` in the environment) |
| T-0377-M5 | scripts/publish.sh | removed the registry check, so `--publish` packed and published a version that was already on the registry | `publish.sh > --publish skips a version the registry already has` (also the ordering test) |
| T-0377-M9 | scripts/publish.sh | put `harness/process` before its `@operad-io/mcp` dependency again | `publish.sh > the real order puts every package after its @operad-io dependencies` |
| T-0429-M1 | scripts/test/adr-references.test.ts | dropped the `第 N 条` citation pattern | `a backlog decision is cited by its ADR > a citation is reported with the file and the line` |
| T-0429-M2 | scripts/test/adr-snapshot.test.ts | dropped the rule that catches the plan word "later" | `the ADRs are snapshots, not plans > a violation names the file and the line` |

## T-0297 — follow-ups from the flaky-test work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0297-M1 | scripts/stress.sh | the lock holder was alive whenever `ps -p` found any process with its pid | `scripts/stress.sh > the machine-wide lock > a lock whose pid now belongs to another program is taken over` |
| T-0297-M2 | scripts/stress.sh | `STRESS_CPUS=0` was accepted and capped `--load` at 0 | `scripts/stress.sh > STRESS_CPUS=0 is refused instead of starting no helper` |
| T-0297-M3 | scripts/stress.sh | no watcher stopped the `bun test` child when the script itself was SIGKILLed | `scripts/stress.sh > SIGKILL of the script stops the test runner it started` |
| T-0297-M4 | scripts/stress.sh | the default lock path was under `TMPDIR` again | `scripts/stress.sh > the machine-wide lock > two runs with different TMPDIR values still share the lock` |
| T-0322-M1 | scripts/test/steady.fixture.ts | defined `testWorld` again outside `@operad-io/engine/testing` | `test helpers > a test helper named like one of @operad-io/engine/testing is defined only there` |
| T-0322-M2 | scripts/run-tests.sh | dropped the call that prints the slowest tests | `run-tests.sh > a run ends with the slowest tests and a full run appends one line to the times file` |
| T-0322-M3 | scripts/test-times.ts | counted failed runs in the median | `test times > a failed run and a line that is not a run are left out` |
| T-0322-M4 | scripts/test/test-helpers.test.ts | the scan visited only `test` directories again, so `packages/pool/support.ts` defining `testWorld` passed | `test helpers > a test helper named like one of @operad-io/engine/testing is defined only there` |
| T-0357-M1 | scripts/test/run-tests.test.ts | the test passed the caller's `OPERAD_TEST_PARALLEL` on to `run-tests.sh` again | `run-tests.sh > a run ends with the slowest tests and a full run appends one line to the times file` (run with `OPERAD_TEST_PARALLEL=5` in the environment) |
| T-0370-M1 | docs/user/config.md | the `mcp.confirmActions` table row was removed | `scripts/test/docs-coverage.test.ts > the user docs > every schema property has a table row on its page` |
| T-0370-M2 | docs/user/http.md | the `http.port` table row was removed (`tui.md` keeps a row of the same name) | `scripts/test/docs-coverage.test.ts > the user docs > every schema property has a table row on its page` |
| T-0373-M1 | docs/plugins/exports.md | the `GROWTH_EVENT_INTERVAL_MS` table row was removed (no other page has a row for it) | `scripts/test/plugin-docs.test.ts > the plugin docs > every export a plugin can import has an entry under docs/plugins` |
| T-0373-M2 | scripts/test/plugin-docs.allow.json | `definePlugin`, which `packages/pool/src/index.ts` imports, was added to the allow list | `scripts/test/plugin-docs.test.ts > the plugin docs > a name a plugin package imports is never on the allow list` |
| T-0373-M3 | docs/plugins/types.md | the `PluginStepResult` table row (a type `packages/pool/src/index.ts` imports) was removed | `scripts/test/plugin-docs.test.ts > the plugin docs > every export a plugin can import has an entry under docs/plugins` |
| T-0375-M1 | scripts/test/fixtures/hold.ts | the hold no longer checked that its owner was alive (the loop only retried the read) | `remote-check.sh > a blocked fixture ends when the test that started it is killed` |

## T-0402-check-stall-limit — the check's heartbeat and a remote stop

| id | file | mutation | failing test |
|---|---|---|---|
| T-0402-M1 | scripts/run-tests.sh | the heartbeat printed on wall time even when no report or output file grew, so a silent hang would keep resetting the gate's stall timer | `run-tests.sh > a silent step prints no heartbeat that would hide a stall` |
| T-0402-M2 | scripts/remote-check.sh | the watcher on the host session was removed, so a local stop closed the connection but left the remote command running | `remote-check.sh > a stop of the local check ends the command on the host` (the remote pid was still present after 5 s) |
| T-0402-M3 | scripts/run-tests.sh | the heartbeat's growth comparison was reversed, so a step whose output grew never printed one | `run-tests.sh > a step whose output grows still prints a heartbeat` (expected `run-tests: still running`) |
| T-0414-M4 | scripts/run-tests.sh | the heartbeat no longer counts the heavy step's captured output (`*.out`) as growth | `run-tests.sh > heavy output growing alone prints a heartbeat while the heavy step is still open` |
| T-0414-M7 | scripts/run-tests.sh | the heartbeat no longer exits when the script's process is gone (the `kill -0` line is deleted) | `run-tests.sh > the heartbeat ends by itself when the script is killed without a chance to stop it` |
| T-0424-M1 | scripts/tla.sh | the sha256 comparison of the downloaded jar was replaced by `false`, so a jar with the wrong hash was kept and run | `scripts/tla.sh > a download whose sha256 differs is refused and not kept` |
| T-0426-M1 | scripts/tla-trace.ts | the merge of several histories no longer sorted by time | `scripts/tla-trace.ts > two histories are merged by time and keep each task's own order` |
| T-0426-M2 | scripts/tla-trace.ts | `TraceMaxFails` counted `integrate fail` but not `integrate conflict` | `scripts/tla-trace.ts > failed integrations are counted as the reworks the model must allow` |
| T-0426-M3 | scripts/tla-trace.ts | `verdictOf` took the last TRACE line instead of the furthest one | `scripts/tla-trace.ts > the verdict of TLC's output > a run that ends with no error stopped at the last position it reached` |
| T-0426-M4 | scripts/tla.sh | `TLA_MAIN` was ignored (`main="MC"`) | `scripts/tla.sh > TLA_MAIN names the module and the config to run instead of MC` |
| T-0438-M1 | scripts/tla.sh | `main` was always `MC`, ignoring `TLA_MAIN` | `scripts/tla.sh > TLA_MAIN picks <name>.tla and <name>.cfg, and TLA_LIB goes to TLC as its library` |
| T-0438-M2 | scripts/tla.sh | the verified download was not moved into the cache | `scripts/tla.sh > a matching download is kept, and the next run uses it without fetching` |
| T-0438-M3 | scripts/tla-trace.ts | `run failed` no longer made an event | `scripts/tla-trace.ts > a failed run and a step re-run after a crash are events no model has` |
| T-0438-M4 | scripts/tla-trace.ts | `verdictOf` no longer refused a TLC run that stopped for another reason | `scripts/tla-trace.ts > the verdict of TLC's output > a run TLC stopped for another reason is not a rejection` |

## T-0417 — the ADR snapshot test

| id | file | mutation | failing test |
|---|---|---|---|
| T-0417-M1 | scripts/test/adr-snapshot.test.ts | the date rule no longer matched a `YYYY-MM-DD` date (the pattern required an extra character) | `the ADRs are snapshots, not plans > a violation names the file and the line` |

## T-0421 — references to backlog decisions

| id | file | mutation | failing test |
|---|---|---|---|
| T-0421-M1 | AGENTS.md | put a backlog file name followed by a decision number back in the kernel paragraph, outside `docs/backlog/` | `a backlog decision is cited by its ADR > no file outside docs/backlog cites a backlog decision by number` |

## T-0467 — MUTATIONS.md is append-only and checks run the scripts tests

| id | file | mutation | failing test |
|---|---|---|---|
| T-0467-M1 | scripts/test/mutations-append-only.test.ts | `firstMovedLine` always returned undefined, so a deleted, edited or mid-file row passed | `MUTATIONS.md files are append-only > a deleted row fails and names the file and the first missing line` |
| T-0467-M2 | scripts/check-changed.sh | the named selection no longer added `./scripts/`, so a package change skipped the scripts tests | `check-changed.sh > a change under packages/a/src runs the package's tests and scripts/test` |
| T-0467-M3 | scripts/check-changed.sh | restored `none) exit 0`, so a selection of none skipped the scripts tests | `check-changed.sh > a selection of none still runs scripts/test and no package's tests` |
| T-0467-M4 | scripts/run-tests.sh | put `./scripts/` into `names` again, so run-tests.sh looked for it under `packages/` | `check-changed.sh > a change under packages/a/src runs the package's tests and scripts/test` |

## T-0474 — review follow-ups for the MUTATIONS.md check

| id | file | mutation | failing test |
|---|---|---|---|
| T-0474-M2 | scripts/test/mutations-append-only.test.ts | `checkBase` let the missing `origin/main` error through again | `MUTATIONS.md files are append-only > the check base is unset when OPERAD_CHECK_BASE is unset and origin/main is absent` |
| T-0474-M3 | scripts/test/mutations-append-only.test.ts | the missing-file branch skipped the file without a problem, so a deleted MUTATIONS.md passed | `MUTATIONS.md files are append-only > a deleted file fails and names its first base line` |

## T-0538 — the heartbeat test finds the heartbeat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0538-M1 | scripts/run-tests.sh | removed `set -m`, so the heartbeat stayed in the script's own process group and the test would not take a command substitution for it | `run-tests.sh > the heartbeat ends by itself when the script is killed without a chance to stop it` (timed out waiting) |

## A package added later

| file |
|---|
| [memory](packages/memory/MUTATIONS.md) |

## T-0592 — stress.sh stops a runner that ignores SIGTERM

| id | file | mutation | failing test |
|---|---|---|---|
| T-0592-M1 | scripts/stress.sh | `stop_helpers` sent only TERM and then waited, so a runner that ignored it blocked the script | `scripts/stress.sh > SIGTERM to the script stops a test runner that ignores SIGTERM` (timed out waiting) |

## T-0594 — follow-ups to the stress.sh stop

| id | file | mutation | failing test |
|---|---|---|---|
| T-0594-M1 | scripts/stress.sh | `stop_helpers` sent TERM and then waited, so the child that ignored TERM kept the script alive after its starter was killed | `scripts/stress.sh > SIGKILL of the test runner stops a test file that ignores SIGTERM` (timed out waiting) |
| T-0594-M2 | scripts/stress.sh | the KILL pass no longer checked that a tracked pid was still the same live child, so a child that had already ended was signalled | `scripts/stress.sh > a KILL never targets a pid the system has reused` |

## T-0618 — the ADR citation scan stays fast

| id | file | mutation | failing test |
|---|---|---|---|
| T-0618-M6 | scripts/test/adr-references.test.ts | the unanchored pattern that finds a citation after a `.md` path was removed | `a backlog decision is cited by its ADR > a citation is reported with the file and the line` (the last cited line was not reported) |
## T-0636 — a missing check host is loud

| id | file | mutation | failing test |
|---|---|---|---|
| T-0636-M7 | scripts/remote-check.sh | the fallback to a local check printed no line on stderr | `remote-check.sh > without a host it says on stderr that the check runs here` |
| T-0636-M8 | docs/user/config.md | the `dev.checkHost` table row was removed | `scripts/test/docs-coverage.test.ts > the user docs > every schema property has a table row on its page` |
## T-0640 — the backlog citation scan reads every line

| id | file | mutation | failing test |
|---|---|---|---|
| T-0640-M1 | scripts/test/adr-references.test.ts | a word pre-filter skipped a line before the citation patterns ran, and it named only `.md` and `第`, so the `决定` form was lost | `a backlog decision is cited by its ADR > a citation is reported with the file and the line` (the `决定` sample line was not reported) |
| T-0640-M2 | scripts/test/adr-references.test.ts | lines longer than 4 KiB were skipped, so a citation after a long run of one character was lost | `a backlog decision is cited by its ADR > a citation is reported with the file and the line` (the long-line sample was not reported) |

## T-0630 — the changed-packages selector sees every way one package loads another

| id | file | mutation | failing test |
|---|---|---|---|
| T-0630-M1 | scripts/changed-packages.ts | dropped the quoted `@operad-io/<name>` fallback, so a plugin module named only in a test was not a load | `check-changed.sh > a quoted plugin module in a test selects cli when telegram changes` |
| T-0630-M2 | scripts/changed-packages.ts | dropped `import.meta.resolve(` from the specifier pattern, so a resolved relative path was not a load | `selectPackages > import.meta.resolve of a relative path is a load` |
| T-0630-M3 | scripts/changed-packages.ts | read comments too (`uncommented = text`), so a quoted package name in a comment became a load | `selectPackages > a quoted package name in a comment is not a load` |


## T-0644 — the event-cost follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | scripts/test/adr-references.test.ts | dropped the leading `./` and `../` path prefix from the citation pattern | `a backlog decision is cited by its ADR > a citation is reported with the file and the line` (the dot-led citations were not reported) |
## T-0643 — follow-ups to the check coverage

| id | file | mutation | failing test |
|---|---|---|---|
| T-0643-M1 | scripts/changed-packages.ts | treated every `/` as a division or a comment start, so a `//` inside a regex literal removed the rest of its line, the import included | `selectPackages > a regex literal holding a quote does not hide the imports after it` |
| T-0643-M2 | scripts/changed-packages.ts | dropped the quoted `@operad-io/<name>` fallback, so the dynamic import of `@operad-io/tui/app` was no longer a load | `selectPackages > a dynamic import through a quoted @operad-io/tui/app is a load` |

## T-0641 — stress.sh stops the test runner even when a stop races its start

| id | file | mutation | failing test |
|---|---|---|---|
| T-0641-M1 | scripts/stress.sh | the KILL pass used only the load-helper pids instead of the job table, so a test runner that ignores TERM survived | `scripts/stress.sh > SIGKILL of the test runner stops a test file that ignores SIGTERM` |
| T-0641-M2 | scripts/stress.sh | the stop signalled only a saved list of load-helper pids instead of the live job table, so the watcher and a test runner forked just before the stop were left running | `scripts/stress.sh > SIGKILL to the test runner mid-test leaves no stress.sh or helper` |
| T-0641-M3 | scripts/stress.sh | the grace waited for a fixed count of sleeps instead of one short sleep, so the stop ran past its bound | `scripts/stress.sh > SIGKILL to the test runner mid-test leaves no stress.sh or helper` |

## T-0647 — stress stop follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0647-M1 | scripts/stress.sh | the parent watcher had no TERM trap, so killing it left its sleep running | `scripts/stress.sh > SIGTERM stops a watcher's sleep with the watcher` |
| T-0647-M2 | scripts/stress.sh | the stop slept 0.2s unconditionally instead of cancelling a timer once the children ended | `scripts/stress.sh > a normal stop does not wait out the grace when the children end at once` |
| T-0647-M3 | scripts/stress.sh | the grace timer did not KILL a child that outlived TERM | `scripts/stress.sh > SIGKILL of the test runner stops a test file that ignores SIGTERM` |

## T-0653 — the mutation id format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0653-M1 | scripts/test/mutations-append-only.test.ts | removed the allowance for an edited header line, so a header change failed as a moved row | `MUTATIONS.md files are append-only > an edited header line passes` |

## T-0663 — serve benchmark follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0663-M1 | scripts/bench-serve.ts | the CPU peak guard checked the sample count again, so one sample gave `Math.max()` of no interval and a `-Infinity` peak | `serve benchmark > a run with too few samples has no CPU interval and a zero peak` |
| T-0663-M2 | scripts/bench-serve.ts | `getJson` left the client's abort signal out of its request, so closing the client could not end an open request | `serve benchmark > closing a client aborts a request that is still open` |
| T-0663-M3 | scripts/bench-serve.ts | every request path counted as a log read, so pending and transcript requests raised the rate | `serve benchmark > log reads per second counts log section requests only` |
| T-0663-M4 | scripts/bench-serve.ts | the profile's epoch time base was always mapped through serve's span, so the measured window shifted and dropped its samples | `serve benchmark > a profile on the wall clock keeps the measured window`, `serve benchmark > only samples inside the measured window reach the profile list` |

## T-0659 — the stress stop does not wait on a finished job

| id | file | mutation | failing test |
|---|---|---|---|
| T-0659-M1 | scripts/stress.sh | the stop ended with a bare `wait` after `wait <pids>`, so bash 5's finished job entry stalled the stop on Linux | `scripts/stress.sh > SIGKILL of the test runner stops a test file that ignores SIGTERM` |
| T-0659-M2 | scripts/stress.sh | `starter_alive` judged the starter only by `lstart`, so a reused pid in the same second kept the parent watcher from stopping the script | `scripts/stress.sh > SIGKILL of the test runner stops a test file that ignores SIGTERM` |

## T-0660 — dev judges the load of the machine the check ran on

| id | file | mutation | failing test |
|---|---|---|---|
| T-0660-M4 | scripts/remote-check.sh | the end load line was not printed, so dev saw only the start of the check | `remote-check.sh > on the host it prints the host's load at the start and the end` |
| T-0660-M7 | scripts/remote-check.sh | the start load line was not printed, so a check carried only its end reading | `remote-check.sh > on the host it prints the host's load at the start and the end` |
| T-0660-M8 | scripts/remote-check.sh | an unreadable host load printed as a zero reading instead of `unknown` | `remote-check.sh > a host that cannot read its load says unknown` |

## T-0659 correction

The T-0659-M1 failure shows only under stress on Linux: T-0659's answer recorded
200 runs on the test host, 185 passing and 15 failing before the fix, and 200
passing after it.

## T-0686 — a check waiting for a slot is not silent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0686-M1 | scripts/remote-check.sh | the wait line was no longer printed, so a check waiting for a slot said nothing | `remote-check.sh > slots and the integration lane > a check waiting for a slot says which one, at once and again while it waits` (timed out waiting) |
| T-0789-M2 | .oxlintrc.json | removed `typescript/no-floating-promises` from the enabled rules | `the lint reports each of its four rules on a fixture that breaks each` (scripts/test/oxlint.test.ts) |
| T-0855-M1 | scripts/test-registry.ts | the preload no longer named the unreachable registry for a test process | `a test and the package registry > a child that inherits the test's environment asks a registry that cannot answer` (scripts/test/test-registry.test.ts) |
| T-0855-M2 | scripts/test-registry.ts | a `serve` spawned with an environment that reaches a real registry was let through | `a test and the package registry > a serve whose environment names no registry of this machine is refused` (scripts/test/test-registry.test.ts) |
| T-0857-M14 | scripts/test-registry.ts | a child spawned with no environment was given the real registry | `a test and the package registry > a child started with no environment asks a registry that cannot answer` (scripts/test/test-registry.test.ts) |
| T-0857-M15 | scripts/test-registry.ts | a `serve` behind flags of its program was not looked at | `a test and the package registry > a serve behind flags of its program is refused` (scripts/test/test-registry.test.ts) |
| T-0857-M16 | scripts/test-registry.ts | the preload did not keep the machine's registry for a child that opts in | `a test and the package registry > the preload keeps the registry the machine configures for a child that opts in` (scripts/test/test-registry.test.ts) |
| T-0907-M1 | .gitattributes | `eol=lf` removed from the `*` rule | `the repository's .gitattributes > a checkout with core.autocrlf=true writes LF and keeps a fixture's CRLF` (`scripts/test/gitattributes.test.ts`) |

## T-0914 — follow-ups from the Windows process layer design

| id | file | mutation | failing test |
|---|---|---|---|
| T-0914-M1 | scripts/windows-job-spike.ts | a `git` one level deeper was looked beside only, as before | `where the Windows spike looks for Git's sh > two levels above a git in mingw64` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M2 | scripts/windows-job-spike.ts | the folder two levels up was a candidate for every `git` | `where the Windows spike looks for Git's sh > never outside the folder of an installation that has git in cmd` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M3 | scripts/windows-job-spike.ts | the check held on any member besides the launcher (`left.length > 0`) | `the Windows spike's check of what Git's sh leaves behind > fails when only other processes are left, or one that Windows does not name` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M4 | scripts/windows-job-spike.ts | the wait for the `sleep` was satisfied by any member besides the launcher | `the Windows spike's check of what Git's sh leaves behind > fails when only other processes are left, or one that Windows does not name` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M5 | scripts/windows-job-spike.ts | the check did not wait for the shell to exit | `the Windows spike's check of what Git's sh leaves behind > does not look into the job before the shell has exited` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M6 | scripts/windows-job-spike.ts | the check looked once, without waiting for a `sleep` that was still starting | `the Windows spike's check of what Git's sh leaves behind > waits for a sleep that is still starting` (scripts/test/windows-job-spike.test.ts) |
| T-0914-M7 | scripts/windows-job-spike.ts | the `reporter` role wrote its line without waiting for the program to exit | `the Windows spike's check of what Git's sh leaves behind > its reporter writes the line only after the program has exited` (scripts/test/windows-job-spike.test.ts) |

## T-0920 — the checkout write guard follows more ways a path is built

| id | file | mutation | failing test |
|---|---|---|---|
| T-0920-M1 | scripts/test/repo-writes.test.ts | a path held in an object literal's property was not followed, so `CHECKOUT.engine` passed | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M2 | scripts/test/repo-writes.test.ts | `openSync`'s writing flag was ignored, so an open for `"w"` passed | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M3 | scripts/test/repo-writes.test.ts | `Bun.file(path).writer()` and `.delete()` were not counted as writes | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M4 | scripts/test/repo-writes.test.ts | a `function` helper that returns the path was not followed | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M5 | scripts/test/repo-writes.test.ts | a relative string inside `join` was not read as the start of the path | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M6 | scripts/test/repo-writes.test.ts | a `.replace()` on a checkout path was not followed | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M7 | scripts/test/repo-writes.test.ts | a rename looked only at its first argument, so a checkout destination after a temporary source passed | `no test writes into the checkout > a write to a path of the checkout is found` |
| T-0920-M8 | scripts/test/repo-writes.test.ts | `new URL` followed only its first argument, so a dynamic relative name lost the `import.meta.url` base | `no test writes into the checkout > a write to a path of the checkout is found` |

## T-0928 — the docs coverage walk leaves a packed page's temporary name alone

| id | file | mutation | failing test |
|---|---|---|---|
| T-0928-M1 | scripts/test/docs-coverage.test.ts | `walk` read a hidden `.page.md.<pid>` beside a page, so a pack renaming it made the walk's `stat` fail | `the user docs > the walk leaves a hidden temporary page alone` |

## T-0919 — tests remove the temporary folders they make

| id | file | mutation | failing test |
|---|---|---|---|
| T-0919-M3 | scripts/run-tests.sh | the check after the last bun process no longer failed on entries left in the run's temporary directory | `run-tests.sh > a test that leaves an entry in the temporary directory fails the run and names it` (`scripts/test/run-tests.test.ts`) |
| T-0919-M4 | scripts/test/stress-group.ts | `killAll` killed the groups but kept each run's directory, with its lock and log | `scripts/stress.sh > a run's temporary directory goes when the test ends` (`scripts/test/stress.test.ts`) |
| T-0919-M5 | scripts/remote-check.sh | the host no longer removed an old temporary entry an earlier run left, so the host kept its `operad-test-*`, `stress.*` and other T-0919 folders | `remote-check.sh > before the command it removes a temporary entry an earlier run left a day ago, not a fresh one` (`scripts/test/remote-check.test.ts`) |
| T-0919-M6 | scripts/run-tests.sh | `cleanup` no longer removed the run's own `ort.XXXXXX` temporary directory | `run-tests.sh > a failing run removes its temporary directory` and `run-tests.sh > a stopped run removes its temporary directory` (`scripts/test/run-tests.test.ts`) |
| T-0919-M15 | scripts/run-tests.sh | the per-test-file `--preload` was removed, so all files shared the run's temporary directory and a leftover no longer named its file | `run-tests.sh > a test that leaves an entry in the temporary directory fails the run and names it` (`scripts/test/run-tests.test.ts`) |
| T-0919-M16 | scripts/run-tests.sh | the tui step ran without `--parallel=1`, so its serial run shared the first file's temporary directory | `run-tests.sh > a serial step gives each test file its own temporary directory` (`scripts/test/run-tests.test.ts`) |

## T-0937 — a stopped check and a loaded host

| id | file | mutation | failing test |
|---|---|---|---|
| T-0937-M5 | scripts/test/run-tests.test.ts | with the nested test's marker written 3 s late, as on a loaded host, the wait for it had `waitUntil`'s 2 s limit again | `run-tests.sh > a stopped run removes its temporary directory` |

## T-0941 — follow-ups of the idle serve startup review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0941-M1 | scripts/bench-idle-serve.ts | `repoCode` loaded this checkout's engine and dev instead of the `--repo` checkout's | `the idle serve benchmark > the fixture is built with the checkout's engine and dev` (`scripts/test/bench-idle-serve.test.ts`) |
| T-0941-M2 | scripts/bench-idle-serve.ts | a `ps` read that failed became 0 CPU seconds | `the idle serve benchmark > a ps read that failed is an error, not zero CPU` (`scripts/test/bench-idle-serve.test.ts`) |
| T-0941-M3 | scripts/bench-idle-serve.ts | `pendingMs` ignored `operad pending`'s exit code | `the idle serve benchmark > a pending that exits non-zero is an error, not a time` (`scripts/test/bench-idle-serve.test.ts`) |

## T-0935 — a left temporary entry has its own exit status

| id | file | mutation | failing test |
|---|---|---|---|
| T-0935-M7 | scripts/run-tests.sh | a run that left temporary entries exited 1 like an ordinary failed test, so the check rerun could not tell them apart by status | `run-tests.sh > a test that leaves an entry in the temporary directory fails the run and names it` (`scripts/test/run-tests.test.ts`) |

## T-0937 — a temporary entry a host run keeps

| id | file | mutation | failing test |
|---|---|---|---|
| T-0937-M6 | scripts/remote-check.sh | the host cleanup matched `stress.*` again, so it removed the log stress.sh keeps and prints | `remote-check.sh > before the command it removes a temporary entry an earlier run left a day ago, not a fresh one` (`scripts/test/remote-check.test.ts`) |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | scripts/test/spawn-env.test.ts | the guard accepted any mention of env, including a spread that may leave it out | `spawn-env.test.ts > is given an environment, so it sees PATH as it is now` |

- [harness/agy](packages/harness/agy/MUTATIONS.md)

- [usage](packages/usage/MUTATIONS.md)

- [tailscale](packages/tailscale/MUTATIONS.md)

## T-0996 — libtailscale ships in per-platform packages

| id | file | mutation | failing test |
|---|---|---|---|
| T-0996-M3 | scripts/build-libtailscale.sh | the `x64` target asked Go for arm64, so a Linux x64 package held an arm64 library | `scripts/build-libtailscale.sh > an explicit target builds that platform package and records the pinned commit` (`scripts/test/build-libtailscale.test.ts`) |
| T-0996-M4 | scripts/publish.sh | the plugin was published before the platform packages whose versions it names | `publish.sh > the real order ships every platform library before the plugin that loads it` (`scripts/test/publish.test.ts`) |
| T-0996-M5 | scripts/publish.sh | `--publish` packed a platform package whose shared library was not built, so it would publish an empty platform package | `publish.sh > --publish refuses a platform package whose library was not built` (`scripts/test/publish.test.ts`) |
| T-0996-M6 | scripts/build-libtailscale.sh | a cross target without `CC` started a native build instead of stopping before it | `scripts/build-libtailscale.sh > a cross target without CC is refused before it builds anything` (`scripts/test/build-libtailscale.test.ts`) |
| T-0996-M9 | scripts/build-libtailscale.sh | the macOS deployment floor went back to 15.0, so a macOS 13 or 14 user could not load the published library | `scripts/build-libtailscale.sh > a macOS package is built for macOS 13, not only the newest macOS` (`scripts/test/build-libtailscale.test.ts`) |

## T-0999 — the tailscale publish and build checks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0999-M11 | scripts/publish.sh | the platform package's `build.json` was not checked, so a stale library was published | `--publish refuses a library with no build.json before it publishes anything` |
| T-0999-M12 | scripts/build-libtailscale.sh | the Linux library's glibc floor was not checked | `a Linux library above the glibc floor is refused` |
| T-0999-M23 | scripts/build-libtailscale.sh | the glibc check was skipped when no readelf was found, so an unchecked Linux library stayed | `a Linux library that cannot be checked for its glibc floor is refused` |
| T-0999-M24 | scripts/publish.sh | the recorded glibc floor was not checked, so an unchecked or too-new Linux library was published | `--publish refuses a Linux library with no recorded glibc floor` |

- [tailscale-linux-x64](packages/tailscale-linux-x64/MUTATIONS.md)

- [harness/grok](packages/harness/grok/MUTATIONS.md)





## T-1010 — core package and platform move

| id | file | mutation | failing test |
|---|---|---|---|
| T-1010-M2 | scripts/run-tests.sh | omitted core from the full run's package list | `run-tests.sh > a full run includes core and a named core runs its tests` |
| T-1010-M3 | scripts/run-tests.sh | removed the `core` mapping to `./core`, so a named or full run looked for that package under `./packages/core` | `run-tests.sh > a full run includes core and a named core runs its tests` |
| T-1010-M4 | scripts/test/mutations-append-only.test.ts | stopped treating `core/MUTATIONS.md` as a mutation file, so deleting it passed | `MUTATIONS.md files are append-only > a deleted core/MUTATIONS.md fails as well` |

`core/` moved to hisea/operad on 2026-12-16.

## T-1016 — remove core from this repository

| id | file | mutation | failing test |
|---|---|---|---|
| T-1016-M1 | scripts/test/mutations-append-only.test.ts | refused a missing MUTATIONS.md even when its whole directory was gone | `MUTATIONS.md files are append-only > a whole package directory that moved out of the repository is allowed to go` |

Correction: T-1016-M1 was withdrawn in review. The moved-directory exemption was not needed after the `core` handling was removed, and it weakened the guard for every package; the test is back as it was before T-1010.
