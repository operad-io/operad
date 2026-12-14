# Changelog

All notable changes to operad are written here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and operad uses
[Semantic Versioning](https://semver.org/). Every `@operad-io` package carries
the same version.

## [Unreleased]

### Added

- The `grok` harness ships with operad: `operad plugin enable grok` lets chats, routines and tasks use your own Grok Build CLI over ACP, with `grok agent stdio`. A new home leaves it off, `operad init` and `operad doctor` look for it as they do for codex, and its setup guide walks through enabling it, installing Grok and logging in. A run turns Grok's own memory, subagents and telemetry off. A chat uses grok at the `full` access level only (so `/access full` then `/agent grok`), because Grok runs some calls without asking; at full every deny the profile has becomes one of Grok's own deny rules, which beat the person's own allow rules. Grok's built-in X tools and web search stay on as read-only network tools so a chat or a routine can search X, and a refused call ends the reply with a reason. A default chat or task never chooses `grok` ahead of `claude`, `codex` or `pi`.
- The `agy` harness ships with operad: `operad plugin enable agy` lets chats, routines and tasks use your own Google Antigravity CLI over ACP. A new home leaves it off, `operad init` and `operad doctor` look for it as they do for codex, and its setup guide walks through enabling it, installing Antigravity and logging in. A default chat or task never chooses `agy` ahead of `claude`, `codex` or `pi`.
- The `tailscale` plugin joins a tailnet from inside `operad serve`: it is off in a new home, and `operad tailscale:on tailscale` starts it. Tailscale serves its tailnet address itself and proxies to a loopback proxy in the plugin, which forwards to `serve`; the bearer token is still required. The caller must be the device owner, a listed tailnet user, or a listed tag. A login that waits is a pending item, and the plugin's page has the actions `on`, `off`, `login` and `logout`. Its status section also reports HTTPS off when the tailnet has no certificates. While the device has an `https` URL, `operad pair` puts that URL in the pairing code and prints the reachable LAN address beside it as a `lan` line; with HTTPS off it keeps the LAN address in the code. The library installs with operad from prebuilt platform packages, so no Go toolchain is needed: macOS 13 or later on arm64 and x64, and Linux x64 and arm64. Windows is not supported yet.

## [0.6.2] - 2026-12-06

operad itself is unchanged from 0.6.1; the change is in the desktop app, which
updates itself from now on: it checks for a new version when it starts and every
six hours, downloads it in the background and asks before it restarts, and
Settings > About shows the version and Check for updates. A person on 0.6.1 or
older downloads the app once more.

## [0.6.1] - 2026-12-02

The release makes a task you cancel leave Pending at once, also when an operad
started before 0.6.0 is still running, and says which plugin to turn on when a
list needs a plugin that is off.

### Fixed

- A task you cancel leaves Pending at once, also when an operad started before 0.6.0 is still running. Before, that older operad could leave the cancelled task waiting in Pending. Cancelling a draft plan leaves Pending too.
- A list whose plugin is off, such as chats with the chat plugin off, says no loaded plugin shows them and names `operad plugin enable <name>`; over HTTP it answers `404` with code `type-not-loaded`.
- On a Chinese computer the first chat of a new home is titled 设置 Operad Bot.

## [0.6.0] - 2026-12-02

The release upgrades operad's plugin store on its first start, after keeping the
old one beside it, and makes `operad serve` use far less CPU. A reply shows what
it cost, a chat can change its agent with `/agent`, a person's search reaches
every chat, and the README Quickstart is three steps.

### Added

- A chat can change its agent: `/agent claude` in the chat, or `chat:agent C-0001 --agent claude`. The next reply starts a new session of the new agent from the chat's transcript, and switching back to an agent the chat used before resumes that agent's own session with only the messages it has not seen. A reply being written is not interrupted; after the change the model and effort go back to the new agent's defaults, and the chat's cost keeps adding up.
- A chat's agent can ask you a question as a form: each question takes a choice, your own words where it takes them, or a skip. The form waits in Pending and in the chat it belongs to, and an answer you give late still reaches the agent. Telegram sends one message per question, with a Skip button and a reply for your own words.
- Setup guides ask in the chat: `/setup <plugin>` or a worded request shows each step as a choice in your language and never tells you to run an `operad` command. There is a guide for `telegram` too, and a guide works for an agent that is not set up yet.
- Setup Operad Bot: in a new home the default bot speaks first, once its agent is signed in, and asks what to call the bot and what to call you. Either question can be skipped, another name for the bot becomes a proposal, and `/setup bot` runs it by hand.
- Connect Telegram from a chat: press **Connect Telegram** or type `/setup telegram`, paste the bot token in a hidden field, then pick your account by name. The token never enters the chat or history, and a proposal adds the account to `telegram.users`.
- Ask for a change in a bot chat: the bot makes a plan with one task and tells you what the task's brief says. Nothing starts until you confirm, and the plan's commands show at the end of the chat, as buttons in Telegram too. The agent can confirm only when you list `dev:confirm` in `mcp.actions`.
- A bot or a setup guide can propose turning a plugin on or off, or changing one of its settings; you see the plugin, the setting and the value before and after, and nothing changes until you approve it. Turning a plugin on also turns on the plugins it needs and installs its package. Settings that say who or what may be reached, or hold a secret, stay yours.
- operad's docs ship with the install: an agent reads this manual with the `read` tool as `operad-docs:<page>`, a page at a time, and a bot chat starts by telling its agent which page answers what.
- The `read` tool reads a public web page, at any access level, following at most five redirects and returning text only. It uses the proxy variables of its environment, including SOCKS5 and `NO_PROXY`, and refuses a loopback or private address, also through a redirect.
- A routine may name its agent, so a bot on `pi` can run one routine on `claude` with `sonnet`; the model is checked against that agent when it is set, and a run that cannot start is a failed run. A routine's row says when one of its runs is going, and its page shows that run first, live.
- A proposal a bot's agent made shows in the chat that caused it, and a bot's login item shows with the chats whose message waits for it, together with the questions its login asks; answering there or in Pending is the same answer.
- An agent can set and cancel a follow-up in its own chat only; a lead has no follow-ups of its own.

#### For plugin authors

- A command declares `stdin` to take text from the command line's stdin and `agentMayRun` to say which of its uses an agent may run; `ctx.caller` names the object whose agent called it, and `ctx.harnessModelsReady(harness)` waits for a harness's first model list.
- A plugin declares `waitCovers` to name the objects a waiting run's item shows with, and a standing item may list the `actions` it offers.
- An object type can declare the entries a `put` writes with its change, and `declare` takes them and an `indexValues` function; a changed value larger than `OMIT_LIMIT_BYTES` is recorded by name only and folds to `OMITTED`.
- `@operad-io/engine/platform` has `findProgram`, which finds a program the way the command line does; `setPageCache`, which opens a database with a 64 MiB page cache; and the Windows process-tree, named-pipe and detached-start helpers.
- Settings change through `previewSetting` and `applySetting`, and `addOfferedPlugin` writes an entry for a shipped plugin that `config.json` does not name.
- `MAX_QUESTION_ANSWER_TEXT` is the longest text one answer of a form may hold.

### Changed

- On the first start of this version operad's plugin store is upgraded. Before it starts, the store copies itself to `plugins.sqlite.v2-backup` next to it, keeps a copy that is already there, and says where in the log; that copy is the store as the previous version left it. An older operad then refuses the upgraded store and says to upgrade operad, and the desktop app of this version ships the matching operad, so update the app to open a home this version has started.
- `operad serve` uses much less CPU: it reads only the objects that changed instead of every object on each pass, answers a list from an index rather than scanning, and keeps what it learns about git and about the agents for a short time. A long history costs no more than a short one.
- A search from a shell, the app or another client reaches every bot's memory and chats; a search from inside a bot's working directory still reaches only that bot.
- A bot chat starts at `edits` unless the bot's `accessLevel` says otherwise, so a write in the bot's own directory, `memory/instructions.md` included, runs without a question; a write outside it, and a write to the shared wiki, still asks.
- A bot's working directory may not be the same as another bot's, or hold it: both bots are refused, with a message that names them, until a `cwd` is changed; the other bots work.
- Files that can run a command are held back. A `config` file or a `hooks` directory inside any `.git` directory is refused at every level, for reading and for writing, and below `full` every write to a `.git` directory or file is refused with no question. Below `full`, a write to anything in a `.claude` directory or to an `.mcp.json` asks. operad's own git commands run no hooks, filters or external diffs that a memory or wiki repository configures.
- A new plan starts at auto `run`: once you confirm it, `serve` starts its tasks with no other step, and each one still waits for you at the merge. A repository that wants its tasks started by hand sets `"autoDefault": "off"` in `.operad/dev.json`.
- Setup Dev asks no question about where work is done: a git folder that has a `dev.json` keeps how it works now, a folder with no `dev.json` gets `branch`, and the answer says how to switch. A request for the other way is taken as `--work-in branch|worktree`, and one whose workers add up to more than 1 in a `branch` folder is refused.
- Dreaming, the nightly memory tidy, runs without a pending card by default; a bot that sets `runWithoutAsking` to `false` is asked first.
- `claude` installed after the home was made is turned on by a running `operad serve`, and a `claude` you turned off stays off. A bot that names no agent uses `claude` while it is installed and signed in, else the first agent that can take the chat's access level; when that agent is a signed-out `claude`, another signed-in agent is used instead.
- `operad init` says nothing about a plugin that is only not set up, and ends with ``run `operad` to start chatting``; a bot's login item offers login alone. `operad doctor` says what to do about an agent that is installed but cannot be used.
- The terminal client tells the default bot the folder you ran `operad` in, so "this folder" means it; your home and the operad home are not told, and neither is the folder when you start with `operad tui`.
- A command that takes text on stdin reads it from a pipe, waiting 2 seconds for the first bytes and going on without input when none arrive.
- Only a person answers a question: the MCP `answer` tool runs only a choice that is also an action on the item, under the same allow list, and never answers a question that is yours.
- An agent runs only the commands a plugin opens to it, at every access level. A lead needs `mcp.actions` to name `<plugin>:<verb>`, and a verb it does not know is refused with the list of the plugin's verbs and their arguments.
- `bot mcp` starts nothing: the first approval starts the server once and reads its tools, and a second approval adds it to the bot with each tool's name and description.
- The README Quickstart is three steps: open a chat, set up the dev flow for a project, and say what you want done.

### Fixed

- A `claude` reply's cost is what that reply spent, not what the chat had spent by then, so the cost of a chat adds up as it should.
- A routine whose run was stopped, or was interrupted before its chat opened, finishes, so the routine fires again at its next time.
- A chat keeps its handover text, its waiting questions and its logs when its agent changes.
- `operad serve` reloads when the package it was waiting for arrives, as when another command finished installing `terminal`; a proposal to turn `terminal` on again retries an install that failed.
- Telegram asks for a secret, such as an API key, only in a hidden field and takes no reply for it.
- A plan or a task that a chat caused offers only confirm and cancel, so a chat's agent cannot start it by itself.
- A login's own questions no longer offer a second login beside their answers.
- A bot's access rules compare paths the way the disk does, so on macOS and Windows a path written in other letter case no longer gets past a rule, such as the one that keeps a bot from changing its own skills.
- The refusal to write a `.git` directory covers every directory a bot may write, the shared wiki repository included, not only the folder the bot works in.
- Reading a web page with many links no longer uses memory without limit: links are expanded only up to the size of text the `read` tool returns.
- Stopping a `pi` reply also stops a web page it is reading.
- `operad init` in a home with no plugin set up ends with its next step, and names what to do when no agent on the machine is ready; `operad doctor` lists plugins that are only not set up.

## [0.5.1] - 2026-11-29

The release makes a first start easier: operad installs pi whenever you have
none, a chat whose agent is not signed in says how to sign in, and models are
listed by name. It stops shipping radian, and fixes chat replies that failed
with a plugin installed into your home.

### Changed

- With no `pi` on your `PATH`, operad now installs its own pi also when you have another agent, such as Claude Code. With no Claude Code either, `operad init` and `operad` do it at once; otherwise `operad serve` does it once it is serving, so your first start does not wait. A home you already have gets it the same way, unless you turned pi off. A `pi` on your `PATH` is used as before.
- A download of pi that fails, as with no network, no longer fails `operad init` or `operad`: they say why on a `pi:` line and the next start tries again; with no earlier copy, pi is not set up until then. The same holds for an install that waited too long for another one, or that ended incomplete. A fault on your machine, such as a `plugins/package.json` that is not valid or a refused permission, still fails them.
- operad no longer ships radian. A new home does not turn it on, `operad init` does not look for it, and installing `@operad-io/cli` no longer installs `@operad-io/harness-radian`.
- A home that has radian on keeps starting. operad skips the plugin and says so in one line: ``radian is no longer shipped with operad, so it is skipped; to use it, run `operad plugin add @operad-io/harness-radian`, or turn it off with `operad plugin disable radian` ``. `operad init` and `operad doctor` do not fail for it. `plugin add` installs the package and turns the entry off, keeping its settings; `operad plugin enable radian` turns it on. A running `operad serve` takes up both without a restart.
- radian is no longer an agent operad picks by itself. A repository that names no worker takes `claude`, `pi` or `codex`, and `pi` when none is enabled; to keep radian for it, write `radian/agent` as the `use` of its worker and reviewer in `.operad/dev.json`.
- A chat reply that fails because the agent is not signed in to a model now says so and how to sign in, instead of showing the agent's own text: `operad bot:login <bot>` where operad can log the agent in, else the agent's own command, such as `claude auth login`. After signing in, `chat:retry` answers the message again. This works for `claude`, `codex` and `pi`; a client of `operad serve` can [offer a Log in button](docs/user/http.md#a-chats-failed-replies).
- pi's login with an API key lists Anthropic, OpenAI, Google and OpenRouter first, links to the page where the provider's key is made when operad knows it, and says when a key is billed separately from a Claude or ChatGPT subscription. You have five minutes to choose a provider and ten from when the key question opens (`ask.graceSecs` can shorten both). A login that fails says why in the bot's history, and an unanswered question ends it as timed out, not as cancelled.
- Model lists show names: pi's providers and, where pi gives one, its models by their display names, in the terminal client also in the lists you pick from, and as Telegram's model buttons.
- `claude` models are listed by name, such as the product name of the model that `opus` stands for today, together with the full model ids your `claude` offers. Models your chats have stored are unchanged.
- Over [HTTP](docs/user/http.md#installs), a request that has a plugin to install is answered at once (`202`) and `operad serve` finishes the install, so a long download no longer outlasts the request. `GET /v1/plugins` lists each install with its progress and, when it failed, why; turning the plugin off ends its install. A client that waited for the plugin in the answer must read the list instead.

#### For plugin authors

- A step type can declare [`onNoResult`](docs/plugins/steps.md#when-a-step-ends-without-a-result), to say what failed when a step ends without a result.
- `@operad-io/engine/platform` has [`findOnPath`](docs/plugins/platform.md#programs-on-path), which looks a program up past the desktop app's launchers.
- A program that serves the kernel over HTTP itself can [watch plugins start and stop](docs/plugins/events.md).

### Fixed

- With a plugin installed into your home, such as `terminal`, chat replies and other steps no longer fail because that plugin could not be loaded.
- A chat reply that fails before the agent can answer now leaves a line in the chat saying why, and your message stays queued.
- A `pi` chat with no model chosen no longer fails with "No API key found for the selected model", such as after signing in only to ChatGPT: it uses a model of a provider you are signed in to and keeps it as the chat's model. The model list is read again after you sign in.
- operad's own pi runs with the Bun that operad runs on, so it needs no other JavaScript runtime on your machine.
- The `pi` launcher the operad desktop app puts on your `PATH` is no longer taken for a `pi` you installed.
- A client that connects while `operad serve` is still starting gets each plugin's events once that plugin runs, and a request to a plugin that is still starting is answered "try again" (`503`) instead of "not found".
- `operad serve` reloads when another command installed the package it was about to install, such as that of `terminal`.
- A plugin install that the npm registry answers with "not found" now says so, and that the name, the version or the registry is wrong, instead of reading as a network failure.
- Turning a plugin on or off no longer loses a change another command made to `config.json` at the same moment.
- While the program that runs operad is being replaced, as during an update of the desktop app, a change of operad's files is no longer reported as failed at once; operad waits for the program to come back.
- With options after `app-server` in codex's `command` setting, the command for you to run no longer includes them.

## [0.5.0] - 2026-11-27

The release adds terminals that `operad serve` keeps, turns every shipped plugin
on in a new home, keeps a plugin that is not set up quiet and gives each agent a
setup guide, and starts a flow of your home by hand.

### Changed

- A new home turns every shipped plugin on: `chat`, `bot`, `memory`, `cron`, `shell`, `pool`, `dev`, `telegram`, `terminal`, `pi`, `codex` and `radian`, and `claude` when `claude` is on your `PATH` (it needs a download).
- `terminal` does not hold up a start: `operad serve` installs its package once it is serving and reloads. Until then it is not set up (Setup Terminal), and a failed download is tried again at the next start of `serve`.
- A home you already have keeps the plugins it has. A client of `operad serve` lists the shipped plugins it lacks (apart from `chat` and `radian`) as off, and you turn one on there or with `operad plugin enable <name>`.
- A plugin that is not set up is quiet. A harness whose agent is not on the machine is not offered as an agent and asks for no login; `operad init` and `operad doctor` say it is not set up, and its setup guide (`/setup codex`, Setup Codex) walks you through it. Telegram without a token no longer logs a failure at each start of `serve`.
- A repository that names no worker uses the first enabled agent that is on the machine.
- `operad init` installs operad's own pi for the first time only when it finds no `claude`, `pi` or `radian`.
- operad's own pi is now 1.7.0 (was 1.6.0). A home that has the older copy and no `pi` on `PATH` gets the new one from `operad serve`, once it is serving, or sooner from `operad plugin enable pi` or `operad init`. The oldest pi accepted is still 1.5.0. A download that fails is tried again.
- pi 1.7.0 no longer has a telemetry setting, so an opt-out in your own pi settings (`enableInstallTelemetry` or `PI_TELEMETRY`) no longer applies. pi dropped its install and update report, and now always names itself in requests to providers that accept an app name, such as OpenRouter.
- A `claude` or `codex` that is signed out, and a `claude`, `codex` or `pi` that is too old, is `not set up:` in `operad init` and no longer fails it (`init` does not check whether `pi` is signed in). For such an agent `operad doctor` names the next command instead of `operad init`. An enabled plugin that does not load fails `operad init`.
- Creating a plan or a task is faster.
- `operad serve` skips an `http.listen` address the machine does not have, such as one on a network that is down, with a warning, and listens on the others; restart it once the address is back. `operad doctor` reports each such address, the terminal client passes over it, and `operad pair` does not offer it. An address that cannot be opened is reported with its port.
- A question that asks you to run a command, such as pi's ChatGPT login, gives the command on its own, so you can copy it whole: `operad pending`, history, the terminal client, Telegram and the MCP `pending` tool show it that way, and `operad bot login` waits for the question and prints the command. The terminal client also wraps a long question.

### Added

- Terminals, the `terminal` plugin (on in a new home; elsewhere `operad plugin enable terminal`): `operad serve` runs any command or your login shell in any folder, keeps it when a client disconnects, and replays its screen to a client that comes back. A terminal started in a registered repository's folder or in one of its git worktrees says which repository. Starting and using one works only from the machine `serve` runs on. See [terminals](docs/user/terminal.md).
- A setup guide for each of `claude`, `codex`, `pi` and `radian`. The guides of `claude`, `codex`, `pi`, `dev` and `terminal` are readable also while your config does not name the plugin, and the `claude` guide before its package is installed.
- `operad plugin list` says in one line what each plugin gives, and so does the plugin list a client of `operad serve` reads.
- `operad start home:<name>` runs a [flow of your home](docs/user/home-flows.md) once, now, with optional `--params`, and history says who started it. `operad flows --json` shows each flow's steps, and a client can list flows and start one over [HTTP](docs/user/http.md#flows).

#### For plugin authors

- A plugin whose `start` sends no event can declare `startsWithoutRules`, to be started by `operad serve` also when the trigger rules cannot be loaded. The context of `start` can read the registered repositories and an agent's command line. See [source plugins](docs/plugins/events.md#a-source-plugin).
- A running plugin can serve [HTTP routes and stream events](docs/plugins/events.md#a-running-plugins-routes-and-events) on `serve`.
- A harness can declare [`agentMissing`](docs/plugins/harness.md#when-the-agent-is-missing), to be left out while its agent is not on the machine, and [`interactiveCommand`](docs/plugins/harness.md#a-command-for-a-person), the command line a person runs the agent with.
- `@operad-io/engine/platform` has [pseudo terminals](docs/plugins/platform.md#pseudo-terminals) and [folder holds](docs/plugins/platform.md#folder-holds).
- A step's question can carry `command`, one line the person runs themselves; operad shows it and never runs it. [Tests](docs/plugins/testing.md) read it on the open question.

### Fixed

- A run of a home flow added or renamed while `operad serve` runs no longer fails as not loaded.
- A pi login answered from a client no longer ends as cancelled, and a first login no longer fails with no model to choose.
- With `authPath` set for pi, the model list after a login includes the new provider.
- pi's API key question closes once its login has ended.
- A cancelled step's cleanup, such as giving back its place under a model's limit, is no longer cut off at its first message.

## [0.4.1] - 2026-11-24

### Fixed

- The cron source (`operad routines`) is published and loaded by default; 0.4.0 from npm did not have it. A home made by `operad init` from now on loads the cron source. A home made with 0.4.0 runs `operad plugin enable cron` once.

### Changed

- The README and the manual now say that orchestrating agents in operad means composing the flow a task follows, not handing out roles.

## [0.4.0] - 2026-11-24

The release turns scheduled prompts and scheduled flows into Routines, adds
Dreaming, a recap when you come back, `/private`, and a way to start a fresh
session with a brief, and keeps long chats working with segments and
compaction. `operad scheduled` is removed.

### Added

- Routines: one list for what runs on a schedule, bot routines and flow routines
  together, with `operad routines list|add|edit|pause|resume|remove`.
  `operad routines add --command "<line>" --cwd <dir>` runs one command line on
  a schedule through the `shell:command` flow.
- `operad routines to-flow <id>` turns a routine that runs a command into a flow
  file in your home that you can edit (`<home>/flows/<name>.flow.ts`); flows in
  `<home>/flows` load as `home:<file>`.
- A routine's result is delivered to its bot's main chat and shown in the chat
  transcript with the routine's name.
- Dreaming (梦境整理): the nightly memory tidy, now a built-in routine, dates
  the notes it keeps.
- Recap: when you write after being away (`chat.awayMinutes`, 240 minutes by
  default, 0 turns it off), the chat adds one recap of the routine results and
  replies that came meanwhile.
- `/private` in a bot chat starts a stretch that is not remembered; `/private`
  again ends it. Telegram lists it in its command menu.
- `/new` starts a new agent session in the same chat, and `/new <goal>` starts
  it with a short brief of the old one; its first message points to the chat's
  earlier record.
- `/compact`, and automatic compaction of a long chat with the pi agent after
  one silent turn to save memory; old tool results are pruned once the prompt
  cache has expired.
- Segments in a long chat: a divider shows the title and the date.
- A reply shows the memory it wrote and used.
- A chat row shows its channels, including Telegram, and a repository row shows
  its counts as "1 plan · 3 tasks open".
- A set of regression questions can be built from the chat record to check that
  memory still answers with the exact details.

### Changed

- Scheduled flows are Routines too: `operad routines list|add|edit|pause|resume|remove`
  is the command for them, and its output says "routine". `operad scheduled`
  is removed; there is no alias. Config keys such as
  `schedule` and the cron source's ids are unchanged.
- Scheduled prompts are now Routines (Chinese 定时任务): each is an object of its
  own under its bot, with a row (name, bot, next run, last result) and a page
  (prompt, schedule, its runs as history, and edit, pause, resume, Run now and
  remove). A run is no longer a chat: it has no chat id, is not in the chat list,
  and is kept in the routine's history for 30 days. The nightly memory tidy is
  now Dreaming (梦境整理), a built-in routine. The `bot:schedule-*` actions and
  the `bot schedule` command keep their names. Existing routines move over once,
  and the chats the old scheduled prompts and tidies opened are closed once.
- `operad` with no command returns to the default bot's main chat (its Telegram
  chat, else its latest open chat) instead of starting a new one; with no open
  chat it starts one as before. `bot:chat` is how to start another.
- Idle chats that no bot or repository holds are closed after 7 days, and a
  routine's runs older than 30 days are removed together with their records.
- A compaction that leaves the context full is not repeated, and its summary
  keeps the file lists.

### Fixed

- A routine's run no longer appears in chat lists or chat search.
- The memory tidy cannot change `instructions.md` while it runs, and its card
  ends as failed when its run ends without a commit, also after a restart.
- Waiting work finishes before the old store closes when the bot reloads or
  stops, and items already read are kept after a late failure.
- The `/private` lines are shorter and use no internal words.

## [0.3.1] - 2026-11-23

### Fixed

- In a long chat, the oldest replies are no longer cut to nothing: each keeps the
  first two lines of its answer, and the thinking, tool input and other text
  are shortened first.

## [0.3.0] - 2026-11-23

The release lets `dev` work in a folder without git until the first task, adds
a branch way of working next to worktrees, gives bots follow-ups and scheduled
prompts that can run now, and makes Setup Dev's chat readable. Folders without
git, repositories without a remote and machines without git are all accepted.

### Added

- A folder without git, or a machine without git, can be added
  (`operad dev repo add`) and chatted with; the chat may change files there.
  Git is needed only to create a task. Creating a plan or a task, and the step
  that prepares a task's working place, refuse a folder whose git is not ready
  and say in one sentence what to do: install git, set up git here, make the
  first commit, or add the repository's root instead of a subfolder.
- Set up git here: at the first task in a folder without git, the bot proposes
  one pending item with the `.gitignore`, the list of files the first commit
  would hold, and the name and email for it. Approving runs `git init` when
  needed and the first commit of exactly the listed files, and the folder
  becomes a repository that works in a branch with no remote. An existing
  `.gitignore` is kept: a proposal that would drop one of its lines is refused.
  Secret names (`.env*`, keys) must stay ignored. The home folder and a disk
  root are refused, and above 5000 files the item asks to check the
  `.gitignore` first. When git is not installed, the bot's guide walks through
  installing it, each command a pending item.
- `workIn` in `.operad/dev.json`: `worktree` (each task in its own worktree, as
  before) or `branch` (each task on its own branch in the main clone, one task
  at a time). Setup Dev explains the two and asks which to use. A branch-mode
  task holds the main clone until it ends; meanwhile a repository chat is
  read-only there, and a task does not start while a chat reply that can write
  is live.
- A repository with no remote works: merges move the local main branch.
- Follow-ups: a bot's agent can set follow-ups for itself in a chat (at most 5
  per chat, at most 30 days ahead); `operad bot follow-up` and
  `operad bot follow-ups` set, list and cancel them.
- Scheduled prompts: Run now runs one at once without moving its next timed
  run, and is refused while the previous firing is still replying. A scheduled
  prompt can end quietly and carries its last results into the next firing.
  The bot row carries the server's IANA time zone so clients show the next run
  in it.
- `operad doctor` says when git is not installed (chat works without it; a task
  needs it).
- A bot's memory and the shared wiki are plain folders when git is not
  installed, and become repositories, with no question, once it is.
- A task's Review section shows each review round with its fix level.

### Changed

- Setup Dev's chat (and any `Setup <plugin>` chat) shows only its title as the
  first message; the prepared prompt goes to the agent without being shown.
- `.operad/dev.json` is read when an attempt starts and used for that attempt.
- Finding git never opens the macOS install dialog; a missing git is reported
  as "git is not installed" instead of an error.
- The dev list is titled Projects.

### Fixed

- A failed git call (dubious ownership, an unreadable `.git`) is no longer
  taken for a folder without a repository.
- An empty change left by a worker that did not finish (for example stopped by
  a usage limit) goes back to work instead of passing review and reaching
  merge; `dev:reverify` refuses such a task.
- A commit made on the main clone during an attempt is reported.
- In a long chat, a page over its size cap no longer cuts the newest replies:
  the oldest replies are shortened first, and every shortened text is marked
  `cut: true`; reading the page with `full=true` gives it whole.
- A task's retries use the `.operad/dev.json` its attempt started with, like
  its other steps.
- A chat that moved to its worktree is no longer read-only.
- A new chat gets an agent that carries its access level, or is refused at
  creation.
- `operad serve stop` also stops the supervisor, so a reload in flight does not
  start a serve after it.
- The main clone fast-forwards past untracked files.
- Terminal client marks and the folder icon use characters common terminal
  fonts carry.

## [0.2.0] - 2026-11-22

The release adds a first-run path (`operad` alone opens a chat, `operad doctor`
checks the home), memory for bots, access levels for chats, scheduled prompts
and flows, a Codex connection that no longer needs a bridge, and many fixes to
chats and to the `dev` plugin. The default HTTP port changed, so a paired
client needs pairing again.

### Added

- First run: `operad` with no arguments creates the home when there is none,
  starts `serve` when none answers, and opens the terminal client on the default
  bot's new chat. `operad init` enables `radian`, `claude` and `pi` for the
  agent commands it finds on `PATH`, installs `@operad-io/harness-claude` and
  its SDK when `claude` is found, and with no agent found enables `pi` and
  installs operad's own pinned pi in the home.
- `operad doctor` checks the home and changes nothing: the config, each enabled
  plugin, each agent with its version and whether it is signed in, whether
  `serve` answers and the test host. A problem line ends with the command to
  type next, and the command exits `1` when any line is a problem. A bot whose
  agent is not signed in offers `operad bot:login <bot>` for the agents operad
  can log in to, and a pending item says so too.
- The ChatGPT plan login is pi's own command, `pi auth login openai-codex`:
  operad does not run that login itself. The bot login offers API keys only and
  tells where to run the command (the full path of operad's own pi when `pi` is
  not on `PATH`); operad picks the login up once it is done, with no restart of
  `serve`.
- Setup guides: a plugin can ship a guide (`guide`, a `SKILL.md`) and a `check`
  that returns what is missing, item by item. A bot follows only the steps for
  what is missing: `/setup <plugin> [target]` in a bot chat, the `bot:setup`
  action, and `operad bot setup <bot> <plugin> [target]`. `GET /v1/plugins`
  marks a plugin that has a guide, and `GET /v1/plugins/<name>/setup` says what
  is missing. Setup Dev is the first guide.
- Setup Dev (配置开发流程): a bot reads a repository and proposes the
  `.operad/dev.json` that turns `dev`, `shell` and `pool` on for it. Start it
  with the `bot:setup-dev` action or by asking in a bot chat; approving the
  pending item turns the plugins on, writes the file and registers the
  repository. `operad plugin enable dev` also enables the plugins `dev` needs.
- The `memory` plugin: the shared wiki, whose directory is a setting and which
  is created and made a git repository when it is not one; a `memory` skill every
  bot mounts; and a git commit after each bot reply that wrote to the bot's
  memory or the wiki. The default bot writes the wiki and every other bot reads
  it; each bot's `writeWiki` setting changes that.
- Each bot has a memory of its own inside its working directory, with an
  `index.md` that every reply carries, and a nightly tidy at the bot's
  `tidyTime` that waits for a Run (运行) or Skip (跳过) unless `runWithoutAsking`
  is on. `operad memory search` searches the wiki, the bot's memory and its
  chats with a full-text index, and `operad memory read` reads a document, a line
  range, and the Backlinks of a note. The app shows the wiki's folders and notes.
- Access levels for chats: **Plan only**, **Ask each time**, **Accept edits**
  and **Full access**, set with `/access <level>` or `operad chat:access`, applying
  to a reply already being written. A bot's `accessLevel` setting sets
  the starting level. A repository chat that is raised to Accept edits or Full
  access moves into its own worktree. A command known to only read no longer
  asks, and **Always for this flow and target** lets a background flow keep
  writing to a target you allowed (`operad dev:allow` lists and removes the
  grants).
- Chat commands: a slash command (`/model`, `/effort`, `/access`, `/close`,
  `/help` and the commands of a chat's skills) runs at once, leaves one entry in
  the transcript and never reaches the agent. A command with one choice answers
  with buttons when sent without it. They work in the terminal client, the app
  and Telegram, and Telegram shows them in the command menu.
- Chat usability: a message sent during a reply is delivered into it, and a
  queued message can be withdrawn (`chat:withdraw`); a reply that was interrupted,
  failed or hit a retryable error offers stop and retry; the running reply is
  pushed live; a question can take a choice with a label and a hint, or a form;
  a plan can be reviewed before it runs; the reply shows its status, the model's
  context use and the model's details; and Telegram marks a received message
  with a reaction and shows progress while the bot replies.
- Skills reach every agent: skills in the standard `.agents` directories are
  handed to each agent by operad, a repository chat reads the repository's
  `dev.skills`, and a bot can be created with only chosen skills and MCP servers.
- Scheduled prompts and flows: a bot holds scheduled prompts (Scheduled,
  定时任务), proposed from chat with `operad bot schedule` and approved in
  pending, and `operad scheduled list|add|edit|pause|resume|remove` manages cron
  flows in `triggers.json`. After `serve` was down, a rule runs its most recent missed tick once.
  A scheduled prompt's chat starts at Full access.
- The Codex harness talks to Codex's own app-server, without a bridge, and
  carries the access profile, skills and cancel.
- A bot's chats can use your own agent settings for `claude`, `pi` and
  `radian`, and a bot's pi or claude worker is kept between replies.
- `operad plugin add <package>` installs an npm plugin with its install scripts
  off, and plugins can be listed, enabled and installed over HTTP. Repositories
  can be added from a client, and a flow's stages can be read and changed with
  `operad settings`.
- Testing on another machine: the `dev.testHost` and `dev.testSlots` home
  settings. A gate, integration or rerun command gets them as `OPERAD_CHECK_HOST`
  and `OPERAD_CHECK_SLOTS`, so a restart of `serve` no longer loses the test
  host. An explicit variable in `serve`'s own environment wins. When a
  repository's check commands use `scripts/remote-check.sh` and no host is set,
  `serve` logs one line, the repository gets a pending item, and its Overview
  says the commands run here; `remote-check.sh` says so on stderr when it falls
  back to local. A check that waits for a slot says so while it waits.
- `dev` flows are written with the stages `code`, `test`, `review` and `human`
  (the older `work` and `check` still load); a task's merged diff can be read,
  and a plan or a task can be created and started from a client.
- A page on Tailscale (`docs/user/tailscale.md`): on reaching `serve` from the
  phone app over the HTTPS name that `tailscale serve` gives.

### Changed

- The default HTTP port is `8765` (it was `7480`). A client paired at the old
  port needs `operad pair` again, or `http.port` set to `7480`.
- A repository's `.operad/dev.json` that writes no `worker` or `workers`, and
  no `reviewer.use`, now uses the first harness enabled in the home, in the
  order `radian`, `claude`, `pi`, `codex`, instead of always `radian/agent`. A
  new `.operad/dev.json` written by `operad dev repo add` leaves the worker out.
  `codex` is still off until `operad plugin enable codex`; `init` does not look
  for Codex.
- A task worker is never stopped by the default access profile or by a call the
  matcher cannot follow. A task whose work changed the main checkout gets a
  major finding from `dev` itself.
- `serve` no longer exits when the store is busy for a moment.
- A bare id that several object types own is refused as ambiguous by
  `operad show` and `operad history`; use the full id, such as `plan:repo/P-0001`.
- Errors for a user are short: they say what to do next and not what failed
  inside operad. A plugin that is off says so when you run its command.
- Setting names come with titles that the app and the terminal client show.

### Fixed

- `operad init` with no agent on `PATH` now fails with a message naming the
  three agents and how to install one instead of leaving a home that cannot
  chat.
- Setup and Dev: `operad init` now installs `pool`, and a repository registered
  from a client or with `operad dev repo add` again after its folder moved no
  longer fails.
- A chat reply that failed is shown with the reason and can be sent again; a
  slash message sent while a reply is running is no longer lost; the end of a
  chat's tail no longer drops lines; attachments that are symlinks are refused.
- A reviewer no longer misses a file the task deleted.
- A task an older `dev` recorded no longer stops scheduling.
- `serve` kept old code after a change; it now runs the new code.

### Removed

- The `radian` benchmarks no longer ship with operad; they stay in `radian`.

## [0.1.1] - 2026-11-14

### Fixed

- `operad init` now installs `pool`, which `dev` needs to run workers. Without
  it no task started.
- The README quickstart now starts the task: a new plan's auto level is off, so
  it runs `operad dev:auto <plan> --level run`.
- Two commands in the user manual were wrong: `operad show <id> --section` and
  `operad chat:model`.
- A task cancelled while the batch it was claimed into was being pushed could
  still be merged with that batch. Cancelling and the push now take turns: either
  the batch lands without the task, or the cancel says the task was already
  merged.
- When `operad serve` stopped after a merge moved the main clone but before the
  repository's `prepare` lines finished, they were not run again on restart.
  They now finish after the restart.

### Changed

- A worker's fallback no longer takes over when the harness step fails with an
  error. It is used only when the model is unavailable, the quota is used up, or
  the harness cannot start.
- The docs write the dev commands with the dev prefix (`operad dev repo add`,
  `operad dev plan add`, `operad dev task add`), and the message for a missing
  repository says `operad dev repo add <path>`.

## [0.1.0] - 2026-11-13

The first public release. Install it with `bun add -g @operad-io/cli`; it needs
[Bun](https://bun.com), `git`, and one of `claude`, `pi` or `radian` on your
`PATH`. operad is in development, so expect rough edges.

### Kernel

- Three words are all a user of the kernel sees: **flow** (the path a piece of
  work follows), **pending** (everything that waits for a person, each item with
  the actions its plugin offers) and **history** (what each step did, and why).
- Work is kept on disk in the home (`$OPERAD_HOME`, by default `~/.operad`). A
  run that was stopped, or whose process was killed, continues where it left off
  when `operad serve` runs again.
- `operad init`, `operad serve` (and `operad serve stop`), `operad pending`,
  `operad list`, `operad show`, `operad history`, `operad settings`,
  `operad secret`, `operad trigger` and `operad plugin` (list, enable, check)
  work on any plugin without a change to the command line. A plugin's actions
  appear as `operad <plugin>:<action>`.
- Triggers start flows from an event, such as a message, on rules you write in
  `triggers.json`.
- `config.json` and the other configuration files are JSON, each with a schema.
- `serve` reloads when the code it runs changes, and `operad pending` says when
  it runs older code than the files on disk.
- Plugins are TypeScript files loaded without a build step. `operad plugin check`
  type-checks one before it runs, and a plugin can require other plugins by
  version range. The plugin guide is in `docs/plugins/`.

### The dev plugin

- Plans and tasks on a repository, from a request to a merge: `operad plan add`,
  `operad task add`, `operad dev:confirm`, `operad dev:merge`, `operad dev:reject`,
  `operad dev:rework`, `operad dev:cancel`.
- Each task gets its own git worktree and a brief. A worker commits there.
- The commands you list in `.operad/dev.json` check the commit. A check that
  stops writing is stopped, and a test that only times out is run again alone.
- A reviewer reads the change and writes a report. Findings send the task back
  for rework, up to a limit. The reviewer can have a list of fallbacks tried in
  order.
- Any agent can work and any agent can review, chosen per repository in
  `.operad/dev.json`.
- A setup prompt (`docs/user/setup-prompt.md`) has your coding agent write and
  check `.operad/dev.json` for you.
- `operad dev:chat` opens a chat on a repository. It is read-only until you
  agree to open a worktree.

### Chat and bot

- A chat is a long conversation with an agent. Messages from the command line,
  the terminal client, the phone app or Telegram land in one transcript that
  operad keeps itself, so it does not depend on the agent's session files.
  `chat:send`, `chat:model`, `chat:effort` and `chat:close` act on it.
- A bot is a working directory, a default agent, skills, an access profile and
  MCP servers for chats that are not about a repository (`operad bot:chat`).
  A bot can only propose a change to its own skills, settings or MCP servers;
  the change waits in pending until you approve it.
- Access profiles say which tool calls an agent may make, and "always allow"
  remembers your answers (`access-user.json`).

### Pool

- Workers shared by runs, so an agent's limits hold across all flows. Pools are
  set up in `.operad/dev.json`.

### Telegram

- `@operad-io/telegram` is optional: `operad plugin enable telegram` and
  `operad secret set telegram token`.
- A listed Telegram user's private messages open and continue a chat on a bot.
  Each reply of that chat is sent back to Telegram, and pending items of a bound
  chat, and of the plugins you list, are sent too. A restart neither repeats a
  reply nor loses one.

### Terminal client

- `operad tui` lists what is pending and running and opens an object beside the
  list. It starts `serve` when none runs, and has themes and keys.

### MCP server

- `operad mcp` is an MCP server on stdio for a lead agent such as Claude Code.
  It reads pending, running and history and takes the actions `config.json`
  allows, but never takes your decision: merge stays with you.

### Agents

- Harnesses for `claude` (Claude Code), `codex`, `pi` and `radian`. operad runs
  your own installation of each and bundles none of them. `operad init` checks
  the ones you enable.

### Phone app

- `operad pair` prints the address and token of `serve` as a QR code for the
  iPhone app. The app shows pending, running and each object's history, answers
  and acts on items, sends notifications, and holds chats. It reaches `serve`
  over the HTTP interface, which listens on loopback unless you name another
  private address; every request needs the token, and
  `operad http token rotate` replaces it. The app itself is not in this
  repository.

[Unreleased]: https://github.com/operad-io/operad/compare/v0.6.2...HEAD
[0.6.2]: https://github.com/operad-io/operad/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/operad-io/operad/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/operad-io/operad/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/operad-io/operad/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/operad-io/operad/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/operad-io/operad/compare/49eb3b93...v0.4.1
[0.4.0]: https://github.com/operad-io/operad/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/operad-io/operad/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/operad-io/operad/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/operad-io/operad/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/operad-io/operad/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/operad-io/operad/releases/tag/v0.1.0
