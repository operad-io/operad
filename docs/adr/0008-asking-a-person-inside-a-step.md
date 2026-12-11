# ADR 0008: Asking a Person Inside a Step

Status: accepted

## Background

A step sometimes needs a person's answer in the middle of its work, and it must not matter whether the answer comes in a minute or in a day. A reviewer that was eaten by a 429 and burned ten attempts is the lesson behind keeping this separate from crash handling.

## Decisions

### D1: `ctx.ask({ prompt, choices, graceSecs?, onTimeout? })` returns the answer

This is the one new primitive in the kernel contract. It has three phases (D1 to D3). The first is the **grace period**: the process stays alive, and when the answer arrives the step continues at once. The grace period can be set at three layers, and the narrower overrides the wider: the global default (`config.json`, default 600 seconds); the flow or conversation level (a step parameter or an object field); and one single question (the parameter of `ctx.ask`). `0` means do not wait; there is no unlimited wait.

### D2: Timeout pause

The step ends with the result `waiting`. Its data carries the wait id, the harness's session reference and the question itself. The flow catches it with one edge `waiting → wait_person`, and the wait-for-person step keeps **the same wait id**, so pending still shows one item. There is no process at this time, and the wait can be as long as it needs to be.

### D3: Resume

When the answer arrives, the flow goes back to the same step with `resumeSession` and a one-time grant (valid for only the command or path that was asked about), and the prompt gains a sentence: "you asked X before, the answer is Y, continue". The harness re-sends that call, and the grant lets it pass directly; if it does something else instead, it is asked again.

The shape:

- The step's `resume` is `{ session, grant: { kind, value, choice, choices?, tool? } }`.
- A question with choices must write `choice`, which gives the grant. `choices` can list further answers that give the same grant. A question without choices gives it only with `approve`. A path grant must write `tool` and is valid only for that tool. `ctx.ask` rejects an unqualified form before it asks a person, and a step with `grants: false` cannot carry a grant.
- The answer stays in the run state until the step that asked runs again, and is delivered even if several steps lie between. When the flow comes back, the parameters gain `resumeSession` and `askAnswer: { prompt, choice, note, actor? }`, and the access profile gains `grants: [{ waitId, kind, value }]`. The actor is who answered, so a grant a late answer records can name the same person as an answer within the grace.
- The grant is used up by a `grant_used` fact (carrying the wait id). The fact is written before the call is let through. So a grant is used at most once: if the process dies after writing the fact and before the call, that call is not let through again, and a person is asked again.
- A step definition's `resumable` is the bit the descriptor file decides. A step that writes `false` has its `ctx.ask` forced to `reject_once`.
- The radian harness (a package operad does not ship, ADR 0012 D6) enforces a one-time grant in the `session/request_permission` request of `radian acp`: a grant that matches the call is used up with `ctx.useGrant` and the call is allowed once. The pi harness enforces in its `tool_call` handler.

### D4: What the kernel records, and the flow-level wait

The kernel records a wait-for-person fact carrying the step's effect id. The answer carries the wait id and is used only once, and it is right in whichever phase it lands. An answer for a step that has long ended is refused and a fact is recorded. Crash semantics do not change: if the process is gone, the step's `replay` decides. The flow-level `wait_person` stays for a long wait that holds no process; a flow author can use only that, and cannot use `ctx.ask`.

### D5: `onTimeout`

The default behaviour after a timeout, `onTimeout`, is `waiting` (it requires the harness to be able to resume) or `reject_once` (the only choice for a harness that cannot resume, decided by the descriptor file, which a user cannot override).

### D6: A choice may say what it is

A question may carry `choiceInfo`, keyed by a choice string. Each value may hold `label` (what a button shows instead of the raw choice), `hint` (one sentence saying what choosing it does), `role` (`"primary"` for the one the asker recommends, `"destructive"` for one that cannot be undone) and `note` (`"optional"` or `"required"`). At most one choice is `primary`; any number may be `destructive`. Every key must be one of the question's choices.

`choiceInfo` is accepted wherever choices are given: on `ctx.ask`, on a flow's `wait_person` step, and on a question a harness passes on. The kernel checks the keys, the roles and the bounds of the strings before anyone is asked, then only carries the value: into the wait's record, the pending view, the HTTP pending read, the MCP `pending` tool and a channel event. The choice string itself remains the value an answer sends. A question without `choiceInfo` reads exactly as before, and the kernel gives no choice a meaning of its own.

### D7: A question may be a form

`ctx.ask({ prompt, questions })` asks a form instead of one answer: one or more
questions, each with an `id`, its `text`, an optional short `header`, choices of
`label` and `description`, `multiple` and `freeText`. A form carries no
`choices` of its own. The kernel checks the shape before anyone is asked (a
non-empty id and text, an id used once, at most 8 questions with at most 8
choices each, and the bounds of each string), then carries it unchanged: into
the wait's record, the pending view, the HTTP pending read, the MCP `pending`
tool, a channel event, and the resumed step's `askAnswer`, which carries the
form beside its answers so the step can name each answer. A form that runs out
of grace is carried on exactly as D2 to D5 carry a choice question, so the same
item stays pending and a late answer still reaches the step.

A question may also carry a `body`: Markdown too long for its `text` (a plan
review's plan), bounded and carried unchanged, which a client shows as written.
A form's answer may carry the person's `note` for the whole form beside its
answers; it reaches the step with them and is never read as an answer.

When a form has exactly one question that offers choices and is not multiple,
the kernel also exposes that question's labels as the question's `choices`, so a
client that knows only a choice still answers it. Any other form has none; such
a client shows the form's text and cannot answer every question, and that is the
form's own limit, not a second question.

The answer is `answers: [{ id, choices?, text?, skipped? }]`: the labels picked,
the person's own text, or `skipped`. A question the answer leaves out counts as
skipped, so a person can always finish the form. The kernel checks every answer
against the form: the id names one of its questions and is used once, a label is
one of that question's choices, `text` needs `freeText`, more than one label
needs `multiple`, and a skipped answer carries neither. An invalid answer is
refused before anything is recorded. A plain `choice` is still an answer when
the form is one question, and is refused for any other form.

A worker's open question is a form and is told apart from a permission ask by
carrying `questions`: a permission ask carries none and keeps D1 to D6. Its text
and options stay the pending item's question even after the flow's wait step
takes it over; the wait step's own permission choices never replace them.

A form asks no one-time permission: `resume.grant` and the approving choices
play no part. The flow edge a late form answer takes is the one the asker named
in `resume.choice` when that is an edge of the wait step, else the answer's own
choice when it is an edge, else the wait step's first choice. A harness that
only gives text has no form and keeps D1 to D6 exactly as they are.

### D8: A question may show an address and a code, and take a secret answer

A question may carry `url`, an absolute `http:` or `https:` address a client
shows and may open; `code`, a short bounded text a client shows for a person to
copy (a device code); and `secret: true`, which makes the person's answer a
secret. `secret` needs `freeText: true`, because the answer is the person's own
text. The kernel checks the scheme and length of the address, the length of the
code and the flags before anyone is asked, then carries the fields unchanged
beside the question: into the wait's record, the pending view, the HTTP pending
read, the MCP `pending` tool, a channel event and the resumed step's
`askAnswer`. The question's text, address and code are not secret and are shown
as written.

A secret answer never enters a fact, an input payload, `history`, a log line or
an error message. The kernel records only that the question was answered; the
text reaches the step that asked while that step runs, and a step that is not
running cannot receive it. A secret question therefore cannot wait past its
grace: its `onTimeout` must be `reject_once`, and the kernel refuses the ask
before anyone sees it otherwise. An answer to a secret question whose step has
ended is refused like any other late answer, and the person is asked again. A
client masks the input and never echoes the value.

The process that takes an answer (`serve` for an answer over HTTP) is usually
not the process that runs the step, so the text crosses between them in a file
under the home's `secrets/` directory, where the engine already keeps secrets:
`secrets/answers/`, mode 0700, one file of mode 0600 per answer. The file is
written before the answer is claimed, and the claim carries only the file's
random name, so whoever sees the claim finds the text, and a second answer that
loses the claim removes its own file and no other. The step removes the file as
it reads it. The file of a refused answer is removed at once, and a step that
stops waiting removes whatever is left for its question. A file a dead process
left is removed once it is ten minutes old: when `serve` starts, once a minute
while it runs, or when the next secret answer is written. A step that finds the
text of a claimed answer gone (it runs again after it read it, or the file was
removed as stale) fails with an error that says so; it is never given the
question as skipped. A caller that cannot name the home cannot answer a secret
question.

An address is the plugin's to validate, not the kernel's: the kernel checks the
scheme and length, and the plugin checks the host and path of a login address
before it puts it on a question. A client opens only an address that passed
those checks.

### D9: A question may carry a command for the person to run

`ctx.ask` accepts `command`: one command line the person runs themselves, in
their own terminal, such as the login of another program. The kernel checks
before anyone is asked that it is a non-empty single line with no control or
format character (such as a bidirectional override or a zero-width space), at
most 2048 characters, and never runs it. It carries the line
unchanged: into the wait's record, the pending view, the HTTP pending read and
the MCP `pending` tool, and a question that runs out of grace keeps it on the
wait that follows. `operad pending` prints it on a line of its own, so it can be
copied whole. `operad bot login` prints it the same way: after starting the
login it waits for the login's first question while a `serve` runs it, at most
30 seconds. The question's text does not repeat the command, so the command
line, the MCP `pending` tool, the terminal UI and Telegram each show `command`
on a line of its own where they show the question. `history` keeps it with the
question: the entries `asked you` and `waiting for you` show it on a line of its
own, whole, and `--json` carries it as `command`.

The terminal UI's `Pending` row is cut to one line, so it says first where the
command is read: the overlay `a` opens, or `operad pending` when that overlay
does not show it. The overlay wraps the question's text and widens past its usual
box, up to the terminal's width, to keep the command on one line. A command wider
than that is wrapped, and the overlay says `operad pending` prints it on one
line. A flow's `wait_person` step takes no command.
