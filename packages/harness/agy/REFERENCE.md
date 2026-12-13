# @operad-io/harness-agy

The `agy` plugin: one `agent` step that starts the user's own Google
Antigravity CLI as an ACP server and reads its prompt answer, and the
`agy:prompt` flow that runs one prompt.

The step starts:

```sh
agy acp --disable-telemetry --gemini-dir <temporary>
```

in the step's `cwd`. The temporary Gemini directory carries the run's
permission settings (see below). The setting `command` is a list that replaces
the program and its arguments, as codex's is; it is not passed any extra words.
The step never passes `--dangerously-skip-permissions`.

## One process per run

Every run starts its own `agy acp` process and ends it when the run ends. A
chat reply does not keep the process for the next reply: the next reply starts
a new process and continues the conversation with `session/load`.

## Model and effort

The step sends `session/set_config_option` before the prompt:

| Config id | From |
|---|---|
| `model` | `--model` in the step's `args`, else `settings.model` |
| `thought_level` | `--effort` in the step's `args`, else `settings.effort` |

The observed levels are `low`, `medium`, `high` and `xhigh`. A model that does
not offer the chosen level is refused by the agent, and the step fails with
`invalid_args` naming the setting. The session stays in Antigravity's `default`
mode; the step does not change `mode`.

The model list is read from a short-lived ACP session's `session/new` result,
from the `model` config option's values and names, without a prompt. It is not
read from `agy models`: that command lists variant ids such as
`gemini-4-neon-high`, while `session/set_config_option` takes the base value
`gemini-4-neon` (a variant value is silently left at the current base model).
The list carries each id and the name Antigravity gives it. No context window
or capability is declared, because Antigravity does not report one there.

## Permission, and what it cannot enforce

Every `session/request_permission` is answered by the run's access profile
through the shared ACP bridge, or put to a person. Antigravity offers `allow`
(`allow_once`) and `deny` (`reject_once`); the step selects one of those.
`allow_always` writes the exact call to the shared user access file, and a
one-time grant is used up before the matching call runs.

What was observed on agy 1.5.30 in `default` mode:

- `run_command` asks for permission. The tool call is named `run_command`,
  `kind` is `execute`, and its `rawInput` holds `CommandLine`.
- `read_file`, `write_file` and `edit_file` did **not** ask for permission,
  inside the workspace or outside it.
- `invoke_subagent` did not ask.
- A web fetch the agent chose was run as `run_command` (`curl`), so it asked
  as a command. Whether Antigravity's own `read_url_content` and `search_web`
  tools ask was not observed.
- Reads, writes and subagents were reported as `tool_call` updates with
  `name`, `kind`, `title`, `args` and `rawInput`; a shell command additionally
  produced a permission request.

Antigravity's tool names are mapped to the names the shared profile judges, so
a permission request for one of them is judged rather than refused as unknown:
`read_file`, `read_multiple_files` and `view_file` are a read; `write_file` and
`write_to_file` a write; `edit_file`, `replace_file_content` and
`multi_replace_file_content` an edit; `list_directory` and `list_dir` a
listing; `search_files` and `find_by_name` a find; `grep_search` a grep; and
`run_command`, `run_shell_command` and `shell` a command. A listing or a search
is judged against `denyPaths` too. `invoke_subagent`, `read_url_content` and
`search_web` name no path, so they are let through; a subagent's own calls are
judged on their own. A name that maps to neither is refused.

Operad's own MCP server is named exactly `operad`; a server a bot names
`Operad` is another server and is judged.

Antigravity's file tools do not ask the ACP client, but they do obey the
`permissions` rules of its own settings file. For each run the step makes a
temporary Gemini directory, links the user's own entries into it, merges the
profile's path rules into both of its settings files
(`settings.json` and `antigravity-cli/settings.json`), and starts the agent
with `--gemini-dir` pointing at it. The user's own deny and ask rules stay in
those files, since they only tighten; their `allow` rules are left out, so a
call they pre-approved asks the profile instead. Path rules are made absolute
first, because Antigravity's settings read absolute paths: `~/...` becomes the
user's home and a relative entry such as `.git/config` is resolved against the
run's working directory. What the agent creates or replaces inside the
temporary directory is copied back into the user's own before the directory is
removed, because the entries there are links and a file made or renamed into
place would otherwise be lost; the two settings files are the run's own and are
not copied back, and neither is an entry the step had to copy instead of link
(on a platform that does not allow the link), which holds what the user's file
held when the run started. A settings file the step cannot read, such as a
`~/.gemini/settings.json` Gemini CLI allows comments in, is written as the
run's rules alone instead of failing the step.

A `denyPaths` entry becomes `read_file(<path>)`, `write_file(<path>)` and
`edit_file(<path>)`; an `askPaths` entry becomes the write rules below `full`,
where the profile's own asks apply, and a write under any `readPaths` entry
becomes the write rules at every level, `full` included (ADR 0025 D8). This was
observed on 1.5.30: a deny rule for a directory refused a file below it with
`Matches user-configured deny rule`. The built-in home-relative denies (`~/.ssh`
and the others) therefore reach the agent's own file tools. A `.git/config` or
`.git/hooks` deny is also made for every nested `.git` directory found below
the working directory, `node_modules` included, and for the git directories the
working directory is in: a subdirectory of a repository and a linked worktree
both get the repository's own `.git` above them, and a worktree also the common
directory its `commondir` names. The walk below the working directory stops
after 20000 directories and when the run is cancelled, because Antigravity's
rule syntax cannot name an any-depth path.

A read path lifts only the read deny, and only for its own subtree, so a bot's
skill directory, a chat attachment below a denied attachments directory, or a
read-only wiki can be read while the path stays write-denied. Several read
paths under one denied directory are all lifted together and never deny one
another, so two skills kept under the same denied home entry are both readable;
a read path inside another read path needs no rule of its own. Because a rule
names one path, the entries beside a lifted read path are denied one at a time
as they exist when the run starts: an entry created directly in that directory
during the run is not covered by a rule, while anything inside a denied entry's
own subtree is. A profile with `readOnly` or a level below `full` is refused
at its start, because those need global asks the settings file cannot express.
`--sandbox` restricts terminal commands rather than the agent's file tools, so
the step does not pass it.

The harness therefore carries only the **`full`** access level, which adds no
ask. It declares the path rules (`denyPaths`, `askPaths`) and the command rules
(`denyCommands`, `askCommands`, `alwaysAllow`); path denies and asks reach the
agent through the temporary settings file rather than the permission bridge.
The run's settings carry the user's deny and ask rules and none of their allow
rules. Whether an allow rule somewhere else, such as a settings file a project
gives Antigravity, stops a permission request was not observed under ACP; the
two files above are the only settings the step writes.

A file tool the run's rules do not name is still unenforced: a listing or a
search that does not ask the client cannot be refused, so a deny only reaches
those when Antigravity asks about one (`list_directory` and `grep_search` are
judged then, like the read tools).

A harness whose agent carries only `full` writes its path rules when a reply
starts, and a chat cannot lower its level while that reply runs: `chat:access`
refuses a level its agent cannot carry, so the file tools never run under a
level whose asks the settings file was not given.

MCP tools do ask, as this observation showed: a third-party tool is one
`session/request_permission` with `name` `call_mcp_tool`, `kind` `execute`, and
`rawInput` `{ ServerName, ToolName, Arguments }`. Operad's own server is named
`operad` in `ServerName`; its tools are let through without a question, as
radian and claude do. Other MCP servers are judged by server and tool through
the profile's `allowMcp` and the background outward rule.

## Log and result

The ACP `session/update` stream becomes the shared log lines:

- `agent_message_chunk` becomes `text_delta`; `agent_thought_chunk` becomes
  `thinking_delta`.
- `tool_call` becomes `tool_execution_start` with the call id, Antigravity's
  tool name and a summary of its main argument. `run_command` is summarised by
  `CommandLine`, the file tools by `Path`; secrets are masked.
- `tool_call_update` becomes `tool_execution_end` only when its status is
  `completed`, `failed`, `declined` or `cancelled`; a `pending` or
  `in_progress` update changes nothing and keeps the call open for the stall
  timer. The end line carries the duration and the first line of an error when
  the call failed. Tool output is not written whole.
- A refusal is a `blocked` line. A call refused at a permission request does
  not also log its rejection error.
- The final assistant text is written as `message_end` and is also the result's
  `finalMessage`.

The result keeps:

- `sessionId`: the ACP session id.
- `usage`: the prompt response's `inputTokens`, `outputTokens`,
  `cachedReadTokens` and `cachedWriteTokens`. A subscription login has no money
  cost, so `costMicros` and `costQuality` are null, as codex records it.
- `context`: the last `usage_update`'s `used` and `size`.
- `finalMessage`: the text the stream carried.

A prompt answer that is neither `end_turn` nor `cancelled` fails with
`stop_reason`; a stage error names the stage and, for a setting, its config id.

## Resume and cancel

`resumeSession` is sent as `session/load`; a load the agent refuses fails, and
a load that answers with another session id fails as `session_missing`.
`askAnswer` adds the shared paragraph naming the question and answer to the
prompt. Cancel sends `session/cancel`; an agent that does not answer within ten
seconds is ended.

## Check, sign-in and the version floor

`agentMissing` reports an `agy` that is not on `PATH`; a `command` setting is
the check's to judge. The check reads `agy --version` and refuses a version
below the floor **1.5.30**, the oldest (and only) version whose ACP shapes were
verified. It then asks `agy models` about the login.

A signed-out agy 1.5.30 answers:

- `agy models`: exit 1, stderr `Fetching available models...` then
  `Error: Please sign in to view available models. Launch the CLI without
  arguments to sign in.`
- `agy usage`: exit 1, `Error: Please sign in to view account usage. Launch the
  CLI without arguments to sign in.`
- ACP `session/new`: error `-32000`, `Authentication required`.
- `initialize` still answers its normal capabilities and `authMethods`
  (`oauth-personal`, `gemini-api-key`, `agent-platform`); it does not say the
  person is signed out.

The check reports the explicit sign-in sentence as `not set up` with the item
`check`. A version or a sign-in answer that cannot be read is a failed check.
`signedIn` is the same `agy models` answer, kept for a short time, and is
absent when agy cannot be asked; a caller that asks afresh gets a new answer,
so a person who has just signed in sees it at once. A session Antigravity
refuses while the person is signed out (`Authentication required`) is a failed
step that carries `signInCommand` `agy login`, Antigravity's own command
(ADR 0027 D7).

## Skills and messages during a run

The harness does not declare `loadsSkills`: ACP gives a session no skill
directory parameter, and no skill loading was observed, so the step lists the
skills in the prompt (ADR 0022 D9).

The harness does not declare `takesMessagesMidRun`. ACP's only client-to-agent
message is `session/prompt`; a second `session/prompt` sent during a turn was
answered as a later turn, not taken into the running turn. A chat therefore
keeps a message for the next run.

## Settings

The `agy` section of `config.json`.

| setting | type | default | meaning |
|---|---|---|---|
| `model` | string | none | the model id sent as `model`; unset uses Antigravity's own default |
| `effort` | `low`, `medium`, `high`, `xhigh` | none | the level sent as `thought_level`; unset uses Antigravity's own default |
| `command` | list of strings | `["agy"]` | the program and arguments that start agy; unset finds the `agy` of `PATH` |
| `wallTimeSecs` | number | `3600` | the longest one run may take; at most `28500` |
| `stallSecs` | number | `600` | how long a run may print nothing; at least `1` |
| `concurrency` | object, model to positive integer | `{}` | how many runs of one model may go at once; the key is `agy:<model>` |

## Capabilities

| field | value |
|---|---|
| `accessLevels` | `["full"]` only; see the limits above |
| `loadsSkills` | not declared |
| `takesMessagesMidRun` | not declared |
| `backgroundModel` | not declared |
| `efforts` | `low`, `medium`, `high`, `xhigh`, flag `--effort` |

## Tests

`test/fake-agy-acp-server.ts` is a stand-in `agy` that speaks the ACP shapes
observed on 1.5.30. No test starts the real `agy` or reaches a model.
