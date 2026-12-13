# ADR 0037: Chat Commands

Status: accepted

## Background

A chat takes text from the app, the desktop app, the terminal, Telegram and the command line. A person who types `/close` or `/model sonnet` expects an action, not a question for the agent. A separate command system would be another thing every client and every plugin had to learn, and an action already names what a person can do.

## Decisions

### D1: A chat command is an action that declares `command`

An action may carry `command`, a one-line description. Its presence is what lets a chat run the action as `/<name>`; the name is the part of the action name after the colon, so `chat:model` is `/model`. When two plugins declare the same short name on a chat, the `chat` plugin keeps it and the other plugin is typed as `/<plugin>_<action>`. The action list over HTTP and MCP carries `command`, so a client builds its `/` menu from the same declarations and names no plugin.

The rest of the line is the action's arguments, positional in the order the action declares its fields. One field takes the rest of the line; with more than one, the last field takes what is left. An action with `confirm` runs only when the text after the name is `yes`; otherwise its line says to send `/<name> yes`.

### D2: `chat:send` runs a command instead of recording a message

When the message, ignoring leading whitespace, starts with `/` and names a command this chat has, `chat:send` runs that action and records no `chat.message`; no message event starts a reply. An unknown `/xxx`, or a slash inside the text, is an ordinary message. A command works from every source because it is handled in `chat:send`, not in a client.

A command runs at once while a reply is being written: it does not wait for the reply and does not start one.

### D3: Every command leaves one transcript entry

The command and its outcome are one `chat.command` fact: who typed it, the line as typed, the outcome or the reason it was refused, and whether it ran. The transcript shows it in one shape for every command, so no client changes. It is not a message, so it is never part of what the agent is given and is never answered.

### D4: `/help` lists the chat's commands

`chat:help` is a command action. It lists every command this chat can run now, each under the name it is typed by, with the one-line description from the same action declaration. `/model`, `/effort`, `/close`, `/stop`, `/retry`, `/status`, `/pending`, `/usage` and `/help` are declared as commands; D11 adds `/new` and D12 `/compact`. `/pending` is declared by the `telegram` plugin on a chat, not by `chat`: it sends the channel's own item messages with their buttons, and the chat plugin knows no channel (ADR 0026 D1).

### D5: `/stop` stops the reply being written

`chat:stop` cancels the reply run of this chat through the plugin's run control. What was written so far stays as a `stopped` entry (ADR 0027 D2), shown as stopped. Messages that arrived during the reply stay unanswered and no new reply starts by itself; the command's line says so and says `/retry` answers the last message. With no reply running it says so and changes nothing. The run control reports whether it cancelled a run, so a plugin can tell those two cases without a second run lookup; the kernel gains no new concept. A successful stop records a `chat.stop` fact naming the cancelled run, so `/retry` and `/status` do not read the command's words. The action is a command and appears in the chat's actions; its button word is "Stop".

### D6: `/retry` is offered only while it would answer the last message again

`chat:retry` starts a reply again when the last attempt failed, was stopped, or was interrupted by a serve stop, restart or crash. The failed, stopped or interrupted attempt stays in the record, and the new reply continues the chat's session from the messages that are still unanswered, including ones that arrived during the interrupted reply.

It is offered only when it would start such a reply: the chat is open, a message waits for a reply, no reply is being written, and the last attempt failed, was stopped or was interrupted. Otherwise it is not among the chat's actions, and its `why` says why: the last reply finished normally, no attempt has failed or stopped yet, or a reply is being written. A stop records its fact before the stopped half reply enters the record, so that fact alone makes the retry offered at once. One rule decides the offer and the run, and the run checks it again because a reply may start between the two.

Typing `/retry` when it is not offered answers with the line it answered with before this rule, and starts nothing; a reply being written is the one new line. A retry of one attempt starts one reply, so repeating the command before that reply begins does not answer twice. It is a command.

### D7: Telegram shows the commands as a menu and a choice as buttons

A command is typed into a Telegram chat as any other text, with the bot's name allowed after the command's name (`/model@operad_bot sonnet` is `/model sonnet`), and its text reaches `chat:send`, so the `chat` plugin still handles every command. The plugin registers the chat's commands with `setMyCommands` at start and again when the set changes: the name typed after `/` and the one-line description from the same action declaration. A name Telegram's menu cannot take (lowercase letters, digits and underscores, at most 32 characters) is left out and logged; it still runs when typed. Telegram's own `/start` gets a short greeting that points at `/help` and starts nothing. A command typed before the person has a chat opens one on the bot, as a first message does, so `/help` works from the start.

A command whose one argument is a choice (an `enum` in the action's schema, such as `/model` and `/effort`) sent without it answers with the choices as an inline keyboard, paged when they do not fit, instead of running. A button shows the name the schema's `info` gives its choice, followed by the choice when two share a name, else the choice itself. A tap runs the command as `/<name> <choice>` through `chat:send`; the keyboard goes and the message is edited to `chosen:` and what the button showed, as an answered pending item's message is edited to `answered: <choice>`. What a typed command returns is sent to the Telegram chat in a reply's shape. Only a listed user's command runs, as with a message: one from anyone else is dropped without a reply.

### D8: `/status` says where the chat stands and what it has used

`chat:status` is a command action. It reads the chat's facts and asks the run control whether the latest run is still active, so a run a crash left is not called writing; it costs no tokens and works while a reply is being written. In a few short lines it shows the agent, the model and effort in force, whether a reply is being written and since when, how many messages wait, the cost and token usage of the session so far, and the usage of the last reply. When the reply records its timings, the last reply line also shows its time to first output. A number an agent did not report, such as a cost, is said to be unknown and is never shown as 0. When some replies reported a number and others did not, the session total is marked partial: `≥` for a cost and "at least" for tokens. It is a command and leaves one transcript line like every other command.

### D9: An ordinary message sent during a reply is interjected

A message that is not a command and arrives while a reply is being written is handed to the agent in that same reply, after the tool calls already running. It does not interrupt the reply and does not start another round. The agent is given it only when its harness declares `takesMessagesMidRun`; an agent that does not leaves the message unanswered for the next round, as before. A message with an attachment also waits for the next round, where its images and files reach the agent as a first message's do; the mid-run inbox carries text only. A message is never delivered to the agent as a command: `/stop` and the other commands still run at once and never enter the reply. The message is recorded where it was sent and is marked answered by an attempt that took it, even when that attempt then ends waiting, fails or is stopped; one the reply ended before the agent took it waits for the next round, so it is neither lost nor answered twice. A harness reports whether it could still take the message, so one the run ended before queuing is not counted as taken. There is no `/steer` command.

### D10: The TUI lists a chat's commands in its input

On a chat's page, `/` opens its input with the commands listed from the same action declarations: the name typed after the slash, the one-line description, and the arguments the command takes, a choice showing its options. The list filters as the person types. Choosing a command fills the line; it does not run the action. Sending the line goes through `chat:send` like any text, so the same declaration decides whether it is a command. A line that names no command is sent as written. The `:` palette keeps listing every action; elsewhere `/` keeps its key meaning.

### D11: `/new` starts a new agent session in the same chat

`chat:new` is a command action: `/new`. It records a `chat.new` fact and clears the chat's session reference for its current agent, so the next reply continues no earlier session: the transcript stays, the next message reaches an agent with no earlier context, and the bot's memory notes ride on it as on any first message of a session (ADR 0026 D18). The `context` view carries nothing until that reply (ADR 0026 D16). The kept worker of the chat is ended, so no live session survives in memory. It is refused while a reply is being written, as `/retry` is, and a reply from before the fact is never the session in force. It leaves one transcript line like every command and is listed in `/help`, the TUI's `/` list and the Telegram menu from its declaration, with no client change.

`/new <goal>` also starts the new session with a brief for that goal. The action records the goal and the old session's reference in the `chat.new` fact and starts a reply round, whose first work is the brief: one call to the chat's own agent, resuming the old session with a read-only profile and no tools, asked for at most 300 words on what was decided, the files touched, the open questions and the goal. The text is recorded as a `chat.brief` fact with the call's model, tokens and cost, and the chat's cost sums it like a reply's. The person sees one line in the chat, a call named `/new` with the goal as its input; opened, it holds the brief. The brief and the goal ride on the prompt of the new session's first reply, as the memory notes do, and on no other; `/new` starts no reply of its own, so the agent answers the next message. A call that cannot be made, or fails, leaves a brief that holds the goal and the reason, and never holds the session back. A chat with no earlier session makes no call. `/new` with no goal is unchanged and starts blank. It is refused while a reply is being written, goal or not. The command adds no label: the line reuses the command's own name.

A new session means, per agent, a reply with no `resumeSession`: `pi` creates a new session file, `claude` starts without `resume`, `codex` starts a thread instead of resuming one.

### D12: `/compact` compacts a pi chat's context now

`chat:compact` is a command action offered on an open chat whose agent is `pi`; on another agent it is not offered, and `/help`, the TUI list and the Telegram menu, which read the declarations, do not list it. A person asks for what happens by itself when a pi context nears the window (ADR 0023 D12): one silent turn lets the bot write what it should remember to its memory, then pi compacts the session.

It records a `chat.compact` request fact and starts a reply run when none is being written; when one is, the request is taken by the next round of that flow after the reply ends, so it never waits for another message. A run with no message waiting passes `only` and writes no reply; one with a message waiting answers it and compacts after it. The run marks the request taken before it starts, so a compaction that fails is not tried again by each following reply.

The command's own line says `compacting the context`. When the run ends, a second line says the context was compacted (from about how many tokens to about how many, and whether the agent wrote to memory first), or that nothing was compacted. An automatic compaction leaves the same kind of line, named `compact (automatic)`, after the reply it followed. Both are `chat.command` facts, so no client changes; they are not messages and are never part of what the agent is given.


### D13: `/private` starts and ends a stretch that is not remembered

`chat:private` is a command action offered on an open chat of a bot, `/private`; the same command turns the stretch off. It takes no argument and is refused while a reply is being written. Its two lines are short and use no internal words: on, `Not remembered / 不记入记忆: on. Messages from here stay in this chat but are not saved to memory or search. Send /private again to end it.`; off, `Not remembered / 不记入记忆: off. What you sent meanwhile was not saved, but this chat may still recall it. Send /new to start clean.` (ADR 0026 D23). It is listed in `/help`, the TUI's `/` list and the Telegram menu from its declaration: "Start or end a stretch that is not remembered: messages stay in the chat but do not enter the bot's memory."
