# Scripts

## Checking Windows Job Objects

`windows-job-spike.ts` runs on Windows only. It checks that a Job Object made
through `bun:ffi` holds a spawned tree and ends it (ADR 0041), prints one `ok`
or `FAIL` line per fact and exits 1 when any fails.

```sh
bun scripts/windows-job-spike.ts
```

## Benchmarking `serve`

`bench-serve.ts` runs one fixed load scenario against a serve built from any
checkout, then prints one JSON object with the measurements.

```sh
bun scripts/bench-serve.ts --repo . --label current --repeat 3 \
  --duration 20000 --store-from ~/.operad/store --out /tmp/serve-current.json
```

It never opens the real home. It makes a temp home and starts the serve of
`--repo` there. Without `--store-from` the home is synthetic: a small plugin
adds three jobs whose step logs grow every 50 ms, one chat whose live reply is
pushed every 50 ms, and two runs waiting for a person. With `--store-from DIR`
it copies `log.sqlite` and `plugins.sqlite` from that store dir with SQLite's
`VACUUM INTO`, so the measured home has the same lasting facts and objects as
the source. Active runs in the copy are ended before serve starts; the source
is never written.

The scenario keeps the same shape for the measured time:

- three growing run objects, whose growth the kernel announces at its 250 ms
  window;
- one streaming chat-like reply with its 50 ms tails;
- two person waits, so pending has work;
- a terminal-like client and a desktop-like client following `/v1/events` and
  reading pending, running, object lists and open live sections;
- an independent probe reading `/v1/pending` and `/v1/running` every second.

The measurements are:

| Field | Meaning |
|---|---|
| `cpuSeconds` | serve process CPU time over the measured time (child runs excluded) |
| `cpuPercentMedian`, `cpuPercentPeak` | serve CPU from samples every 250 ms, excluding the first baseline interval |
| `rssPeakBytes` | peak serve RSS |
| `eventLatencyP50`, `eventLatencyP95` | `tail` event's plugin timestamp to the client reading it |
| `pendingP50`, `pendingP95`, `runningP50`, `runningP95` | HTTP response time for those requests |
| `eventsPerSecond` | change, tail and reset events over the measured time |
| `logReadsPerSecond` | requests for an object's `log` section over the measured time |
| `requests` | request counts by endpoint |

`logReadsPerSecond` counts the log section requests the clients made, not reads
inside serve: the script changes no product code, so there is no counter in the
log backend. The request counts and event rates show the rest of the work the
clients made.

`--repeat N` runs the whole scenario N times, each in a new temp home, and
reports the median of each per-run metric plus its own summary. Every run prints
the machine load before and after; record that beside the numbers.

To profile the measured window, add `--profile-dir DIR`:

```sh
bun scripts/bench-serve.ts --repo . --label current --duration 20000 \
  --store-from ~/.operad/store --profile-dir /tmp/serve-profile
```

Serve then runs under `bun --cpu-prof`; after it exits the script prints the top
five source frames by self time, as `file:line function`. The profile is cut to
the measured time, not startup or cleanup.

To compare a change, run the same script twice against worktrees of the two
commits, with the same `--duration`, `--repeat` and `--store-from`:

```sh
git worktree add --detach /tmp/operad-before <old-commit>
git worktree add --detach /tmp/operad-after <new-commit>
(cd /tmp/operad-before && bun install --frozen-lockfile)
(cd /tmp/operad-after && bun install --frozen-lockfile)
bun scripts/bench-serve.ts --repo /tmp/operad-before --label before \
  --repeat 3 --duration 20000 --store-from ~/.operad/store --out /tmp/before.json
bun scripts/bench-serve.ts --repo /tmp/operad-after --label after \
  --repeat 3 --duration 20000 --store-from ~/.operad/store --out /tmp/after.json
```

### A measured comparison (T-0921 and its follow-ups)

The comparison below used the synthetic home (no `--store-from`), `--repeat 3`
and `--duration 10000`, against the commit before T-0921 (`2f4f4c3f`) and the
tree that keeps the view, limit and question reads incremental:

```sh
bun scripts/bench-serve.ts --repo /tmp/operad-before --label before --repeat 3 \
  --duration 10000 --profile-dir /tmp/prof-before --out /tmp/serve-before.json
bun scripts/bench-serve.ts --repo . --label after --repeat 3 \
  --duration 10000 --profile-dir /tmp/prof-after --out /tmp/serve-after.json
```

| Measurement | Before | After |
|---|---|---|
| serve CPU seconds (median) | 0.50 | 0.41 |
| CPU median / peak | 4.0% / 11.8% | 3.9% / 11.8% |
| peak RSS | 92.1 MiB | 91.1 MiB |
| pending p95 | 2.7 ms | 2.0 ms |
| running p95 | 1.8 ms | 1.0 ms |

The machine load was high (11.82 / 8.54 before starting the two runs), so read
these as directional rather than as a clean baseline. The top self-time frame
of both profiles was SQLite's `query`; before it took 1.7%, after 2.9%, with
`running.isRunning` and `presentation.viewContext` next.

The queries the change keeps cheap are:

- the active run list, `SELECT ... FROM runs r WHERE r.ended_at IS NULL
  ORDER BY r.started_at, r.run_id`, which now uses `runs_active_started`;
- the change snapshot, one `UNION ALL` of the active runs and the rows newer
  than the last snapshot, instead of two reads;
- each run's history, `SELECT ... FROM facts WHERE run_id = ? AND seq > ?`,
  instead of reading it from sequence 0 on every view or change.

`--keep` leaves the temp home; otherwise it is removed after serve stops.

## Benchmarking an idle `serve`

`bench-idle-serve.ts` measures the CPU an idle `serve` uses on a large object
store, and how long `operad pending` takes against it.

```sh
bun scripts/bench-idle-serve.ts --repo . --label after
```

It builds a temp home (never the real one) with ~1500 merged tasks whose
briefs are 10-50 KiB, so the objects table has overflow pages, registers a
repository and a plan, and starts the serve of `--repo` on port 0. The fixture
is built with the engine and dev code of `--repo` too, so a base checkout's
store does not already hold an index its serve does not create. Nothing in the
fixture changes while it runs.

`--count` (default 1500), `--duration` (default 10000 ms), `--warmup`
(default 3000 ms) and `--keep` (leave the temp home) change the run. It prints
one JSON object:

| Field | Meaning |
|---|---|
| `count` | tasks in the fixture |
| `cpuSeconds` | serve process CPU time over the measured window |
| `cpuPercent` | that CPU time as a percentage of the window |
| `pendingP50Ms` | median of five `operad pending` runs after the window |

The script fails instead of printing a number when `ps` cannot be read or
`operad pending` exits non-zero: a failed measurement must not look like a
valid one. Compare two checkouts as for `bench-serve.ts`: run it against
worktrees of the two commits with the same options, and record the machine load
beside the numbers.
