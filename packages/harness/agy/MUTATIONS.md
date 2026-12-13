# Mutation records — `@operad-io/harness-agy`

| id | file | mutation | failing test |
|---|---|---|---|
| T-0980-M1 | packages/harness/agy/src/index.ts | the step stopped sending the `model` config option | `agy/agent over ACP > starts \`agy acp --disable-telemetry\`, sets model and thought level, and reads the prompt answer` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M2 | packages/harness/agy/src/refusal.ts | `run_command` was mapped to `read`, so `denyCommands` no longer refused it | `agy/agent over ACP > a permission request the profile denies is refused` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M3 | packages/harness/agy/src/refusal.ts | the command input was not put under `command`, so the log had no command summary | `agy/agent over ACP > a session line is written before the prompt, and the log has text, thinking and tool lines` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M4 | packages/harness/agy/src/install.ts | the version floor was no longer compared | `agy check > reports an older agy as not set up` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M5 | packages/harness/agy/src/install.ts | the explicit sign-in sentences were no longer recognised | `agy check > reports a signed-out agy as not set up` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M6 | packages/harness/agy/src/index.ts | the plugin declared every access level instead of only `full` | `the capabilities agy declares > only full access, no skills loading and no mid-run message` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M7 | packages/harness/agy/src/models.ts | the model names were dropped from the model descriptions | `agy's model list and sign-in > reads ids, names and the default from session/new without a prompt` (`packages/harness/agy/test/plugin.test.ts`) |
| T-0980-M8 | packages/harness/agy/src/index.ts | the step sent an empty MCP server list | `agy/agent over ACP > operad's tools and a bot's servers are sent in session/new as stdio servers` (`packages/harness/agy/test/plugin.test.ts`) |
