import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, makeGitRepository, runInProcess, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PLUGIN = fileURLToPath(new URL("../../src/index.ts", import.meta.url));
const CHAT = fileURLToPath(new URL("../../../chat/src/index.ts", import.meta.url));
const POOL = fileURLToPath(new URL("../../../pool/src/index.ts", import.meta.url));
const SHELL = fileURLToPath(new URL("../../../shell/src/index.ts", import.meta.url));

const run = runInProcess;

async function setup() {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: { chat: CHAT, dev: PLUGIN, pool: POOL, shell: SHELL },
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const repository = await makeGitRepository(root);
  const added = await run(home, repository, ["repo", "add", "."]);
  expect(added.code).toBe(0);
  const name = repository.split("/").pop() ?? "";
  return { home, repository, name };
}

describe("dev settings through operad settings", () => {
  test("lists the home's and the repository's settings with descriptions", async () => {
    const { home, repository, name } = await setup();
    const global = await run(home, repository, ["settings"]);
    expect(global.code).toBe(0);
    expect(global.out).toContain("global  dev.checks  2  default 2  editable  Checks at once  How many checks");

    const project = await run(home, repository, ["settings", "--repo", name, "--json"]);
    expect(project.code).toBe(0);
    const items = JSON.parse(project.out) as {
      name: string;
      value?: unknown;
      editable: boolean;
      confirm: boolean;
      title?: string;
      description?: string;
      default?: unknown;
    }[];
    const byName = new Map(items.map((item) => [item.name, item]));
    expect(byName.get("dev.concurrency")).toMatchObject({
      title: "Tasks at once",
      editable: true,
      confirm: false,
    });
    expect(byName.get("dev.autoDefault")?.title).toBe("Auto for new plans");
    expect(byName.get("dev.workIn")).toMatchObject({ title: "Work in", editable: true, default: "worktree" });
    expect(byName.get("dev.flowList")?.title).toBe("Flows");
    expect(byName.get("dev.reviewer.use")?.title).toBe("Reviewer");
    expect(byName.get("dev.review.default.levels.critical")?.title).toBe("Critical level");
    expect(byName.get("dev.review.default.levels.major")?.title).toBe("Major level");
    expect(byName.get("dev.review.default.levels.minor")?.title).toBe("Minor level");
    expect(byName.get("dev.review.default.rules")?.title).toBe("Review rules");
    expect(byName.get("dev.workerTimes.pi.wallTimeSecs")).toMatchObject({
      value: 3600,
      default: 3600,
      editable: false,
      title: "Worker wall time: pi",
    });
    expect(byName.get("dev.workerTimes.pi.wallTimeSecs")?.description).toContain("the default");
    expect(byName.get("dev.workerTimes.pi.stallSecs")).toMatchObject({ value: 600, default: 600 });
    expect(byName.get("dev.workerTimes.pi.count")).toMatchObject({
      value: 1,
      default: 1,
      editable: false,
      title: "Worker count: pi",
    });
    expect(byName.get("dev.workerTimes.pi.count")?.description).toContain("the default");
    expect(byName.get("dev.workerTimes.pi.pools")?.value).toEqual(["default"]);
    expect(byName.get("dev.reviewer.use")?.description).toContain("reviews a task");
    expect(byName.get("dev.reviewer.timeoutSecs")?.editable).toBe(true);
    expect(byName.get("dev.gate.commandTimeoutSecs")?.editable).toBe(true);
    expect(byName.get("dev.gate.stallSecs")?.editable).toBe(true);
    expect(byName.get("dev.gate.commands")?.editable).toBe(true);
    expect(byName.get("dev.reviewer.fixLevel")).toMatchObject({
      title: "Reviewer rework threshold",
      editable: true,
      confirm: true,
    });
    expect(byName.get("dev.review.default.fixLevel")).toMatchObject({
      title: "Rework threshold",
      editable: true,
      confirm: true,
    });
    expect(byName.get("dev.autoDefault")).toMatchObject({ editable: true, confirm: true, default: "run" });
    expect(byName.get("dev.concurrency")?.default).toBeUndefined();
    expect(project.out).not.toContain("dev.dev.");
    for (const item of items) {
      expect(item.title).toBeTruthy();
      expect(item.description).toBeTruthy();
      // dev.flowList and the effective worker times are read-only.
      expect(item.editable).toBe(
        item.name !== "dev.flowList" && !item.name.startsWith("dev.workerTimes."),
      );
    }
    const old = await run(home, repository, [
      "settings", "set", "dev.dev.concurrency", "2", "--repo", name,
    ]);
    expect(old.code).toBe(1);
    expect(old.err).toContain('no setting "dev.dev.concurrency"');
  });

  test("shows every worker of every pool with its count and the time limits in effect", async () => {
    const { home, repository, name } = await setup();
    writeFileSync(
      join(repository, ".operad", "dev.json"),
      JSON.stringify({
        name,
        workers: {
          pi: { use: "pi/agent", count: 3 },
          radian: { use: "radian/agent" },
        },
        pools: { default: ["pi", "radian"] },
      }),
    );
    const listed = await run(home, repository, ["settings", "--repo", name, "--json"]);
    expect(listed.code).toBe(0);
    const items = JSON.parse(listed.out) as {
      name: string;
      value?: unknown;
      default?: unknown;
      description?: string;
    }[];
    const byName = new Map(items.map((item) => [item.name, item]));
    expect(byName.get("dev.workerTimes.pi.count")).toMatchObject({ value: 3, default: 1 });
    expect(byName.get("dev.workerTimes.pi.count")?.description).toContain("set on the worker");
    expect(byName.get("dev.workerTimes.radian.count")).toMatchObject({ value: 1, default: 1 });
    expect(byName.get("dev.workerTimes.radian.count")?.description).toContain("the default");
    for (const worker of ["pi", "radian"]) {
      expect(byName.get(`dev.workerTimes.${worker}.pools`)?.value).toEqual(["default"]);
      expect(byName.get(`dev.workerTimes.${worker}.wallTimeSecs`)).toBeDefined();
      expect(byName.get(`dev.workerTimes.${worker}.stallSecs`)).toBeDefined();
    }
    const flowList = byName.get("dev.flowList")?.value as {
      name: string;
      stages: { stage: string; pool?: string; workers?: { name: string; count: number }[] }[];
    }[];
    const code = flowList.find((flow) => flow.name === "default")?.stages[0];
    expect(code).toMatchObject({ stage: "code", pool: "default" });
    expect(code?.workers?.map((worker) => [worker.name, worker.count])).toEqual([
      ["pi", 3],
      ["radian", 1],
    ]);
  });

  test("a worker's own wall and stall time are shown as its own, with the default still named", async () => {
    const { home, repository, name } = await setup();
    writeFileSync(
      join(repository, ".operad", "dev.json"),
      JSON.stringify({
        name,
        workers: { slow: { use: "pi/agent", wallTimeSecs: 7200, stallSecs: 900 } },
      }),
    );
    const listed = await run(home, repository, ["settings", "--repo", name, "--json"]);
    expect(listed.code).toBe(0);
    const items = JSON.parse(listed.out) as { name: string; value?: unknown; default?: unknown; description?: string }[];
    const wall = items.find((item) => item.name === "dev.workerTimes.slow.wallTimeSecs");
    const stall = items.find((item) => item.name === "dev.workerTimes.slow.stallSecs");
    expect(wall).toMatchObject({ value: 7200, default: 3600 });
    expect(wall?.description).toContain("set on the worker");
    expect(stall).toMatchObject({ value: 900, default: 600 });
    expect(stall?.description).toContain("set on the worker");
  });

  test("an invalid review.json level is refused and nothing is written; a valid one needs --yes", async () => {
    const { home, repository, name } = await setup();
    const bad = await run(home, repository, [
      "settings", "set", "dev.review.default.fixLevel", "urgent", "--repo", name, "--yes",
    ]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("fixLevel");
    const file = join(repository, ".operad", "review.json");
    expect(() => readFileSync(file, "utf8")).toThrow();

    const unconfirmed = await run(home, repository, [
      "settings", "set", "dev.review.default.fixLevel", "minor", "--repo", name,
    ]);
    expect(unconfirmed.code).toBe(2);
    expect(unconfirmed.err).toContain("--yes");

    const good = await run(home, repository, [
      "settings", "set", "dev.review.default.fixLevel", "minor", "--repo", name, "--yes",
    ]);
    expect(good.code).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ default: { fixLevel: "minor" } });
  });

  test("a command list dev would refuse is refused and nothing is written", async () => {
    const { home, repository, name } = await setup();
    const file = join(repository, ".operad", "dev.json");
    const before = readFileSync(file, "utf8");
    for (const bad of ["[1]", '[""]']) {
      const result = await run(home, repository, [
        "settings", "set", "dev.gate.commands", bad, "--repo", name,
      ]);
      expect(result.code).toBe(2);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
    const good = await run(home, repository, [
      "settings", "set", "dev.gate.commands", '["bun test"]', "--repo", name,
    ]);
    expect(good.code).toBe(0);
  });

  test("a new plan starts at the auto level the repository sets", async () => {
    const { home, repository, name } = await setup();
    const set = await run(home, repository, [
      "settings", "set", "dev.autoDefault", "merge", "--repo", name, "--yes",
    ]);
    expect(set.code).toBe(0);
    const bad = await run(home, repository, [
      "settings", "set", "dev.autoDefault", "always", "--repo", name, "--yes",
    ]);
    expect(bad.code).toBe(2);
    const plan = await run(home, repository, ["plan", "add", "--slug", "alpha", "--title", "Alpha"]);
    expect(plan.code).toBe(0);
    const listed = await run(home, repository, ["list", "plan"]);
    const line = listed.out.split("\n")[0] ?? "";
    expect(line).toContain("  merge  ");
    expect(line.match(/merge/g)).toHaveLength(1);
    expect(line).not.toContain(" · merge · ");
  });
});
