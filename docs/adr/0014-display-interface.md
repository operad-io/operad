# ADR 0014: The Display Interface and Content

Status: accepted

## Decisions

### D1: The functions of an object type

- `row(object)` → `{ id, title, state, note?, parent? }` is one row in a list. `parent` is the id of the upper-level object (ADR 0015). It must be a pure function and fast: it reads only stored object data and runs no git and starts no process. `note` is a short text at the end of the row (cost, elapsed time). A row may also carry `data`, an object of JSON the plugin defines for its clients (a bot's scheduled prompts, the scheduled prompt that opened a chat); the kernel checks only that it is an object and passes it through unchanged in list, get and pending rows.
- `context(ctx, object)` → `{ used, window?, model? }` is optional: numbers a detail page shows beside the row, such as how full an agent's context is. It may read facts and may be slow; the kernel passes it through and reads no meaning of its own into it.
- `sections(object)` → `[{ id, title, live? }]` says which sections a detail page has; it is only a table of contents. `live` means the content is still growing (a worker's log).
- `sectionAlias(object, sectionId)` → `{ section, cursor? }` is optional: where an old section id that the page no longer lists is read now. The kernel finds the named section in the table of contents and starts at the alias's cursor, dropping an `after` made for the old id. Without it an unknown section is refused.
- `load(ctx, object, sectionId, { cursor })` → `{ markdown, next? }` is the content of one section. It is called only when a user opens it, it may be slow, and when it is long it is paged.

### D2: Content is Markdown only

The content is CommonMark with GFM tables and fenced code blocks: a diff is ```` ```diff ````, a table is a GFM table, a figure is ```` ```mermaid ````. Each client needs just one renderer. The command line converts to coloured text in a terminal, and `--raw` gives the original. A diff per file is expressed by making each file one section; no new content type is added.

### D3: What the kernel does

- On a list it adds to each row two marks it knows itself, **waiting** (for a person) and **running**. The two marks override the row's `mark` (ADR 0016): a waiting row is always drawn as waiting, and a running row whose plugin gave no `mark` is drawn as running. A plugin may also say its object's own work is running although no run is on the object itself, as a routine's run is a run of the record it opened; the kernel draws that row running too, and a run on the object still counts.
- It adds a **history** section at the end of a detail page automatically.
- `load` has a timeout and a size limit; when it truncates, it says how to see the whole content (`operad show <id> --section <section> --full`).
- When an object changes, it pushes "this id changed", and a client fetches `row` again and the open `live` section.

### D4: The client API

The API, shared by the three clients: `list <type>`, `get <id>` (row, the table of contents of sections, the usable actions), `section <id> <section> [cursor]`, `events` (change push), `act <plugin:action> <id> [note]`, and `settings` and `set` (ADR 0017). The command line calls it directly on the local machine, and the TUI and iOS use the same interface. The result of a section can carry `pages: [{ label, cursor }]` (the table of contents of a long section; the cursor of the first page is omitted); the client API and HTTP pass it through unchanged.

### D5: A plugin does not touch colour, layout or navigation

A plugin gives semantics (the `mark` of ADR 0016), not colours or icon names. The main button is the first action and the rest are in `⋯`; an action that needs confirmation is shown in red at confirmation. Navigation is pending, running, and browsing by level (ADR 0015). A plugin writes English only, and the client translates the rest of the words on the interface. There are no batch actions.

### D6: An elapsed duration has one format

Every duration that measures how long something took uses the elapsed format: at most two units, a space between them, no zero padding, floored, the second unit left off when it is zero, `<1s` under one second, and days from 24 hours. The unit letters `d`, `h`, `m` and `s` stay untranslated in every language.

| Input | Text |
|---|---|
| 400 ms | `<1s` |
| 7 s | `7s` |
| 59 s | `59s` |
| 61 s | `1m 1s` |
| 125 s | `2m 5s` |
| 59 m 59 s | `59m 59s` |
| 1 h | `1h` |
| 1 h 47 m 12 s | `1h 47m` |
| 26 h | `1d 2h` |
| 3 d | `3d` |
| 1 h 0 m 59 s | `1h` |
| 24 h 30 m | `1d` |
| 999 ms | `<1s` |
| 1000 ms | `1s` |
| 59999 ms | `59s` |
| 60000 ms | `1m` |
| 86399999 ms | `23h 59m` |
| 86400000 ms | `1d` |

An age in a list (`3m`, `5h`, `2d`, one unit) and a duration in words are not elapsed durations and keep their own form.

### D7: A question's address, code and secret input

A question's `url`, `code` and `secret` (ADR 0008 D8) reach a client beside
its text, choices and free text, in the pending item, the object page and the
HTTP read. A client shows the address as something a person can open and the
code as text a person can copy; a client that cannot open an address shows it
as text. A secret answer is typed into a masked field that never echoes the
value, and the client neither shows it again nor keeps it. A one-question form
of choices is still answered with a `choice`; any other answer goes as
`answers`, unchanged from D4.

### D8: A pending item can show with other objects

A pending item is about one object, whose actions it offers, and may name others it `covers` (`<type>:<id>`). A client shows an item with its object and with every object it covers, such as the chat that caused it. It is one item: its action is run on its own object, wherever the person ran it, and it leaves every place together. A plugin's standing item may also name which of the object's actions it offers; the kernel still offers only those that hold.

A question a run waits on can cover objects too. A plugin may name them for a waiting run (`waitCovers`, given the run's flow and object); the kernel asks each time the pending view is built, so the list follows what holds then, and carries it as the item's `covers`. A plugin derives it from stored data, never from what a client or an agent passes. Answering the question from any place is the same answer to the same wait.

A waiting run's item offers the object's actions that hold, except those that declare `offeredOnWaits: false`, such as one that starts what is already waiting. Such an action stays on the object's page and in a standing item that names it.
