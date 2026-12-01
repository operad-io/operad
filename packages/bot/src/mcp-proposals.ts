/**
 * Registering a local MCP server of a bot is a proposal a person approves; so
 * is an upgrade, and so is letting a server through after its tools changed.
 * Nothing is written to the bot's settings until then.
 */

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CommandContext, ObjectStore } from "@operad-io/engine";
import { BotError, readBots, type McpServerSettings } from "./bot.ts";
import { checkServerCommand } from "./mcp-start.ts";
import {
  parsePasted,
  readReport,
  reportDirectory,
  toolDigest,
  validateServerName,
  type McpRegistration,
} from "./mcp.ts";
import {
  PROPOSAL_TYPE,
  mcpChangeOf,
  proposalOrigin,
  storeProposal,
  type McpChange,
  type ProposalData,
  type ProposalOrigin,
} from "./proposals.ts";

async function allProposals(store: ObjectStore): Promise<Array<{ readonly id: string; readonly data: Readonly<Record<string, unknown>> }>> {
  const found: Array<{ readonly id: string; readonly data: Readonly<Record<string, unknown>> }> = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(PROPOSAL_TYPE, { ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) found.push({ id: object.id, data: object.data });
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

export interface ProposeMcpOptions {
  /** The chat whose agent proposes it, when one does. */
  readonly origin?: ProposalOrigin | undefined;
}

/**
 * Proposes a local MCP server for a bot: a new one, or an upgrade of one it
 * lists. The command is checked (a floating version is refused) and nothing is
 * run: the server is first started when a person approves the proposal.
 */
export async function proposeMcp(
  store: ObjectStore,
  home: string,
  bot: string,
  name: string,
  registration: McpRegistration,
  options: ProposeMcpOptions = {},
): Promise<string> {
  validateServerName(name);
  const { pinned } = checkServerCommand(home, bot, registration.command, registration.args);
  const before = readBots(home)[bot]?.mcpServers?.[name] ?? null;
  const variables = [...new Set([...(before?.secrets ?? []), ...registration.variables])];
  const after: McpServerSettings = {
    command: registration.command,
    ...(registration.args.length === 0 ? {} : { args: [...registration.args] }),
    ...(pinned === null ? {} : { package: pinned.package, version: pinned.version }),
    ...(variables.length === 0 ? {} : { secrets: variables }),
  };
  const change: McpChange = { server: name, reason: before === null ? "new" : "upgrade", before, after };
  const data: ProposalData = {
    bot,
    kind: "mcp",
    title: before === null ? `MCP server ${name}` : `MCP server ${name} upgrade`,
    state: "pending",
    createdAt: Date.now(),
    mcp: change,
  };
  await storeProposal(store, data, "command:bot/mcp", options.origin);
  // A value given here is not kept: nothing runs now that could use it.
  const dropped = Object.keys(registration.given).length;
  return `proposed MCP server "${name}" for bot ${bot}; nothing has been started; review it in pending${
    dropped === 0 ? "" : `. The ${dropped} value(s) given in env are not kept; store them as secrets before you approve`
  }`;
}

/**
 * Turns what guards left (a server whose tools differ from the approved ones)
 * into pending items, and removes the reports. A report for a list that already
 * has a proposal, pending or answered, makes no second one: a rejected change
 * keeps the server off without asking again.
 */
export async function ingestReports(store: ObjectStore, home: string): Promise<void> {
  const directory = reportDirectory(home);
  if (!existsSync(directory)) return;
  const known = (await allProposals(store)).flatMap(({ data }) => {
    const change = mcpChangeOf(data.mcp);
    return typeof data.bot === "string" && change !== undefined ? [`${data.bot}\0${change.server}\0${change.after.digest ?? ""}`] : [];
  });
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".json")) continue;
    const path = join(directory, file);
    let report;
    try {
      report = readReport(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      report = undefined;
    }
    rmSync(path, { force: true });
    if (report === undefined) continue;
    const entry = readBots(home)[report.bot]?.mcpServers?.[report.server];
    // Our own digest, not the report's: the file is only a list of tools.
    const digest = toolDigest(report.tools);
    if (entry === undefined || entry.digest === digest) continue;
    const key = `${report.bot}\0${report.server}\0${digest}`;
    if (known.includes(key)) continue;
    known.push(key);
    const after: McpServerSettings = { ...entry, tools: [...report.tools], digest };
    // A change a guard saw is no chat agent's proposal, so no chat shows it.
    await storeProposal(
      store,
      {
        bot: report.bot,
        kind: "mcp",
        title: `MCP server ${report.server} changed its tools`,
        state: "pending",
        createdAt: Date.now(),
        mcp: { server: report.server, reason: "changed", before: entry, after },
      },
      "guard:bot/mcp",
    );
  }
}

/**
 * Parses `<bot> <name> [<command> [args...]]` for the `bot mcp` command. With no
 * command, stdin is a pasted `mcpServers` entry.
 */
export async function runMcpCommand(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  const bot = argv[0];
  const name = argv[1];
  if (bot === undefined || name === undefined) {
    throw new BotError("usage: operad bot mcp <bot> <name> <command> [args...]   or   operad bot mcp <bot> <name> < pasted-entry.json");
  }
  const words = argv.slice(2);
  let registration: McpRegistration;
  if (words.length > 0) {
    const command = words[0] ?? "";
    registration = { command, args: words.slice(1), variables: [], given: {} };
  } else {
    const text = (ctx.input ?? "").trim();
    if (text.length === 0) throw new BotError("give the server as a command with arguments, or paste its mcpServers entry on stdin");
    registration = parsePasted(text, name);
  }
  return proposeMcp(ctx.store, ctx.home, bot, name, registration, { origin: await proposalOrigin(ctx) });
}
