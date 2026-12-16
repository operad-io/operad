# ADR 0001: The Direction of operad

Status: agreed by the owner on 2026-12-16; it replaces ADR 0001 when the new core starts (README.md in this folder, step 2)

## Background

operad does four things for one person: it keeps bots, it gets tasks done in a project, it works with any coding agent, and it is used from a desktop and a phone. A general layer under these four (flows a person writes, plugins that declare objects, actions and pages, clients that know no plugin) costs more than it gives: the clients still write each page by hand, and every feature passes through an interface that only the four things use.

## Decisions

### D1: operad does four things

- **Bots.** A bot is a chat that does not end. It has its own memory and a knowledge base, and it can start work on a schedule.
- **Tasks in a project.** A person talks to the project's chat; its agent splits the work into tasks, follows them and gets them merged.
- **Any agent.** Claude Code, Codex, pi, Grok, Antigravity (agy) and radian are used through one adapter interface. A chat, a bot or a task names the agent it runs on.
- **Desktop and phone.** Both are clients of one server on the person's machine and do the three things above.

Anything that serves none of the four is not part of operad.

### D2: Everything is a chat

There is one object: a chat with an agent in a folder. A bot is a chat with a memory. A project's chat is a chat in the project's folder with the tools to open and follow tasks. A task is a chat in its own worktree that ends with a check and a merge. The clients show all three with one page.

### D3: No plugins and no flows for a person to write

The server is a fixed set of modules that call each other directly (ADR 0002). There is no plugin interface, no plugin loading and no registry of object types. A task goes through one fixed pipeline; a person does not write flows.

### D4: The product is operad: TypeScript on Bun

- The command `operad` only starts and looks after the server (ADR 0002 D11); a person works through the apps, and an agent through MCP tools and skills. The npm package `@operad-io/cli` installs the command; the npm org and the GitHub org are `operad-io`, the repository is `operad-io/operad`, public, licensed MIT. The domain is `operad.io`.
- The runtime is Bun and the language is TypeScript, for the server and for the desktop app.

### D5: An agent is the person's own

operad ships no agent. It uses the agent binaries and the logins the person already has, and each adapter enforces the same access profile.

### D6: What operad does not do

- Merge without the check passing, whatever an agent reports about its own work.
- Merge without a person: an agent merges a task only when the person authorised it beforehand (ADR 0002 D4).
- Let an agent change its own prompts and policies directly; a bot changes itself only through a proposal a person accepts.
- Require a cloud service between the phone and the person's machine.
