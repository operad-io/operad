# Mutation checks: the tailscale plugin

A mutation breaks the new code once by hand, runs the tests, and names the test
that catches it. The rows are appended, never rewritten.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0994-M1 | packages/tailscale/src/runtime.ts | the owner's user id no longer let the owner's own devices through | `only the owner's devices and the listed tailnet users are forwarded` |
| T-0994-M2 | packages/tailscale/src/runtime.ts | a refused connection was logged but its fd was not closed | `only the owner's devices and the listed tailnet users are forwarded` |
| T-0994-M3 | packages/tailscale/src/status.ts | `Running` read as the stopped state | `an enabled node listens on tailnet port 80 and publishes its status` |
| T-0994-M4 | packages/tailscale/src/runtime.ts | the node listened on port 81 instead of 80 | `an enabled node listens on tailnet port 80 and publishes its status` |
| T-0994-M5 | packages/tailscale/src/index.ts | the standing hook never returned the login item | `a login publishes the link, a pending item and the login action's line` |
| T-0994-M6 | packages/tailscale/src/index.ts | logout forgot the node but kept its state directory | `login shows the link again and logout forgets the node's state` |
| T-0994-M7 | packages/tailscale/src/index.ts | `on` and `off` wrote the opposite setting | `on and off change the setting and leave the node object saying so` |
| T-0994-M8 | packages/tailscale/src/forward.ts | a finished forward left the tailnet fd open | `carries bytes both ways and closes the tailnet fd` |
| T-0994-M9 | packages/tailscale/src/settings.ts | the default hostname was `operad` without the machine name | `the hostname setting defaults to operad and the machine name` |
| T-0994-M10 | packages/tailscale/src/runtime.ts | a node that did not start threw instead of leaving the stopped state and the build line | `a missing library logs how to build it and leaves the node stopped` |
| T-0994-M11 | packages/tailscale/src/proxy.ts | the proxy forward dropped the request body | `streams the request body to serve and the response body back` |
| T-0994-M12 | packages/tailscale/src/proxy.ts | the proxy replaced the forwarded address with its own | `keeps the forwarded caller out of serve's this-machine rule` |
| T-0994-M13 | packages/tailscale/src/proxy.ts | any login passed the allow list | `only the owner, listed users and listed tags pass the proxy` |
| T-0994-M14 | packages/tailscale/src/proxy.ts | any tag passed the allow list | `only the owner, listed users and listed tags pass the proxy` |
| T-0994-M15 | packages/tailscale/src/status.ts | HTTPS certificates were ignored and the node stayed on HTTP | `HTTPS certificates make the node serve :443 and show an https URL` |
| T-0994-M16 | packages/tailscale/src/runtime.ts | stopping the node left its serve config pointing at the old proxy | `an enabled node publishes its status and points Tailscale at the loopback proxy` |
| T-0994-M17 | packages/tailscale/src/runtime.ts | an unchanged status wrote a new object version every pass | `an unchanged status writes no new node version` |
| T-0994-M18 | packages/tailscale/src/runtime.ts | a failed start was tried again on every pass | `a missing library logs how to build it once and stays off until settings change` |
| T-0994-M19 | packages/tailscale/src/runtime.ts | the auth key and control server never reached the node | `the auth key and control server reach the node and the key is never logged` |
| T-0994-M20 | packages/tailscale/src/native.ts | the log fd was opened before the library could fail to load | `a library that cannot load leaves no log fd behind` |
| T-0994-M21 | packages/tailscale/src/index.ts | logout outside serve removed the state instead of asking the running source | `logout in another process leaves the running source a request` |
| T-0994-M22 | packages/tailscale/src/settings.ts | the plugin was on in a new home | `the hostname setting defaults to operad and the machine name` |
| T-0994-M23 | packages/tailscale/src/runtime.ts | a changed hostname did not restart the node | `a changed hostname restarts the node with the new name` |
| T-0994-M24 | packages/tailscale/src/runtime.ts | the real serve config proxied to a port with nothing on it | `the built library proxies a tailnet request through a serve config` |
| T-0994-M25 | packages/tailscale/src/runtime.ts | the running source ignored the logout request another process left | `a logout request left by another process reaches the running source` |
| T-0994-M26 | packages/tailscale/src/proxy.ts | the proxy's idle timeout was one second, so a quiet event stream ended | `a quiet event stream stays open past Bun's default idle timeout` |
| T-0994-M27 | packages/tailscale/src/proxy.ts | the forward used fetch and honored HTTP_PROXY | `the forward to serve does not use HTTP_PROXY` |
| T-0994-M28 | packages/tailscale/src/proxy.ts | a user id in allowUsers no longer matched a user-owned device | `only the owner, listed users and listed tags pass the proxy` |
| T-0994-M29 | packages/tailscale/test/crash-child.ts | the child's proxy ran in a detached process that outlived the kill | `a killed child leaves no proxy listener or running source behind` |
| T-0994-M30 | packages/tailscale/src/runtime.ts | a start after logout did not write the running-source marker again | `a login publishes the link, a pending item and the login action's line` |
| T-0994-M31 | packages/tailscale/src/native.ts | LocalAPI calls went through fetch and honored HTTP_PROXY | `the LocalAPI is not sent through HTTP_PROXY` |
| T-0995-M1 | packages/tailscale/src/runtime.ts | a failed serve config was recorded as attempted, so no later tick tried it again | `a failed serve config is tried again on a later tick` |
| T-0995-M2 | packages/tailscale/src/proxy.ts | the owner's user id no longer let the owner's own device through; replaces T-0994-M1 | `a tagged device is allowed only by its tag` |
| T-0995-M3 | packages/tailscale/src/proxy.ts | a refused caller was forwarded to serve anyway; replaces T-0994-M2 | `a refused caller reaches no upstream` |
| T-0995-M4 | packages/tailscale/src/status.ts | `Running` read as the stopped state; replaces T-0994-M3 | `an enabled node publishes its status and points Tailscale at the loopback proxy` |
| T-0995-M5 | packages/tailscale/src/status.ts | the node served :81 when the tailnet had no HTTPS; replaces T-0994-M4 | `an enabled node publishes its status and points Tailscale at the loopback proxy` |
| T-0995-M6 | packages/tailscale/src/proxy.ts | the response body did not reach the caller; replaces T-0994-M8 | `streams the request body to serve and the response body back` |
| T-0995-M7 | packages/tailscale/src/runtime.ts | a node that did not start threw instead of leaving the stopped state and the build line; replaces T-0994-M10 | `a missing library logs how to build it once and stays off until settings change` |
| T-0995-M8 | packages/tailscale/src/status.ts | the status section said nothing when the tailnet had no HTTPS | `an enabled node publishes its status and points Tailscale at the loopback proxy` |
| T-0995-M9 | packages/tailscale/src/runtime.ts | the recorded state was ignored, so a stopped node still offered its tailnet URL | `the running node offers its tailnet URL to pair, and the stopped one offers none` |

| T-0996-M1 | packages/tailscale/src/ffi.ts | the platform package name ignored the host architecture and asked for arm64 everywhere | `the plugin asks for the platform package that matches this host` |
| T-0996-M2 | packages/tailscale/src/ffi.ts | a platform with no package still loaded a library from `OPERAD_TAILSCALE_LIB`, so Windows looked supported | `a platform with no shipped library says it is not available there yet` |

| T-0996-M7 | packages/tailscale/src/ffi.ts | the platform package was never searched, so an npm install found no library | `the library comes from the matching platform package` |
| T-0996-M8 | packages/tailscale/src/ffi.ts | the platform package was searched before the local `native/` build, so a development build was ignored | `a local build and an explicit path win over the platform package` |
| LEAD-2026-12-13-M1 | packages/tailscale/src/index.ts | `on` named `false` as the stored value while the file held none, so the host refused it | `on and off change the setting and leave the node object saying so` |

## T-0999 — follow-ups from the tailscale tasks

| id | file | mutation | failing test |
|---|---|---|---|
| T-0999-M1 | packages/tailscale/src/runtime.ts | `start()` published its fresh state instead of the identity the store kept, so a stopped node forgot its name | `a source that starts keeps the node identity an earlier one stored` |
| T-0999-M2 | packages/tailscale/src/runtime.ts | `writeMarker` wrote nothing, so a running source looked dead to an action and `pair` | `a killed child leaves no proxy listener or running source behind` (also replaces T-0994-M29, which broke the test helper) |
| T-0999-M3 | packages/tailscale/src/index.ts | `onTick` awaited the node's sync, so the serve loop waited on a slow LocalAPI | `a tick does not wait on the node's LocalAPI` |
| T-0999-M4 | packages/tailscale/src/runtime.ts | every publish rewrote the marker even when its content was the same | `an unchanged sync leaves the running marker and its state directory alone` |
| T-0999-M5 | packages/tailscale/src/index.ts | `on` reported "Tailscale is on." even when the device had not started | `on says the node did not start when its start failed` |
| T-0999-M6 | packages/tailscale/src/runtime.ts | `sync` ignored a person's retry request, so a failed start was never tried again | `a failed start is tried again only when a person asks` |
| T-0999-M7 | packages/tailscale/src/index.ts | `logout` removed the state without logging the node out of the control server | `login shows the link again and logout forgets the node's state` |
| T-0999-M8 | packages/tailscale/src/ffi.ts | a local build under `native/` won over the platform package whatever its age | `a stale local build does not shadow a newer platform package` |
| T-0999-M9 | packages/tailscale/src/ffi.ts | the missing-library line said "reinstall operad" for a platform with no package at all | `a platform with no shipped library says it is not available there yet` |
| T-0999-M10 | packages/tailscale/src/ffi.ts | the installed platform package was never resolved, so an npm install found no library | `the installed platform package is found without an injected package root` |
| T-0999-M13 | packages/tailscale/src/index.ts | `check` called an installed library "built" and prefixed a missing one with "not built:" | `check calls an installed library installed and a missing one not built` |
| T-0999-M14 | packages/tailscale/src/proxy.ts | the proxy buffered the whole response before answering, so one slow reader held the stream | `a slow reader does not hold another request` |
| T-0999-M15 | packages/tailscale/src/runtime.ts | the node's own user id no longer reached `whoisAllowed`, so the owner's tagged device got 403 | `only the owner, listed users and listed tags pass the proxy` (replaces T-0994-M1, which T-0995-M2 had moved to a unit test) |
| T-0999-M16 | packages/tailscale/src/runtime.ts | a publish wrote the running marker even with no node, creating `<home>/tailscale/` at every start | `a source at start with the node off leaves no state directory` |

Rows are appended, never rewritten, so the earlier rows below still name code a
later change removed. Their behaviour is guarded by the current row named:

| old row | current row |
|---|---|
| T-0994-M2 | T-0995-M3 |
| T-0994-M3 | T-0995-M4 |
| T-0994-M4 | T-0995-M5 |
| T-0994-M8 | T-0995-M6 |
| T-0994-M10 | T-0995-M7 |
| T-0994-M29 | T-0999-M2 |

## T-0996 rows restated, because a blank line in the base ended their table

| id | file | mutation | failing test |
|---|---|---|---|
| T-0996-M1 | packages/tailscale/src/ffi.ts | the platform package name ignored the host architecture and asked for arm64 everywhere | `the plugin asks for the platform package that matches this host` |
| T-0996-M2 | packages/tailscale/src/ffi.ts | a platform with no package still loaded a library from `OPERAD_TAILSCALE_LIB`, so Windows looked supported | `a platform with no shipped library says it is not available there yet` |
| T-0996-M7 | packages/tailscale/src/ffi.ts | the platform package was never searched, so an npm install found no library | `the library comes from the matching platform package` |
| T-0996-M8 | packages/tailscale/src/ffi.ts | the platform package was searched before the local `native/` build, so a development build was ignored | `a local build and an explicit path win over the platform package` |
| T-0999-M17 | packages/tailscale/src/runtime.ts | the running marker went back under `<home>/tailscale/`, so starting with the node off made the state directory | `a source at start with the node off leaves no state directory` |
| T-0999-M18 | packages/tailscale/src/runtime.ts | `logout` cleared the running marker after removing the node's state, so the live source looked gone | `a login publishes the link, a pending item and the login action's line` |
| T-0999-M19 | packages/tailscale/src/runtime.ts | `logout` of a node that is off in a live source deleted the state without opening the node to log it out | `logout of a node that is off logs it out before removing its state` |
| T-0999-M20 | packages/tailscale/src/runtime.ts | a failed `node.logout()` was only logged, so the state was deleted and the action reported success | `a logout the control server refuses keeps the state` |
| T-0999-M21 | packages/tailscale/src/runtime.ts | every tick started its own sync instead of replacing one pending settings read | `ticks that arrive during a slow sync coalesce into one more` |
| T-0999-M22 | packages/tailscale/src/runtime.ts | the marker went back to a direct `writeFileSync`, so a reader could see it half written | `the running marker is renamed into place after a complete write` |

| T-1000-M1 | packages/tailscale/src/index.ts | the action answered `forgot` without waiting for the running source's reply | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M2 | packages/tailscale/src/index.ts | a logout with no answer said the node was forgotten instead of pending | `a logout that gets no answer says the request is still pending` |
| T-1000-M3 | packages/tailscale/src/runtime.ts | a failed control request did not stay in force, so the node stopped instead of retrying | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M4 | packages/tailscale/src/runtime.ts | a failed logout was not recorded in the node's status note | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M5 | packages/tailscale/src/runtime.ts | a failed logout in the serve process left no request to retry | `a failed logout keeps the node and leaves a request for a later pass` |
| T-1000-M6 | packages/tailscale/src/index.ts | turning the node on again did not cancel a pending logout | `turning the node on again cancels a pending logout` |

## T-1000 rework — a kept logout after reload and settings edits

| id | file | mutation | failing test |
|---|---|---|---|
| T-1000-M7 | packages/tailscale/src/runtime.ts | a logout with no open node deleted the state instead of opening the stored node to log it out | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M8 | packages/tailscale/src/runtime.ts | a failed control request made `sync` return before applying `off`, so the node kept running | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M9 | packages/tailscale/src/runtime.ts | turning the device on by its setting left a pending logout to run on the next pass | `turning the node on by its setting cancels a pending logout` |

## T-1002 — follow-ups from the logout review

| id | file | mutation | failing test |
|---|---|---|---|
| T-1002-M1 | packages/tailscale/src/index.ts | a logout with no running source left the request an earlier attempt wrote, so a later source would run it | `logout with no running source forgets the node and its request` |
| T-1002-M2 | packages/tailscale/src/runtime.ts | an answer no action waited for was never removed, so it stayed in the home | `an answer that no action waited for is removed after the wait` |
| T-1002-M3 | packages/tailscale/src/runtime.ts | a failing logout was tried again on every pass, with no wait between tries | `a logout that keeps failing waits longer before each new try` (also `a logout failure reaches the CLI and is tried again on a later pass`) |
| T-1002-M4 | packages/tailscale/src/runtime.ts | any settings that said on cleared the control request, including a read from before the logout wrote it off | `settings that still say on do not cancel a logout request` |
| T-1002-M5 | packages/tailscale/src/runtime.ts | a pending logout was cancelled without asking config.json whether the setting still says on | `turning the node on by its setting cancels a pending logout` |
| T-1002-M6 | packages/tailscale/src/runtime.ts | a pending logout was cancelled only on an off-to-on change, so a source that saw the setting on let it survive a later `off` | `a pending logout is cancelled while the setting stays on` |
| T-1002-M7 | packages/tailscale/src/runtime.ts | a new ask kept the wait an earlier ask's failures built up | `a new logout request is not held back by the earlier wait` |
| T-1002-M8 | packages/tailscale/src/runtime.ts | a control file was truncated in place instead of written whole and renamed | `a control file is replaced whole, so a reader keeps the old one` |
| T-1002-M9 | packages/tailscale/src/runtime.ts | a person's `off` did not start the logout wait over | `a person's off retries a logout the earlier wait held back` |
| T-1002-M10 | packages/tailscale/src/runtime.ts | a source that started with the node on left a leftover logout request for a later pass | `a source that starts with the node on cancels a leftover logout request` |

## T-1000 rows restated, because a blank line in the base ended their table

| id | file | mutation | failing test |
|---|---|---|---|
| T-1000-M1 | packages/tailscale/src/index.ts | the action answered `forgot` without waiting for the running source's reply | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M2 | packages/tailscale/src/index.ts | a logout with no answer said the node was forgotten instead of pending | `a logout that gets no answer says the request is still pending` |
| T-1000-M3 | packages/tailscale/src/runtime.ts | a failed control request did not stay in force, so the node stopped instead of retrying | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M4 | packages/tailscale/src/runtime.ts | a failed logout was not recorded in the node's status note | `a logout failure reaches the CLI and is tried again on a later pass` |
| T-1000-M5 | packages/tailscale/src/runtime.ts | a failed logout in the serve process left no request to retry | `a failed logout keeps the node and leaves a request for a later pass` |
| T-1000-M6 | packages/tailscale/src/index.ts | turning the node on again did not cancel a pending logout | `turning the node on again cancels a pending logout` |
