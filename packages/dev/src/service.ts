/** The work the dev plugin does: repositories, plans and tasks. */

import {
  existsSync,
  appendFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ViewError } from "@operad-io/engine";
import { isBusy, type GitFinderHost } from "@operad-io/engine/platform";
import type { FlowDefinition, ObjectStore, StoredObject } from "@operad-io/engine";
import { git } from "./git.ts";
import { assertCanCreateTask, GitStateError, gitStateOf, type GitState } from "./git-state.ts";
import { withdrawIntegration } from "./integration-queue.ts";
import { switchBackToStart } from "./mainclone.ts";
import { withRepositoryLock, type RepositoryLockOptions } from "./lock.ts";
import {
  appendChange,
  idOfKey,
  dependencyKey,
  dependencyLabel,
  DevError,
  DevRefusal,
  editBrief,
  isOpenTask,
  keyRepository,
  listAll,
  nextId,
  parseId,
  planData,
  shiftCostTotals,
  taskCostShare,
  type PlanCostTotals,
  isIntegrating,
  planState,
  PRIORITIES,
  repositoryData,
  storeKey,
  taskData,
  validateRepositoryName,
  validateSlug,
  validateArea,
  validateTitle,
  type AutoMode,
  type PlanData,
  type PlanState,
  type Priority,
  type RepositoryData,
  type TaskData,
  type TaskPhase,
} from "./model.ts";
import {
  planLine,
  needsPerson,
  taskLine,
  type PlanActionName,
  type TaskActionName,
} from "./refusals.ts";
import { DEFAULT_DEV_SETTINGS, DEV_SETTINGS_SCHEMA, readDevSettings } from "./settings.ts";
import { flowNamesOf } from "./project-flows.ts";

/** An optional way for the dev plugin to ask the kernel to cancel a run. */
export interface DevRunControl {
  /** `flow` is the run's own graph, when the task stores one the loaded plugins lack. */
  cancel(runId: string, flow?: FlowDefinition): Promise<boolean | void> | boolean | void;
}

export interface ResolveRepositoryOptions {
  readonly name?: string | undefined;
  readonly cwd?: string | undefined;
}

export interface AddRepositoryOptions {
  readonly path: string;
  readonly name?: string | undefined;
  readonly cwd?: string | undefined;
  /** The machine the git program is looked up on; a test injects one without git. */
  readonly finder?: GitFinderHost | undefined;
}

const REPOSITORY_TYPE = "repo";
/** The type name stored repositories had before dev declared `repo`. */
const LEGACY_REPOSITORY_TYPE = "repository";
const PLAN_TYPE = "plan";
const TASK_TYPE = "task";

const EXCLUDES = [".operad-worktrees/", ".radian-sandbox/"] as const;

/**
 * Test-only hook, set by a test to pause between a command's first read and
 * its lock. Production code never sets it; the checks inside the lock must hold
 * without it.
 */
export const devTestHooks: {
  beforeLock?: ((operation: string) => Promise<void> | void) | undefined;
} = {};

/**
 * The one way a command changes a repository: refuse a removed repository,
 * take its lock, then read it and the objects again before `work` decides.
 */
export async function withRepoLock<T>(
  store: ObjectStore,
  repository: string,
  work: (fresh: RepositoryData) => Promise<T> | T,
  lock?: RepositoryLockOptions | undefined,
): Promise<T> {
  const initial = await repositoryOf(store, repository);
  return withRepositoryLock(
    initial.path,
    async () => {
      const fresh = await repositoryOf(store, repository);
      return work(fresh);
    },
    lock,
  );
}

/**
 * Holds the locks of every repository in `names`, taken in name order so two
 * commands that need several never wait for each other.
 */
async function withRepoLocks<T>(
  store: ObjectStore,
  names: readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  const ordered = [...new Set(names)].sort();
  const run = async (index: number): Promise<T> =>
    index >= ordered.length
      ? work()
      : withRepoLock(store, ordered[index] ?? "", () => run(index + 1));
  return run(0);
}

/**
 * The repositories whose locks a change of `after` takes. A dependency in
 * another repository can close a cycle through any repository, so such a
 * change holds every registered repository's lock.
 */
async function afterLockNames(
  store: ObjectStore,
  repository: string,
  after: readonly string[],
): Promise<readonly string[]> {
  const cross = after.some(
    (entry) => keyRepository(dependencyKey(repository, entry)) !== repository,
  );
  if (!cross) return [repository];
  const names = (await listRepositories(store)).map((item) => item.name);
  return [repository, ...names];
}

/* ---------------------------------------------------------------------------
 * Repositories
 * ------------------------------------------------------------------------- */

/** A task that works: running, in review, or integrating (phase waiting, merge already chosen). */
function isActiveTask(task: TaskData): boolean {
  return task.phase === "running" || task.phase === "review" || isIntegrating(task);
}

/** Open plans and open tasks of one repository, as its row shows them. */
async function openCounts(
  store: ObjectStore,
  name: string,
): Promise<{
  readonly openPlans: number;
  readonly openTasks: number;
  readonly activeTasks: number;
}> {
  const plans = await listAll(store, PLAN_TYPE, { finished: false, repository: name });
  const tasks = await listAll(store, TASK_TYPE, { finished: false, repository: name });
  return {
    openPlans: plans.length,
    openTasks: tasks.length,
    activeTasks: tasks.filter((object) => isActiveTask(taskData(object.data))).length,
  };
}

/**
 * Keeps the open counts a repository's row reads, writing the repository only
 * on a change. The row is pure, so the counts live in the stored object.
 */
export async function refreshRepositoryCounts(
  store: ObjectStore,
  name: string,
): Promise<void> {
  const found = await store.get(REPOSITORY_TYPE, name);
  if (found === undefined) return;
  const data = repositoryData(found.data);
  const counts = await openCounts(store, name);
  if (
    data.openPlans === counts.openPlans &&
    data.openTasks === counts.openTasks &&
    data.activeTasks === counts.activeTasks
  ) {
    return;
  }
  await store.put(
    REPOSITORY_TYPE,
    name,
    { ...data, ...counts },
    "dev:refresh-repo",
  );
}

const migrated = new WeakSet<ObjectStore>();

/** Copies repositories stored under the old type name to `repo`, once per store. */
export async function migrateLegacyRepositories(store: ObjectStore): Promise<void> {
  if (migrated.has(store)) return;
  migrated.add(store);
  for (const old of await listAll(store, LEGACY_REPOSITORY_TYPE)) {
    if ((await store.get(REPOSITORY_TYPE, old.id)) !== undefined) continue;
    await store.put(
      REPOSITORY_TYPE,
      old.id,
      { ...old.data, ...(await openCounts(store, old.id)) },
      "dev:repo-migrate",
    );
  }
  // A repository stored before the running-task count existed has none: count once.
  for (const object of await listAll(store, REPOSITORY_TYPE)) {
    if (repositoryData(object.data).activeTasks === undefined) {
      await refreshRepositoryCounts(store, object.id);
    }
  }
}

async function repositories(store: ObjectStore): Promise<readonly StoredObject[]> {
  await migrateLegacyRepositories(store);
  return listAll(store, REPOSITORY_TYPE);
}

export async function findRepository(
  store: ObjectStore,
  name: string,
  options: { readonly includeRemoved?: boolean | undefined } = {},
): Promise<StoredObject | undefined> {
  await migrateLegacyRepositories(store);
  const object = await store.get(REPOSITORY_TYPE, name);
  if (object === undefined) return undefined;
  if (options.includeRemoved !== true && repositoryData(object.data).removed) {
    return undefined;
  }
  return object;
}

export async function listRepositories(
  store: ObjectStore,
): Promise<readonly RepositoryData[]> {
  const objects = await repositories(store);
  return objects
    .map((object) => repositoryData(object.data))
    .filter((repository) => !repository.removed)
    .sort((left, right) => left.name.localeCompare(right.name));
}

function inside(path: string, cwd: string): boolean {
  const rel = relative(path, cwd);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function shortPath(path: string): string {
  const home = homedir();
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function registeredLines(registered: readonly RepositoryData[]): string[] {
  return registered.map(
    (repository) =>
      `  ${repository.name}  ${shortPath(repository.path)}${
        existsSync(repository.path) ? "" : "  (missing)"
      }`,
  );
}

function noRepositoryHere(
  registered: readonly RepositoryData[],
  cwd: string,
): DevError {
  if (registered.length === 0) {
    return new DevError(
      "repo",
      `no registered repository contains ${cwd}, and none is registered; register one with \`operad dev repo add <path>\``,
    );
  }
  return new DevError(
    "repo",
    [
      `no registered repository contains ${cwd}; run the command inside one of these, or pass --repo <name>:`,
      ...registeredLines(registered),
    ].join("\n"),
  );
}

function unknownRepository(
  registered: readonly RepositoryData[],
  name: string,
): DevError {
  if (registered.length === 0) {
    return new DevError(
      "repo",
      `no registered repository "${name}", and none is registered; register one with \`operad dev repo add <path>\``,
    );
  }
  return new DevError(
    "repo",
    [`no registered repository "${name}"; registered:`, ...registeredLines(registered)].join(
      "\n",
    ),
  );
}

function repositoryAt(
  registered: readonly RepositoryData[],
  cwd: string,
): RepositoryData | undefined {
  const matches = registered.filter((repository) =>
    inside(resolve(repository.path), cwd),
  );
  matches.sort((left, right) => right.path.length - left.path.length);
  return matches[0];
}

/** The repository the current directory belongs to, or the named one. */
export async function resolveRepository(
  store: ObjectStore,
  options: ResolveRepositoryOptions = {},
): Promise<RepositoryData> {
  if (options.name !== undefined) {
    const found = await findRepository(store, options.name);
    if (found === undefined) {
      throw unknownRepository(await listRepositories(store), options.name);
    }
    return repositoryData(found.data);
  }

  const cwd = resolve(options.cwd ?? process.cwd());
  const registered = await listRepositories(store);
  const found = repositoryAt(registered, cwd);
  if (found === undefined) throw noRepositoryHere(registered, cwd);
  return found;
}

/**
 * The id an object of this repository answers to: the id as it was written
 * when that object exists, else the one object whose number a short id names.
 */
async function resolveIdIn(
  store: ObjectStore,
  kind: "plan" | "task",
  repository: RepositoryData,
  id: string,
): Promise<string | undefined> {
  if ((await store.get(kind, storeKey(repository.name, id))) !== undefined) {
    return id;
  }
  const parsed = parseId(id, kind);
  if (parsed === undefined || parsed.slug !== "") return undefined;
  const matches = (await listAll(store, kind, { repository: repository.name }))
    .map((object) => idOfKey(object.id))
    .filter((candidate) => parseId(candidate, kind)?.number === parsed.number);
  if (matches.length > 1) {
    throw new DevError(
      "id",
      `"${id}" is ambiguous: use ${matches.sort().join(", ")}`,
    );
  }
  return matches[0];
}

/**
 * The repository a plan or task id belongs to, and the id without its
 * repository. A qualified id (`<repo>/<id>`) names its repository; a bare id
 * means the repository of the current directory, or, outside every
 * repository, the one repository that has an object with that id. A short id
 * (`T-0031`, `TK0031`) names the object with that number.
 */
export async function resolveObjectRepository(
  store: ObjectStore,
  kind: "plan" | "task",
  id: string,
  options: ResolveRepositoryOptions = {},
): Promise<{ readonly repository: RepositoryData; readonly id: string }> {
  const slash = id.indexOf("/");
  let repository: RepositoryData;
  let bare = id;
  if (slash >= 0) {
    const named = id.slice(0, slash);
    if (options.name !== undefined && options.name !== named) {
      throw new DevError(
        "repo",
        `"${id}" is in repository "${named}", but --repo names "${options.name}"`,
      );
    }
    repository = await resolveRepository(store, { name: named });
    bare = id.slice(slash + 1);
  } else if (options.name !== undefined) {
    repository = await resolveRepository(store, options);
  } else {
    const cwd = resolve(options.cwd ?? process.cwd());
    const registered = await listRepositories(store);
    const here = repositoryAt(registered, cwd);
    if (here !== undefined) {
      repository = here;
    } else {
      const having: { readonly repository: RepositoryData; readonly id: string }[] = [];
      for (const candidate of registered) {
        const found = await resolveIdIn(store, kind, candidate, bare);
        if (found !== undefined) having.push({ repository: candidate, id: found });
      }
      const only = having[0];
      if (only === undefined) throw noRepositoryHere(registered, cwd);
      if (having.length > 1) {
        throw new DevError(
          "id",
          `"${id}" is ambiguous, in more than one repository: use ${having
            .map((match) => storeKey(match.repository.name, match.id))
            .join(", ")}`,
        );
      }
      return only;
    }
  }
  return { repository, id: (await resolveIdIn(store, kind, repository, bare)) ?? bare };
}

/**
 * Resolves a bare plan or task id in the repository the current directory
 * belongs to. The kernel calls this for `show` and `dev:<action>`; without a
 * repository the id falls back to the kernel's suffix lookup, which reports an
 * ambiguity when more than one repository has it.
 *
 * A known repository returns the key even when no object is stored there: the
 * lookup stays inside that repository instead of reaching into another one.
 */
export async function resolveDevKey(
  store: ObjectStore,
  type: string,
  id: string,
  cwd: string,
  scope?: string,
): Promise<string | undefined> {
  const kind =
    type === PLAN_TYPE ? "plan" : type === TASK_TYPE ? "task" : undefined;
  if (kind === undefined) return undefined;
  const slash = id.indexOf("/");
  const bare = slash >= 0 ? id.slice(slash + 1) : id;
  const parsed = parseId(bare, kind);
  if (parsed === undefined) return undefined;
  try {
    if (slash >= 0) {
      // The kernel already looked the qualified full id up; only an unknown
      // repository is worth reporting here. A short id has to name its object.
      const { repository, id: resolved } = await resolveObjectRepository(
        store,
        kind,
        id,
        scope === undefined ? {} : { name: scope },
      );
      return parsed.slug === "" ? storeKey(repository.name, resolved) : undefined;
    }
    const { repository, id: resolved } = await resolveObjectRepository(
      store,
      kind,
      id,
      scope === undefined ? { cwd } : { name: scope },
    );
    return storeKey(repository.name, resolved);
  } catch (error) {
    if (error instanceof DevError) {
      throw new ViewError(
        error.field === "id" ? "ambiguous" : "not-found",
        error.message,
      );
    }
    throw error;
  }
}

export function ensureExcludes(repositoryPath: string): void {
  const path = git(repositoryPath, ["rev-parse", "--git-path", "info/exclude"]);
  if (!path.ok) {
    throw new DevError("path", `is not a git work tree: ${path.err}`);
  }
  const excludePath = resolve(repositoryPath, path.out);
  mkdirSync(resolve(excludePath, ".."), { recursive: true });
  const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = current.length === 0 ? [] : current.replace(/\r\n/g, "\n").split("\n");
  const present = new Set(lines.map((line) => line.trim()));
  const missing = EXCLUDES.filter((entry) => !present.has(entry));
  if (missing.length === 0) return;
  // operad repo add owns this file: the "never write under .git" rule is for
  // our own work as a worker in a repository, not for this command.
  const prefix = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  appendFileSync(excludePath, `${prefix}${missing.join("\n")}\n`, "utf8");
}

export function writeSettings(
  repositoryPath: string,
  name: string,
  hasRemote: boolean,
  inPlace: boolean,
): void {
  const directory = join(repositoryPath, ".operad");
  mkdirSync(directory, { recursive: true });
  const settings = join(directory, "dev.json");
  if (existsSync(settings)) return;
  writeFileSync(
    settings,
    `${JSON.stringify(
      {
        $schema: DEV_SETTINGS_SCHEMA,
        name,
        ...(hasRemote ? { remote: DEFAULT_DEV_SETTINGS.remote } : {}),
        ...(inPlace ? { workIn: "branch" } : {}),
        mainBranch: DEFAULT_DEV_SETTINGS.mainBranch,
        worktreeRoot: DEFAULT_DEV_SETTINGS.worktreeRoot,
        concurrency: DEFAULT_DEV_SETTINGS.concurrency,
        workerBrief: DEFAULT_DEV_SETTINGS.workerBrief,
      },
      null,
      2,
    )}\n`,
    { flag: "wx" },
  );
}

/**
 * Whether a repository has a remote. `git remote` prints nothing both for a
 * repository with no remote and, under heavy load, sometimes for one that has
 * one: git exits 0 with empty output. An empty answer is therefore confirmed by
 * a query whose exit status is the answer: `git config --get-regexp` exits 1
 * when no remote is configured. Its output is not read. The pattern needs the
 * second dot that makes the key a remote's own key (`remote.<name>.<key>`):
 * `remote.pushDefault` is a key of the `remote` section, not a remote.
 */
function repositoryHasRemote(
  path: string,
): { readonly present: boolean; readonly err: string } {
  const remotes = git(path, ["remote"]);
  if (remotes.out.length > 0) return { present: true, err: "" };
  const configured = git(path, ["config", "--local", "--get-regexp", "^remote\\..*\\."]);
  if (configured.ok) return { present: true, err: "" };
  return {
    present: false,
    err: remotes.err.length > 0 ? remotes.err : configured.err,
  };
}

/**
 * Registers a folder. It may have no remote, no git repository, or no git
 * program on the machine; a subfolder of a repository is refused, naming the root.
 */
export async function addRepository(
  store: ObjectStore,
  options: AddRepositoryOptions,
): Promise<RepositoryData> {
  const from = resolve(options.cwd ?? process.cwd(), options.path);
  if (!existsSync(from) || !statSync(from).isDirectory()) {
    throw new DevError("path", `no directory "${from}"`);
  }
  // A folder needs git only to create a task (ADR 0039 D7): without the git
  // program, or in no repository, it is registered as it is.
  let state: GitState;
  try {
    state = gitStateOf(from, options.finder === undefined ? {} : { finder: options.finder });
  } catch (error) {
    if (error instanceof GitStateError) {
      throw new DevError("path", `"${from}" is not a git work tree: ${error.reason}`);
    }
    throw error;
  }
  if (state.state === "subfolder") {
    throw new DevError(
      "path",
      `"${from}" is inside the git repository at "${state.root}"; add "${state.root}" instead`,
    );
  }
  const path = realpathSync(from);
  const hasRepository = state.state === "no commit" || state.state === "ready";
  const bare =
    state.state === "no program" ? undefined : git(path, ["rev-parse", "--is-bare-repository"]);
  if (bare !== undefined && bare.ok && bare.out === "true") {
    throw new DevError("path", `"${path}" is a bare repository`);
  }
  // A repository with no remote is allowed: its merges stay local.
  const hasRemote = hasRepository && repositoryHasRemote(path).present;

  const name = validateRepositoryName(options.name ?? basename(path));
  const existing = await findRepository(store, name, { includeRemoved: true });
  const previous =
    existing === undefined ? undefined : repositoryData(existing.data);
  if (previous !== undefined && !previous.removed) {
    throw new DevError(
      "name",
      `repository "${name}" is already registered at "${previous.path}"`,
    );
  }
  const samePath = (await listRepositories(store)).find(
    (repository) => resolve(repository.path) === path,
  );
  if (samePath !== undefined) {
    throw new DevError(
      "path",
      `"${path}" is already registered as "${samePath.name}"`,
    );
  }

  // A removed repository is registered again under its name: its counters and
  // every plan and task under that name stay, and only its path changes.
  const data: RepositoryData =
    previous === undefined
      ? {
          name,
          path,
          removed: false,
          openPlans: 0,
          openTasks: 0,
          activeTasks: 0,
        }
      : { ...previous, name, path, removed: false };
  await store.put(REPOSITORY_TYPE, name, data, "dev:repo-add");
  writeSettings(path, name, hasRemote, !hasRepository);
  if (hasRepository) ensureExcludes(path);
  return data;
}

/** Refuses to remove a repository that still has open tasks. */
export async function removeRepository(
  store: ObjectStore,
  name: string,
): Promise<RepositoryData> {
  const initial = await repositoryOf(store, name);
  await assertNoOpenTasks(store, initial.name);
  await devTestHooks.beforeLock?.("repo-remove");
  return withRepoLock(store, name, async (repository) => {
    await assertNoOpenTasks(store, repository.name);
    const data: RepositoryData = { ...repository, removed: true };
    await store.put(REPOSITORY_TYPE, name, data, "dev:repo-remove");
    return data;
  });
}

/** The check that decides whether a repository may be removed. */
async function assertNoOpenTasks(
  store: ObjectStore,
  name: string,
): Promise<void> {
  const open = await listAll(store, TASK_TYPE, { finished: false, repository: name });
  if (open.length > 0) {
    throw new DevError(
      "repo",
      `repository "${name}" has ${open.length} open task(s)`,
    );
  }
}

function repositoryByName(
  objects: readonly StoredObject[],
  name: string,
): RepositoryData | undefined {
  const found = objects.find((object) => object.id === name);
  return found === undefined ? undefined : repositoryData(found.data);
}

async function repositoryOf(
  store: ObjectStore,
  name: string,
): Promise<RepositoryData> {
  const found = repositoryByName(await repositories(store), name);
  if (found === undefined) {
    throw new DevError("repository", `no repository "${name}"`);
  }
  if (found.removed) {
    throw new DevError("repository", `repository "${name}" was removed`);
  }
  return found;
}

/* ---------------------------------------------------------------------------
 * Plans and tasks
 * ------------------------------------------------------------------------- */

async function allTasks(store: ObjectStore): Promise<readonly StoredObject[]> {
  return listAll(store, TASK_TYPE);
}

async function tasksOfPlan(
  store: ObjectStore,
  planKey: string,
): Promise<readonly StoredObject[]> {
  const repository = keyRepository(planKey);
  const plan = idOfKey(planKey);
  return listAll(store, TASK_TYPE, { plan, repository });
}

/**
 * Throws the table's line when a task action cannot run on this task now.
 * Returns true when the result is already true (another action won a race):
 * the caller then succeeds and writes nothing.
 */
function refuseTask(
  action: TaskActionName,
  task: TaskData,
  key: string,
  plan?: { readonly id: string; readonly state: PlanState },
): boolean {
  if (action === "confirm" && task.phase === "proposed" && plan?.state === "confirmed") {
    return false;
  }
  const said = taskLine(action, task, { id: idOfKey(key), plan });
  if (said?.kind === "refuse") throw new DevRefusal(said.text);
  return said !== undefined;
}

/** As `refuseTask`, for a plan action. */
function refusePlan(action: PlanActionName, plan: PlanData, key: string): boolean {
  const said = planLine(action, plan, { id: idOfKey(key) });
  if (said?.kind === "refuse") throw new DevRefusal(said.text);
  return said !== undefined;
}

export async function getPlan(
  store: ObjectStore,
  key: string,
): Promise<StoredObject> {
  const object = await store.get(PLAN_TYPE, key);
  if (object === undefined) {
    throw new DevError("plan", `no plan "${idOfKey(key)}"`);
  }
  return object;
}

export async function getTask(
  store: ObjectStore,
  key: string,
): Promise<StoredObject> {
  const object = await store.get(TASK_TYPE, key);
  if (object === undefined) {
    throw new DevError("task", `no task "${idOfKey(key)}"`);
  }
  return object;
}

// The mark is left out, so no store holds an empty key for it.
function markWaiting<T extends PlanData | TaskData>(data: T, waits: boolean): T {
  const next: Record<string, unknown> = { ...data };
  if (waits) next.state = "pending";
  else delete next.state;
  return next as unknown as T;
}

export async function writePlan(
  store: ObjectStore,
  id: string,
  data: PlanData,
  cause: string,
): Promise<StoredObject> {
  // A draft with a task is what a confirm waits for.
  const waits = data.status === "draft" && data.taskCount > data.mergedCount + data.cancelledCount;
  const written = await store.put(PLAN_TYPE, id, markWaiting(data, waits), cause);
  // The counts are a cache the scheduler keeps current; a busy store must not
  // turn the plan write that already happened into a reported failure.
  try {
    await refreshRepositoryCounts(store, data.repository);
  } catch (error) {
    if (!isBusy(error)) throw error;
  }
  return written;
}

async function writeTask(
  store: ObjectStore,
  id: string,
  data: TaskData,
  cause: string,
): Promise<StoredObject> {
  return putTaskKeepingPlanCost(store, id, data, cause);
}

/** The flow a final task names, when its repository defines more than one. */
async function finalFlowShown(
  store: ObjectStore,
  data: TaskData,
): Promise<string | undefined> {
  if (isOpenTask(data) || data.flowShown !== undefined) return data.flowShown;
  try {
    const repository = await store.get(REPOSITORY_TYPE, data.repository);
    if (repository === undefined) return undefined;
    const path = repositoryData(repository.data).path;
    const names = flowNamesOf(path, await readDevSettings(path));
    if (names.length <= 1) return undefined;
    const plan = await store.get(PLAN_TYPE, storeKey(data.repository, data.plan));
    return data.flow ?? (plan === undefined ? undefined : planData(plan.data).flow) ?? "default";
  } catch {
    return undefined;
  }
}

/**
 * Writes a task and, when its cost share changed, moves its plan's running
 * cost total by the difference in the same operation. A plan stored before the
 * total existed gets it computed from its tasks now.
 */
export async function putTaskKeepingPlanCost(
  store: ObjectStore,
  id: string,
  data: TaskData,
  cause: string,
): Promise<StoredObject> {
  const before = await store.get(TASK_TYPE, id);
  const shown = await finalFlowShown(store, data);
  const next: TaskData = shown === data.flowShown ? data : { ...data, flowShown: shown };
  const written = await store.put(
    TASK_TYPE,
    id,
    markWaiting(next, next.phase === "proposed"),
    cause,
  );
  const previous = before === undefined ? undefined : taskData(before.data);
  const a = previous === undefined ? undefined : taskCostShare(previous);
  const b = taskCostShare(next);
  if (a?.micros === b?.micros && a?.quality === b?.quality) return written;
  const plan = await store.get(PLAN_TYPE, storeKey(data.repository, data.plan));
  if (plan === undefined) return written;
  const planned = planData(plan.data);
  const totals =
    planned.costTotals === undefined
      ? await totalsOfTasks(store, plan.id)
      : shiftCostTotals(planned.costTotals, previous, data);
  await store.put(PLAN_TYPE, plan.id, { ...planned, costTotals: totals }, "dev:plan-cost");
  return written;
}

async function totalsOfTasks(store: ObjectStore, planKey: string): Promise<PlanCostTotals> {
  return sumCostTotals(await tasksOfPlan(store, planKey));
}

function sumCostTotals(tasks: readonly StoredObject[]): PlanCostTotals {
  let totals = shiftCostTotals(undefined, undefined, undefined);
  for (const object of tasks) {
    totals = shiftCostTotals(totals, undefined, taskData(object.data));
  }
  return totals;
}

function sameCostTotals(a: PlanCostTotals | undefined, b: PlanCostTotals): boolean {
  return (
    a !== undefined &&
    a.exactMicros === b.exactMicros &&
    a.estimatedMicros === b.estimatedMicros &&
    a.incompleteMicros === b.incompleteMicros &&
    a.exactTasks === b.exactTasks &&
    a.estimatedTasks === b.estimatedTasks &&
    a.incompleteTasks === b.incompleteTasks
  );
}

/**
 * Recomputes the counts a plan row reads, writing the plan only on a change.
 * For a caller that does not hold the repository lock: the scheduler and the
 * integrate steps. `plan` and `tasks` are what the caller read, and only say
 * whether anything looks changed. The write is computed from what is read under
 * the lock, so old reads never replace newer counts or undo another writer's
 * change to the plan.
 *
 * The counts are a cache the scheduler refreshes on every tick, and callers run
 * this after the write that was their work. A store or lock another process
 * keeps busy past the wait, or a repository removed meanwhile, must not turn
 * that finished work into a reported failure (a retry would repeat it), so the
 * counts are left as they are.
 */
export async function refreshPlanCounts(
  store: ObjectStore,
  plan: StoredObject,
): Promise<StoredObject> {
  return (await tryRefreshPlanCounts(store, plan)) ?? plan;
}

/**
 * `refreshPlanCounts` for a caller that must know whether it gave up: undefined
 * when a held lock, a busy store or a removed repository left the counts as
 * they are.
 */
export async function tryRefreshPlanCounts(
  store: ObjectStore,
  plan: StoredObject,
  tasks?: readonly StoredObject[] | undefined,
  lock?: RepositoryLockOptions | undefined,
): Promise<StoredObject | undefined> {
  if (tasks !== undefined && countedPlan(planData(plan.data), tasks) === undefined) {
    return plan;
  }
  try {
    return await withRepoLock(
      store,
      planData(plan.data).repository,
      () => recountPlan(store, plan.id),
      lock,
    );
  } catch (error) {
    if (isBusy(error)) return undefined;
    if (error instanceof DevError && (error.field === "lock" || error.field === "repository")) {
      return undefined;
    }
    throw error;
  }
}

/**
 * `refreshPlanCounts` for a caller that holds the repository lock; undefined
 * when a busy store left the counts as they are.
 */
async function refreshPlanCountsLocked(
  store: ObjectStore,
  key: string,
): Promise<StoredObject | undefined> {
  try {
    return await recountPlan(store, key);
  } catch (error) {
    if (isBusy(error)) return undefined;
    throw error;
  }
}

/** Reads a plan and its tasks and writes its counts; the caller holds the lock. */
async function recountPlan(store: ObjectStore, key: string): Promise<StoredObject> {
  const plan = await getPlan(store, key);
  const next = countedPlan(planData(plan.data), await tasksOfPlan(store, key));
  return next === undefined ? plan : writePlan(store, key, next, "dev:refresh-plan");
}

/** The plan with the counts `tasks` give, or undefined when it has them already. */
function countedPlan(data: PlanData, tasks: readonly StoredObject[]): PlanData | undefined {
  const taskCount = tasks.length;
  const mergedCount = tasks.filter(
    (object) => taskData(object.data).phase === "merged",
  ).length;
  const cancelledCount = tasks.filter(
    (object) => taskData(object.data).phase === "cancelled",
  ).length;
  const activeCount = tasks.filter((object) =>
    isActiveTask(taskData(object.data)),
  ).length;
  const waitingCount = tasks.filter((object) =>
    needsPerson(taskData(object.data)),
  ).length;
  // Recomputed from the tasks each time: the task write and the plan's total
  // are two writes, so a crash or a race between them is healed here.
  const costTotals = sumCostTotals(tasks);
  const flowHeld = tasks
    .map((object) => taskData(object.data))
    .find((task) => task.phase === "ready" && task.flowHeld !== undefined)?.flowHeld;
  if (
    data.flowHeld === flowHeld &&
    sameCostTotals(data.costTotals, costTotals) &&
    data.taskCount === taskCount &&
    data.mergedCount === mergedCount &&
    data.cancelledCount === cancelledCount &&
    (data.activeCount ?? 0) === activeCount &&
    (data.waitingCount ?? 0) === waitingCount
  ) {
    return undefined;
  }
  return {
    ...data,
    taskCount,
    mergedCount,
    cancelledCount,
    activeCount,
    waitingCount,
    costTotals,
    flowHeld,
    // A new task reopens a plan the scheduler already called finished.
    ...(taskCount > 0 && mergedCount + cancelledCount === taskCount
      ? {}
      : { finishedReported: false }),
  };
}

/** The plan counts a pass can take from its open tasks and the counts it cached. */
export function countedPlanFromOpen(
  data: PlanData,
  openTasks: readonly StoredObject[],
): PlanData | "recount" {
  // A stored count that the open tasks do not add up to may be stale: recount
  // the whole plan then, as a task that ended without refreshing it needs.
  if (data.mergedCount + data.cancelledCount + openTasks.length !== data.taskCount) {
    return "recount";
  }
  const activeCount = openTasks.filter((object) => isActiveTask(taskData(object.data))).length;
  const waitingCount = openTasks.filter((object) => needsPerson(taskData(object.data))).length;
  const flowHeld = openTasks
    .map((object) => taskData(object.data))
    .find((task) => task.phase === "ready" && task.flowHeld !== undefined)?.flowHeld;
  const finished = data.taskCount > 0 && data.mergedCount + data.cancelledCount === data.taskCount;
  if (
    data.flowHeld === flowHeld &&
    (data.activeCount ?? 0) === activeCount &&
    (data.waitingCount ?? 0) === waitingCount &&
    (finished || data.finishedReported !== true)
  ) {
    return data;
  }
  return {
    ...data,
    activeCount,
    waitingCount,
    flowHeld,
    ...(finished ? {} : { finishedReported: false }),
  };
}

export interface AddPlanOptions {
  readonly repository: RepositoryData;
  readonly slug: string;
  readonly title: string;
  readonly request?: string | undefined;
  readonly concurrency?: number | undefined;
  /** The auto level the plan starts at; the default for new plans when unset. */
  readonly auto?: AutoMode | undefined;
  /** The flow the plan's tasks start with; unset means `default`. */
  readonly flow?: string | undefined;
  /** The chat whose agent makes the plan. */
  readonly originChat?: string | undefined;
}

/** The fixed range of a plan's concurrency. */
export const MIN_PLAN_CONCURRENCY = 1;
export const MAX_PLAN_CONCURRENCY = 16;

export function validatePlanConcurrency(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_PLAN_CONCURRENCY ||
    value > MAX_PLAN_CONCURRENCY
  ) {
    throw new DevError(
      "concurrency",
      `must be an integer from ${MIN_PLAN_CONCURRENCY} to ${MAX_PLAN_CONCURRENCY}`,
    );
  }
  return value;
}

function validateFlowSelection(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const name = value.trim();
  if (name.length === 0) throw new DevError("flow", "must be a non-empty name");
  return name;
}

export async function addPlan(
  store: ObjectStore,
  options: AddPlanOptions,
): Promise<StoredObject> {
  const slug = validateSlug(options.slug);
  const title = validateTitle(options.title);
  const concurrency =
    options.concurrency === undefined
      ? 1
      : validatePlanConcurrency(options.concurrency);
  return withRepoLock(store, options.repository.name, async (repository) => {
    assertCanCreateTask(repository.path);
    const id = await nextId(store, "plan", repository.name, slug);
    const data: PlanData = {
      repository: repository.name,
      title,
      request: options.request ?? "",
      status: "draft",
      auto: options.auto ?? DEFAULT_DEV_SETTINGS.autoDefault,
      priority: "P3",
      concurrency,
      taskCount: 0,
      mergedCount: 0,
      cancelledCount: 0,
      ...(options.flow === undefined ? {} : { flow: validateFlowSelection(options.flow) }),
      ...(options.originChat === undefined ? {} : { originChat: options.originChat }),
    };
    return writePlan(store, storeKey(repository.name, id), data, "dev:plan-add");
  });
}

/**
 * Makes a confirmed plan with no tasks yet; the caller holds the repository
 * lock. Used for the plan dev keeps flaky-test tasks in.
 */
export async function addConfirmedPlanLocked(
  store: ObjectStore,
  repository: RepositoryData,
  options: {
    readonly slug: string;
    readonly title: string;
    readonly auto: AutoMode;
    readonly priority: Priority;
  },
): Promise<StoredObject> {
  const slug = validateSlug(options.slug);
  const title = validateTitle(options.title);
  const id = await nextId(store, "plan", repository.name, slug);
  const data: PlanData = {
    repository: repository.name,
    title,
    request: "",
    status: "confirmed",
    auto: options.auto,
    priority: options.priority,
    concurrency: 1,
    taskCount: 0,
    mergedCount: 0,
    cancelledCount: 0,
  };
  return writePlan(store, storeKey(repository.name, id), data, "dev:plan-add");
}

async function registeredNames(store: ObjectStore): Promise<ReadonlySet<string>> {
  return new Set((await listRepositories(store)).map((item) => item.name));
}

/**
 * Checks and normalizes `--after`: each entry is a task id of the task's own
 * repository (any plan) or `<repository>/<task id>`; it is stored as the full
 * key. A task cannot follow itself or close a cycle across plans and
 * repositories.
 */
function validateAfter(
  tasks: readonly StoredObject[],
  repository: string,
  taskKey: string,
  after: readonly string[],
  registered: ReadonlySet<string>,
): readonly string[] {
  const unique: string[] = [];
  for (const entry of after) {
    const key = dependencyKey(repository, entry);
    if (!unique.includes(key)) unique.push(key);
  }
  const known = new Set(tasks.map((object) => object.id));
  for (const key of unique) {
    if (key === taskKey) throw new DevError("after", "a task cannot follow itself");
    if (!known.has(key) || !registered.has(keyRepository(key))) throw new DevError("after", `no task "${dependencyLabel(repository, key)}"`);
  }

  const follows = new Map<string, readonly string[]>();
  for (const object of tasks) {
    const data = taskData(object.data);
    follows.set(
      object.id,
      data.after.map((entry) => dependencyKey(data.repository, entry)),
    );
  }
  follows.set(taskKey, unique);

  const visiting: string[] = [];
  const done = new Set<string>();
  const visit = (key: string): void => {
    if (done.has(key)) return;
    const at = visiting.indexOf(key);
    if (at >= 0) {
      const path = [...visiting.slice(at), key].map((id) =>
        dependencyLabel(repository, id),
      );
      throw new DevError("after", `cycle: ${path.join(" -> ")}`);
    }
    visiting.push(key);
    for (const next of follows.get(key) ?? []) visit(next);
    visiting.pop();
    done.add(key);
  };
  visit(taskKey);
  return unique;
}

export interface AddTaskOptions {
  readonly plan: string;
  readonly slug: string;
  readonly title: string;
  readonly brief?: string | undefined;
  readonly after?: readonly string[] | undefined;
  readonly area?: string | undefined;
  /** The tasks this follow-up collects; set only by the follow-up collection. */
  readonly followupOf?: readonly string[] | undefined;
  /** Set by the code in dev that proposes tasks on its own. */
  readonly openedBy?: "dev" | undefined;
  /** The flow this task starts with; unset inherits the plan's flow. */
  readonly flow?: string | undefined;
  /** The chat worktree name the task works in; checked by the caller. */
  readonly worktree?: string | undefined;
  /** The chat whose agent makes the task. */
  readonly originChat?: string | undefined;
}

export async function addTask(
  store: ObjectStore,
  options: AddTaskOptions,
): Promise<StoredObject> {
  const slug = validateSlug(options.slug);
  const title = validateTitle(options.title);
  const plan = await getPlan(store, options.plan);
  const planObject = planData(plan.data);
  if (planObject.status === "cancelled") {
    throw new DevError("plan", `plan "${idOfKey(plan.id)}" is cancelled`);
  }
  await devTestHooks.beforeLock?.("task-add");
  const names = await afterLockNames(
    store,
    planObject.repository,
    options.after ?? [],
  );
  return withRepoLocks(store, names, async () =>
    addTaskLocked(store, options, await repositoryOf(store, planObject.repository)),
  );
}

/** Adds the task; the caller holds the repository's lock. */
export async function addTaskLocked(
  store: ObjectStore,
  options: AddTaskOptions,
  repository: RepositoryData,
): Promise<StoredObject> {
  const slug = validateSlug(options.slug);
  const title = validateTitle(options.title);
  const currentPlan = await getPlan(store, options.plan);
  const current = planData(currentPlan.data);
  if (current.status === "cancelled") {
    throw new DevError(
      "plan",
      `plan "${idOfKey(currentPlan.id)}" is cancelled`,
    );
  }
  if (current.repository !== repository.name) {
    throw new DevError(
      "plan",
      `plan "${idOfKey(currentPlan.id)}" is not in repository "${repository.name}"`,
    );
  }
  assertCanCreateTask(repository.path);
  const id = await nextId(store, "task", repository.name, slug);
  const tasks = await allTasks(store);
  const after = validateAfter(
    tasks,
    repository.name,
    storeKey(repository.name, id),
    options.after ?? [],
    await registeredNames(store),
  );
  const brief = appendChange(options.brief ?? "", "created");
  const area =
    options.area === undefined ? undefined : validateArea(options.area);
  const data: TaskData = {
    repository: repository.name,
    plan: idOfKey(currentPlan.id),
    title,
    brief,
    after,
    ...(area === undefined ? {} : { area }),
    ...(options.followupOf === undefined ? {} : { followupOf: options.followupOf }),
    ...(options.openedBy === undefined ? {} : { openedBy: options.openedBy }),
    ...(options.flow === undefined ? {} : { flow: validateFlowSelection(options.flow) }),
    ...(options.worktree === undefined ? {} : { worktree: options.worktree }),
    ...(options.originChat === undefined ? {} : { originChat: options.originChat }),
    phase: "proposed",
    attempts: 0,
    run: null,
  };
  const written = await writeTask(
    store,
    storeKey(repository.name, id),
    data,
    "dev:task-add",
  );
  await refreshPlanCountsLocked(store, currentPlan.id);
  return written;
}

function requireEditable(task: TaskData): void {
  if (task.phase !== "proposed" && task.phase !== "ready") {
    throw new DevError(
      "phase",
      `task is ${task.phase}; only proposed or ready tasks can change`,
    );
  }
}

/** Replaces the brief body, keeping rework and the changes section. */
export async function editTaskBrief(
  store: ObjectStore,
  id: string,
  body: string,
): Promise<StoredObject> {
  const task = await getTask(store, id);
  const data = taskData(task.data);
  requireEditable(data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    requireEditable(latest);
    const next = editBrief(latest.brief, body);
    if (next === latest.brief) return current;
    return writeTask(
      store,
      id,
      { ...latest, brief: next },
      "dev:task-edit",
    );
  });
}

export interface UpdateTaskOptions {
  readonly title?: string | undefined;
  readonly after?: readonly string[] | undefined;
  /** A new area; the empty string clears it. */
  readonly area?: string | undefined;
  /** The flow before the task's first attempt. */
  readonly flow?: string | undefined;
}

/**
 * True while a task waits only because a task it follows was cancelled: its
 * dependencies are the cause, so changing them releases the wait.
 */
function waitsForCancelledDependency(
  data: TaskData,
  tasks: readonly StoredObject[],
): boolean {
  if (data.phase !== "waiting") return false;
  return data.after.some((dependency) =>
    tasks.some(
      (object) =>
        object.id === dependencyKey(data.repository, dependency) &&
        taskData(object.data).phase === "cancelled",
    ),
  );
}

export async function updateTask(
  store: ObjectStore,
  id: string,
  options: UpdateTaskOptions & { readonly runs?: DevRunControl | undefined },
): Promise<StoredObject> {
  if (
    options.title === undefined &&
    options.after === undefined &&
    options.area === undefined &&
    options.flow === undefined
  ) {
    throw new DevError(
      "update",
      "nothing to change; pass --title, --after, --area or --flow",
    );
  }
  const title =
    options.title === undefined ? undefined : validateTitle(options.title);
  const area =
    options.area === undefined ? undefined : validateArea(options.area);
  const flow =
    options.flow === undefined ? undefined : validateFlowSelection(options.flow);
  const initial = await getTask(store, id);
  const initialData = taskData(initial.data);
  const releasable = (data: TaskData, tasks: readonly StoredObject[]) =>
    options.after !== undefined && waitsForCancelledDependency(data, tasks);
  if (!releasable(initialData, await allTasks(store))) requireEditable(initialData);
  const lockNames = await afterLockNames(
    store,
    initialData.repository,
    options.after ?? [],
  );
  const updated = await withRepoLocks(store, lockNames, async () => {
    const current = await getTask(store, id);
    const tasks = await allTasks(store);
    const data = taskData(current.data);
    const releases = releasable(data, tasks);
    if (!releases) requireEditable(data);
    if (flow !== undefined && flow !== data.flow && (data.attempts > 0 || data.flowName !== undefined)) {
      throw new DevError(
        "--flow",
        "the task has already started an attempt on its flow; a task keeps its flow after its first attempt",
      );
    }
    const after =
      options.after === undefined
        ? data.after
        : validateAfter(
            tasks,
            data.repository,
            id,
            options.after,
            await registeredNames(store),
          );
    const lines: string[] = [];
    if (title !== undefined && title !== data.title) {
      lines.push(`title: ${title}`);
    }
    if (options.after !== undefined) {
      lines.push(
        after.length === 0 ? "after: none" : `after: ${after.join(", ")}`,
      );
    }
    const areaChanged = options.area !== undefined && area !== data.area;
    if (areaChanged) {
      lines.push(area === undefined ? "area: none" : `area: ${area}`);
    }
    if (flow !== undefined && flow !== data.flow) {
      lines.push(`flow: ${flow}`);
    }
    let brief = data.brief;
    for (const line of lines) brief = appendChange(brief, line);
    // A new area drops the old hold; the next tick decides it again.
    const {
      area: _area,
      areaHeldBy: _held,
      areaAhead: _ahead,
      dependencyHeld: _waits,
      dependencyHeldFor: _waitsFor,
      slotHeld: _slot,
      ...kept
    } = data;
    const nextArea = options.area === undefined ? data.area : area;
    const nextHeld = areaChanged ? undefined : data.areaHeldBy;
    const next: TaskData = {
      ...kept,
      ...(title === undefined ? {} : { title }),
      after,
      // The wait on a cancelled dependency ends: the task is ready again and
      // starts on a later tick like any ready task.
      ...(releases ? { phase: "ready" as const, run: null, claim: null } : {}),
      brief: releases ? appendChange(brief, "ready") : brief,
      ...(nextArea === undefined ? {} : { area: nextArea }),
      ...(flow === undefined ? {} : { flow }),
      ...(nextHeld === undefined ? {} : { areaHeldBy: nextHeld }),
      ...(nextHeld === undefined || data.areaAhead === undefined
        ? {}
        : { areaAhead: data.areaAhead }),
    };
    const object = await writeTask(store, id, next, "dev:task-update");
    if (releases) {
      await refreshPlanCountsLocked(store, storeKey(data.repository, data.plan));
    }
    return {
      object,
      released:
        releases && data.run !== null
          ? { run: data.run, flow: data.flowGraph }
          : null,
    };
  });
  if (updated.released !== null) await cancelRuns(options.runs, [updated.released]);
  return updated.object;
}

/**
 * Moves a task to `to` only while it is still in phase `from`, checked under
 * the repository lock; undefined when another pass already moved it, so only
 * the pass that moved it reports the change.
 */
export async function moveTaskPhase(
  store: ObjectStore,
  id: string,
  from: TaskPhase,
  to: TaskPhase,
  options: { readonly run?: string | null | undefined } = {},
): Promise<StoredObject | undefined> {
  return changeTaskPhase(store, id, from, to, options);
}

export async function changeTaskPhase(
  store: ObjectStore,
  id: string,
  from: TaskPhase | undefined,
  phase: TaskPhase,
  options: { readonly run?: string | null | undefined },
): Promise<StoredObject | undefined> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (from !== undefined && latest.phase !== from) return undefined;
    const run =
      options.run === undefined
        ? phase === "running" || phase === "review" || phase === "waiting"
          ? latest.run
          : null
        : options.run;
    const brief = appendChange(latest.brief, `phase: ${phase}`);
    const written = await writeTask(
      store,
      id,
      { ...latest, phase, run, brief },
      `dev:task-${phase}`,
    );
    await refreshPlanCountsLocked(store, storeKey(latest.repository, latest.plan));
    return written;
  });
}

/**
 * Marks a ready task as running before the kernel starts its flow, so the next
 * tick does not start it a second time. The claim carries a token that the
 * flow's steps check before writing the task, and the worktree step records
 * the run id when the child process reaches it. A manual start request stays
 * on the task so a crash before the run records itself does not lose it.
 */
export async function claimTaskStart(
  store: ObjectStore,
  id: string,
  options: {
    readonly checkArea?: boolean | undefined;
    readonly oldestPlanSlot?: boolean | undefined;
    /** The flow this start runs; its graph is kept on the task for recovery. */
    readonly flow?: { readonly name: string; readonly graph?: FlowDefinition | undefined } | undefined;
  } = {},
): Promise<TaskData | undefined> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.phase !== "ready") return undefined;
    // The area check and the claim are one decision under the repository
    // lock: whoever holds it reads the stored tasks, so two schedulers (two
    // ticks, or two processes) can never both start a task of one area.
    if (options.checkArea !== false && latest.area !== undefined) {
      const holder = await areaHolder(store, latest.repository, latest.area, id);
      if (holder !== undefined) return undefined;
    }
    const {
      areaHeldBy: _held,
      areaAhead: _ahead,
      dependencyHeld: _waits,
      dependencyHeldFor: _waitsFor,
      slotHeld: _slot,
      oldestPlanSlot: _oldest,
      ...rest
    } = latest;
    const next: TaskData = {
      ...rest,
      ...(options.oldestPlanSlot === true ? { oldestPlanSlot: true } : {}),
      // The recorded graph follows the flow the start uses: a built-in flow
      // records none, so a refused graph an older dev wrote is not kept.
      ...(options.flow === undefined
        ? {}
        : { flowName: options.flow.name, flowGraph: options.flow.graph }),
      phase: "running",
      run: null,
      brief: appendChange(latest.brief, "running"),
      claim: { token: crypto.randomUUID(), phase: "running" },
    };
    await writeTask(store, id, next, "dev:task-start");
    return next;
  });
}

/** The id of a running or reviewing task that holds the area, if any. */
export async function areaHolder(
  store: ObjectStore,
  repository: string,
  area: string,
  except: string,
): Promise<string | undefined> {
  for (const object of await allTasks(store)) {
    if (object.id === except) continue;
    const task = taskData(object.data);
    if (task.repository !== repository || task.area !== area) continue;
    if (task.phase === "running" || task.phase === "review") {
      return idOfKey(object.id);
    }
  }
  return undefined;
}

/**
 * Records which task holds a ready task's area, or clears the record, so a
 * list can say why the task is waiting. Writes only on a change.
 */
export async function setAreaHold(
  store: ObjectStore,
  id: string,
  holder: string | undefined,
  ahead = 0,
  known?: TaskData | undefined,
): Promise<boolean> {
  const same = (task: TaskData): boolean =>
    task.areaHeldBy === holder &&
    (holder === undefined || (task.areaAhead ?? 0) === ahead);
  const initial = known ?? taskData((await getTask(store, id)).data);
  if (same(initial)) return false;
  return withRepoLock(store, initial.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.phase !== "ready" || same(latest)) return false;
    const { areaHeldBy: _held, areaAhead: _ahead, ...rest } = latest;
    await writeTask(
      store,
      id,
      {
        ...rest,
        ...(holder === undefined ? {} : { areaHeldBy: holder }),
        ...(holder === undefined || ahead === 0 ? {} : { areaAhead: ahead }),
      },
      "dev:task-area-hold",
    );
    return true;
  });
}

/**
 * Records that a ready task waits for a task it follows, or clears the record,
 * so a row can say the task is blocked. Writes only on a change.
 */
export async function setDependencyHold(
  store: ObjectStore,
  id: string,
  held: boolean,
  waitingFor: readonly string[] = [],
  known?: TaskData | undefined,
): Promise<boolean> {
  const initial = known ?? taskData((await getTask(store, id)).data);
  const same = (left: readonly string[] | undefined) =>
    (left ?? []).join("\n") === waitingFor.join("\n");
  if (
    (initial.dependencyHeld === true) === held &&
    (!held || same(initial.dependencyHeldFor))
  ) {
    return false;
  }
  return withRepoLock(store, initial.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (
      latest.phase !== "ready" ||
      ((latest.dependencyHeld === true) === held &&
        (!held || same(latest.dependencyHeldFor)))
    ) {
      return false;
    }
    const { dependencyHeld: _waits, dependencyHeldFor: _for, ...rest } = latest;
    await writeTask(
      store,
      id,
      {
        ...rest,
        ...(held
          ? { dependencyHeld: true, dependencyHeldFor: [...waitingFor] }
          : {}),
      },
      "dev:task-dependency-hold",
    );
    return true;
  });
}

/**
 * Records why a ready task whose dependencies and area are free does not
 * start (a limit on running tasks, or a missing plugin), or clears the note.
 * Writes only on a change.
 */
export async function setSlotHold(
  store: ObjectStore,
  id: string,
  note: string | undefined,
  known?: TaskData | undefined,
  by?: "workers" | "pool" | "repository" | undefined,
): Promise<boolean> {
  const initial = known ?? taskData((await getTask(store, id)).data);
  if (initial.slotHeld === note && initial.slotHeldBy === (note === undefined ? undefined : by)) {
    return false;
  }
  return withRepoLock(store, initial.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.phase !== "ready") return false;
    if (latest.slotHeld === note && latest.slotHeldBy === (note === undefined ? undefined : by)) {
      return false;
    }
    const { slotHeld: _slot, slotHeldBy: _by, ...rest } = latest;
    await writeTask(
      store,
      id,
      {
        ...rest,
        ...(note === undefined ? {} : { slotHeld: note }),
        ...(note === undefined || by === undefined ? {} : { slotHeldBy: by }),
      },
      "dev:task-slot-hold",
    );
    return true;
  });
}

/**
 * Records which flow a row names and why a ready task cannot start for its
 * flow, or clears the record. Writes only on a change.
 */
export async function setFlowNote(
  store: ObjectStore,
  id: string,
  note: { readonly shown?: string | undefined; readonly held?: string | undefined },
  known?: TaskData | undefined,
): Promise<boolean> {
  const initial = known ?? taskData((await getTask(store, id)).data);
  const same = (data: TaskData) =>
    data.flowShown === note.shown && data.flowHeld === note.held;
  if (same(initial)) return false;
  return withRepoLock(store, initial.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (same(latest)) return false;
    const { flowShown: _shown, flowHeld: _held, ...rest } = latest;
    await writeTask(
      store,
      id,
      {
        ...rest,
        ...(note.shown === undefined ? {} : { flowShown: note.shown }),
        ...(note.held === undefined ? {} : { flowHeld: note.held }),
      },
      "dev:task-flow-note",
    );
    return true;
  });
}

/** Records when a plan last started a task, under the repository lock. */
export async function recordPlanStart(
  store: ObjectStore,
  id: string,
  at: number,
): Promise<void> {
  const initial = await getPlan(store, id);
  await withRepoLock(store, planData(initial.data).repository, async () => {
    const latest = await getPlan(store, id);
    await store.put(
      "plan",
      id,
      { ...planData(latest.data), lastStartedAt: at },
      "dev:plan-start",
    );
  });
}

/**
 * Drops the mark of the slot kept for the plan that went longest without a
 * start, from a task that is no longer running: the slot was free while it
 * waited, so a task that resumes to running does not hold it again.
 */
export async function clearOldestPlanSlot(
  store: ObjectStore,
  id: string,
): Promise<boolean> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  if (data.oldestPlanSlot !== true) return false;
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.oldestPlanSlot !== true) return false;
    if (latest.phase === "running" || latest.phase === "review") return false;
    const { oldestPlanSlot: _slot, ...rest } = latest;
    await writeTask(store, id, rest, "dev:task-slot-release");
    return true;
  });
}

/** Clears a task's dead run so a repair run can start it again. */
export async function reopenTask(
  store: ObjectStore,
  id: string,
): Promise<TaskData | undefined> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (
      latest.phase !== "waiting" &&
      latest.phase !== "running" &&
      latest.phase !== "review"
    ) {
      return undefined;
    }
    const next: TaskData = {
      ...latest,
      phase: "ready",
      run: null,
      claim: null,
      brief: appendChange(latest.brief, "ready"),
    };
    await writeTask(store, id, next, "dev:task-reopen");
    return next;
  });
}

/**
 * Gives back a claim whose start never became a run. A task that is `running`
 * with no run id has nothing to recover or cancel, so it returns to `ready`
 * with no claim and the next tick can start it again. A manual start request is
 * kept: the owner's start survives the crash that lost the run.
 */
export async function releaseTaskClaim(
  store: ObjectStore,
  id: string,
): Promise<TaskData | undefined> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (
      (latest.phase !== "running" && latest.phase !== "review") ||
      latest.run !== null
    ) {
      return undefined;
    }
    const next: TaskData = {
      ...latest,
      phase: "ready",
      claim: null,
      brief: appendChange(latest.brief, "ready"),
    };
    await writeTask(store, id, next, "dev:task-claim-released");
    return next;
  });
}

/**
 * Claims the right to print this attempt's integration result. The mark is
 * checked and written under the repository lock, so of two passes (in this
 * process or another one on the same store) only one gets the claim and
 * prints; the other gets `false`.
 */
export async function recordMergeReported(
  store: ObjectStore,
  id: string,
  attempt: number,
): Promise<boolean> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.mergeReportedAttempt === attempt) return false;
    await writeTask(
      store,
      id,
      { ...latest, mergeReportedAttempt: attempt },
      "dev:task-merge-reported",
    );
    return true;
  });
}

/**
 * Claims the right to say a plan finished, once. The plan and its tasks are
 * checked and the mark written under the repository lock; a second caller gets
 * `false`, and so does one whose plan gained an open task, or stopped being
 * confirmed, since it looked.
 */
export async function recordPlanFinishedReported(
  store: ObjectStore,
  id: string,
): Promise<boolean> {
  const initial = planData((await getPlan(store, id)).data);
  return withRepoLock(store, initial.repository, async () => {
    const current = await getPlan(store, id);
    const latest = planData(current.data);
    if (latest.status !== "confirmed" || latest.finishedReported === true) {
      return false;
    }
    if ((await tasksOfPlan(store, id)).some((object) => isOpenTask(taskData(object.data)))) {
      return false;
    }
    await store.put(
      "plan",
      id,
      { ...latest, finishedReported: true },
      "dev:plan-finished",
    );
    return true;
  });
}

/** Asks the scheduler to start this ready task on its next tick. */
export async function requestTaskStart(
  store: ObjectStore,
  id: string,
): Promise<StoredObject> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  const at = `task "${idOfKey(id)}"`;
  if (data.phase !== "ready") {
    throw new DevError(
      "phase",
      `${at} is ${data.phase}; only a ready task can be started`,
    );
  }
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    if (latest.phase !== "ready") {
      throw new DevError(
        "phase",
        `${at} is ${latest.phase}; only a ready task can be started`,
      );
    }
    if (latest.startRequested === true) return current;
    return writeTask(
      store,
      id,
      { ...latest, startRequested: true },
      "dev:task-start-request",
    );
  });
}

/** Records that the scheduler answered this attempt's review with `merge`. */
export async function recordAutoMerge(
  store: ObjectStore,
  id: string,
  attempt: number,
): Promise<StoredObject> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    return writeTask(
      store,
      id,
      { ...latest, autoMergeAttempt: attempt },
      "dev:task-auto-merge",
    );
  });
}

/**
 * Claims the next transition of a waiting task for one person action. The
 * action passes the version of the task it looked at; under the repository lock
 * the claim re-reads the task and writes `change` only when the task is still
 * waiting at that version. A concurrent merge, reject, rework, reverify or
 * cancel wrote first, and this call reports what happened and changes nothing.
 * It returns what was written and the data to put back if the answer fails.
 */
export async function claimWaitingTask(
  store: ObjectStore,
  id: string,
  seen: number,
  action: TaskActionName,
  change: (latest: TaskData) => TaskData,
): Promise<
  | { readonly claimed: StoredObject; readonly before: TaskData; readonly settled?: undefined }
  | { readonly settled: string }
> {
  const initial = await getTask(store, id);
  const data = taskData(initial.data);
  return withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    const latest = taskData(current.data);
    // Where the task is now: the table's line for this action. A result that
    // is already true (another merge won) succeeds with its line.
    const said = taskLine(action, latest, { id: idOfKey(id) });
    if (said?.kind === "done") return { settled: said.text };
    refuseTask(action, latest, id);
    if (current.version !== seen) {
      throw new DevRefusal(
        `${idOfKey(id)} changed since you looked; look again, then dev:${action}`,
      );
    }
    const claimed = await writeTask(
      store,
      id,
      change(latest),
      `dev:task-${action}`,
    );
    return { claimed, before: latest };
  });
}

/** Puts back a task a failed claim changed, unless something wrote it since. */
export async function releaseWaitingClaim(
  store: ObjectStore,
  id: string,
  claimed: StoredObject,
  before: TaskData,
): Promise<void> {
  const data = taskData(claimed.data);
  await withRepoLock(store, data.repository, async () => {
    const current = await getTask(store, id);
    if (current.version !== claimed.version) return;
    await writeTask(store, id, before, "dev:task-claim-released");
  });
}

export async function confirmPlan(
  store: ObjectStore,
  id: string,
): Promise<StoredObject> {
  const initial = await getPlan(store, id);
  return withRepoLock(store, planData(initial.data).repository, async () => {
    const plan = await getPlan(store, id);
    const data = planData(plan.data);
    if (refusePlan("confirm", data, id)) return plan;
    const tasks = await tasksOfPlan(store, id);
    if (tasks.length === 0) {
      refusePlan("confirm", { ...data, taskCount: 0 }, id);
    }
    for (const object of tasks) {
      const task = taskData(object.data);
      if (task.phase !== "proposed") continue;
      await writeTask(
        store,
        object.id,
        {
          ...task,
          phase: "ready",
          brief: appendChange(task.brief, "ready"),
        },
        "dev:task-ready",
      );
    }
    const next: PlanData = { ...data, status: "confirmed" };
    const written = await writePlan(store, id, next, "dev:plan-confirm");
    return (await refreshPlanCountsLocked(store, id)) ?? written;
  });
}

export async function confirmTask(
  store: ObjectStore,
  id: string,
): Promise<StoredObject> {
  const initial = await getTask(store, id);
  const initialData = taskData(initial.data);
  return withRepoLock(store, initialData.repository, async () => {
    const task = await getTask(store, id);
    const data = taskData(task.data);
    const plan = await getPlan(
      store,
      storeKey(data.repository, data.plan),
    );
    const settled = refuseTask("confirm", data, id, {
      id: data.plan,
      state: planState(planData(plan.data)),
    });
    if (settled) return task;
    const written = await writeTask(
      store,
      id,
      { ...data, phase: "ready", brief: appendChange(data.brief, "ready") },
      "dev:task-confirm",
    );
    await refreshPlanCountsLocked(store, plan.id);
    return written;
  });
}

/** A run to cancel, with the graph its task stored when it started one. */
interface RunToCancel {
  readonly run: string;
  readonly flow: FlowDefinition | undefined;
}

async function cancelRuns(
  control: DevRunControl | undefined,
  runs: readonly RunToCancel[],
): Promise<void> {
  for (const { run, flow } of runs) {
    if (flow === undefined) await control?.cancel(run);
    else await control?.cancel(run, flow);
  }
}

/** A task whose attempt put the main clone on the task's own branch (ADR 0039 D3). */
function holdsClone(task: TaskData): boolean {
  return task.attempt?.inPlace === true && isOpenTask(task);
}

/**
 * The id of an open task that holds a repository's main clone on its own
 * branch, or undefined when none does (ADR 0039 D3).
 */
export async function cloneHolder(
  store: ObjectStore,
  repositoryName: string,
): Promise<string | undefined> {
  for (const object of await allTasks(store)) {
    const task = taskData(object.data);
    if (task.repository === repositoryName && holdsClone(task)) return idOfKey(object.id);
  }
  return undefined;
}

/**
 * Switches the main clone back to the branch an ended branch-mode task started
 * on and keeps the task's branch (ADR 0039 D5). A clone that is not clean, or
 * that has moved, stays as it is and the returned note says so.
 */
function releaseClone(
  repositoryPath: string,
  key: string,
  task: TaskData,
): string | undefined {
  const attempt = task.attempt;
  if (attempt?.inPlace !== true) return undefined;
  const start = attempt.startBranch;
  if (typeof start !== "string" || start.length === 0) return undefined;
  const branch =
    typeof attempt.branch === "string" && attempt.branch.length > 0
      ? attempt.branch
      : `work/${idOfKey(key)}`;
  const back = switchBackToStart(repositoryPath, start, branch);
  return back.ok ? undefined : `${idOfKey(key)} kept its branch "${branch}": ${back.note}`;
}

/**
 * A branch-mode task's run works in the main clone itself, so it is stopped
 * before the clone is switched. Returns the runs it stopped.
 */
async function stopCloneRuns(
  control: DevRunControl | undefined,
  tasks: readonly StoredObject[],
): Promise<ReadonlySet<string>> {
  const runs: RunToCancel[] = [];
  for (const object of tasks) {
    const data = taskData(object.data);
    if (holdsClone(data) && data.run !== null) runs.push({ run: data.run, flow: data.flowGraph });
  }
  await cancelRuns(control, runs);
  return new Set(runs.map((entry) => entry.run));
}

interface CancelledTasks {
  readonly runs: readonly RunToCancel[];
  /** The tasks a batch had already pushed; they stay merged, not cancelled. */
  readonly merged: readonly string[];
  /** What the end of a branch-mode task left in the main clone when it could not switch back. */
  readonly notes: readonly string[];
}

async function cancelTasks(
  store: ObjectStore,
  tasks: readonly StoredObject[],
  home: string | undefined,
  repositoryPath: string,
  stopped: ReadonlySet<string> = new Set(),
): Promise<CancelledTasks> {
  const runs: RunToCancel[] = [];
  const merged: string[] = [];
  const notes: string[] = [];
  for (const object of tasks) {
    const data = taskData(object.data);
    if (!isOpenTask(data)) continue;
    if (home !== undefined) {
      const withdrawal = await withdrawIntegration(
        home,
        { name: data.repository, path: repositoryPath },
        idOfKey(object.id),
      );
      if (withdrawal.kind === "merged") {
        merged.push(object.id);
        continue;
      }
    }
    if (data.run !== null && !stopped.has(data.run)) {
      runs.push({ run: data.run, flow: data.flowGraph });
    }
    const note = releaseClone(repositoryPath, object.id, data);
    if (note !== undefined) notes.push(note);
    await writeTask(
      store,
      object.id,
      {
        ...data,
        phase: "cancelled",
        run: null,
        claim: null,
        brief: appendChange(data.brief, "cancelled", note),
      },
      "dev:task-cancel",
    );
  }
  return { runs, merged, notes };
}

export interface CancelOptions {
  readonly runs?: DevRunControl | undefined;
  /**
   * The operad home, where the integration queue lives. Without it a cancel
   * does not look at the queue: only the action, which knows the home, passes it.
   */
  readonly home?: string | undefined;
}

export interface CancelledTask {
  readonly task: StoredObject;
  readonly runs: readonly RunToCancel[];
  /** Set when a batch pushed the task first: it stays merged and is not cancelled. */
  readonly alreadyMerged?: string | undefined;
  /** Set when a branch-mode task's end could not switch the main clone back. */
  readonly note?: string | undefined;
}

export async function cancelPlan(
  store: ObjectStore,
  id: string,
  options: CancelOptions = {},
): Promise<{
  readonly plan: StoredObject;
  readonly runs: readonly RunToCancel[];
  readonly merged: readonly string[];
  readonly notes: readonly string[];
}> {
  const initial = await getPlan(store, id);
  const initialData = planData(initial.data);
  const { home } = options;
  const stopped = await stopCloneRuns(options.runs, await tasksOfPlan(store, id));
  const cancelled = await withRepoLock(
    store,
    initialData.repository,
    async (fresh) => {
      const plan = await getPlan(store, id);
      const data = planData(plan.data);
      if (refusePlan("cancel", data, id)) return { plan, runs: [], merged: [], notes: [] };
      const tasks = await tasksOfPlan(store, id);
      const { runs, merged, notes } = await cancelTasks(store, tasks, home, fresh.path, stopped);
      const next: PlanData = { ...data, status: "cancelled" };
      const written = await writePlan(store, id, next, "dev:plan-cancel");
      await refreshPlanCountsLocked(store, id);
      return { plan: written, runs, merged, notes };
    },
  );
  await cancelRuns(options.runs, cancelled.runs);
  return cancelled;
}

export async function cancelTask(
  store: ObjectStore,
  id: string,
  options: CancelOptions = {},
): Promise<CancelledTask> {
  const initial = await getTask(store, id);
  const initialData = taskData(initial.data);
  const { home } = options;
  const stopped = await stopCloneRuns(options.runs, [initial]);
  const cancelled = await withRepoLock(
    store,
    initialData.repository,
    async (fresh) => {
      const task = await getTask(store, id);
      const data = taskData(task.data);
      if (refuseTask("cancel", data, id)) {
        return { task, runs: [], merged: data.phase === "merged", note: undefined };
      }
      if (home !== undefined) {
        const withdrawal = await withdrawIntegration(
          home,
          { name: data.repository, path: fresh.path },
          idOfKey(id),
        );
        if (withdrawal.kind === "merged") {
          return { task, runs: [], merged: true, note: undefined };
        }
      }
      const runs: readonly RunToCancel[] =
        data.run === null || stopped.has(data.run)
          ? []
          : [{ run: data.run, flow: data.flowGraph }];
      const note = releaseClone(fresh.path, id, data);
      const written = await writeTask(
        store,
        id,
        {
          ...data,
          phase: "cancelled",
          run: null,
          claim: null,
          brief: appendChange(data.brief, "cancelled", note),
        },
        "dev:task-cancel",
      );
      await refreshPlanCountsLocked(store, storeKey(data.repository, data.plan));
      return { task: written, runs, merged: false, note };
    },
  );
  await cancelRuns(options.runs, cancelled.runs);
  return {
    task: cancelled.task,
    runs: cancelled.runs,
    ...(cancelled.merged
      ? { alreadyMerged: `${idOfKey(id)} was merged; nothing can be cancelled` }
      : {}),
    ...(cancelled.note === undefined ? {} : { note: cancelled.note }),
  };
}

/**
 * Stops a task for a while: its run is cancelled as `cancel` cancels it, but
 * the task keeps its branch, worktree, commits, attempt count and place. It
 * holds no concurrency slot and the scheduler does not start it.
 */
export async function pauseTask(
  store: ObjectStore,
  id: string,
  options: CancelOptions = {},
): Promise<{ readonly task: StoredObject; readonly runs: readonly RunToCancel[] }> {
  const initial = await getTask(store, id);
  const initialData = taskData(initial.data);
  const paused = await withRepoLock(store, initialData.repository, async () => {
    const task = await getTask(store, id);
    const data = taskData(task.data);
    if (refuseTask("pause", data, id)) return { task, runs: [] };
    const runs: readonly RunToCancel[] =
        data.run === null ? [] : [{ run: data.run, flow: data.flowGraph }];
    const {
      areaHeldBy: _area,
      dependencyHeld: _waits,
      dependencyHeldFor: _waitsFor,
      slotHeld: _slot,
      ...rest
    } = data;
    const written = await writeTask(
      store,
      id,
      {
        ...rest,
        phase: "paused",
        run: null,
        claim: null,
        startRequested: false,
        brief: appendChange(data.brief, "paused"),
      },
      "dev:task-pause",
    );
    await refreshPlanCountsLocked(store, storeKey(data.repository, data.plan));
    return { task: written, runs };
  });
  await cancelRuns(options.runs, paused.runs);
  return paused;
}

/** Returns a paused task to ready; its next start continues from its branch. */
export async function resumeTask(
  store: ObjectStore,
  id: string,
): Promise<StoredObject> {
  const initial = await getTask(store, id);
  const initialData = taskData(initial.data);
  return withRepoLock(store, initialData.repository, async () => {
    const task = await getTask(store, id);
    const data = taskData(task.data);
    if (refuseTask("resume", data, id)) return task;
    const written = await writeTask(
      store,
      id,
      { ...data, phase: "ready", brief: appendChange(data.brief, "ready") },
      "dev:task-resume",
    );
    await refreshPlanCountsLocked(store, storeKey(data.repository, data.plan));
    return written;
  });
}

export async function setAuto(
  store: ObjectStore,
  id: string,
  auto: AutoMode,
): Promise<StoredObject> {
  const initial = await getPlan(store, id);
  const data = planData(initial.data);
  refusePlan("auto", data, id);
  return withRepoLock(store, data.repository, async () => {
    const plan = await getPlan(store, id);
    const fresh = planData(plan.data);
    refusePlan("auto", fresh, id);
    return writePlan(
      store,
      id,
      { ...fresh, auto },
      `dev:plan-auto-${auto}`,
    );
  });
}

export async function setPriority(
  store: ObjectStore,
  id: string,
  priority: Priority,
): Promise<StoredObject> {
  if (!PRIORITIES.includes(priority)) {
    throw new DevError("priority", `unknown priority "${priority}"`);
  }
  const initial = await getPlan(store, id);
  const data = planData(initial.data);
  refusePlan("priority", data, id);
  return withRepoLock(store, data.repository, async () => {
    const plan = await getPlan(store, id);
    const fresh = planData(plan.data);
    refusePlan("priority", fresh, id);
    return writePlan(
      store,
      id,
      { ...fresh, priority },
      `dev:plan-priority-${priority}`,
    );
  });
}

export async function setConcurrency(
  store: ObjectStore,
  id: string,
  count: number,
): Promise<StoredObject> {
  const concurrency = validatePlanConcurrency(count);
  const initial = await getPlan(store, id);
  const data = planData(initial.data);
  refusePlan("concurrency", data, id);
  return withRepoLock(store, data.repository, async () => {
    const plan = await getPlan(store, id);
    const fresh = planData(plan.data);
    refusePlan("concurrency", fresh, id);
    return writePlan(
      store,
      id,
      { ...fresh, concurrency },
      `dev:plan-concurrency-${concurrency}`,
    );
  });
}
