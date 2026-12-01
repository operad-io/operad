# Running operad on Windows: what breaks, measured

Date 2026-11-30. Research only; no code changed. Three inputs: a read of this repository and of `operad-desktop` for POSIX and macOS assumptions, a web survey of the tools operad stands on, and two full runs of the test suite on a real Windows machine. Line numbers are of `main` at 30234b8a. The work list that follows from this note is in `docs/backlog/operad-windows.md`.

The owner decided on 2026-11-14 that the desktop app is finished on macOS first and Windows is considered next, Linux later. This note answers how to start.

## Summary

- **It can be done natively, without WSL, and the server comes before the desktop app.** The desktop app's terminal, sign-in and every agent run go through `operad serve`; until serve runs on Windows the app has nothing to show.
- **The base is better than the code suggests.** On Windows 11 with Bun 1.4.5, `bun install`, `bunx tsc -b` and `operad --version` pass unchanged, and 4939 of 5777 test cases pass with no change at all (283 of 512 files). HTTP, SQLite, config, the TUI (its native library loads), telegram, pool and most of chat work.
- **One thing decides most of the rest: running a command and ending everything it started.** `runLine`, the harness sentinel and the Claude worker's `spawnWatched` are `sh` scripts that rest on process groups, `kill -KILL -$$`, a `TERM` trap and `ps`. None of that exists on Windows. Putting Git for Windows' Unix tools on `PATH` fixes the "executable not found" errors and almost nothing else: 286 files pass instead of 283, and 212 files fail in both runs.
- **Git for Windows should be a requirement, but not because it makes the code run.** dev needs git, pi needs Git Bash, and check commands and the access rules are written in bash grammar. The process layer needs a Windows implementation either way.
- **Bun has the parts.** `Bun.spawn`'s `terminal` option works through ConPTY, `bun:ffi` can create a Job Object, hard links, Unix socket files, named pipes, WAL and directory watches work. What Bun does not have is a way to end one child's whole tree on request; that is a Job Object per step, with `taskkill /T /F` as the fallback.
- **The desktop app cannot be cross-built from macOS and its packaging does not sign on Windows.** Electrobun supports Windows 11 x64 officially (ARM64 is beta) on the system WebView2. A Windows machine or runner builds it, and signing is a step we add ourselves.

## 1. What was measured

Machine: Windows 11 Pro 23H2 (build 22631), x64, 32 GB, long paths not enabled, Bun 1.4.5, Git for Windows 2.56.1. Every test file was run alone (`bun test ./<file> --timeout=30000`), four at a time, with a limit of 180 s per file after which its process tree was ended.

| | Run 1: as cloned | Run 2: LF checkout, Git's `usr\bin` first on `PATH` |
|---|---|---|
| Files: pass / fail / over the limit | 283 / 218 / 11 | 286 / 213 / 13 |
| Test cases: pass / fail | 4939 / 838 | 5066 / 740 |

Run 1 by package (pass / fail / over the limit): dev 20/61/2, engine 70/46/0, cli 24/38/1, scripts 7/13/1, harness/pi 5/13/2, chat 39/8/0, harness/claude 4/7/2, bot 11/7/0, harness/process 22/5/0, mcp 3/5/0, terminal 3/3/0, memory 8/3/0, harness/codex 2/3/1, harness/radian 4/1/1, source-cron 1/2/0, access-match 5/1/0, shell 0/1/1, tui 42/1/0, telegram 8/0/0, pool 4/0/0, review-grading 1/0/0.

What the failures say, run 1:

- `EBUSY` on removing a directory, about 126 errors: a test's cleanup removes a temporary directory that a process or a handle still holds.
- A Unix program is missing, about 100 errors: `ps` 40, `mkfifo` 29, `sh` 18, `bash` 6, then `true`, `sleep`, `mkdir`, `/bin/sh`.
- dev's verify step fails because its check command (`true`) cannot run, about 84 errors.
- The terminal does not start, 21 errors.
- `this needs flock(2), which is not available on win32`, 7 errors.
- `scripts/check-changed.sh: line 12: set: pipefail: invalid option name`: git's default `core.autocrlf=true` checked out 1475 files with CRLF, and bash reads `pipefail\r`.

Run 2 removes the missing-program errors. What is left:

- A step's result is `failed` where the test expects something else, 145 assertions: the command ran through `sh` and the sentinel still could not do its job.
- The terminal does not start, 21 errors: `uv_spawn '/bin/bash'`. The default shell is the problem, not the terminal.
- Path format in assertions and in a few messages: `C:\...` where `/...` is expected.
- `flock`, 7 errors, unchanged.
- No agent installed (`claude`, `pi`, `codex`, `radian`, `npx`), about 20 errors: the machine, not the code.
- `EBUSY` still appears 249 times in the output but fails a test directly only 8 times.
- The 13 files over the limit are the harness plugin and ask-loop tests, dev's gate and pause tests, the shell plugin's heavy test, the reload test and the stress script test: each starts a real child and never sees it end.

The counts of error lines are from the test output and overlap; they rank causes, they are not a count of bugs.

## 2. What Bun does on Windows, checked

A script run on the same machine. "Works" means the call returned what POSIX code would expect.

| Checked | Result |
|---|---|
| `Bun.spawn({ terminal })` | Works through ConPTY: output, typed input, resize; after `close()` the child ended |
| `Bun.which` with a `.cmd` on `PATH` | Finds it (honours `PATHEXT`) |
| `Bun.spawn` of a `.cmd` by full path | Starts it, but throws `ERR_INVALID_ARG_VALUE` when an argument holds a `cmd.exe` special character such as `&` |
| `Bun.spawn(["foo"])` where only `foo.cmd` exists | Exit 1, no output |
| `node:child_process.spawn` of a `.cmd`, no shell | `EINVAL` |
| `Bun.spawn(["sh", ...])` | `ENOENT` unless Git's `usr\bin` is on `PATH` |
| `proc.kill("SIGTERM")`, `"SIGINT"`, `"SIGKILL"` | All end the child at once; the child's handler never runs. Exit codes 143, 130, 137 are reported |
| `process.kill(-pid, sig)` | Throws `ESRCH`; the child keeps running |
| `process.kill(pid, 0)` | Works as a liveness check |
| `taskkill /T /F /PID` | Ends parent and grandchild, about 0.1 s |
| `bun:ffi` `kernel32.dll` `CreateJobObjectW` | Returns a handle |
| `linkSync`; a second link to the same name | Works; `EEXIST` |
| `net` listen on a socket file; on `\\.\pipe\name` | Both work |
| `bun:sqlite` WAL with two connections | Works |
| `fs.watch` on a directory | Reports the new file |
| A path of 418 characters, long paths off | Bun writes and reads it (git was not checked) |
| `renameSync` over a file another handle has open | `EPERM` |
| A file after `chmodSync(0o444)` | Write `EPERM`, rename over it `EPERM`, unlink works |
| `HOME`, `SHELL` | Not set; `os.homedir()` is right |
| `symlinkSync` (dir, junction, file) | Worked on this machine |

Two results need a second look in an ordinary Windows session, because the script was started through WSL: symbolic links normally need Developer Mode or an administrator, and a grandchild did not outlive its parent's kill, which is the opposite of what Windows does by default.

## 3. Where the server assumes POSIX

All paths are under `packages/`.

**Running and ending commands.** `engine/src/platform/process-group.ts` holds the sentinel: an `sh` script that traps `TERM`, watches the host with `kill -0`, ends its group with `kill -KILL -$$` and reports on stderr; `runLine` spawns it detached so its pid is the group id, and `killProcessGroup` is `process.kill(-pgid)`. `harness/process/src/process.ts:73-86` has a second sentinel and `harness/claude/src/worker.ts:502-519` a third. On Windows `killProcessGroup` gets `ESRCH`, reads it as "the group is gone" and gives up, so children are left running without a word.

**Finding what a step left behind.** `engine/src/platform/step-reap.ts` marks every process with `OPERAD_RUN` in its environment and finds them again with `/proc/<pid>/environ` or `ps -E`; `process-tree.ts`, `folder-holds.ts`, `kept-workers.ts`, the terminal's hang-up and `cli/src/serve-stop.ts` read the same table. Windows has no cheap way to read another process's environment. With `ps` missing the table is empty and nothing is ever ended. A Job Object per step replaces the marker and the table on Windows.

**Stopping politely.** `cli/src/code-reload.ts:414-439` forwards `SIGTERM` to serve and `serve stop` sends it (`serve-stop.ts:153`). On Windows that is an immediate end with no cleanup, so serve needs another way to be asked to stop.

**Locks.** `engine/src/platform/file-lock.ts:37-62` loads `flock` from `libc.dylib` or `libc.so` and throws on anything else. `withLockFile`'s fast path is a hard link and works; taking over a dead holder's lock calls `withFileLock` and throws. A holder's start time comes from `/proc` or `ps` (`:217-235`), so a reused pid looks alive until the timeout.

**Finding programs.** `harness/process/src/process.ts:123-136` `findCommand` treats a name as a path only when it holds `/` and ignores `PATHEXT`, so `process.execPath` (`C:\...\bun.exe`) is reported missing: every agent run stops there. `harness/codex/src/install.ts:76-85` looks for a `#!` line that a `.cmd` shim does not have. Agents must be started from their real executable or script, not from an npm `.cmd`.

**Shells.** `sh` is spawned by name in the three places above; `dev/src/editor.ts:39` uses `/bin/sh`; `terminal/src/index.ts:28-34` falls back to `/bin/zsh` or `/bin/sh` with no Windows choice; notify hooks (`engine/src/notify/notify.ts:82`) and every shell step go through `runLine`.

**Paths.** `access-match/src/index.ts:519,618,699,911` compares paths by POSIX rules, so `C:\...` is read as relative and the deny list, the edits level and "is under" all misjudge; its deny list is of macOS places. This is the worker's access boundary, so it is a security matter and not a cosmetic one. Smaller: absolute checks by a leading `/` (`engine/src/config/config.ts:429`, `engine/src/plugin/load.ts:64`, `engine/src/plugin/install.ts:623`, `dev/src/steps.ts:489`), `~/` but not `~\`, and `process.env.HOME` in `harness/radian/src/index.ts:389`.

**Files.** `engine/src/platform/atomic-write.ts` renames over the target with no retry; `memory/src/tidy.ts:353-380` sets `0o444`, which on Windows makes the file impossible to replace; modes `0o600` and `0o700` on secrets and grants are no-ops, so those files rest on the profile's own protection. Symbolic links in `harness/claude/src/worker.ts:298` and `harness/pi/src/model-list.ts:452` could be junctions.

**git and worktrees.** Worktrees under `<repo>/.operad-worktrees/` with `node_modules` inside will pass 260 characters; removing one while a process holds a file fails (`dev/src/gate.ts:119-145`); there is no `.gitattributes`, so a Windows checkout is CRLF.

**Tests and scripts.** `scripts/verify.sh`, `check-changed.sh`, `run-tests.sh`, `stress.sh` and `remote-check.sh` are bash; there is no CI on any system. Of 512 test files about 149 start processes and about 100 use signals, groups or `ps`.

**Already fine.** `findGit` has a Windows branch (the only one in the source). `process-watch.ts` opts out off macOS. `Bun.serve`, SQLite open settings, non-recursive watches, `os.homedir()`-based `~/.operad`, `path.delimiter`.

## 4. Where the desktop app assumes macOS

`operad-desktop` has no platform branch at all. In its own repository:

- **Login `PATH` and command wrappers.** `src/bun/path.ts:63-103` runs `$SHELL -l -i -c` (default `/bin/zsh`) and ends it with a group kill; `src/bun/commands.ts` writes `#!/bin/sh` wrappers for `operad` and `pi`; settings live in `~/Library/Application Support/operad-desktop` (`settings.ts:49`).
- **Window.** `titleBarStyle: "hiddenInset"` (`index.ts:490`) gives no minimise, maximise or close buttons on Windows; the view reserves a 44 px row for the traffic lights; the application menu uses macOS roles (`appmenu.ts:51-104`).
- **Secret store.** `keychain.ts:26-63` shells out to `security`.
- **Tray.** A black template image and the count shown as the tray title (`menubar.ts:200-211,487`); Windows needs an `.ico` and another place for the count.
- **Small shell calls.** `open -t` (`index.ts:362`), `osascript` for fonts (`fonts.ts:9-37`), `ps -p` to recognise serve (`operad.ts:366`).
- **View.** Shortcut labels are written as ⌘; two handlers accept only the Meta key (`chats.tsx:3131`, `terminalpage.tsx:529`); about 32 places split or test paths by `/`; font stacks name only Apple fonts before the bundled ones; "This Mac" and "Show in Finder" in the strings.
- **Tests.** About 28 test files use `#!/bin/sh` fixtures, modes or symbolic links; `scripts/check.sh` is bash.
- **Not built on any system yet:** signing, notarization and the updater are decided in the desktop backlog and absent from the repository.

Expected to work as is: the React view, xterm, Shiki, mermaid, the `/v1` client and event stream, native file dialogs, reveal in the file manager, open in the browser.

## 5. The tools operad stands on

Sources are listed at the end; "not confirmed" means no reliable source was found.

**Electrobun** (the app uses 2.0.6; 2.0.7 is current). Windows 11 and later on x64 is official, ARM64 beta. The system webview is WebView2. A build produces a `Setup.zip` holding `Setup.exe` and its payload, a full update archive, `update.json` and patches; not MSI, NSIS or MSIX. It installs per user. Builds are for the system they run on: no cross-build from macOS. "Windows release signing is not currently part of Hutch's packaging pipeline." Updates can be hosted on any HTTPS static host. Open issues that touch this app: a `hiddenInset` window maximises over the taskbar (issue 558); the tray ignores PNG and needs `.ico` (565); WebView2 is always started with `--disable-web-security` (611); `Setup.exe` has no silent mode, which stands in the way of winget (600); closing any window destroys the shared application menu (630). Whether signing the built files afterwards breaks the setup payload or the update hash is not confirmed.

**Bun** (1.4.5). The `terminal` option uses ConPTY since 1.3.14; before Windows 11 24H2 `close()` may not end a running child promptly. Native ARM64 since 1.4. `--no-orphans` uses a kill-on-close Job Object for "children die with the parent"; there is no option to end one child's tree on request. `bun build --compile` can target Windows from macOS but cannot set the icon or version details there.

**Agents, native Windows.** Claude Code: native binary for x64 and ARM64, signed; Git for Windows is optional (Bash tool through Git Bash when present, a PowerShell tool otherwise); no sandbox outside WSL 2. The Agent SDK refuses `.cmd` and `.bat` shims. Codex: native, runs commands in PowerShell, with its own sandbox in three modes; the recommended mode needs Windows 11 24H2 or later and ends leftover children when the foreground command ends. pi: needs Bash on Windows, Git Bash by default.

**Signing.** Azure Artifact Signing takes individual developers only in the United States and Canada, and its list of countries for organisations does not include China. An OV certificate is about 150 to 300 USD a year with the key on a hardware token or cloud HSM. SignPath is free for open source, with SignPath Foundation shown as the publisher. The Microsoft Store takes MSIX free of charge and shows no SmartScreen warning, but Electrobun does not produce MSIX. No certificate, EV included, gives immediate SmartScreen trust any more; reputation builds per publisher over time.

**Testing from a Mac.** GitHub Actions `windows-latest` and `windows-11-arm` are free for public repositories; this repository is public. A Windows 11 ARM virtual machine on Apple Silicon runs the ARM64 Bun natively and x64 only under emulation, so timing-sensitive process tests belong on real x64. The owner's Windows 11 x64 machine was used for section 1.

## 6. Judgement

1. Start with the process layer, on Windows a Job Object per step behind the existing `platform` functions, with `taskkill /T /F` when the job cannot be made. Half of the failing files wait on it, and what is left after it is the real list.
2. Require Git for Windows and run shell lines with its `sh`. This keeps check commands, notify hooks and the access rules in one grammar on every system, and matches the decision that operad does not bundle git.
3. Add `.gitattributes` with LF first of all; it is one small change and every later Windows result depends on it.
4. Make `access-match` Windows-aware before any agent is allowed to run on Windows with less than full access.
5. Put a Windows job in CI early, with the failing files listed as known, so the list shrinks in the open and macOS changes cannot add to it unseen.
6. Support Windows 11 x64 first, as Electrobun does. Decide signing when the desktop app builds; nothing before that depends on it.

Not checked here: git with long paths, symbolic links without Developer Mode, whether a child's children survive it in an ordinary session, Codex's sandbox with detached processes, Electrobun's build on this machine.

## Sources

- Electrobun: https://docs.electrobun.dev/electrobun/guides/compatability/ , `/guides/cross-platform-development/`, `/guides/bundling-and-distribution/`, `/guides/code-signing/`, `/guides/updates/`, `/apis/browser-window/`, `/apis/tray/`, `/apis/application-menu/`; https://github.com/blackboardsh/electrobun/issues (read 2026-11-30)
- Bun: https://bun.com/blog/bun-v1.4 (2026-08-20), https://bun.com/blog/bun-v1.3.14 (2026-05-13), https://bun.com/docs/runtime/child-process , https://bun.com/docs/compiler/executables
- Claude Code: https://code.claude.com/docs/en/setup.md , `/tools-reference.md`, `/agent-sdk/troubleshooting.md`
- Codex: https://learn.chatgpt.com/docs/windows/windows-sandbox , `/windows/windows-app`
- pi: https://docs.pi.dev/latest/windows
- Signing: https://learn.microsoft.com/azure/artifact-signing/quickstart , https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options , https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation , https://signpath.org/terms
- Runners: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
