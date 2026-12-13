/** How a snapshot reads: the row's short note and the section's table. */

import { isLimited, type Snapshot, type UsageWindow } from "./model.ts";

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

/**
 * One line a chat reads for a subscription: its title, the row's state and what
 * is left in each window, in the row's own words. `/usage` joins these lines.
 */
export function usageLine(title: string, snapshot: Snapshot | undefined): string {
  const state = stateOf(snapshot);
  const note = noteOf(snapshot);
  return note === undefined || note.trim().length === 0 ? `${title}: ${state}` : `${title}: ${state} · ${note}`;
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
