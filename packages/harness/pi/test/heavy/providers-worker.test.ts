/**
 * The real providers child (ADR 0022 D11) with the pi of this package, through
 * a refresh of the model list. Nothing leaves the test's home.
 */

import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../../../process/test/support.ts";
import { piModelInfo, refreshPiModelList } from "../../src/model-list.ts";

afterAll(cleanupTempRoots);

const WORKER = fileURLToPath(new URL("../../src/providers-worker.ts", import.meta.url));
const DEV_PI = join(import.meta.dir, "..", "..", "node_modules", ".bin", "pi");

test("a refresh names pi's own providers and a custom one from the models file", async () => {
  const root = await tempRoot();
  const fake = join(root, "list");
  writeFileSync(
    fake,
    "#!/bin/sh\nprintf 'provider model\\nopenai-codex gpt-5.6-luna\\nmine local-1\\n'\n",
  );
  chmodSync(fake, 0o755);
  const modelsPath = join(root, "models.json");
  writeFileSync(
    modelsPath,
    JSON.stringify({
      providers: {
        mine: {
          name: "My Machine",
          baseUrl: "http://127.0.0.1:1/v1",
          api: "openai-completions",
          apiKey: "none",
          models: [{ id: "local-1" }],
        },
      },
    }),
  );
  const options = {
    home: root,
    command: fake,
    now: () => 0,
    timeoutMs: 20_000,
    namesGraceMs: 20_000,
    files: { agentDir: join(root, "agent"), authPath: join(root, "agent", "auth.json"), modelsPath },
    providerNames: { program: [process.execPath, WORKER], command: DEV_PI },
  };
  await refreshPiModelList(options);
  // Names need no credential, so no credentials file or folder is made for them.
  expect(existsSync(join(root, "agent"))).toBe(false);
  const info = piModelInfo(options);
  expect(info["openai-codex/gpt-5.6-luna"]?.provider).toBe("OpenAI Codex");
  expect(info["mine/local-1"]?.provider).toBe("My Machine");
}, 30_000);
