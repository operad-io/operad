---
description: The MCP server for a lead agent: setup, transport, the Claude Code channel, tools and errors.
---

# MCP server

`operad mcp` is a Model Context Protocol server on stdio. It gives a lead agent
typed access to the same objects, lists, sections, pending items, running items
and history that `operad` and the `/v1` interface read. It also runs plugin
verbs and the lead actions `config.json` allows, through the same paths as the
CLI. It never starts a step or takes an owner decision; only `operad serve` runs
steps, and the actions left out of `mcp.actions` stay in the command line or the
app.

The server implements the MCP JSON-RPC 2.0 transport, protocol version
`2025-06-18`. It has no runtime dependency except `@operad-io/engine`.

## Why it exists

A lead agent such as Claude Code needs to see what operad holds (objects, pending items, running items, history) and sometimes to act on it. Without this server it would have to run `operad` commands and parse their output, or call the `/v1` interface itself. The server gives it typed tools over the same data, and the same lead actions, so what it reads and does matches the command line and the app.

It is deliberately limited. It never starts a step and never takes an owner decision: only `operad serve` runs steps, an action runs from here only if you list it in `mcp.actions`, and an open question a worker asked is answered from here only if you list it in `mcp.answers`. The optional channel exists so the lead hears when something changes, such as a wait that opens, instead of polling; it is one-way and relays no permission prompts.

## How it works

1. The client starts `operad mcp` from an entry in `.mcp.json` ([Setting it up](#setting-it-up)). The server reads the home named by `$OPERAD_HOME`, or `~/.operad`, and speaks JSON-RPC on stdio ([Transport](#transport)).
2. The client sends `initialize`, then calls tools. The read tools (`types`, `list`, `show`, `section`, `pending`, `running`, `history`) return the same data as the matching commands and `/v1` calls ([Tools](#tools)).
3. `command` runs a plugin verb as `operad <plugin> <verb>` would, with `input` standing in for stdin; a call its plugin does not open to agents is refused to a chat's agent and needs [your grant](#command) from a lead. `act` runs an action through the same path as `POST /v1/act`, recorded with the actor `{ "via": "mcp", "id": "lead" }`.
4. Before `act` runs anything, the server checks [`mcp.actions`](#lead-permissions) from `config.json`. An action not listed is refused with a message that says the owner runs it. An action that asks to confirm also needs `mcp.confirmActions`. `show` lists the refused actions under `ownerActions`, so the lead can tell you what to run.
5. `answer` answers a question for you only when you allow it. An open question a worker asked as a form needs [`mcp.answers`](#lead-permissions); when every choice of a question is also an action on its object it runs that action, under the same allow list and confirmation as `act`; every other question, a permission ask included, waits for you.
6. A malformed request gets a JSON-RPC error; a refusal from the data itself comes back as a normal result with `"isError": true` ([Errors](#errors)).

With `operad mcp --claude-channel` the server also sends `notifications/claude/channel`:

1. At start it reads the current rows of the object types it covers and sends nothing for them.
2. It then watches the objects and the flows, because a wait that opens or a step that starts changes no object. A change another process makes is found by polling.
3. After the client sends `notifications/initialized`, it sends one line for each wait that opens or whose reason changes, each object that reaches a final state, and each object that reaches the same state `loopAfter` times with no wait or end between. Which of these are sent is set by `mcp.channel.notify`, and `mcp.channel.repos` can keep the channel to some repositories ([Claude Code channel](#claude-code-channel)).
4. The client then reads the details with `show`, `section`, `pending` or `history`.

## Setting it up

`operad mcp` runs an MCP server on stdio for a lead agent. It reads the same
objects, pending items, running items, sections and history as the commands,
and it runs the plugin verbs and lead actions `config.json` allows. It never
starts a step or takes an owner decision; only `operad serve` runs steps, and
the actions left out of `mcp.actions` stay in the command line or the app. The
protocol, tools and error mapping are below; stdout carries only
JSON-RPC and logs go to stderr.

Claude Code finds the server in a project `.mcp.json`:

```json
{
  "mcpServers": {
    "operad": {
      "command": "operad",
      "args": ["mcp"]
    }
  }
}
```

The server uses `$OPERAD_HOME`, or `~/.operad` when it is unset. Set
`OPERAD_HOME` in the entry's `env` when the agent should read another home.

### Turning the channel on

`operad mcp --claude-channel` turns the server into a one-way channel: it
declares the experimental `claude/channel` capability and sends
`notifications/claude/channel` when an object's state, waiting flag or running
flag changes, or when the reason one of its waits gives changes. It never
declares `claude/channel/permission` and never relays a permission prompt.
Without the flag the server sends no notification and declares no experimental
capability.

The server watches both the objects and the flows, so a wait that opens or a
step that starts is reported even when no object is written (a change another
process makes is found by a poll, 500 ms by default). It sends nothing until the
client has sent `notifications/initialized`, then sends what changed since the
start. At start the server reads the current rows and sends nothing for them. Every
later notification has a one-line `content`, `<id> <old state> -> <new state>`
with `: <note>` when the row has one, and string `meta` with `id`, `type`,
`state`, `previous`, `waiting` and `running`. An object seen for the first time
after the starting read has `previous` set to `new`. The channel is one-way;
use `show`, `section`, `pending` and `history` for the details.

`--types <t,…>` limits the channel to some object types, separated by commas.
The default is every type with views; a name that is not one is a usage error.
`--repos <r,…>` limits it to some repositories, also separated by commas;
the default is `mcp.channel.repos` from `config.json`. When the loaded plugins
list their repositories, a name that none has is a usage error; objects whose
scope is not a registered repository, such as a chat, still send. For example:

```json
"args": ["mcp", "--claude-channel", "--types", "task", "--repos", "operad"]
```

Claude Code enables the extension with its development-channel flag, naming the
server from `.mcp.json`:

```sh
claude --dangerously-load-development-channels server:operad
```

## Transport

Messages are one JSON-RPC object per line, incoming on stdin and outgoing on
stdout. A message must not contain an embedded newline. stdout carries only
JSON-RPC messages; plugin loading, view errors and other logs go to stderr.

The server accepts these methods:

| Method | What it does |
|---|---|
| `initialize` | Returns the protocol version, the `tools` capability, the server name and version, and the instructions. |
| `notifications/initialized` | Accepted; it has no response. |
| `ping` | Returns `{}`. |
| `tools/list` | Returns the tool table below. |
| `tools/call` | Runs one tool. |

The `initialize` result carries this fixed instruction:

```text
The operad MCP server reads objects, pending items and history, and writes the commands and lead actions it is allowed to. Owner decisions are not offered here.
```

`tools/call` takes `{ "name": "<tool>", "arguments": { ... } }`. The arguments
are checked against the tool's input schema before any view is read. A missing
required field, an unknown field, or a field of the wrong type is a malformed
request.

## Claude Code channel

`operad mcp --claude-channel` also pushes object changes to a client that
understands Claude Code's channel extension. Without the flag the server has
the same tools, capabilities and instructions as before, and sends no
notification.

With the flag the `initialize` result carries
`capabilities.experimental["claude/channel"] = {}`. It never declares
`claude/channel/permission`: the server relays no permission prompts. The
instructions gain a paragraph saying the channel is one-way and the read tools
give the details.

There are two sources. One is the store's object changes. The other is the
changes to flows, because an object's `waiting` and `running` flags come from
its flow: a wait that opens or a step that starts writes no object. Both use a
directory watch with a polling fallback, so a change another process makes is
seen too (the poll interval is the store's and the flow records' own, 500 ms by
default). Each change re-reads that object's row. At start the server reads the
current rows of every type that has views and sends nothing for them; if it
cannot read a type's rows, the first row it sees for each object of that type is
its baseline and also sends nothing. It remembers the last row it saw for each
object and sends a block only for one of three things (`mcp.channel.notify`
below):

- **waiting**: the `waiting` flag turns on. The content carries the row's note,
  which holds the reason when there is one (rework limit, work failed, ready to
  merge).
  A wait the object's own plugin answers automatically is not announced: dev
  does this for a task whose plan is at auto merge and whose review passed,
  because dev answers "merge" a moment later. The kernel asks the plugin (the
  object type's `answeredAutomatically` hook) each time, and the pending item
  carries `auto: true` for the channel only. If the answer does not come (dev
  refuses it, or the plan's auto level changes) the next change finds the wait
  unmarked and the block is sent then. A wait the plugin does not answer
  (rework asked, work did nothing, review failed twice) is sent as
  before.
- **ended**: the object reaches a final state. The plugin declares which states
  are final by setting `final: true` on the row it returns (dev: a task that is
  merged or cancelled, a plan that is finished or cancelled); the channel knows
  no state name.
- **loop**: the object reached the same state `loopAfter` times with no wait or
  end in between, counted from the state changes the channel saw since it
  started. It is sent once for that stretch; a wait or an end starts the count
  again.

Every other state change, a `running` flip, and `waiting` turning off send
nothing, and a row equal to the last one sent for that object (state, `waiting`
and `running`) is not sent again. The last row sent for each object is kept in a
file in the operad home (`mcp-channel-<hash of the store root>.json`), written
when a block is delivered, so a change seen again after a reconnect or restart
stays quiet. An object first seen after the starting read has the previous
state `new`. An object that can no longer be found is forgotten.

`mcp.channel.repos` keeps the channel to objects of the named repositories.
Plans and tasks carry their repository; an object of any other type, one with
no repository, or one whose scope is not a registered repository still sends.
When a loaded plugin registers repositories, the list is checked when the
channel starts, so a name that no registered repository has is refused with a
message naming it instead of silently dropping every block. When no loaded
plugin registers repositories, the list is not checked, and there is no
repository scope to filter. When a plugin cannot list its repositories, its
rows' scopes still count as repositories, so the list keeps filtering them,
but its names are not checked against the registered ones; the channel says so.
With no list every repository sends, as before.

The setting is in the home `config.json`, and is read when the server starts:

```json
{ "mcp": { "channel": { "notify": ["waiting", "ended", "loop"], "loopAfter": 3, "repos": ["operad"] } } }
```

Leaving the key out gives the values above. Adding `"changes"` to `notify`
also sends every state change, with `reason` `changes` unless it is also a wait,
an end or a loop. An entry that is not `waiting`, `ended`, `loop` or `changes`
is a config error that names it; `loopAfter` is an integer of 2 or more.

The server sends nothing until the client has sent `notifications/initialized`.
It keeps comparing rows meanwhile, then sends the changes it saw since the
start, in order.

Each notification is the server's `notifications/claude/channel` method with
these parameters:

```json
{
  "content": "T-0014-kernel running -> waiting: review passed",
  "meta": {
    "id": "T-0014-kernel",
    "type": "task",
    "state": "waiting",
    "previous": "running",
    "waiting": "true",
    "running": "false",
    "reason": "waiting",
    "step": "review"
  }
}
```

`reason` says why the block was sent: `waiting`, `ended`, `loop`, or `changes`.
A waiting block is sent when a wait opens or when its prompt changes, such as a
second review failure or a later wait for merge; the same prompt repeated stays
quiet. The Telegram plugin and the desktop app instead identify a waiting item
by its run and wait id, so they announce a new wait but not a changed prompt
under the same wait. `step` is the last step of the object's active run and is
absent when the object has none, so a block reads
`state="review" step="verify"` when verify failed inside the review state.

`content` is one line, `<id> <old state> -> <new state>`, with `: <note>`
appended when the row has a note. Every `meta` value is a string. The channel is
one-way: there is no reply tool, and `show`, `section`, `pending`, `history` and
the other read tools give the details.

`--types <t,…>` limits the channel to the named object types, separated by
commas; the default is every type with views. A name that is not a type with
views is a usage error that names it. `--repos <r,…>` limits it the same way to
the named repositories, overriding `mcp.channel.repos` for this process; when
the loaded plugins list their repositories, a name that none has is a usage
error that names it. Neither flag changes the read tools.

Claude Code enables the extension with its development-channel flag, naming the
server from `.mcp.json`:

```sh
claude --dangerously-load-development-channels server:operad
```

## Lead permissions

The server may run only the actions `mcp.actions` names, and the same list
grants [`command`](#command) calls; every other action is
the owner's, and `show` lists it under `ownerActions` instead. It may answer
only the open questions `mcp.answers` names; every other question, a permission
ask included, is yours. An action that
carries `confirm: true` also needs `mcp.confirmActions` to name it. An entry in
either list that no loaded plugin defines is a warning at `operad mcp` start
that names the key and the entry; when the plugin itself did not load, the
warning names that plugin instead. The `initialize` instructions list only the
actions that exist and may run, never a configured entry that names none. The
settings are in `config.json` and are read when `operad mcp` starts:

| Key | Type | Default | Allowed values | When it takes effect |
|---|---|---|---|---|
| `mcp` | object | see the keys below | `channel`, `actions`, `confirmActions`, `answers` | When `operad mcp` starts. |
| `mcp.actions` | array of strings | `[]` (`operad init` writes `["chat:close"]` into a new file) | `plugin:action` names, and `plugin:verb` names for `command` | When `operad mcp` starts: the actions the lead may run, and the verbs whose changing calls it may make. Any other is refused with a message naming it and saying the owner runs it. An entry no loaded plugin defines is a warning at start. |
| `mcp.confirmActions` | array of strings | `[]` (`operad init` writes `["chat:close"]` into a new file) | `plugin:action` names | When `operad mcp` starts: the allowed actions that also carry `confirm: true`. An action that is only in `actions` and asks to confirm is refused; one only in this list is refused too. An entry no loaded plugin defines is a warning at start. |
| `mcp.answers` | array of strings | `[]` | `*`, a flow name, an object key `<type>:<id>`, or an object type | When `operad mcp` starts: the open questions a lead may answer. Only an open question a worker asked is opened; a permission ask, a plan review, a chat agent's question, a bot login's question and a question whose choices are the object's actions keep their own rules. |
| `mcp.channel` | object | see the three keys below | `notify`, `loopAfter`, `repos` | When `operad mcp --claude-channel` starts. |
| `mcp.channel.notify` | array of strings | `["waiting", "ended", "loop"]` | `waiting`, `ended`, `loop`, `changes` | When the channel starts: what sends a block. `waiting` is a wait opening or its reason changing; `ended` a final state; `loop` the same state reached `loopAfter` times with no wait or end between; `changes` every state change. An unknown value is a config error naming it. |
| `mcp.channel.loopAfter` | integer | `3` | A whole number from 2 | When the channel starts: how many times in a row an object reaches the same state before a `loop` block. A value below 2 is a config error naming it. |
| `mcp.channel.repos` | array of strings | every repository | repository names | When the channel starts: sends a block only for an object of one of these repositories. An object with no repository, or whose scope is not a registered repository, still sends. A name that no registered repository has is refused with a message naming it, unless no loaded plugin registers repositories or one cannot list them. With no registered plugin the list is not checked; when a plugin cannot list its repositories, its rows' scopes still count as repositories and the list keeps filtering them, but its names are not checked and the channel says so. |

`mcp.actions`, `mcp.confirmActions` and `mcp.answers` never change an action or
a question already running. The MCP server never offers the owner's actions as
its own; `show` lists them separately so the lead can tell the owner what to
run.

With no `mcp.actions` in `config.json` the lead may run no action, and with no
`mcp.answers` it may answer no open question. A home made
before `operad init` wrote these lists may lack them; add the lines from
[config.json](config.md) to its `mcp` section and restart `operad mcp`. Enabling
a plugin later does not add its actions; list them by hand.

## Tools

| Tool | Required arguments | What it returns |
|---|---|---|
| `types` | none | `{ "types": [...] }`, the same list as `GET /v1/types`. |
| `list` | none; one of `type`, `root`, `parent` is needed | `{ "rows": [...], "next": "<c>" }`, the same page as `GET /v1/objects`. |
| `show` | `id` | The object with its row, sections, skills, allowed actions and `ownerActions`. A chat's `skills` are the ones it can type as `/name`, each `{ name, description? }`, beside the actions a client already reads. |
| `section` | `id`, `section` | `{ "markdown", "next", "mark", "tail", "delta" }`, the same read as the HTTP section call; optional `cursor`, `after`, `full`. A plan or task's short id works, and the section id is matched without regard to case. |
| `pending` | none | `{ "items": [...] }`, with only the actions the lead may run. |
| `answer` | `runId`, `waitId`, `choice` | The action record, for a question that stands for an allowed action; optional `note`, `confirmed`. |
| `running` | none | `{ "items": [...], "load": { "load1", "cores" } }`. |
| `history` | `id` | `{ "id", "markdown", "next" }`, the History section. |
| `command` | `plugin`, `verb` | The plugin verb's value, the same as `operad <plugin> <verb>`; optional `args` and `input`. A verb the plugin does not declare is refused with the list of its verbs and their arguments; the verb `help` answers that list, and `--help` as a declared verb's only argument answers its usage without running it. |
| `act` | `action` | The action record; optional `id`, `args`, `note`. |
| `read` | `id` | A web page, a document a search returned, or a page of this manual (below); optional `from`, `to`. |

`read` takes `operad-docs:<page>` for the manual that ships with operad: a page
by its file name (`operad-docs:config.md`), a page for plugin authors as
`operad-docs:plugins/<file name>`, and `operad-docs:` alone for the index. A
`#<heading>` reads that section alone, as in
`operad-docs:chats-and-bots.md#routines`. At most 50,000 characters come back,
with the line to read from next. No other file of the install can be read this
way.

The rest of this page gives each tool's full input schema and the result shape.

The tool table is exported as `TOOLS` from `@operad-io/mcp`; the server serves
that same table. Every result is a normal MCP tool result with
`structuredContent` and one text block whose text is the same content as
Markdown. `structuredContent` is always an object: a list is wrapped as
`{ "items": [...] }`. `next`, when present, is a cursor the caller passes back unchanged.

### `types`

Input: `{ "type": "object", "additionalProperties": false, "properties": {} }`.

Result: `{ "types": [...] }`, the same listing `GET /v1/types` serves: each
object type with views, its `title`, its `plugin`, its `filters` and
`defaultFilter` when it has any, and the `parents` an action that creates it
works on. A plugin that declares `objectsUnderSettings` (a bot) marks every one
of its types `"settings": true`: clients give it no tab and list its top-level
objects under settings. The Markdown is a table of type, title, plugin, whether
it is under settings, filters and parents.

### `list`

Input:

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "type": { "type": "string", "minLength": 1, "description": "An object type, such as task. Optional with root or parent: then every type is listed." },
    "root": { "type": "boolean", "description": "Only rows with no parent." },
    "parent": { "type": "string", "minLength": 1, "description": "Only rows whose parent is this object id." },
    "cursor": { "type": "string", "description": "The next cursor from an earlier list." }
  }
}
```

Result: `{ "rows": [ ... ], "next": "<cursor>" }`. `rows` are the rows of one
object type, with the plugin's `id`, `title`, `state` and optional `note` and
`scope`, plus the kernel's `waiting` and `running` flags. An error row also has
`error`. The Markdown is a table of id, state, title, note and flags. An
unknown type is a tool error with the view's message.

`root` and `parent` list one level, as [Levels](cli.md#levels) describes:
with a `type` the rows of that type, without one the rows of all types in the
types' order. The type's default filter applies in the level and `hidden` counts
the rows it left out. A parent that names no object gives an empty list. A call
with no `type`, `root` or `parent` is a tool error. A row's `parent`, when it
has one, is in the structured row and in the `show` Markdown.

### `show`

Input:

```json
{
  "type": "object",
  "required": ["id"],
  "additionalProperties": false,
  "properties": {
    "id": { "type": "string", "minLength": 1, "description": "A bare id or type:id." }
  }
}
```

Result: the object
`{ "id", "type", "link", "row", "sections", "actions", "ownerActions" }`, plus
`skills` for an object that has them (a chat). `row` is the list row. `skills`
are the ones a chat can type as `/name`, each `{ name, description? }`. `sections` is the section directory. `actions` are the
available actions the lead may run now, each with its `name`, `on`, `args` JSON
Schema, `note` field name, `noteRequired`, `confirm` and, when a chat can run it after `/`, its `command` description. `ownerActions` holds
only the names of the available actions the lead may not run, including a
`confirm: true` action that `mcp.confirmActions` does not name. The Markdown
shows the row, the section directory, the allowed actions with their arguments,
and an Owner actions list. An unknown id is a tool error with the view's
message.

### `section`

Input:

```json
{
  "type": "object",
  "required": ["id", "section"],
  "additionalProperties": false,
  "properties": {
    "id": { "type": "string", "minLength": 1, "description": "A bare id or type:id; a plan or task's short id works." },
    "section": { "type": "string", "minLength": 1, "description": "A section id from show, without regard to case." },
    "cursor": { "type": "string", "description": "The next cursor from an earlier read." },
    "after": { "type": "string", "description": "A mark from an earlier read: return only the finished content after it. The answer says in `delta` whether it is that part alone or a whole page." },
    "full": { "type": "boolean", "description": "Return the whole section without the size cap." }
  }
}
```

Result: `{ "markdown": "...", "next": "<cursor>", "mark": "<mark>", "tail": "..." }`.
`mark` is an opaque position the finished content goes to, and `tail` is the
Markdown of the part still changing; a plugin that does not use them sends
neither. With `after=<mark>` from an earlier read, `markdown` holds only the
finished content after that mark, and `delta` says whether it is that part alone
(true) or a whole page the client must replace (false). The size cap covers
`markdown` and `tail` together but never cuts `tail`: when both do not fit,
`markdown` is shortened first; when even the tail and the truncation note do not
fit, the call is refused with an over-cap message naming `--full`. The text block is the
Markdown, with a final line naming `next` when the section is paged. An unknown
id or section, or a mark from another section or object, is a tool error with
the view's message.

### `pending`

Input:

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {}
}
```

Result: `{ "items": [...] }`, the same list as `operad pending` and `GET /v1/pending`, with only the
actions the lead may run now. A question carries `waitId` and may carry `choiceInfo`, keyed by a choice with optional `label`, `hint`, `role` and `note`. Each item that is
about an object carries its `row`, as in `GET /v1/pending`. An action outside
`mcp.actions`, or a `confirm: true` action that `mcp.confirmActions` does not
name, is left out of both the structured content and the Markdown. The Markdown
lists each pending item, its prompt, choices and actions. Call `show` on the
item's object to see the owner actions.

### `answer`

Input:

```json
{
  "type": "object",
  "required": ["runId", "waitId"],
  "additionalProperties": false,
  "properties": {
    "runId": { "type": "string", "minLength": 1, "description": "The pending item's runId." },
    "waitId": { "type": "string", "minLength": 1, "description": "The pending item's waitId." },
    "choice": { "type": "string", "minLength": 1, "description": "One of the item's choices." },
    "text": { "type": "string", "description": "The answer to a one-question form whose person may write." },
    "answers": { "type": "array", "items": { "type": "object" }, "description": "A form's answers, one per question: { id, choices?: [<label>], text?, skipped? }." },
    "note": { "type": "string", "description": "The note, when the question asks for one." },
    "confirmed": { "type": "boolean", "description": "Set when the answer is a choice whose action asks to confirm." }
  }
}
```

A question that waits for a person is the person's. A permission question and
any other question whose choices are not all actions of its object get a tool
error saying that the owner answers it, and nothing is recorded, whichever run
asked. This holds for a chat agent's tools too.

An open question a worker asked as a form is the exception: it carries
`questions` and its own text, and a lead may answer it with `text` when it has
one question, or with `answers` when it has more, only when
[`mcp.answers`](#lead-permissions) names `*`, the item's flow, its object key
`<type>:<id>` or its object type. Without that grant the tool refuses it, and
the owner answers it. Only a lead gets this: the tools an agent that works on an
object is given never answer a form, its own question included. A permission
ask has no `questions`, and a plan review is the form whose question carries the
plan as its `body`, not an open question the worker chose to ask; `mcp.answers` never opens either, and a permission
ask's `allow_once`, `allow_always` and `reject_once` choices stay with the
person's clients. A chat agent's question is not a worker's and stays with the
person too.

When every choice is an action on the item's object (a `dev` wait), the choice
runs through that action, as [`act`](#act) does: the action must be in
`mcp.actions`, one that asks to confirm also needs `mcp.confirmActions` and
`"confirmed": true`, and the actor is `{ "via": "mcp", "id": "lead" }`. The
result is the action record. A question that is already closed, or a choice it
does not offer, is a tool error.

An action you allow may answer questions itself: `chat:access` answers a chat's
open permission questions that the new level would not ask. Allowing it lets the
agent do that.

### `running`

Input:

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {}
}
```

Result: `{ "items": [...] }`, the same list as `operad running` and `GET /v1/running`. The Markdown
is a table of each active run: its object, title, flow, step, step time and run age. Each item also has `object`, `title`, `stepStartedAt`, `stepElapsedMs` and `mark` (the object's row mark, left out when it has none; see `GET /v1/running` in the manual).

### `history`

Input:

```json
{
  "type": "object",
  "required": ["id"],
  "additionalProperties": false,
  "properties": {
    "id": { "type": "string", "minLength": 1, "description": "A bare id or type:id." }
  }
}
```

Result: `{ "id": "<the id as given>", "markdown": "...", "next": "<cursor>" }`.
The Markdown is the kernel's History section for the object. An unknown id is a
tool error with the view's message.

### `command`

Input:

```json
{
  "type": "object",
  "required": ["plugin", "verb"],
  "additionalProperties": false,
  "properties": {
    "plugin": { "type": "string", "minLength": 1, "description": "A loaded plugin name, such as dev." },
    "verb": { "type": "string", "minLength": 1, "description": "A verb the plugin declares, such as plan." },
    "args": { "type": "array", "items": { "type": "string" }, "description": "The command-line arguments after the verb." },
    "input": { "type": "string", "description": "The text the CLI reads from stdin, such as a brief." }
  }
}
```

Result: the plugin verb's output, the same value `operad <plugin> <verb>` prints.
A value that is an object is the structured content as it is; any other value
(a list, a string) is wrapped as `{ "value": ... }`.
The call builds the CLI's `[plugin, verb, ...args]`, with `input` standing in
for stdin, so `dev plan add` and `dev task add` take their brief from it. It
resolves the pair against the loaded plugins, so a plugin verb runs even when
its name matches a kernel command. A plugin whose name is itself a kernel verb
is refused, even when the pair resolves to one of its commands. A kernel verb
the named plugin does not declare (`serve`, `init`, `plugin ...`, `secret ...`,
`http ...`, and the other commands the CLI owns), and any other verb it does not
declare, is refused with a tool error. The refusal of a verb a plugin does not
declare lists the plugin's verbs, one `<plugin> <verb> <arguments>` line each,
or, for a plugin that declares none, the plugins that do. The verb `help` (also
`--help` and `-h`) of a plugin that declares no such verb answers that list
without an error, and `--help` or `-h` as a declared verb's only argument answers
its line without running it. Each of these answers ends with the plugin's docs
page for `read`, or the index for a plugin that has none of its own.

Which calls run depends on who calls. Each command says which of its uses are
open to agents: the ones that read, and the ones that make something that waits
for your approval.

| Plugin | Open to agents | Closed |
|---|---|---|
| `dev` | `repo list`, `plan add`, `task add` (a new plan or task waits for you), `reruns` | `repo add`, `repo remove`, `task edit`, `task update`, `start` |
| `bot` | `skill`, `mcp`, `setting`, `schedule`, `setup-dev`, `setup-git` (each a proposal), `setup`, `follow-ups` (listing), and, for a chat's agent in its own chat only, `follow-up` and `follow-ups --cancel` | for a lead, `follow-up` and `follow-ups --cancel` |
| `memory` | `search`, `read`, `propose` | `score` |
| `cron` | `routines list` | every other use of `routines` |

An agent that operad gave these tools while it works on a chat or another object
runs only the open calls, at every [access level](access.md), whatever
`mcp.actions` lists. Anything else, a command of another plugin that does not
open itself to agents included, is refused and changes nothing. The tool error
gives the command line for you to run.

A lead, whose `operad mcp` serves no object, runs the open calls too. Any other
call is refused unless `mcp.actions` names `<plugin>:<verb>`, such as
`dev:repo`. A verb whose name is also an action's and that has subcommands needs
`<plugin>:<verb> <subcommand>` instead, such as `dev:task edit`, so that
allowing the `dev:task` action does not also allow `task update`; a verb with no
action of its name, such as `dev:repo`, grants every closed use of it (`repo add`
and `repo remove`). When an action of the same name asks to confirm,
`mcp.confirmActions` must name the same grant too.

A lead may run `dev:task edit` to replace a proposed or ready task's brief and
`dev:task update` to change its title, dependencies, area or flow, when
`mcp.actions` names that grant. Both refuse a task that has already started, as
the command line does.

A plugin of your own opens its calls with the command's `agentMayRun` field;
without it, agents run none of them and a lead needs the grant. The command line
asks no grant. None of this covers an agent's own shell: a shell command,
`operad` among them, follows the access level.

### `act`

Input:

```json
{
  "type": "object",
  "required": ["action"],
  "additionalProperties": false,
  "properties": {
    "action": { "type": "string", "minLength": 1, "description": "A <plugin>:<action> name from show." },
    "id": { "type": "string", "description": "The object id when the action targets one." },
    "args": { "type": "object", "description": "The action's arguments, as its schema names them." },
    "note": { "type": "string", "description": "The note for an action whose schema declares one." }
  }
}
```

Result: the same action record `POST /v1/act` returns, with `plugin`, `action`,
`name` and `value`. It runs through `views.act`, records the actor
`{ "via": "mcp", "id": "lead" }`, and records a person's answer for a run that
waits. An action not named in `mcp.actions` is a tool error naming it and saying
the owner runs it. An action with `confirm: true` is refused the same way unless
`mcp.confirmActions` also names it.

## Errors

A JSON-RPC error is used for a malformed request, not for a view refusal:

| Code | When |
|---|---|
| `-32700` | The line is not JSON. |
| `-32600` | The message is not a JSON-RPC 2.0 request. |
| `-32601` | The method is not one of the methods above. |
| `-32602` | `tools/call` is malformed: an unknown tool, no `name`, non-object `arguments`, or arguments that do not match the tool's input schema. |
| `-32603` | An unexpected error happened while reading a view; the message is generic. |

A view refusal is a successful `tools/call` response whose result has
`"isError": true` and one text block with the view's own message. This covers
an unknown id, section or type. A tool error carries no `structuredContent`.
The server writes no stack trace and no internal name.

Example:

```json
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"no object \"task:nope\""}],"isError":true}}
```
