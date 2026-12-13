# Mutation records — `bot`

Rows whose mutation broke code in `packages/bot/` or the `chat` reply it
changes for bots, in the order they were recorded. The root
[MUTATIONS.md](../../MUTATIONS.md) explains the format and the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0189-M1 | packages/chat/src/reply.ts | the reply used the chat's own copy of the access profile, not the one its profile gives now | `a reply reads the profile again > tightening the access profile applies to the next reply of the same chat` |
| T-0189-M2 | packages/assistant/src/profile.ts | the default access profile did not deny the operad home's contents | `the default access profile > a chat of the default profile cannot read the secrets or the token, and can read its own directory` |
| T-0189-M3 | packages/assistant/src/profile.ts | a working directory that holds the operad home was accepted | `profiles > a working directory that is the operad home, holds it, or is inside it outside assistant is refused` |
| T-0189-M4 | packages/assistant/src/index.ts | a chat was made without naming its profile step | `a reply reads the profile again > a skill added to the profile is given at the next reply; none before` |
| T-0189-M6 | packages/assistant/src/profile.ts | the access profile did not deny the repositories' paths | `repositories > a chat cannot write or read a repository's files, and a repository added later is covered at the next reply` |
| T-0303-M1 | packages/bot/src/bot.ts | the settings reader still read `plugins.assistant` instead of `plugins.bot` | `bots > an \`assistant\` section is no longer read as the bot's settings` |
| T-0326-M1 | packages/bot/src/proposals.ts | a skill proposal wrote its files as it was made, before a person approved it | `a bot proposes a skill > it is one pending item, shows SKILL.md and the files with scripts apart, and applies at the next reply` |
| T-0326-M2 | packages/bot/src/bot.ts | skill directories were no longer denied, so a direct write to a skill was allowed | `a direct write to what the bot changes itself is refused > the skill directories and config.json are outside the bot's write access` |
| T-0326-M3 | packages/bot/src/proposals.ts | a changed skill's review left out the diff | `a bot proposes a skill > a changed skill shows its diff, and reject leaves the old files alone` |
| T-0326-M4 | packages/bot/src/proposals.ts | approving a settings proposal marked it applied but wrote no setting | `a bot proposes settings > the item shows before and after; approve applies them at the next reply; reject leaves them` |
| T-0326-M5 | packages/bot/src/proposals.ts | the apply action was named `confirm` instead of the approved `approve` | `a bot proposes a skill > it is one pending item, shows SKILL.md and the files with scripts apart, and applies at the next reply` |
| T-0332-M1 | packages/bot/src/index.ts | the `harness` argument of `bot:chat` lost its `enum` of the loaded harnesses | `bot:chat > the harness argument is a choice of the loaded harnesses, defaulting to the bot's own, else the first` (and `a harness outside the loaded ones is refused with the list`) |
| T-0330-M1 | packages/bot/src/index.ts | the plugin no longer declared `objectsUnderSettings`, so the bot plugin got a tab of its own again | `bots > the plugin puts its objects under settings, so no client gives it a tab` |
| T-0327-M1 | packages/bot/src/mcp.ts | a changed tool's description is not part of the digest, so a changed description is not detected | `the guard > a changed tool description disables the server, makes a pending item showing the difference and the chat goes on without it` |
| T-0327-M2 | packages/bot/src/mcp.ts | a floating version (a range) is accepted as the pinned version | `registering a local MCP server > a floating version is refused with a message saying to pin it, and the server is never started` |
| T-0327-M3 | packages/bot/src/proposals.ts | approving an MCP server proposal marked it applied but wrote nothing to the settings | `registering a local MCP server > a pasted mcpServers entry works; its env names are the secrets it needs and the values are not kept anywhere` |
| T-0327-M4 | packages/bot/src/index.ts | a chat on pi was given the bot's MCP servers | `a chat mounts only the servers a bot lists > claude and radian chats get the listed servers behind the guard, with no secret in what the harness is given; pi gets none and the bot page says so` |
| T-0327-M5 | packages/bot/src/guard.ts | what a tool returned was passed on without the note that it is material | `the guard > it starts the server with its secrets in the server's environment only, and marks what a tool returns as material` |
| T-0327-M6 | packages/bot/src/guard.ts | the guard did not give the server its secrets at start | `the guard > it starts the server with its secrets in the server's environment only, and marks what a tool returns as material` |
| T-0327-M7 | packages/bot/src/mcp-proposals.ts | a rejected change of tools was proposed again at every start | `the guard > a changed tool description disables the server, makes a pending item showing the difference and the chat goes on without it` |
| T-0327-M8 | packages/bot/src/proposals.ts | a settings proposal could add an MCP server without its review | `registering a local MCP server > a settings change cannot add a server behind the review` |
| T-0327-M9 | packages/bot/src/guard.ts | the guard compared nothing at start: a changed tool list was mounted | `the guard > a changed tool description disables the server, makes a pending item showing the difference and the chat goes on without it` |
| T-0327-M15 | packages/bot/src/mcp-proposals.ts | `bot mcp` did not read a pasted entry piped to it when the caller handed it no input | `registering a local MCP server > a pasted entry piped to the command is read from stdin when the caller hands it no input` |
| T-0327-M16 | packages/bot/src/mcp-proposals.ts | a command the bot's profile asks about was started to read its tools | `registering a local MCP server > a command the bot's profile asks about is not started to read its tools` |
| T-0327-M17 | packages/bot/src/guard.ts | a tool result with structured content and no text block was passed on unmarked | `the guard > it starts the server with its secrets in the server's environment only, and marks what a tool returns as material` |
| T-0327-M18 | packages/bot/src/mcp-client.ts | a server that ignores the stop signal was never killed, so registering it hung | `a server that never answers and ignores the stop signal is given up on after the timeout and killed` (the run never ends; it was stopped after 40 s` |

## T-0338 rework 1 — a bot's configured model

| id | file | mutation | failing test |
|---|---|---|---|
| T-0338-M3 | packages/bot/src/index.ts | a configured bot model the agent does not list was dropped and the default used | `bot:chat and the model > a configured bot model its agent does not list is refused by name, not replaced by the default` |


## T-0342 — a chat's effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0342-M21 | packages/bot/src/index.ts | `bot:chat` ignored the effort asked for | `bot:chat and the effort > a chat starts with the agent's default effort, the bot's configured one, or the one asked for` |
| T-0342-M22 | packages/bot/src/index.ts | `bot:chat` ignored the bot's configured effort | `bot:chat and the effort > a chat starts with the agent's default effort, the bot's configured one, or the one asked for` |
| T-0342-M23 | packages/bot/src/index.ts | `bot:chat` dropped the effort enum of the loaded agents | `bot:chat and the effort > the effort argument is an enum of the loaded agents' efforts` |

## T-0369 — the new-chat form narrows model and effort by agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0369-M3 | packages/bot/src/index.ts | `bot:chat` left the `allOf` conditionals out of its schema | `bot:chat per-agent conditionals > one if/then per agent carries its lists and defaults; a bot's model is the default only of the agent that lists it` |
| T-0369-M4 | packages/bot/src/index.ts | the bot's configured model and effort were not passed as the agents' preferred ones | `bot:chat per-agent conditionals > one if/then per agent carries its lists and defaults; a bot's model is the default only of the agent that lists it` |

## T-0410 — plugin versions come from package.json

| id | file | mutation | failing test |
|---|---|---|---|
| T-0410-M1 | packages/bot/src/index.ts | bot required chat `^0.0.0`, which refuses chat 0.0.1 | `plugin versions > every plugin's requirements are met by the versions in this workspace` (packages/cli/test/plugin-versions.test.ts) |

## T-0406 — a channel opens its chat in the same action

| id | file | mutation | failing test |
|---|---|---|---|
| T-0406-M9 | packages/bot/src/index.ts | `bot:chat` dropped the channels it was given instead of passing them to `openChat` | `bot:chat > bot:chat puts the channels it is given on the new chat, and refuses another form` |

## T-0411 — bot's chat requirement has an upper bound

| id | file | mutation | failing test |
|---|---|---|---|
| T-0411-M1 | packages/bot/src/index.ts | bot required chat `>=0.0.1`, which also accepts a future chat 0.1.0 | `plugin versions > no requirement accepts a future incompatible version of the plugin it names` (packages/cli/test/plugin-versions.test.ts) |

## T-0475 — every setting needs a title

| id | file | mutation | failing test |
|---|---|---|---|
| T-0475-M4 | packages/bot/src/bot.ts | the `bots` setting lost its title, so a schema row a client shows had none | `plugin versions > every setting a client shows has a short title` (packages/cli/test/plugin-versions.test.ts) |

## T-0499 — bot skills are readable, and a listed directory loads its skills

| id | file | mutation | failing test |
|---|---|---|---|
| T-0499-M1 | packages/bot/src/bot.ts | a skill directory was denied for reading too: its paths were not added to `readPaths` | `skills > a skill is readable but cannot be written, edited or removed` |
| T-0499-M2 | packages/bot/src/bot.ts | a skill directory was no longer denied for writing, so a write asked instead of being refused | `skills > a skill is readable but cannot be written, edited or removed` |
| T-0499-M3 | packages/bot/src/bot.ts | a listed parent directory no longer loaded the skills directly inside it | `skills > a listed parent directory loads every skill directly inside it, including one added later` |
| T-0499-M4 | packages/bot/src/bot.ts | a listed `.agents` directory no longer read its `skills` directory | `skills > a listed .agents directory loads the skills directly inside its skills directory, including one added later` |
| T-0499-M5 | packages/bot/src/index.ts | a bot's page showed skill paths instead of skill names | `bots > a bot's page shows each skill's name, not only its path` |
| T-0499-M6 | packages/bot/src/proposals.ts | approving a skill no longer added it to the bot's skills | `a bot proposes a skill > it is one pending item, shows SKILL.md and the files with scripts apart, and applies at the next reply` |
| T-0499-M7 | packages/bot/src/proposals.ts | a change targeted a new skill under `<cwd>/skills` instead of the skill already mounted through a listed parent | `a bot changes a skill loaded from a listed directory > the skill it already mounts under that name is the one the proposal targets` |

## T-0501 — a bot created with only the skills and MCP servers chosen

| id | file | mutation | failing test |
|---|---|---|---|
| T-0501-M1 | packages/bot/src/create.ts | `~/.agents/skills` was no longer offered among the known skills | `bot:create offers what the home already knows > the skill and server choices are the ones the bots and the standard directory know` |
| T-0501-M2 | packages/bot/src/create.ts | the chosen skills were written as an empty list | `creating a bot with chosen skills and MCP servers > two of three known skills and one of two approved servers are exactly what it gets` |
| T-0501-M3 | packages/bot/src/create.ts | a copied MCP server lost its pinned version and digest | `creating a bot with chosen skills and MCP servers > a copied server keeps its pin, tools and digest, and starts without a new approval` |
| T-0501-M4 | packages/bot/src/create.ts | a server that was never approved was copied from the first known one instead of being refused | `refusals while creating a bot > a server that was never approved is refused and nothing is written` |
| T-0501-M5 | packages/bot/src/create.ts | a bot with no chosen skills inherited `default`'s | `creating a bot with chosen skills and MCP servers > nothing chosen means no skills and no servers, and nothing comes from default` |
| T-0501-M6 | packages/bot/src/create.ts | the copied servers' secret names were no longer reported in the result | `creating a bot with chosen skills and MCP servers > the result names the secrets the copied servers need` |
| T-0501-M8 | packages/bot/src/create.ts | the bot-name validation and the existing-name check were removed, so a bad or duplicate name was written | `refusals while creating a bot > a duplicate or bad name is refused and the existing bot is unchanged` |
| T-0501-M9 | packages/bot/src/create.ts | a skill path with no SKILL.md was accepted, because the path check and the resolution check were removed | `refusals while creating a bot > a skill path without a SKILL.md is refused` |
| T-0501-M10 | packages/bot/src/index.ts | `bot:create` no longer checked the model and effort against the chosen agent's lists | `refusals while creating a bot > a model or effort the chosen agent does not list is refused by name` |
| T-0501-M11 | packages/bot/src/index.ts | a bot page no longer showed its skills and MCP servers | `creating a bot with chosen skills and MCP servers > two of three known skills and one of two approved servers are exactly what it gets` |
| T-0501-M12 | packages/bot/src/create.ts | a skill given as a path was ignored instead of read from that directory | `creating a bot with chosen skills and MCP servers > a path may be given instead of a known skill, and the path stays the setting` |

## T-0505 — skills follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0505-M1 | packages/bot/src/proposals.ts | a missing or empty listed skill path stopped a proposal instead of being skipped | `a bot changes a skill loaded from a listed directory > a listed path that is missing or empty is skipped, and the mounted skill is still found` |
| T-0505-M4 | packages/bot/src/create.ts | creating a bot read the bot map before the lock, so two creates at once dropped one | `creating a bot with chosen skills and MCP servers > two creates at once keep both new bots` |

## T-0517 — a bot uses the owner's own agent settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0517-M5 | packages/bot/src/bot.ts | resolving a bot always said the own-settings switch was off | `bots > using the owner's own agent settings is off unless the bot turns it on` |
| T-0517-M6 | packages/bot/src/index.ts | `bot/settings` did not return the own-settings switch | `a reply reads the bot again > the own-settings switch is off by default and reaches the agent when on` |

## T-0525 — chat access levels

| id | file | mutation | failing test |
|---|---|---|---|
| T-0525-M13 | packages/bot/src/index.ts | a new bot chat started at `plan` instead of `ask` | `bot:chat > opens a chat of the chat plugin with the bot as its parent` |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M7 | packages/bot/src/index.ts | `bot:chat` and `bot:create` left out the descriptions of the models they offer | `bot:chat and the model > bot:chat and bot:create carry what each agent knows about each model` |

## T-0532 — the built-in default access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0532-M3 | packages/bot/src/bot.ts | the bot's default no longer added `operad` to `denyCommands` | `a reply reads the bot again > the agent gets operad's tools and works in the bot's directory, not a repository` |

## T-0546 — scheduled prompts of a bot

| id | file | mutation | failing test |
|---|---|---|---|
| T-0546-M1 | packages/bot/src/schedule.ts | a normal poll never chose a due minute | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0546-M2 | packages/bot/src/schedule.ts | the source ignored `paused`, so a paused entry fired | `scheduled prompts > a paused entry does not fire` |
| T-0546-M3 | packages/bot/src/schedule.ts | `schedule-edit` kept the old schedule instead of the one given | `scheduled prompts > edit changes the next run` |
| T-0546-M4 | packages/bot/src/schedule.ts | `schedule-remove` wrote the entry back, so it still fired | `scheduled prompts > remove stops it` |
| T-0546-M5 | packages/bot/src/schedule.ts | a catch-up firing sent the bare prompt without its planned time and lateness line | `scheduled prompts > a catch-up firing adds the planned time and how late it is to the prompt` |
| T-0546-M6 | packages/bot/src/schedule.ts | the notification carried an empty summary instead of the reply's | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0546-M7 | packages/bot/src/index.ts | syncing a bot from the settings dropped the scheduled entries stored on its object | `scheduled prompts > the view shows next run time and the last result and chat id; edit, pause, resume and remove are actions` |
| T-0546-M8 | packages/bot/src/index.ts | the scheduled message was sent with the bot's actor but no `bot` event source, so it came from `other` and counted as a person's | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0546-M9 | packages/bot/src/schedule.ts | the bot page left out the last run's result and chat id | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |

## T-0547 — a schedule a bot writes in a chat is a proposal

| id | file | mutation | failing test |
|---|---|---|---|
| T-0547-M1 | packages/bot/src/proposals.ts | a schedule proposal applied its add, edit or remove as it was made | `schedules a chat proposes > a chat's add makes a pending proposal and no entry; approve adds it, reject leaves none` (and the edit and remove tests) |
| T-0547-M2 | packages/bot/src/proposals.ts | approving a schedule proposal marked it applied but changed no entry | `schedules a chat proposes > a chat's add makes a pending proposal and no entry; approve adds it, reject leaves none` (and the edit and remove tests) |
| T-0547-M3 | packages/bot/src/schedule.ts | applying a proposed edit wrote the entry before instead of after | `schedules a chat proposes > a proposed edit leaves the entry as it is until approve` |
| T-0547-M4 | packages/bot/src/proposals.ts | the review dropped the schedule in words | `schedules a chat proposes > a chat's add makes a pending proposal and no entry; approve adds it, reject leaves none` (and the edit test) |
| T-0547-M5 | packages/bot/src/index.ts | `bot/settings` returned no starting line, so the bot's agent was not told a schedule is a proposal | `schedules a chat proposes > a bot chat starts with the line that a schedule is a proposal` |
| T-0547-M6 | packages/bot/src/schedule.ts | applying a proposed remove left the entry in place | `schedules a chat proposes > a proposed remove deletes the entry only after approve` |
| T-0547-M7 | packages/bot/src/proposals.ts | the duplicate-add refusal was skipped, so a second schedule with the same name was proposed | `schedules a chat refuses to propose > an add of a name the bot already has is refused` |
| T-0547-M8 | packages/bot/src/proposals.ts | an edit of a missing name was not refused, while a remove still was | `schedules a chat refuses to propose > an edit of a missing name is refused` |
| T-0547-M9 | packages/bot/src/proposals.ts | a remove of a missing name was not refused, while an edit still was | `schedules a chat refuses to propose > a remove of a missing name is refused` |
| T-0547-M10 | packages/bot/src/proposals.ts | an add without the schedule in words was accepted | `schedules a chat refuses to propose > an add without the schedule in words is refused` |
| T-0547-M11 | packages/bot/src/proposals.ts | an add accepted the schedule without checking the cron expression | `schedules a chat refuses to propose > a malformed cron expression is refused` |
| T-0547-M12 | packages/bot/src/proposals.ts | an edit with nothing to change was accepted | `schedules a chat refuses to propose > an edit with nothing to change is refused` |
| T-0547-M13 | packages/bot/src/proposals.ts | a remove carrying other fields was accepted | `schedules a chat refuses to propose > a remove that carries other fields is refused` |

## T-0551 — scheduled tasks follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0551-M1 | packages/bot/src/schedule.ts | approving an edit wrote the proposal's snapshot over the entry instead of applying only what it changed | `schedules a chat proposes > approving an edit keeps a pause made after the proposal and applies only what it changed` |
| T-0551-M2 | packages/bot/src/schedule.ts | the result and notification were taken at the first assistant message of a reply that goes round again | `scheduled prompts > a reply that goes round again is notified when it ends, not at its first message` |
| T-0551-M3 | packages/bot/src/schedule.ts | the watch matched the entry by planned time as well as chat id, so a re-baselined entry lost its result | `scheduled prompts > editing the schedule of a firing that awaits its reply still records its result` |
| T-0551-M4 | packages/bot/src/schedule.ts | editing the schedule cleared `last`, dropping the chat of a firing awaiting its reply | `scheduled prompts > editing the schedule of a firing that awaits its reply still records its result` |

## T-0553 — scheduled gaps from the desktop and iOS reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0553-M1 | packages/bot/src/schedule.ts | `schedule-edit` kept the old model and effort when given an empty value | `scheduled prompts > an edit with an empty model or effort clears it` |
| T-0553-M2 | packages/bot/src/proposals.ts | a proposed edit kept the old model and effort when given an empty value | `schedules a chat proposes > a proposed edit with an empty model or effort clears it on approve` |
| T-0553-M3 | packages/bot/src/index.ts | a bot row carried no structured scheduled prompts | `scheduled prompts > a bot row carries its scheduled prompts as structured data` |
| T-0553-M4 | packages/bot/src/schedule.ts | a firing named itself `scheduled` instead of the entry in its actor, so the chat recorded the wrong entry | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0553-M5 | packages/bot/src/schedule.ts | the structured entry left out the last result | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0553-M6 | packages/bot/src/index.ts | `bot:chat` recorded no scheduled origin on a chat the source opened | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |

## T-0554 — scheduled gaps follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0554-M1 | packages/bot/src/schedule.ts | `mergedEdit` treated an empty model or effort as unchanged, so approving a proposed edit kept the old one (T-0553-M2 named `proposals.ts`; this is where the approve-time clear is) | `schedules a chat proposes > a proposed edit with an empty model or effort clears it on approve` |

## T-0559 — a proposal's actions put approve first

| id | file | mutation | failing test |
|---|---|---|---|
| T-0559-M1 | packages/bot/src/proposals.ts | the actions kept `review` first, so a client's main button showed the review instead of approving | `a bot proposes a skill > it is one pending item, shows SKILL.md and the files with scripts apart, and applies at the next reply` |

## T-0584 — the default bot's own directory, memory and sessions

| id | file | mutation | failing test |
|---|---|---|---|
| T-0584-M1 | packages/bot/src/bot.ts | the default bot kept the old `~/.operad/bot` directory | `bots > the default bot exists without being written, with its own directory` |
| T-0584-M2 | packages/bot/src/bot.ts | the move no longer kept another bot's directory out of the default bot's home | `the default bot's directory > the old home moves into default, while another bot's directory stays put` |
| T-0584-M3 | packages/bot/src/bot.ts | resolving a bot no longer made its `memory/` directory | `memory and the other bots' directories > every bot gets memory, which it may write, while another bot's directory is denied` |
| T-0584-M4 | packages/bot/src/bot.ts | another bot's directory was no longer added to the access profile | `memory and the other bots' directories > every bot gets memory, which it may write, while another bot's directory is denied` |
| T-0584-M5 | packages/bot/src/bot.ts | the default move left claude's old project directory in place | `harness sessions after the move > claude's project directory moves to the directory named for the new working directory` |
| T-0584-M6 | packages/bot/src/bot.ts | the default move left radian's journal naming the old workspace | `harness sessions after the move > radian's journal records the new workspace and other journals are untouched` |
| T-0584-M7 | packages/bot/src/bot.ts | the move deleted `default/` before each entry, so an entry moved before a crash was lost | `the default bot's directory > a crash in a child halfway through the move loses nothing, and the next run finishes it` |

## T-0584 rework 1 — bot directories and a finished move

| id | file | mutation | failing test |
|---|---|---|---|
| T-0584-M8 | packages/bot/src/bot.ts | only a bot's name was protected, not the working directory a setting or a removed bot names | `the default bot's directory > a bot directory under another name, and a removed bot's directory, are not swept into default` |
| T-0584-M9 | packages/bot/src/bot.ts | the marker of a finished move was ignored, so a later read moved a new entry and read the journals again | `the default bot's directory > once the move is done, a later read moves no new entry and reads no journal` |

## T-0584 rework 2 — only operad's entries move

| id | file | mutation | failing test |
|---|---|---|---|
| T-0584-M10 | packages/bot/src/bot.ts | every top-level entry in the old home was moved instead of only operad's `skills/` and `memory/` | `the default bot's directory > only skills and memory move; an unknown file and directory stay and the default bot can use them` |
| T-0584-M11 | packages/bot/src/bot.ts | the default bot denied every old-home directory again instead of only another bot's | `the default bot's directory > only skills and memory move; an unknown file and directory stay and the default bot can use them` |
| T-0584-M12 | packages/bot/src/bot.ts | claude's project directory moved while a claude kept worker was alive | `harness sessions after the move > claude's old project directory waits while a claude worker is alive, then moves on the next read` |

## T-0584 rework 3 — grants that named the old home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0584-M13 | packages/bot/src/bot.ts | a grant whose `cwd` was the old default home was left in place | `grants after the move > a grant made in the old home keeps matching, while every other grant stays byte for byte` |

## T-0585 — the wiki, a bot's write setting and the memory skill

| id | file | mutation | failing test |
|---|---|---|---|
| T-0585-M7 | packages/bot/src/bot.ts | `accessFor` reversed the default write rule, so the default bot only read the wiki | `who may write the wiki > the default bot writes it and every other bot only reads it` |
| T-0585-M8 | packages/bot/src/bot.ts | `resolveBot` did not add the memory skill to a bot | `the memory skill and the commit step > every bot mounts the memory skill while the plugin is enabled` |

## T-0585 rework 1 — the after field, writeWiki and the memory layout

| id | file | mutation | failing test |
|---|---|---|---|
| T-0585-M11 | packages/bot/src/index.ts | `runSettings` named the commit step even when `memory/commit` was not loaded | `the memory skill and the commit step > the bot's settings name the commit step only when the memory plugin is loaded` |
| T-0585-M12 | packages/bot/src/bot.ts | `accessFor` ignored the bot's `writeWiki` setting and used the default bot rule for every bot | `who may write the wiki > a bot's writeWiki setting decides for that bot` |
| T-0585-M14 | packages/bot/src/bot.ts | `ensureBotMemory` no longer made the memory layout when the plugin was enabled | `the memory skill and the commit step > a bot's memory gets the three-layer layout when the plugin is enabled` |

## T-0586 — the bot's notes on a chat message

| id | file | mutation | failing test |
|---|---|---|---|
| T-0586-M9 | packages/bot/src/index.ts | `bot/settings` stopped returning the memory notes | `the memory notes a bot chat carries > its index and instructions go on the message, never into the chat's own text` |

## T-0588 — the nightly memory tidy

| id | file | mutation | failing test |
|---|---|---|---|
| T-0588-M4 | packages/bot/src/tidy.ts | the source returned before the planned check time, so a night never ran | `the nightly memory check > a night with work sends one card, and the next check updates the same card's counts` |
| T-0588-M5 | packages/bot/src/tidy.ts | a pending card was stored under a new id for each night | `the nightly memory check > a night with work sends one card, and the next check updates the same card's counts` |
| T-0588-M6 | packages/bot/src/tidy.ts | `skip` returned without changing the card's state | `Run and Skip > Run starts the tidy after no chat is replying, and Skip closes the result until the next check` |
| T-0588-M7 | packages/bot/src/tidy.ts | the source ignored `runWithoutAsking` and always made a card | `Run without asking > the tidy runs with no card, and a change sends one notice line` |
| T-0588-M8 | packages/bot/src/tidy.ts | `botChatReplying` always said no chat was replying | `Run and Skip > a Run waits while a chat of the bot is writing a reply` |
| T-0588-M9 | packages/bot/src/tidy.ts | the bot's `backgroundModel` override was ignored | `Run without asking > the model is the harness's declared background model, and a bot setting overrides it` |

## T-0590 — memory v1 follow-ups, bot directories and the nightly tidy

| id | file | mutation | failing test |
|---|---|---|---|
| T-0590-M1 | packages/bot/src/bot.ts | `mergeInto` removed a destination file and renamed the old one over it | `the default bot's directory > an old file with the same name does not write over the one already in default` |
| T-0590-M2 | packages/bot/src/bot.ts | the move wrote no marker when the old home was absent, so a later read scanned journals | `the default bot's directory > a home without the old directory is marked done and reads no journal` |
| T-0590-M3 | packages/bot/src/bot.ts | `siblingDirectories` skipped a bot directory not named in the settings when the bot was default | `memory and the other bots' directories > the default bot denies another bot's directory on disk even when the settings do not name it` |
| T-0590-M4 | packages/bot/src/bot.ts | the grants rewrite used a lock of its own instead of the file's normal writer's lock | `grants after the move > the rewrite waits for the lock the grants file's normal writer holds` |
| T-0590-M5 | packages/bot/src/bot.ts | an invalid grants file made the rewrite fail, so its marker was never written | `grants after the move > a grants file that is not JSON is left alone and marked as handled` |
| T-0590-M6 | packages/bot/src/index.ts | the move ran even when the default bot named its own cwd | `the default bot's directory > a default bot with a written directory keeps it and its old home is left alone` |
| T-0590-M7 | packages/bot/src/bot.ts | radian's journal rewrite changed every journal, not only one naming the old workspace | `harness sessions after the move > radian's journal records the new workspace and other journals are untouched` |
| T-0590-M8 | packages/bot/src/bot.ts | claude's move deleted the new project directory before merging the old one | `harness sessions after the move > claude's project directory moves to the directory named for the new working directory` |
| T-0590-M9 | packages/bot/src/tidy.ts | `launch` left the card running when `bot:chat` opened no chat | `Run and Skip > a launch that opens no chat leaves a failed card, not a running one` |
| T-0590-M10 | packages/bot/src/tidy.ts | `resume` skipped a running card with no chat id | `Run and Skip > a running card with no chat is reported failed when the source resumes` |
| T-0590-M11 | packages/bot/src/tidy.ts | an automatic tidy that failed sent no notice | `Run without asking > an automatic tidy that fails sends one notice line` |
| T-0590-M12 | packages/bot/src/tidy.ts | a requested Run checked its work before waiting for a replying chat | `Run and Skip > a requested Run does not check its work on every tick while a chat is replying` |
| T-0590-M13 | packages/bot/src/tidy.ts | an automatic tidy checked its work before waiting for a replying chat | `Run and Skip > an automatic tidy does not check its work on every tick while a chat is replying` |
| T-0590-M14 | packages/bot/src/tidy.ts | `chatsToCheck` counted a tidy run's own chat as work | `the nightly memory check > a tidy's own chat is not counted as work for the next check` |
| T-0590-M15 | packages/bot/src/tidy.ts | a failed tidy run was stored as a result | `Run and Skip > a tidy run that fails leaves a failed card` |
| T-0590-M16 | packages/bot/src/tidy.ts | the first check ran the night it found instead of only setting a baseline | `the nightly memory check > the first check only sets a baseline` |

## T-0599 — the nightly tidy's link lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0599-M1 | packages/bot/src/tidy.ts | `linkPrompt` added its heading and guidance even when every list was empty | `the link lists in the tidy prompt > a list with something to look at is in the prompt, and empty lists add nothing` |
| T-0599-M2 | packages/bot/src/tidy.ts | the prompt passed an empty report to `linkPrompt` instead of the work's lists | `the link lists in the tidy prompt > the check reads the wiki and this bot's memory from the link table` |
| T-0599-M3 | packages/bot/src/tidy.ts | `tidyWork` returned empty link lists instead of reading the link table | `the link lists in the tidy prompt > the check reads the wiki and this bot's memory from the link table` |

## T-0599 rework 1 — the nightly tidy's link lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0599-M4 | packages/bot/src/tidy.ts | `linkLists` read a link table even with no home to locate it | `the link lists in the tidy prompt > a check with no home reads no link table` |
| T-0599-M5 | packages/bot/src/tidy.ts | the memory report covered every bot's memory instead of this bot's owner | `the link lists in the tidy prompt > the memory lists stay with this bot's memory` |
| T-0599-M6 | packages/bot/src/tidy.ts | a link table that could not be opened failed the check instead of leaving empty lists | `the link lists in the tidy prompt > a link table that cannot be opened leaves empty lists instead of failing the check` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M8 | packages/bot/src/schedule.ts | `lateText` wrote the minutes after an hour in the plural always | `lateText > counts hours and the minute left in words, singular or plural` |

## T-0670 — scheduled prompts at full access

| id | file | mutation | failing test |
|---|---|---|---|
| T-0670-M7 | packages/bot/src/index.ts | a scheduled entry's new chat started at `ask` instead of `full` | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |

## T-0681 — a tidy waits only for a reply that is really writing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0681-M1 | packages/bot/src/tidy.ts | `botChatReplying` kept counting a latest run the host said had ended as writing | `Run and Skip > a Run waits while the latest reply run is active, and starts once it has ended` |

## T-0682 — a watch tells a live run from one that ended

| id | file | mutation | failing test |
|---|---|---|---|
| T-0682-M3 | packages/bot/src/chat-watch.ts | the watch's writing check ignored the host's run control, so a crashed run never let the watch read | `a chat watch > reads a chat once the host says its latest run has ended` |
| T-0682-M4 | packages/bot/src/schedule.ts | the scheduled source gave its watch no run control | `scheduled prompts > a watch reads a reply after the host says its run ended` |
| T-0682-M5 | packages/bot/src/tidy.ts | the tidy source gave its watch no run control | `Run and Skip > a tidy run that fails leaves a failed card` |

## T-0683 — a tidy result covers the whole run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0683-M2 | packages/bot/src/tidy.ts | `finish` asked for the summary without the memory directory and bot, so an empty previous tidy commit was skipped and the run was read from before it | `Run and Skip > a result card reads the chat's own memory commit before an empty tidy commit` |

## T-0685 — a tidy started from the card leaves no result card

| id | file | mutation | failing test |
|---|---|---|---|
| T-0685-M1 | packages/bot/src/tidy.ts | `tidyItems` turned the stored `result` state into a pending item again | `Run and Skip > a stored result state is not a pending item` |
| T-0685-M2 | packages/bot/src/tidy.ts | `tidyRow` marked a stored `result` state as waiting for a person | `Run and Skip > a stored result state is not a pending item` |
| T-0685-M3 | packages/bot/src/tidy.ts | the success of a non-automatic run sent no line through `notify` | `Run and Skip > Run starts the tidy after no chat is replying and leaves no pending item when it finishes` |
| T-0685-M4 | packages/bot/src/tidy.ts | a failed run's card showed the outcome line and cost instead of one short reason | `Run and Skip > a tidy run that fails leaves a failed card` |
| T-0685-M5 | packages/bot/src/tidy.ts | the notice line left out that only additions were kept for a voided rewrite | `Run and Skip > the notice line names the change, the cost and a voided rewrite` |
| T-0685-M6 | packages/bot/src/tidy.ts | the failed state offered neither `run` nor `skip` | `Run and Skip > a tidy run that fails leaves a failed card` |

## T-0678 — a bot without a model login

| id | file | mutation | failing test |
|---|---|---|---|
| T-0678-M6 | packages/bot/src/login.ts | the login step returned the model but never wrote it into the bot's settings | `a bot without a model login > the flow calls the agent's login step and writes the model into the bot's settings` |

## T-0679 — Setup Dev

| id | file | mutation | failing test |
|---|---|---|---|
| T-0679-M1 | packages/bot/src/setup-dev.ts | approving a Setup Dev proposal never wrote `.operad/dev.json` | `Setup Dev > approve turns dev, shell and pool on, writes dev.json and leaves the request; reject leaves nothing` |
| T-0679-M2 | packages/bot/src/setup-dev.ts | approving left no request for `dev` to register the repository from | `Setup Dev > approve turns dev, shell and pool on, writes dev.json and leaves the request; reject leaves nothing` |
| T-0679-M3 | packages/bot/src/schedule.ts | a bot chat started without the line about Setup Dev | `Setup Dev > a bot chat starts with the line that says how Setup Dev is proposed` |
| T-0679-M6 | packages/bot/src/index.ts | the `setup-dev` action opened its chat with an empty first message instead of the prepared prompt | `Setup Dev > the action opens a chat whose first message is the prepared prompt` |
| T-0679-M7 | packages/bot/src/setup-dev.ts | a directory with no git remote was accepted | `Setup Dev > it refuses a directory without a remote, text that is not a JSON object and a registered repository` |
| T-0679-M8 | packages/bot/src/setup-dev.ts | a directory inside a work tree, not its root, was accepted | `Setup Dev > it refuses a directory without a remote, text that is not a JSON object and a registered repository` |
| T-0679-M9 | packages/bot/src/setup-dev.ts | `dev.json` text that is not a JSON object was accepted | `Setup Dev > it refuses a directory without a remote, text that is not a JSON object and a registered repository` |
| T-0679-M10 | packages/bot/src/setup-dev.ts | an already registered repository was accepted again | `Setup Dev > it refuses a directory without a remote, text that is not a JSON object and a registered repository` |
| T-0679-M11 | packages/bot/src/setup-dev.ts | the review left out the plugins approve would turn on | `Setup Dev > a proposal turns nothing on and writes nothing; its review shows what approve does` |
| T-0695-M1 | packages/bot/src/setup-dev.ts | `setup-dev` ignored the piped stdin when no input was given | `Setup Dev on the command line > a piped dev.json proposes, and pending prints an id the item's actions take` |
| T-0695-M3 | packages/bot/src/index.ts | the `setup-dev` action took `repo` again instead of `path` | `Setup Dev > the action opens a chat whose first message is the prepared prompt` and `Setup Dev on the command line > the action takes its directory as --path and opens the chat` |

## T-0696 — a plugin ships a setup guide and a check that reports what is missing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0696-M6 | packages/bot/src/setup.ts | a plugin with nothing missing still got the whole guide | `Setup <plugin> (ADR 0010 D7) > a plugin with nothing missing and no target gets one sentence and no steps` |
| T-0696-M7 | packages/bot/src/setup.ts | the target was not put into the guide | `Setup <plugin> (ADR 0010 D7) > the command answers what the check finds missing, then the guide's steps for the target` |
| T-0696-M8 | packages/bot/src/setup.ts | `/setup` was offered in a chat that is not a bot chat | `Setup <plugin> (ADR 0010 D7) > /setup is offered in an open bot chat only` |
| T-0701-M1 | packages/bot/src/index.ts | a new bot chat ignored the bot's `accessLevel` and started at `ask` | `a bot's accessLevel setting > full starts a new chat at full, and a write outside the bot's directory runs without a question` |
| T-0701-M2 | packages/bot/src/bot.ts | a bot without the setting resolved to `full` instead of `ask` | `a bot's accessLevel setting > unset stays ask, and the same write asks` |
| T-0701-M5 | packages/bot/src/index.ts | the settings step gave a scheduled chat the bot's level, so it left `full` | `a bot's accessLevel setting > a scheduled chat stays full whatever the setting` |
| T-0701-M6 | packages/bot/src/bot.ts | the schema took any string as `accessLevel` | `a bot's accessLevel setting > a value that is not a level is refused by the schema` |
| T-0700-M1 | packages/bot/src/login.ts | `loginBotFor` sorted the bots by name only, dropping the default-first order | `loginBotFor > default comes first, then the others by name; a named agent is the one that logs in` |
| T-0725-M1 | packages/bot/src/schedule.ts | a reply that only contained the marker counted as quiet | `scheduled prompts > a reply that is exactly the marker records its result and runs no notify command; any other reply notifies` |
| T-0725-M2 | packages/bot/src/schedule.ts | a quiet reply still ran the notify command | `scheduled prompts > a reply that is exactly the marker records its result and runs no notify command; any other reply notifies` |
| T-0725-M3 | packages/bot/src/schedule.ts | the next prompt left out the earlier results | `scheduled prompts > the next firing carries the last few results of the same entry, each cut short` |
| T-0725-M4 | packages/bot/src/schedule.ts | a carried result was not cut to its limit | `scheduled prompts > the next firing carries the last few results of the same entry, each cut short` |
| T-0725-M5 | packages/bot/src/schedule.ts | an entry kept more than three results | `scheduled prompts > the next firing carries the last few results of the same entry, each cut short` |
| T-0725-M6 | packages/bot/src/schedule.ts | a failure was judged by the quiet rule, so it could end quietly | `scheduled prompts > a failed reply notifies even when the entry could end quietly` |
| T-0726-M1 | packages/bot/src/follow-up.ts | the per-chat limit allowed a sixth follow-up not yet due | `setting a follow-up > at most 5 not yet due per chat, at most 30 days ahead, and no time already past; each refusal says which` |
| T-0726-M2 | packages/bot/src/follow-up.ts | the 30-day limit was 400 days | `setting a follow-up > at most 5 not yet due per chat, at most 30 days ahead, and no time already past; each refusal says which` |
| T-0726-M3 | packages/bot/src/schedule.ts | a late follow-up added no line saying when it was set for and how late | `a due follow-up > one that is long overdue says when it was set for and how late it is` |
| T-0726-M4 | packages/bot/src/schedule.ts | a due follow-up was not removed before its message, so every check sent it again | `a due follow-up > is sent into the same chat as a background message from the bot source, once, and not before it is due` |
| T-0726-M5 | packages/bot/src/index.ts | syncing the bot's settings dropped the stored follow-ups | `setting a follow-up > the command takes effect at once, with no proposal, and the page and row show it` |
| T-0726-M6 | packages/bot/src/follow-up.ts | the agent could cancel a follow-up of another chat | `listing and canceling > the agent lists and cancels its chat's follow-ups, a person cancels any with the action` |
| T-0726-M7 | packages/bot/src/schedule.ts | a due follow-up of a closed chat was still sent | `a due follow-up > a closed chat drops it without a message` |
| T-0738-M1 | packages/bot/src/follow-up.ts | the per-bot lock was dropped, so concurrent writers overwrote each other | `setting a follow-up > follow-ups set at the same moment are all kept` |
| T-0738-M2 | packages/bot/src/schedule.ts | a failure after a marker reply was not compared by sequence, so the reply still ended quietly | `scheduled prompts > a failure after a reply that is the marker notifies; the reply is not quiet` |

## T-0743 — an agent that cannot carry a chat's level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0743-M2 | packages/bot/src/index.ts | a new chat was opened with an agent that cannot carry its level, with no refusal | `a bot's accessLevel setting > a new chat takes the first agent that carries the level, and refuses one that cannot` |
| T-0743-M3 | packages/bot/src/index.ts | the default agent was the first loaded one whatever the level it carries | `a bot's accessLevel setting > a new chat takes the first agent that carries the level, and refuses one that cannot` |
| T-0744-M1 | packages/bot/src/tidy.ts | the background model was read from the first loaded agent whatever the level it carries | `Run without asking > the background model comes from the first agent that carries the starting level` |

## T-0745 — Markdown on the bot page

| id | file | mutation | failing test |
|---|---|---|---|
| T-0745-M6 | packages/bot/src/schedule.ts | a cron was written into the page's text as it is, so `*` became emphasis | `scheduled prompts > the bot page shows a cron as code and a person's names as text, not Markdown` |
| T-0745-M7 | packages/bot/src/schedule.ts | an entry's name was written into the page's text unescaped | `scheduled prompts > the bot page shows a cron as code and a person's names as text, not Markdown` |
| T-0745-M8 | packages/bot/src/index.ts | the working directory was written into the bot page unquoted | `the bot page's text > a value a person or the agent wrote is shown as text or code, not as Markdown` |
| T-0745-M9 | packages/bot/src/index.ts | the speaker was written into the bot page unescaped | `the bot page's text > a value a person or the agent wrote is shown as text or code, not as Markdown` |
| T-0745-M10 | packages/bot/src/follow-up.ts | a follow-up's text was written into the page unescaped | `the bot page's text > a follow-up's text is escaped` |

## T-0748 — run a scheduled prompt now

| id | file | mutation | failing test |
|---|---|---|---|
| T-0748-M1 | packages/bot/src/schedule.ts | a run now recorded the current minute as the entry's planned time, moving the next timed run | `scheduled prompts > run now fires the entry once like a timed firing, records its result, and leaves the next timed run alone` |
| T-0748-M2 | packages/bot/src/schedule.ts | a run now after a late timed run carried that run's lateness line | `scheduled prompts > run now fires the entry once like a timed firing, records its result, and leaves the next timed run alone` |
| T-0748-M3 | packages/bot/src/schedule.ts | the run-now request was not cleared, so it fired at every check | `scheduled prompts > run now fires the entry once like a timed firing, records its result, and leaves the next timed run alone` |
| T-0748-M4 | packages/bot/src/schedule.ts | run now of an unknown entry was accepted | `scheduled prompts > run now of an unknown entry is refused with a reason and opens no chat` |
| T-0722-M11 | packages/bot/src/setup-dev.ts | Setup Dev refused a git repository with no remote again | `Setup Dev without a remote > a git repository with no remote is proposed, and the file written names no remote` |
| T-0722-M12 | packages/bot/src/setup-dev.ts | the proposal kept a `remote` key the bot wrote for a repository that has no remote | `Setup Dev without a remote > a git repository with no remote is proposed, and the file written names no remote` |

## T-0747 — the Setup Dev pending item reads as a title

| id | file | mutation | failing test |
|---|---|---|---|
| T-0747-M1 | packages/bot/src/proposals.ts | the Setup Dev proposal's title went back to `Setup Dev for <folder>` | `Setup Dev on the command line > a piped dev.json proposes, and pending prints an id the item's actions take` |
| T-0747-M2 | packages/bot/src/proposals.ts | the pending prompt of a Setup Dev proposal used the generic `<title> for bot <bot>` wording | `Setup Dev on the command line > a piped dev.json proposes, and pending prints an id the item's actions take` |
| T-0751-M1 | packages/bot/src/index.ts | the bot row left out `timeZone` | `a bot row carries the server's IANA time zone` |

## T-0746 — Lateness after skipped minutes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0746-M1 | packages/bot/src/schedule.ts | the lateness condition dropped `last.skippedEarlier === true`, so a firing in its own minute after skipped minutes had no lateness line (run: 1 fail, 32 pass) | `scheduledInstruction > a firing in its own minute after skipped minutes still says it is a catch-up` |

## T-0753 — Run now while a firing is replying

| id | file | mutation | failing test |
|---|---|---|---|
| T-0753-M1 | packages/bot/src/schedule.ts | `isReplying` always returned false, so run now overwrote the replying firing's `last` | `run now is refused while the previous firing's chat is still replying, and keeps that firing's result` |
| T-0753-M2 | packages/bot/src/schedule.ts | the restart path watched a manual run under `plannedAt` instead of `firedAt` | `a manual run's watch resumes after a restart under the run's own time` |

## T-0755 — Setup Dev's prompt is hidden

| id | file | mutation | failing test |
|---|---|---|---|
| T-0755-M1 | packages/bot/src/index.ts | Setup Dev sent the prompt as the message's visible text again, with no hidden instruction | `Setup Dev > the action opens a chat that shows its title and gives the agent the prepared prompt` |
| T-0755-M2 | packages/bot/src/index.ts | the Setup <plugin> action sent the guide as the visible text again | `Setup <plugin> (ADR 0010 D7) > the action opens a chat titled Setup and the name that shows the title and gives the agent the guide` |

## T-0730 — Setup Dev for a folder without git

| id | file | mutation | failing test |
|---|---|---|---|
| T-0730-M1 | packages/bot/src/setup-dev.ts | a subfolder of a repository was accepted | `Setup Dev > it refuses a subfolder of a repository naming the root, text that is not a JSON object and a registered repository` |
| T-0730-M2 | packages/bot/src/setup-dev.ts | the proposal for a folder with no repository kept the text's `workIn` | `Setup Dev without git > a folder with no git is proposed, and the file written works in place with no remote` |
| T-0730-M3 | packages/bot/src/setup-dev.ts | a folder git refused was taken for one with no repository | `Setup Dev without git > a repository git refuses is refused with git's message, not set up as a folder` |

## T-0734 — Set up git here, the bot's side

| id | file | mutation | failing test |
|---|---|---|---|
| T-0734-M1 | packages/bot/src/setup-git.ts | approval left a request with no approved paths | `Set up git here, the bot's side > approve leaves the request with the approved paths and the identity; reject leaves nothing` |
| T-0734-M2 | packages/bot/src/setup-git.ts | a subfolder of a repository was proposed instead of refused | `Set up git here, the bot's side > it refuses a subfolder naming the root, a folder that has its first commit, the home folder, and a machine without git` |
| T-0734-M3 | packages/bot/src/setup-git.ts | the proposal never carried a name and email | `Set up git here, the bot's side > the identity: prefilled from the account when git has none, the person's own kept, a bad one refused` |
| T-0734-M4 | packages/bot/src/setup-git.ts | a folder's own `.gitignore` was used as it is, without the default lines added | `Set up git here, the bot's side > a folder's own .gitignore is kept and built on; a text that drops a line or lets a secret in is refused` |
| T-0734-M5 | packages/bot/src/schedule.ts | a bot chat's first line left out the `setup-git` instruction | `Set up git here, the bot's side > a bot chat starts with the line that says when the proposal is made and that git is not asked about before` |
| T-0734-M6 | packages/bot/src/setup-git.ts | the title was always English | `Set up git here, the bot's side > the title is Chinese when the computer's language is` |
| T-0768-M1 | packages/bot/src/index.ts | a routine firing started a record that is not marked as a run, so it took a chat id | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` |
| T-0768-M4 | packages/bot/src/schedule.ts | the run history never dropped a run older than 30 days | `a routine's own page > a run older than 30 days leaves the history when the next run is recorded` |
| T-0768-M5 | packages/bot/src/routine.ts | the one-time close also closed the record of a run | `a routine's own page > chats the old scheduled prompts opened are closed once; runs and other chats are left alone` |
| T-0768-M6 | packages/bot/src/routine.ts | Dreaming offered edit, pause and remove like a routine a person made | `Run and Skip > Run starts the tidy after no chat is replying and leaves no pending item when it finishes` |
| T-0768-M7 | packages/bot/src/index.ts | a routine stored on a bot object was lost instead of moved to a routine object | `a routine's own page > the entries a bot object still carries become routine objects once, and the bot loses the field` |
| T-0768-M8 | packages/bot/src/routine.ts | a quiet run showed as done in the row | `scheduled prompts > a reply that is exactly the marker records its result and runs no notify command; any other reply notifies` |
| T-0771-M1 | packages/bot/src/idle.ts | a chat bound to a channel was closed when idle | `idle chats > a chat bound to no channel closes after 7 idle days; a bound chat, a young chat and a closed one are left` |
| T-0771-M2 | packages/bot/src/idle.ts | the idle limit was 1 day instead of 7 | `idle chats > a chat bound to no channel closes after 7 idle days; a bound chat, a young chat and a closed one are left` |
| T-0771-M3 | packages/bot/src/schedule.ts | the cleanup kept runs older than 30 days | `routine history > runs older than 30 days are removed; the last results on the routine stay` |

## T-0777 — Dreaming dates its facts

| id | file | mutation | failing test |
|---|---|---|---|
| T-0777-M1 | packages/bot/src/tidy.ts | a note's date was the tidy's date, not the file's | `dates in the tidy prompt > the work takes today from the injected clock and a note's date from its file` |
| T-0777-M2 | packages/bot/src/tidy.ts | the prompt did not say what today is | `dates in the tidy prompt > the prompt names today, each note's date, and the rules for dating facts` |
| T-0777-M3 | packages/bot/src/tidy.ts | the prompt let a replaced fact be deleted | `dates in the tidy prompt > the prompt names today, each note's date, and the rules for dating facts` |

## T-0770 — A routine's result reaches the main chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0770-M1 | packages/bot/src/schedule.ts | a quiet ending was delivered too | `a routine's result reaches the bot's main chat > nothing to report is not delivered and stays a line in the routine's history` |
| T-0770-M2 | packages/bot/src/delivery.ts | the delivery's summary was the whole result | `a routine's result reaches the bot's main chat > what rides on the main chat's next message is the summary, not the whole result` |
| T-0770-M3 | packages/bot/src/schedule.ts | a failed run was not delivered | `a routine's result reaches the bot's main chat > a failure is always delivered, as failed` |
| T-0781-M4 | packages/bot/src/tidy.ts | the tidy launch did not make the instructions read-only | `Run and Skip > Run starts the tidy after no chat is replying and leaves no pending item when it finishes` |
| T-0786-M1 | packages/bot/src/schedule.ts | `forgetRuns` removed nothing, so a dropped run kept its record | `routine history > runs older than 30 days are removed; the last results on the routine stay` |
| T-0786-M2 | packages/bot/src/schedule.ts | `droppedRuns` also named runs inside the 30 days | `routine history > a run that withRun drops has no record either; a newer one is untouched` |
| T-0786-M4 | packages/bot/src/schedule.ts | a run's start did not forget the runs it dropped from the history | `scheduled prompts > a run that leaves the history when a run starts or ends loses its record; a newer one keeps it` |
| T-0786-M5 | packages/bot/src/schedule.ts | a run's end did not forget the runs it dropped from the history | `scheduled prompts > a run that leaves the history when a run starts or ends loses its record; a newer one keeps it` |

## T-0788 — A delivered result names its routine and run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0788-M2 | packages/bot/src/delivery.ts | the delivery did not carry the routine's object id | `a routine's result reaches the bot's main chat > a result with content is one message in the main chat, headed with the routine, and starts no reply` |
| T-0790-M1 | packages/bot/src/idle.ts | an idle run chat was closed like any other chat | `idle chats left alone > a run chat and a chat of a parent that is not a bot stay open however long they idle` |
| T-0790-M2 | packages/bot/src/schedule.ts | prune dropped a run still marked running when it was old | `routine history > a run still marked running is kept however old` |

| T-0779-M4 | packages/bot/src/tidy.ts | Dreaming read the marked messages | `Dreaming and a stretch that is not remembered > the chats the check reads leave out marked messages, and a chat that holds only those is not read` |
| T-0779-M5 | packages/bot/src/index.ts | the bot's settings did not name its memory directories | `the directories a stretch that is not remembered keeps read-only > the bot's settings name its memory directory and the wiki` |
| T-0792-M1 | packages/bot/src/tidy.ts | a cancelled run with no commit left the instructions read-only | `the instructions after a tidy run > a cancelled run, with no commit, makes the file writable again` |
| T-0792-M2 | packages/bot/src/tidy.ts | a failed run with no commit left the instructions read-only | `the instructions after a tidy run > a failed run, with no commit, makes the file writable again` |
| T-0792-M3 | packages/bot/src/tidy.ts | serve start did not make the instructions writable when no run was going | `the instructions after a tidy run > serve start makes the file writable when no tidy run is going` |
| T-0794-M1 | packages/bot/src/tidy.ts | a cancelled or failed run with no commit left its tidy card `running` | `the instructions after a tidy run > a cancelled run, with no commit, makes the file writable again` |
| T-0794-M2 | packages/bot/src/tidy.ts | serve start did not watch a card left `running`, so it stayed `running` after its run was cancelled | `the instructions after a tidy run > serve start ends a running card whose run was cancelled` |
| T-0795-M1 | packages/bot/src/tidy.ts | a plain reply with no commit left its tidy card `running` | `the instructions after a tidy run > a plain reply with no commit ends the card quietly and makes the file writable` |
| T-0795-M2 | packages/bot/src/tidy.ts | serve start skipped the watch of a running card when the bot's settings could not be read | `the instructions after a tidy run > serve start still ends a running card when the bot's settings cannot be read` |
| T-0795-M3 | packages/bot/src/tidy.ts | a plain reply with no commit ended the card at once, before the run's commit step could record its summary | `the instructions after a tidy run > a plain reply whose commit comes after it ends the card with the commit's summary` |
| T-0795-M4 | packages/bot/src/tidy.ts | serve start left the instructions read-only for a running card with no recorded chat | `the instructions after a tidy run > a running card with no recorded chat ends at serve start and the file is writable` |

## T-0796 — a note's date stays in the checked period

| id | file | mutation | failing test |
|---|---|---|---|
| T-0796-M1 | packages/bot/src/tidy.ts | the note's date was its raw file time, with no cap at today | `a note's date is never later than today` |

## T-0813 — the guide of a plugin config.json does not name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0813-M8 | packages/bot/src/setup-dev.ts | approving Setup Dev did not turn shell on | `approving the proposal turns on dev, pool and shell` |

## T-0831 — review findings of the offered shipped plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0831-M6 | packages/bot/src/index.ts | the refusal forgot the missing agents | `bot:chat > opening a chat on a missing agent says how to set it up` |

## T-0842 — why a login ended

| id | file | mutation | failing test |
|---|---|---|---|
| T-0842-M15 | packages/bot/src/login.ts | the login step's reason replaced by the general line | `a bot without a model login > a failed login leaves the item, and the bot's last run says why` |

## T-0850 — the bot to log in comes from the settings

| id | file | break | test that fails |
|---|---|---|---|
| T-0850-M4 | packages/bot/src/login.ts | the settings file was not read | `the bot a chat that is not signed in logs in to > is named in the chat's failure for a bot no list has read yet` |
| T-0850-M5 | packages/bot/src/login.ts | the chat's own bot did not come first | `the bot a chat that is not signed in logs in to > is the chat's own, then default, then the first by name, as the settings name them` |

## T-0869 — stdin of a plugin command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0869-M7 | packages/bot/src/index.ts | `bot skill` did not declare that it takes stdin | `stdin of a plugin command > bot skill takes the SKILL.md from stdin` |
| T-0869-M8 | packages/bot/src/index.ts | `bot setting` did not declare that it takes stdin | `stdin of a plugin command > bot setting takes the change from stdin` |

## T-0870 — follow-ups of plugin command stdin

| id | file | mutation | failing test |
|---|---|---|---|
| T-0870-M6 | packages/bot/src/index.ts | `bot skill --from` took stdin | `stdin of a plugin command > bot skill --from leaves stdin unread` |
| T-0870-M7 | packages/bot/src/index.ts | `bot mcp` did not declare that it takes stdin | `stdin of a plugin command > bot mcp takes a pasted entry from stdin, and reads none when given a command` |
| T-0870-M8 | packages/bot/src/index.ts | `bot setup-dev` did not declare that it takes stdin | `stdin of a plugin command > bot setup-dev and setup-git take their proposal from stdin` |
| T-0870-M9 | packages/bot/src/index.ts | `bot setup-git` did not declare that it takes stdin | `stdin of a plugin command > bot setup-dev and setup-git take their proposal from stdin` |

## T-0876 — a quiet first run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0876-M6 | packages/bot/src/login.ts | the login item named no actions, so it offered all | `a bot without a model login > is one standing item for the bot, and its login action starts the login` |

## T-0872: proposals and the login item in the chat that caused them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M7 | packages/bot/src/proposals.ts | a proposal's item covered no chat | `a proposal from a chat > shows in that chat with its actions, and in no other chat` |
| T-0872-M8 | packages/bot/src/proposals.ts | a rejection did not write to the chat again | `a proposal from a chat > answering it in Pending removes it from the chat` |
| T-0872-M9 | packages/bot/src/proposals.ts | a routine's run counted as a chat | `a proposal from a chat > one a run of a routine proposes shows in no chat` |
| T-0872-M10 | packages/bot/src/login.ts | a chat with no unanswered message was covered | `a message to a bot that is not logged in > puts the login item in that chat, offering the login alone, until the agent is signed in` |

## T-0872 rework: an MCP server proposal in its chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M15 | packages/bot/src/mcp-proposals.ts | `bot mcp` did not pass the calling chat to the proposal | `a proposal from a chat > an MCP server the chat's agent proposes shows in the chat` |
| T-0874-M10 | packages/bot/src/bot.ts | a bot was resolved without comparing its directory with the others' | `bots with directories of their own > a bot whose directory holds another bot's is refused at load, and so is the other one` |
| T-0874-M11 | packages/bot/src/proposals.ts | a proposed `cwd` was not compared with the other bots' directories | `bots with directories of their own > a settings change that would share a directory is refused when proposed` |
| T-0874-M12 | packages/bot/src/bot.ts | a bot without the setting resolved to `ask` | `a bot's accessLevel setting > unset starts at edits: a note in the bot's directory runs without a question, a write outside asks` |

## T-0885: a login's questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0885-M2 | packages/bot/src/login.ts | every run of a bot covered its waiting chats, not only the login | `the questions a login asks > are the only ones of the bot's runs that cover its waiting chats` |
## T-0879 — Setup Operad Bot

| id | file | mutation | failing test |
|---|---|---|---|
| T-0879-M1 | packages/bot/src/guide.ts | the guide ignored that the bot had already replied | `a home whose bot has already replied gets no opening` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M2 | packages/bot/src/guide.ts | the guide did not wait for a sign-in | `it waits for the agent to say it is signed in, then uses the chat the person already wrote in` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M3 | packages/bot/src/guide.ts | the guide opened a new chat beside the one the person wrote in | `it waits for the agent to say it is signed in, then uses the chat the person already wrote in` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M4 | packages/bot/src/guide.ts | the guide's chat was not recorded | `skipping is done: no other chat starts the guide, and the check finds nothing missing` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M5 | packages/bot/src/guide.ts | the check still reported items after the opening was over | `skipping is done: no other chat starts the guide, and the check finds nothing missing` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M6 | packages/bot/src/guide.ts | an unanswered opening counted as over | `closing the chat dismisses the guide` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M7 | packages/bot/src/guide.ts | closing the chat did not dismiss the guide | `closing the chat dismisses the guide` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M8 | packages/bot/src/guide.ts | written instructions were reported missing | `instructions that exist are asked about no more and never overwritten` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M9 | packages/bot/src/guide.ts | the opening was sent as a message the person sees | `a new home's default bot opens its first chat with the form, and no message of the person's` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M12 | packages/bot/src/index.ts | reading the settings dropped the record of the guide's chat | `while the form waits, a second chat and a restart start nothing` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M13 | packages/bot/src/index.ts | serve did not start the guide's source | `serve starts the source, which opens the chat` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M15 | packages/bot/src/schedule.ts | a bot chat started without the assistant description | `a chat's starting text says who the bot is, under its speaker, and writes no file` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M16 | packages/bot/src/index.ts | the description ignored the bot's speaker | `a bot with a speaker is described under it` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M17 | packages/bot/src/guide.ts | the guide's chat took the English title on a Chinese computer | `on a Chinese computer the chat is titled 配置 Operad Bot and the agent is told the language` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M18 | packages/bot/src/guide.ts | the agent was told a Chinese computer's language is English | `on a Chinese computer the chat is titled 配置 Operad Bot and the agent is told the language` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M19 | packages/bot/src/guide.ts | a routine's run counted as the bot having replied | `a routine's runs are not the bot having replied: the guide still opens` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M20 | packages/bot/src/setup.ts | the bot plugin's guide was titled Setup Bot | `the bot plugin's own guide is Setup Operad Bot, as its chat and its prompt say` (`packages/bot/test/setup.test.ts`) |

| T-0882-M13 | packages/bot/src/schedule.ts | a bot chat started without the line that makes a change a task | `a bot chat that asks for a change > ends with a task waiting for a confirm in that chat, and confirming it there starts it` |
## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M17 | packages/bot/src/setup-dev.ts | the way of working an existing `dev.json` chose gave way to the proposed text | `Setup Dev and the way of working > a dev.json that already works in separate folders keeps doing so in the proposal` |
| T-0873-M18 | packages/bot/skills/setup/SKILL.md | Setup Operad Bot allowed its questions as text in the reply | `the guides operad ships > Setup Operad Bot asks by the question tool` |

| T-0891-M7 | packages/bot/src/bot.ts | a signed-in claude was not preferred | `a bot that names no agent > uses claude once it is signed in, offers it and has no login item; an old chat keeps its agent` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M8 | packages/bot/src/bot.ts | a claude that cannot tell its sign-in was preferred | `a bot that names no agent > is not taken over by a claude whose sign-in answers undefined` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M9 | packages/bot/src/bot.ts | a model claude does not list did not keep the chat off claude | `a bot that names no agent > keeps pi when it names a pi model` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M10 | packages/bot/src/bot.ts | an effort claude does not list did not keep the chat off claude | `a bot that names no agent > stays off claude for an effort claude does not list` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M11 | packages/bot/src/login.ts | the login item did not follow the agent of the bot's new chats | `a bot that names no agent > uses claude once it is signed in, offers it and has no login item; an old chat keeps its agent` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M12 | packages/bot/src/index.ts | `bot:chat` offered the first loaded agent | `a bot that names no agent > uses claude once it is signed in, offers it and has no login item; an old chat keeps its agent` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M14 | packages/bot/src/tidy.ts | dreaming chose its agent without asking who is signed in | `Run without asking > the background model is claude's while a bot with no agent would chat with a signed-in claude` (`packages/bot/test/tidy.test.ts`) |

| T-0891-M19 | packages/bot/src/guide.ts | the guide asked the first loaded agent about its sign-in | `Setup Operad Bot in the first chat (ADR 0030 D18) > a bot with no agent and no model or effort opens on a signed-in claude, past a signed-out pi` (`packages/bot/test/first-chat.test.ts`) |
| T-0891-M22 | packages/bot/src/index.ts | `bot:setup-dev` opened its chat without asking who is signed in | `a bot that names no agent > bot/setup-dev opens its chat on a signed-in claude` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M23 | packages/bot/src/index.ts | `bot:setup` opened its chat without asking who is signed in | `a bot that names no agent > bot/setup opens its chat on a signed-in claude` (`packages/bot/test/agent-choice.test.ts`) |
| T-0891-M24 | packages/bot/src/index.ts | `bot:create` offered the first loaded agent | `a bot that names no agent > the form for a new bot offers claude when claude's sign-in answers true` (`packages/bot/test/agent-choice.test.ts`) |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M17 | packages/bot/src/setup-dev.ts | the way of working an existing `dev.json` chose gave way to the proposed text | `Setup Dev and the way of working > a dev.json that already works in separate folders keeps doing so in the proposal` |
| T-0873-M18 | packages/bot/skills/setup/SKILL.md | Setup Operad Bot allowed its questions as text in the reply | `the guides operad ships > Setup Operad Bot asks by the question tool` |
| T-0901-M1 | packages/bot/src/setup-dev.ts | an existing `dev.json` with no `workIn` counted as no choice again, so the proposed `branch` replaced how the folder works | `Setup Dev and the way of working > a dev.json that sets no workIn keeps working in separate folders` |
| T-0901-M2 | packages/bot/src/setup-dev.ts | the file's way of working won over the one the person asked for | `Setup Dev and the way of working > the way the person asked for replaces the file's and the text's` |
| T-0901-M4 | packages/bot/src/login.ts | the `login` action was offered on a waiting run's item again | `the questions a login asks > cover the chats that wait for it, and an answer continues the login without showing the key` |
| T-0901-M6 | packages/bot/src/setup-dev.ts | a requested `branch` kept `concurrency` | `Setup Dev and the way of working > the way the person asked for replaces the file's and the text's` |
| T-0901-M7 | packages/bot/src/setup-dev.ts | separate folders asked for a folder without git were no longer refused | `Setup Dev and the way of working > separate folders without git are refused` |
| T-0901-M8 | packages/bot/src/setup-dev.ts | the check of `--work-in` only counted the arguments, so an unknown flag or value was ignored | `Setup Dev and the way of working > a way that is neither of the two is answered with the usage` |
| T-0901-M9 | packages/bot/src/setup-dev.ts | a requested `branch` was proposed with workers of a pool adding up to more than 1 | `Setup Dev and the way of working > a requested branch with workers adding up to more than one is refused, and one worker is proposed` |
| T-0898-M1 | packages/bot/src/schedule.ts | a firing that started no run was recorded only on `last`, not as a run in the history | `a run that could not start (ADR 0030 D10) > is a failed run: the routine's history, row and page say failed, not how the earlier run ended` |
| T-0898-M2 | packages/bot/src/routine.ts | a stored failed start with no run showed the earlier run's result | `a run that could not start (ADR 0030 D10) > one recorded before it joined the history shows failed too` |
| T-0898-M3 | packages/bot/src/proposals.ts | a proposed schedule was not checked | `a model is checked when it is set (ADR 0030 D10) > a proposed add or edit with a model the agent does not offer is refused and proposes nothing` |
| T-0898-M4 | packages/bot/src/schedule.ts | the owner's add was not checked | `a model is checked when it is set (ADR 0030 D10) > the owner's add and edit actions refuse it and change nothing` |
| T-0898-M5 | packages/bot/src/schedule.ts | the owner's edit was not checked | `a model is checked when it is set (ADR 0030 D10) > a change of agent alone is checked against the routine's model` |
| T-0898-M6 | packages/bot/src/schedule.ts | every edit was checked, also one that gives no agent or model | `a model is checked when it is set (ADR 0030 D10) > an edit that gives no agent or model is not blocked by a model that stopped being usable` |
| T-0898-M7 | packages/bot/src/routine-agent.ts | an agent whose models cannot be read was checked against an empty list | `a model is checked when it is set (ADR 0030 D10) > a model is accepted, and the answer says it was not checked, when the agent's list cannot be read` |
| T-0898-M8 | packages/bot/src/routine-agent.ts | a named agent that is not loaded or not on the machine was accepted | `a routine names its agent (ADR 0030 D10) > an agent that is not loaded, not on the machine or cannot run at full is refused` |
| T-0898-M9 | packages/bot/src/routine-agent.ts | a named agent that cannot run at `full` was accepted | `a routine names its agent (ADR 0030 D10) > an agent that is not loaded, not on the machine or cannot run at full is refused` |
| T-0898-M10 | packages/bot/src/schedule.ts | a firing did not pass the routine's agent to the run | `a routine names its agent (ADR 0030 D10) > proposed, it is in the review, the row and the page, and its run uses it at full access` |
| T-0898-M11 | packages/bot/src/index.ts | a run on another agent still took the bot's model and effort | `a routine names its agent (ADR 0030 D10) > an agent other than the bot's needs no model: the bot's pi model and effort are left behind` |
| T-0898-M12 | packages/bot/src/proposals.ts | the review left out the agent | `a routine names its agent (ADR 0030 D10) > proposed, it is in the review, the row and the page, and its run uses it at full access` |
| T-0898-M13 | packages/bot/src/routine.ts | the routine's page left out the agent | `a routine names its agent (ADR 0030 D10) > a proposed edit sets and an empty value clears the agent; an approval applies only that` |
| T-0898-M14 | packages/bot/src/schedule.ts | a bot chat was not told how to change a routine | `what a bot chat is told (ADR 0030 D11) > how to change a routine of its own bot, next to how to add one` |
| T-0898-M21 | packages/bot/src/routine-agent.ts | the check read the list that answers at once | `a model list that is only there after a wait (ADR 0030 D10) > is waited for by a proposal, which refuses a model it lacks` |
| T-0898-M22 | packages/bot/src/routine-agent.ts | the lists were not read before an agent was chosen for a bot that names none | `a model list that is only there after a wait (ADR 0030 D10) > is waited for when the bot names no agent and the model picks one` |
| T-0898-M23 | packages/bot/src/routine-agent.ts | a list that failed to be read failed the change | `a model list that is only there after a wait (ADR 0030 D10) > that fails to be read leaves the model accepted and said to be unchecked` |
| T-0903-M1 | packages/bot/src/bot.ts | a signed-out claude did not give way to another signed-in agent | `a bot that names no agent, with claude first and signed out > uses a signed-in pi, and has no sign-in or login item` |
| T-0903-M2 | packages/bot/src/bot.ts | a claude that cannot say it is signed in gave way too | `a bot that names no agent, with claude first and signed out > stays on claude when claude cannot say, and has no item` |
| T-0903-M3 | packages/bot/src/bot.ts | pi did not come before the other signed-in agents | `a bot that names no agent, with claude first and signed out > takes pi before another signed-in agent that is loaded ahead of it` |
| T-0903-M4 | packages/bot/src/bot.ts | the agent taken instead of claude did not have to list the model | `a bot that names no agent, with claude first and signed out > stays on claude when the other agent cannot take %p` |
| T-0903-M5 | packages/bot/src/login.ts | a waiting chat did not keep the login item of a bot whose new chats use another agent | `a pi chat that waits for a pi login > keeps its login item after the bot's new chats moved to claude` |
| T-0903-M6 | packages/bot/src/claude-sign-in.ts | a waiting claude chat did not keep the sign-in item | `the claude sign-in item > stays while a claude chat waits, after the bot's new chats moved to pi` |
| T-0903-M7 | packages/bot/src/index.ts | the sign-in items were not standing | `the claude sign-in item > is there for a bot that names claude, and not for one that names pi` |
| T-0903-M8 | packages/bot/src/claude-sign-in.ts | `done` did not ask for a fresh answer | `the claude sign-in item > done asks claude again past the kept answer, and the item goes once it is signed in` |
| T-0903-M9 | packages/bot/src/claude-sign-in.ts | `done` was not offered for a waiting chat alone | `the claude sign-in item > stays while a claude chat waits, after the bot's new chats moved to pi` |

| T-0895-M10 | packages/bot/src/index.ts | `schedule`, a proposal, was closed to agents | `the commands open to an agent > are those of ADR 0013 D5` (`packages/cli/test/heavy/agent-command.test.ts`) |
| T-0895-M11 | packages/bot/src/follow-up.ts | an agent set a follow-up in another chat | `an agent and another chat's follow-ups > an agent sets and cancels in its own chat only; a person's command names any chat` |
| T-0895-M12 | packages/bot/src/follow-up.ts | an agent canceled another chat's follow-up | `an agent and another chat's follow-ups > an agent sets and cancels in its own chat only; a person's command names any chat` |

| T-0895-M10 | packages/bot/src/index.ts | `schedule`, a proposal, was closed to agents | `the commands open to an agent > are those of ADR 0013 D7` (`packages/cli/test/heavy/agent-command.test.ts`) |
## T-0899

| id | file | mutation | failing test |
|---|---|---|---|
| T-0899-M8 | packages/bot/src/schedule.ts | a bot chat's starting text left the docs index out | `the assistant description (ADR 0030 D17) > a chat's first message says where the docs are, which page answers what, and to read before guessing` |

| T-0906-M6 | packages/bot/src/index.ts | every bot's chats were told the folder | `the folder the person started operad in > is not told to another bot's chat` |
| T-0906-M7 | packages/bot/src/setup-dev.ts | the chat's opening line no longer said what "this folder" is | `the folder the person started operad in > an agent asked about "this folder" starts Setup Dev for that path` |
## T-0909 — a proposed MCP server runs only after approval

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M7 | packages/bot/src/mcp-proposals.ts | the server was started to read its tools when it was proposed | `registering a local MCP server > registering runs nothing: one pending item lists the command, package, pinned version and secrets, and says approving starts it` |
| T-0909-M8 | packages/bot/src/proposals.ts | the first approval wrote the server with the tools it had just read | `registering a local MCP server > the first approval starts the server once and shows its tools in a second item; only that approval adds it` |
| T-0909-M9 | packages/bot/src/mcp-start.ts | the start did not check the bot's access profile again | `registering a local MCP server > a profile tightened after the proposal still keeps the server from starting` |

## T-0909 — which calls need no grant

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M11 | packages/bot/src/index.ts | `follow-up` was open to a lead | `the command tool > lets a lead set or cancel no follow-up the owner did not list, and passes the chat's own agent through` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M12 | packages/bot/src/index.ts | `follow-ups --cancel` was open to a lead | `the command tool > lets a lead set or cancel no follow-up the owner did not list, and passes the chat's own agent through` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M14 | packages/bot/src/index.ts | `bot skill` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M15 | packages/bot/src/index.ts | `bot mcp` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M16 | packages/bot/src/index.ts | `bot setting` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M17 | packages/bot/src/index.ts | `bot setup-dev` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M18 | packages/bot/src/index.ts | `bot setup-git` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M19 | packages/bot/src/index.ts | `bot setup` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M20 | packages/bot/src/index.ts | `bot schedule` needed a grant | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M21 | packages/bot/src/index.ts | `follow-up` was closed to a chat's own agent | `the command tool > lets a lead set or cancel no follow-up the owner did not list, and passes the chat's own agent through` (`packages/mcp/test/command-grant.test.ts`) |
| T-0909-M22 | packages/bot/src/index.ts | listing follow-ups needed a grant from a lead | `the command tool > asks a lead no grant for exactly the shipped calls that are open to agents` (`packages/mcp/test/command-grant.test.ts`) |

## T-0890 — a bot proposes plugin switches and settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M7 | packages/bot/src/plugin-proposals.ts | turning off `bot` or `chat` was proposed | `a bot proposes turning a plugin on or off > a change that changes nothing, an unknown plugin and a chat's own plugins are refused` |
| T-0890-M8 | packages/bot/src/plugin-proposals.ts | a setting of the `bot` plugin was not refused by the command | `a bot proposes a plugin's setting > a setting that says who or what may be reached, or holds a secret, is refused` |
| T-0890-M9 | packages/bot/src/proposals.ts | a failed install left the proposal applied | `a bot proposes turning a plugin on or off > an install that fails after the approval makes the proposal wait again, with why` |
| T-0890-M10 | packages/bot/src/proposals.ts | a failed install did not wait for the approval to be recorded, which then overwrote it | `a bot proposes turning a plugin on or off > an install that fails before the approval is recorded still leaves the proposal waiting` |
| T-0890-M11 | packages/bot/src/schedule.ts | a bot chat did not start with the line about plugin proposals | `a bot proposes a plugin's setting > a bot chat starts with the line that says how these are proposed` |

## T-0890 — the plugin command and the agent command guard

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M24 | packages/bot/src/index.ts | `bot plugin` did not declare `agentMayRun`, so the agent of a chat was refused it | `a plugin change a bot's chat proposes > approved in the chat, turning a plugin on takes effect with serve's reload` |

## T-0918

| id | file | mutation | failing test |
|---|---|---|---|
| T-0918-M1 | packages/bot/src/routine.ts | the routine row never said it was running while one of its runs was active | `scheduled prompts > run now marks the routine running until its run ends, with that run first on its page` |
| T-0918-M2 | packages/bot/src/routine.ts | the run in progress was not the first page section, and was not live | `scheduled prompts > run now marks the routine running until its run ends, with that run first on its page` |
| T-0918-M3 | packages/bot/src/routine.ts | the routine's page left out the agent, model and effort | `scheduled prompts > run now marks the routine running until its run ends, with that run first on its page` |
| T-0918-M4 | packages/bot/src/schedule.ts | the run-now answer did not say where to follow the run | `scheduled prompts > run now marks the routine running until its run ends, with that run first on its page` |
| T-0918-M5 | packages/bot/src/index.ts | a routine's run did not name the routine, so the routine page heard no growth | `scheduled prompts > a routine's page hears its run while the run is still writing` |
| T-0918-M6 | packages/bot/src/schedule.ts | a timed firing started while the previous run was still replying | `scheduled prompts > a timed firing waits while the previous run is still replying, then catches up once` |
| T-0918-M7 | packages/bot/src/schedule.ts | a run superseded by a later firing closed only when `last` still named it | `scheduled prompts > a run superseded by a later firing still closes when its own reply ends` |
| T-0918-M8 | packages/bot/src/schedule.ts | a restart watched only the latest run, not a running one a later firing superseded | `scheduled prompts > a restart watches the runs a later firing superseded, so they close too` |
| T-0918-M9 | packages/bot/src/schedule.ts | a run that ended with only a stopped entry never finished, so its routine stayed running | `scheduled prompts > a run that ends with only a stopped entry closes, so the next minute fires and run now is accepted` |
| T-0918-M10 | packages/bot/src/schedule.ts | a stop or attempt-end fact with no stopped entry did not finish the run | `scheduled prompts > a run stopped or interrupted with no stopped entry ends, so the next minute fires and run now is accepted` |
| T-0918-M11 | packages/bot/src/schedule.ts | the poll did not close a run interrupted while it was still active at its attempt-end fact | `scheduled prompts > an interrupted run still active at its attempt-end fact closes on the next poll` |
| T-0918-M12 | packages/bot/src/schedule.ts | an interrupted run with no chat.run fact never found its flow run, so the poll never closed it | `scheduled prompts > an interrupted run with no chat.run fact closes on the next poll` |
| T-0887-M13 | packages/bot/src/telegram-user.ts | an id that never wrote to the bot could be proposed | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M14 | packages/bot/src/telegram-user.ts | approving added no account to `telegram.users` | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M15 | packages/bot/src/index.ts | `bot telegram-user` was not declared open to agents | `Setup Telegram > every command the guide has the agent call is declared open to agents` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M21 | packages/bot/src/telegram-user.ts | an account proposal used the English title and heading on a Chinese computer | `a bot proposes allowing a Telegram account > the item and its review use the Chinese words on a Chinese computer` (`packages/bot/test/proposals.test.ts`) |

## T-0915 — the Windows process layer, part 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0915-M1 | packages/bot/src/mcp-client.ts | a Windows MCP server was signalled instead of stopped by closing its standard input | `a Windows MCP server starts through the launcher in a job and is stopped by closing its input` |
| T-0915-M2 | packages/bot/src/mcp-client.ts | a Windows server that ignored its closed input was not ended after the grace | `a Windows MCP server that ignores its closed input is ended after the grace` |
| T-0915-M3 | packages/bot/src/mcp-client.ts | a Windows MCP server was started directly instead of through the launcher's job | `a Windows MCP server starts through the launcher in a job and is stopped by closing its input` |
| T-0915-M4 | packages/bot/src/mcp-client.ts | the last kill after the program ended was left out, so the job was not closed | `a Windows MCP server that ignores its closed input is ended after the grace` |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M17 | packages/bot/src/proposals.ts | an approval did not write to the chat again | `a proposal from a chat > approving it from the chat applies it and removes it from Pending and the chat` |
| T-0925-M1 | packages/bot/src/setup-dev.ts | a file that works in a branch kept the text's `concurrency` | `a file that works in a branch leaves out the text's concurrency` |
| T-0925-M2 | packages/bot/src/setup-dev.ts | an unreadable `dev.json` fell back to the text's branch instead of separate folders | `a dev.json that cannot be read keeps separate folders, not the text's branch` |
| T-0925-M3 | packages/bot/src/setup-dev.ts | another invalid field hid a requested branch's worker count | `a requested branch with workers adding up to more than one is refused, and one worker is proposed` |
| T-0925-M4 | packages/bot/src/proposals.ts | a switch was not checked again when it was approved | `approving is refused when the switch changed after it was proposed` |
| T-0925-M5 | packages/bot/src/plugin-proposals.ts | a long value was cut in the title, and so in the chat's `Pending:` line | `a long value is whole in the title and in the pending text` |

## T-0930 — Dreaming runs without asking by default

| id | file | mutation | failing test |
|---|---|---|---|
| T-0930-M1 | packages/bot/src/tidy.ts | a bot with no `runWithoutAsking` set counted as off, so the night made the asking card | `Run without asking > a bot that does not set the setting runs the tidy with no pending item` |

## T-0929 — follow-ups of the Windows server review

| id | file | mutation | failing test |
|---|---|---|---|
| T-0929-M22 | packages/bot/src/mcp-client.ts | `StdioServer`'s default kill used `killProcessGroup`, so the injected kernel's job was never ended | `StdioServer.close ends the tree through its injected kernel, not a pid` (`packages/bot/test/mcp-stop.test.ts`) |
| T-0929-M24 | packages/bot/src/setup-dev.ts | setup-dev's git call was not windowless on Windows | `a git process opens no console window on Windows` (`packages/bot/test/setup-dev.test.ts`) |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/bot/src/guide.ts | an opening whose event failed was never routed again | `an opening whose event failed is routed at the next look, without a second message` |
| T-0952-M2 | packages/bot/src/guide.ts | a computer with no locale was told its language is English | `a computer that names no language is not called English` |
| T-0952-M4 | packages/bot/src/index.ts | the bot plugin declared no guide title, so a client built Setup Bot | `the bot plugin's guide carries the approved title for a client` |
| T-0952-M6 | packages/bot/src/tidy.ts | a tidy chose its background model from an agent carrying ask, not the bot's level | `the background model comes from the first agent that carries the starting level` |
| T-0952-M7 | packages/bot/src/tidy.ts | an automatic tidy with the setting unset kept a pending card instead of running | `a card already pending runs at the next night when the setting is unset` |
| T-0952-M8 | packages/bot/src/bot.ts | a model no agent listed moved to pi instead of staying on claude | `a full model id no agent lists stays on a claude that can carry the chat` |
| T-0952-M5 | packages/bot/src/tidy.ts | the nightly check used the working directory without the shared-directory refusal | `a bot whose directory is shared with another bot > is refused before the nightly check makes its memory` |
| T-0952-M9 | packages/bot/src/routine-agent.ts | a routine's effort was not checked against its agent | `an effort the routine's agent does not offer is refused when it is set` |
| T-0952-M10 | packages/bot/src/schedule.ts | a firing that could not start was recorded but not delivered | `a firing that cannot start is delivered as failed` |
| T-0952-M11 | packages/bot/src/schedule.ts | a removed routine could not be found, so its run stayed running | `a routine removed while its run is active still records the run's end` |
| T-0952-M12 | packages/bot/src/schedule.ts | a run whose flow ended without a chat fact stayed running | `a run whose flow ended without a chat fact closes as stopped` |
| T-0952-M13 | packages/bot/src/routine.ts | a run's section title left out its run id | `run now marks the routine running until its run ends, with that run first on its page` |
| T-0952-M15 | packages/bot/src/schedule.ts | the run-now answer named no routine id | `run now marks the routine running until its run ends, with that run first on its page` |
| T-0952-M16 | packages/bot/src/bot.ts | a signed-out claude that was first did not give way when the effort was not its own | `a signed-out claude that is first gives way when the effort is not its own` |
| T-0952-M17 | packages/bot/src/bot.ts | the chat plugin's speaker was not read when the bot named none | `a bot with no speaker takes the chat plugin's speaker for its name check` |
| T-0952-M18 | packages/bot/src/proposals.ts | the started server proposal and its tools proposal carried the same title | `the first approval starts the server once and shows its tools in a second item; only that approval adds it` (`packages/bot/test/heavy/mcp.test.ts`) |

The blank lines and the two T-0895-M10 rows above are part of this file at the check base; rows are append-only, so they stay. The later T-0895-M10 row names ADR 0013 D7 and its test.

## T-0958 — Setup Operad Bot's Chinese title

| id | file | mutation | failing test |
|---|---|---|---|
| T-0958-M1 | packages/bot/src/guide.ts | the guide kept the old Chinese title 配置 Operad Bot, so a Chinese computer's chat was titled the old title | `on a Chinese computer the chat is titled 设置 Operad Bot and the agent is told the language` (`packages/bot/test/first-chat.test.ts`) |

## T-0977 — a routine's past runs in one Runs section

| id | file | mutation | failing test |
|---|---|---|---|
| T-0977-M1 | packages/bot/src/routine.ts | every finished run was a section of its own again, so the page had one tab per run | `a routine's page has one live run, Routine and Runs, and pages past runs newest first` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M2 | packages/bot/src/routine.ts | a run label carried the internal id again | `Runs keeps at most 30 runs and leaves an internal id out of every label` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M3 | packages/bot/src/routine.ts | the Runs pages were listed oldest first | `a routine's page has one live run, Routine and Runs, and pages past runs newest first` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M4 | packages/bot/src/routine.ts | an old `run-<id>` link was not accepted as the Runs cursor | `a routine's page has one live run, Routine and Runs, and pages past runs newest first` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M5 | packages/bot/src/routine.ts | the page kept more than the newest 30 runs reachable | `Runs keeps at most 30 runs and leaves an internal id out of every label` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M6 | packages/bot/src/routine.ts | a failed run that never started showed its made-up `failed-<time>` id in the page body | `Runs keeps at most 30 runs and leaves an internal id out of every label` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M7 | packages/bot/src/routine.ts | a finished run's old `run-<id>` id had no alias, so reading it was refused instead of opening its Runs page | `a routine's page has one live run, Routine and Runs, and pages past runs newest first` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M8 | packages/bot/src/routine.ts | a Runs page read only the first transcript page of its run | `a Runs page reads every transcript page of a long run` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M9 | packages/bot/src/routine.ts | a run past the newest 30 still became a Runs cursor, so its old link showed an unknown page instead of the first page | `Runs keeps at most 30 runs and leaves an internal id out of every label` (`packages/bot/test/schedule.test.ts`) |
| T-0977-M10 | packages/bot/src/routine.ts | an unknown Runs cursor returned no pages table, so the reader could not move on | `a routine's page has one live run, Routine and Runs, and pages past runs newest first` (`packages/bot/test/schedule.test.ts`) |

## T-0979 — a Runs cursor names its run, and a joined run keeps its data

| id | file | mutation | failing test |
|---|---|---|---|
| T-0979-M1 | packages/bot/src/routine.ts | the Runs page table used positional indices again, so a cursor moved when a newer run was recorded | `a Runs cursor names its run, so a new run does not move it, and a run now is labelled` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M2 | packages/bot/src/routine.ts | the run label dropped the `run now` marker, so two runs in one minute looked alike | `a Runs cursor names its run, so a new run does not move it, and a run now is labelled` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M3 | packages/bot/src/routine.ts | joining a run's transcript pages kept no data, so its structured replies and process were lost | `a Runs page reads every transcript page of a long run` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M4 | packages/bot/src/routine.ts | each joined transcript page kept its `Agent:` and private-status header, so a long run repeated them | `a Runs page reads every transcript page of a long run` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M5 | packages/bot/src/routine.ts | the Runs `next` cursor was a positional index again, so it moved when a newer run was recorded | `a Runs cursor names its run, so a new run does not move it, and a run now is labelled` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M6 | packages/bot/src/routine.ts | the joined data was returned whole, so a Runs page over the cap was refused instead of shortened | `a Runs page trims joined data to the section cap and keeps the newest replies` (`packages/bot/test/schedule.test.ts`) |
| T-0979-M7 | packages/bot/src/routine.ts | trimming the joined data left out entries without saying how many | `a Runs page trims joined data to the section cap and keeps the newest replies` (`packages/bot/test/schedule.test.ts`) |

## T-0983 — files a routine's run attaches

| id | file | mutation | failing test |
|---|---|---|---|
| T-0983-M1 | packages/bot/src/schedule.ts | the files a run's reply attached were not lifted onto its delivery | `a routine's result reaches the bot's main chat > the files the run attached ride on its delivery message, and the route serves them` (`packages/bot/test/delivery.test.ts`) |
| T-0983-M2 | packages/bot/src/delivery.ts | a delivery passed the run's files through instead of copying them into the main chat | `a routine's result reaches the bot's main chat > the files the run attached ride on its delivery message, and the route serves them` (`packages/bot/test/delivery.test.ts`) |

## T-0981 — agy is never the default chat agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0981-M1 | packages/bot/src/bot.ts | `newChatAgent` kept the home's order, so an agy loaded first was chosen ahead of pi or codex | `a bot that names no agent > never chooses agy ahead of pi` and `... ahead of codex` (`packages/bot/test/agent-choice.test.ts`) |
| T-0981-M2 | packages/bot/src/bot.ts | `newChatAgent` kept agy among its candidates, so the signed-out, effort, model and carries-level fallbacks could choose it, and only-agy still gave a default | `a bot that names no agent > does not fall back to agy for a signed-out claude at full, with codex and agy loaded` and the other `does not fall back to agy` cases; `... > has no default agent when agy is the only one loaded` (`packages/bot/test/agent-choice.test.ts`) |
## T-0985 — a routine's check

| id | file | mutation | failing test |
|---|---|---|---|
| T-0985-M1 | packages/bot/src/routine-check.ts | a check that exited 0 with output was recorded as quiet, so no agent started | `a routine's check > a check with output starts the agent, whose prompt carries the output as data` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M2 | packages/bot/src/routine-check.ts | a check that exited 0 with no output still started the agent | `a routine's check > a check with no output starts no agent, records a quiet run and delivers nothing` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M3 | packages/bot/src/schedule.ts | the agent's prompt did not carry the check's output | `a routine's check > a check with output starts the agent, whose prompt carries the output as data` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M4 | packages/bot/src/routine-check.ts | a failed check lost its exit and first stderr line | `a routine's check > a check that fails starts no agent and is delivered with its exit and first stderr line` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M5 | packages/bot/src/routine-check.ts | a timeout was not recorded as a timeout but as the signal that ended it | `a routine's check > a check that runs past its timeout is stopped by the injected clock and fails` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M6 | packages/bot/src/proposals.ts | a proposed check was shown as none instead of its whole command | `a routine's check > a check a bot proposes shows the whole command and changes nothing until approve` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M7 | packages/bot/src/routine-check.ts | a check inherited operad's own environment, so its secrets leaked into the agent's prompt | `a routine's check > a check with output starts the agent, whose prompt carries the output as data` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M8 | packages/bot/src/schedule.ts | a finished run lost what its check did, so its page did not say it gave output | `a routine's check > a check with output starts the agent, whose prompt carries the output as data` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M9 | packages/bot/src/routine.ts | the routine page left the check out beside the schedule | `a routine's check > a check with no output starts no agent, records a quiet run and delivers nothing` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M10 | packages/bot/src/schedule.ts | a person's edit ignored the check it gave | `a routine's check > a person's edit of a routine sets its check at once` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M11 | packages/bot/src/schedule.ts | a failed check was recorded as quiet, so its failure was not delivered | `a routine's check > a check that fails starts no agent and is delivered with its exit and first stderr line` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M12 | packages/bot/src/routine-check.ts | a relative program was resolved against operad's own directory instead of the bot's working directory | `a routine's check > a relative program is resolved and run in the bot's working directory` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M13 | packages/bot/src/routine-check.ts | more than 64 KB of a check's stdout was kept | `a routine's check > a check reads at most 64 KB of its stdout` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M14 | packages/bot/src/routine-check.ts | a check with no timeout got 60 seconds instead of 30 | `a routine's check > a check's timeout defaults to 30 seconds and stays within 1 to 120` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M15 | packages/bot/src/routine-check.ts | an empty `--check` proposed a check instead of clearing it | `a routine's check > a bot's --check "" clears a check when the proposal is approved` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M16 | packages/bot/src/schedule.ts | approving a proposed check change kept the current check | `a routine's check > a check a bot proposes shows the whole command and changes nothing until approve` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M17 | packages/bot/src/proposals.ts | a proposal's check command was put into Markdown without a code span, so its characters could hide what would run | `a routine's check > a check a bot proposes shows the whole command and changes nothing until approve` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M18 | packages/bot/src/schedule.ts | a check was awaited inside the poll, so one slow check held every other routine back | `a routine's check > a slow check does not hold another routine back` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M19 | packages/bot/src/routine-check.ts | an empty check object did not clear a person's check | `a routine's check > a person's edit clears a check with an empty object` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M20 | packages/bot/src/schedule.ts | a catch-up firing skipped the check | `a routine's check > a catch-up firing runs the check` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M21 | packages/bot/src/schedule.ts | a persisted `checking` mark from an interrupted check blocked its routine again | `a routine's check > a stored checking mark from an interrupted check does not block the routine` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M22 | packages/bot/src/schedule.ts | a check whose record write threw left its in-memory mark set, so the routine never fired again | `a routine's check > a throwing check record write leaves the routine free to fire again` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M23 | packages/bot/src/schedule.ts | the paused branch moved a running check's planned time | `a routine's check > a pause during a check keeps its planned time and its run` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M24 | packages/bot/src/schedule.ts | run now skipped a paused routine | `a routine's check > run now on a paused routine runs its check and starts the run` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M25 | packages/bot/src/routine-check.ts | the check schema had no type, so the CLI passed its JSON as raw text | `a bot routine's check from the CLI > --check parses a command object and an empty object clears it` (`packages/cli/test/routines.test.ts`) |
| T-0985-M26 | packages/bot/src/routine-check.ts | the longest check timeout was accepted above 120 seconds | `a routine's check > a check's timeout defaults to 30 seconds and stays within 1 to 120` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M27 | packages/bot/src/schedule.ts | run now during a check started a second check and agent run | `a routine's check > run now during a check is dropped rather than starting a second check` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M28 | packages/bot/src/schedule.ts | a check that ended after its routine was removed still started an agent run | `a routine's check > a check that ends after its routine was removed starts no run` (`packages/bot/test/schedule.test.ts`) |
| T-0985-M29 | packages/bot/src/schedule.ts | stop did not wait for a running check, so its in-memory mark outlived the source | `a routine's check > stop waits for a running check to end` (`packages/bot/test/schedule.test.ts`) |

## T-0991 — routine check follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0991-M1 | packages/bot/src/routine-check.ts | a check's result was taken on `close` again, so a child holding its stdout made a finished check time out | `a routine's check > a check that exits with a child still holding its output is not a timeout` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M2 | packages/bot/src/schedule.ts | the source's stop no longer aborted a running check, so it waited for the check instead of ending it | `a routine's check > stop waits for a running check to end` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M3 | packages/bot/src/schedule.ts | run now during a check was accepted again instead of refused | `a routine's check > run now during a check is dropped rather than starting a second check` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M4 | packages/bot/src/schedule.ts | a quiet check that ended after its routine was removed wrote the routine back | `a routine's check > a quiet check that ends after its routine was removed records nothing` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M5 | packages/bot/src/schedule.ts | a failing check that ended after its routine was removed was recorded and delivered | `a routine's check > a failing check that ends after its routine was removed delivers nothing` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M6 | packages/bot/src/schedule.ts | a check that ended after another firing superseded it still started its run | `a routine's check > a check that ends after another firing superseded it starts no run` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M7 | packages/bot/src/schedule.ts | a timed check that ended after its routine was paused still started its agent | `a routine's check > a pause during a check keeps its planned time and starts no run` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M8 | packages/bot/src/routine-check.ts | a check no longer stopped the child it left running when the program exited | `a routine's check > a check's background helper is stopped when the check exits` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M9 | packages/bot/src/routine-check.ts | a Windows check's stdin pipe was left open, so a check reading stdin waited for its timeout | `a routine's check > a Windows check's stdin is closed` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M10 | packages/bot/src/schedule.ts | a check that ended without a run or result left its firing behind, so run now kept refusing it | `a routine's check > a pause during a check keeps its planned time and starts no run` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M11 | packages/bot/src/schedule.ts | a check interrupted by a restart was not cleared, so run now kept refusing it | `a routine's check > a check interrupted by a restart no longer blocks run now` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M12 | packages/bot/src/schedule.ts | isCheckingFiring matched any firing with no run or result again, so a routine without a check was refused with 'still running its check' | `a routine's check > run now after a no-check firing that started no run is accepted` (`packages/bot/test/schedule.test.ts`) |
| T-0991-M13 | packages/bot/src/schedule.ts | stop no longer awaited the settle handler, so it returned before the check's clear write ended | `a routine's check > stop waits for the check's clear write to end` (`packages/bot/test/schedule.test.ts`) |

| T-0988-M1 | packages/bot/src/no-agent.ts | a chat with only `agy` loaded was told no agent is loaded, instead of that a person has to name agy | `a bot that names no agent > a loaded agy nobody named is not reported as no agent loaded` and `... > with only agy loaded, a chat says a person has to name it` (`packages/bot/test/bot.test.ts`) |

## T-0993 — a secondary bot type syncs the bots

| id | file | mutation | failing test |
|---|---|---|---|
| T-0993-M10 | packages/bot/src/index.ts | `bot-proposal` no longer shared the bots' prepare, so its list did not make the bots the settings name | `a list of another bot type > syncs the bots first` (`packages/bot/test/bot.test.ts`) |

## T-0998 — grok is named, never chosen by a fallback

| id | file | mutation | failing test |
|---|---|---|---|
| T-0998-M2 | packages/bot/src/bot.ts | `newChatAgent` stopped leaving out the harnesses a person has to name, so a chat fell back to grok | `a bot that names no agent > never chooses a named-only agent ahead of pi` (`packages/bot/test/agent-choice.test.ts`) |
| T-0998-M3 | packages/bot/src/no-agent.ts | `noAgentChosen` no longer told a loaded grok from no agent loaded | `a harness a person has to name > with only grok loaded, a chat says a person has to name it` (`packages/bot/test/bot.test.ts`) |
