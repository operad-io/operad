# Mutation records — `core`

Rows whose mutation broke code in `core/`, in the order they were recorded. The
root [MUTATIONS.md](../MUTATIONS.md) explains the format and the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-1010-M1 | `core/test/import-guard.test.ts` | dropped the `@operad-io/` specifier check, so a forbidden package import passed the guard | `core imports nothing from the old packages > the guard finds an @operad-io import and a relative path into packages/` |
