---
description: Reaching operad over a Tailscale network: the embedded tailnet device, its HTTPS name, pairing the phone app, and what does not work.
---

# Tailscale

[Tailscale](https://tailscale.com) joins your machines into one private network,
a tailnet. This page is about reaching `operad serve` over that network from the
phone app or another computer.

The `tailscale` plugin can run a small tailnet device inside `operad serve` and
let Tailscale serve its tailnet address. The bearer token is still required:
the tailnet adds reach, not trust.

## The embedded device

The plugin is off in a new home. Turn it on with `operad plugin enable tailscale`,
then turn the device on from its page or with:

```sh
operad tailscale:on tailscale
```

The device starts with `serve` and stays off when `serve` is not running. It
keeps its state in `<home>/tailscale/`, logs to
`<home>/tailscale/tailscale.log`, and joins the tailnet with the hostname from
the `hostname` setting.

Tailscale serves the device's tailnet address itself: on `:443` with the
device's ts.net certificate when the tailnet has HTTPS, or on `:80` when it does
not. It sends the request to a small loopback proxy that forwards it to the HTTP
listener `serve` runs. Tailscale owns accepting connections, TLS, streaming and
closing them.

The plugin's page has these actions:

| Action | What it does |
|---|---|
| `on` | Turns the device on and starts it in the running `serve`. |
| `off` | Turns the device off and closes its listener and proxy. |
| `login` | Shows the login link again while the device needs a login. |
| `logout` | Turns the device off, logs it out and removes its state, so the next start is a new device. |

If the running `serve` cannot log the device out, `logout` says why and keeps
its saved state; the device turns off and the request is tried again later,
until it succeeds or the device is turned on again. An action in another process
waits a few seconds for the running source's answer: without one it says the
logout is still pending instead of saying the device was forgotten.

The status section shows the state (`stopped`, `needs login` or `running`), the
tailnet name, this device's tailnet name and address, and the URL a client uses.

The URL is this device's MagicDNS name, such as
`https://operad-mac.tail1234.ts.net` when the tailnet has HTTPS certificates,
else `http://operad-mac.tail1234.ts.net`. Tailscale answers on `:443` with the
device's own ts.net certificate, which it fetches and renews, or on `:80`
without one; the plugin runs no TLS listener of its own. When the tailnet has
HTTPS off, the section also says `- HTTPS: off in this tailnet` and names the
admin setting that turns it on. Use the URL with the bearer token:

```sh
operad tui --url https://operad-mac.tail1234.ts.net --token <token>
```

Tailscale tells the plugin who called. The device owner may reach `serve`, and
so may a tailnet login or tag that `allowUsers` names. A tagged device is
accepted only when one of its tags is listed. Every other caller gets `403`, and
one line is logged.

### Settings

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `tailscale.enabled` | boolean | `false` | Whether the device runs while `serve` runs. `on` and `off` change it. |
| `tailscale.hostname` | string | `operad-<machine name>` | The name this device asks the tailnet for. |
| `tailscale.controlUrl` | string | empty | A Headscale control server. Empty uses Tailscale's own control server. |
| `tailscale.allowUsers` | array of strings | `[]` | Other tailnet users, by login name or user id, and tags whose devices may reach `serve`. |

The auth key is a secret, not a setting. Set it with:

```sh
operad secret set tailscale authKey
```

It is used once by the device when it starts and never appears in a log, a record or
an error. A device without an auth key waits for a login; the login link is a
pending item and the `login` action shows it again.

### The library

The device runs on the `libtailscale` shared library, and installing operad from
npm installs the library for your platform too. It is supported on macOS 13 or
later on arm64 and x64, and on Linux x64 and arm64 with glibc 2.17 or later. You
need no Go toolchain. Windows is not supported yet: the plugin says it is not
available there and stays off.

The library comes from a small platform package, such as
`@operad-io/tailscale-darwin-arm64` or `@operad-io/tailscale-linux-x64`, which
operad installs automatically. The plugin also reads a library path from
`OPERAD_TAILSCALE_LIB`. When there is no library it says that it is not installed and
stays off; `serve` does not fail, and the message is not repeated on every
pass.

To build a library from source for development, run:

```sh
bash scripts/build-libtailscale.sh
```

The script clones a pinned commit, builds this machine's platform package,
`packages/tailscale-<os>-<arch>/`, recording the commit, Go version and (on
Linux) the glibc floor there. A Linux library that needs a newer glibc than
`OPERAD_GLIBC_MAX` (default 2.17) is refused. The script
accepts another supported target, such as `linux-x64`, when `CC` names a C
compiler for it. A Linux target also needs `readelf` (or `llvm-readelf`) so the
glibc floor can be checked, or `READELF` naming one. The libraries themselves
are not committed.

## Pairing the phone app

The iOS app needs an HTTPS address. Enable HTTPS certificates for the tailnet in
the Tailscale admin console, under DNS. This is a one-time step. Before it is
on, `tailscale status --json` shows `"CertDomains": null`; after it, the list
holds the machine's name. Turn the device off and on again, or wait for its
status to refresh, so the URL in the status section switches to `https`.

With the device running and HTTPS certificates on, `operad pair` offers its
URL: `url` is the device's tailnet name, and the LAN address is printed beside
it as `lan`.

```text
url https://operad-mac.tail1234.ts.net
lan http://192.168.1.20:8765
token <the token>

Scan this in the operad app:

<a QR code>
```

Scan the code in the app: it carries the tailnet URL, which the app needs. With
only loopback addresses in `http.listen`, `pair` uses the device's URL alone and
never asks for `--url`; the device proxies to the loopback listener. Without a
running device, `pair` prints the LAN address as a phone on the same network
uses it. A device that needs a login offers no URL, so pair again once it is
running. Pairing details are on
[the app page](app.md#pairing-the-app); it needs `http.enabled` true.

Before HTTPS certificates are on, the device's URL is a plain `http` one and
the app cannot use it. The status section says so; turn HTTPS certificates on
in the admin console under DNS and wait for the next status refresh. Until then
`pair` keeps the LAN address in the code, so a phone on the same network still
pairs; with only loopback addresses in `http.listen` it says that a phone cannot
reach one instead of offering the device's `http` name.

`operad pair --url https://operad-mac.tail1234.ts.net` still names an address
by hand, such as one the Tailscale client on the machine serves instead.

## Without the plugin

The Tailscale client on the machine can proxy to `serve` instead. Serve the port
that `serve` listens on:

```sh
tailscale serve --bg 8765
```

`8765` is the default; use `http.port` from `config.json` when you set one.
`http.listen` needs no change: Tailscale proxies to `127.0.0.1`, which the
default listens on. Then pair with the HTTPS name it prints:

```sh
operad pair --url https://mac.tail1234.ts.net
```

To stop serving, run `tailscale serve --https=443 off`.

## The terminal client

The terminal client on another computer can use the device's URL directly:

```sh
operad tui --url https://operad-mac.tail1234.ts.net --token <token>
```

`operad pair --show-token` prints the URL and the token to copy. See
[the terminal client](tui.md) for `--url`, `--token` and the rest. A machine
that runs its own Tailscale client can also use the machine's Tailscale address
as before.

## What was checked

Checked on 2026-11-15 on macOS with the iOS app: the manual `tailscale serve`
steps, pairing with the `https://<machine>.<tailnet>.ts.net` name, and scanning
the code in the app. Also checked: the app fails on a plain
`http://100.x.y.z:<port>` address while Safari on the same phone reaches it.

The embedded device was checked on macOS arm64 with Bun 1.4.3, Go 1.26.1 and
libtailscale `6e39932`: the library builds, `bun:ffi` loads it, a device reaches
the LocalAPI status, and a Tailscale serve config proxies an HTTP request from a
second device over the test control server. The test control server issues no
HTTPS certificates, so this checks the HTTPS-off case: the device is served on
plain `http` `:80` and its status carries no certificate names. The `https`
`:443` config is checked against the fake binding only; no test with the real
library has a ts.net certificate. On 2026-12-13 the Linux x64 library built by
`scripts/build-libtailscale.sh` into its platform package was checked through
`scripts/remote-check.sh` on the test host, which has no AVX2: with Bun 1.4.3
`bun:ffi` loaded it from that package, a device started against the test control
server and reached its LocalAPI status, and a request went through a Tailscale
serve config to a local listener. A connection from another real device over
WireGuard, and macOS x64 and Linux arm64 builds, were not checked; Windows is
not supported.
