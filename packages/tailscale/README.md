# @operad-io/tailscale

**The tailscale plugin.** It runs a small tailnet device inside `operad serve`
and sets a Tailscale serve config that sends the tailnet to a loopback proxy the
plugin runs. The proxy streams the request to `serve`'s local HTTP listener and
checks the caller Tailscale names. The bearer token is still required: the
tailnet adds reach, not trust.

The plugin is off in a new home. `operad plugin enable tailscale` adds it;
`operad tailscale:on tailscale` starts the device, and its page has the actions
`on`, `off`, `login` and `logout`. The object carries the state, the tailnet
name, the device's tailnet address and name, the URL a client uses and a waiting
login link. A logout that the running source cannot perform says why, keeps the
device's saved state, turns the device off, and is tried again later, waiting
longer after each failure; an action in another process waits for that answer
and says the logout is still pending when none comes.

## The library

The device runs on the `libtailscale` shared library, which operad installs with
the plugin from a platform package. It is supported on macOS 13 or later on
arm64 and x64, and on Linux x64 and arm64; Windows is not supported yet. No Go
toolchain is needed to install or run operad.

To build a library from source for development:

```sh
bash scripts/build-libtailscale.sh
```

The script clones the pinned commit, builds this machine's
`packages/tailscale-<os>-<arch>/libtailscale.dylib` (or `.so`) and records the
commit, Go version and (on Linux) glibc floor there. A Linux library that needs
a newer glibc than `OPERAD_GLIBC_MAX` (default 2.17) is refused. It accepts
another supported target when `CC` names a C compiler for it, and also builds
the test control library the real-library test uses. The libraries are not committed. A library at
`OPERAD_TAILSCALE_LIB` is loaded instead. When there is none the plugin says that it is not
installed and stays off.

## Documentation

- User guide: [docs/user/tailscale.md](https://github.com/operad-io/operad/blob/main/docs/user/tailscale.md)
- Decision: [ADR 0043](https://github.com/operad-io/operad/blob/main/docs/adr/0043-tailscale-plugin.md)
- Website: <https://operad.io>

MIT licensed.
