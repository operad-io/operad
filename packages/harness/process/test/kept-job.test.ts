import { expect, test } from "bun:test";
import type { JobHandle, JobKernel } from "@operad-io/engine/platform";
import {
  EXIT_FAILED,
  serveKeptWorker,
  type WorkerAdapter,
  type WorkerIo,
  type WorkerKeep,
} from "../src/index.ts";

interface Input {
  readonly keep?: WorkerKeep | undefined;
}

class FakeKernel implements JobKernel {
  readonly calls: string[] = [];
  readonly jobs = new Map<string, { readonly members: Set<number>; closed: boolean }>();
  readonly #createFails: boolean;

  constructor(options: { readonly createFails?: boolean } = {}) {
    this.#createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    this.calls.push("create");
    if (this.#createFails) throw new Error("no job");
    this.jobs.set(name, { members: new Set(), closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    this.calls.push("open");
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    this.calls.push("assign");
    this.jobs.get(job.name)?.members.add(pid);
  }

  terminate(job: JobHandle): boolean {
    this.calls.push("terminate");
    return this.jobs.has(job.name);
  }

  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [...(this.jobs.get(job.name)?.members ?? [])].map((pid) => ({ pid, image: undefined }));
  }

  close(job: JobHandle): void {
    this.calls.push("close");
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(): boolean {
    return false;
  }

  taskkillTree(): boolean {
    this.calls.push("taskkill");
    return true;
  }
}

const KEEP: WorkerKeep = {
  socket: "C:\\home\\kept.sock",
  meta: "C:\\home\\kept.json",
  token: "kept123",
  scope: "chat:C",
  key: "k",
  timeoutMs: 60_000,
};

/** A socket path under no folder at all, so a worker that tried to keep itself would fail. */
const NOT_KEPT: WorkerKeep = {
  ...KEEP,
  socket: "/operad-no-such-directory-T-0916/kept.sock",
  meta: "/operad-no-such-directory-T-0916/kept.json",
};

function stdinOf(line: string): AsyncIterable<Uint8Array> {
  const bytes = new TextEncoder().encode(`${line}\n`);
  return (async function* () {
    yield bytes;
  })();
}

function adapter(calls: string[], keep: WorkerKeep | undefined): WorkerAdapter<Input> {
  const io = (): WorkerIo => ({ line: () => undefined, log: () => undefined });
  return {
    parse: () => ({ ok: true, input: {} }),
    invalidInput: () => ({ type: "result", result: "failed" }),
    error: () => ({ type: "result", result: "failed" }),
    keep: () => keep,
    async run() {
      calls.push("run");
      void io();
      return EXIT_FAILED;
    },
  };
}

test("a kept worker joins its job before it starts the reply, and leaves it for process exit when not kept", async () => {
  const kernel = new FakeKernel();
  const calls: string[] = [];
  const run = adapter(calls, KEEP);
  run.run = async (): Promise<number> => {
    expect(kernel.calls).toEqual(["create", "assign"]);
    kernel.calls.push("run");
    return EXIT_FAILED;
  };
  const code = await serveKeptWorker(stdinOf("{}"), { write: () => undefined, log: () => undefined }, new AbortController().signal, run, {
    platform: "win32",
    jobKernel: kernel,
  });
  expect(code).toBe(EXIT_FAILED);
  // Closing the only handle here would end the worker before it could flush
  // its Result; process exit closes it instead.
  expect(kernel.calls).toEqual(["create", "assign", "run"]);
  expect(kernel.jobs.get("Global\\operad-kept-kept123")?.closed).toBe(false);
});

test("a worker whose job cannot be made is not kept, even when its reply was done", async () => {
  const kernel = new FakeKernel({ createFails: true });
  const done: WorkerAdapter<Input> = {
    parse: () => ({ ok: true, input: {} }),
    invalidInput: () => ({ type: "result", result: "failed" }),
    error: () => ({ type: "result", result: "failed" }),
    keep: () => NOT_KEPT,
    async run(_input, io) {
      io.line({ type: "result", result: "done", sessionId: null });
      return 0;
    },
  };
  const code = await serveKeptWorker(
    stdinOf("{}"),
    { write: () => undefined, log: () => undefined },
    new AbortController().signal,
    done,
    { platform: "win32", jobKernel: kernel },
  );
  expect(code).toBe(0);
  expect(kernel.calls).toEqual(["create"]);
  expect(kernel.jobs.size).toBe(0);
});
