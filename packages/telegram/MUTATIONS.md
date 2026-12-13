# Mutation records — `telegram`

Rows whose mutation broke code in `packages/telegram/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0406-M1 | packages/telegram/src/source.ts | the source acted on an update whose message the bound chat already held, so a resent update wrote a second message | `the telegram source > a resent update writes no second message and starts no second reply` |
| T-0406-M2 | packages/telegram/src/source.ts | a closed chat was reused instead of replaced, so a message after a close stayed unanswered | `the telegram source > a closed chat is replaced by a new one on the next message` |
| T-0406-M3 | packages/telegram/src/source.ts | an unlisted sender got a chat and a message | `the telegram source > an unlisted sender and a group message are recorded and start nothing` |
| T-0406-M4 | packages/telegram/src/source.ts | the update event was keyed by the clock instead of the update id, so the update was not recorded once under its id | `the telegram source > a private message from a listed user becomes one user message on a bound chat` |
| T-0406-M5 | packages/telegram/src/state.ts | `readOffset` returned 0, so the recorded offset was never read back | `the telegram source > a private message from a listed user becomes one user message on a bound chat` |
| T-0406-M7 | packages/telegram/test/bunfig.toml | the package had no `test/bunfig.toml`, so a test worktree could not copy the package's test preload | `scripts/check-install.ts > the same worktree with every link passes, and bun test runs` |
| T-0406-M8 | packages/telegram/src/source.ts | `poll` let an update that threw stop the batch, so one bad update blocked every later message | `the telegram source > an update that cannot be handled does not stop the later ones, and is retried` |
| T-0406-M10 | packages/telegram/src/index.ts | the plugin reported `0.0.0` instead of the version of the package that ships it | `plugin versions > telegram reports the version of the package that ships it` |
| T-0407-M1 | packages/telegram/src/replies.ts | a message already sent was not skipped when its send had given up, so it was tried again on the next sweep | `a send that fails > that gives up is recorded as the plugin's own event, adds nothing to the chat and is not tried again` |
| T-0407-M2 | packages/telegram/src/replies.ts | giving up recorded no `send_failed` event, so a failed reply was dropped silently | `a send that fails > that gives up is recorded as the plugin's own event, adds nothing to the chat and is not tried again` |
| T-0407-M3 | packages/telegram/src/replies.ts | a reply recorded before the reply side first ran counted as new | `sending a reply > a chat not bound to Telegram and a reply older than the first start send nothing` |
| T-0407-M4 | packages/telegram/src/api.ts | a failed send's error kept the token in its text | `a send that fails > the Bot API's own errors never carry the token` |
| T-0407-M5 | packages/telegram/src/replies.ts | what was sent was not written to the state file, so a restart sent the reply again | `restart > a reply written before a killed process sends is sent by the next one, once` |
| T-0407-M6 | packages/telegram/src/replies.ts | the wait between tries did not double | `a send that fails > is tried again after the waits the clock gives, and goes out once` |
| T-0407-M7 | packages/telegram/src/replies.ts | a user's message was sent to Telegram as if it were a reply | `sending a reply > a new assistant reply is sent once to the bound Telegram chat, and a restart does not resend it` |
| T-0407-M8 | packages/telegram/src/format.ts | `escapeHtml` returned the text unchanged, so `<`, `>` and `&` reached Telegram as markup | `the markdown a reply is reduced to > emphasis, code, links and headings become Telegram HTML and everything is escaped` |
| T-0407-M9 | packages/telegram/src/format.ts | a split reply did not reopen the code fence in the next piece | `the markdown a reply is reduced to > a long reply is split inside the limit, and a code fence is closed and reopened` |
| T-0407-M10 | packages/telegram/src/format.ts | a split reply did not close the code fence at the end of a piece | `the markdown a reply is reduced to > every piece of a split reply has its code fences closed` |
| T-0407-M11 | packages/telegram/src/format.ts | a chunk whose HTML grew past 4096 was cut instead of split again at half the size | `the markdown a reply is reduced to > a single line longer than the limit and text that grows when escaped still fit` |
| T-0407-M12 | packages/telegram/src/replies.ts | Telegram's refusal of the markup was not answered by sending the chunk as plain text | `sending a reply > markup Telegram cannot read is sent again as plain text` |
| T-0407-M13 | packages/telegram/src/replies.ts | the wait ignored the `retry_after` Telegram gave | `a send that fails > waits as long as Telegram asked` |
| T-0407-M14 | packages/telegram/src/replies.ts | a refusal that cannot change was retried like any other | `a send that fails > a refusal that cannot change is not retried` |
| T-0407-M15 | packages/telegram/src/replies.ts | the watch loop did not sweep the chat an event named, so only the startup sweep sent replies | `sending a reply > a reply is sent when the client's events name the chat, and stop ends the watch` |
| T-0407-M16 | packages/telegram/src/api.ts | a 429 or 5xx answer was not marked retryable | `how the Bot API's answer is sorted > a server error can be retried, a bad request cannot, and unreadable markup is named` |
| T-0407-M17 | packages/telegram/src/api.ts | a 400 "can't parse entities" answer was not marked as bad markup | `how the Bot API's answer is sorted > a server error can be retried, a bad request cannot, and unreadable markup is named` |
| T-0407-M18 | packages/telegram/src/replies.ts | giving up also wrote a `chat.entry` fact into the chat, so the notice appeared as if the agent had said it | `a send that fails > that gives up is recorded as the plugin's own event, adds nothing to the chat and is not tried again` |
| T-0407-M19 | packages/telegram/src/replies.ts | the `send_failed` event named no object, so it belonged to no chat | `a send that fails > that gives up is recorded as the plugin's own event, adds nothing to the chat and is not tried again` |
| T-0408-M1 | packages/telegram/src/pending.ts | a tap from a user not in the `users` list was acted on | `pending items go to Telegram > a tap from an unlisted user counts for nothing` |
| T-0408-M2 | packages/telegram/src/pending.ts | an answered item was not marked answered in the state file, so the next tap acted again and the next pass did not settle it | `pending items go to Telegram > a tap acts as the telegram user, then the buttons go and the message reads answered: X` |
| T-0408-M3 | packages/telegram/src/pending.ts | the `pending` setting was ignored, so a listed plugin's items were not sent to the listed users | `pending items go to Telegram > an item of a listed plugin goes to every listed user` |
| T-0408-M4 | packages/telegram/src/pending.ts | a tap carrying the position of a note-needing action ran it without a note | `pending items go to Telegram > an action that needs a note has no button; replying to the message gives the note` |
| T-0408-M5 | packages/telegram/src/pending.ts | a reply to an item that takes no note was taken as its answer instead of an ordinary chat message | `pending items go to Telegram > a reply to a button-only item is an ordinary chat message, not an answer` |
| T-0408-M6 | packages/telegram/src/pending.ts | a tap did not change the other copies of the item sent to other chats | `pending items go to Telegram > a tap on a choice answers the question as the telegram user, and every copy of the item reads answered: X` |
| T-0408-M7 | packages/telegram/src/pending.ts | a question answered elsewhere through a choice read a bare "answered" instead of naming the choice the history shows | `pending items go to Telegram > a question answered somewhere else reads answered: X with the choice the history shows` |
| T-0409-M1 | packages/telegram/src/source.ts | a resent update was never matched to the message it already wrote, so a redelivered update wrote a second message | `from the first Telegram message to an answered pending item` |
| T-0409-M2 | packages/telegram/src/pending.ts | a tap on a button of an action that asks to confirm (dev merge) did not count as the confirmation, so the real dev action refused it | `a proposed task and a task waiting for a merge are answered from Telegram through the real dev plugin` |
| T-0423-M1 | packages/telegram/src/replies.ts | the give-up note said the configured number of tries even when the send was tried once | `a send that fails > a refusal that cannot change is not retried` |
| T-0423-M2 | packages/telegram/src/pending.ts | a tap on a message the plugin does not know was not answered | `pending items go to Telegram > a tap on a message the plugin does not know is still answered, so no spinner stays` |
| T-0423-M3 | packages/telegram/src/format.ts | `__x__` was bold inside a word again | `the markdown a reply is reduced to > __x__ is bold only as a whole word, so a dunder name keeps its underscores` |
| T-0423-M4 | packages/telegram/src/format.ts | splitMarkdown took any fence line as closing a fence | `the markdown a reply is reduced to > a fence line with an info string inside a fence does not close it when a reply is split` |
| T-0423-M5 | packages/telegram/src/format.ts | a long line was cut between the halves of a surrogate pair | `the markdown a reply is reduced to > a long line is never cut inside a surrogate pair` |
| T-0423-M6 | packages/telegram/src/api.ts | a send had no time limit of its own | `a send that fails > a send that stalls is ended by its time limit and counts as a failure that can be retried` |
| T-0423-M7 | packages/telegram/src/pending.ts | a reply from an unlisted user to an item's message was taken as an answer | `pending items go to Telegram > a reply from an unlisted user to an item's message answers nothing` |
| T-0444-M1 | packages/telegram/src/typing.ts | the client's `get` was ignored, so a running reply never showed typing | `the typing indicator > is sent when a reply starts, repeated while it runs, and stops after it ends` |
| T-0444-M2 | packages/telegram/src/typing.ts | a reply that stopped running did not end the indicator | `the typing indicator > is sent when a reply starts, repeated while it runs, and stops after it ends` |
| T-0444-M3 | packages/telegram/src/typing.ts | a chat with no Telegram channel was sent typing anyway | `the typing indicator > is not sent for a chat that is not bound to Telegram` |
| T-0444-M4 | packages/telegram/src/typing.ts | an event's chat id was ignored, so a reply start never began typing | `the typing indicator > starts when the client's events name a running chat, and stop ends it` (timed out) |
| T-0444-M5 | packages/telegram/src/typing.ts | the indicator was renewed at twice the interval, so it was not repeated while the reply ran | `the typing indicator > is sent when a reply starts, repeated while it runs, and stops after it ends` (timed out) |
| T-0444-M6 | packages/telegram/src/typing.ts | a failed `sendChatAction` was sent again at once | `the typing indicator > a failed send is not retried, adds nothing to history and does not hold up a reply` |
| T-0444-M7 | packages/telegram/src/api.ts | `sendChatAction` called the `sendMessage` method | `the typing indicator > the Bot API client sends the typing action to the chat` |
| T-0444-M8 | packages/telegram/src/typing.ts | stopping the plugin left the active indicators running | `the typing indicator > starts when the client's events name a running chat, and stop ends it` (timed out) |
| T-0444-M9 | packages/telegram/src/index.ts | `createTelegramPlugin` did not start the typing side | `the telegram plugin starts and stops typing through a real chat reply run` (timed out) |
| T-0444-M10 | packages/telegram/src/index.ts | `createTelegramPlugin` stopped without stopping the typing side | `the telegram plugin starts and stops typing through a real chat reply run` |
| T-0451-M1 | packages/telegram/src/typing.ts | the recorded reply did not end the indicator, so a run that went on kept it typing | `the typing indicator > is sent when a reply starts, repeated while it is written, and stops once the reply is recorded` |
| T-0451-M2 | packages/telegram/src/typing.ts | run flags were read with a detail page per event instead of one list for a burst | `the typing indicator > coalesces a burst of events into one list and no detail page` |
| T-0451-M3 | packages/telegram/src/typing.ts | a failed event stream was not taken again, so typing stopped watching until serve restarted | `the typing indicator > takes the client's events again after the stream fails` (timed out) |
| T-0451-M4 | packages/telegram/src/typing.ts | the periodic check was not started, so an indicator whose run-end event was lost kept renewing | `the typing indicator > stops when a run ends without an event, as the periodic check sees it` |
| T-0451-M5 | packages/telegram/src/typing.ts | a run that stopped running left the indicator going | `the typing indicator > stops when a reply run ends without recording a reply` |
| T-0451-M6 | packages/telegram/src/typing.ts | the event iterator took the engine's `ViewEvent`, a name on the plugin docs allow list, so a plugin package imported it | `scripts/test/plugin-docs.test.ts > the plugin docs > a name a plugin package imports is never on the allow list` |

## T-0485 — a failed reply is shown

| id | file | mutation | failing test |
|---|---|---|---|
| T-0485-M1 | packages/telegram/src/replies.ts | the reply side ignored failure entries, so Telegram never got the line | `sending a reply > a failed reply is sent once as a message, in order with the replies` |
| T-0485-M2 | packages/telegram/src/typing.ts | a failure after the last person's message did not end typing, so the indicator started again | `the typing indicator > stops when a failed reply is recorded, even while its run goes on` |
| T-0488-M1 | packages/telegram/src/progress.ts | the two-second check was ignored, so a changed tail was edited at once | `the progress message of a reply > edits are at most one per two seconds, carry the newest tail, and skip an unchanged text` |
| T-0488-M2 | packages/telegram/src/progress.ts | an unchanged tail was edited again after the interval | `the progress message of a reply > edits are at most one per two seconds, carry the newest tail, and skip an unchanged text` |
| T-0488-M3 | packages/telegram/src/format.ts | a long tail kept its start instead of its end, so the newest words were lost | `the progress message of a reply > a long tail shows its end within Telegram's limit` |
| T-0488-M4 | packages/telegram/src/progress.ts | an edit's 429 ignored the `retry_after` Telegram gave | `the progress message of a reply > a 429 waits the retry_after Telegram asked and the edit still lands` |
| T-0488-M5 | packages/telegram/src/progress.ts | the final reply was not sent before the progress message was deleted | `the progress message of a reply > the final reply is a new message and the progress message is deleted after it` |
| T-0488-M6 | packages/telegram/src/progress.ts | a failed edit deleted the progress message before the reply was final | `the progress message of a reply > a failed edit is logged and the final reply still goes out, then the progress message goes` |
| T-0488-M7 | packages/telegram/src/progress.ts | a restart did not delete the progress message a killed serve left behind | `the progress message of a reply > a restart deletes a progress message a killed serve left behind` |
| T-0488-M8 | packages/telegram/src/progress.ts | the transcript was read whole instead of after the mark the last read gave | `the progress message of a reply > edits are at most one per two seconds, carry the newest tail, and skip an unchanged text` |
| T-0488-M9 | packages/telegram/src/progress.ts | a progress message was sent before any text or tool call | `the progress message of a reply > nothing is sent before the first text, and an unfinished code fence is closed` |
| T-0488-M10 | packages/telegram/src/progress.ts | a run that ended without recording a reply left its progress message behind | `the progress message of a reply > a stopped reply deletes the progress message once the client says the run ended` |
| T-0488-M11 | packages/telegram/src/progress.ts | a failure entry after the last person's message did not finish the progress message | `the progress message of a reply > a failed reply sends its failure line as a new message, then deletes the progress message` |

## T-0504 — typing after a failure and a cancelled progress message

| id | file | mutation | failing test |
|---|---|---|---|
| T-0504-M1 | packages/telegram/src/typing.ts | typing stopped on any failure after the person's message, so a rerun's new writing did not restart it | `the typing indicator > starts again when a rerun after a failure is writing` |
| T-0504-M2 | packages/telegram/src/progress.ts | no look was scheduled after a progress message was sent, so a cancelled run left it without another event | `the progress message of a reply > a cancelled run deletes the progress message without another event` |
| T-0504-M3 | packages/telegram/src/progress.ts | a canceled timer woke the chat again, so finishing a failed reply sent the progress message a second time | `the progress message of a reply > a failed reply sends its failure line as a new message, then deletes the progress message` |
## T-0494 — the command menu, `/start` and choice buttons

| id | file | mutation | failing test |
|---|---|---|---|
| T-0494-M1 | packages/telegram/src/commands.ts | the menu was never given to Telegram, so a started plugin registered nothing | `the bot's command menu > is registered at start and again when the set of commands changes` |
| T-0494-M2 | packages/telegram/src/commands.ts | a command name Telegram's menu does not take was registered anyway | `the bot's command menu > leaves out a name Telegram does not take and says so` |
| T-0494-M3 | packages/telegram/src/commands.ts | the bot's name after a command was kept, so `/help@bot` was an ordinary message | `a command in a Telegram chat > a name with the bot after it is the plain command, and what it returns comes back` |
| T-0494-M4 | packages/telegram/src/commands.ts | `/start` was not answered with the greeting that points at `/help` | `a command in a Telegram chat > /start gets a greeting that points at /help and starts no chat` |
| T-0494-M5 | packages/telegram/src/source.ts | a command from an unlisted sender opened a chat and ran | `a command in a Telegram chat > a command from an unlisted sender is dropped without a reply` |
| T-0494-M6 | packages/telegram/src/commands.ts | a command with one choice sent without it ran instead of answering with buttons | `a command in a Telegram chat > without its one choice it answers with the choices, one page at a time, and a tap runs it` |
| T-0494-M7 | packages/telegram/src/commands.ts | every page showed the first page's choices | `a command in a Telegram chat > without its one choice it answers with the choices, one page at a time, and a tap runs it` |
| T-0494-M8 | packages/telegram/src/commands.ts | after a tap the message named the first choice instead of the one picked | `a command in a Telegram chat > without its one choice it answers with the choices, one page at a time, and a tap runs it` |
| T-0494-M9 | packages/telegram/src/source.ts | what a typed command returned was not sent back to Telegram | `a command in a Telegram chat > a name with the bot after it is the plain command, and what it returns comes back` |
| T-0494-M10 | packages/telegram/src/commands.ts | a tap from a user not in the `users` list ran the command | `a command in a Telegram chat > a tap from an unlisted user counts for nothing` |
| T-0494-M11 | packages/telegram/src/source.ts | a command's text titled the chat it opened, so `/help` became a chat called `/help` | `a command in a Telegram chat > a command before any chat opens one, as a first message does` |
| T-0494-M12 | packages/telegram/src/commands.ts | the menu's event watcher ignored every client event, so a command gained or lost while the bot ran never reached Telegram | `the bot's command menu > follows the client's events and registers again when a command appears or goes` |

## T-0506 — chat command follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0506-M1 | packages/telegram/src/commands.ts | the keyboard state grew without a bound, so every answered keyboard stayed in `commands.json` | `a command in a Telegram chat > the keyboard state file keeps only the newest answered keyboards` |
| T-0506-M2 | packages/telegram/src/commands.ts | markup Telegram refused was not sent again as plain text | `a command in a Telegram chat > what a command returns goes again as plain text when Telegram refuses its markup` |
| T-0506-M3 | packages/telegram/src/commands.ts | a restarted command side forgot the keyboards it had sent | `a command in a Telegram chat > a choice keyboard survives a restart so its buttons still work` |
| T-0506-M4 | packages/telegram/src/commands.ts | a long description was sent whole instead of cut to Telegram's limit | `the bot's command menu > cuts a long command description to what Telegram takes` |
| T-0506-M5 | packages/telegram/src/commands.ts | the menu's event watcher did not register again after a client change | `the bot's command menu > follows the client's events and registers again when a command appears or goes` (timed out) |
| T-0506-M6 | packages/telegram/src/commands.ts | the page after the first had no « button back | `a command in a Telegram chat > without its one choice it answers with the choices, one page at a time, and a tap runs it` |

## T-0512 — a Telegram message is acknowledged at once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0512-M1 | packages/telegram/src/source.ts | an accepted message set no reaction | `the telegram source > an accepted message gets the eyes reaction on its Telegram message` |
| T-0512-M2 | packages/telegram/src/source.ts | a command got the reaction too | `a command in a Telegram chat > a command gets no reaction` |
| T-0512-M3 | packages/telegram/src/source.ts | a refused reaction escaped instead of being logged and leaving the message alone | `the telegram source > a refused reaction is logged once and changes nothing else` |
| T-0512-M4 | packages/telegram/src/source.ts | the typing side was not told about an accepted message | `the typing indicator > starts as soon as a message is accepted, before its run is reported` (timed out) |
| T-0512-M5 | packages/telegram/src/typing.ts | a chat whose run was not reported ended typing at once | `the typing indicator > starts as soon as a message is accepted, before its run is reported` (timed out) |
| T-0512-M6 | packages/telegram/src/api.ts | `setMessageReaction` called the `sendMessage` method | `the Bot API reaction > sets one emoji reaction on the named message` |

## T-0514 — a progress message carries the reply's status

| id | file | mutation | failing test |
|---|---|---|---|
| T-0514-M1 | packages/telegram/src/progress.ts | the status line was left off, so no progress message existed while the reply was starting | `the progress message of a reply > the progress message exists from the first status and ends with its line` (timed out) |

## T-0524 — a question's choices say what they are

| id | file | mutation | failing test |
|---|---|---|---|
| T-0524-M1 | packages/telegram/src/pending.ts | a choice's button showed the raw choice instead of its label | `pending items go to Telegram > choice info labels the buttons, orders primary first and destructive last, and lists each hint` |
| T-0524-M2 | packages/telegram/src/pending.ts | the buttons kept the question's order instead of primary first and destructive last | `pending items go to Telegram > choice info labels the buttons, orders primary first and destructive last, and lists each hint` |
| T-0524-M3 | packages/telegram/src/pending.ts | the message listed no choice's hint under the prompt | `pending items go to Telegram > choice info labels the buttons, orders primary first and destructive last, and lists each hint` |
| T-0524-M4 | packages/telegram/src/pending.ts | a choice's note was dropped, so a required-note choice got a button and a reply no longer carried the note | `pending items go to Telegram > a choice whose note is required has no button and is answered by replying` and `... a choice whose note is optional answers at once, and a reply instead adds the note` |

## T-0605 — /pending lists what waits for a person now

| id | file | mutation | failing test |
|---|---|---|---|
| T-0605-M1 | packages/telegram/src/pending.ts | the count ignored items already sent and still open, so `/pending` prepared them again | `the pending command > does not send an item that is already open in the chat again, and the count says so` |

## T-0606 — a `/pending` count line that never comes does not block the pass

| id | file | mutation | failing test |
|---|---|---|---|
| T-0606-M1 | packages/telegram/src/pending.ts | a held count line had no deadline, so the pending pass stayed blocked when `show` never came | `the pending command > a count line that never comes sends its items at the deadline and lets the pass go` (timed out) |
| T-0606-M2 | packages/telegram/src/pending.ts | stopping did not let a held count line go, so stopping waited for the pass forever | `the pending command > stopping lets a held count line go without sending its items` (timed out) |
| T-0606-M3 | packages/telegram/src/source.ts | `/pending` showed the prepared items only after the act returned, so an act that failed after preparing left them unsent and the pass held | `the pending command > a /pending whose action fails after reading the items still sends them` and `... a listed user's /pending runs the telegram action, then sends the prepared items` (timed out) |
## T-0588 follow-up (lead) — a Telegram message opens its chat on the typed bot id

T-0588 added the `bot-tidy` type, which stores one object per bot under the bot's id, so the bare id `default` that the telegram source passed to `bot:chat` became ambiguous and every first message from Telegram failed (`"default" is ambiguous: use bot-tidy:default, bot:default`). The check is the new test run on the old code.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0588-M14 | packages/telegram/src/source.ts | `openBoundChat` passed the bare bot id to `bot:chat` again | `the telegram source > a chat opens on the bot even when another type holds an object of the same id` |

## T-0607 — a Telegram chat is named by its typed id

| id | file | mutation | failing test |
|---|---|---|---|
| T-0607-M1 | packages/telegram/src/source.ts | a message's `chat:send` passed the bare chat id again | `the telegram source > a later message sends on the typed chat id even when another type holds the same id` |
| T-0607-M2 | packages/telegram/src/commands.ts | a tapped command's `chat:send` passed the bare chat id again | `a command in a Telegram chat > a tap runs the command on the typed chat id even when another type holds the same id` |
| T-0607-M3 | packages/telegram/src/progress.ts | the transcript section was read by the bare chat id again | `the progress message of a reply > reads its chat by the typed id even when another type holds the same id` |
| T-0607-M4 | packages/telegram/src/progress.ts | the running flag was read by the bare chat id again, so a working run looked ended and its progress message was deleted | `the progress message of a reply > reads its chat by the typed id even when another type holds the same id` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M5 | packages/telegram/src/format.ts | the progress status line added a second to the elapsed time | `the progress message of a reply > the progress message exists from the first status and ends with its line` |
## T-0615 — a returned poll does not wait, and the state files stay bounded

| id | file | mutation | failing test |
|---|---|---|---|
| T-0615-M1 | packages/telegram/src/source.ts | the loop waited after every poll, so a message after an update waited for a poll interval | `the telegram source > a poll that returned is followed at once, and only a failed poll waits` |
| T-0615-M2 | packages/telegram/src/state.ts | `readPending` returned every recorded item instead of the bounded state | `pending items go to Telegram > the pending state file keeps an open item and the newest answered ones` |
| T-0615-M3 | packages/telegram/src/pending.ts | settling an answer wrote the whole state without pruning it | `pending items go to Telegram > a settle rewrites the pending state file no larger than its cap` |
| T-0615-M4 | packages/telegram/src/state.ts | `readSent` returned every recorded send instead of the bounded state | `the sent state file > keeps an unfinished send and the done records within the margin of since` |
| T-0615-M5 | packages/telegram/src/replies.ts | a full sweep did not move `since` forward, so no done record ever became old enough to drop | `the sent state file > a full sweep moves since forward and drops the done records behind it` |
| T-0615-M6 | packages/telegram/src/state.ts | a done record written before `at` existed kept no time, so it never became old enough to drop | `the sent state file > a full sweep moves since forward and drops the done records behind it` |

## T-0616 — one event loop, and each sender reads only what its event needs

| id | file | mutation | failing test |
|---|---|---|---|
| T-0616-M1 | packages/telegram/src/index.ts | the typing side started a second `events()` loop beside the plugin's one | `the plugin follows the client's events once` |
| T-0616-M2 | packages/telegram/src/events.ts, packages/telegram/src/pending.ts | a live tail was handed to the pending side, which no longer ignored a section event | `pending items go to Telegram > a live tail does not wake the pending side` |
| T-0616-M3 | packages/telegram/src/progress.ts | the throttle was checked after the reads, so a stored change inside the two-second window read and edited at once | `the progress message of a reply > a stored change inside the two-second window reads nothing` |
| T-0616-M4 | packages/telegram/src/progress.ts | a live tail read the section again instead of using the event's own tail and status | `the progress message of a reply > a live tail is shown from the event itself without reading the section` |
| T-0616-M5 | packages/telegram/src/replies.ts | each event queued its own sweep instead of at most one behind the running sweep | `a burst of events queues at most one sweep of a chat` |
| T-0616-M6 | packages/telegram/src/pending.ts | a stored change read the pending items at once instead of after the debounce | `pending items go to Telegram > a burst of stored changes reads the pending items once` |
| T-0616-M7 | packages/telegram/src/typing.ts | the periodic pass read every bound chat instead of only a chat with an indicator or an open message to answer | `the typing indicator > the periodic check reads only a chat with an indicator or an open message to answer` |
| T-0616-M8 | packages/telegram/src/progress.ts | a chat's progress entry was created before the chat was known to be bound | `the progress message of a reply > a chat that is not bound creates no progress entry` |
| T-0616-M9 | packages/telegram/src/source.ts | dedupe read every closed chat ever bound to the channel instead of only the open and recently changed ones | `the telegram source > dedupe reads an old closed chat only while it is recently changed` |
| T-0616-M10 | packages/telegram/src/typing.ts | the event type was imported from `@operad-io/engine` again, a name the plugin docs allow only for the host | `the plugin docs > a name a plugin package imports is never on the allow list` |

## T-0644 — a refused stream, a bounded debounce and unbound chats

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | packages/telegram/src/events.ts | the stream was requested before the `try`, so a synchronous refusal ended the one event loop | `the plugin's one event loop > a stream refused synchronously is retried instead of ending the loop` |
| T-0644-M2 | packages/telegram/src/pending.ts | every stored change restarted the debounce, so a steady stream postponed the pending pass | `pending items go to Telegram > continuous stored changes do not postpone the one pending pass` |
| T-0644-M3 | packages/telegram/src/progress.ts | a chat already found not bound read its chat again for every live tail | `the progress message of a reply > a live tail of a chat that is not bound does not read the chat again` |

## T-0770 — A delivered result is sent to Telegram

| id | file | mutation | failing test |
|---|---|---|---|
| T-0770-M7 | packages/telegram/src/replies.ts | a delivered result was sent without its header | `sending a reply > a routine's delivered result is sent to the bound chat once, under its header` |
| T-0774-M4 | packages/telegram/src/replies.ts | a recap was not sent to the bound chat | `sending a reply > a recap on return is sent once, as one message` |

| T-0778-M5 | packages/telegram/src/replies.ts | the line of the notes a reply used was sent after the answer as well | `sending a reply > a reply that saved to memory ends with that line, and the notes it used are not sent` |

| T-0779-M7 | packages/telegram/src/replies.ts | the line for a stretch was sent again for a change made from Telegram | `sending a reply > a stretch that is not remembered sends a line when another client starts and ends it, and none for Telegram's own command` |

## T-0820 — the login question says its command once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0820-M3 | packages/telegram/src/pending.ts | the item's message left the command out | `pending items go to Telegram > a question's command is a paragraph of its own under the prompt` |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M13 | packages/telegram/src/index.ts | start threw without a token | `serve on a new home with nothing set up > with no agent but operad's pi and no token, only the bot's login waits` |
| T-0816-M14 | packages/telegram/src/index.ts | the check passed without a token | `the telegram source > the check reports a missing token as not set up, and passes with one` |

## T-0864 — what the first-login reviews left

| id | file | mutation | failing test |
|---|---|---|---|
| T-0864-M20 | packages/telegram/src/commands.ts | the buttons showed the ids | `a model the agent names shows the name, and a tap sends the id, also after a restart` |
| T-0864-M21 | packages/telegram/src/state.ts | the kept keyboard lost its labels | `a model the agent names shows the name, and a tap sends the id, also after a restart` |

## T-0872: proposals and the login item in the chat that caused them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M12 | packages/telegram/src/pending.ts | a covering item did not go to the bound chat | `pending items go to Telegram > an item that covers a bound chat goes to that chat, and a review there shows its text and keeps the buttons` |
| T-0872-M13 | packages/telegram/src/pending.ts | a review settled the item as answered | `pending items go to Telegram > an item that covers a bound chat goes to that chat, and a review there shows its text and keeps the buttons` |
| T-0872-M14 | packages/telegram/src/progress.ts | the progress message showed what waits | `the progress message of a reply > what waits in the chat is not progress: it goes as its own message with buttons` |

## T-0885: a login's questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0885-M5 | packages/telegram/src/pending.ts | a secret question was built like any other question | `pending items go to Telegram > a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0885-M6 | packages/telegram/src/pending.ts | a reply to a closed secret question was handled as any reply | `pending items go to Telegram > a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0885-M7 | packages/telegram/src/source.ts | a dropped reply's text was recorded as the event summary | `pending items go to Telegram > a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0885-M8 | packages/telegram/src/state.ts | the secret mark was not read back from the state file | `pending items go to Telegram > a secret question has no button, and a reply to it reaches no answer, chat or record` |

## T-0892: free-text answers by reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0892-M1 | packages/telegram/src/pending.ts | a form of one free-text question was built from the item's actions and choices | `free-text questions in Telegram > a text question has no action button, and a reply to it is the answer` |
| T-0892-M2 | packages/telegram/src/pending.ts | a reply to a free-text question was an ordinary message | `free-text questions in Telegram > a text question has no action button, and a reply to it is the answer` |
| T-0892-M3 | packages/telegram/src/pending.ts | a tap on a form question's choice answered it with `choice` instead of the form's answers | `free-text questions in Telegram > a form of several questions is one message each, and the last answer sends them all` |
| T-0892-M4 | packages/telegram/src/pending.ts | the first answer sent the form without waiting for the other questions | `free-text questions in Telegram > a form of several questions is one message each, and the last answer sends them all` |
| T-0892-M5 | packages/telegram/src/state.ts | a kept answer was not read back from the state file | `free-text questions in Telegram > a form of several questions is one message each, and the last answer sends them all` |
| T-0892-M6 | packages/telegram/src/pending.ts | a question with a kept answer was answered again | `free-text questions in Telegram > a form of several questions is one message each, and the last answer sends them all` |
| T-0892-M7 | packages/telegram/src/pending.ts | a message with a kept answer was not closed when the form was answered elsewhere | `free-text questions in Telegram > a form answered elsewhere closes every message, also one with a kept answer` |
| T-0892-M8 | packages/telegram/src/pending.ts | the last answer was kept before the client took it | `free-text questions in Telegram > a refused form leaves the last question open to answer again` |
| T-0892-M9 | packages/telegram/src/pending.ts | an answer longer than the kernel takes was kept | `free-text questions in Telegram > an answer too long for a form is refused and not kept` |
| T-0892-M10 | packages/telegram/src/pending.ts | an item with one question's message sent counted as sent | `free-text questions in Telegram > a question's message that did not go is sent by the next pass, and no other is sent again` |
| T-0892-M11 | packages/telegram/src/pending.ts | a form with several choices to pick and no free text was asked question by question | `free-text questions in Telegram > a form with several choices to pick and no free text is answered in the app` |
| T-0892-M12 | packages/telegram/src/pending.ts | a question of several choices did not list a choice without a description | `free-text questions in Telegram > a question of several choices with free text lists them and takes a reply` |
| T-0892-M13 | packages/telegram/src/pending.ts, packages/telegram/src/source.ts | a message that replied to nothing answered the open text question | `free-text questions in Telegram > a plain message while a text question waits goes to the chat` |
| T-0892-M14 | packages/telegram/src/pending.ts | only a form of secret questions alone was treated as secret | `free-text questions in Telegram > a form with a secret question among others is one message whose reply is dropped` |
| T-0892-M15 | packages/telegram/src/pending.ts | a question's code was left out of its message | `free-text questions in Telegram > a text question has no action button, and a reply to it is the answer` |
| T-0892-M16 | packages/telegram/src/pending.ts | the first message of a form showed a prompt that holds every question's text | `free-text questions in Telegram > a message of a form whose prompt joins the questions asks only its own` |
| T-0892-M17 | packages/telegram/src/pending.ts | an answer was shown whole after "answered:" | `free-text questions in Telegram > a long answer is cut to 200 characters wherever it is shown` |
| T-0892-M18 | packages/telegram/src/pending.ts | a message of a multi-question form answered elsewhere was labelled from the object's history | `free-text questions in Telegram > a form of several questions answered elsewhere takes no message's words from the history` |

## T-0890 — a bot proposes plugin switches and settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0890-M15 | packages/telegram/src/settings.ts | `users` lost its `personOnly` mark | `the telegram settings > the schema file in the package says what the plugin's settings schema says` |

| T-0887-M1 | packages/telegram/src/index.ts | the source looked for a token only once, so a new one waited for a restart | `Setup Telegram > a new token stops the old bot's reading and starts the new one from its beginning` |
| T-0887-M2 | packages/telegram/src/source.ts | a sender was kept although a user was already listed | `Setup Telegram > no sender is kept once an account is allowed` |
| T-0887-M3 | packages/telegram/src/source.ts | an unlisted sender was not kept | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M4 | packages/telegram/src/state.ts | another bot's offset was used for a new token | `Setup Telegram > an offset written before the bot was recorded stays with the token that finds it` |
| T-0887-M5 | packages/telegram/src/index.ts | the check did not report an empty `users` | `Setup Telegram > the plugin has a guide, and its check names the token and the users` |
| T-0887-M6 | packages/telegram/src/connect.ts | marking a request sent overwrote a newer request | `Setup Telegram > a request made while the one before is being sent is sent too` |
| T-0887-M7 | packages/telegram/src/connect.ts | the token was asked as plain text, not as a secret | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M8 | packages/telegram/src/connect.ts | the token question covered no chat | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M9 | packages/telegram/src/connect.ts | the step wrote the token to the plugin log | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M10 | packages/telegram/src/api.ts | a refused `getMe` showed Telegram's description unredacted | `Setup Telegram > getMe names the bot, and its refusal hides the token` |
| T-0887-M11 | packages/telegram/src/senders.ts | a sender's name kept its newline and direction characters | `Setup Telegram > from the hidden field to an allowed account, with no restart and the token nowhere but the secret` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M12 | packages/telegram/src/index.ts | `telegram senders` was not declared open to agents | `Setup Telegram > every command the guide has the agent call is declared open to agents` |
| T-0887-M17 | packages/telegram/src/connect.ts | a text without the shape of a token was sent to Telegram instead of being asked again | `Setup Telegram > a token Telegram refuses is asked again and is not stored` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M18 | packages/telegram/src/connect.ts | the token was stored without asking Telegram about it | `Setup Telegram > a token Telegram refuses is asked again and is not stored` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M19 | packages/telegram/src/connect.ts | the token was asked only once | `Setup Telegram > a token Telegram refuses is asked again and is not stored` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M20 | packages/telegram/src/connect.ts | the token was stored before Telegram took it | `Setup Telegram > a token Telegram refuses is asked again and is not stored` (`packages/telegram/test/setup.test.ts`) |
| T-0887-M22 | packages/telegram/skills/setup/SKILL.md | the guide asked the person to turn the plugin on instead of proposing it | `telegram/skills/setup/SKILL.md proposes turning the plugin on` (`packages/cli/test/shipped-guides.test.ts`) |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M1 | packages/telegram/src/pending.ts | a settled message counted as the item already sent, so a login item that returned was not sent again | `an item that returns after its message was settled is sent again` |
| T-0925-M3 | packages/telegram/src/pending.ts | a long prompt cut the question's address, code and reply line from the end | `a long prompt leaves a question's address, code and reply line whole` |
| T-0925-M4 | packages/telegram/src/pending.ts | a form sent before question-by-question messages was left with its old buttons | `a form sent before question-by-question messages is moved to them` |
| T-0925-M5 | packages/telegram/src/pending.ts | a one-question form sent before replies kept its action buttons | `a one-question form sent before replies is moved to a reply` |
| T-0925-M6 | packages/telegram/src/pending.ts | a tap on a form with choices and free text sent no choice | `a question with choices and free text has buttons, and a tap or a reply answers it` |
| T-0925-M7 | packages/telegram/src/pending.ts | the prompt was dropped whenever it held another question's text as a substring | `a message of a form whose prompt joins the questions asks only its own` |
| T-0925-M8 | packages/telegram/src/index.ts | senders of the earlier bot stayed after a token change | `a new token stops the old bot's reading and starts the new one from its beginning` (`packages/telegram/test/setup.test.ts`) |
| T-0925-M9 | packages/telegram/src/senders.ts | the senders were not bounded to the newest ones, or a name was not cut | `lists the newest senders only, with a long name cut and no control characters` |
| T-0925-M10 | packages/telegram/src/state.ts | a settled secret message was pruned with the other answered ones | `a settled secret message stays, so a late reply to it is still dropped` |
| T-0925-M11 | packages/telegram/src/source.ts | stopping a source did not wait for its poll loop | `a new token stops the old bot's reading and starts the new one from its beginning` (`packages/telegram/test/setup.test.ts`) |
| T-0925-M12 | packages/telegram/src/pending.ts | an action whose effect landed after it answered kept the buttons until a later pass | `an action whose effect lands after it answers settles the item instead of keeping its buttons` |
| T-0925-M13 | packages/telegram/src/pending.ts | a question that cannot be answered here turned the whole form into "answer in the app", so it could not be skipped (the T-0892-M11 row names the test's old name) | `free-text questions in Telegram > a question that cannot be answered here can be skipped while the others are asked` |
| T-0925-M14 | packages/telegram/src/state.ts | a kept skipped answer was dropped when the state was read back | `a kept skipped answer survives the state file, so the form can still be completed` |
| T-0925-M15 | packages/telegram/src/pending.ts | the callback text added an ellipsis after the 200th character | `a long answer is cut to 200 characters wherever it is shown` |
| T-0925-M16 | packages/telegram/src/pending.ts | a one-question free-text form had no Skip button | `a text question has only a Skip button, and a reply to it is the answer` |
| T-0925-M17 | packages/telegram/src/pending.ts | a waiting question got its object's actions as buttons | `a waiting question gets no action of its object, even when the object has some` |
| T-0925-M18 | packages/telegram/src/index.ts | connect requests were sent before the token was read | `a connect request that cannot be sent does not stop a new token` (`packages/telegram/test/setup.test.ts`) |
| T-0925-M19 | packages/telegram/src/settings.ts | `bot` or `pending` lost its personOnly mark | `the telegram settings > the schema file in the package says what the plugin's settings schema says` (`packages/telegram/test/telegram.test.ts`) |
| T-0925-M20 | packages/telegram/src/source.ts | stopping did not wait for the poll loop, so the source.test wait check fails | `stop waits for the read in flight, so no old loop writes its offset after a new source` (`packages/telegram/test/source.test.ts`) |
| T-0925-M21 | packages/telegram/src/pending.ts | an action that leaves the item pending was settled and its text dropped | `an action that leaves the item pending sends its text and keeps the buttons` |
| T-0925-M22 | packages/telegram/src/pending.ts | the prompt was dropped whenever it held another question's text as a substring (replaces T-0925-M7, whose named test still passes under this mutation) | `a prompt that only contains another question's text is kept` |

## T-0982 — a photo or file from Telegram reaches the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0982-M1 | packages/telegram/src/source.ts | a file-only message was recorded without its file | `a file in a private message > a resent update with a file is not downloaded or written again` |
| T-0982-M2 | packages/telegram/src/source.ts | an album was not grouped, so each item became its own message | `a file in a private message > an album is one message with every item in message id order and the caption of the item that has one` |
| T-0982-M3 | packages/telegram/src/source.ts | a file from someone not listed was downloaded and opened a chat | `a file in a private message > a file from someone not listed is not downloaded` |
| T-0982-M4 | packages/telegram/src/files.ts | a file whose size Telegram gave as over the limit was still fetched | `a file in a private message > a file over the limit is not downloaded, and a line names it while the caption and other file still go through` |
| T-0982-M5 | packages/telegram/src/files.ts | a photo took its first size instead of the largest | `a file in a private message > a photo's largest size is downloaded into the chat's attachment directory and its caption is the message` |
| T-0982-M6 | packages/telegram/src/source.ts | an album kept the order the updates arrived instead of Telegram message id order | `a file in a private message > an album is one message with every item in message id order and the caption of the item that has one` |
| T-0982-M7 | packages/telegram/src/source.ts | a download that failed sent no line | `a file in a private message > a download that fails gets one line and loses only that file` |
| T-0982-M8 | packages/telegram/src/api.ts | a failed download put the token into its error | `the Bot API file URL > a failed getFile and a failed download hide the token` |
| T-0982-M9 | packages/telegram/src/source.ts | a resent update downloaded its file and wrote a second message | `a file in a private message > a resent update with a file is not downloaded or written again` |
| T-0982-M10 | packages/telegram/src/source.ts | a message whose only file failed still opened a chat | `a file in a private message > a file over the limit with no caption opens no chat` |
| T-0982-M11 | packages/telegram/src/source.ts | an album item later in update order moved the confirmed offset back, so it would be read again | `a file in a private message > an album is one message with every item in message id order and the caption of the item that has one` |
| T-0982-M12 | packages/telegram/src/files.ts | video, audio and voice files were left out of a message's media | `a file in a private message > a video, an audio file and a voice file are attachments too` |
| T-0982-M13 | packages/telegram/src/files.ts | the name Telegram gave reached the upload store without cleaning | `a file in a private message > a file name is cleaned before it reaches the upload store` |
| T-0982-M14 | packages/telegram/src/source.ts | the second file of one album reused the first file's reference, so it did not reach the chat | `a file in a private message > a name Telegram gives is a plain base name, and a file of the same name does not overwrite it` |
| T-0982-M15 | packages/telegram/src/source.ts | a downloaded file's message was not recorded, so a restart lost it | `restart > a crash between a file's download and its message loses and doubles nothing` |
| T-0982-M16 | packages/telegram/src/files.ts | a stop during getFile was treated as a failed download | `a file in a private message > a stop during getFile rejects instead of reporting a failed file` |
| T-0982-M17 | packages/telegram/src/source.ts | an album was not read again after its quiet, so a split album became several messages | `a file in a private message > an album split across two reads becomes one message` |
| T-0982-M18 | packages/telegram/src/source.ts | a file reply skipped the pending side, so a secret caption reached the chat | `a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0982-M19 | packages/telegram/src/source.ts | an album skipped the pending side, so its caption and files reached the chat or the agent | `a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0982-M20 | packages/telegram/src/source.ts | a stop after an album was recorded wrote its first item's offset, so the rest came back as a second message | `a file in a private message > a stop after an album's items are recorded leaves the offset and the next read writes no second message` |
| T-0982-M21 | packages/telegram/src/pending.ts | the secret question was checked only after the reply's words, so an uncaptioned file or album was downloaded into the chat | `a secret question has no button, and a reply to it reaches no answer, chat or record` |
| T-0982-M22 | packages/telegram/src/source.ts | a stop skipped the offset of every update handled before its album, so a slash command in that batch ran again | `a file in a private message > a stop after a command before its album confirms the command, so it is not run again` |
| T-0982-M23 | packages/telegram/src/source.ts | an album's later items confirmed the offset past an update between them that was not handled, so that update was lost | `a file in a private message > an update between an album's items survives a stop, and the album is not written again` |
| T-0982-M24 | packages/telegram/src/source.ts | an album's ref was its lowest item, so a partial read after the lower items were confirmed wrote the album again | `a file in a private message > an update between an album's items survives a stop, and the album is not written again` |

## T-0984 — a reply's and a delivery's files reach Telegram

| id | file | mutation | failing test |
|---|---|---|---|
| T-0984-M1 | packages/telegram/src/replies.ts | the files of a reply were not looked at, so only its text was sent | `the files a reply or a delivery carries > follow the text in order: an image up to 10 MB as a photo, anything else as a document, the caption plain text cut to 1024` |
| T-0984-M2 | packages/telegram/src/replies.ts | every file was sent as a document, never as a photo | `the files a reply or a delivery carries > follow the text in order: an image up to 10 MB as a photo, anything else as a document, the caption plain text cut to 1024` |
| T-0984-M3 | packages/telegram/src/attachments.ts | a caption longer than Telegram's limit was not cut | `the files a reply or a delivery carries > a caption is plain text cut to 1024 characters, never inside a surrogate pair` |
| T-0984-M4 | packages/telegram/src/replies.ts | a photo Telegram refused with a 400 was not tried again as a document | `the files a reply or a delivery carries > a photo Telegram refuses with a 400 is sent once more as a document; any other refusal is not` |
| T-0984-M5 | packages/telegram/src/replies.ts | a file that was no longer on disk got no line | `the files a reply or a delivery carries > a file Telegram refuses or one no longer on disk gets one line naming its base name only, and the others still go` |
| T-0984-M6 | packages/telegram/src/replies.ts | how many files were handled was not written down, so a restart sent the files again | `restart > between two files, neither repeats a file already sent nor drops one not yet sent` |
| T-0984-M7 | packages/telegram/src/replies.ts | a delivery's files were left out, so only its text was sent | `the files a reply or a delivery carries > a delivery's files follow its text under the header` |
| T-0984-M8 | packages/telegram/src/api.ts | a refused file send did not record the HTTP status, so a photo's 400 was not known | `the Bot API file sends > a refused file send never puts the token into its error, and carries the status` |
| T-0984-M9 | packages/telegram/src/replies.ts | a reply with no text was marked sent before its files were sent | `the files a reply or a delivery carries > a reply with files and no text sends the files alone` |
| T-0984-M10 | packages/telegram/src/api.ts | a document was put in the photo part of the multipart body | `the Bot API file sends > sendPhoto and sendDocument post the file, its name and its caption as a multipart body` |
| T-0984-M11 | packages/telegram/src/replies.ts | a missing file's log line named its host path instead of its base name | `the files a reply or a delivery carries > a refused file leaves no host path and nothing of the token in a message, fact or log` |
| T-0984-M12 | packages/telegram/src/replies.ts | a file Telegram refused got no line in the chat, so the person was told nothing | `the files a reply or a delivery carries > a file Telegram refuses or one no longer on disk gets one line naming its base name only, and the others still go` |
| T-0984-M13 | packages/telegram/src/attachments.ts | an image over the 10 MB limit was still sent as a photo | `the files a reply or a delivery carries > follow the text in order: an image up to 10 MB as a photo, anything else as a document, the caption plain text cut to 1024` |
| T-0984-M14 | packages/telegram/src/replies.ts | a file send that could be retried was given up on at once, so no wait happened and the file never went | `the files a reply or a delivery carries > a file send that can be retried is tried again after the waits the clock gives, and waits as long as Telegram asked` |

## T-0987 — the file follow-ups the reviews found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0987-M1 | packages/telegram/src/api.ts | a file transfer used the 30 second send limit | `a file transfer has its own time limit, and an upload that ended by it is not retried` (`packages/telegram/test/telegram.test.ts`) |
| T-0987-M2 | packages/telegram/src/api.ts | a timed-out file upload was retried | `a file transfer has its own time limit, and an upload that ended by it is not retried` (`packages/telegram/test/telegram.test.ts`) |
| T-0987-M3 | packages/telegram/src/files.ts | a failed getFile or download was logged nowhere | `a getFile or download that fails is logged with why` (`packages/telegram/test/files.test.ts`) |
| T-0987-M4 | packages/telegram/src/source.ts | a file's line went out before its message was recorded, so a re-read sent it twice | `a line about a file is not sent again when a stop makes the update be read again` (`packages/telegram/test/files.test.ts`) |
| T-0987-M5 | packages/telegram/src/source.ts | the album wait ended on another chat's update alone | `the album wait does not end on another chat's update alone` (`packages/telegram/test/files.test.ts`) |
| T-0987-M6 | packages/telegram/src/source.ts | an album's handled items were not remembered, so a partial re-read wrote a second message | `a later read of some of an album's items writes no second message when its chat is closed` (`packages/telegram/test/files.test.ts`) |
| T-0987-M7 | packages/telegram/src/source.ts | a file whose caption answered an item was dropped with no line to the person | `a file whose caption answers a note is not passed on, and the person is told` (`packages/telegram/test/pending.test.ts`) |
| T-0987-M8 | packages/telegram/src/replies.ts | an aborted context did not count as a stop, so a file was marked handled | `an abort of the context leaves the file for the next run, without a line` (`packages/telegram/test/replies.test.ts`) |
| T-0987-M9 | packages/telegram/src/replies.ts | a file's failure line that could not be sent left no send_failed event | `a file's refusal line that cannot be sent is recorded as a send_failed event` (`packages/telegram/test/replies.test.ts`) |
| T-0987-M10 | packages/telegram/src/replies.ts | a text that gave up dropped the reply's files | `a text that gives up still sends the reply's files` (`packages/telegram/test/replies.test.ts`) |
| T-0987-M11 | packages/telegram/src/replies.ts | an attachment's path went to Telegram as the file name | `a file name that holds a path goes to Telegram and into the lines as its base name only` (`packages/telegram/test/replies.test.ts`) |
| T-0987-M12 | packages/telegram/src/progress.ts | the progress message was deleted only after the files were uploaded | `the progress message goes before the final reply's files are uploaded` (`packages/telegram/test/progress.test.ts`) |

### Corrections to rows above (rows are append-only, so the old lines stay)

- T-0982-M11 is stale: the offset is computed from the sorted handled set, so an item later in update order can no longer move it back and the mutation it names no longer exists; T-0982-M23 covers the current offset rule.
- T-0982-M20's named test was renamed to `a file in a private message > a stop after an album's items are recorded advances the offset past them, and the next read writes no second message`.
- T-0984-M4's named test was renamed to `the files a reply or a delivery carries > a photo Telegram refuses with a 400 is sent once more as a document; a refusal that cannot change is not`.

### The rework's checks for the plugin order and the caption outcome

| id | file | mutation | failing test |
|---|---|---|---|
| T-0987-M13 | packages/telegram/src/progress.ts | the progress message was deleted only after the reply side swept, so it stayed while the files uploaded | `the progress message goes before the files upload when the reply side is told first` (`packages/telegram/test/progress.test.ts`) |
| T-0987-M14 | packages/telegram/src/pending.ts | an answer the client refused counted as taken | `a caption to a question that was refused or too long is not called its answer` (`packages/telegram/test/pending.test.ts`) |
| T-0987-M15 | packages/telegram/src/source.ts | the caption-taken line was sent for a reply the item did not take | `a caption the item did not take is not called its answer` (`packages/telegram/test/pending.test.ts`) |

## T-0986 — a topic is a chat of its own

| id | file | mutation | failing test |
|---|---|---|---|
| T-0986-M1 | packages/telegram/src/source.ts | a topic message used the user's own channel instead of the chat and thread pair | `a private chat with topics > each topic opens one chat named by its service message, and the service messages open none` |
| T-0986-M2 | packages/telegram/src/source.ts | the topic-created service message did not give the new chat its title | `a private chat with topics > each topic opens one chat named by its service message, and the service messages open none` |
| T-0986-M3 | packages/telegram/src/replies.ts | a reply chunk did not carry its topic's thread, so it went to the user's own chat | `a private chat with topics > two topics reply at the same time into their own thread` |
| T-0986-M4 | packages/telegram/src/targets.ts | a gone topic was logged but its binding was left on the operad chat | `a private chat with topics > a topic Telegram reports gone loses its binding, stays open, and its next message opens a new chat` |
| T-0986-M6 | packages/telegram/src/pending.ts | a pending item of a topic was sent without its thread | `the pending command > a pending item of a topic goes there, and its tap and reply answer it in that topic` |
| T-0986-M7 | packages/telegram/src/typing.ts | the typing action did not carry the topic's thread | `a topic chat shows the indicator in its thread` |
| T-0986-M8 | packages/telegram/src/progress.ts | a cached progress target kept sending after its topic was reported gone | `the progress message of a reply > a topic reported gone is not sent to again, even before a progress message exists` |
| T-0986-M9 | packages/telegram/src/replies.ts | a reply's file did not carry its topic's thread | `a private chat with topics > a reply's files go into the topic too` |
| T-0986-M10 | packages/telegram/src/commands.ts | a command's answer did not carry the topic's thread | `a command in a Telegram chat > a command typed in a topic answers in that topic` |
| T-0986-M11 | packages/telegram/src/commands.ts | a command's choice keyboard did not carry the topic's thread | `a command in a Telegram chat > a command keyboard in a topic keeps its tap in that topic` |
| T-0986-M12 | packages/telegram/src/commands.ts | a keyboard was keyed by its Telegram chat only, so a tap could not find the topic's keyboard | `a command in a Telegram chat > a keyboard in one topic does not take a tap for the same message id in another` |
| T-0986-M13 | packages/telegram/src/pending.ts | an item was matched by its Telegram chat and message id only, so a tap or reply could answer another topic's item | `the pending command > two topics with the same message id answer their own item, by tap and by reply` |
| T-0986-M14 | packages/telegram/src/source.ts | a created-topic service message fell through to the ordinary message path and opened a chat | `a private chat with topics > a topic service message with words still opens no chat and starts no reply` |
| T-0986-M15 | packages/telegram/src/source.ts | an album key left out the thread, so two topics' albums with one media group became one message | `a file in a private message > two topics keep albums with the same media group apart` |
| T-0986-M16 | packages/telegram/src/api.ts | the Bot API's message parser dropped message_thread_id | `the Bot API reads and sends topic ids > keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one` |
| T-0986-M17 | packages/telegram/src/api.ts | sendMessage did not put message_thread_id in its request body | `the Bot API reads and sends topic ids > keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one` |
| T-0986-M18 | packages/telegram/src/api.ts | sendChatAction did not put message_thread_id in its request body | `the Bot API reads and sends topic ids > keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one` |
| T-0986-M19 | packages/telegram/src/api.ts | a file send did not put message_thread_id in its multipart body | `the Bot API reads and sends topic ids > keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one` |
| T-0986-M20 | packages/telegram/src/api.ts | the Bot API's message parser dropped the forum topic service fields | `the Bot API reads and sends topic ids > keeps message_thread_id and the forum topic service fields, and sends the thread on every request that takes one` |
| T-0986-M21 | packages/telegram/src/progress.ts | the progress message did not carry the topic's thread | `the progress message of a reply > a topic chat writes its progress into its thread` |
| T-0986-M22 | packages/telegram/src/progress.ts | a gone topic's progress message kept its id and its throttle after a refused delete, so a live tail deleted it again | `the progress message of a reply > a progress message in a gone topic is deleted at most once` |
| T-0986-M23 | packages/telegram/src/source.ts | a no-thread album key gained an empty thread segment, changing the state file and missing older entries | `a file in a private message > an album is one message with every item in message id order and the caption of the item that has one` |
| T-0986-M24 | packages/telegram/src/source.ts | the file-not-passed line of a topic was sent to the user's own chat | `pending items go to Telegram > the file-not-passed line of a topic stays in that topic` |
| T-0986-M25 | packages/telegram/src/source.ts | a topic's file-failure line was sent to the user's own chat | `a file in a private message > a topic's file-failure line stays in its topic` |

## T-0992 — the topic follow-ups the reviews found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0992-M4 | packages/telegram/src/targets.ts | a new chat on a gone topic did not forget the gone marker, so it took no replies until a restart | `a private chat with topics > a new chat on a gone topic takes replies again in its thread` (`packages/telegram/test/topics.test.ts`) |
| T-0992-M5 | packages/telegram/src/source.ts | an unlisted account's topic service message stored the topic name | `a private chat with topics > an unlisted account's topic service message stores no name, and the names stay bounded` (`packages/telegram/test/topics.test.ts`) |
| T-0992-M6 | packages/telegram/src/state.ts | topic names were kept without a bound, so `topics.json` grew without end | `a private chat with topics > an unlisted account's topic service message stores no name, and the names stay bounded` (`packages/telegram/test/topics.test.ts`) |
| T-0992-M7 | packages/telegram/src/pending.ts | a listed plugin's item kept its copy in a topic as well as its main-chat copies | `pending items go to Telegram > an item of a listed plugin that covers a topic goes only to the main chat` (`packages/telegram/test/pending.test.ts`) |
| T-0992-M8 | packages/telegram/src/source.ts | a thread-not-found file line was only logged, so the gone binding stayed | `a file in a private message > a thread-not-found file line drops the topic binding instead of only logging` (`packages/telegram/test/files.test.ts`) |
| T-0992-M9 | packages/telegram/src/source.ts | a file line was sent into a topic already known gone | `a file in a private message > a file line is not attempted into a topic already known gone` (`packages/telegram/test/files.test.ts`) |
| T-0992-M10 | packages/telegram/src/source.ts | a thread-not-found file-not-passed line was only logged, so the gone binding stayed | `pending items go to Telegram > a thread-not-found file-not-passed line drops the topic binding` (`packages/telegram/test/pending.test.ts`) |
| T-0992-M11 | packages/telegram/src/source.ts | a file-not-passed line was sent into a topic already known gone | `pending items go to Telegram > a file-not-passed line is not sent into a topic already known gone` (`packages/telegram/test/pending.test.ts`) |
| T-0992-M12 | packages/telegram/src/progress.ts | a gone topic's progress message kept its id after a refused delete, so a later wake deleted it again | `the progress message of a reply > a progress message in a gone topic is deleted at most once` (`packages/telegram/test/progress.test.ts`) |
