# ADR 0043: The `tailscale` Plugin

Status: accepted

## Background

A person reaches `operad serve` from another device over a Tailscale network. Today the machine has to run the Tailscale client and `tailscale serve` for the HTTPS name the phone app needs. The kernel has no business knowing Tailscale, and the plugin has to work on a machine where Tailscale is not installed.

## Decisions

### D1: The tailnet node is a plugin

The `tailscale` plugin owns the node. It is off unless its `enabled` setting is true. Turning it on starts one userspace tailnet node in the `serve` process, with its state under `<home>/tailscale/` and its own log in that directory, never on standard output.

The plugin declares one object, `tailscale`, with one row, a `status` section and the actions `on`, `off`, `login` and `logout`. The kernel gains no word and no code for a tailnet.

The node object stores the last status the running node published, so a client in another process reads the state, the tailnet name, this node's tailnet address and name, the URL a client uses and a waiting login link from the object. A source that is not running shows the stopped state.

### D2: The node comes from a shared library

The node is `libtailscale`, the Tailscale tsnet library behind the C interface. It is built for the host into `packages/tailscale/native/<os>-<arch>/` by `scripts/build-libtailscale.sh`, from a pinned commit, and records that commit and the Go version beside the library. The build applies one small patch so tsnet's user log goes to the same file descriptor as its backend log, never to standard error; the patch's name is recorded with the build. The library is not committed.

The plugin loads the library from that directory, or from the path in `OPERAD_TAILSCALE_LIB`. When neither has a library it logs one line saying how to build it and stays off; a missing library is not a load failure and does not crash `serve`.

The FFI symbols sit behind one binding interface. Every test but the one that loads a built library uses a fake binding.

### D3: A tailnet connection still needs the bearer token

Listening on the tailnet is reach, not trust. The node listens on tailnet port 80 and forwards each accepted connection byte for byte to the local HTTP listener `serve` runs, in both directions. The request keeps its bearer token: the plugin checks no credential and adds none, so a client without the token still gets `401` from `serve`.

Before forwarding, the plugin asks the node's LocalAPI `whois` for the remote address. By default only devices of the user who owns this node are accepted. The `allowUsers` setting may name other tailnet users by login name or user id. Anyone else is refused by closing the connection and writing one log line; a failed lookup is a refusal.

### D4: The accept loop does not block serve

`tailscale_accept` blocks, so it runs in a Worker that posts each accepted connection's fd and remote address back. The connection is read with asynchronous file reads and written with asynchronous file writes, so a slow reader cannot hold the main thread. Stopping the node, stopping `serve`, or turning the plugin off closes the listener, ends the Worker, closes every open connection and the node, and leaves no fd behind. A crash of the process ends the embedded node with it; only the state directory stays.

### D5: What the plugin sends to the node

The plugin talks to the node through its loopback LocalAPI, with the local API credential the library returns, for status, `whois`, `login-interactive` and `logout`. It sends nothing about a tailnet user anywhere else.

An optional auth key is a plugin secret, never a setting and never a log line. It is set on the node before the node starts, and is used only by the node. An optional control server URL lets the node use a Headscale control server.

When the node needs a login, its `AuthURL` is a standing pending item with a login link. The `login` action shows the link again; `logout` logs the node out and removes its state, so the next start is a new node.

### D6: The URL a client uses

The node's own MagicDNS name on port 80 is the URL the status section shows, as an `http` address. The phone app still needs an `https` name; the existing `tailscale serve` path remains the way to give it one. The plugin does not terminate TLS and does not open Funnel.
