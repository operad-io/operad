# Mutation records — `access-match`

Rows whose mutation broke code in `packages/access-match/`, in the order they
were recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format
and the row fields.

## TK0015 — pi worker

| id | file | mutation | failing test |
|---|---|---|---|
| TK0017-M1 | packages/access-match/src/command.ts | `\|` removed from the split operators | `split operator "\|" reaches the part after it` |
| TK0017-M2 | packages/access-match/src/index.ts | relative paths joined to `cwd` without resolving `..` | `~ is expanded, relative paths are joined to cwd, and .. is resolved` |
| TK0017-M4 | packages/access-match/src/command.ts | `xargs` and `eval` not seen as inline code | `inline code xargs is refused though no rule names it` |

| id | file | mutation | failing test |
|---|---|---|---|
| T-0025-M9 | `packages/access-match/src/index.ts` | a command grant covered any call that began with its value | `a grant covers the call that equals its value exactly` |
| T-0025-M16 | `packages/access-match/src/index.ts` | a path grant covered every path tool | `a path grant covers the tool the person approved and no other` |
| T-0063-M1 | `packages/access-match/src/summary.ts` | a command was cut at 5000 characters instead of 500 | `a bash call summarizes to its command on one line, cut at 500 characters` |
| T-0063-M2 | `packages/access-match/src/summary.ts` | a call the profile denies showed its argument instead of saying it was denied | `a call the profile denies is logged as denied, never its arguments or reason` |
| T-0063-M3 | `packages/access-match/src/summary.ts` | secret values were not masked by value | `bash command: env secret by value` |
| T-0063-M4 | `packages/access-match/src/summary.ts` | the minimum length of an environment secret was 1 instead of 6 | `bash command: env secret under 6 characters stays` |
| T-0063-M5 | `packages/access-match/src/summary.ts` | a leading assignment with a substitution was shown instead of withheld | `bash command: command substitution` |
| T-0063-M6 | `packages/access-match/src/summary.ts` | the shell-word reader took an unbalanced quote as readable | `bash command: unbalanced single quote` |
| T-0063-M10 | `packages/access-match/src/summary.ts` | `firstErrorLine` skipped the secret-value masking | `an error line masks secret values, from the store and from the environment` |
| T-0063-M11 | `packages/access-match/src/summary.ts` | a denied call dropped the rule name | `a call the profile denies is logged as denied, never its arguments or reason` |
| T-0187-M1 | packages/access-match/src/index.ts | `askCommands` was checked before the deny rules, so an ask won over a deny | `deny wins over ask, and ask wins over allow` |
| T-0187-M2 | packages/access-match/src/index.ts | inline code (`$(…)`) did not ask while `askCommands` was set | `inline code asks while askCommands is set and is allowed without it` |
| T-0187-M12 | packages/access-match/src/index.ts | `write` and `edit` calls were not judged against `askPaths` | `a write or edit to an askPaths path asks with the path and the tool` |
| T-0188-M8 | packages/access-match/src/index.ts | readOnly no longer made writes in the working directory ask | `a read-only working directory asks about a write under it, and only a write` |
| T-0188-M21 | packages/access-match/src/readonly.ts | a command with an output redirect (`>`, `>>`, `&>`) counted as read-only | `everything else is not read-only: redirects, tee, sed -i, cp, mv, git writes, a pipeline whose last stage writes` |
| T-0188-M22 | packages/access-match/src/index.ts | a read-only directory no longer asked about a command that is not on the allowlist | `a read-only directory asks about a command that is not on the allowlist, and lets a reading one run` |

## T-0240 — a log keeps a command's lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M7 | packages/access-match/src/summary.ts | `keepLines` was ignored, so a command was flattened to one line | `a bash call keeps its lines when the log asks for them, still cut at 500 characters` |

## T-0240 — rework: multi-line log commands and code spans

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M12 | packages/access-match/src/summary.ts | blank lines of a command were dropped when its lines are kept | `a bash call keeps its lines when the log asks for them, still cut at 500 characters` |

## T-0240 — rework 10: turn ends and blank command lines

| id | file | mutation | failing test |
|---|---|---|---|
| T-0240-M16 | packages/access-match/src/summary.ts | leading and trailing blank lines of a kept command were dropped | `a bash call keeps its lines when the log asks for them, still cut at 500 characters` |

## T-0282 — shell expansion in bash paths

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M1 | packages/access-match/src/index.ts | `expandWord` stopped replacing `$HOME` and `${HOME}`, so `cat "$HOME/.ssh/id_rsa"` read as a relative path | `denyPaths follows ~, $HOME and ${HOME} in a bash command, quoted or not` |

## T-0282 — rework 1

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M2 | packages/access-match/src/index.ts | `cdTarget` stopped skipping `builtin` and `command`, so `builtin cd "$HOME"` left later paths on the call's cwd | `brace expansion and positional parameters ask; builtin and command wrappers still track cd` |

## T-0282 — rework 3

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M3 | packages/access-match/src/index.ts | `cdTarget` skipped only a lone `-L` or `-P`, so `cd -LP "$HOME"` took `-LP` as the target | `extended globs in a directory component ask; combined cd options are not the target` |

## T-0282 — rework 5

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M4 | packages/access-match/src/index.ts | `pushd +1` was read as a relative directory `+1` instead of leaving the directory unknown | `pushd and popd operands: the directory stack is not tracked, so the directory becomes unknown` |

## T-0282 — rework 6

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M5 | packages/access-match/src/index.ts | `pushd -n` was not recognised, so its operand moved the tracked directory | `an unknown directory covers the command name; pushd -n keeps the directory; $'…' words are read` |

## T-0282 — rework 8

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M6 | packages/access-match/src/index.ts | a glob in a cd target was no longer asked about, so `cd /tmp/*` was read as a literal directory | `globs: a cd target with one asks; other words are refused when the pattern can reach a denied path` |

## T-0282 — rework 9

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M7 | packages/access-match/src/index.ts | a bracket class ended at the first `]`, so `[[:punct:]]ssh` was read as a one-letter class followed by `]ssh` | `a POSIX character class in a glob can reach a denied path` |

## T-0282 — rework 11

| id | file | mutation | failing test |
|---|---|---|---|
| T-0282-M8 | packages/access-match/src/index.ts | a part starting with `{` was read as a plain command, so a `cd` inside a brace group kept the directory known | `the directory is unknown after anything that can change it but is not modelled: later relative paths ask` |
| T-0282-M9 | packages/access-match/src/index.ts | `checkGlob` never refused, so a glob whose literal prefix reaches a denied entry was allowed | `a glob is judged by its literal prefix: refused when it can reach a denied path, asked when unsure` |
| T-0327-M10 | packages/access-match/src/index.ts | an unknown MCP tool was allowed instead of asking as a write | `an MCP tool is under the profile when it has allowMcp: a listed tool runs, any other asks as a write` |
| T-0339-M8 | packages/access-match/src/index.ts | `readPaths` let no read through a deny | `readPaths lets a read through a deny of its ancestor and nothing else` |
| T-0339-M9 | packages/access-match/src/index.ts | a write under `readPaths` no longer asked | `a write under readPaths asks, where no deny covers it; a write elsewhere is as before` |

## T-0355 — MCP follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0355-M2 | packages/access-match/src/index.ts | an absent `allowMcp` was read as an empty list, so MCP calls were put under the profile and asked | `an MCP tool is not under the profile when allowMcp is absent` |

## T-0366 — allow_always in the access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0366-M1 | packages/access-match/src/index.ts | `match` ignored the `alwaysAllow` entry for an asked command | `an always-allowed command lets the exact command and cwd through without asking` |
| T-0366-M14 | packages/access-match/src/index.ts | the early MCP return ignored an `alwaysAllow` command entry, so an unlisted MCP tool asked again | `an always-allowed command entry lets the exact MCP tool in the same cwd through` |

## T-0507 — reading commands and never-written redirects

| id | file | mutation | failing test |
|---|---|---|---|
| T-0507-M1 | packages/access-match/src/readonly.ts | `cd` was left off the reading programs, so a `cd <dir>` part was not read-only | `the two commands from C-0022 only read` |
| T-0507-M2 | packages/access-match/src/readonly.ts | a redirect to a file was skipped like one to `/dev/null` instead of refusing the command | `a redirection that writes nowhere is allowed, and any other is not` |
| T-0507-M3 | packages/access-match/src/readonly.ts | `printf -v` was no longer a writing option | `a redirection that writes nowhere is allowed, and any other is not` |

## T-0508 — a worktree yes answers again, and git -C reads

| id | file | mutation | failing test |
|---|---|---|---|
| T-0508-M1 | packages/access-match/src/readonly.ts | `git -C <dir>` was refused before its reading subcommand was read | `commands that only read are on the read-only allowlist` (and `git -C still has its directory checked by the path rules`) |

## T-0509 — reading command and chat follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0509-M1 | packages/access-match/src/readonly.ts | `sort --compress-program` was not a writing option, so a command that runs a program counted as reading | `a redirection that writes nowhere is allowed, and any other is not` |

## T-0525 — chat access levels

| id | file | mutation | failing test |
|---|---|---|---|
| T-0525-M1 | packages/access-match/src/index.ts | `ask` no longer asked about every write | `ask asks about every write and every command not known to only read` |
| T-0525-M2 | packages/access-match/src/index.ts | `edits` no longer asked about a write outside the working directory | `edits lets a write inside the working directory pass, asks outside it, and asks about a command not known to only read` |
| T-0525-M3 | packages/access-match/src/index.ts | `full` asked about a command not known to only read | `full adds no ask, while the profile's denies and own asks still hold` |
| T-0525-M4 | packages/access-match/src/index.ts | `withAccessLevel` did not make `plan` read-only | `withAccessLevel keeps the profile, sets the level, and makes plan read-only` |

## T-0532 — the built-in default access profile

| id | file | mutation | failing test |
|---|---|---|---|
| T-0532-M1 | packages/access-match/src/index.ts | `~/.ssh` was left out of the built-in default's `denyPaths` | `the built-in default is exactly the list every chat and step starts from` |
| T-0532-M2 | packages/access-match/src/index.ts | `withAccessLevel` composed a level into the profile without the built-in default | `every level, full included, keeps the default's deny and ask rules` |

## T-0535 — a task worker starts from the default's denies, not its asks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0535-M1 | packages/access-match/src/index.ts | `withDefaultAccess` ignored `defaultAsks: false` and always used the full built-in default | `a task worker keeps the default's denies, not its asks` (and `a flow profile still adds its own asks when the default's asks are left out`) |
| T-0535-M2 | packages/access-match/src/index.ts | inline code was always refused while `denyCommands` was set, even when `askCommands` was set to ask about it | `a chat at full still asks for git push and for inline code` (and `a generated step with no profile gets the default asks`) |
| T-0535-M3 | packages/access-match/src/index.ts | `defaultDenies` left `~/.ssh` out of its `denyPaths` | `defaultDenies is exactly the default's deny lists` |

## T-0533 — background outward writes
| id | file | mutation | failing test |
|---|---|---|---|
| T-0533-M1 | packages/access-match/src/index.ts | a background run no longer turned a matching outward command into an ask | `a background run asks about git push with the remote and branch as its target` |
| T-0533-M2 | packages/access-match/src/outward.ts | an allowlisted target no longer stopped the question | `an allowlisted target is not outward; a person-started run never asks for one` |
| T-0533-M3 | packages/access-match/src/outward.ts | every answer except a rejection let an outward write through | `send once is the only answer that lets a background message go; reject refuses it` |
| T-0533-M12 | packages/access-match/src/index.ts | a background MCP call with no `allowMcp` was allowed without asking | `a background MCP call asks with the default profile, which has no allowMcp` |
| T-0542-M1 | packages/access-match/src/index.ts | a task worker profile asked again about a command whose paths the matcher cannot follow | `a task worker is never asked or refused for what the matcher cannot follow` |

## T-0534 — target grants for a background outward write

| id | file | mutation | failing test |
|---|---|---|---|
| T-0534-M1 | packages/access-match/src/outward.ts | the guard skipped the target grant lookup, so the next run asked again | `always for this flow and target records who and when, and the next run to the same target does not ask` |
| T-0534-M2 | packages/access-match/src/target-grants.ts | every definition got the same digest, so an edit and a revert could not make a new identity | `an edited flow asks, and reverting the edit asks again` |
| T-0534-M3 | packages/access-match/src/target-grants.ts | a grant matched any target of the flow definition | `another target asks` |
| T-0534-M4 | packages/access-match/src/target-grants.ts | revoking kept every grant | `revoking the target makes the next run ask` |

## T-0556 — full access runs what the matcher cannot follow

| id | file | mutation | failing test |
|---|---|---|---|
| T-0556-M1 | packages/access-match/src/index.ts | `full` was not treated like a task worker for a command the matcher cannot follow, so it still asked | `a chat at full runs a command the matcher cannot follow, where edits still asks` |
| T-0556-M2 | packages/access-match/src/index.ts | the inline-code and unresolved-redirect fallbacks still asked at `full` | `a chat at full runs a command the matcher cannot follow, where edits still asks` |
| T-0556-M3 | packages/access-match/src/summary.ts | a question still hid a command the log could not read | `a question shows a command the log cannot read, with its lines kept and a secret masked` |
| T-0556-M4 | packages/access-match/src/index.ts | the visible content of inline code and substitutions was not checked for a deny at `full` | `a chat at full still refuses a deny its inline code plainly shows` |

## T-0557 — full access asks follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0557-M1 | packages/access-match/src/summary.ts | a question showed a leading assignment value unmasked when the command could not be read | `a question masks the leading assignment values of a command the log cannot read` |

## T-0558 — a chat's access level is live

| id | file | mutation | failing test |
|---|---|---|---|
| T-0558-M1 | packages/access-match/src/index.ts | `liveAccess` returned the startup profile instead of reading the live-level file | `a chat's live access level > is read again from its file, so a lowered level asks the next call` |
| T-0558-M10 | packages/access-match/src/index.ts | `liveAccess` took any readable level file, even one that no longer held the chat directory deny | `a chat's live access level > a level file that drops the chat directory deny is ignored` |

## T-0670 — full access asks nothing

| id | file | mutation | failing test |
|---|---|---|---|
| T-0670-M1 | packages/access-match/src/index.ts | `askCommands` still asked at `full` | `at full only a deny and readOnly stop a call; ask rules and outward questions apply below it` |
| T-0670-M2 | packages/access-match/src/index.ts | `askPaths` still asked at `full` | `at full only a deny and readOnly stop a call; ask rules and outward questions apply below it` |
| T-0670-M3 | packages/access-match/src/index.ts | a background outward command still asked at `full` | `at full only a deny and readOnly stop a call; ask rules and outward questions apply below it` |
| T-0670-M4 | packages/access-match/src/index.ts | an unlisted MCP tool still asked at `full` | `full runs an MCP tool the profile would ask about below it` |
| T-0670-M5 | packages/access-match/src/outward.ts | `guardOutward` still asked at `full` | `a background chat at full asks nothing outward; below full it still asks` |
| T-0874-M1 | packages/access-match/src/index.ts | the default git config and hooks denies counted only at the top of the working directory | `a nested git config or hook is refused at every level, reads included` |
| T-0874-M2 | packages/access-match/src/index.ts | a write elsewhere in a git directory was not refused below `full` | `below full every write to a git directory or file is refused; reading stays` |
| T-0874-M3 | packages/access-match/src/index.ts | `edits` let a write to claude's configuration pass | `claude's own configuration asks at edits and below, and not at full` |

## T-0909 — operad commands that remove something are asked about

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M10 | packages/access-match/src/index.ts | the default asked about no `operad` command | `an operad command that removes something > is asked about by a step with no level, and a command that removes nothing is not` |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/access-match/src/index.ts | the git-directory write refusal counted only paths below the working directory | `a write to a git directory outside the working directory is refused below full` |
| T-0952-M2 | packages/access-match/src/index.ts | a deny compared paths with letter case, so a differently cased path passed | `a deny compares a path the way the disk reads it` |
| T-0952-M3 | packages/access-match/src/index.ts | a path named only as an exclusion counted as a write to `.git` | `a path named only as an exclusion is not a write to it` |
| T-0987-M1 | packages/access-match/src/index.ts | the live file did not keep the folder the reply runs in | `a relative path resolves against the folder the reply runs in now, not the chat's own` (`packages/chat/test/attach-command.test.ts`) |
| T-0987-M2 | packages/access-match/src/index.ts | a change of level dropped the folder the reply runs in | `is read again from its file, so a lowered level asks the next call` (`packages/access-match/test/live-access.test.ts`) |
