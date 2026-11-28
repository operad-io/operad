/**
 * What operad says about pi's providers (ADR 0023 D11): their order, their
 * labels and where their keys are made.
 */

import { describe, expect, test } from "bun:test";
import { CHILD_TIMEOUT_MS, KEY_TIMEOUT_MS } from "../src/login-protocol.ts";
import { KEY_PAGES, PLAN_TOKEN_PROVIDERS, orderProviders, providerLabels } from "../src/login-providers.ts";

function provider(id: string, name: string, login = `${name} API key`) {
  return { id, name, apiKey: { name: login } };
}

describe("the login's providers", () => {
  test("the common four come first, then the rest by name, not by id", () => {
    const listed = [
      provider("a-last", "Zed"),
      provider("openrouter", "OpenRouter"),
      provider("zz-first", "alpha"),
      provider("google", "Google"),
      provider("openai", "OpenAI"),
      provider("anthropic", "Anthropic"),
    ];
    expect(orderProviders(listed).map((item) => item.id)).toEqual([
      "anthropic",
      "openai",
      "google",
      "openrouter",
      "zz-first",
      "a-last",
    ]);
  });

  test("only a shared label is followed by the id", () => {
    const labels = providerLabels([
      provider("moonshotai", "Moonshot AI"),
      provider("moonshotai-cn", "Moonshot AI CN", "Moonshot AI API key"),
      provider("groq", "Groq"),
    ]);
    expect([...labels.values()]).toEqual([
      "Moonshot AI API key (moonshotai)",
      "Moonshot AI API key (moonshotai-cn)",
      "Groq API key",
    ]);
  });

  test("every key page is an https address, and the common providers have one", () => {
    for (const [id, page] of KEY_PAGES) expect([id, new URL(page).protocol]).toEqual([id, "https:"]);
    for (const id of ["anthropic", "openai", "google", "openrouter"]) expect(KEY_PAGES.has(id)).toBe(true);
  });

  test("the plan tokens are these", () => {
    expect([...PLAN_TOKEN_PROVIDERS]).toEqual([
      "github-copilot",
      "kimi-coding",
      "opencode-go",
      "qwen-token-plan",
      "qwen-token-plan-cn",
      "qwen-token-plan-individual",
      "qwen-token-plan-individual-cn",
      "xiaomi-token-plan-ams",
      "xiaomi-token-plan-cn",
      "xiaomi-token-plan-sgp",
      "zai",
      "zai-coding-cn",
    ]);
  });

  test("xAI's key page is its keys page, not the console root", () => {
    expect(KEY_PAGES.get("xai")).toBe("https://console.x.ai/team/default/api-keys");
  });

  test("the child's own limit ends after the two limits that can follow the choice", () => {
    expect(CHILD_TIMEOUT_MS).toBeGreaterThan(2 * KEY_TIMEOUT_MS);
  });
});
