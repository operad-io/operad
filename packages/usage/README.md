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
Codex         ok   5h 100% left · 7d 67% left
OpenCode Go   ok   5h 92% left · 7d 53% left · 30d 30% left
```

## Where the numbers come from

| Subscription | Read from | Shown when |
|---|---|---|
| Antigravity (Google) | `agy usage` | `agy` is on `PATH` |
| Codex (ChatGPT plan) | `codex app-server`, the request `account/rateLimits/read` | `codex` is on `PATH` |
| OpenCode Go | `GET https://opencode.ai/zen/go/v1/usage` with the key pi holds for its `opencode-go` provider | `~/.pi/agent/auth.json` has that key |

No model is called. The login of `agy` and `codex` stays their own. The OpenCode
Go key is read from pi's file for each request, sent only to opencode.ai, and
never stored, logged or put in an error message. A subscription that cannot be
read keeps its row, in the state `unknown`, with one line saying why.

## Documentation

- User guide: [docs/user/usage.md](https://github.com/operad-io/operad/blob/main/docs/user/usage.md)
- Website: <https://operad.io>

MIT licensed.
