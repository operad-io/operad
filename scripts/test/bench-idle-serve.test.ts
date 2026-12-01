import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  cpuSecondsBetween,
  makeFixture,
  parseCpuTime,
  pendingMs,
  repoCode,
} from "../bench-idle-serve.ts";

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function tempDirectory(label: string): string {
  const directory = mkdtempSync(join(tmpdir(), `operad-idle-${label}-`));
  directories.push(directory);
  return directory;
}

/** A checkout whose engine and dev packages record what the fixture asks of them. */
const FAKE_ENGINE = `
export const calls: string[] = [];

export async function openSqliteLogBackend(path: string): Promise<{ close(): Promise<void> }> {
  calls.push(\`open \${path}\`);
  return {
    async close(): Promise<void> {
      calls.push("log close");
    },
  };
}

export class SqlitePluginStore {
  constructor(options: { readonly root: string }) {
    calls.push(\`store \${options.root}\`);
  }

  put(type: string, id: string, data: Record<string, unknown>): void {
    calls.push(\`put \${type} \${id} \${JSON.stringify(data)}\`);
  }

  close(): void {
    calls.push("store close");
  }
}
`;

const FAKE_DEV = `
export async function addRepository(): Promise<{ name: string }> {
  return { name: "fixture" };
}

export async function addPlan(): Promise<{ id: string }> {
  return { id: "fixture/idle" };
}

export function idOfKey(key: string): string {
  return key.slice(key.indexOf("/") + 1);
}

export function formatId(kind: string, number: number, slug: string): string {
  return \`\${kind}-\${number}-\${slug}\`;
}

export function storeKey(repository: string, id: string): string {
  return \`\${repository}/\${id}\`;
}
`;

function fakeCheckout(): string {
  const root = tempDirectory("code");
  for (const [path, text] of [
    ["packages/engine/src/index.ts", FAKE_ENGINE],
    ["packages/dev/src/index.ts", FAKE_DEV],
  ] as const) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

describe("the idle serve benchmark", () => {
  test("the fixture is built with the checkout's engine and dev", async () => {
    const repo = fakeCheckout();
    const fixture = await makeFixture({ count: 2 }, await repoCode(repo));
    try {
      const code = (await import(
        pathToFileURL(join(repo, "packages/engine/src/index.ts")).href
      )) as { readonly calls: string[] };
      expect(code.calls[0]).toBe(`open ${join(fixture.home, "store", "log.sqlite")}`);
      expect(code.calls).toContain(`store ${join(fixture.home, "store")}`);

      const puts = code.calls.filter((call) => call.startsWith("put task "));
      expect(puts).toHaveLength(2);
      const first = puts[0];
      if (first === undefined) throw new Error("the fixture wrote no task");
      const rest = first.slice("put task ".length);
      const space = rest.indexOf(" ");
      const data = JSON.parse(rest.slice(space + 1)) as Record<string, unknown>;
      // The fake checkout's own id, key and repository, not this checkout's.
      expect(rest.slice(0, space)).toBe("fixture/task-1-idle-1");
      expect(data.repository).toBe("fixture");
      expect(data.phase).toBe("merged");
      expect(typeof data.brief).toBe("string");

      expect(existsSync(join(fixture.home, "config.json"))).toBe(true);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("a ps time is read as seconds and anything else is not a time", () => {
    expect(parseCpuTime("01:02.34")).toBe(62.34);
    expect(parseCpuTime("1:02:03")).toBe(3723);
    expect(parseCpuTime("00:01.00\n00:02.50")).toBe(2.5);
    expect(parseCpuTime("")).toBeUndefined();
    expect(parseCpuTime("garbage")).toBeUndefined();
    expect(parseCpuTime("aa:bb")).toBeUndefined();
  });

  test("a ps read that failed is an error, not zero CPU", () => {
    expect(cpuSecondsBetween(1, 2.5)).toBe(1.5);
    expect(() => cpuSecondsBetween(undefined, 2)).toThrow(/cannot read the serve CPU time/);
    expect(() => cpuSecondsBetween(1, undefined)).toThrow(/cannot read the serve CPU time/);
  });

  test("a pending that exits non-zero is an error, not a time", async () => {
    await expect(
      pendingMs({ exited: Promise.resolve(1), stderr: Promise.resolve("boom\n") }, 0),
    ).rejects.toThrow("operad pending exited with code 1: boom");
  });

  test("a pending that exits zero is timed by the injected clock", async () => {
    let now = 100;
    const run = { exited: Promise.resolve(0), stderr: Promise.resolve("") };
    expect(await pendingMs(run, 100, () => (now += 5))).toBe(5);
  });
});
