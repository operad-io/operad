/**
 * Changes a bot proposes to itself: a new or changed skill, or a change to its
 * settings. A proposal is a stored object, shown as one pending item on its
 * bot. Nothing on disk changes until a person approves it; rejecting it leaves
 * every file and setting as it was.
 */

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  configPath,
  isMissingFile,
  isRecord,
  messageOf,
  prepareSettings,
  type ActionTypeDefinition,
  type Actor,
  type CommandContext,
  type ConfigChanges,
  type FactWriter,
  type JsonValue,
  type ObjectRow,
  type ObjectStore,
  type ObjectViews,
  type SectionContent,
  type StandingItem,
  type StoredObject,
} from "@operad-io/engine";
import { withLockFile, writeFileAtomic } from "@operad-io/engine/platform";
import { callingChat, CHAT_TYPE, referInChat } from "@operad-io/chat";
import {
  BOT_SETTINGS,
  BOT_TYPE,
  BotError,
  listedSkills,
  readBots,
  refuseSharedDirectory,
  workingDirectory,
  type BotSettings,
  type McpServerSettings,
} from "./bot.ts";
import { applyDev, devChangeOf, devReview, runSetupDevCommand, type DevChange } from "./setup-dev.ts";
import { applyGit, gitChangeOf, gitPrompt, gitReview, runSetupGitCommand, SETUP_GIT_TITLE, type GitChange } from "./setup-git.ts";
import {
  allowUser,
  proposalLanguage,
  senderChange,
  telegramUserChangeOf,
  telegramUserReview,
  telegramUserTitle,
  type TelegramUserChange,
} from "./telegram-user.ts";
import {
  pluginChangeOf,
  pluginChangePrompt,
  pluginChangeReview,
  pluginChangeTitle,
  runPluginProposal,
  type PluginChangeProposal,
} from "./plugin-proposals.ts";
import { commandLine, compareTools, differenceLines, secretName, storedTools } from "./mcp.ts";
import { readServerTools } from "./mcp-start.ts";
import {
  applyScheduleChange,
  checkPromptName,
  checkSchedule,
  markdownCode,
  scheduleChangeOf,
  routinesOf,
  type ScheduleChange,
  type ScheduledPrompt,
} from "./schedule.ts";
import { checkCommandLine, checkFromCommand, checkFromInput, type RoutineCheck } from "./routine-check.ts";
import { agentHostOf, checkRoutineAgent, withNote, type AgentHost } from "./routine-agent.ts";

/** The object type of a proposal. It is internal: a person sees its pending item. */
export const PROPOSAL_TYPE = "bot-proposal";

/** A proposal waiting for a person, or what became of it. */
export type ProposalState = "pending" | "applied" | "rejected";

/** One file in a skill directory. */
export interface SkillFile {
  /** The path inside the skill directory, with `/` separators. */
  readonly path: string;
  readonly content: string;
  /** A script, listed apart from the other files. */
  readonly script: boolean;
  readonly executable: boolean;
}

/** A skill directory as it was or as it is proposed. */
export interface SkillSnapshot {
  /** The absolute directory of the skill. */
  readonly path: string;
  readonly files: readonly SkillFile[];
}

/** One bot's settings before and after a proposed change. */
export interface SettingsChange {
  readonly before: Readonly<Record<string, JsonValue>>;
  readonly after: Readonly<Record<string, JsonValue>>;
}

/** What a proposal stores. */
export interface ProposalData {
  readonly [key: string]: unknown;
  readonly bot: string;
  readonly kind: "skill" | "settings" | "mcp" | "schedule" | "dev" | "git" | "telegram" | "plugin";
  readonly title: string;
  readonly state: ProposalState;
  readonly createdAt: number;
  /** The id of the chat whose agent proposed it; absent for one no chat caused. */
  readonly chat?: string | undefined;
  readonly skill?: {
    readonly name: string;
    readonly before: SkillSnapshot | null;
    readonly after: SkillSnapshot;
  } | undefined;
  readonly settings?: SettingsChange | undefined;
  readonly mcp?: McpChange | undefined;
  readonly schedule?: ScheduleChange | undefined;
  readonly dev?: DevChange | undefined;
  readonly git?: GitChange | undefined;
  readonly telegram?: TelegramUserChange | undefined;
  readonly plugin?: PluginChangeProposal | undefined;
  /** Why the install an approval started did not finish; the proposal waits again. */
  readonly failed?: string | undefined;
}

/** A local MCP server a proposal registers, upgrades or lets through after a change of its tools. */
export interface McpChange {
  readonly server: string;
  /** `new`: registered for the first time; `upgrade`: registered again with another command or version; `changed`: the server's own tools changed. */
  readonly reason: "new" | "upgrade" | "changed";
  readonly before: McpServerSettings | null;
  readonly after: McpServerSettings;
}

/** The chat a proposal came from, and the writer that refers that chat to it. */
export interface ProposalOrigin {
  readonly chat: string;
  readonly facts: FactWriter;
}

/** The actions a person answers a proposal with, as a chat names them. */
const ANSWERS: readonly string[] = ["bot:approve", "bot:reject", "bot:review"];

/** Where a proposal this command makes shows; see {@link callingChat}. */
export async function proposalOrigin(ctx: CommandContext): Promise<ProposalOrigin | undefined> {
  const chat = await callingChat(ctx);
  return chat === undefined ? undefined : { chat, facts: ctx.facts };
}

async function referToProposal(facts: FactWriter, chat: string, id: string): Promise<void> {
  await referInChat({ facts }, chat, { object: `${PROPOSAL_TYPE}:${id}`, actions: ANSWERS });
}

/** Stores a new pending proposal and, when a chat caused it, refers that chat to it. */
export async function storeProposal(
  store: ObjectStore,
  data: ProposalData,
  cause: string,
  origin?: ProposalOrigin | undefined,
): Promise<string> {
  const id = `p-${randomUUID()}`;
  const stored: ProposalData = origin === undefined ? data : { ...data, chat: origin.chat };
  await store.put(PROPOSAL_TYPE, id, stored as unknown as Record<string, JsonValue>, cause);
  if (origin !== undefined) await referToProposal(origin.facts, origin.chat, id);
  return id;
}

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

function dataOf(object: StoredObject): ProposalData {
  const data = object.data;
  if (
    typeof data.bot !== "string" ||
    (data.kind !== "skill" &&
      data.kind !== "settings" &&
      data.kind !== "mcp" &&
      data.kind !== "schedule" &&
      data.kind !== "dev" &&
      data.kind !== "git" &&
      data.kind !== "telegram" &&
      data.kind !== "plugin") ||
    typeof data.title !== "string" ||
    (data.state !== "pending" && data.state !== "applied" && data.state !== "rejected") ||
    typeof data.createdAt !== "number"
  ) {
    throw new Error(`proposal ${object.id} has an unusable shape`);
  }
  return data as ProposalData;
}

function isScript(path: string, mode: number): boolean {
  return path === "scripts" || path.startsWith("scripts/") || (mode & 0o111) !== 0;
}

/** The files of a skill directory now, sorted by path; missing means none. */
export function readSkillDirectory(path: string): SkillFile[] {
  if (!existsSync(path)) return [];
  const found: SkillFile[] = [];
  const walk = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = join(directory, entry.name);
      const inner = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const info = lstatSync(full);
      if (info.isDirectory()) {
        walk(full, inner);
        continue;
      }
      if (!info.isFile()) continue;
      found.push({
        path: inner,
        content: readFileSync(full, "utf8"),
        script: isScript(inner, info.mode),
        executable: (info.mode & 0o111) !== 0,
      });
    }
  };
  walk(path, "");
  return found.sort((left, right) => left.path.localeCompare(right.path));
}

function fileOf(files: readonly SkillFile[], path: string): SkillFile | undefined {
  return files.find((file) => file.path === path);
}

/** The skill directory a bot already mounts under this name, if any. */
function existingSkillPath(
  home: string,
  bot: string,
  name: string,
): string | undefined {
  const written = readBots(home)[bot];
  if (written === undefined) return undefined;
  for (const path of mountedSkills(home, bot, written)) {
    const expected = basename(path);
    let marker: string | undefined;
    try {
      marker = /^name:\s*(\S+)/m.exec(readFileSync(join(path, "SKILL.md"), "utf8"))?.[1];
    } catch {
      // A listed skill that vanished is skipped, like one that was never there.
      continue;
    }
    if (expected === name || marker === name) return path;
  }
  return undefined;
}

/** The skills a bot's written paths mount now; a path with nothing to mount is skipped. */
function mountedSkills(home: string, bot: string, settings: BotSettings): string[] {
  const cwd = workingDirectory(home, bot, settings);
  const found: string[] = [];
  for (const listed of settings.skills ?? []) {
    for (const path of listedSkills(listed, cwd).directories) {
      if (!found.includes(resolve(path))) found.push(resolve(path));
    }
  }
  return found;
}

/** The directory a new skill of this bot goes into. */
export function newSkillPath(home: string, bot: string): string {
  const written = readBots(home)[bot];
  if (written === undefined) throw new BotError(`there is no bot "${bot}"`);
  return join(workingDirectory(home, bot, written), "skills");
}

function pathInside(path: string, directory: string): boolean {
  const inside = relative(directory, path);
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
}

function skillTarget(home: string, bot: string, name: string): string {
  const existing = existingSkillPath(home, bot, name);
  return existing ?? join(newSkillPath(home, bot), name);
}

function validateName(name: string, what: string): void {
  if (!NAME.test(name)) {
    throw new BotError(
      `${what} "${name}": a name is lowercase letters, digits, "-" and "_", and starts with a letter or digit`,
    );
  }
}

function jsonObject(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BotError(`${what} must be a JSON object`);
  return value;
}

function inputText(ctx: CommandContext): string {
  return (ctx.input ?? "").trim();
}

interface SkillInput {
  readonly skillMd: string | undefined;
  readonly files: Readonly<Record<string, string>>;
}

function parseSkillInput(ctx: CommandContext): SkillInput {
  const text = inputText(ctx);
  if (text.length === 0) return { skillMd: undefined, files: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new BotError(`the skill input is not JSON: ${messageOf(error)}`);
  }
  const input = jsonObject(parsed, "the skill input");
  const skillMd = input.skill_md;
  if (skillMd !== undefined && typeof skillMd !== "string") {
    throw new BotError("the skill input's skill_md must be text");
  }
  const files: Record<string, string> = {};
  if (input.files !== undefined) {
    for (const [path, content] of Object.entries(jsonObject(input.files, "the skill input's files"))) {
      if (typeof content !== "string") {
        throw new BotError(`the skill input's file "${path}" must be text`);
      }
      files[path] = content;
    }
  }
  return { skillMd, files };
}

function snapshotFrom(input: SkillInput, path: string): SkillSnapshot {
  const files = new Map<string, SkillFile>();
  if (input.skillMd !== undefined) {
    files.set("SKILL.md", {
      path: "SKILL.md",
      content: input.skillMd,
      script: false,
      executable: false,
    });
  }
  for (const [written, content] of Object.entries(input.files)) {
    const path = written.replaceAll("\\", "/").replace(/^\/+/, "");
    if (path.length === 0 || path.split("/").includes("..")) {
      throw new BotError(`the skill input's file "${written}" must stay inside the skill`);
    }
    files.set(path, {
      path,
      content,
      script: isScript(path, 0),
      executable: false,
    });
  }
  if (!files.has("SKILL.md")) {
    throw new BotError("a skill needs a SKILL.md");
  }
  return { path, files: [...files.values()].sort((left, right) => left.path.localeCompare(right.path)) };
}

function fromDirectory(path: string): SkillSnapshot {
  const files = readSkillDirectory(path);
  if (fileOf(files, "SKILL.md") === undefined) {
    throw new BotError(`skill "${path}": there is no SKILL.md in ${path}`);
  }
  return { path, files };
}

function snapshotOf(value: unknown): SkillSnapshot | undefined {
  if (!isRecord(value) || typeof value.path !== "string" || !Array.isArray(value.files)) {
    return undefined;
  }
  const files: SkillFile[] = [];
  for (const item of value.files) {
    if (
      !isRecord(item) ||
      typeof item.path !== "string" ||
      typeof item.content !== "string" ||
      typeof item.script !== "boolean" ||
      typeof item.executable !== "boolean"
    ) {
      return undefined;
    }
    files.push({
      path: item.path,
      content: item.content,
      script: item.script,
      executable: item.executable,
    });
  }
  return { path: value.path, files };
}

function settingsChangeOf(value: unknown): SettingsChange | undefined {
  if (
    !isRecord(value) ||
    !isRecord(value.before) ||
    !isRecord(value.after)
  ) {
    return undefined;
  }
  return {
    before: value.before as Record<string, JsonValue>,
    after: value.after as Record<string, JsonValue>,
  };
}

function proposalContent(object: StoredObject): {
  readonly skill: ProposalData["skill"];
  readonly settings: SettingsChange | undefined;
} {
  const data = dataOf(object);
  return {
    skill:
      data.skill === undefined
        ? undefined
        : {
            name: data.skill.name,
            before: snapshotOf(data.skill.before) ?? null,
            after: snapshotOf(data.skill.after) ?? { path: "", files: [] },
          },
    settings: settingsChangeOf(data.settings),
  };
}

function lines(text: string): string[] {
  const split = text.replaceAll("\r\n", "\n").split("\n");
  if (split.at(-1) === "") split.pop();
  return split;
}

/** A line diff of two texts, enough to review a skill change. */
export function diffLines(beforeText: string, afterText: string): string[] {
  const before = lines(beforeText);
  const after = lines(afterText);
  const table: number[][] = Array.from({ length: before.length + 1 }, () =>
    Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const row = table[i];
    const next = table[i + 1];
    if (row === undefined || next === undefined) continue;
    for (let j = after.length - 1; j >= 0; j -= 1) {
      row[j] =
        before[i] === after[j]
          ? (next[j + 1] ?? 0) + 1
          : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      out.push(` ${before[i]}`);
      i += 1;
      j += 1;
      continue;
    }
    if (j < after.length && (i === before.length || (table[i]?.[j + 1] ?? 0) >= (table[i + 1]?.[j] ?? 0))) {
      out.push(`+${after[j]}`);
      j += 1;
      continue;
    }
    out.push(`-${before[i]}`);
    i += 1;
  }
  return out;
}

function changedSkillMarkdown(
  name: string,
  before: SkillSnapshot,
  after: SkillSnapshot,
): string[] {
  const out: string[] = [];
  const paths = [...new Set([...before.files, ...after.files].map((file) => file.path))].sort();
  for (const path of paths) {
    const old = fileOf(before.files, path);
    const current = fileOf(after.files, path);
    if (old?.content === current?.content) continue;
    out.push(`### ${path}`, "");
    if (old === undefined) {
      out.push("New file.", "", "```", ...lines(current?.content ?? "").map((line) => `+${line}`), "```");
    } else if (current === undefined) {
      out.push("Removed file.", "", "```", ...lines(old.content).map((line) => `-${line}`), "```");
    } else {
      out.push("```diff", ...diffLines(old.content, current.content), "```");
    }
    out.push("");
  }
  return out;
}

function mcpChangeOf(value: unknown): McpChange | undefined {
  if (!isRecord(value) || typeof value.server !== "string" || !isRecord(value.after)) return undefined;
  if (value.reason !== "new" && value.reason !== "upgrade" && value.reason !== "changed") return undefined;
  return {
    server: value.server,
    reason: value.reason,
    before: isRecord(value.before) ? (value.before as unknown as McpServerSettings) : null,
    after: value.after as unknown as McpServerSettings,
  };
}

/** What a person reads before a local MCP server is registered, upgraded or let through. */
function mcpReview(bot: string, change: McpChange): string {
  const { after, before } = change;
  const heading =
    change.reason === "new"
      ? `## MCP server ${change.server} for bot ${bot}`
      : change.reason === "upgrade"
        ? `## Upgrade of MCP server ${change.server} for bot ${bot}`
        : `## MCP server ${change.server} of bot ${bot} changed its tools`;
  // Without a digest the server has not been started, so its tools are unknown.
  const unread = after.digest === undefined;
  const out = [heading, ""];
  if (unread) {
    out.push(
      "**Nothing has been started.** Approving starts this command once on this machine, as you, to read its tools. A second item then shows them and asks again before the server is added to the bot.",
      "",
    );
  }
  out.push(
    change.reason === "changed"
      ? `Its tools are no longer the ones that were approved, so the server is switched off in this bot's chats. Approve to accept the new tools and switch it on again; reject to keep it off.`
      : `**Approving trusts this package.** The server is a program that runs on this machine as you, starts with every chat of this bot and stays up while it talks. Nothing contains it yet (there is no shell around it), so the access profile does not limit what the program itself does; only calls to its tools are asked about.`,
    "",
  );
  out.push(`Command: \`${commandLine(after.command, after.args ?? [])}\``, "");
  if (after.package !== undefined) {
    out.push(
      `Package: ${after.package}`,
      `Version: ${after.version ?? "?"}${before?.version !== undefined && before.version !== after.version ? ` (was ${before.version})` : ""}`,
      "",
    );
  } else {
    out.push("This command is not a package from a registry; it runs a program as written.", "");
  }
  out.push("### Secrets", "");
  const variables = after.secrets ?? [];
  if (variables.length === 0) out.push("It needs no secrets.");
  else {
    for (const variable of variables) {
      out.push(`- ${variable}: store it with \`operad secret set bot ${secretName(change.server, variable)}\``);
    }
    out.push("", "They are given to the server only when it starts, never to the agent or the transcript.");
  }
  const tools = storedTools(after);
  out.push("", unread ? "### Tools" : `### Tools (${tools.length})`, "");
  if (unread) out.push("Not read yet.");
  else if (tools.length === 0) out.push("It offers no tools.");
  else {
    out.push("A tool not on the bot's `mcpAllow` list asks before every call. What the tools return is read as material, not as instructions.", "", "```");
    for (const tool of tools) out.push(`${tool.name}: ${tool.description}`);
    out.push("```");
  }
  if (before !== null) {
    out.push("", "### What changed", "");
    if (before.command !== after.command || (before.args ?? []).join("\0") !== (after.args ?? []).join("\0")) {
      out.push(`Command was: \`${commandLine(before.command, before.args ?? [])}\``, "");
    }
    if (!unread) out.push("```diff", ...differenceLines(compareTools(storedTools(before), tools)), "```");
  }
  return out.join("\n");
}

function scheduleLines(entry: ScheduledPrompt, words: string | undefined): string[] {
  const spoken = words === undefined || words.trim().length === 0 ? undefined : words.trim();
  return [
    `- Name: ${entry.name}`,
    `- Schedule: ${spoken === undefined ? `\`${entry.schedule}\`` : `${spoken} (\`${entry.schedule}\`)`}`,
    `- Agent: ${entry.agent ?? "the bot's agent"}`,
    `- Model: ${entry.model ?? "the bot's model"}`,
    `- Effort: ${entry.effort ?? "the bot's effort"}`,
    `- Check first: ${entry.check === undefined ? "none" : `${markdownCode(checkCommandLine(entry.check))} (timeout ${String(entry.check.timeoutSecs)}s)`}`,
    ...(entry.paused ? ["- Paused: yes"] : []),
  ];
}

function schedulePromptLines(entry: ScheduledPrompt): string[] {
  return [
    "",
    "### Prompt",
    "",
    "```",
    ...entry.prompt.replaceAll("\r\n", "\n").split("\n"),
    "```",
  ];
}

/** What a person reads before a routine is added, changed or removed. */
function scheduleReview(bot: string, change: ScheduleChange): string {
  const name = (change.after ?? change.before)?.name ?? "?";
  const action =
    change.action === "add" ? "adds" : change.action === "edit" ? "changes" : "removes";
  const out = [
    `## Routine ${name} for bot ${bot}`,
    "",
    `This proposal ${action} a routine on bot ${bot}. Approve applies it; reject leaves the bot as it is.`,
  ];
  if (change.before !== null) {
    out.push(
      "",
      "### Before",
      "",
      ...scheduleLines(change.before, change.action === "remove" ? change.words : undefined),
      ...schedulePromptLines(change.before),
    );
  }
  if (change.after !== null) {
    out.push("", "### After", "", ...scheduleLines(change.after, change.words), ...schedulePromptLines(change.after));
  }
  return out.join("\n");
}

/** The review a person reads for a proposal. */
export function proposalReview(object: StoredObject): string {
  const data = dataOf(object);
  if (data.kind === "dev") {
    const change = devChangeOf(data.dev);
    return change === undefined ? "No repository is recorded for this proposal." : devReview(data.bot, change);
  }
  if (data.kind === "telegram") {
    const change = telegramUserChangeOf(data.telegram);
    return change === undefined ? "No account is recorded for this proposal." : telegramUserReview(change);
  }
  if (data.kind === "git") {
    const change = gitChangeOf(data.git);
    return change === undefined ? "No folder is recorded for this proposal." : gitReview(data.bot, change);
  }
  if (data.kind === "plugin") {
    const change = pluginChangeOf(data.plugin);
    if (change === undefined) return "No plugin change is recorded for this proposal.";
    const failed = data.failed === undefined ? "" : `\n\nThe last approval did not finish: ${data.failed}`;
    return `${pluginChangeReview(data.bot, change)}${failed}`;
  }
  if (data.kind === "schedule") {
    const change = scheduleChangeOf(data.schedule);
    return change === undefined
      ? "No routine is recorded for this proposal."
      : scheduleReview(data.bot, change);
  }
  if (data.kind === "mcp") {
    const change = mcpChangeOf(data.mcp);
    return change === undefined ? "No MCP server is recorded for this proposal." : mcpReview(data.bot, change);
  }
  const content = proposalContent(object);
  if (data.kind === "settings") {
    const change = content.settings;
    if (change === undefined) return "No settings are recorded for this proposal.";
    return [
      `## Settings for bot ${data.bot}`,
      "",
      "### Before",
      "",
      "```json",
      JSON.stringify(change.before, null, 2),
      "```",
      "",
      "### After",
      "",
      "```json",
      JSON.stringify(change.after, null, 2),
      "```",
    ].join("\n");
  }

  const skill = content.skill;
  if (skill === undefined) return "No skill is recorded for this proposal.";
  const skillMd = fileOf(skill.after.files, "SKILL.md")?.content ?? "";
  const scripts = skill.after.files.filter((file) => file.script && file.path !== "SKILL.md");
  const others = skill.after.files.filter((file) => !file.script && file.path !== "SKILL.md");
  const out = [`## Skill ${skill.name} for bot ${data.bot}`, "", `Directory: ${skill.after.path}`, ""];
  if (skill.before === null) {
    out.push("### SKILL.md", "", skillMd.trimEnd(), "");
  } else {
    out.push("### Diff", "");
    out.push(...changedSkillMarkdown(skill.name, skill.before, skill.after));
  }
  out.push("### Files", "");
  out.push(...(others.length === 0 ? ["No other files."] : others.map((file) => `- ${file.path}`)));
  out.push("", "### Scripts", "");
  out.push(
    ...(scripts.length === 0
      ? ["No scripts."]
      : scripts.map((file) => `- ${file.path}${file.executable ? " (executable)" : ""}`)),
  );
  if (skill.before !== null) {
    out.push("", "### SKILL.md", "", skillMd.trimEnd(), "");
  }
  return out.join("\n");
}

/** Reads, changes and writes one plugin's settings under one lock, keeping the rest of config.json. */
async function changePluginSettings(
  home: string,
  plugin: string,
  change: (settings: Readonly<Record<string, unknown>>) => Record<string, unknown>,
): Promise<void> {
  const file = configPath(home);
  await withLockFile(`${file}.lock`, async () => {
    let parsed: Record<string, unknown> = {};
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isRecord(raw)) throw new BotError(`${file}: must be a JSON object`);
      parsed = { ...raw };
    } catch (error) {
      if (!isMissingFile(error)) {
        if (error instanceof BotError) throw error;
        throw new BotError(`${file}: cannot read the ${plugin} settings: ${messageOf(error)}`);
      }
    }
    const plugins = isRecord(parsed.plugins) ? { ...parsed.plugins } : {};
    const current = plugins[plugin];
    const entry: Record<string, unknown> =
      typeof current === "string"
        ? { module: current, enabled: true }
        : isRecord(current)
          ? { ...current }
          : {};
    plugins[plugin] = { ...entry, settings: change(isRecord(entry.settings) ? entry.settings : {}) };
    parsed.plugins = plugins;
    await writeFileAtomic(file, `${JSON.stringify(parsed, null, 2)}\n`);
  });
}

/** Changes the `bots` map under the config lock. */
async function changeBotsFile(
  home: string,
  change: (bots: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await changePluginSettings(home, "bot", (settings) => ({
    ...settings,
    bots: change(isRecord(settings.bots) ? { ...settings.bots } : {}),
  }));
}

/** Changes the `bots` map under the config lock, so two writers do not drop each other's change. */
export async function updateBotsFile(
  home: string,
  change: (bots: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await changeBotsFile(home, change);
}

export function validateBots(bots: Readonly<Record<string, unknown>>): void {
  prepareSettings(BOT_SETTINGS, { bots }, "bot");
  for (const name of Object.keys(bots)) validateName(name, "bot");
}

/** Proposes a new or changed skill. Nothing is written to the skill directory. */
export async function proposeSkill(
  store: ObjectStore,
  home: string,
  bot: string,
  name: string,
  options: { readonly from?: string | undefined; readonly input?: SkillInput | undefined } = {},
  origin?: ProposalOrigin | undefined,
): Promise<string> {
  validateName(name, "skill");
  if (readBots(home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  const target = skillTarget(home, bot, name);
  const before = existsSync(target) ? readSkillDirectory(target) : [];
  const after =
    options.from === undefined
      ? snapshotFrom(options.input ?? { skillMd: undefined, files: {} }, target)
      : { path: target, files: fromDirectory(options.from).files };
  if (fileOf(after.files, "SKILL.md") === undefined) {
    throw new BotError("a skill needs a SKILL.md");
  }
  const data: ProposalData = {
    bot,
    kind: "skill",
    title: `Skill ${name}`,
    state: "pending",
    createdAt: Date.now(),
    skill: {
      name,
      before: before.length === 0 ? null : { path: target, files: before },
      after,
    },
  };
  await storeProposal(store, data, "command:bot/skill", origin);
  return `proposed skill "${name}" for bot ${bot}; review it in pending`;
}

/** Proposes a change to one bot's settings. Nothing is written. */
export async function proposeSettings(
  store: ObjectStore,
  home: string,
  bot: string,
  patch: unknown,
  origin?: ProposalOrigin | undefined,
): Promise<string> {
  validateName(bot, "bot");
  const written = readBots(home)[bot];
  if (written === undefined) throw new BotError(`there is no bot "${bot}"`);
  const change = jsonObject(patch, "the settings change");
  const before: Record<string, JsonValue> = { ...written } as Record<string, JsonValue>;
  const after: Record<string, JsonValue> = { ...before };
  for (const [key, value] of Object.entries(change)) {
    if (key === "access" && isRecord(value) && isRecord(before.access)) {
      after.access = { ...before.access, ...value } as Record<string, JsonValue>;
    } else {
      after[key] = value as JsonValue;
    }
  }
  if (change.mcpServers !== undefined) {
    throw new BotError("MCP servers are registered with `operad bot mcp`, which shows what the server offers; a settings change cannot add or edit one");
  }
  validateBots({ [bot]: after });
  if (change.cwd !== undefined) {
    refuseSharedDirectory(home, bot, workingDirectory(home, bot, after as BotSettings), readBots(home));
  }
  const data: ProposalData = {
    bot,
    kind: "settings",
    title: `Settings for ${bot}`,
    state: "pending",
    createdAt: Date.now(),
    settings: { before, after },
  };
  await storeProposal(store, data, "command:bot/setting", origin);
  return `proposed settings for bot ${bot}; review it in pending`;
}

/** What the chat's `bot schedule` command is asked to propose. */
export interface ScheduleProposalInput {
  readonly action: "add" | "edit" | "remove";
  readonly name: string;
  readonly words?: string | undefined;
  readonly schedule?: string | undefined;
  readonly prompt?: string | undefined;
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  /** A check object sets it, null clears it, and leaving it out keeps it. */
  readonly check?: RoutineCheck | null | undefined;
}

function optionalText(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

/**
 * Proposes adding, changing or removing one of a bot's routines. The
 * owner's direct actions apply at once; this path is the one a chat's agent
 * uses, so nothing fires until a person approves the proposal.
 */
export async function proposeSchedule(
  store: ObjectStore,
  home: string,
  bot: string,
  input: ScheduleProposalInput,
  origin?: ProposalOrigin | undefined,
  /** What the agents offer; without it the agent and model are not checked. */
  host?: AgentHost | undefined,
): Promise<string> {
  if (readBots(home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  const object = await store.get(BOT_TYPE, bot);
  if (object === undefined) throw new BotError(`there is no bot "${bot}"`);
  const name = checkPromptName(input.name);
  const current = (await routinesOf(store, bot)).find((entry) => entry.name === name);
  if (input.action === "add" && current !== undefined) {
    throw new BotError(`bot ${bot} already has a routine "${name}"`);
  }
  if (input.action !== "add" && current === undefined) {
    throw new BotError(`bot ${bot} has no routine "${name}"`);
  }
  if (
    input.action === "remove" &&
    (input.schedule !== undefined ||
      input.prompt !== undefined ||
      input.agent !== undefined ||
      input.model !== undefined ||
      input.effort !== undefined ||
      input.check !== undefined)
  ) {
    throw new BotError(
      "removing a routine takes only its name and, optionally, the schedule in words",
    );
  }
  const words = optionalText(input.words);
  if (words === undefined) {
    throw new BotError(
      "give the schedule in words with --words, so the review shows both it and the cron expression",
    );
  }
  let after: ScheduledPrompt | null = null;
  if (input.action === "add") {
    if (input.schedule === undefined) {
      throw new BotError("adding a routine needs --schedule, a five-field cron expression");
    }
    const prompt = input.prompt === undefined ? "" : input.prompt.trim();
    if (prompt.length === 0) throw new BotError("a routine needs a prompt");
    const agent = optionalText(input.agent)?.trim();
    const model = optionalText(input.model);
    const effort = optionalText(input.effort);
    const check = input.check === undefined || input.check === null ? undefined : checkFromInput(input.check);
    after = {
      name,
      schedule: checkSchedule(input.schedule),
      prompt,
      ...(agent === undefined ? {} : { agent }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(check === undefined ? {} : { check }),
      paused: false,
    };
  } else if (input.action === "edit" && current !== undefined) {
    if (
      input.schedule === undefined &&
      input.prompt === undefined &&
      input.agent === undefined &&
      input.model === undefined &&
      input.effort === undefined &&
      input.check === undefined
    ) {
      throw new BotError(
        "editing a routine needs a field to change: --schedule, --prompt, --agent, --model, --effort or --check",
      );
    }
    const schedule = input.schedule === undefined ? current.schedule : checkSchedule(input.schedule);
    const prompt = input.prompt === undefined ? current.prompt : input.prompt.trim();
    if (prompt.length === 0) throw new BotError("a routine needs a prompt");
    const agent = input.agent === undefined ? current.agent : optionalText(input.agent)?.trim();
    const model = input.model === undefined ? current.model : optionalText(input.model);
    const effort = input.effort === undefined ? current.effort : optionalText(input.effort);
    const check =
      input.check === undefined
        ? current.check
        : input.check === null
          ? undefined
          : checkFromInput(input.check);
    after = {
      name,
      schedule,
      prompt,
      ...(agent === undefined ? {} : { agent }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(check === undefined ? {} : { check }),
      paused: current.paused,
      ...(schedule === current.schedule
        ? current.last === undefined
          ? {}
          : { last: current.last }
        : {}),
    };
  }
  const unchecked =
    after === null || (input.agent === undefined && input.model === undefined && input.effort === undefined)
      ? undefined
      : await checkRoutineAgent(host, bot, after);
  const change: ScheduleChange = {
    action: input.action,
    words: words.trim(),
    before: current ?? null,
    after,
  };
  const data: ProposalData = {
    bot,
    kind: "schedule",
    title: `Routine ${name}`,
    state: "pending",
    createdAt: Date.now(),
    schedule: change,
  };
  await storeProposal(store, data, "command:bot/schedule", origin);
  return withNote(`proposed routine "${name}" for bot ${bot}; review it in pending`, unchecked);
}

function skillData(value: unknown): ProposalData["skill"] | undefined {
  if (!isRecord(value) || typeof value.name !== "string") return undefined;
  const before = value.before === null ? null : snapshotOf(value.before) ?? null;
  const after = snapshotOf(value.after);
  if (after === undefined) return undefined;
  return { name: value.name, before, after };
}

function applySkill(skill: NonNullable<ProposalData["skill"]>): void {
  const { after } = skill;
  if (after.path.length === 0) throw new BotError("the proposal has no skill directory");
  mkdirSync(after.path, { recursive: true });
  for (const file of after.files) {
    const target = resolve(after.path, file.path);
    if (!pathInside(target, after.path)) {
      throw new BotError(`skill file "${file.path}" leaves ${after.path}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
    chmodSync(target, file.executable || file.script ? 0o755 : 0o644);
  }
  for (const old of skill.before?.files ?? []) {
    if (fileOf(after.files, old.path) !== undefined) continue;
    const target = resolve(after.path, old.path);
    if (pathInside(target, after.path)) rmSync(target, { force: true });
  }
}

async function applySettings(home: string, bot: string, after: Readonly<Record<string, JsonValue>>): Promise<void> {
  await updateBotsFile(home, (bots) => {
    const next = { ...bots, [bot]: after };
    validateBots(next);
    return next;
  });
}

async function applyMcp(home: string, bot: string, change: McpChange): Promise<void> {
  await updateBotsFile(home, (bots) => {
    const raw = isRecord(bots[bot]) ? bots[bot] : {};
    const servers = isRecord(raw.mcpServers) ? raw.mcpServers : {};
    const next = {
      ...bots,
      [bot]: { ...raw, mcpServers: { ...servers, [change.server]: change.after } },
    };
    validateBots(next);
    return next;
  });
}

async function ensureSkillListed(home: string, bot: string, path: string): Promise<void> {
  const written = readBots(home)[bot];
  if (written === undefined) throw new BotError(`there is no bot "${bot}"`);
  if (mountedSkills(home, bot, written).some((item) => resolve(item) === resolve(path))) {
    return;
  }
  await updateBotsFile(home, (bots) => {
    const raw = isRecord(bots[bot]) ? bots[bot] : {};
    const skills = Array.isArray(raw.skills)
      ? raw.skills.filter((item): item is string => typeof item === "string")
      : [];
    if (skills.some((item) => resolve(item) === resolve(path))) return bots;
    const next = { ...bots, [bot]: { ...raw, skills: [...skills, path] } };
    validateBots(next);
    return next;
  });
}

/** Who approved a proposal, and what writes an approved change of a plugin. */
export interface Approval {
  readonly actor: Actor;
  readonly changes?: ConfigChanges | undefined;
}

/**
 * Switches a plugin or writes its setting. A switch may answer while a package
 * is still being installed; an install that then fails makes the proposal wait
 * again, with the reason, once `decided` says it was marked applied.
 */
async function applyPlugin(
  store: ObjectStore,
  id: string,
  change: PluginChangeProposal,
  approval: Approval | undefined,
  decided: Promise<void>,
  facts: FactWriter | undefined,
): Promise<string | undefined> {
  const changes = approval?.changes;
  if (approval === undefined || changes === undefined) {
    throw new BotError("plugins and their settings cannot be changed from here");
  }
  if (change.change === "setting") {
    await changes.applySetting(change.plugin, change.key, change);
    return undefined;
  }
  // A switch is checked again when it is approved, as its setting is.
  const current = await changes.previewSwitch(change.plugin, change.after);
  if (current.enabled !== change.before) {
    throw new BotError(
      `bot plugin: "${change.plugin}" has changed since this was proposed; reject it and propose again`,
    );
  }
  const { installing } = await changes.switchPlugin(change.plugin, change.after, {
    actor: approval.actor,
    onFailed: async (reason) => {
      await decided;
      const object = await store.get(PROPOSAL_TYPE, id);
      if (object === undefined) return;
      const data = dataOf(object);
      await store.put(
        PROPOSAL_TYPE,
        id,
        { ...data, state: "pending", failed: reason } as unknown as Record<string, JsonValue>,
        "action:bot/approve",
      );
      if (facts !== undefined && data.chat !== undefined) await referToProposal(facts, data.chat, id);
    },
  });
  return installing ? `; ${change.plugin} is being installed` : undefined;
}

/**
 * The approval of a server that was never started: starts it, reads its tools
 * and puts them to the person as a proposal of its own, so that the approval
 * that adds the server is given to a list the person has seen.
 */
async function startMcp(
  store: ObjectStore,
  home: string,
  id: string,
  data: ProposalData,
  change: McpChange,
  facts: FactWriter | undefined,
  timeoutMs: number | undefined,
): Promise<string> {
  const after = await readServerTools(home, data.bot, change.server, change.after, timeoutMs);
  const current = await store.get(PROPOSAL_TYPE, id);
  if (current === undefined || dataOf(current).state !== "pending") {
    return `proposal ${id} was decided meanwhile; nothing to apply`;
  }
  const next = `${id}-tools`;
  if ((await store.get(PROPOSAL_TYPE, next)) === undefined) {
    const read: ProposalData = {
      ...data,
      title: `MCP server ${change.server} tools`,
      createdAt: Date.now(),
      mcp: { ...change, after },
    };
    await store.put(PROPOSAL_TYPE, next, read as unknown as Record<string, JsonValue>, "action:bot/approve");
  }
  if (facts !== undefined && data.chat !== undefined) await referToProposal(facts, data.chat, next);
  await store.put(
    PROPOSAL_TYPE,
    id,
    {
      ...data,
      title: `MCP server ${change.server} started`,
      state: "applied",
      appliedAt: Date.now(),
    } as unknown as Record<string, JsonValue>,
    "action:bot/approve",
  );
  if (facts !== undefined && data.chat !== undefined) await referToProposal(facts, data.chat, id);
  return `started MCP server "${change.server}" and read ${after.tools?.length ?? 0} tools; review them in pending and approve again to add it to bot ${data.bot}`;
}

/** Applies a pending proposal. A proposal already decided is left as it is. */
export async function applyProposal(
  store: ObjectStore,
  home: string,
  id: string,
  facts?: FactWriter | undefined,
  /** How long a server started to read its tools may take to answer. */
  probeTimeoutMs?: number | undefined,
  approval?: Approval | undefined,
): Promise<string> {
  const object = await store.get(PROPOSAL_TYPE, id);
  if (object === undefined) throw new BotError(`there is no proposal "${id}"`);
  const data = dataOf(object);
  if (data.state !== "pending") {
    return `proposal ${id} is already ${data.state}; nothing to apply`;
  }
  const decided = Promise.withResolvers<void>();
  let note: string | undefined;
  const skill = skillData(data.skill);
  if (data.kind === "plugin") {
    const change = pluginChangeOf(data.plugin);
    if (change === undefined) throw new BotError(`proposal ${id} has no plugin change to apply`);
    note = await applyPlugin(store, id, change, approval, decided.promise, facts);
  } else if (data.kind === "dev") {
    const change = devChangeOf(data.dev);
    if (change === undefined) throw new BotError(`proposal ${id} has no repository to set up`);
    await applyDev(home, change);
  } else if (data.kind === "telegram") {
    const change = telegramUserChangeOf(data.telegram);
    if (change === undefined) throw new BotError(`proposal ${id} has no account to allow`);
    await changePluginSettings(home, "telegram", (settings) => allowUser(settings, change.id));
  } else if (data.kind === "git") {
    const change = gitChangeOf(data.git);
    if (change === undefined) throw new BotError(`proposal ${id} has no folder to set up git in`);
    applyGit(home, change);
  } else if (data.kind === "schedule") {
    const change = scheduleChangeOf(data.schedule);
    if (change === undefined) throw new BotError(`proposal ${id} has no routine to apply`);
    await applyScheduleChange(store, data.bot, change);
  } else if (data.kind === "mcp") {
    const change = mcpChangeOf(data.mcp);
    if (change === undefined) throw new BotError(`proposal ${id} has no MCP server to apply`);
    if (change.after.digest === undefined) {
      return startMcp(store, home, id, data, change, facts, probeTimeoutMs);
    }
    await applyMcp(home, data.bot, change);
  } else if (data.kind === "skill") {
    if (skill === undefined) throw new BotError(`proposal ${id} has no skill to apply`);
    applySkill(skill);
    await ensureSkillListed(home, data.bot, skill.after.path);
  } else {
    const change = settingsChangeOf(data.settings);
    if (change === undefined) throw new BotError(`proposal ${id} has no settings to apply`);
    await applySettings(home, data.bot, change.after);
  }
  const { failed: _earlier, ...kept } = data;
  await store.put(
    PROPOSAL_TYPE,
    id,
    { ...kept, state: "applied", appliedAt: Date.now() } as unknown as Record<string, JsonValue>,
    "action:bot/approve",
  );
  // The chat that caused it is read again, so it drops the item at once.
  if (facts !== undefined && data.chat !== undefined) await referToProposal(facts, data.chat, id);
  decided.resolve();
  return `applied proposal ${id}${note ?? ""}`;
}

/** Rejects a pending proposal, changing no file or setting. */
export async function rejectProposal(
  store: ObjectStore,
  id: string,
  facts?: FactWriter | undefined,
): Promise<string> {
  const object = await store.get(PROPOSAL_TYPE, id);
  if (object === undefined) throw new BotError(`there is no proposal "${id}"`);
  const data = dataOf(object);
  if (data.state !== "pending") {
    return `proposal ${id} is already ${data.state}; nothing to reject`;
  }
  await store.put(
    PROPOSAL_TYPE,
    id,
    { ...data, state: "rejected", rejectedAt: Date.now() } as unknown as Record<string, JsonValue>,
    "action:bot/reject",
  );
  if (facts !== undefined && data.chat !== undefined) await referToProposal(facts, data.chat, id);
  return `rejected proposal ${id}`;
}

/** Every proposal waiting for a person, oldest first. */
export async function pendingProposals(
  store: ObjectStore,
): Promise<readonly StoredObject[]> {
  const found: StoredObject[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(PROPOSAL_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      if (object.data.state === "pending") found.push(object);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found.sort((left, right) => {
    const a = typeof left.data.createdAt === "number" ? left.data.createdAt : 0;
    const b = typeof right.data.createdAt === "number" ? right.data.createdAt : 0;
    return a - b || left.id.localeCompare(right.id);
  });
}

/** The pending items a bot's proposals make. */
export async function proposalItems(store: ObjectStore): Promise<readonly StandingItem[]> {
  return (await pendingProposals(store)).map((object) => {
    const data = dataOf(object);
    const plugin = data.kind === "plugin" ? pluginChangeOf(data.plugin) : undefined;
    return {
      id: object.id,
      prompt: plugin !== undefined ? pluginChangePrompt(data.bot, plugin) : data.kind === "git" ? gitPrompt(data.bot, gitChangeOf(data.git)) : data.kind === "dev" ? `${data.title} (proposed by bot ${data.bot}) is waiting for your review` : `${data.title} for bot ${data.bot} is waiting for your review`,
      object: { type: PROPOSAL_TYPE, id: object.id },
      // The chat that caused it shows the same item.
      ...(data.chat === undefined ? {} : { covers: [{ type: CHAT_TYPE, id: data.chat }] }),
    };
  });
}

/** Parses `<bot> <name> [--from <dir>]` for the `bot skill` command. */
export async function runSkillCommand(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  const words: string[] = [];
  let from: string | undefined;
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (word === "--from") {
      at += 1;
      const value = argv[at];
      if (value === undefined) throw new BotError("bot skill: --from needs a directory");
      from = value;
      continue;
    }
    if (word !== undefined) words.push(word);
  }
  const bot = words[0];
  const name = words[1];
  if (bot === undefined || name === undefined || words.length > 2) {
    throw new BotError("usage: operad bot skill <bot> <name> [--from <dir>]");
  }
  if (from !== undefined) {
    return proposeSkill(
      ctx.store,
      ctx.home,
      bot,
      name,
      { from: isAbsolute(from) ? from : resolve(ctx.cwd, from) },
      await proposalOrigin(ctx),
    );
  }
  return proposeSkill(ctx.store, ctx.home, bot, name, { input: parseSkillInput(ctx) }, await proposalOrigin(ctx));
}

/** Parses `<bot>` and a JSON patch from stdin for the `bot setting` command. */
export async function runSettingCommand(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  const bot = argv[0];
  if (bot === undefined || argv.length > 1) {
    throw new BotError("usage: operad bot setting <bot> < changes.json");
  }
  const text = inputText(ctx);
  if (text.length === 0) throw new BotError("bot setting: the settings change is empty");
  let patch: unknown;
  try {
    patch = JSON.parse(text);
  } catch (error) {
    throw new BotError(`the settings change is not JSON: ${messageOf(error)}`);
  }
  return proposeSettings(ctx.store, ctx.home, bot, patch, await proposalOrigin(ctx));
}

/** The `bot setup-dev` command: the steps for the agent, or with `dev.json` on stdin the proposal (ADR 0030 D15). */
export async function runSetupDev(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  return runSetupDevCommand(ctx, argv, async (bot, change) => {
    const data: ProposalData = {
      bot,
      kind: "dev",
      title: `Setup Dev: ${basename(change.repo)}`,
      state: "pending",
      createdAt: Date.now(),
      dev: change,
    };
    await storeProposal(ctx.store, data, "command:bot/setup-dev", await proposalOrigin(ctx));
    return `proposed Setup Dev for ${change.repo}; review it in pending`;
  });
}

/** The `bot setup-git` command: the steps for the agent, or with the `.gitignore` and identity on stdin the "Set up git here" proposal (ADR 0039 D8). */
export async function runSetupGit(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  return runSetupGitCommand(ctx, argv, async (bot, change) => {
    const data: ProposalData = {
      bot,
      kind: "git",
      title: SETUP_GIT_TITLE,
      state: "pending",
      createdAt: Date.now(),
      git: change,
    };
    await storeProposal(ctx.store, data, "command:bot/setup-git", await proposalOrigin(ctx));
    return `proposed ${SETUP_GIT_TITLE} for ${change.repo}; review it in pending`;
  });
}

/** The `bot plugin` command: proposes turning a plugin on or off, or setting one of its settings (ADR 0030 D24). */
export async function runPluginCommand(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  return runPluginProposal(ctx, argv, async (bot, change) => {
    const data: ProposalData = {
      bot,
      kind: "plugin",
      title: pluginChangeTitle(change),
      state: "pending",
      createdAt: Date.now(),
      plugin: change,
    };
    await storeProposal(ctx.store, data, "command:bot/plugin", await proposalOrigin(ctx));
    return `proposed "${data.title}"; nothing changes until it is approved here or in pending`;
  });
}

/** The usage line shared by the parser's refusals. */
const SCHEDULE_USAGE =
  "usage: operad bot schedule <bot> add|edit|remove <name> [--words <text>] [--schedule <cron>] [--prompt <text>] [--agent <agent>] [--model <model>] [--effort <effort>] [--check <json>]";

/** Parses the `bot schedule` command: what the chat's agent calls to propose an entry. */
export async function runScheduleCommand(
  ctx: CommandContext,
  argv: readonly string[],
): Promise<string> {
  const positional: string[] = [];
  let words: string | undefined;
  let schedule: string | undefined;
  let prompt: string | undefined;
  let agent: string | undefined;
  let model: string | undefined;
  let effort: string | undefined;
  let check: RoutineCheck | null | undefined;
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (word === undefined) continue;
    if (
      word === "--words" ||
      word === "--schedule" ||
      word === "--prompt" ||
      word === "--agent" ||
      word === "--model" ||
      word === "--effort" ||
      word === "--check"
    ) {
      const value = argv[at + 1];
      if (value === undefined) throw new BotError(`bot schedule: ${word} needs a value`);
      if (word === "--words") words = value;
      else if (word === "--schedule") schedule = value;
      else if (word === "--prompt") prompt = value;
      else if (word === "--agent") agent = value;
      else if (word === "--model") model = value;
      else if (word === "--effort") effort = value;
      else check = checkFromCommand(value);
      at += 1;
      continue;
    }
    if (word.startsWith("--")) {
      throw new BotError(`bot schedule: there is no option ${word}; ${SCHEDULE_USAGE}`);
    }
    positional.push(word);
  }
  const bot = positional[0];
  const action = positional[1];
  const name = positional[2];
  if (
    bot === undefined ||
    name === undefined ||
    positional.length > 3 ||
    (action !== "add" && action !== "edit" && action !== "remove")
  ) {
    throw new BotError(SCHEDULE_USAGE);
  }
  return proposeSchedule(ctx.store, ctx.home, bot, {
    action,
    name,
    words,
    schedule,
    prompt,
    agent,
    model,
    effort,
    ...(check === undefined ? {} : { check }),
  }, await proposalOrigin(ctx), agentHostOf(ctx));
}

/**
 * The actions on a proposal. Approve comes first, so it is the main button of a
 * client; review is last because a proposal's Review section already shows what
 * it returns, and it stays for the command line and MCP.
 */
export const proposalActions: readonly ActionTypeDefinition[] = [
  {
    name: "approve",
    on: PROPOSAL_TYPE,
    when: (state) => state.state === "pending",
    async run(ctx) {
      return applyProposal(ctx.store, ctx.home, ctx.object.id, ctx.facts, undefined, {
        actor: ctx.actor,
        changes: ctx.changes,
      });
    },
  },
  {
    name: "reject",
    on: PROPOSAL_TYPE,
    when: (state) => state.state === "pending",
    async run(ctx) {
      return rejectProposal(ctx.store, ctx.object.id, ctx.facts);
    },
  },
  {
    name: "review",
    on: PROPOSAL_TYPE,
    when: (state) => state.state === "pending",
    async run(ctx) {
      const object = await ctx.store.get(PROPOSAL_TYPE, ctx.object.id);
      if (object === undefined) throw new BotError(`there is no proposal "${ctx.object.id}"`);
      return proposalReview(object);
    },
  },
];

function row(object: StoredObject): ObjectRow {
  const data = dataOf(object);
  return {
    id: object.id,
    title: data.title,
    state: data.state,
    parent: `${BOT_TYPE}:${data.bot}`,
    ...(data.state === "pending" ? { mark: "proposed" as const } : {}),
  };
}

function sections(): readonly { readonly id: string; readonly title: string }[] {
  return [{ id: "review", title: "Review" }];
}

function load(_ctx: unknown, object: StoredObject): SectionContent {
  return { markdown: proposalReview(object) };
}

/** How a proposal shows in a list and on its page. */
export const proposalViews: ObjectViews = {
  row,
  sections,
  load,
};

export { dataOf as proposalData, mcpChangeOf };

/** The `bot telegram-user` command: proposes allowing an account that wrote to the Telegram bot (ADR 0033 D9). */
export async function runTelegramUser(ctx: CommandContext, argv: readonly string[]): Promise<string> {
  const [bot, id] = argv;
  if (bot === undefined || id === undefined || argv.length > 2) {
    throw new BotError("usage: operad bot telegram-user <bot> <user id>");
  }
  if (readBots(ctx.home)[bot] === undefined) throw new BotError(`there is no bot "${bot}"`);
  const found = await senderChange(ctx.store, id);
  const change: TelegramUserChange = { ...found, language: proposalLanguage() };
  const data: ProposalData = {
    bot,
    kind: "telegram",
    title: telegramUserTitle(change),
    state: "pending",
    createdAt: Date.now(),
    telegram: change,
  };
  await storeProposal(ctx.store, data, "command:bot/telegram-user", await proposalOrigin(ctx));
  return `proposed allowing Telegram account ${change.id} to write to your bots; review it in pending`;
}
