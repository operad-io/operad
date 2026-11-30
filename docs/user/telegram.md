---
description: The Telegram plugin: talk to a bot chat from Telegram and answer what waits for you there.
---

# Telegram

The `telegram` plugin lets you write to a bot from Telegram and answer there what
waits for a person. A message you send opens a [chat](chats-and-bots.md) on a bot;
the bot's replies come back to Telegram; a question the agent asks arrives as a
message with one button per choice. A new home has it on; it does nothing until
it has a token, and works only while `operad serve` runs.

## Why it exists

The phone app and the terminal are not always at hand, and Telegram is. The plugin
puts the same chat and the same pending items in a conversation you already keep
open. Nothing is a copy: the chat is the chat the app shows, and an item answered
in Telegram is answered everywhere.

## Set it up

1. In Telegram, talk to BotFather and create a **new bot** for operad. Do not reuse
   a bot some other program already uses: Telegram lets only one client pull
   updates for a token, so two programs on one token take messages from each other
   and one of them stops working.
2. Find your own numeric Telegram user id. A bot that reports it (such as
   `userinfobot`) is run by a third party, who sees what you send it; the id is
   also in the `from` field of any update the Bot API gives your own bot.
3. Enable the plugin and store the token as the plugin's secret:

   ```sh
   operad plugin enable telegram
   operad secret set telegram token
   ```

   The token never reaches history, a log line or an error.
4. Write your user id in `config.json` (see [Settings](#settings)) and start
   `operad serve`.
5. Send the bot a message in a private chat. A chat opens on the bot named by `telegram.bot`
   (`default` unless you change it) and the reply arrives in the same Telegram chat.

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

## Settings

| Key | Type | Default | Allowed values | When it takes effect | Wrong value |
|---|---|---|---|---|---|
| `telegram.users` | array of integers | `[]` | Telegram user ids | When `operad serve` starts | Refused by the schema; an unlisted user is recorded and starts nothing |
| `telegram.bot` | string | `"default"` | a bot name from the `bot` section | When `operad serve` starts; used when a listed user writes first, and again after their chat is closed | Refused by the schema; a bot that is not written is refused when the message opens the chat |
| `telegram.pending` | array of strings | `[]` | plugin names, such as `dev` | When `operad serve` starts | Refused by the schema |

The secret is `token`, set with `operad secret set telegram token`.

## What a listed user can do

A user whose id is in `telegram.users`, writing in a private chat with the bot:

- Writes to a chat. The first message opens a chat on the `telegram.bot` bot and
  binds it to that Telegram chat; later messages go to the same chat. Each listed
  user has a chat of their own. When the chat is closed, the next message opens a
  new one. The message is yours: it counts as written by you, with your Telegram
  user id as the sender, and the history of a run says which Telegram message
  started it.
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
  Telegram cannot pick several choices at once: such a question that also takes
  your own words lists its choices and takes a reply as those words, and one
  that takes only choices makes its whole form say to answer it in the app.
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
nothing starts. A tap from an unlisted user counts for nothing.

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
is skipped. A progress message left by a stopped process is deleted on the next
start.

## When it does not work

- `not set up: the telegram plugin has no token` (in the plugin's log): run `operad secret set telegram token`, then restart `serve`.
- The bot answers nobody: the id is not in `telegram.users`, or the message was in
  a group.
- Messages from the bot stop coming and another program uses the same token: make a
  bot of its own for operad.
