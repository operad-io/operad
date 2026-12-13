# @operad-io/tailscale-linux-x64

The `libtailscale` shared library that [`@operad-io/tailscale`](https://www.npmjs.com/package/@operad-io/tailscale)
loads on Linux x64. It is built from the commit in `build.json`; install it with
the plugin rather than on its own.

It needs glibc 2.17 or later; a musl host installs no library.

MIT licensed. The bundled library's third-party licences are in
`THIRD-PARTY-NOTICES`.
