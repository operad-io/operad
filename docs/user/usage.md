---
description: The usage plugin: how much of each model subscription on this machine is left.
---

# Usage

The `usage` plugin shows how much of each model subscription set up on this
machine is left. It owns one kind of object, a subscription, one row each, and
one section, Usage, which reads the subscription again when you open it and
shows a table of its windows.

```
Antigravity   ok   Gemini Models 7d 99% left · Gemini Models 5h 97% left · …
Claude max    ok   5h 95% left · 7d 43% left · Fable 7d 51% left
Codex         ok   5h 100% left · 7d 67% left
Grok Premium  ok   7d 94% left
OpenCode Go   ok   5h 92% left · 7d 53% left · 30d 30% left
```

A row ends with what is left in each window. A Claude row's name also carries
the plan its answer gives (such as `Claude max`). Its state is `ok`, `limited` when a
window is used up, or `unknown` when there is no reading yet or the provider
could not be read; in `unknown` the row also says why. Opening a subscription
gives the plan, when its provider names one, and a table with the used share,
the left share and when each window resets.

## `/usage` in a chat

Type `/usage` in any chat, from any client. It answers with a header saying the
numbers are what is left, then one block per subscription in the same order as
the rows above. A block starts with the subscription's title in bold, then one
line per group of windows. The windows of one model group share a line, shortest
first; a window at or under 10% left, or at its limit, also says when it resets.

```
What is left in each window:
**Antigravity**
Gemini Models · 5h 97% · 7d 99%
Claude and GPT · 5h 0% (resets in 2h 10m) · 7d 100%
**Claude max**
5h 95% · 7d 43%
Fable · 7d 51%
**Codex**
5h 100% · 7d 67%
**Grok Premium**
7d 94%
**OpenCode Go**
5h 92% · 7d 53% · 30d 30%
```

A reading older than a minute is read again first, as opening the subscription
does. It finds the subscriptions this machine has, as opening the list does. A
subscription that cannot be read shows its reason instead of numbers, and the
other blocks stay. With no subscription at all it answers in one line. It costs
no model call, runs while a reply is being written, and leaves one entry in the
chat's transcript. `/help` lists it, Telegram shows it under the message box,
and a chat's input lists it after `/`; when the plugin is off, `/usage` is not a
command and is sent as an ordinary message.

## Turn it on

A new home leaves the `usage` plugin off. Turn it on with:

```sh
operad plugin enable usage
```

It turns on `chat` first, because `/usage` is a chat command. Restart `serve`
if it does not reload by itself.

## Where the numbers come from

| Subscription | Read from | Shown when |
|---|---|---|
| Antigravity (Google) | `agy usage` | `agy` is on `PATH` |
| Claude | a Claude Agent SDK session, the usage request `get_usage` (experimental) | `claude` is on `PATH` |
| Codex (ChatGPT plan) | `codex app-server`, the request `account/rateLimits/read` | `codex` is on `PATH` |
| Grok (Grok Build plan) | `grok usage --json` | `grok` is on `PATH` |
| OpenCode Go | `GET https://opencode.ai/zen/go/v1/usage` with the key pi holds for its `opencode-go` provider | `~/.pi/agent/auth.json` has that key |

No model is called and no prompt is sent. The login of `agy`, `codex` and `grok`
stays their own: a Grok reading reads no `~/.grok/auth.json` or any other Grok
credential file. A Claude reading uses Claude Code's own login: operad reads no
Claude credential, Keychain entry or `~/.claude/.credentials.json`. A Claude
reading starts one short session, asks it for the plan and its windows, and
closes it, stopping a `claude` that outlives that close, so no `claude` is left
running. It uses the Agent SDK the `claude`
plugin installs; a home without that install says so in the row. That usage
request is experimental, so when its answer changes the row is `unknown` with
one line saying so instead of the numbers. An API-key login has no plan limits,
and its row says they do not apply. The OpenCode Go key is read from pi's file
for each request, sent only to opencode.ai, and never stored, logged or put in
an error message. A subscription that is not set up on this machine has no row.

## When it reads

While `operad serve` runs, the list is brought up to date every `refreshMinutes`,
15 minutes by default; `0` turns that off. A list is at most one interval old
even when no `serve` runs: the first view of the subscriptions in a command
reads what is older, and a list of another type reads nothing. A reading less
than a minute old is shown again instead of read again. A reading
that says the same as the one stored writes no new version; its time is written
again every quarter of an hour.

Opening a subscription reads it again, unless its reading is less than a minute
old.

## Settings

The settings are on [`config.json`](config.md#usage):

| Setting | Default | What it does |
|---|---|---|
| `usage.refreshMinutes` | `15` | How often the list is brought up to date while `operad serve` runs. `0` reads only when a subscription's page is opened. |
| `usage.agyCommand` | `agy` | The `agy` to run. |
| `usage.codexCommand` | `codex` | The `codex` to run. |
| `usage.grokCommand` | `grok` | The `grok` to run. |
| `usage.claudeCommand` | `claude` | The `claude` to start the reading's session with. |
| `usage.piAuthFile` | `~/.pi/agent/auth.json` | Where pi keeps its provider keys. |
