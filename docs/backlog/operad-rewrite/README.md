# operad rewrite

> Moved on 2026-12-16: the rewrite lives in its own repository, hisea/operad (local `~/Code/operad-next`), where these texts are `docs/adr/0001`, `0002` and `docs/backlog/rewrite.md`. This folder is kept until the switch only as a pointer and is not updated.

Touches: ADR 0001 and 0002 (replaced by `adr-0001-direction.md` and `adr-0002-core-boundary.md` beside this file, which the owner agreed on 2026-12-16), and every ADR listed under "ADRs" below.

The two ADR texts stay here until the new core starts: until then the old ADRs still describe the code that runs. `tla/` holds a TLA+ model of the task rules of ADR 0002 (see "Checked with TLA+" below).

The owner decided on 2026-12-15 to rewrite operad around four things (bots, tasks in a project, any agent, desktop and phone), to drop the plugin abstraction, and to simplify plan and task. The two ADR drafts state the target. This file holds the order of work and what is still open.

## How

A new small core is built beside the current packages, and the parts worth keeping are moved into it. The current system keeps doing the daily work until the new one does all four things; then the clients switch and the old packages are deleted. The current code is not taken apart in place: the plugin registry is at the entry of every package, so each step in place would have to keep three clients working.

## Order

1. Done 2026-12-16: the owner reviewed the two ADR texts and answered the open questions below.
2. Done 2026-12-16: `CLAUDE.md` says that `core/` follows the two texts here. They move into `docs/adr/` at the switch (step 8), when the ADRs they replace stop describing running code; the lead then rewrites the rules in `CLAUDE.md` about the kernel, plugins and the words flow, pending and history.
3. store, platform and agents move first (they change least), into the package `core/` (`@operad-io/core`), one folder per module under `core/src/`.
4. chats, then bots (a bot is a chat with a memory).
5. projects: task as a chat, the fixed pipeline, the check rule, `after`, the merge switch, the tools of a project's chat.
6. connection: fixed HTTP resources and MCP over HTTP with per-session tokens.
7. Desktop, then iOS: one chat page, the fixed pages.
8. Move the home's data, switch over, delete the old packages and their ADRs.

## Where current code goes (by package name, not yet by reading the code)

| Now | Goes to |
|---|---|
| engine `log`, `kernel` | store |
| engine `platform` | platform, unchanged |
| engine `plugin`, `views`, `flow`, `trigger`, `loop/code-watch` | deleted |
| engine `runner` | the task pipeline and the mid-chat question only |
| engine `http`, `tailscale` | connection |
| `harness`, `access-match`, `pool` | agents; pools become a project's queues |
| `chat` | chats |
| `bot`, `memory` | bots (routines become tasks with a start time) |
| `source-cron` | deleted; the tasks module starts a task at its time |
| `dev`, `shell`, `mcp`, `review-grading` | projects (git, check, merge queue, flaky handling kept; plan, project flows, auto levels, rework and reject states dropped) |
| `cli` | only `serve`, `doctor`, `pair` and the `mcp` bridge (ADR 0002 D11, owner 2026-12-16); daily work moves to the apps, MCP tools and skills |
| `tui` | deleted |
| `telegram` | connection: a way to chat with a bot and to get pending items |
| `usage` | agents: built in, shown with each agent's settings |
| `terminal` | kept (the Terminal page stays) |

## ADRs

- Void with the plugin and display layer: 0006, 0007, 0010, 0011, 0012, 0013, 0014, 0015, 0016, 0018, 0019, 0029, 0034.
- Rewritten with the direction: 0002, 0004, 0020, 0032.
- Kept, to be re-read against the new boundary: 0003, 0005, 0008, 0009, 0021 to 0028, 0030, 0031, 0035 to 0039, 0041, 0043.
- Depend on the open questions: 0017, 0033, 0040, 0042.

This grouping is from each ADR's title and index line only.

## Open questions for the owner

1. Decided by the owner on 2026-12-15: the terminal client (TUI) is dropped; Telegram stays; Usage is built in and follows the agents' settings; trigger rules are dropped (confirmed by the owner on 2026-12-16: "trigger先去掉，以后需要再说"; an outside event can open a task through the HTTP or MCP task tools if it is ever needed). The Terminal page stays (owner, 2026-12-16).
2. (Answered: review is a task, see 8.)
3. Answered 2026-12-16: the words are in ADR 0002 D2 (six nouns, five task states, four actions); the leading agent has no user-visible name; the word history is dropped.
4. The tagline "Orchestrate the flow, not the roles" no longer describes the product. The owner will think about a new one; it does not block the work (2026-12-16).
5. Decided by the owner on 2026-12-16: the new core lives in a new directory in this repository, beside the old code; the old code keeps running and each part is deleted when its replacement has moved.
6. Settings: 225 today. Which stay is decided module by module as each moves.
7. (Answered: agents and queues; a task is moved to the front of its queue. The word queue / 队列 is taken as approved by the owner's own proposal; confirm.)
8. Review is a task the project chat's agent opens (decided). Still open: should accepting a reviewed task be refused when its review covered an older version than the one to be merged? The lead suggests yes.
9. Client framework (decided by the owner on 2026-12-15 after the pilot): the two clients are built apart. The desktop stays React on Electrobun, iOS stays Swift; both rewrite their pages for the new interface. The desktop must support Windows, which rules out SwiftUI for both. The Native Shell pilot stopped after its first pass (nsh-pilot-result.md); GPUI Kit, Lynx and the others were looked at and not chosen. Follow-ups: an early desktop task builds and runs the app on the Windows test machine (tray, starting serve, updates, the terminal page in WebView2, signing); if Electrobun fails there, only the shell changes (Tauri or Electron) and the pages stay. Desktop ADR 0003 says macOS only and has to change. The interface is described once and the TypeScript and Swift types and requests are generated from it.

## Risks

- Two systems run side by side until the switch.
- Most of the current tests are written against the plugin interface and will be rewritten, not moved. How many can move is not measured.
- The home's data (13 GB, of which 7 GB is check logs) has to be carried over or left readable.

## Checked with TLA+ (2026-12-16)

`tla/Tasks.tla` models ADR 0002's task rules: states, the tasks a task comes after, queues with places, checks, repeated failures, acceptance and authorisation, merge and conflict, replies and close. `MC.tla` (two tasks, one queue of one place) and `MC3.tla` (three tasks, two queues) are checked with TLC against five invariants: work starts only on top of the tasks it comes after, what reaches main passed its checks, main only gets an accepted or authorised task, a done task's last instruction is on main, and a queue never holds more than its places.

Run: `java -cp tla2tools.jar tlc2.TLC -config MC.cfg MC` (and `MC3`), with `tla2tools.jar` from the TLA+ releases (1.8.0 was used).

The first draft broke four of these; each fix is now in ADR 0002:

1. A reply to a queued task started it, past the tasks it comes after and past its queue's places. Now a queued task stays queued (D3).
2. A reply during a merge was lost: the earlier version merged and the task was done. Now the reply stops a merge that has not written main (D3).
3. "Ended" let a task start after a task it comes after was closed and never merged. Now it waits for done, and becomes pending when that task is closed (D5).
4. A reply to that pending task started it at once, past its queue. Now the reply means "go on without it" and puts it back in its queue (D5).

Decided by the owner the same day, from the same pass: a pending task does not hold a queue place (D8); a failed check of the merged main branch is narrowed to the task that fails alone (D9); a cycle in "after" is refused (D5); a repeating task skips a time while its previous run is still going (D7).

Not modelled: the main-branch check covering several tasks at once, reviews, agents and their limits.

## From Wanda Bot (robbin/wanda, read 2026-12-16)

The first two points are decided and in ADR 0002 (D12, and D5's prepare step); the last two are for step 4 (bots):

- Memory loads in layers: a fixed snapshot at the start of each session (the person's profile, the bot's own text, its main memory, each with a size cap), a small index of topic files (first lines only), a topic's body only when the message names it or the agent asks for it, and history only on search.
- A scheduled bot task may have a preparing command that says there is nothing to do; the task then ends without starting the agent (for example: no new mail).
- A bot's reply can carry a mark that means "nothing to tell"; the person is not notified.
- A new repeating task runs only after the person confirms it once.
