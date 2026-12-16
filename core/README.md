# `@operad-io/core`

The new core of operad, built beside the old packages. It keeps only the seven
modules of ADR 0002 D1 and the platform layer under all of them. Modules call
each other's functions directly; nothing is registered or loaded at run time.
Core imports nothing from `packages/` and has no plugin interface or registry.

## Modules

| Module | What it owns |
|---|---|
| store | the append-only fact log on sqlite, the only storage (no second backend and no backend interface) |
| agents | one adapter per agent, the access profile, how many of each run at once, how much of each subscription is left |
| chats | messages, the live stream, a question asked in the middle, attachments |
| bots | a bot's memory, knowledge base and search |
| projects | worktrees, the check, the merge queue |
| tasks | a task's rules and steps, for a project or a bot: order, start time, queue, ending; the task tools an agent leads with |
| connection | the HTTP interface, MCP over HTTP, pairing a phone, the tailnet node, Telegram |

The platform layer (process groups, file locks, directory watches, pseudo
terminals, sqlite open settings) sits under every module in
`core/src/platform/`.

## Where the decisions are

The two ADR texts that describe the new core live in `docs/backlog/operad-rewrite/`
until the switch:

- `docs/backlog/operad-rewrite/adr-0001-direction.md`
- `docs/backlog/operad-rewrite/adr-0002-core-boundary.md`

The rewrite order and open questions are in
`docs/backlog/operad-rewrite/README.md`. Mutation checks are recorded in
`core/MUTATIONS.md`.
