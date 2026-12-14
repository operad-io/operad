# Mutation records — `chat`

Rows whose mutation broke code in `packages/chat/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0188-M1 | packages/chat/src/reply.ts | did not record the reply as a fact | `chat/reply > a rerun after the reply was recorded does not answer twice` |
| T-0188-M2 | packages/chat/src/reply.ts | never went round again when messages arrived meanwhile | `chat/reply > a message that arrives during a reply is answered in the next round, on the same session` |
| T-0188-M3 | packages/chat/src/index.ts | let the loop run five rounds past the cap | `the reply flow > maxVisits stops a loop that never catches up` |
| T-0188-M4 | packages/chat/src/index.ts | chat:send did not send the event | `chat:send > records the message as a fact and sends the event the rule answers` |
| T-0188-M5 | packages/chat/src/views.ts | the transcript gave no cursor for its next page | `the chat's views > the transcript pages over the message facts, in order` |
| T-0188-M6 | packages/chat/src/reply.ts | a yes to the worktree question let the write through as a one-time permission | `a read-only chat > a question about writing a file becomes the worktree question and never a one-time permission` |
| T-0188-M17 | packages/chat/src/reply.ts | a command with an output redirect was not taken for a write question, so allow_once could write in the main clone | `a read-only chat > a command that redirects output into a file is the worktree question too` |
| T-0188-M24 | packages/chat/src/reply.ts | a command question in a read-only chat was not turned into the worktree question | `a read-only chat > a command that redirects output into a file is the worktree question too` |
| T-0303-M2 | packages/chat/src/views.ts | the transcript did not use the chat plugin's `speaker` setting | `the chat's views > the chat plugin's speaker setting labels a repo chat` |
| T-0303-M3 | packages/chat/src/views.ts | the transcript did not use the speaker its chat's bot names | `the chat's views > a bot's own speaker labels its chats, and a changed name shows on old messages` |
| T-0303-M4 | packages/chat/src/views.ts | the transcript used the registry's startup speaker and the bot object stored by the first prepare, not the settings in force now | `the chat's views > the chat plugin's speaker setting is read again at every draw` |
| T-0312-M1 | packages/chat/src/index.ts | `chat:close` did not record the `chat.closed` fact | `chat:close > records a closed fact, makes the row closed, and keeps the transcript readable` |
| T-0334-M1 | packages/chat/src/index.ts | a message from a client the chat does not know fell back to cli again | `chat:send > a client this plugin does not know is recorded as it is, never as cli, and is still answered` |

## T-0329 — a chat created with a first message

| id | file | mutation | failing test |
|---|---|---|---|
| T-0329-M1 | packages/chat/src/index.ts | `sendMessage` no longer appended the message fact, so `dev:chat` with a first message created the chat and sent nothing | `dev:chat with a first message > creates the chat and sends the message, so the reply starts, and opens the chat` |
| T-0335-M1 | packages/chat/src/reply.ts | the worktree question left the call out and asked only about changing code | `a read-only chat > a command that redirects output into a file is named in the worktree question too` |
| T-0335-M3 | packages/chat/src/reply.ts | the worktree question dropped a no-session call's reject-on-timeout, so the live agent waited instead of going on | `a read-only chat > a call with no session to continue is named from its own words and still refuses once` |
| T-0339-M10 | packages/chat/src/index.ts | the message fact recorded no attachments | `chat:send with attachments > the message fact records each path with its name, type and size` |
| T-0339-M11 | packages/chat/src/views.ts | the transcript showed an image as a link | `chat:send with attachments > the transcript shows an image as an image and another file as a link, each with its name` |
| T-0339-M12 | packages/chat/src/reply.ts | the reply gave no image input to the harness | `chat/reply with attachments > an image reaches the claude harness as image input, and as a path in the prompt` |
| T-0339-M13 | packages/chat/src/reply.ts | the profile opened the parent of the chat's attachment directory too | `chat/reply with attachments > the access profile gains read access to the chat's attachment directory and nothing more` |
| T-0339-M14 | packages/chat/src/reply.ts | an image outside the chat's attachment directory was given as input | `chat/reply with attachments > a path outside the chat's attachment directory is never given as an image` |
| T-0339-M15 | packages/chat/src/model.ts | the prompt left the attached files' paths out | `chat/reply with attachments > a harness that takes no images gets the image as a path only` |
| T-0339-M16 | packages/chat/src/reply.ts | a harness that takes no image was given image input | `chat/reply with attachments > a harness that takes no images gets the image as a path only` |
| T-0339-M17 | packages/chat/src/index.ts | a message with neither text nor a file was accepted | `chat:send with attachments > a message may be only a file, but never nothing` |
| T-0339-M24 | packages/chat/src/model.ts | `attachmentOf` guessed the type from the extension, ignoring the upload's | `an upload's own type > a file with no extension keeps the type its upload gave, so it is an image to the agent` |
| T-0339-M25 | packages/chat/src/views.ts | the transcript linked the server-local path instead of the attachment address | `chat:send with attachments > the transcript shows an image as an image and another file as a link, each with its name` |
| T-0339-M27 | packages/chat/src/index.ts | the note kept `minLength: 1`, so an empty note beside an attachment was refused by the schema | `chat:send with attachments > an empty note beside an attachment is an attachment-only message; an empty note alone is refused` |

## T-0337 — the chat row says the agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0337-M1 | packages/chat/src/model.ts | the row note dropped the agent | `the chat row says the agent > a chat with no reply yet shows the agent alone` |

## T-0338 — a chat's model

| id | file | mutation | failing test |
|---|---|---|---|
| T-0338-M1 | packages/chat/src/reply.ts | the reply no longer passed the chat's model to the harness, so a model change was ignored by the next reply | `chat:model > the next reply uses the changed model, and the history says who changed it and to what` |
| T-0338-M2 | packages/chat/src/index.ts | `chat:model` dropped the enum of the agent's models from its argument | `chat:model > the argument is an enum of the agent's models` |


## T-0342 — a chat's effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0342-M10 | packages/chat/src/index.ts | `chat:effort` dropped the enum of the agent's efforts from its argument | `chat:effort > the argument is an enum of the agent's efforts` |
| T-0342-M11 | packages/chat/src/index.ts | `chat:effort` changed the object without appending its fact | `chat:effort > the next reply uses the changed effort, and the history says who changed it and to what` |
| T-0342-M12 | packages/chat/src/index.ts | `chat:effort` appended its fact but did not save the effort | `chat:effort > the next reply uses the changed effort, and the history says who changed it and to what` |
| T-0342-M13 | packages/chat/src/reply.ts | the reply stopped passing the chat's effort to the harness | `chat:effort > the next reply uses the changed effort, and the history says who changed it and to what` |
| T-0342-M14 | packages/chat/src/reply.ts | the reply no longer refused an effort its agent does not list | `the reply and the effort > a level the agent cannot take fails the reply naming it, and the agent is never called` |
| T-0342-M15 | packages/chat/src/index.ts | `chat:effort` was offered on a closed chat | `chat:effort > a closed chat does not offer it` |
| T-0342-M16 | packages/chat/src/model.ts | the row note left a chosen effort out | `chat:effort > the row leaves the default effort out and shows a choice` |
| T-0342-M17 | packages/chat/src/model.ts | `startingEffort` accepted a level the agent does not list | `startingEffort > asked, else preferred, else the default; an unlisted one is refused` |
| T-0342-M18 | packages/chat/src/model.ts | `createChat` dropped the effort it was given | `chat:effort > the next reply uses the changed effort, and the history says who changed it and to what` |

## T-0362 — what the agent did, in the transcript

| id | file | mutation | failing test |
|---|---|---|---|
| T-0362-M1 | packages/chat/src/reply.ts | the receiver folded no line, so the run recorded no entries | `chat entries > a run records its text, thinking and tool calls with its run id, and leaves the final reply as the message` |
| T-0362-M2 | packages/chat/src/reply.ts | text and thinking entries were written without the run id | `chat entries > a run records its text, thinking and tool calls with its run id, and leaves the final reply as the message` |
| T-0362-M3 | packages/chat/src/reply.ts | the output cap was 64 KB instead of 4 KB, so a 4 KB output stayed in the fact | `chat entries > tool output longer than 4 KB keeps its head in the fact and the whole output in a file under the chat` |
| T-0362-M4 | packages/chat/src/reply.ts | the chat's secret values were not read, so no text, output or file was masked | `chat entries > secret values are masked before a text, thinking, tool or file fact is written` |
| T-0362-M5 | packages/chat/src/reply.ts | an already recorded tool call id was recorded again on a rerun | `chat entries > a step that runs again does not record the same entries twice` |
| T-0362-M6 | packages/chat/src/reply.ts | an interrupted run returned without recording its half-written reply | `chat entries > a stopped run keeps its half-written reply` |
| T-0362-M7 | packages/chat/src/views.ts | the transcript skipped the entry facts | `chat entries > the transcript shows done, failed, blocked and denied tool calls, and thinking as an unlabeled quote` |
| T-0362-M8 | packages/chat/src/reply.ts | the final reply's text was also recorded as an intermediate text entry | `chat entries > a run records its text, thinking and tool calls with its run id, and leaves the final reply as the message` |
| T-0362-M9 | packages/chat/src/views.ts | every fact was its own page item, so a page split a turn's entries from its reply | `chat entries > a page counts messages and keeps a turn's entries with its reply` |
| T-0362-M10 | packages/chat/src/views.ts | a radian chat showed its text and thinking entries | `chat entries > a radian chat shows the tool lines only` |
| T-0362-M11 | packages/chat/src/views.ts | a tool line showed the call's output | `chat entries > the transcript shows done, failed, blocked and denied tool calls, and thinking as an unlabeled quote` |
| T-0362-M12 | packages/chat/src/views.ts | thinking was shown with a label in front of it | `chat entries > the transcript shows done, failed, blocked and denied tool calls, and thinking as an unlabeled quote` |
| T-0362-M13 | packages/chat/src/reply.ts | text and thinking increments with no end were stored as entries | `chat entries > increments with no end are not stored as entries` |
## T-0366 — allow_always

| id | file | mutation | failing test |
|---|---|---|---|
| T-0366-M9 | packages/chat/src/index.ts | the question wait no longer offered `allow_always` | `the reply flow > the question wait offers allow_always and sends either allow answer back to the reply` |
| T-0366-M13 | packages/chat/src/index.ts | the question wait stopped declaring `allow_always` as the late choice a person's question hands over | `the reply flow > the question wait offers allow_always and sends either allow answer back to the reply` |

## T-0362 — rework: the final text after masking

| id | file | mutation | failing test |
|---|---|---|---|
| T-0362-M14 | packages/chat/src/reply.ts | the final text was compared with the entry before masking it, so a secret-bearing reply stayed as an entry too | `chat entries > secret values are masked before a text, thinking, tool or file fact is written` |

## T-0363 — the transcript's after, mark and tail

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M1 | packages/chat/src/views.ts | `after` was ignored, so every read gave the whole page | `chat transcript: after, mark and tail > a read with after returns only what was recorded later, and says so` |
| T-0363-M2 | packages/chat/src/views.ts | a read with `after` gave the mark back unchanged | `chat transcript: after, mark and tail > the mark moves with what was recorded and holds when nothing was` |
| T-0363-M3 | packages/chat/src/views.ts | the thinking being written was left out of the tail | `chat transcript: after, mark and tail > thinking being written is a block quote with no label` |
| T-0363-M4 | packages/chat/src/views.ts | the text being written was left out of the tail | `chat transcript: after, mark and tail > text being written is in the tail and not in the markdown` |
| T-0363-M5 | packages/chat/src/views.ts | the running tool calls were left out of the tail | `chat transcript: after, mark and tail > a tool call that started and did not end is one line with its start` |
| T-0363-M6 | packages/chat/src/views.ts | the tail was read whether or not the run still runs | `chat transcript: after, mark and tail > there is no tail when nothing runs, and none without a log` |
| T-0363-M7 | packages/chat/src/views.ts | text the facts already hold was repeated in the tail | `chat transcript: after, mark and tail > a finished entry is never in both the markdown and the tail` |
| T-0363-M8 | packages/chat/src/views.ts | a tool call the facts already hold as finished was repeated in the tail | `chat transcript: after, mark and tail > a finished entry is never in both the markdown and the tail` |
| T-0363-M9 | packages/chat/src/views.ts | a radian chat's tail showed text and thinking | `chat transcript: after, mark and tail > a radian chat's tail has the tool lines only` |
| T-0363-M10 | packages/chat/src/views.ts | the tail was not masked | `chat transcript: after, mark and tail > a secret is masked in the tail` |
| T-0363-M11 | packages/chat/src/tail.ts | the whole log was read, not its end | `chat transcript: after, mark and tail > reading the tail of a log of 50 000 lines reads a bounded number of bytes` |
| T-0363-M12 | packages/chat/src/reply.ts | the reply step did not record its run, so no log was found | `chat transcript: after, mark and tail > text being written is in the tail and not in the markdown` |
## T-0369 — the new-chat form narrows model and effort by agent

| id | file | mutation | failing test |
|---|---|---|---|
| T-0369-M1 | packages/chat/src/model.ts | a configured model was the default of every agent, not only the one that lists it | `bot:chat per-agent conditionals > one if/then per agent carries its lists and defaults; a bot's model is the default only of the agent that lists it` |
| T-0369-M2 | packages/chat/src/model.ts | an agent that lists nothing still got a `model`/`effort` in its `then` | `bot:chat per-agent conditionals > one if/then per agent carries its lists and defaults; a bot's model is the default only of the agent that lists it` |

## T-0363 — rework 1: a window that starts inside unfinished content

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M13 | packages/chat/src/tail.ts | a window was never widened, so text or thinking that began before it lost its start | `chat transcript: after, mark and tail > a text, thinking or tool call that began before the window is still whole` |
| T-0363-M14 | packages/chat/src/tail.ts | output of a call with no start or end in the window did not widen it, so the running call was dropped | `chat transcript: after, mark and tail > a text, thinking or tool call that began before the window is still whole` |

## T-0363 — rework 3: a quiet point instead of a shape check

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M15 | packages/chat/src/tail.ts | the earlier acceptance rule came back (a reset line and no unpaired output), so a silent call whose start is before the window was dropped | `chat transcript: after, mark and tail > a silent call stays in the tail while a parallel call fills the window` |

## T-0363 — rework 4: no quiet point in a log without message ends

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M16 | packages/chat/src/tail.ts | in a log with no text, thinking or message end, a finished call was taken as the quiet point | `chat transcript: after, mark and tail > in a log with no message ends a finished call does not hide a running one` |

## T-0363 — rework 6: the log is folded incrementally

The window rule (M11 to M16 above) was replaced by a fold that keeps its state and byte offset per log and reads only what was appended; M11, M13, M14, M15 and M16 no longer apply to the code. The bounded-read test keeps its name and now checks the appended bytes.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M17 | packages/chat/src/tail.ts | every read started again from byte 0 | `chat transcript: after, mark and tail > reading the tail of a log of 50 000 lines reads a bounded number of bytes` |
| T-0363-M18 | packages/chat/src/tail.ts | a log shorter than the saved offset kept its old state | `chat transcript: after, mark and tail > a log that was cut short or replaced is read again from its start` |
| T-0363-M19 | packages/chat/src/tail.ts | the partial last line was counted as read, so its second half was lost | `chat transcript: after, mark and tail > a line split across two appends is folded once, whole` |

## T-0363 — rework 7: the partial last line is kept

| id | file | mutation | failing test |
|---|---|---|---|
| T-0363-M20 | packages/chat/src/tail.ts | the saved offset stopped after the last complete line, so a partial line was read again at every poll | `chat transcript: after, mark and tail > a large unfinished line is read once, not at every poll` |

## T-0485 — a failed reply is shown

| id | file | mutation | failing test |
|---|---|---|---|
| T-0485-M1 | packages/chat/src/reply.ts | `recordFailure` appended no entry, so a failed reply left no line | `a failed reply > leaves one line after the person's message, saying what failed and why` |
| T-0485-M2 | packages/chat/src/reply.ts | the failure line did not mask the provider's message with `secretValues` | `a failed reply > masks the provider's message before it enters the chat` |
| T-0485-M3 | packages/chat/src/reply.ts | `recordFailure` skipped no failure already after the last person's message, so a rerun added a second line | `a failed reply > does not gain a second line when the step runs again` |
| T-0485-M4 | packages/chat/src/views.ts | a radian chat hid the failure line with its text and thinking entries | `a failed reply > shows the failure line in a radian chat too` |
| T-0485-M5 | packages/chat/src/reply.ts | a long provider message was not cut, so the failure line could grow without limit | `a failed reply > cuts a long provider message to one line` |
| T-0485-M6 | packages/chat/src/reply.ts | the failure line kept the provider message's internal words (`harness`, `run`, `step`, `flow`, `fact`) | `a failed reply > uses the person's words for the internal names a provider's message carries` |

## T-0491 — chat commands as actions

| id | file | mutation | failing test |
|---|---|---|---|
| T-0491-M1 | packages/chat/src/index.ts | `chat:send` never parsed a command, so every slash line stayed a model message | `commands in chat:send > a known command runs its action, records no model message, and leaves one line` |
| T-0491-M2 | packages/chat/src/command.ts | the clash rule kept the short name for the other plugin instead of `chat` | `commands in chat:send > the chat plugin keeps a clashing short name and another plugin gets its own` |
| T-0491-M3 | packages/chat/src/command.ts | a bare command with `confirm` ran without the `yes` the action asks for | `commands in chat:send > a command that asks to confirm runs only with yes` |
| T-0491-M4 | packages/chat/src/views.ts | command facts were not rendered, so the transcript lost the line | `commands in chat:send > the transcript shows the command line and the outcome` |
| T-0491-M7 | packages/chat/src/command.ts | `chatCommands` kept actions that declared no command, so `/help` listed actions that are not commands | `commands in chat:send > /help lists exactly the commands this chat has` |
| T-0491-M8 | packages/chat/src/command.ts | `argsOf` let the last field take only its own word instead of the rest of the line | `commands in chat:send > more than one argument is positional and the last takes the rest of the line` |
| T-0491-M9 | packages/chat/src/command.ts | a refused or invalid argument was thrown instead of becoming a refusal line, so nothing was recorded | `commands in chat:send > a missing or wrong argument is refused in a line and changes nothing` |
| T-0491-M10 | packages/chat/src/command.ts | `findCommand` fell back to the first command, so an unknown `/xxx` ran an action instead of staying a message | `commands in chat:send > an unknown slash and a slash inside the text are ordinary messages` |
| T-0491-M11 | packages/chat/src/index.ts | a command also recorded a model message and sent its event while a reply was running | `commands in chat:send > a command runs at once while a reply is being written and starts no reply` |
## T-0486 — a reply keeps the step's durations

| id | file | mutation | failing test |
|---|---|---|---|
| T-0486-M6 | packages/chat/src/reply.ts | the reply fact did not keep the step's `timings` with its usage | `chat/reply > the reply fact keeps the step's three durations with the usage` |

## T-0487 — the reply text has no gap at the end

| id | file | mutation | failing test |
|---|---|---|---|
| T-0487-M1 | packages/chat/src/tail.ts | `foldLogTail` dropped finished entries again, so text and a finished call left the tail before their facts were visible | `chat transcript: after, mark and tail > the reply text stays in the tail until its fact is visible, then moves to the markdown` (also the finished tool call test) |
## T-0492 — stopping and retrying a chat reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0492-M1 | packages/chat/src/index.ts | `chat:stop` treated a run that had already ended as the running reply | `chat:stop and chat:retry > stop with no reply running says so and changes nothing` |
| T-0492-M2 | packages/chat/src/index.ts | `chat:retry` answered again after a normal reply instead of refusing | `chat:stop and chat:retry > retry refuses after a normal reply and starts nothing` |
| T-0492-M3 | packages/chat/src/model.ts | the last reply outcome read a failure entry as no reply outcome | `chat:stop and chat:retry > retry after a failure answers again on the same session, and keeps the failed attempt` |
| T-0492-M4 | packages/chat/src/views.ts | a stopped half reply was shown without the stopped mark | `chat:stop and chat:retry > stop during text keeps the half-written reply, marked stopped, and says what happens to later messages` |
| T-0492-M5 | packages/chat/src/index.ts | a retry right after a stop waited for the stopped entry instead of following the successful stop line | `chat:stop and chat:retry > retry after a stop answers again on the same session, keeps the stopped reply, and a rerun adds no entry` |
| T-0492-M6 | packages/chat/src/index.ts | `chat:stop` asked the run control to cancel a run id that was not the chat's latest | `chat:stop and chat:retry > stop during text keeps the half-written reply, marked stopped, and says what happens to later messages` |

| T-0485-M6 | packages/chat/src/reply.ts | the failure line kept the provider message's internal word `harness` instead of the person's `agent` | `a failed reply > uses the person's words for the internal names a provider's message carries` |

## T-0504 — a rerun's failure and the tail's kept entries

| id | file | mutation | failing test |
|---|---|---|---|
| T-0504-M1 | packages/chat/src/reply.ts | `recordFailure` compared the failure text again, so a rerun with another message added a second line | `a failed reply > does not gain a second line when the step runs again` |
| T-0504-M2 | packages/chat/src/reply.ts | `plainWords` rewrote `run` in "run out of quota" to `reply`, garbling the provider's message | `a failed reply > uses the person's words for the internal names a provider's message carries` |
| T-0504-M3 | packages/chat/src/tail.ts | `foldLogTail` kept a finished entry its facts already held, so a long run kept every entry | `chat transcript: after, mark and tail > a finished entry the facts already hold leaves the saved fold` |

## T-0493 — `/status`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0493-M1 | packages/chat/src/index.ts | `chat:status` was not declared as an action, so `/status` stayed an ordinary message | `chat:status > shows each line: agent, model, effort, reply, waiting, session usage and the last reply` |
| T-0493-M2 | packages/chat/src/index.ts | an unknown cost was shown as `$0.00` instead of `unknown` | `chat:status > an unknown cost is said to be unknown, never shown as zero` |
| T-0493-M3 | packages/chat/src/model.ts | `writingReply` always returned undefined, so status said it was not writing | `chat:status > works while a reply is being written and says since when and how many wait` |
| T-0493-M4 | packages/chat/src/reply.ts | the chat did not keep the tokens its replies used, so the session's token usage was unknown | `chat:status > shows each line: agent, model, effort, reply, waiting, session usage and the last reply` |
| T-0493-M5 | packages/chat/src/model.ts | the last reply's stored timings were not turned into a time to first output | `chat:status > shows each line: agent, model, effort, reply, waiting, session usage and the last reply` |

## T-0496 — a message during a reply is interjected

| id | file | mutation | failing test |
|---|---|---|---|
| T-0496-M1 | packages/chat/src/reply.ts | the reply tested the mid-run capability backwards, so it passed no inbox | `a message that arrives while a chat reply is being written > during text it is delivered once, marked answered by that reply and not answered again`, `a message that arrives while a chat reply is being written > during a tool call it is delivered once, after the call, and not answered again` |
| T-0496-M2 | packages/chat/src/reply.ts | the reply did not name the messages it took mid-run in `replyTo`, so a next round answered them again | `a message that arrives while a chat reply is being written > during text it is delivered once, marked answered by that reply and not answered again`, `a message that arrives while a chat reply is being written > during a tool call it is delivered once, after the call, and not answered again` |
| T-0496-M3 | packages/chat/src/reply.ts | the inbox counted a message as taken before the harness listened, so a message the worker never got was marked answered | `a message that arrives while a chat reply is being written > a message the worker does not take before the reply ends waits for the next round` |

## T-0506 — chat command follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0506-M1 | packages/chat/src/command.ts | `parseCommand` stopped matching a message with leading whitespace before the slash | `commands in chat:send > leading whitespace before the slash still starts a command` |
| T-0506-M2 | packages/chat/src/command.ts | `/help` kept listing commands whose `when` does not hold now | `commands in chat:send > /help leaves out a command that is unavailable now` |
| T-0506-M3 | packages/chat/src/command.ts | number and integer arguments stayed text instead of being coerced | `commands in chat:send > number, integer and boolean arguments are positional and coerced` |
| T-0506-M4 | packages/chat/src/index.ts | a successful stop recorded no `chat.stop` fact, so a retry right after it found no stopped attempt | `chat:stop and chat:retry > retry after a stop answers again on the same session, keeps the stopped reply, and a rerun adds no entry` |
| T-0506-M5 | packages/chat/src/reply.ts | a reply that reported no cost was not counted as missing, so a mixed session showed a whole total | `chat:status > a session that mixes reported and unreported usage says the totals are partial` |
| T-0506-M6 | packages/chat/src/index.ts | `/status` ignored the run control saying the latest run had ended | `chat:status > a run a crash left without an ending entry is not called writing` |
| T-0506-M7 | packages/chat/src/reply.ts | the inbox counted a message as taken even when the harness said it could no longer take it | `a message that arrives while a chat reply is being written > a message the worker says it can no longer take waits for the next round` |
| T-0506-M8 | packages/chat/src/reply.ts | an attempt that failed or stopped did not record the mid-run messages it took as answered | `a message that arrives while a chat reply is being written > a message delivered before a failure is answered, so the next round does not repeat it` |

## T-0507 — the read-only worktree question offers Always allow

| id | file | mutation | failing test |
|---|---|---|---|
| T-0507-M4 | packages/chat/src/reply.ts | `Always allow` did not write the exact call and working directory to the user layer | `a read-only chat > Always allow writes the exact command and cwd, and the same command is not asked again` |
| T-0507-M5 | packages/chat/src/reply.ts | the read-only asker no longer read the user layer, so an always-allowed call asked again | `a read-only chat > Always allow writes the exact command and cwd, and the same command is not asked again` |
| T-0507-M6 | packages/chat/src/reply.ts | the worktree question kept the old `yes`/`no` instead of the approved words and the worktree offer | `a read-only chat > the question offers the approved words in order, then the worktree offer` |
| T-0507-M8 | packages/chat/src/reply.ts | `Deny` was read as an approving answer instead of a refusal | `a read-only chat > Deny refuses the call as no did, writes nothing, and opens no worktree` |

## T-0508 — a worktree yes ends the asking reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0508-M2 | packages/chat/src/reply.ts | a worktree yes returned a refusal and let the asking reply go on read-only | `a read-only chat > a yes ends the asking reply, leaves the message unanswered and sends the worktree event once` |
| T-0508-M3 | packages/chat/src/reply.ts | a late worktree yes passed through to the harness and started another reply | `a read-only chat > a late yes opens the worktree without starting another reply` |
| T-0508-M6 | packages/chat/src/views.ts | the worktree entry was drawn as the agent's own words instead of the one line saying the chat moved | `chat entries > the worktree line is shown as itself, not as the agent's words` |

## T-0509 — late permission answers and a stopped worktree yes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0509-M2 | packages/chat/src/reply.ts | a late `Allow once` added no one-time permission to the run's access profile | `a read-only chat > Allow once answered after the wait lets this run's call through and writes nothing` |
| T-0509-M3 | packages/chat/src/reply.ts | a late `Always allow` wrote nothing to the user layer | `a read-only chat > Always allow answered after the wait writes the user layer and lets this run's call through` |
| T-0509-M4 | packages/chat/src/reply.ts | a worktree yes no longer stopped the harness, so one that swallowed the stop could run more calls | `a read-only chat > a yes stops the agent at once even when the harness swallows the stop` |
| T-0509-M5 | packages/chat/src/reply.ts | the normal worktree event key carried the run id and did not match the key the catch path emits | `a read-only chat > a yes stops the agent at once even when the harness swallows the stop` |

## T-0511 — a first reply waits for the model list

| id | file | mutation | failing test |
|---|---|---|---|
| T-0511-M7 | packages/chat/src/reply.ts | a chat with a named model checked the old synchronous list instead of waiting for the first refresh | `the reply and the model > a first reply with a named model waits for the list, then passes by it` |

## T-0513 — a repository chat starts with its agent files

| id | file | mutation | failing test |
|---|---|---|---|
| T-0513-M6 | packages/chat/src/reply.ts | the first prompt left the starting text out | `a repository chat's starting text > goes before the first message, and not again in that session` |
| T-0513-M7 | packages/chat/src/reply.ts | a chat that moved working directory got no new place and kept the old text | `a repository chat's starting text > after the chat moves to its worktree, the next message gets the place alone, once` |
| T-0513-M8 | packages/chat/src/reply.ts | the starting text was put before every message, not only the first | `a repository chat's starting text > goes before the first message, and not again in that session` |

## T-0514 — a reply in progress says what it is doing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0514-M1 | packages/chat/src/views.ts | Thinking was always answered as Starting | `a reply's status > Starting starts at the first unanswered message and lasts until the ready line` |
| T-0514-M2 | packages/chat/src/tail.ts | the log's ready line was ignored, so the status stayed Starting | `a reply's status > Starting starts at the first unanswered message and lasts until the ready line` |
| T-0514-M3 | packages/chat/src/views.ts | the newest open call was named instead of the oldest | `a reply's status > Running names the oldest call still going, since when it started` |
| T-0514-M4 | packages/chat/src/views.ts | a failure no longer ended the status | `a reply's status > there is no status after a failure` |
| T-0514-M5 | packages/chat/src/views.ts | an old assistant message without `replyTo` no longer answered the message before it, so an idle snapshot said Starting | `a reply's status > an old assistant message with no replyTo answers the message before it` |

## T-0515 — a chat's worker is kept between replies

| id | file | mutation | failing test |
|---|---|---|---|
| T-0515-M7 | packages/chat/src/index.ts | closing a chat left its kept worker running | `closing a chat ends its kept worker` |
| T-0515-M9 | packages/chat/src/reply.ts | a pi reply no longer passed `keepWorker`, so its next message started a new worker | `a killed kept worker gives the next chat message a normal reply` |

## T-0516 — a chat's claude worker is kept

| id | file | mutation | failing test |
|---|---|---|---|
| T-0516-M6 | packages/chat/src/reply.ts | a claude reply no longer passed `keepWorker`, so its next message started a new worker | `a claude chat keeps its worker between replies and closes it with the chat` |

## T-0517 — a bot uses the owner's own agent settings

| id | file | mutation | failing test |
|---|---|---|---|
| T-0517-M7 | packages/chat/src/reply.ts | the reply did not hand the bot's own-settings switch to the agent step | `a reply reads the bot again > the own-settings switch is off by default and reaches the agent when on` |

## T-0521 — a failed chat reply does not poison the next one

| id | file | mutation | failing test |
|---|---|---|---|
| T-0521-M1 | packages/chat/src/model.ts | the unanswered messages were joined with a blank line again, not as separate blocks | `a failed reply > the C-0021 history answers a new message after two empty failures` |
| T-0521-M2 | packages/chat/src/reply.ts | an empty failure was marked taken only on the third in a row | `a failed reply > two empty failures in a row stop the oldest message from being sent a third time` |
| T-0521-M3 | packages/chat/src/reply.ts | an empty reply with no usage still read `the agent gave no reply` | `a failed reply > an empty result that called no model says so, with the agent's own reason` |

## T-0523 — the worktree question's answers say what they are

| id | file | mutation | failing test |
|---|---|---|---|
| T-0523-M1 | packages/chat/src/reply.ts | the worktree question was asked without its `choiceInfo` | `a read-only chat > a question about writing a file names the path and says it is a write` |

## T-0525 — chat access levels

| id | file | mutation | failing test |
|---|---|---|---|
| T-0525-M5 | packages/chat/src/index.ts | `chat:access` recorded the fact but left the chat's level unchanged | `chat:access > the next reply uses the changed level, and the history says who changed it and to what` |
| T-0525-M6 | packages/chat/src/reply.ts | the reply handed the harness the chat's profile without its level | `chat:access > the next reply uses the changed level, and the history says who changed it and to what` |
| T-0525-M7 | packages/chat/src/reply.ts | an agent that declares no level was called instead of refusing the reply | `a chat whose agent cannot carry the level > the reply is refused at its start, names the level, and the agent is never called` |
| T-0525-M8 | packages/chat/src/views.ts | the row never showed a level that differed from the starting one | `chat:access > the row leaves the starting level out and shows a choice` |

## T-0526 — a level change asks the owning plugin first

| id | file | mutation | failing test |
|---|---|---|---|
| T-0526-M3 | packages/chat/src/index.ts | `chat:access` no longer ran the chat's `accessAction` before it recorded the level | `a repository chat's access level > /access edits opens work/chat-<id>, moves the chat there, and a write passes without a question` (and `/access full does the same`) |
| T-0526-M4 | packages/chat/src/index.ts | `chat:access` recorded the level before the `accessAction` could refuse it | `a repository chat's access level > a worktree that cannot be opened leaves the level unchanged and says why` |

## T-0529 — a chat shows how full the context is

| id | file | mutation | failing test |
|---|---|---|---|
| T-0529-M6 | packages/chat/src/reply.ts | the reply ignored the model list's context window | `a chat's context usage > the reply records the last call's context and the model's window, and the view shows both` |
| T-0529-M7 | packages/chat/src/model.ts | the view kept the previous session's context after a new session began | `a chat's context usage > a new session clears the view until the next reply` |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M5 | packages/chat/src/index.ts | `chat:model` left out the descriptions of the models it offers | `chat:model > the argument carries what the agent knows about each model` |

## T-0531 — a chat's skills as `/name`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0531-M1 | packages/chat/src/views.ts | the chat view returned no skills, so a client got the commands but not the skills in the same request | `a chat's skills > a bot chat lists its bot's skills with their descriptions, in a stable order` |
| T-0531-M2 | packages/chat/src/skills.ts | `skillMessage` expanded the skill for every harness, including one that declares `loadsSkills` | ``a chat's skills > a harness that loads skills itself gets `/name rest` unchanged`` |
| T-0531-M3 | packages/chat/src/skills.ts | the skill's body was left out of the message for a harness that does not load skills | `a chat's skills > a harness that does not load skills gets the skill body and then the rest` |
| T-0531-M4 | packages/chat/src/index.ts | `chat:send` no longer looked for an operad command first, so a skill named like one answered instead | `a chat's skills > an operad command of the same name wins, so the skill does not shadow it` |
| T-0531-M5 | packages/chat/src/command.ts | `/help` listed the commands but no skills after them | ``a chat's skills > `/help` lists the skills after the commands, marked as skills`` |

## T-0536 — the value a chat action offers as current

| id | file | mutation | failing test |
|---|---|---|---|
| T-0536-M1 | packages/chat/src/index.ts | `chat:effort` left out the current effort | `the value a chat action offers as current > a pi chat with no effort offers pi's own defaultThinkingLevel` |
| T-0536-M2 | packages/chat/src/index.ts | `chat:model` left out the current model | `the value a chat action offers as current > a chat with no model offers the configured model` |

## T-0540 — a chat follows its agent's live default effort

| id | file | mutation | failing test |
|---|---|---|---|
| T-0540-M1 | packages/chat/src/model.ts | `effectiveEffort` preferred the stored default over the agent's live one | `the value a chat action offers as current > a chat made when the agent's default was medium offers the default it declares now` (and `chat:status > shows the agent's live default, and the stored one only when it declares none`) |

## T-0541 — an effort equal to its stored default is inherited

| id | file | mutation | failing test |
|---|---|---|---|
| T-0541-M1 | packages/chat/src/model.ts | `chosenEffort` returned any stored effort, so one equal to its stored default was treated as a choice | `the value a chat action offers as current > an effort equal to the stored default is inherited, and one that differs is offered` (and `chat:status > shows the live default for an inherited effort, a choice, and the stored default only when none is declared`) |

## T-0546 — a plugin-written message names its own event source

| id | file | mutation | failing test |
|---|---|---|---|
| T-0546-M1 | packages/chat/src/index.ts | `sendMessage` ignored the source its caller named, so a scheduled message became `other` | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` (packages/bot/test/schedule.test.ts) |

## T-0553 — scheduled gaps from the desktop and iOS reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0553-M1 | packages/chat/src/views.ts | a chat row dropped the scheduled origin it was given | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` (packages/bot/test/schedule.test.ts) |
| T-0553-M2 | packages/chat/src/model.ts | `createChat` dropped the scheduled origin it was given | `scheduled prompts > an entry fires on time, opens a new chat under the bot with its prompt, and the reply's notification carries a summary` (packages/bot/test/schedule.test.ts) |

## T-0558 — a chat's access level is live

| id | file | mutation | failing test |
|---|---|---|---|
| T-0558-M2 | packages/chat/src/index.ts | `chat:access` no longer wrote the live-level file | `chat:access > a change updates the live file a running reply reads, keeping its base profile` |
| T-0558-M3 | packages/chat/src/reply.ts | `levelRecheck` returned no check, so an open question was not checked again | `chat:access > a question open when the level rises is checked again under the new level` |
| T-0558-M8 | packages/chat/src/reply.ts | `levelRecheck` compared the new level with the reply's start level instead of the level the question was opened under | `chat:access > a question opened after a lowering is lifted when the level returns to the reply's start` |
| T-0558-M9 | packages/chat/src/reply.ts | `withLevelFileDeny` left the chat directory out of `denyPaths`, so an agent could write its own live level file | `chat:access > every level denies its own live level file to write, edit and a bash redirect` |

## T-0560 — follow-ups for the live access level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0560-M1 | packages/chat/src/reply.ts | `levelRecheck` lifted a question when the new level still asked about it | `chat:access > a question opened after a lowering stays open when the new level still asks` |
| T-0560-M2 | packages/chat/src/index.ts | `chat:access` said the next reply would use the level, not that replies follow it | `chat:access > the next reply uses the changed level, and the history says who changed it and to what` |

## T-0565 — a message sent during a reply is in time order

| id | file | mutation | failing test |
|---|---|---|---|
| T-0565-M1 | packages/chat/src/views.ts | `turnFacts` no longer ordered a turn by its items' times | `the transcript places a message sent during a reply by its time > stored: the reply's items before the message stay above it, and those after stay below it` |
| T-0565-M2 | packages/chat/src/views.ts | the live section did not stop finished content before a message it was holding in the tail | `the transcript places a message sent during a reply by its time > live: the tail puts the message among the reply's lines, and the stored read after the run keeps that order` |
| T-0565-M3 | packages/chat/src/reply.ts | a text entry was recorded without the time its log line carried | `the transcript places a message sent during a reply by its time > stored: the reply's items before the message stay above it, and those after stay below it` |
| T-0565-M4 | packages/chat/src/views.ts | `runChunks` fell back to the older chunks, so a mid-run message stayed in its own chunk above the whole reply | `the transcript places a message sent during a reply by its time > stored: the reply's items before the message stay above it, and those after stay below it` |

## T-0566 — a message the run did not take stays out of its reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0566-M1 | packages/chat/src/views.ts | `runChunks` kept a message the reply did not name in the reply's items | `the transcript places a message sent during a reply by its time > stored: a message the run did not take stays out of the reply's items and waits below it` |

## T-0567 — running and intermediate text keep their lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0567-M1 | packages/chat/src/views.ts | the live tail flattened the text being written again | `chat transcript: after, mark and tail > text being written keeps its lines and their Markdown` |
| T-0567-M2 | packages/chat/src/views.ts | `entryMarkdown` flattened a stored intermediate text entry again | `chat entries > stored intermediate text and thinking keep their lines and Markdown` |

## T-0568 — a reply interrupted by a crash or restart

| id | file | mutation | failing test |
|---|---|---|---|
| T-0568-M1 | packages/chat/src/reply.ts | the recovered reply no longer read the agent's log, so it kept none of the entries the live view had | `a reply interrupted by a crash or restart > keeps the items it finished and a stopped line, and /retry continues the chat` |
| T-0568-M2 | packages/chat/src/reply.ts | the recovered reply recorded no line saying it stopped | `a reply interrupted by a crash or restart > keeps the items it finished and a stopped line, and /retry continues the chat` |
| T-0568-M3 | packages/chat/src/index.ts | `chat:retry` refused a stopped attempt, so it refused a reply a crash interrupted | `a reply interrupted by a crash or restart > keeps the items it finished and a stopped line, and /retry continues the chat` |
| T-0568-M4 | packages/chat/src/reply.ts | the keep step added its stopped line after a reply step that had already returned interrupted | `a reply interrupted by a crash or restart > a step that returns interrupted keeps its one stopped line` |
| T-0568-M5 | packages/chat/src/reply.ts | the keep step marked a reply already recorded for a run that owed no message | `a reply interrupted by a crash or restart > a reply already recorded and owing no message is not marked interrupted` |
| T-0568-M6 | packages/chat/src/views.ts | the interrupted line was drawn as the agent's own words instead of one line of its own | `a reply interrupted by a crash or restart > keeps the items it finished and a stopped line, and /retry continues the chat` |
| T-0568-M7 | packages/chat/src/model.ts | `entryOfFact` dropped the interrupted flag, so the stopped line lost its own shape | `a reply interrupted by a crash or restart > keeps the items it finished and a stopped line, and /retry continues the chat` |
| T-0568-M8 | packages/chat/src/reply.ts | the keep step skipped every run with an assistant message, so an interrupted second round kept nothing | `a reply interrupted by a crash or restart > keeps the second round when an earlier round already recorded a reply` |
| T-0568-M9 | packages/chat/src/reply.ts | the recovered log recorded the earlier round's entries again | `a reply interrupted by a crash or restart > keeps the second round when an earlier round already recorded a reply` |

## T-0570 — a running reply is pushed over the event stream

| id | file | mutation | failing test |
|---|---|---|---|
| T-0570-M1 | packages/chat/src/views.ts | `livePush` left the `tail` out of the pushed part | `the chat's live push > the text being written is the same tail the section shows` |
| T-0570-M2 | packages/chat/src/views.ts | `livePush` flattened the pushed tail onto one line, so thinking lost its quote lines | `the chat's live push > thinking being written is a block quote` |
| T-0570-M3 | packages/chat/src/views.ts | `toolMarkdown` dropped a finished tool call's duration from the pushed tail | `the chat's live push > a tool call ending replaces its start with how long it took` |

## T-0570 rework — the pushed tail

| id | file | mutation | failing test |
|---|---|---|---|
| T-0570-M4 | packages/chat/src/views.ts | `tailPush` left the `tail` out of the pushed part | `the chat's pushed tail > the text being written is the same tail the section shows` |
| T-0570-M5 | packages/chat/src/views.ts | `tailPush` flattened the pushed tail onto one line, so thinking lost its quote lines | `the chat's pushed tail > thinking being written is a block quote` |
| T-0570-M6 | packages/chat/src/views.ts | `toolMarkdown` dropped a finished tool call's duration from the pushed tail | `the chat's pushed tail > a tool call ending replaces its start with how long it took` |
## T-0569 — a form question is never the worktree question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0569-M10 | packages/chat/src/reply.ts | `isWriteQuestion` and `questionedCall` did not recognise a form, so a form whose text reads like a write question became the worktree question | `a form a chat's agent asks > it is never turned into the worktree question, and its answers reach the harness` |

## T-0574 — a retry is a live transcript item

| id | file | mutation | failing test |
|---|---|---|---|
| T-0574-M1 | packages/chat/src/views.ts | the live transcript dropped the `retry` item | `chat transcript: after, mark and tail > a retry is a live item with the time of its next attempt` |
| T-0574-M2 | packages/chat/src/views.ts | the live tail left out the retry line | `chat transcript: after, mark and tail > a retry is a live item with the time of its next attempt` |
| T-0574-M3 | packages/chat/src/reply.ts | a `pi` reply did not ask the worker for its retry | `chat/reply > a pi chat asks for pi's retry; another agent is not asked` |

## T-0572 — a chat's queued messages

| id | file | mutation | failing test |
|---|---|---|---|
| T-0572-M1 | packages/chat/src/model.ts | `takenIds` ignored `chat.taken`, so a run's first message stayed queued and could still be changed | `a chat's queued messages > the row and the transcript say what is queued, and a run's first message stops being queued` |
| T-0572-M2 | packages/chat/src/model.ts | `applyMessageChanges` kept a withdrawn message, so it stayed in the chat's messages | `a chat's queued messages > withdrawing a queued message removes it from the transcript, leaves a history entry, and sends nothing to the agent` |
| T-0572-M3 | packages/chat/src/index.ts | `chat:edit` recorded the old text instead of the new one | `a chat's queued messages > changing a queued message's text keeps its attachments, and the agent gets the new text` |
| T-0572-M4 | packages/chat/src/index.ts | the queued-message check no longer refused a message a run had taken | `a chat's queued messages > a message a run has taken cannot be withdrawn or changed` |
| T-0572-M5 | packages/chat/src/reply.ts | the inbox handed a message without recording the take, so an action could still withdraw it | `a chat's queued messages > a take and a withdraw of the same message never both happen: the take wins when it starts first` |
| T-0572-M6 | packages/chat/src/index.ts | `chat:send` no longer wrote the new queue to the chat object, so the row showed none | `a chat's queued messages > the row and the transcript say what is queued, and a run's first message stops being queued` |
| T-0572-M7 | packages/chat/src/views.ts | the row carried `data.queued` without `data.queuedCount` | `a chat's queued messages > the row and the transcript say what is queued, and a run's first message stops being queued` |
## T-0575 — `chat:retry` is offered only when it would answer

| id | file | mutation | failing test |
|---|---|---|---|
| T-0575-M4 | packages/chat/src/index.ts | `chat:retry` was offered on every open chat again, instead of only when it would start a reply | `chat:retry is offered only when it would start a reply > a finished reply does not offer it, and says why` |
| T-0575-M5 | packages/chat/src/index.ts | `retryCheck` did not check whether a reply is being written | `chat:retry is offered only when it would start a reply > a reply being written does not offer it, even after a failed attempt` |
| T-0575-M6 | packages/chat/src/index.ts | `retryCheck` ignored the stop fact that is recorded before the stopped half reply | `chat:retry is offered only when it would start a reply > a stop offers it at once, before the stopped half reply enters the record` |
| T-0575-M7 | packages/chat/src/index.ts | `run` no longer checked the rule again, so a reply that started after the offer was retried anyway | `chat:retry is offered only when it would start a reply > the run checks the rule again when a reply started after the offer` |

## T-0571 — a reply's structured form beside its Markdown

| id | file | mutation | failing test |
|---|---|---|---|
| T-0571-M1 | packages/chat/src/views.ts | `replyBlocks` left the answer out of a finished reply | `a reply's structured form > live: the input and the process are there, and the stored read adds the answer and the reply's duration` |
| T-0571-M2 | packages/chat/src/views.ts | `addCategory` put every tool in `other` | `a reply's structured form > a failed tool keeps its name, input, duration and failure, and a long output keeps its first lines, count and file` |
| T-0571-M3 | packages/chat/src/views.ts | `replyItemOfEntry` set `failed` false for a failed tool | `a reply's structured form > a failed tool keeps its name, input, duration and failure, and a long output keeps its first lines, count and file` |
| T-0571-M4 | packages/chat/src/views.ts | `processOf` did not close a group at a message the reply took mid-run | `a reply's structured form > a reply with a mid-run message keeps both in time order and splits its process there` |
| T-0571-M6 | packages/chat/src/views.ts | `load` left the live log's process items out of the reply data | `a reply's structured form > live: the input and the process are there, and the stored read adds the answer and the reply's duration` |
| T-0571-M7 | packages/chat/src/views.ts | `messageFrom` dropped a reply's timings, so a finished reply had no duration | `a reply's structured form > live: the input and the process are there, and the stored read adds the answer and the reply's duration` |

## T-0571 rework — a reply's window and the size cap

| id | file | mutation | failing test |
|---|---|---|---|
| T-0571-M8 | packages/chat/src/views.ts | a page read carried every reply instead of the replies on that page | `a reply's structured form > many replies: a page carries the replies on it, and an after read only what finished since its mark` |
| T-0571-M9 | packages/chat/src/views.ts | a read with `after` carried every finished reply instead of the ones finished since the mark | `a reply's structured form > many replies: a page carries the replies on it, and an after read only what finished since its mark` |
| T-0571-M10 | packages/chat/src/views.ts | `replyData` left the tool output text in place, so the replies went over the cap | `a reply's structured form > many replies: the cap cuts tool output text before it cuts the Markdown, keeping its lines` |
| T-0571-M11 | packages/chat/src/views.ts | a `full` read cut the tool output text as a capped read did | `a reply's structured form > many replies: the cap cuts tool output text before it cuts the Markdown, keeping its lines` |
| T-0571-M12 | packages/chat/src/views.ts | `tailPush` left the running reply's data out of the pushed part | `the chat's pushed tail > the running reply is structured in the push` |
| T-0571-M15 | packages/chat/src/views.ts | a read with `after` left the one still-running reply out of its data | `a reply's structured form > live: the input and the process are there, and the stored read adds the answer and the reply's duration` |

## T-0576 — chat friction follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0576-M1 | packages/chat/src/views.ts | a retry with no `receivedAt` fell back to the log's last stamped line, so `until` moved on every read | `chat transcript: after, mark and tail > a retry with no time of its own is left out of the retry item and the tail alike` |
| T-0576-M2 | packages/chat/src/views.ts | `replyData` blanked tool output but left thinking, text, input and answer text whole, so a reply whose output was empty could still go over the cap | `a reply's structured form > the cap shortens the thinking, text and answer of a reply too` and `the chat's pushed tail > the pushed running reply's data stays under the cap` |
| T-0576-M3 | packages/chat/src/model.ts | `entryOfFact` dropped a stored tool entry that had no call id or name instead of showing it as a tool | `a reply's structured form > a stored tool entry without a call id or name stays as a tool` |
| T-0576-M4 | packages/chat/src/views.ts | a page or `after` read built every reply, or lost the answer before its window, so the window's first reply carried replies it did not answer or lost its own input | `a reply's structured form > many replies: a page's first reply keeps its own input, and an after read starts at its mark` |

The T-0570 rows earlier in this file name `livePush`, which is now `tailPush`;
their current tests are `the chat's pushed tail > the text being written is the
same tail the section shows`, `... > thinking being written is a block quote`
and `... > a tool call ending replaces its start with how long it took`. Rows
are append-only, so the old lines stay as history.

## T-0577 — a tool output's server address

| id | file | mutation | failing test |
|---|---|---|---|
| T-0577-M1 | packages/chat/src/views.ts | `replyOutput` left `url` out, so a client got no address for the whole output | `a tool's whole output carries the server address that serves it, and no local path` |
| T-0577-M2 | packages/chat/src/views.ts | the chat's `file` check allowed every path instead of only the files its facts name | `the attachment route refuses a file the chat does not name, and one outside the chat` |

## T-0585 — the step a chat's refresh data names after a reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0585-M9 | packages/chat/src/reply.ts | `runAfterStep` returned for every named step instead of running it | `the step a chat's refresh data names after a reply > runs once after the reply, with the chat` |

## T-0585 rework 1 — the after step of a stopped run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0585-M10 | packages/chat/src/reply.ts | `keepInterrupted` no longer ran the after step for a stopped or interrupted run | `the step a chat's refresh data names after a reply > runs after a stopped or interrupted reply, for the run the keep step finishes` |

## T-0586 — the memory notes on a bot chat's message

| id | file | mutation | failing test |
|---|---|---|---|
| T-0586-M1 | packages/chat/src/notes.ts | `notesToAttach` returned no note for a new session | `the notes on a bot chat's message > a new session's first message carries the whole index and instructions` |
| T-0586-M2 | packages/chat/src/notes.ts | the hash comparison was reversed, so an unchanged note went again and a changed one did not | `the notes on a bot chat's message > a file changed elsewhere is sent whole on the next message, once` |
| T-0586-M3 | packages/chat/src/reply.ts | the hashes were taken from the text read before the run, so a change the run wrote was sent back | `the notes on a bot chat's message > a change this chat's run wrote is not sent back` |
| T-0586-M4 | packages/chat/src/reply.ts | compaction was only the agent's flag, not a smaller context, so nothing went again after a compaction | `the notes on a bot chat's message > the first message after a compaction carries the whole notes again` |
| T-0586-M5 | packages/chat/src/notes.ts | a note with a limit was never cut and carried no cut line | `the notes on a bot chat's message > the index is cut at its limit with a line saying so, and a change past the cut still resends it` |
| T-0586-M6 | packages/chat/src/reply.ts | the stored hashes were merged with the old ones, so a file the refresh step no longer names stayed | `the notes on a bot chat's message > the stored hashes cover the files the refresh step names now, and no others` |
| T-0586-M10 | packages/chat/src/notes.ts | every file changed during the run kept its hash after the run, so a change another chat wrote during the reply was taken as seen | `the notes on a bot chat's message > a change another chat wrote during the reply is sent on the next message` |
| T-0586-M11 | packages/chat/src/notes.ts | no tool name counted as a write, so a change the run reported writing was sent back | `the notes on a bot chat's message > a change this chat's run wrote is not sent back` |

## T-0590 — memory v1 follow-ups, shell writes and one after step per run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0590-M26 | packages/chat/src/notes.ts | a shell command that wrote a note was not counted as this run's write | `the notes on a bot chat's message > a note written through a shell command is not sent back either` |
| T-0590-M27 | packages/chat/src/reply.ts | `runAfterStep` ran after every round, including one that ended `more` | `the step a chat's refresh data names after a reply > runs once for a run that takes more than one round, not once per round` |
| T-0590-M28 | packages/chat/src/reply.ts | compaction ignored the agent's `data.compacted` flag | `the notes on a bot chat's message > the agent's own compaction flag brings the whole notes back` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M7 | packages/chat/src/views.ts | a tool call's duration added a second | `chat entries > the transcript shows done, failed, blocked and denied tool calls, and thinking as an unlabeled quote` |
| T-0635-M14 | packages/chat/src/index.ts | a reply's first output added a second, so `1s` read `2s` | `chat:status > shows each line: agent, model, effort, reply, waiting, session usage and the last reply` |

## T-0617 — one read per live push and reply round

| id | file | mutation | failing test |
|---|---|---|---|
| T-0617-M1 | packages/chat/src/views.ts | the live tail refreshed its bot instead of reading the stored one | `what reading a chat costs > one live push scans the facts once and does not refresh the bot` |
| T-0617-M2 | packages/chat/src/model.ts | `readChat` scanned the chat twice | `what reading a chat costs > one live push scans the facts once and does not refresh the bot` |
| T-0617-M3 | packages/chat/src/reply.ts | the reply's first read scanned the chat again for its facts | `what reading a chat costs > one reply round scans the chat a bounded number of times` |
| T-0617-M4 | packages/chat/src/reply.ts | `secretValues` read the names and each value again instead of the one `values()` | `what reading a chat costs > one live push scans the facts once and does not refresh the bot` |
| T-0617-M5 | packages/chat/src/queue.ts | the queue sync did not leave out the messages the take had just recorded | `a chat's queued messages > the row and the transcript say what is queued, and a run's first message stops being queued` |

## T-0644 — a withdrawal is the person's message's

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | packages/chat/src/model.ts | a withdrawal removed a message of any role, including an answer | `a withdrawal removes a person's message but never an answer` |

## T-0682 — a failed reply run leaves its failure, and retry tells a live run from one that ended

| id | file | mutation | failing test |
|---|---|---|---|
| T-0682-M1 | packages/chat/src/reply.ts | `recordFailure` skipped a run's own failure whenever any earlier failure existed, so a retried run that failed again left no entry | `a failed reply > a retried run that fails again records its own failure and is not called writing` |
| T-0682-M2 | packages/chat/src/index.ts | `retryCheck` asked the facts alone, so a run the host said had ended still refused with `writing` | `chat:retry is offered only when it would start a reply > a run the host says has ended does not keep a failed attempt from being retried` |
| T-0701-M3 | packages/chat/src/index.ts | `/access` naming the level the chat already follows did not record a choice | `a bot's accessLevel setting > naming the level a chat already follows is a choice too` |
| T-0701-M4 | packages/chat/src/reply.ts | a chat that chose no level did not follow the bot's changed setting at its next reply | `a bot's accessLevel setting > a chat with no choice moves when the setting changes` |
| T-0717-M4 | packages/chat/src/reply.ts | the reply ignored `worktreeOffer: false` and turned a write question of a chat working in its main clone into the worktree question | `the worktree question > a chat that works in its main clone is asked the plain question, with no worktree offer` |

## T-0743 — an agent that cannot carry a chat's level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0743-M4 | packages/chat/src/index.ts | `access` accepted a level the chat's agent cannot carry | `a chat whose agent cannot carry the level` / `changing the level of a chat whose agent cannot carry it > is refused when asked, naming the levels the agent carries, and the chat is unchanged` |

## T-0745 — a chat that moved to its worktree, and a message's instruction

| id | file | mutation | failing test |
|---|---|---|---|
| T-0745-M3 | packages/chat/src/reply.ts | a write question asked after the chat moved to its worktree was still put to the person as the read-only question | `a read-only chat > a question asked after the chat moved to its worktree is not put to the person as read-only` |
| T-0745-M4 | packages/chat/src/reply.ts | a reply did not end when a level change moved its chat to the worktree while a question was open | `a read-only chat > a chat that moves to its worktree while a question is open ends the reply, and the question is not asked again as read-only` |
| T-0745-M5 | packages/chat/src/model.ts | the prompt left out a message's instruction, so the agent never got the quiet-ending line | `scheduled prompts > the next firing carries the last few results of the same entry, each cut short` (packages/bot) |

## T-0758 — the newest reply stays whole when the transcript data is over its budget

| id | file | mutation | failing test |
|---|---|---|---|
| T-0758-M1 | packages/chat/src/views.ts | `replyData` cut every reply on the page by the same cap again, newest first-equal with the oldest | `a page over the size cap cuts the oldest replies first > the newest replies stay whole, older ones are cut and marked, and the whole read has every text` |
| T-0758-M2 | packages/chat/src/views.ts | a shortened answer text was not marked `cut` | the same test |

## T-0758 rework — a linear `replyData`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0758-M3 | packages/chat/src/views.ts | the running total added a cut reply's new size without subtracting its old size | `replyData over its budget > the incremental total equals the real size: the result is the first fit, within one reply of the budget` (also the cut-mark and linear tests, in `reply-data.test.ts`) |

## T-0759 — reply-cut follow-ups

| id | file | mutation | caught by |
|---|---|---|---|
| T-0759-M1 | packages/chat/src/views.ts | a shortened tool input was not marked `cut` | `replyData over its budget > a cut reply marks its thinking, text, tool input and input message, and the newest stays whole` (and the older tool-input test) |

## T-0761 — reply previews

| id | file | mutation | caught by |
|---|---|---|---|
| T-0761-M1 | packages/chat/src/views.ts | the first pass already cut answers to the preview | `older replies keep a non-empty answer preview while their thinking and tool input are emptied first` |
| T-0761-M2 | packages/chat/src/views.ts | the first pass cut input messages below the preview | the same test, and `the preview floor is broken only when nothing else is left` |
| T-0761-M3 | packages/chat/src/views.ts | no line-end preference in `shorten` | `the preview cuts at a line end when one is near and never inside a code point` |
| T-0761-M4 | packages/chat/src/views.ts | no guard against ending on a lone high surrogate | the same test |
| T-0761-M5 | packages/chat/src/views.ts | the second pass cut answers to 64 bytes, under the preview | the line-end test and `the preview floor is broken only when nothing else is left` |
| T-0763-M1 | packages/chat/src/views.ts | `shorten` takes a line end even when everything before it is whitespace | `a line end inside leading whitespace does not leave a bare ellipsis` |

## T-0765 — `/new`

| id | file | mutation | caught by |
|---|---|---|---|
| T-0765-M1 | packages/chat/src/model.ts | `currentSession` ignored the latest `chat.new` and resumed the session of an earlier reply | `/new > the next reply starts a session with no resume, the transcript stays, and the line is recorded` |
| T-0765-M2 | packages/chat/src/model.ts | `lastReplyContext` ignored `chat.new`, so an agent with no session id kept showing the old context | `/new > an agent that reports no session id still shows no context after /new` |
| T-0765-M3 | packages/chat/src/index.ts | `/new` ran while a reply was being written | `/new > it is refused while a reply is running and changes nothing` |

## T-0772 — the earlier record pointer after `/new`

| id | file | mutation | caught by |
|---|---|---|---|
| T-0772-M1 | packages/chat/src/model.ts | `startsAfterNew` stayed true after a reply, so every later message carried the pointer | `/new > the first message after /new carries a pointer to the earlier record, and only that one` |
| T-0772-M2 | packages/chat/src/model.ts | `startsAfterNew` ignored `chat.new`, so no message carried the pointer | the same test |

| T-0768-M2 | packages/chat/src/model.ts | a run record took a chat number | `the record of a routine's run > takes an R- id of its own, leaves the chat numbers alone, and is in no chat list` |
| T-0768-M3 | packages/chat/src/views.ts | a run record showed in the open chat list | `the record of a routine's run > takes an R- id of its own, leaves the chat numbers alone, and is in no chat list` |
## T-0773 — `/new <goal>` brief

| id | file | mutation | caught by |
|---|---|---|---|
| T-0773-M1 | packages/chat/src/model.ts | the brief rode on every later prompt, not only the first reply of the new session | `/new > with a goal > one call builds the brief from the old session; the new session starts with it; the cost is recorded` |
| T-0773-M2 | packages/chat/src/reply.ts | the brief call's cost was left out of the chat's cost | the same test |
| T-0773-M3 | packages/chat/src/reply.ts | the brief call did not resume the old session | the same test |
| T-0773-M4 | packages/chat/src/model.ts | a recorded brief never cleared the due brief, so every round called again | the same test and `a message sent before the round gets the brief in the same round, once` |

## T-0766 — pi compacts a long chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0766-M8 | packages/chat/src/reply.ts | a `/compact` request was not marked taken, so a failed compaction was tried again by the next round | `/compact > a compaction run is not 'writing' once it is done, and a failed one is not tried again by the next round` |
| T-0766-M9 | packages/chat/src/reply.ts | no line said the context was compacted | `automatic compaction of a pi chat > a compacted reply leaves one short line after it, and the next message carries the notes whole again` |
| T-0766-M10 | packages/chat/src/index.ts | `/compact` was offered on a chat of another agent | `/compact > it is offered, and listed by /help, only on a pi chat` |
| T-0766-M11 | packages/chat/src/model.ts | a finished compaction run still counted as a reply being written | `/compact > a compaction run that is done is no longer a reply being written` |
| T-0766-M12 | packages/chat/src/reply.ts | a chat without memory notes also got the flush turn | `automatic compaction of a pi chat > a pi reply asks for compaction at the share; a bot chat adds the memory flush turn, a chat without notes does not` |
| T-0766-M13 | packages/chat/src/reply.ts | a `/compact` typed during a reply was not taken when it ended | `/compact > a /compact typed during a reply is taken by the next round of that same flow` |
## T-0769 — The bot's main chat

| id | file | mutation | caught by |
|---|---|---|---|
| T-0769-M1 | packages/chat/src/model.ts | `mainChatOf` ignored a chat bound to a channel and took the newest | `the bot's main chat > a chat bound to Telegram is the main chat even when a newer one is open` (packages/bot/test/main-chat.test.ts) |
| T-0769-M2 | packages/chat/src/model.ts | `mainChatOf` counted a closed chat | `the bot's main chat > the most recent open chat is the main chat, and closing it falls back to the one before` and the Telegram test |
| T-0769-M3 | packages/chat/src/model.ts | `mainChatOf` counted a chat a scheduled prompt opened | `the bot's main chat > a chat a scheduled prompt opened is not the main chat` |

## T-0766 — pi compacts a long chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0766-M8 | packages/chat/src/reply.ts | a `/compact` request was not marked taken, so a failed compaction was tried again by the next round | `/compact > a compaction run is not 'writing' once it is done, and a failed one is not tried again by the next round` |
| T-0766-M9 | packages/chat/src/reply.ts | no line said the context was compacted | `automatic compaction of a pi chat > a compacted reply leaves one short line after it, and the next message carries the notes whole again` |
| T-0766-M10 | packages/chat/src/index.ts | `/compact` was offered on a chat of another agent | `/compact > it is offered, and listed by /help, only on a pi chat` |
| T-0766-M11 | packages/chat/src/model.ts | a finished compaction run still counted as a reply being written | `/compact > a compaction run that is done is no longer a reply being written` |
| T-0766-M12 | packages/chat/src/reply.ts | a chat without memory notes also got the flush turn | `automatic compaction of a pi chat > a pi reply asks for compaction at the share; a bot chat adds the memory flush turn, a chat without notes does not` |
| T-0766-M13 | packages/chat/src/reply.ts | a `/compact` typed during a reply was not taken when it ended | `/compact > a /compact typed during a reply is taken by the next round of that same flow` |
| T-0780-M1 | packages/chat/src/reply.ts | a chat whose compacted context was still full was answered and compacted again | `a chat too full to compact > when the compaction leaves the context over the share, the next reply fails with one plain line and the agent is not called` |
| T-0780-M2 | packages/chat/src/model.ts | a compaction was never judged still full | `a chat too full to compact > two compactions never run in a row: with no reply that added context between, the agent is not asked again` |
| T-0780-M3 | packages/chat/src/model.ts | `/new` did not end the full state | `a chat too full to compact > /new ends it: the next message goes to a fresh session` |
| T-0780-M4 | packages/chat/src/model.ts | every compaction counted as full | `a chat too full to compact > a compaction that fits does not stop the chat` |

## T-0770 — A plugin delivers a result into a chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0770-M4 | packages/chat/src/model.ts | a delivery was carried again after a reply had seen it | `a delivered result > rides on the next message as its summary, not its whole text, and only once` |
| T-0770-M5 | packages/chat/src/reply.ts | the prompt left out the delivered results | `a delivered result > rides on the next message as its summary, not its whole text, and only once` and `a failed run says so in the header and the carried line` |
| T-0770-M6 | packages/chat/src/deliver.ts | a delivery of one run was recorded twice | `a delivered result > is recorded once for one run` |
| T-0781-M5 | packages/chat/src/index.ts | the chat type declared no unlisted state, so a run record showed in `all` | `a run record is in no list > not in open, closed or all, in the tree, and still read by its id` |
| T-0774-M1 | packages/chat/src/recap.ts | a person who was not away still got a recap | `a recap on return > none when the person was not away for the set time` |
| T-0774-M2 | packages/chat/src/recap.ts | the recap left out the routine results | `a recap on return > one message lists the routine results and replies that came while the person was away` |
| T-0774-M3 | packages/chat/src/recap.ts | a command did not count as the person being there | `a recap on return > a command counts as the person being there` |

## T-0778 — A reply shows the memory it wrote and used

| id | file | mutation | failing test |
|---|---|---|---|
| T-0778-M1 | packages/chat/src/notes.ts | a tool call that failed counted as a read of the note it named | `a reply shows the memory it wrote and used > names the notes that rode on the message and those read through the memory tools` |
| T-0778-M2 | packages/chat/src/reply.ts | the after step was not marked as run, so it ran again when the reply step ended | `a reply shows the memory it wrote and used > names the notes the run wrote, in the reply data and the markdown` |
| T-0778-M3 | packages/chat/src/reply.ts | the after step ran in a round that left messages to answer | `the step a chat's refresh data names after a reply > runs once for a run that takes more than one round, not once per round` |

## T-0788 — A delivered result names its routine and run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0788-M1 | packages/chat/src/views.ts | the transcript's data left out the deliveries | `a delivered result > the transcript's data names the routine and the run of a delivery, and the header stays` |
## T-0775 — Segments of a long chat

Each row was applied to the source, `bun test test/segments.test.ts` was run, and the source was restored.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0775-M1 | packages/chat/src/segments.ts | a compaction line never started a segment | `segments of a long chat > a /new and a compaction each start a segment; the transcript marks it with its date and a generated title` |
| T-0775-M2 | packages/chat/src/segments.ts | a stretch with no message counted as a segment | `segments of a long chat > a stretch with no message is not a segment, and a chat with one segment shows none` |
| T-0775-M3 | packages/chat/src/segments.ts | the goal of `/new` was not the segment's title | `segments of a long chat > the goal of /new is the title and no call is made for it` |
| T-0775-M4 | packages/chat/src/segments.ts | a segment that already had a title was named again | `segments of a long chat > a title call that fails leaves the first words of the question, once` |
| T-0775-M5 | packages/chat/src/reply.ts | a failed title call recorded no title, so it was tried again by every reply | `segments of a long chat > a title call that fails leaves the first words of the question, once` |
| T-0775-M6 | packages/chat/src/views.ts | a read after a mark marked a segment that began before the mark | `segments of a long chat > a read that comes after a mark carries the marker of a segment that began since` |
| T-0775-M7 | packages/chat/src/views.ts | `date:` started a day late | `reading the transcript from a segment, a date or a message > date:YYYY-MM-DD starts at the first thing on or after that day` |
| T-0775-M8 | packages/chat/src/views.ts | a page that started inside the chat gave no `next` | `reading the transcript from a segment, a date or a message > a page that starts inside the chat continues with next and never loops back` |
| T-0775-M9 | packages/chat/src/reply.ts | the chat's cost sum left out the segment title fact | `segments of a long chat > the title call is paid like a reply: the chat's cost counts it as soon as it is made` |
| T-0775-M10 | packages/chat/src/reply.ts | the title call ignored the harness's background model | `segments of a long chat > the title call asks for the agent's background model when it declares one` |
| T-0775-M11 | packages/chat/src/views.ts | `segment:<n>` started at segment n+1 | `reading the transcript from a segment, a date or a message > segment:N starts at that segment` |
| T-0775-M12 | packages/chat/src/views.ts | `message:<id>` started at a message other than the one named | `reading the transcript from a segment, a date or a message > message:ID starts at the message a search hit named` |
| T-0775-M13 | packages/chat/src/views.ts | a `message:<id>` that does not exist was not refused | `reading the transcript from a segment, a date or a message > message:ID starts at the message a search hit named` |
| T-0775-M14 | packages/chat/src/views.ts | a `segment:<n>` that does not exist was not refused | `reading the transcript from a segment, a date or a message > segment:N starts at that segment` |
| T-0775-M15 | packages/chat/src/views.ts | a `date:` after the last item was not refused | `reading the transcript from a segment, a date or a message > date:YYYY-MM-DD starts at the first thing on or after that day` |
| T-0775-M16 | packages/chat/src/reply.ts | the chat's cost was not brought up to date after the title call | `segments of a long chat > the title call is paid like a reply: the chat's cost counts it as soon as it is made` |
| T-0775-M21 | packages/chat/src/views.ts | the divider showed `Segment <n> · <title>` with no date instead of the title and the date | `segments of a long chat > a /new and a compaction each start a segment; the transcript marks it with its date and a generated title` |
| T-0790-M1 | packages/chat/src/deliver.ts | a delivery's message data left out `routineId` | `a delivered result > the transcript's data names the routine and the run of a delivery, and the header stays` |
| T-0790-M2 | packages/chat/src/model.ts | reading a stored delivery dropped its `routineId` | `a delivered result > the transcript's data names the routine and the run of a delivery, and the header stays` |

The rows above reused ids that other packages hold for T-0790 (T-0790-M1, T-0790-M2); they are renumbered below as T-0790-M3, T-0790-M4 (the lines above stay, rows are append-only).

| T-0790-M3 | packages/chat/src/deliver.ts | a delivery's message data left out `routineId` | `a delivered result > the transcript's data names the routine and the run of a delivery, and the header stays` |
| T-0790-M4 | packages/chat/src/model.ts | reading a stored delivery dropped its `routineId` | `a delivered result > the transcript's data names the routine and the run of a delivery, and the header stays` |

| T-0779-M1 | packages/chat/src/reply.ts | the reply's profile did not deny writes to the bot's memory during a stretch | `/private > the reply's profile leaves the bot's memory readable and not writable, only while it is on` |
| T-0779-M2 | packages/chat/src/reply.ts | the memory flush was still given after a stretch ended, while the session held it | `the memory flush before a compaction > is given to a session with no stretch, skipped while it is on, and skipped after it until /new` |
| T-0779-M3 | packages/chat/src/index.ts | a message sent during a stretch was not marked | `/private > messages and their answers are marked; those before and after the stretch are not` |
| T-0779-M8 | packages/chat/src/views.ts | the chat row did not show the standing status while a stretch was on | `/private > the row and every page show the standing status while it is on, and only then` |
| T-0779-M9 | packages/chat/src/views.ts | the transcript page did not show the standing status while a stretch was on | `/private > the row and every page show the standing status while it is on, and only then` |
| T-0779-M10 | packages/chat/src/index.ts | `/private` was not refused on a chat that is not a bot's | `/private > a chat that is not a bot's has no memory and refuses it` |
| T-0779-M11 | packages/chat/src/index.ts | `/private` was not refused while a reply was being written | `/private > it is refused while a reply is being written` |
| T-0779-M12 | packages/chat/src/model.ts | the line that ends a stretch no longer suggested `/new` | `/private > a bot chat turns the stretch on and off with the same command, and says what it is and is not` |
| T-0793-M1 | packages/chat/src/model.ts | the line that ends a stretch lost its closing sentence `Send /new to start clean.` | `/private > a bot chat turns the stretch on and off with the same command, and says what it is and is not` (and `sending a reply > a stretch that is not remembered sends a line when another client starts and ends it, and none for Telegram's own command` in packages/telegram) |
| T-0789-M1 | packages/chat/src/reply.ts | removed the `await` before `ctx.logger.write` in the after-step handler (an un-awaited promise in source) | `bun run lint` (run by hand; the checks do not run it) fails: `typescript(no-floating-promises)` at reply.ts:1500 |
| T-0798-M1 | packages/chat/src/views.ts | the chat row left `channels` out of its data | `a chat row's channels > a bound chat's row lists its channels, and an unbound chat's has none` |

## T-0818 — follow-ups of the question's command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0818-M1 | packages/chat/src/reply.ts | the chat's asker dropped the command of a question that ran out of grace | `a question the chat's asker gave up on > keeps the command the asker reports` |

## T-0845 — a reply that gave no result says so in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0845-M10 | packages/chat/src/index.ts | the `reply` step declared no `onNoResult` | `a run of an installed operad > that cannot load a plugin for its step says so in the chat, and the message stays queued` |
| T-0845-M11 | packages/chat/src/index.ts | the `keep` step declared no `onNoResult` | `a failed reply > of a chat/keep step that gave no result has the same line, once` |
| T-0845-M12 | packages/chat/src/reply.ts | the failed line also marked the waiting messages taken | `a failed reply > of a chat/reply step that gave no result has the same line, once` |

## T-0843 — a reply that failed for want of a sign-in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0843-M6 | packages/chat/src/reply.ts | the chat passed the agent's text through when it was not signed in | `a reply whose agent is not signed in > says in operad's words that the bot is not signed in and names bot:login` |
| T-0843-M7 | packages/chat/src/reply.ts | every failure was worded as not signed in | `a reply whose agent is not signed in > another failure keeps the agent's text and carries no sign-in record` |
| T-0843-M8 | packages/chat/src/sign-in.ts | `bot:login` was offered without the login steps loaded | `a reply whose agent is not signed in > names the agent's own command for a bot whose agent operad cannot log in` |
| T-0843-M9 | packages/chat/src/sign-in.ts | `default` no longer came before other bots | `a reply whose agent is not signed in > a chat with no bot logs in through default, else the first bot of its agent` |
| T-0843-M10 | packages/chat/src/sign-in.ts | a removed bot was offered for login | `a reply whose agent is not signed in > passes over a removed bot and one of another agent, and takes one that names none` |
| T-0843-M11 | packages/chat/src/views.ts | a transcript page left out `data.failures` | `a reply whose agent is not signed in > the transcript names the failure for the replies a read carries` |
| T-0843-M12 | packages/chat/src/views.ts | the pushed event left out the ended failure | `a reply whose agent is not signed in reaches a client > in the transcript read over HTTP and in a pushed event` |
| T-0843-M15 | packages/chat/src/reply.ts | the final message of a run that was not signed in was kept as a half reply | `a reply whose agent is not signed in > keeps no half reply from the final message of a run that was not signed in` |

## T-0850 — the sign-in line of `/new`, and whom the chat asks

| id | file | break | test that fails |
|---|---|---|---|
| T-0850-M3 | packages/chat/src/reply.ts | the brief of `/new` kept the agent's own not-signed-in text | `a reply whose agent is not signed in > the brief of /new says it in operad's words too` |
| T-0850-M6 | packages/chat/src/sign-in.ts | the chat did not name its own bot | `a reply whose agent is not signed in > says in operad's words that the bot is not signed in and names bot:login` |
| T-0850-M7 | packages/chat/src/sign-in.ts | `default` was offered when the bot plugin named no bot | `a reply whose agent is not signed in > names the agent's own command for a bot whose agent operad cannot log in` |

## T-0860 — the model of a reply that names none

| id | file | mutation | failing test |
|---|---|---|---|
| T-0860-M13 | packages/chat/src/reply.ts | the chosen model was not recorded on the chat | `a model the agent chose > is recorded as the chat's model, and the next reply names it` |
| T-0860-M14 | packages/chat/src/reply.ts | a model the agent does not offer was kept | `a model the agent chose > is not kept when the agent does not offer it` |
| T-0860-M15 | packages/chat/src/reply.ts | the chosen model replaced the chat's own | `a model the agent chose > does not replace the model a chat has` |

## T-0864 — what the first-login reviews left

| id | file | mutation | failing test |
|---|---|---|---|
| T-0864-M1 | packages/chat/src/reply.ts | an earlier reply's choice was never looked at again | `a model the agent chose > that the list lacked is recorded by a later reply of the session it answers` |
| T-0864-M2 | packages/chat/src/reply.ts | any earlier choice of the session, or any choice, gave the chat the answering model | `a model the agent chose > that the list lacked is not taken from another model of the session` |
| T-0864-M3 | packages/chat/src/reply.ts | the agent's record took no lock | `a model the agent chose > the agent's record and a person's are each written under the chat's lock` |
| T-0864-M4 | packages/chat/src/index.ts | a person's model change took no lock | `a model the agent chose > the agent's record and a person's are each written under the chat's lock` |

## T-0872: proposals and the login item in the chat that caused them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M4 | packages/chat/src/reply.ts | the reply's tools did not name the chat | `chat/reply > answers the unanswered messages from the facts and keeps the session` |
| T-0872-M5 | packages/chat/src/pending.ts | a referred object waited whatever its state | `a proposal from a chat > answering it in Pending removes it from the chat` |
| T-0872-M6 | packages/chat/src/views.ts | the pushed tail's data left out what waits | `a proposal from a chat > shows in that chat with its actions, and in no other chat` |

## T-0879 — Setup Operad Bot

| id | file | mutation | failing test |
|---|---|---|---|
| T-0879-M10 | packages/chat/src/views.ts | the transcript drew a hidden message | `a new home's default bot opens its first chat with the form, and no message of the person's` (`packages/bot/test/first-chat.test.ts`) |
| T-0879-M11 | packages/chat/src/model.ts | a hidden message was queued | `serve starts the source, which opens the chat` (`packages/bot/test/first-chat.test.ts`) |

| T-0882-M12 | packages/chat/src/pending.ts | a run of a routine counted as a calling chat | `what a chat's agent asks dev for > what a person or a run of a routine adds shows in no chat and is not announced` |
| T-0895-M6 | packages/chat/src/reply.ts | the title call's tools did not name the chat | `segments of a long chat > a /new and a compaction each start a segment; the transcript marks it with its date and a generated title` |
| T-0895-M7 | packages/chat/src/reply.ts | the brief call's tools did not name the chat | `/new > with a goal > one call builds the brief from the old session; the new session starts with it; the cost is recorded` |

| T-0906-M3 | packages/chat/src/reply.ts | the folder's line was left out of the prompt | `the folder the person started operad in > rides on a new chat's first message and on a later message of the same session` (`packages/bot/test/started-in.test.ts`) |
| T-0906-M4 | packages/chat/src/reply.ts | a message taken mid-run carried no line | `the folder the person started operad in > reaches an agent that takes a message while it is replying` (`packages/bot/test/started-in.test.ts`) |
| T-0906-M5 | packages/chat/src/reply.ts | the path was not quoted | `the folder the person started operad in > is quoted, so a folder's name cannot add a line of its own` (`packages/bot/test/started-in.test.ts`) |

## T-0918

| id | file | mutation | failing test |
|---|---|---|---|
| T-0918-M1 | packages/chat/src/views.ts | a run of a routine named no object whose page shows it live | `scheduled prompts > a routine's page hears its run while the run is still writing` (`packages/bot/test/schedule.test.ts`) |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M1 | packages/chat/src/reply.ts | the hidden title call was not told it cannot ask a person | `the hidden title call cannot ask a person` |
| T-0925-M2 | packages/chat/src/reply.ts | the hidden brief call was not told it cannot ask a person | `the hidden brief call cannot ask a person` |

## T-0933 — a chat's agent can change

| id | file | mutation | failing test |
|---|---|---|---|
| T-0933-M1 | packages/chat/src/model.ts | the handover transcript began at the change instead of at the session it inherits | `chat:agent > /agent claude starts claude on the transcript of the pi session, and keeps pi's session reference` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M2 | packages/chat/src/reply.ts | the transcript was compared against the whole window instead of half of it | `chat:agent > a transcript over half the new agent's window uses the /new brief instead` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M3 | packages/chat/src/index.ts | a closed chat still offered the change of agent | `chat:agent > a closed chat does not offer it and refuses it; an unknown agent is refused` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M4 | packages/chat/src/reply.ts | a reply of the old agent recorded its session under the new agent | `chat:agent > a reply being written is not interrupted, and the change takes effect at the next reply` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M5 | packages/chat/src/index.ts | a change of agent left the old model in place instead of using the new agent's default | `chat:agent > the model and effort go back to the new agent's defaults, and the fact names who, from and to` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M6 | packages/chat/src/reply.ts | the access-level check let through an agent that declares it cannot carry the level | `chat:agent > an agent that cannot carry the access level refuses at the start and names the level` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M7 | packages/chat/src/model.ts | a chat's old single session reference was not read as its current agent's | `chat:agent > a chat stored with the old single session field still resumes it` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M8 | packages/chat/src/index.ts | a change to the agent already in force recorded a change and reset its model | `chat:agent > a change to the current agent is a no-op` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M9 | packages/chat/src/model.ts | the context view did not leave out a reply of another agent or before the session's start | `chat:agent > the context view is empty after a change until the next reply` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M10 | packages/chat/src/model.ts | a change of agent did not end the earlier session's too-full state | `chat:agent > a change of agent ends the too-full state of the earlier session` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M11 | packages/chat/src/index.ts | `/new` cleared every agent's session reference instead of only the current agent's | `chat:agent > /new clears only the current agent's session reference` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M12 | packages/chat/src/model.ts | the handover transcript included the message the new session was already given | `chat:agent > /agent claude starts claude on the transcript of the pi session, and keeps pi's session reference` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M13 | packages/chat/src/reply.ts | the transcript replaced the session's starting text instead of following it | `chat:agent > the transcript follows the session's starting text instead of replacing it` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M14 | packages/chat/src/index.ts | a repository chat offered every loaded agent, including one that cannot carry its level | `chat:agent > a repository chat does not offer an agent that cannot carry its level` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M15 | packages/chat/src/reply.ts | a resumed step kept the old agent's session and answer after a change | `chat:agent > an answer after a change starts a new session instead of resuming the old agent's` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M16 | packages/chat/src/model.ts | a first reply that began and waited still counted as not having started the new agent's session | `chat:agent > a first reply that waits keeps its own session and answer when resumed` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M17 | packages/chat/src/index.ts | a change of agent spread the raw legacy `session` string onto the new agent | `chat:agent > a legacy single session belongs to the agent that is leaving` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M18 | packages/chat/src/views.ts | the live tail read the log under the chat's current agent instead of the agent that ran the reply | `chat transcript: after, mark and tail > a running reply reads the log of the agent that ran it after a change` (`packages/chat/test/tail.test.ts`) |
| T-0933-M19 | packages/chat/src/reply.ts | an interrupted reply kept the log under the chat's current agent instead of the agent that ran the reply | `chat transcript: after, mark and tail > an interrupted reply keeps the log of the agent that ran it after a change` (`packages/chat/test/tail.test.ts`) |
| T-0933-M20 | packages/chat/src/model.ts | a change of agent cut off a routine result that no agent had seen | `chat:agent > an unseen routine result still reaches the new agent` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M21 | packages/chat/src/model.ts | a private stretch before a change no longer kept the memory flush off | `chat:agent > a private message from before a change keeps the memory flush off` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M22 | packages/chat/src/reply.ts | transcript length in characters was compared with a window in tokens | `chat:agent > a long transcript is measured in tokens, not characters` (`packages/chat/test/agent-change.test.ts`) |
| T-0933-M23 | packages/chat/src/reply.ts | a later round of the same run did not record that it now ran the new agent | `chat:agent > a later round of the same run records the agent that ran it` (`packages/chat/test/agent-change.test.ts`) |
| T-0934-M1 | packages/chat/src/model.ts | a switch back handed over the whole chat instead of the messages after that agent's cursor | `chat:agent > switching back to pi resumes pi's own session with only the messages after its cursor` (`packages/chat/test/agent-change.test.ts`) |
| T-0934-M2 | packages/chat/src/reply.ts | a cursor gap was compared against the whole window instead of half of it | `chat:agent > a cursor gap over half the agent's window starts a new session instead` (`packages/chat/test/agent-change.test.ts`) |
| T-0934-M3 | packages/chat/src/reply.ts | a session the harness could not resume kept being resumed instead of starting a new one | `chat:agent > a session the harness cannot resume starts a new one` (`packages/chat/test/agent-change.test.ts`) |
| T-0934-M4 | packages/chat/src/model.ts | a chat with no cursor resumed the earlier session with the whole transcript instead of starting a new session | `chat:agent > a chat with no cursor starts a new session when the agent changes back` (`packages/chat/test/agent-change.test.ts`) |
| T-0934-M5 | packages/chat/src/reply.ts | a reply did not update the cursor of the agent's session | `chat:agent > switching back to pi resumes pi's own session with only the messages after its cursor` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M1 | packages/chat/src/model.ts | the handover transcript left out a message's attachment paths and made an empty block | `chat:agent > a message with only a file keeps its path in the handover transcript` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M2 | packages/chat/src/model.ts | the handover transcript began at the last `/new` instead of at the session in force | `chat:agent > the transcript starts at the session in force after an earlier change had a reply` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M3 | packages/chat/src/reply.ts | the handover brief line named the old agent as the command's input | `chat:agent > a handover brief of an earlier change does not ride on a later change` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M4 | packages/chat/src/model.ts | a `/new` brief lost the agent that was to make it, so a later change used the new agent on the old session | `chat:agent > a /new goal still gets its brief from the agent that left before a change` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M5 | packages/chat/src/index.ts | a change of agent left the old agent's kept worker running | `a change of agent ends the kept worker of the agent it leaves` (`packages/chat/test/keep.test.ts`) |
| T-0946-M6 | packages/chat/src/reply.ts | a kept reply skipped as many log items as the whole run had recorded, losing the new agent's finished items | `chat transcript: after, mark and tail > a kept reply after a change records every item of the new agent's log, not the run's earlier entries` (`packages/chat/test/tail.test.ts`) |
| T-0946-M7 | packages/chat/src/model.ts | a later round of the same run moved its start past a routine result it had not seen | `a delivered result > a later round of the same run does not hide a result the run had not seen` (`packages/chat/test/delivery.test.ts`) |
| T-0946-M8 | packages/chat/src/index.ts | a change to an agent with no one-time permission said nothing about a question being refused once | `chat:agent > a change to an agent with no one-time permission says a question can only be refused once` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M9 | packages/chat/src/model.ts | a handover brief made for one change still rode on a later change | `chat:agent > a handover brief of an earlier change does not ride on a later change` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M10 | packages/chat/src/index.ts | `/new` kept the current agent's cursor beside the session it dropped | `chat:agent > /new clears only the current agent's session reference and cursor` (`packages/chat/test/agent-change.test.ts`) |
| T-0946-M11 | packages/chat/src/reply.ts | a kept reply of the old agent named its model as the current agent's | `chat transcript: after, mark and tail > a kept reply of the old agent does not name its model as the new agent's` (`packages/chat/test/tail.test.ts`) |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/chat/src/recap.ts | a hidden message counted as the person being there | `a hidden message is not the person being there, so the away time still passes` |
| T-0952-M2 | packages/chat/src/reply.ts | the folder line followed a typed skill command, or a mid-run command carried it | `a typed skill command keeps its text last in the prompt and whole in a mid-run message` (`packages/bot/test/started-in.test.ts`) |

The blank lines above are part of this file at the check base; rows are append-only, so they stay.

## T-0962 — an inbox listener that answers after waiting

| id | file | mutation | failing test |
|---|---|---|---|
| T-0962-M4 | packages/chat/src/reply.ts | the chat did not await an inbox listener's answer, so a message the listener left was counted as taken | `a message that arrives while a chat reply is being written > a listener that answers after waiting is awaited before a message is counted` (`packages/chat/test/mid-run.test.ts`) |

## T-0983 — an agent attaches files to its reply

| id | file | mutation | failing test |
|---|---|---|---|
| T-0983-M1 | packages/chat/src/reply.ts | the reply recorded no attachments, so a file the agent attached never reached it | `chat attach while a reply is being written > the file is copied into the chat's directory at once and the reply lists it, with its caption` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M2 | packages/chat/src/attach.ts | a call while no reply of the chat was being written was not refused | `chat attach while a reply is being written > a call when no reply of that chat is written is refused` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M3 | packages/chat/src/attach.ts | the run's access profile was not asked about the path | `chat attach refusals > a path the run's access profile may not read is refused` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M4 | packages/chat/src/attach.ts | an empty file was attached | `chat attach refusals > an empty file is refused` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M5 | packages/chat/src/attach.ts | a directory was attached as if it were a file | `chat attach refusals > a path that is not a regular file after links are resolved is refused` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M6 | packages/chat/src/attach.ts | a file over 20 MB was attached | `chat attach refusals > a file over the 20 MB limit is refused` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M7 | packages/chat/src/attach.ts | an eleventh file was attached to one reply | `chat attach refusals > more than 10 files in one reply is refused, and the first 10 stay in call order` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M8 | packages/chat/src/model.ts | an attachment's caption was dropped when the record was read | `chat attach while a reply is being written > the file is copied into the chat's directory at once and the reply lists it, with its caption` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M9 | packages/chat/src/views.ts | the structured reply in `data.replies` left out the answer's attachments | `chat attach while a reply is being written > the transcript shows it as an Attachment: link, data.replies carries the record, and the route serves it` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M10 | packages/chat/src/views.ts | the transcript's attachment line left out the caption | `chat attach while a reply is being written > the transcript shows it as an Attachment: link, data.replies carries the record, and the route serves it` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M11 | packages/chat/src/views.ts | a delivery message drew its text and not the files its run attached | `a routine's result reaches the bot's main chat > the files the run attached ride on its delivery message, and the route serves them` (`packages/bot/test/delivery.test.ts`) |
| T-0983-M12 | packages/chat/src/reply.ts | the paths of an earlier reply's attachments were put into the next prompt | `an attached file stays out of the model's context > the next prompt does not carry it` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M13 | packages/chat/src/deliver.ts | a delivery message carried no files | `a routine's result reaches the bot's main chat > the files the run attached ride on its delivery message, and the route serves them` (`packages/bot/test/delivery.test.ts`) |
| T-0983-M14 | packages/chat/src/reply.ts | a new session's starting text did not name the attach command | `a repository chat's starting text > goes before the first message, and not again in that session` (`packages/chat/test/context.test.ts`) |
| T-0983-M15 | packages/chat/src/attach.ts | the caller check was dropped, so an agent could attach a file in another chat | `chat attach, the agent's own file command > it refuses an agent that names another chat` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M16 | packages/chat/src/index.ts | the command was opened to a lead, so a caller with no object was not refused | `chat attach, the agent's own file command > it is agent-only, no client offers it, and the first session names it` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M17 | packages/chat/src/model.ts | the sequence filter was dropped, so a later round of one run listed an earlier round's files again | `chat attach refusals > a later round of one run lists only the files attached after the reply before it` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M18 | packages/chat/src/attach.ts | a relative path resolved against the last finished reply's folder instead of the one the reply runs in | `chat attach while a reply is being written > a relative path resolves against the folder the reply runs in, not the last reply's` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M19 | packages/chat/src/attach.ts | only the link-resolved path was judged, against deny entries as written | `chat attach refusals > a deny entry that is a link refuses the file behind it, and a link into a denied folder refuses too` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M20 | packages/chat/src/model.ts | a handover transcript listed the files an earlier reply attached | `an attached file stays out of the model's context > a handover transcript does not carry the file an earlier reply attached` (`packages/chat/test/attach-command.test.ts`) |
| T-0983-M21 | packages/chat/src/reply.ts | a routine's run was told nothing about the attach command in its first prompt | `chat attach refusals > a routine's run is told about the command in its first prompt` (`packages/chat/test/attach-command.test.ts`) |

## T-0987 — the chat attach follow-ups the reviews found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0987-M1 | packages/chat/src/views.ts | an attachment's caption went into the transcript unescaped and across lines | `a caption stays in its one line, with its Markdown escaped` (`packages/chat/test/attachments.test.ts`) |
| T-0987-M2 | packages/chat/src/views.ts | a delivery's data left its files out | `the transcript's data names the routine and the run of a delivery, and the header stays` (`packages/chat/test/delivery.test.ts`) |
| T-0987-M3 | packages/chat/src/attach.ts | a relative path resolved against the chat's own folder instead of the reply's live one | `a relative path resolves against the folder the reply runs in now, not the chat's own` (`packages/chat/test/attach-command.test.ts`) |
| T-0987-M4 | packages/chat/src/attach.ts | the link-resolved path was judged under the folder as named, so the nested git deny missed it | `a nested git deny holds under a symlinked working directory` (`packages/chat/test/attach-command.test.ts`) |
| T-0987-M5 | packages/chat/src/reply.ts | the reply's files were read before the harness returned, so a late attach was dropped | `a file attached after the harness returns still rides on the reply` (`packages/chat/test/attach-command.test.ts`) |
| T-0987-M6 | packages/chat/src/reply.ts | a chat with no starting text and no routine run was told nothing about `chat attach` | `a bot chat, with no refresh step, gets only the attach line` (`packages/chat/test/context.test.ts`) |
| T-0987-M7 | packages/chat/src/views.ts | an empty caption left its separator in the transcript | `a caption stays in its one line, with its Markdown escaped` (`packages/chat/test/attachments.test.ts`) |

## T-0986 — the main chat has no topic thread

| id | file | mutation | failing test |
|---|---|---|---|
| T-0986-M5 | packages/chat/src/model.ts | a topic chat counted as a chat bound to Telegram, so the main chat became the newest topic | `a private chat with topics > the main chat is the one with no thread, never a topic` (`packages/telegram/test/topics.test.ts`) |

## T-0992 — the topic follow-ups the reviews found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0992-M1 | packages/chat/src/channel.ts | `dropChannel` left the gone channel on the chat | `a chat row's channels > the chat plugin drops a gone topic channel, keeps the chat open, and it is never the main chat` (`packages/chat/test/row-channels.test.ts`) |
| T-0992-M2 | packages/chat/src/channel.ts | `dropChannel` did not mark the lost topic, so the chat could become the main chat | `a chat row's channels > the chat plugin drops a gone topic channel, keeps the chat open, and it is never the main chat` (`packages/chat/test/row-channels.test.ts`) |
| T-0992-M3 | packages/chat/src/model.ts | `mainChatOf` treated a chat whose topic binding is gone as an ordinary chat | `a chat row's channels > the chat plugin drops a gone topic channel, keeps the chat open, and it is never the main chat` (`packages/chat/test/row-channels.test.ts`) |
| T-0992-M13 | packages/chat/src/channel.ts | `dropChannel` wrote without the chat's queue lock, so a reply's write could run inside its read-then-put | `a chat row's channels > the channel drop holds the chat's queue lock, so a reply's write cannot put the channel back` (`packages/chat/test/row-channels.test.ts`) |
| T-1005-M4 | packages/chat/src/index.ts | `chat:agent` offered every loaded agent again, not only the ones that carry the chat's level | `chat:agent > a bot chat offers only the agents that can carry its level, and one that gains the level joins` (`packages/chat/test/agent-change.test.ts`) |
