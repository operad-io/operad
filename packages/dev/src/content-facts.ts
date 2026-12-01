/**
 * The facts a task write records its content in, each once: an attempt's
 * final answer, a review round's record and a change to the brief. The task's
 * change fact still holds these values too; these facts let a reader find an
 * earlier attempt's answer or review without folding every change (ADR 0005
 * D3). They are made from the task before and after the write, under the
 * store's write lock, and stored in the same transaction as the task.
 */

import {
  isPutFact,
  isRecord,
  objectValueAfter,
  type ObjectData,
  type ObjectFactVersion,
  type PluginFact,
  type PutFact,
  type PutOptions,
} from "@operad-io/engine";
import { taskData, type ReviewRecord } from "./model.ts";

/** An attempt's final answer: set, or cleared when `finalMessage` is null. */
export const ANSWER_FACT = "object.dev.answer";
/** A review round's record, as the attempt held it after this write. */
export const REVIEW_FACT = "object.dev.review";
/** A change to the brief: `removed` characters at `from` replaced by `text`. */
export const BRIEF_FACT = "object.dev.brief";

export interface AnswerFactData {
  readonly [key: string]: unknown;
  readonly attempt: number;
  readonly finalMessage: string | null;
}

export interface ReviewFactData {
  readonly [key: string]: unknown;
  readonly attempt: number;
  readonly round: number;
  readonly record: ReviewRecord;
}

export interface BriefFactData {
  readonly [key: string]: unknown;
  readonly from: number;
  readonly removed: number;
  readonly text: string;
}

/**
 * What the Answer section learns from one version of a task: a nonempty final
 * message sets the attempt's answer, a null one clears it, anything else says
 * nothing.
 */
function answerOf(data: ObjectData | undefined): AnswerFactData | undefined {
  if (data === undefined) return undefined;
  const attempt = taskData(data).attempt;
  if (!isRecord(attempt) || typeof attempt.number !== "number") return undefined;
  const message = attempt.finalMessage;
  if (typeof message === "string" && message.length > 0) {
    return { attempt: attempt.number, finalMessage: message };
  }
  if (message === null) return { attempt: attempt.number, finalMessage: null };
  return undefined;
}

/** The review round one version of a task holds, keyed as the Review section keys it. */
function reviewOf(data: ObjectData | undefined): ReviewFactData | undefined {
  if (data === undefined) return undefined;
  const attempt = taskData(data).attempt;
  if (!isRecord(attempt) || typeof attempt.number !== "number") return undefined;
  const record = attempt.review;
  if (record === undefined || record === null) return undefined;
  const round = typeof record.round === "number" ? record.round : 1;
  return { attempt: attempt.number, round, record };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The one replacement that turns `before` into `after`: the text between their
 * common start and common end. Undefined when they are equal. It never cuts a
 * character written as two UTF-16 units in half.
 */
export function briefSplice(before: string, after: string): BriefFactData | undefined {
  if (before === after) return undefined;
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start -= 1;
  let end = 0;
  while (
    end < limit - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end += 1;
  }
  if (end > 0 && isLowSurrogate(after.charCodeAt(after.length - end))) end -= 1;
  return {
    from: start,
    removed: before.length - start - end,
    text: after.slice(start, after.length - end),
  };
}

/** The brief after one recorded change. */
export function applyBriefSplice(brief: string, splice: BriefFactData): string {
  return brief.slice(0, splice.from) + splice.text + brief.slice(splice.from + splice.removed);
}

function briefOf(data: ObjectData | undefined): string {
  const brief = data?.brief;
  return typeof brief === "string" ? brief : "";
}

/**
 * The content facts one task write records. A fact is written only when this
 * version says something the version before did not: the same answer or the
 * same review record again is not recorded twice.
 */
export function taskContentFacts(
  previous: ObjectData | undefined,
  data: ObjectData,
): readonly PutFact[] {
  const facts: PutFact[] = [];
  const splice = briefSplice(briefOf(previous), briefOf(data));
  if (splice !== undefined) facts.push({ type: BRIEF_FACT, data: splice });
  const answer = answerOf(data);
  if (answer !== undefined && !sameJson(answer, answerOf(previous))) {
    facts.push({ type: ANSWER_FACT, data: answer });
  }
  const review = reviewOf(data);
  if (review !== undefined && !sameJson(review, reviewOf(previous))) {
    facts.push({ type: REVIEW_FACT, data: review });
  }
  return facts;
}

/** The options every task write passes to the store's `put`. */
export const TASK_PUT_OPTIONS: PutOptions = { facts: taskContentFacts };

function answerFactOf(data: ObjectData): AnswerFactData | undefined {
  const message = data.finalMessage;
  if (typeof data.attempt !== "number") return undefined;
  if (typeof message !== "string" && message !== null) return undefined;
  return { attempt: data.attempt, finalMessage: message };
}

function reviewFactOf(data: ObjectData): ReviewFactData | undefined {
  const record = data.record;
  if (typeof data.attempt !== "number" || typeof data.round !== "number" || !isRecord(record)) {
    return undefined;
  }
  if (typeof record.result !== "string") return undefined;
  return { attempt: data.attempt, round: data.round, record: record as ReviewRecord };
}

/**
 * The task's whole value after each of its versions, in order, like
 * `foldObjectFacts`, with an attempt's final answer and review record taken
 * from the content facts when the task has them. A version's attempt that
 * holds an answer or a review gets the latest one its content facts recorded
 * for that attempt, up to and including the facts written with that version;
 * one with no content fact for it keeps what its changes hold. A task written
 * before content facts existed folds exactly as its changes say. The
 * generator returns the final value.
 */
export function* foldTaskFacts(
  facts: Iterable<PluginFact>,
  start: ObjectData = {},
): Generator<ObjectFactVersion, ObjectData> {
  const answers = new Map<number, string | null>();
  const reviews = new Map<number, ReviewRecord>();
  let current: ObjectData = { ...start };
  let pending: PluginFact | undefined;
  const settle = (fact: PluginFact): ObjectFactVersion => {
    const attempt = current.attempt;
    if (!isRecord(attempt) || typeof attempt.number !== "number") return { fact, data: current };
    let next: Record<string, unknown> = attempt;
    const answer = answers.get(attempt.number);
    if (answer !== undefined && attempt.finalMessage !== undefined && attempt.finalMessage !== null) {
      next = { ...next, finalMessage: answer };
    }
    const review = reviews.get(attempt.number);
    if (review !== undefined && attempt.review !== undefined && attempt.review !== null) {
      next = { ...next, review };
    }
    if (next !== attempt) current = { ...current, attempt: next };
    return { fact, data: current };
  };
  for (const fact of facts) {
    if (isPutFact(fact)) {
      if (fact.type === ANSWER_FACT) {
        const answer = answerFactOf(fact.data);
        if (answer !== undefined) answers.set(answer.attempt, answer.finalMessage);
      } else if (fact.type === REVIEW_FACT) {
        const review = reviewFactOf(fact.data);
        if (review !== undefined) reviews.set(review.attempt, review.record);
      }
      continue;
    }
    const next = objectValueAfter(fact, current);
    if (next === undefined) continue;
    // A version's content facts follow it: settle it once they are read.
    if (pending !== undefined) yield settle(pending);
    current = next;
    pending = fact;
  }
  if (pending !== undefined) yield settle(pending);
  return current;
}
