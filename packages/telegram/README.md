# @operad-io/telegram

The Telegram plugin: the first channel and the first outside source.

A new home turns it on; a home made before needs
`operad plugin enable telegram`. `operad serve` starts it; without a token it
reads nothing from Telegram.

A bot sets it up from a chat with the guide in `skills/setup/SKILL.md`: the
token goes into a hidden field (`telegram connect`), and your account is picked
from those that wrote to the new bot (`telegram senders`, then the
`bot telegram-user` proposal).

```json
{
  "plugins": {
    "telegram": {
      "settings": {
        "users": [123456789],
        "bot": "default",
        "pending": []
      }
    }
  }
}
```

| key | default | meaning |
|---|---|---|
| `users` | `[]` | The Telegram user ids whose private messages become chat messages. A message from anyone else, and every group message, is recorded and starts nothing. |
| `bot` | `"default"` | The bot a chat is opened on when a listed user writes first. |
| `pending` | `[]` | The plugins whose pending items are also sent to Telegram. Items of a chat bound to Telegram are always sent. |

The Bot API token is the plugin's secret:

```sh
operad secret set telegram token
```

The token never reaches a fact, a log line or an error. A running `serve` takes
up a new or changed token within a few seconds.

A listed user's first private message opens a chat on the configured bot and
binds it through the chat's `channels` (`telegram:<Telegram chat id>`); later
messages go to the same chat. A closed chat is replaced on the next message. One
user's messages never land in another user's chat.

A photo, document, video, audio or voice file from a listed user is downloaded
into the chat's attachment directory and recorded with the message; its caption
is the text. An album becomes one message with every file. A file over 20 MB is
not downloaded and a line in Telegram names it and the limit; a failed download
also gets a line and loses only that file. A file name is cleaned to a plain
base name, and files of the same name do not overwrite one another. A file from
someone not listed is not downloaded.

The long-poll offset lives in `<home>/telegram/state.json`. Dedupe does not rely
on it: each update is recorded once as a `telegram` event keyed by its
`update_id`, and a message is written only when the bound chat holds no message
whose source ref is that update id. A killed `operad serve` that starts again
reads the same update without writing a second message or starting a second
reply. A poll that returns is followed at once; only a failed poll waits a
second before the next try.

Each new assistant reply of a chat bound to Telegram is sent to that Telegram
chat once, and so is the line that says a reply failed. Markdown is reduced to
what Telegram accepts (bold, italic, code, links; headings and lists become
plain lines) and a long reply goes out as several messages. A failed send is
retried with growing waits; when it gives up, the plugin records a
`telegram/send_failed` event for the chat (in the run log's inputs) and writes a
line in its own log; the chat's messages are not touched.
The files a reply or a delivery carries are sent after its text, one by one in
order: a PNG, JPEG or WebP of at most 10 MB as a photo and everything else as a
document, with the caption its record has as plain text cut to 1024 characters.
A reply that carries files and no text sends them alone. A photo Telegram refuses
with a 400 is sent once more as a document. A file send that can be retried is
tried again with growing waits, like the text; a file Telegram refuses, or one no
longer on disk, gets one line in the chat naming its base name only, and the
other files still go.
The event does **not** show in `operad history` of the chat or in the chat's History
section: those list only the chat's runs and the actions people ran on it, and read
no source event. Showing it there needs a kernel change. What was sent is kept in `<home>/telegram/sent.json`,
so a restart neither resends a reply nor skips one written while it was down, and
neither resends a file already sent nor skips one not yet sent.
Replies from before the plugin first ran are not sent. A full sweep moves the
point before which messages are not new, and the done records more than a day
behind it are dropped; an unfinished send stays.

While a reply is written, one progress message per reply is edited to the
transcript's unfinished part: the text so far and the tool calls in progress.
It changes at most once every two seconds and only when the text changed; a
long text shows its end within Telegram's 4096 characters, reduced like a reply
so an open code fence is closed. When the reply is recorded, the final reply is
sent as new message(s) and the progress message is deleted. A failed progress
edit never stops the final reply. The progress message id is kept in
`<home>/telegram/progress.json`, so a restart deletes a message a killed `serve`
left behind.

## What waits for a person

An item waiting in a chat bound to Telegram goes to that Telegram chat. An item
of a plugin listed in the `pending` setting goes to every user in `users`.
Nothing else is sent, so `dev`'s items stay out until `pending` lists `dev`.
Each item is one message with one button per option. An action that needs a
note (such as reject) has no button: reply to the item's message and the reply
is the note (with several such actions, begin the reply with `reject:`). A
question with no choices is answered the same way, by replying; text that is not
a reply stays an ordinary chat message. Only a listed user's tap or reply
counts, and it is given through the client API with the actor
`{ via: "telegram", id }`. A tap on a button whose action asks to confirm counts
as the confirmation. After an answer from anywhere the buttons go and the
message ends "answered: X", X being the action or choice; a tap on an item
already answered says so and changes nothing. Where an item was answered
somewhere else and no action shows what it was, the message ends "answered".
What was sent is kept in `<home>/telegram/pending.json`. The file keeps the open
items and the newest 100 answered ones; older answered items are dropped when
the file is read and when an answer is settled.
