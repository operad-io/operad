---
description: dev.json and the dev plugin: its commands, the reviewer, workers and pools, usage and end results.
---

# dev.json and the dev plugin

The `dev` plugin runs plans and tasks on a repository. Its project settings are in `.operad/dev.json`; its commands and what they do are in the sections below. The settings a client may change are in [config.json](config.md#settings-from-a-client).

## How a task goes from request to merge

A request becomes a plan, a plan holds tasks, and each task runs through the same path. You are in the loop at two points: when you confirm the plan, and at the merge.

```text
plan -> tasks (draft) -> confirm -> ready -> code -> test -> review -> you merge -> main
                                               ^       |        |
                                               +-------+--------+  rework
```

1. **Plan and tasks.** A plan is one request (`operad dev plan add`, or [ask for the change in a bot chat](chats-and-bots.md#ask-for-a-change), where the confirmation then shows). Each task in it has a brief, the instructions for the worker (`operad dev task add`). A task may wait for another with `--after`. `operad dev:confirm <plan>` moves the plan's draft tasks to ready; a confirmed plan is what `operad serve` schedules. A new plan's auto level is `run`: once it is confirmed, `serve` starts its tasks with no other step, and each one still waits for you at the merge. A repository that wants to start tasks by hand sets `"autoDefault": "off"` in `.operad/dev.json`.
2. **Start.** `serve` starts ready tasks, up to the repository's `concurrency` and each pool's cap. With the default `workIn` of `worktree`, each task gets its own git worktree and branch, so tasks never touch each other or your checkout; with `branch` it gets a branch in your folder (see [where a task works](#where-a-task-works)).
3. **Code.** A worker, chosen from `workers` through a pool, runs in the task's worktree with the brief and commits there. Every worker prompt says to start changing code and commit early, then continue research, and to commit at each working point. A harness that takes messages mid-run is also sent one at half its wall time, when that is before the wrap-up, saying how much time is left until the wrap-up and to commit what works; one that does not gets nothing until the step commits what it left. A worker that ends without committing does not fail the task: dev commits what it left on the task branch, says so in Changes, and the check runs on that commit. A worker whose model is unavailable can hand the work to its `fallback`.
4. **Test.** The commands in `gate.commands` run against the commit. A failing test is run again on its own first, so a flaky test is told apart from a real failure.
5. **Review.** The reviewer reads the change and writes a report. Findings that reach `reviewer.fixLevel` (default `major`) fail the review. An attempt whose work left the line `changed the main checkout: <files>` gets a major finding from dev itself, on each named file, whether or not the reviewer reports one.
6. **Rework.** A failed test or a failed review sends the task back to the worker, up to `maxAutoRework` times (default `2`). After that the task waits for you.
7. **Waiting for you.** A task that passed test and review waits in `operad pending` as `ready to merge`, with the actions `dev:merge`, `dev:reject`, `dev:rework`, `dev:reverify` and `dev:cancel`. A task also waits when something needs a person: review findings, a failed gate, the rework limit, a worker that added no commit. A worker's own question, such as a permission ask from its harness, is a pending item too; `allow_once` or `reject_once` answers it, and the same worker continues.
8. **Merge and clean up.** `dev:merge` puts the verified commit on main (`integration.style`), runs `integration.keyCommands`, and pushes to the remote (a repository with no remote moves its local main branch instead). Then cleanup removes the task's worktrees and branches. Tasks of one repository integrate one at a time. If the remote refuses the push, nothing is written and the task waits with a note. The action returns before integration ends, and its result says to follow it with `operad running` or wait for the channel notice when it ends.

Every step is recorded: `operad history <task>` shows what ran, what a test or review found, and what you chose. A run whose process died starts again from its last recorded step. A plan can go further without you: `operad dev:auto <plan> --level merge` merges reviewed work after the test passes, `--level run` starts the plan's tasks without you and still stops each one for you at the merge, and `--level off` waits for you at every start and merge. `autoDefault` sets the level for new plans (default `run`); a plan already made keeps its level.

The keys for each part are in the sections below: [the repository and its workers](#the-repository-and-its-workers), [the gate and its checks](#the-gate-and-its-checks), [work, review, integration and cleanup](#work-review-integration-and-cleanup) and [flows and their stages](#flows-and-their-stages).

## From the command line

The same path can be typed, in a terminal in the repository. `request.md` holds the request and `task.md` the task's brief.

```sh
operad init                 # create the home and check the plugins; quiet about those not set up
operad plugin enable dev    # only for a home made earlier with dev off; also turns on pool and shell
operad dev repo add .       # register this repository
operad dev plan add --slug hello --title "Add a greeting" < request.md
operad dev task add --plan P-0001-hello --slug greet --title "Print the greeting" < task.md
operad dev:confirm P-0001-hello   # its tasks may start now
operad serve                # run the loop; it starts them, and each one waits for you at the merge

operad pending              # what waits for you
operad dev:merge T-0001-greet --yes
```

Not sure what goes in `.operad/dev.json`? Ask your bot to [Setup Dev](setup-prompt.md): it reads the repository, proposes the file, and writes nothing until you approve.

## Where a task works

`workIn` ("Work in") in `.operad/dev.json` sets where work happens. The two values are `branch` ("A branch in this folder") and `worktree` ("A separate worktree", the default). Together with `concurrency` they make four steps; you move up one at a time, and the check commands in `dev.json` stay the same.

| Step | `workIn` | `concurrency` | What you do |
|---|---|---|---|
| 1 | `branch` | 1 | Only chat: a chat on the repository works in your folder, on the branch that is checked out, and opens no `work/chat-<id>` branch. |
| 2 | `branch` | 1 | Start tasks. Each task gets a new branch in your folder; the flow runs there, one task at a time. |
| 3 | `worktree` | 1 | Set `workIn` to `worktree`. Each task gets its own folder, one at a time. |
| 4 | `worktree` | 2 or more | Raise `concurrency` and the workers' `count` together: several tasks at once, as in the rest of this page. |

With `branch`:

- A task refuses to start when your folder has uncommitted changes, and names the files. Commit or set them aside first.
- The task's branch is made in your folder and the worker's changes are committed on it. A worker that leaves changes uncommitted when it ends has them committed on the task branch first, never discarded; a rework on that branch commits them before it merges main. The checks and the review still run in a separate gate folder against that commit, and the review report is written there, not in your folder. Whether a review happens depends only on whether the flow has a review stage. A failed check leaves no commit on the branch you started from; a merge brings the commit onto it and switches your folder back.
- `dev.json` is read once when an attempt starts and that reading is kept for the attempt, because the folder is on the task's branch meanwhile.
- A task that waits for you, is ready to merge or is paused keeps your folder until it is merged, cancelled or rejected, so no second task starts. A rejected or cancelled task puts your folder back on the branch you started from and keeps the task's branch.
- While a task holds your folder, a chat on the repository replies read-only and says why. Avoid editing the folder yourself while a task works: it is one shared folder, and nothing tells your changes from the agent's.
- `concurrency` above 1 is refused with `branch`; the message says which to change.

To move up from `branch` to `worktree`, wait until no task is running or holding the folder, then change `workIn`. To move back, wait until no task is running and no task's folder is left, then set `branch` again. `Setup Dev` does not ask: a git folder that has a `dev.json` keeps how it works now (a file that sets no `workIn` works as `worktree`), a folder with no `dev.json` gets `branch`, and it says how to switch. Asking the bot in that chat for the other way, before you approve, changes the proposal. The `pool` plugin stays on in both.

## A folder without git

A folder needs no git, and the computer needs no git program, to be added
(`operad dev repo add`, the app, or [Setup Dev](setup-prompt.md)) or chatted
with. Such a folder is added as it is: `.operad/dev.json` works in place and
names no remote. The chat answers in the folder itself and may change its files;
it opens no separate folder, because that needs git. The bot asks nothing about
git at this point.

Git is needed only to create a task. When you ask for one in a folder with no
git, on a computer without git, or in a git folder with no commit yet, creating
it is refused with a line that says what is missing, and the bot offers
[Set up git here](chats-and-bots.md#set-up-git-here): it helps install git when
needed, shows the `.gitignore` and the list of files first, and on your approval
makes the first commit. The folder then has git on a branch with no remote, as
in the `branch` steps above, and the task goes on. A folder inside another git
repository is not added alone: the refusal names the repository's folder, to add
instead. Your home folder and a disk root are refused for the first commit.

## Creating a plan or a task

A client creates a plan with the `dev:plan` action on a repository and a task
with the `dev:task` action on a plan, the way `dev:chat` creates a chat.
`dev:plan` takes a `title`, an optional `slug`, the request as its note and a
`flow` from the repository's flows, with `default` first; it asks for
confirmation before it creates the plan. `dev:task` takes a `title`, an optional
`slug`, the brief as its note, the same `flow`, and `after`, any number of that
plan's tasks. A slug that is left out is taken from the title. Both run the same
code as `operad dev plan add` and `operad dev task add`, so they validate and
refuse with the command's own words; the command line keeps creating them with
those commands.

Before a task starts, `operad dev task edit <id>` replaces its brief, and
`operad dev task update <id>` changes its title, dependencies, area or flow, so
you need not cancel it and create it again. Both refuse a task that has already
started.

## Every `.operad/dev.json` key

A repository's `dev.json` is JSON; the schema is `packages/dev/dev.schema.json`.
A missing file means the defaults below. The file is read again by every step
and every scheduler pass; when it stops being valid, the last valid settings
stay in force and `operad pending` shows one item for the repository (see
[When `dev.json` is not valid](#when-devjson-is-not-valid)). A wrong value is
refused with the field path in front, such as `workers.claude.fallback: ...`.

A worker that names neither `wallTimeSecs` nor `stallSecs` uses its harness's
own limit. Every shipped harness has the same defaults: `3600` seconds of wall
time and `600` seconds of stall time, so the same `dev.json` gives a `pi`,
`claude`, `codex`, `agy`, `grok` or `radian` worker the same limits. A worker's
`reworkWaitSecs` is `300` seconds unless the file sets another value: that is
how long a rework waits for that worker before another worker of the pool may
take the work. `operad settings` and `operad doctor` show every worker with its
count and the wall time and stall time in effect, and say when a value is the
default. The count is the limit that matters: `concurrency` caps the tasks
together. A file that writes the single `worker` form takes that worker's count
from `concurrency` (ADR 0021); with `workers`, `concurrency` never raises a
worker's count.

A file that writes neither `worker` nor `workers` uses one worker whose `use` is
the first harness enabled in the home's `config.json`, in the order `claude`,
`pi`, then `codex`, whose agent is on the machine (its command on `PATH`
or set in its settings, or operad's own pi in the home; a `command` of `claude`
or `pi` that is only the agent's own name does not count); with none there, the
first enabled one. `agy` and `grok` are never chosen this way, as a bot's agent
never is: a worker or a reviewer uses either only when a person names it in
`worker.use`, `workers` or `reviewer.use`. A file that leaves out
`reviewer.use` uses the same harness. With no enabled harness both are
`pi/agent`.

### The repository and its workers

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `dev.$schema` | string | absent | `https://operad.io/schemas/dev.schema.json` or another schema URL | Only editors read it | Ignored |
| `dev.name` | string | unset | non-empty text | When the file is read; it is kept with the settings but does not rename a registered repository | Refused: `name: must be a non-empty string` |
| `dev.remote` | string | `"origin"` when the repository has that remote, else none | a git remote name; leave it out for a repository with no remote, which then uses its local main branch as the base and fetches and pushes nothing | When a task branch is fetched, pushed or cleaned up | Refused: `remote: must be a non-empty string` |
| `dev.mainBranch` | string | `"main"` | a branch name | When a task branch starts and merges main | Refused: `mainBranch: must be a non-empty string` |
| `dev.worktreeRoot` | string | `".operad-worktrees"` | a relative path inside the repository | When a worktree is created or read | Refused: `worktreeRoot: must be relative to the repository` or `worktreeRoot: must stay inside the repository` |
| `dev.worktrees` | string | unset | the old name of `worktreeRoot`; read when `worktreeRoot` is absent | When the file is read | Refused with the same two messages, naming `worktrees` |
| `dev.concurrency` | integer | unset: each pool's counts alone set its cap | `1` or more | On the next scheduler pass; running tasks are not stopped | Refused: `concurrency: must be a positive integer` |
| `dev.sandbox` | string | unset | any string; kept so older files still validate | Never; the value is ignored | Ignored |
| `dev.worker` | object | `{ "use": <default harness>, "args": [] }` when neither `worker` nor `workers` is written | the keys below; not allowed together with `workers` | When the file is read | Refused: `worker: cannot be set together with workers; use one or the other` |
| `dev.worker.use` | string | the default harness above (`pi/agent` when none is enabled) | a step name `<plugin>/<step>` | When the worker step starts | Refused: `worker.use: must be a non-empty string` |
| `dev.worker.args` | array of strings | `[]` | arguments for that step | When the worker step starts | Refused: `worker.args: must be an array of strings` |
| `dev.worker.wallTimeSecs` | number | unset: the harness's own limit, `3600` seconds by default | above `0` | When the worker step starts | Refused: `worker.wallTimeSecs: must be a positive number of seconds` |
| `dev.worker.stallSecs` | number | unset: the harness's own limit, `600` seconds by default | above `0` | When the worker step starts | Refused: `worker.stallSecs: must be a positive number of seconds` |
| `dev.workers` | object | absent: the one `worker` above | worker name to a worker object; at least one | When the file is read | Refused: `workers: must be an object`, `workers: must define at least one worker`, or the worker's own field error |
| `dev.workers.<name>` | object | none | the keys below; `use` is required | When the worker step starts | Refused: `workers.<name>: must be an object` or `workers.<name>: is not a worker field` |
| `dev.workers.<name>.use` | string | required | `<plugin>/<step>`, such as `claude/agent` | When the worker step starts | Refused: `workers.<name>.use: must be a step name such as claude/agent` |
| `dev.workers.<name>.args` | array of strings | `[]` | arguments for that step | When the worker step starts | Refused: `workers.<name>.args: must be an array of strings` |
| `dev.workers.<name>.count` | integer | `1` | `1` or more | On the next scheduler pass; running tasks keep their place | Refused: `workers.<name>.count: must be an integer of 1 or more` |
| `dev.workers.<name>.wallTimeSecs` | number | unset: the harness's own limit, `3600` seconds by default | above `0` | When the worker step starts | Refused: `workers.<name>.wallTimeSecs: must be a positive number of seconds` |
| `dev.workers.<name>.stallSecs` | number | unset: the harness's own limit, `600` seconds by default | above `0` | When the worker step starts | Refused: `workers.<name>.stallSecs: must be a positive number of seconds` |
| `dev.workers.<name>.reworkWaitSecs` | number | `300` | above `0` seconds | When a rework waits for this worker before another worker of the pool may take it | Refused: `workers.<name>.reworkWaitSecs: must be a positive number of seconds` |
| `dev.workers.<name>.fallback` | string | unset | another worker of `workers`; not itself and not a worker with its own fallback | When a worker's model is unavailable | Refused: `workers.<name>.fallback: "<name>" cannot fall back to itself`, `... is not a worker in workers`, or `... already has a fallback` |
| `dev.pools` | object | one pool named `default` holding every worker in the order written | pool name to a non-empty list of worker names | When the file is read; `dev` needs the pool named `default` | Refused: `pools: must be an object`, `pools: must define at least one pool`, `pools.<name>: must be a non-empty list of worker names`, or `pools: needs a pool named "default", the one the dev flow uses` |
| `dev.pools.<name>` | array of strings, or an object | one `default` pool when `pools` is absent | worker names; each must exist in `workers`; or `{ "workers": [...], "concurrency": n }` | On the next scheduler pass | Refused: `pools.<name>[<i>]: "<worker>" is not a worker in workers`, `pools.<name>.workers[<i>]: ...`, `pools.<name>.concurrency: must be an integer of at least 1` or `pools.<name>.<key>: is not a pool setting` |
| `dev.pools.<name>.workers` | array of strings | required in the object form | worker names, in the order a free worker is chosen | On the next scheduler pass | Refused: `pools.<name>.workers: must be a non-empty list of worker names` |
| `dev.pools.<name>.concurrency` | integer | unset: the sum of the workers' `count` | `1` or more; caps the pool's running tasks below that sum | On the next scheduler pass | Refused: `pools.<name>.concurrency: must be an integer of at least 1` |
| `dev.workerBrief` | string | `".operad/worker-brief.md"` | a path to a Markdown file; a missing file uses the built-in four-line brief. Every worker prompt also carries operad's own instruction to start changing code and commit early, then continue research, and to commit at each working point | When the work step builds the worker prompt | Refused: `workerBrief: must be a non-empty string` |
| `dev.skills` | array of strings | `[".agents/skills"]` | skill directories for this repository's chats: each path is relative to the repository and inside it, and may be a directory with a `SKILL.md`, a directory whose direct subdirectories each have one, or a `.agents` directory whose `skills` directory is read that way; every skill directly inside is read, including one added later; `[]` turns them off | At every reply of a repository chat, from the main clone while the chat is read-only and from its worktree once it has one; task workers do not get them | Refused: `skills[<i>]: must be relative to the repository` or `skills[<i>]: must stay inside the repository` |
| `dev.prepare` | array of strings | `[]` | shell lines run in every checkout after it is created or moved to a new commit, before a step uses it, and in the main clone after a merge moved it | When a checkout is made or moved | Refused: `prepare: must be an array of command lines` or `prepare[<i>]: must be a non-empty string`; a failing line fails the step with `prepare failed` (in the main clone it is noted in the task's Changes and the merge stays) |

### The gate and its checks

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `dev.gate` | object | `{ "commands": [], "commandTimeoutSecs": 1800 }` | the keys below | When a check starts | Refused: `gate: must be an object` or `gate.<key>: is not a gate setting` |
| `dev.gate.commands` | array | `[]`: no check runs | a shell line, or a check command object | When the check step starts | Refused: `gate.commands: must be an array of commands` or the command's own error |
| `dev.gate.commandTimeoutSecs` | number | `1800` | above `0` seconds | When a gate command starts | Refused: `gate.commandTimeoutSecs: must be a positive number of seconds` |
| `dev.gate.stallSecs` | number | unset: no stall limit | above `0` seconds | While a gate or integration key command runs | Refused: `gate.stallSecs: must be a positive number of seconds`; a command that writes nothing for that long is stopped and fails with reason `stall`, and its last lines go to the worker |
| `dev.gate.places` | integer | unset: no limit for this repository | `1` or more | When a check looks for a place | Refused: `gate.places: must be an integer of 1 or more` |
| `dev.check` | object | `{ "rerun": 1, "flakyTask": 2 }` | the keys below | When a failed check is judged | Refused: `check: must be an object` or `check.<key>: is not a check setting` |
| `dev.check.rerun` | integer | `1` | `0` or more; `0` turns a rerun off | When a check line list fails; a timeout is never rerun | Refused: `check.rerun: must be zero or a positive integer` |
| `dev.check.flakyTask` | integer | `2` | `0` or more; `0` turns the proposal off | When a test passes only on its rerun | Refused: `check.flakyTask: must be zero or a positive integer` |
| `dev.check.flakyPlan` | string | unset: dev uses a plan `flaky-tests` (title `Flaky tests`) | a plan id | When a flaky-test task is proposed | Refused: `check.flakyPlan: must be a plan id`; a finished or cancelled plan makes dev use `flaky-tests` |
| `dev.check.loadLimit` | number | unset: the number of cores | above `0`, a 1-minute load average | When a check timed out or was killed from outside | Refused: `check.loadLimit: must be a positive number` |
| `dev.check.flakyLoadLimit` | number | unset: twice the number of cores | above `0`, a 1-minute load average | When a test failed and then passed on rerun | Refused: `check.flakyLoadLimit: must be a positive number` |

The test host is a setting of the home, not of `dev.json`: `dev.testHost`
(an ssh destination) and `dev.testSlots` (how many checks run at once on it)
in [config.json](config.md#dev). A gate, integration or rerun command gets them
as `OPERAD_CHECK_HOST` and `OPERAD_CHECK_SLOTS`; an explicit variable in
`serve`'s own environment wins. When a repository's check commands use
`scripts/remote-check.sh` and neither `dev.testHost` nor `OPERAD_CHECK_HOST` in `serve`'s environment names a host, `serve` writes one line to
its log at start, the repository gets a pending item, and its Overview says the
commands run here. See [Checks](checks.md).

### A check command

The same object may appear in `gate.commands`, `integration.keyCommands` and a
flow's `test` stage.

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `gate.commands`, `integration.keyCommands`, `flows.<name>.stages.commands` | string or object | required where written | a shell line, or an object with `run` and optional `failed` | When that check runs | Refused: `<path>[<i>]: must be a string or an object` or `<path>[<i>].<key>: is not a command setting` |
| `gate.commands.run`, `integration.keyCommands.run`, `flows.<name>.stages.commands.run` | string | required | a non-empty shell line | When that check runs | Refused: `<path>[<i>].run: must be a non-empty string` |
| `gate.commands.failed`, `integration.keyCommands.failed`, `flows.<name>.stages.commands.failed` | object | absent: the top-level `check.rerun` applies | the keys below | Only when the line exits non-zero | Refused: `<path>[<i>].failed: must be an object` |
| `gate.commands.failed.match`, `integration.keyCommands.failed.match`, `flows.<name>.stages.commands.failed.match` | string | required in `failed` | a regular expression with exactly one capture group, matched per log line | When the check line fails | Refused: `<path>[<i>].failed.match: must be a valid regular expression` or `... must have exactly one capture group` |
| `gate.commands.failed.rerun`, `integration.keyCommands.failed.rerun`, `flows.<name>.stages.commands.failed.rerun` | string | required in `failed` | a command with `{name}` or `{pattern}` | When the check line fails | Refused: `<path>[<i>].failed.rerun: must contain {name} or {pattern}` |
| `gate.commands.failed.max`, `integration.keyCommands.failed.max`, `flows.<name>.stages.commands.failed.max` | integer | `10` | `1` or more | When the check line fails | Refused: `<path>[<i>].failed.max: must be a positive integer`; more failures than `max` fails the check without a rerun |
| `gate.commands.failed.stress`, `integration.keyCommands.failed.stress`, `flows.<name>.stages.commands.failed.stress` | string | absent: the brief of a flaky-test task has no command | a command; `{name}`, `{pattern}` and `{file}` are replaced | When dev proposes a task for a test that passed only on its rerun | Refused: `<path>[<i>].failed.stress: must be a non-empty string` |
| `gate.commands.failed.rule`, `integration.keyCommands.failed.rule`, `flows.<name>.stages.commands.failed.rule` | string | absent: dev's own sentence | a path inside the repository to a text file | When dev proposes a task for a test that passed only on its rerun | Refused: `<path>[<i>].failed.rule: must be a path inside the repository` |

`{name}` is replaced by the shell-quoted test name and `{pattern}` by the
shell-quoted anchored regular expression of it. In `stress`, `{file}` is the
shell-quoted test file, or nothing when dev does not know it. A check that uses
`failed` does not use `check.rerun` for that line.

When a test passes only on its rerun often enough (`check.flakyTask`), the
brief of the task dev proposes uses the `failed` settings of the line whose
`match` found the failure: the excerpt is the line `match` found and the lines
before it (the first match in the log); `stress` gives the "Reproduce it"
command, and with it the brief asks for the number of runs in place of `<N>`;
`rule` names a file whose text is the repository's rule for flaky tests. Without
`stress` the brief has no command. Without `rule`, or when the file is missing
or empty, the brief says: "A test that failed and then passed on rerun is a bug
until shown otherwise. Do not raise a timeout or add a retry inside a test to
make it pass." The task has no area. See [Checking a change](checks.md).

A check that failed only because tests ran to their timeout normally waits for a
quiet machine, runs again, and waits for a person if it happens twice. There is
one exception: when the failed test was run alone (its `failed.rerun` command),
timed out again, and the load during that run was below `check.flakyLoadLimit`
(by default twice the number of cores), the machine is not to blame. The change
goes back to the worker as a failure whose note names the test, says it "timed
out at 30 s when run alone under load 3 on 10 cores", and gives the log path. A
check on the test host uses that host's load and names it, for example "under
load 3 on 16 cores on hai@host"; an unknown host reading is judged as a quiet
machine. A timeout seen only under a load above the limit, or a test that passes
when run alone, is handled as before.

### Work, review, integration and cleanup

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `dev.work` | object | `{ "wrapUpAt": 0.85 }` | the key below | When a work step starts | Refused: `work: must be an object` or `work.<key>: is not a work setting` |
| `dev.work.wrapUpAt` | number | `0.85` | above `0` and below `1` | When the work step reaches that share of its time limit | Refused: `work.wrapUpAt: must be a number above 0 and below 1`. A harness that takes messages mid-run is also sent one at half the limit, when that is before the wrap-up, saying how much time is left until the wrap-up and to commit what works; a harness without mid-run messages gets neither. A run that ends after the wrap-up message, and one ended by the wall or stall time or by the step stopping it, is a timeout with the limit and waits as `work timed out`, never as `work did nothing` |
| `dev.reviewer` | object | the reviewer defaults below | the keys below | When a review step starts | Refused: `reviewer: must be an object` or `reviewer.<key>: is not a reviewer setting` |
| `dev.reviewer.use` | string | the default harness above (`pi/agent` when none is enabled) | a step name `<plugin>/<step>` | When a review starts | Refused: `reviewer.use: must be a non-empty string` |
| `dev.reviewer.args` | array of strings | `[]` | arguments for that step | When a review starts | Refused: `reviewer.args: must be an array of strings` |
| `dev.reviewer.firstArgs` | array of strings | unset | arguments for the first review of an attempt | When the first review of an attempt starts | Refused: `reviewer.firstArgs: must be an array of strings` |
| `dev.reviewer.first` | object | unset | the keys below; a set value replaces the reviewer's own for the first review | When the first review of an attempt starts | Refused: `reviewer.first: must be an object` or `reviewer.first.<key>: is not a first review setting` |
| `dev.reviewer.first.use` | string | `reviewer.use` | a step name | When the first review starts | Refused: `reviewer.first.use: must be a non-empty string` |
| `dev.reviewer.first.args` | array of strings | `reviewer.args` | arguments for that step | When the first review starts | Refused: `reviewer.first.args: must be an array of strings` |
| `dev.reviewer.first.timeoutSecs` | number | `reviewer.timeoutSecs` | above `0` seconds | When the first review starts | Refused: `reviewer.first.timeoutSecs: must be a positive number of seconds` |
| `dev.reviewer.first.stallSecs` | number | `reviewer.stallSecs` | above `0` seconds | When the first review starts | Refused: `reviewer.first.stallSecs: must be a positive number of seconds` |
| `dev.reviewer.fallback` | object or list of objects | unset | `use` and optional `args`, or a list of them tried in order; used when the primary reviewer is unavailable. After a fallback that is unavailable or does not write the report, the next one in the list runs | When a review finds the primary unavailable | Refused: `reviewer.fallback: must be an object`, `reviewer.fallback: must not be an empty list`, `reviewer.fallback.use: must be a non-empty string` (`reviewer.fallback[1].use` for a list), or `reviewer.fallback.<key>: is not a fallback setting` |
| `dev.reviewer.fallback.use`, `dev.reviewer.fallback[i].use` | string | required | a step name | When the fallback review starts | Refused: `reviewer.fallback.use: must be a non-empty string` (`reviewer.fallback[i].use` for entry `i` of a list) |
| `dev.reviewer.fallback.args`, `dev.reviewer.fallback[i].args` | array of strings | `[]` | arguments for that step | When the fallback review starts | Refused: `reviewer.fallback.args: must be an array of strings` (`reviewer.fallback[i].args` for entry `i` of a list) |
| `dev.reviewer.timeoutSecs` | number | `600` | above `0` seconds | When a review starts | Refused: `reviewer.timeoutSecs: must be a positive number of seconds` |
| `dev.reviewer.stallSecs` | number | unset: the harness's own limit | above `0` seconds | When a review starts | Refused: `reviewer.stallSecs: must be a positive number of seconds` |
| `dev.reviewer.fixLevel` | string | `"major"` | `critical`, `major`, `minor` | When a review is graded | Refused: `reviewer.fixLevel: must be "critical", "major" or "minor"`; a value in `review.json` wins |
| `dev.reviewer.followups` | boolean | `true` | `true` or `false` | When a review passed with findings that did not fail it | Refused: `reviewer.followups: must be true or false` |
| `dev.reviewer.retrySecs` | number | `120` | above `0` seconds | When a review or a worker's run waits to run again after its model was unavailable; the setting is named for the reviewer but the work step uses it too | Refused: `reviewer.retrySecs: must be a positive number of seconds` |
| `dev.reviewer.maxFileDiffBytes` | integer | `200000` | `1` or more | When the review prompt is built | Refused: `reviewer.maxFileDiffBytes: must be a positive integer`; a larger file is left out and listed |
| `dev.reviewer.maxDiffBytes` | integer | `1000000` | `1` or more | When the review prompt is built | Refused: `reviewer.maxDiffBytes: must be a positive integer`; a file deleted whole is listed by name and line count, and a larger change fails the review before a reviewer starts, naming the largest files and the `.gitattributes` marks (`linguist-vendored`, `linguist-generated`, `-diff`, `binary`) that leave files out. Minified bundles, binary files and files with those marks do not count |
| `dev.integration` | object | `{ "style": "merge", "keyCommands": [], "batch": 1 }` | the keys below | When the integrate step starts | Refused: `integration: must be an object` or `integration.<key>: is not an integration setting` |
| `dev.integration.style` | string | `"merge"` | `merge`, `squash` | When a verified commit is put on main | Refused: `integration.style: must be "merge" or "squash"` |
| `dev.integration.keyCommands` | array | `[]` | check commands | When an integration candidate is built | Refused: `integration.keyCommands: must be an array of commands` or the command's own error; a failure sends the task back to the worker |
| `dev.integration.batch` | integer | `1`: one task at a time | `1` or more | When the next integration turn starts | Refused: `integration.batch: must be a positive integer` |
| `dev.hooks` | object | the cleanup commands below | the key below | When cleanup runs | Refused: `hooks: must be an object` or `hooks.<key>: is not a hook setting` |
| `dev.hooks.afterMerge` | array of strings | the five commands that remove the worktrees, prune, delete the local branch and delete the remote branch | shell lines run in the repository root with `OPERAD_TASK` and `OPERAD_WORKTREE` set | When cleanup runs after a merge | Refused: `hooks.afterMerge: must be an array of strings` or `hooks.afterMerge[<i>]: must be a non-empty string`; a failure is recorded and does not fail the task |
| `dev.maxAutoRework` | integer | `2` | `0` or more | When an automatic rework would start | Refused: `maxAutoRework: must be zero or a positive integer`; more waits for a person |
| `dev.workIn` | string | `"worktree"` | `branch` (A branch in this folder), `worktree` (A separate worktree) | When a task starts | Refused: `workIn: must be "branch" or "worktree"`; `"branch"` with `concurrency` above 1 or workers that add up to more than 1 is refused, and the message says which to change. A `branch` repository runs one task at a time |
| `dev.autoDefault` | string | `"run"` | `off`, `run`, `merge` | When a new plan is made | Refused: `autoDefault: must be "off", "run" or "merge"` |
| `dev.retry` | object | `{ "environmentWaitMinutes": 60 }` | the key below | When a step fails for a reason outside the task's own work | Refused: `retry: must be an object` or `retry.<key>: is not a retry setting` |
| `dev.retry.environmentWaitMinutes` | integer | `60` | `1` or more minutes | When a step waits for what was missing | Refused: `retry.environmentWaitMinutes: must be a positive integer` |

### Flows and their stages

A repository's own flows are explained in [Flows and their stages](#flows-and-their-stages). The built-in
`default` flow is used when `flows` is absent.

A client can read and change these flows without touching the file:
`operad settings --repo <name>` lists `dev.flowList`, every flow of the
repository with where it comes from (`dev.json`, `typescript` or `built-in`), its
stages (a `dev.json` flow or the built-in `default`, whose stages carry the
repository's `worker`, `reviewer` and `gate` settings; its `code` stage names
the `default` pool) or its steps (a TypeScript flow), or
dev's reason when it refuses a TypeScript file. When `dev.json` cannot
be read at all, the list keeps a `dev.json` entry whose `refused` is the reason,
beside the TypeScript flows and the built-in one. The built-in `default` entry
also carries `workers`, every worker of its pool with its `name`, `use`, `args`,
`count` and its own `wallTimeSecs` and `stallSecs` when it has them; the stages
of the built-in entry are themselves a valid `dev.json` flow. `operad settings set
dev.flows.<name> '<flow JSON>' --repo <name>` saves one `dev.json` flow (`null`
removes it; `dev.flows` sets them all). Dev checks the whole file first: its
schema, the rules below and a name a TypeScript flow in `.operad/flows` also has.
A refusal prints dev's reason, and the file is unchanged. The same names work
over HTTP ([Settings](http.md#settings)).

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `dev.flows` | object | absent: the built-in `default` flow | flow name to a flow object | When a plan or task starts a run of that flow | Refused: `flows: must be a JSON object`, `flows: a flow needs a non-empty name`, or the flow's own error |
| `dev.flows.<name>` | object | none | `stages` only | When a task of that flow starts | Refused: `flows.<name>: must be a JSON object` or `flows.<name>.<key>: is not a flow setting` |
| `dev.flows.<name>.stages` | array | required | at least one stage; at least one must be `test`, `review` or `human` | When a task of that flow starts | Refused: `flows.<name>.stages: must be an array of stages` or `flows.<name>.stages: needs at least one test, review or human stage` |
| `dev.flows.<name>.stages.stage` | string | required | `code`, `test`, `review`, `human` (the older `work` and `check` still load) | When the stage is reached | Refused: `flows.<name>.stages[<i>].stage: must be "code", "test", "review" or "human"` |
| `dev.flows.<name>.stages.use` | string | the repository worker for `code`, `reviewer.use` for `review` | a step name | When that stage starts | Refused: `flows.<name>.stages[<i>].use: must be a non-empty string` |
| `dev.flows.<name>.stages.args` | array of strings | the worker's or reviewer's own arguments | arguments for that step | When that stage starts | Refused: `flows.<name>.stages[<i>].args: must be an array of strings` |
| `dev.flows.<name>.stages.pool` | string | `default` | a pool name from `pools` (a `code` stage only) | When the code stage starts, and for the running-task cap | Refused: `flows.<name>.stages[<i>].pool: no pool named "<pool>" in pools` |
| `dev.flows.<name>.stages.workerBrief` | string | unset: the repository's `workerBrief` | a file path relative to the repository (an absolute path or one outside it is refused), read from the main clone; its text replaces the repository's worker brief for this stage (`brief` is still appended) | When the code stage starts | Refused when the file is missing: `flows.<name>.stages[<i>].workerBrief: <path> does not exist` |
| `dev.flows.<name>.stages.commit` | boolean | `false`: the worker commits itself | `true`: after the worker ends done, dev commits every change left in the worktree (tracked and untracked, honouring `.gitignore`) on the task branch as `<task id>: <task title>`; nothing to commit is fine. It runs before the test. For workers whose sandbox cannot write `.git`. With `false`, a worker that ends normally and leaves changes still does not fail: dev commits them with a message saying the worker left them uncommitted | When the code stage ends | Refused: `flows.<name>.stages[<i>].commit: must be true or false` |
| `dev.flows.<name>.stages.brief` | string | unset | extra instructions appended to the worker prompt | When the code stage starts | Refused: `flows.<name>.stages[<i>].brief: must be a non-empty string` |
| `dev.flows.<name>.stages.beforeAttempt` | string | unset: the worktree step's merge stays in force | `merge-main`, `none` | Before the code stage runs | Refused: `flows.<name>.stages[<i>].beforeAttempt: must be "merge-main" or "none"` |
| `dev.flows.<name>.stages.commands` | array | `gate.commands` | check commands | When the test stage starts | Refused: `flows.<name>.stages[<i>].commands: must be an array of commands` or the command's own error |
| `dev.flows.<name>.stages.rerun` | integer | `check.rerun` | `0` or more | When a check line list fails | Refused: `flows.<name>.stages[<i>].rerun: must be zero or a positive integer` |
| `dev.flows.<name>.stages.later` | array of strings | unset: `reviewer` arguments | arguments for every review after the first in an attempt | When a later review starts | Refused: `flows.<name>.stages[<i>].later: must be an array of strings` |
| `dev.flows.<name>.stages.grading` | string | unset: the flow's own name | an entry in `.operad/review.json` | When the review is graded | Refused: `flows.<name>.stages[<i>].grading: must be a non-empty string`; a missing entry falls back to `default` |

An image flow: a different pool of workers, their own brief, dev commits for
them, a test, and no review stage.

```json
{
  "flows": {
    "image": {
      "stages": [
        { "stage": "code", "pool": "image", "workerBrief": ".operad/image-brief.md", "commit": true },
        { "stage": "test" },
        { "stage": "human" }
      ]
    }
  }
}
```

A field that a stage kind does not allow is refused with
`flows.<name>.stages[<i>].<key>: is not a stage setting`. A `human` stage has no
fields besides `stage`.

## `review.json`

### Why `review.json` exists

A reviewer reports findings, and each finding has a severity: `critical`, `major` or `minor`. A review fails when a finding reaches a chosen level. `review.json` is where a repository writes down what the three levels mean, which extra rules the reviewer grades by, and the lowest level that fails a review, for one flow or for all of them. It does not change what the reviewer is asked to look at, and it does not start a review; the `dev` plugin reads it when a review needs it. A repository without the file gets no grading text, and `dev.reviewer.fixLevel` (default `major`) sets the level.

### How `review.json` grading works

1. A review stage names its entry with `grading`; when it names none, the entry is the flow's own name. The entry is merged over `default` field by field: `levels` per level, `rules` as a whole.
2. `dev` reads `.operad/review.json` in the repository and checks it. A file that is not valid fails the review step with the file named; no grading is guessed.
3. The review prompt gets a "Grading" section with the `levels` texts and the `rules`, word for word, so the reviewer grades in the repository's own terms.
4. The reviewer writes its report to a new file under `.operad/review/` in the gate worktree (see [where the reviewer writes its report](#where-the-reviewer-writes-its-report)). `dev` checks the report and keeps its own copy in the store.
5. Each finding in the report has a severity. The fix level is `fixLevel` of the flow's entry, else of `default`. When neither sets one, it is the strictest of `dev.reviewer.fixLevel` and every `fixLevel` that `review.json` sets for any flow, so a review never grades more leniently than the repository asks anywhere.
6. A finding counts when its severity is the fix level or above, in the order `critical`, `major`, `minor`.
7. A review with no counted finding passes. One with a counted finding fails, and the failure lists each of them as `<file>:<line> <severity>: <summary>`; the task goes back to the worker or waits, as in [the path from request to merge](#how-a-task-goes-from-request-to-merge).
8. A finding below the fix level does not fail the review; it is kept as a note on the task.

`.operad/review.json` holds the grading a reviewer reads and the lowest finding
that fails a review. It falls back field by field to `default`. The file is
read when a review step needs it; [the review section](#reviewjson)
explains what a reviewer does with it.

<!-- schema: review.schema.json -->
```json
{
  "default": {
    "levels": {
      "critical": "A wrong result, data loss, a security hole or a broken build.",
      "major": "A defect a person would notice, or a missed requirement.",
      "minor": "A style or naming problem."
    },
    "rules": ["Do not ask for changes the task did not ask for."],
    "fixLevel": "major"
  },
  "flows": {
    "quick": { "fixLevel": "critical" }
  }
}
```

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `review.$schema` | string | absent | a schema URL | Only editors read it | Refused if it is not a string: `review.json: invalid <path>: $schema must be a string` |
| `review.default` | object | `{}` | the keys below | When a review has no flow entry | Refused: `review.json: invalid <path>: default must be a JSON object` |
| `review.default.levels` | object | `{}` | `critical`, `major`, `minor` to text given to the reviewer | When a review prompt is built | Refused: `review.json: invalid <path>: default.levels must be a JSON object` or `default.levels.<level> must be a string` |
| `review.default.levels.critical` | string | unset | what a critical finding means | When a review prompt is built | Refused: `... default.levels.critical must be a string` |
| `review.default.levels.major` | string | unset | what a major finding means | When a review prompt is built | Refused: `... default.levels.major must be a string` |
| `review.default.levels.minor` | string | unset | what a minor finding means | When a review prompt is built | Refused: `... default.levels.minor must be a string` |
| `review.default.rules` | array of strings | unset | extra grading rules | When a review prompt is built | Refused: `... default.rules must be an array of strings` or `default.rules[<i>] must be a string` |
| `review.default.fixLevel` | string | unset: `dev.reviewer.fixLevel` | `critical`, `major`, `minor` | When a review is graded | Refused: `... default.fixLevel must be "critical", "major" or "minor"` |
| `review.flows` | object | `{}` | flow name to a grading object | When a review of that flow is graded | Refused: `... flows must be a JSON object` |
| `review.flows.<name>` | object | unset: `default` | the keys below | When a review of that flow is graded | Refused: `... flows.<name> must be a JSON object` or `flows.<name>.<key> is not a known field` |
| `review.flows.<name>.levels` | object | `review.default.levels` | `critical`, `major`, `minor` to text | When a review of that flow is graded; it merges per level | Refused: `... flows.<name>.levels must be a JSON object` |
| `review.flows.<name>.levels.critical` | string | `review.default.levels.critical` | what a critical finding means for this flow | When a review of that flow is graded | Refused: `... flows.<name>.levels.critical must be a string` |
| `review.flows.<name>.levels.major` | string | `review.default.levels.major` | what a major finding means for this flow | When a review of that flow is graded | Refused: `... flows.<name>.levels.major must be a string` |
| `review.flows.<name>.levels.minor` | string | `review.default.levels.minor` | what a minor finding means for this flow | When a review of that flow is graded | Refused: `... flows.<name>.levels.minor must be a string` |
| `review.flows.<name>.rules` | array of strings | `review.default.rules` | extra grading rules for this flow | When a review of that flow is graded | Refused: `... flows.<name>.rules must be an array of strings` |
| `review.flows.<name>.fixLevel` | string | `review.default.fixLevel`, else `dev.reviewer.fixLevel` | `critical`, `major`, `minor` | When a review of that flow is graded; wins over `dev.reviewer.fixLevel` | Refused: `... flows.<name>.fixLevel must be "critical", "major" or "minor"` |

A field the schema does not name is refused with `... <path> is not a known
field`. A file that is not valid is refused whole, with the file named; the
review step then fails rather than guessing a grading.

## Reverify and an attempt that adds no commit

`dev:reverify` merges the current main into the task branch first, then runs verify and review again with no worker. A clean merge goes straight to verify; a conflicting main sends the task to the worker.

When the worker adds no commit, the task waits with `work did nothing` if the branch has nothing beyond main or its latest commit already passed verify. If the branch already holds commits not on main and its latest commit has not passed verify (an earlier run stopped before verify ended), the task does not wait: history says `the branch already has unchecked work; checking it` and the task goes on to verify.

Before a worker starts, the work step records the main checkout's `git status`
and the content of the files it already calls changed. When the step ends, a
change there that the worktree does not explain is named in the task's Changes,
the step's history and the worker's answer as
`changed the main checkout: <files>`: a new status entry, or a further edit to a
file that was already changed there. `dev` does not undo it. The comparison is
the step's own window, and `dev` cannot tell which process wrote a file, so a
change another session makes in the main checkout while the worker runs is named
too. A review of that attempt gets a major finding from `dev` itself, on each
named file, in its report and in the review prompt; the task goes to rework,
where the worker makes those changes in its own worktree instead.

A commit the worker makes in the main checkout counts too, even when the tree is clean afterwards, if the commit is not on the remote's main (a fast-forward to what the remote has, or a commit someone pushed, is not reported): the line then reads `changed the main checkout: <branch> (moved <old>..<new>)`, the review gets a major finding that the work committed there, and a task that waits with `work did nothing` says the worker changed nothing in its worktree but changed the main checkout. A worker's write access is not limited to its worktree by its access profile, so this check is what holds every harness to it.

## Moving a repository's folder

A registered repository keeps its name, plans and tasks when its folder moves.
Remove it first, move the folder, then register it again under the same name:

```sh
operad dev repo remove operad-ios
mv ~/Code/ios ~/Code/operad-ios
operad dev repo add ~/Code/operad-ios --name operad-ios
```

Adding a name whose repository was removed registers it again at the new path;
the plans and tasks under the name stay, and the new path is the one their
worktrees, main clone and `.operad/dev.json` use. A name that is registered and
not removed is still refused. The `.operad/dev.json` and the exclude lines are
written at the new path when they are missing, as for a new repository. The
`dev:repo-add` action does the same.

## Adding a repository from a client

A client talking to a remote `operad serve` cannot run `operad dev repo add` on
that machine, so `dev` also declares the action `dev:repo-add`. It takes the
repository's `path` on the machine that runs `serve`, and optionally a `name`,
and it asks for confirmation. The action and the command call the same code:
the action adds what the command adds, writes the same `.operad/dev.json`, and
refuses with the command's words (inside another git repository, already
registered). A folder without git can be added: git is needed only to create a task, and then the bot proposes [Set up git here](chats-and-bots.md#set-up-git-here). Its answer is the command's line, `added <name> (<path>)`, and the
new repository then appears with `GET /v1/objects?type=repo`.

```json
{ "action": "dev:repo-add", "args": { "path": "/srv/operad" }, "confirmed": true }
```

## Where `dev` commands run

A `dev` command takes its repository from the directory, from `--repo <name>`
or from a qualified id such as `operad/T-0045-shell-hang-guards`; a bare id
outside a repository works when only one repository has it. A plan or task may
be named by its short id (`P-0001`, `T-0031`, `TK0031`) wherever a full id is
accepted. The rules are in
[packages/dev/REFERENCE.md](../../packages/dev/REFERENCE.md#where-a-command-runs-and-ids).

## When the reviewer is unavailable

A review whose harness reports a model error (`unavailable` or `usage_limit`), or
whose error output says `HTTP 429`, does not lose the attempt. The same review
round runs once on `reviewer.fallback` when `.operad/dev.json` sets one. Without a
fallback, or when the fallback is unavailable too, the task waits the model's
`retry_after_secs` from the time the model reported it when it gave one, else
`reviewer.retrySecs` (default 120
seconds; each further wait doubles, up to 30 minutes), and then runs the review
again. It does not start a worker and does not count a rework. A round uses its
fallback at most once, so a retry that finds the primary unavailable again waits
rather than calling the fallback a second time. A usage limit, or a retry-after
longer than half an hour, is not waited out: the task waits for a person at once,
and the line carries the model's message and the time it resets.

A round waits at most 6 times (about 90 minutes at the default). Then the task
waits for a person, and its prompt says `review did not finish (model unavailable)`. A
review that cannot fit another run in its three-hour step time does the same with
`review did not finish (out of time)`. During the wait, merge, reject, rework and
reverify are not offered. A review that times out is retried once with the same
arguments; a second timeout waits for a person, and its prompt says
`review timed out twice`. A crash during a review resumes the same round and
reuses the answer the reviewer already gave, so a fallback is not called twice.
`operad history <task>` names the model that reviewed each round and why a
fallback or a retry happened.

## When a task waits or is stuck

1. `operad pending`: is it waiting for you? A task that needs a person stays there
   until you merge, reject or cancel it.
2. `operad running`: is a run still moving? A run with no live process is started
   again by `serve` on its next pass.
3. `operad show <task>`: read its sections, especially `changes` and the attempts,
   for the phase and the last recorded failure. `operad show <task> --section
   brief` shows the brief.
4. `operad history <task>` (or `operad history <run id>` for one run): read the
   last lines for the step and the reason. A failed check or review names the
   command, the log file and the finding.
5. If `serve` is not running, start it again with `operad serve`. Do not kill a
   run process: an interrupted run is recovered on the next pass, and a run that
   was not interrupted is left alone.
6. If `operad init` reported a failed check, fix what it names and run it again.
7. A task that keeps failing the same step stops for a person after repeated
   attempts. `operad dev:cancel <task> --yes` stops it for good;
   `operad dev:reject <task> --note "what to change"` sends it back to its worker.
8. A task that waits after a failed check, or after the worker returned nothing or
   failed (a model 429, a check killed from outside):
   - `operad dev:reverify <task>` merges the current main into the branch, then
     runs the check and review again with no worker. Use it when the failure was
     flaky.
   - `operad dev:rework <task> --note "what to do"` writes your own
     `## Rework <n> (lead)` into the brief and runs the worker again. Neither
     counts toward `maxAutoRework`.
9. `operad dev:pause <task> --yes` stops a task for a while: it keeps its branch,
   commits and attempts, holds no place and is not started. `operad dev:resume
   <task> --yes` makes it ready; the next start continues on its branch.

An action needs `--yes` because it is your decision; in a terminal without
`--yes` it asks first. Delete nothing by hand under `.operad-worktrees`: cleanup
removes the task's worktrees and branches after a merge. If cleanup reports a
failure, the task is still merged; remove the leftover with the command the line
names.

## Where the reviewer writes its report

The reviewer runs in the task's gate worktree, and some agents
cannot write outside the folder they run in. So each reviewer call is told to
write its report to `.operad/review/<run>-attempt-<n>-review-<round>-try-<k>.json`
inside that worktree, a path that is new for every call (`k` counts the calls
before it in the round). `dev` reads the report there, checks it, and keeps its
own copy in the store under `dev/reviews/<run>/`; that copy is the record.
`dev` never deletes, truncates or overwrites a file in the review workspace: it
creates `.operad/review` when missing, and refuses to write through a link or
over an existing file, failing the review with the path instead. The gate
worktree is disposable and is replaced by the next gate step, which removes the
reports with it. A reviewer that finishes without writing a report is shown as
`could not write the report` with its last message; a file that fails the check
is shown as `wrote an invalid report`.

## The harness plugins: claude, codex, pi, agy and grok

### Why they exist

operad does not bring its own agents. It drives the ones you have installed: your `claude`, `codex`, `pi`, `agy` and `grok`. The login, the updates and the quota of each stay with your installation: operad signs in to none, and the only agent it downloads is pi, when you have no `pi` of your own. A harness plugin lets a flow start any of them the same way, with a step named `<plugin>/agent`, and read one kind of result, whichever agent ran. Which agent a task gets is not the harness's choice; the flow's workers and pools make it.

### How they work

A `<plugin>/agent` step, in order:

1. Starts your agent in the step's working directory (for a `dev` task, its worktree), through the route described below.
2. Passes it the prompt, with the model from the step's `--model` argument (or the plugin's `model` setting, where it has one).
3. Watches the run: it ends when the wall time (`wallTimeSecs`) or the silence limit (`stallSecs`) is reached or the step is stopped.
4. Judges each tool call against the access profile the run was given, where the agent lets the harness see the call (see [access](access.md)).
5. Writes the tool calls and messages to the step log.
6. Reads the agent's closing result and ends `done`, `failed` or `interrupted`.
7. Records what the run used in `usage` (see [Usage and end results](#usage-and-end-results)).

They differ in these ways:

- `claude`: runs your own `claude` through the Claude Agent SDK, with the login `claude` already has. A step is one foreground turn.
- `pi`: uses the pi library you installed, found from the `pi` on `PATH`, or the pinned copy operad installs in the home when there is none, and loads it in a child process. It needs a pi of version 1.5.0 or newer.
- `codex`: starts your `codex app-server` and speaks Codex's own JSON-RPC, with your Codex login. A new home has it on; one made earlier needs `operad plugin enable codex`. Codex's own sandbox stays on and limits writes to the worktree, and Codex is set to ask operad about what leaves it; the access profile answers those command and file-change requests. A subscription login gives no cost, so `costMicros` is `null`.
- `grok`: speaks the Agent Client Protocol to your own `grok agent stdio` and uses your Grok Build login. A new home leaves it off; turn it on with `operad plugin enable grok`. A chat uses it only when a person names it, as `agy` is, and only at the `full` access level: Grok runs some calls without asking, so a chat below full does not offer it, and `/access full` before `/agent grok` is how a chat moves to it. At full, every deny the profile has reaches Grok as its own deny rule, which beats a person's own allow rule in `~/.claude` or `~/.grok`; a profile with `readOnly` is refused at the step's start. A run turns Grok's memory, subagents and telemetry off. A subscription login gives no cost, so `costMicros` is `null`.

The time limits and the per-model limit are in the sections that follow.

## Limiting runs of one model

A provider may answer HTTP 429 when several runs use one model at once. The
`pi`, `claude`, `codex`, `agy` and `grok` plugins can limit that. Set `concurrency` in
the plugin's `settings`:

```json
{
  "plugins": {
    "pi": {
      "module": "@operad-io/harness-pi",
      "settings": { "concurrency": { "opencode-go/deepseek-v4.1-flash": 2 } }
    }
  }
}
```

| Setting | Type | Default | What it does |
|---|---|---|---|
| `concurrency` | object, model name to integer | `{}` | How many agent runs of that model may go at once in this home, across all runs. Each count must be an integer of 1 or more; `0`, a string or a fraction refuses the plugin when `config.json` loads, and the log names `settings.concurrency`. A model that is not listed has no limit. |

The count covers every agent run in the home, including the ones `dev` starts.
A change takes effect with the next agent step that starts; steps already going
keep their place.

The limit is on a key, and the plugin builds it from the step's `args`:

| Plugin | Key | Where the model comes from |
|---|---|---|
| `pi` | `pi:<model>` | the `--model` argument, else the plugin's `model` setting; with neither, the step is not limited |
| `claude` | `claude:<model>` | the `--model` argument, else the plugin's `model` setting; with neither, the step is not limited |
| `codex` | `codex:<model>` | the `--model` argument, else the plugin's `model` setting; with neither, the step is not limited |
| `agy` | `agy:<model>` | the `--model` argument, else the plugin's `model` setting; with neither, the step is not limited |
| `grok` | `grok:<model>` | the `--model` argument, else the plugin's `model` setting; with neither, the step is not limited |

The model is read from the step's own `args`, in either `--model value` or
`--model=value` form; when a flag is repeated the last one counts. A model that
only a flow's `args` names is not seen.

A step over the limit waits in line, first come first served, and
`operad running` prints one line per run: the object id (the run id when there is none), the step, the step time, the title and a trailing `run <age>`, for example
`operad/T-0048-type-filters  review  3m 10s  Object type filters  run 4h 09m`.
It (and `GET /v1/running`) shows the step as
`<step> queued (<key>, <n> ahead)`, where `<n>` is how many waiting steps are in
front of it. `operad history` shows `<step> is queued`. If the step is stopped
while it waits (the run is cancelled), it leaves the line, never runs, and ends
as failed with the reason that it was cancelled.

### The `codex` settings

`codex` runs the user's own Codex through `codex app-server`, Codex's own
JSON-RPC interface. A new home has it on; in a home made earlier turn it on with
`operad plugin enable codex`. operad brings no Codex of its own: put `codex` on
`PATH` (the client was built against codex-cli `0.166.0`) and run `codex login` once; operad uses your own Codex login.
The check `operad init` runs reports the Codex version, the app-server command
and the login kind. A Codex that is too old or not logged in is not set up:
`operad doctor` says what to do. The check fails when the installed Codex has no app-server or its
version or login answer cannot be read. Its settings are in the `codex` section of
`config.json`:

| Setting | Type | Default | What it does |
|---|---|---|---|
| `codex.model` | string | Codex's own | The model; the step's `--model` wins. A chat may pick from the app-server's own model list. |
| `codex.effort` | `minimal`, `low`, `medium`, `high`, `xhigh` | Codex's own | The reasoning effort; the step's `--effort` wins. |
| `codex.command` | array of strings | the `bun` and the `codex` of `PATH`, then `app-server` | The program and arguments that start the app-server. |
| `codex.wallTimeSecs` | number, 1 to 28500 | `3600` | The longest one run may take. |
| `codex.stallSecs` | number, 1 or more | `600` | How long a run may be silent while no tool call is open. An image generation counts as an open tool call. |
| `codex.concurrency` | object, model name to integer | `{}` | The limit described above. |
| `codex.concurrency.<name>` | integer, 1 or more | none | How many runs of the model `<name>` may go at once. |

Codex's own sandbox stays on (`workspace-write`) and its approval policy asks
instead of deciding (`on-request`, reviewer `user`). A command or file change
that leaves the sandbox comes to operad, which answers through the same access
profile and questions as the other harnesses. A command that runs inside the
sandbox is not asked about, so a deny rule does not see it; the sandbox is the
bound there.

### The `agy` settings

`agy` runs the user's own Google Antigravity CLI over the Agent Client Protocol.
A new home leaves it off; turn it on with `operad plugin enable agy`. operad
brings no Antigravity of its own: put `agy` on `PATH` (the client was read from
`1.5.30`) and run `agy login` once; operad uses your own Antigravity login. The
check `operad init` runs reads `agy --version` and `agy models` and reports the
version and login. An Antigravity that is too old or not signed in is not set
up: `operad doctor` says what to do, with the setup guide `agy` ships. A version
or sign-in answer that cannot be read is a failed check. Its settings are in
the `agy` section of `config.json`:

| Setting | Type | Default | What it does |
|---|---|---|---|
| `agy.model` | string | Antigravity's own | The model; the step's `--model` wins. A chat may pick from the models Antigravity lists. |
| `agy.effort` | `low`, `medium`, `high`, `xhigh` | Antigravity's own | The thinking level; the step's `--effort` wins. |
| `agy.command` | array of strings | `["agy"]` | The program and arguments that start agy. |
| `agy.wallTimeSecs` | number, 1 to 28500 | `3600` | The longest one run may take. |
| `agy.stallSecs` | number, 1 or more | `600` | How long a run may be silent while no tool call is open. |
| `agy.concurrency` | object, model name to integer | `{}` | The limit described above. |
| `agy.concurrency.<name>` | integer, 1 or more | none | How many runs of the model `<name>` may go at once. |

The step starts `agy acp --disable-telemetry` and never passes
`--dangerously-skip-permissions`. Antigravity stays in its own `default` mode,
where it asks before a command. Its file tools obey the temporary settings the
step prepares from the access profile: `denyPaths` becomes Antigravity's own
denies, `askPaths` write asks below `full`, and `readPaths` lifts a read deny for
its subtree while a write there still asks. The user's own deny and ask rules
stay in those settings and their allow rules do not, so a call they pre-approved
still reaches the profile. Because a lower level cannot be enforced through
those settings, `agy` carries only `full`. Its `command` is a list, as codex's
is, so the program and its arguments can be replaced without changing `PATH`.

### The `grok` settings

`grok` runs the user's own Grok Build CLI (`grok`) over the Agent Client
Protocol. A new home leaves it off; turn it on with `operad plugin enable grok`.
operad brings no Grok of its own: put `grok` on `PATH` (the client was read from
`2.0.21`) and run `grok login` once; operad uses your own Grok login. The check
`operad init` runs reads `grok --version` and `grok whoami` and reports the
version and login. A Grok that is too old or not signed in is not set up:
`operad doctor` says what to do, with the setup guide `grok` ships. A version or
sign-in answer that cannot be read is a failed check. Its settings are in the
`grok` section of `config.json`:

| Setting | Type | Default | What it does |
|---|---|---|---|
| `grok.model` | string | Grok's own | The model; the step's `--model` wins. A chat may pick from the models Grok lists. |
| `grok.effort` | `low`, `medium`, `high`, `xhigh` | Grok's own for the model | The reasoning effort; the step's `--effort` wins. A model that does not support one refuses the setting, and the step fails naming it. |
| `grok.command` | array of strings | `["grok"]` | The program and arguments that start grok. |
| `grok.wallTimeSecs` | number, 1 to 28500 | `3600` | The longest one run may take. |
| `grok.stallSecs` | number, 1 or more | `600` | How long a run may be silent while no tool call is open. |
| `grok.concurrency` | object, model name to integer | `{}` | The limit described above. |
| `grok.concurrency.<name>` | integer, 1 or more | none | How many runs of the model `<name>` may go at once. |

The step starts `grok --permission-mode default --no-memory --no-subagents
[--deny <rule>] agent --no-leader stdio` with `DISABLE_TELEMETRY=1` in its
environment, and never passes `--always-approve`, never sends `/always-approve`
and never sets the ACP `yoloMode`. `--permission-mode default` is Grok's ask
mode, and it keeps a person's own `[ui] permission_mode` from turning
always-approve on for the run. `--no-memory` and `--no-subagents` keep the run
from writing Grok's own memory notes or starting a child agent whose calls
would not reach the profile; telemetry has no flag and is turned off by its own
variable. Grok's hooks stay on: a hook can deny a call before any other check
but cannot allow one past the profile.

Grok asks before a write and before a command that is not one of its read-only
ones, but it also reads your own `allow` rules from `~/.claude` and `~/.grok`
(and the grants its own interface saved) before it asks, and a run cannot turn
those off; it also loads your own MCP servers, plugins, skills and instruction
files from `~/.grok` and `~/.claude`. It therefore carries only the `full` access level, and a profile with
`readOnly` or a lower level is refused at the step's start: a read-only working
directory asks about shell writes Grok runs without asking. At full, every deny
the profile has is a rule of the step's own, so your own allow rule cannot lift
it: a `denyPaths` entry becomes `Read`, `Edit` and `Grep` denies of that path
and below it, Grok applies a `Read` or `Edit` deny to the paths a shell command
touches, a `.git/config` or `.git/hooks` entry also denies `**/.git/config` and
`**/.git/hooks` at any depth, and every `denyCommands` entry becomes a `Bash`
deny. A `readPaths` entry lifts the read deny of its own subtree while a write
there still asks, which the profile answers at the request. A chat that lowers
its level below full while a reply runs stops that reply, with the reason
`access`: grok runs some calls without asking, so a level it was not started
with cannot be held.

Grok's web search and fetch, and its built-in X tools (`x_search`,
`x_keyword_search`, `x_semantic_search`, `x_user_search`, `x_thread_fetch`), are
read-only network tools: they are allowed because they name no path and
searching X is what the owner uses Grok for. Only those built-in names are: an
MCP tool is judged like any other, a person's own server called `X` included; at
`full` an unlisted MCP tool is allowed (ADR 0025), so a tool of it that writes
(`X__create_posts`) runs like any other unlisted MCP tool and your `allowMcp`
list does not refuse it. Operad's own MCP tools run
without a question, as in every harness. The access
profile has no network field, so no profile refuses one while the run keeps
Grok's web tools on.

Grok cancels its turn when a call is refused (`PermissionRejected`), so the
step ends `failed` with the reason `refused` and a message naming the call, and
the log carries the refusal: a reply that stopped because a call was refused
says so. Its `command` is a list, as codex's is, so the program and its
arguments can be replaced without changing `PATH`.

### The `pi` settings

`pi` runs the pi coding agent. A new home enables it. With no `pi` command on
`PATH`, operad installs its own pi, whatever other agents you have. With no
`claude` either, `operad init` (and `operad` with no command) installs it at
once. With a `claude`, `operad serve` installs it once it is serving and
reloads, so your first start does not wait. A home where you turned `pi` off
stays that way and downloads nothing. Where an install of operad's own pi was
made or failed, `operad init` brings it to the version this operad pins (or
tries again); with a `claude`, `operad` with no command leaves that to
`operad serve`.

**Install pi.** operad uses the pi you installed when `pi` is on `PATH`, with
bun (`bun add -g @earendil-works/pi-coding-agent`) or npm
(`npm i -g @earendil-works/pi-coding-agent`). When there is none, operad
installs `@earendil-works/pi-coding-agent` `1.7.0` into the home's plugin
project as above; that needs the network once. A failed download says why
(`operad serve` writes it to pi's install log) and does not stop `operad init`
or `serve`; the next start tries again, and so does `operad plugin enable pi`.
The same holds for an install that waited too long for another one in the home,
or that ended without the library there whole. A
fault on your machine, such as a `plugins/package.json` that is not valid or a
refused permission, does fail `operad init`. The oldest pi it
accepts is `1.5.0`. With neither a `pi` on `PATH` nor the one operad installed
in the home, `pi` is not set up: it is not offered as an agent, and
`operad doctor` says that operad installs it when it starts, or to turn the
`pi` plugin on again. When your pi is older, it is not set up either, and
`operad doctor` names both versions. To use another pi, set `command` in the
`pi` section of `config.json` to its path. A `pi` that is a shell wrapper script
is refused with its path; point `command` at the package's bin instead
(`.../@earendil-works/pi-coding-agent/dist/bundle/cli.js`).

**Log in to pi.** For your ChatGPT plan, run pi's own login,
`pi auth login openai-codex`; operad does not run that login. When `pi` is not on
your `PATH`, run the same command with the full path of the pi operad installed
(the login question gives it, and `operad pending` prints it on a line of its
own, as do the terminal UI, Telegram and the MCP `pending` tool). With `serve` running, `operad bot login <bot>` waits for that question, at
most 30 seconds, and prints the command the same way. operad picks the login up
once it is done, with no restart of `serve`. For an API key, answer operad's login
question, or run `pi` and type `/login`. The question lists Anthropic, OpenAI,
Google and OpenRouter first, then the other providers by name. The key question
links to the page where the provider's key is made, when operad knows it. The
provider bills an API key separately from a Claude or ChatGPT subscription; a
subscription or plan token, such as GitHub Copilot's, uses that plan instead. You
have five minutes to choose a provider and ten from when the key question opens
(`ask.graceSecs` in `config.json` can shorten both). A login that fails leaves the
bot's Log in item in Pending; the reason is in the bot's history, and a client
reads it as `lastRun.reason` of `GET /v1/objects/bot:<name>`. pi may save a key
without trying it, so a wrong key can show only in the first reply. operad uses your own pi login, the credentials file
`~/.pi/agent/auth.json` (`authPath` names another file). operad never reads the
file; it hands the path to pi. pi and operad may refresh the same login at once; pi
locks the file for that.

**Which model.** The model is pi's own default, the one `pi` starts with for you,
unless the `model` setting (`provider/id`) names one. `thinkingLevel` works the
same way. pi's custom models are in `~/.pi/agent/models.json` (`modelsPath`).

**Where the sessions are.** Session files are in `~/.operad/harness/pi/sessions`,
apart from your own pi sessions, so `pi --continue` does not see them.

| Setting | Type | Default | What it does |
|---|---|---|---|
| `pi.model` | string `provider/id` | pi's own default | The model; the step's `--model` wins. |
| `pi.models` | list of `provider/id` | every model `pi --list-models` prints | The models a chat may pick. |
| `pi.thinkingLevel` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` | pi's own default | The reasoning level; the step's `--thinking` wins. |
| `pi.command` | string | `pi` | A command name on `PATH` or a path; it must lead into an installed `@earendil-works/pi-coding-agent` of `1.5.0` or newer. The default `pi` uses the copy on `PATH`, else the one operad installed in the home. |
| `pi.authPath` | string | `~/.pi/agent/auth.json` | pi's credentials file. |
| `pi.modelsPath` | string | `~/.pi/agent/models.json` | pi's custom models file. |
| `pi.wallTimeSecs` | number, 1 to 28500 | `3600` | The longest one run may take. |
| `pi.stallSecs` | number, 1 or more | `600` | How long a run may print nothing while no tool call is open. |
| `pi.bashTimeoutSecs` | integer, 1 or more | `1800` | The longest one bash call may run; see [Long commands under pi](#long-commands-under-pi). |
| `pi.concurrency` | object, model name to integer | `{}` | The limit described above. |

**Switch the worker and the reviewer.** In `.operad/dev.json` set `use` of a
worker (or of `reviewer`) to `pi/agent`. pi reads only `--model <provider/id>` and
`--thinking <level>` from `args`, and a flag there wins over the setting of the
same meaning. Any other entry fails the step with `invalid_args`. For example,
the worker on one model and the reviewer on another:

```json
{
  "worker":   { "use": "pi/agent", "args": ["--model", "opencode-go/deepseek-v4.1-flash"] },
  "reviewer": { "use": "pi/agent", "args": ["--model", "openai-codex/gpt-5.6-terra", "--thinking", "medium"] }
}
```

`reviewer.fallback.args` and `reviewer.firstArgs` follow the same rules when their
harness is pi.

**Switch back.** Put `use` back to the step it named before, with that step's
`args`. You do not need to disable `pi`; `operad plugin disable pi` removes it.

The step's results and the model-error rules are in
[the pi reference](../../packages/harness/pi/REFERENCE.md).

### The `claude` settings

`claude` runs `claude`, Anthropic's coding agent. A new home
enables it only when `claude` is found. Installed later, a running
`operad serve` enables it by itself, unless `config.json` already names it;
`operad plugin enable claude` does the same by hand.

Outside a workspace checkout, enabling installs `@operad-io/harness-claude` and
the Agent SDK client it needs into a Bun project under `~/.operad/plugins`,
skipping the SDK's optional platform packages; `operad init` does this when it
creates a home with `claude` enabled. It does not install `claude` itself. The
first enable needs network access to the npm registry. When the package is not
installed, `operad plugin check claude` names the command that installs it.

**Install claude and log in.** operad does not bring its own claude: it uses the
one you installed (see https://code.claude.com), so a `claude` command must be on
`PATH`. Run `claude` once and log in. operad uses your own login and passes no
credential of its own. The check `operad init` runs asks `claude --version` and
`claude auth status` and reports the claude version, the Agent SDK version and
the login kind (such as `claude.ai (max)`). With no `claude`, a claude older
than `2.1.319` or one not logged in, `claude` is not set up: `operad doctor`
says what to do. The check fails when a `command` you set leads to no claude, or claude's
version or login answer cannot be read. The SDK version is only reported. To use another claude, set `command`
in the `claude` section of `config.json` to its path.

**A machine without a browser.** Run `claude setup-token` on a machine where you
can sign in; it prints a token that stands for your claude subscription and lasts
a year. On the machine without a browser, put it in the environment of
`operad serve` as `CLAUDE_CODE_OAUTH_TOKEN`. operad hands the whole environment to
claude unchanged and never reads, logs or stores the token. Treat it like a
password and keep it out of `config.json`.

**Whose subscription.** operad runs your own tools on your own machine with your
own claude login. Anthropic does not let a product offer claude.ai login or its
rate limits to other people unless it has approved that, so a copy of operad that
is shipped to others would not offer claude.ai login; it would use an API key.

**Which credential is billed.** claude uses an `ANTHROPIC_API_KEY` found in the
environment before it uses your subscription login. Because operad hands the whole
environment to claude, an `ANTHROPIC_API_KEY` set in the environment of
`operad serve` makes claude bill that key and not the subscription. To check which
one a run used, read the `session` line at the start of the step's log:
`apiKeySource` is `none` for the subscription login and `ANTHROPIC_API_KEY` when
that variable is set (the other values name other key sources). `operad plugin
check` reports the login kind too; run it in the same environment as
`operad serve`. The cost a step records is `estimated` for a subscription login
(the price of the tokens at API rates, not what you are charged) and `exact` for a
key.

**Which model.** The model is claude's own default unless the `model` setting or
the step's `--model` names one (a name claude takes, such as `opus` or `sonnet`).

**Settings, arguments and the environment.** These are the inputs of the `claude`
section of `config.json`, of the step's `args` and of the environment. The full
tables are in [the claude reference](../../packages/harness/claude/REFERENCE.md).

| Input | Type | Default | Values |
|---|---|---|---|
| `command` (setting) | string | `claude` | a command name on `PATH` or a path |
| `model` (setting) | string | unset: claude's default | a model name claude takes |
| `effort` (setting) | string | unset: claude's default | `low`, `medium`, `high`, `xhigh`, `max` |
| `maxTurns` (setting) | integer | unset: no limit | 1 or more |
| `budgetUsd` (setting) | number | unset: no limit | 0.01 or more, in US dollars; for API-key logins |
| `bashTimeoutSecs` (setting) | integer | `1800` | 1 or more; the longest one Bash call may run, in seconds; nothing runs in the background |
| `wallTimeSecs` (setting) | number | `3600` | 1 to 28500; the longest one run may take |
| `stallSecs` (setting) | number | `600` | 1 or more; how long a run may print nothing while no tool call is open |
| `concurrency` (setting) | object | `{}` | model name to a count of 1 or more |
| `--model <name>` (arg) | string | the `model` setting | wins over the setting |
| `--effort <level>` (arg) | string | the `effort` setting | `low`, `medium`, `high`, `xhigh`, `max`; wins over the setting |
| `CLAUDE_CODE_OAUTH_TOKEN` (environment) | string | unset | the token `claude setup-token` prints |
| `ANTHROPIC_API_KEY` (environment) | string | unset | an API key; when set, claude bills it |

**Where the sessions are.** claude keeps its session files in
`~/.claude/projects/`, under a folder named for the working directory, so they are
the same files your own `claude` uses. The `sessionId` a step records is the
session's id; `claude --resume <id>`, run in the same working directory, continues
that session by hand.

**What claude is told.** In a repository chat, a task or a review, claude runs
without your settings, hooks, plugins, skills or `CLAUDE.md` files and without
its automatic memory. The access profile (`denyPaths`, `denyCommands` and
one-time permissions) is applied to its tool calls, and a call that
`askCommands` matches asks a person first. A bot can set `useOwnSettings` on
(see [Chats and bots](chats-and-bots.md#using-your-own-agent-settings)); its
claude then reads your own settings, `CLAUDE.md` files, memory, skills, commands,
subagents, plugins and MCP servers, while the bot's access profile is still
judged first and telemetry, error reporting and background tasks stay off.

**Switch the worker and the reviewer.** In `.operad/dev.json` set `use` of a
worker (or of `reviewer`) to `claude/agent`. claude reads only `--model <name>` and
`--effort <level>` from `args`; any other entry fails the step with
`invalid_args`. For example:

```json
{
  "worker":   { "use": "claude/agent", "args": ["--model", "sonnet"] },
  "reviewer": { "use": "claude/agent", "args": ["--model", "opus", "--effort", "medium"] }
}
```

**Switch back.** Put `use` back to the step it named before, with that step's
`args`. You do not need to disable `claude`; `operad plugin disable claude` removes it.

### Long commands under claude

`claude` runs each step as one foreground turn. Nothing moves to the
background, and the tools that only wait for background work are off, so a long
command such as the gate runs to its end inside the turn. The setting
`bashTimeoutSecs` (integer, 1 or more, default `1800`) is the longest one Bash
call may run, in seconds. If claude nevertheless starts a second session after it
gave its result, the step ends `failed` with a message that says so.

### Long commands under pi

`pi` gives each call of pi's bash tool a time limit, so a command that
never ends (a read from a FIFO nobody writes to) cannot hold a run until its
wall time. The setting `bashTimeoutSecs` (integer, 1 or more, default `1800`) is
the longest one bash call may run, in seconds. It is both the default and the
maximum: a call the model gives no timeout runs under it, and a timeout the model
asks for above it is brought down to it. When a call reaches the limit, pi stops
the command and its children and the model gets an error that says the command
timed out; the run goes on, so the model can try something else. A value that is
not an integer of 1 or more (0, a negative number, a string) is refused when the
plugin loads, with the field path. The setting is read when a step starts, so a
change takes effect with the next agent step.

The default is 1800 s (30 minutes), the same as `claude`, because a gate
such as `bash scripts/verify.sh` (install, type-check and the whole test suite)
runs in the foreground inside one call and must not be cut short. A project whose
gate is faster can set a lower value to catch a stuck command sooner.

`stallSecs` is unchanged: it measures silence while no tool call is open, and an
open tool call is not a stall (see `packages/harness/pi/REFERENCE.md`). The time limit
above is what bounds a single tool call.

### The agent's shell and the user's aliases

An alias or function from the user's own shell setup, such as `ls` defined as
`eza --git --hyperlink`, must not change what a command in an agent run does.

- `pi`: pi runs each command as `bash -c` (a non-interactive shell with
  no rc files, so no aliases or functions). The worker also removes `BASH_ENV`
  and `ENV` from its environment, the two variables that make a non-interactive
  shell read a file.
- `claude`: claude's Bash tool sources a snapshot of the user's
  `~/.zshrc` or `~/.bashrc` before each command, and claude has no
  supported switch (environment variable or setting) that turns the snapshot
  off. `CLAUDE_CODE_SHELL` only picks which of zsh and bash is used; the
  snapshot is read from the home directory. operad does not work around this: a
  user whose rc file defines an alias that hangs (or changes the output of) a
  common command should guard it there, for example `[[ -o interactive ]]`
  around the alias, or define it only in a file that agents do not read. The
  `bashTimeoutSecs` limit above still stops a hung command after its time.

## Sharing agents between flows: the `pool` plugin

### Why the pool plugin exists

Agent runs cost an account, not a repository: one Claude or Codex login serves every repository on the machine. Two repositories that each allow three Claude runs at once leave nothing that limits the total, and the per-model `concurrency` of a harness (see [Limiting runs of one model](#limiting-runs-of-one-model)) limits a model, not how many runs of one harness the machine has. The `pool` plugin gives each repository and flow a set of named workers and gives the home one cap for each harness. It does not count runs that call a harness step directly, and it is on in a new home; a home made before needs `operad plugin enable pool`.

### How the pool plugin works

1. The home sets `settings.harnesses`, the most runs one harness may have at once across all repositories and flows.
2. A flow's settings define `workers` (a harness step, its `args` and a `count`) and may group them into `pools`; a flow that uses `pool/agent` (the `dev` flow does) calls it for each agent run.
3. The caller passes the pool's workers in order and a key, `<repository>/<pool>`, under which the flow's counts are kept.
4. `pool/agent` takes the first worker whose own `count` under that key and whose harness cap in the home both have room.
5. The places are kept in one file under the home, `pool/places.json`, changed under a lock file, so every thread and process of the home sees the same counts.
6. When no worker has room, the step waits and sends `pool.waiting` once for each reason: the flow's counts are full, or a harness's home cap is full.
7. It runs the worker's harness step with the params and the worker's `args`, `wallTimeSecs` and `stallSecs`.
8. It returns the harness result unchanged, with `worker` and `harness` added to `data`.
9. When the model is unavailable or its usage limit is reached, or the harness process cannot be started (it ended `failed` with reason `missing` or `spawn`), and the worker has a `fallback`, it runs that worker once. A timeout never falls back, and neither does a step that throws.

The reference for each part follows.

### Home: `settings.harnesses`

```json
{
  "plugins": {
    "pool": {
      "module": "@operad-io/pool",
      "settings": { "harnesses": { "pi": 2, "claude": 1 } }
    }
  }
}
```

| Setting | Type | Default | What it does |
|---|---|---|---|
| `harnesses` | object, harness plugin name to integer | `{}` | How many runs through `pool/agent` may go at once in this home for that harness, across all repositories and flows. A run of `claude/agent` counts under `claude`. Each count must be an integer of 1 or more; `0`, a string or a fraction refuses the plugin when `config.json` loads, and the log names `settings.harnesses`. A harness that is not listed has no cap. |

A change takes effect with the next `pool/agent` step that starts; steps already
going keep their place. Only runs that go through `pool/agent` count: a flow
that calls a harness step directly does not, and the per-model `concurrency`
limit of the harness still applies to every run.

### A flow: `workers` and `pools`

A flow's settings, at every level it can be set, may define workers and group
them into pools. These are the fields; the parser behind them is shared, so
every flow refuses the same mistakes in the same words.

| Field | Type | Default | What it does |
|---|---|---|---|
| `workers` | object, worker name to worker | required | The ways this flow can run an agent. At least one worker. |
| `pools` | object, pool name to list of worker names | one pool named `default` with every worker in the order written | Groups of workers a step picks from. Each list is non-empty and names only workers of `workers`. |

A worker has these fields; any other field is refused.

| Field | Type | Default | What it does |
|---|---|---|---|
| `use` | string | required | The harness step to run, as `<plugin>/<step>`, such as `claude/agent`. |
| `args` | array of strings | `[]` | The arguments given to that step, such as `["--model", "sonnet"]`. |
| `count` | integer, 1 or more | `1` | How many runs of this worker may go at once for this flow. |
| `wallTimeSecs` | number, above 0 | unset: the harness's own limit, `3600` seconds by default | The wall-time limit passed to the harness step. |
| `stallSecs` | number, above 0 | unset: the harness's own limit, `600` seconds by default | The stall limit passed to the harness step. |
| `reworkWaitSecs` | number, above 0 | `300` | How long a rework waits for this worker before another worker of the pool may take the work. |
| `fallback` | string | unset | Another worker of `workers` to run once when this worker's model is unavailable. |

Two workers may use the same harness with different arguments (`pi-flash` and
`pi-pro`); together they count against that harness's home cap.

Each refusal names the path of the bad value, for example
`workers.claude.fallback`:

- `workers` or `pools` is not an object, `workers` is empty, `pools` is empty.
- A worker is not an object, has a field not in the table, a `use` that is not
  `<plugin>/<step>`, `args` that is not a list of strings, a `count` that is not
  an integer of 1 or more, or a `wallTimeSecs`, `stallSecs` or `reworkWaitSecs`
  that is not above 0.
- A pool is not a non-empty list, or names a worker that `workers` does not have
  (`pools.default[1]`).
- A `fallback` names an unknown worker, the worker itself, a worker that has a
  `fallback` of its own (a chain is one step; two workers that name each other
  are a cycle), or is not a string.

### The step `pool/agent`

Its params are `prompt`, `cwd`, `prefix` (the key for the flow's counts; the
caller passes `<repository>/<pool>`), `workers` (the pool's definitions in
order, each with its `name`), optionally `fallbacks` (workers outside the pool
that a member's `fallback` names) and `worker` (a worker the caller requires,
such as the one that did the first attempt), plus anything the harness step takes.

1. It picks the first worker in order whose own count under `prefix` has room
   and whose harness has room under `settings.harnesses`. With `worker` set only
   that worker may run; a name not in `workers` ends the step `failed` with
   `data.reason` `unknown_worker`. With `reworkWaitSecs` set too, the wait for
   that worker is bounded: after those seconds the whole pool may take the work.
2. When none has room it waits, without an error, until a run ends. It sends
   the event `pool.waiting` once for each reason: `data.full` is `flow` when the
   flow's counts are full and `home` when a harness's home cap is full. While the
   bounded wait for `worker` runs, `data.waitFor` names it and `data.waitForSecs`
   says how long the wait is; after that the event names the pool's workers. A
   stopped step leaves the line and ends `interrupted`.
3. It runs the worker's `use` with the params, the worker's `args`,
   `wallTimeSecs` and `stallSecs`, and returns the result unchanged, adding to
   `data`: `worker`, `harness` and, after a fallback, `fallbackFrom` (the worker
   that failed). A `waiting` result keeps its question; a later answer
   continues the same worker with `resumeSession` and `askAnswer`.
4. When the result's `data.modelError.kind` is `unavailable` or `usage_limit`,
   or the harness process cannot start (the step ended `failed` with
   `data.reason` `missing` or `spawn`), and the worker has a `fallback`, it runs
   that worker once, after giving back the first worker's places and waiting for
   the fallback's own room. A timeout (wall time or stall) never falls back, and
   neither does a step that throws: it fails the work as it would without a
   fallback. The fallback's own failure is returned as it is.

Where the counts live: every step runs in its own worker thread, so the places
are kept in one file under the home, `pool/places.json`, changed under a lock
file. Steps in any thread or process of the home see the same counts. A place
records the process that holds it; when that process is gone (a crashed serve)
the place is dropped the next time a `pool/agent` step looks.

## `dev.json`: workers and pools

The `dev` plugin's work step runs every task through `pool/agent`, so `dev`
needs the `pool` plugin enabled. A new home has both on; in a home made earlier,
`operad plugin enable dev` turns on `pool` and `shell` with `dev` and says which it turned on. The repository
chooses its workers in `<repository>/.operad/dev.json`; `dev` reads that file in
the registered repository's main clone, never the copy in a task's worktree,
which carries whatever the task's branch had when it started.

| Field | Type | What it does |
|---|---|---|
| `workers` | object | The repository's workers. Same fields as in [A flow: `workers` and `pools`](#a-flow-workers-and-pools); that table is the one place the worker fields, defaults and refusals are listed. |
| `pools` | object | Pool groups. A pool is a list of worker names, or an object `{ "workers": [...], "concurrency": n }`. A code stage takes its workers from the pool its `pool` field names; with none it uses `default`, so a `pools` setting must define `default`. Without `pools`, `default` holds every worker in the order written. |
| `concurrency` | integer, 1 or more | An extra cap on running tasks; see below. |

<!-- schema: dev.schema.json -->
```json
{
  "name": "operad",
  "remote": "origin",
  "mainBranch": "main",
  "concurrency": 2,
  "workers": {
    "claude": { "use": "claude/agent", "args": ["--model", "sonnet"], "fallback": "pi" },
    "pi": { "use": "pi/agent", "args": ["--model", "opencode-go/deepseek-v4.1-flash"] }
  },
  "pools": { "default": ["claude", "pi"] },
  "gate": { "commands": ["bash scripts/verify.sh"], "commandTimeoutSecs": 1800 },
  "check": { "rerun": 1, "flakyTask": 2 },
  "reviewer": { "use": "claude/agent", "fixLevel": "major" },
  "integration": { "style": "merge", "batch": 1 },
  "maxAutoRework": 2,
  "autoDefault": "run"
}
```

Errors in `workers` and `pools` name the field path, such as
`workers.claude.fallback` or `pools.default[1]`.

**The old `worker` form.** `worker` (`use`, `args`, `wallTimeSecs`,
`stallSecs`) still works and means one worker named after its harness plugin
(`claude` for `claude/agent`), with `count` equal to
`concurrency`, alone in the pool `default`. Its runs count under the home cap of
its harness like any worker's. A file that has both `worker` and `workers`, or
`pools` without `workers`, is refused when it is read.

**How many tasks run at once.** Each pool has its own cap: the sum of the
`count` of its workers, or its `concurrency` when that is smaller. A task counts
against the pool of the flow it runs: its first `code` stage's `pool`, or
`default`. A full code pool does not stop a task of a flow that uses another
pool from starting, and the other way round. When the file sets `concurrency`
it caps all pools together and never raises one pool's cap. A plan's own
`concurrency` still applies on top of this. A task past a cap waits for a free
place, and its row says which pool is full when the repository has more than
one (`waiting for the image pool's slot (T-0007)`); one past a worker's own
`count` or the home cap waits in `pool/agent`. When the workers are the limit
while `concurrency` would allow more, the row and `operad pending` say so with
the worker count (`waiting for the default pool's slot (worker count 1; T-0001)`).

A worker listed in two pools has one `count`: its places are shared by both pools. A task keeps counting against the pool of the flow it started with, even if `dev.json` changes while it runs.

A pool whose workers have no `fallback` never hands its work to a worker of
another pool: when the model is unavailable, the work waits the model's
`retry_after_secs` from the time the model reported it when it gave one, else
`dev.reviewer.retrySecs` (the one wait setting, shared with the review; see
[When the reviewer is unavailable](#when-the-reviewer-is-unavailable)), and after the
allowed waits it goes to a person. A usage limit, or a retry-after longer than
half an hour, goes to a person at once, with the model's message and the time it
resets. Choose a task's flow with `task add --flow <name>` (the `command` tool
of MCP passes it like the CLI) or `task update <id> --flow <name>`; the update
is refused once the task has started its first attempt.

**Which worker.** The work step passes the stage's pool (`default` unless the
stage names another) and the key `<repository>/<pool>` to `pool/agent`. The attempt records the `worker` that
ran (after a fallback, the fallback worker, with `fallbackFrom` naming the one
that failed), and the work result says `work: claude` or
`work: pi (fallback from claude)`. After a rework or a reject, the next work
attempt asks for the worker of the attempt before, so it resumes that worker's
session when the harness can. When that worker is busy, the work waits for it
for its `reworkWaitSecs` (`300` seconds by default), and the row and step log
say how long: `waiting for worker pi for 300 seconds: held by T-0205`. If it
frees in time the work continues its session. When the wait is over, any free
worker in the stage's pool may take it, and the result says that worker did not
free in time: `work: claude; pi did not free in time`. If the worker is no
longer in the stage's pool the pool picks any worker with room at once and the
result says `work: pi; claude is no longer in the pool`.

### One integration at a time

Tasks of one repository integrate one at a time, in the order their merges were
chosen. A task that waits for its turn shows `waiting to integrate: T-0025 is
integrating` in `operad running` and in its step log; it holds no check place and
waits without a time limit. A turn is given back when the integration ends in
any way, including when its process dies.

`integration.batch` in `dev.json` (default `1`, one at a time) lets a turn merge
the tasks queued behind it: up to that many verified commits go onto main in
queue order as one candidate, the key commands run once, and one push lands
them. Each task keeps its own merge commit and its history says `integrated in a
batch with <tasks>`. A conflict between them or a failing key command falls back
to one by one, so only the task at fault goes back to its worker.

### When `dev.json` is not valid

A repository's `dev.json` is read again by every step and every scheduler pass.
When the file stops being valid (a typo, or a shape the running `serve` does
not know yet, such as after a merge changed what `dev.json` may hold):

- The last valid settings of that repository stay in force. Running steps finish
  with them, the next step of a run reads them too, and the scheduler keeps
  starting and repairing tasks in that repository. A `serve` or a step that
  starts while the file is invalid reads the copy of the last valid settings
  kept in `$OPERAD_HOME/dev/settings/`. Another repository is not affected.
- `serve` writes one line to its log, `dev: repository "<name>": <reason>`, each
  time the file changes to a different invalid state, never once per pass.
- `operad pending` and `GET /v1/pending` show one item for the repository (its id
  is `dev:settings:<name>`, it has no actions): `the repository settings are not
  valid: <reason>; the last valid settings are in use`. The item disappears when
  the file is valid again, and the next breakage is logged again.
- A repository that never had valid settings has nothing to fall back on: the
  item says so and no task starts in it until the file is fixed. Its running
  steps are not touched either.

### When a merge changes the code `serve` runs

The main clone follows a merge when it can (a fast-forward on a clean clone), but
a `serve` that is already running keeps the code it loaded until it reloads. That
is the kernel's own watch, not `dev`: see Changed code in the command line
guide. When the code on disk differs from what `serve` runs and it has not taken
it up, `operad pending` shows `serve runs older code than the files on disk`,
whichever plugin or repository the change came from.

`dev` also needs the plugins its steps run through. When the home does not load
`pool`, `operad pending` shows `plugin pool is not loaded and dev runs its
workers through it: run `operad plugin enable pool` and restart serve; until
then no new work starts`, and ready tasks stay ready instead of failing. The
item goes away once `pool` is loaded.

### What the views say about the worker

- `operad list task` and the first lines of `operad show` end the row's note
  with the worker of the task's last attempt, name only. A name longer than 16
  characters is cut with `…`; Metrics has the whole name.
- `operad history` has the work line above: `work: claude` or
  `work: pi (fallback from claude)`.
- A task that has been reviewed has a Review section: the newest round first (result, the fix level from dev.json, the reviewer agent and model, the findings by severity and what the reviewer checked), earlier rounds on further pages. A tool call the access profile stopped shows in the Log as `blocked by the access profile: <rule>`; it is a guard, not a failure.
- The task's Metrics section adds a table under the attempts, one row per
  worker, summed over the attempts that worker ran: attempts, cost, time and
  first pass (attempts whose first review round passed, out of the attempts
  reviewed).
- A task from before pools has no worker: the row shows none and Metrics has no
  worker table. `dev` has no repository-level metrics, so there is nothing to
  split there.

```
$ operad list task
T-0044-views   Worker views   running   $0.35  pi
$ operad show T-0044-views --section metrics
| worker | attempts | cost | time | first pass |
| --- | --- | --- | --- | --- |
| claude | 2 | $0.30 | 4m10s | 1/2 |
| pi | 1 | $0.05 | 1m02s | 0/1 |
```

## Usage and end results

Every agent step records what the run used in one field of its data, `usage`,
and ends with one of a fixed list of results. Cost, metrics and budgets read
this one form, whichever harness ran.

`usage` has these fields:

| Field | Type | Meaning |
|---|---|---|
| `harness` | string | The harness plugin that ran, such as `pi`. |
| `model` | string or `null` | The model as `provider/id` when the step named it; `null` when it did not. |
| `tokens.input` | integer, 0 or more | Input tokens. |
| `tokens.output` | integer, 0 or more | Output tokens. |
| `tokens.cacheread` | integer, 0 or more | Tokens read from the provider's cache. |
| `tokens.cachewrite` | integer, 0 or more | Tokens written to the provider's cache. |
| `costMicros` | integer, 0 or more, or `null` | The cost in millionths of a dollar. `null` means the cost is unknown; `0` means the run was free. |
| `costQuality` | `exact`, `estimated`, `incomplete` or `null` | How far to trust `costMicros`. `exact` is the price the provider billed; `estimated` was worked out from a price list; `incomplete` priced only part of the run (some message had no price), so the real cost is higher. `null` exactly when `costMicros` is `null`. |

A count the harness does not report is `0`. Records written before this field
existed keep their old fields (`usage` with `input`, `output`, `cache_read` and
`cache_write`, and `cost` with `micros`, `incomplete` and `estimated`); they are
still read, and nothing writes them any more. A `usage` that is not in the
standard shape is ignored and the run's log gets one line naming the run and the
field.

`dev` shows a cost's quality as a symbol in a task's row and in its metrics:
`$0.31` is exact, `~$0.31` is estimated and `≥$0.31` is incomplete (at least
that much).

A plan's row note reads `1/8 · ~$4.20 · P2 // 2`: merged tasks over tasks
(cancelled ones are not counted), the total cost of the plan's tasks at the
weakest quality among them (left out while no task has a cost), the priority,
and after `//` how many of the plan's tasks may run at once. The plan's badge
carries its auto level. A task's note reads `$0.31 · claude · area: app-core`: the cost
(`$0.00` before there is one), the worker, the area (or `waiting for area
app-core (T-0023-action-numbers)`), and last a refused push's message. A
repository's note reads `1 plan · 4 tasks open` (`0 plans · 0 tasks open` when none are).

A step ends with one of these results:

| Result | Meaning |
|---|---|
| `done` | The work finished. |
| `nothing` | There was nothing to do. |
| `failed` | The step could not do its work. |
| `needs_decision` | The step needs a person to choose. |
| `waiting` | The step stopped to wait, and will continue. |
| `interrupted` | The step was stopped before it finished. |

The end results apply to plugins of the `harness` kind: they run an agent, and
a flow reads any agent the same way. `operad plugin check` refuses a harness
step that declares another name and names it. The agent steps of
`pi`, `claude`, `codex`, `agy` and `grok` declare `done`, `failed`, `interrupted`
and, when the harness can resume a question, `waiting`.
Plugins of other kinds name their own results. `shell` is a `stage`, not a
harness: its steps run a command or a check and give a verdict, so they end in
`pass` and `fail` (and `ready` or `waiting` for a check), and the end results
do not apply to them.
