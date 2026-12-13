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
