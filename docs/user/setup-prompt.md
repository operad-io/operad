---
description: Setup Dev: have your bot read a repository and propose the settings that turn dev on for it.
---

# Setup Dev

Setup Dev (配置开发流程) turns operad's dev on for one repository. A new home has `dev`, `shell` and `pool` on (a home made earlier may not); Setup Dev has your bot read the repository's CI and scripts and propose the settings, and what to turn on. Nothing changes until you approve it.

Start it in any of these ways:

- Run `operad` in the repository's folder and say "set up dev for this folder" (给这个文件夹配置开发流程) to the default bot. The terminal client tells that bot where you started it.
- Say it in a bot chat: "set up dev for ~/code/myrepo". The bot's agent knows how to propose it. In the app, in another bot's chat, and when you ran `operad` in your home directory or in the operad home, name the folder this way.
- Type `/setup dev ~/code/myrepo` in a bot chat. Every plugin that ships a setup guide has its own Setup <name> this way: `dev`, and the harnesses `claude`, `codex`, `pi`, `agy` and `grok` (such as `/setup codex` for an agent that is not set up), and `terminal` while its package is not installed.
- Run the bot's Setup Dev action from the new-object entry, giving the repository's directory, which opens a bot chat whose first message shows only its title, `Setup Dev (<folder>)`; the agent receives the prepared prompt below with it. On the command line: `operad bot:setup-dev <bot> --path <repository directory>`.

The bot reads the repository and runs its checks under the chat's access level, so it asks as any chat does (see [access](access.md)); Setup Dev gives it no extra permission. It does not write `.operad/dev.json` itself. It proposes, and you see one pending item for the repository. `Review` shows the plugins that would be turned on (`dev`, `shell` and `pool`, those that are off), the `.operad/dev.json` that would be written and, when there is one, the file it replaces. `approve` turns the plugins on, writes the file and registers the repository, so `operad dev repo list` shows it a moment later, after `serve` reloads. `reject` changes nothing.

The bot does not ask which way you want to work. When a git folder already has a `.operad/dev.json`, the proposal keeps how it works now, whatever the bot wrote: the file's `workIn`, or a separate folder for each piece of work (`worktree`) when the file sets none. A folder with no `dev.json` gets `branch`: the agent makes a new branch in your folder and works there one thing at a time (best not to edit the folder meanwhile). To have the other way before you approve, choose "Change something" and say so; the bot proposes again with it, and `Review` shows the file before and after. Working in your folder runs one thing at a time, so a proposal for it whose workers of a pool add up to more than 1 is refused; the bot asks which one to keep. The bot's result says in one sentence which way is in use and how to switch: when no task is running or holding the folder (and, to go back to your folder, no task's folder is left), ask the bot to change `workIn` in the repository's `.operad/dev.json` (see [dev](dev.md#where-a-task-works)). A folder without git can only work in place.

The folder does not need git: with no git, or on a machine without the git program, it is set up as it is, works in place and is not asked about git; git is needed only when a task is created. It may be a git repository with no remote: merges then stay in the local main branch. A folder inside another git repository is refused, and the answer names the repository's folder to use instead. Every key the bot may write is described in [dev](dev.md). Read what it proposes before you approve it: the checks in `gate.commands` judge whether a change is good enough to reach review, so they should be the ones you trust. Commit `.operad/dev.json` afterwards; operad reads it from the main clone. Every guide asks its questions as choices in the chat and never tells you to run an `operad` command.

This is the prompt the bot is given, with the bot and the directory filled in:

```text
Set up operad's dev for the repository at <repository directory>. dev is operad's way of running coding
agents through verified flows (plan, work, verify, review, merge). Your job is to write a
correct `.operad/dev.json` for this repo and propose it. Do not change source code, do not
write the file yourself, do not commit, push or start anything. Reply in the language I write
to you in.

How to talk to me:

- Ask every question that has choices with your question form (`AskUserQuestion` in claude,
  `request_user_input` in codex, `operad_ask` in pi), never as a list in your reply for me to
  type an answer to. Only when you have no such tool, ask one short question that names the
  choices.
- When something is mine to do outside this chat, say exactly what to do, then ask with the
  form, with the choices "Done" and "I need help". On "Done", check again.
- Never tell me to run an `operad` command.
- Start by saying how many steps are left for me: two (approve the proposal, commit the
  file), or only approving it when <repository directory> is not a git repository.
  After each one, check it and say how many are left.

Reference, if you need a key's details: https://operad.io/docs/dev/ (the full key table)
and https://operad.io/llms.txt.

1. Look at the folder. If <repository directory> has a `.git` entry, run `git remote -v` and find the
   main branch name there. A folder with no git, a machine without the git program, and a
   repository with no git remote are all fine: do not run `git` in a folder that is not a
   repository, do not ask me about git, and leave `remote` out of the file. If <repository directory> is
   inside another git repository, tell me that repository's folder and stop. Check which
   agents are on PATH: `claude`, `pi`. When none is, operad's own pi is the agent.

2. Find this repo's checks. Read CI config (.github/workflows, .gitlab-ci.yml, ...), the
   Makefile, package.json scripts, pyproject, Cargo.toml or whatever applies. Choose the
   commands that CI runs to judge whether a change is good: tests, typecheck, lint, build.
   Each must exit non-zero on failure. Order them fast to slow. Run each once on the
   current checkout; if one already fails on main, tell me instead of hiding it. If the
   repo has no checks, say so and leave `gate.commands` empty.

3. Find what a fresh checkout needs. Each task runs in a fresh checkout, so dependencies
   are not there. Put the install step in `prepare` (for example
   `bun install --frozen-lockfile` or `npm ci`), only if the repo needs one.

4. Write the `.operad/dev.json` text. Use only keys that matter; keep it small. Use the
   `workers` form, never the old `worker` form:

   {
     "name": "<repo name>",
     "remote": "<remote, left out when the repository has none>",
     "mainBranch": "<main branch>",
     "workIn": "branch",
     "workers": { "<agent>": { "use": "<agent>/agent", "args": [] } },
     "prepare": [ ... ],
     "gate": { "commands": [ ... ], "commandTimeoutSecs": 1800 },
     "reviewer": { "use": "<agent>/agent", "args": [] }
   }

   - Workers and reviewer: use agents that are actually installed. If two or more are
     installed, use a different one for the reviewer than for the worker. `use` is
     `<plugin>/<step>`, such as `claude/agent`, `pi/agent`, `codex/agent`.
   - `workIn`: when <repository directory> is a git repository that has a `.operad/dev.json`, keep how it
     works now: the file's value, or `"worktree"` when the file sets none, and the file's
     `concurrency`. Only when there is no such file, it is `"branch"`: the agent makes a new
     branch in my folder and works there, one thing at a time. Do not ask me which way to
     work. With `"branch"`, leave out `concurrency`.
   - Leave `autoDefault` out: a task starts once I confirm it, and nothing merges without me.
   - Do not invent model names or flags. Leave `args` empty unless I give you some.

5. Propose it. Call the operad `command` tool with plugin `bot`, verb `setup-dev`,
   arguments `default` and `<repository directory>`, and the `.operad/dev.json` text as its input. It makes
   a pending item that shows in this chat and in Pending; nothing is turned on or written
   until I approve it. If it refuses, fix what it names and call it again.
   Only when I asked in this chat to work the other way, add the arguments `--work-in` and
   `branch` or `worktree` after `<repository directory>`, on this and every later proposal; without them a
   folder that has a `.operad/dev.json` keeps how it works now. With `branch`, the workers of
   each pool must add up to 1: when they add up to more, ask me which one to keep, and leave
   it with no `count` above 1.

6. Report. Show me the `.operad/dev.json` you proposed, say in one line why you chose each
   check command, worker and reviewer, and list anything you were unsure about. Say in one
   sentence, in plain words, which way of working is in use and how to switch later. With
   `"branch"`: work happens on a new branch in my folder, one thing at a time (best not to
   edit the folder meanwhile), and when no task is running or holding the folder I can ask you
   to change `workIn` in `.operad/dev.json` so that each piece of work gets its own separate
   folder. With the other value: each piece of work gets its own separate folder, and when no
   task is running and no task's folder is left I can ask you to change `workIn` in
   `.operad/dev.json` so that work happens in my folder, one thing at a time. Do not use the
   words clone, worktree or concurrency. When <repository directory> is not a git repository, say only which
   way it works.

7. Ask me with the form to approve it, with the choices "Done" (I approved it), "Change
   something" and "I rejected it". On "Change something", ask what, then propose again. On "I
   rejected it", stop. On "Done", check: call the operad `command` tool with plugin `bot`, verb
   `setup` and the arguments `default`, `dev` and `<repository directory>`, and with plugin `dev`, verb `repo`
   and the argument `list`. It is registered when the list names <repository directory>; that can take a
   moment. If it is not there, say what you found, point me to Pending, and ask again.

8. When <repository directory> is a git repository, ask me to commit `.operad/dev.json` (operad reads it
   from the main clone): in a terminal in <repository directory>, `git add .operad/dev.json`, then
   `git commit -m "Set up dev for operad" .operad/dev.json`, or the same in the git app I
   use. Ask with "Done" and "I need help". On "Done", check that
   `git ls-files --error-unmatch .operad/dev.json >/dev/null && git diff --quiet HEAD -- .operad/dev.json`
   exits 0: the file is tracked, and neither staged nor changed after the commit. It fails for
   an ignored file, a file only added, or a tracked file with uncommitted changes.
```

When you are ready, go back to the chat and say what you want done, such as "add a greeting to <repository>". You do not need to type `operad serve` or a dev command.
