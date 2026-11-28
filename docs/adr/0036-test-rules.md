# ADR 0036: How Tests Are Kept Fast and Few

Status: accepted

## Background

A full run of the test suite is paid by every check and by every merge. Most of its time goes to a small share of cases that start real processes, build real git repositories, open ports or hold memory. Tests are kept light by testing what a simulation can test with a simulation, and the heavy ones are kept together so that they can be scheduled apart.

## Decisions

### D1: A simulation is used where it is enough

A behaviour that an in-process call, a fake runner or an injected clock can test is tested that way, without starting a new process. A real process is kept for what a simulation cannot test: a crash and a kill (the test kills a real child), process groups and signals, the restart and reload of `serve`, and a few smoke cases showing the command-line entry is connected.

### D2: Heavy cases live in `test/heavy/` of their package

A case that starts a real process, builds a real git repository, opens a port or holds much memory is in the `test/heavy/` directory of its package, apart from the light cases. The light cases run together at high concurrency; the heavy ones run as their own step with their own concurrency. The check of a task runs only the heavy cases of the packages the change touches; the full set runs before a merge. Heavy cases in one file may share one preparation (one template repository, one `serve`).

### D3: No regression case for a whole incident

A test does not replay a whole incident as one scenario. The behaviours it showed are covered by small cases.

### D4: The slowest cases are listed, never enforced

The log of a check lists the ten slowest cases for a person to read. No duration limit fails a check.

### D5: A lint states the code rules, and a person runs it

The root `.oxlintrc.json` turns every category off and enables four rules as errors, with type-aware linting: `typescript/no-explicit-any`, `typescript/ban-ts-comment`, `typescript/no-non-null-assertion` and `typescript/no-floating-promises`. `bun run lint` (`oxlint packages scripts`) runs it over the whole tree. It is not part of `scripts/verify.sh` or `scripts/check-changed.sh`: the test host's CPU has no AVX2, and oxlint's native binding crashes there with an illegal instruction, so a lint step would fail every check. A file or a directory does not switch a rule off and no source line carries a disable comment; a promise is awaited, or marked `void` where the code means to leave it running. `bunx tsc -b` stays the type check. `typescript/await-thenable` is not enabled: it reports the `await expect(...).rejects` of tests, which is correct. The lint tools are root development dependencies at exact versions, not dependencies of any package. A test lints a fixture that breaks each rule and expects each to be reported, so a configuration that stops checking a rule fails the suite wherever oxlint can start; where it cannot start, the test is skipped. The tests that forbid `linkSync(`, `process.kill(-`, `fs.watch(` and `stdio[3]` stay, because the lint has no rule for them.

### D6: A test reaches the package registry only when it asks to

The preload every package's `bun test` runs names, in the environment of the test process, a registry that cannot answer, so a child that inherits it downloads nothing; `serve` installs pi by itself (ADR 0023 D9), and a download in the middle of a case makes it slow and reloads the process under test. A test that needs the real registry opts in with `TEST_REAL_REGISTRY=1` in the environment of the child it starts, and gives it the registry the machine configures, which the preload keeps for it, so a mirror stays in use. A child started through `Bun.spawn` or `Bun.spawnSync` with no environment gets the one the test process started with and the registry that cannot answer. The same preload refuses to start a `serve` through them, as `node:child_process` and a `spawn` imported from `bun` do too, whose own environment names neither a registry on this machine nor that opt-in, so an environment built from nothing fails its test instead of reaching the network. It sees `serve` behind the flags of its program and a script's path; a `serve` that a wrapper script starts it does not see.
