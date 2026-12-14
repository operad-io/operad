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
import { type AccessProfile, type ToolCall, type Verdict } from "@operad-io/access-match";
/** An MCP tool call as Grok writes it: the qualified `server__tool` name and its input. */
export interface GrokMcpCall {
    readonly server: string;
    readonly tool: string;
    readonly input: Record<string, unknown>;
}
/** The MCP call one raw input is, when it is one. */
export declare function mcpCallOf(args: Record<string, unknown>): GrokMcpCall | undefined;
/**
 * The name of the tool a permission request or a tool update is about. Grok's
 * MCP calls name the qualified tool itself; its own tools are named in
 * `_meta`, and the title is read when that is absent.
 */
export declare function grokToolNameOf(toolCall: Readonly<Record<string, unknown>>): string | undefined;
/** The built-in X tools that only read, as Grok's own tool set names them. */
export declare const GROK_X_READ_TOOLS: readonly ["x_search", "x_keyword_search", "x_semantic_search", "x_user_search", "x_thread_fetch"];
/** Whether a tool name is one of Grok's built-in X read tools. */
export declare function grokXReadTool(name: string): boolean;
/** Whether a call is one of Grok's read-only network tools. */
export declare function grokNetworkTool(toolName: string): boolean;
/** One Grok tool call as the access-match call it stands for. */
export declare function mapGrokCall(toolName: string, args: Record<string, unknown>): {
    readonly mapped: string;
    readonly input: Record<string, unknown>;
};
/** The access verdict for one Grok tool call. */
export declare function grokVerdict(profile: AccessProfile, toolName: string, args: unknown, cwd: string): {
    readonly call: ToolCall;
    readonly verdict: Verdict;
};
