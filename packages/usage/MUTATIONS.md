# Mutation records — `usage`

Rows whose mutation broke code in `packages/usage/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0989-M1 | packages/usage/src/sources/agy.ts | stored what is left as what is used, so a window at 99% left read 99% used | `agy usage becomes one window per line, as what is used` |
| T-0989-M2 | packages/usage/src/sources/agy.ts | a failed `agy usage` gave a generic line instead of its own first error line | `an agy that fails gives its first error line and no numbers` |
| T-0989-M3 | packages/usage/src/sources/codex.ts | a window at 100% was limited even when Codex did not say the limit was reached | `a codex window is limited only when codex says the limit is reached` |
| T-0989-M4 | packages/usage/src/sources/opencode-go.ts | a refused key was quoted in the error, so the key could reach a row or a log | `an OpenCode Go refusal says which one, and no error ever holds the key` |
| T-0989-M5 | packages/usage/src/sources/agy.ts | Antigravity counted as set up when an `agy` was missing | `a command that is not on the machine is not a subscription` |
| T-0989-M6 | packages/usage/src/sources/opencode-go.ts | OpenCode Go counted as set up without a key in pi's file | `without a key in pi's file there is no OpenCode Go subscription` |
| T-0989-M7 | packages/usage/src/index.ts | a subscription that left the machine kept its object | `a subscription on the machine gets an object, and loses it when it is gone` |
| T-0989-M8 | packages/usage/src/index.ts | a reading under a minute old was read again instead of reused (both freshness checks turned off) | `a reading is stored when it changed, and a fresh one is not read again` |
| T-0989-M9 | packages/usage/src/index.ts | a reading that said the same as the stored one wrote a new version | `a reading is stored when it changed, and a fresh one is not read again` |
| T-0989-M10 | packages/usage/src/index.ts | an unchanged reading was never stored again, so its time went stale | `a reading is stored when it changed, and a fresh one is not read again` |
| T-0989-M11 | packages/usage/src/index.ts | with `refreshMinutes` off, the first list of a command still read a subscription it had already read | `the first list of a command reads what was never read or is older than the interval` |
| T-0989-M12 | packages/usage/src/index.ts | the refresh interval was read as seconds, so a tick read before its 15 minutes | `the row and the page say what is left, and a tick refreshes on its interval` |
| T-0989-M13 | packages/usage/src/index.ts | `refreshMinutes` 0 still started a reading | `refreshMinutes 0 turns the tick off` |
| T-0989-M14 | packages/usage/src/index.ts | a tick started another reading while one still ran | `a tick starts no second reading while one runs` |
| T-0989-M15 | packages/usage/src/render.ts | a subscription with a used-up window was `ok` instead of `limited` | `the row and the page say what is left, and a tick refreshes on its interval` |
| T-0989-M16 | packages/usage/src/render.ts | a row ended with the used share where it says what is left | `the row and the page say what is left, and a tick refreshes on its interval` |
| T-0989-M17 | packages/usage/src/render.ts | the Usage table left out the reset time and how long until it | `the table names the plan, the reset and how long until it` |
| T-0989-M18 | packages/usage/usage.schema.json | the schema file lost `refreshMinutes`' default, so it no longer said what the plugin's schema says | `the schema file in the package says what the plugin's settings schema says` |
| T-0989-M19 | packages/usage/src/index.ts | the section was titled `Use` instead of `Usage` | `the plugin is named usage and its one section is Usage` |

## T-0989 rework — review follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0989-M23 | packages/usage/src/sources/codex.ts | the plan Codex reports was left out of the snapshot | `codex app-server's rate limits become the plan and two windows` |
| T-0989-M24 | packages/usage/src/sources/codex.ts | the request for `account/rateLimits/read` was not sent, so no reading ever answered | `codex app-server's rate limits become the plan and two windows` |
| T-0989-M25 | packages/usage/src/sources/codex.ts | the reading resolved without stopping the process group, so a `codex app-server` that ignores TERM stayed alive | `a codex app-server that ignores TERM is stopped by the group's KILL` |
| T-0989-M26 | packages/usage/src/sources/opencode-go.ts | the request carried no `Authorization` header, so pi's key was not used | `OpenCode Go is asked with pi's key and answers three windows` |
| T-0989-M27 | packages/usage/src/render.ts | a subscription with no reading was `ok` instead of `unknown` | `a subscription with no reading is unknown, and says why when it could not be read` |
| T-0989-M28 | packages/usage/src/index.ts | opening the Usage section showed the stored reading instead of reading the subscription again | `the row and the page say what is left, and a tick refreshes on its interval` |
| T-0989-M29 | packages/usage/src/index.ts | the OpenCode address was another host, so pi's key would be sent elsewhere | `the settings say which programs, file and OpenCode address are used` |

## T-0990 — `/usage`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0990-M1 | packages/usage/src/index.ts | the action lost its one-line `command`, so `/usage` was no command at all | `/usage is a chat command with a one-line description and no argument` |
| T-0990-M2 | packages/usage/src/index.ts | `/usage` reversed the subscription list, so its lines no longer matched the Usage section's order | `/usage says each subscription's state and what is left, reading a stale one first` |
| T-0990-M3 | packages/usage/src/index.ts | a reading that threw failed the whole answer instead of one `unknown` line with its reason | `/usage shows one failed source as unknown with its reason and keeps the others` |
| T-0990-M4 | packages/usage/src/index.ts | with no subscription the answer was an empty line instead of the one line saying so | `/usage says so in one line when no subscription is set up` |
| T-0990-M5 | packages/usage/src/index.ts | `/usage` reused every stored reading, so one older than the reuse window was never read again | `/usage says each subscription's state and what is left, reading a stale one first` |
| T-0990-M6 | packages/usage/src/index.ts | a closed chat still offered `/usage` | `/usage is a chat command with a one-line description and no argument` |
| T-0990-M7 | packages/usage/src/index.ts | `/usage` read only subscriptions whose page had been opened, so one set up on the machine was missed | `/usage finds a subscription set up on the machine before its page was opened` |
| T-0990-M8 | packages/usage/src/index.ts | `/usage` refused while a reply was being written, as `/new` does | `a command in a Telegram chat > /usage answers while a reply is being written and leaves one transcript entry` |

## T-0993 — follow-ups of the usage plugin's reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0993-M1 | packages/usage/src/sources/process.ts | a command's output was read from the platform's bounded tail instead of the file its logger wrote, so agy windows past the twentieth were dropped | `agy usage keeps windows beyond the last twenty, and a failure's stderr line` |
| T-0993-M2 | packages/usage/src/sources/process.ts | a command's stderr was left merged with its stdout, so a failure reported the first ordinary output line instead of the first error line | `agy usage keeps windows beyond the last twenty, and a failure's stderr line` |
| T-0993-M3 | packages/usage/src/sources/codex.ts | the reading ended on the child's `exit` instead of its `close`, so an answer still in the pipe was lost | `a codex app-server that exits before its answer keeps the answer` |
| T-0993-M4 | packages/usage/src/sources/codex.ts | the reading left the child's stdin and stdout open, so a descendant that outlived the stop kept the calling process alive | `a codex app-server's pipes are closed when the reading ends` |
| T-0993-M5 | packages/usage/src/index.ts | a subscription that left the machine kept the reading this process remembered, so the object made when it came back stayed unread | `a subscription that leaves and comes back is read again before it is shown` |
| T-0993-M6 | packages/usage/src/index.ts | the plugin no longer declared that it needs `chat`, so a home without chat failed the plugin set instead of refusing usage | `usage needs chat, so a home without it refuses usage instead of failing the plugin set` |
| T-0993-M7 | packages/usage/src/sources/opencode-go.ts | OpenCode Go's monthly window was left out of the three windows it parses | `OpenCode Go is asked with pi's key and answers three windows` |

## T-1001 — Claude

| id | file | mutation | failing test |
|---|---|---|---|
| T-1001-M1 | packages/usage/src/sources/claude.ts | the plan the answer named was left out of the snapshot | `the plan and each window, with what is left and when it resets` |
| T-1001-M2 | packages/usage/src/sources/claude.ts | the Opus weekly window lost its group, so it read as the plain weekly window | `a null or malformed window is left out, not guessed at` |
| T-1001-M3 | packages/usage/src/sources/claude.ts | utilization was stored as what is left, so a window 5% used read as 5% left | `the plan and each window, with what is left and when it resets` |
| T-1001-M4 | packages/usage/src/sources/claude.ts | `rate_limits_available` false fell through to a missing-answer reason instead of plan limits not applying | `rate_limits_available false says plan limits do not apply` |
| T-1001-M5 | packages/usage/src/sources/claude.ts | a missing or non-boolean `rate_limits_available` was no longer a shape this plugin refuses | `a missing or changed field is a shape this plugin does not know` |
| T-1001-M6 | packages/usage/src/sources/claude.ts | a per-model window without its model's name became an unnamed window | `a null or malformed window is left out, not guessed at` |
| T-1001-M7 | packages/usage/src/sources/claude.ts | every failed ask reported the answer reason, so a start failure and a timeout lost their own words | `an ask that fails reports its reason and never throws` |
| T-1001-M8 | packages/usage/src/sources/claude.ts | the command check was dropped, so a claude missing from the machine still counted as a subscription | `a command that is not on the machine is not a subscription` |
| T-1001-M9 | packages/usage/src/sources/claude-sdk.ts | the session was closed only on a good answer, so a timeout or a failing ask left it running | `a session whose ask throws is closed too` |
| T-1001-M10 | packages/usage/src/sources/claude-sdk.ts | a timeout reported the answer kind instead of its own | `a session that does not answer is closed and its reading says so` |
| T-1001-M11 | packages/usage/src/index.ts | the tick read the refresh interval as a minute, so it started a reading before its 15 minutes | `a tick starts one session at most, and none before its interval` |
| T-1001-M12 | packages/usage/src/index.ts | `claudeCommand` was ignored, so the setting never chose the claude | `the settings say which programs, file and OpenCode address are used` |
| T-1001-M13 | packages/usage/src/index.ts | the default sources left Claude out | `the plugin reads Claude among its subscriptions` |
| T-1001-M14 | packages/usage/src/sources/claude-sdk.ts | the home's claude plugin install was not searched, so the SDK came from elsewhere | `the home's claude install is the SDK loaded, with no prompt and skipBehaviors` |
| T-1001-M15 | packages/usage/src/sources/claude-sdk.ts | the reading no longer stopped a claude that outlived the session's close | `the home's claude install is the SDK loaded, with no prompt and skipBehaviors` |
| T-1001-M16 | packages/usage/src/sources/claude.ts | the plan was left out of the Claude title, so the row and `/usage` read only "Claude" | `the Claude title names the plan the answer gives, and nothing more` |
| T-1001-M17 | packages/usage/src/sources/claude-sdk.ts | the reading's prompt yielded a message, so a model would be called on every tick | `the home's claude install is the SDK loaded, with no prompt and skipBehaviors` |
| T-1001-M18 | packages/usage/src/index.ts | the tick dropped `ctx.home`, so an installed home's Claude reading lost the SDK it installs | `each plugin entry point gives the source the home the SDK is installed in` |

## T-1003 — the `/usage` reply format

| id | file | mutation | failing test |
|---|---|---|---|
| T-1003-M1 | packages/usage/src/index.ts | the answer lost its header, so no line said the percentages are what is left | `/usage finds a subscription set up on the machine before its page was opened` |
| T-1003-M2 | packages/usage/src/render.ts | a subscription's title was not bold, so Telegram showed it as plain text | `/usage answers while a reply is being written and leaves one transcript entry` |
| T-1003-M3 | packages/usage/src/render.ts | every window got a line of its own instead of sharing its model group's line | `one block puts a group's windows on one line, shortest first, and a low window says when it resets` |
| T-1003-M4 | packages/usage/src/render.ts | a group's windows kept the source's order instead of the shortest first | `one block puts a group's windows on one line, shortest first, and a low window says when it resets` |
| T-1003-M5 | packages/usage/src/render.ts | a window with little or nothing left did not show when it resets | `one block puts a group's windows on one line, shortest first, and a low window says when it resets` |
| T-1003-M6 | packages/usage/src/render.ts | a subscription that could not be read said it had no reading instead of giving its reason | `/usage shows one failed source as unknown with its reason and keeps the others` |

## T-1004 — follow-ups of the Claude and reply-format reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-1004-M1 | packages/usage/src/index.ts | the reading in flight was not shared, so two views started two readings and two claude sessions | `a list and a page opened together share one reading` |
| T-1004-M2 | packages/usage/src/sources/claude.ts | a `model_scoped` window was added again though its named key already gave the model | `a model's window is not repeated when its named key gave it too` |
| T-1004-M3 | packages/usage/src/sources/claude-sdk.ts | the ask no longer waited for the session's claude to come up, so a failed launch read as an unread answer | `a claude that fails to start is a start failure, not an unread answer` |
| T-1004-M4 | packages/usage/src/sources/claude-sdk.ts | the session gave no `started` from the SDK's first-connect answer, so a claude that never came up was no start failure | `a session whose claude never came up fails as a start, not as an unread answer` |
| T-1004-M5 | packages/usage/src/sources/claude-sdk.ts | the Windows session's close no longer ended the job its claude was started in | `on Windows the reading starts claude in a job and its close ends that job` |
| T-1004-M6 | packages/usage/src/render.ts | a window the provider called exhausted read its used share instead of nothing left | `one block puts a group's windows on one line, shortest first, and a low window says when it resets` |
| T-1004-M7 | packages/usage/src/render.ts | a subscription with no snapshot said something other than "No reading yet." | `a subscription with no reading says so, and one that could not be read says why` |
| T-1004-M8 | packages/usage/src/render.ts | a reading with no windows said something other than "No reading yet." | `a subscription with no reading says so, and one that could not be read says why` |
| T-1004-M9 | packages/usage/src/render.ts | windows were sorted by their label's text, so 30d came before 5h and 7d | `one block puts a group's windows on one line, shortest first, and a low window says when it resets` |

## T-1006 — Grok

| id | file | mutation | failing test |
|---|---|---|---|
| T-1006-M1 | packages/usage/src/sources/grok.ts | the Grok title left out the plan, so the row read only "Grok" | `the Grok title names the plan the answer gives, and nothing more` |
| T-1006-M2 | packages/usage/src/sources/grok.ts | what is used was stored as what is left, so a window 5.6% used read 94% left | `grok usage becomes the plan and one weekly window` |
| T-1006-M3 | packages/usage/src/sources/grok.ts | every period became the reply's `7d` label | `a period becomes the reply's label, and an unknown one keeps its own words` |
| T-1006-M4 | packages/usage/src/sources/grok.ts | the reset time was left out of the one window | `grok usage becomes the plan and one weekly window` |
| T-1006-M5 | packages/usage/src/sources/grok.ts | a failed `grok usage` gave a generic line instead of its own first error line | `a signed-out grok gives its first error line and no numbers` |
| T-1006-M6 | packages/usage/src/sources/grok.ts | a status other than `ok` was read as an allowance | `text that is not an allowance, and a status other than ok, give no numbers` |
| T-1006-M7 | packages/usage/src/sources/grok.ts | a shape this plugin does not know gave the signed-out reason | `text that is not an allowance, and a status other than ok, give no numbers` |
| T-1006-M8 | packages/usage/src/sources/grok.ts | the run was given another timeout instead of the reading's | `a grok that never answers is stopped and the reading says so` |
| T-1006-M9 | packages/usage/src/sources/grok.ts | Grok counted as set up without a `grok` on the machine | `a grok that is not on the machine is not a subscription` |
| T-1006-M10 | packages/usage/src/index.ts | the default sources left Grok out | `the plugin reads Grok among its subscriptions` |
| T-1006-M11 | packages/usage/src/index.ts | `grokCommand` was ignored, so the setting never chose the grok | `the settings say which programs, file and OpenCode address are used` |
| T-1006-M12 | packages/usage/usage.schema.json | the schema file lost `grokCommand`, so it no longer said what the plugin's settings schema says | `the schema file in the package says what the plugin's settings schema says` |
| T-1006-M13 | packages/usage/src/sources/grok.ts | the JSON parse catch threw instead of giving the signed-out reason, so team-managed text crashed the reading | `a team-managed plan says it has no limits to read, and gives no numbers` |

## T-1007 — follow-ups of the Grok review

| id | file | mutation | failing test |
|---|---|---|---|
| T-1007-M1 | packages/usage/src/sources/grok.ts | an answer with a non-null `partialFailure` was kept as a full reading, so its numbers showed as the whole picture | `a reply that read only part of the plan gives its reason and no numbers` |

## Corrections

A row is appended and never edited, so a row that reads wrong is corrected
here instead.

T-1006-M2's effect is the other way round: the mutation stores what is left as
what is used, so a window 5.6% used reads 6% left. `94% left` is the correct
reading, not the mutant's.
