# ADR 0005: The Storage Backend and Change Facts

Status: accepted

## Background

The kernel's storage is a replaceable backend (ADR 0002). Plugin objects live in the same store, and recording a whole snapshot of an object on every change made the store grow by about 19 MB a day, almost all of it the full snapshots a `dev` task wrote on every state change together with its brief (14,703 snapshots, 108 MB when measured).

## Decisions

### D1: One log interface, one conformance test, one backend

The storage is a log interface plus one conformance test. The only backend shipped is `sqlite` (`bun:sqlite`, WAL), and it passes the conformance test. Storage stays `sqlite` only: a run is not stored as a separate JSONL file.

### D2: Object facts record changes only

Every status change of a `dev` task used to write a full snapshot of the object with its brief, so `plugins.sqlite` grew about 19 MB a day; recording changes only removes that. The object store's `put` does not write the whole object into the fact each time. It writes only the top-level fields that changed (those whose values differ by deep comparison) and the names of removed fields. The current value of an object is still stored whole in the object table. Existing full snapshots are migrated once into changes when an older store is opened; the schema version becomes 2. A plugin that reads facts (`dev`'s Answer section and throughput, `chat`'s transcript) reads them as changes.

### D3: A put can write facts with its change

The object store's `put` takes an optional `facts` function. The store calls it under the write lock with the object's value before the put (none for a new object) and the value the put stores, and appends the facts it returns after the change fact, in the same transaction, with the put's object and cause: the object, its change and these facts are stored together or not at all. Their types begin with `object.`; the store keeps that prefix for itself, so an appended fact cannot use it and a reader can tell a fact that is part of a change from one appended alone. An object's history in its own words lists the change and leaves these facts out.

### D4: `dev` records a task's content once

A task's attempt and brief used to be recorded whole in every change fact, so an earlier attempt's answer or review could be found only by folding every change. Every `dev` write of a task passes one `facts` function (D3), which records what the write added, each once:

- `object.dev.answer`: an attempt's final answer, `{ attempt, finalMessage }`, when the attempt's nonempty answer differs from the version before; a `finalMessage` of null clears that attempt's answer.
- `object.dev.review`: a review round's record, `{ attempt, round, record }`, when the record differs from the version before; a record without a round is round 1.
- `object.dev.brief`: a change to the brief as one replacement, `{ from, removed, text }`: `removed` UTF-16 units at `from` replaced by `text`, never cutting a character in half. A new task's first fact holds its whole brief, so the brief facts alone rebuild every version of the brief.

`dev`'s Answer, Review and Metrics sections and the repository's throughput fold a task's changes and take each version's answer and review record from these facts: a version whose attempt holds an answer or a review gets the latest one the facts recorded for that attempt, up to and including the facts written with that version. A task, or the part of its history, written before these facts existed folds its changes alone. Existing facts are never migrated, deleted or rewritten, so this reading of changes stays.
