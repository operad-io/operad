---
description: Reaching operad over a Tailscale network: the embedded tailnet device, the HTTPS name, pairing the phone app, and what does not work.
---

# Tailscale

[Tailscale](https://tailscale.com) joins your machines into one private network,
a tailnet. This page is about reaching `operad serve` over that network from the
phone app or another computer.

There are two ways: the `tailscale` plugin can run a small tailnet device inside
`operad serve`, or the Tailscale client on the machine can proxy to `serve`.
The embedded device is enough for a terminal client and any client that accepts
plain HTTP. The phone app needs an HTTPS name, which the Tailscale client on the
machine gives with `tailscale serve`.

## The embedded device

The plugin is off in a new home. Turn it on with `operad plugin enable tailscale`,
then turn the device on from its page or with `operad tailscale:on`. The device
starts with `serve` and stays off when `serve` is not running.

The device keeps its state in `<home>/tailscale/`, logs to
`<home>/tailscale/tailscale.log`, and joins the tailnet with the hostname from
the `hostname` setting. It listens on tailnet port 80 and forwards every
connection to the HTTP listener `serve` runs. The bearer token is still
required: the tailnet adds reach, not trust.

The plugin's page has these actions:

| Action | What it does |
|---|---|
| `on` | Turns the device on and starts it in the running `serve`. |
| `off` | Turns the device off and closes its listener and connections. |
| `login` | Shows the login link again while the device needs a login. |
| `logout` | Logs the device out and removes its state, so the next start is a new device. |

The status section shows the state (`stopped`, `needs login` or `running`), the
tailnet name, this device's tailnet name and address, and the URL a client uses.

The URL is this device's MagicDNS name on port 80, such as
`http://operad-mac.tail1234.ts.net`. Use it with the bearer token:

```sh
operad tui --url http://operad-mac.tail1234.ts.net --token <token>
```

A person who is not the device's owner may reach it when `allowUsers` names their
tailnet login or user id. Every other connection is closed and one line is
logged.

### Settings

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `tailscale.enabled` | boolean | `false` | Whether the device runs while `serve` runs. `on` and `off` change it. |
| `tailscale.hostname` | string | `operad-<machine name>` | The name this device asks the tailnet for. |
| `tailscale.controlUrl` | string | empty | A Headscale control server. Empty uses Tailscale's own control server. |
| `tailscale.allowUsers` | array of strings | `[]` | Other tailnet users, by login name or user id, whose devices may reach `serve` besides the owner's own. |

The auth key is a secret, not a setting. Set it with:

```sh
operad secret set tailscale authKey
```

It is used once by the device when it starts and never appears in a log, a record or
an error. A device without an auth key waits for a login; the login link is a
pending item and the `login` action shows it again.

### The library

The device runs on the `libtailscale` shared library. Build it for this machine:

```sh
bash scripts/build-libtailscale.sh
```

The script clones a pinned commit, builds `packages/tailscale/native/<os>-<arch>/`,
and records the commit and Go version there. The library is not committed. The
plugin also reads a library path from `OPERAD_TAILSCALE_LIB`. When there is no
library it says how to build one and stays off; `serve` does not fail.

## The app needs the HTTPS name

The iOS app does not reach a plain `http://100.x.y.z:<port>` Tailscale address,
even when that address is in `http.listen` and `serve` listens on it. The app
says `the server cannot be reached at http://100.x.y.z:<port>`. Safari on the
same phone reached that address and got the `401` JSON, so the network was
fine: the app refuses plain HTTP to that address. iOS likely does not count
`100.64.0.0/10` as a local network. Use the
`https://<machine>.<tailnet>.ts.net` name that `tailscale serve` gives, set up
in the next section.

## Serve HTTPS on the tailnet

Run these steps on the machine that runs `operad serve`.

1. Enable HTTPS certificates for the tailnet in the Tailscale admin console,
   under DNS. This is a one-time step. Before it is on, `tailscale status
   --json` shows `"CertDomains": null`; after it, the list holds the machine's
   name.
2. Serve the port that `serve` listens on:

   ```sh
   tailscale serve --bg 8765
   ```

   `8765` is the default; use `http.port` from `config.json` when you set one.
   `--bg` keeps the proxy running after the command returns. It prints the
   HTTPS name and the address it proxies to:

   ```text
   https://mac.tail1234.ts.net/
   |-- proxy http://127.0.0.1:8765
   ```

   `http.listen` needs no change: Tailscale proxies to `127.0.0.1`, which the
   default listens on.
3. Pair the app with that name:

   ```sh
   operad pair --url https://mac.tail1234.ts.net
   ```

   Scan the code in the app. Pairing details are on
   [the app page](app.md#pairing-the-app); it needs `http.enabled` true.
4. To stop serving HTTPS, run `tailscale serve --https=443 off`.

## Always pass `--url` to pair

`operad pair` with no `--url` prints the first non-loopback entry of
`http.listen` that this machine has, which is the LAN address when it is listed first, so a Tailscale
address listed after it never shows. Pass `--url` with the
`https://<machine>.<tailnet>.ts.net` name every time you pair over Tailscale.

## The terminal client

The terminal client on another computer can use a Tailscale address directly:
put it in `http.listen` and pass it with the token.

```sh
operad tui --url http://100.x.y.z:<port> --token <token>
```

`operad pair --show-token` prints the URL and the token to copy. Plain HTTP has
no restriction like the app's, so this path is expected to work, but it was not
tested. See [the terminal client](tui.md) for `--url`, `--token` and the rest.

With the embedded device the address is its MagicDNS name instead of the
machine's own Tailscale address.

## What was checked

Checked on 2026-11-15 on macOS with the iOS app: the HTTPS steps above, pairing
with the `https://<machine>.<tailnet>.ts.net` name, and scanning the code in the
app. Also checked: the app fails on a plain `http://100.x.y.z:<port>` address
while Safari on the same phone reaches it.

The embedded device was checked on macOS arm64 with Bun 1.4.3, Go 1.26.1 and
libtailscale `6e39932`: the library builds, `bun:ffi` loads it, a device starts
and reaches the LocalAPI status. A connection from another device over
WireGuard, Linux and Windows builds, and stopping a Worker blocked in accept
were not checked before this page was written.

Not checked: `operad tui --url http://100.x.y.z:<port> --token <token>` from
another computer, which is expected to work as the section above says; and
Linux or Windows as the machine that runs `serve`. This page describes macOS.
