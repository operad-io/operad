/**
 * One task's history of three attempts, written either with its content facts
 * (as dev writes a task) or without them (as a task written before they
 * existed), and the sections that read that history; a test helper.
 */

import { join } from "node:path";
import { SqlitePluginStore, type ViewContext } from "@operad-io/engine";
import { TASK_PUT_OPTIONS } from "../src/content-facts.ts";
import { appendRework, taskData, type TaskData } from "../src/model.ts";
import { addPlan, addRepository, addTask, findRepository, getTask } from "../src/service.ts";
import { repositoryMetrics } from "../src/throughput.ts";
import { metrics, taskViews } from "../src/views.ts";
import { makeGitRepository, tempRoot } from "./support.ts";

const MIN = 60_000;
/** 2026-11-09 14:30 UTC. */
export const FIXTURE_NOW = Date.UTC(2026, 10, 9, 14, 30);
const START = FIXTURE_NOW - 3 * 60 * MIN;

const LONG = `Closing report.\n\n${"Detail line of the second attempt. ".repeat(60)}`;

const findings = [
  { file: "src/a.ts", line: 3, severity: "major", summary: "The writer races.", trigger: "two writers" },
  { file: "src/b.ts", line: 9, severity: "minor", summary: "A name is unclear.", trigger: "reading it", preExisting: true },
];

type Write = readonly [cause: string, data: (task: TaskData) => Record<string, unknown>];

/** The writes after the task is added, one minute apart. */
const WRITES: readonly Write[] = [
  ["dev:worktree", () => ({ phase: "running", run: "run-1", attempt: { number: 1, run: "run-1", finalMessage: null } })],
  ["dev:work", () => ({ attempt: { number: 1, run: "run-1", finalMessage: "Answer one.", cost: 1.5, costQuality: "exact", tokens: { input: 1200, output: 300 }, worker: "w1" } })],
  ["dev:verify", (t) => ({ attempt: { ...t.attempt, verify: { result: "pass" } } })],
  ["dev:review", (t) => ({ attempt: { ...t.attempt, review: { result: "unavailable", decision: "unavailable", round: 1, reason: "busy" } } })],
  ["dev:review", (t) => ({
    phase: "waiting",
    attempt: { ...t.attempt, reviews: 1, review: { result: "findings", decision: "findings", round: 1, model: "gpt", fixLevel: "major", sha: "0123456789abcdef", message: "Two things.", findings, verified: ["ran the tests"] } },
  })],
  ["dev:rework", (t) => ({ phase: "running", brief: appendRework(t.brief, "review", "Fix the race."), attempt: { number: 2, run: "run-1", finalMessage: null } })],
  ["dev:work", () => ({ attempt: { number: 2, run: "run-1", finalMessage: LONG, cost: 2, costQuality: "estimated", tokens: { input: 20_000, output: 4_000 }, worker: "w2" } })],
  ["dev:worktree", (t) => ({ attempt: { ...t.attempt, finalMessage: null } })],
  ["dev:work", (t) => ({ attempt: { ...t.attempt, finalMessage: "Answer two, again." } })],
  ["dev:verify", (t) => ({ phase: "waiting", stop: { step: "verify", result: "fail", reason: "gate" }, attempt: { ...t.attempt, verify: { result: "fail", command: "bun test" } } })],
  ["dev:worktree", () => ({ phase: "running", stop: null, attempt: { number: 3, run: "run-1", finalMessage: null } })],
  ["dev:work", () => ({ attempt: { number: 3, run: "run-1", finalMessage: "Answer three.", cost: 0.5, costQuality: "exact", worker: "w1" } })],
  ["dev:verify", (t) => ({ attempt: { ...t.attempt, verify: { result: "pass" } } })],
  ["dev:review", (t) => ({ attempt: { ...t.attempt, reviews: 1, review: { result: "findings", decision: "findings", round: 1, model: "gpt", findings: [findings[0]] } } })],
  ["dev:review", (t) => ({ attempt: { ...t.attempt, reviews: 2, review: { result: "passed", decision: "passed", round: 2, model: "gpt" } } })],
  ["dev:integrate", (t) => ({ attempt: { ...t.attempt, integrationWait: "T-0001 is integrating" } })],
  ["dev:integrate", (t) => ({ attempt: { ...t.attempt, integrationWait: null, integrating: "run-1" } })],
  ["dev:integrate", (t) => ({ phase: "merged", cost: 4, attempt: { ...t.attempt, integrating: null, integration: { result: "merged", candidate: "abc1234" } } })],
  ["dev:cleanup", (t) => ({ attempt: { ...t.attempt, cleanup: { failures: [] } } })],
];

export interface Written {
  readonly store: SqlitePluginStore;
  readonly ctx: ViewContext;
  readonly key: string;
  readonly repository: string;
}

/**
 * Writes the fixture task. `withFacts` says, for each write by its index,
 * whether it records its content facts as dev does now.
 */
export async function writeFixture(withFacts: (index: number) => boolean): Promise<Written> {
  const root = await tempRoot();
  const path = await makeGitRepository(root);
  let clock = START;
  const store = new SqlitePluginStore({ root: join(root, "store"), clock: () => clock, follow: false });
  const repository = await addRepository(store, { path });
  const plan = await addPlan(store, { repository, slug: "p", title: "P", request: "r" });
  const task = await addTask(store, { plan: plan.id, slug: "one", title: "One", brief: "Do it." });
  for (const [index, [cause, change]] of WRITES.entries()) {
    clock += MIN;
    const current = taskData((await getTask(store, task.id)).data);
    const data = { ...current, ...change(current) };
    if (withFacts(index)) store.put("task", task.id, data, cause, TASK_PUT_OPTIONS);
    else store.put("task", task.id, data, cause);
  }
  const segments = [
    { step: "worktree", person: false, from: START + MIN, to: START + 2 * MIN },
    { step: "work", person: false, from: START + 2 * MIN, to: START + 3 * MIN },
    { step: "verify", person: false, from: START + 3 * MIN, to: START + 4 * MIN },
    { step: "review", person: false, from: START + 4 * MIN, to: START + 5 * MIN },
    { step: "review", person: true, from: START + 5 * MIN, to: START + 6 * MIN },
    { step: "worktree", person: false, from: START + 6 * MIN, to: START + 7 * MIN },
    { step: "work", person: false, from: START + 7 * MIN, to: START + 10 * MIN },
    { step: "verify", person: false, from: START + 10 * MIN, to: START + 11 * MIN },
    { step: "worktree", person: false, from: START + 11 * MIN, to: START + 12 * MIN },
    { step: "work", person: false, from: START + 12 * MIN, to: START + 13 * MIN },
    { step: "verify", person: false, from: START + 13 * MIN, to: START + 14 * MIN },
    { step: "review", person: false, from: START + 14 * MIN, to: START + 16 * MIN },
    { step: "integrate", person: false, from: START + 16 * MIN, to: START + 19 * MIN },
  ];
  const ctx = {
    store,
    runTimes: async (id: string) =>
      id === "run-1" ? { startedAt: START + MIN, endedAt: START + 19 * MIN, segments } : undefined,
  } as unknown as ViewContext;
  return { store, ctx, key: task.id, repository: repository.name };
}

interface Paged {
  readonly markdown: string;
  readonly next?: string;
  readonly pages?: readonly { readonly label: string; readonly cursor?: string }[];
}

/** Every page of a paged section, first to last. */
async function allPages(written: Written, section: string): Promise<Paged[]> {
  const pages: Paged[] = [];
  let cursor: string | undefined;
  for (;;) {
    const object = await getTask(written.store, written.key);
    const page = (await taskViews.load(written.ctx, object, section, cursor === undefined ? {} : { cursor })) as Paged;
    pages.push(page);
    if (page.next === undefined) return pages;
    cursor = page.next;
  }
}

/** The four sections that read a task's history, as they render the fixture. */
export async function renderFixture(written: Written): Promise<Record<string, unknown>> {
  const object = await getTask(written.store, written.key);
  const repository = await findRepository(written.store, written.repository);
  if (repository === undefined) throw new Error("no repository");
  const throughput = await repositoryMetrics(written.ctx, repository, FIXTURE_NOW);
  return {
    answer: await allPages(written, "answer"),
    review: await allPages(written, "review"),
    metrics: await metrics(written.ctx, object, FIXTURE_NOW),
    // The repository's name is its temporary directory's.
    throughput: throughput.replaceAll(written.repository, "<repository>"),
  };
}
