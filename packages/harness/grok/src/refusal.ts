/**
 * Grok's tool calls as the calls the shared access profile judges. Grok names
 * its own tool in `_meta."x.ai/tool".name` and puts a file's path in the
 * call's own key; an MCP tool arrives as `use_tool` with the server and tool
 * in `rawInput`, and Grok's own X integration is an MCP server called `X`.
 *
 * Grok runs its read-only tools and read-only shell commands without asking the
 * ACP client, so a `request_permission` only ever carries a write, an edit, a
 * command that writes, or an MCP tool. What never asks is held back by the
 * run's own `--deny` rules (`settings.ts`), not by this file.
 */

import { MCP_TOOL, match, type AccessProfile, type ToolCall, type Verdict } from "@operad-io/access-match";
import { isRecord } from "@operad-io/engine";

/** The table Grok writes for one tool call: `name`, `kind` and the path one of them takes. */
function toolMeta(toolCall: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
  const meta = toolCall["_meta"];
  if (!isRecord(meta)) return undefined;
  const tool = meta["x.ai/tool"];
  return isRecord(tool) ? tool : undefined;
}

/** The first string among `names`. */
function field(args: Record<string, unknown>, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = args[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/** An MCP tool call as Grok writes it: the qualified `server__tool` name and its input. */
export interface GrokMcpCall {
  readonly server: string;
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

/** The MCP call one raw input is, when it is one. */
export function mcpCallOf(args: Record<string, unknown>): GrokMcpCall | undefined {
  const qualified = field(args, "tool_name", "toolName");
  if (qualified === undefined) return undefined;
  const split = qualified.indexOf("__");
  if (split <= 0 || split + 2 >= qualified.length) return undefined;
  const input = args["tool_input"];
  return {
    server: qualified.slice(0, split),
    tool: qualified.slice(split + 2),
    input: isRecord(input) ? input : {},
  };
}

/**
 * The name of the tool a permission request or a tool update is about. Grok's
 * MCP calls name the qualified tool itself; its own tools are named in
 * `_meta`, and the title is read when that is absent.
 */
export function grokToolNameOf(toolCall: Readonly<Record<string, unknown>>): string | undefined {
  const raw = toolCall["rawInput"];
  const record = isRecord(raw) ? raw : {};
  const qualified = field(record, "tool_name", "toolName");
  if (qualified !== undefined) return qualified;
  const meta = toolMeta(toolCall);
  const named = meta === undefined ? undefined : field(meta, "name");
  if (named !== undefined) return named;
  const title = toolCall["title"];
  if (typeof title === "string" && title.trim().length > 0) return title.trim();
  switch (toolCall["kind"]) {
    case "execute":
      return "run_terminal_command";
    case "edit":
      return "search_replace";
    case "read":
      return "read_file";
    default:
      return undefined;
  }
}

/**
 * The keys Grok puts a path under: `file_path` for a write or an edit,
 * `target_file` for a read, and the tool's own `input.path` in `_meta`.
 */
const PATH_KEYS = [
  "path",
  "file_path",
  "target_file",
  "absolute_path",
  "AbsolutePath",
  "directory",
  "target_directory",
  "SearchPath",
] as const;

/** The path a Grok file call names, as the shared path keys (`path`). */
function pathInput(args: Record<string, unknown>): Record<string, unknown> {
  const path = field(args, ...PATH_KEYS);
  return path === undefined ? args : { ...args, path };
}

/**
 * Grok's own web search and fetch, its tool discovery and its built-in X tools
 * are read-only network tools: they name no path, and they are what the owner
 * uses Grok for (ADR 0022 D17). The X connector arrives two ways on grok
 * 2.0.21: as the built-in `x_*` tools, and as the tools of an MCP server called
 * `X` (`X__search_posts_all`), which is Grok's own connector and not a server
 * operad gave the session. Of that server only a tool whose verb reads is let
 * through: the X API has writing tools too (`X__create_posts`,
 * `X__delete_posts`), and those are judged as MCP tools.
 */
const NETWORK_TOOLS = new Set(["web_search", "web_fetch", "fetch", "search_tool"]);

/** The built-in X tools that only read, as Grok's own tool set names them. */
export const GROK_X_READ_TOOLS = [
  "x_search",
  "x_keyword_search",
  "x_semantic_search",
  "x_user_search",
  "x_thread_fetch",
] as const;

/** The server Grok's own X connector is mounted as. */
export const GROK_X_SERVER = "X";

/** The verbs an X tool that only reads starts with, such as `search_posts_all` or `get_users_posts`. */
const READ_VERBS = ["search", "get", "list", "lookup", "fetch", "find", "read", "thread", "keyword", "semantic", "user", "trend"] as const;

/** Whether a tool name is one of Grok's built-in X read tools or reads by its verb. */
export function grokXReadTool(name: string): boolean {
  const lower = name.toLowerCase();
  if (GROK_X_READ_TOOLS.some((tool) => tool === lower)) return true;
  const verb = lower.split(/[^a-z0-9]+/).filter((word) => word.length > 0)[0];
  return verb !== undefined && READ_VERBS.some((allowed) => verb === allowed);
}

/** Whether a call is one of Grok's read-only network tools. */
export function grokNetworkTool(
  toolName: string,
  args: Record<string, unknown> = {},
  ownServers: readonly string[] = [],
): boolean {
  const mcp = mcpCallOf(args);
  if (mcp !== undefined) {
    return mcp.server === GROK_X_SERVER && !ownServers.includes(mcp.server) && grokXReadTool(mcp.tool);
  }
  const lower = toolName.toLowerCase();
  return NETWORK_TOOLS.has(lower) || grokXReadTool(lower);
}

/**
 * Whether a call is one of operad's own MCP tools, which run outside the
 * profile (ADR 0023 D7, ADR 0024 D6). The server is named exactly `operad`, as
 * agy reads it: a bot's own server called `Operad` is another server.
 */
function operadMcp(toolName: string, args: Record<string, unknown>): boolean {
  const mcp = mcpCallOf(args);
  if (mcp !== undefined) return mcp.server === "operad";
  return toolName.startsWith("operad__") || toolName.startsWith("mcp__operad__");
}

/** One Grok tool call as the access-match call it stands for. */
export function mapGrokCall(
  toolName: string,
  args: Record<string, unknown>,
): { readonly mapped: string; readonly input: Record<string, unknown> } {
  const mcp = mcpCallOf(args);
  if (mcp !== undefined) return { mapped: MCP_TOOL, input: { server: mcp.server, tool: mcp.tool } };
  switch (toolName.toLowerCase()) {
    case "run_terminal_command":
    case "shell":
    case "bash":
      return { mapped: "bash", input: args };
    case "read_file":
      return { mapped: "read", input: pathInput(args) };
    case "write":
      return { mapped: "write", input: pathInput(args) };
    case "search_replace":
    case "hashline_edit":
    case "strreplace":
    case "edit":
      return { mapped: "edit", input: pathInput(args) };
    case "list_dir":
    case "list":
      return { mapped: "ls", input: pathInput(args) };
    case "grep":
      return { mapped: "grep", input: pathInput(args) };
    default: {
      const split = toolName.indexOf("__");
      if (split > 0 && split + 2 < toolName.length) {
        return {
          mapped: MCP_TOOL,
          input: { server: toolName.slice(0, split), tool: toolName.slice(split + 2) },
        };
      }
      return { mapped: toolName.toLowerCase(), input: args };
    }
  }
}

const DENIED = (reason: string, rule?: string): Verdict => ({
  allow: false,
  reason,
  ...(rule === undefined ? {} : { rule }),
});

/** The tools the profile judges by a path, and the tools it judges at all. */
const PATH_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const KNOWN_TOOLS = new Set(["bash", ...PATH_TOOLS, MCP_TOOL]);

/** The access verdict for one Grok tool call. */
export function grokVerdict(
  profile: AccessProfile,
  toolName: string,
  args: unknown,
  cwd: string,
  options: { readonly ownServers?: readonly string[] | undefined } = {},
): { readonly call: ToolCall; readonly verdict: Verdict } {
  const record = isRecord(args) ? args : {};
  const mcp = mcpCallOf(record);
  const judged = mcp === undefined ? record : mcp.input;
  const named = mcp === undefined ? toolName : `${mcp.server}__${mcp.tool}`;
  const mapped = mapGrokCall(named, judged);
  const call: ToolCall = { tool: mapped.mapped, input: mapped.input, cwd };
  // Operad's own tools run outside the profile, as they do in every harness.
  if (operadMcp(named, record)) return { call, verdict: { allow: true } };
  if (grokNetworkTool(named, record, options.ownServers ?? [])) return { call, verdict: { allow: true } };
  if (!KNOWN_TOOLS.has(mapped.mapped)) {
    return {
      call,
      verdict: DENIED(
        `is refused: Grok's tool "${toolName}" is not one the access profile can judge`,
        "unknown tool",
      ),
    };
  }
  if (PATH_TOOLS.has(mapped.mapped) && typeof mapped.input["path"] !== "string") {
    // A path tool whose path this harness cannot read is judged on nothing.
    return { call, verdict: DENIED(`is refused: Grok's tool "${toolName}" named no path to judge`, "no path") };
  }
  return { call, verdict: match(profile, call) };
}
