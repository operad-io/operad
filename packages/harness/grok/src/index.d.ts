/**
 * The grok harness: one `agent` step that starts the user's own Grok Build CLI
 * (`grok agent stdio`) and speaks the Agent Client Protocol with it (ADR 0022
 * D3, D17), plus the `grok:prompt` flow. The ACP client, the log lines, the
 * closing worker result, the MCP wiring and the permission bridge are shared
 * with every ACP harness.
 */
import { type PluginStepResult, type SignInAsk, type StepContext } from "@operad-io/engine";
import { type AcpEnd, type Clock } from "@operad-io/harness-process";
/** How long a cancel waits for Grok to answer `session/cancel`. */
export declare const CANCEL_GRACE_MS = 10000;
/** How long `grok whoami`'s answer is kept before it is asked again. */
export declare const SIGNED_IN_CACHE_MS = 30000;
/** The reasoning levels Grok's `reasoning_effort` option offers. */
export declare const EFFORT_LEVELS: readonly ["low", "medium", "high", "xhigh"];
/** The efforts a chat may pick: the observed `reasoning_effort` values. */
export declare const GROK_EFFORTS: {
    readonly list: readonly ["low", "medium", "high", "xhigh"];
    readonly default: null;
    readonly flag: "--effort";
};
/** The settings a config.json section may set for this plugin. */
export declare const PLUGIN_SETTINGS: {
    type: "object";
    properties: {
        model: {
            type: "string";
            title: string;
            minLength: number;
            description: string;
        };
        effort: {
            type: "string";
            title: string;
            enum: readonly ["low", "medium", "high", "xhigh"];
            description: string;
        };
        command: {
            type: "array";
            title: string;
            minItems: number;
            items: {
                type: "string";
                minLength: number;
            };
            description: string;
        };
        wallTimeSecs: {
            type: "number";
            title: string;
            minimum: number;
            maximum: number;
            default: number;
            description: string;
        };
        stallSecs: {
            type: "number";
            title: string;
            minimum: number;
            default: number;
            description: string;
        };
        concurrency: {
            type: "object";
            title: string;
            additionalProperties: {
                type: "integer";
                minimum: number;
            };
            default: {};
            description: string;
        };
    };
    additionalProperties: false;
};
/** What a test injects. */
export interface GrokHarnessOptions {
    readonly clock?: Clock | undefined;
    /** Milliseconds now, for tool call start times, durations and caches. */
    readonly now?: (() => number) | undefined;
    /** The command the sign-in and check hooks ask; defaults to the settings command or the `grok` of PATH. */
    readonly command?: readonly string[] | undefined;
}
/** The token counts of a Grok prompt response, which it writes in the response's `_meta`. */
export declare function countsOf(end: AcpEnd | undefined): {
    input?: number | undefined;
    output?: number | undefined;
    cache_read?: number | undefined;
    cache_write?: number | undefined;
};
/**
 * The call Grok says ended its turn, when it stopped because a permission was
 * refused. Grok answers the prompt `cancelled` with
 * `cancellationCategory: "PermissionRejected"` and, when it names one, the
 * refused tool in `cancellationContext`. A person's own stop (`MidTurnAbort`)
 * is not a refusal.
 */
export declare function refusedCallOf(end: AcpEnd | undefined): string | undefined;
/** Creates the grok harness plugin. */
export declare function createGrokHarnessPlugin(options?: GrokHarnessOptions): {
    readonly name: "grok";
    readonly kind: "harness";
    readonly version: string;
    readonly models: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => import("@operad-io/engine").HarnessModels;
    readonly modelsReady: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => Promise<import("@operad-io/engine").HarnessModels>;
    readonly efforts: {
        readonly list: readonly ["low", "medium", "high", "xhigh"];
        readonly default: null;
        readonly flag: "--effort";
    };
    readonly capabilities: {
        readonly accessLevels: readonly ["plan", "ask", "edits", "full"];
    };
    readonly signedIn: (settings: Readonly<Record<string, unknown>>, ask?: SignInAsk) => Promise<boolean | undefined>;
    readonly agentMissing: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => "grok is not on PATH; install Grok Build, then run `grok login`" | undefined;
    readonly guide: string;
    readonly settings: {
        type: "object";
        properties: {
            model: {
                type: "string";
                title: string;
                minLength: number;
                description: string;
            };
            effort: {
                type: "string";
                title: string;
                enum: readonly ["low", "medium", "high", "xhigh"];
                description: string;
            };
            command: {
                type: "array";
                title: string;
                minItems: number;
                items: {
                    type: "string";
                    minLength: number;
                };
                description: string;
            };
            wallTimeSecs: {
                type: "number";
                title: string;
                minimum: number;
                maximum: number;
                default: number;
                description: string;
            };
            stallSecs: {
                type: "number";
                title: string;
                minimum: number;
                default: number;
                description: string;
            };
            concurrency: {
                type: "object";
                title: string;
                additionalProperties: {
                    type: "integer";
                    minimum: number;
                };
                default: {};
                description: string;
            };
        };
        additionalProperties: false;
    };
    readonly steps: readonly [{
        readonly name: "agent";
        readonly resumable: true;
        readonly results: readonly ["done", "failed", "interrupted", "waiting"];
        readonly timeoutSecs: number;
        readonly enforces: readonly ["level", "denyPaths", "denyCommands", "askCommands", "askPaths", "readPaths", "readOnly", "alwaysAllow"];
        readonly limit: import("@operad-io/engine").StepLimitDefinition;
        readonly run: (ctx: StepContext, params: unknown) => Promise<PluginStepResult>;
    }];
    readonly flows: readonly [import("@operad-io/engine").FlowDefinition<readonly [{
        readonly id: "agent";
        readonly kind: "plugin";
        readonly params: {
            readonly use: string;
            readonly params: {};
        };
        readonly replay: "unsafe";
        readonly next: {
            readonly done: "done";
            readonly failed: "failed";
            readonly interrupted: "cancelled";
            readonly waiting: "person";
        };
    }, {
        readonly id: "person";
        readonly kind: "wait_person";
        readonly params: {
            readonly prompt: "The agent asked about a call.";
            readonly choices: readonly ["allow_once", "reject_once"];
            readonly lateChoices: readonly ["allow_always"];
        };
        readonly replay: "safe";
        readonly next: {
            readonly allow_once: "agent";
            readonly allow_always: "agent";
            readonly reject_once: "agent";
            readonly interrupted: "cancelled";
        };
    }, {
        readonly id: "done";
        readonly kind: "end";
        readonly params: {
            readonly status: "done";
        };
        readonly replay: "safe";
    }, {
        readonly id: "failed";
        readonly kind: "end";
        readonly params: {
            readonly status: "failed";
        };
        readonly replay: "safe";
    }, {
        readonly id: "cancelled";
        readonly kind: "end";
        readonly params: {
            readonly status: "cancelled";
        };
        readonly replay: "safe";
    }]>];
    readonly check: (ctx: import("@operad-io/engine").PluginBaseContext) => Promise<import("@operad-io/engine").PluginCheckReturn>;
} & {
    readonly operadPlugin: typeof import("@operad-io/engine").OPERAD_PLUGIN_VERSION;
};
declare const _default: {
    readonly name: "grok";
    readonly kind: "harness";
    readonly version: string;
    readonly models: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => import("@operad-io/engine").HarnessModels;
    readonly modelsReady: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => Promise<import("@operad-io/engine").HarnessModels>;
    readonly efforts: {
        readonly list: readonly ["low", "medium", "high", "xhigh"];
        readonly default: null;
        readonly flag: "--effort";
    };
    readonly capabilities: {
        readonly accessLevels: readonly ["plan", "ask", "edits", "full"];
    };
    readonly signedIn: (settings: Readonly<Record<string, unknown>>, ask?: SignInAsk) => Promise<boolean | undefined>;
    readonly agentMissing: (settings: Readonly<Record<string, import("@operad-io/engine").JsonValue>>) => "grok is not on PATH; install Grok Build, then run `grok login`" | undefined;
    readonly guide: string;
    readonly settings: {
        type: "object";
        properties: {
            model: {
                type: "string";
                title: string;
                minLength: number;
                description: string;
            };
            effort: {
                type: "string";
                title: string;
                enum: readonly ["low", "medium", "high", "xhigh"];
                description: string;
            };
            command: {
                type: "array";
                title: string;
                minItems: number;
                items: {
                    type: "string";
                    minLength: number;
                };
                description: string;
            };
            wallTimeSecs: {
                type: "number";
                title: string;
                minimum: number;
                maximum: number;
                default: number;
                description: string;
            };
            stallSecs: {
                type: "number";
                title: string;
                minimum: number;
                default: number;
                description: string;
            };
            concurrency: {
                type: "object";
                title: string;
                additionalProperties: {
                    type: "integer";
                    minimum: number;
                };
                default: {};
                description: string;
            };
        };
        additionalProperties: false;
    };
    readonly steps: readonly [{
        readonly name: "agent";
        readonly resumable: true;
        readonly results: readonly ["done", "failed", "interrupted", "waiting"];
        readonly timeoutSecs: number;
        readonly enforces: readonly ["level", "denyPaths", "denyCommands", "askCommands", "askPaths", "readPaths", "readOnly", "alwaysAllow"];
        readonly limit: import("@operad-io/engine").StepLimitDefinition;
        readonly run: (ctx: StepContext, params: unknown) => Promise<PluginStepResult>;
    }];
    readonly flows: readonly [import("@operad-io/engine").FlowDefinition<readonly [{
        readonly id: "agent";
        readonly kind: "plugin";
        readonly params: {
            readonly use: string;
            readonly params: {};
        };
        readonly replay: "unsafe";
        readonly next: {
            readonly done: "done";
            readonly failed: "failed";
            readonly interrupted: "cancelled";
            readonly waiting: "person";
        };
    }, {
        readonly id: "person";
        readonly kind: "wait_person";
        readonly params: {
            readonly prompt: "The agent asked about a call.";
            readonly choices: readonly ["allow_once", "reject_once"];
            readonly lateChoices: readonly ["allow_always"];
        };
        readonly replay: "safe";
        readonly next: {
            readonly allow_once: "agent";
            readonly allow_always: "agent";
            readonly reject_once: "agent";
            readonly interrupted: "cancelled";
        };
    }, {
        readonly id: "done";
        readonly kind: "end";
        readonly params: {
            readonly status: "done";
        };
        readonly replay: "safe";
    }, {
        readonly id: "failed";
        readonly kind: "end";
        readonly params: {
            readonly status: "failed";
        };
        readonly replay: "safe";
    }, {
        readonly id: "cancelled";
        readonly kind: "end";
        readonly params: {
            readonly status: "cancelled";
        };
        readonly replay: "safe";
    }]>];
    readonly check: (ctx: import("@operad-io/engine").PluginBaseContext) => Promise<import("@operad-io/engine").PluginCheckReturn>;
} & {
    readonly operadPlugin: typeof import("@operad-io/engine").OPERAD_PLUGIN_VERSION;
};
export default _default;
