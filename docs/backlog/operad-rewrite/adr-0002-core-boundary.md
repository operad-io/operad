# ADR 0002: The Core Boundary

Status: agreed by the owner on 2026-12-16; it replaces ADR 0002, The Kernel Boundary, when the new core starts (README.md in this folder, step 2)

## Background

The server is small because it does only the four things of ADR 0001, not because the rest is moved into plugins. A person should meet few words, and the same words on every client.

## Decisions

### D1: Seven modules and a platform layer

| Module | What it owns |
|---|---|
| store | the append-only fact log on sqlite, the only storage (no second backend and no backend interface) |
| agents | one adapter per agent, the access profile, how many of each run at once, how much of each subscription is left |
| chats | messages, the live stream, a question asked in the middle, attachments |
| bots | a bot's memory, knowledge base and search |
| projects | worktrees, the check, the merge queue |
| tasks | a task's rules and steps, for a project or a bot: order, start time, queue, ending; the task tools an agent leads with |
| connection | the HTTP interface, MCP over HTTP, pairing a phone, the tailnet node, Telegram |

The platform layer (process groups, file locks, directory watches, pseudo terminals, sqlite open settings) is under all of them. A module calls another module's functions directly. Nothing is registered or loaded at run time.

### D2: The words a person sees

- Six nouns: **bot**, **project**, **chat**, **task**, **queue** and **pending** (the list of what waits for a person).
- A task's five states: **Queued**, **Working**, **Pending**, **Done** and **Closed**. A task in the state Pending is the same thing as an item in the pending list.
- A task's four actions: **Done**, **Close**, **Move to front** and **Run checks again**.

There is no history page: what a task did, step by step, is in its chat. Internal names (module, fact, adapter, worktree pipeline) never appear in command names, output, errors meant for a person, or user docs. A new user-visible word needs the owner's agreement.

### D3: A task is a chat with an end

- Its first message is what to do. A reply to it changes what it does; there is no separate object for a brief or for rework.
- A reply to a queued task changes what it will do; the task stays queued and still waits for what it waits for.
- A reply while a merge is in progress, before the merge has written the main branch, stops the merge and sends the task back to working. Writing the main branch is one step: once it is written the task is done, and a later reply opens a new task that follows it.
- It has five states: queued (not started: it waits for another task, a start time or a place in its queue), working, pending (it waits for a person), done, and closed (stopped before it was done). A person sees the reason beside queued and pending, and the current step beside working.
- Done is the end of every kind of task. A task that changed code is merged as part of becoming done, and its chat shows the merge as a line; a task that changed nothing (a review, a question, a scheduled report) is done with its last message as the result. Merged is not a state, and merging is not an action of its own.
- There is no failed state: a failed check sends the task back to work, and after repeated failures it is pending with the reason.
- A task whose checks passed but whose merge has a conflict is not done: it goes back to working with the conflict as a message.
- A person's actions on a task are: accept it as done (which merges when there is something to merge), close it, move it to the front (D8) and run its checks again. Sending a message replaces rework; stopping the chat replaces pause.
- It works in its own worktree and goes through the steps its rules choose (D5), in a fixed order.

### D4: A plan is a message

An agent proposes tasks in a message and opens them when the person agrees. There is no plan object. Opening a task, reading tasks, replying to one, closing one and accepting one as done are tools, given over MCP with a skill that says how to use them. Any agent that has them can lead: a chat in the project, a bot, or an agent session outside operad. The role has no user-visible name. A task records the chat or session that opened it, called its opener below.

A task waits for the person to accept it unless the person authorised its opener beforehand: for the whole project in the project's settings, or for the tasks the person agrees to when the opener proposes them. An authorised opener may accept the task as done once its checks passed, which merges it. An opener outside operad follows the same rule. The same actions are open to the person on any client.

### D5: The agent writes a task's rules, the server enforces them

When an agent opens a task, it writes the task's rules as fields of the task: the tasks it comes after, when it starts (D7), the queue it is in (D8), the checks to run (commands), and how it becomes done: by itself once the checks pass, or when it is accepted (by the person, or by its opener when the person authorised that, D4). The tool's own description gives the format, and a skill tells the agent how to split work and which checks to choose.

The server enforces what is written: a task does not start before the tasks it comes after are done, and a merge is refused until every check of the task passed on what is merged. A rule that is only prose in a message binds nobody.

- A new task may name only tasks that already exist as the tasks it comes after, so opening tasks cannot make a cycle. A later change of what a task comes after is refused when it would make a cycle, and the refusal names the cycle (a → b → a).
- When a task it comes after is closed, the waiting task becomes pending with that reason. A reply from the person means "go on without it": the task goes back to its queue and starts when it has a place.

The server knows a fixed set of steps: prepare (commands before the work; a prepare command may answer that there is nothing to do, and the task is then done without starting its agent, with that answer as its last line), work, check (commands), wait for a person, and merge (with the check of the merged main branch, which may cover several tasks at once). A task's rules choose among these steps and set their parameters; they add no new kind of step. There is no flow a person writes and no general flow engine.

### D6: A review is a task

A task that changed nothing is done with its last message as the result (D3). A task may work in another task's worktree without writing to it. A review is such a task: the opener of a task opens a review on it, in a queue whose agents review, reads its result, and then accepts the reviewed task as done or replies to it with what to change. Whether to review, how often to send work back and when to stop are the opener's practice, given by a skill; the server enforces only the checks.

### D7: A schedule is a task with a start time

A task's rules may give when it starts: one time, or a rule that repeats. The server starts it then; a repeating task opens a new task from the same rules each time, so each run is its own chat. When the previous run has not ended at the next time, that time is skipped and the skip is said in one line. A task belongs to a project or to a bot. A bot's task works in the bot's folder and ends without a merge. There is no separate object for a routine and no separate scheduler.

### D8: Agents and queues

The home's settings name the agents: how many of each may run at once and their time limits. They are the machine's and the subscriptions' limits, shared by every project.

A project's settings name its queues. A queue lists the agents that work on it, in the order they are tried, and how many of its tasks run at once. Every task is in one queue, and a project has a default queue.

The server starts a task when three things hold: the tasks it comes after are done, its start time has come, and its queue has a free place with a free agent. A task takes a place while it is working, checking or merging. A pending task does not hold a place: when it goes back to work it waits for a place again. A queue gives its places in the order of its tasks; a person, or the task's opener, can move a task to the front. A task that cannot start yet says why in one line.

There are no priority levels, no areas and no plan to be fair to. Work that must not run together goes into a queue that runs one task at a time. Two tasks that still changed the same code meet at the merge; the later one gets the conflict as a message and works again.

### D9: A project's defaults

A project's settings file holds what a task gets when it names nothing else: the commands that prepare a worktree, the checks (each with how a failed test is found and run again alone), the check of the merged main branch and how many tasks it covers at once (when that check fails for several tasks, each is checked alone again and only a task that fails alone goes back to work), the queues (D8), and whether a task becomes done by itself or waits to be accepted. A task that changes code always has at least one check (the owner agreed on 2026-12-16).

### D10: Clients have fixed pages

The HTTP interface has fixed resources for bots, projects, chats, tasks and pending. A client has a page for each and one chat page shared by bots, projects and tasks. The server describes no layout.

### D11: No command line for daily work

A person works through the desktop and phone apps; an agent works through MCP tools and the skills that say how to use them. There are no commands for tasks, chats, bots or settings.

The command `operad` keeps only what must work when no server answers or no app is there:

- `serve`: start and stop the server, and install it as a service of the machine (a headless machine has no app to start it);
- `doctor`: say why the server does not start or answer;
- `pair`: show the pairing code in a terminal, for a machine with no desktop app;
- `mcp`: a stdio bridge to the server's MCP, for an agent that cannot reach MCP over HTTP.

The server offers MCP over HTTP. An agent reaches it with a token of its own: one per session, limited to what that session may do (for example one project's task tools), and revocable from the apps.

### D12: A bot's memory loads in layers

A bot's memory is plain Markdown files in its folder. A new session gets, as one snapshot taken at its start: the person's profile, the bot's own text and its main memory, each with a size cap; and an index of the bot's topic files, one line each. A topic's whole text is read only when the message names the topic or the agent asks for it. Past chats are read only through search, never loaded by themselves. The bot changes its memory and skills only through a proposal the person accepts (ADR 0001 D6).
