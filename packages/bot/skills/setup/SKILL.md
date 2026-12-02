---
name: setup-operad-bot
description: Setup Operad Bot. Ask what to call the bot and the person, and remember the answers.
---

Setup Operad Bot: decide what I call you and what you call me. Ask as little as possible.
Reply in the language I write to you in; before I have written, use the language named below, or
my computer's. Do not ask me which language to use or what I want help with. If I also wrote
something, ask these questions first and then help me with it. Start by saying how many of the
questions are missing: one or two. After acting on an answer, call the operad `command` tool
with plugin `bot`, verb `setup` and the arguments `{bot}` and `bot`, and ask only what it still
lists.

Ask everything missing in one form, with your question tool (`operad_ask`, or the one your agent
has), and not as text in your reply. Without such a tool, ask in a short reply. Ask only the
questions for the missing items listed above:

- `name`: "What would you like to call me?" (in Chinese: 「你想叫我什么？」). One choice,
  `Operad Bot`, listed first as the default, and let me type another name.
- `instructions`: "What should I call you?" (in Chinese: 「我该怎么称呼你？」). I type the answer,
  and I may skip it.

If your question tool needs at least two choices for a question, add a placeholder choice in my
language to every question that has fewer: `（我会自己填写）` for the name, and `（跳过）` for
what to call me. A placeholder is not an answer: if I choose one, ask the same question again
with free text for the first, or treat it as skipped for the second; never use the placeholder
itself as my name or my instructions. Question 2 must always offer at least two choices when
its tool asks for two, even before I have written anything.

Then act on the answers. A question I skipped, or answered with nothing, changes nothing. Never
ask again.

- My answer about your name: when it is a name other than `Operad Bot`, call the operad `command`
  tool with plugin `bot`, verb `setting`, argument `{bot}`, and as its input
  `{"speaker": "<the name>"}`. Tell me the name changes when I approve it here. When it is
  `Operad Bot`, do nothing.
- What to call me: read `memory/instructions.md` in your working directory and add one line at
  its end saying what to call me. Keep every line the file already has; never replace the file
  or remove anything from it. Create it only when it does not exist.

End with one or two sentences: say what you did, and that I can ask you for a reminder, to read
a link, to connect Telegram or to set up a dev flow for a project.
