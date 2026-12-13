# ADR 0043: The `tailscale` Plugin

Status: accepted

## Background

A person reaches `operad serve` from another device over a Tailscale network. Today the machine has to run the Tailscale client and `tailscale serve` for the HTTPS name the phone app needs. The kernel has no business knowing Tailscale, and the plugin has to work on a machine where Tailscale is not installed.

## Decisions

### D1: The tailnet node is a plugin

The `tailscale` plugin owns the node. It is off unless its `enabled` setting is true. Turning it on starts one userspace tailnet node in the `serve` process, with its state under `<home>/tailscale/` and its own log in that directory, never on standard output.

The plugin declares one object, `tailscale`, with one row, a `status` section and the actions `on`, `off`, `login` and `logout`. The kernel gains no word and no code for a tailnet. Turning the node on starts a small HTTP proxy on a random loopback port; the node's own serve config sends tailnet traffic there.

The node object stores the last status the running node published, so a client in another process reads the state, the tailnet name, this node's tailnet address and name, the URL a client uses and a waiting login link from the object. A source that is not running shows the stopped state.

### D2: The node comes from a shared library

The node is `libtailscale`, the Tailscale tsnet library behind the C interface. It is built from a pinned commit by `scripts/build-libtailscale.sh` into one npm package per platform: `@operad-io/tailscale-darwin-arm64`, `@operad-io/tailscale-darwin-x64`, `@operad-io/tailscale-linux-x64` and `@operad-io/tailscale-linux-arm64`. Each package names its `os` and `cpu`, carries the shared library and a `build.json` with the commit, the Go version and the patch name, and is an optional dependency of `@operad-io/tailscale`, so an npm install gets the library for its host and needs no Go toolchain. The libraries are not committed. A development build writes the same package directories and also the test control library beside the library.

The build applies one small patch so tsnet's user log goes to the same file descriptor as its backend log, never to standard error. The plugin loads the library from the matching platform package, from a local build under `packages/tailscale/native/<os>-<arch>/`, or from the path in `OPERAD_TAILSCALE_LIB`; a local build is used only while it is newer than the platform package's library. When none has a library it logs one line saying that it is not installed and stays off; a missing library is not a load failure and does not crash `serve`. Windows has no package in this release: the plugin says it is not available there yet instead of offering a build. A Linux library is built against glibc 2.17, and the Linux platform packages declare `glibc`, so a musl host installs no library and the build refuses a library that needs a newer glibc.

The FFI symbols sit behind one binding interface. Every test but the one that loads a built library uses a fake binding.

### D3: Tailscale serves the tailnet and the plugin checks who called

Listening on the tailnet is reach, not trust. The plugin sets a Tailscale serve config through the node's LocalAPI: the node terminates the connection on tailnet `:443` with its ts.net certificate when the tailnet has HTTPS, or on `:80` when HTTPS is off, and proxies it to the plugin's loopback HTTP proxy. The proxy streams the request and response to the local HTTP listener `serve` runs. The request keeps its bearer token: the plugin checks no credential and adds none, so a client without the token still gets `401` from `serve`.

Tailscale sets `Tailscale-User-Login` and strips any value a client sent. The proxy accepts a request only when that login is the node owner's or is listed in `allowUsers`. A tagged device carries no login header; the proxy asks the node's LocalAPI `whois` for the forwarded source address and accepts it only when `allowUsers` lists one of its tags. Anyone else gets `403` and one log line. The forwarded request keeps `X-Forwarded-For`, so `serve` does not mistake a tailnet caller for this machine and ADR 0040's this-machine-only rule still holds.

### D4: Tailscale owns accept, TLS and shutdown

Go owns accepting connections, TLS, streaming, backpressure and closing them. The plugin does not accept tailnet connections and does not copy file descriptors. Stopping the node, stopping `serve`, or turning the plugin off clears the serve config, closes the loopback proxy and closes the node. A crash of the process ends the embedded node with it; only the state directory stays.

### D5: What the plugin sends to the node

The plugin talks to the node through its loopback LocalAPI, with the local API credential the library returns, for status, `whois`, `login-interactive`, `logout` and the serve config. It sends nothing about a tailnet user anywhere else.

An optional auth key is a plugin secret, never a setting and never a log line. It is set on the node before the node starts, and is used only by the node. An optional control server URL lets the node use a Headscale control server.

When the node needs a login, its `AuthURL` is a standing pending item with a login link. The `login` action shows the link again; `logout` turns the node off, logs it out and removes its state, so the next start is a new node. An action run outside the `serve` process writes a control request in the home, and the running source performs it.

### D6: The URL a client uses

The node's own MagicDNS name is the URL the status section shows. It is an `https` address when the tailnet has HTTPS certificates, else an `http` one. The plugin does not open Funnel.

The name is the one Tailscale's serve answers on: `:443` with the node's ts.net certificate when the tailnet has HTTPS certificates, and `:80` without them. Tailscale fetches and renews the certificate itself; the plugin adds no TLS listener. When the tailnet has HTTPS off, the status section says so and names the admin setting that turns it on (HTTPS certificates, under DNS in the Tailscale admin console), and the node keeps plain HTTP until it is on.

### D7: A person pairs with that URL

While the node runs with HTTPS certificates on, `operad pair` uses the node's URL and prints the first address of `http.listen` a phone can reach beside it as the `lan` line, so the pairing code carries the address the app can use, which needs HTTPS. The node's URL is used only when it is an `https` one: with HTTPS off on the tailnet it is a plain `http` name the app cannot use, so `pair` leaves the LAN address as the code's address, as it does for a node that is not running or that needs a login. The URL reaches `pair` from the marker the running source writes beside its pid, so a source that is gone offers nothing.
