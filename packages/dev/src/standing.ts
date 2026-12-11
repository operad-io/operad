/**
 * What `dev` asks a person to know about without a run waiting: a repository
 * whose settings are not valid, a plugin dev needs that the home does not
 * load, and proposed tasks.
 * The pending view builds these each time, so each disappears when it is fixed.
 */

import { CHAT_TYPE } from "@operad-io/chat";
import type { StandingContext, StandingItem } from "@operad-io/engine";
import { idOfKey, listAll, planData, storeKey, taskData } from "./model.ts";
import { listRepositories } from "./service.ts";
import { registerStanding } from "./register-requests.ts";
import { hasValidSettings, readDevSettings, settingsProblem } from "./settings.ts";
import { checkHostWarning } from "./check-host.ts";
import { ANSWERS } from "./chat-confirm.ts";

/** A plugin dev starts steps of, so it cannot start work without it. */
export interface RequiredPlugin {
  readonly name: string;
  readonly why: string;
}

/** The plugins dev's steps run through. */
export const REQUIRED_PLUGINS: readonly RequiredPlugin[] = [
  { name: "pool", why: "runs its workers" },
];

/** The required plugins that `loaded` does not contain. */
export function missingPlugins(loaded: readonly string[]): readonly RequiredPlugin[] {
  return REQUIRED_PLUGINS.filter((plugin) => !loaded.includes(plugin.name));
}

function pluginItem(plugin: RequiredPlugin): StandingItem {
  return {
    id: `plugin:${plugin.name}`,
    prompt: `plugin ${plugin.name} is not loaded and dev ${plugin.why} through it: run \`operad plugin enable ${plugin.name}\` and restart serve; until then no new work starts`,
  };
}

/** The chat that caused an item shows it too (ADR 0030 D19). */
function chatCover(id: string): { readonly type: string; readonly id: string } {
  return { type: CHAT_TYPE, id };
}

/** The `standing` hook of the dev plugin. */
export async function devStanding(ctx: StandingContext): Promise<readonly StandingItem[]> {
  const items: StandingItem[] = [];
  const repositories = await listRepositories(ctx.store);
  for (const repository of repositories) {
    const problem = settingsProblem(repository.path);
    if (problem === undefined) {
      try {
        const warning = checkHostWarning(
          repository.name,
          await readDevSettings(repository.path),
          ctx.settings,
        );
        if (warning !== undefined) {
          items.push({ id: `check-host:${repository.name}`, prompt: warning });
        }
      } catch {
        // A settings file that cannot be read has its own item below.
      }
      continue;
    }
    items.push({
      id: `settings:${repository.name}`,
      prompt: hasValidSettings(repository.path)
        ? `the repository settings are not valid: ${problem}; the last valid settings are in use (repository ${repository.name})`
        : `the repository settings are not valid: ${problem}; no valid settings were read before, so nothing starts in it until the file is fixed (repository ${repository.name})`,
    });
  }
  // A ready task held by the workers rather than by the repository's
  // concurrency says so once: the owner may expect the concurrency to run more.
  // The scheduler wrote the line on the task; pending repeats it.
  const held = new Map<string, { readonly id: string; readonly text: string; count: number }>();
  for (const object of await listAll(ctx.store, "task", { phase: "ready" })) {
    const task = taskData(object.data);
    const text = task.slotHeld;
    if (typeof text !== "string" || !text.includes("worker count")) continue;
    const found = held.get(task.repository);
    if (found === undefined) {
      held.set(task.repository, { id: idOfKey(object.id), text, count: 1 });
    } else {
      found.count += 1;
    }
  }
  for (const [repository, waiting] of held) {
    items.push({
      id: `workers:${repository}`,
      prompt: `${waiting.id} waits for a worker: ${waiting.text}${
        waiting.count > 1 ? ` (and ${String(waiting.count - 1)} more task${waiting.count === 2 ? "" : "s"})` : ""
      }`,
    });
  }
  // A proposed task has no run, so it is pending here: whoever opened it, the
  // owner confirms or cancels it. It leaves when it is confirmed or cancelled.
  // A task of a draft plan is confirmed with its plan, so the plan carries one
  // item for all of its proposed tasks.
  const drafts = new Map<
    string,
    { titles: string[]; tasks: { type: string; id: string }[]; byDev: boolean; chats: Set<string> }
  >();
  for (const object of await listAll(ctx.store, "task", { phase: "proposed" })) {
    const task = taskData(object.data);
    const planKey = storeKey(task.repository, task.plan);
    const plan = await ctx.store.get("plan", planKey);
    if (plan !== undefined && planData(plan.data).status === "draft") {
      const draft = drafts.get(planKey) ?? { titles: [], tasks: [], byDev: false, chats: new Set<string>() };
      for (const chat of [planData(plan.data).originChat, task.originChat]) {
        if (chat !== undefined) draft.chats.add(chat);
      }
      draft.titles.push(`${idOfKey(object.id)}`);
      draft.tasks.push({ type: "task", id: object.id });
      draft.byDev = draft.byDev || task.openedBy === "dev";
      drafts.set(planKey, draft);
      continue;
    }
    const by = task.openedBy === "dev" ? "dev" : "a person";
    items.push({
      id: `task:${object.id}`,
      prompt: `task ${idOfKey(object.id)} is proposed by ${by} and waits for you: ${task.title}`,
      object: { type: "task", id: object.id },
      // A person who added the task knows of it; the lead is told of dev's own,
      // and a person who asked a chat for it did not type it.
      announce: task.openedBy === "dev" || task.originChat !== undefined,
      // Where a chat shows it, it is answered by a tap: the other actions need arguments.
      ...(task.originChat === undefined ? {} : { covers: [chatCover(task.originChat)], actions: ANSWERS }),
    });
  }
  for (const [planKey, draft] of drafts) {
    items.push({
      id: `plan:${planKey}`,
      prompt: `plan ${idOfKey(planKey)} is a draft whose tasks wait for you: ${draft.titles.join(", ")}; confirm the plan to start them`,
      object: { type: "plan", id: planKey },
      covers: [...draft.tasks, ...[...draft.chats].map(chatCover)],
      announce: draft.byDev || draft.chats.size > 0,
      ...(draft.chats.size === 0 ? {} : { actions: ANSWERS }),
    });
  }
  for (const plugin of missingPlugins(ctx.loaded)) items.push(pluginItem(plugin));
  items.push(...registerStanding(ctx.home));
  return items;
}
