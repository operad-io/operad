# @operad-io/harness-claude

The claude harness. `src/worker.ts` is the child program: it runs one prompt
through the Agent SDK, which starts your own `claude` command. It reads one
JSON object from stdin and writes one JSON object per line to stdout. The last
line is the `Result`. Decisions: ADR 0024 D2 to D8.

Run it as `bun packages/harness/claude/src/worker.ts`. stderr is free text for
humans and is never parsed.

operad bundles no claude. The root `package.json` replaces the eight
platform packages of the SDK with empty ones
(ADR 0024 D2), and the worker finds
`claude` on `PATH` (or at the `command` it is given) and resolves its real path.
The login is the one `claude` already has; the worker passes no credential. A
`CLAUDE_CODE_OAUTH_TOKEN` in the environment (from `claude setup-token`) reaches
`claude` unchanged, and nothing is logged from the environment.

By default `claude` runs with `settingSources: []`, `permissionMode: 'default'`,
`permissionPrompts: 'host'`, the `claude_code` system prompt preset with nothing
appended and the SDK's default tools. A user message whose text begins with `/`
is sent with `client_composed: true`, so a leading `/` reaches the model as text
and never dispatches one of claude's own commands; every other prompt is sent as
before, so claude's own turn-start context still loads. `canUseTool` is the only
permission surface. The SDK's `skills` option only filters skills claude already
discovered, so the skill directories the step gives are mounted as one local
plugin under the worker's own temporary directory; its `skills` filter names
only that plugin's skills, and the directory is removed when the worker ends (a
kept worker keeps it until it is no longer kept). No
user or project skill from `~/.claude/skills` or `.agents/skills` loads.

A bot may turn on `useOwnSettings` (ADR 0030 D9). Then the worker passes
`settingSources: ['user', 'project', 'local']` and leaves
`CLAUDE_CODE_DISABLE_AUTO_MEMORY` and `CLAUDE_CODE_DISABLE_CLAUDE_MDS` out, so the
owner's settings, instruction files, memory, skills, commands, subagents, plugins
and MCP servers load. `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` and
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` stay `1`, the disallowed tools stay
disallowed, and the bot's access profile is judged in `PreToolUse` before a user
allow rule. When the step gives skills, the SDK's `skills` filter is `all`, so
the owner's skills and the mounted operad plugin's skills both load; a name both
sides define is operad's.

By default these names are set in its environment: `CLAUDE_CODE_DISABLE_AUTO_MEMORY`,
`CLAUDE_CODE_DISABLE_CLAUDE_MDS`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`
(all `1`), and `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, so no command moves to the
background. A run is one foreground turn: the tools that only schedule or wait for
work outside the turn (`Monitor`, `ScheduleWakeup`, `CronCreate`, `CronDelete`,
`CronList`, `TaskStop`) are in `disallowedTools`, and `BASH_DEFAULT_TIMEOUT_MS` and
`BASH_MAX_TIMEOUT_MS` are set from `bashTimeoutSecs` so a gate (a full test run)
finishes in the foreground instead of after claude's default 120 s. claude's Bash tool sources a snapshot of the user's `~/.zshrc` or `~/.bashrc`, so the user's aliases apply; claude has no supported switch to turn that off, and operad does not work around it (see "The agent's shell and the user's aliases" in the manual). If claude
starts a second session after its result (a second `system/init`), the worker
stops, logs it and ends `failed` with reason `model_error` and a message that says
so; the first result's usage and session id are kept. Auto compaction and tool search are left on: a long run needs
compaction.

## Models

The plugin lists the aliases `opus`, `sonnet`, `haiku`, `opus[1m]` and
`sonnet[1m]`, then each full model id (`claude-...`) claude's own list offers.
Each is described with the provider `Anthropic` and the name of the model it
stands for today, such as `Claude Opus 5.5` or `Claude Sonnet 5.5 · 1M context`.

`models-probe.ts` asks the `claude` of the `command` setting through the Agent
SDK's `supportedModels()`, with no prompt, so no model is called. The name is
spelled from the row's `resolvedModel`; a 1M alias claude does not list takes it
from the row of the model it widens. The probe keeps the answer in
`<home>/harness/claude/model-list.json`, so a later process lists it at once. A
list that is missing, older than ten minutes or asked of another command starts
the probe in the background, and a command that only reads the list does not wait
for it. A failed ask leaves the file; the same process asks again after a minute.
While no list is kept, the aliases carry the names of a table in `models.ts`,
which also names an alias claude's list says nothing of. A reply waits for the
probe only while no list is kept, before it refuses a stored model.

## stdin

One JSON object, then EOF (the step may keep stdin open for `grant_ack` lines).
`test/heavy/protocol.test.ts` checks the program against this table. A field not in
the table is refused, not ignored.

| field | type | required | meaning |
|---|---|---|---|
| `prompt` | string, non-empty | yes | the text sent to the model |
| `cwd` | string, non-empty | yes | working directory of the agent |
| `command` | string, non-empty | no | the claude command, a name on PATH or a path; absent means `claude` |
| `resumeSession` | string, a UUID | no | a `sessionId` from an earlier `Result`; the prompt is sent into that session |
| `model` | string, non-empty | no | model name for claude (`--model`); absent means claude's own default |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max` | no | reasoning effort; absent means claude's default |
| `bashTimeoutSecs` | positive integer | no | the longest one Bash call may run in the foreground, in seconds; absent means 1800. Sets claude's `BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS` |
| `operadTools` | object `{ home }` | no | operad's own tools: claude is given an MCP server (`@operad-io/mcp`'s `stdio.ts`, run by Bun with `--home`) named `operad`; its tools are not judged by the access profile, they run under the owner's MCP allow lists. Absent: claude gets no MCP server |
| `mcpServers` | object, name to `{ command, args }` | no | other MCP servers claude starts, by name (a bot's servers, each behind the bot plugin's guard, which holds their secrets). Their tools are judged by the profile's `allowMcp`: a tool not listed asks first. Absent: none |
| `secretValues` | array of strings | no | the values of the plugin's operad secrets; a log line shows `***` where one appears. Never written anywhere |
| `images` | array of `{ path, mediaType }` | no | image files (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) sent with the prompt as image blocks of the one user message. Absent: the prompt goes as text |
| `skills` | array of strings | no | skill directories to load, each with a `SKILL.md`; nothing else is discovered. A directory whose `SKILL.md` cannot be read or has no name is skipped with one `log` line, not a failed run. Absent: no skill plugin and no `skills` filter |
| `useOwnSettings` | boolean | no | `true` loads the owner's own agent settings and leaves instruction-file and auto-memory isolation out; absent or `false` is the isolation above (ADR 0024 D4) |
| `keep` | object `{ socket, meta, token, scope, key, timeoutMs }` | no | the step sets this for a chat reply whose worker may stay: where it listens, its record, its token, the chat and the configuration hash, and how long it stays. A worker without it runs one reply and exits |
| `access` | object | no | the access profile; `denyPaths` and `denyCommands` are enforced in `canUseTool` by `@operad-io/access-match`, `grants` are one-time permissions, other fields are ignored; absent means nothing is denied |
| `maxTurns` | positive integer | no | SDK `maxTurns`; absent means no limit |
| `budgetUsd` | positive number | no | SDK `maxBudgetUsd`; absent means none |

An invalid object (not JSON, not an object, a required field missing or of the
wrong type, an unknown field) writes one `Result` line with `result: "failed"`,
`reason: "invalid_input"` and `message` naming the field, and exits 2.

## stdout

The host adds `receivedAt` (epoch milliseconds) to every line it writes to the step's log.

One JSON object per line, flushed per line, each with a `type`:

| type | other fields | meaning |
|---|---|---|
| `session` | `claudeVersion`, `apiKeySource`, `model` | claude started a session; written once, first. `apiKeySource` says which credential it uses: `none` for a subscription login, `ANTHROPIC_API_KEY` when that variable is set in the environment |
| `message_end` | `role` (`"assistant"`), `text` (optional: the first 300 characters of the message's text as one paragraph; thinking and tool calls left out), `stopReason` (string or null), `usage` (`{input, output, cache_read, cache_write}`), `cost` (always `null`: claude prices a run, not a message) | an assistant message finished; written once per message |
| `text_delta` | `text` | new assistant text only, not the text so far; increments are grouped into at most one line per 100 ms and the last part is written when the block or message ends |
| `thinking_delta` | `text` | new thinking only, not the thinking so far; grouped like `text_delta`. Claude gives only what its thinking display gives; when there is no thinking text, no line is written |
| `text_end` | `text` | the full text of a finished assistant message, after its `text_delta` lines |
| `thinking_end` | `text` | the full text of a finished thinking block, after its `thinking_delta` lines |
| `tool_execution_start` | `toolCallId`, `toolName`, `at`, `input` (optional) | a tool call began (the `PreToolUse` hook). `at` is the start time in epoch milliseconds. `input` says what ran: for `Bash` the command (one line, first 500 characters), for `Read`, `Edit` and `Write` the path, for another tool its main argument (path, pattern, query, URL or description) when it has one; absent otherwise. Never file contents or tool output. A command shows the values of leading environment assignments (`NAME=value`) as `NAME=***`, masks any value of the operad secret store or of a secret-named environment variable (`KEY`, `TOKEN`, `SECRET`, `PASS`, `PASSWORD`, `AUTH`, `CREDENTIAL`; 6 characters or more) as `***`, and shows `<command not shown: could not read it safely>` for a command it cannot read (an open quote, or a command or process substitution, heredoc or arithmetic in a leading assignment). A call the access profile denies shows `<tool> denied by the access profile`, never its arguments |
| `tool_execution_end` | `toolCallId`, `toolName`, `isError`, `durationMs`, `error` (optional) | a tool call ended (`PostToolUse`, `PostToolUseFailure`, or a refusal). `durationMs` is how long the call took, measured from its start line. `error` is the first line of the error (at most 300 characters) when `isError` is true; the rest of the error stays out of the log |
| `tool_output` | `toolCallId`, `text` | what a successful tool call printed, written before its `tool_execution_end`: Bash's stdout and stderr, a Read file's content, or another tool's text result. A `text` is at most 64 KiB of UTF-8; a longer output is written as consecutive lines with the same `toolCallId`, so joining them gives the whole output. A failed call writes no `tool_output`; its `error` is on the end line |
| `blocked` | `toolName`, `reason` | `canUseTool`, or the `PreToolUse` hook when the owner's settings are loaded, refused a call; its `tool_execution_end` has `isError: true`; the run continues |
| `log` | `text` | a line for the step log that the fold does not read: a skipped skill, or the names of the skills loaded (`skills: <name>, <name>`) |
| `rate_limit` | `status`, `rateLimitType` (or null), `resetsAt` (or null) | claude reported its rate limit state |
| `grant_use` | `id`, `waitId` | asks the host to use up a one-time permission; answered on stdin by `{"type":"grant_ack","id":n,"used":true\|false}` |
| `ask_call` | `id`, `kind`, `value`, `tool` (path questions), `shown`, `session` | asks the host to ask a person whether one call may run (`askCommands`); `shown` is the command itself with its line breaks, even when the log says `<command not shown: could not read it safely>`; answered on stdin by `{"type":"ask_ack","id":n,"decision":"allow"\|"deny"\|"stop"}` |
| `ask_form` | `id`, `questions`, `session` | asks the host to put the agent's own question, or a plan review, to a person as one form (ADR 0026 D6); `questions` is the kernel's form and a question may carry Markdown `body`; answered on stdin by `{"type":"ask_form_ack","id":n,"decision":"answered"\|"rejected"\|"stop","answers"?,"note"?}` |
| `ask_resolved` | `id` | the question closed; the call goes on or is refused |
| `result` | see below | always the last line |

### Result

| field | type | meaning |
|---|---|---|
| `type` | `"result"` | |
| `result` | `"done"`, `"failed"` or `"cancelled"` | how the run ended |
| `sessionId` | string or null | claude's `session_id`; its file is in `~/.claude/projects/`, and `claude --resume <id>` continues it |
| `usage` | `{input, output, cache_read, cache_write}` | the result's four counters (`cache_creation_input_tokens` is `cache_write`); `{}` when there was no result |
| `context` | `{used, window?}` | the last assistant message's input plus cache read and cache write, and the step's model's window when claude's model list gives one |
| `cost` | `{micros, quality}` or null | the cost of this turn: claude's cumulative `total_cost_usd` (`round(× 1e6)`) minus what the session had spent before it, read from the session transcript's `cost-state` on a resume and from the previous result in a kept session; `quality` is `estimated` with a subscription login (an API-price figure, not a charge) and `exact` otherwise |
| `finalMessage` | string or null | the result's `result` text |
| `model` | string or null | the first key of the result's `modelUsage` |
| `reason` | string | on `failed`: `invalid_input`, `session_missing` (claude has no such session) or `model_error` (also: claude is not installed, or it ended with no result) |
| `message` | string | on `failed`: human text; on `done` with no text and no usage: why claude ended without calling the model (its subtype, any errors, and a local command it ran) |
| `signInCommand` | string | on `failed`, when the run's last message was marked `authentication_failed`: `claude auth login`. That message writes no `text_end` and no `text` on its `message_end`; `finalMessage` keeps it. A chat words such a failure itself (ADR 0027 D7) |
| `modelError` | `{kind: "usage_limit", message, rateLimitType, resetsAt, retry_after_secs, reported_at}` | on `failed`, when claude reported a rejected rate limit; `retry_after_secs` is how long until `resetsAt`, and `reported_at` is when that wait was read, in epoch milliseconds |

A result with `is_error`, or any subtype but `success` (`error_max_turns`,
`error_max_budget_usd`, ...), is `failed` with reason `model_error`.

Every text of a new line (`text_delta`, `thinking_delta`, `text_end`,
`thinking_end`, `tool_output`) has each value of `secretValues` replaced with
`***`, as the existing command and error lines do. An increment that would end
inside a secret value, or inside its JSON-escaped spelling, holds the rest of it
back for the next increment, so a receiver that joins the increments never sees
the value whole; when a block or the run ends, what is still held is written
before the Result.

## Exit codes

| code | when |
|---|---|
| 0 | `done` |
| 1 | `failed` after the input was valid |
| 2 | invalid input |
| 143 | SIGTERM: the program aborts the SDK query, writes a `cancelled` Result and exits |

## Tests

`test/fake-claude.ts` is a fake `claude` process handed to the SDK through
`spawnClaudeCodeProcess`: it answers the SDK's control requests and replays fixed
stream-json from a script, so no test runs the real `claude` or sends a model
request. `test/fake-worker.ts` runs the same `main` with that fake; the script
comes from `FAKE_SCRIPT` and what the fake saw goes to `FAKE_RECORD`.

## The plugin

`src/index.ts` is the hub side: the plugin `claude`, its step
`claude/agent` and its flow `claude:prompt`. It never imports the
SDK; it starts `bun src/worker.ts` through `runAgent` from
`@operad-io/harness-process`, writes the stdin object above, appends every stdout
line to the step's log with `JsonlLog`, and turns the last `result` line into the
facts. The params, the result names (`done`, `failed`, `interrupted`) and the
facts (`exitCode`, `signal`, `sessionId`, `finalMessage`, `usage`, `log`,
`durationMs`, `stderr`) are `pi`'s. `usage` is the standard one in
[the manual](../../../docs/user/dev.md#usage-and-end-results): `model` is the step's
`--model` or the `model` setting, else the model claude reports; `costMicros` is
the worker's `cost.micros`, and `costQuality` is `estimated` for a subscription
login and `exact` for an API key. `sessionId` is claude's session id; pass it back
as `resumeSession` to continue it (`claude --resume <id>` continues the same
session).

The plugin is not installed by `operad init`. Turn it on with:

```sh
operad plugin enable claude
```

A flow switches harness by changing `use` to `claude/agent`; `dev` does
it with `worker.use` in `.operad/dev.json`.

### Params: `args`

| flag | value | meaning |
|---|---|---|
| `--model` | a model name claude takes, such as `opus` | the model for this step |
| `--effort` | `low`, `medium`, `high`, `xhigh` or `max` | the reasoning effort for this step |

A flag in `args` wins over the setting of the same name. A chat passes its
effort as the step param `effort`, which also wins over the setting. Any other
entry fails the step at once, before the worker starts, with result `failed`,
reason `invalid_args` and a message that names the entry: an unknown flag, a
flag without its value, an effort outside the set, a flag given twice, the `=`
spelling.

### Settings

The `claude` section of `config.json`. A step param (`wallTimeSecs`,
`stallSecs`) overrides the setting of the same name.

| setting | type | default | meaning |
|---|---|---|---|
| `model` | string | unset | the model; unset uses claude's own default |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max` | unset | the reasoning effort; unset uses claude's default |
| `command` | string | `claude` | the claude command: a name on PATH or a path |
| `maxTurns` | integer, 1 or more | unset | the most turns one run may take |
| `budgetUsd` | number, 0.01 or more | unset | the most one run may spend, for API-key logins |
| `bashTimeoutSecs` | integer, 1 or more | `1800` | the longest one Bash call may run, in seconds; nothing runs in the background, so a long gate runs in the foreground within this time |
| `wallTimeSecs` | number | `3600` | the longest one run may take; at most 28500 |
| `stallSecs` | number | `600` | how long a run may print nothing while no tool call is open |
| `concurrency` | object, model to positive integer | `{}` | how many runs of one model may go at once; key `claude:<model>` |

### How the step ends

As `pi`'s table. A worker `failed` with reason `model_error` also sets
`data.modelError`: a rate limit the worker saw is `usage_limit`; otherwise the
kind is derived from the message text as in `pi` (`usage_limit`,
`unavailable` or `protocol`). A rejected rate limit carries `retry_after_secs`,
how long until its `resetsAt`; otherwise `retry_after_secs` is `null`. With a
`retry_after_secs`, `reported_at` is when the harness read it, in epoch milliseconds.

### `operad plugin check`

Runs `claude --version` and `claude auth status` on the claude the `command`
setting names, and reports the version, the Agent SDK version and the login
kind (for example `login claude.ai (max)`). It fails, saying what to do, when:

- there is no claude command;
- the version is below the floor, `2.1.319`, or `--version` prints nothing that
  starts with a version;
- claude is not logged in, or `auth status` prints nothing it can read.

The SDK version is only reported, never refused. Nothing from `auth status`
but the login kind is read or printed: no e-mail, organisation or token.

### Access profile

The step declares `enforces: ["denyPaths", "denyCommands", "askCommands", "askPaths"]`
and passes the run's profile to the worker. A profile that sets `askCommands` is
accepted: a call it matches asks a person first (see "Asking about a call").

The worker judges every call in `canUseTool` (`src/access.ts`). With
`useOwnSettings` on, it also judges every call in the `PreToolUse` hook before any
allow rule from the owner's settings can approve it; a refusal there denies the
call, writes `blocked` and closes it. A grant or an ask is not a refusal and
stays with `canUseTool`. `access-match` knows lower-case tool names and the
fields `command` and `path`, so one table maps claude's tools to them:

| claude tool | judged as | field read | field required |
|---|---|---|---|
| `Bash` | `bash` | `command` | yes |
| `Read` | `read` | `file_path` | yes |
| `Write` | `write` | `file_path` | yes |
| `Edit` | `edit` | `file_path` | yes |
| `MultiEdit` | `edit` | `file_path` | yes |
| `NotebookEdit` | `edit` | `notebook_path` | yes |
| `Grep` | `grep` | `path` | no (the search starts in `cwd`) |
| `Glob` | `find` | `path` | no (the search starts in `cwd`) |

A call whose required field is missing or not a string is refused while a deny
rule is set: a call without its target cannot be judged.

A tool that is not in the table:

- `TodoWrite`, `WebFetch`, `WebSearch`, `AskUserQuestion`, `ExitPlanMode`,
  `BashOutput`, `KillShell`, `Task` and `Agent` run no command and name no
  file, so they are allowed. A subagent's own tool calls come to `canUseTool`
  too and are judged like any other. `AskUserQuestion` is not judged at all: it
  is the agent's own question, put to a person as a form (see
  [Asking the agent's own question](#asking-the-agents-own-question)).
  `ExitPlanMode` is not judged by the profile either: the worker intercepts it
  first and puts it to the person as a plan review (see
  [Reviewing a plan](#reviewing-a-plan)).
- Any other name (an MCP tool, a tool a later claude adds) is allowed only when
  the profile has no `denyPaths` and no `denyCommands`. With a rule set it is
  refused, because a rule that could match it cannot be checked.

A refused call is answered `{ behavior: "deny", message }`; the message is the
reason `access-match` gave, the model receives it as the tool's result and the
run goes on. The worker writes a `blocked` line and closes the call with a
`tool_execution_end` that has `isError: true`.

A one-time permission arrives in the profile as `grants: [{ waitId, kind, value,
tool? }]`. When it is present the step keeps the worker's stdin open after the
input line. A call the profile refuses and that equals a grant exactly (`Bash`
command text, or the path for the one tool the grant names) makes the worker
write `{"type":"grant_use","id":n,"waitId":"..."}` and wait for one stdin line
`{"type":"grant_ack","id":n,"used":true|false}`. The host records `grant_used`
before it answers `used: true`; only then does the call run. `used: false`, a
host that is gone (stdin closed) and a host that fails all leave the call
refused. A second identical call finds the grant used and is judged as usual.
The host's half (`hasGrants`, `grantUse`, `answerGrant`) is in
`@operad-io/harness-process`, shared with `pi`.

### Reviewing a plan

`ExitPlanMode` is the agent's plan, put to the person before plan mode ends. The
worker makes the call one form question (ADR 0026 D6): `text` is the plan's
first Markdown heading, else its first line, else `Plan`; `body` is the plan as
written; the choices are `Approve` and `Request changes`. Approve lets the call
run with its input unchanged, so claude leaves plan mode itself. Request
changes writes `blocked`, closes the call and answers `deny` with the person's
note as the message and `interrupt: true`, so the reply ends. An empty plan is
refused without asking, and a plan holding a secret value is refused.

### Asking the agent's own question

`AskUserQuestion` is a tool call the worker turns into one form for a person,
not a permission: its questions and the person's answers are carried by
`ask_form` and `ask_form_ack` (above), and the answers go back to claude as the
permission result's `updatedInput.answers`, keyed by the question's text. A
`multiSelect` answer is the labels joined with `, `. A question the person
skipped is empty text, plus `annotations[question].unanswered: "skipped"` when
the init line advertises `ask_user_question_unanswered_v1`. The profile does
not refuse the tool. A form whose grace passes holds the call and the host ends
the program, exactly as a call question does.

### Retrying a failed model request

Claude's SDK reports a retryable model failure as a `system` message with
`subtype: "api_retry"`. The worker writes it as one `retry_start` line with the
attempt, the retry budget, the delay and the error and HTTP status as the
reason, so the chat's live transcript shows the retry item (ADR 0027 D9). The
next finished assistant message clears it.

### Asking about a call

A call the profile's `askCommands` matches (and that no deny rule matched: deny
wins over ask) asks a person instead of running. The step keeps the worker's
stdin open. The worker writes `{"type":"ask_call","id":n,"kind":"command","value":"<the whole command>","shown":"<the command, or the path>","session":"<session>"|null}`
and holds the call; `shown` is the command itself, with its line breaks and
secret values masked, even when the log has to say it cannot read it safely; the host asks with `ctx.ask` (choices `allow_once`,
`allow_always` and `reject_once`, the grace period of the kernel: 10 minutes by
default, set by `ask.graceSecs`, `askGraceSecs` of the step or the question) and
answers on
stdin `{"type":"ask_ack","id":n,"decision":"allow"|"deny"|"stop","reason"?}`,
after which the worker writes `{"type":"ask_resolved","id":n}`. Questions go
one at a time. A command that holds a value of the operad secret store is
refused and never asked about, so no fact holds a secret.

- Answered within the grace period (`allow`): the same step goes on and this one
  call runs. `allow_once` keeps nothing for another call; `allow_always` also
  appends the exact command or tool, path and working directory to
  `$OPERAD_HOME/access-user.json`, so later runs read it from the profile's
  `alwaysAllow` entries. `reject_once` is `deny`.
- Not answered in time (`stop`): the worker holds the call, the host ends the
  program, and the step ends `waiting` (the result is declared). The one pending
  item stays, with the run's object. The flow's `waiting` route goes to a wait
  for a person and back to the step.
- Answered later: the step runs again with `resumeSession`, `askAnswer` and
  `grants: [{ waitId, kind, value }]` for `allow_once` or `allow_always`. The
  worker uses the grant for the one call it covers (`grant_use`, above); an
  `allow_always` answer also writes its entry to the user layer first. Any other
  call asks again. After `reject_once` no grant arrives and the model is told so
  in the prompt.
- A run no person's message started (a schedule, a webhook or another event)
  neither reads the user layer nor offers `allow_always` (`docs/backlog/operad-sandbox.md`,
  not in an ADR yet).

The host's half (`createCallAsker`, `askCall`, `askRequest`) is in
`@operad-io/harness-process`. `askCommands` is in the step's `enforces`.

