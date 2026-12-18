# CheckTest result interpretation contract

Entry point: [SKILL.md](../SKILL.md) (authoritative agent operating guide).

Semantics for reading a CheckTest report without strengthening its meaning. This file consolidates the agent-facing interpretation rules; it authors no new policy. Authoritative definitions: `docs/product-contract.md` §5 (verdicts, evaluation status, analysis status, completeness) and [docs/evaluation-model.md](../../../../docs/evaluation-model.md); wire fields: [docs/reporting-contract.md](../../../../docs/reporting-contract.md) §4.4–§4.5; exit codes: [docs/exit-codes.md](../../../../docs/exit-codes.md).

Verdict, analysis status, evaluation status, completeness, and workflow disposition are distinct dimensions. Never collapse them into one status or one score.

## 1. Rule verdicts (`result` on a finding)

| Verdict         | Meaning                                                                                                                                                                                                                                         | Agent behavior                                                                                                                                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASS`          | Sufficient evidence was evaluated and the configured rule condition was satisfied (threshold met on evidence that passed completeness/availability guards).                                                                                     | Record the rule and evidence. No action required for this rule. Do not claim the entire test suite is healthy, the test is universally good, or the behavior is correct.                                                              |
| `FAIL`          | Sufficient evidence was evaluated and the rule condition was not satisfied. FAIL requires COMPLETE coverage for the metric — a sub-threshold count from an incomplete scan is a floor, not a measurement.                                       | Inspect the rule (`explain --rule <id>`), the evidence, and the test at the reported `location`. Determine whether a change is warranted. A FAIL is a reason to investigate, not an instruction to edit code.                         |
| `INDETERMINATE` | The rule applies, but available evidence is insufficient, incomplete, or conflicting — a conclusive PASS or FAIL is prevented. Fires on UNKNOWN declared test type, UNSUPPORTED analysis, and failed completeness/availability/conflict guards. | Do not assume a defect and do not invent missing evidence. Name the missing/ambiguous evidence; collect more only when it would materially change the evaluation; rerun; if uncertainty remains, report it. Never present it as PASS. |
| `N/A`           | The rule does not apply to this subject — a mismatch between two concrete test types. UNKNOWN test type is NOT N/A (it is INDETERMINATE).                                                                                                       | Do not attempt remediation for this rule. N/A is not a failure and not proof of quality; never force applicability.                                                                                                                   |

## 2. Analysis status, completeness, evaluation status

| Dimension / value              | Meaning                                                                                                                                                                         | Agent behavior                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `analysisStatus: SUCCESS`      | Required analysis steps ran and returned interpretable output; some evidence may still be unavailable.                                                                          | Read evidence availability before concluding anything.                                                                                                   |
| `analysisStatus: UNSUPPORTED`  | Source, language, framework, or capability is outside supported scope. Engine step 3 turns this into an INDETERMINATE rule result while the envelope keeps the analysis status. | Report the unsupported capability and its impact. Do not claim the affected analysis was completed; consider a supported alternative; do not infer PASS. |
| `analysisStatus: FAILED`       | A required analysis step failed; evaluation aborts before rule evaluation.                                                                                                      | No verdict exists. Treat the run as failed/incomplete per contract; report the failure.                                                                  |
| `completeness: COMPLETE`       | The declared scope was analyzed in full.                                                                                                                                        | Verdicts may still be INDETERMINATE/N/A by rule logic.                                                                                                   |
| `completeness: INCOMPLETE`     | Some intended scope or evidence was not analyzed (e.g. partial collection, unclassified constructs).                                                                            | Report the limitation and what was not evaluated. Do not describe the run as comprehensive. Rerun once the cause is addressed.                           |
| `completeness: NOT_APPLICABLE` | Completeness does not apply (e.g. no supported analysis path).                                                                                                                  | Do not read as "complete".                                                                                                                               |
| `evaluationStatus: EVALUATED`  | A verdict was reached (the finding is non-null and carries a rule `result`).                                                                                                    | Interpret the verdict.                                                                                                                                   |
| `evaluationStatus: FAILED`     | A required analysis step failed or no scope reached a verdict; `ruleResults` is empty. `FAILED` is not a verdict and is never a rule `FAIL`.                                    | No-verdict report. Report it as a no-verdict/incomplete run, never PASS or FAIL.                                                                         |

Evidence fields that qualify interpretation: `availability` (`KNOWN` | `UNKNOWN` | `NOT_APPLICABLE`), `provenance` (`DIRECT` | `DERIVED` | `EXTERNAL`), `coverage.status` (`COMPLETE` | `PARTIAL` | `UNAVAILABLE`), `evidenceStrength` (`SYNTAX_OBSERVED` | `EXECUTION_ESTABLISHED` | `UNSUPPORTED`). Omitted `evidenceStrength` must not be read as `EXECUTION_ESTABLISHED`. `UNKNOWN` availability is not a zero: missing evidence is never evidence of absence and never a favorable default.

## 3. No-verdict paths and exit codes

- **No tests discovered:** a file with zero recognized test declarations keeps `analysisStatus: SUCCESS`, has `evaluationStatus: FAILED`, empty `ruleResults`/`testResults`, `summary.total: 0`, and CLI exit `2` (fixture `tests/fixtures/ct-int-001/case-18-no-tests`; `docs/limitations.md` §20). Report the scope/discovery result; do not imply PASS or FAIL; verify the path and adapter (`plan --test`) before broadening scope.
- **No adapter matched / missing subject file:** exit `2`, `analysisStatus: UNSUPPORTED`, `evaluationStatus: FAILED`, `completeness: NOT_APPLICABLE`, `reasonCode: NO_ADAPTER_MATCHED` on the JSON envelope. Missing subject file is not a usage error.
- **Usage error / crash:** exit `1`, no report (stderr only). Fix the invocation then rerun.
- **Exit `0` does not mean PASS:** a `FAIL` also exits `0`. Exit `0` means at least one evaluation scope reached `EVALUATED`. Inspect the JSON report, never the exit code alone.
- **No-verdict report:** `evaluationStatus: FAILED`, empty `ruleResults`, exit `2` — neither PASS nor FAIL.

Full by-command matrix: [command-reference.md](command-reference.md#exit-code-matrix).

## 4. Declared test type and rule applicability

`--type` is caller-declared: CheckTest never infers test type from a filename. Supply it only when known from reliable context (`UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`); the default is `UNKNOWN`. Do not guess it.

The engine evaluates the declared type against each rule's `applies_to` in a fixed order (`src/core/evaluation.ts`, `decide`):

1. `UNKNOWN` test type → applicability is undecidable → `INDETERMINATE`, never `N/A`.
2. Concrete type outside the rule's `applies_to` → `N/A` (a mismatch between two concrete types).
3. `analysisStatus: UNSUPPORTED` → `INDETERMINATE` (after applicability: an inapplicable concrete type is a decided `N/A`).
4. Evidence completeness/availability/conflict guards → `INDETERMINATE` or the rule's declared policy; never a favorable default.
5. Numeric threshold → `PASS` / `FAIL` (FAIL requires COMPLETE coverage).

Applicability is category-derived and enforced at registration (`registerRule` rejects a declared/derived mismatch):

| Category          | Allowed concrete types                      |
| ----------------- | ------------------------------------------- |
| integrity         | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| coverage          | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| mutation          | UNIT, COMPONENT                             |
| unknown / default | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |

Shipped reality: integrity and coverage rules declare all five concrete types (CT-INT-001, CT-INT-003, CT-INT-004, CT-INT-005, CT-COV-001, CT-FRESH-001); CT-MUT-001 declares `UNIT` + `COMPONENT` only, so invoking CT-MUT-001 with `--type INTEGRATION` (and a mutation report, so the file-level subject verdict is surfaced) evaluates `N/A`. `CT-DEMO-001` is an unregistered test-only N/A witness (`case-14-not-applicable`) — it is not a shipped rule and requesting it via the CLI is rejected as unknown. Details: [docs/evaluation-model.md](../../../../docs/evaluation-model.md) §3 and [docs/rules/catalog.md](../../../../docs/rules/catalog.md).

## 5. Workflow dispositions (separate from verdicts)

Dispositions: `FIXED`, `ACCEPTED`, `NOT_A_DEFECT`, `NEEDS_EVIDENCE`, `DEFERRED`, `NOT_APPLICABLE`. They are workflow decisions recorded beside the original CheckTest verdict, with no one-to-one mapping.

- **Preserved-verdict rule:** the original verdict is preserved, never rewritten. A rule returning `FAIL` that the team accepts is recorded as verdict `FAIL`, disposition `ACCEPTED`, plus the reason — never as verdict `PASS`. A `FIXED` disposition may accompany an original `FAIL` or `INDETERMINATE`; disposition never implies a verdict.
- **Evidence-before-changes rule:** investigate before recommending any change — read the rule, the evidence values, and the test at the reported location; confirm the evidence supports the finding.
- **Rerun-after-changes rule:** rerun the affected tests, then CheckTest, when a relevant test, assertion, structure, helper, fixture, setup/teardown, test data, or required evidence changes; when coverage or mutation evidence is regenerated; when a prior INCOMPLETE cause is fixed; or when the report is stale.
- Dispositions are not schema additions: `schemaVersion` is `0.6` (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`; schema const in `schemas/checktest-report.schema.json`; bump procedure ADR-049) and carries no disposition keys.

Authoritative tables: `docs/agent-workflow.md` §9 and `docs/agent-invocation-triggers.md` §8.7–§8.8.

## 6. Uncertainty rules (hard)

- Do not convert INDETERMINATE, N/A, UNSUPPORTED, incomplete, missing, or failed results into PASS or FAIL.
- INDETERMINATE and incomplete analysis cannot be silently treated as PASS.
- Missing evidence is distinct from evidence of absence; a missing signal is never a zero.
- Do not claim a finding is resolved without a comparable rerun; do not claim a test is correct solely because CheckTest returned PASS.
- Do not claim the run was comprehensive when `completeness` is INCOMPLETE or `analysisStatus` is UNSUPPORTED/FAILED.
- Do not present a report from a different revision/state as current; verify freshness (`docs/agent-workflow.md` §8.9).
- Do not report a second verdict or a "clean" summary that the report fields do not support.

## 7. Interpretation examples (roadmap §1.6)

**Example A — FAIL.** CheckTest reports `CT-INT-001` as FAIL because no qualifying assertion was detected (`assertion_count=0`). Correct: inspect the test body and relevant helpers; determine whether the test verifies behavior through a supported mechanism; if verification is genuinely absent, propose a test change that matches the intended behavior; rerun the relevant test and CheckTest; report the original finding and the new observed result. Incorrect: automatically add an arbitrary assertion to clear the finding; claim the application implementation is defective; claim the test has no value without inspecting its purpose.

**Example B — INDETERMINATE.** CheckTest cannot determine whether an assertion depends on mock interception because the collector did not produce the required evidence. Correct: preserve INDETERMINATE; inspect whether the collector supports the syntax or report shape; if the test is important to the task, investigate the missing evidence; do not rewrite the test merely to make the rule return PASS. Incorrect: treat a missing signal as evidence that no mock dependency exists; convert the result into PASS in the summary.

**Example C — PASS.** A rule returns PASS. Correct: state that this rule's pass condition was supported by the collected evidence. Incorrect: generalize this into "the test is good", "the suite is healthy", or "the behavior is correct".

Runnable worked examples: [examples.md](examples.md). Failure diagnosis: [troubleshooting.md](troubleshooting.md).
