# ADR 0033: The Telegram Plugin

Status: accepted

## Background

Telegram is the first channel and the first outside source, and in operad's eyes it is two things in one plugin: it sends pending items and replies out (a channel), and turns a person's messages into events (a source). It runs inside `operad serve`, sees changes of pending items directly and answers through the same client API as the app. A single long-polling `getUpdates` consumer is allowed per token, and the Telegram plugin of Claude Code on the owner's machine already holds one, so operad needs a separate Telegram bot.

## Decisions

### D1: No card object in the first channel

`telegram` is an in-process plugin; it watches pending items directly and answers through the existing action interface. A persistent card object (version, claiming a card, reporting delivery) is not built. Idempotence holds anyway: a pending item can be answered only once, and the action interface refuses the second answer.

### D2: The plugin gets the client API

A plugin started by `serve` (`start(ctx)`) receives, besides `emit`, the client API (`list`, `get`, `section`, `events`, `act`, plus `pending` and `answer`), the same one HTTP and the TUI use. `act` and `answer` must carry an `actor` (`{ via: "telegram", id: <Telegram user id> }`, ADR 0007 D2). `answer` answers a wait that has no object action (what the agent asks in a chat, a free-text answer); a pending item that has actions still goes through `act`. The kernel opens no separate interface for channels.

### D3: Source side

The plugin long-polls `getUpdates`, and for each message calls `ctx.emit` with `source: "telegram"`, `key` the `update_id` and `object` the bound chat's id; one `update_id` is recorded once. The `offset` is kept in the plugin's own state file, and deduplication relies on the event's `key`, never on the `offset`. There is no public webhook, so signature checking does not arise.

### D4: Settings and secret

The plugin is `telegram`. The token is the secret `token` (`operad secret set telegram token`) and never enters a fact or a log. Without a token the plugin is not set up: `serve` starts nothing for it, writes one line to the plugin's own log and reports no failure or pending item, and the plugin's check reports the missing item `token` (ADR 0010 D7). A token takes effect when `serve` next starts. The settings are `users` (the Telegram user ids allowed to use it), `bot` (the bot used to open a chat automatically, default `default`) and `pending` (which plugins' pending items are also sent to Telegram besides the bound chats', default empty; `["dev"]` lets merge and confirm be answered in Telegram).

### D5: Binding is automatic

The first time a listed user writes to the Telegram bot in a private chat, the plugin opens a chat on the configured bot and binds this private chat to it; messages after that go into the same chat. When that chat is closed, the next message opens a new one. Each listed user has a chat of their own. Only private chats are served: no groups, and no action to bind an existing chat or to change the bot.

### D6: Messages of listed users count as made on the spot

A message from a listed user counts as started by a person on the spot; the input carries the `actor`. A message from someone not listed is only recorded: no reply, no chat, nothing started.

### D7: What is sent

Each new reply of a chat bound to Telegram is sent to that Telegram chat once, and so is each result a plugin delivers into it (ADR 0026 D19), under its header, such as `Routine · Morning news`. Pending items are sent: every question in a chat bound to Telegram, every item that covers such a chat (ADR 0014 D8, such as a proposal its agent made, the login its message waits for or a question that login asks), and the pending items of the plugins listed in `pending`. A listed user may type `/pending` in a chat bound to Telegram: the plugin then sends one short line with how many items wait for a person now, from every plugin whatever `pending` lists, and then each waiting item as the message a pushed item gets, with its buttons and reply-for-note. An item already sent and still open is not sent again; the count line says how many were already sent. With nothing waiting the line says so. Only the command shows items of a plugin the setting does not list; nothing is pushed for it. While a reply is written, the bound Telegram chat shows the bot as typing and one progress message that is edited to the unfinished part of the transcript, the text being written and the tool calls in progress; the plugin edits it at most once every two seconds per chat and only when the text changed. When the reply is finished, the final reply is sent as new message(s) exactly as without progress, and the progress message is deleted. A failed or stopped reply removes or replaces the progress message with what the chat records. The final reply is never lost to a failed progress edit. Markdown is reduced to what Telegram accepts, and a long reply is split into several messages; this is done inside the plugin.

A message from a listed user gets a 👀 reaction at once, before its run is reported; a command gets none, because its outcome is its answer. The reaction stays after the reply. A reaction Telegram refuses is logged once and changes nothing else. Typing starts as soon as such a message is accepted, before its run is reported, and ends when nothing is unanswered, on failure, or on stop.

### D8: How a pending item is answered

An option is a button (an inline keyboard, one per option). A question whose answer can be the person's own words (a form question with `freeText`, ADR 0008 D7) is answered by replying to its message; when it also offers one choice to pick, the choices are buttons too, and a tap or a reply answers it. Such a message has no button for an action of the item's object. A form of several questions is sent as one message per question, and each is answered on its own message. The kernel takes one answer for a whole form, so the plugin keeps each answer in its own state file, marks that message answered, and sends the form when every question has one; a kept answer cannot be changed in Telegram, and a form answered elsewhere drops the kept answers. A question that takes several choices and `freeText` lists its choices and takes a reply as the person's own words; picking several choices is left to the app, and a form with a question that offers that and no `freeText` is one message that says to answer in the app, with no button. A question that takes a secret (ADR 0008 D8) is not answered through Telegram: its message shows the question and its address, says to answer it in the app, and has no button. A reply to that message, before or after the question closes, is dropped: it is not an answer, not a message to any chat, and none of its text is recorded; the plugin says so and asks the person to delete it. A message that is not a reply to it is an ordinary message. An action on an item that asks no question and that leaves the item pending, such as a proposal's review, answers nothing: its text is sent to the Telegram chat and the buttons stay. An action that needs a reason (such as reject) is answered by replying to the item's message, and the reply is matched by `reply_to`; plain text sent against an item with buttons is not an answer but an ordinary message to the chat. A channel secret alone cannot do owner actions: the answer is a person's, and the plugin only passes it on, which needs the sender to be listed. When an answer arrives, the buttons go and the message is edited to "answered: X"; an item answered elsewhere (the phone, the command line) is edited the same way on Telegram.
