import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SqlitePluginStore,
  openConfigLog,
  readConfig,
  type JsonValue,
} from "@operad-io/engine";
import { main, type CliIo } from "../src/main.ts";
import { cleanupTempRoots, tempRoot } from "../../engine/test/plugin/support.ts";

afterAll(cleanupTempRoots);

const pluginPath = fileURLToPath(
  new URL("../../engine/test/fixtures/plugins/presentation.ts", import.meta.url),
);

function capture(): { io: CliIo; text(): string } {
  let out = "";
  return {
    io: {
      write: (text) => {
        out += text;
      },
      error: () => undefined,
    },
    text: () => out,
  };
}

async function waitingHome(
  objects: readonly string[],
  command?: string,
  questions?: readonly unknown[],
  options: {
    readonly choices?: readonly string[] | undefined;
    readonly choiceInfo?: Readonly<Record<string, unknown>> | undefined;
  } = {},
): Promise<string> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      plugins: [pluginPath],
      store: { backend: "sqlite", path: join(root, "store", "log.sqlite") },
    }),
  );
  const store = new SqlitePluginStore({ root: join(root, "store") });
  store.put("item", "one", { title: "First item", state: "open" }, "seed");
  const log = openConfigLog(await readConfig(home));
  try {
    for (const object of objects) {
      const run = await log.startRun("demo-flow", object);
      await log.append(run.runId, 0, [
        {
          kind: "waiting_for_person",
          payload: {
            waitId: "wait:1",
            step: "ask",
            prompt: "Approve?",
            choices: [...(options.choices ?? ["yes"])],
            ...(command === undefined ? {} : { command }),
            ...(questions === undefined
              ? {}
              : { questions: questions as unknown as JsonValue }),
            ...(options.choiceInfo === undefined
              ? {}
              : { choiceInfo: options.choiceInfo as unknown as JsonValue }),
            waitKind: "step",
            effectId: null,
          },
          cause: "test",
        },
      ]);
    }
  } finally {
    await log.close();
  }
  return home;
}

describe("operad pending shows the object's title", () => {
  test("a line with the title, the rest unchanged, and the row in --json", async () => {
    const home = await waitingHome(["item:one"]);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    const lines = out.text().split("\n");
    expect(lines[0]).toMatch(/^\S+  demo-flow  ask$/);
    expect(lines[1]).toBe("  First item");
    expect(lines[2]).toBe("  waiting: Approve?");
    expect(lines[3]).toBe("  choices: yes");

    const json = capture();
    expect(await main(["pending", "--json"], { home, io: json.io })).toBe(0);
    const items = JSON.parse(json.text()) as { row?: { title: string; waiting: boolean } }[];
    expect(items[0]?.row).toMatchObject({ title: "First item", waiting: true });
  });

  test("an object that is gone shows its error row's title (the id) and still lists", async () => {
    const home = await waitingHome(["item:gone"]);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    expect(out.text()).toContain("  gone\n");
    expect(out.text()).toContain("  waiting: Approve?");
  });
});

describe("operad pending shows a question's command", () => {
  test("alone on its own line, and as the item's command in --json", async () => {
    const command = "'/home/a b/.bin/tool' auth login some-provider";
    const home = await waitingHome(["item:one"], command);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    const lines = out.text().split("\n");
    expect(lines[2]).toBe("  waiting: Approve?");
    expect(lines[3]).toBe(`    ${command}`);
    expect(lines[4]).toBe("  choices: yes");

    const json = capture();
    expect(await main(["pending", "--json"], { home, io: json.io })).toBe(0);
    const items = JSON.parse(json.text()) as { command?: string }[];
    expect(items[0]?.command).toBe(command);
  });
});

describe("operad pending shows how to answer an open question", () => {
  const question = {
    id: "loader",
    text: "Which loader should the diff use?",
    choices: [{ label: "Built-in" }, { label: "Giallo" }],
    freeText: true,
  };

  test("a form of one question names the choices and the answer command", async () => {
    const home = await waitingHome(["item:one"], undefined, [question]);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    expect(out.text()).toContain(
      "answer: operad answer",
    );
    expect(out.text()).toContain('--choice "<one of: Built-in, Giallo>"');
  });

  test("a choice that needs a note names --note", async () => {
    const home = await waitingHome(["item:one"], undefined, undefined, {
      choices: ["merge", "reject", "rework"],
      choiceInfo: { rework: { label: "Rework", note: "required" } },
    });
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    expect(out.text()).toContain('--choice "<one of: merge, reject, rework>"');
    expect(out.text()).toContain('--note "<your note>"');
  });

  test("a form of several questions suggests an answer for each, without free text where it is not allowed", async () => {
    const home = await waitingHome(["item:one"], undefined, [
      { id: "tier", text: "Which tier?", choices: [{ label: "A" }, { label: "B" }] },
      { id: "why", text: "Why?" },
    ]);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    expect(out.text()).toContain("--answers '[");
    expect(out.text()).toContain('"id":"tier","choices":["<one of: A, B>"]');
    expect(out.text()).toContain('"id":"why","text":"<your answer>"');
    expect(out.text()).not.toContain('"id":"tier","choices":["<one of: A, B>"],"text"');
  });

  test("a question that takes several choices uses --answers, not one --choice", async () => {
    const home = await waitingHome(["item:one"], undefined, [
      {
        id: "channels",
        text: "Which channels?",
        choices: [{ label: "Mail" }, { label: "Chat" }],
        multiple: true,
      },
    ]);
    const out = capture();
    expect(await main(["pending"], { home, io: out.io })).toBe(0);
    expect(out.text()).toContain(
      '--answers \'[{"id":"channels","choices":[<one of: Mail, Chat>]}]\'',
    );
    expect(out.text()).not.toContain("--choice");
  });

  test("operad answer records a text answer for the same kernel path", async () => {
    const home = await waitingHome(["item:one"], undefined, [question]);
    const pending = capture();
    expect(await main(["pending", "--json"], { home, io: pending.io })).toBe(0);
    const item = (JSON.parse(pending.text()) as { runId: string }[])[0];
    if (item === undefined) throw new Error("no pending item");
    const answered = capture();
    expect(
      await main(
        ["answer", item.runId, "wait:1", "--text", "Giallo, and keep the five token sets."],
        { home, io: answered.io },
      ),
    ).toBe(0);
    expect(answered.text()).toContain("answered wait:1");
    const log = openConfigLog(await readConfig(home));
    try {
      const inputs = [];
      for await (const input of log.readInputs()) inputs.push(input);
      expect(inputs[0]?.payload).toMatchObject({
        kind: "person_answer",
        waitId: "wait:1",
        answers: [{ id: "loader", text: "Giallo, and keep the five token sets." }],
      });
    } finally {
      await log.close();
    }
  });
});
