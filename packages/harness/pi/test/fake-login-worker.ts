/**
 * A fake login child for the tests. It speaks the line protocol of
 * `src/login-protocol.ts`: the providers, a prompt or notice, and the result.
 * It lists `openai-codex` with an OAuth login only, as pi does: the hub must
 * not offer it. The only login it runs is an API key. As pi does, it lists
 * providers in id order; `amazon-bedrock` asks how to log in before the key,
 * `cloudflare-workers-ai` asks for an account after it, and the key
 * `sk-refused` fails the login with a message.
*/

import { writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { createInterface } from "node:readline";

/** A provider that only has an API-key login. */
function keyed(id: string, name: string, login = `${name} API key`) {
  return { id, name, apiKey: { name: login } };
}

const providers = [
  keyed("amazon-bedrock", "Amazon Bedrock", "AWS credentials or bearer token"),
  keyed("azure", "Azure", "Azure OpenAI API key"),
  keyed("cloudflare-ai-gateway", "Cloudflare AI Gateway", "Cloudflare API key"),
  keyed("cloudflare-workers-ai", "Cloudflare Workers AI", "Cloudflare API key"),
  keyed("github-copilot", "GitHub Copilot", "GitHub Copilot token"),
  keyed("google", "Google", "Gemini API key"),
  keyed("groq", "Groq"),
  keyed("openrouter", "OpenRouter"),
  {
    id: "openai-codex",
    name: "OpenAI Codex",
    oauth: { name: "OpenAI (ChatGPT Plus/Pro)" },
  },
  {
    id: "openai",
    name: "OpenAI",
    oauth: { name: "OpenAI (ChatGPT subscription)" },
    apiKey: { name: "OpenAI API key" },
  },
  {
    id: "anthropic",
    name: "Anthropic",
    oauth: { name: "Anthropic (Claude Pro/Max)" },
    apiKey: { name: "Anthropic API key" },
  },
];

function write(line: unknown): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

const commands: Record<string, unknown>[] = [];
let wake: (() => void) | undefined;
const terminal = createInterface({ input: process.stdin });
terminal.on("line", (line) => {
  try {
    commands.push(JSON.parse(line) as Record<string, unknown>);
  } catch {
    return;
  }
  wake?.();
});

async function next(): Promise<Record<string, unknown>> {
  while (commands.length === 0) {
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  wake = undefined;
  const found = commands.shift();
  if (found === undefined) throw new Error("no command");
  return found;
}

async function readAnswer(id: number): Promise<string> {
  for (;;) {
    const command = await next();
    if (command["type"] === "answer" && command["id"] === id) return String(command["value"] ?? "");
    if (command["type"] === "cancel") return "";
  }
}

const start = JSON.parse(process.argv[2] ?? "{}") as { home?: string; authPath?: string };
write({ type: "providers", providers });
const first = await next();
if (first["type"] !== "login") {
  write({ type: "failed", message: "expected a login" });
  process.exit(1);
}
const provider = String(first["provider"] ?? "");
const auth = String(first["auth"] ?? "");

if (auth === "api_key") {
  if (provider === "amazon-bedrock") {
    write({
      type: "prompt",
      id: 1,
      prompt: { type: "select", message: "Select a method:", options: [{ id: "bearer-token", label: "Bearer token" }] },
    });
    await readAnswer(1);
  }
  write({
    type: "prompt",
    id: 2,
    prompt: { type: "secret", message: `Enter ${provider} API key` },
  });
  const value = await readAnswer(2);
  if (value.length === 0) {
    write({ type: "failed", message: "the login was cancelled" });
    process.exit(1);
  }
  if (value === "sk-refused") {
    write({ type: "failed", message: "401 invalid x-api-key" });
    process.exit(1);
  }
  if (provider === "cloudflare-workers-ai") {
    write({ type: "prompt", id: 3, prompt: { type: "text", message: "Enter Cloudflare account ID" } });
    await readAnswer(3);
  }
  // As pi does, the credential goes to its auth file; only a file inside the
  // test's home is ever written.
  if (start.home !== undefined && start.authPath?.startsWith(join(start.home, sep)) === true) {
    writeFileSync(start.authPath, JSON.stringify({ [provider]: { type: "api_key", key: value } }));
  }
  write({ type: "done", provider, auth });
  process.exit(0);
}

write({ type: "failed", message: `no fake login for ${provider}/${auth}` });
process.exit(1);
