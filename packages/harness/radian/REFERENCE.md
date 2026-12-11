# @operad-io/harness-radian

The `radian` plugin: one `agent` step that starts `radian acp` in a directory
and reads its prompt answer, and the `radian:prompt` flow that runs one prompt.

operad does not ship this package (ADR 0012 D6). Add it with
`operad plugin add @operad-io/harness-radian`, then
`operad plugin enable radian`.

The step starts:

```sh
radian acp --workspace <cwd> --tools core --approval always --profile full
```

with the step's `args` (model, provider, thinking and other radian flags) and
`--mcp-config` when operad's tools or a bot's MCP servers are given. `--tools
core` mounts `read`, `write`, `patch`, `shell`, `job` and `ask_user`;
delegation and continuation stay operad's (ADR 0022 D3 and D5). A radian that
refuses `--tools core` is older than the floor (`0.5.1`); the step fails as
`not_set_up` and never falls back to another tool set.

## One process per run

Every run starts its own `radian acp` process and ends it when the run ends. A
chat reply does not keep the process for the next reply: the next reply starts
a new `radian acp` and continues the conversation with `session/load`.

## Asking, resuming and cancelling

The step is `resumable: true`: its params may carry `resumeSession`, which is
sent as ACP `session/load`, and `askAnswer`, which adds `You asked: <prompt>.
The answer is: <answer>. Continue.` to the prompt. A loaded session that
answers with another session id fails the step with `session_missing`, as does
a load radian refuses.

A permission request (`session/request_permission`) is judged against the
run's access profile with the shared matcher (ADR 0025): a deny is refused, a
call the profile allows runs without a question, and a call it asks about goes
to `ctx.ask`. A person's `allow_once` answers that one request; `allow_always`
writes the exact call to the shared user layer; a one-time grant from a late
answer is used up with `ctx.useGrant` before the matching call runs.

An `ask_user` question is one `session/request_permission` with one
`allow_once` option per choice (`optionId` `<question>:<choice>`, `name` the
label) and a `reject_once` `Decline` (ADR 0026 D6). The step puts the question
to `ctx.ask` as a form and sends the chosen option back. ACP carries one option
and no text, so a question that takes the person's own words, or allows an
`Other` answer, is unsuitable for that request: the step puts it to the person
as a wait at once, with a grace of zero, and the late answer reaches the resumed
session as text. A question of choices alone still answers on the request.

Cancel sends `session/cancel`; a radian that does not answer within ten
seconds is ended. A run that times out on a question ends `waiting`, and the
late answer returns through `resumeSession` and `askAnswer`.

## A message during a run

When `initialize` advertises `agentCapabilities._meta.radian.steer: true`, the
step listens to its inbox once the session is open. Each message becomes one
`_radian/steer` request with the session id and a text content block, and the
listener answers with radian's own `taken` value: `true` only when radian took
the message into the running turn, so a message radian did not take waits for
the next run. A message that arrives while a permission request is open is
handed over after that request is answered, as radian's own protocol defines. A
radian that does not advertise the request gets no listener, so its chat keeps
the message for the next run as before.

## Settings

The `radian` section of `config.json`.

| setting | type | default | meaning |
|---|---|---|---|
| `command` | string | `radian` | the radian executable to run |
| `wallTimeSecs` | number | `3600` | the longest one run may take; at most `28500` |
| `stallSecs` | number | `600` | how long a run may print nothing; at least `1` |
| `concurrency` | object, model to positive integer | `{}` | how many runs of one model may go at once, such as `{ "opencode-go/deepseek-v4.1-flash": 2 }`; a model not listed has no limit |

The step passes `--max-model-calls 1000` unless the step's `args` name one.
Radian's library default of 32 calls is a fuse for unattended runs and stops a
task long before its one-hour wall time; 1000 is radian's CLI default and fits
that limit. The step's own step timeout is above both limits, so the wall time,
not the engine's default step timeout, ends a run.

How `concurrency` limits runs, what the key is and how a queued step shows
are in [the manual](../../../docs/user/dev.md#limiting-runs-of-one-model).

## Facts from ACP

Every line the step writes carries `receivedAt` (epoch milliseconds). The step
writes a `session` line when radian's ACP session is open, before the prompt.

The `session/update` stream becomes the lines the other harnesses write:

- `agent_message_chunk` becomes `text_delta`, and `agent_thought_chunk`
  becomes `thinking_delta`.
- `tool_call` becomes `tool_execution_start` with the call's id, its radian
  tool name and a summary of its main argument (a command's text, a path or
  another main argument; secret values are masked).
- `tool_call_update` becomes `tool_execution_end` with its duration and, for a
  failure, the first line of its error. Tool output is never written whole.
- The final `_meta.radian.text` is written as a `message_end` with the
  assistant's text, so a reader sees the closing answer even when no text
  chunk arrived.

A call the profile refuses is written as a `blocked` line with its reason; a
denied call's error is not logged. The dev task's Log section renders these
lines like the other harnesses'.

The step's result keeps what the JSONL path reported:

- `sessionId` is the ACP session id.
- `usage` is `_meta.radian.metrics`: `input_uncached` as input, `output` as
  output, `cache_read` and `cache_write`.
- `cost` is `_meta.radian.cost` (`micros`, `incomplete`, `estimated`); a null
  cost is unknown, not zero.
- `finalMessage` is `_meta.radian.text`.
- `context` is the last `usage_update`'s `used` and `size`, which is also the
  context window when it is known.
- A `refusal` whose `_meta.radian.error` is a model error becomes
  `model_error`; the error text is classified into the same `kind`, `status`
  and `retry_after_secs` the JSONL path carried.

ACP does not carry the structured `model_error` object of the old JSONL
`Result`: only its masked text is present, so its fields are read from that
text. It also does not carry a tool call's raw output as a separate result
field; the stream's `tool_call_update` is where it appears.

## Capabilities

The plugin declares that radian loads no skills itself (so the step lists
them in the prompt, ADR 0022 D9), takes a message mid-run when the radian it
starts advertises `_radian/steer`, and carries every access level (`plan`,
`ask`, `edits`, `full`). It lists no models and no effort levels: radian cannot
honour a chat's choice of either.
