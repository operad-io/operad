/**
 * The facts a task write records its content in, each once: an attempt's
 * final answer, a review round's record, an attempt's verify and integration
 * results, and a change to the brief (ADR 0005 D4). The task's change facts
 * hold small values only, so these facts are where a reader finds an earlier
 * attempt's answer or review. The task type declares `taskContentFacts`, so
 * the store makes them on every put of a task, under its write lock, stores
 * them in the same transaction and marks each with its change's sequence.
 */

import {
  changeOfPutFact,
  isObjectFact,
  isOmitted,
  isPutFact,
  isRecord,
  objectValueAfter,
  type ObjectData,
  type ObjectFactVersion,
  type PluginFact,
  type PutFact,
} from "@operad-io/engine";
import { taskData, type ReviewRecord } from "./model.ts";

/** An attempt's final answer: set, or cleared when `finalMessage` is null. */
export const ANSWER_FACT = "object.dev.answer";
/** A review round's record, as the attempt held it after this write. */
export const REVIEW_FACT = "object.dev.review";
/** A change to the brief: `removed` characters at `from` replaced by `text`. */
export const BRIEF_FACT = "object.dev.brief";
/** An attempt's verify and integration results, as the attempt held them after this write. */
export const OUTCOME_FACT = "object.dev.outcome";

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

export interface OutcomeFactData {
  readonly [key: string]: unknown;
  readonly attempt: number;
  readonly verify: string | null;
  readonly integration: string | null;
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

function resultOf(record: unknown): string | null {
  return isRecord(record) && typeof record.result === "string" ? record.result : null;
}

/** The verify and integration results one version of a task holds; undefined when it holds neither. */
function outcomeOf(data: ObjectData | undefined): OutcomeFactData | undefined {
  if (data === undefined) return undefined;
  const attempt = taskData(data).attempt;
  if (!isRecord(attempt) || typeof attempt.number !== "number") return undefined;
  const verify = resultOf(attempt.verify);
  const integration = resultOf(attempt.integration);
  if (verify === null && integration === null) return undefined;
  return { attempt: attempt.number, verify, integration };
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
  const outcome = outcomeOf(data);
  if (outcome !== undefined && !sameJson(outcome, outcomeOf(previous))) {
    facts.push({ type: OUTCOME_FACT, data: outcome });
  }
  return facts;
}

function outcomeFactOf(data: ObjectData): OutcomeFactData | undefined {
  const verify = data.verify;
  const integration = data.integration;
  if (typeof data.attempt !== "number") return undefined;
  if ((typeof verify !== "string" && verify !== null) || (typeof integration !== "string" && integration !== null)) {
    return undefined;
  }
  return { attempt: data.attempt, verify, integration };
}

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

/** A result laid over a record the change may hold only by name. */
function withResult(record: unknown, result: string | null): unknown {
  if (result === null) return record;
  return isRecord(record) && !isOmitted(record) ? { ...record, result } : { result };
}

/**
 * A task's content facts by the change each was written with: its `change`,
 * or, for one written without it by an older operad while this one upgraded,
 * the change before it.
 */
function placeContentFacts(facts: readonly PluginFact[]): Map<number, PluginFact[]> {
  const placed = new Map<number, PluginFact[]>();
  let last: number | undefined;
  for (const fact of facts) {
    if (isObjectFact(fact)) last = fact.sequence;
    if (!isPutFact(fact)) continue;
    const change = changeOfPutFact(fact) ?? last;
    if (change === undefined) continue;
    const at = placed.get(change);
    if (at === undefined) placed.set(change, [fact]);
    else at.push(fact);
  }
  return placed;
}

/** A task's content facts in the order of the changes they belong to. */
function contentInOrder(facts: readonly PluginFact[]): PluginFact[] {
  const placed = placeContentFacts(facts);
  return facts.filter(isObjectFact).flatMap((change) => placed.get(change.sequence) ?? []);
}

/** Each attempt's final answer, from the task's answer facts; a cleared answer is gone. */
export function taskAnswers(facts: readonly PluginFact[]): Map<number, string> {
  const answers = new Map<number, string>();
  for (const fact of contentInOrder(facts)) {
    if (fact.type !== ANSWER_FACT) continue;
    const answer = answerFactOf(fact.data);
    if (answer === undefined) continue;
    if (answer.finalMessage === null || answer.finalMessage.length === 0) answers.delete(answer.attempt);
    else answers.set(answer.attempt, answer.finalMessage);
  }
  return answers;
}

/** Every review round's latest record, from the task's review facts, keyed `<attempt>.<round>`. */
export function taskReviewRounds(facts: readonly PluginFact[]): Map<string, ReviewFactData> {
  const rounds = new Map<string, ReviewFactData>();
  for (const fact of contentInOrder(facts)) {
    if (fact.type !== REVIEW_FACT) continue;
    const review = reviewFactOf(fact.data);
    if (review !== undefined) rounds.set(`${review.attempt}.${review.round}`, review);
  }
  return rounds;
}

/**
 * The task's whole value after each of its versions, in order, like
 * `foldObjectFacts`, with each attempt's final answer, review record and
 * verify and integration results taken from its content facts: a version
 * whose attempt holds one gets the latest the facts recorded for that attempt
 * at or before that version's change. A content fact is placed at the change
 * its `change` names, wherever it sits in the history; one without it (written
 * by an older operad while this one upgraded) is placed at the change before
 * it. The generator returns the final value.
 */
export function* foldTaskFacts(
  facts: Iterable<PluginFact>,
  start: ObjectData = {},
): Generator<ObjectFactVersion, ObjectData> {
  const list = [...facts];
  const placed = placeContentFacts(list);
  const answers = new Map<number, string | null>();
  const reviews = new Map<number, ReviewRecord>();
  const outcomes = new Map<number, OutcomeFactData>();
  let current: ObjectData = { ...start };
  for (const fact of list) {
    const next = objectValueAfter(fact, current);
    if (next === undefined) continue;
    current = next;
    for (const content of placed.get(fact.sequence) ?? []) {
      if (content.type === ANSWER_FACT) {
        const answer = answerFactOf(content.data);
        if (answer !== undefined) answers.set(answer.attempt, answer.finalMessage);
      } else if (content.type === REVIEW_FACT) {
        const review = reviewFactOf(content.data);
        if (review !== undefined) reviews.set(review.attempt, review.record);
      } else if (content.type === OUTCOME_FACT) {
        const outcome = outcomeFactOf(content.data);
        if (outcome !== undefined) outcomes.set(outcome.attempt, outcome);
      }
    }
    const attempt = current.attempt;
    if (isRecord(attempt) && typeof attempt.number === "number") {
      const laid: Record<string, unknown> = { ...attempt };
      const present = (value: unknown): boolean => value !== undefined && value !== null;
      if (present(attempt.finalMessage)) {
        const answer = answers.get(attempt.number);
        if (answer !== undefined) laid.finalMessage = answer;
      }
      if (present(attempt.review)) {
        const review = reviews.get(attempt.number);
        if (review !== undefined) laid.review = review;
      }
      const outcome = outcomes.get(attempt.number);
      if (outcome !== undefined) {
        if (present(attempt.verify)) laid.verify = withResult(attempt.verify, outcome.verify);
        if (present(attempt.integration)) laid.integration = withResult(attempt.integration, outcome.integration);
      }
      current = { ...current, attempt: laid };
    }
    yield { fact, data: current };
  }
  return current;
}
