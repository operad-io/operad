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
Codex         ok   5h 100% left · 7d 67% left
OpenCode Go   ok   5h 92% left · 7d 53% left · 30d 30% left
```

A row ends with what is left in each window. Its state is `ok`, `limited` when a
window is used up, or `unknown` when there is no reading yet or the provider
could not be read; in `unknown` the row also says why. Opening a subscription
gives the plan, when its provider names one, and a table with the used share,
the left share and when each window resets.

## Turn it on

A new home leaves the `usage` plugin off. Turn it on with:

```sh
operad plugin enable usage
```

Restart `serve` if it does not reload by itself.

## Where the numbers come from

| Subscription | Read from | Shown when |
|---|---|---|
| Antigravity (Google) | `agy usage` | `agy` is on `PATH` |
| Codex (ChatGPT plan) | `codex app-server`, the request `account/rateLimits/read` | `codex` is on `PATH` |
| OpenCode Go | `GET https://opencode.ai/zen/go/v1/usage` with the key pi holds for its `opencode-go` provider | `~/.pi/agent/auth.json` has that key |

No model is called. The login of `agy` and `codex` stays their own. The OpenCode
Go key is read from pi's file for each request, sent only to opencode.ai, and
never stored, logged or put in an error message. A subscription that is not set
up on this machine has no row.

## When it reads

While `operad serve` runs, the list is brought up to date every `refreshMinutes`,
15 minutes by default; `0` turns that off. A list is at most one interval old
even when no `serve` runs: the first list of a command reads what is older. A
reading less than a minute old is shown again instead of read again. A reading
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
| `usage.piAuthFile` | `~/.pi/agent/auth.json` | Where pi keeps its provider keys. |
