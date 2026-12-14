# ADR 0022: The Harness Interface

Status: accepted

## Background

operad lists and drives sessions of any coding agent on the machine and starts tasks on them through one description of each harness. The agents expose different programmatic interfaces: Claude has an Agent SDK that holds resume, permission callbacks, tool limits, hooks, in-process MCP and budgets together; Codex's real interface is the app-server JSON-RPC, on which an ACP adapter is built; Gemini has only `--acp` and `-p`; pi is an in-process library. Unification can only happen on the operad side. Sessions, pending items and answers a user sees are operad's objects, never those of any vendor's protocol.

## Decisions

### D1: The harness interface is operad's own

A harness is a plugin of kind `harness` with a name, a way of starting, a connection kind (`sdk` or `acp`) and declared capabilities (resume, usage, tool-set limits, permission mode, conversation view, cancel, loading skills itself, taking a message mid-run). A one-off task run and an interactive session run use the same declaration. A new kind needs only its declaration and the connection code, and `operad plugin check` runs the harness contract.

A capability is declared for the agent, not assumed by a step. `loadsSkills` says the agent loads the skill directories the step gives it; a harness that does not declare it needs those skills in another form. `takesMessagesMidRun` says the agent takes a message while its run is going; a chat hands one to it through the step's inbox after the tool calls already running. The inbox listener answers false when the run can no longer take a message, so the chat does not count it as taken. A harness that does not declare it gets no inbox, and a message waits for the next run as before.

### D2: Two reference connections

`sdk`: the harness's official library runs inside an operad process as a client, and the agent stays a child process. `acp`: an ACP client (`session/new`, `session/load`, `session/prompt`, `session/cancel`, the `session/update` stream, `request_permission`), one piece of code for every harness with an ACP entry. Both give the same facts for the declared capabilities.

### D3: Which connection each harness uses

- `claude` uses `@anthropic-ai/claude-agent-sdk` (`sdk`, ADR 0024); `pi` uses `@earendil-works/pi-coding-agent` (`sdk`, ADR 0023).
- `codex` speaks Codex's own `codex app-server` JSON-RPC over stdio. It is this harness's own connection, as `sdk` is for `claude` and `pi`, not a third reference connection (D2).
- `radian` (a package operad does not ship, ADR 0012 D6) uses `radian acp`; other harnesses use their own ACP entry (`acp`). ACP stays for `radian` and for harnesses that only have an ACP entry. The radian step starts `radian acp --workspace <cwd> --tools core`, with the model, provider, thinking and MCP flags its args name, so radian mounts only the read, write, patch, shell, job and ask_user tools; delegation and continuation stay operad's (D5). A radian that refuses `--tools core` is older than the harness's floor and is reported as not set up, never started with another tool set (D6). The step passes `--max-model-calls 1000` unless its args name one, because radian's library default of 32 is a fuse for unattended runs and stops a task long before its one-hour wall time; 1000 is radian's CLI default and fits that time limit.
- `agy` (Google Antigravity CLI) uses its own ACP entry, `agy acp --disable-telemetry`, and never `--dangerously-skip-permissions`. The session always stays in the `default` mode, where Antigravity asks before commands; the step sets the model and thinking level with `session/set_config_option` (`model`, `thought_level`) and leaves `mode` at `default`.
- The built-in command adapter stays as the fallback for tools that can only run once and cannot interact: the prompt goes in, the last message comes out, and the receipt is a JSON code block at the end of the message. It has no session face. A receipt holds at least `done`, `nothing`, `failed`, `needs_decision` or `waiting`, and `waiting` carries `wait_check`.

### D4: Permission requests are answered by operad

A permission request (ACP `request_permission`, the SDK's `canUseTool`) is answered by the engine according to the access profile of the run, or handed to a person on the phone; the harness never makes the permission decision. Each harness enforces the profile through a mechanical deny table of its own. A person's approval unlocks one call of that run once.

### D5: radian is only an agent

`radian` is started only as `radian acp`; operad starts no `radian exec` for a run. operad does not call, start or depend on `radian hub` or `radian arc`, and `dev` neither reads nor writes `.radian/arc/` in a repository. Orchestration (plans, tasks, gates, merge, push) lives only in operad.

### D6: The harness itself is the user's, except the pi operad installs for a first run

operad does not install a harness the user runs. Claude is started from the `claude` on `PATH`, and operad carries only the Agent SDK client code, with the eight platform binary packages replaced by empty packages through `overrides`; codex is the user's own `codex app-server`, and agy is the user's own `agy` (D15). The exception is pi: when no `pi` command is on `PATH` and the home has `pi` on, operad installs a pinned `@earendil-works/pi-coding-agent` into the operad home and starts the `pi` harness from there, so a person reaches a model on a first run without installing an agent first, and has pi beside another agent without installing it by hand (ADR 0023 D9). A `pi` on `PATH` is used instead, and nothing is installed then. The reason: login state, auto-update and quota belong to the user's own installation, and operad should neither download a binary of hundreds of megabytes for the user nor make a login of its own. The pi it installs is a library that uses the user's pi login (ADR 0023 D4), and claude is not installed this way.

The version coupling follows. The client library operad carries is not pinned: `package.json` holds a range, the lock file records the version last tested, and `bun update` moves it forward. The harness itself has a version floor. The pi library operad installs is pinned exactly and moves with an operad release, because it is the copy a new home starts on. `operad plugin check` reports both versions; only the harness's own version and login can make it not set up (D14). radian's floor is the first version that offers `radian acp` with `--tools core` (0.5.1).

### D7: A harness is named after the agent it connects

The plugin name is `claude`, `pi`, `codex` or `agy` (and `radian` for the package of that name): the `plugins.<name>` of `config.json`, the step `claude/agent`, the flow `claude:prompt`, `worker.use` of `dev.json` and the harness a chat stores all use that name, and it is what the interface shows. A form such as `harness-claude` is only the npm package name (`@operad-io/harness-claude`), which a user never sees. The earlier `harness-*` plugin, step and flow names are not recognised, and there are no aliases. The packages live under `packages/harness/`: `agy`, `claude`, `codex`, `pi`, `radian`, `process`.

### D8: The `codex` harness

The plugin is `codex`, the package `@operad-io/harness-codex`, the step `codex/agent`. It speaks Codex's own `codex app-server` JSON-RPC over stdio: this harness's own connection, as `sdk` is for `claude` and `pi`, not a third reference connection (D2, D3). It starts the user's own `codex app-server`; the default command finds the `codex` of `PATH` and starts its `app-server`, and the setting `command` changes it. The credential is the user's ChatGPT login of their own Codex, which operad does not touch (D6). The model can use Codex's own image generation.

- Usage: a subscription login has no money cost, so cost is recorded as unknown and does not block budget checks; each attempt records the number of image generation calls (the quota counts generations); each tool call from the app-server item stream is recorded in the step log so a rework can look it up. The reply's context comes from the app-server's last token usage, and its window from the `modelContextWindow` the app-server reports with it when it reports one.
- Time: an image generation can take minutes without output, which is normal; the worker's `stallSecs` and `wallTimeSecs` set the limits, and the harness does not decide a stall of its own.
- Sandbox and approvals: Codex's own sandbox stays on, and its approval policy and reviewer are set so Codex asks operad instead of deciding; the access profile answers each command and file-change request (D4). Codex's own sandbox cannot write `.git`, so a flow that uses it has its `code` stage set `commit` (ADR 0020 D9); it needs network access and write access to the task's working directory.

### D9: A harness that cannot load skills itself is told them in the prompt

A step may give skill directories to a harness (ADR 0011 D2). A harness that declares `loadsSkills` loads them itself and its prompt is only the step's prompt. Any other harness gets a short list appended to the prompt: each skill's name, the description from its `SKILL.md` frontmatter and the path of that file, with one sentence to read the file before doing what it describes. This list never carries a skill's body. The one exception is a skill a person types as `/name rest` in a chat: a harness that does not declare `loadsSkills` gets that skill's body in the message, after a line naming it and before `rest`, while a harness that declares it gets `/name rest` unchanged (ADR 0028 D9).

The list stays small: it carries at most a fixed number of skills and a fixed number of characters of each description, and says how many skills the cap left out. A directory whose `SKILL.md` or name cannot be read is left out, as D1 skips it for a harness that loads skills itself. The shared code of `@operad-io/harness-process` holds this, so a new harness gets it without writing its own.

### D10: A harness declares each model's context window

A harness's model list may carry `windows`, a map from a listed model to its context window in tokens. The window is a positive whole number; a model whose window the harness does not know has no entry. The value is a declaration about the agent's own model list, so a chat can show how full the context is without guessing; a harness that learns the window at run time may also report it with the run's context.

`claude` declares the window of each alias it lists, including the 1M variants; a full model id has a window only when its name says it is the 1M one. `pi` reads the context from its own model registry. `codex` reads it from the model information its app-server reports when it reports one. A model with no known window leaves it out.

### D11: A harness describes each model it lists

A model in a harness's `models.list` is either its id, as before, or a description of it. A description has the model's `id` — the string a chat stores, unchanged — and may carry a display `name`, a `provider`, its context `window` and the `capabilities` it truly knows. A `models.info` object may carry the same descriptions by id instead; a bare string list stays valid, so a harness that knows nothing more still works.

The capabilities are `vision` (accepts images), `reasoning`, `tools` and `web` (has its own web search). A harness declares only what it knows: a field or capability it cannot tell is absent, never guessed. The `window` is the same fact as the `windows` entry of D10; a harness may give either, and both are exposed.

The descriptions reach a client wherever `/v1` already gives a harness's models: the plugin list carries the harness's `models`, and an action argument that names a model carries the descriptions in its `info`, keyed by id. A client that reads only the ids keeps working. Clients may label the list and the capabilities in their own words; the server adds no user text. `claude` lists the aliases `opus`, `sonnet`, `haiku`, `opus[1m]` and `sonnet[1m]`, so a chat that stores one follows it as claude moves it, and under them each full model id claude's own list offers. It describes each with the provider `Anthropic`, vision, reasoning, tools and the product name of the model it stands for today (`Claude Opus 5.5`, with `· 1M context` for a 1M one), spelled from the model id the Agent SDK's model list resolves it to; an id of a shape it cannot spell has no name. An alias claude's list has no row for takes the id of the same model's other context (the 1M row for a base alias, the base row for a 1M one), else that of `default` when it is of the alias's family, and only then the name in the table. The list is read in a child process (ADR 0024 D2) from the user's own claude without calling a model, and the child keeps it as a file under the operad home, so every process reads the same list at once. A list that is missing or old starts that child, which does not hold a short command open; only a reply waits for it, and only while no list is kept. A failed read leaves the kept list, and no process of the home reads again for a minute. While none is kept, `claude` lists the aliases with the names in a table of its own. `pi` takes the name, vision and reasoning from its model registry. Its `provider` is the display name pi's own provider list gives, read in a child process (ADR 0023 D2) when the model list is refreshed, else the provider's id; a name two providers share is followed by each one's id. A refreshed list waits only a short while for the names, and ones that arrive after that are added to it. That child reads no credential and loads no pi extension, so a provider only an extension registers keeps its id. `codex` passes on what its app-server reports.

### D12: A harness may declare its background model

A harness's capabilities may carry `backgroundModel`, the model it prefers for
work a person did not start and that should cost little, such as a bot's memory
tidy (ADR 0030 D13). It is a model id the harness lists, so a chat that uses it
still checks it against that harness's list. A harness that leaves it out has no
cheap default and a bot falls back to the bot's own model, else the harness's
default model. `claude` declares `haiku`; `pi` and `codex` leave it
unset. operad never compares prices: the choice is the harness's declaration,
and a bot's own setting may override it.

A source that needs it reads the declaration through
`ctx.harnessCapabilities`, beside `ctx.harnesses`, the loaded harness names.

### D13: A harness may offer a login step

A harness may declare a step named `login` (`<harness>/login`) that logs a
person in with the harness's own providers and returns the model they chose:
the result `done` with `data.model`, a model id the harness lists, and
`data.provider`, or `failed` with `data.message`. It runs where the harness's
agent steps run and asks through `ctx.ask` (ADR 0008). A harness whose login is
the user's own, such as claude or codex, declares none.

A plugin that owns an object whose agent is a harness, the bot plugin,
calls the step by the agent's name through `ctx.runStep`. The call is by data,
so the caller lists no step and a harness it does not load costs nothing. The
step owns only the provider login and the settings that name the chosen model
are the caller's.

### D14: A harness says whether its agent is on the machine

A harness plugin may declare `agentMissing(settings, context)`: one sentence saying how to set its agent up when the agent is not on this machine, and nothing when it is. It is asked each time, so an agent installed while `serve` runs is found. While it answers a sentence the plugin stays loaded and its steps exist, but the harness is not set up: it is not among the agents offered to a plugin, its sign-in and model list are not asked, a client is told no access levels for it, a plugin that refuses it says it is not set up and gives the sentence, and its check passes with the one missing item `agent` (ADR 0010 D7) instead of failing. A harness answers a sentence only for its default command: `claude`, `codex` or `agy` not on `PATH`, and for `pi` neither on `PATH` nor installed in the home. A command the owner set is judged by the check, so a wrong one is reported as a failure. Each shipped harness (`claude`, `codex`, `pi`, `agy`) declares a setup guide (ADR 0010 D7) with a step for each missing item it can report: `enable` when the plugin is off, `agent`, and `check` when its check fails; the person installs the agent and logs in, and the guide has the bot do neither. The reason: every shipped harness that can load without its agent is on in a new home or is one a person turns on by name (ADR 0012 D2), and an agent a person does not have must not be chosen for a chat, ask for a login or report a failure at each start.

An agent that is on the machine and cannot be used until the person acts is not set up too, and its check also passes: the line `not set up: <what to do>` and the one missing item `check`, which every guide has a step for. Two states count: signed out, and older than the harness's version floor. The checks report them as follows: `claude` both; `codex` both, reading the version before it proves the app-server, which an old Codex may not have, except that a command the owner set is proved first; `pi` the version only, since its check does not ask for a login; `agy` both, reading the version before `agy models` answers the login (D15). Every other thing a check finds wrong is still a failed check, such as a command the owner set that leads nowhere, a version or a login answer that cannot be read, a Codex at or above the floor with no app-server, or a missing worker program. An agent counts as signed out only when it says so: `claude auth status` answers `loggedIn: false`, `codex login status` fails saying `Not logged in`, or `agy models` answers with Antigravity's sign-in sentence (D15). With a Codex `command` set and no `codex` on `PATH`, neither the version nor the login can be asked, and the check passes naming them unknown. Unlike an absent agent, such a harness is still offered as an agent and its sign-in is still asked, so a bot can offer its login (ADR 0030 D14). `operad doctor` lists it as a problem (ADR 0012 D2). The reason: a signed-out or old agent is the person's next step, and a first run must not read as a failed one.

### D15: The `agy` harness

The plugin is `agy`, the package `@operad-io/harness-agy`, the step `agy/agent` and the flow `agy:prompt`. It speaks ACP to the user's own Google Antigravity CLI. The default command is the `agy` of `PATH`, started as `agy acp --disable-telemetry`; the setting `command` is a list that changes the program and its arguments. The harness never passes `--dangerously-skip-permissions`. Credentials and installation belong to the user's own Antigravity (D6); operad installs nothing and makes no login.

The session is opened with `session/new` or continued with `session/load`; its MCP servers (operad's own tools and a bot's servers) are given as stdio servers. The model and thinking level are sent with `session/set_config_option` as `model` and `thought_level`, and the session stays in the agent's `default` mode. The model list is read from a session's own model config options without a prompt; a model's description carries the name Antigravity gives it, and an unknown context window or capability is left out (D10, D11). Cancel sends `session/cancel`.

The `session/update` stream becomes the shared log lines: assistant text and thinking, tool calls with their names and inputs, and usage context from `usage_update` (`used`, `size`). A prompt's response gives the token counts; a subscription login has no money cost, so the cost is unknown, as codex records it. Tool output is not written whole. The closing text is the text the stream carried.

A `session/request_permission` is answered by the run's access profile through the shared ACP bridge, or put to a person; Antigravity offers `allow` (`allow_once`) and `deny` (`reject_once`). On agy 1.5.30 in `default` mode, a shell command asks; `read_file`, `write_file` and `edit_file` did not ask, and neither did `invoke_subagent`. A web fetch the agent chose was run as `run_command` (`curl`), so it asked as a command; whether Antigravity's own `read_url_content` and `search_web` tools ask was not observed. A tool of another MCP server asked as `call_mcp_tool` with `ServerName`, `ToolName` and `Arguments`. Operad's own MCP server is named exactly `operad` and its tools are let through without a question; a server a bot names `Operad` is another server and is judged.

Antigravity's tool names are mapped to the names the profile judges, so a permission request for any of them is judged rather than refused as unknown: a read is `read_file`, `read_multiple_files` or `view_file`; a write is `write_file` or `write_to_file`; an edit is `edit_file`, `replace_file_content` or `multi_replace_file_content`; a listing is `list_directory` or `list_dir`; a find is `search_files` or `find_by_name`; a grep is `grep_search`; and a shell command is `run_command`, `run_shell_command` or `shell`. `list_directory`, `grep_search` and the other file tools are judged against `denyPaths`, since a listing or a search reads what it names; each tool's own argument key is read (`Path`, `AbsolutePath`, `DirectoryPath`, `SearchPath` or `SearchDirectory`). `invoke_subagent` names no path, and a subagent's own calls are judged on their own; `read_url_content` and `search_web` name no path either. A name that maps to neither is refused, as claude's unmapped tools are.

The agent's file tools obey Antigravity's own `permissions` settings even when they do not ask the client. For each run the step makes a temporary Gemini directory, links the user's own entries into it, merges the profile's path rules into both of its settings files, and starts the agent with `--gemini-dir` pointing at it. The user's own deny and ask rules stay in the merged files, since they only tighten; their `allow` rules do not, so a call they pre-approved still reaches the profile. A `denyPaths` entry becomes the file tools' deny rules; an `askPaths` entry becomes their write asks below `full`, and a write under any `readPaths` entry asks at every level, `full` included, as the shared profile makes it ask (ADR 0025 D8). Antigravity reads absolute paths, so the step makes `~/...` and working-directory-relative entries absolute first. A `readPaths` entry lifts only the read deny, and only for its own subtree: a path in both `denyPaths` and `readPaths`, or one below a denied directory, stays write-denied while the rest of that read path's directory stays read-denied. Because a rule names one path, the entries beside a lifted read path are denied one at a time as they exist when the run starts: an entry created directly in that directory during the run is not covered by a rule, while anything inside a denied entry's own subtree is. A `.git/config` or `.git/hooks` deny is also made for every nested `.git` directory found below the working directory, `node_modules` included, and for the git directories the working directory is in: a subdirectory of a repository and a linked worktree both get the repository's own `.git` above them, and a worktree also the common directory its `commondir` names. The walk below the working directory stops after 20000 directories and when the run is cancelled, because Antigravity's rules do not express an any-depth path. That enforces the built-in default path denies on the agent's file tools; a deny of a directory was observed to refuse a file below it. What the agent creates or replaces inside the temporary directory is copied back into the user's own before the directory is removed, since the files there are links to the user's and a new one would otherwise be lost; the two settings files are not, as the user's own stay as they were. An entry the step had to copy rather than link, on a platform that does not allow the link, is not written back: it holds what the user's own file held when the run started, and the user's own may have changed since. A settings file the step cannot read, such as one Gemini CLI allows comments in, costs the run only the entries in it, never the step. The harness therefore carries only the `full` access level, which adds no ask, and declares the path rules (`denyPaths`, `askPaths`) and the command rules (`denyCommands`, `askCommands`, `alwaysAllow`). A profile with `readOnly` or a level below `full` is refused at its start, because the settings file cannot express those; a flow that names a field the step does not declare is refused at its start too (ADR 0025 D2).

Antigravity did not load skill directories a client gives it, and ACP gave no way to hand it a message inside a running turn: a second `session/prompt` sent during a turn was answered as a following turn. The harness therefore declares neither `loadsSkills` nor `takesMessagesMidRun`; the step lists skills in the prompt (D9).

The harness declares `agentMissing` for an `agy` that is not on `PATH` (D14). Its check reads `agy --version`, refuses a version below the floor 1.5.30 (the oldest verified), and asks `agy models` about the login: a zero exit is signed in, and Antigravity's own request to sign in (`Please sign in to view available models`, or `Authentication required` from a session) is not set up. A version or sign-in answer that cannot be read is a failed check. Its `signedIn` answer is the same `agy models` answer, kept briefly; a caller that asks afresh, as one does when a person may have just signed in, takes a new answer. A session Antigravity refuses because the person is signed out is a failed step that names `agy login`, Antigravity's own command, as its `signInCommand` (ADR 0027 D7).

### D16: Which harnesses a fallback never chooses

Two harnesses are used only when a person names one: `agy` (D15) and `grok`
(D17). A rule that picks an agent for a chat (ADR 0030 D20), a worker
(`DEFAULT_HARNESS_ORDER` in `dev`) or a routine never chooses either, and a
refusal that says nothing chose an agent names the loaded ones of them and says
a person has to name one. The reason: both are wanted for what their own agent
is good at — Antigravity's account and Grok's search of X — not as the account a
person's first chat runs on, and a fallback that picked one would answer a
person's message with an agent they never chose.

### D17: The `grok` harness

The plugin is `grok`, the package `@operad-io/harness-grok`, the step
`grok/agent` and the flow `grok:prompt`. It speaks ACP to the user's own Grok
Build CLI. The default command is the `grok` of `PATH`, started as
`grok --permission-mode default --no-memory --no-subagents [--deny <rule>]
agent --no-leader stdio` with `DISABLE_TELEMETRY=1` in its environment; the
setting `command` is a list that changes the program and its arguments. The
harness never passes `--always-approve`, never sends the `/always-approve`
command and never sets the ACP `_meta.yoloMode`. Credentials and installation
belong to the user's own Grok (D6); operad installs nothing and makes no login.
A new home leaves it off, and a chat uses it only when a person names it (D16).

`--permission-mode default` is Grok's ask mode and beats a person's own
`[ui] permission_mode`, so a run never starts in always-approve. `--no-memory`
keeps the run from writing Grok's own memory notes (`/memory`, `/flush` and
`/dream` are not reachable from a prompt either), `--no-subagents` keeps it
from starting a child agent whose calls would not reach the profile, and
`DISABLE_TELEMETRY=1` turns telemetry off, there being no flag for it.
`--no-leader` keeps the run in its own agent, where the deny rules apply.
A run also loads the person's own MCP servers, plugins, skills and instruction
files from `~/.grok` and `~/.claude`: there is no per-run switch for them. At
`full`, an MCP tool those servers expose is allowed like an unlisted MCP tool
of a server operad gave the session (ADR 0025); a level that would ask about one
is refused at the run's start anyway.
Grok's hooks stay on for a run: there is no per-run switch for its own hooks,
and a hook may deny a call or rewrite its input but cannot allow one past the
profile, so no hook bypasses the engine's answer. Those three switches and that
variable are the whole of what a run turns off; memory and subagents are not
touched anywhere else. `GROK_CONFIG` cannot carry any of it: its allowlist drops
`[memory]`, `[subagents]` and `[permission]`.

The session is opened with `session/new` or continued with `session/load`, and
its MCP servers (operad's own tools and a bot's servers) are given as stdio
servers. The model and reasoning effort are sent with
`session/set_config_option` as `model` and `reasoning_effort`: Grok's
`--reasoning-effort` flag has no effect on its background service (it warns so
and leaves the session at its own default), while the ACP option does. A model
that does not advertise `supportsReasoningEffort` carries no such option, and a
level sent to it fails the step as `invalid_args` naming the setting. The model
list is read from a session's own config options without a prompt, with each
model's name, context window and reasoning support from the `_meta` of
`models.availableModels` (D10, D11). Cancel sends `session/cancel`.

The `session/update` stream becomes the shared log lines as for `agy`, and
Grok's prompt response writes its token counts and its usage in `_meta`, not in
the response itself, so the step reads both shapes. The context is the
`totalTokens` Grok reports for the session, with the model's window when it
listed one. A subscription login has no money cost, so the cost is unknown.

A `session/request_permission` is answered by the run's access profile through
the shared ACP bridge, or put to a person; Grok offers `allow-once`,
`always-allow` and `reject-once`, and the step selects the once-option or the
refusal, so a call is never allowed for good. On grok 2.0.21 a write (`write`),
an edit (`search_replace`), a shell command that writes or is not on Grok's
read-only list (`run_terminal_command`) and an MCP tool (`use_tool` with the
qualified tool in `rawInput`) ask; a read, a listing, a grep, a web search, a
web fetch and a tool discovery do not. Rejecting a request cancels Grok's turn
(`cancellationCategory: "PermissionRejected"`), so a refused call ends the step
`failed` with the reason `refused` and a message naming the call, and the log
keeps the refusal: a reply that stopped because a call was refused says so,
instead of the bare cancel a person's own stop gives.

Grok's tool names are mapped to the names the profile judges, and its path keys
(`file_path`, `target_file`, `path`) are read; a path tool that names no path is
refused, as is a name that maps to neither. An MCP tool is judged by its server
and tool, and a server the session was given is never taken for Grok's own.
The read-only network tools are an exact allowlist of names, matched by name and
never by a verb: Grok's `web_search` and `web_fetch`, and its built-in X read
tools `x_search`, `x_keyword_search`, `x_semantic_search`, `x_user_search` and
`x_thread_fetch` (the `x_*` set Grok's own tool list shows). A name that is not
on that list is judged by the profile, so Grok's own file and edit tools
(`search_replace`, `read_file`, `list_dir`) are a write or a read as they are
for any agent, and so is every MCP tool, the tools of an MCP server called `X`
(`X__search_posts_all`, `X__create_posts`) included: Grok's connector also
exposes such tools, and the profile judges them by their server and tool like
any other, so a profile with an `allowMcp` list asks about a tool it does not
name below `full`; at the `full` level the harness carries, an unlisted MCP tool
is allowed (ADR 0025). No verb matching is done anywhere, which is what keeps an edit
tool from being taken for a search. The profile has no field for the network
(ADR 0025 D14), so nothing in a profile refuses a read while the run keeps
Grok's web tools on.

Because a person's own Grok and Claude settings carry `allow` rules and saved
grants that Grok reads before it asks, and Grok's own docs say `deny` beats
`allow` whatever the source, the profile's denies reach the run as Grok's own
`--deny` rules rather than as questions:

- Every `denyPaths` entry denies `Read`, `Edit` and `Grep` of that path and its
  subtree, which Grok also applies to the paths a shell command touches. A git
  config or git hooks entry also denies the `**` form of it at any depth. A
  `readPaths` entry lifts the read deny of its own subtree while a write there
  still asks.
- Every `denyCommands` entry becomes a `Bash` deny, not only the ones Grok
  would run without asking, so a person's allow rule cannot run a denied
  command: the default profile denies `sudo`, `git push --force`, `launchctl`
  and `pkill` by rule. Grok's `Bash` rule is a character-for-character prefix
  when it holds no `*` and a whole-command glob when it does, and a prefix has
  no word boundary (`Bash(su)` matches `supabase`), so a program is written
  with a wildcard and a space (`Bash(su *)`), a one-word rule also as the bare
  prefix so the program on its own is refused (`Bash(reboot)`), and a rule's
  other words as globs that may sit anywhere after it
  (`Bash(git *push*--force*)`, which catches `git push origin main --force`).
  The bare prefix is a character prefix, so a two-letter program that starts
  other common ones (`su` of `sum`, `dd` of `ddrescue`) is written with its
  arguments alone. A rule holds its other words as anywhere-globs, so it also
  refuses a command that merely holds them in that order. A rule the text cannot express is left out
  and named in `REFERENCE.md`: a pipeline (`curl … | sh`), a word that must
  equal a whole path (`rm -rf /`, `rm -rf ~`), and a paren, brace, `$`, backtick
  or `|`.
- An MCP server the run is given whose tools an `allowMcp` list does not name
  is denied by `MCPTool(<server>__*)` where Grok's rule text can name it, for a
  level below `full`. The harness carries only `full`, where an unlisted MCP
  tool is allowed, so a full run gets no such rule; a profile with no `allowMcp`
  list leaves MCP tools outside the profile and gets none either. A
  server whose list names some of its tools cannot be expressed: Grok's rules
  have no "all but these", so those other tools can still be let through by a
  person's own allow rule, and that is the gap stated next.

The harness carries only the **`full`** access level, and a profile with any
other level or with `readOnly` is refused at its start, as `agy`'s is: Grok runs some calls without
asking (its own read-only commands, and whatever the person's allow rules in
`~/.claude` or `~/.grok` let through), so a level that asks cannot be answered
for every call. At `full` every profile deny is a `--deny` rule, which Grok's
own docs put above any allow rule whatever the source. A profile with
`readOnly` is refused at its start, as `agy`'s is, because a read-only working
directory asks about shell writes Grok runs without asking. A chat at `full`
reaches grok, and a chat below it does not offer the agent. A chat that lowers
its level while a reply runs stops that run as `failed` with the reason
`access`: every call Grok asks about is judged again under the new level, but a
call it runs without asking is not judged at all, so the run cannot be held to a
level it was not started with. Two gaps are left,
both stated in `REFERENCE.md`. A person's own `allow` rules in their `~/.claude`
or `~/.grok` settings, and the grants Grok's own interface saved, can let through
a call the profile allows but never lifts a `--deny` rule operad wrote. And a
deny Grok's rule text cannot spell — a pipeline, or a word that must equal a
whole path — is not enforced by a rule.

Grok did not load skill directories a client gives it, and the ACP client has
no message into a running turn for it, so the harness declares neither
`loadsSkills` nor `takesMessagesMidRun`; the step lists skills in the prompt
(D9).

The harness declares `agentMissing` for a `grok` that is not on `PATH` (D14).
Its check reads `grok --version`, refuses a version below the floor 2.0.21 (the
only one verified), and asks `grok whoami` about the login, which operad reads
as words and never as a credential: `Logged in as …` is signed in, `Not logged
in` is not. A signed-out Grok answers with a zero exit, so the exit code tells
nothing, and a session it refuses says `Authentication required`. A version or
sign-in answer that cannot be read is a failed check, and the sign-out is
reported as not set up. Its `signedIn` answer is the same `whoami` answer, kept
briefly; a caller that asks afresh takes a new answer. A session Grok refuses
because the person is signed out is a failed step that names `grok login`,
Grok's own command, as its `signInCommand` (ADR 0027 D7).
