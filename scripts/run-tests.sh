#!/usr/bin/env bash
# run-tests.sh [package...]: runs the test suite, or the tests of the named
# packages (directory names under packages/, such as tui or harness/claude, or
# core). An argument that starts with ./ or / is a test directory outside
# packages/. With no argument it runs every package, core and scripts/.
#
# Light and heavy tests run as separate steps. A heavy test starts a real
# process, builds a real git repository, opens a port, or holds a lot of memory;
# it lives under test/heavy/ of its package (ADR 0036 D2). The light step
# leaves those files out and runs in OPERAD_TEST_PARALLEL worker processes (bun test --parallel; a whole
# number of 1 or more, default 2: several task checks and an integration check
# run at once on a 10-core Mac, and 4 made the step limits tests time out). The
# heavy step runs the heavy directories of the selected packages in
# OPERAD_TEST_HEAVY_PARALLEL worker processes (default 8), beside the light step
# (OPERAD_TEST_OVERLAP=0 runs it after instead). On the check host (idle, light
# parallel 5) a full run took 714 s on main, 946 s with heavy 4 after light,
# 761 s with 6 after, 619 s with 6 beside, 450 s with 8 beside: the heavy files
# are mostly waiting, so they want more workers than the light step does. packages/tui keeps its own step, one
# file after another, heavy files included: --parallel=1 isolates each file, so
# each has its own temporary directory, without running two files at once.
# The heavy step starts beside the light and tui steps; its output is shown
# when they end.
# All steps run; the exit code is non-zero when any failed.
#
# The run has a temporary directory of its own (TMPDIR, a new ort.XXXXXX under
# the caller's), which is removed when the script ends, also after a failure or
# a stop. Each test file gets a folder there named after the file. A test removes
# what it makes: when anything is left after the steps, the run names the test
# file and its entries and fails. Only a SIGKILL of the script leaves the
# directory behind, as that one entry.
#
# Every run ends its output with the ten slowest tests of the run (file, test,
# seconds; scripts/slowest-tests.ts). That only lists: it never fails the check.
# A heartbeat line prints every OPERAD_TEST_HEARTBEAT_SECS seconds (default
# 60, 0 turns it off) only while a step's report or output file grows, so a
# silent hang still trips a gate's stall limit.
# Every full run (no package name) also appends one line to the times file
# (OPERAD_TEST_TIMES, default ~/.operad-test-times; see scripts/test-times.ts,
# which prints the median, the fastest and the number of runs).
set -uo pipefail
cd "$(dirname "$0")/.."
preload="$PWD/scripts/test/per-file-tmpdir.ts"
parallel=${OPERAD_TEST_PARALLEL:-2}
heavy_parallel=${OPERAD_TEST_HEAVY_PARALLEL:-8}
overlap=${OPERAD_TEST_OVERLAP:-1}
if ! [[ "$parallel" =~ ^[1-9][0-9]*$ ]]; then
  echo "run-tests: OPERAD_TEST_PARALLEL must be a whole number of 1 or more, not '$parallel'" >&2
  exit 2
fi
if ! [[ "$heavy_parallel" =~ ^[1-9][0-9]*$ ]]; then
  echo "run-tests: OPERAD_TEST_HEAVY_PARALLEL must be a whole number of 1 or more, not '$heavy_parallel'" >&2
  exit 2
fi
if [ $# -eq 0 ]; then
  names=()
  for manifest in packages/*/package.json packages/*/*/package.json; do
    dir=${manifest%/package.json}
    names+=("${dir#packages/}")
  done
  if [ -f core/package.json ]; then names+=(core); fi
  extra=("./scripts/")
else
  names=()
  extra=()
  for arg in "$@"; do
    case "$arg" in
      ./*|/*) extra+=("$arg") ;;
      *) names+=("$arg") ;;
    esac
  done
fi

# True when a directory holds a test file outside its test/heavy/ directory.
has_light() {
  [ -d "$1" ] && find "$1" -path '*/test/heavy/*' -prune -o -name '*.test.ts' -print -quit | grep -q .
}
# True when a directory holds any test file, its heavy ones included.
has_tests() {
  [ -d "$1" ] && find "$1" -name '*.test.ts' -print -quit | grep -q .
}
# True when a package has at least one test file under its test/heavy/ directory.
has_heavy() {
  [ -d "$1/test/heavy" ] && find "$1/test/heavy" -name '*.test.ts' -print -quit | grep -q .
}

together=()
alone=()
heavy=()
for name in "${names[@]+"${names[@]}"}"; do
  if [ "$name" = core ]; then
    dir="./core"
  else
    dir="./packages/${name}"
  fi
  if [ "$name" = tui ]; then
    # The opentui native library cannot load under --parallel, so the whole tui
    # package keeps its own serial step, heavy files included.
    if has_tests "$dir"; then alone+=("$dir/"); fi
  else
    if has_light "$dir"; then together+=("$dir/"); fi
    if has_heavy "$dir"; then heavy+=("$dir/test/heavy"); fi
  fi
done
for dir in "${extra[@]+"${extra[@]}"}"; do
  if has_light "$dir"; then together+=("$dir"); fi
done
heartbeat=${OPERAD_TEST_HEARTBEAT_SECS:-60}
if ! [[ "$heartbeat" =~ ^[0-9]+$ ]]; then
  echo "run-tests: OPERAD_TEST_HEARTBEAT_SECS must be a whole number of seconds, not '$heartbeat'" >&2
  exit 2
fi
reports=$(mktemp -d) || exit 2
scratch_base=${TMPDIR:-/tmp}
scratch=$(mktemp -d "${scratch_base%/}/ort.XXXXXX") || { rm -rf "$reports"; exit 2; }
heartbeat_pid=
parent=$$
started=$(date +%s)
# The heartbeat runs in a process group of its own, so stopping it also stops
# the sleep it waits in. It also stops by itself within a second of this script
# going away (a SIGKILL of the command's group does not reach it), so it does
# not hold the output pipe open. It prints only when the captured output of a
# step grew (the junit reports are written once, at the end of a step, and are
# no sign of progress), so a worker spinning without writing anything is still
# a stall. While an overlapped heavy step keeps writing, a hang in the light
# step shows only after the heavy step ends.
report_bytes() {
  local total=0 file size
  for file in "$reports"/*; do
    case "$file" in
      *.out) ;;
      *) continue ;;
    esac
    [ -f "$file" ] || continue
    size=$(wc -c <"$file" 2>/dev/null | tr -d ' ')
    total=$((total + ${size:-0}))
  done
  echo "$total"
}
stop_heartbeat() {
  if [ -n "$heartbeat_pid" ]; then
    kill -TERM -"$heartbeat_pid" 2>/dev/null || kill -TERM "$heartbeat_pid" 2>/dev/null || true
    wait "$heartbeat_pid" 2>/dev/null || true
    heartbeat_pid=
  fi
}
cleanup() {
  stop_heartbeat
  rm -rf "$reports"
  # A test stopped half way may leave a directory it had made read-only.
  rm -rf "$scratch" 2>/dev/null || { chmod -R u+rwx "$scratch" 2>/dev/null; rm -rf "$scratch"; }
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$heartbeat" != 0 ]; then
  set -m
  (
    seen=$(report_bytes)
    while :; do
      waited=0
      while [ "$waited" -lt "$heartbeat" ]; do
        kill -0 "$parent" 2>/dev/null || exit 0
        sleep 1 </dev/null >/dev/null 2>&1
        waited=$((waited + 1))
      done
      now=$(report_bytes)
      [ "$now" -gt "$seen" ] || continue
      seen=$now
      # A report written just as its step ends is not progress into silence.
      ls "$reports"/active-* >/dev/null 2>&1 || continue
      printf 'run-tests: still running (%ss, %s bytes of output)\n' \
        "$(($(date +%s) - started))" "$now"
    done
  ) &
  heartbeat_pid=$!
  set +m
fi
code=0
steps=""
tests=0
# step <name> <test args...>: runs one bun test step, times it, keeps its junit report.
step() {
  local name=$1 began count
  shift
  began=$(date +%s)
  : >"$reports/active-$name"
  bun test --preload "$preload" --timeout 30000 --reporter=junit --reporter-outfile="$reports/$name.xml" "$@" || code=1
  rm -f "$reports/active-$name"
  steps="$steps $name=$(($(date +%s) - began))"
  count=$(sed -n 's/^<testsuites [^>]*tests="\([0-9]*\)".*/\1/p' "$reports/$name.xml" 2>/dev/null | head -n 1)
  tests=$((tests + ${count:-0}))
}
# From here on, what a test makes in the temporary directory is in this one.
# Each test file gets a folder of its own, named after the file, so a leftover
# names the test that made it.
export TMPDIR="$scratch"
tests_root="$scratch/files"
mkdir -p "$tests_root"
export RUN_TESTS_TMPDIR_ROOT="$tests_root"
if [ ${#heavy[@]} -gt 0 ] && [ "$overlap" = 1 ]; then
  (
    began=$(date +%s)
    : >"$reports/active-heavy"
    bun test --preload "$preload" --timeout 30000 --reporter=junit --reporter-outfile="$reports/heavy.xml" --parallel="$heavy_parallel" "${heavy[@]}" >"$reports/heavy.out" 2>&1
    status=$?
    rm -f "$reports/active-heavy"
    echo "$status" >"$reports/heavy.code"
    echo $(($(date +%s) - began)) >"$reports/heavy.secs"
  ) &
  heavy_pid=$!
fi
if [ ${#together[@]} -gt 0 ]; then
  step together --parallel="$parallel" --path-ignore-patterns='**/test/heavy/**' "${together[@]}"
fi
if [ ${#alone[@]} -gt 0 ]; then
  step tui --parallel=1 "${alone[@]}"
fi
if [ ${#heavy[@]} -gt 0 ] && [ "$overlap" != 1 ]; then
  step heavy --parallel="$heavy_parallel" "${heavy[@]}"
fi
if [ ${#heavy[@]} -gt 0 ] && [ "$overlap" = 1 ]; then
  wait "$heavy_pid"
  cat "$reports/heavy.out"
  [ "$(cat "$reports/heavy.code")" -eq 0 ] || code=1
  steps="$steps heavy=$(cat "$reports/heavy.secs")"
  count=$(sed -n 's/^<testsuites [^>]*tests="\([0-9]*\)".*/\1/p' "$reports/heavy.xml" 2>/dev/null | head -n 1)
  tests=$((tests + ${count:-0}))
fi
total=$(($(date +%s) - started))
bun scripts/slowest-tests.ts "$reports"/*.xml || true
# Checked after the last bun process of the run, so nothing is still to be made.
left_total=0
while IFS= read -r directory; do
  entries=$(ls -A "$directory" 2>/dev/null)
  [ -n "$entries" ] || continue
  count=$(printf '%s\n' "$entries" | wc -l | tr -d ' ')
  left_total=$((left_total + count))
  file=${directory#"$tests_root"/}
  file=${file//__//}
  echo "run-tests: $file left $count entries in its temporary directory; a test removes what it makes. By name, without the random end:" >&2
  printf '%s\n' "$entries" | sed -E 's/[-.][A-Za-z0-9]{6}$//; s/-[0-9]+$//' | sort | uniq -c | sort -rn >&2
done < <(find "$tests_root" -mindepth 1 -type d -name '*.test.ts' -print)
others=$(find "$scratch" -mindepth 1 -maxdepth 1 ! -name files -print 2>/dev/null)
if [ -n "$others" ]; then
  count=$(printf '%s\n' "$others" | wc -l | tr -d ' ')
  left_total=$((left_total + count))
  echo "run-tests: entries outside a test file's temporary directory; a test removes what it makes:" >&2
  printf '%s\n' "$others" | sed -E 's/[-.][A-Za-z0-9]{6}$//; s/-[0-9]+$//' | sort | uniq -c | sort -rn >&2
fi
if [ "$left_total" -gt 0 ]; then
  # A separate status lets the check rerun tell this from an ordinary failure.
  code=70
  echo "run-tests: the tests left $left_total entries in the temporary directory; a test removes what it makes." >&2
fi
if [ $# -eq 0 ]; then
  commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
  result=pass
  [ "$code" -eq 0 ] || result=fail
  times=${OPERAD_TEST_TIMES:-$HOME/.operad-test-times}
  parallel_fields="parallel=$parallel"
  [ ${#heavy[@]} -eq 0 ] || parallel_fields="$parallel_fields heavyParallel=$heavy_parallel"
  printf 'date=%s commit=%s tests=%s%s total=%s %s result=%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$commit" "$tests" "$steps" "$total" "$parallel_fields" "$result" \
    >>"$times" 2>/dev/null || echo "run-tests: cannot append to $times" >&2
fi
exit "$code"
