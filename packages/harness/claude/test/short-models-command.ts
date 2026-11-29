/**
 * A short command that reads claude's models once and ends. Arguments: `read` or
 * `ready`, the home, then the program that lists the models. It prints the ids.
 * It has no top-level await, which would hold the process by itself.
 */

import { modelIds } from "@operad-io/engine";
import { createClaudeModelList } from "../src/models.ts";

const [how, home = "", ...probe] = process.argv.slice(2);
const list = createClaudeModelList({ now: Date.now, probe });

async function run(): Promise<void> {
  const models = how === "ready" ? await list.ready(home, undefined) : list.read(home, undefined);
  process.stdout.write(`${JSON.stringify(modelIds(models))}\n`);
}

void run();
