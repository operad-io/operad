# @operad-io/harness-radian

**The radian harness.** Starts `radian acp` in a directory as one agent step and reads the prompt answer over the Agent Client Protocol. The step passes `--max-model-calls 1000` (radian's CLI default) unless its `args` name one, so radian's library default of 32 does not end a task early; see `REFERENCE.md`.

operad does not ship this package. Add it with `operad plugin add @operad-io/harness-radian`, then `operad plugin enable radian`.

This package is part of [operad](https://github.com/operad-io/operad). Most people install only [`@operad-io/cli`](https://www.npmjs.com/package/@operad-io/cli).

## Signed in

The plugin's `signedIn` answer, which `GET /v1/plugins` carries for clients, reports whether radian's credentials file (`$RADIAN_HOME/credentials/auth.json`, or the file under the user's home directory) holds a credential. Only the presence of a credential is read; no key or token is read into operad, kept or returned. A missing file is `false`; a file that cannot be read or parsed is absent.

## During a run

When the radian it starts advertises `agentCapabilities._meta.radian.steer` in `initialize`, the step hands a message that arrives during the run to radian with `_radian/steer`. The message is counted as taken only when radian answers `taken: true`; any other answer leaves it for the next run. A radian that does not advertise the request gets no inbox.

## Documentation

- User guide: [docs/user/dev.md](https://github.com/operad-io/operad/blob/main/docs/user/dev.md)
- Website: <https://operad.io>
- Developer reference: `REFERENCE.md` in this directory

MIT licensed.
