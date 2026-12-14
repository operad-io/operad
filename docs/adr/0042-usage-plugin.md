# ADR 0042: The Usage Plugin

Status: accepted

## Background

A person may have several model subscriptions on one machine, each with its own
metered windows: Antigravity, a ChatGPT plan read by Codex, and OpenCode Go. The
numbers exist in each tool already, and asking a model for them would spend the
very thing being measured. The plugin that shows them is a domain plugin: the
kernel needs no new feature for it.

## Decisions

### D1: One object per subscription, one Usage section

The plugin is `usage`, a `domain`. Its one object type is `subscription`, one
object per subscription set up on the machine. A row shows the subscription's
name, its state and, at the end, what is left in each window. Claude's and
Grok's titles also name the plan their answer gives (`pro`, `max`, `team`, or
Grok's `Premium`), so the row and `/usage` say it too. The state is `ok`,
`limited` when a window is used up, or `unknown` when there is no reading or the
provider could not be read; an `unknown` row also says why. The type has one
section, `Usage`, which reads the subscription again when it is opened and shows
its plan, when the provider names one, and a table of window, used share, left
share and reset time.

### D2: What it reads, and the credential rule

Usage is read only where the subscription's own tool publishes it:

- Antigravity, by running `agy usage`;
- a ChatGPT plan, by starting `codex app-server` and asking it
  `account/rateLimits/read`;
- Grok, by running `grok usage --json`;
- OpenCode Go, by `GET https://opencode.ai/zen/go/v1/usage`;
- Claude, by one Claude Agent SDK session that asks its experimental usage
  control request (`get_usage`, with `skip_behaviors` set) and is closed before
  the reading ends. The session starts with no prompt and no tools, so no model
  is called and no transcript is written. A claude that outlives the session's
  close is marked by the reading, then stopped (TERM, then KILL after the
  platform's grace), so a reading leaves none behind.

No model is called and no prompt is sent. The login of `agy`, `codex` and
`grok` stays their own: a Grok reading reads no `~/.grok/auth.json` or any
other Grok credential file. A Claude reading uses Claude Code's own login:
operad reads no Claude credential, Keychain entry or
`~/.claude/.credentials.json`. The OpenCode
Go request carries the key pi keeps for its `opencode-go` provider in
`~/.pi/agent/auth.json`. That file is read for each request and the key is sent
to opencode.ai and nowhere else. It is never stored, logged or put in an error
message or a row. A refused or unreachable request says only which kind of
failure it was. The Claude usage API is marked experimental by its SDK, so its
answer is read in one function behind a small interface, its shape is checked,
and a changed answer is an `unknown` row with the reason, never a failed
reading. The SDK is the one the `claude` plugin installs in the home's plugin
project, where the home's install omits the SDK's own claude binary. This
plugin names it as an optional peer and a development dependency at the same
version as the claude harness, never as a dependency, so a CLI install carries
no second claude. Z.AI is not read by this plugin.

### D3: When it reads

While `operad serve` runs, a tick brings the subscriptions up to date every
`refreshMinutes`, 15 by default; `0` turns the tick off. A tick starts a reading
and does not wait for the provider. A reading starts at most one claude session,
so a tick can start at most one; a list and a page that ask at the same time
share the reading in flight, so they start one session and not two. A list is at
most one interval old even when
no `serve` runs: the first view of the subscriptions in a command reads what is
older, and a list of another type reads nothing. A reading less than a minute
old is reused. A reading that says the same as the stored one
writes no new version, and its time is written again every quarter of an hour,
so an unchanged subscription does not grow the history. Opening a subscription
reads it again unless its reading is less than a minute old.

### D4: It ships off in a new home

The plugin ships with operad, in the CLI's own packages, and a new home leaves
it off. A person turns it on with `operad plugin enable usage`, which offers it
among the optional plugins and turns on `chat` first, because `/usage` is a
chat command. Whether a new home should instead turn it on is the owner's
decision and not made by this ADR.

### D5: Its commands go through the platform

A command the plugin runs is started and stopped through
`@operad-io/engine/platform`: the one-shot `agy usage` and `grok usage --json`
through `runLine`, and
`codex app-server` after the platform's program lookup, with standard input and
output as pipes, because it speaks JSON lines and a terminal would add escape
sequences on Windows. On macOS and Linux the child leads a process group of its
own, and its stop signals the platform's group stop with TERM, then KILL; on
Windows it stops the process by its own pid. The plugin starts no process of its
own and signals only what it started. A Claude reading's session is started and
stopped by the Agent SDK through the one call this plugin makes; the reading
closes that session before it ends and stops a claude that outlives the close,
so it leaves no claude behind. On Windows, where the marker lookup has no `ps`,
that one call is given the platform's launcher as its spawn: the claude joins a
job of its own and the session's close ends that job. The marker it gives that
claude is internal and is on no user page.
