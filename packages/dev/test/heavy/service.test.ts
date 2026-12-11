import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { realGitFinderHost } from "@operad-io/engine/platform";
import { addPlan, addRepository, addTask, cancelPlan, cancelTask, confirmPlan, confirmTask, devTestHooks, editTaskBrief, findRepository, getPlan, getTask, listRepositories, removeRepository, resolveDevKey, resolveObjectRepository, resolveRepository, setAuto, setPriority, updateTask } from "../../src/service.ts";
import { idOfKey, briefBody, listAll, repositoryData, storeKey, taskData, type RepositoryData } from "../../src/model.ts";
import { cleanupTempRoots, guardLockHandles, makeGitRepository, storeAt, tempRoot, setTaskPhase, addRework, changesBody } from "../support.ts";
import { gitOrThrow, silentGit } from "../git-support.ts";
import { DEV_SETTINGS_SCHEMA, readDevSettings } from "../../src/settings.ts";

afterAll(cleanupTempRoots);
guardLockHandles();

async function setup(): Promise<{
  readonly root: string;
  readonly repositoryPath: string;
  readonly repository: RepositoryData;
  readonly store: ReturnType<typeof storeAt>;
}> {
  const root = await tempRoot();
  const repositoryPath = await makeGitRepository(root);
  const store = storeAt(root);
  const repository = await addRepository(store, { path: repositoryPath });
  return { root, repositoryPath, repository, store };
}

describe("dev repositories", () => {
  test("add writes settings and excludes, list reads it, remove refuses open tasks", async () => {
    const { repositoryPath, repository, store } = await setup();
    expect(repository.name).toBe("repository");
    expect(repository.path).toBe(repositoryPath);
    const settings = JSON.parse(
      readFileSync(join(repositoryPath, ".operad", "dev.json"), "utf8"),
    ) as { name: string; $schema?: string };
    expect(settings.name).toBe("repository");
    expect(settings.$schema).toBe(DEV_SETTINGS_SCHEMA);
    const exclude = readFileSync(
      join(repositoryPath, ".git", "info", "exclude"),
      "utf8",
    );
    expect(exclude).toContain(".operad-worktrees/");
    expect(exclude).toContain(".radian-sandbox/");

    expect((await listRepositories(store)).map((item) => item.name)).toEqual([
      "repository",
    ]);
    expect((await findRepository(store, "repository"))?.id).toBe("repository");

    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
      request: "do it",
    });
    await addTask(store, {
      plan: plan.id,
      slug: "one",
      title: "One",
      brief: "Body",
    });
    await expect(removeRepository(store, "repository")).rejects.toThrow(
      /open task/,
    );

    const [task] = await listAll(store, "task");
    if (task === undefined) throw new Error("missing task");
    await setTaskPhase(store, task.id, "merged");
    await removeRepository(store, "repository");
    expect(await listRepositories(store)).toHaveLength(0);
  });

  test("a folder with no git is added as it is, working in place with no remote", async () => {
    const { root, store } = await setup();
    const plain = join(root, "plain");
    Bun.spawnSync({ cmd: ["mkdir", "-p", plain] });
    const data = await addRepository(store, { path: plain });
    expect(data.name).toBe("plain");
    expect(await findRepository(store, "plain")).toBeDefined();
    const written = JSON.parse(readFileSync(join(plain, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
    expect(written.workIn).toBe("branch");
    expect("remote" in written).toBe(false);
    // Nothing made it a repository.
    expect(existsSync(join(plain, ".git"))).toBe(false);
  });

  test("with no git program a folder is added too, and git is not run", async () => {
    const { root, store } = await setup();
    const repo = join(root, "no-program");
    Bun.spawnSync({ cmd: ["git", "init", "-q", repo] });
    await addRepository(store, {
      path: repo,
      finder: { ...realGitFinderHost(), platform: "linux", env: { PATH: "" }, which: () => null },
    });
    const written = JSON.parse(readFileSync(join(repo, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
    expect(written.workIn).toBe("branch");
    expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8")).not.toContain(".operad-worktrees/");
  });

  test("a subfolder of a repository is refused, naming the root", async () => {
    const { root, store } = await setup();
    const top = join(root, "top");
    Bun.spawnSync({ cmd: ["git", "init", "-q", top] });
    const sub = join(top, "sub");
    Bun.spawnSync({ cmd: ["mkdir", "-p", sub] });
    await expect(addRepository(store, { path: sub })).rejects.toThrow(
      new RegExp(`inside the git repository at "[^"]*top"; add "[^"]*top" instead`),
    );
    expect(await findRepository(store, "sub")).toBeUndefined();
    expect(existsSync(join(sub, ".operad", "dev.json"))).toBe(false);
  });

  test("a work tree with no remote is added, and its settings name no remote", async () => {
    const { root, store } = await setup();
    const noRemote = join(root, "no-remote");
    Bun.spawnSync({ cmd: ["git", "init", "-q", noRemote] });
    await addRepository(store, { path: noRemote });
    expect(await findRepository(store, "no-remote")).toBeDefined();
    const written = JSON.parse(readFileSync(join(noRemote, ".operad", "dev.json"), "utf8")) as Record<string, unknown>;
    expect("remote" in written).toBe(false);
    expect((await readDevSettings(noRemote)).remote).toBeUndefined();
  });

  test("a remote-named setting is not a remote", async () => {
    const { root, store } = await setup();
    const path = join(root, "push-default");
    Bun.spawnSync({ cmd: ["git", "init", "-q", path] });
    // `remote.pushDefault` belongs to the `remote` section but names no remote:
    // the fallback must not take it for one.
    gitOrThrow(path, ["config", "remote.pushDefault", "origin"]);
    await addRepository(store, { path });
    expect((await readDevSettings(path)).remote).toBeUndefined();
  });

  test("the current directory selects its repository, or --repo names one", async () => {
    const { repositoryPath, repository, store } = await setup();
    const found = await resolveRepository(store, {
      cwd: join(repositoryPath, "src"),
    });
    expect(found.name).toBe(repository.name);
    expect((await resolveRepository(store, { name: "repository" })).path).toBe(
      repositoryPath,
    );
    await expect(
      resolveRepository(store, { cwd: "/" }),
    ).rejects.toThrow(/--repo/);
  });

  test("add is idempotent for the exclude lines", async () => {
    const { repositoryPath, store } = await setup();
    await removeRepository(store, "repository");
    await addRepository(store, { path: repositoryPath });
    const exclude = readFileSync(
      join(repositoryPath, ".git", "info", "exclude"),
      "utf8",
    );
    expect(exclude.match(/\.operad-worktrees\//g)).toHaveLength(1);
    expect(exclude.match(/\.radian-sandbox\//g)).toHaveLength(1);
  });

  test("add, remove, add again under the same name at another path keeps plans and tasks and uses the new path", async () => {
    const root = await tempRoot();
    const oldPath = await makeGitRepository(root, "old");
    const newPath = await makeGitRepository(root, "new");
    const store = storeAt(root);
    const repository = await addRepository(store, {
      path: oldPath,
      name: "moving",
    });
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const task = await addTask(store, {
      plan: plan.id,
      slug: "one",
      title: "One",
    });
    await setTaskPhase(store, task.id, "merged");
    const before = await findRepository(store, "moving", { includeRemoved: true });
    if (before === undefined) throw new Error("the repository disappeared");
    const counters = repositoryData(before.data);
    expect(counters.openPlans).toBe(1);
    expect(counters.openTasks).toBe(0);

    await removeRepository(store, "moving");
    const again = await addRepository(store, { path: newPath, name: "moving" });
    expect(again).toMatchObject({
      name: "moving",
      path: newPath,
      removed: false,
      openPlans: counters.openPlans,
      openTasks: counters.openTasks,
      activeTasks: counters.activeTasks,
    });
    expect((await resolveRepository(store, { name: "moving" })).path).toBe(
      newPath,
    );
    expect(
      (await findRepository(store, "moving", { includeRemoved: true }))?.data.path,
    ).toBe(newPath);
    expect((await getPlan(store, plan.id)).data.title).toBe("Work");
    expect((await getTask(store, task.id)).data.title).toBe("One");
    expect((await listAll(store, "plan")).map((object) => object.id)).toEqual([
      plan.id,
    ]);
    expect((await listAll(store, "task")).map((object) => object.id)).toEqual([
      task.id,
    ]);
    const settings = JSON.parse(
      readFileSync(join(newPath, ".operad", "dev.json"), "utf8"),
    ) as { name: string };
    expect(settings.name).toBe("moving");
    expect(
      readFileSync(join(newPath, ".git", "info", "exclude"), "utf8"),
    ).toContain(".operad-worktrees/");
  });

  test("add again under the name of an active repository is refused", async () => {
    const root = await tempRoot();
    const firstPath = await makeGitRepository(root, "first");
    const secondPath = await makeGitRepository(root, "second");
    const store = storeAt(root);
    await addRepository(store, { path: firstPath, name: "active" });

    await expect(
      addRepository(store, { path: secondPath, name: "active" }),
    ).rejects.toThrow(`repository "active" is already registered at "${firstPath}"`);
    expect((await resolveRepository(store, { name: "active" })).path).toBe(
      firstPath,
    );
    expect(existsSync(join(secondPath, ".operad", "dev.json"))).toBe(false);
  });

  test("add at a path registered under another active name is refused", async () => {
    const root = await tempRoot();
    const path = await makeGitRepository(root, "shared");
    const store = storeAt(root);
    await addRepository(store, { path, name: "first" });

    await expect(
      addRepository(store, { path, name: "second" }),
    ).rejects.toThrow(`"${path}" is already registered as "first"`);
    expect(await findRepository(store, "second")).toBeUndefined();
  });
});

describe("dev plans and tasks", () => {
  test("validation errors name the field", async () => {
    const { repository, store } = await setup();
    await expect(
      addPlan(store, { repository, slug: "Bad Slug", title: "Bad" }),
    ).rejects.toThrow(/^slug:/);
    await expect(
      addTask(store, { plan: "P-9999-nope", slug: "one", title: "One" }),
    ).rejects.toThrow(/^plan:/);
    const empty = await addPlan(store, { repository, slug: "empty", title: "Empty" });
    await expect(confirmPlan(store, empty.id)).rejects.toThrow(/^P-\d+-empty is a draft with no tasks/);
  });

  test("a plan starts as a draft with the defaults", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "storage",
      title: "Storage",
      request: "write it",
    });
    expect(idOfKey(plan.id)).toBe("P-0001-storage");
    expect(plan.data).toMatchObject({
      repository: "repository",
      title: "Storage",
      request: "write it",
      status: "draft",
      auto: "run",
      priority: "P3",
      concurrency: 1,
      taskCount: 0,
      mergedCount: 0,
    });
    expect(
      idOfKey(
        (
          await addPlan(store, {
            repository,
            slug: "storage",
            title: "Second",
          })
        ).id,
      ),
    ).toBe("P-0002-storage");
  });

  test("confirming a plan readies its proposed tasks; an empty plan is refused", async () => {
    const { repository, store } = await setup();
    const empty = await addPlan(store, {
      repository,
      slug: "empty",
      title: "Empty",
    });
    await expect(confirmPlan(store, empty.id)).rejects.toMatchObject({
      message: `${idOfKey(empty.id)} is a draft with no tasks; dev:confirm works once it has a task`,
    });

    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const first = await addTask(store, {
      plan: plan.id,
      slug: "first",
      title: "First",
    });
    const second = await addTask(store, {
      plan: plan.id,
      slug: "second",
      title: "Second",
    });
    expect(taskData(first.data).phase).toBe("proposed");
    await confirmPlan(store, plan.id);
    expect(taskData((await getPlan(store, plan.id)).data).status).toBe(
      "confirmed",
    );
    expect(taskData((await getTask(store, first.id)).data).phase).toBe("ready");
    expect(taskData((await getTask(store, second.id)).data).phase).toBe("ready");
    // A result that is already true succeeds and writes nothing (a race's loser).
    const planVersion = (await getPlan(store, plan.id)).version;
    await confirmPlan(store, plan.id);
    expect((await getPlan(store, plan.id)).version).toBe(planVersion);
  });

  test("a task added to a confirmed plan waits for its own confirm", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await confirmPlan(store, plan.id);
    const late = await addTask(store, {
      plan: plan.id,
      slug: "late",
      title: "Late",
    });
    expect(taskData(late.data).phase).toBe("proposed");
    await confirmTask(store, late.id);
    expect(taskData((await getTask(store, late.id)).data).phase).toBe("ready");
    const taskVersion = (await getTask(store, late.id)).version;
    await confirmTask(store, late.id);
    expect((await getTask(store, late.id)).version).toBe(taskVersion);
    // Two cancels at once: the second finds the result true and succeeds.
    await cancelTask(store, late.id);
    const cancelledVersion = (await getTask(store, late.id)).version;
    expect((await cancelTask(store, late.id)).runs).toEqual([]);
    expect((await getTask(store, late.id)).version).toBe(cancelledVersion);
  });

  test("after is checked for existence and cycles", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const other = await addPlan(store, {
      repository,
      slug: "other",
      title: "Other",
    });
    const external = await addTask(store, {
      plan: other.id,
      slug: "external",
      title: "External",
    });
    await setTaskPhase(store, external.id, "merged");
    const first = await addTask(store, {
      plan: plan.id,
      slug: "first",
      title: "First",
      after: [idOfKey(external.id)],
    });
    const second = await addTask(store, {
      plan: plan.id,
      slug: "second",
      title: "Second",
      after: [idOfKey(first.id)],
    });
    await expect(
      updateTask(store, first.id, { after: [idOfKey(second.id)] }),
    ).rejects.toThrow(/cycle/);
    expect(taskData((await getTask(store, first.id)).data).after).toEqual([
      external.id,
    ]);
  });

  test("a task's brief keeps the body while rework and changes grow", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const task = await addTask(store, {
      plan: plan.id,
      slug: "one",
      title: "One",
      brief: "Original body",
    });
    expect(taskData(task.data).brief).toMatch(/## Changes\n- \[[^\]]+\] created/);
    expect(briefBody(taskData(task.data).brief)).toBe("Original body");
    await addRework(store, task.id, "review", "Please fix it");
    const withRework = taskData((await getTask(store, task.id)).data);
    expect(withRework.brief).toContain("## Rework 1 (review)\n\nPlease fix it");
    expect(briefBody(withRework.brief)).toBe("Original body");
    await editTaskBrief(store, task.id, "New body");
    const edited = taskData((await getTask(store, task.id)).data);
    expect(briefBody(edited.brief)).toBe("New body");
    expect(edited.brief).toContain("## Rework 1 (review)");
    expect(changesBody(edited.brief)).toContain("] rework 1 — review: Please fix it");
    expect(changesBody(edited.brief)).toContain("] brief edited");
  });

  test("edit and update refuse a task after it started", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await updateTask(store, task.id, { title: "Changed" });
    expect(taskData((await getTask(store, task.id)).data).title).toBe("Changed");
    await setTaskPhase(store, task.id, "running", { run: "run-1" });
    await expect(editTaskBrief(store, task.id, "new")).rejects.toThrow(
      /only proposed or ready/,
    );
    await expect(
      updateTask(store, task.id, { title: "Again" }),
    ).rejects.toThrow(/only proposed or ready/);
  });

  test("auto and priority follow their bounds", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    await setAuto(store, plan.id, "run");
    expect((await getPlan(store, plan.id)).data.auto).toBe("run");
    await setPriority(store, plan.id, "P0");
    expect((await getPlan(store, plan.id)).data.priority).toBe("P0");
  });

  test("cancelling a plan cancels a running task and asks the kernel to cancel its run", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "running", { run: "run-7" });
    const cancelled: string[] = [];
    await cancelPlan(store, plan.id, {
      runs: {
        cancel(runId) {
          cancelled.push(runId);
        },
      },
    });
    expect(cancelled).toEqual(["run-7"]);
    const after = taskData((await getTask(store, task.id)).data);
    expect(after.phase).toBe("cancelled");
    expect(after.run).toBeNull();
    expect((await getPlan(store, plan.id)).data.status).toBe("cancelled");
  });

  test("cancelling one task asks for its run too", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });
    await setTaskPhase(store, task.id, "waiting", { run: "run-8" });
    const cancelled: string[] = [];
    await cancelTask(store, task.id, {
      runs: { cancel: (runId) => void cancelled.push(runId) },
    });
    expect(cancelled).toEqual(["run-8"]);
    expect(taskData((await getTask(store, task.id)).data).phase).toBe(
      "cancelled",
    );
  });

  test("two task adds at once get distinct ids and lose nothing", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const [first, second] = await Promise.all([
      addTask(store, { plan: plan.id, slug: "same", title: "First" }),
      addTask(store, { plan: plan.id, slug: "same", title: "Second" }),
    ]);
    expect(new Set([first.id, second.id]).size).toBe(2);
    const tasks = await listAll(store, "task");
    expect(tasks).toHaveLength(2);
    expect((await getPlan(store, plan.id)).data.taskCount).toBe(2);
  });
});

describe("dev per-repository ids", () => {
  test("two repositories may both hold T-0001-work under different keys", async () => {
    const root = await tempRoot();
    const firstPath = await makeGitRepository(root, "one");
    const secondPath = await makeGitRepository(root, "two");
    const store = storeAt(root);
    const first = await addRepository(store, { path: firstPath });
    const second = await addRepository(store, { path: secondPath });
    const firstPlan = await addPlan(store, {
      repository: first,
      slug: "work",
      title: "One",
    });
    const secondPlan = await addPlan(store, {
      repository: second,
      slug: "work",
      title: "Two",
    });
    const firstTask = await addTask(store, {
      plan: firstPlan.id,
      slug: "work",
      title: "First",
    });
    const secondTask = await addTask(store, {
      plan: secondPlan.id,
      slug: "work",
      title: "Second",
    });

    expect(idOfKey(firstTask.id)).toBe("T-0001-work");
    expect(idOfKey(secondTask.id)).toBe("T-0001-work");
    expect(firstTask.id).toBe(storeKey("one", "T-0001-work"));
    expect(secondTask.id).toBe(storeKey("two", "T-0001-work"));
    expect((await getTask(store, firstTask.id)).data.title).toBe("First");
    expect((await getTask(store, secondTask.id)).data.title).toBe("Second");
  });

  test("ids count up across different slugs in one repository", async () => {
    const { repository, store } = await setup();
    const alpha = await addPlan(store, {
      repository,
      slug: "alpha",
      title: "Alpha",
    });
    const beta = await addPlan(store, {
      repository,
      slug: "beta",
      title: "Beta",
    });
    expect(idOfKey(alpha.id)).toBe("P-0001-alpha");
    expect(idOfKey(beta.id)).toBe("P-0002-beta");

    const first = await addTask(store, {
      plan: beta.id,
      slug: "one",
      title: "One",
    });
    const second = await addTask(store, {
      plan: beta.id,
      slug: "two",
      title: "Two",
    });
    expect(idOfKey(first.id)).toBe("T-0001-one");
    expect(idOfKey(second.id)).toBe("T-0002-two");
  });

  test("a short id names the one object with that number", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });

    expect(
      (await resolveObjectRepository(store, "plan", "P-0001", { name: repository.name })).id,
    ).toBe(idOfKey(plan.id));
    expect(
      (await resolveObjectRepository(store, "task", "T-0001", { name: repository.name })).id,
    ).toBe(idOfKey(task.id));
  });

  test("a short id qualified by its repository names the same object", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, { repository, slug: "work", title: "Work" });
    const task = await addTask(store, { plan: plan.id, slug: "one", title: "One" });

    expect(await resolveDevKey(store, "task", `${repository.name}/T-0001`, repository.path)).toBe(
      task.id,
    );
    expect(await resolveDevKey(store, "plan", `${repository.name}/P-0001`, repository.path)).toBe(
      plan.id,
    );
  });

  test("new ids count past old ids in either form", async () => {
    const { repository, store } = await setup();
    store.put(
      "plan",
      storeKey("repository", "PL0003-x"),
      {
        repository: "repository",
        title: "Old plan",
        request: "old request",
        status: "confirmed",
        auto: "off",
        priority: "P3",
        concurrency: 1,
        taskCount: 0,
        mergedCount: 0,
        cancelledCount: 0,
      },
      "seed",
    );
    store.put(
      "task",
      storeKey("repository", "TK0007-y"),
      {
        repository: "repository",
        plan: "PL0003-x",
        title: "Old task",
        brief: "Old brief",
        after: [],
        phase: "merged",
        attempts: 1,
        run: null,
      },
      "seed",
    );

    const plan = await addPlan(store, {
      repository,
      slug: "new",
      title: "New plan",
    });
    expect(idOfKey(plan.id)).toBe("P-0004-new");
    const task = await addTask(store, {
      plan: plan.id,
      slug: "new",
      title: "New task",
    });
    expect(idOfKey(task.id)).toBe("T-0008-new");
  });

  test("after accepts an old id and a new id, exactly", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    const planId = idOfKey(plan.id);
    store.put(
      "task",
      storeKey("repository", "TK0001-old"),
      {
        repository: "repository",
        plan: planId,
        title: "Old task",
        brief: "Old brief",
        after: [],
        phase: "merged",
        attempts: 1,
        run: null,
      },
      "seed",
    );
    const newer = await addTask(store, {
      plan: plan.id,
      slug: "newer",
      title: "Newer task",
    });
    expect(idOfKey(newer.id)).toBe("T-0002-newer");

    const afterOld = await addTask(store, {
      plan: plan.id,
      slug: "after-old",
      title: "After old",
      after: ["TK0001-old"],
    });
    expect(taskData(afterOld.data).after).toEqual(["repository/TK0001-old"]);

    const afterNew = await addTask(store, {
      plan: plan.id,
      slug: "after-new",
      title: "After new",
      after: [idOfKey(newer.id)],
    });
    expect(taskData(afterNew.data).after).toEqual([newer.id]);

    await expect(
      addTask(store, {
        plan: plan.id,
        slug: "fuzzy",
        title: "Fuzzy",
        after: ["T-0001-old"],
      }),
    ).rejects.toThrow(/no task "T-0001-old"/);
  });
});

/** A `git` first on PATH that refuses `rev-parse --show-toplevel` as git does for a repository owned by someone else. */
function refusingGit(root: string): { restore(): void } {
  const real = Bun.which("git");
  if (real === undefined) throw new Error("git is not on PATH");
  const bin = join(root, `refusing-git-${Math.random().toString(36).slice(2)}`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      'case "$*" in *"rev-parse --show-toplevel"*)',
      "  echo 'fatal: detected dubious ownership in repository at /somewhere' >&2",
      "  exit 128;;",
      "esac",
      `exec '${real}' "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git"), 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previous ?? ""}`;
  return {
    restore() {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    },
  };
}

describe("git that succeeds without printing", () => {
  test("repo add runs a query again when git exits 0 and prints nothing", async () => {
    const root = await tempRoot();
    const path = await makeGitRepository(root, "quiet");
    const store = storeAt(root);
    const stub = silentGit(root, "rev-parse --show-toplevel", 2);
    try {
      const repository = await addRepository(store, { path });
      expect(repository.name).toBe("quiet");
      expect(stub.calls()).toBe(3);
    } finally {
      stub.restore();
    }
  });

  test("repo add still refuses when git never prints", async () => {
    const root = await tempRoot();
    const path = await makeGitRepository(root, "mute");
    const store = storeAt(root);
    const stub = silentGit(root, "rev-parse --show-toplevel", 100);
    try {
      await expect(addRepository(store, { path })).rejects.toThrow(
        /is not a git work tree: .*output was empty/,
      );
      expect(stub.calls()).toBe(5);
      expect(await findRepository(store, "mute")).toBeUndefined();
      expect(existsSync(join(path, ".operad", "dev.json"))).toBe(false);
    } finally {
      stub.restore();
    }
  });

  test("a repository git refuses (dubious ownership) is refused with git's message, not added as a folder", async () => {
    const root = await tempRoot();
    const path = await makeGitRepository(root, "dubious");
    const store = storeAt(root);
    const stub = refusingGit(root);
    try {
      await expect(addRepository(store, { path })).rejects.toThrow(
        /is not a git work tree: fatal: detected dubious ownership in repository/,
      );
      expect(await findRepository(store, "dubious")).toBeUndefined();
      expect(existsSync(join(path, ".operad", "dev.json"))).toBe(false);
    } finally {
      stub.restore();
    }
  });

  test("git's message in another language is still read as no repository", async () => {
    const root = await tempRoot();
    const plain = join(root, "plain-lang");
    mkdirSync(plain);
    const store = storeAt(root);
    const previous = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
    process.env.LANG = "de_DE.UTF-8";
    process.env.LC_ALL = "de_DE.UTF-8";
    process.env.LANGUAGE = "de";
    try {
      await addRepository(store, { path: plain });
      expect(await findRepository(store, "plain-lang")).toBeDefined();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("repo add still registers when `git remote` prints nothing", async () => {
    const root = await tempRoot();
    const path = await makeGitRepository(root, "quiet-remote");
    const store = storeAt(root);
    // Every bare `remote` answers empty, as git sometimes does under heavy load.
    const stub = silentGit(root, " remote", 100, "ends");
    try {
      const repository = await addRepository(store, { path });
      expect(repository.name).toBe("quiet-remote");
      // The fallback asks a question whose exit status answers it.
      expect(stub.calls()).toBe(1);
    } finally {
      stub.restore();
    }
  });
});

describe("dev checks inside the lock", () => {
  test("task add rechecks that its plan is not cancelled", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    devTestHooks.beforeLock = async (operation) => {
      if (operation !== "task-add") return;
      devTestHooks.beforeLock = undefined;
      await cancelPlan(store, plan.id);
    };
    try {
      await expect(
        addTask(store, { plan: plan.id, slug: "late", title: "Late" }),
      ).rejects.toThrow(/cancelled/);
    } finally {
      devTestHooks.beforeLock = undefined;
    }
    expect(await listAll(store, "task")).toHaveLength(0);
  });

  test("repo remove rechecks that no task is open", async () => {
    const { repository, store } = await setup();
    const plan = await addPlan(store, {
      repository,
      slug: "work",
      title: "Work",
    });
    devTestHooks.beforeLock = async (operation) => {
      if (operation !== "repo-remove") return;
      devTestHooks.beforeLock = undefined;
      await addTask(store, { plan: plan.id, slug: "late", title: "Late" });
    };
    try {
      await expect(removeRepository(store, "repository")).rejects.toThrow(
        /open task/,
      );
    } finally {
      devTestHooks.beforeLock = undefined;
    }
    expect((await listRepositories(store)).map((item) => item.name)).toEqual([
      "repository",
    ]);
  });

  test("a write refuses a repository that was removed", async () => {
    const { repository, store } = await setup();
    await removeRepository(store, "repository");
    await expect(
      addPlan(store, { repository, slug: "again", title: "Again" }),
    ).rejects.toThrow(/was removed/);
  });
});
