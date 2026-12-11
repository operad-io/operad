/**
 * Flows a project writes in TypeScript: `.operad/flows/<name>.flow.ts`, a
 * `defineFlow` value built from dev's documented steps. dev applies the same
 * two hard rules it applies to a dev.json flow and refuses a file that breaks
 * one, or whose name dev.json also defines.
 */

import { isMissingFile, messageOf } from "@operad-io/engine";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { FlowDefinition, StepShape } from "@operad-io/engine";
import { DEFAULT_POOL } from "@operad-io/pool";
import { poolWorkers, type DevSettings } from "./settings.ts";
import type { DevStage } from "./flow-compiler.ts";
import { isWorkQuestionWait } from "./waits.ts";
import { isRecord } from "@operad-io/engine";

const FLOW_SUFFIX = ".flow.ts";

/** The directory of a repository's own flows, relative to the repository. */
export const PROJECT_FLOWS_DIR = ".operad/flows";

/** The flows a repository's `.operad/flows` gives, and the names dev refused. */
export interface ProjectFlows {
  /** Each accepted flow by name, ready to declare under its registered name. */
  readonly flows: ReadonlyMap<string, FlowDefinition>;
  /** Why a name is refused; the name starts no task. */
  readonly refused: ReadonlyMap<string, string>;
}

function useOf(step: Record<string, unknown>): string | undefined {
  if (step.kind !== "plugin" || !isRecord(step.params)) return undefined;
  return typeof step.params.use === "string" ? step.params.use : undefined;
}

function targetsOf(step: Record<string, unknown>): string[] {
  return isRecord(step.next)
    ? Object.values(step.next).filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * The reason a flow breaks a hard rule, or undefined when it keeps both: the
 * step before a finished end is integrate (or the cleanup that follows it), and
 * there is at least one test, review or human step.
 */
export function flowProblem(flow: unknown): string | undefined {
  if (!isRecord(flow) || !Array.isArray(flow.steps) || typeof flow.entry !== "string") {
    return "is not a flow built with defineFlow";
  }
  const steps = flow.steps.filter(isRecord);
  const decides = steps.some((step) => {
    const use = useOf(step);
    // A worker's own question keeps the worker going; it is not a step that
    // asks a person what the task should do.
    const asked = step.kind === "wait_person" && !(
      typeof step.id === "string" && isWorkQuestionWait(step.id)
    );
    return asked || use === "dev/verify" || use === "dev/review";
  });
  if (!decides) return "needs at least one test, review or human step";
  if (!steps.some((step) => useOf(step) === "dev/integrate")) {
    return "has no integrate step: a change reaches main only through integrate";
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const step of steps) if (typeof step.id === "string") byId.set(step.id, step);
  const doneEnds = new Set<string>(["end"]);
  for (const step of steps) {
    if (step.kind === "end" && isRecord(step.params) && step.params.status === "done") {
      if (typeof step.id === "string") doneEnds.add(step.id);
    }
  }
  const before = (target: string): Record<string, unknown>[] =>
    steps.filter((step) => targetsOf(step).includes(target));
  for (const end of doneEnds) {
    for (const from of before(end)) {
      const use = useOf(from);
      if (use === "dev/integrate") continue;
      if (use === "dev/cleanup" && typeof from.id === "string") {
        const behind = before(from.id);
        if (behind.length > 0 && behind.every((step) => useOf(step) === "dev/integrate")) continue;
      }
      return `ends without integrate: step "${String(from.id)}" leads to the end, and only integrate may`;
    }
  }
  return undefined;
}

interface Loaded {
  readonly stamp: string;
  readonly module: unknown;
}

const imported = new Map<string, Loaded>();
let importCount = 0;

async function importFlow(path: string): Promise<unknown> {
  const info = statSync(path);
  const stamp = `${info.mtimeMs}:${info.size}`;
  const kept = imported.get(path);
  if (kept?.stamp === stamp) return kept.module;
  importCount += 1;
  const url = pathToFileURL(path);
  url.searchParams.set("operad-project-flow", String(importCount));
  const module = (await import(url.href)) as Record<string, unknown>;
  imported.set(path, { stamp, module: module.default });
  return module.default;
}

function registeredName(repository: string, name: string, steps: readonly StepShape[]): string {
  const slug = (text: string): string =>
    text.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "flow";
  const hash = createHash("sha1").update(JSON.stringify(steps)).digest("hex").slice(0, 12);
  return `dev/${slug(repository)}/${slug(name)}/${hash}`;
}

/** The flow files in a directory; undefined when the directory does not exist. */
function flowFiles(directory: string): readonly string[] | undefined {
  try {
    return readdirSync(directory)
      .filter((file) => file.endsWith(FLOW_SUFFIX))
      .sort();
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

/** Loads the repository's TypeScript flows; every problem becomes a refusal. */
export async function loadProjectFlows(
  repositoryPath: string,
  repository: string,
  settings: DevSettings,
): Promise<ProjectFlows> {
  const flows = new Map<string, FlowDefinition>();
  const refused = new Map<string, string>();
  const directory = join(repositoryPath, PROJECT_FLOWS_DIR);
  const files = flowFiles(directory);
  if (files === undefined) return { flows, refused };
  for (const file of files) {
    const name = file.slice(0, -FLOW_SUFFIX.length);
    const where = `${PROJECT_FLOWS_DIR}/${file}`;
    if (settings.flows[name] !== undefined) {
      refused.set(
        name,
        `flow "${name}" is defined in dev.json and in ${where}; keep one`,
      );
      continue;
    }
    let value: unknown;
    try {
      value = await importFlow(join(directory, file));
    } catch (error) {
      refused.set(
        name,
        `${where}: could not be loaded: ${messageOf(error)}`,
      );
      continue;
    }
    const problem = flowProblem(value);
    if (problem !== undefined) {
      refused.set(name, `${where}: ${problem}`);
      continue;
    }
    const flow = value as FlowDefinition;
    // A review step that names no grading reads the entry of this flow's name.
    const steps = flow.steps.map((step): StepShape => {
      if (useOf(step as unknown as Record<string, unknown>) !== "dev/review") return step;
      const outer = step.params as { readonly use: string; readonly params: unknown };
      const inner = isRecord(outer.params) ? outer.params : {};
      if (inner.grading !== undefined) return step;
      return { ...step, params: { ...outer, params: { ...inner, grading: name } } };
    });
    flows.set(name, { ...flow, steps, name: registeredName(repository, name, steps) });
  }
  return { flows, refused };
}

/**
 * The names `dev.flowList` shows for a repository, with `default` first. It
 * names a TypeScript file without loading it, so an action's schema can list
 * the choices synchronously.
 */
export function flowNamesOf(
  repositoryPath: string,
  settings: DevSettings,
): readonly string[] {
  const names = Object.keys(settings.flows);
  const directory = join(repositoryPath, PROJECT_FLOWS_DIR);
  const files = flowFiles(directory);
  if (files !== undefined) {
    for (const file of files) names.push(file.slice(0, -FLOW_SUFFIX.length));
  }
  const unique = [...new Set(names)];
  const at = unique.indexOf("default");
  if (at < 0) {
    unique.unshift("default");
  } else if (at > 0) {
    unique.splice(at, 1);
    unique.unshift("default");
  }
  return unique;
}

/** One flow of a repository, as a client lists it. */
export interface FlowInfo {
  readonly name: string;
  /** Where the flow comes from. */
  readonly source: "dev.json" | "typescript" | "built-in";
  /** A dev.json flow or the built-in default: its stages. */
  readonly stages?: readonly unknown[];
  /** The built-in default: every worker of the pool its code stage names. */
  readonly workers?: readonly DefaultFlowWorker[];
  /** A TypeScript flow: the steps dev reads when it loads the file. */
  readonly steps?: readonly { readonly id: string; readonly kind: string; readonly use?: string }[];
  /** Why dev refuses the flow; the flow starts no task. */
  readonly refused?: string;
}

/** A worker as the built-in flow lists it: every worker of the code stage's pool. */
export interface DefaultFlowWorker {
  readonly name: string;
  readonly use: string;
  readonly args: readonly string[];
  readonly count: number;
  readonly wallTimeSecs?: number | undefined;
  readonly stallSecs?: number | undefined;
}

/**
 * The stages of the built-in default flow, with the parameters this
 * repository's `worker`, `reviewer` and `gate` settings give them (ADR 0020
 * D7), so a client can show them and start an edited copy from them. These
 * three settings carry no secrets, and every stage is itself a valid `dev.json`
 * stage. The code stage names its pool; the flow entry carries the workers of
 * that pool, because the pool, not its first worker, chooses who runs.
 */
export function defaultFlowStages(settings: DevSettings): DevStage[] {
  return [
    { stage: "code", pool: DEFAULT_POOL },
    { stage: "test", commands: [...settings.gate.commands] },
    { stage: "review", use: settings.reviewer.use, args: [...settings.reviewer.args] },
    { stage: "human" },
  ];
}

/** Every worker of the pool the built-in default's code stage names. */
export function defaultFlowWorkers(settings: DevSettings): DefaultFlowWorker[] {
  return poolWorkers(settings, DEFAULT_POOL).map((worker): DefaultFlowWorker => ({
    name: worker.name,
    use: worker.use,
    args: [...worker.args],
    count: worker.count,
    ...(worker.wallTimeSecs === undefined ? {} : { wallTimeSecs: worker.wallTimeSecs }),
    ...(worker.stallSecs === undefined ? {} : { stallSecs: worker.stallSecs }),
  }));
}

/**
 * Every flow a repository has: those of dev.json, the TypeScript files in
 * `.operad/flows`, and the built-in default when nothing names `default`. A
 * TypeScript file dev refuses is listed with dev's reason.
 */
export async function listRepositoryFlows(
  repositoryPath: string,
  repository: string,
  settings: DevSettings,
): Promise<FlowInfo[]> {
  const infos: FlowInfo[] = Object.entries(settings.flows).map(([name, flow]) => ({
    name,
    source: "dev.json",
    stages: flow.stages as readonly unknown[],
  }));
  const loaded = await loadProjectFlows(repositoryPath, repository, settings);
  const directory = join(repositoryPath, PROJECT_FLOWS_DIR);
  const files = flowFiles(directory) ?? [];
  for (const file of files) {
    const name = file.slice(0, -FLOW_SUFFIX.length);
    const reason = loaded.refused.get(name);
    const flow = loaded.flows.get(name);
    infos.push({
      name,
      source: "typescript",
      ...(flow === undefined
        ? {}
        : {
            steps: flow.steps.map((step) => {
              const use = useOf(step as unknown as Record<string, unknown>);
              return {
                id: step.id,
                kind: step.kind,
                ...(use === undefined ? {} : { use }),
              };
            }),
          }),
      ...(reason === undefined ? {} : { refused: reason }),
    });
  }
  if (!infos.some((info) => info.name === "default")) {
    infos.unshift({
      name: "default",
      source: "built-in",
      stages: defaultFlowStages(settings),
      workers: defaultFlowWorkers(settings),
    });
  }
  return infos;
}

/**
 * The reason a dev.json value cannot be written because of a TypeScript flow:
 * a flow of the same name is in `.operad/flows`.
 */
export function flowClash(repositoryPath: string, flows: unknown): string | undefined {
  if (!isRecord(flows)) return undefined;
  for (const name of Object.keys(flows)) {
    const where = `${PROJECT_FLOWS_DIR}/${name}${FLOW_SUFFIX}`;
    if (existsSync(join(repositoryPath, where))) {
      return `flow "${name}" is defined in dev.json and in ${where}; keep one`;
    }
  }
  return undefined;
}
