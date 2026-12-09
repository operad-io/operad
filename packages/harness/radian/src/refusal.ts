/**
 * Radian's tool calls as the calls the shared access profile judges: its own
 * tool names, a patch's every path, operad's tools, and a user's MCP tools.
 * `radianRefusal` is the old one-shot answer; the ACP step reads the verdict so
 * it can tell a deny from an ask.
 */

import { match, MCP_TOOL, type AccessProfile, type ToolCall, type Verdict } from "@operad-io/access-match";
import { isRecord } from "@operad-io/engine";

/** One radian tool call as the access-match call it stands for. */
export function mapRadianCall(
  toolName: string,
  args: Record<string, unknown>,
): { readonly mapped: string; readonly input: Record<string, unknown> } {
  const lower = toolName.toLowerCase();
  let mapped = lower;
  let input: Record<string, unknown> = args;
  if (lower === "shell") mapped = "bash";
  else if (lower === "patch") mapped = "edit";
  else if (lower === "glob") {
    mapped = "find";
    const where = typeof args.path === "string" && args.path.length > 0 ? args.path : args.pattern;
    input = typeof where === "string" ? { ...args, path: where } : args;
  } else if (lower === "list") mapped = "ls";
  else if (!["bash", "read", "write", "edit", "grep", "find", "ls"].includes(lower) && typeof args.path === "string") {
    mapped = "read";
  }
  return { mapped, input };
}

/** What to tell the agent after a refusal in a read-only directory. */
export const READ_ONLY_ADVICE = "Do not retry it; tell the person what you want to change, and they can open a worktree for it.";

/** The tools that only read, in a read-only directory (radian's names). */
const READ_ONLY_TOOLS = new Set(["read", "glob", "grep", "list", "memory_search", "ask_user", "skill", "job"]);

/** The server id of operad's own tools: its tools are `operad__<tool>`. */
const OPERAD_TOOL_PREFIX = "operad__";

/** Every path a `patch` call names: its own `path` and the `path` of each edit. */
function patchPaths(args: Record<string, unknown>): readonly string[] {
  const paths: string[] = [];
  const own = args.path ?? args.file_path;
  if (typeof own === "string" && own.length > 0) paths.push(own);
  for (const key of ["edits", "files", "patches"]) {
    const list = args[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const path = entry.path ?? entry.file_path;
      if (typeof path === "string" && path.length > 0) paths.push(path);
    }
  }
  return paths;
}

function describe(profile: AccessProfile, verdict: { readonly rule?: string | undefined; readonly ask?: true | undefined }): string {
  if (verdict.rule === "readOnly" || (verdict.ask === true && profile.readOnly === true)) {
    return `is refused: this chat is read-only here. ${READ_ONLY_ADVICE}`;
  }
  return verdict.rule === undefined
    ? "is refused by the access profile"
    : `is refused by the access profile (rule: ${verdict.rule.replace(/\s+/g, " ").slice(0, 120)})`;
}

const DENIED = (reason: string, rule?: string): Verdict => ({
  allow: false,
  reason,
  ...(rule === undefined ? {} : { rule }),
});

/**
 * The access verdict for one radian tool call. The result carries the
 * access-match call too, so a caller can use the same call for a grant or a
 * log summary. A patch is judged on every path it names, a read-only directory
 * lets only reading tools and operad's tools run, and an MCP tool is judged by
 * its server and tool.
 */
export function radianVerdict(
  profile: AccessProfile,
  toolName: string,
  args: unknown,
  cwd: string,
): { readonly call: ToolCall; readonly verdict: Verdict } {
  const lower = toolName.toLowerCase();
  const record = isRecord(args) ? args : {};
  const mapped = mapRadianCall(toolName, record);
  const call: ToolCall = { tool: mapped.mapped, input: mapped.input, cwd };

  if (profile.readOnly === true && !lower.startsWith(OPERAD_TOOL_PREFIX) && lower !== "shell" && !READ_ONLY_TOOLS.has(lower)) {
    return {
      call,
      verdict: DENIED(
        lower === "write" || lower === "patch"
          ? `is refused: this chat is read-only here. ${READ_ONLY_ADVICE}`
          : `is refused: this chat is read-only here and only reading tools and operad's tools run. ${READ_ONLY_ADVICE}`,
        "readOnly",
      ),
    };
  }
  if (lower === "patch") {
    const paths = patchPaths(record);
    if (paths.length === 0) {
      return { call, verdict: DENIED("is refused: it names no file, so the access profile cannot judge it") };
    }
    for (const path of paths) {
      const verdict = match(profile, { tool: "edit", input: { path }, cwd });
      if (!verdict.allow) return { call: { tool: "edit", input: { path }, cwd }, verdict };
    }
    return { call: { tool: "edit", input: { path: paths[0] ?? "" }, cwd }, verdict: { allow: true } };
  }
  if (lower.startsWith(OPERAD_TOOL_PREFIX)) return { call, verdict: { allow: true } };
  // A tool of another MCP server is `<server>__<tool>`; it is judged by server and tool.
  const split = toolName.indexOf("__");
  if (split > 0 && split + 2 < toolName.length) {
    const server = toolName.slice(0, split);
    const tool = toolName.slice(split + 2);
    const mcpCall: ToolCall = { tool: MCP_TOOL, input: { server, tool }, cwd };
    return { call: mcpCall, verdict: match(profile, mcpCall) };
  }
  return { call, verdict: match(profile, call) };
}

/**
 * Why the access profile refuses a radian tool call, or undefined when it lets
 * it run. A call that would ask is refused too, which is what the old hook did.
 */
export function radianRefusal(profile: AccessProfile, toolName: string, args: unknown, cwd: string): string | undefined {
  const { verdict } = radianVerdict(profile, toolName, args, cwd);
  if (verdict.allow) return undefined;
  if (verdict.ask === true) return describe(profile, verdict);
  return describe(profile, verdict);
}

export { describe };
