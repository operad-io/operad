---
name: setup-terminal
description: Setup Terminal. Get operad's terminals installed, which means downloading the terminal package and checking again.
---

I want operad's `terminal` plugin to work on this machine. Reply in the language I write to
you in. Do not edit operad's `config.json`.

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

Take the steps for the missing items listed above.

- `enable` (the plugin is off): propose turning `terminal` on: call the operad `command`
  tool with plugin `bot`, verb `plugin` and the arguments `{bot}`, `terminal` and `on`.
  Approving it also installs the package; the first time needs the network.
- `install` (the terminal package is not installed): ask me to check the network, then
  propose turning `terminal` on again, which installs the package: call the operad `command`
  tool with plugin `bot`, verb `plugin` and the arguments `{bot}`, `terminal` and `on`. The
  running operad loads it after that; if it does not, ask me to quit operad and open it
  again, and to restart the computer if the item stays.

After each step, check again: call the operad `command` tool with plugin `bot`, verb `setup`
and the arguments `{bot}` and `terminal`. Say how many steps are left. Stop when it says
nothing is missing, or when it says the plugin has no setup guide, which an installed terminal
does not need. If an item stays, tell me what the check says, do not claim it is set up, and
ask with the form whether to try again or stop here.
