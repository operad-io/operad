# Mutation checks: the tailscale Linux x64 platform package

A mutation breaks the new code once by hand, runs the tests, and names the test
that catches it. The rows are appended, never rewritten.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0999-M25 | packages/tailscale-linux-x64/package.json | the Linux packages no longer declared `libc: ["glibc"]`, so a musl host installed a library it cannot load | `the Linux platform packages declare glibc so a musl host installs none` (`packages/cli/test/publish-packages.test.ts`) |
| T-0999-M26 | packages/tailscale-linux-x64/THIRD-PARTY-NOTICES | the gVisor module and its licence text were left out of the notices | `the platform packages carry the library's third-party notices` (`packages/cli/test/publish-packages.test.ts`) |
