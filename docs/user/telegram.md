---
description: The Telegram plugin: talk to a bot chat from Telegram and answer what waits for you there.
---

# Telegram

The `telegram` plugin lets you write to a bot from Telegram and answer there what
waits for a person. A message you send opens a [chat](chats-and-bots.md) on a bot;
the bot's replies come back to Telegram; a question the agent asks arrives as a
message with one button per choice. A new home has it on; it does nothing until
it is [set up](#set-it-up), and works only while `operad serve` runs.

## Why it exists

The phone app and the terminal are not always at hand, and Telegram is. The plugin
puts the same chat and the same pending items in a conversation you already keep
open. Nothing is a copy: the chat is the chat the app shows, and an item answered
in Telegram is answered everywhere.

## Set it up

In a chat with a bot, press **Connect Telegram** (in a chat with no message
yet), write that you want to connect Telegram, or type `/setup telegram`. The
bot walks you through it, and everything you answer is answered in that chat:

1. In Telegram, talk to [BotFather](https://t.me/BotFather) and create a **new
   bot** for operad with `/newbot`. Do not reuse a bot some other program already
   uses: Telegram lets only one client pull updates for a token, so two programs
   on one token take messages from each other and one of them stops working.
2. Paste the token BotFather gives you into the hidden field that appears in the
   chat (also in Pending). The field stays for ten minutes at most; ask the bot
   for it again after that. operad checks the token with Telegram and asks again
   for one Telegram does not take. The token never enters the chat, the agent's
   context, history, a log line or an error. Do not send it as a chat message.
3. Send your new bot any message in Telegram. Back in the chat, pick your account
   by its name; you do not need to know your user id.
4. Approve the proposal that adds your account to `telegram.users`.
5. Send the bot one more message: the first one was not passed on. A chat opens
   on the bot named by `telegram.bot` (`default` unless you change it) and the
   reply arrives in the same Telegram chat.

No restart is needed. A running `operad serve` takes up a new or changed token
within a few seconds, and the approval makes it read the settings again.

The accounts offered in step 3 are those that wrote to the bot while
`telegram.users` was empty. Anyone who finds the bot can write to it, so pick
only your own. To allow another account later, add its id to `telegram.users` in
`config.json`: sender names are kept only while nobody is listed, so the
proposal path is for setting up the first account. `telegram.users` is
person-only: the one proposal that changes it adds a sender kept during setup,
and nothing else.

To set it up by hand instead, run `operad secret set telegram token` and write
your user id in `config.json`. To find your id, send `/start` to the Telegram
account @userinfobot; it answers with your numeric id:

```json
{
  "plugins": {
    "telegram": {
      "settings": {
        "users": [123456789],
        "bot": "default",
        "pending": ["dev"]
      }
    }
  }
}
```

## Topics in a private chat

Telegram can split a private chat with a bot into topics. Open BotFather's mini
app (the button beside the message field in the chat with BotFather; the
`/mybots` menu does not have this setting), choose the bot, open **Bot
Settings** and turn on **Threaded Mode** (Telegram may show the setting as
**Topics**). Then each topic in the private chat is a chat of its own in
operad:

- The first message in a topic opens a chat on the bot. Its title is the topic's
  name when Telegram gave one. Later messages of that topic go to the same chat;
  when that chat is closed, the next message in the topic opens a new one.
- Replies, typing, progress, the files of a reply, the questions and pending
  items of that chat, and the answer to a command typed there stay in that topic.
- The chat with no topic is the main chat. A routine's result and the items of
  the plugins in `telegram.pending` go there, not into a topic.
- A topic Telegram deletes loses its binding and gets one line in the plugin's
  log. The operad chat stays open and is still in the app; a later message in
  that topic opens a new chat, and nothing is sent to the main chat instead.

Without Threaded Mode nothing changes: each listed user still has one chat.
Topics of a group are not served.

## Settings

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `telegram.users` | array of integers | `[]` | Telegram user ids | When `operad serve` reads `config.json` again, which a change of the file does | Refused by the schema; an unlisted user is recorded and starts nothing |
| `telegram.bot` | string | `"default"` | a bot name from the `bot` section | When `operad serve` starts; used when a listed user writes first, and again after their chat is closed | Refused by the schema; a bot that is not written is refused when the message opens the chat |
| `telegram.pending` | array of strings | `[]` | plugin names, such as `dev` | When `operad serve` starts | Refused by the schema |

The secret is `token`, set from a chat (see [Set it up](#set-it-up)) or with
`operad secret set telegram token`. A change takes effect within a few seconds
while `serve` runs.

## What a listed user can do

A user whose id is in `telegram.users`, writing in a private chat with the bot:

- Writes to a chat. The first message opens a chat on the `telegram.bot` bot and
  binds it to that Telegram chat; later messages go to the same chat. Each listed
  user has a chat of their own, and with Threaded Mode each topic is a chat of its
  own (see [Topics in a private chat](#topics-in-a-private-chat)). When the chat
  is closed, the next message opens a new one. The message is yours: it counts as
  written by you, with your Telegram user id as the sender, and the history of a
  run says which Telegram message started it.
- Sends a photo, document, video, audio or voice file. It reaches the chat as an
  attachment, with your caption as its text; several files sent as one album
  arrive as one message with every file. A file larger than 20 MB is not
  downloaded, and the bot answers with a line naming it and the limit; a file
  that cannot be downloaded gets a line too. Either way the rest of the message,
  its text and its other files, still goes through. A file or album sent as a reply to a
  question carries its caption as the answer; a reply to a secret question is
  dropped like any other, and a file whose caption answers a question or a note
  is not passed on as a message either: the bot says the caption was taken as
  the answer. Files from someone not listed are not downloaded.
- Answers a question by tapping a button. A tap counts as your answer, given as
  your Telegram user id, and as the confirmation when the action asks to confirm.
  A question that carries a command for you to run, such as pi's login, shows it
  in a paragraph of its own under the question.
  A question that takes a secret, such as an API key, has no button: answer it
  in the app. A reply to its message is not passed on to anything, and you are
  asked to delete it. Do not send a secret as an ordinary message: that goes to
  the chat.
- Answers a question that takes your own words, such as a login step that asks
  for text, by replying to its message; the reply is the answer. When it also
  offers choices, tap one or reply. A form with several questions arrives as one
  message per question: answer each on its own message, in any order. Each
  message then ends `answered: X`, and the form is sent when the last question
  has an answer. Until then the item still waits, and an answer you gave in
  Telegram cannot be changed there; answering the form in the app replaces all
  of them. A reply holds at most 4000 characters.
  Every question of a form has a **Skip** button, which leaves that question
  unanswered. Telegram cannot pick several choices at once: such a question that
  also takes your own words lists its choices and takes a reply as those words,
  and one that takes only choices says to answer it in the app; the form's other
  questions are still asked on their own messages.
- Answers an item that needs words, such as a reject, by replying to its
  message. With several such actions, begin the reply
  with the action's name and a colon, such as `reject:`. Text that is not a reply
  to such an item is an ordinary message to the chat.
- Answers the items of the plugins in `telegram.pending`. With `["dev"]` the
  `dev` plugin's merge and confirm items are answerable from Telegram.
- Types `/pending` to see what waits for a person now, from every plugin,
  whatever `telegram.pending` lists. Each item arrives as the message described
  under [What is sent](#what-is-sent), and an item already open in that chat is
  not sent again.
- Types a command, such as `/model sonnet`, `/effort high`, `/close` or
  `/help`. It runs at once, leaves one entry in the chat's transcript, and never
  reaches the agent. A command that takes one choice answers with buttons when
  it is sent without one.

Everyone else can do nothing. A message from a user who is not listed, and every
message in a group, is recorded and answered with nothing: no chat opens and
nothing starts. A tap from an unlisted user counts for nothing. While nobody is
listed, the id and names of an account that writes in private are kept for the
setup to show.

## Commands

Telegram shows the chat's commands under the message box: the name to type and
the one line the action declares. The list follows the chat; when the chat is
closed, no command is available, and a new chat brings the list back. A command
whose name Telegram's menu does not take (lowercase letters, digits and
underscores, at most 32 characters) is left out of the menu and still runs when
it is typed.

A command is typed like any other text, and `/model@your_bot sonnet` is the same
as `/model sonnet`. Telegram's own `/start` answers with a short greeting that
points at `/help`; it never reaches the agent. A command typed before you have a
chat opens one, as a first message does.

A command that takes one choice, such as `/model` or `/effort`, sent without the
choice answers with a button for each one instead of running. When there are
more choices than fit, `«` and `»` open the other pages. Tapping one runs the
command with that choice, the buttons go, and the message ends
`chosen: <choice>`. What a typed command returns is sent back as a message, so
`/help` lists the commands and `/close yes` says the chat is closed. Only a
listed user's command runs; one from anyone else is dropped without a reply.

## What is sent

- Each reply of a chat bound to Telegram, and the line that says a reply failed.
  Markdown is cut down to what Telegram shows (bold, italic, code, links;
  headings and lists become plain lines), and a long reply goes out as several
  messages. A failed send is tried again with growing waits. Replies written
  before the plugin first ran are not sent.
- The files a reply or a routine's result carries, sent after its text, one by
  one in order. A PNG, JPEG or WebP of at most 10 MB arrives as a photo and
  everything else as a document; the caption the file carries is plain text, cut
  to 1024 characters. A reply that carries files and no text sends them alone.
  A failed file send is tried again with growing waits, like the text. A file
  Telegram refuses, or one that is no longer there, gets one line naming it by
  its file name only; the other files still go.
- The typing indicator. While a reply of a chat bound to Telegram is being
  written, that Telegram chat shows the bot as typing; it stops when the reply or
  a failure line is recorded, or the reply ends, fails or is stopped.
- What a command returned, and the greeting `/start` answers with.
- The progress of a reply, as one message that is edited. Once the agent has
  written its first text or started a tool call, that message shows what it has
  written so far and the tool calls still running. It changes at most once every
  two seconds, and only when the text changed; a long text shows its end. When
  the reply is finished, the reply arrives as new messages (so the phone
  notifies you once) and the progress message is deleted. A failed or stopped
  reply removes it or replaces it with the failure line. Nothing is shown before
  there is something to show, and a failed progress edit never keeps the reply
  from arriving.
- Each item waiting in a chat bound to Telegram (a question of the chat, a
  proposal its agent made, the login its message waits for, or a question that
  login asks), and each item of a
  plugin listed in `telegram.pending` (to every listed user). It is one message
  with a button for each choice, or one message per question for a form with
  several. A button that answers nothing, such as a
  proposal's `review`, sends what it shows and the buttons stay. After an answer from anywhere (Telegram, the app, the command line)
  the buttons go and the message ends `answered: X`, X being the choice. A tap on an
  item that was already answered says so and changes nothing.
- What `/pending` sends: one short line with how many items wait, then each
  waiting item as the message above. An item already sent and still open is not
  sent again, and the count line says how many were already sent; with nothing
  waiting the line says so.

## Restarting

The plugin keeps what it has read and sent under `<home>/telegram/`. If `serve` is
stopped and started, no message is written twice, no reply is sent twice and none
is skipped. A file a reply carries is sent once: a restart between two files
neither sends one of them twice nor leaves one out. A file is downloaded once and
its message written once; a restart between the two neither loses nor doubles the
message. A progress message left by a stopped process is deleted on the next
start.

## When it does not work

- `not set up: the telegram plugin has no bot token` (in the plugin's log): ask a
  bot to connect Telegram, or run `operad secret set telegram token`.
- No hidden field appears: `operad serve` is not running, or an earlier field is
  still waiting in Pending.
- Your account is not offered: send the bot a message after the token was taken,
  in a private chat.
- The bot answers nobody: the id is not in `telegram.users`, or the message was in
  a group.
- Messages from the bot stop coming and another program uses the same token: make a
  bot of its own for operad.
