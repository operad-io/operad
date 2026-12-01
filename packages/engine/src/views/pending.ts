/** The pending view: every run waiting for a person, with what can be done. */

import { OLDER_CODE_ITEM_ID, OLDER_CODE_PROMPT, servesOlderCode } from "../loop/older-code.ts";
import { runLookup } from "../loop/serve.ts";
import { objectLink } from "../http/link.ts";
import type { LogBackend, RunInfo } from "../log/types.ts";
import type { PluginRegistry } from "../plugin/registry.ts";
import type { Views, ViewRow } from "./presentation.ts";
import type { ChoiceInfo, PendingActionView } from "../plugin/types.ts";
import type { AskQuestion } from "../plugin/types.ts";
import { answerableAsks, forgetInactiveAskScans, scanAsks } from "../runner/ask.ts";
import { parseObjectKey, readState } from "../runner/service.ts";
import type { RefusedStart, TriggerCandidate } from "../trigger/types.ts";

/** Where the pending view gets candidates the kernel derived from the log. */
export interface CandidateSource {
  candidates(): Promise<readonly TriggerCandidate[]> | readonly TriggerCandidate[];
  /** Events whose start is refused for now, each with the reason. */
  refusedStarts?():
    | Promise<readonly RefusedStart[]>
    | readonly RefusedStart[];
}

export interface PendingItem {
  /** A run id, or the pending id of a candidate event. */
  readonly runId: string;
  readonly flow: string;
  readonly step: string | null;
  readonly prompt: string;
  readonly choices: readonly string[];
  /** What each choice is, when the question said; see `ChoiceInfo`. */
  readonly choiceInfo?: Readonly<Record<string, ChoiceInfo>> | undefined;
  /**
   * The form the person fills in, when the agent asked questions. A client that
   * does not know it shows `prompt` and `choices` as before.
   */
  readonly questions?: readonly AskQuestion[] | undefined;
  /**
   * A command line the person runs themselves (ADR 0008 D9). A client shows it
   * on a line of its own with the prompt, which need not say it.
   */
  readonly command?: string | undefined;
  /**
   * The question's wait id, which an answer quotes. Absent when the item asks
   * nothing (a candidate or a standing item).
   */
  readonly waitId?: string;
  readonly actions: readonly PendingActionView[];
  readonly kind?: "run" | "candidate" | "refused" | "standing";
  readonly pendingId?: string;
  /** The object the run is about, as `<type>:<id>`; absent for a candidate. */
  readonly object?: string;
  /** The link that opens the object in the app; absent for a candidate. */
  readonly link?: string;
  /** The object's plugin answers this wait automatically; set only when asked for. */
  readonly auto?: true;
  /** False when a channel should not announce the item; it is still pending. */
  readonly announce?: false;
  /** Object keys the item stands for besides its own object. */
  readonly covers?: readonly string[];
  /**
   * The object's row, the same one the list shows; an error row when it cannot
   * be built. Absent for a candidate, and when the caller gave no views.
   */
  readonly row?: ViewRow;
}

/** Runs waiting for a person, in the order they started. */
export async function listPending(
  log: LogBackend,
  registry: PluginRegistry,
  triggers?: CandidateSource,
  views?: Views,
  options: { readonly withAuto?: boolean } = {},
): Promise<readonly PendingItem[]> {
  const runs = (await log.runs({ active: true })).sort(
    (left, right) => left.startedAt - right.startedAt,
  );
  // A run that is no longer active needs no kept questions.
  forgetInactiveAskScans(log, new Set(runs.map((run) => run.runId)));
  const items: PendingItem[] = [];

  for (const run of runs) {
    const state = await readState(log, run.runId);
    if (state.status === "running") {
      // A step waiting on its own question is one item, like a flow wait.
      // The state just read may be newer than the run list; its questions
      // must be at least as new as that state.
      const { asks } = await scanAsks(log, run.runId, state.lastSeq);
      const open = answerableAsks(asks, state).at(-1);
      if (open !== undefined) {
        items.push({
          runId: run.runId,
          flow: run.flow,
          step: state.step,
          prompt: open.prompt,
          choices: open.choices,
          ...(open.choiceInfo === undefined
            ? {}
            : { choiceInfo: open.choiceInfo }),
          ...(open.questions === undefined ? {} : { questions: open.questions }),
          ...(open.command === undefined ? {} : { command: open.command }),
          waitId: open.waitId,
          actions: await actionsFor(registry, run),
          kind: "run",
          ...(await coversFields(registry, log, run)),
          ...objectFields(run.object),
        });
      }
      continue;
    }
    if (state.status !== "waiting_person" || state.wait === null) continue;

    const waitObject = parseObjectKey(run.object);
    const auto =
      waitObject !== undefined && (await registry.answeredAutomatically(waitObject));
    // A wait that is about to be answered automatically is no person's to answer.
    if (auto && options.withAuto !== true) continue;
    const actions = await actionsFor(registry, run);
    items.push({
      runId: run.runId,
      flow: run.flow,
      step: state.step,
      prompt: state.wait.prompt,
      choices: state.wait.choices,
      ...(state.wait.choiceInfo === undefined
        ? {}
        : { choiceInfo: state.wait.choiceInfo }),
      ...(state.wait.questions === undefined
        ? {}
        : { questions: state.wait.questions }),
      ...(state.wait.command === undefined ? {} : { command: state.wait.command }),
      waitId: state.wait.id,
      actions,
      kind: "run",
      ...(auto ? { auto: true as const } : {}),
      ...(await coversFields(registry, log, run)),
      ...objectFields(run.object),
    });
  }

  const candidates =
    triggers === undefined ? [] : await triggers.candidates();
  for (const candidate of candidates) {
    items.push({
      runId: candidate.pendingId,
      flow: candidate.flow,
      step: null,
      prompt: `would start ${candidate.flow} on ${candidate.object}`,
      choices: [],
      actions: [
        { plugin: "operad", action: "start" },
        { plugin: "operad", action: "dismiss" },
      ],
      kind: "candidate",
      pendingId: candidate.pendingId,
    });
  }

  for (const refused of (await triggers?.refusedStarts?.()) ?? []) {
    items.push({
      runId: refused.inputId,
      flow: refused.flow,
      step: null,
      prompt: refused.reason,
      choices: [],
      actions: [],
      kind: "refused",
      pendingId: refused.inputId,
    });
  }

  for (const item of await registry.standing(runLookup(log))) {
    items.push({
      runId: `${item.plugin}:${item.id}`,
      flow: item.plugin,
      step: null,
      prompt: item.prompt,
      choices: [],
      actions: item.actions,
      kind: "standing",
      ...(item.announce === false ? { announce: false as const } : {}),
      ...(item.covers === undefined ? {} : { covers: item.covers }),
      ...(item.object === undefined
        ? {}
        : objectFields(`${item.object.type}:${item.object.id}`)),
    });
  }

  if (servesOlderCode(registry.home)) {
    items.push({
      runId: `operad:${OLDER_CODE_ITEM_ID}`,
      flow: "operad",
      step: null,
      prompt: OLDER_CODE_PROMPT,
      choices: [],
      actions: [],
      kind: "standing",
    });
  }

  if (views === undefined) return items;
  const refs = items.flatMap((item) => {
    const object = item.object === undefined ? undefined : parseObjectKey(item.object);
    return object === undefined ? [] : [{ type: object.type, id: object.id }];
  });
  const rows = await views.rowsOf(refs);
  return items.map((item) => {
    const row = item.object === undefined ? undefined : rows.get(item.object);
    return row === undefined ? item : { ...item, row };
  });
}

async function actionsFor(
  registry: PluginRegistry,
  run: RunInfo,
): Promise<readonly PendingActionView[]> {
  const object = parseObjectKey(run.object);
  if (object === undefined) return [];
  const entry = await registry.store.get(object.type, object.id);
  if (entry === undefined) return [];
  const pending = await registry.pending([
    {
      runId: run.runId,
      object: { type: object.type, id: object.id },
    },
  ]);
  return pending[0]?.actions ?? [];
}

/** What a waiting run's item covers besides its own object (ADR 0014 D8). */
async function coversFields(
  registry: PluginRegistry,
  log: LogBackend,
  run: RunInfo,
): Promise<{ readonly covers: readonly string[] } | Record<string, never>> {
  const object = parseObjectKey(run.object);
  if (object === undefined) return {};
  const covers = await registry.waitCovers(
    { flow: run.flow, object: { type: object.type, id: object.id } },
    runLookup(log),
  );
  return covers.length === 0 ? {} : { covers };
}

function objectFields(
  key: string,
): { readonly object: string; readonly link: string } | Record<string, never> {
  const object = parseObjectKey(key);
  if (object === undefined) return {};
  return {
    object: `${object.type}:${object.id}`,
    link: objectLink(object.type, object.id),
  };
}
