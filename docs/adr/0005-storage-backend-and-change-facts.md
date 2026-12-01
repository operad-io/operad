# ADR 0005: The Storage Backend and Change Facts

Status: accepted

## Background

The kernel's storage is a replaceable backend (ADR 0002). Plugin objects live in the same store, and recording a whole snapshot of an object on every change made the store grow by about 19 MB a day, almost all of it the full snapshots a `dev` task wrote on every state change together with its brief (14,703 snapshots, 108 MB when measured).

## Decisions

### D1: One log interface, one conformance test, one backend

The storage is a log interface plus one conformance test. The only backend shipped is `sqlite` (`bun:sqlite`, WAL), and it passes the conformance test. Storage stays `sqlite` only: a run is not stored as a separate JSONL file.

### D2: Object facts record small changes

Every status change of a `dev` task used to write a full snapshot of the object with its brief, and then the whole of each changed top-level field, so `plugins.sqlite` grew 10 to 19 MB a day, almost all of it a task's attempt and brief written again on every change. The object store's `put` writes the changes only. The current value of an object is stored whole in the object table; a change fact holds:

- `changed`: each top-level field whose value differs by deep comparison, with its new value;
- `removed`: the names of the top-level fields it removed;
- `inner`: for a changed top-level field that is an object (not an array) in both the old and the new value, its own `changed` keys and `removed` key names, one level down, instead of the whole field; a new object value larger than 1 KB is set empty in `changed` and filled here, so its small keys stay readable;
- `omitted`: the names of changed values (top-level, or `[field, key]` one level down) whose JSON is larger than 1 KB, recorded by name only, without their content.

A reader that folds changes gets each small value at each version; a value recorded by name only is known to have changed but its content is not in the history. A plugin that needs the content of a large value at an earlier version records it in facts of its own (D3, D4). A fact without `inner` or `omitted` is a change of the same shape, so every change fact is read by one rule.

### D3: A put writes an object type's own facts with its change

An object type a plugin declares can name a `facts` function. On every `put` of that type the store calls it under the write lock with the object's value before the put (none for a new object) and the value the put stores, and appends the facts it returns after the change fact, in the same transaction, with the put's object and cause, and with `change` in their data set to the sequence of that change fact: the object, its change and these facts are stored together or not at all, and a reader places each fact at its change by `change`, not by its own sequence. Their types begin with `object.`; the store keeps that prefix for itself, so an appended fact cannot use it and a reader can tell a fact that is part of a change from one appended alone. An object's history in its own words lists the change and leaves these facts out.

### D4: `dev` records a task's content once

The `task` type names one `facts` function (D3), which records what each write added, each once:

- `object.dev.answer`: an attempt's final answer, `{ attempt, finalMessage }`, when the attempt's nonempty answer differs from the version before; a `finalMessage` of null clears that attempt's answer.
- `object.dev.review`: a review round's record, `{ attempt, round, record }`, when the record differs from the version before; a record without a round is round 1.
- `object.dev.outcome`: an attempt's verify and integration results, `{ attempt, verify, integration }` (each the record's `result`, or null), when they differ from the version before and one of them is set.
- `object.dev.brief`: a change to the brief as one replacement, `{ from, removed, text }`: `removed` UTF-16 units at `from` replaced by `text`, never cutting a character in half. A new task's first fact holds its whole brief, so the brief facts alone rebuild every version of the brief.

`dev`'s Answer and Review sections read the answer and review facts alone. Its Metrics section and the repository's throughput fold a task's changes for the small values and take, for each version whose attempt holds an answer, a review, a verify or an integration record, the latest one the facts recorded for that attempt at or before that version's change. Every task has these facts for its whole history (D5), so no reader rebuilds them from changes.

### D5: An older store is migrated once at schema version 3

A store at schema version 1 or 2 is migrated once when this version opens it, and its schema version becomes 3; an older operad refuses a version 3 store and says to upgrade. Before migrating, the store copies itself to `plugins.sqlite.v2-backup` next to it (`VACUUM INTO`, kept when one is already there) and says where in the log. In one transaction it rewrites every full snapshot as a change and marks every object type as waiting. When a plugin declares a waiting type, the store migrates that type in one transaction: it rebuilds each object's versions from its changes, writes the type's own facts (D3) for every version with `change` set to that version's change fact, replaces any such facts written before, rewrites each change in the shape of D2, and marks the type done. A failure leaves that type as it was. The migration does not compact the live store.
