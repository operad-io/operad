# @operad-io/harness-radian

**The radian harness.** Starts `radian acp` in a directory as one agent step and reads the prompt answer over the Agent Client Protocol.

operad does not ship this package. Add it with `operad plugin add @operad-io/harness-radian`, then `operad plugin enable radian`.

This package is part of [operad](https://github.com/operad-io/operad). Most people install only [`@operad-io/cli`](https://www.npmjs.com/package/@operad-io/cli).

## Signed in

The plugin's `signedIn` answer, which `GET /v1/plugins` carries for clients, reports whether radian's credentials file (`$RADIAN_HOME/credentials/auth.json`, or the file under the user's home directory) holds a credential. Only the presence of a credential is read; no key or token is read into operad, kept or returned. A missing file is `false`; a file that cannot be read or parsed is absent.

## Documentation

- User guide: [docs/user/dev.md](https://github.com/operad-io/operad/blob/main/docs/user/dev.md)
- Website: <https://operad.io>
- Developer reference: `REFERENCE.md` in this directory

MIT licensed.
