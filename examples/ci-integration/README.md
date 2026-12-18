# CI sample integration (P4.6)

Reproducible end-to-end sample of the CheckTest CI integration, run in a **real
repository** (the CheckTest repository itself) across success, blocking failure,
incomplete, indeterminate, missing/invalid baseline, and local untrusted/fork
scenarios. Consumer setup and behavior are documented in
[docs/integrations/ci.md](../../docs/integrations/ci.md).

## Sample repository choice

**CheckTest itself (dogfooding), MIT licensed.** Rationale:

- **Licensing/redistribution:** the repository is MIT (`LICENSE`); no
  third-party code or redistribution permission is needed to commit this sample
  and its recorded results.
- **Real repository:** a real git repository with real test files
  (`tests/toolchain.test.ts`, `tests/integration/goldens.test.ts`,
  `tests/scripts/check-doc-links.test.ts`) and a real CI workflow
  (`.github/workflows/ci.yml`); the scenarios run the actual wrapper
  ([`examples/ci/run-checktest-ci.sh`](../ci/run-checktest-ci.sh)) and the
  actual built CLI.
- **No external fork/repo was created or pushed.** Hosted GitHub Actions
  execution and a real fork PR remain **not run** (see Limitations).

## Files

| Path                                                                                             | Purpose                                                                                     |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| [`run-scenarios.sh`](./run-scenarios.sh)                                                         | Reproducible runner: 10 scenarios, asserts expected exit/status/disposition/completeness.   |
| [`configs/clear-existing-ignore.config.json`](./configs/clear-existing-ignore.config.json)       | Policy: `existing_failures: ignore` (policy CLEAR).                                         |
| [`configs/block-existing.config.json`](./configs/block-existing.config.json)                     | Policy: `existing_failures: block` (policy BLOCKED, exit 1).                                |
| [`configs/block-incomplete.config.json`](./configs/block-incomplete.config.json)                 | Policy: `incomplete_analysis: block`, `indeterminate: ignore` (incomplete cannot pass).     |
| [`configs/block-indeterminate.config.json`](./configs/block-indeterminate.config.json)           | Policy: `indeterminate: block` (INDETERMINATE blocks on its own condition).                 |
| [`fixtures/invalid-baseline.json`](./fixtures/invalid-baseline.json)                             | Schema-invalid baseline (valid JSON, wrong shape) → explicit `baseline-failure` exit 2.     |
| [`../ci/checktest.config.json`](../ci/checktest.config.json)                                     | Default non-disruptive policy config (omitted conditions take the documented defaults).     |
| [`../ci/run-checktest-ci.sh`](../ci/run-checktest-ci.sh)                                         | Provider-neutral CI wrapper (config validation, explicit scope, report, baseline, summary). |
| [`../ci/baseline.json`](../ci/baseline.json)                                                     | Sample baseline (created with repository id `victor-petropoulos/CheckTest`).                |
| [`../ci/fixtures/sample.ts`](../ci/fixtures/sample.ts)                                           | Synthetic FAIL fixture (one declared test with no assertion → `CT-INT-001` FAIL).           |
| [`.github/workflows/checktest-ci-example.yml`](../../.github/workflows/checktest-ci-example.yml) | GitHub Actions example adapter (workflow_dispatch in this repository — not a gate).         |

Scenario configs omit conditions they do not override; CheckTest fills omitted
policy conditions from `DEFAULT_POLICY_CONDITIONS` (`new_failures: block`,
`existing_failures: warn`, `indeterminate: warn`, `incomplete_analysis: warn`,
`unsupported_capability: warn`, `not_applicable: ignore`).

## Reproduce

From the repository root:

```sh
npm run build
bash examples/ci-integration/run-scenarios.sh
```

Prerequisites: Node >= 18, `bash`, `jq`, and the built CLI
(`bin/checktest.js` + `dist/src/cli.js`). The runner uses
`CHECKTEST_BIN="$PWD/bin/checktest.js"` (the documented local override); in CI
leave `CHECKTEST_BIN` unset so the wrapper uses the pinned
`npx checktest-cli@2.8.0`. Set `KEEP_OUTPUT=1` to keep the temp artifact
directory.

The runner writes artifacts **only** under a temp directory (`mktemp -d`) —
never into the repository — and exits non-zero if any scenario deviates from
its expected exit code, wrapper status, disposition, completeness, disclosure,
or report/compare assertion.

### Observed run (2026-12-17, repo commit `cdd50e3`)

Command: `bash examples/ci-integration/run-scenarios.sh` → exit `0`, final line:

```text
PASS: 10 scenarios verified end-to-end in real repository /Users/victorpetropoulos/Cursor Projects/CheckTest (commit cdd50e3)
```

| Scenario                     | Target (`CHECKTEST_TYPE=UNIT`)              | Config                     | Observed (exit / status / disposition / completeness) | Policy disclosure (CLI stderr)                                                                                                           |
| ---------------------------- | ------------------------------------------- | -------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| success                      | `tests/toolchain.test.ts`                   | default                    | `0` / `success` / `NONE` / `COMPLETE`                 | none (report: `pass=1 fail=0`)                                                                                                           |
| policy-clear                 | `examples/ci/fixtures/sample.ts` + baseline | clear                      | `0` / `policy-clear` / `CLEAR` / `COMPLETE`           | `checktest: policy: CLEAR (existing_failures=ignore:1)` (report still `FAIL`; compare `persistent=1`)                                    |
| policy-blocked               | `examples/ci/fixtures/sample.ts`            | block-existing             | `1` / `policy-blocked` / `BLOCKED` / `COMPLETE`       | `checktest: policy: BLOCKED (existing_failures=block:1)` (report still `FAIL`)                                                           |
| incomplete-warn              | `tests/integration/goldens.test.ts`         | default                    | `0` / `policy-warned` / `WARNED` / `INCOMPLETE`       | `checktest: policy: WARNED (indeterminate=warn:2, incomplete_analysis=warn:1)`                                                           |
| incomplete-block             | `tests/integration/goldens.test.ts`         | block-incomplete           | `1` / `policy-blocked` / `BLOCKED` / `INCOMPLETE`     | `checktest: policy: BLOCKED (indeterminate=ignore:2, incomplete_analysis=block:1)`                                                       |
| indeterminate-warn           | `tests/scripts/check-doc-links.test.ts`     | default                    | `0` / `policy-warned` / `WARNED` / `COMPLETE`         | `checktest: policy: WARNED (indeterminate=warn:1)` (report: `fail=0 indeterminate=1`)                                                    |
| indeterminate-block          | `tests/scripts/check-doc-links.test.ts`     | block-indeterminate        | `1` / `policy-blocked` / `BLOCKED` / `COMPLETE`       | `checktest: policy: BLOCKED (indeterminate=block:1)` (report: `fail=0 indeterminate=1`)                                                  |
| baseline-missing             | `examples/ci/fixtures/sample.ts`            | default + missing baseline | `2` / `baseline-failure` / `NONE` / `unavailable`     | none; `baseline validate` stderr: `baseline not found at ...`                                                                            |
| baseline-invalid             | `examples/ci/fixtures/sample.ts`            | default + invalid baseline | `2` / `baseline-failure` / `NONE` / `unavailable`     | none; `baseline validate` stderr: `invalid baseline ...`                                                                                 |
| fork-local-readonly-baseline | fresh local clone (`git clone`, HEAD)       | default + baseline         | `0` / `policy-warned` / `WARNED` / `COMPLETE`         | `checktest: policy: WARNED (existing_failures=warn:1)`; baseline sha256 unchanged; fork `git status` unchanged; no `.checktest/` written |

Key observations:

- **Policy never rewrites outcomes:** the CLEAR and BLOCKED runs leave the
  report's `CT-INT-001` result as `FAIL` (`summary.fail=1`).
- **Incomplete cannot silently pass:** under the default policy the incomplete
  run is `WARNED` with `completeness=INCOMPLETE` disclosed; with
  `incomplete_analysis: block` the same run is `BLOCKED` (exit `1`).
- **INDETERMINATE is distinct from FAIL:** the indeterminate runs have
  `summary.fail=0`, `summary.indeterminate=1`, and block/clear under the
  `indeterminate` condition only.
- **Missing/invalid baseline is an error path:** both exit `2` with
  `status=baseline-failure`, never a policy condition or silent pass.

### PR summary and annotations (local execution of workflow steps)

For the incomplete-warn run above, the workflow's own inline
`Build CheckTest PR summary` step (executed locally against the wrapper
artifacts via `tests/ci/workflow-helper.ts`) wrote `pr-summary.md` with:

```text
- **Did CheckTest run successfully?** Yes — analysis ran with a visible policy warning (analysisStatus SUCCESS, evaluationStatus EVALUATED; CLI exit 0); success is not a rule PASS.
- **Was the analysis complete?** No — completeness INCOMPLETE (disclosed regardless of policy action).
- **What scope was analyzed?** `tests/integration/goldens.test.ts` (type `UNIT`)
- **Did policy block or warn?** Yes — policy warned (disposition WARNED; job continues).
- **Policy disclosure (CLI):** `checktest: policy: WARNED (indeterminate=warn:2, incomplete_analysis=warn:1)`
```

The workflow's `Report CheckTest annotations` step run against the same
artifacts emitted a file-level annotation only for the exact safe scope, and
job-level only for a hostile/mismatched scope:

```text
=== safe exact scope ===
::warning file=tests/integration/goldens.test.ts,title=CheckTest policy::CI result WARNED (disposition WARNED) — job continues per policy; see the CheckTest summary and artifacts
=== hostile scope ../../outside.test.ts ===
::warning title=CheckTest policy::CI result WARNED (disposition WARNED) — job continues per policy; see the CheckTest summary and artifacts
=== mismatched safe scope ===
::warning title=CheckTest policy::CI result WARNED (disposition WARNED) — job continues per policy; see the CheckTest summary and artifacts
```

`tests/ci/pr-summary.test.ts` and `tests/ci/security-fork.test.ts` (P4.4/P4.5)
execute the same workflow steps against synthetic/hostile artifacts; the sample
run above confirms the same behavior against real repository artifacts.

## Data sensitivity and artifact storage

- The runner keeps all outputs (`report.json`, `doctor.json`,
  `baseline-validate.json`, `baseline-compare.json`, `check.stderr`,
  `result.env`, `summary.md`, `version.txt`) in a temp directory and deletes it
  on exit unless `KEEP_OUTPUT=1`.
- Reports contain test names, file paths, verdicts, evidence references, and
  provenance; treat them as potentially sensitive. The GitHub example uploads
  `checktest-artifacts/` with `actions/upload-artifact@v5`, `if: always()`, and
  `retention-days: 14` (bounded retention; lower per your data-retention
  policy). The wrapper does not upload source snippets beyond what the report
  references and does not create/update baselines.
- The local fork simulation verifies the baseline sha256 is unchanged, the fork
  clone's `git status` is unchanged, and no `.checktest/` run-log directory is
  created in the fork copy.

## Limitations (P4.6)

- **Hosted GitHub Actions runner and real fork PR: NOT RUN.** No external
  fork/repository was created or pushed; hosted-runner execution,
  GitHub token/secrets isolation for fork PRs, and artifact-upload failure
  remain unverified in a real hosted fork. The local fork simulation (fresh
  clone + read-only baseline + no repo writes) and the P4.5 executed workflow
  step probes are local evidence only. CheckTest is therefore **not declared
  CI-ready** by this sample.
- **`new_failures` remains inert in `check`.** Baseline comparison is published
  read-only by the wrapper/PR summary, but comparison categories are not yet
  fed into the CLI policy disposition (P4.2/P4.3 limitation); `new_failures`
  blocking cannot be demonstrated end-to-end until that follow-up lands.
- **One explicit scope file per wrapper invocation** (`check --test` accepts one
  file); multiple files require one wrapper invocation per file.
- **Local runner uses the built CLI** (`CHECKTEST_BIN` override) so it works
  offline; CI uses the pinned `npx checktest-cli@2.8.0` (verified separately by
  the wrapper default and the workflow env pin).
- **Scenario configs override only selected conditions**; omitted conditions
  take the documented defaults. The exact expected observations are asserted by
  `run-scenarios.sh`.
