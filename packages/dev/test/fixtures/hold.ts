/**
 * Shell text for a test fixture that blocks until a line arrives on a fifo, and
 * that cannot outlive its owner or `lifetimeSecs` seconds.
 *
 * It is POSIX sh, because a key command runs under `sh -c` and `/bin/sh` is
 * dash on the check host: the shell opens the fifo read-write (that never
 * blocks) and `read`s it, so the wait is on the fifo's line itself. A watcher in
 * the background ends the wait by writing a line of its own when the owner
 * process is gone, or when the lifetime is past. So a test killed before its
 * `finally` runs leaves no shell waiting for ever, and a reused or zombie owner
 * pid is only a delay: the lifetime is the last backstop. A passing test ends
 * the wait by writing the release line, never by the watcher.
 *
 * `announce` runs in a child after the fifo is open, so a caller's ready event
 * belongs there: when the event is seen the reader exists, and a release written
 * on it is buffered for the wait instead of being dropped with a fifo that had
 * no reader yet. `announce` runs in its own child, and the watcher starts as
 * soon as that child does and ends it too, so an announce that blocks cannot
 * outlive the owner or the lifetime.
 */
export const HOLD_LIFETIME_SECS = 600;

export function holdUntilReleased(
  release: string,
  owner: number = process.pid,
  lifetimeSecs: number = HOLD_LIFETIME_SECS,
  announce: string = "",
): string {
  const watcher =
    `(` +
    `i=0; ` +
    `while [ "$i" -lt ${lifetimeSecs} ]; do ` +
    `sleep 1; ` +
    `i=$((i + 1)); ` +
    `kill -0 ${owner} 2>/dev/null || { echo hold: owner gone >&2; echo owner-gone >&3; kill "$announce_pid" 2>/dev/null; exit 0; }; ` +
    `done; ` +
    `echo hold: lifetime >&2; echo lifetime >&3; kill "$announce_pid" 2>/dev/null` +
    `) & `;
  return (
    `exec 3<>'${release}'; ` +
    `announce_pid=; ` +
    (announce === "" ? "" : `(${announce}) & announce_pid=$!; `) +
    watcher +
    `watcher=$!; ` +
    (announce === "" ? "" : `wait "$announce_pid" 2>/dev/null; `) +
    `read -r _ <&3; ` +
    `kill "$watcher" 2>/dev/null || true`
  );
}
