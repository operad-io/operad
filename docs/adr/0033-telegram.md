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

The plugin is `telegram`. The token is the secret `token`, given in a hidden field in a chat (D9) or with `operad secret set telegram token`, and never enters a fact or a log. Without a token the plugin is not set up: `serve` reads nothing from Telegram, writes one line to the plugin's own log and reports no failure or pending item. The plugin's check (ADR 0010 D7) reports `token` while there is none and `users` while `users` is empty. A running `serve` looks at the secret every two seconds, so a new or changed token takes effect without a restart: what ran on the old token stops and starts on the new one. The `getUpdates` offset is kept together with the id of its bot, and another bot's token reads from the beginning. The settings are `users` (the Telegram user ids allowed to use it), `bot` (the bot used to open a chat automatically, default `default`) and `pending` (which plugins' pending items are also sent to Telegram besides the bound chats', default empty; `["dev"]` lets merge and confirm be answered in Telegram). `users` is `personOnly` (ADR 0017 D2): no proposal changes it except adding one account the plugin saw write to the bot (D9).

### D5: Binding is automatic

The first time a listed user writes to the Telegram bot in a private chat, the plugin opens a chat on the configured bot and binds this private chat to it; messages after that go into the same chat. When that chat is closed, the next message opens a new one. Each listed user has a chat of their own. Only private chats are served: no groups, and no action to bind an existing chat or to change the bot.

### D6: Messages of listed users count as made on the spot

A message from a listed user counts as started by a person on the spot; the input carries the `actor`. A message from someone not listed is only recorded: no reply, no chat, nothing started. While `users` is empty, the sender of a private message is also kept (the id and the names Telegram gives, never the text), for the setup to show (D9).

### D7: What is sent

Each new reply of a chat bound to Telegram is sent to that Telegram chat once, and so is each result a plugin delivers into it (ADR 0026 D19), under its header, such as `Routine · Morning news`. Pending items are sent: every question in a chat bound to Telegram, every item that covers such a chat (ADR 0014 D8, such as a proposal its agent made, the login its message waits for or a question that login asks), and the pending items of the plugins listed in `pending`. A listed user may type `/pending` in a chat bound to Telegram: the plugin then sends one short line with how many items wait for a person now, from every plugin whatever `pending` lists, and then each waiting item as the message a pushed item gets, with its buttons and reply-for-note. An item already sent and still open is not sent again; the count line says how many were already sent. With nothing waiting the line says so. Only the command shows items of a plugin the setting does not list; nothing is pushed for it. While a reply is written, the bound Telegram chat shows the bot as typing and one progress message that is edited to the unfinished part of the transcript, the text being written and the tool calls in progress; the plugin edits it at most once every two seconds per chat and only when the text changed. When the reply is finished, the final reply is sent as new message(s) exactly as without progress, and the progress message is deleted. A failed or stopped reply removes or replaces the progress message with what the chat records. The final reply is never lost to a failed progress edit. Markdown is reduced to what Telegram accepts, and a long reply is split into several messages; this is done inside the plugin.

A message from a listed user gets a 👀 reaction at once, before its run is reported; a command gets none, because its outcome is its answer. The reaction stays after the reply. A reaction Telegram refuses is logged once and changes nothing else. Typing starts as soon as such a message is accepted, before its run is reported, and ends when nothing is unanswered, on failure, or on stop.

### D8: How a pending item is answered

An option is a button (an inline keyboard, one per option). A question whose answer can be the person's own words (a form question with `freeText`, ADR 0008 D7) is answered by replying to its message; when it also offers one choice to pick, the choices are buttons too, and a tap or a reply answers it. Such a message has no button for an action of the item's object. A form of several questions is sent as one message per question, and each is answered on its own message. The kernel takes one answer for a whole form, so the plugin keeps each answer in its own state file, marks that message answered, and sends the form when every question has one; a kept answer cannot be changed in Telegram, and a form answered elsewhere drops the kept answers. A question that takes several choices and `freeText` lists its choices and takes a reply as the person's own words; picking several choices is left to the app. A question that offers several choices and no `freeText`, or offers neither a choice nor free text, cannot be answered in Telegram: its message says to answer it in the app. Every question of a form has a `Skip` button, which sends it as skipped, so a form whose one question cannot be answered here still completes. A question that takes a secret (ADR 0008 D8) is not answered through Telegram: its message shows the question and its address, says to answer it in the app, and has no button. A reply to that message, before or after the question closes, is dropped: it is not an answer, not a message to any chat, and none of its text is recorded; the plugin says so and asks the person to delete it. A message that is not a reply to it is an ordinary message. An action on an item that asks no question and that leaves the item pending, such as a proposal's review, answers nothing: its text is sent to the Telegram chat and the buttons stay. An action that needs a reason (such as reject) is answered by replying to the item's message, and the reply is matched by `reply_to`; plain text sent against an item with buttons is not an answer but an ordinary message to the chat. A channel secret alone cannot do owner actions: the answer is a person's, and the plugin only passes it on, which needs the sender to be listed. When an answer arrives, the buttons go and the message is edited to "answered: X"; an item answered elsewhere (the phone, the command line) is edited the same way on Telegram.

### D9: Setup Telegram connects a bot and allows an account from a chat

The plugin ships a setup guide (ADR 0010 D7) for its two items, `token` and `users`. A bot's agent follows it, and a person needs only a client. Three commands, each called by that agent through operad's `command` tool and each declared open to agents, do what words cannot.

`telegram connect` asks the person for the token. The command only leaves a request; the running plugin turns it into a run whose one step asks a secret question (ADR 0008 D8). The item covers the chat that called the command, so the hidden field shows there and in Pending. The step checks the token with Telegram (`getMe`), stores it as the secret `token` and asks again, at most three times, for a text that is no token or one Telegram does not take. The token reaches no command argument, chat message, fact, log line or agent.

`telegram senders` names the connected bot and the newest five accounts kept by D6. The person sends the new bot any message and picks their own account by name; nobody looks up a user id.

`bot telegram-user <bot> <id>` makes a bot proposal (ADR 0030 D4) that adds the account to `users`. It takes only an id the plugin kept as a sender, so an agent cannot name an account that never wrote to the bot, and the names its review and pending item show are the kept ones, never the agent's. The pending item is titled `Telegram account <name>` (Chinese `Telegram 账号 <name>`) and its review `Allow a Telegram account` (Chinese `允许一个 Telegram 账号`). `approve` adds the id to `users` in `config.json`, which reloads `serve`; `reject` changes nothing. The message that made an account known is not passed on to any chat. `users` is `personOnly` (ADR 0017 D2) and this is its one exception: nothing else a bot proposes changes it.

### D10: A file from a listed user becomes an attachment of the chat

A private message from a listed user that carries a photo, document, video, audio or voice file is fetched with `getFile` and then the file URL, put in the bound chat's attachment directory, and recorded as one chat message with those attachments; its caption is the message's text, and a file-only message is a message. For a photo the largest size is taken. An album whose updates share a `media_group_id` waits for its quiet on the injected clock and becomes one message with every item in Telegram message id order, with the caption of whichever item has one; an item that arrives in a later long-poll read during the quiet belongs to the same message. A file that replies to a pending item's message follows D8: its caption is the reply's words, so a reply to a secret question is withheld and a reply to an item that takes a note answers it.

A file larger than 20 MB (ADR 0027 D1), which the Bot API also refuses to name, is not downloaded. The person gets one line in Telegram naming the file and the limit, and the rest of the message, its text and its other files, still goes through. A download that fails gets one line too and loses only that file. A file from someone not listed is not downloaded. The download URL holds the bot token; neither the URL nor the token enters a fact, a log line, an error or a test snapshot.

A file name Telegram gives is cleaned to a plain base name before it is a path, and a file of the same name does not overwrite another in the directory. A stop during a download or an album's quiet leaves those updates unread with their offset unchanged, so the next run fetches them. `update_id` deduplication, the 👀 reaction, typing and the rule for users not listed are unchanged. A sticker, location, contact or poll is handled as before.
