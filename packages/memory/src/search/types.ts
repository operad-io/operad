/** The shapes the full-text index and the search tool share. */

import type { ObjectStore } from "@operad-io/engine";

/** What a search may cover. */
export const SEARCH_SCOPES = ["wiki", "memory", "chats"] as const;

/** One place a search reaches. */
export type SearchScope = (typeof SEARCH_SCOPES)[number];

/** The FTS5 tokenizer the index is built with. */
export type TokenizerName = "trigram" | "unicode61";

/** Frontmatter values, as text: a filter compares text to text. */
export type FrontmatterValue = string;

/** One document's frontmatter, each key with all of its values. */
export type DocumentFields = Readonly<Record<string, readonly FrontmatterValue[]>>;

/** How a note writes a link: `[[target]]` or `[text](target)`. */
export type NoteLinkKind = "wikilink" | "markdown";

/** One link a note writes, before it is resolved to a file. */
export interface NoteLink {
  /** The target as written and percent-decoded, without its `#heading`. */
  readonly target: string;
  /** The `#heading` the link points into, without the `#`. */
  readonly heading?: string | undefined;
  readonly kind: NoteLinkKind;
}

/** One link a note writes, with the line and excerpt a backlink shows. */
export interface IndexedNoteLink extends NoteLink {
  /** The 1-based line of the link in the source note. */
  readonly line?: number | undefined;
  /** The line around the link, shortened for reading. */
  readonly excerpt?: string | undefined;
}

/** One stored link, with the document it points at when the index resolved it. */
export interface StoredNoteLink extends IndexedNoteLink {
  /** The note that writes the link. */
  readonly docId: string;
  /** The link's place in the source note, counting from zero. */
  readonly ordinal: number;
  /** The document the link resolves to; absent while nothing matches it. */
  readonly targetId?: string | undefined;
}

/** The new resolved target of one stored link. */
export interface NoteLinkTarget {
  readonly docId: string;
  readonly ordinal: number;
  readonly targetId?: string | undefined;
}

/** One note that links to the note being read, with the place the link is written. */
export interface Backlink {
  /** The id of the note that writes the link. */
  readonly id: string;
  /** The path of the note that writes the link, inside its scope. */
  readonly path: string;
  readonly title: string;
  readonly target: string;
  readonly heading?: string | undefined;
  readonly kind: NoteLinkKind;
  /** The 1-based line of the link in the source note. */
  readonly line: number;
  /** The line around the link, shortened for reading. */
  readonly excerpt: string;
  /** Whether the linking note's frontmatter says `untrusted: true`. */
  readonly untrusted: boolean;
}

/** One link as a query returns it, with both ends when the link resolved. */
export interface NoteLinkInfo {
  /** The id of the note that writes the link. */
  readonly from: string;
  readonly fromPath?: string | undefined;
  /** The id of the note the link points at, when it resolved. */
  readonly to?: string | undefined;
  readonly toPath?: string | undefined;
  readonly target: string;
  readonly heading?: string | undefined;
  readonly kind: NoteLinkKind;
}

/** A target no note resolves to, with how many links name it. */
export interface UnresolvedTarget {
  readonly target: string;
  readonly count: number;
}

/** The part of the index a link query covers; absent fields mean all of it. */
export interface LinkQuery {
  readonly scope?: SearchScope | undefined;
  readonly owner?: string | undefined;
}

/** One document as the backend stores it. */
export interface IndexedDocument {
  readonly id: string;
  readonly scope: SearchScope;
  /** The bot whose memory or chat this is; empty for the wiki. */
  readonly owner: string;
  /** The file the document was read from, for a file document. */
  readonly file?: string | undefined;
  /** The path shown to a reader: relative to the wiki or the bot's memory. */
  readonly path?: string | undefined;
  /** The document's directory inside its root, empty at the root. */
  readonly directory: string;
  /** The file name inside its directory, empty for a chat. */
  readonly name: string;
  readonly title: string;
  /** The searchable text without its frontmatter. */
  readonly text: string;
  readonly fields: DocumentFields;
  readonly lineCount: number;
  readonly digest: string;
  readonly mtimeMs?: number | undefined;
  /** The modification time with nanosecond precision, as text. */
  readonly mtimeNs?: string | undefined;
  readonly size?: number | undefined;
  /** The links its text writes, parsed but not yet resolved. */
  readonly links?: readonly IndexedNoteLink[] | undefined;
}

/** What a backend needs to know about a document without reading it. */
export interface DocumentKey {
  readonly id: string;
  readonly scope: SearchScope;
  readonly owner: string;
  readonly file?: string | undefined;
  readonly path?: string | undefined;
}

/** One chunk a backend matched, before the service adds the document around it. */
export interface BackendHit {
  readonly id: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly text: string;
  readonly score: number;
  /** True when a title or path fallback produced this hit rather than the text index. */
  readonly fuzzy?: boolean | undefined;
}

/** What one backend query holds. The caller has already restricted the scopes. */
export interface BackendQuery {
  readonly text: string;
  readonly scopes: readonly SearchScope[];
  /** The bot asking: only its memory and its chats are reachable; absent for a person, who reaches every owner. */
  readonly owner?: string | undefined;
  readonly fields?: Readonly<Record<string, string | readonly string[]>> | undefined;
  readonly limit: number;
  /** Reach only this document. A caller that names one has already decided who may. */
  readonly document?: string | undefined;
  /** Return every matching chunk of a document, not only the best one. */
  readonly chunks?: boolean | undefined;
}

/**
 * The small interface another engine implements to replace SQLite FTS5. The
 * service owns indexing, scopes and the shape of a result; a backend owns
 * storage and matching.
 */
export interface SearchBackend {
  readonly tokenizer: TokenizerName;
  /** Writes one document whole, replacing an older version with the same id. */
  put(document: IndexedDocument): void;
  remove(id: string): void;
  get(id: string): IndexedDocument | undefined;
  /** Every document's key, so the indexer can remove what is gone. */
  keys(): readonly DocumentKey[];
  search(query: BackendQuery): readonly BackendHit[];
  /** The `_about.md` of one directory inside one scope, when there is one. */
  about(scope: SearchScope, owner: string, directory: string): IndexedDocument | undefined;
  /** Every link the index holds, resolved or not, in document and ordinal order. */
  allLinks(): readonly StoredNoteLink[];
  /** The links that point at one document, in document and ordinal order. */
  linksTo(targetId: string): readonly StoredNoteLink[];
  /** Sets the resolved target of the links named; no target leaves a link unresolved. */
  setLinkTargets(updates: readonly NoteLinkTarget[]): void;
  close(): void;
}

/** What a person or a bot asks the service. */
export interface SearchRequest {
  readonly text: string;
  /** The working directory of the bot asking; absent for a person, who reaches every owner. */
  readonly owner?: string | undefined;
  readonly scopes?: readonly SearchScope[] | undefined;
  readonly fields?: Readonly<Record<string, string | readonly string[]>> | undefined;
  readonly limit?: number | undefined;
  /**
   * Search inside this one chat, whoever the caller is: every matching place in
   * it comes back, not only the best one, each with the message it is in.
   */
  readonly chat?: string | undefined;
  /** The record the chat's messages are read from, to say which message a hit is in. */
  readonly store?: ObjectStore | undefined;
}

/** One search result. */
export interface SearchHit {
  readonly id: string;
  readonly scope: SearchScope;
  readonly title: string;
  readonly path?: string | undefined;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly snippet: string;
  readonly score: number;
  readonly fields: DocumentFields;
  /** In a search inside one chat: the id of the message the match is in. */
  readonly message?: string | undefined;
}

/** A directory's description, returned next to the hits found inside it. */
export interface AboutDocument {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

/** The answer to one search. */
export interface SearchResult {
  readonly query: string;
  readonly scopes: readonly SearchScope[];
  readonly hits: readonly SearchHit[];
  readonly about: readonly AboutDocument[];
}

/** What `read` asks for. Line numbers start at 1. */
export interface ReadRequest {
  readonly id: string;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
}

/** One document, or the requested part of it. */
export interface ReadResult {
  readonly id: string;
  readonly scope: SearchScope;
  readonly title: string;
  readonly path?: string | undefined;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly totalLines: number;
  readonly text: string;
  readonly fields: DocumentFields;
  /** The notes that link to this one; empty when nothing does. */
  readonly backlinks: readonly Backlink[];
}

/** A search or read that cannot be answered. */
export class SearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchError";
  }
}
