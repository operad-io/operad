# @operad-io/tailscale

**The tailscale plugin.** It runs a small tailnet node inside `operad serve`,
listens on tailnet port 80 and forwards every connection to `serve`'s local
HTTP listener. The bearer token is still required: the tailnet adds reach, not
trust.

The plugin is off in a new home. `operad plugin enable tailscale` adds it;
`operad tailscale:on` starts the node, and the node's page has the actions
`on`, `off`, `login` and `logout`. Its node object carries the state, the
tailnet name, this node's tailnet address and name, the URL a client uses and a
waiting login link.

## The library

The node is the `libtailscale` shared library. Build it for this machine:

```sh
bash scripts/build-libtailscale.sh
```

The script clones the pinned commit, builds
`packages/tailscale/native/<os>-<arch>/libtailscale.dylib` (or `.so`) and records
the commit and Go version there. The library is not committed. A library at
`OPERAD_TAILSCALE_LIB` is loaded instead. When there is none the plugin says how
to build it and stays off.

## Documentation

- User guide: [docs/user/tailscale.md](https://github.com/operad-io/operad/blob/main/docs/user/tailscale.md)
- Decision: [ADR 0043](https://github.com/operad-io/operad/blob/main/docs/adr/0043-tailscale-plugin.md)
- Website: <https://operad.io>

MIT licensed.
