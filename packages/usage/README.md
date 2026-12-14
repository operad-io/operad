# @operad-io/usage

**The usage plugin.** It shows how much of each model subscription on this
machine is left: one row per subscription, with the state (`ok`, `limited` or
`unknown`) and what is left in each window. Opening a subscription reads it
again and shows a table.

This package is part of [operad](https://github.com/operad-io/operad) and ships
with `@operad-io/cli`. A new home leaves the plugin off; a person turns it on
with `operad plugin enable usage`.

```
Antigravity   ok   Gemini Models 7d 99% left · Gemini Models 5h 97% left · …
Claude max    ok   5h 95% left · 7d 43% left · Fable 7d 51% left
Codex         ok   5h 100% left · 7d 67% left
Grok Premium  ok   7d 94% left
OpenCode Go   ok   5h 92% left · 7d 53% left · 30d 30% left
```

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
running. That usage request is experimental,
so when its answer changes the row is `unknown` with one line saying so. An
API-key login has no plan limits, and its row says they do not apply. The
OpenCode Go key is read from pi's file for each request, sent only to
opencode.ai, and never stored, logged or put in an error message. A subscription
that cannot be read keeps its row, in the state `unknown`, with one line saying
why.

## Documentation

- User guide: [docs/user/usage.md](https://github.com/operad-io/operad/blob/main/docs/user/usage.md)
- Website: <https://operad.io>

MIT licensed.
