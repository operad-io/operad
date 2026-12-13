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

The `command` tool, called for an agent that works on an object (D4), runs a command only when the command declares that an agent may run it with those arguments: `agentMayRun`, true or a function of the arguments after the verb, which is also given that object, or none for a lead (D9). A command that declares nothing is closed to agents. A plugin opens a command, or one use of it, only when it reads, when what it makes waits for a person before it takes effect, or when what it changes is the agent's own (ADR 0030 D16). The kernel carries the declaration, as it carries `reachesOutside` (ADR 0025 D11); the tool applies it.

Any other call is refused before the command runs. The result says that nothing was changed, gives the command line, and says to ask the person to run it. It is refused and not asked, because operad's tools run apart from the agent's step and cannot put a question to a person (ADR 0026 D6), and because an agent is already answered this way about an action the owner keeps (ADR 0034 D4). The rule holds at every access level (ADR 0025 D8), which judges the agent's own tools and not operad's. A shell command the agent runs, `operad` among them, is judged by the access level and not by this rule. A command a person runs on the command line or over HTTP is not affected. One run through `operad mcp` with no such object is a lead's and follows D9. The list of a plugin's verbs (D6) runs nothing and is answered to every caller.

| Plugin | Open to an agent | Closed |
|---|---|---|
| `dev` | `repo list`, `plan add`, `task add`, `reruns` | `repo add`, `repo remove`, `task edit`, `task update`, `start` |
| `bot` | `skill`, `mcp`, `setting`, `setup-dev`, `setup-git`, `schedule`, `plugin`, `telegram-user` (each a proposal), `setup`, `follow-up`, `follow-ups` (setting and canceling in the agent's own chat only, ADR 0030 D16) | to a lead only: `follow-up`, `follow-ups --cancel` (D9) |
| `chat` | `attach` (a file on the reply the agent is writing, ADR 0027 D10) | none |
| `telegram` | `connect`, `senders` | none |
| `memory` | `search`, `read`, `propose` | `score` |
| `cron` | `routines list` | every other use of `routines` |

### D8: A question is the person's, except an open worker question the owner grants

A question that waits for a person is the person's: a permission question (ADR 0025 D4), a question an agent asked, a form, a flow wait. No question is addressed to an agent, so the tools an agent is given (`operad mcp` and a chat's tools) record no answer to one, whether it belongs to the agent's own run or another, except as below.

An open question a worker asked is a form (ADR 0008 D7), so it carries its own text and `questions`, not a permission's choices, and it takes the person's text or choices. Only a lead may answer it, with the `answer` tool, when `mcp.answers` names `*`, the item's flow, its object key `<type>:<id>` or its object type. The tools of an agent that works on an object never answer one, its own question included. That grant is the owner's; without it the tools refuse as before. It opens neither a permission ask nor a plan review: a permission question has no `questions` and keeps `allow_once`, `allow_always` and `reject_once`, and a plan review is about a plan, not an open question the worker chose to ask. A chat agent's question is not a worker's either. A question whose choices are the object's actions keeps the rule below.

One kind of question stands for actions: its choices are all actions of its object, and it is no form. The `answer` tool with such a choice runs that action as `act` does, under `mcp.actions` and `mcp.confirmActions`, so what an agent may do there is what the owner allowed and nothing more. An action the owner allows that answers questions itself (`chat:access`, ADR 0025 D8) gives the agent that too. A person's clients (command line, HTTP, channels) answer as before.

These are the tools only. A command an agent runs in its own shell is judged by the access profile (ADR 0025 D8), not by this rule; a deny there, such as `operad` in a bot chat, is what holds one back.

### D9: A lead's command needs the owner's grant unless the command is open

`operad mcp` with no object serves a lead, and its `command` tool keeps the same allow list as `act`. A call the command declares open (D7) runs. Any other runs only when `mcp.actions` names `<plugin>:<verb>`; when the verb's name is also an action's and the call names a subcommand, it names `<plugin>:<verb> <subcommand>`, so the grant cannot open another use of the same verb. When an action of that name asks to confirm, `mcp.confirmActions` must name the same grant too. So a command that declares nothing needs the grant for every call, and a plugin that has not said what its verb changes is held back.

What is open only because it is the agent's own is not open to a lead, which has no chat of its own: `bot follow-up` and `bot follow-ups --cancel` need the grant, and listing a chat's follow-ups does not.

The grant is the lead's. It opens no call to an agent that works on an object (D7). A person's command line and HTTP ask no grant.
