# @operad-io/harness-grok

**The Grok harness.** Starts the user's own Grok Build CLI (`grok`) as an ACP
server in a directory, runs one `agent` step and reads the prompt answer. The
step starts `grok --permission-mode default --no-memory --no-subagents
[--deny <rule>] agent --no-leader stdio`; it never passes `--always-approve`,
never sends `/always-approve` and never sets the ACP `yoloMode`.

operad installs no Grok and makes no login: the agent, its login and its quota
belong to the person. The plugin is `grok`, the step `grok/agent` and the flow
`grok:prompt`.

This package is part of [operad](https://github.com/operad-io/operad) and ships
with `@operad-io/cli`. A new home leaves the plugin off; a person turns it on
with `operad plugin enable grok`. A chat uses `grok` only when a person names it
or sets the bot's harness to it, as `agy` is used.

## Documentation

- User guide: [docs/user/dev.md](https://github.com/operad-io/operad/blob/main/docs/user/dev.md)
- Website: <https://operad.io>
- Developer reference: `REFERENCE.md` in this directory

MIT licensed.
