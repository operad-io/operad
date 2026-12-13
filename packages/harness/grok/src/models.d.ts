/**
 * The model choices Grok lists for a session. The list is read from the
 * agent's own config options in a short-lived child, so it never calls a model
 * and never holds a session open; the synchronous answer reads the cache and
 * starts a refresh when it is stale.
 */
import { type HarnessModels } from "@operad-io/engine";
/** How long a non-empty model list is kept: minutes, not a poll. */
export declare const MODELS_CACHE_MS: number;
/** How soon an empty model list is tried again. */
export declare const MODELS_EMPTY_RETRY_MS: number;
/**
 * Refreshes the model choices from the agent's own session config. Concurrent
 * reads share one probe, so a polled list starts no process per poll.
 */
export declare function refreshGrokModels(command: readonly string[], at?: number, timeoutMs?: number): Promise<HarnessModels>;
/** The choices a chat may pick, from the cache; a stale cache refreshes in the background. */
export declare function grokModels(command: readonly string[], now?: number): HarnessModels;
/** The context window Grok gives one listed model, when it gave one. */
export declare function grokModelWindow(command: readonly string[], model: string, now?: number): number | undefined;
