/** How a snapshot reads: the row's short note, the `/usage` block and the section's table. */

import { isLimited, type Snapshot, type UsageWindow } from "./model.ts";

/** The line `/usage` starts with, so `left` is said once and not after every number. */
export const USAGE_HEADER = "What is left in each window:";

/** A window at or under this share left, or at its limit, shows when it resets. */
const LOW_LEFT = 10;

/** The time until `at`, as `3d 4h`, `2h 14m` or `9m`; empty once it has passed. */
export function untilText(at: number, now: number): string {
  const minutes = Math.floor((at - now) / 60000);
  if (minutes <= 0) return "";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes % 60 > 0 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${minutes}m`;
}

/** A moment in the reader's own time, as `2026-12-20 08:52`. */
function localTimeText(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nameOf(window: UsageWindow): string {
  return window.group === undefined ? window.label : `${window.group} ${window.label}`;
}

/** The row's state: `ok`, `limited`, or `unknown` when there are no numbers. */
export function stateOf(snapshot: Snapshot | undefined): string {
  if (snapshot === undefined || snapshot.windows.length === 0) return "unknown";
  return isLimited(snapshot) ? "limited" : "ok";
}

/** The row's note: what is left in each window, or why nothing is known. */
export function noteOf(snapshot: Snapshot | undefined): string | undefined {
  if (snapshot === undefined) return undefined;
  if (snapshot.windows.length === 0) return snapshot.error;
  return snapshot.windows.map((window) => `${nameOf(window)} ${100 - window.usedPercent}% left`).join(" · ");
}

/** What is left of a window; a window the provider calls exhausted is empty. */
function leftOf(window: UsageWindow): number {
  return window.limited === true ? 0 : Math.max(0, Math.min(100, 100 - window.usedPercent));
}

/** When a low window starts over: the wait when it is ahead, else the local time. */
function resetOf(window: UsageWindow, now: number): string | undefined {
  if (window.resetsAt === undefined) return undefined;
  const until = untilText(window.resetsAt, now);
  return until.length > 0 ? `resets in ${until}` : `resets ${localTimeText(window.resetsAt)}`;
}

/** One window on its group's line, with its reset only when little or nothing is left. */
function windowText(window: UsageWindow, now: number): string {
  const left = leftOf(window);
  const base = `${window.label} ${left}%`;
  if (left > LOW_LEFT && window.limited !== true) return base;
  const reset = resetOf(window, now);
  return reset === undefined ? base : `${base} (${reset})`;
}

/** A label's length in minutes, when it is the short `5h`/`7d`/`30d` form. */
function minutesOf(label: string): number | undefined {
  const match = /^(\d+)([mhd])$/.exec(label);
  if (match === null) return undefined;
  const value = Number(match[1]);
  const unit = match[2];
  return unit === "d" ? value * 1440 : unit === "h" ? value * 60 : value;
}

/** The windows of one group, shortest first; an unknown label keeps its place at the end. */
function windowsInOrder(windows: readonly UsageWindow[]): UsageWindow[] {
  return [...windows].sort((a, b) => {
    const left = minutesOf(a.label);
    const right = minutesOf(b.label);
    if (left === undefined && right === undefined) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return left - right;
  });
}

/** One line per window group, the group's name before its windows when it has one. */
function groupLines(windows: readonly UsageWindow[], now: number): string[] {
  const groups = new Map<string | undefined, UsageWindow[]>();
  for (const window of windows) {
    const key = window.group === undefined || window.group.length === 0 ? undefined : window.group;
    const found = groups.get(key);
    if (found === undefined) groups.set(key, [window]);
    else found.push(window);
  }
  return [...groups.entries()].map(([group, list]) => {
    const body = windowsInOrder(list)
      .map((window) => windowText(window, now))
      .join(" · ");
    return group === undefined ? body : `${group} · ${body}`;
  });
}

/**
 * One block a chat reads for a subscription: its title in bold, then one line
 * per group of windows, or the reason it could not be read. `/usage` joins these
 * blocks under {@link USAGE_HEADER}.
 */
export function usageBlock(title: string, snapshot: Snapshot | undefined, now: number): string {
  const lines = [`**${title}**`];
  if (snapshot === undefined) {
    lines.push("No reading yet.");
  } else if (snapshot.error !== undefined && snapshot.error.trim().length > 0) {
    lines.push(snapshot.error);
  } else if (snapshot.windows.length === 0) {
    lines.push("No reading yet.");
  } else {
    lines.push(...groupLines(snapshot.windows, now));
  }
  return lines.join("\n");
}

/** The section: one line of plan, then a table with a row per window. */
export function usageMarkdown(title: string, snapshot: Snapshot | undefined, now: number): string {
  if (snapshot === undefined) return `No reading of ${title} yet.`;
  const lines: string[] = [];
  if (snapshot.plan !== undefined) lines.push(`Plan: ${snapshot.plan}`, "");
  if (snapshot.error !== undefined) lines.push(snapshot.error, "");
  if (snapshot.windows.length > 0) {
    lines.push("| Window | Used | Left | Resets |", "|---|---|---|---|");
    for (const window of snapshot.windows) {
      const reset =
        window.resetsAt === undefined
          ? ""
          : `${new Date(window.resetsAt).toISOString().slice(0, 16).replace("T", " ")} UTC${
              untilText(window.resetsAt, now) === "" ? "" : ` (in ${untilText(window.resetsAt, now)})`
            }`;
      const left = window.limited === true ? "0% (limit reached)" : `${100 - window.usedPercent}%`;
      lines.push(`| ${nameOf(window)} | ${window.usedPercent}% | ${left} | ${reset} |`);
    }
  }
  return lines.join("\n").trimEnd();
}
