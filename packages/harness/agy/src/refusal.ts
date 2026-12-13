/**
 * Antigravity's tool calls as the calls the shared access profile judges: its
 * file tools name a `Path`, its shell tool a `CommandLine`, and a subagent is
 * its own agent. The ACP step reads the verdict so it can tell a deny from an
 * ask.
 */

import { MCP_TOOL, match, type AccessProfile, type ToolCall, type Verdict } from "@operad-io/access-match";
import { isRecord } from "@operad-io/engine";

/** The first string among `names`, as Antigravity writes its argument keys. */
function field(args: Record<string, unknown>, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = args[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/**
 * The keys Antigravity's own tool schemas put a path under, beside the ones a
 * bot's MCP tool and an older build use: `view_file` reads `AbsolutePath`,
 * `list_dir` a `DirectoryPath`, and `grep_search` and `find_by_name` a
 * `SearchPath` or a `SearchDirectory`.
 */
const PATH_KEYS = [
  "Path",
  "path",
  "file_path",
  "FilePath",
  "TargetFile",
  "AbsolutePath",
  "DirectoryPath",
  "SearchPath",
  "SearchDirectory",
] as const;

/** The path an Antigravity file call names, with the same path under the lower-case key. */
function pathInput(args: Record<string, unknown>): Record<string, unknown> {
  const path = field(args, ...PATH_KEYS);
  return path === undefined ? args : { ...args, path };
}

/** The command an Antigravity shell call names. */
function commandInput(args: Record<string, unknown>): Record<string, unknown> {
  const command = field(args, "CommandLine", "command", "Command", "cmd");
  return command === undefined ? args : { ...args, command };
}

/**
 * The tools that neither run a command nor name a file, so no deny rule can
 * apply to them: a subagent is judged by the calls it makes itself, and the
 * agent's own web tools name no path (a web fetch it chose was observed to run
 * as `run_command`, which is judged).
 */
const INERT_TOOLS = new Set(["invoke_subagent", "read_url_content", "search_web"]);

/**
 * Whether a call is one of operad's own MCP tools, which run outside the
 * profile. The server is named exactly, as another server may be called
 * `Operad` and is not operad's.
 */
function operadMcp(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName.toLowerCase() === "call_mcp_tool") {
    const server = field(args, "ServerName", "server", "serverName");
    if (server !== undefined && server === "operad") return true;
  }
  return toolName.startsWith("operad__") || toolName.startsWith("mcp__operad__");
}

/** One Antigravity tool call as the access-match call it stands for. */
export function mapAgyCall(
  toolName: string,
  args: Record<string, unknown>,
): { readonly mapped: string; readonly input: Record<string, unknown> } {
  const lower = toolName.toLowerCase();
  switch (lower) {
    case "run_command":
    case "run_shell_command":
    case "shell":
      return { mapped: "bash", input: commandInput(args) };
    case "read_file":
    case "read_multiple_files":
    case "view_file":
      return { mapped: "read", input: pathInput(args) };
    case "write_file":
    case "write_to_file":
      return { mapped: "write", input: pathInput(args) };
    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content":
      return { mapped: "edit", input: pathInput(args) };
    case "list_directory":
    case "list_dir":
      return { mapped: "ls", input: pathInput(args) };
    case "search_files":
    case "find_by_name":
      return { mapped: "find", input: pathInput(args) };
    case "grep_search":
      return { mapped: "grep", input: pathInput(args) };
    case "call_mcp_tool": {
      const server = field(args, "ServerName", "server", "serverName");
      const tool = field(args, "ToolName", "tool", "toolName");
      if (server !== undefined && tool !== undefined) {
        return { mapped: MCP_TOOL, input: { server, tool } };
      }
      return { mapped: lower, input: args };
    }
    default: {
      const split = toolName.indexOf("__");
      if (split > 0 && split + 2 < toolName.length) {
        return {
          mapped: MCP_TOOL,
          input: { server: toolName.slice(0, split), tool: toolName.slice(split + 2) },
        };
      }
      return { mapped: lower, input: args };
    }
  }
}

const DENIED = (reason: string, rule?: string): Verdict => ({
  allow: false,
  reason,
  ...(rule === undefined ? {} : { rule }),
});

/** The access verdict for one Antigravity tool call. */
export function agyVerdict(
  profile: AccessProfile,
  toolName: string,
  args: unknown,
  cwd: string,
): { readonly call: ToolCall; readonly verdict: Verdict } {
  const lower = toolName.toLowerCase();
  const record = isRecord(args) ? args : {};
  const mapped = mapAgyCall(toolName, record);
  const call: ToolCall = { tool: mapped.mapped, input: mapped.input, cwd };
  if (operadMcp(toolName, record)) return { call, verdict: { allow: true } };
  if (INERT_TOOLS.has(lower)) return { call, verdict: { allow: true } };
  if (
    mapped.mapped !== "bash" &&
    mapped.mapped !== "read" &&
    mapped.mapped !== "write" &&
    mapped.mapped !== "edit" &&
    mapped.mapped !== "grep" &&
    mapped.mapped !== "find" &&
    mapped.mapped !== "ls" &&
    mapped.mapped !== MCP_TOOL
  ) {
    return {
      call,
      verdict: DENIED(
        `is refused: Antigravity's tool "${toolName}" is not one the access profile can judge`,
        "unknown tool",
      ),
    };
  }
  return { call, verdict: match(profile, call) };
}
