---
name: setup-pi
description: Setup Pi. Get the pi agent working in operad, which means having a pi library, logging in to a model and checking again.
---

I want operad's `pi` agent to work on this machine. Reply in the language I write to you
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
  The login to a model, which the check does not cover, is one more step after them.

Take the steps for the missing items listed above, in this order.

- `enable` (the plugin is off): propose turning `pi` on: call the operad `command`
  tool with plugin `bot`, verb `plugin` and the arguments `{bot}`, `pi` and `on`.
  With no `pi` on my `PATH`, approving it also installs operad's own pi and needs the network
  once.
- `agent` (pi is not installed): operad installs its own pi when it starts, with no `pi` on
  its `PATH`, and when `pi` is turned on. Ask me to check the network, then propose turning
  `pi` on again, which installs it again: call the operad `command` tool with plugin `bot`,
  verb `plugin` and the arguments `{bot}`, `pi` and `on`. I may instead install pi myself,
  by running `bun add -g @earendil-works/pi-coding-agent` in a terminal.
  If `pi` works in my terminal and is still reported missing, the running operad has an older
  `PATH`: ask me to quit operad and open it again, and to restart the computer if the item
  stays.
- `check` (the check failed): read what it says. When pi is too old, ask me to update it the
  way I installed it. When it names the `command` setting of the `pi` section of
  `config.json`,
  ask me with the form whether that path is right, with the choices "It is right" and "It is
  wrong". If it is wrong, ask me for the right one, and propose it: call the operad `command`
  tool with plugin `bot`, verb `plugin`, the arguments `{bot}`, `pi`, `set` and `command`, and as
  its input the value as a JSON string, or `null` to use the default.

The check does not cover the login to a model. Once nothing is missing, ask me with the form
whether I am logged in, with the choices "Logged in" and "Not yet". If not yet, find a bot that
can sign pi in: one whose agent is `pi`, or one that names no agent. A bot of another agent,
which `{bot}` may be, cannot. Look with the operad `list` tool for type `bot` and `show` each:
today a bot that can sign pi in is one that lists `bot:login`. Take `{bot}` when it does, else
`default` when it does, else ask me with the form which of those that do. Ask me to choose
**Log in** (登录) for that bot, named, on its page or on the pending item that says it is not
logged in to a model. Its questions show in Pending. It asks for an API key, and for a ChatGPT
plan it shows the command line I run myself, which works with operad's own pi too. If no bot
lists it, ask me to create a bot whose agent is `pi`. Either way, then ask with "Done" and
"I need help" as above.

After each step, check again: call the operad `command` tool with plugin `bot`, verb `setup`
and the arguments `{bot}` and `pi`. Say how many steps are left. Stop when it says nothing
is missing and I am logged in. If an item stays, tell me what the check says, do not claim it
is set up, and ask with the form whether to try again or stop here.
