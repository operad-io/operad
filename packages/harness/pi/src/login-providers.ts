/**
 * What operad says about pi's providers (ADR 0023 D11): which come first in the
 * login, where each one's key is made, and whose secret is a plan's token. The
 * providers themselves are pi's own list.
 */

import type { LoginProvider } from "./login-protocol.ts";

/** The common providers, in the order the login offers them before the rest. */
const COMMON_PROVIDERS: readonly string[] = ["anthropic", "openai", "google", "openrouter"];

/**
 * The providers of pi 1.7.0 whose secret is the token of a subscription or plan,
 * not an API key billed by use.
 */
export const PLAN_TOKEN_PROVIDERS: ReadonlySet<string> = new Set([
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

/**
 * The page where a provider's key is made, by provider id. pi 1.7.0 also lists
 * `azure`, whose key belongs to one resource in the Azure portal, and `radius`,
 * whose keys page belongs to one organization; neither has an address here.
 * The `cerebras` entry is the console root, whose menu leads to the keys.
 */
export const KEY_PAGES: ReadonlyMap<string, string> = new Map([
  ["amazon-bedrock", "https://console.aws.amazon.com/bedrock/home#/api-keys"],
  ["ant-ling", "https://chat.ant-ling.com/open"],
  ["anthropic", "https://platform.claude.com/settings/keys"],
  ["baseten", "https://app.baseten.co/settings/api_keys"],
  ["cerebras", "https://cloud.cerebras.ai/"],
  ["cloudflare-ai-gateway", "https://dash.cloudflare.com/profile/api-tokens"],
  ["cloudflare-workers-ai", "https://dash.cloudflare.com/profile/api-tokens"],
  ["deepseek", "https://platform.deepseek.com/api_keys"],
  ["fireworks", "https://app.fireworks.ai/settings/users/api-keys"],
  ["github-copilot", "https://github.com/settings/personal-access-tokens/new"],
  ["google", "https://aistudio.google.com/apikey"],
  ["google-vertex", "https://console.cloud.google.com/apis/credentials"],
  ["groq", "https://console.groq.com/keys"],
  ["huggingface", "https://huggingface.co/settings/tokens"],
  ["kimi-coding", "https://www.kimi.com/code/console"],
  ["meta", "https://dev.meta.ai/api-keys"],
  ["minimax", "https://platform.minimax.io/console/keys"],
  ["minimax-cn", "https://platform.minimaxi.com/console/keys"],
  ["mistral", "https://console.mistral.ai/api-keys"],
  ["moonshotai", "https://platform.kimi.ai/console/api-keys"],
  ["moonshotai-cn", "https://platform.kimi.com/console/api-keys"],
  ["nvidia", "https://build.nvidia.com/settings/api-keys"],
  ["openai", "https://platform.openai.com/api-keys"],
  ["opencode", "https://opencode.ai/auth"],
  ["opencode-go", "https://opencode.ai/auth"],
  ["openrouter", "https://openrouter.ai/settings/keys"],
  ["qwen-token-plan", "https://home.qwencloud.com/api-keys"],
  ["qwen-token-plan-cn", "https://platform.qianwenai.com/home/api-keys"],
  ["qwen-token-plan-individual", "https://home.qwencloud.com/api-keys"],
  ["qwen-token-plan-individual-cn", "https://platform.qianwenai.com/home/api-keys"],
  ["together", "https://api.together.ai/settings/api-keys"],
  ["typesafe", "https://console.typesafe.ai/keys"],
  [
    "vercel-ai-gateway",
    "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
  ],
  ["xai", "https://console.x.ai/team/default/api-keys"],
  ["xiaomi", "https://platform.xiaomimimo.com/#/console/api-keys"],
  ["xiaomi-token-plan-ams", "https://platform.xiaomimimo.com/#/console/plan-manage"],
  ["xiaomi-token-plan-cn", "https://platform.xiaomimimo.com/#/console/plan-manage"],
  ["xiaomi-token-plan-sgp", "https://platform.xiaomimimo.com/#/console/plan-manage"],
  ["zai", "https://z.ai/manage-apikey/apikey-list"],
  ["zai-coding-cn", "https://bigmodel.cn/usercenter/proj-mgmt/apikeys"],
]);

/** The common providers first, then the rest in the order of their names. */
export function orderProviders(providers: readonly LoginProvider[]): readonly LoginProvider[] {
  const rank = (provider: LoginProvider): number => {
    const found = COMMON_PROVIDERS.indexOf(provider.id);
    return found < 0 ? COMMON_PROVIDERS.length : found;
  };
  return [...providers].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id, "en"),
  );
}

/**
 * What a client shows for each provider, by id: pi's name for its API-key
 * login, followed by the id when another provider has the same one.
 */
export function providerLabels(providers: readonly LoginProvider[]): ReadonlyMap<string, string> {
  const nameOf = (provider: LoginProvider): string => provider.apiKey?.name ?? provider.name;
  const counts = new Map<string, number>();
  for (const provider of providers) counts.set(nameOf(provider), (counts.get(nameOf(provider)) ?? 0) + 1);
  return new Map(
    providers.map((provider) => {
      const name = nameOf(provider);
      return [provider.id, (counts.get(name) ?? 0) > 1 ? `${name} (${provider.id})` : name];
    }),
  );
}
