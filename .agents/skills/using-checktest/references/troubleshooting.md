# CheckTest troubleshooting

Entry point: [SKILL.md](../SKILL.md) (authoritative agent operating guide).

Diagnosing failed commands, unsupported analysis, incomplete evidence, and no-tests runs without fabricating results. Definitions live in [result-interpretation.md](result-interpretation.md); commands in [command-reference.md](command-reference.md); error categories in `docs/error-taxonomy.md`; exit codes in [docs/exit-codes.md](../../../../docs/exit-codes.md).

## 1. Triage procedure

1. Record the exact command, exit code, stdout, and stderr. Never paraphrase a failed run as a successful evaluation.
2. Classify by exit code: `1` = usage error or crash (no report); `2` = no verdict (empty/aborted scope or no adapter); `0` = at least one scope reached `EVALUATED` (a FAIL also exits `0`).
3. If a JSON report exists, inspect `analysisStatus`, `evaluationStatus`, `completeness`, `reasonCode`/`reason`, `scope`, `adapter`, `decidedBy`, `ruleResults`, `testResults`, and `summary` before acting.
4. Inspect evidence records: `availability`, `provenance`, `coverage.status`, `evidenceStrength`, and `reason`.
5. Use the diagnostic commands below for the failing layer.
6. Report what failed, what the report establishes, and what remains unknown.

Diagnostic commands (`npx --yes tsx src/cli/index.ts` in-repo; installed `checktest` binary takes the same arguments):

```bash
checktest --help
checktest doctor --json
checktest doctor --test <path> --json
checktest explain --rule <id> --json
checktest plan --test <file> --json
```

`doctor` is a capability/dispatch probe, `explain` prints rule metadata, and `plan` is a read-only readiness probe. None of them executes rule evaluations or substitutes for `check`.

## 2. Common errors

| Symptom                                                                                                                                                                         | Exit       | Cause / report signal                                                                                                                                                                                                          | Action                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checktest: --test <path> is required`                                                                                                                                          | `1`        | Missing required flag; stderr usage text, no report.                                                                                                                                                                           | Fix the invocation and rerun.                                                                                                                                                                              |
| `checktest: unknown --rule '<id>'; expected one of registered rules`                                                                                                            | `1`        | Rule id not registered (e.g. `CT-DEMO-001` is a test-only stub) or typo.                                                                                                                                                       | Use `explain --rule <id>` / check the rule catalog; do not invent rule ids.                                                                                                                                |
| `invalid --type '<value>'`                                                                                                                                                      | `1`        | `--type` must be `UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`, or `UNKNOWN`.                                                                                                                                          | Supply a valid declared type only when known from reliable context; otherwise omit it (default `UNKNOWN`). Never infer from filename.                                                                      |
| `unsupported --format '<value>'`                                                                                                                                                | `1`        | `--format` must be `json` or `sarif`.                                                                                                                                                                                          | Fix the flag. `check` has no `--json` flag (JSON is the default).                                                                                                                                          |
| `missing or unreadable --config`                                                                                                                                                | `1`        | Explicit config path is missing/unreadable; CheckTest does no implicit config discovery.                                                                                                                                       | Correct the path or omit `--config`.                                                                                                                                                                       |
| `checktest: UNSUPPORTED: no adapter matched for <path>`                                                                                                                         | `2`        | No adapter resolved for the path/extension (also used for a missing subject file). JSON envelope: `analysisStatus: UNSUPPORTED`, `evaluationStatus: FAILED`, `completeness: NOT_APPLICABLE`, `reasonCode: NO_ADAPTER_MATCHED`. | Verify the path exists and its language/framework; run `doctor --test <path> --json` to inspect dispatch. Missing file is not a usage error. Do not substitute an unrelated adapter or fabricate evidence. |
| `analysisStatus: UNSUPPORTED` with rule verdict `INDETERMINATE`                                                                                                                 | `0`        | Supported adapter, but framework or capability outside supported scope (e.g. unknown framework, imported Mocha/Jasmine/Playwright, MIXED_FRAMEWORK).                                                                           | Report the unsupported capability and its impact; consider a supported alternative; do not present as PASS, never infer a zero.                                                                            |
| `completeness: INCOMPLETE`, `coverage.status: PARTIAL`, verdict `INDETERMINATE`                                                                                                 | `0`        | Unclassified/unsupported constructs in the declared scope (e.g. computed matcher `expect(x)[m]()` in `case-09-partial-collection`; unresolved helper construct in `case-04-custom-helper`).                                    | Report what was not evaluated and why; if material, collect supported evidence or adjust the test to a supported form; rerun after addressing the cause. Never report the run as comprehensive.            |
| `evaluationStatus: FAILED`, empty `ruleResults`, `analysisStatus: FAILED`                                                                                                       | `2`        | Collector/analysis failure abort (e.g. `case-11-collector-failure`). No verdict is produced; `FAILED` is never a rule `FAIL`.                                                                                                  | Report the failure; inspect stderr/evidence diagnostics; do not invent a verdict.                                                                                                                          |
| Empty `ruleResults`/`testResults`, `summary.total: 0`, `analysisStatus: SUCCESS`, `evaluationStatus: FAILED`                                                                    | `2`        | No tests discovered: zero recognized test declarations in the file (e.g. `case-18-no-tests`).                                                                                                                                  | Report the scope/discovery result ("no recognized test declarations in `<file>`"); do not imply PASS or FAIL. Confirm the path is a test file via `plan --test`; do not silently broaden scope.            |
| `availability: UNKNOWN`, `coverage.status: UNAVAILABLE`, reason e.g. `malformed coverage report JSON`                                                                           | `0` or `2` | Malformed/unreadable external evidence (coverage, mutation, Jest report) degrades to UNKNOWN — never a zero.                                                                                                                   | State the evidence is unparseable/unavailable; collect a valid report and rerun.                                                                                                                           |
| Revision mismatch / `revision unknown` on external evidence                                                                                                                     | `0` or `2` | Declared `--source-revision` / `--mutation-source-revision` / `--jest-source-revision` does not match the analyzed revision (or revision cannot be established).                                                               | Stale evidence is not admissible: treated as UNKNOWN/INDETERMINATE, never FAIL from stale evidence. Regenerate evidence at the current revision or pass the matching revision.                             |
| External argument not recognized by `plan` (e.g. `--provenance`, `--format`, `--rule`, `--all-rules`)                                                                           | `1`        | `plan` accepts only `--test`, `--type`, `--adapter`, `--json`.                                                                                                                                                                 | Remove the flag; run `check` for evaluation.                                                                                                                                                               |
| Launcher fails before CheckTest runs (e.g. `npx --yes tsx src/cli/index.ts` outside the CheckTest source repo: `listen EPERM`, module not found, or missing `src/cli/index.ts`) | `1`        | The launcher itself failed or `src/cli/index.ts` does not exist in this repository; CheckTest never executed.                                                                                                                  | Use the installed `checktest` binary (`command -v checktest`). `npx --yes tsx src/cli/index.ts` is only valid inside the CheckTest source repository. Report the launcher failure; do not infer a verdict. |
| Process crashed / usage error with stderr and no stdout                                                                                                                         | `1`        | Usage error or internal crash; SIGINT while pending work maps to exit 1.                                                                                                                                                       | Report the command, exit code, and stderr verbatim; do not fabricate a report or verdict.                                                                                                                  |
| `--jest-report` unknown shape, duplicate titles, `it.each` rows                                                                                                                 | `0`        | Advisory signal degrades to INDETERMINATE/UNKNOWN; supported shape is jest 29.7.0 `--json` only.                                                                                                                               | Report the advisory limitation; never gate a verdict on `flaky_signal` (ADR-049).                                                                                                                          |

## 3. Unsupported scenarios (report, do not force)

- Language/framework outside the adapter allowlist (see `doctor --json`; `docs/supported-syntax.md` §Framework Allowlist).
- Assertion forms or syntax outside recognized shapes: recorded as unsupported forms (PARTIAL → UNKNOWN → INDETERMINATE), never a fabricated zero; see `docs/supported-syntax.md` and `docs/limitations.md`.
- Jest report shapes other than jest 29.7.0 `--json` (e.g. jest 30+ → advisory INDETERMINATE).
- Per-test mutation attribution: mutation evidence is file-level only; never claim per-test attribution.
- `--per-declaration-coverage` with the Python adapter: no-op there; on TypeScript it is opt-in, effective only with `--coverage-report`, and Tier 2/3 availability is UNKNOWN (no numeric value).
- Unregistered rules (e.g. `CT-DEMO-001`): requesting via `--rule` fails with exit `1` (`unknown --rule`).
- DRAFT rules are excluded from a default run; they run only when named explicitly with `--rule`.
- No repository-wide mode and no repeatable `--test`: one input file per `check`.

## 4. Incomplete analysis checklist

When `completeness: INCOMPLETE` or `coverage.status: PARTIAL` or `analysisStatus: UNSUPPORTED`:

1. Name the exact limitation (`reason`, `unestablished_assertions`, `unclassified_constructs`, `unsupported` capability).
2. State which tests/scopes and which rule evidence it affects.
3. Decide whether the missing evidence materially changes the task's evaluation; if not, report INDETERMINATE/N/A as observed and move on.
4. If material, collect supported evidence (regenerate with matching revision, or run `plan` to see `requiredFlags` / `readiness: missing-external-evidence`) and rerun.
5. Never upgrade INDETERMINATE to PASS/FAIL because the limitation is inconvenient.

## 5. Command failure (AG-011)

When CheckTest's command fails:

- Record the exact command, exit code, and stderr (and any partial stdout).
- Treat the run as failed/incomplete according to the contract: exit `1` = usage error/crash with no report; exit `2` = no verdict (may carry a JSON envelope).
- Fix an invocation error and rerun when the fix is clear; otherwise investigate with `doctor`/`explain`/`plan`.
- Report the failure to the user; never fabricate results, verdicts, or counts, and never present the failed run as a successful evaluation. Do not retry blindly or thrash commands.
- Distinguish missing/unavailable tooling from a negative result: an unavailable run is not evidence that the test is good or bad.

## 6. No tests discovered (AG-012)

When `check` exits `2` with `analysisStatus: SUCCESS`, `evaluationStatus: FAILED`, empty `ruleResults`/`testResults`, `summary.total: 0`:

- Report the scope and discovery result: the file declares zero recognized test declarations.
- Do not imply PASS (or FAIL); exit `2` is the no-verdict bucket and `analysisStatus: SUCCESS` only means the scan completed.
- Confirm the path is the intended test file and the adapter/framework is supported (`plan --test <file> --json`, `doctor --test <path>`).
- If the file is not a test file or is excluded by scope, state why no evaluation applies. Do not silently broaden the scan to other directories.

## 7. Older or differing CLI binaries

Flags and behavior change between releases; `--help` and `--version` on the binary in use are ground truth. Compare `checktest --version` with the repository's `package.json` version when inside the CheckTest repository; a globally installed binary may be older. Inside the CheckTest source repository, prefer `npx --yes tsx src/cli/index.ts`; in any other repository use the installed `checktest` binary (`command -v checktest`), because `src/cli/index.ts` does not exist there.

If `plan` is unavailable (older release): use `doctor --test <path>` for dispatch, then `checktest explain --rule <id>` per ACTIVE candidate, classify each `required_evidence` as source-satisfiable or missing-external, declare `--type` from the inspected basis, and run `check` on the source-satisfiable set. Never guess, never use a baked default, never run `--all-rules` by habit. If a flag listed in a reference is unknown to the binary, report the version gap and do not invent behavior.

## 8. Changing CheckTest itself

Changing CheckTest's rules, adapters, evidence models, or reporting is not validated by a normal test-level `check`. Run the authoritative repository suites instead:

- Conformance: `tests/conformance/` — `typescript.conformance.test.ts`, `python.conformance.test.ts`, `external-evidence.conformance.test.ts`, `selfcheck.test.ts`, `harness-language.test.ts`, `justified-differences.test.ts`.
- Regression and goldens: `tests/integration/` — `goldens.test.ts`, `corpus-goldens.test.ts`, `cross-adapter-evidence.test.ts`, `fixtures.test.ts`.
- Adapter contract and registry: `tests/adapters/adapter-contract.test.ts`, `tests/adapters/registry-integration.test.ts`.
- Full gate: `npm test -- --coverage`. Narrow to one suite with `npm test -- <path>`.

`doctor` and `explain` confirm adapter registration, dispatch, and rule meaning; they are capability probes and never substitute for the suites above. After such a change, rerun the affected conformance and regression coverage and report the original and new outcomes. Suite runs are pass/fail gates; `PASS`, `FAIL`, `INDETERMINATE`, and `N/A` are rule verdicts on individual test evaluations, not suite results.

## 9. Do not

- Do not fabricate a report, verdict, count, evidence value, or command output.
- Do not present a stale/mismatched-revision report as current.
- Do not convert INDETERMINATE, N/A, UNSUPPORTED, incomplete, or failed runs into PASS or FAIL.
- Do not invent an adapter id, rule id, flag, or schema field; if unsure, inspect `--help`, `doctor --json`, `explain --rule`, `plan --test`, and the source.
- Do not patch a test or production code merely to hide an analysis failure.
