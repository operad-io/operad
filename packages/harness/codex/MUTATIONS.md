# Mutation records — `harness-codex`

Rows whose mutation broke code in `packages/harness/codex/`, in the order they were
recorded. The root [MUTATIONS.md](../../../MUTATIONS.md) explains the format and the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0378-M1 | packages/harness/codex/src/index.ts | the closing result gave the run a cost of `{ micros: 0 }` instead of null | `codex/agent: a prompt run > the usage has the token counts and an unknown cost, never 0` |
| T-0378-M2 | packages/harness/codex/src/log.ts | an image generation was no longer counted | `codex/agent: image generations > each image_gen call of the attempt is counted in the step result and its log` |
| T-0378-M3 | packages/harness/codex/src/access.ts | a one-time grant was never used through the host | `codex/agent: permissions > a one-time grant lets the refused call through once, through the host` |
| T-0378-M4 | packages/harness/codex/src/index.ts | `usageLimitExceeded` was no longer mapped to `usage_limit` | `codex/agent: model errors > an exhausted ChatGPT quota is a usage_limit model error` |
| T-0378-M6 | packages/harness/codex/src/log.ts | an opening tool call no longer paused the stall timer | `codex/agent: image generations > silence while an image generation is open is not a stall` |
| T-0378-M7 | packages/harness/codex/src/index.ts | a cancel ended the process without sending `session/cancel` | `codex/agent: cancel > a cancel sends session/cancel and the step is interrupted when codex-acp answers` |
| T-0378-M9 | packages/harness/codex/src/index.ts | the session mode was `agent-full-access`, which turns Codex's sandbox off | `codex/agent: a prompt run > a prompt runs to the end over ACP and the tool calls are in the log` |
| T-0378-M10 | packages/harness/codex/src/install.ts | the default command used the `codex-acp` of PATH without resolving its real path | `the command that starts codex-acp > by default the bun of PATH runs the real path of the codex-acp of PATH` |
| T-0378-M11 | packages/harness/codex/src/index.ts | a refused model setting was not an `unavailable` model error | `codex/agent: model errors > a model codex-acp does not offer is an unavailable model error` |
| T-0378-M12 | packages/harness/codex/src/log.ts | text said before a tool call stayed in the closing message | `codex/agent: a prompt run > a prompt runs to the end over ACP and the tool calls are in the log` |
| T-0378-M13 | packages/harness/codex/src/index.ts | a refused call was not logged as blocked | `codex/agent: permissions > a command the profile denies is rejected and logged as blocked` |
| T-0378-M14 | packages/harness/codex/src/access.ts | a network request with no command was refused while a command rule is set | `codex/agent: permissions > a network request with no command is allowed once even where a command rule is set` |
| T-0378-M16 | packages/harness/codex/src/access.ts | a request with a command and a url was judged as a network request, so a deny rule never saw the command | `codex/agent: permissions > a network request that carries a command is judged as that command` |

## T-0465 — a harness reports whether its agent is signed in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0465-M6 | packages/harness/codex/src/install.ts | `codexSignedIn` answered true on any exit instead of only a zero one | `codex's signedIn answer > is false when codex login status exits non-zero` |
| T-0465-M10 | packages/harness/codex/src/install.ts | a codex that could not start answered false instead of absent | `codex's signedIn answer > is absent when codex cannot be started` |
| T-0465-M11 | packages/harness/codex/src/index.ts | removed the cache check, so `codex login status` ran on every read | `codex's signedIn answer > asks codex once per short cache period` |

## T-0490 — the codex harness speaks Codex's app-server

| id | file | mutation | failing test |
|---|---|---|---|
| T-0490-M1 | packages/harness/codex/src/app-server.ts | the client asked for `turn/startX`, which the app-server does not know, instead of `turn/start` | `codex/agent: a prompt run > a prompt runs to the end over app-server and the tool calls are in the log` |
| T-0490-M2 | packages/harness/codex/src/index.ts | an `interrupted` turn was not mapped to the step result `interrupted` | `codex/agent: cancel > a cancel sends turn/interrupt and the step is interrupted when the server answers` |
| T-0490-M3 | packages/harness/codex/src/log.ts | an image-generation item was no longer counted | `codex/agent: image generations > each image_gen call of the attempt is counted in the step result and its log` |
| T-0490-M4 | packages/harness/codex/src/log.ts | the tool-event classifier returned nothing, so an open image generation no longer paused the stall timer | `codex/agent: image generations > silence while an image generation is open is not a stall` |
| T-0490-M5 | packages/harness/codex/src/access.ts | a command approval was treated as inert instead of a `bash` call | `codex/agent: permissions > a command the profile denies is rejected and logged as blocked` |
| T-0490-M6 | packages/harness/codex/src/access.ts | a file-change approval was treated as inert instead of one `edit` per path | `codex/agent: permissions > a path the profile denies is rejected for a file change` |
| T-0490-M7 | packages/harness/codex/src/app-server.ts | an allowed call answered `acceptForSession` instead of `accept` | `codex/agent: permissions > without a rule the call is allowed once, never for the session` |
| T-0490-M8 | packages/harness/codex/src/index.ts | a cancel ended the process without sending `turn/interrupt` | `codex/agent: cancel > a cancel sends turn/interrupt and the step is interrupted when the server answers` |
| T-0490-M9 | packages/harness/codex/src/app-server.ts | `steer` returned false without sending `turn/steer` | `codex/agent: a message from the host > a message sent mid-run steers the turn` |
| T-0490-M10 | packages/harness/codex/src/app-server.ts | a resumed run sent `thread/start` instead of `thread/resume` | `codex/agent: resume > a resumed run resumes the thread, and what it replays is not this run's` |
| T-0490-M11 | packages/harness/codex/src/install.ts | the check skipped `command --help`, so a Codex without an app-server passed | `codex check > refuses a Codex with no app-server` |
| T-0490-M12 | packages/harness/codex/src/install.ts | the check skipped the version floor | `codex check > refuses an installed Codex that is too old` |
| T-0490-M13 | packages/harness/codex/src/install.ts | the model list ignored the app-server's `isDefault` | `what a chat may pick > the model list comes from the app-server` |
| T-0490-M14 | packages/harness/codex/src/install.ts | the default command omitted `app-server` | `the command that starts codex app-server > by default the bun of PATH runs the real path of the codex of PATH with app-server` |
| T-0490-M15 | packages/harness/codex/src/app-server.ts | the MCP servers were dropped from the thread's config | `codex/agent: a prompt run > operad's tools and mounted servers reach Codex as mcp_servers config` |
| T-0490-M16 | packages/harness/codex/src/install.ts | the synchronous models read no longer started a background refresh, so the list stayed empty | `what a chat may pick > the model list comes from the app-server without blocking the listing read` |
| T-0490-M17 | packages/harness/codex/src/install.ts | an empty model list was kept for the full 30 s cache instead of the short retry | `what a chat may pick > an empty answer is tried again after the short retry, not kept for 30s` |

## T-0486 — the session line and the step's durations

| id | file | mutation | failing test |
|---|---|---|---|
| T-0486-M5 | packages/harness/codex/src/index.ts | the ACP ready callback wrote no `session` line | `codex/agent: a prompt run > a prompt runs to the end over ACP and the tool calls are in the log` |
| T-0486-M10 | packages/harness/codex/src/index.ts | the step result was returned without its `timings` | `codex/agent: a prompt run > a scripted run gives the time to its session line, to the first increment, and the whole step` |
## T-0498 — skills in the prompt for a harness that cannot load them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0498-M5 | packages/harness/codex/src/index.ts | the `skills` param was read but the prompt kept only the step's text | `codex/agent: a prompt run > given skills are listed in the prompt with their description and path, never their body` |
## T-0503 — follow-ups on the app-server client

| id | file | mutation | failing test |
|---|---|---|---|
| T-0503-M1 | packages/harness/codex/src/models-probe.ts | the probe's timeout answered with a choice instead of an empty list | `what a chat may pick > a probe whose app-server never answers gives up at its timeout and stops it` |
| T-0503-M2 | packages/harness/codex/src/models-probe.ts | an app-server that exited before answering was taken as a choice instead of no list | `what a chat may pick > a probe whose app-server exits before answering gives none` |
| T-0503-M3 | packages/harness/codex/src/models-probe.ts | an error answer to `model/list` was taken as a choice instead of no list | `what a chat may pick > a probe whose app-server answers the model list with an error gives none` |
| T-0503-M4 | packages/harness/codex/src/app-server.ts | a legacy `execCommandApproval`/`applyPatchApproval` deny answered with the string `denied` instead of Codex's `ReviewDecision` `{ denied: { rejection } }` | `codex/agent: permissions > the legacy command approval answers with Codex's ReviewDecision`, `codex/agent: permissions > the legacy patch approval is judged by the paths it changes` |

| T-0486-M5 | packages/harness/codex/src/index.ts | the app-server start wrote no `session` line after the thread opened | `codex/agent: a prompt run > a prompt runs to the end over app-server and the tool calls are in the log` |

## T-0506 — an inbox listener says whether it took the message

| id | file | mutation | failing test |
|---|---|---|---|
| T-0506-M1 | packages/harness/codex/src/index.ts | the inbox listener steered a message but reported no result, so the host could not tell it was taken | `codex/agent: a message from the host > a message sent mid-run steers the turn` |

## T-0511 — a first read waits for codex's model list

| id | file | mutation | failing test |
|---|---|---|---|
| T-0511-M8 | packages/harness/codex/src/index.ts | `modelsReady` returned the empty cache instead of waiting for the refresh the cache was sharing | `what a chat may pick > a first read waits for the refresh the cache shares` |

## T-0529 — a chat shows how full the context is

| id | file | mutation | failing test |
|---|---|---|---|
| T-0529-M5 | packages/harness/codex/src/index.ts | the reply's context left the cache write out of the last call's prompt | `codex/agent: a prompt run > the usage has the token counts and an unknown cost, never 0` |

## T-0530 — a harness describes each model it lists

| id | file | mutation | failing test |
|---|---|---|---|
| T-0530-M6 | packages/harness/codex/src/install.ts | a model's `input` and `reasoning` no longer became vision and reasoning capabilities | `what a chat may pick > the model list comes from the app-server without blocking the listing read` |

## T-0532 — the built-in default access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0532-M7 | packages/harness/codex/src/index.ts | a step with no access profile judged calls without the built-in default | `codex/agent: permissions > a step a flow generates with no profile still gets the default` |

## T-0533 — outward questions
| id | file | mutation | failing test |
|---|---|---|---|
| T-0533-M7 | packages/harness/codex/src/index.ts | the ask_call line left out the outward target | `codex/agent: permissions > a background run asks about an outward command with its target` |

## T-0534 — target grants on codex's outward question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0534-M1 | packages/harness/codex/src/index.ts | the harness asker got no target-grant context, so a background outward call could neither record nor use a grant | `codex/agent: permissions > always for this flow and target records a grant and the next scheduled run does not ask` |

## T-0556 — a question shows the command it asks about

| id | file | mutation | failing test |
|---|---|---|---|
| T-0556-M1 | packages/harness/codex/src/index.ts | the ask line's `shown` was summarized as a log, so an unreadable command was hidden from the question | `codex/agent: permissions > a question about a command the log cannot read shows the command itself` |

## T-0558 — the codex permission request reads the live level

| id | file | mutation | failing test |
|---|---|---|---|
| T-0558-M7 | packages/harness/codex/src/index.ts | the permission request used the startup profile instead of the live one | `codex/agent: permissions > the live level file is read for the permission request, not only at the start` |

## T-0560 — the live-level test runs the codex step as a child

| id | file | mutation | failing test |
|---|---|---|---|
| T-0560-M1 | packages/harness/codex/src/index.ts | the permission request used the startup profile instead of the live one | `codex/agent: permissions > the live level file is read for the permission request, not only at the start` |

## T-0569 — item/tool/requestUserInput is a form a person fills in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0569-M9 | packages/harness/codex/src/app-server.ts | the client did not serve `item/tool/requestUserInput`, so the agent's question was refused as an unknown method | `a request for input becomes a form and is answered per question` |

## T-0576 — chat friction follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0576-M1 | packages/harness/codex/src/app-server.ts | `personQuestions` passed a secret question to the person, so its answer would be kept in the fact log and the pending item | `a secret question is parsed, and is never put to the person` |

## T-0620 — a shared login probe and a short command read

| id | file | mutation | failing test |
|---|---|---|---|
| T-0620-M1 | packages/harness/codex/src/install.ts | `codexFileHead` read the whole command file instead of its first 128 bytes | `the command that starts codex app-server > only the first bytes of a command file are read for its shebang` |
| T-0620-M2 | packages/harness/codex/src/index.ts | `codexSignedInCached` ran its probe directly instead of through the shared cache, so two callers spawned two processes | `codex's signedIn answer > two clients asking at once share one probe` |

## T-0644 — the default command is found once per PATH

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M1 | packages/harness/codex/src/install.ts | `defaultCommand` searched PATH on every call instead of reusing the command found for that PATH | `the command that starts codex app-server > a default command found for a PATH is not searched for again` |

## T-0644 rework — a moved codex is found again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0644-M2 | packages/harness/codex/src/install.ts | `defaultCommand` remembered the resolved codex path for the PATH, so a codex moved to a new path by an upgrade was not found | `the command that starts codex app-server > a codex that moved to a new path is found again` |

## T-0656 — codex's model error carries the wait its message names

| id | file | mutation | failing test |
|---|---|---|---|
| T-0656-M1 | packages/harness/codex/src/index.ts | `modelErrorFrom` dropped the status and retry-after the error message named | `codex/agent: model errors > the error info maps to the kinds dev and pool act on` |

## T-0648 — a cancel or steer that arrives before the turn id

| id | file | mutation | failing test |
|---|---|---|---|
| T-0648-M1 | packages/harness/codex/src/app-server.ts | `cancel` required the turn id already, so a cancel between `turn/start` and its answer ended the process without `turn/interrupt` | `codex/agent: cancel > a cancel sends turn/interrupt and the step is interrupted when the server answers` |
| T-0648-M2 | packages/harness/codex/src/app-server.ts | `steer` refused a message that arrived before the turn id instead of keeping it | `codex/agent: a message from the host > a message sent mid-run steers the turn` |

## T-0669 — a kept message is not dropped when its turn never starts

| id | file | mutation | failing test |
|---|---|---|---|
| T-0669-M1 | packages/harness/codex/src/index.ts | the inbox listener was registered before the turn id and `steer` kept a message in the client, as the old code did, so a failed `turn/start` dropped it | `codex/agent: a message from the host > a message kept for a turn that never starts stays with the inbox` |
| T-0669-M2 | packages/harness/codex/src/app-server.ts | `steer` reported a message taken while the turn id was unknown | `a message before the turn id is left with the caller` |

## T-0709 — a codex session with images resumes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0709-M4 | packages/harness/codex/src/app-server.ts | `thread/resume` no longer asked to leave the earlier turns out | `codex/agent: resume > a resumed run asks for the thread without its turns, so no image data comes back` |
| T-0709-M5 | packages/harness/codex/src/index.ts | a dropped line was not written to the step's log | `codex/agent: resume > an event line past the limit, an image in a result, is logged as skipped and the run goes on` |

## T-0817 — what the reviews of the terminal tasks found

| id | file | mutation | failing test |
|---|---|---|---|
| T-0817-M31 | packages/harness/codex/src/index.ts | a person's command kept `app-server` | `codex's command for a person > is the command setting without app-server, and none without it` |

## T-0816 — every shipped plugin on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M16 | packages/harness/codex/src/index.ts | codex never said its agent was missing | `whether codex's agent is on this machine > with no codex on PATH it says how to set it up` |
| T-0816-M24 | packages/harness/codex/src/index.ts | codex declared no setup guide | ``a harness's setup guide > a harness whose agent is missing shows a guide and the missing item `agent` `` |
| T-0816-M25 | packages/harness/codex/skills/setup/SKILL.md | codex's guide lost its step for `agent` | `a harness's setup guide > each guide has a step for every item and its package ships it` |
| T-0816-M26 | packages/harness/codex/package.json | codex's package did not ship the guide | `a harness's setup guide > each guide has a step for every item and its package ships it` |

## T-0826 — an agent signed out or too old is not set up

| id | file | mutation | failing test |
|---|---|---|---|
| T-0826-M4 | packages/harness/codex/src/install.ts | a Codex that is not logged in was a failed check again | `codex check > is not set up, and no failure, when Codex is not logged in` |
| T-0826-M5 | packages/harness/codex/src/install.ts | a Codex below the floor was a failed check again | `codex check > is not set up, and no failure, with an installed Codex that is too old` |
| T-0826-M6 | packages/harness/codex/src/install.ts | the app-server was proved before the version was read | `codex check > an old Codex with no app-server is not set up for its version` |

## T-0835 — what codex's check cannot read fails it

| id | file | mutation | failing test |
|---|---|---|---|
| T-0835-M4 | packages/harness/codex/src/install.ts | any failing exit of `login status` was signed out | `codex check > fails when Codex's login answer cannot be read` |
| T-0835-M5 | packages/harness/codex/src/install.ts | an unreadable version passed | `codex check > fails when Codex's version cannot be read` |
| T-0835-M6 | packages/harness/codex/src/index.ts | an owner-set command was judged after the version | `codex check > a command the owner set with no app-server fails, though the codex asked is old` |

## T-0843 — a reply that failed for want of a sign-in

| id | file | mutation | failing test |
|---|---|---|---|
| T-0843-M5 | packages/harness/codex/src/index.ts | `unauthorized` named no sign-in command | `codex/agent: model errors > no login is not_logged_in` |

## T-0852 — the command a person types for codex

| id | file | mutation | failing test |
|---|---|---|---|
| T-0852-M1 | packages/harness/codex/src/index.ts | `app-server` was dropped only as the last word (the old code) | `codex's command for a person > drops the server's own options after app-server` |

## T-0878 — codex's questions reach a person

| id | file | mutation | failing test |
|---|---|---|---|
| T-0878-M1 | packages/harness/codex/src/index.ts | the asker had no form handler (the old code), so every question was answered empty | `a codex question is a pending form on the chat, and the answer reaches codex` |
| T-0878-M2 | packages/harness/codex/src/index.ts | a secret question was put to the person | `a secret question is answered empty and leaves no pending item` |
| T-0878-M3 | packages/harness/codex/src/index.ts | the person's typed text was left out of codex's answer | `a codex question is a pending form on the chat, and the answer reaches codex` |
| T-0878-M4 | packages/harness/codex/src/index.ts | a question without options took no free text | `beside a secret question the others are asked, and the secret one stays empty` |
| T-0878-M5 | packages/harness/codex/src/app-server.ts | a held question was answered empty | `a held question gets no reply, not an empty answer` |
| T-0878-M6 | packages/harness/codex/src/log.ts | an open question did not pause the stall timer | `silence while a question is open is not a stall, and silence after the answer is` |
| T-0878-M7 | packages/harness/codex/src/log.ts | `serverRequest/resolved` did not end the wait, so the stall timer stayed paused | `silence while a question is open is not a stall, and silence after the answer is` |
| T-0878-M8 | packages/harness/codex/src/index.ts | the form named no session, so a timeout refused it instead of waiting | `not answered in time: the step waits, and a late answer resumes the thread` |
| T-0878-M9 | packages/harness/codex/src/index.ts | a form holding a stored secret was put to the person, so the fact log kept the value | `a form with a stored secret in a question's text is answered empty and never asked` (and the id, past the cut, header, choice label and choice description cases) |

## T-0888: Codex passes the proxy variables to operad's tools

| id | file | mutation | failing test |
|---|---|---|---|
| T-0888-M21 | packages/harness/codex/src/app-server.ts | the variables a server is to be passed were left out of `mcp_servers` (the old code) | `codex/agent: a prompt run > operad's tools and mounted servers reach Codex as mcp_servers config` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M4 | packages/harness/codex/skills/setup/SKILL.md | the guide no longer checked again after Done | `how a setup guide talks to the person > harness/codex/skills/setup/SKILL.md offers Done and rechecks` |
| T-0873-M7 | packages/harness/codex/skills/setup/SKILL.md | the guide sent the person to operad's settings for the command setting | `how a setup guide talks to the person > harness/codex/skills/setup/SKILL.md has the person change the command setting in the file` |

## T-0873 — guides ask in the chat and name no operad command

| id | file | mutation | failing test |
|---|---|---|---|
| T-0873-M4 | packages/harness/codex/skills/setup/SKILL.md | the guide no longer checked again after Done | `how a setup guide talks to the person > harness/codex/skills/setup/SKILL.md offers Done and rechecks` |
| T-0873-M7 | packages/harness/codex/skills/setup/SKILL.md | the guide sent the person to operad's settings for the command setting | `how a setup guide talks to the person > harness/codex/skills/setup/SKILL.md has the person change the command setting in the file` |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M1 | packages/harness/codex/src/log.ts | a refused request for input paused the stall timer | `a refused request for input does not pause the stall timer` |
| T-0925-M2 | packages/harness/codex/src/index.ts | an answer was keyed by the form's trimmed id, not codex's own | `an answer reaches codex under its own id, not the form's trimmed one` |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M3 | packages/harness/codex/src/index.ts | a caller that cannot wait still got `askForm` | `a caller that cannot wait is offered no form` (`packages/harness/codex/test/ask-form.test.ts`) |
## T-0916 — the Windows process layer, part 2: codex's npm shim

| id | file | mutation | failing test |
|---|---|---|---|
| T-0916-M18 | packages/harness/codex/src/install.ts | the app-server lookup ignored the injected Windows file system and platform, so an npm `.cmd` shim was not followed | `the command that starts codex app-server > an npm .cmd shim is followed with an injected Windows lookup` (`packages/harness/codex/test/install.test.ts`) |
| T-0916-M19 | packages/harness/codex/src/install.ts | the sign-in and probe lookup ignored the injected Windows file system and platform, so it returned no script entry for an npm `.cmd` shim | `the command that starts codex app-server > an npm .cmd shim is followed with an injected Windows lookup` (`packages/harness/codex/test/install.test.ts`) |

## T-0945 — serve CPU: codex model answers are kept for minutes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0945-M4 | packages/harness/codex/src/install.ts | a full model list was kept for 30 seconds instead of minutes, so a plugin list read started a whole probe again | `a full model list is kept for minutes, so a plugin list read spawns no probe` (`packages/harness/codex/test/install.test.ts`) |
| T-0945-M5 | packages/harness/codex/src/install.ts | an empty model list was tried again after 2 seconds, so a missing Codex started a whole probe every couple of seconds | `an empty answer is kept for minutes, then tried again` (`packages/harness/codex/test/install.test.ts`) |

## T-0976 — every open question takes the person's words

| id | file | mutation | failing test |
|---|---|---|---|
| T-0976-M11 | packages/harness/codex/src/index.ts | a question with options and no `isOther` was not given free text | `a question with options and no isOther still takes the person's own words` (`packages/harness/codex/test/ask-form.test.ts`) |
