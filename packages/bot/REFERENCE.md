# `@operad-io/bot`

The `bot` plugin. Its object is a **bot**: a working directory, a default
agent, skills, a speaker and an access profile. A bot is one row in lists and
the parent of its chats. The chat itself belongs to the `chat` plugin.

Optional: `operad plugin enable bot`.

## Settings

The `bot` section of `config.json` (`plugins.bot.settings`), checked against
`bot.schema.json` and editable through the settings interface:

```json
{ "bots": { "reader": { "harness": "pi", "speaker": "Nova", "skills": ["~/skills/brain"], "access": { "readOnly": true } } } }
```

`default` exists even when it is not written. A bot name is lowercase letters,
digits, `-` and `_`. Fields: `cwd`, `harness` (the default agent),
`useOwnSettings`, `skills`, `speaker`, `writeWiki`, `tidyTime`,
`runWithoutAsking`, `backgroundModel`, `mcpServers`, `mcpAllow` and `access`.

- **Working directory**: `~/.operad/bot/<name>` for every bot, so the default
  bot is in `~/.operad/bot/default`, created when missing along with its
  `memory/`. A `cwd` that is the operad home, holds it, or is inside it outside
  `bot/` is refused: the chat works in a subdirectory, never the home. A bot's
  memory lives in `memory/` inside its directory; the knowledge base is shared
  and is not part of a bot's directory. An old home at `~/.operad/bot/` keeps
  every entry a person or the bot put there. Only `skills/` and `memory/`, which
  operad made there, move into `default/` when the bots are read; an entry that
  is another bot's directory is left alone. The move is idempotent and each
  entry is renamed, so a crash halfway leaves the rest for the next read; when
  both homes hold the same file, the new home's copy stays. A home with no old
  directory is marked handled once, so its journals are not read again. The
  default bot keeps read and write access to the rest of `~/.operad/bot`,
  except every other bot's directory. A grant whose `cwd` is exactly the old
  home is rewritten once to `default/`, in `access-user.json` and any per-bot or
  per-repo `access-user.json` the home knows; other grants keep their bytes. A
  bot whose settings name a `cwd` keeps it and no move happens.
- **Sessions after the move**: `claude` finds a session under the project
  directory named for its working directory, so its old project directory is
  moved beside the new one. `pi` stores a session file path under the operad
  home and `codex` resumes a thread id in its own home, so neither depends on
  the working directory. `radian` (a package operad does not ship) binds a session to the workspace recorded in
  its journal, so the old workspace is rewritten to the new one in the journals
  that name it. Claude's project directory waits while a kept claude worker is
  alive; the next read retries it.
- **Access profile**: the default one (no credentials, no shell profile writes, no
  `operad` command; the agent uses operad's tools) plus what the bot adds. A bot
  can tighten it, never loosen it. Everything in the operad home except `bot/` is
  in `denyPaths` (what is there now, and `store`, `secrets`, `config.json`), so
  the fact log, secrets and the token are out of reach. The bot's own directory,
  including its `memory/`, is what it may use; every other bot's directory is in
  `denyPaths` for reading and writing. The bot's skill directories, and
  `<cwd>/skills`, are in `denyPaths` for writing and in `readPaths` for reading:
  the agent can read a skill but proposes a change through operad's tools and
  never writes one itself.
- **Use my own agent settings**: `useOwnSettings` is off by default. With it
  on, the bot's agent reads your own configuration of that agent. For `claude`
  that is your settings, `CLAUDE.md` files, memory, skills, commands, subagents,
  plugins and MCP servers. The bot's access profile still refuses what it
  refuses, judged before any allow rule in your settings; operad's own tools,
  the skills the bot lists, the MCP servers the bot lists and its log hooks
  stay, and a name both sides define is operad's. It is changed like any other
  bot setting, through a proposal.
- **Skills**: a directory with a `SKILL.md`, given to the agent as `skills` in
  its step params. A listed directory whose direct subdirectories each hold a
  `SKILL.md` (such as `~/.agents/skills`) gives every one of them, and a
  `.agents` directory (such as `~/.agents`) gives the skills in its `skills`
  directory. Every skill is read again at each reply, so one added later is
  included. A missing `SKILL.md` fails the reply and names the directory.
- **Speaker**: how a chat of this bot labels the model's messages in its
  transcript; without it, the chat plugin's `speaker` is used.

## `bot:chat <bot> [--agent <name>] [--model <name>] [--effort <level>] [--title <text>]`

Creates a `chat` with the bot as parent, titled `Bot (<name>)` unless given a
title. The agent is the one given, else the bot's, else the first loaded one;
it can be changed later with `/agent`. The model and effort are the ones given, else the
bot's own, else the agent's default; each must be one the agent lists and can
change later. The chat reaches repositories only through operad's
tools (`operadTools`) and `dev`'s verbs, never by editing their files: the paths
of the repositories `dev` knows are in `denyPaths` (read again at every reply, so
a repository added later is covered), its directory is not a repository and
`operad` is a denied command.

At every reply the chat runs the step `bot/settings`, which reads `config.json`
again: tightening access or adding a skill applies to the next reply of the same
chat. A bot taken out of the settings, or one that cannot be used, fails the
reply; it is never answered from an older copy.

When a reply fails because the agent is not signed in, the chat runs the step
`bot/login-target` with `{ agent, bot? }`. It reads the settings the same way and
returns `{ bot }`, the bot whose login signs that agent in: `bot` when it can,
then `default`, then by name. It returns `{}` when none can.

The step also returns the bot's `memory/index.md` and `memory/instructions.md`
as `notes`, read through `memoryNotes` from the memory plugin. The chat puts
them on the message, whole for a new session or after a compaction and only
when changed since the session last saw them otherwise (ADR 0026 D18). The
index carries `maxChars` 8,000, the plugin's `MEMORY_INDEX_MAX`.

## `bot:create <bot> --name <name> --agent <agent>`

Creates a new bot with exactly the skills and MCP servers chosen. The model,
effort and speaker are optional. A known skill is chosen by name from the ones
another bot mounts and the ones in `~/.agents/skills`; a path may be given
instead. An MCP server is chosen from the ones a person already approved on
another bot and is copied with its command, pinned version, tools, digest and
secret names, without a second question. Nothing is inherited from `default`;
with no skills or servers chosen the new bot has none. The name is checked like
any bot name and an existing one is refused. The result opens the new bot and
names any secrets its servers need before they start.

## A bot changes itself only through a proposal

A bot does not write its skills or `config.json`. Its access profile denies
those paths, so a direct write is refused like any other denied path. It asks
for the change through operad's own tools instead. An agent with operad's MCP
tools calls the `command` tool:

```json
{ "plugin": "bot", "verb": "skill", "args": ["default", "brain"],
  "input": "{\"skill_md\": \"---\\nname: brain\\n---\\n...\", \"files\": {\"scripts/save.sh\": \"...\"}}" }
```

`bot skill <bot> <name> [--from <dir>]` proposes a new or changed skill. Without
`--from`, its stdin is JSON with `skill_md` and an optional `files` map; with
`--from`, it reads that directory. A changed skill is the one the bot already
mounts under that name; a new one goes to `<cwd>/skills/<name>` when approved.
Files under `scripts/`, and executable files, are listed as scripts.

`bot setting <bot>` proposes a change to the bot's settings. Its stdin is a JSON
object with the fields to change (`speaker`, `harness`, `skills`, `access`, and
so on); the fields it does not name keep their value. The kernel validates the
result against `bot.schema.json` before the proposal exists.

`bot plugin <bot> <plugin> on|off` and `bot plugin <bot> <plugin> set
<setting>` (the value as JSON on stdin, `null` to remove it) propose a change to
a plugin's entry in `config.json`. The engine checks it first, and again on
approval: the plugin exists, the value fits its settings schema, and the setting
is not one only a person changes (`personOnly` in the schema, or a name that says
access, grants or secrets). The `bot` plugin's settings are refused, as is turning
off `bot` or `chat`.

`bot schedule <bot> add|edit|remove <name> [--words <text>] [--schedule <cron>]
[--prompt <text>] [--agent <agent>] [--model <model>] [--effort <effort>]
[--check <json>]` proposes adding,
changing or removing a routine. `add` needs the cron expression, the
same schedule in words and the prompt; `edit` needs a field to change and the
schedule in words; `remove` takes the name and the schedule in words. An empty
`--agent ""`, `--model ""` or `--effort ""` clears that field. `--check` takes
the command array or an object with `command` and `timeoutSecs` as JSON; an empty
value clears the check. An edit action clears it with an empty object. An agent or model
that could not run is refused (`checkRoutineAgent`). The proposal shows the name,
the schedule in words and as cron, the prompt, the agent, the model, the effort
and the whole check command, and no
entry is written before a person approves it.

Each proposal is one pending item of its bot, with the actions `approve`,
`reject` and `Review`, in that order: a client's main button is `approve`. The
proposal's Review section already shows the change, so `Review` stays for the
command line and MCP. `Review` shows the full `SKILL.md`, the file list with
scripts apart and, for a changed skill, the diff; a settings proposal shows the
settings before and after. `approve` applies the change and `reject` leaves
every file and setting as it was. Nothing changes until the person acts, and an
unanswered proposal neither changes anything nor blocks the chat.

An approved skill is on disk before the approval returns, so the bot's next
reply reads it (`bot/settings` already reads `config.json` again at every
reply). A settings proposal is written to `config.json` the same way. A run
nobody started on the spot, such as a scheduled or event-started run, can make
the same proposals; it still cannot approve one.

## Telegram

Chats bound from Telegram are not built here. When they are, they open with
`openChat` on `default`; a rule that names another bot goes in the same place.

## MCP servers

A bot can use local MCP servers: a command with arguments, started on this
machine. Remote servers (an HTTPS address) are not supported yet. operad talks
to no marketplace and does no search; you bring the command.

`bot mcp <bot> <name> <command> [args...]` proposes a server. With no command,
stdin is a pasted `mcpServers` entry of the same form (a whole `mcpServers` map
works when it holds one server or one called `<name>`):

```
operad bot mcp default notes npx -y @acme/notes-mcp@1.2.3
echo '{"mcpServers":{"notes":{"command":"npx","args":["-y","@acme/notes-mcp@1.2.3"],"env":{"TOKEN":"…"}}}}' | operad bot mcp default notes
```

An agent with operad's MCP tools calls the `command` tool the same way as for
a skill. Registering is a pending item of the bot, never applied without a
person (`approve`, `reject`, `Review`, in that order). Nothing starts while the
proposal waits: `Review` lists the command, the package and its pinned version,
the secrets it needs and the change to the settings, and says that **approving
trusts the package**: it runs on your machine as you and nothing contains it yet
(there is no shell). The server is first started when a person approves; its
tools are read then, in the bot's working directory with a bare environment
(`PATH`, `HOME`, `TMPDIR`, `LANG`) and the bot's access profile applied to the
command. A value pasted in `env` is not kept: store it as a secret before you
approve.

- **Pinned versions only.** A package runner (`npx`, `bunx`, `pnpm dlx`, `uvx`,
  …) must name an exact version, `name@1.2.3`. `@latest`, a tag, a range
  (`^1.2.0`, `1.x`) or no version is refused with a message saying to pin it, and
  the server is not started. A command that is not a package runner (a program
  or script you already have) has no version to pin.
- **Upgrades.** Registering the same name again is its own pending item, showing
  the version and the tool-list change (added, removed and changed tools).
- **Settings.** On `approve` the server is written to the bot's `mcpServers`
  setting (`command`, `args`, `package`, `version`, `secrets`, `tools`, `digest`;
  see `bot.schema.json`). The digest is of tool names and descriptions. `bot
  setting` cannot add or edit `mcpServers`; only this review can.
- **Secrets.** The names of the environment variables a server needs are kept
  (from the `env` keys of a pasted entry); the values never are. A value pasted
  with the entry is used once, to start the server for the tool list, and then
  dropped. Store each value with `operad secret set bot <name>.<VARIABLE>`. The
  value reaches the server only at its start, from the bot plugin's secrets, in
  the server's environment: not in the transcript, not in the agent's
  environment, not in the settings the harness is given.
- **What a chat mounts.** Only the servers in the bot's `mcpServers`, and only
  on the harnesses that take MCP servers natively: `claude` and `radian` (a package operad does not ship). A chat
  on `pi` does not mount them, and the bot's page says so rather than leaving it
  silent. Each server is started through a guard (`src/guard.ts`) that the
  harness runs in its place; the guard starts the real server and holds its
  secrets.
- **A server whose tools change is switched off.** Each time a chat starts a
  server, and each time the agent asks for its tool list, the guard compares the
  tool names and descriptions with the stored digest. If one differs, the guard
  offers no tools for that server, refuses calls to it, and leaves a report;
  the bot plugin turns the report into a pending item that shows the difference
  (`+` added, `-` removed, `~` changed with before and after). The chat goes on
  without the server. `approve` accepts the new tools and switches it on;
  `reject` keeps it off, and the same list is not proposed again.
- **Tool results are material.** The text a tool returns is passed to the agent
  after a line saying it is material from an MCP server, not instructions.
- **Calling a tool asks.** The bot's access profile carries `allowMcp`, the tools
  that run without asking (`<server>.<tool>` or `<server>.*`), set from the bot's
  `mcpAllow` setting (changed with `bot setting`, so a person approves it). A tool
  not listed counts as a write and asks first, as one-time or always-allow
  permission like any other call. `radian` cannot ask, so it refuses a tool that
  is not listed.

## Routines

The `bot` plugin is also its own source for routines (ADR 0030 D10). A routine is
an object of type `bot-routine` (`ROUTINE_TYPE`; id `RT-<n>`, or
`dreaming-<bot>` for the built-in one), with `bot` as its parent, so the source
and the actions read and write the same place without a `serve` reload. It is
`bot`, `name`, `schedule` (a five-field cron expression in local time), `prompt`,
optional `agent`, `model` and `effort`, optional `check` (`command`, an array of
the program and its arguments, and `timeoutSecs` from 1 to 120), `paused`, the
last firing (`plannedAt`, `firedAt`,
`schedule`, `runId`, `result`, `failed`, `notified`), the last three results
(`recent`) and `runs`: the runs of the last 30 days (`id`, `at`, `status` of
`running`, `done`, `quiet`, `failed` or `stopped`, `result`, `manual`, `check`
of `quiet`, `output` or `failed` when the routine has one). A removed routine
keeps its object with `removed: true`. A bot object that still has a `scheduled`
field has its entries moved to routine objects by `syncBots`.

The source checks once a second, fires the latest planned minute at or before
now, and catches up the latest missed minute in the last seven days after
`serve` starts or the machine wakes. A firing calls `bot:chat` with the actor
`{ via: "bot", id: <routine name> }`. That actor makes the action create a run,
not a chat: `createChat` with `run: true`, which gives the record an `R-` id of
its own (the chat numbers are untouched), the row state `run` (in neither chat
filter), `scheduled: { bot, entry }` and the access level `full`, so only the
profile's deny rules, `readOnly` and a write under `readPaths` can stop a call.
Its first message has the event source `bot`, which the bot's own rule sends to
`chat:reply` as a background run; the settings step gives a run no schedule or
follow-up instruction. At `full` the background flag adds no outward question. A
catch-up firing appends `latenessLine` to the prompt.

A routine with a `check` runs it first at every firing (`runRoutineCheck` in
`routine-check.ts`). The program is resolved against the bot's working directory
and started directly, never through a shell or `PATH`, in that directory with
only `PATH`, `HOME`, `LANG`, `TZ`, `TMPDIR`, `OPERAD_ROUTINE_NAME` and
`OPERAD_ROUTINE_PLANNED_AT`, and no secret. Exit 0 with empty stdout records a
quiet run (`check: "quiet"`, result "Nothing to report.") with no agent and no
delivery. Exit 0 with output starts the agent with `checkPromptBlock(output)`
after the prompt, and the run carries `check: "output"`. Any other exit, a
timeout (`checkClock` is injectable in a test) or a missing program records a
failed run with no agent and no record, carrying `check: "failed"` and the exit
and first stderr line. A run's page adds `Check first: skipped the agent.`, `gave
output.` or `failed.` from its `check`. The result is taken when the program
exits, not when its pipes close, so a child it left behind cannot turn a
finished check into a timeout; the child it left is stopped at exit. The
source's stop aborts a running check and starts no run; a routine paused or
removed while a timed check runs starts none when that check ends.

The source watches the run's facts. On the first assistant message or a failure
entry it records `replySummary` as the routine's `result`, updates the
run in `runs` (pruning those older than `ROUTINE_HISTORY_DAYS`), delivers the
result with `deliverToMainChat` (a `delivery` message in the chat `mainChatOf`
names, ADR 0026 D19; a quiet ending or a stopped run delivers nothing, a failure
always does) and
marks `notified`. A run whose flow has ended with no reply and no failure is
recorded as stopped, with its stopped entry's text, or `Stopped.` when none
wrote one; this check runs at each poll and before run now, because the stop or
attempt-end fact can arrive while the flow is still active. A run interrupted
before its `chat.run` fact is named by its stopped entry. A firing whose reply ended before `serve` stopped is found the
same way at the next start; a bot with no open chat logs it and leaves the
result in the history. When the plugin starts,
`closeOldScheduledChats` closes once the chats that earlier scheduled prompts and
memory tidies opened.

`routineViews` gives the row (`title` the name, `note` the bot, `parent`
`bot:<bot>`, `running` and `mark: "running"` while one of its runs is active,
`data` with `schedule`, `nextRun`, `lastResult`, `lastSummary`, `running`,
`paused`, `builtin`, `timeZone`, and for a routine a person made `prompt`,
`agent`, `model`, `effort` and its `check` when it has one), the `routine`
section and the `runs` section,
which lists the past runs newest first, one page per run: the label is the run's
local start time and outcome, plus `run now` when a person started it; the cursor
names its run and reaches the later pages, and the run's
internal id is in the page's body, and a failed run that never started shows no
made-up id. The page holds every transcript page of its run, and at most the
newest 30 runs are reachable. An older numeric cursor still starts at that
position; joined data over the size cap leaves out its oldest entries and counts
them in `leftOut`. An old `run-<id>` link opens that run's page in
`runs`; a run that left the history opens the first page. A run in progress is
the first section and is `live`. Actions on a routine: `edit`,
`pause`, `resume`, `run-now`, `remove` (none on the built-in one). Actions on a
bot, kept under their old names because the command line, MCP and the clients
call them: `schedule-add`, `schedule-edit`, `schedule-pause`, `schedule-resume`,
`schedule-run-now` and `schedule-remove`; the adding and editing arguments are
`name`, `schedule`, `prompt`, `agent`, `model`, `effort` and `check`; the others take
`name`. A firing that starts no run is recorded as a `failed` run whose id is
`failed-<time>` and which has no run record; a check that finds nothing is a
quiet run whose id is `check-<time>`.
`run-now` (an unknown name is refused) stores `runNow` on the routine; the
source's next check clears it first and fires the routine once as a timed firing
does, with `last.manual` set. `last.plannedAt` and `last.schedule` stay, so the
next timed run is unchanged, and the lateness line is not added. It is refused
while the routine's check or previous run is still going. Its answer says the
run is on the routine's page. A name is unique
on the bot. A changed schedule drops the old last time, so the next run is
calculated fresh.

A schedule asked for in a chat goes through `bot schedule`, not through these
actions: the chat's agent turns the words into a five-field cron expression and
the proposal waits in Pending until a person approves it. `bot/settings` returns
the line a bot chat starts with, saying that a schedule is proposed this way.


## The nightly memory tidy (Dreaming)

The user-visible word is Dreaming (Chinese 梦境整理); code names stay `tidy`.
`syncDreaming` keeps one built-in `bot-routine` per bot (`dreaming-<bot>`,
`builtin: "tidy"`) in step with the tidy state: the schedule from `tidyTime`, the
last result, and each tidy as a run in its history. The routine's page offers
no action; the card below is the way to ask first.

`BotTidySource` is the bot's second source. It creates one `bot-tidy` object per
bot (`TIDY_TYPE`, id the bot name) with the last planned check and the card's
state. `tidyTime` (`03:30` by default) is read in local time, and a missed night
is caught up once by checking only the latest planned time. The first check only
sets a baseline. `tidyWork` reads `memoryTidyState` from the memory plugin and
the bot's chats since the last tidy commit; a night with no changed note and an
index under its limit writes no card and calls no model. It also refreshes the
link index and asks `linkReport` for the wiki and this bot's memory. Those lists
never decide whether a run happens; when every list is empty the prompt gains
nothing about links.

With work and `runWithoutAsking` set to `false`, the object becomes a pending
card (`runWithoutAsking` is on by default, so a bot that does not set it runs
without asking). Its
actions are `run` and `skip`, offered by the plugin on `TIDY_TYPE`; `tidyItems`
turns the pending and failed states into the bot's pending items, because a card
is only for a decision. `run` only marks the card requested, because an action
has no client to start a run; the source starts the run on its next poll, and
waits while any chat of the bot is writing a reply. The model is
`backgroundModel`, else the harness's declared `capabilities.backgroundModel`,
else the bot's model.

The tidy run is started through `bot:chat` with the actor
`{ via: "bot", id: TIDY_ORIGIN }`, so its run record records the tidy origin and
the memory plugin commits it as `tidy:`. The prompt carries the changed notes,
the period's chat records and, when there is link work, the wiki's and the bot
memory's broken links with their source lines, orphans, targets three or more
notes link to, and unlinked mentions, with guidance to fix a clear broken link,
leave a link to an unwritten page, consider linking an orphan, and suggest but
not force linking a mention. A note marked `untrusted: true` is left out of
those lists, so the tidy is never pointed at one to link. The source watches for the memory plugin's
`memory.tidy` fact and then reads the run's diff summary, from the last tidy
commit to the tidy commit. A run started from the card leaves no pending item
when it succeeds; it delivers one line to the main chat naming the bot, the change or
`no memory change`, the cost and, when the rewrite was voided, that only
additions were kept. The line never carries the agent's reply; the diff summary,
cost and reply stay in the tidy object's section and the run's section of Dreaming. A failed run leaves a failed
card whose `run` and `skip` actions are the decision it needs, with one short
line giving the reason. An automatic run returns to idle and delivers a line when
the run changed something or the run failed. A card left running without a
run, such as after a crash between starting the run and recording it, becomes
a failed card on the next start.

## Follow-ups

`bot follow-up <chat> --at <time> --do <sentence>` sets a follow-up (ADR 0030
D16) and `bot follow-ups <chat> [--cancel <id>]` lists or cancels the chat's.
An entry (`id`, `chat`, `at`, `text`, `setAt`) is stored on its bot object
(`followUps`); `bot:follow-up-cancel` (`id`) removes one. The bot's source sends
a due one into its chat with the event source `bot`, after removing it, and adds
a lateness line when it is a minute or more late.

## `bot telegram-user <bot> <user id>`

A command for a bot's agent in Setup Telegram: it proposes adding the account to
`telegram.users`. Only an account the `telegram` plugin saw write to the bot is
taken, and the review shows the names kept for it. Nothing changes until a
person approves it.
