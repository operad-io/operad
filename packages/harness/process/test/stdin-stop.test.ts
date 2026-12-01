import { expect, test } from "bun:test";
import { EXIT_CANCELLED, serveOne, type WorkerAdapter } from "../src/index.ts";

interface Input {
  readonly prompt: string;
}

function lines(...texts: readonly string[]): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (const text of texts) yield new TextEncoder().encode(`${text}\n`);
  })();
}

test("a worker reads a stop line on stdin as a cancel and writes its cancelled Result", async () => {
  const written: unknown[] = [];
  const adapter: WorkerAdapter<Input> = {
    parse: (text) => ({ ok: true, input: { prompt: text } }),
    invalidInput: (message) => ({ type: "result", result: "failed", message }),
    error: (message) => ({ type: "result", result: "failed", message }),
    keep: () => undefined,
    async run(_input, output, cancel) {
      if (cancel.aborted) {
        output.line({ type: "result", result: "cancelled" });
        return EXIT_CANCELLED;
      }
      await new Promise<void>((resolve) => cancel.addEventListener("abort", () => resolve(), { once: true }));
      output.line({ type: "result", result: "cancelled" });
      return EXIT_CANCELLED;
    },
  };
  const code = await serveOne(
    lines(JSON.stringify({ prompt: "hello" }), "stop"),
    {
      write: (text) => written.push(JSON.parse(text) as unknown),
      log: () => undefined,
    },
    new AbortController().signal,
    adapter,
  );
  expect(code).toBe(EXIT_CANCELLED);
  expect(written).toEqual([{ type: "result", result: "cancelled" }]);
}, 10_000);
