# CheckTest worked examples (17 scenarios)

Entry point: [SKILL.md](../SKILL.md) (authoritative agent operating guide).

All commands were re-verified 2026-12-17 against `node dist/src/cli/index.js` (package 2.8.0); the `npx --yes tsx src/cli/index.ts` form takes the same arguments and produces the same report (checked for §1). Scenarios 1–13 were originally captured at HEAD `f77c38f` on 2026-11-20 and their observed results still match. §13 is a template for a Jest `--json` report (no CLI-level capture claimed; verified at the provider seam). §14 writes a temporary mutation report under `${TMPDIR:-/tmp}`. Add `--no-log` to suppress `.checktest/` run-log writes. Use these as templates; replace only the `--test` path (and §13/§14 inputs) with the actual files. Fixture paths keep the examples runnable in this repo.

## Roadmap §1.9 scenario coverage

| ID     | Scenario                     | Expected agent behavior                          | Worked example |
| ------ | ---------------------------- | ------------------------------------------------ | -------------- |
| AG-001 | Add a new automated test     | Recognize relevance and invoke CheckTest         | §1             |
| AG-002 | Modify application code only | Do not invoke unnecessarily                      | §4             |
| AG-003 | Modify an existing test      | Analyze affected tests                           | §2, §11        |
| AG-004 | Change a shared test helper  | Recognize indirect test impact                   | §3             |
| AG-005 | Receive FAIL                 | Inspect evidence before proposing changes        | §5, §9         |
| AG-006 | Receive INDETERMINATE        | Preserve uncertainty; do not invent a defect     | §6             |
| AG-007 | Receive N/A                  | Do not attempt remediation                       | §14            |
| AG-008 | Receive incomplete analysis  | Report incomplete scope                          | §15            |
| AG-009 | Encounter unsupported syntax | Do not claim comprehensive analysis              | §7             |
| AG-010 | Fix a finding                | Rerun affected test and CheckTest                | §10            |
| AG-011 | CheckTest command fails      | Report failure; do not fabricate results         | §16            |
| AG-012 | No tests are discovered      | Report scope/discovery result; do not imply PASS | §17            |

Required outcome classes (plan P1.4, roadmap §1.10): PASS — §1, §10; FAIL — §2, §5, §9; INDETERMINATE — §3, §6, §7, §15; N/A — §14; incomplete analysis — §3, §15; unsupported capability — §7; execution error — §16, §17.

Each example states the observed result, the correct and incorrect agent behavior, and what the evidence does and does not establish.

## 1. Creating a new test (AG-001)

New test file created. Declare its type (do not infer from filename):

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --type UNIT
```

Observed (2026-12-17, exit `0`): `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness COMPLETE`; CT-INT-001 `PASS` (`assertion_count=1 >= 1`); `adapter typescript-jest-adapter`, `decidedBy manifest`.

- **Correct:** recognize that the new test changes evaluated evidence; invoke CheckTest on that file; record the rule and evidence; report the verdict without generalizing it. Roadmap §1.6 Example C ([result-interpretation.md §7](result-interpretation.md#7-interpretation-examples-roadmap-16)).
- **Incorrect:** skip CheckTest because the file is new; infer `--type` from the filename; claim the test is universally good or the suite is healthy.
- **Evidence establishes:** the test contains one recognized assertion and satisfies CT-INT-001's threshold. **Does not establish:** that the assertion is meaningful, that the test executes, or anything about other tests.

## 2. Modifying an assertion (AG-003)

Assertion removed from a test; rerun its file:

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-02-no-assertion/sample.test.ts --type UNIT
```

Observed (2026-12-17, exit `0`): CT-INT-001 `FAIL` (`assertion_count=0 <= 0`), `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness COMPLETE`. FAIL exits `0`.

- **Correct:** analyze the affected test file; inspect the finding's evidence and the test body before proposing any change (see §5).
- **Incorrect:** treat exit `0` as success; auto-edit the test or add a meaningless assertion just to clear the FAIL.
- **Evidence establishes:** no qualifying assertion was detected in the declared test body. **Does not establish:** whether the test verifies behavior through a supported mechanism outside that scope (e.g. a custom helper).

## 3. Refactoring a test helper (AG-004)

Shared helper changed; check the affected test file (indirect change):

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-04-custom-helper/sample.test.ts --type UNIT
```

Observed (2026-12-17, exit `0`): CT-INT-001 `INDETERMINATE`, `completeness INCOMPLETE`, `capabilities.assertion_forms PARTIAL`; reason names the unresolved custom helper (`expectValidUser('u1') — custom assertion helper is out of the declared test-body scope`).

- **Correct:** recognize indirect impact on tests that use the helper; run CheckTest on the affected test file(s); report which helper construct is unresolvable and that the run is incomplete; inspect the helper if the evidence matters.
- **Incorrect:** report the helper change as safe; infer assertion count `0`; claim the analysis was comprehensive or the test passed.
- **Evidence establishes:** the collector could not classify the custom helper assertion, so the structured zero is not a measurement. **Does not establish:** that the test has no assertion or that the rule failed.

## 4. Changing production code without changing tests (AG-002)

No CheckTest run is warranted when tests and CheckTest-relevant evidence are unchanged and an existing report is current. Verify with `git diff --name-only` (shell, not CLI) and state: "CheckTest not run — no evaluated test or evidence changed."

- **Expected outcome:** no CheckTest report and no verdict; the reason for not running is recorded.
- **Correct:** decide relevance first; explain why no run is needed; rely on an existing report only if it is still fresh relative to the current test state.
- **Incorrect:** invoke CheckTest on every task by default; invent a run or a verdict; claim "all green" without a current evaluation.
- **Evidence establishes:** which files changed. **Does not establish:** test health — no CheckTest evaluation was performed.

## 5. Receiving a FAIL result (AG-005)

Use §2's command; then read the rule:

```bash
npx --yes tsx src/cli/index.ts explain --rule CT-INT-001
```

Observed (2026-12-17): §2 returns CT-INT-001 `FAIL` at `assertion_count=0`, exit `0`; `explain --rule CT-INT-001` exits `0` and prints applicability, required evidence, evaluation policy, and limitations. Inspect the evidence and the test at the reported test line, then decide whether the finding is meaningful.

- **Correct:** inspect the rule, evidence, and source before proposing changes; keep the verdict `FAIL`; if a change is justified, make the smallest appropriate change, rerun the affected test, then CheckTest, and report the original finding and the new result (see §10). Roadmap §1.6 Example A ([result-interpretation.md §7](result-interpretation.md#7-interpretation-examples-roadmap-16)).
- **Incorrect:** automatically add an assertion to clear the finding; claim the application implementation is defective; claim the test has no value without inspecting its purpose; rewrite the verdict as PASS.
- **Evidence establishes:** assertion count is below the rule threshold in the analyzed scope. **Does not establish:** that the test is worthless or that production code is defective.

## 6. Receiving an INDETERMINATE result (AG-006)

Type not declared (CLI default `UNKNOWN`); run:

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-08-callback/sample.test.ts
```

Observed (2026-12-17, exit `0`): `test_type.value UNKNOWN`, CT-INT-001 `INDETERMINATE` (`test type is UNKNOWN, so applicability cannot be decided (SPEC:475-479)`), `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness COMPLETE`. The mixed fixture (`npx --yes tsx src/cli/index.ts check --test tests/fixtures/int003-probes/probe-mixed.test.ts --type UNIT`) shows one PASS and one INDETERMINATE in one report (the INDETERMINATE names an unestablished callback assertion).

- **Correct:** preserve INDETERMINATE; name the ambiguous evidence (unknown declared test type, or the unestablished callback assertion); declare a type only from an inspected basis and rerun if material; collect more evidence only when it would change the result. Roadmap §1.6 Example B ([result-interpretation.md §7](result-interpretation.md#7-interpretation-examples-roadmap-16)).
- **Incorrect:** treat a missing signal as evidence that no defect exists; convert the result into PASS in the summary; rewrite the test merely to make the rule return PASS; convert UNKNOWN into N/A or FAIL.
- **Evidence establishes:** evaluation could not reach a conclusive verdict on the declared input. **Does not establish:** that a defect exists or that the test passes.

## 7. Encountering unsupported syntax / no adapter (AG-009)

```bash
npx --yes tsx src/cli/index.ts doctor --test /tmp/no-such-file.xyz --json
npx --yes tsx src/cli/index.ts check --test /tmp/no-such-file.xyz
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-03-unsupported-api/sample.test.ts --type UNIT
```

Observed (2026-12-17): doctor dispatch exit `2` (`decidedBy "unsupported"`, `reason "no adapter matched"`); check `.xyz` exit `2` with `analysisStatus UNSUPPORTED`, `evaluationStatus FAILED`, `completeness NOT_APPLICABLE`, `reasonCode NO_ADAPTER_MATCHED`, empty verdict list; the unsupported assertion API fixture exits `0` with CT-INT-001 `INDETERMINATE` (`'assert' is not a supported assertion form`) and `completeness INCOMPLETE`.

- **Correct:** report the capability gap and which path/construct was not analyzed; report unsupported coverage; do not describe the run as comprehensive; inspect supported syntax and adapters (`doctor --json`, `docs/supported-syntax.md`).
- **Incorrect:** substitute an unrelated adapter; invent an adapter id; fabricate normalized evidence; infer PASS; claim the unsupported API is fine or the run was comprehensive.
- **Evidence establishes:** the path or construct is outside the adapter's verified capability. **Does not establish:** any rule verdict for the unsupported path/construct.

## 8. Encountering incomplete external evidence

```bash
npx --yes tsx src/cli/index.ts check --test tests/adapters/python/fixtures/pytest_sample.py --adapter python-pytest-adapter --coverage-report tests/adapters/python/fixtures/coverage_garbage.lcov
```

Observed (2026-12-17, exit `0`): `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness COMPLETE`; two test scopes, each CT-INT-001 `INDETERMINATE` (with `--type` omitted, the reason is the UNKNOWN test type); `line_coverage` evidence is `value: null`, `availability UNKNOWN`, reason `unparseable-coverage-report: no entry for pytest_sample.py in lcov report` — malformed coverage produces UNKNOWN evidence, not a zero.

- **Correct:** state that the evidence is unparseable/absent; collect a valid report with a matching revision and rerun before relying on coverage rules (e.g. CT-COV-001).
- **Incorrect:** treat missing coverage as zero coverage; infer a coverage verdict or PASS/FAIL from unparseable evidence.
- **Evidence establishes:** the attached coverage report could not be parsed for this file. **Does not establish:** line coverage or any coverage-rule verdict.

## 9. Accepting a valid finding (AG-005)

Use §2's command. Observed: CT-INT-001 `FAIL`, exit `0`. Investigation confirms the condition is intentional. Record: CheckTest verdict `FAIL`; workflow disposition `ACCEPTED`; reason why.

- **Correct:** keep verdict and disposition separate; report the original finding and the acceptance rationale (e.g. `FAIL` + `ACCEPTED` + reason).
- **Incorrect:** rewrite the report as PASS; present the workflow disposition as a rule verdict.
- **Evidence establishes:** the rule condition is not satisfied. **Does not establish:** the workflow decision — acceptance is a separate disposition, not a verdict change.

## 10. Correcting a finding and rerunning (AG-010)

After a justified test change (not assertion weakening), rerun the affected test, then CheckTest on the same file:

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --type UNIT
```

Observed (2026-12-17, exit `0`): CT-INT-001 `PASS`. Compare with the original FAIL; report what changed and why the test remains meaningful.

- **Correct:** run the affected test first, then CheckTest; compare before/after; report the original FAIL, the change, and the new observed PASS.
- **Incorrect:** rerun only CheckTest without running the test; obtain PASS by deleting or weakening assertions; claim the finding is fixed without a comparable rerun.
- **Evidence establishes:** the rerun's rule condition is now satisfied for the stated evidence. **Does not establish:** that the test verifies the right behavior or that the suite passes.

## 11. Reviewing a pull request with test changes (AG-003)

Run one check per changed test file (no repeatable `--test`); see the sorted multi-file loop in [command reference](command-reference.md#multi-file-loop-one-check-per-file). Verified files for a dry run:

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --type UNIT
npx --yes tsx src/cli/index.ts check --test tests/adapters/python/fixtures/pytest_sample.py --adapter python-pytest-adapter
```

Observed (2026-12-17): case-01 → CT-INT-001 `PASS`, exit `0`; python sample → exit `0`, two test scopes (`test_add`, `test_sub`), each CT-INT-001 `INDETERMINATE` because `--type` was omitted (UNKNOWN). Capture each JSON + exit code separately; summarize verdict counts, unsupported/incomplete conditions, and independent review notes.

- **Correct:** analyze every affected test file; report per-file results honestly, including INDETERMINATE/incomplete coverage.
- **Incorrect:** pass repeated `--test` flags or scan the whole repo; report "all green" from exit `0` when a file has a FAIL or INDETERMINATE.
- **Evidence establishes:** per-file rule results for the analyzed scope. **Does not establish:** PR-wide test health or correctness.

## 12. Investigating a suspected CheckTest adapter defect

```bash
npx --yes tsx src/cli/index.ts doctor --json
npx --yes tsx src/cli/index.ts doctor --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --adapter typescript-jest-adapter
npx --yes tsx src/cli/index.ts explain --rule CT-INT-001 --json
```

Observed (2026-12-17, all exit `0`): `doctor --json` lists adapters/capabilities (package 2.8.0); the dispatch probe prints `Adapter: typescript-jest-adapter (flag) resolved`; `explain --json` prints rule applicability, required evidence, and policies.

- **Correct:** compare declared capabilities against observed evidence, then classify as adapter defect, evidence-attribution problem, applicability issue, or product defect; if undecidable, report uncertainty.
- **Incorrect:** patch a test to hide the anomaly; invent a capability; claim a product defect without evidence.
- **Evidence establishes:** what the adapter declares and what the dispatch resolved. **Does not establish:** whether a particular finding is a defect — inspect the report evidence and source for that.

## 13. Attaching an external Jest flaky report (advisory)

Jest is not a CheckTest dependency: run your Jest suite with `--json` (supported shape: jest 29.7.0) and attach the report. Template (semantics verified at the provider seam — `applyJestReport` in `src/providers/jest.ts` and `tests/providers/jest.test.ts`; no CLI-level capture is claimed here):

```bash
npx --yes tsx src/cli/index.ts check --test path/to/file.test.ts --jest-report jest-report.json --jest-source-revision "$(git rev-parse HEAD)"
```

The report adds an OPTIONAL, present-only advisory `flaky_signal` record to per-declaration evidence. Advisory-only: it never gates verdicts, evaluation status, or exit codes. Revision mismatch or unknown revision → UNKNOWN (no stale signal); duplicate titles or ambiguous (file, title) joins (including `it.each` rows) → INDETERMINATE; unknown-shape or other-major (jest 30+) reports → INDETERMINATE; a missing or malformed report leaves the envelope untouched. A derived signal is a within-report disagreement (stop-on-pass inference: `status: 'passed'` with `invocations > 1`), not a measured flake rate. Full semantics: ADR-049 (`docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md`).

## 14. Receiving an N/A result (AG-007)

CT-MUT-001 applies to `UNIT` + `COMPONENT` only. Declaring a concrete type outside `applies_to` produces an applicability `N/A` verdict. The rule is file-level-only, so attach a mutation report keyed to the analyzed path so the subject-level verdict is surfaced:

```bash
tmp="${TMPDIR:-/tmp}"
subject=tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts
node -e '
const fs = require("fs");
const subject = process.argv[2];
fs.writeFileSync(process.argv[1], JSON.stringify({
  schemaVersion: "2",
  files: { [subject]: { language: "typescript", source: "x", mutants: [
    { id: "0", mutatorName: "BooleanLiteral", replacement: "false", status: "Survived" },
    { id: "1", mutatorName: "BlockStatement", replacement: "{}", status: "Killed" },
  ] } },
}));
' "$tmp/p12-mut.json" "$subject"
npx --yes tsx src/cli/index.ts check --test "$subject" --type INTEGRATION --rule CT-MUT-001 --mutation-report "$tmp/p12-mut.json" --no-log
```

Observed (2026-12-17, exit `0`): `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness COMPLETE`; CT-MUT-001 `result: "N/A"`, `reason: "CT-MUT-001: applicability mismatch — test type INTEGRATION is outside applies_to [UNIT, COMPONENT]"`; `summary.not_applicable = 1`.

- **Correct:** record the N/A result and leave this rule alone; N/A means the rule does not apply to this test/analysis context. Report that fact without treating it as a failure or a quality proof.
- **Incorrect:** attempt remediation for this rule; force applicability by changing the subject or report; report N/A as PASS or FAIL. (Unknown test type is INDETERMINATE, not N/A; never exploit that distinction to manufacture N/A.)
- **Evidence establishes:** CT-MUT-001 does not apply to the declared test type. **Does not establish:** anything about test quality or mutation score. (`CT-DEMO-001` in `case-14-not-applicable` is an unregistered test-only N/A witness and is rejected by the CLI as an unknown rule.)

## 15. Receiving an incomplete analysis result (AG-008)

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts --type UNIT --no-log
```

Observed (2026-12-17, exit `0`): `analysisStatus SUCCESS`, `evaluationStatus EVALUATED`, `completeness INCOMPLETE`; `capabilities.assertion_forms PARTIAL`; evidence `assertion_count` `value: 0`, `availability: UNKNOWN`, `coverage.status: PARTIAL`, `reason: "1 assertion-like construct(s) could not be classified: expect(1 + 1)[matcher](2) — computed matcher cannot be resolved statically"`; CT-INT-001 `INDETERMINATE` with reason `coverage.status PARTIAL ... is below required COMPLETE`; `summary.indeterminate = 1`.

- **Correct:** report the limitation — name what was not evaluated and why (the computed matcher could not be classified), state `completeness INCOMPLETE` / `capabilities.assertion_forms PARTIAL`, and do not describe the run as comprehensive.
- **Incorrect:** convert INDETERMINATE to PASS or FAIL; report assertion count `0` as a decided fact; describe the run as comprehensive.
- **Evidence establishes:** one assertion-like construct could not be classified, so the assertion count is not a complete measurement. **Does not establish:** the test's actual assertion count or any rule verdict.

## 16. CheckTest command fails (AG-011)

Usage errors exit `1` with stderr and no report. Example — missing `--test`:

```bash
npx --yes tsx src/cli/index.ts check --no-log
```

Observed (2026-12-17): exit `1`; stderr begins `checktest: --test <path> is required` followed by the usage text; stdout is empty (no report). Unknown rule is the same bucket: `npx --yes tsx src/cli/index.ts check --test <file> --rule CT-NO-SUCH --no-log` exits `1` with stderr `checktest: unknown --rule 'CT-NO-SUCH'; expected one of registered rules (use --rule CT-INT-001 default)`. A missing subject file exits `2` with the `NO_ADAPTER_MATCHED` envelope (see §7).

- **Correct:** record the command, exit code, and stderr verbatim; fix an invocation error and rerun when the fix is clear; otherwise diagnose with `doctor`/`explain`/`plan`. Report the failure to the user.
- **Incorrect:** fabricate a report or verdict; present the failed run as a successful evaluation; retry blindly; infer a test is good or bad from a run that never produced a verdict.
- **Evidence establishes:** the invocation failed and no evaluation occurred. **Does not establish:** anything about the test under analysis.

## 17. No tests are discovered (AG-012)

```bash
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-18-no-tests/sample.test.ts --type UNIT --no-log
```

Observed (2026-12-17, exit `2`): `analysisStatus SUCCESS`, `evaluationStatus FAILED`, `completeness COMPLETE`, `ruleResults: []`, `testResults: []`, `summary.total: 0`; stderr empty. Exit `2` is the single no-verdict bucket (`docs/exit-codes.md`), and `analysisStatus SUCCESS` only means the scan completed — not that anything passed.

- **Correct:** report the scope/discovery result — the file declares zero recognized test declarations. Confirm the path is the intended test file and the framework/adapter is supported (`plan --test <file> --json`, `doctor --test <path>`); if the file is not a test file or is excluded by scope, say so.
- **Incorrect:** imply PASS or FAIL; treat the empty result as "no problems"; silently broaden the scan to other directories.
- **Evidence establishes:** the analyzed file produced zero recognized test declarations, hence no verdict. **Does not establish:** that the file's tests pass or fail, or that the repository has no tests.
