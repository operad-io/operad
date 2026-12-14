# @operad-io/harness-grok

The `grok` plugin: one `agent` step that starts the user's own Grok Build CLI as
an ACP server and reads its prompt answer, and the `grok:prompt` flow that runs
one prompt. Everything below was read from `grok 2.0.21` (public `1.0.112`) on
the machine this harness was written on, through a real ACP session.

The step starts:

```sh
grok --permission-mode default --no-memory --no-subagents \
     [--deny <rule>]... agent --no-leader stdio
```

in the step's `cwd`, with `DISABLE_TELEMETRY=1` in its environment. The setting
`command` is a list that replaces the program and its arguments, as codex's is;
the flags above are added after them. The step never passes `--always-approve`,
never sends the `/always-approve` command and never sets `_meta.yoloMode`, and
`--permission-mode default` keeps a person's own `[ui] permission_mode` from
turning always-approve on for the run.

## One process per run

Every run starts its own `grok` process and ends it when the run ends. A chat
reply does not keep the process for the next reply: the next reply starts a new
process and continues the conversation with `session/load`. `--no-leader` keeps
the run in its own agent: a session joined to a shared leader would not take the
run's `--deny` rules, and Grok itself refuses such a launch when the flags are
given.

## What a run turns off

Grok has memory of its own (`~/.grok/memory-v2`, with `/memory`, `/flush` and
`/dream`), subagents, hooks and telemetry. A run operates none of the first
three beyond what it needs, and sends no telemetry:

| Feature | How the run turns it off | Gap |
|---|---|---|
| memory | `--no-memory`, which is "disable cross-session memory for this process" | none observed: the step never passes a prompt starting with `/flush` or `/dream`, and `/memory` is not reachable from a prompt |
| subagents | `--no-subagents` | none: `spawn_subagent` is off, so a child agent whose calls would not reach the profile cannot start |
| telemetry | `DISABLE_TELEMETRY=1` in the run's environment; Grok has no flag for it | none: the variable is Grok's own master switch |
| own settings | not turned off: a run loads the person's MCP servers, plugins, skills and instruction files from `~/.grok` and `~/.claude`, as Grok does | none observed: no flag or variable turns them off for one run. At `full` an MCP tool one of those servers exposes is allowed like any unlisted MCP tool (ADR 0025) |
| hooks | not turned off: Grok has no per-run switch for its own hooks, and a run reads `~/.grok/hooks`, `config.toml` hooks and the Claude and Cursor hook sources it is configured to read | a hook can only deny a call or rewrite its input before the permission check; a hook that allows only declines to deny, so no hook lets a call past the access profile. `GROK_CLAUDE_HOOKS_ENABLED=0` and `GROK_CURSOR_HOOKS_ENABLED=0` turn off the other CLIs' hooks, and the step leaves them as the person set them |

`GROK_CONFIG` is not used: its allowlist drops `[memory]`, `[subagents]` and
`[permission]`, so it could not carry a switch or a deny rule.

## Model and effort

The step sends `session/set_config_option` before the prompt:

| Config id | From |
|---|---|
| `model` | `--model` in the step's `args`, else `settings.model` |
| `reasoning_effort` | `--effort` in the step's `args`, else `settings.effort` |

The ACP config options are the path Grok honours. Its `--reasoning-effort`
flag has no effect on the background service: `grok agent --reasoning-effort
low stdio` answered `warning: --reasoning-effort has no effect on Grok's
background service` and the session still reported `reasoning_effort: high`.
`-m` does change the model, but the model is sent as the config option too, so
one path sets both. The observed levels are `low`, `medium`, `high` and
`xhigh`. A model that does not advertise `supportsReasoningEffort` carries no
`reasoning_effort` option, and the agent answers `unknown config option:
reasoning_effort`; the step then fails with `invalid_args` naming the setting.

The model list is read from a short-lived ACP session's `session/new` result:
the ids and names come from its `model` config option, and the context window
and reasoning support from the `_meta` of `models.availableModels`
(`totalContextTokens`, `contextWindows`, `supportsReasoningEffort`). Grok
reports no per-model vision or tool capability, so none is declared; `web` and
`tools` are left out for the same reason, though every model has the agent's
own tools.

## Permission, and what it cannot enforce

Every `session/request_permission` is answered by the run's access profile
through the shared ACP bridge, or put to a person. Grok offers `allow-once`
(`allow_once`), `always-allow` (`allow_always`) and `reject-once`
(`reject_once`); the step selects `allow-once` or `reject-once`, so a call is
never allowed for good. `allow_always` writes the exact call to the shared user
access file, and a one-time grant is used up before the matching call runs.

What was observed on grok 2.0.21 in ask mode (`--permission-mode default`):

- A write asks. The call is `{ kind: "edit", title: "Write `<path>`", rawInput:
  { variant: "Write", file_path, content } }`; the tool table is in
  `_meta["x.ai/tool"]` as `{ name: "write", kind: "write", input: { path } }`.
- An edit asks. The tool is `search_replace` with
  `rawInput.variant: "SearchReplace"` and `file_path`.
- A shell command that writes, redirects or is not on Grok's read-only list
  asks. The tool is `run_terminal_command`, `kind: "execute"`, `rawInput`
  `{ variant: "Bash", command }`.
- A read (`read_file`), a listing (`list_dir`), a grep, a web search
  (`web_search`), a web fetch (`web_fetch`) and a tool discovery
  (`search_tool`) do **not** ask. The tool's own name is in
  `_meta["x.ai/tool"].name`.
- Grok's X integration is an MCP server called `X`; its tools arrive as
  `use_tool` with `rawInput` `{ variant: "MCPTool", tool_name:
  "X__search_posts_all", tool_input }`, and they ask. `X__search_posts_all` was
  the tool a real session used for an X search.
- A bot's MCP server tool arrives the same way with that server's name.
- Rejecting a permission ends Grok's turn: the prompt answers `cancelled` with
  `cancellationCategory: "PermissionRejected"`, so the step ends `failed` with
  the reason `refused` and a message naming the call, and the log keeps the
  refusal as a `blocked` line. A person's own stop (`MidTurnAbort`) stays
  `interrupted`.

Grok's own tool names are mapped to the names the profile judges:
`run_terminal_command` (and `shell`, `bash`) is a command; `read_file` a read;
`write` a write; `search_replace`, `hashline_edit` and `strreplace` an edit;
`list_dir` and `list` a listing; `grep` a grep; an MCP tool is judged by its
server and tool. The path is read from `file_path`, `target_file` or `path`. A
path tool whose request names no path is refused, not allowed, and a name that
maps to neither is refused, as claude's unmapped tools are.

The read-only network tools are an exact allowlist of names, matched by name and
never by a verb: `web_search`, `web_fetch`, and the built-in X read tools
`x_search`, `x_keyword_search`, `x_semantic_search`, `x_user_search` and
`x_thread_fetch` (`x_search` was seen in a real session on grok 2.0.21). They
name no path and the owner uses Grok to search X, so they are allowed at the
`full` level every run carries. Every other name is judged by the profile:
Grok's own file and edit tools (`search_replace` is an edit, `read_file` a read,
`list_dir` a listing) and every MCP tool, the tools of an MCP server called `X`
(`X__search_posts_all`, `X__create_posts`) included; the profile judges them by
their server and tool like any other, and at `full` an unlisted MCP tool is
allowed (ADR 0025). A profile with an `allowMcp` list asks about a tool it does
not name, which is a question only a level below `full` would put: the harness
carries only `full` and refuses the rest at its start. No name is matched by a
verb, which is what keeps `search_replace` from being taken for a search. Operad's own server is named exactly `operad` and its
tools are let through without a question, as in `agy`; a bot's server called
`Operad` is another server and is judged. What the profile cannot do is deny the
network: it has no field for it (ADR 0025 D14), so nothing in a profile refuses
a read while the run keeps Grok's web tools on.

### The rules a run is given

What Grok does not ask about cannot be answered, so the profile's deny rules
reach it as Grok's own `--deny` rules, made for each run:

- A `denyPaths` entry denies `Edit(<path>)`, `Edit(<path>/**)`,
  `Read(<path>)`, `Read(<path>/**)`, `Grep(<path>)` and `Grep(<path>/**)`.
  Grok applies `Read` and `Edit` denies to the file tools and to the paths a
  shell command touches (`cat`, `sed`, a `bash -c` script), so a read of a
  denied path is refused even though a read never asks.
- A `.git/config` or `.git/hooks` entry also denies `**/.git/config` and
  `**/.git/hooks` for `Read`, `Edit` and `Grep`: a `**` rule is any depth, so
  every repository below the working directory is covered, `node_modules`
  included, without a walk of the disk.
- Every `denyCommands` entry becomes `Bash(<entry>)`, not only one Grok would
  run without asking, so a person's allow rule cannot run it.
- A `readPath` lifts the read denies of its own subtree only. Because a rule
  names one path, the entries beside a lifted read path are denied one at a
  time as they exist when the run starts: an entry created directly in that
  directory during the run is not covered by a rule, while anything inside a
  denied entry's own subtree is. The walk over those directories stops after
  20000 directories and when the run is cancelled, and a directory it cannot
  list keeps the whole deny. A read path inside another read path needs no rule
  of its own.
- A path that holds `(` or `)` is left out of the rules, because a paren ends
  Grok's rule text early; a write to it is still refused when it asks, and a
  read of it is not covered.

### What the rules hold, and what they cannot

The harness carries only the **`full`** access level, and a profile with
`readOnly` or any other level is refused at its start (ADR 0022 D17), because a
read-only working directory asks about shell writes Grok runs without asking;
Grok runs
some calls without asking (its own read-only commands, and whatever the person's
`allow` rules in `~/.claude` or `~/.grok` let through), so the asks of a lower
level cannot all be answered. A chat reaches grok with `/access full` and then
`/agent grok`; a chat below full does not offer it. A chat that lowers its
level while a reply runs stops that run: every call Grok asks about is judged
again under the new level, but a call it runs without asking is not judged at
all, so the run cannot be held to a level it was not started with. The step ends
`failed` with the reason `access` and a message naming the level.

At `full` every deny the profile has becomes a `--deny` rule, which Grok's own
docs put above every allow rule whatever the source:

- a denied path denies `Read`, `Edit` and `Grep` of it and its subtree, which
  Grok also applies to the paths a shell command touches, and a git config or
  git hooks entry denies the `**` form at any depth;
- every denied command is a `Bash` deny, so a person's allow rule cannot run
  `sudo`, `git push --force`, `launchctl` or `pkill`. Grok's rule is a
  character-for-character prefix without a `*` and a whole-command glob with
  one, and its prefix has no word boundary (`Bash(su)` matches `supabase`), so a
  program is written with a wildcard and a space, a one-word rule also as its
  bare prefix (`Bash(reboot)`), and a rule's other words as anywhere-globs
  (`Bash(git *push*--force*)`, which catches `git push origin main --force`).
  The bare prefix is a character prefix, so a two-letter program that starts
  another common one is written with its arguments alone. A rule holds its
  other words as anywhere-globs, so it also refuses a command that merely holds
  them in that order: `Bash(git *branch*-d*)` refuses `git branch -d topic` and
  any other `git` command that holds `branch` then later `-d`;
- a given MCP server whose tools an `allowMcp` list does not name is denied by
  `MCPTool(<server>__*)` where Grok's rule text can name it, for a level below
  `full`. The harness carries only `full`, where an unlisted MCP tool is
  allowed, so a run gets no such rule; a profile with no `allowMcp` list leaves
  MCP tools outside the profile and gets none either.

Three things a rule cannot hold:

- A rule text that Grok cannot read as one is left out: a paren, a brace, a `$`,
  a backtick or a `|` would end or change it, and a word that must equal a whole
  path (`rm -rf /`, `rm -rf ~`) has no glob form. The default's `curl … | sh`
  and its two whole-path removes therefore have no rule; a request for them is
  still refused where the profile judges it.
- A server whose `allowMcp` list names some of its tools has no "all but these"
  in Grok's rules, so its other tools are not denied by a rule.
- A person's own `allow` rule, and a grant Grok's own interface saved, can let
  through a call the profile allows, because `--permission-mode default` does
  not remove them. That is the person's own choice on their own machine, and a
  deny operad wrote still beats it.

The path rules are lexical, like the shared matcher's, and Grok reports the
path the disk has: a run whose `cwd` is reached through a symlink (macOS spells
`/tmp` as `/private/tmp`) is judged by the spelling the agent uses, so start a
chat in the resolved directory when a `readPaths` rule must catch a write there.

## Log and result

The ACP `session/update` stream becomes the shared log lines:

- `agent_message_chunk` becomes `text_delta`; `agent_thought_chunk` becomes
  `thinking_delta`.
- `tool_call` becomes `tool_execution_start` with the call id, Grok's tool name
  and a summary of its main argument. A command is summarised by its command, a
  file tool by its path; secrets are masked.
- `tool_call_update` becomes `tool_execution_end` only when its status is
  `completed`, `failed`, `declined` or `cancelled`; a `pending` or
  `in_progress` update changes nothing and keeps the call open for the stall
  timer. The end line carries the duration and the first line of an error when
  the call failed. Tool output is not written whole.
- A refusal is a `blocked` line. A call refused at a permission request does
  not also log its rejection error.
- The final assistant text is written as `message_end` and is also the result's
  `finalMessage`.

Grok's prompt response writes its counts and its usage in `_meta`, not in the
response itself, so the step reads both shapes. The result keeps:

- `sessionId`: the ACP session id.
- `usage`: `_meta.usage`'s `inputTokens`, `outputTokens`, `cachedReadTokens` and
  `cacheCreationTokens` as the cache write. A subscription login has no money
  cost, so `costMicros` and `costQuality` are null, as codex records it.
- `context`: `_meta.totalTokens`, the tokens the session holds in context, with
  the model's context window when Grok listed one for it.
- `finalMessage`: the text the stream carried.

Grok sends no `usage_update`, so no context is read from the stream. A prompt
answer that is neither `end_turn` nor `cancelled` fails with `stop_reason`, and a
`cancelled` one whose `cancellationCategory` is `PermissionRejected` fails with
`refused`; a stage error names the stage and, for a setting, its config id.

## Resume and cancel

`initialize` advertises `loadSession` and the session capabilities `list`,
`resume` and `close`. `resumeSession` is sent as `session/load`, which replays
the earlier conversation as `session/update` lines before the prompt; the
shared client drops them. A load that answers with another session id fails as
`session_missing`. `askAnswer` adds the shared paragraph naming the question and
answer to the prompt. Cancel sends `session/cancel`; a real session answered the
prompt `cancelled` with `cancellationCategory: "MidTurnAbort"`, and an agent
that does not answer within ten seconds is ended.

## Check, sign-in and the version floor

`agentMissing` reports a `grok` that is not on `PATH`; a `command` setting is
the check's to judge. The check reads `grok --version` and refuses a version
below the floor **2.0.21**, the only version whose ACP shapes were verified. It
then asks `grok whoami` about the login, which operad reads as words and never
as a credential: `Logged in as …` is signed in, `Not logged in` is not, and
anything else is a check that cannot read the answer. A signed-out Grok answers
`whoami` with exit 0, so the exit code alone tells nothing.

A signed-out Grok 2.0.21 answers:

- `grok whoami`: exit 0, `Not logged in`.
- `grok about`: `User Email          Not logged in`.
- ACP `session/new`: error `-32000`, `Authentication required`, data `no auth
  method id provided`.
- `initialize` still answers its auth methods (`cached_token`, `grok.com`); it
  does not say the person is signed out.

The check reports the explicit sign-out as `not set up` with the item `check`.
A version or a sign-in answer that cannot be read is a failed check. `signedIn`
is the same `whoami` answer, kept for a short time, and is absent when grok
cannot be asked; a caller that asks afresh gets a new answer, so a person who
has just signed in sees it at once. A session Grok refuses while the person is
signed out (`Authentication required`) is a failed step that carries
`signInCommand` `grok login`, Grok's own command (ADR 0027 D7).

## Skills and messages during a run

The harness does not declare `loadsSkills`: ACP gives a session no skill
directory parameter, and Grok loads its own skill folders, not the step's, so
the step lists the skills in the prompt (ADR 0022 D9).

The harness does not declare `takesMessagesMidRun`: the shared ACP client has no
message into a running turn for Grok, and Grok's own `_x.ai/queue` notifications
are not a contract operad reads. A chat keeps a message for the next run.

## Settings

The `grok` section of `config.json`.

| setting | type | default | meaning |
|---|---|---|---|
| `model` | string | none | the model id sent as `model`; unset uses Grok's own default |
| `effort` | `low`, `medium`, `high`, `xhigh` | none | the level sent as `reasoning_effort`; unset uses Grok's own default for the model |
| `command` | list of strings | `["grok"]` | the program and arguments that start grok; unset finds the `grok` of `PATH` |
| `wallTimeSecs` | number | `3600` | the longest one run may take; at most `28500` |
| `stallSecs` | number | `600` | how long a run may print nothing; at least `1` |
| `concurrency` | object, model to positive integer | `{}` | how many runs of one model may go at once; the key is `grok:<model>` |

## Capabilities

| field | value |
|---|---|
| `accessLevels` | `full` |
| `loadsSkills` | not declared |
| `takesMessagesMidRun` | not declared |
| `backgroundModel` | not declared |
| `efforts` | `low`, `medium`, `high`, `xhigh`, flag `--effort` |

## Tests

`test/fake-grok-acp-server.ts` is a stand-in `grok` that speaks the ACP shapes
observed on 2.0.21. Every test but one uses it. `test/real-grok.test.ts` starts
the real `grok` when it is on `PATH` and logged in, and is skipped otherwise: it
runs one short prompt in a temporary directory under a `full` profile with a
denied path, and checks that the write is refused by the run's own deny rule
with nobody asked.
