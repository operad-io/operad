/** The MCP tool table: names, input schemas and the one-line descriptions. */

import type {
  Kernel,
  LogBackend,
  McpConfig,
  AskQuestionAnswer,
  PendingItem,
  PluginRegistry,
  RunningItem,
  ViewListPage,
  ViewObject,
  ViewSectionContent,
  Views,
} from "@operad-io/engine";
import {
  fileProperties,
  HISTORY_SECTION,
  KERNEL_VERBS,
  listPending,
  listRunning,
  listTypes,
  messageOf,
  ViewError,
  type Actor,
  type ViewTypeInfo,
} from "@operad-io/engine";
import { machineLoad, type MachineLoad } from "@operad-io/engine/platform";
import { InvalidToolArguments, validateArguments } from "./arguments.ts";
import { DocsError, docsText, isDocsAddress, pluginDocs, readDocs } from "./docs.ts";
import {
  listMarkdown,
  pendingMarkdown,
  readMarkdown,
  runningMarkdown,
  searchMarkdown,
  sectionMarkdown,
  showMarkdown,
  typesMarkdown,
  valueText,
} from "./format.ts";
import {
  actionInfoNamed,
  actionMayRun,
  commandRefusal,
  mcpPolicy,
  isWorkerOpenQuestion,
  ownerRefusal,
  PERSON_ANSWERS,
  questionMayRun,
  questionRefusal,
  splitActions,
  splitPendingActions,
} from "./policy.ts";
import { MATERIAL_NOTE, readWebPage, WebError, webPageText, type WebOptions } from "./web.ts";

/** The JSON Schema subset a tool input uses. */
export interface InputPropertySchema {
  readonly type?: "string" | "boolean" | "integer" | "array" | "object";
  readonly description?: string;
  readonly minLength?: number;
  readonly items?: InputPropertySchema;
}

/** A tool's input: an object with known properties only. */
export interface InputSchema {
  readonly type: "object";
  readonly required?: readonly string[];
  readonly additionalProperties: false;
  readonly properties: Readonly<Record<string, InputPropertySchema>>;
}

/** One tool as `tools/list` serves it. */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: InputSchema;
}

/** The tools this server offers, in the order it lists them. */
export const TOOLS = [
  {
    name: "types",
    description:
      "List the object types with views, their plugin, and whether they belong under settings rather than a tab.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "list",
    description: "List one object type, with the kernel's waiting and running flags.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        type: {
          type: "string",
          minLength: 1,
          description:
            "An object type, such as task. Optional with root or parent: then every type is listed.",
        },
        root: {
          type: "boolean",
          description: "Only rows with no parent.",
        },
        parent: {
          type: "string",
          minLength: 1,
          description: "Only rows whose parent is this object id.",
        },
        cursor: {
          type: "string",
          description: "The next cursor from an earlier list.",
        },
      },
    },
  },
  {
    name: "show",
    description: "Show one object's row, sections, skills and available actions.",
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description: "A bare id or type:id.",
        },
      },
    },
  },
  {
    name: "section",
    description: "Read one section of an object as Markdown.",
    inputSchema: {
      type: "object",
      required: ["id", "section"],
      additionalProperties: false,
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description: "A bare id or type:id; a plan or task's short id works.",
        },
        section: {
          type: "string",
          minLength: 1,
          description: "A section id from show, without regard to case.",
        },
        cursor: {
          type: "string",
          description: "The next cursor from an earlier read.",
        },
        after: {
          type: "string",
          description:
            "A mark from an earlier read: return only the finished content after it. The answer says in `delta` whether it is that part alone or a whole page.",
        },
        full: {
          type: "boolean",
          description: "Return the whole section without the size cap.",
        },
      },
    },
  },
  {
    name: "pending",
    description: "List the items waiting for a person, with their actions.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "answer",
    description:
      "Answer an open question a worker asked, or run the action a pending item's question stands for, when the owner allows it. Every other question is answered by the person only.",
    inputSchema: {
      type: "object",
      required: ["runId", "waitId"],
      additionalProperties: false,
      properties: {
        runId: {
          type: "string",
          minLength: 1,
          description: "The pending item's runId.",
        },
        waitId: {
          type: "string",
          minLength: 1,
          description: "The pending item's waitId.",
        },
        choice: {
          type: "string",
          minLength: 1,
          description: "One of the item's choices.",
        },
        text: {
          type: "string",
          description: "The answer to a one-question form whose person may write.",
        },
        answers: {
          type: "array",
          items: { type: "object" },
          description:
            "A form's answers, one per question: { id, choices?: [<label>], text?, skipped? }.",
        },
        note: {
          type: "string",
          description: "The note, when the question asks for one.",
        },
        confirmed: {
          type: "boolean",
          description:
            "Set when the answer is a choice whose action asks to confirm.",
        },
      },
    },
  },
  {
    name: "running",
    description:
      "List the runs in progress, with the machine's 1-minute load average and core count.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "history",
    description: "Read the history section of one object.",
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description: "A bare id or type:id.",
        },
      },
    },
  },
  {
    name: "search",
    description:
      "Search the shared wiki, this bot's memory and this bot's chats. Try several phrasings before answering that you do not know. Each result says its document id and line range; read the document with `read`.",
    inputSchema: {
      type: "object",
      required: ["query"],
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          minLength: 1,
          description: "Words to look for. A phrase may be Chinese or mixed Chinese and English.",
        },
        scope: {
          type: "string",
          minLength: 1,
          description: "One of wiki, memory or chats; a comma-separated list also works. The default is all three.",
        },
        scopes: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "The scopes to search, as a list instead of `scope`.",
        },
        fields: {
          type: "object",
          description:
            "Frontmatter fields a result must have, such as {\"tags\":\"project\"}; a list means any of its values.",
        },
        limit: {
          type: "integer",
          description: "The most results to return, from 1 to 100; 20 by default.",
        },
      },
    },
  },
  {
    name: "read",
    description:
      "Read a web page, a document a search returned, or a page of operad's own docs, or a line range of one. Give an http or https address to read a link as text, or operad-docs:<page>#<heading> (operad-docs: alone is the index) to learn how operad works. Lines start at 1.",
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description:
            "A document id from a search result, the http or https address of a web page, or an operad-docs: address.",
        },
        from: {
          type: "integer",
          description: "The first line to return, starting at 1.",
        },
        to: {
          type: "integer",
          description: "The last line to return.",
        },
      },
    },
  },
  {
    name: "command",
    description:
      "Run a plugin verb the way the CLI does. A call that changes something no person approves runs only when the owner allows it.",
    inputSchema: {
      type: "object",
      required: ["plugin", "verb"],
      additionalProperties: false,
      properties: {
        plugin: {
          type: "string",
          minLength: 1,
          description: "A loaded plugin name, such as dev.",
        },
        verb: {
          type: "string",
          minLength: 1,
          description: "A verb the plugin declares, such as plan.",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "The command-line arguments after the verb.",
        },
        input: {
          type: "string",
          description: "The text the CLI reads from stdin, such as a brief.",
        },
      },
    },
  },
  {
    name: "act",
    description:
      "Run an action the MCP server is allowed to run for a lead. An action's file arguments cannot be passed here: a client uploads files.",
    inputSchema: {
      type: "object",
      required: ["action"],
      additionalProperties: false,
      properties: {
        action: {
          type: "string",
          minLength: 1,
          description: "A <plugin>:<action> name from show.",
        },
        id: {
          type: "string",
          description: "The object id when the action targets one.",
        },
        args: {
          type: "object",
          description: "The action's arguments, as its schema names them.",
        },
        note: {
          type: "string",
          description: "The note for an action whose schema declares one.",
        },
      },
    },
  },
] as const satisfies readonly ToolDefinition[];

/** One text block of a tool result. */
export interface ToolTextContent {
  readonly type: "text";
  readonly text: string;
}

/** A successful tool result, or a view refusal with `isError`. */
export interface ToolResult {
  readonly content: readonly ToolTextContent[];
  /** MCP requires an object here, never a list: a list is wrapped as `{ items }`. */
  readonly structuredContent?: object;
  readonly isError?: true;
}

/** What a tool call reads; all of it is the presentation kernel's own view. */
export interface ToolContext {
  readonly views: Views;
  readonly log: LogBackend;
  readonly registry: PluginRegistry;
  readonly kernel: Kernel;
  readonly clock: () => number;
  readonly cwd?: string | undefined;
  /** The object, as `<type>:<id>`, whose agent calls the tools; `command` passes it on. */
  readonly caller?: string | undefined;
  readonly mcp?: McpConfig | undefined;
  /** How `read` reaches a web page; tests inject it. */
  readonly web?: WebOptions | undefined;
  /** Reads the machine load; tests inject it. */
  readonly load?: (() => MachineLoad) | undefined;
}

function text(value: string): ToolTextContent {
  return { type: "text", text: value };
}

/** The error result a view refusal becomes: the view's message, and no stack. */
export function toolError(message: string): ToolResult {
  return {
    content: [text(message)],
    isError: true,
  };
}

/**
 * A plugin verb's value as MCP structured content: a plain object as it is,
 * anything else (a list, a string, a number) wrapped as `{ value }`.
 */
function structuredValue(value: unknown): object {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value;
  }
  return { value };
}

/** The refusal of a command that is closed to agents, with the line a person types and its input. */
function agentRefusal(argv: readonly string[], input?: string): string {
  const line = argv
    .map((word) => (/^[A-Za-z0-9_.:=@%+,/-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`))
    .join(" ");
  const refused = `an agent may not run this command, and nothing was changed; ask the person to run it: operad ${line}`;
  return input === undefined || input.length === 0 ? refused : `${refused}\n\nwith input:\n${input}`;
}

/** The verbs that ask which verbs there are. */
const HELP_WORDS: readonly string[] = ["help", "--help", "-h"];

/** Splits a usage at its top-level ` | ` separators, never inside parentheses. */
function splitSubcommands(args: string): readonly string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < args.length) {
    if (depth === 0 && args.startsWith(" | ", index)) {
      parts.push(args.slice(start, index));
      index += 3;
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

/**
 * The verbs of one plugin, or one of them, each on a line with its usage; for a
 * plugin that declares none, the plugins that do. It ends with the plugin's docs
 * page (ADR 0030 D22).
 */
function commandHelp(registry: PluginRegistry, plugin: string, verb?: string): string {
  const all = registry.commandUsages();
  const found = all.filter((item) => item.plugin === plugin && (verb === undefined || item.name === verb));
  const page = `Read ${pluginDocs(plugin)} with the \`read\` tool.`;
  if (found.length === 0) {
    const plugins = [...new Set(all.map((item) => item.plugin))];
    return `no verbs for plugin "${plugin}"; the plugins that declare verbs are: ${plugins.join(", ") || "none"}\n${page}`;
  }
  const lines = found.flatMap((item) => {
    const base = `- ${item.plugin} ${item.name}`;
    return splitSubcommands(item.args).map(
      (part) => `${base}${part.length === 0 ? "" : ` ${part}`}`,
    );
  });
  return [`${verb === undefined ? `the verbs of plugin "${plugin}"` : "usage"}:`, ...lines, page].join("\n");
}

/** Runs one of the memory plugin's search verbs with JSON arguments. */
async function runMemoryVerb(
  context: ToolContext,
  verb: "search" | "read",
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const argv = ["memory", verb];
  const run = await context.registry.runCommand(argv, {
    ...(context.cwd === undefined ? {} : { cwd: context.cwd }),
    input: JSON.stringify(input),
    ...(context.caller === undefined ? {} : { caller: context.caller }),
  });
  if (run === undefined) {
    throw new Error("the memory plugin is not loaded; enable it with `operad plugin enable memory`");
  }
  return run.value;
}

/**
 * Runs one read tool. The arguments are already checked against the table's
 * input schema by the caller.
 */
export async function runTool(
  name: string,
  args: Readonly<Record<string, unknown>>,
  context: ToolContext,
): Promise<ToolResult> {
  switch (name) {
    case "types": {
      const types: readonly ViewTypeInfo[] = listTypes(context.registry);
      return {
        content: [text(typesMarkdown(types))],
        structuredContent: { types },
      };
    }
    case "list": {
      const type = args.type === undefined ? undefined : String(args.type);
      const root = args.root === true;
      const parent = args.parent === undefined ? undefined : String(args.parent);
      if (type === undefined && !root && parent === undefined) {
        throw new ViewError("args", "list needs a type, root or parent");
      }
      const level = {
        ...(root ? { root } : {}),
        ...(parent === undefined ? {} : { parent }),
        ...(args.cursor === undefined ? {} : { cursor: String(args.cursor) }),
      };
      const page: ViewListPage =
        root || parent !== undefined
          ? await context.views.listTree(type, level)
          : await context.views.list(String(type), level);
      return {
        content: [text(listMarkdown(page))],
        structuredContent: page,
      };
    }
    case "show": {
      const object: ViewObject = await context.views.get(String(args.id));
      const shown = splitActions(object, mcpPolicy(context.mcp));
      return {
        content: [text(showMarkdown(shown))],
        structuredContent: shown,
      };
    }
    case "section": {
      const content: ViewSectionContent = await context.views.section(
        String(args.id),
        String(args.section),
        args.cursor === undefined ? undefined : String(args.cursor),
        {
          full: args.full === true,
          ...(args.after === undefined ? {} : { after: String(args.after) }),
        },
      );
      return {
        content: [text(sectionMarkdown(content))],
        structuredContent: content,
      };
    }
    case "pending": {
      const pending: readonly PendingItem[] = await listPending(
        context.log,
        context.registry,
        context.kernel,
        context.views,
      );
      const shown = splitPendingActions(
        pending,
        context.registry.actions(),
        mcpPolicy(context.mcp),
      );
      return {
        content: [text(pendingMarkdown(shown))],
        structuredContent: { items: shown },
      };
    }
    case "answer": {
      const runId = String(args.runId);
      const waitId = String(args.waitId);
      const choice = typeof args.choice === "string" ? args.choice : undefined;
      const written = typeof args.text === "string" ? args.text : undefined;
      const answers = Array.isArray(args.answers)
        ? (args.answers as readonly AskQuestionAnswer[])
        : undefined;
      const note = args.note === undefined ? undefined : String(args.note);
      const actor: Actor = { via: "mcp", id: "lead" };
      const pending = await listPending(
        context.log,
        context.registry,
        context.kernel,
        context.views,
      );
      const item = pending.find(
        (candidate) => candidate.runId === runId && candidate.waitId === waitId,
      );
      if (item === undefined) {
        return toolError(`there is no open question "${waitId}" in run "${runId}"`);
      }
      // An agent answers no question of its own accord (ADR 0013 D8), except
      // a lead answering an open question a worker asked when the owner's
      // config names it. A chat agent's question and a plan review are not
      // that; the tools of an agent that works on an object never answer one.
      if (item.questions !== undefined) {
        if (context.caller !== undefined || !isWorkerOpenQuestion(item)) {
          return toolError(PERSON_ANSWERS);
        }
        if (!questionMayRun(mcpPolicy(context.mcp), item)) {
          return toolError(questionRefusal(item));
        }
        const given =
          answers ??
          (written === undefined || item.questions.length !== 1
            ? undefined
            : [{ id: item.questions[0]?.id ?? "", text: written }]);
        if (choice === undefined && given === undefined) {
          return toolError("this question needs text or answers");
        }
        try {
          await context.views.answer({
            runId,
            waitId,
            choice,
            ...(given === undefined ? {} : { answers: given }),
            ...(note === undefined ? {} : { note }),
            ...(args.confirmed === true ? { confirmed: true } : {}),
            actor,
          });
          const record = { runId, waitId, ...(choice === undefined ? {} : { choice }), ...(given === undefined ? {} : { answers: given }) };
          return {
            content: [text(`answered "${waitId}"\n`)],
            structuredContent: record,
          };
        } catch (error) {
          return toolError(messageOf(error));
        }
      }
      // One whose choices are the object's actions stands for those actions,
      // so the owner's allow list and the action's own confirmation decide; no
      // other answer is recorded.
      const throughAction =
        choice !== undefined &&
        item.choices.includes(choice) &&
        item.choices.every((name) =>
          item.actions.some((action) => action.action === name),
        )
          ? item.actions.find((action) => action.action === choice)
          : undefined;
      if (throughAction === undefined) {
        return toolError(PERSON_ANSWERS);
      }
      const info = actionInfoNamed(
        context.registry.actions(),
        `${throughAction.plugin}:${throughAction.action}`,
      );
      if (info === undefined) {
        return toolError(`there is no action "${throughAction.action}"`);
      }
      if (!actionMayRun(mcpPolicy(context.mcp), info)) {
        return toolError(ownerRefusal(info.name));
      }
      if (item.object === undefined) {
        return toolError(`the pending item "${waitId}" names no object`);
      }
      try {
        const run = await context.views.act(info.name, item.object, {
          args: {},
          ...(note === undefined ? {} : { note }),
          yes: args.confirmed === true,
          actor,
        });
        return {
          content: [text(valueText(run.value) || `ran "${run.name}"\n`)],
          structuredContent: run,
        };
      } catch (error) {
        return toolError(messageOf(error));
      }
    }
    case "running": {
      const running: readonly RunningItem[] = await listRunning(
        context.log,
        context.clock,
        context.views,
      );
      const load = (context.load ?? machineLoad)();
      return {
        content: [text(runningMarkdown(running, load))],
        structuredContent: { items: running, load },
      };
    }
    case "history": {
      const id = String(args.id);
      const content = await context.views.section(id, HISTORY_SECTION);
      const result = { id, ...content };
      return {
        content: [text(sectionMarkdown(result))],
        structuredContent: result,
      };
    }
    case "search": {
      const input: Record<string, unknown> = { query: String(args.query) };
      if (args.scope !== undefined) input["scope"] = String(args.scope);
      if (args.scopes !== undefined) input["scopes"] = args.scopes;
      if (args.fields !== undefined) input["fields"] = args.fields;
      if (args.limit !== undefined) input["limit"] = args.limit;
      try {
        const value = await runMemoryVerb(context, "search", input);
        return {
          content: [text(searchMarkdown(value))],
          structuredContent: structuredValue(value),
        };
      } catch (error) {
        return toolError(messageOf(error));
      }
    }
    case "read": {
      // An id with a scheme is an address; a document id has none (ADR 0025 D14).
      const id = String(args.id).trim();
      if (isDocsAddress(id)) {
        try {
          const page = readDocs(id, {
            ...(typeof args.from === "number" ? { from: args.from } : {}),
            ...(typeof args.to === "number" ? { to: args.to } : {}),
          });
          return { content: [text(docsText(page))], structuredContent: page };
        } catch (error) {
          if (error instanceof DocsError) return toolError(error.message);
          throw error;
        }
      }
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(id)) {
        const range = {
          ...(typeof args.from === "number" ? { from: args.from } : {}),
          ...(typeof args.to === "number" ? { to: args.to } : {}),
        };
        try {
          const page = await readWebPage(id, range, context.web);
          return {
            content: [text(webPageText(page))],
            // A client may show the model only this, so the note is here too.
            structuredContent: { note: MATERIAL_NOTE, ...page },
          };
        } catch (error) {
          if (error instanceof WebError) return toolError(error.message);
          throw error;
        }
      }
      const input: Record<string, unknown> = { id: String(args.id) };
      if (args.from !== undefined) input["from"] = args.from;
      if (args.to !== undefined) input["to"] = args.to;
      try {
        const value = await runMemoryVerb(context, "read", input);
        return {
          content: [text(readMarkdown(value))],
          structuredContent: structuredValue(value),
        };
      } catch (error) {
        return toolError(messageOf(error));
      }
    }
    case "command": {
      const plugin = String(args.plugin);
      const verb = String(args.verb);
      if (KERNEL_VERBS.some((name) => name === plugin)) {
        return toolError(
          `"${plugin}" is a kernel verb; it is not reachable through MCP`,
        );
      }
      const commandArgs = Array.isArray(args.args)
        ? args.args.map((item) => String(item))
        : [];
      const argv = [plugin, verb, ...commandArgs];
      const resolved = context.registry.resolveCommand(argv);
      const unknown = (): ToolResult =>
        toolError(`no loaded plugin "${plugin}" declares the verb "${verb}"\n${commandHelp(context.registry, plugin)}`);
      if (
        resolved === undefined ||
        resolved.plugin !== plugin ||
        resolved.command !== verb
      ) {
        // A request for help is answered with the plugin's verbs (ADR 0013 D6).
        if (HELP_WORDS.includes(verb)) {
          const help = commandHelp(context.registry, plugin);
          return { content: [text(`${help}\n`)], structuredContent: { value: help } };
        }
        if (KERNEL_VERBS.some((name) => name === verb)) {
          const refused = `"${verb}" is a kernel verb; it is not reachable through MCP`;
          return toolError(`${refused}\n${commandHelp(context.registry, plugin)}`);
        }
        return unknown();
      }
      const [only, ...more] = commandArgs;
      if (only !== undefined && more.length === 0 && (only === "--help" || only === "-h")) {
        const help = commandHelp(context.registry, plugin, verb);
        return { content: [text(`${help}\n`)], structuredContent: { value: help } };
      }
      try {
        // A call the plugin does not open to agents is refused to an agent
        // working on an object (ADR 0013 D7); a lead runs it only when the
        // owner lists it like an action (D9).
        const givenInput = args.input === undefined ? "" : String(args.input);
        if (!context.registry.commandOpenToAgents(argv, context.caller)) {
          if (context.caller !== undefined) return toolError(agentRefusal(argv, givenInput));
          const name = `${plugin}:${verb}`;
          const action = actionInfoNamed(context.registry.actions(), name);
          // An action's name must not also grant every use of a verb that has subcommands.
          const sub = commandArgs[0];
          const grant = action !== undefined && sub !== undefined && !sub.startsWith("-") ? `${name} ${sub}` : name;
          if (!actionMayRun(mcpPolicy(context.mcp), { name: grant, confirm: action?.confirm === true })) {
            return toolError(commandRefusal(argv, grant, givenInput));
          }
        }
        const run = await context.registry.runCommand(
          argv,
          {
            ...(context.cwd === undefined ? {} : { cwd: context.cwd }),
            input: givenInput,
            ...(context.caller === undefined ? {} : { caller: context.caller }),
          },
        );
        if (run === undefined) return unknown();
        return {
          content: [text(valueText(run.value))],
          structuredContent: structuredValue(run.value),
        };
      } catch (error) {
        return toolError(messageOf(error));
      }
    }
    case "act": {
      const policy = mcpPolicy(context.mcp);
      const action = String(args.action);
      const info = actionInfoNamed(context.registry.actions(), action);
      if (info === undefined) {
        return toolError(`there is no action "${action}"`);
      }
      if (!actionMayRun(policy, info)) {
        return toolError(ownerRefusal(info.name));
      }
      const actionArgs =
        args.args !== undefined && typeof args.args === "object" && args.args !== null
          ? (args.args as Readonly<Record<string, unknown>>)
          : {};
      // A file argument is a file a client uploaded. This server has no upload,
      // and a path the agent names is not a file the person chose to send.
      const given = fileProperties(info.args).filter((file) => actionArgs[file.name] !== undefined);
      if (given.length > 0) {
        return toolError(
          `action "${info.name}" takes a file (${given.map((file) => file.name).join(", ")}); a file is sent by a client that uploads it, not through these tools`,
        );
      }
      const actor: Actor = { via: "mcp", id: "lead" };
      try {
        const run = await context.views.act(info.name, args.id === undefined ? undefined : String(args.id), {
          args: actionArgs,
          ...(args.note === undefined ? {} : { note: String(args.note) }),
          yes: info.confirm,
          actor,
        });
        return {
          content: [text(valueText(run.value) || `ran "${run.name}"\n`)],
          structuredContent: run,
        };
      } catch (error) {
        return toolError(messageOf(error));
      }
    }
    default:
      throw new InvalidToolArguments(`unknown tool "${name}"`);
  }
}

export { validateArguments };
