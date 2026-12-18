# Exit codes

Standalone exit-code contract for every `checktest` command. Only `0`, `1` and
`2` exist; there is no fourth value. Exit codes are not verdict severities: a
rule `FAIL` still exits 0, and exit 2 is the single "no verdict" bucket
(ADR-029, ADR-042 (line 24)).
Wire semantics for the report and the no-adapter envelope are in
[reporting-contract.md](./reporting-contract.md#48-exit-codes); user-facing
summaries are in the [README Exit Codes section](../README.md#exit-codes).

## `check` (default and `check` subcommand)

| Code | Condition                                                                                                                                                                                                                                        | Source                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `0`  | At least one evaluation scope reached `EVALUATED` — any result, including `FAIL`, `INDETERMINATE` and `N/A`. `--version`/`--help` also exit 0.                                                                                                   | `src/cli.ts:856` (derivation), returned `:657`; version/help `:621-628`           |
| `1`  | Usage error (unknown/missing flag, invalid value, missing `--test`), unknown or disabled rule, or a genuine crash.                                                                                                                               | `src/cli.ts:615-618`, `:630-639`, `:644-652`, `:705-712`                          |
| `2`  | No scope reached `EVALUATED`: every scope aborted (`evaluationStatus: FAILED`), zero scopes (including a file that declares no tests), or no adapter matched. On the default JSON format the no-adapter case also writes the envelope to stdout. | `src/cli.ts:856`; no-adapter throw `:742-744`, envelope `:686-701`, return `:703` |

The normal all-aborted / no-tests case still emitted stdout before 0.5; the
no-adapter JSON envelope is additive onto a path that previously wrote only
stderr (shape in
[reporting-contract.md §4.1](./reporting-contract.md#41-json-envelope)).
With `--format sarif` the no-adapter path writes no stdout.

## `doctor`

| Code | Condition                                                                 | Source                                                           |
| ---- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `0`  | Diagnostic success: environment probe, or a dispatch probe that resolved. | `src/cli.ts:427` (env), `:359` (dispatch)                        |
| `1`  | Usage error: unknown flag or missing value.                               | `src/cli.ts:432-440` (return `:437`), `:446-452` (return `:449`) |
| `2`  | Dispatch unresolvable: `doctor --test <path>` with no matching adapter.   | `src/cli.ts:356-359`                                             |

`--help` and `--version` exit 0 (`src/cli.ts:296-303`).

## `explain`

| Code | Condition                                                    | Source                                                                                       |
| ---- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `0`  | Rule explained, text or `--json`.                            | `src/cli.ts:545-547`, `:572-573`                                                             |
| `1`  | Usage error, missing `--rule`, or unknown/unregistered rule. | `src/cli.ts:498-506` (return `:503`), `:507-510` (return `:509`), `:511-520` (return `:519`) |

`explain` has **no exit-2 case**: it never analyzes a file, so it cannot reach
the no-verdict bucket. `--help` and `--version` exit 0 (`src/cli.ts:475-482`).

## `baseline` (create / validate / compare / update)

| Code | Condition                                                                                                                                                                                                 | Source                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `0`  | Operation succeeded, including `compare`'s explicit `COMPARABLE` / `PARTIAL` / `NOT_COMPARABLE` classification (a comparison classification, not an operational error) and `--help`/`--version`.          | `src/baseline/cli.ts` (`runBaseline`)                                        |
| `1`  | Usage error: missing/unknown subcommand, missing flag value, unknown check-style argument, `--test <path>` missing, unknown/disabled rule, `--repository-id` on `validate`, or `--format`/`--provenance`. | `src/baseline/cli.ts` (`parseBaselineArgs`, `runBaseline`)                   |
| `2`  | Operational failure: baseline missing, unreadable, malformed JSON, schema-invalid, or unsupported `baselineFormatVersion`; no adapter matched; write failure (prior baseline preserved).                  | `src/baseline/storage.ts`, `src/baseline/validate.ts`, `src/baseline/cli.ts` |

No baseline command writes run logs or edits `.gitignore`. `check` exit codes
are unchanged.

## Reading exit 2 correctly

Exit 2 says "the run produced no verdict", not "the code is wrong" and not
"the rule failed". The JSON report states which no-verdict case occurred:
`analysisStatus`/`evaluationStatus` (`FAILED`, empty `ruleResults`) for an
aborted or empty scope, or `reasonCode: "NO_ADAPTER_MATCHED"` on the no-adapter
envelope. CI policy above this layer decides whether a `FAIL` verdict should
gate a merge; the CLI deliberately does not (`src/cli.ts:15-27`).
