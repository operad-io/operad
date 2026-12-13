/**
 * How a routine shows and what a person does with it (ADR 0030 D10): a row with
 * its name, its bot, the next run and the last result; a page with the prompt,
 * the schedule and its runs as history, each run with its process and result;
 * and the actions that edit, pause, resume, run now and remove it.
 *
 * The nightly memory tidy is a built-in routine shown as Dreaming; the tidy
 * source keeps its routine object in step (see `syncDreaming`).
 */

import { CHAT_TYPE, PRIVATE_STATUS, TRANSCRIPT, agentLine, chatData, chatViews } from "@operad-io/chat";
import type {
  ActionArgsSchema,
  ActionTypeDefinition,
  ClientApi,
  JsonValue,
  ObjectRow,
  ObjectStore,
  ObjectViews,
  SectionContent,
  SectionPage,
  StoredObject,
  ViewSection,
} from "@operad-io/engine";
import { BOT_TYPE, readBots, type BotSettings } from "./bot.ts";
import {
  ROUTINE_TYPE,
  SCHEDULE_QUIET_RESULT,
  SCHEDULE_SOURCE,
  checkPromptName,
  editRoutine,
  localStamp,
  markdownCode,
  markdownText,
  nextRun,
  pauseRoutine,
  removeRoutine,
  resumeRoutine,
  runRoutineNow,
  scheduledPromptOf,
  type EditInput,
  type RoutineRun,
  type ScheduledPrompt,
} from "./schedule.ts";
import { agentHostOf } from "./routine-agent.ts";
import { CHECK_ARG_SCHEMA, checkCommandLine } from "./routine-check.ts";

/** What the built-in memory tidy is called. */
export const DREAMING_NAME = "Dreaming";

/** The `builtin` value of the routine the nightly memory tidy keeps. */
export const DREAMING_BUILTIN = "tidy";

/** The object id of one bot's Dreaming routine. */
export function dreamingId(bot: string): string {
  return `dreaming-${bot}`;
}

/** How the routine list is filtered: a removed routine is in its own filter. */
export const ROUTINE_FILTERS = [
  { name: "open", states: ["open", "paused"], default: true },
  { name: "removed", states: ["removed"] },
] as const;

/** The last result a row shows. */
export type RoutineResult = "done" | "nothing to report" | "failed" | "stopped";

/** How the last run of a routine ended; null before the first run and while one is running. */
export function lastResultOf(entry: ScheduledPrompt): RoutineResult | null {
  // A firing that started no run, also one recorded before it joined the history.
  if (entry.last?.failed === true && entry.last.runId === undefined) return "failed";
  const latest = (entry.runs ?? []).at(-1);
  if (latest !== undefined) {
    if (latest.status === "running") return null;
    return latest.status === "quiet" ? "nothing to report" : latest.status;
  }
  const last = entry.last;
  if (last?.result === undefined) return null;
  if (last.failed === true) return "failed";
  return last.result === SCHEDULE_QUIET_RESULT ? "nothing to report" : "done";
}

/** True while one of the routine's runs is in progress, recorded or just started. */
export function routineRunning(entry: ScheduledPrompt): boolean {
  if ((entry.runs ?? []).some((run) => run.status === "running")) return true;
  // An older home may record the firing without its history entry.
  return entry.last?.runId !== undefined && entry.last.result === undefined && entry.last.failed !== true;
}

/** The server's IANA time zone, the one cron expressions run in. */
function zone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function routineRow(object: StoredObject): ObjectRow {
  const entry = scheduledPromptOf(object.data);
  const bot = typeof object.data.bot === "string" ? object.data.bot : "";
  const builtin = typeof object.data.builtin === "string";
  if (entry === undefined) {
    return { id: object.id, title: "Routine", state: "broken", ...(bot === "" ? {} : { parent: `${BOT_TYPE}:${bot}` }) };
  }
  const now = Date.now();
  const next = nextRun(entry, now);
  const removed = object.data.removed === true;
  const result = lastResultOf(entry);
  const running = routineRunning(entry);
  const data: Record<string, JsonValue> = {
    bot,
    schedule: entry.schedule,
    nextRun: next === null || removed ? null : new Date(next).toISOString(),
    lastResult: result,
    lastSummary: entry.last?.result ?? null,
    running,
    paused: entry.paused,
    builtin,
    timeZone: zone(),
    ...(builtin
      ? {}
      : { prompt: entry.prompt, agent: entry.agent ?? null, model: entry.model ?? null, effort: entry.effort ?? null }),
    ...(entry.check === undefined ? {} : { check: entry.check as unknown as JsonValue }),
  };
  return {
    id: object.id,
    title: entry.name,
    state: removed ? "removed" : entry.paused ? "paused" : "open",
    ...(removed ? { final: true } : {}),
    note: bot,
    parent: `${BOT_TYPE}:${bot}`,
    ...(running ? { running: true, mark: "running" as const } : {}),
    ...(typeof object.data.state === "string" && object.data.state === "pending" ? { waiting: true as const } : {}),
    data,
  };
}

/** The section that lists the routine's past runs. */
const RUNS_SECTION = "runs";

/** How many runs a routine's page keeps reachable. */
const RUN_SECTIONS = 30;

/** The short label of a run: when it started locally, how it ended and who started it. */
export function runLabel(run: RoutineRun): string {
  const how = run.status === "quiet" ? "nothing to report" : run.status;
  return `${localStamp(run.at)} · ${how}${run.manual === true ? " · run now" : ""}`;
}

/** The Runs cursor that names one run, so a new run does not move it. */
function runCursor(run: RoutineRun): string {
  return `run-${run.id}`;
}

/** The runs the page keeps, newest first. */
function pageRuns(object: StoredObject): readonly RoutineRun[] {
  const entry = scheduledPromptOf(object.data);
  return [...(entry?.runs ?? [])].sort((left, right) => right.at - left.at).slice(0, RUN_SECTIONS);
}

/** What a run's page says its check did. */
function runCheckLine(run: RoutineRun): string | undefined {
  if (run.check === "quiet") return "Check first: skipped the agent.";
  if (run.check === "output") return "Check first: gave output.";
  if (run.check === "failed") return "Check first: failed.";
  return undefined;
}

/** A run's page starts with its label and its internal id, which a label leaves out. */
function withRunHeading(run: RoutineRun, content: SectionContent): SectionContent {
  // A run that could not start has no record and only a made-up id; it is not shown.
  const id = run.id.startsWith("failed-") || run.id.startsWith("check-") ? "" : ` · ${markdownCode(run.id)}`;
  const heading = `**${runLabel(run)}**${id}`;
  const check = runCheckLine(run);
  const intro = check === undefined ? heading : `${heading}\n\n${check}`;
  return {
    ...content,
    markdown: content.markdown.trim() === "" ? intro : `${intro}\n\n${content.markdown}`,
  };
}

function routineSections(object: StoredObject): readonly ViewSection[] {
  const live = pageRuns(object).find((run) => run.status === "running");
  return [
    // The run in progress is the first thing a person sees, and it stays live
    // until its result is in the history.
    ...(live === undefined ? [] : [{ id: `run-${live.id}`, title: runLabel(live), live: true }]),
    { id: "routine", title: "Routine" },
    { id: RUNS_SECTION, title: "Runs" },
  ];
}

/** The lines a bot page shows for its routines. */
export function routineMarkdown(entries: readonly ScheduledPrompt[], now: number): string[] {
  if (entries.length === 0) return ["Routines: none."];
  const lines = ["Routines:"];
  for (const entry of entries) {
    const next = nextRun(entry, now);
    const state = entry.paused ? " (paused)" : next === null ? "" : `, next ${localStamp(next)}`;
    const result = lastResultOf(entry);
    const ended =
      entry.last?.result === undefined
        ? ""
        : `; last ${result ?? "done"}: ${markdownText(entry.last.result)}`;
    lines.push(`- ${markdownText(entry.name)} (${markdownCode(entry.schedule)}${state})${ended}`);
  }
  return lines;
}

function pageMarkdown(object: StoredObject, settings?: BotSettings): string {
  const entry = scheduledPromptOf(object.data);
  const bot = typeof object.data.bot === "string" ? object.data.bot : "";
  if (entry === undefined) return "This routine has no usable data.";
  const now = Date.now();
  const next = nextRun(entry, now);
  const lines = [`**${markdownText(entry.name)}** · bot ${markdownText(bot)}`];
  const botModel = entry.agent === undefined ? settings?.model : undefined;
  const botEffort = entry.agent === undefined ? settings?.effort : undefined;
  if (object.data.removed === true) lines.push("Removed.");
  if (typeof object.data.builtin === "string") {
    lines.push(
      `Tidies this bot's memory every night at ${entry.schedule.split(" ").slice(0, 2).reverse().map((part) => part.padStart(2, "0")).join(":")}. It runs at its time; a bot whose settings turn Run without asking off first shows a pending card and waits for Run or Skip.`,
    );
  } else {
    lines.push(`Prompt: ${markdownText(entry.prompt)}`);
    lines.push(`Agent: ${entry.agent === undefined ? "the bot's agent" : markdownText(entry.agent)}`);
    lines.push(
      `Model: ${entry.model === undefined ? (botModel === undefined ? "the agent's default" : "the bot's model") : markdownText(entry.model)}`,
    );
    lines.push(
      `Effort: ${entry.effort === undefined ? (botEffort === undefined ? "the agent's default" : "the bot's effort") : markdownText(entry.effort)}`,
    );
  }
  lines.push(
    `Schedule: ${markdownCode(entry.schedule)} (${zone()})${entry.paused ? ", paused" : next === null ? "" : `, next run ${localStamp(next)}`}`,
  );
  if (entry.check !== undefined) {
    lines.push(
      `Check first: ${markdownCode(checkCommandLine(entry.check))} (stops after ${String(entry.check.timeoutSecs)}s)`,
    );
  }
  const result = lastResultOf(entry);
  if (result !== null) lines.push(`Last result: ${result}${entry.last?.result === undefined ? "" : ` — ${markdownText(entry.last.result)}`}`);
  const runs = entry.runs ?? [];
  lines.push(runs.length === 0 ? "No runs yet." : `Runs in the last 30 days: ${runs.length}. They are in Runs, newest first.`);
  return lines.join("\n\n");
}

async function runContent(
  ctx: Parameters<ObjectViews["load"]>[0],
  run: RoutineRun,
  options: Parameters<ObjectViews["load"]>[3],
): Promise<SectionContent> {
  // The run's process and reply are in its record; the transcript renders them.
  const record = await ctx.store.get(CHAT_TYPE, run.id);
  if (record !== undefined && chatData(record.data).run === true) {
    return chatViews.load(ctx, record, TRANSCRIPT, options);
  }
  return {
    markdown: run.result === undefined ? "_No result was recorded._" : markdownText(run.result),
  };
}

/** The header every transcript page repeats; a joined run shows it once. */
function transcriptHeader(chat: ReturnType<typeof chatData>): string {
  const agent = chat.harness.length > 0 ? `Agent: ${agentLine(chat)}\n\n` : "";
  return chat.private === true ? `**${PRIVATE_STATUS}**\n\n${agent}` : agent;
}

/** The transcript data that belongs to one page, not to the chat's state on every page. */
const PAGE_DATA_KEYS = ["replies", "failures", "deliveries"] as const;

/** The data of every transcript page of a run, as one read of the whole run. */
function joinRunData(pages: readonly SectionContent[]): Readonly<Record<string, JsonValue>> | undefined {
  const last = [...pages].reverse().find((page) => page.data !== undefined)?.data;
  if (last === undefined) return undefined;
  const joined: Record<string, JsonValue> = { ...last };
  for (const key of PAGE_DATA_KEYS) {
    const values: JsonValue[] = [];
    for (const page of pages) {
      const value = page.data?.[key];
      if (Array.isArray(value)) values.push(...value);
    }
    if (values.length > 0 || joined[key] !== undefined) joined[key] = values;
  }
  return joined;
}

/** The arrays whose oldest entries go first when joined data is over the section cap. */
const TRIM_DATA_KEYS = ["queued", "pending", "segments", "failures", "deliveries", "replies"] as const;

function runDataBytes(data: Readonly<Record<string, JsonValue>>): number {
  return Buffer.byteLength(JSON.stringify(data), "utf8");
}

/** The joined data with the oldest entries left out, and `leftOut` counts saying how many. */
function trimRunData(
  data: Readonly<Record<string, JsonValue>>,
  maxBytes: number,
): Readonly<Record<string, JsonValue>> | undefined {
  if (runDataBytes(data) <= maxBytes) return data;
  const kept: Record<string, JsonValue> = { ...data };
  const leftOut: Record<string, number> = {};
  const withLeftOut = (): Record<string, JsonValue> =>
    Object.keys(leftOut).length === 0 ? kept : { ...kept, leftOut: { ...leftOut } };
  const dropOldest = (key: string): boolean => {
    const value = kept[key];
    if (!Array.isArray(value) || value.length === 0) return false;
    kept[key] = value.slice(1);
    leftOut[key] = (leftOut[key] ?? 0) + 1;
    return true;
  };
  // Keep the newest replies first; a chat's state on every page goes last.
  while (runDataBytes(withLeftOut()) > maxBytes) {
    let dropped = false;
    for (const key of TRIM_DATA_KEYS) {
      if (dropOldest(key)) {
        dropped = true;
        break;
      }
    }
    if (!dropped) break;
  }
  // A value that is not an array is state, not a page: drop it whole when it alone is too large.
  for (const key of Object.keys(kept)) {
    if (runDataBytes(withLeftOut()) <= maxBytes) break;
    delete kept[key];
    leftOut[key] = (leftOut[key] ?? 0) + 1;
  }
  const trimmed = withLeftOut();
  return runDataBytes(trimmed) <= maxBytes ? trimmed : undefined;
}

/** Every transcript page of a run, joined, so a Runs page loses none of a long run. */
async function completeRunContent(
  ctx: Parameters<ObjectViews["load"]>[0],
  run: RoutineRun,
  full: boolean,
): Promise<SectionContent> {
  const record = await ctx.store.get(CHAT_TYPE, run.id);
  const header = record !== undefined && chatData(record.data).run === true ? transcriptHeader(chatData(record.data)) : "";
  const parts: string[] = [];
  const pages: SectionContent[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const content = await runContent(ctx, run, {
      ...(full ? { full: true } : {}),
      ...(cursor === undefined ? {} : { cursor }),
    });
    const text = pages.length > 0 && header !== "" && content.markdown.startsWith(header)
      ? content.markdown.slice(header.length)
      : content.markdown;
    if (text.length > 0) parts.push(text);
    pages.push(content);
    cursor = content.next;
    if (cursor !== undefined && seen.has(cursor)) break;
    if (cursor !== undefined) seen.add(cursor);
  } while (cursor !== undefined);
  const data = joinRunData(pages);
  const markdown = parts.join("\n\n");
  if (full || data === undefined) {
    return {
      markdown,
      ...(data === undefined ? {} : { data }),
    };
  }
  // The kernel counts the Markdown and data together. Leave a note's room, and
  // give the data at least half the cap even when a long run's Markdown fills it.
  const cap = ctx.sectionCapBytes;
  const noteRoom = 512;
  const markdownBytes = Buffer.byteLength(markdown, "utf8");
  const dataBudget = Math.max(
    0,
    Math.min(cap - noteRoom, Math.max(Math.floor(cap / 2), cap - markdownBytes - noteRoom)),
  );
  const trimmed = trimRunData(data, dataBudget);
  return {
    markdown,
    ...(trimmed === undefined ? {} : { data: trimmed }),
  };
}

async function runsSection(
  ctx: Parameters<ObjectViews["load"]>[0],
  object: StoredObject,
  cursor: string | undefined,
  options: Parameters<ObjectViews["load"]>[3],
): Promise<SectionContent> {
  const runs = pageRuns(object).filter((run) => run.status !== "running");
  const pages = runPages(runs);
  if (runs.length === 0) return { markdown: "_No runs yet._" };
  // An old `run-<id>` link falls back to this section, with the run's id as its cursor.
  const indexOf = (at: string | undefined): number => {
    if (at === undefined) return 0;
    const number = Number(at);
    if (Number.isInteger(number)) return number;
    const runId = at.startsWith("run-") ? at.slice("run-".length) : at;
    return runs.findIndex((item) => item.id === runId);
  };
  const index = indexOf(cursor);
  const run = Number.isInteger(index) ? runs[index] : undefined;
  if (run === undefined) {
    return {
      markdown: "_That page of the runs does not exist._",
      ...(pages === undefined ? {} : { pages }),
    };
  }
  const content = withRunHeading(run, await completeRunContent(ctx, run, options.full === true));
  const following = runs[index + 1];
  return {
    markdown: content.markdown,
    ...(content.data === undefined ? {} : { data: content.data }),
    ...(pages === undefined ? {} : { pages }),
    ...(following === undefined ? {} : { next: runCursor(following) }),
  };
}

/** The table of contents the Runs pages share, when there is more than one run. */
function runPages(runs: readonly RoutineRun[]): readonly SectionPage[] | undefined {
  if (runs.length <= 1) return undefined;
  return runs.map((item, at) => ({
    label: runLabel(item),
    ...(at === 0 ? {} : { cursor: runCursor(item) }),
  }));
}

async function routineLoad(
  ctx: Parameters<ObjectViews["load"]>[0],
  object: StoredObject,
  sectionId: string,
  options: Parameters<ObjectViews["load"]>[3],
): Promise<SectionContent> {
  if (sectionId === "routine") {
    const bot = typeof object.data.bot === "string" ? object.data.bot : "";
    let settings: BotSettings | undefined;
    try {
      settings = readBots(ctx.home, ctx.settings)[bot];
    } catch {
      settings = undefined;
    }
    return { markdown: pageMarkdown(object, settings) };
  }
  if (sectionId === RUNS_SECTION) return runsSection(ctx, object, options.cursor, options);
  if (!sectionId.startsWith("run-")) return { markdown: "" };
  const runId = sectionId.slice("run-".length);
  const entry = scheduledPromptOf(object.data);
  const run = entry?.runs?.find((item) => item.id === runId);
  if (run === undefined) {
    // An old link whose run left the history opens the Runs section instead.
    return runsSection(ctx, object, undefined, options);
  }
  const content = await runContent(ctx, run, options);
  // A read with `after` continues a live transcript; its heading was in the first read.
  return options.after === undefined ? withRunHeading(run, content) : content;
}

/** How a routine shows in a list and on its page. */
export const routineViews: ObjectViews = {
  row: routineRow,
  sections: routineSections,
  // An old `run-<id>` link opens that run's page in Runs; one whose run left the history opens Runs.
  sectionAlias: (object, sectionId) => {
    if (!sectionId.startsWith("run-")) return undefined;
    const runId = sectionId.slice("run-".length);
    const present = pageRuns(object).some((run) => run.id === runId);
    return { section: RUNS_SECTION, ...(present ? { cursor: `run-${runId}` } : {}) };
  },
  load: routineLoad,
};

function botOf(object: { readonly data: Readonly<Record<string, unknown>> }): string {
  return typeof object.data.bot === "string" ? object.data.bot : "";
}

function nameOf(object: { readonly data: Readonly<Record<string, unknown>> }): string {
  return checkPromptName(typeof object.data.name === "string" ? object.data.name : "");
}

const editable = (state: Readonly<Record<string, unknown>>): boolean =>
  state.removed !== true && state.builtin === undefined;

const editableWhy = (object: StoredObject): string | undefined =>
  object.data.removed === true
    ? `routine ${object.id} is removed`
    : object.data.builtin !== undefined
      ? `${DREAMING_NAME} is built in; it is changed in the bot's settings`
      : undefined;

const editArgs: ActionArgsSchema = {
  type: "object",
  properties: {
    schedule: {
      type: "string",
      minLength: 1,
      description: "A five-field cron schedule in the machine's local time zone, such as `0 8 * * *`.",
    },
    prompt: {
      type: "string",
      role: "note",
      minLength: 1,
      description: "What the routine asks the agent each time it runs.",
    },
    agent: { type: "string", description: "The agent a run uses; an empty value clears it, and the bot's agent is used." },
    model: { type: "string", description: "The model a run uses, one the routine's agent lists; an empty value clears it." },
    effort: { type: "string", description: "The effort a run uses; an empty value clears it." },
    check: CHECK_ARG_SCHEMA,
  },
  additionalProperties: false,
};

/** The actions on a routine's own page. */
export const routineActions: readonly ActionTypeDefinition[] = [
  {
    name: "edit",
    on: ROUTINE_TYPE,
    args: editArgs,
    when: editable,
    why: editableWhy,
    run: async (ctx, args) =>
      editRoutine(ctx.store, botOf(ctx.object), nameOf(ctx.object), args as unknown as EditInput, agentHostOf(ctx)),
  },
  {
    name: "pause",
    on: ROUTINE_TYPE,
    when: (state) => editable(state) && state.paused !== true,
    why: editableWhy,
    run: async (ctx) => pauseRoutine(ctx.store, botOf(ctx.object), nameOf(ctx.object)),
  },
  {
    name: "resume",
    on: ROUTINE_TYPE,
    when: (state) => editable(state) && state.paused === true,
    why: editableWhy,
    run: async (ctx) => resumeRoutine(ctx.store, botOf(ctx.object), nameOf(ctx.object)),
  },
  {
    name: "run-now",
    on: ROUTINE_TYPE,
    when: editable,
    why: editableWhy,
    run: async (ctx) => runRoutineNow(ctx.store, botOf(ctx.object), nameOf(ctx.object)),
  },
  {
    name: "remove",
    on: ROUTINE_TYPE,
    confirm: true,
    when: editable,
    why: editableWhy,
    run: async (ctx) => removeRoutine(ctx.store, botOf(ctx.object), nameOf(ctx.object)),
  },
];

/**
 * Closes, once, the chats that scheduled prompts and memory tidies opened
 * before runs stopped being chats (ADR 0030 D10). A run has an `R-` id and is
 * never closed here; a chat already closed is left alone.
 */
export async function closeOldScheduledChats(store: ObjectStore, client: ClientApi): Promise<number> {
  let closed = 0;
  let cursor: string | undefined;
  do {
    const page = await store.list(CHAT_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      const chat = chatData(object.data);
      if (chat.scheduled === undefined || chat.run === true || chat.closed) continue;
      await client.act("chat:close", `${CHAT_TYPE}:${object.id}`, {
        actor: { via: SCHEDULE_SOURCE, id: "routines" },
        yes: true,
      });
      closed += 1;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return closed;
}
