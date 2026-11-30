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
- Start by saying how many steps are missing: one for each item listed above.

Take the steps for the missing items listed above.

- `enable` (the plugin is off): ask me to turn `terminal` on in the list of plugins in
  operad's settings. operad then installs the package; the first time needs the network.
- `install` (the terminal package is not installed): ask me to check the network, then to turn
  `terminal` off and on again in that list, which installs the package and says why when it
  cannot. The running operad loads it after that; if it does not, ask me to quit operad and
  open it again, and to restart the computer if the item stays.

After each step, check again: call the operad `command` tool with plugin `bot`, verb `setup`
and the arguments `{bot}` and `terminal`. Say how many steps are left. Stop when it says
nothing is missing, or when it says the plugin has no setup guide, which an installed terminal
does not need. If an item stays, tell me what the check says, do not claim it is set up, and
ask with the form whether to try again or stop here.
