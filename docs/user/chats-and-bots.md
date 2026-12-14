---
description: Chats with an agent, bots, their commands, settings, MCP servers and proposals.
---

# Chats and bots

A chat is a long conversation with an agent. A bot is a working directory, a
default agent, skills, a speaker and an access profile; a chat on a bot uses
them, and a chat on a repository does the repository's work. Both are objects
from plugins: `chat` owns every chat, `dev` opens one on a repository, and
`bot` opens one on a bot.

## Why it exists

Working with an agent is usually a long exchange, not one command. A chat keeps that exchange in operad: you send messages from the command line, the terminal UI, iOS or Telegram (see [Telegram](telegram.md)), and every one lands in the same transcript. operad keeps its own record of the messages, so the history of a chat does not depend on the agent's session files; a cleaned or compacted session does not erase it.

A bot exists for chats that are not about a repository. It fixes, in one place, the working directory, default agent, skills, speaker and access profile that such a chat uses, so you can keep several bots with different permissions, for example a read-only one. Because a chat reads its bot at every reply, tightening a bot or adding a skill does not need a new chat.

A bot's directory is `$OPERAD_HOME/bot/<name>`; the default bot is `$OPERAD_HOME/bot/default`, beside the other bots rather than above them. Its `memory/` directory is made when missing; the `memory` plugin gives it a git history and mounts the `memory` skill for every bot, and the shared wiki is outside a bot's directory so all bots use one. See [Memory and the wiki](memory.md). A bot may read and write its own directory and its memory, and every other bot's directory is refused for reading and writing. The default bot's old home at `$OPERAD_HOME/bot` is not emptied: only the `skills/` and `memory/` directories operad made there move into `$OPERAD_HOME/bot/default`. Every other file and directory a person or the bot put in the old home stays where it is, and the default bot may still read, write and run there; only another bot's directory is refused. Grants in `access-user.json` whose working directory is exactly the old home are rewritten once to `$OPERAD_HOME/bot/default`; grants for other directories are unchanged. A bot with a written `cwd` keeps it.

The plugins are deliberately cautious. A chat on a repository is read-only until you agree to open a worktree (unless the repository sets `workIn` to `branch`: then the chat works in the main clone at its access level; the same in a folder without git, where there is no worktree to open and the chat may change the folder's files at its access level). A bot cannot change its own skills, settings or MCP servers; it can only propose a change, and nothing on disk changes until a person approves.

## How it works

1. A chat is opened by a plugin: `dev:chat` on a repository, `bot:chat` on a bot. The agent is chosen then; it, the model, the effort and the access level can be changed later with `chat:agent`, `chat:model`, `chat:effort` and `chat:access`.
2. `chat:send` records a message. A message is an event whose source is `ios`, `telegram`, `cli`, `tui` or `other`, and the `chat` plugin's own rule starts `chat:reply` for it (see [Chats](#chats)).
3. `chat:reply` takes the messages that no reply answers yet from the chat's own record, continues the agent's session, and records the reply. A message sent while the reply is being written is given to the agent in that same reply when its agent takes messages mid-run (`claude`, `pi`, `codex`); otherwise, or when it has an attachment, it waits for the next round as a **queued** message. If messages are still waiting it goes round again, at most 20 rounds. Without `operad serve` the message is only recorded and is answered when `serve` runs. A reply being written can be stopped; its half-written text stays in the transcript, and `/retry` answers the last message again after a failed or stopped reply. A `pi` chat retries a failed model request by itself with pi's bounded backoff; the live transcript shows the attempt, the time of the next try and why, and a successful retry leaves no line behind.
4. While the agent works, the `transcript` section shows the messages, tool calls and the unfinished text of the current reply. When the agent itself needs a decision or a detail from you (`claude`, `pi`, `codex`), its question is a pending item on the chat too: one or more questions, each answered with a choice, your own words where the question takes them, or skipped. The answer goes back to the agent and is not a chat message; an item you answer late still reaches the agent, which carries on from there.
5. Each tool call is checked against the chat's access profile with the chat's access level composed into it (see [Access](access.md) and [Access level](#access-level)). For a bot chat the profile is the default profile plus the bot's own `access` settings; the bot's settings are read again at every reply (see [Bots](#bots)).
6. A chat on a repository starts in the main clone as read-only. A write, or a command that is not known to only read, becomes the worktree question, which offers Allow once, Always allow, Deny and opening a worktree; the worktree offer has `dev` open `work/chat-<id>`, ends the asking reply and answers the same message again there, so the agent continues with write access.
7. When a bot proposes a skill, a settings change, an MCP server, a routine, a change to a plugin or a Telegram account (`operad bot skill`, `bot setting`, `bot mcp`, `bot schedule`, `bot plugin`, `bot telegram-user`), a `bot-proposal` object waits in Pending. `bot:approve` applies it and `bot:reject` drops it (see [Bot objects and proposals](#bot-objects-and-proposals)).
8. `chat:close` records `chat.closed`; the transcript stays readable and `chat:send` is refused.

## Chats

A chat belongs to the plugin that opened it. `dev` opens one on a repository:

```sh
operad dev:chat --repo operad --title "The build" [--agent pi]
operad chat:send C-0001 --note "why does the gate fail on main?"
operad show C-0001 --section transcript
```

`dev:chat` offers `claude` and `pi` as agents (the first one loaded when
`--agent` is left out): they can stop a tool call before it starts, which a
read-only chat needs. A repository chat starts at `plan`; a bot chat starts at the bot's
`bot.bots.<name>.accessLevel` (`edits` unless set), except a run of a routine,
which starts at `full`. The
access level is changed in the chat with `/access <level>` (see [Access
level](#access-level)). `bot:chat` offers every loaded agent; its default is
the bot's `harness`. A bot that names none uses `claude` while it is installed
and signed in, else the first loaded agent that can take the chat's access
level. When that first agent is `claude` and it says it is signed out, another
agent that is signed in and can take the chat is used instead, `pi` before the
others. `agy` and `grok` are never chosen by this default: a person names one as the
bot's `harness` or as a chat's agent when they want a chat on Antigravity or on
Grok. A model `claude` does not list is taken by an agent that lists it, `pi`
first; when no agent lists it, the chat stays on `claude`. A chat keeps its agent until a person changes it. `chat:agent` changes it to another loaded agent at the next reply, and a reply being written is not interrupted.

A chat has these actions:

| Action | Arguments | What it does |
|---|---|---|
| `chat:send` | `note`, `attachments` (uploaded file refs), `ref` | Records a message and starts the reply. The message may be only attachments. Prints `sent <message id>`; with no `serve` it prints `recorded <id>; it is answered when operad serve runs`. A closed chat refuses it. |
| `chat:withdraw` | `message` | Withdraws a queued message before any run takes it. The message leaves the transcript, is not sent to the agent, and one history entry says it was withdrawn. A message a run has taken is refused. Prints `withdrew message <id>`. |
| `chat:edit` | `message`, `text` | Changes the text of a queued message before any run takes it; its attachments stay. A message a run has taken is refused. Prints `changed message <id>`. |
| `chat:agent` | `agent` | Changes the agent the next reply uses; the agent must be loaded. The next reply starts a new session of that agent, handed the transcript of the chat's current session, or resumes that agent's own session with only the messages it has not seen when the chat used it before (see [Changing the agent](#changing-the-agent)); prints `chat <id> now uses agent <agent>; the next reply starts a new session`. A closed chat refuses it. |
| `chat:model` | `model` | Changes the model the next reply uses. The model must be one the chat's agent lists; prints `chat <id> now uses <model>; the next reply uses it`. |
| `chat:effort` | `effort` | Changes the effort the next reply uses, from the agent's list; prints `chat <id> now uses effort <effort>; the next reply uses it`. |
| `chat:access` | `level` (`plan`, `ask`, `edits` or `full`) | Changes the access level of the chat; every tool call from then on uses it, including a reply being written. Prints `chat <id> now uses access level <level>; replies follow it`. See [Access level](#access-level). |
| `chat:stop` | none | Stops the reply being written. What was written stays in the transcript, marked stopped. Messages that arrived meanwhile stay unanswered and no new reply starts by itself; prints that and points to `/retry`. With no reply running it says so and changes nothing. The client's button word is **Stop**. |
| `chat:new` | none | Starts a new agent session in the same chat. The transcript stays; the next message goes to an agent with no earlier context (the bot's memory notes still ride on it), and the `Context used` figure is empty until that reply. Refused while a reply is being written. |
| `chat:retry` | none | Answers the last message again after a reply failed, was stopped or was interrupted. It appears only while it would answer: the chat is open, a message waits for a reply and no reply is being written. The failed or stopped attempt stays in the record and the agent's session continues. Otherwise typing it says why and starts nothing. |
| `chat:status` | none | Shows the agent, the model and effort in force, whether a reply is being written and since when, how many messages wait, the session's cost and token usage, and the last reply's usage and time to first output. It reads only, costs no tokens and works while a reply is being written. An agent that reports no cost leaves it `unknown`. |
| `chat:close` | none; asks to confirm | Records `chat.closed` and ends the chat. Prints `closed <id>`. The transcript stays readable; no other action appears. |

### Changing the agent

`chat:agent C-0001 --agent claude` changes the agent of a chat, or `/agent claude` in the chat. The change takes effect at the next reply: a reply being written finishes on the agent it started with. The values are the loaded agents, and a change to the agent the chat already uses changes nothing.

The next reply starts a new session of the new agent. Its starting text is the transcript of the chat's current session: the messages and replies since that session began, unchanged, built from the chat's own record without a model call. What the earlier agent read through its tools is not in that transcript, so the new agent reads those files again. When the transcript is longer than half of the new agent's model window, or the window is not known, the starting text is instead the short brief that `/new <goal>` would make, written by the earlier agent from its session. The earlier agent's session reference stays on the chat.

If the chat used the new agent before, the next reply resumes that agent's own session instead of starting one. operad keeps, beside each agent's session, the last chat message that session has seen, and gives the agent only the messages and replies after it, unchanged. When those messages are longer than half of that agent's model window, or the window is not known, or the agent's session is gone (the agent reports that it no longer exists), the change starts a new session as above. A chat that changed agents before operad kept this cursor starts a new session; nothing is migrated. `/new` clears the cursor of the current agent together with its session reference.

After the change the model and effort go back to the new agent's defaults, and the `Context used` figure is empty until the next reply. Cost goes on accumulating across agents. An agent that cannot carry the chat's access level refuses the next reply at its start and names the level; it never runs at a lower one.

A message is queued from when it is sent until a run takes it: the messages of
a run's first prompt are taken when it starts, and a message handed to an agent
mid-run is taken then. A chat's row and its `transcript` section carry the
queued messages in `data.queued`, in sending order, with `data.queuedCount`; the
row and the section have neither field when nothing is queued. A client shows
"N queued" above the composer and offers `chat:withdraw` and `chat:edit` on
each of them. A message a run has taken never changes, and both actions refuse
it with a line naming the message.

A line that starts with `/` and names one of the chat's actions runs that action
instead of going to the agent: `/agent claude`, `/model sonnet`, `/effort high`, `/access edits`, `/stop`, `/new`, `/new <what comes next>` (the new session starts with a short brief of the old one for that goal), `/private` (a bot chat only; see below), `/retry`,
`/status`, `/usage` (the `usage` plugin's, when it is loaded), `/close`, `/help`. `chat:withdraw` and `chat:edit` are actions of the
queued message, not chat commands.
The rest of the line is the action's arguments, in the order its fields are
declared; one field takes the whole rest, and with more than one the last field
takes what is left. A `/xxx` that names no action, or a slash later in the line,
is an ordinary message. `/close` asks for the action's confirmation: `/close`
alone does nothing and says to send `/close yes`. `/help` lists the actions this
chat accepts, each with its one-line description, then the skills it can type
by name. Every attempt leaves one entry
in the transcript, naming who typed it, the line and what happened or why it was
refused; that entry is not a message, so the agent never sees it. A command runs
at once while a reply is being written and does not start a reply of its own.
A command works from every client because `chat:send` handles it.

A chat's skills are typed as `/name rest` too. A bot chat can type its bot's
skills; a repository chat can type the skills its `dev.json` gives it. When the
name is not one of operad's commands, the line is an ordinary message to the
agent: an agent that loads skills itself gets `/name rest` unchanged, and any
other agent gets the skill's `SKILL.md` body in the prompt, after a line naming
the skill and before `rest`. The transcript keeps the line as typed. A skill
whose name is an operad command yields to the command. The chat's view carries
`skills: [{ name, description? }]` beside its actions, so a client shows the
skills and the commands from one `GET /v1/objects/<id>` (or MCP `show`); each
description comes from `SKILL.md`.

A message is an event: source `ios`, `telegram`, `cli`, `tui` or `other`, key is
the message id, object is the chat. A routine's first message has the
source `bot`, and the bot plugin's own rule starts `chat:reply` for it. The
`chat` plugin's own rule starts `chat:reply` for the client sources
automatically; a rule of yours in `triggers.json` with the same source and type
replaces it. The reply reads the messages no reply
answers yet from the chat's own record, continues the agent session, records the
reply, and goes round again while new messages still wait (at most 20 rounds).
An ordinary message sent during the reply is given to an agent that takes
messages mid-run in the same reply; a command still runs at once and never
reaches the agent. After a restart a reply that was already recorded is not
given twice.

The `transcript` section is live: it shows user messages, the agent's
intermediate text, `Thinking`, tool calls with their result, duration and a short
output, and the final reply. It shows a reply's lines and any message the reply
takes during it in the order they happened: what the agent did before the
message stays above it and what it did after stays below it, and the message
that started the reply stays above all of them. A message the reply does not
take waits for the next round and shows below the finished reply. An older chat
whose lines were recorded without a time keeps the order it was recorded in. It
also carries how
full the agent's context is
(`used`, the model's `window` when known, and the `model`) from the last
finished reply; the chat's object view carries the same `context`. A new session
leaves it out until the next reply. The clients label it with the approved words
**Context used** and **上下文用量**. A reply that fails leaves one line saying it failed
and why, so a failure is not mistaken for a slow reply.

When the agent is not signed in to a model, the line says so and names the way
forward, in place of the agent's own text:

```text
The reply failed: bot "default" is not signed in to a model. Log in with `operad bot:login default`.
```

For an agent operad cannot log in to (`claude`, `codex`, `agy`, `grok`), the line names the
agent's own command instead, such as ``Sign in with `claude auth login`.`` A
chat with no bot names the agent (`the agent "pi"`) in place of the bot. After
signing in, `chat:retry` answers the message again. A client reads the same from
the transcript's data and can offer a Log in button (see
[A chat's failed replies](http.md#a-chats-failed-replies)). `claude`, `codex`,
`pi`, `agy` and `grok` are recognised; with `radian` (which operad does not ship), or when pi cannot say whether an expired
credential or the network was at fault, the line carries the agent's text.

While a bot's agent can be logged in to through operad and is signed out,
`operad pending` also holds one item for that bot, `bot "default" is not logged
in to a model`, whose one action is `bot:login`. For a bot that names no agent,
the agent is the one its new chats would use, or one a chat of the bot still
waits for: a `pi` chat with an unanswered message keeps the item after new chats
have moved to `claude`. Logging in from that `pi` chat also sets the bot's agent
to `pi` and writes its model, so the bot's new chats move back to `pi`. The
bot's other actions stay on `operad show bot:default`.

`claude` has no login operad can run. While it says it is signed out, a bot
whose new chats would use it, or that has a `claude` chat with an unanswered
message, has this item, whose one action is `bot:done`:

```text
bot "default": Claude Code is installed but not signed in. Sign in in the Claude Code app, or run `claude auth login` in a terminal, then choose Done.
```

`operad bot:done default` asks `claude` again and says whether it is signed in;
once it is, the item is gone. Answer a message that failed with `chat:retry`.

Tool output is cut in the
transcript; the full output is in a file in the chat's directory. A reply that is
still being written shows its unfinished text and thinking as a `tail`; `mark`
and `after` let a client append only the finished part (see
[Reading a section](http.md#reading-a-section)). While a `pi` chat waits to try
a failed model request again, the live section also carries `retry`: the attempt,
how many there are, when the next one starts and the provider's reason, so a
client can count down.
The records do not depend on the agent's own session files, so a cleaned or
compacted session does not erase the chat's history; the agent's context still
belongs to the agent, which continues its own session.

A `pi` chat compacts its context after a reply when it reaches three quarters of
the model's window. If the compacted context still fills that much, the chat does
not compact again and again: your next message fails with a line saying the chat
is too full to continue. Send `/new` to start a fresh one.

## A stretch that is not remembered

In a chat of a bot, `/private` starts a stretch the bot does not remember, and
`/private` again ends it. While it is on the chat shows
"Not remembered / 不记入记忆". The messages stay in the chat and you still see
them; this is not deletion and not a separate chat. They do not enter the bot's
memory: the bot cannot write a note during the stretch (it can still read its
notes), the memory flush before a compaction is skipped, Dreaming leaves the
messages out, and they are not in the search index, so the bot cannot find them
again. The chat answers `/private` with one of two lines, and Telegram shows the same line
when the stretch starts and when it ends:

- On: `Not remembered / 不记入记忆: on. Messages from here stay in this chat but are not saved to memory or search. Send /private again to end it.`
- Off: `Not remembered / 不记入记忆: off. What you sent meanwhile was not saved, but this chat may still recall it. Send /new to start clean.`

The command is refused while a reply is being written.

The stretch is still in the agent's own session. A compaction could carry it
into later context, so when you end the stretch the chat suggests `/new`; until
then the memory flush is skipped for that session.

A chat's filters are `open` (the default) and `closed`; the kernel adds `all`,
so `operad list chat --filter all` still shows closed chats. A chat on a
repository whose `workIn` is `worktree` works in the main clone, read-only (with
`workIn` `branch` it works there at its access level, below): a shell command runs there only
when it is on a short list of commands that only read (`git status`, `ls`,
`cat`, `grep`, `sed -n`, `bun test`, ...); every other command, and every write
or edit, becomes the worktree question, which names the command or the path.
The question offers Allow once (this call only), Always allow (the exact call
and working directory go into `access-user.json`, so it is not asked again in
any chat), Deny, and opening a worktree. Deny tells the agent the call was
refused because the chat is read-only, and that it should answer in the chat or
use read-only commands. The worktree offer has `dev` open `work/chat-<id>`, and
the chat works there from then on, once; the main clone otherwise stays
read-only. The reply that asked ends, and the same message is answered again in
the worktree, so the agent continues there with write access: a chat at `plan` moves to `edits` with it. A yes that comes
after the reply has ended opens the worktree but starts no second reply. The
transcript says `This chat now works in a worktree.` once. The worktree's changes
reach main only through a task that points at it, through the normal gate and
integrate.

Attachments are files a client uploaded (`POST /v1/uploads`), stored under the
chat's attachment directory in the operad home. A message may be only files.
The transcript shows each as a line with its name (an image as an image, another
file as an `Attachment:` link). The reply gives an image to `claude` and `pi` as
image input (up to 5 MB each) and every file to the agent as a path in the
prompt; the chat's access profile gains read access to that chat's attachment
directory and nothing else. The MCP tools cannot pass a file; a client uploads
it.

An agent can hand you a file the other way: it calls the `chat attach` command
(`operad chat attach <chat> --file <path> [--caption <text>]`), which the chat's
first-session line tells it about. The file is copied at once into the chat's
attachment directory, and the reply being written lists it, with its caption
when one is given. It is refused with one plain line when no reply of that chat
is being written, when the reply's access profile may not read the path, when
the path is not a regular file after links are resolved, when the file is
empty, when it is over 20 MB, and when the reply would carry more than 10
files. A routine's run attaches the same way: its first prompt names the
command, and its files ride on the delivery message in the main chat, copied
there so their links stay after the run's record leaves the history. An
attached file is not put into the agent's context, and the transcript shows it
as it shows a file you sent.

The agent reaches operad through its tools (`list`, `show`, `section`, `pending`,
`answer`, `running`, `history`, `command`, `act`, under the same allow lists as
`operad mcp`), never by running `operad` in a shell.

The same tools let the agent read this manual as it ships with operad
(`operad-docs:<page>`, see [Tools](mcp.md#tools)). A bot chat starts by telling
its agent which page answers what and to read it before guessing a command.

### Access level

Every chat has an access level: `plan`, `ask`, `edits` or `full`. `/access
<level>` changes it, or `operad chat:access <chat> --level <level>`; the level
is recorded on the chat and every tool call from then on uses it, including a
reply already being written, across restarts and clients. A question open when
the level changes is checked again under the new level. A repository chat starts
at `plan` (read-only) and a bot chat at the bot's `accessLevel` setting (`edits`
unless set; one of `plan`, `ask`, `edits`, `full`), except a run of a routine,
which starts at `full`. A chat nobody ran `/access` on follows
the setting at its next reply, so changing the setting moves it; a level a
person chose stays. A bot that sets `accessLevel` keeps its level; in an
existing home, a bot that sets none now starts at `edits`, and so does each of
its chats nobody ran `/access` on, from its next reply. The row shows the level when it
is not the chat's starting level. In a repository whose `workIn` is `branch` ("A
branch in this folder") a repository chat works in the main clone, on the branch
that is checked out, at its level: `edits` and `full` write there, no worktree is
offered and no `work/chat-<id>` branch is made, and `plan` stays read-only. While a task holds the folder (running, waiting for you, ready to merge or paused), a reply is read-only and the chat says a task holds the folder. With
`worktree` ("A separate worktree", the default) the rest of this paragraph
applies. A repository chat that still works in the main
clone and is raised to `edits` or `full` first opens `work/chat-<id>` and moves
there; if the worktree cannot be opened the level stays as it was and the
command says why. A chat already in its worktree applies the level there. `plan`
and `ask` never open a worktree, and `ask` in the main clone keeps the worktree
question for a write. A bot chat at any level works in the bot's own directory,
with no worktree.

| Level | What runs without asking |
|---|---|
| `plan` | Reading, and commands known to only read; a write asks. |
| `ask` | Reading; every write and every command not known to only read asks. |
| `edits` | Reading and writing files in the working directory, a bot's `memory/instructions.md` included; a command not known to only read asks, and so does a write to claude's configuration there. [Git directories](access.md#files-that-can-run-a-command) are not written. |
| `full` | Everything except a call a deny refuses, a write or command a read-only working directory asks about, and a write under `readPaths`; the level adds no question, and ask commands, ask paths, unlisted MCP tools and outward-write questions do not ask. A command the matcher cannot follow (inline code, a shell expansion, a path after a directory change it cannot follow) runs too, unless a deny plainly matches. |

The profile's deny lists still hold at every level, and `readOnly` and a write
under `readPaths` still ask. Below `full`, its own `askCommands` and `askPaths`
rules still ask. At `full` they do not, and a background run does not ask before
an outward write: only a deny, `readOnly` or a write under `readPaths` can stop
a call. The approved words in the interface are **Access** for the menu, and **Plan only**,
**Ask each time**, **Accept edits** and **Full access**
for the levels. `claude` and `pi` carry every level; a chat whose agent cannot
carry a level refuses the reply with a message naming the level instead of
ignoring it. See [Access](access.md) for the profile itself.

## Bots

The `bot` plugin has no tab. Its objects live under Settings: a bot page is that
bot's settings page, and the bots are listed in a section named Bots. A bot is
written in `config.json` under `plugins.bot.settings`; the `default` bot exists
even when it is not written. The section is read at every use, so an edit
applies to the next reply without a restart.

### Setup Operad Bot

The default bot is your assistant, named Operad Bot unless you give it another
`speaker`. In a new home it speaks first: once its agent is signed in, `operad
serve` opens its first chat with **Setup Operad Bot**, one form that asks what
to call the bot and what to call you. Skip either question if you like. What to
call you is added to the bot's `memory/instructions.md`; another name for the
bot appears in the same chat as a proposal, and applies when you approve it.

This happens once. Answering, skipping or closing the chat ends it. A home where
a bot has already replied gets no opening, and neither does an agent that cannot
say whether it is signed in. Run it by hand with `/setup bot` in a chat of the
bot.

A bot is created by the `bot:create` action on an existing bot. It takes the
new bot's `name` and `agent`, optionally its `model`, `effort` and `speaker`,
and the skills and MCP servers to give it. The skills offered are the ones
another bot already mounts and the skills in `~/.agents/skills` when it exists;
a path may be given instead. The MCP servers offered are the ones a person
already approved on another bot: each is copied with its pin, tools, digest and
secret names, and is not asked about again. The new bot has exactly what was
chosen; nothing is inherited from `default`, and one that chooses none has no
skills and no servers. A name is checked like any bot name, and an existing one
is refused. The result opens the new bot, and names the secrets a copied server
needs before it starts. The page of the new bot shows its skills by name and its
MCP servers.

| Key | Type | Default | Allowed values | When it takes effect |
|---|---|---|---|---|
| `bot.bots` | object | `{ "default": {} }` | One entry per bot name | Read when a bot is resolved, every reply. A bot removed from the map is marked removed and its chats stop answering. |
| `bot.bots.<name>` | object | `{}` | The keys below | One bot. A name is lowercase letters, digits, `-` and `_`, and starts with a letter or digit; any other name is `bot "<name>": a name is lowercase letters, digits, "-" and "_", and starts with a letter or digit`. |
| `bot.bots.<name>.cwd` | string | `$OPERAD_HOME/bot/<name>`, so `$OPERAD_HOME/bot/default` for `default` | A path | The working directory of the bot's chats. It must be inside `$OPERAD_HOME/bot` or outside the operad home; another path is refused when the bot is resolved. No bot's directory may hold another bot's or be the same, links followed: both bots of such a pair are refused, with a message that names them, until a `cwd` is changed; the other bots work. A bot directory has a `memory/` directory, made when missing. |
| `bot.bots.<name>.harness` | string | `claude` while it is signed in, else the first loaded agent that can take the chat; a first `claude` that is signed out gives way to a signed-in agent | A loaded agent name | The agent a new chat uses when it names none. An unloaded name is refused when a chat opens: `agent "<name>" is not loaded; the loaded ones are: …`. |
| `bot.bots.<name>.useOwnSettings` | boolean | `false` | `true`, `false` | Every reply: when `true`, the bot's agent reads your own configuration of that agent (see [Using your own agent settings](#using-your-own-agent-settings)). The bot's access profile still refuses what it refuses. |
| `bot.bots.<name>.skills` | array of strings | `[]` | A directory with a `SKILL.md`, a directory whose direct subdirectories each hold one (such as `~/.agents/skills`), or a `.agents` directory (such as `~/.agents`) whose `skills` directory is read that way; a relative path is under the working directory | Every reply; every skill directly inside a listed directory is given to the agent, including one added later, and the agent may read but not change it. A missing or unreadable skill is reported at the reply. |
| `bot.bots.<name>.model` | string | the agent's default | A model the chat's agent lists | When a new chat starts; an unlisted model is refused by name. The chat can change it later with `chat:model`. |
| `bot.bots.<name>.effort` | string | the agent's default | An effort the chat's agent lists | When a new chat starts; an unlisted effort is refused by name. The chat can change it later with `chat:effort`. |
| `bot.bots.<name>.speaker` | string | `chat.speaker` | Any non-empty string | Every reply: how the transcript labels the model's messages. |
| `bot.bots.<name>.mcpServers` | object | `{}` | One entry per local MCP server name | At every reply of a chat on an agent that takes MCP servers natively (`claude`); a server is mounted only when its `digest` is set. `pi` does not mount them yet. |
| `bot.bots.<name>.mcpServers.<name>` | object | none | The keys below | One local server. A name is lowercase letters, digits and `-`, with single `_` between parts; `operad` is reserved. |
| `bot.bots.<name>.mcpServers.<name>.command` | string | required | The program that starts the server | When the first approval reads its tools and when a chat starts it. |
| `bot.bots.<name>.mcpServers.<name>.args` | array of strings | `[]` | The server's arguments | When the first approval reads its tools and when a chat starts it. |
| `bot.bots.<name>.mcpServers.<name>.package` | string | absent | A package name | The package the command runs, when it runs one; recorded from a pinned package command (`npx`, `bunx`, `uvx`, `pipx`). |
| `bot.bots.<name>.mcpServers.<name>.version` | string | absent | An exact version | The pinned version of that package. A tag or range is refused before the server starts. |
| `bot.bots.<name>.mcpServers.<name>.secrets` | array of strings | `[]` | Environment variable names | The server receives each value from the bot plugin's secret store, as `<server>.<variable>`, only when it starts. |
| `bot.bots.<name>.mcpServers.<name>.tools` | array of objects | absent | `{ "name", "description" }` entries | The tools the server offered when a person approved it; compared with the tools it offers at a start. |
| `bot.bots.<name>.mcpServers.<name>.tools.name` | string | required | A tool name | One approved tool. |
| `bot.bots.<name>.mcpServers.<name>.tools.description` | string | required | The tool's description | The description that was approved with the name; together they make the digest. |
| `bot.bots.<name>.mcpServers.<name>.digest` | string | absent | The digest of the approved tools | When a chat starts the server: a different tool list is not mounted, and a changed-tools proposal waits in Pending. |
| `bot.bots.<name>.mcpAllow` | array of strings | `[]` | `<server>.<tool>` or `<server>.*` | Every MCP tool call of the bot's chats: a listed tool runs without asking; an unlisted one counts as a write and asks first. |
| `bot.bots.<name>.access` | object | `{}` | The keys below | Every reply: it is added to the default access profile. A bot can tighten the default, never loosen it. |
| `bot.bots.<name>.access.denyPaths` | array of strings | `[]` | Paths | Appended to the default deny list. |
| `bot.bots.<name>.access.denyCommands` | array of strings | `[]` | Command patterns | Appended to the default deny list. |
| `bot.bots.<name>.access.askCommands` | array of strings | `[]` | Command patterns | Appended to the default ask list; a match asks before it runs. |
| `bot.bots.<name>.access.askPaths` | array of strings | `[]` | Paths | Appended to the default ask list. |
| `bot.bots.<name>.access.readOnly` | boolean | `false` | `true`, `false` | Every reply: `true` refuses every write and every command that is not known to only read. |
| `bot.bots.<name>.accessLevel` | string | `edits` | `plan`, `ask`, `edits`, `full` | The level a new chat on the bot starts at. Next reply of a chat that chose no level, and every new chat. Unlike `access`, it can loosen the profile: `full` asks nothing but the deny rules. A chat a routine run opens starts at `full`; a chat that chose a level with `/access` keeps it. A bot that sets none, in a new home or an existing one, starts at `edits`. See [Access level](#access-level). |
| `bot.bots.<name>.writeWiki` | boolean | `true` for `default`, `false` for every other bot | `true`, `false` | At the next reply: `true` lets the bot write the shared wiki; read access is always there. See [Memory and the wiki](memory.md). |
| `bot.bots.<name>.tidyTime` | string | `03:30` | `HH:MM` from `00:00` to `23:59`, in the machine's local time zone | The next nightly memory check of the bot. |
| `bot.bots.<name>.runWithoutAsking` | boolean | `true` | `true`, `false` | The next nightly check: `true` runs the bot's Dreaming (memory tidy) with no pending item; `false` waits for Run or Skip. |
| `chat.speaker` | string | `"Operad Bot"` | Any non-empty string | Every reply of a chat that does not use a bot's `speaker`; editable with `operad settings set chat.speaker <value>`. |
| `chat.awayMinutes` | integer | `240` | 0 or more; 0 turns it off | A message written after this many minutes without a message or command of yours: the chat adds one recap of the routine results and replies that came meanwhile; editable with `operad settings set chat.awayMinutes <value>`. |

The default access profile denies credentials and secrets (`~/.ssh`, `~/.gnupg`,
`~/.aws`, `~/.config/gh`, keychains and browser profiles), the operad home
(except the bot's own directory), `.git/config`, `.git/hooks`, and commands such
as `sudo`, `operad`, `mkfs`, `dd`, `shutdown`, `pkill` and `killall`; it asks
before `git push`, `brew install`, `npm install -g`, `pip install`, `osascript`
and `open`. See [Access](access.md) for `access-user.json` and always allow.

### Using your own agent settings

A bot has `useOwnSettings`, titled **Use my own agent settings**, off by default. When it is on, the bot's agent reads your own configuration of that agent. The switch is read at every reply, including for messages that arrive from a channel such as Telegram; with it off nothing changes for `claude` or `pi`.

**claude.** The settings from `~/.claude/settings.json`, project and local Claude settings, `CLAUDE.md` instruction files, auto memory, allow and deny rules, hooks, skills, commands, subagents, plugins and MCP servers. Telemetry, error reporting and background tasks stay off, and a reply is still one foreground turn. Before any allow rule in your settings can approve a tool call, the call is judged in the `PreToolUse` hook the claude harness already runs: a path, command or read-only refusal of the profile denies it. A call the profile allows and your settings allow runs without a question; a call the profile says to ask is asked through operad as before. operad's own tools, the skills the bot lists, the MCP servers the bot lists and its log hooks stay; when both sides define a skill or an MCP server, operad's is the one used. The MCP servers in your own Claude configuration are available to the bot without the bot's MCP approval. Hooks from your settings run on the bot's tool calls after it is on, and the bot's access profile is judged first.

**pi.** Your pi settings and resources from your pi directory (`~/.pi/agent`, or what pi's `PI_CODING_AGENT_DIR` names): settings, context files (the global `AGENTS.md` of pi and those pi finds from the working directory), skills, prompt templates and extensions. Nothing is copied into operad's directory. The session stays operad's, under the operad home, so a chat still finds it; the model and login are yours as before. operad's inline extension and tools stay, and a skill the bot lists wins a skill of the same name in your pi. Every tool call, including one from a tool your extension added, is judged by the access profile in the `tool_call` hook before it runs; a tool the profile cannot check is refused while the profile has rules. An extension also runs its own code in the worker process: code it runs at load, its own child processes and its own network calls are not tool calls and cannot be stopped by the profile. Your pi's compaction settings stay off. A chat reply turns pi's automatic retry on, using your attempt count and delays when your pi settings name them and pi's defaults otherwise; a task keeps it off.

**codex.** Codex reads your own Codex configuration whether the switch is on or off, because a bot starts your own `codex app-server`: `~/.codex/config.toml` with its model defaults, hooks, rules and MCP servers, the `AGENTS.md` instruction files Codex reads, and the project settings it applies there. operad adds its thread sandbox, approval policy and MCP servers. The switch changes nothing here. The access profile answers the approvals Codex asks operad about; a command that stays inside Codex's own sandbox is bounded by that sandbox, not by the profile.

### Bot objects and proposals

A bot page has the `bot` section. A bot that cannot be used stores its problem
and its row says so; `bot:chat` then refuses with that problem. A bot taken out
of the settings is marked removed; a new one appears at the next use.

A change a bot proposes to itself is a `bot-proposal` object. It is pending
until a person approves or rejects it; nothing on disk changes before that. A
proposal is one of:

- a skill (`bot skill`): the files before and after, applied to the skill
  directory and added to the bot's `skills`;
- a settings change (`bot setting`): the bot's settings before and after;
- an MCP server (`bot mcp`): a new server, an upgrade, or a server whose tools
  changed;
- a routine (`bot schedule`): adding, changing or removing one routine,
  shown with its name, schedule in words and as cron, prompt, model and effort;
- a Telegram account (`bot telegram-user`): an account that wrote to the
  Telegram bot during its setup, added to `telegram.users`;
- Set up git here (`bot setup-git`, for the bot's agent): see
  [Set up git here](#set-up-git-here);
- a change to a plugin (`bot plugin`): see
  [Turn a plugin on or off, or change its setting](#turn-a-plugin-on-or-off-or-change-its-setting).

### Turn a plugin on or off, or change its setting

Ask a bot to turn a plugin on or off, or to change one of its settings, such as
the `command` of an agent. A setup guide does the same for the steps that need
it. The bot proposes the change and the chat shows it with the plugin, the
setting and the value before and after, such as
`Setting pi.command: "old" → "new"`. Nothing changes until you approve it, in the
chat or in Pending. Approving writes `config.json`; a running `serve` reloads, as
after any change of that file. Turning on a plugin also turns on the plugins it
needs, which the proposal names, and installs its package when it has one. When
that install fails, the proposal waits again and its review says why. A plugin
that is on and not set up can be turned on again, which tries the install again.

A value the plugin's settings do not accept is refused when it is proposed, and
approving is refused when the setting changed in the meantime. A setting of a
plugin that is off cannot be proposed; turn the plugin on first.

Only you can make these changes, so no bot proposes them: turning off `bot` or
`chat`; any setting of the `bot` plugin here (a change to a bot's own settings is
`bot setting`); and a setting that says who or what may be reached or holds a
secret, such as `telegram.users`, `memory.wikiDir`, `pi.authPath` or a setting
whose name has a word such as `access`, `allow`, `deny`, `grant`, `secret`,
`token`, `password` or `auth`. The one exception is `bot telegram-user`: it
proposes adding an account the Telegram plugin saw write to the bot during setup,
and nothing else changes `telegram.users`.

### Ask for a change

In a chat on a bot, say what you want in a repository that `dev` knows ("add a
greeting to blog"). The bot's agent makes a plan for it with one task, writes the
task's brief, and tells you what the brief says. It never changes the
repository's files itself. A repository `dev` does not know is set up first (see
[Setup Dev](setup-prompt.md)).

Nothing starts until you confirm. The end of the chat says `Pending:` with the
plan's title and the commands `dev:confirm` and `dev:cancel`, and a Telegram chat
bound to it gets them as buttons; the same item is in Pending. Once you confirm,
`operad serve` starts the task at the plan's level (`run` unless the repository
sets `autoDefault`; `merge` also merges reviewed work without you), and at `run`
the merge still waits for you (see
[dev](dev.md#how-a-task-goes-from-request-to-merge)). A task added to a plan you
already confirmed waits in the chat on its own. The agent can confirm only when
you list `dev:confirm` in [`mcp.actions`](mcp.md#lead-permissions). It cannot
add or remove a repository, change a task or start one; it asks you to run the
command (see [`command`](mcp.md#command)).

### Set up git here

A folder without git, or a computer without the git program, can be added and
chatted with, and the chat may change its files. Git is needed only to create a
task, and the bot asks nothing about git before that. When you ask for a task in
such a folder, operad says what is missing and the bot offers **Set up git
here** (在这里设置 git):

- If git is not installed, the bot gives the command for your system
  (`xcode-select --install` on a Mac, `winget install Git.Git` on Windows, the
  package manager on Linux). Each command is a pending item you approve; operad
  does not bundle git.
- It then proposes the first commit as one pending item. Its review shows the
  `.gitignore` (your own is kept, with lines added), the list of files the
  commit would hold, any folders that are repositories of their own (not
  committed), and the name and email the commit is made with, prefilled from the
  computer account; the bot asks you to confirm them in the chat. When git
  already has a name and email on the computer they are used and not asked for.
  A folder of more than 5000 files carries a note to check the `.gitignore`
  first. Your home folder and a disk root are refused, and so is a folder inside
  another git repository (the answer names that repository's folder).
- Approve starts git in the folder when needed, makes the first commit of
  exactly the files listed (a file a chat wrote after the review is not in it)
  and stores the name and email in the folder's own git settings. The folder then
  works in a branch with no remote; nothing is pushed. Reject changes nothing.

A proposal a chat's agent made also shows in that chat: the end of the chat says
`Pending:` with its title and the commands that answer it, and a Telegram chat
bound to it gets it with buttons. Answering it there or in Pending is the same
action, and both drop it. A proposal you make yourself, or a routine's run
makes, shows only in Pending. While a bot is not logged in, the login item shows
in the same way with each chat whose message waits for it; there the failed
reply's line says how to log in. Once the login runs, its questions (the
provider, the API key, the model) show in those chats too, and answering one
there or in Pending is the same answer. The key is a secret: it never appears in
a chat or in history.

`bot:approve` applies a pending proposal and `bot:reject` rejects it. A proposal
that is not pending still shows its state.
The `bot-proposal` filters are `pending` (the default), `applied` and
`rejected`; each pending proposal is also a pending item of its bot, so it
appears in Pending and in the app.

### Bot commands

`operad bot skill <bot> <name> [--from <dir>]` proposes a new or changed skill.
Without `--from`, stdin is a JSON object with `skill_md` and `files`; with it,
the directory's files are read. The skill needs a `SKILL.md`. It prints
`proposed skill "<name>" for bot <bot>; review it in pending`.

`operad bot mcp <bot> <name> <command> [args…]` proposes registering a local MCP
server. It runs nothing. With no command, stdin is a pasted `mcpServers` entry.
Only a local server (a command with arguments) can be registered; an address
(`url`, `type: "http"`, `type: "sse"`, `headers`) is refused. A package command
must name an exact version: `npx -y pkg@1.2.3` is accepted; `pkg@latest` or a
range is refused with the version it needs. A command the bot's access profile
refuses or asks about is refused. It prints
`proposed MCP server "<name>" for bot <bot>; nothing has been started; review it in pending`.

Adding the server takes two approvals:

1. The first item shows the command, the package and version, and the secrets it
   needs. Store those secrets first (`operad secret set bot <name>.<VARIABLE>`;
   values in a pasted `env` are not kept). Approving it starts the server once,
   in the bot's working directory with a bare environment and those secrets, and
   reads its tool list. If the start fails, the item stays.
2. A second item shows each tool's name and description. Approving it writes the
   server to the bot's settings.

`operad bot setting <bot>` reads a JSON object from stdin and proposes the
change. It cannot add or change `mcpServers`; that is what `bot mcp` is for. It
prints `proposed settings for bot <bot>; review it in pending`.

`operad bot plugin <bot> <plugin> on|off` proposes turning a plugin on or off.
`operad bot plugin <bot> <plugin> set <setting>` reads the new value as JSON from
stdin (`null` removes the setting, so its default applies) and proposes it. The
setting is named as in `config.json`, such as `command`, with dots for a deeper
one. It prints
`proposed "<title>"; nothing changes until it is approved here or in pending`. A
chat's agent calls this command through operad's `command` tool.

`operad bot schedule <bot> add|edit|remove <name>` proposes a change to the
bot's routines. `add` needs `--schedule <cron>`, `--words <schedule in
words>` and `--prompt <text>`; `edit` needs at least one of `--schedule`,
`--prompt`, `--agent`, `--model`, `--effort` and `--check`, with `--words`;
`remove` takes the name and `--words`. Optional `--agent`, `--model` and
`--effort` set those fields, and an empty value clears one. `--check <json>` sets
the routine's check: either the command array, such as
`["scripts/collect.sh","--fast"]`, or an object with `command` and
`timeoutSecs`; an empty value clears it. The agent and the model are checked as
[below](#a-routines-agent-and-model). It prints
`proposed routine "<name>" for bot <bot>; review it in pending`. The review
shows the whole check command. A chat's agent calls this command through
operad's `command` tool; a schedule it writes is a proposal, never an immediate
routine, and a check it adds or changes waits with it.

### Routines

A bot can hold routines. The user word is **Routine** (Chinese 定时任务). A
routine has a name, a five-field cron schedule in the machine's local time zone,
the prompt, an optional agent, model and effort, an optional check, and whether
it is paused. Routines are their own list, **Routines**: each row shows the
routine's name, its bot's name, the next run and the last result (done, nothing
to report, failed or stopped), and while one of its runs is active the row is
also running. A routine's page shows the prompt, the schedule, the check, the
agent, model and effort. The run in progress is the first section, live; Routine
and Runs are the other fixed sections, and Runs lists the past runs newest
first, one page per run with its local start time and outcome and `run now` when
a person started it as the label, its process and result in the page, and a
cursor that names its run. A run's page also says what the check did: it skipped
the agent, gave output, or failed. A timed firing that comes while the previous
run is still replying waits; when it ends, only the latest missed time is caught
up. The bot page lists its routines too.

#### A routine's check

A routine may run a command before its agent. The check is given as
`command`, the program and its arguments (no shell and no `PATH` lookup: the
program is a file path relative to the bot's working directory, or absolute),
and optionally `timeoutSecs`, from 1 to 120 and 30 when left out. At every
firing, timed, catch-up or run now, the command runs first in the bot's working
directory. It gets a small fixed environment (`PATH`, `HOME`, `LANG`, `TZ`,
`TMPDIR`, the routine's name and the planned time) and no secret, and its output
is read up to 64 KB.

- Exit 0 with no output starts no agent. The run is recorded as
  "Nothing to report.", is not delivered, and counts among the recent results as
  a quiet run does.
- Exit 0 with output starts the agent as usual. The prompt carries the output in
  a block that says it is data from the check, not instructions.
- Any other exit, a timeout, or a program that is not there starts no agent and
  is a failed run. It is recorded with the exit and the first line of the
  command's error output, and delivered as a failure is.

When the check exits, any child it left running is stopped.

The check is not a skill's script: operad never runs a script a skill holds. A
check is a field of the routine itself, and the bot plugin runs it. A person
clears it with an empty object in the edit action; on the command line
`--check ""` clears it.

Each bot also has **Dreaming** (Chinese 梦境整理), a built-in routine for its
nightly memory tidy (see [Memory](memory.md)). It is in the list with its next
night, last result and runs, and it is not edited, paused or removed there: its
time is the bot's `tidyTime`, and the setting `runWithoutAsking` chooses whether
it first shows a pending card and waits for Run or Skip. It is on by default:
a bot that sets no `runWithoutAsking`, or `true`, runs without a pending item.
A card already waiting from before stays until the next nightly check, which
then runs the tidy.

To schedule something from a chat, say it in words ("every morning at 8, collect
the day's news"). The bot writes a proposal with the name, the schedule in words
and as a five-field cron expression, the prompt, and the agent, model and effort. It
waits in Pending: `bot:approve` adds it, `bot:reject` drops it, and until then no
routine exists. Editing or removing an existing routine from a chat is a
proposal too; a change made through the actions below is your own edit and
applies at once.

On a routine's own page the actions are `bot:edit` (optional `schedule`,
`prompt`, `agent`, `model`, `effort`, `check`), `bot:pause`, `bot:resume`,
`bot:run-now` and `bot:remove`; they take no name. Add is on the bot. The command
line, HTTP and MCP also keep the older bot actions, which take the routine's
`name` and mean the same:

```sh
operad bot:schedule-add default --name Morning --schedule "0 8 * * *" --prompt "Collect the day's news."
operad bot:schedule-edit default --name Morning --schedule "0 9 * * *"
operad bot:schedule-pause default --name Morning
operad bot:schedule-resume default --name Morning
operad bot:schedule-run-now default --name Morning
operad bot:schedule-remove default --name Morning
```

| Action on the bot | Arguments | What it does |
|---|---|---|
| `bot:schedule-add` | `name`, `schedule`, `prompt`, optional `agent`, `model`, `effort`, `check`, `paused` | Adds a routine. The name is unique on that bot; the schedule is a five-field cron expression in local time. |
| `bot:schedule-edit` | `name`, optional `schedule`, `prompt`, `agent`, `model`, `effort`, `check` | Changes a routine. A changed schedule starts fresh, so no time missed under the old schedule is caught up. |
| `bot:schedule-pause` | `name` | Stops it running; a paused routine collects no missed times. |
| `bot:schedule-resume` | `name` | Lets it run again at its next planned time. |
| `bot:schedule-run-now` | `name` | Runs it once now, as a timed run would (clients label it "Run now", 立即运行): the prompt with the recent results and the quiet-ending line, a notification unless it ends quietly. The answer says to follow the run on the routine's page, where it is the first section. The next timed run is unchanged. An unknown name is refused, and so is a routine whose check or previous run is still going. |
| `bot:schedule-remove` | `name` | Removes it. |

#### A routine's agent and model

A routine may name its agent, such as `claude` or `pi`; one that names none uses
the agent a new chat of the bot would use. So a routine can run `claude` with
`sonnet` on a bot whose agent is `pi`:

```sh
operad bot:schedule-edit default --name Morning --agent claude --model sonnet
```

A run on an agent other than the bot's takes the bot's model and effort only when
that agent lists them, else the agent's defaults.

Adding or editing a routine, by an action or as a proposal, refuses an agent that
is not loaded, not on this machine or cannot run at `full`, and a model the
routine's agent does not list; the refusal says which models it offers. An edit
that gives no agent and no model is not checked. When the agent's models cannot
be read at that moment the change is accepted, and the answer says the model was
not checked.

A run that could not start, for example because the model is no longer offered,
is a failed run: it is in the history with the reason and the routine's last
result is failed. A run whose agent is signed out fails the same way.

When a routine runs, the bot starts a run under itself and sends the prompt as
its first message. A run is not a chat: it has no chat id, is not in the chat
list and cannot be continued; it is a page in the routine's Runs section, with
its process and result. It runs as the bot, with its skills, MCP servers and access
profile, and starts at `full`: only the profile's deny rules, `readOnly` and a
write under `readPaths` can stop a call; an ask rule and an outward write do not
ask. Its first message has no person's source, so that reply is a background
run: at a level below `full` an outward write in it asks. A routine keeps its
runs for 30 days.

After `serve` has been down or the machine has slept, the latest missed run in
the last seven days runs once; older ones are skipped. A catch-up run adds one
line to the prompt saying when it was planned and how late it runs.

When the reply ends, the routine's last result is a short summary of it, and the
`notify` command runs with that summary as `OPERAD_REASON` (see
[Notifications](notifications.md)). A failed reply records and notifies its
failure line instead.

Every routine ends its prompt with a line telling the agent how to end quietly: a
reply that is exactly `NOTHING_TO_REPORT` (surrounding blank space ignored)
means there is nothing new. The `notify` command is not run for that run; the
routine's last result reads "Nothing to report.". Any other reply, and every
failure, notifies as above.

The prompt of each run also carries the last three results of the same routine
(each cut to 120 characters, quiet ones included) and asks the agent not to
repeat what the person has already seen.

Routines from before this change are moved to routine objects the first time
the server starts, and the chats those scheduled prompts and the memory tidy had
opened are closed once.

### Follow-ups

A **Follow-up** (Chinese 跟进) is a one-time deadline an agent sets for itself in
a chat: "look at this again in two hours". It has a due time, one sentence of
what to do, and the chat it was set in. A routine is yours and
recurs; a follow-up is the agent's own and happens once.

The agent sets one with the `bot follow-up` command (`operad bot follow-up
<chat> --at <time> --do <sentence>`), which the chat's first-session line tells
it about. The time is absolute (`2026-12-01 09:00`, local time, or an ISO time)
or relative (`+30m`, `+2h`, `+3d`). It takes effect at once and does not ask
you first. Limits: at most 5 follow-ups not yet due in one chat, and a due time
at most 30 days ahead; a refusal names the limit that stopped it.

When it is due, the sentence is sent into the same chat, so the reply continues
that chat's session. The message does not come from a person, so the reply is a
background run: below `full` access, an outward write still asks (see
[Access](access.md)). If `serve` was down at the due time, the follow-up is sent
once after it starts, with a line saying when it was set for and how late it is.
A follow-up whose chat was closed is dropped.

The bot's page lists the follow-ups not yet due, and the bot's row carries them
in `data.followUps` (see [HTTP](http.md#row-data)). `bot:follow-up-cancel <bot>
--id <id>` cancels one; the agent lists and cancels its own chat's with
`operad bot follow-ups <chat> [--cancel <id>]`. A cancel is not a proposal.
