# ADR 0013: Actions Are Commands

Status: accepted

## Background

A client (command line, TUI, iOS, web page) knows no plugin. Otherwise every new plugin would change every client, and a plugin an agent writes on the spot could not be used on a phone at once. A plugin only produces content, a client only renders, and the kernel carries it.

## Decisions

### D1: An action is a command named `plugin:action`

On the command line: `operad dev:confirm <id>`; `operad dev confirm <id>` is accepted too, and `operad confirm <id>` when it does not clash. In the TUI, `:` opens the command palette, which fuzzy-matches `plugin:action`, acts on the selected object, and lists only the actions it can use together with their bound keys. iOS lists the same actions in the `⋯` menu of an object page. When no object is selected, the palette lists commands that need no object (for example `dev:task-add`).

### D2: An action declares its parameters (JSON Schema) and `confirm`

A string with `role: "note"` in the parameters is a description to fill in (for example `dev:reject`), and `confirm: true` asks for confirmation before executing (for example `dev:merge`, `dev:cancel`). The command line generates `--<name>` from the schema. In a terminal, a missing required note is prompted for; `confirm` asks `[y/N]`, and `--yes` skips it.

### D3: Keys have two layers

A plugin can carry default bindings (`{ "m": "dev:merge" }`). A user overrides them in `~/.operad/keys.json` in the same format, and the user's wins. When two plugins' default keys clash, the one loaded second does not take effect, a line is shown at startup, and the palette still works.

### D4: A command knows which object's agent runs it

When operad's tools are given to an agent that works on an object, the host passes that object, as `<type>:<id>`, to every command the agent runs through the `command` tool (`ctx.caller`). The harness starts or opens the tools with it; no argument of the command can set or change it. A command a person runs on the command line or over HTTP has none. The kernel reads no meaning into it. The `chat` reply gives its chat.

### D5: A command knows the agents that are loaded

A command is given what an action is given about agents: the loaded agents that
are on this machine, how to set up the missing ones, and each agent's models,
efforts, capabilities and signed-in answer. A command that proposes something an
agent will run can so refuse at once what could not run (ADR 0030 D10).

### D6: A wrong verb is answered with the plugin's verbs

When the `command` tool names a verb its plugin does not declare, the refusal
lists the verbs that plugin declares, each on one line as
`<plugin> <verb> <arguments>`. The verb `help` (also `--help` and `-h`) of a
plugin that declares no such verb answers that list and is not a refusal, and so
does a declared verb whose only argument is `--help` or `-h`: the command is not
run. A plugin that is not loaded, or declares no verb, is answered with the names
of the plugins that declare verbs.

### D7: An agent runs only the commands a plugin opens to it

The `command` tool, called for an agent that works on an object (D4), runs a command only when the command declares that an agent may run it with those arguments: `agentMayRun`, true or a function of the arguments after the verb. A command that declares nothing is closed to agents. A plugin opens a command, or one use of it, only when it reads, when what it makes waits for a person before it takes effect, or when what it changes is the agent's own (ADR 0030 D16). The kernel carries the declaration, as it carries `reachesOutside` (ADR 0025 D11); the tool applies it.

Any other call is refused before the command runs. The result says that nothing was changed, gives the command line, and says to ask the person to run it. It is refused and not asked, because operad's tools run apart from the agent's step and cannot put a question to a person (ADR 0026 D6), and because an agent is already answered this way about an action the owner keeps (ADR 0034 D4). The rule holds at every access level (ADR 0025 D8), which judges the agent's own tools and not operad's. A shell command the agent runs, `operad` among them, is judged by the access level and not by this rule. A command a person runs on the command line or over HTTP, and one run through `operad mcp` with no such object, are not affected. The list of a plugin's verbs (D6) runs nothing and is answered to every caller.

| Plugin | Open to an agent | Closed |
|---|---|---|
| `dev` | `repo list`, `plan add`, `task add`, `reruns` | `repo add`, `repo remove`, `task edit`, `task update`, `start` |
| `bot` | `skill`, `mcp`, `setting`, `setup-dev`, `setup-git`, `schedule`, `telegram-user` (each a proposal), `setup`, `follow-up`, `follow-ups` | none |
| `telegram` | `connect`, `senders` | none |
| `memory` | `search`, `read`, `propose` | `score` |
| `cron` | `routines list` | every other use of `routines` |
