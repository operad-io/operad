# ADR 0041: The Platform Process Layer on Windows

Status: accepted

## Background

operad runs commands, agents and terminals, and must end everything each of them started. On macOS and Linux that rests on process groups, signals, `sh` sentinels, and a marker in the environment that is found again with `ps` or `/proc`. Windows has no process group that can be ended, a signal there ends one process at once without running its handler, and another process's environment is not cheap to read. Windows has the Job Object: a set of processes that every child joins, that can be listed and ended as one, and that the system can end when its owner is gone.

## Decisions

### D1: The platform module hides the difference

What one start began is a process tree. On macOS and Linux it is a process group; on Windows it is a Job Object. Only the platform module knows which. `runLine`, the harness run, the Claude worker's start of `claude`, terminals, the MCP server client and `killProcessGroup` go through it, and no plugin calls the Windows system itself.

On Windows the number `killProcessGroup` takes is the pid of the first process of a tree the calling process started. `SIGKILL` ends the whole tree; `0` and every other signal send nothing. Each answers true when the tree had a live process, and false when it had none or the pid names no tree of the caller.

The rest of this record is about Windows. What the other records say about a process group, a signal or the run marker describes macOS and Linux.

### D2: One Job Object for each tree

Each command line, harness run, terminal, MCP server and kept worker has a job of its own, made through `bun:ffi` on `kernel32.dll`; no package is added. The job

- has a random name, `Global\operad-<token>`, so another process of the same user, in any logon session, can open it, and nobody can guess it;
- ends its processes when its last handle closes (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`);
- lets no process leave (neither breakaway limit is set);
- has one handle that stays open, held by the process that owns the tree and not inherited by any child. Anyone else who opens it closes it as soon as the one thing it came for is done.

A job holds a tree, not a step: a command is stopped alone while the step's other commands run on, and every process of a step belongs to one of the trees the step started. A second job around a step's trees would add nothing.

### D3: A launcher joins the job before anything starts

A process that is put in a job after it started may already have a child outside it. So the first process of a tree, other than a kept worker (D8), is the platform's launcher, a Bun program: it opens the job by name, puts itself in it, closes its handle, and only then starts the program, which inherits the launcher's standard input and output. The launcher ignores the console's interrupt and break events: `SetConsoleCtrlHandler(NULL, TRUE)` makes it ignore Ctrl+C without a callback, and no-op JS listeners for `SIGINT` and `SIGBREAK` let libuv answer Ctrl+Break, so a Ctrl+C or Ctrl+Break meant for the program does not end the launcher first. A console close cannot be ignored: Windows ends the process after its handlers return, whatever they answer. The launcher does not listen for the close (`SIGHUP`): libuv's own close handler returns late, which would keep the console alive until Windows' timeout. The launcher and the program share that console, so both see the close, and the job's kill-on-close (D2, D4) ends what the launcher leaves. The launcher is never what keeps a closing console alive.

The ignore attribute is inherited by any child started after the call, so the launcher sets it before it starts anything and a plain-mode launcher clears it again with `SetConsoleCtrlHandler(NULL, FALSE)` before it starts the program: a terminal's program must see the console's Ctrl+C as it would without a launcher. Its JS listeners stay, so Ctrl+C still does not end the launcher before the program.

For a command line and a harness run the launcher speaks the control lines of the `sh` sentinel on its standard error, `ready` once it has joined and `end <status>` when the program exits, and stays until the tree is ended. The code that reads those lines is the same on every system. A command line's standard error goes to its standard output; a harness's goes to the file the caller names. For `claude`, an MCP server and a terminal the launcher writes nothing of its own, leaves standard error to the program, and exits with the program's status.

A command line runs as `sh -c` with the `sh` of the installed Git for Windows, found from that installation and not by the bare name on `PATH`, so a line has one grammar on every system. The status of a line is what its shell reports, with the same reading of 128 and above as a signal. The status of any other program is the number Windows gives, and no signal is named for it.

A launcher is started with no window and is not detached. That gives it a console nobody sees, which the program and everything under it share; a terminal's launcher has the pseudo console instead. A detached launcher would have no console, and each console program under it would open a window.

### D4: Ending a tree

A tree is ended by `TerminateJobObject`, on a stop and after a command or a harness run reports its end. The owner then waits, for a bounded time, until the job holds no live process, and closes it. Every process the tree started ends, also one that detached itself. When the owner dies without doing this, the system closes its handle and ends the tree, so nothing watches the owner's pid.

### D5: Asking before ending

Windows has no signal that asks a tree to stop, so a request is made only where the program has a channel for it, and the tree is ended after the same grace as on other systems:

- a harness worker reads a `stop` line on its standard input, which its host keeps open for the whole run, and treats it as a cancel: it writes its `cancelled` Result;
- an MCP server has its standard input closed;
- a terminal has its pseudo console closed, which tells each program on it that the console is closing.

A command line, and a program that takes no such request, is ended at once with no grace.

### D6: `claude` ends with its worker

The Claude worker makes a job, starts `claude` through the launcher in it, and keeps the handle. A kill asked of the process it hands the SDK ends the job, and the worker closes the job when `claude` has exited. A worker that dies leaves no `claude` behind (D4). This job lies inside the job of the harness run or of the kept worker, so ending the outer one ends it too.

### D7: What a step leaves behind

The platform keeps, in the process that runs a step, the trees that step started. When the step ends, each tree still open is ended and the step's log says how many processes there were and the pid and program file of each. No environment marker is read, no process table is listed, and nothing polls for forks. At serve start there is nothing to look for: a tree does not outlive its owner.

### D8: Kept workers

A kept worker makes its own job, named from its record's token, joins it before it starts anything, and holds the only lasting handle, so whatever it started ends when it ends. A stop asks over the socket, waits the grace, then opens the job by that name and ends it. When the name does not open, the worker and its tree are gone and nothing is signalled. A pid is never used to decide what to end, and no command line is read. A worker that cannot make or join its job is not kept: it answers one reply and exits.

### D9: Terminals and held folders

A terminal's program runs through the launcher on the pseudo console, in a job `serve` owns. The program's exit ends the terminal but not the job: what it left running stays, and a terminal has a live process while its job does. Closing the terminal closes the pseudo console, waits the grace and ends the job. Since no process can leave a job, this also ends what made itself a daemon.

A hold on a folder records the name of the tree's job. Whoever releases the folder opens the job by name, ends it and waits, for a bounded time, until it holds no live process: ending a job can finish after the call returns, and Windows may refuse to remove a folder that a live process works in. When the time is up the release answers all the same. A name that does not open means the tree is gone, and the hold is removed.

### D10: A process that outlives its starter

The runtime ties an ordinary child's life to its parent's on Windows. So a process that must outlive the one that starts it, a run's process, a replacement `serve`, a `serve` a client starts and a kept worker, is started detached and with no window, and belongs to no tree of its starter. One started from inside a tree stays in that tree's job and ends with it. A detached process has no console, so every program it starts, a launcher or not, is started with no window.

### D11: Stopping `serve` and reloading

`operad serve stop` signals and ends no `serve` and no supervisor. It first stops every kept worker as D8 says, whether or not a `serve` runs. Then it finds who is there, writes a stop request in the home, and waits.

A pid in the lock or in the supervisor's record proves nothing: the process may be gone, with the record left behind, and the pid may be another program's. So each `serve` and each supervisor listens, for as long as it lives, on a named pipe whose name is made from the home's real path and its own pid, and it listens before it takes the lock or is recorded as a supervisor. A process that cannot listen does not start. A `serve` that is about to become the supervisor of a reload records itself before it releases the lock, so the lock or the record names it all through the reload. A pid is a live `serve` or supervisor of this home exactly when the pipe for it exists. No command line and no parent is read.

`serve stop` tries the pipe of the lock's holder and of the recorded supervisor, each on its own: neither has to be the other's parent. The request, `serve-stop.json`, names every one of the two that answers. A record whose pid does not answer is left out, and the supervisor's record is removed. When neither answers, no `serve` runs and no request is written. The command is done when neither a supervisor it named nor the lock's holder, whichever process that is by then, answers.

`serve` and its supervisor watch for the file, also looking once when they start. A request that names a `serve` or a supervisor, or the supervisor of a supervised `serve`, stops it the way a stop signal does elsewhere. A supervisor that sees its request starts no further serve and waits for the one it has. `serve stop` removes the file when it is done and when it gives up at its timeout, and a starting serve removes one that names neither itself nor its supervisor.

A supervisor passes nothing to the serve it started: Ctrl+C and the closing of the console reach both, and the request file is read by both. A reload needs no request, since the serve that reloads exits by itself.

### D12: Without a job

When a job cannot be made or joined, the program still runs. Its tree is ended with `taskkill /T /F` on the launcher's pid while the launcher lives, and the launcher, which then watches its owner's pid, does the same to itself when the owner is gone. This follows parent links, so a process whose parent has already exited is not found; the log says once that processes may be left running. A hold for a tree with no job records no job name. A release ends nothing of it itself: it marks the hold released and waits, for the bounded time of D9, until the hold is dropped. The owner watches its holds, ends a released tree and then drops the hold. It cannot wait for the folder to be gone, since the tree may be what keeps it there.

## Not decided here

File locks, the start time of a process, replacing a file another process has open, finding programs and the access profile's reading of Windows paths. A tree is not a sandbox: it limits no process's rights (ADR 0025).
