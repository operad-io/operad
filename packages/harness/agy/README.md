# @operad-io/harness-agy

**The Antigravity harness.** Starts the user's own Google Antigravity CLI
(`agy`) as an ACP server in a directory, runs one `agent` step and reads the
prompt answer. The step starts `agy acp --disable-telemetry`; it never passes
`--dangerously-skip-permissions`.

operad installs no Antigravity and makes no login: the agent, its login and its
quota belong to the person. The plugin is `agy`, the step `agy/agent` and the
flow `agy:prompt`.

This package is part of [operad](https://github.com/operad-io/operad) and ships
with `@operad-io/cli`. A new home leaves the plugin off; a person turns it on
with `operad plugin enable agy`.

## Documentation

- User guide: [docs/user/dev.md](https://github.com/operad-io/operad/blob/main/docs/user/dev.md)
- Website: <https://operad.io>
- Developer reference: `REFERENCE.md` in this directory

MIT licensed.
