/**
 * A command usage written as `<first> | <second>`: the CLI and the MCP tools
 * split it the same way, so both list the same subcommands.
 */

/** The separator a command's usage uses between its subcommands. */
export const SUBCOMMAND_SEPARATOR = " | ";

/** Splits a usage at its top-level ` | ` separators, never inside parentheses. */
export function splitCommandUsage(args: string): readonly string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < args.length) {
    if (depth === 0 && args.startsWith(SUBCOMMAND_SEPARATOR, index)) {
      parts.push(args.slice(start, index));
      index += SUBCOMMAND_SEPARATOR.length;
      start = index;
      continue;
    }
    const char = args[index];
    if (char === "(") depth += 1;
    else if (char === ")" && depth > 0) depth -= 1;
    index += 1;
  }
  parts.push(args.slice(start));
  return parts;
}
