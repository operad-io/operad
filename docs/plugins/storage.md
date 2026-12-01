---
description: A plugin's storage: the object store, versions and facts, where filters, paging, cursors, the logger and the memory store.
---

# Storage

A plugin keeps its objects in the store `ctx.store`, an `ObjectStore`. The kernel keeps the run log; a plugin never opens it and never opens the store's file.
A SQLite file `<home>/store/plugins.sqlite` holds the objects (`openPluginStore({ root })` opens it); `MemoryPluginStore({ root, clock? })` keeps them in the process for tests and one-shot use. `SqlitePluginStore` and `MemoryPluginStore` are the two classes; a plugin uses the store it is given.
A worker that runs a step reopens the same store from `store.location`, so the step sees the same data; an in-memory store has no location, and `kind` is `"file"` or `"memory"`.

## The object store

| Call | Returns | What it does |
|---|---|---|
| `put(type, id, data, cause)` | the stored object | Stores a new **version** of the object and appends the change as a fact. `data` is JSON-shaped; `cause` names what made the change (`notes/draft`, `action:notes/publish`). A change is never an update in place: `version` counts up. A put whose data changed nothing writes an empty change, `{ changed: {}, removed: [] }`, so its cause is still in the history. It also writes the facts the type declares; see [Facts written with a put](#facts-written-with-a-put) |
| `get(type, id)` | the object or `undefined` | `{ type, id, data, version, cause, at }` |
| `remove(type, id)` | | Removes the object and its index entries; its facts stay in the history. Removing a missing object does nothing |
| `list(type, { where?, cursor?, limit?, index? })` | `{ objects, next? }` | One page of objects of `type`, **ordered by id**, filtered by `where`. `next` is the cursor of the next page |
| `facts(object, { cursor?, limit? })` | `{ facts, next? }` | One page of one object's facts in sequence order |
| `facts()` | every fact | In append order, when the store keeps them in memory |
| `subscribe(listener)` | an unsubscribe function | Tells the listener whenever an object gains a fact. A store that cannot watch returns a no-op |
| `subscribe(object, { cursor? }, listener)` | an unsubscribe function | The same call subscribed to one object's facts: facts after `cursor`, or only those appended after the subscription starts |
| `declare(type, index, facts?, values?)` | | Tells the store which fields `where` may filter on, which facts a put of the type writes, and the function that gives an indexed field its value when it comes from other fields. The registry calls it from each object type's `index`, `facts` and `indexValues` |
| `root` | string | The directory that holds this store's files, such as logs |

The plugin's own store (`PluginStore`) also has `append(input)` for a fact that is not an object change; a plugin writes those through `ctx.facts.append({ type, data, object?, cause? })`. A fact holds data and paths, **never process output**: write output to `ctx.logger` and put the path in the fact.
A fact's `cause` is the one you give; when you give none the kernel fills the call that wrote it (`action:<plugin>/<name>`, `command:<plugin>/<name>`, `standing:<plugin>`, `tick:<plugin>`, `source:<plugin>`, `check:<plugin>`, or `step:<plugin>/<name>` for a step), so a history line can say why something changed.

## Reading changes

A fact written by `put` holds the object's **small changes**, not the whole object; its type is `OBJECT_CHANGE_FACT` (`"object.changed"`):

| Field | What it holds |
|---|---|
| `changed` | Each changed top-level field with its new value: `{ state: "done" }`. The first put writes every field here |
| `removed` | The names of the top-level fields the put removed |
| `inner` | For a changed field that is an object in both versions, only its own changed keys and removed key names, one level down: `{ attempt: { changed: { cost: 3 }, removed: [] } }`. Absent when there is none |
| `omitted` | The names of changed values whose JSON is larger than `OMIT_LIMIT_BYTES` (1 KB), recorded by name only: `"brief"`, or `["attempt", "finalMessage"]` one level down. Absent when there is none |

The object table always holds the complete current value. An appended fact is not a version and has its own type.

`foldObjectFacts(facts, start?)` yields `{ fact, data }` for each version in order, where `data` is the whole object after that fact, but for a value recorded by name only: it holds `OMITTED` (`isOmitted(value)` tells). It returns the final value. A reader that needs a field at a fact uses it instead of reading `fact.data`; a reader that needs a large value at an earlier version records it in facts of its own (below). `objectValueAfter(fact, previous)` does one fact, for a reader rebuilding several objects; `diffObject(previous, data)`, `applyObjectChange(previous, change)`, `objectChangeOf(data)` and `isObjectFact(fact)` are the same rules, one step at a time.

A store written by an older operad is migrated once when this version opens it: the store is first copied to `plugins.sqlite.v2-backup` next to it, and each object type's history is rewritten in this shape, with the facts the type declares, when a plugin declares the type.

## Facts written with a put

An object type can declare `facts(previous, data)` (an `ObjectFactsFunction`): every put of that type also writes the facts it returns with the object, in the same transaction, so the object, its change and these facts are stored together or not at all. The store calls it under its write lock, with the object's value before this put (`undefined` for a new object) and the value the put stores, and appends each `PutFact` (`{ type, data }`) it returns after the change fact, with the put's object and cause and with `change` in its data set to the change fact's sequence (`changeOfPutFact(fact)` reads it). A reader places a put fact at its change by `change`, not by its own sequence: a migration writes them after the whole history. When `facts` throws, nothing is written.

A put fact's type begins with `PUT_FACT_PREFIX` (`"object."`), for example `object.notes.summary`; any other type, or `object.changed`, is refused, and so is data that sets `change` itself. The store keeps that prefix for these facts, so `append` refuses a type that begins with it, and `isPutFact(fact)` tells a fact written with a change from one appended alone. An object's history in its own words lists the change and leaves its put facts out. Use them for content a reader needs at an earlier version, written once, when it changes.

## Filters, pages and cursors

| What | Value | A wrong value |
|---|---|---|
| `where` | An object of `field: value` equality filters; the value is a string, number, boolean or `null`. Only fields in the type's `index` may be named | `<label>: where: field "<f>" is not indexed; indexed fields are "a", "b"` (or `this type declares no index`); `where.<f>: must be a string, number, boolean or null` (a `WhereError`) |
| `limit` | A positive integer, `100` by default (`DEFAULT_PAGE_LIMIT`), at most `1000` (`MAX_PAGE_LIMIT`); a larger one is lowered to the maximum | `limit: must be a positive integer` |
| `cursor` | The `next` of an earlier page; opaque. A cursor carries the type, the filter's fingerprint and the position, so a cursor is refused when the filter changed | `list "<t>": invalid cursor` (a `CursorError`) |

`pageLimit(value)`, `assertWhere(index, where, label)`, `whereFingerprint(where)`, `canonical(value)` (a stable text form used to compare values), `encodeCursor(payload)` and `decodeCursor(text, label)` are the helpers the two stores share; a plugin that pages something of its own (a section's `next`) may use them.
A plugin that lists everything loops until `next` is absent.

A filter is answered from the store's index for the declared field, so objects that do not match are not read. An indexed field normally names a field in the object's data. When its value comes from other fields, the type's `indexValues` gives it a function: `indexValues: { finished: (data) => data.state === "done" }`. The store computes that field again on every put and indexes it like any other, so the object need not store it. A store opened with objects already in it builds the declared indexes from those objects.

## The logger

`ctx.logger.write(text)` appends a line (a newline is added when missing) to a file under `<store>/logs/` named by the plugin, the kind of call and its name (`logs/notes/actions/publish.log`) and returns the path; `createPluginLogger(storeRoot, ...segments)` makes one. Each segment is cleaned to letters, digits, `.`, `_` and `-`.
Put the returned path in a fact.

## Objects and the log

The store holds objects and their facts. The run log is separate: it holds each run's facts (steps entered, results, answers) and the global inputs, and only the kernel and the runner write it. A plugin reads a run through the views (`ctx.runTimes` in a view) and writes to the log only by returning results.

## Rules

- Open nothing yourself: use `ctx.store`. A SQLite file of your own must open with the settings in [the platform module](platform.md#sqlite-open-settings).
- Never put a secret in `data` or in a fact; use [secrets](settings.md#secrets).
- Declare `index` for every field you filter on; an unindexed `where` is refused.
