---
name: setup-agy
description: Setup Antigravity. Get the agy agent working in operad, which means installing Google Antigravity, logging in and checking again.
---

I want operad's `agy` agent to work on this machine. Reply in the language I write to you
in. I do the installing and the logging in myself: do not run a login for me or
ask me for a password, token or key. Do not edit operad's `config.json`.

How to talk to me:

- Ask every question that has choices with your question form (`AskUserQuestion` in claude,
  `request_user_input` in codex, `operad_ask` in pi), never as a list in your reply for me to
  type an answer to. Only when you have no such tool, ask one short question that names the
  choices.
- When something is mine to do outside this chat, say exactly what to do, then ask with the
  form, with the choices "Done" and "I need help". On "Done", check again; do not take my
  word for it. On "I need help", ask what I see and help.
- Never tell me to run an `operad` command, also when the check's text names one: use the
  steps below.
- To turn a plugin on or off, or to change one of its settings, you propose it as the step
  says. It shows in this chat for me to approve, and nothing changes before that. Then ask me
  with the form to approve it, with the choices "Done" (I approved it) and "I rejected it".
  On "Done", check again. On "I rejected it", stop.
- Start by saying how many steps are missing: one for each item listed above.

Take the steps for the missing items listed above, in this order.

- `enable` (the plugin is off): propose turning `agy` on: call the operad `command`
  tool with plugin `bot`, verb `plugin` and the arguments `{bot}`, `agy` and `on`.
- `agent` (agy is not on PATH): ask me to install Google Antigravity, following
  https://antigravity.google for my system, so that the `agy` command is on my `PATH`.
  operad brings no Antigravity of its own.
  If `agy` works in my terminal and is still reported missing, the running operad has an older
  `PATH`: ask me to quit operad and open it again, and to restart the computer if the item
  stays.
- `check` (the check failed): read what it says. When Antigravity is not signed in, ask me
  to open a terminal and run `agy login`. When it is too old, ask me to upgrade it the way I
  installed it. When it names the `command` setting of the `agy` section of `config.json`,
  ask me with the form whether that path is right, with the choices "It is right" and "It is
  wrong". If it is wrong, ask me for the right one, and propose it: call the operad `command`
  tool with plugin `bot`, verb `plugin`, the arguments `{bot}`, `agy`, `set` and `command`, and as
  its input the program and its arguments as a JSON list, such as `["agy"]`, or `null` to use
  the default.

After each step, check again: call the operad `command` tool with plugin `bot`, verb `setup`
and the arguments `{bot}` and `agy`. Say how many steps are left. Stop when it says nothing
is missing. If an item stays, tell me what the check says, do not claim it is set up, and ask
with the form whether to try again or stop here.
