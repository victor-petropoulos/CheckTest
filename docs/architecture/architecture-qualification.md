# WP-09 Final Qualification Report

**Author:** Documenter agent (WP-09 task 6)
**Date:** 2026-12-30
**Version:** 1.0 (draft for review)
**Reading time:** About 12 minutes for the full document; 2 minutes for the summary and recommendation.
**Written for:** Orchestrator, independent reviewer, and owner.
**Status:** Draft for review (deliverable for WP-09 task 6; reviewer gate task 7 pending).

---

## Are you the right reader?

Read this document if any of the following is true:

- You need the final qualification evidence for WP-09.
- You are reviewing whether product behavior was preserved while the architecture changed.
- You need the verdict on typecheck, tests, build, architecture fitness, the gate, and mutation testing.

If none of these are true, you can stop reading. This document is not for you.

---

## What we are asking for

This document records the WP-09 final qualification result. WP-09 is verification-only: no source code changed. The conclusion is that typecheck, tests, build, and the architecture fitness check all pass; the full `npm run gate` passes with exit code 0; the external CheckChange gate returns `NOT_EVALUATED` because there are no changed lines against `origin/master`; mutation testing was attempted and failed before producing a score; and all nine §17 functional-regression areas have existing test evidence with no gaps.

The recommendation is: **approve WP-09 as Complete**, with two documented limitations (mutation run failure and CheckChange `NOT_EVALUATED` on an empty diff). No remediation is required for the qualification itself.

---

## Warning

Two checks did not produce a clean "pass" result and are recorded honestly below. Do not read them as passes.

- Mutation testing (`npx stryker run`) **failed** in its initial dry run. No mutation score was produced. Root cause: `tests/rules/ct-int-003.test.ts` spawns `dist/src/cli/index.js` inside the Stryker sandbox, but `dist/**` is in `stryker.config.json` `ignorePatterns`. See "Mutation testing" below.
- The CheckChange gate reports `gate: "NOT_EVALUATED"` with `gateReason: "no-changed-lines"`, because the diff against `origin/master` (`5ed8afe`) has zero changed files. This is expected for a verification-only package and is **not** a rule-evaluation pass.

---

## Starting and ending commits

| Field            | Value                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Starting commit  | `5ed8afe` (master, `5ed8afeb80f1632ca974cc1f90c0cb61fe933f1e`)                                                                            |
| Ending commit    | `this commit` — the commit that adds `docs/architecture/architecture-qualification.md`. The orchestrator fills in the SHA at commit time. |
| Branch           | `master`                                                                                                                                  |
| Released version | `v2.14.0` (npm, OIDC provenance; released 2026-12-29)                                                                                     |

No source code changed between the starting and ending commits. The only change is this document (and the orchestrator's bookkeeping in task 9).

---

## Changed files

WP-09 changed no `src/` files. The deliverable is one new file:

- `docs/architecture/architecture-qualification.md` (this file).

Task 5 (conditional focused tests) was a no-op: task 4 found no gaps, so no test files were added. The `.opencode/scratch/wp09-final-qualification/` files are verification artifacts and are not committed.

---

## Completed and deferred packages

All prior work packages are complete. WP-09 is this package.

| Work package                       | Status       | Notes                                                              |
| ---------------------------------- | ------------ | ------------------------------------------------------------------ |
| WP-00 Baseline                     | Complete     | commit `5a30baf`                                                   |
| WP-01 Dependency inventory         | Complete     | commit `e9cb03a`                                                   |
| WP-02 Composition                  | Complete     | commits `aaa37e9..a9d5c15`                                         |
| WP-03 Adapter contract             | Complete     | commit `b71205a`                                                   |
| WP-04 Reporter isolation           | Complete     | commits `608eb82` + `5fe97e5`; closed E-01/E-02/E-03/E-06/E-07     |
| WP-05 Provider ownership           | Complete     | commit `6289435`; E-04/E-05 disposition-only (register stays at 2) |
| WP-06 Cohesion                     | Complete     | commit `0b80036`                                                   |
| WP-07 Architecture checks          | Complete     | commit `e1b0bd3`                                                   |
| WP-08 Documentation reconciliation | Complete     | commit `5ed8afe` (per owner ruling Q2)                             |
| WP-09 Final qualification          | This package | verification-only; this document is the deliverable                |

Deferred items (not blocking):

- E-04 and E-05 remain in the exception register. Their removal is deferred to a future config-refactor work package (per WP-05 disposition-only ruling).
- The remaining §14 cohesion candidates (not extracted in WP-06) stay deferred with rationale.
- C#/.NET and Rust adapters remain out of scope (roadmap §18).

---

## Violations removed

Architecture fitness check result (from `gate-results.md`, verbatim):

```text
Checked 246 edges: 0 violation(s), 2 excepted.
```

- Edges checked: 246
- Violations: 0
- Excepted: 2 (E-04 and E-05, see below)
- Exit code: 0

All five legacy violations from the pre-WP-06 era (E-01, E-02, E-03, E-06, E-07) were closed by WP-04. The two remaining exceptions (E-04, E-05) are documented and accepted.

The check is implemented in `checkArchitectureBoundaries()` in `src/architecture/dependency-rules.ts`, invoked by `scripts/architecture-fitness-check.ts`, and wired into the `gate` script.

---

## Exceptions

Two entries remain in `EXCEPTION_REGISTER` in `src/architecture/dependency-rules.ts`. Both are type/runtime dependencies of `src/core/config.ts` on policy modules. Both are documented in `docs/architecture/dependency-rules.md` (Exception register).

| ID   | Source               | Target                                                             | Kind      | Reason                                                                                       | Removal                                   |
| ---- | -------------------- | ------------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------- | ----------------------------------------- |
| E-04 | `src/core/config.ts` | `src/policy/types.ts` (`PolicyConfig`)                             | type-only | Core config references the policy config type. Policy is a higher-level application concern. | Config-refactor work package (later, TBD) |
| E-05 | `src/core/config.ts` | `src/policy/config.ts` (`parsePolicySection`, `PolicyConfigError`) | runtime   | Core config parses the policy section and surfaces policy config errors.                     | Config-refactor work package (later, TBD) |

Disposition (WP-05, owner ruling): disposition-only. The register stays at 2. Review triggers: before any change to policy-related fields or parsing in `src/core/config.ts`, and when the config-refactor work package lands.

## Verification results

All commands run from the repo root with `env -u NODE_ENV` (the environment has `NODE_ENV=production` set in the shell). Raw evidence is in `.opencode/scratch/wp09-final-qualification/`.

### Typecheck

Command: `env -u NODE_ENV npm run typecheck` (→ `tsc --noEmit`).

- Exit code: `0`
- Status: PASS
- Verbatim output:

```text
> checktest-cli@2.14.0 typecheck
> tsc --noEmit
```

### Tests

Command: `env -u NODE_ENV npm test`.

- Exit code: `0`
- Status: PASS
- Counts: Test Suites: 135 passed, 135 total; Tests: 2999 passed, 2999 total; Snapshots: 0 total; SKIPPED SUITES: 0. Time: 52.595 s.
- Verbatim tail:

```text
Test Suites: 135 passed, 135 total
Tests:       2999 passed, 2999 total
Snapshots:   0 total
Time:        52.595 s, estimated 55 s
Ran all test suites.
```

### Build

Command: `env -u NODE_ENV npm run build` (→ `tsc`).

- Exit code: `0`
- Status: PASS
- `dist/` contains 3 top-level entries: `scripts`, `src`, `tests` (confirmed via `ls -la dist`).

### Architecture fitness check

Command: `env -u NODE_ENV npx tsx scripts/architecture-fitness-check.ts`.

- Exit code: `0`
- Status: PASS
- Result: `Checked 246 edges: 0 violation(s), 2 excepted.`

### Full gate

Command: `env -u NODE_ENV npm run gate` (full pipeline: tests with coverage, typecheck, build, architecture fitness, CheckChange).

- Exit code: `0`
- Status: PASS as a shell pipeline.
- Coverage test summary: 135/135 suites, 2999/2999 tests (56.975 s).
- Typecheck and build: both clean (verbatim in `gate-results.md`).
- Architecture fitness: `Checked 246 edges: 0 violation(s), 2 excepted.`
- CheckChange: resolved `checkchange@0.8.0` (source: `gh`). JSON result: `gate: "NOT_EVALUATED"`, `gateReason: "no-changed-lines"`, `changedFunctions: []`, `analysisStatus: "UNSUPPORTED"`, `completeness: "INCOMPLETE"`. See below.

### External CheckChange dependency (gate sub-step)

- Resolved version: `checkchange@0.8.0`
- Source: `gh` (GitHub release resolution via `scripts/gate-checkchange.sh`)
- Version resolution line (verbatim): `gate-checkchange: resolved checkchange@0.8.0 (source: gh)`
- Exact gate JSON (verbatim, from `gate-results.md`):

```text
"changedFunctions": [],
"ruleResults": [],
"analysisStatus": "UNSUPPORTED",
"gate": "NOT_EVALUATED",
"completeness": "INCOMPLETE",
"gateReason": "no-changed-lines",
```

Interpretation: CheckChange ran successfully and exited without error, but because the diff against `origin/master` (`5ed8afeb80f1632ca974cc1f90c0cb61fe933f1e`) has `fileCount: 0`, it cannot evaluate any rule. It is recorded as **NOT_EVALUATED (exit 0, no changed lines)**. It is not a rule-evaluation pass and is not claimed as one. This is expected for a verification-only package with no changed lines.

No CheckChange WARN blocks were emitted.

### Mutation testing (reported separately from the gate)

Tool: Stryker 10.1.1 (`@stryker-mutator/core` and `@stryker-mutator/jest-runner`, both `^10.1.1`).

Configuration (`stryker.config.json`):

- `testRunner`: `jest` (`projectType: custom`, `configFile: jest.config.js`)
- `mutate`: `src/**/*.ts`, `!src/**/*.test.ts`
- `ignorePatterns`: `coverage/**`, `dist/**`, `graphify-out/**`
- `reporters`: `progress`, `json`
- `logLevel`: `warn`
- `disableTypeChecks`: `src/**/*.ts`
- `thresholds`: none configured.

Command: `env -u NODE_ENV npx stryker run`.

- Exit code: `1`
- Duration: 27 seconds (not a timeout).
- Result: **FAILED in the initial dry run. NO mutation score produced.** No mutants were executed.
- Error (verbatim): `ConfigError: There were failed tests in the initial test run.`
- Failing tests (verbatim, from `/tmp/wp09-stryker.log`): the 10 real-CLI probe cases in `tests/rules/ct-int-003.test.ts` (`runCli`, `cliFindings`). They execute `node <sandbox>/dist/src/cli/index.js`. The sandbox lacks `dist/` because `dist/**` is in `ignorePatterns`, so the module cannot be found (`Cannot find module '.../.stryker-tmp/sandbox-yMrxL2/dist/src/cli/index.js'`).
- Stale artifact warning: `reports/mutation/mutation.json` exists with mtime Nov 25 and size 898825 bytes. It is from 2026-11-25, not from this run. Do not read a score from it.

Mutation testing is therefore recorded as attempted and failed, with no score. This is a pre-existing test-harness limitation (the probe tests depend on a built `dist/` that Stryker excludes), not a product regression.

## Functional regression (§17 areas)

All nine §17 areas are covered by existing tests and fixtures. Task 4 (researcher) found no gaps, so task 5 added no tests. Counts are at commit `5ed8afe`: 135 suites / 2999 tests green.

Evidence anchors use file + symbol name (the `describe`/`it` block), per repo convention. Raw line numbers are not used.

| #   | §17 area                            | Verdict | Representative evidence                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | TS/Python adapters and selection    | COVERED | `tests/adapters/adapter-contract.test.ts` ("typescript/python adapter — Adapter contract conformance"); `tests/adapters/registry.test.ts` (".py file -> python-pytest-adapter"); `tests/conformance/*.test.ts`                                                                             |
| 2   | Discovery/evidence                  | COVERED | `tests/core/evidence.test.ts` ("Provenance has exactly DIRECT/DERIVED/EXTERNAL"); `tests/core/analysis.test.ts` ("AnalysisOutput envelope carries exactly subject/analysis/evidence/capabilities"); `tests/core/identity.test.ts` ("runIdentity returns a deterministic run:sha256-16 id") |
| 3   | Rule registration/evaluation        | COVERED | `tests/core/evaluation.test.ts` ("evaluateRule — guards"); `tests/rules/rule-contract.test.ts` ("shipped rules validate cleanly"); `tests/application/composition.test.ts` ("createBuiltInRuleRegistry ... all 10 built-in rules registered")                                              |
| 4   | Coverage/mutation                   | COVERED | `tests/providers/coverage.test.ts` ("parses a normal Istanbul report"); `tests/providers/mutation.test.ts` ("missing report -> UNKNOWN + reason, never zero"); `tests/cli-coverage.test.ts` ("--coverage-report with CT-COV-001")                                                          |
| 5   | Policy                              | COVERED | `tests/policy/evaluate.test.ts` ("aggregate precedence (any BLOCK → BLOCKED; else WARN → WARNED; else CLEAR)"); `tests/policy/provider-neutral.test.ts` ("src/policy/ imports nothing from adapters or the CLI")                                                                           |
| 6   | JSON/SARIF/HTML/Markdown            | COVERED | `tests/reporters/json.test.ts` ("toJson — evaluation status"); `tests/reporters/sarif.test.ts` ("toSarif — full JSON-schema validation"); `tests/reporters/html.test.ts` ("HTML report — offline artifact and information hierarchy"); `tests/reporters/markdown.test.ts`                  |
| 7   | Baseline creation/comparison/update | COVERED | `tests/baseline/cli.test.ts` ("baseline create", "baseline compare", "baseline update"); `tests/baseline/comparability.test.ts` ("comparability gate — all inputs compatible"); `tests/baseline/migration-regression.test.ts`                                                              |
| 8   | Provenance/run log                  | COVERED | `tests/runlog.test.ts` ("writeRunLog — artifacts + index line"); `tests/cli-provenance.test.ts` ("CLI --provenance"); `tests/ea4-provenance.test.ts` ("EA-4 Provenance identity-field validation")                                                                                         |
| 9   | CLI errors/exit codes               | COVERED | `tests/core/exit-code.test.ts` ("computeExitCode via main()"); `tests/cli.test.ts` ("CLI exit codes"); `tests/integration/failure-paths.test.ts`                                                                                                                                           |

### Area 1 — TS/Python adapters and selection

Evidence files and symbols:

- `tests/adapters/adapter-contract.test.ts` — "typescript adapter — Adapter contract conformance", "python adapter — Adapter contract conformance", "WP-03 shared AdapterOptions boundary".
- `tests/adapters/registry.test.ts` — "explicit --adapter flag wins -> decidedBy 'flag'", ".py file -> python-pytest-adapter (python adapter registered, C4)".
- `tests/adapters/registry-integration.test.ts` — ".py file ... -> python-pytest-adapter", ".rs -> unsupported (no adapter matched)".
- `tests/adapters/typescript/collector.test.ts` — "gives two `it` declarations on one line distinct ids".
- `tests/adapters/python/collector.test.ts` — "pytest assert → assertion_count KNOWN", "hypothesis @given → assertion_count KNOWN ... PARTIAL", "native parse race ... fresh-parser retry recovers".
- `tests/adapters/python/collector-identity.test.ts` — "builds the exact test id format including per-line index".
- `tests/adapters/python/collector-unsupported.test.ts` — "unsupported → reason contains 'no python parser available'".
- `tests/adapters/missing-evidence-negative.test.ts` — five-way limitation distinction (missing ≠ negative ≠ partial ≠ ambiguous ≠ stale).
- `tests/conformance/{typescript,python,shared,harness-language,adapter-reporter.e2e,corpus,external-evidence,justified-differences,selfcheck}.test.ts` — per-fixture adapter dispatch, identity, evidence shape for the CF-* fixtures.
- `tests/integration/cross-adapter-evidence.test.ts`, `tests/integration/python-slice.test.ts`, `tests/integration/python-slice-corpus.test.ts`.

Fixtures: `tests/adapters/python/fixtures/*.py` (pytest/unittest samples, parametrize, hypothesis, coverage.json/lcov, mapped-production.json); `tests/fixtures/conformance/fixtures/CF-*/{sample.ts|sample.py, *.expected.json}` (18 fixtures, CF-ASSERT-001 … CF-UNSUP-001); `tests/fixtures/corpus/CORPUS-*/`.

### Area 2 — Discovery/evidence

Evidence files and symbols:

- `tests/core/evidence.test.ts` — "Provenance has exactly DIRECT/DERIVED/EXTERNAL", "deriveAvailability COMPLETE -> KNOWN / PARTIAL -> UNKNOWN", "makeEvidenceRecord — provenance discrimination", "§13 provenance reachability".
- `tests/core/analysis.test.ts` — "AnalysisOutput envelope carries exactly subject/analysis/evidence/capabilities", "RuleFinding + RuleMetadata (M2)".
- `tests/core/identity.test.ts` — "runIdentity returns a deterministic run:sha256-16 id", "changes when sourceRevision changes".
- `tests/core/extensibility.test.ts` — "CAM-5 extensibility registers a trivial rule", "mutation provider: applyMutationReport emits uncovered_critical + coverage_range siblings".
- `tests/integration/disambiguation-contract.test.ts` — "clean evaluation: SUCCESS + EVALUATED + exit 0", "incomplete analysis (collector failure): no verdict + exit 2".
- `tests/ea1-adversarial.test.ts`, `tests/em4-adversarial.test.ts` — adversarial per-declaration coverage and evidence reason-pair pins.

Fixtures: `tests/fixtures/em-*/{sample.expected.json, external-report.json, sample.test.ts}` (em-incomplete, em-malformed, em-missing, em-stale, em-unsupported-syntax); `tests/fixtures/ct-int-001/case-*/`; `tests/fixtures/ea1-adversarial/{multi-declaration, nested-describe, cross-file-ambiguous, tier1-positive, helpers}/`; `tests/fixtures/unknown-namespace-assertion/sample.test.ts`.

### Area 3 — Rule registration/evaluation

Evidence files and symbols:

- `tests/core/evaluation.test.ts` — "evaluateRule — guards" (step 0 FAILED → no verdict; step 4 coverage below minimum → INDETERMINATE; step 7 thresholds), "evaluateTests — per-test entries", "requiresCompleteForNegativeVerdict — completeness gate", "rule lifecycle — DRAFT opt-in and DEPRECATED metadata".
- `tests/core/evaluation-selfcontained.test.ts` — "finding carries the rule metadata / evidence strength".
- `tests/core/rule-version.test.ts` — "validateRule rejects a rule without a version field", "shipped rules carry version".
- `tests/core/config.test.ts` — "config parsing ... rejects unknown top-level key / unknown rule id / non-numeric threshold", "local-decision threshold rejection (SP-B)".
- `tests/rules/rule-contract.test.ts` — "shipped rules validate cleanly", "registerRule throws for a malformed definition", "CT-DEMO-001 excluded from production CLI lookup".
- `tests/application/composition-contract.test.ts`, `tests/application/composition.test.ts` — "createBuiltInAdapterRegistry ... TypeScript and Python adapters registered", "createBuiltInRuleRegistry ... all 10 built-in rules registered".
- `tests/application/check-application.test.ts` — "execute() ... returns a CheckResponse whose report string is the JSON-serialized AnalysisOutput", "throws when the requested adapter is not registered".
- `tests/rules/ct-{cov,mut,int-001,int-003,int-004,int-005,int-005-known-noise,int-006,exc,fresh,dup,det}.test.ts`.

Fixtures: `tests/fixtures/ct-int-001/case-*/{sample.test.ts, sample.expected.json}` (incl. case-04-custom-helper, case-05-snapshot, case-11-collector-failure, case-21-dynamic-declaration, case-30-bare-global, case-35-vitest-it-skipif, case-37-vitest-not-to-throw, case-47-mixed-framework, case-50-paths-locations, case-56/58-supertest-local-var, case-60-bun-standard, case-66-negated-called-with); `tests/fixtures/ct-dup-001/case-*/`; `tests/fixtures/wp3-task8/{ts,py}-{declaration-states,exception-edges,fake-timers,unseeded-random,informational-timing}.{py|test.ts}`.

### Area 4 — Coverage/mutation

Evidence files and symbols:

- `tests/core/coverage-math.test.ts` — "lineCount / toLineSet / intersectLines / toCoveredLineNumbers".
- `tests/providers/coverage.test.ts` — "parses a normal Istanbul report", "revision mismatch yields UNKNOWN", "partial coverage (null entries) is PARTIAL", "findFileEntry exact-key match (no basename fallback)", "failure-mode matrix (phase9 2.3)", "revision freshness (parse + apply)", "per_test_run marker (CT-COV-001 unit A/B)", "per-declaration coverage attribution (Task 1 / reviewer fixes)".
- `tests/providers/mutation.test.ts` — "missing report -> UNKNOWN + reason, never zero", "parses Killed/Survived statuses ... score as detected/valid", "maps all eight statuses", "stale revision mismatch -> UNKNOWN", "mutationSourceRevision wiring", "sibling evidence records — uncovered_critical + coverage_range".
- `tests/providers/mutation-siblings.test.ts` — "findFileEntry — match/no-match", "buildSiblingRecord — uncovered_critical / coverage_range".
- `tests/providers/mutation-sample.test.ts` — "parses the fixture and scores each file from its mutants".
- `tests/providers/external-report-ingestion.test.ts` — versioned istanbul/c8/vitest/lcov/stryker v1/v2 fixtures, jest 29.7.0 flaky signal (ADR-049), NEGATIVE cases (array-valued covered/files rejected).
- `tests/providers/jest.test.ts` — advisory flaky signal, buildIndex/file-resolution edge paths.
- `tests/providers/coverage-lcov.test.ts` — "parses SF records into per-file covered line numbers", "DA lines present with 0 hits are a KNOWN measured zero".
- `tests/cli-coverage.test.ts` — "--coverage-report with CT-COV-001", "--per-test-run flag", "--per-declaration-coverage Tier1/Tier2 e2e", "stale revision: no definitive verdict".
- `tests/cli-mutation-sandbox.test.ts` — "mutation-sandbox init — sandbox dir creation / generated stryker config content / gitignore behavior / no Stryker invocation / guard verification seam".
- `tests/rules/ct-cov-001.test.ts`, `tests/rules/ct-mut-001.test.ts` — metadata + verdicts (PASS/FAIL/INDETERMINATE, threshold 0.5, "no report != zero mutants").

Fixtures: `tests/providers/fixtures/external-reports/{stryker-schema-v1,v2}.json`, `{coverage-istanbul,c8,vitest-shape-a,coverage-lcov}-v1.{json|lcov}`, `jest-json-29.7.0.json`, `stryker-sample.json`; `tests/fixtures/corpus/CORPUS-COV-ISTANBUL-001/`, `CORPUS-COV-LCOV-001/`, `CORPUS-COV-LCOV-MALFORMED-001/`, `CORPUS-COV-PYJSON-001/`, `CORPUS-MUT-SCHEMA-001/`, `CORPUS-MUT-UNSUPPORTED-001/`; `tests/adapters/python/fixtures/coverage.json | lcov | coverage_garbage.lcov`.

### Area 5 — Policy

Evidence files and symbols:

- `tests/policy/cli.test.ts` — "CLI policy boundary — FAIL conditions (existing_failures=block/warn/ignore)", "indeterminate ≠ fail", "unsupported_capability split", "incomplete analysis cannot silently pass", "exceptions and config validation", "report byte identity".
- `tests/policy/config.test.ts` — "policy config section ... accepts all six conditions with all three actions", "rejections (UsageError, fail closed)".
- `tests/policy/build.test.ts` — "buildPolicyInput maps per-scope findings and marks producedVerdict", "skips FAILED scopes", "marks unsupported capability".
- `tests/policy/evaluate.test.ts` — "policy evaluation — condition × action matrix", "classification (§3)", "aggregate precedence (any BLOCK → BLOCKED; else WARN → WARNED; else CLEAR)", "policy exceptions (§7)", "formatPolicyDisclosure".
- `tests/policy/provider-neutral.test.ts` — "src/policy/ and src/core/ contain no provider names", "src/policy/ imports nothing from adapters or the CLI".

Fixtures: inline config objects (no separate fixture files); policy defaults match `docs/policy-contract.md` §6.

### Area 6 — JSON/SARIF/HTML/Markdown reporters

Evidence files and symbols:

- `tests/reporters/json.test.ts` — "toJson — evaluation status (EVALUATED/FAILED)", "toJson — per-test records", "toJson — new test id format (phase9 4.4)", "toJson — finding location (B7)", "toJson — rule lifecycle status", "toJson — evidenceStrength exposure golden (case-26)".
- `tests/reporters/sarif.test.ts` — "toSarif — envelope (SARIF 2.1.0 schema URI, CheckTest driver)", "toSarif — result mapping (PASS→none/FAIL→warning/INDETERMINATE→note)", "toSarif — locations (no fabricated startColumn)", "toSarif — test identity (testId from id)", "toSarif — full JSON-schema validation (ajv + SARIF 2.1.0)", "toSarifRuns — additive multi-rule runs[]".
- `tests/reporters/html.test.ts` — "HTML report — offline artifact and information hierarchy", "finding detail: the nine fields in order", "untrusted content escaping and safety", "baseline changes (§5)", "policy disposition distinct from outcome (§6)".
- `tests/reporters/markdown.test.ts` — "Markdown summary — hierarchy, content and anti-patterns", "branch coverage for section renderers".
- `tests/reporters/html-cli.test.ts` — "CLI --format html / markdown (P6.2)", "--baseline with html/markdown (P6.4)".
- `tests/reporters/html-a11y.test.ts` — "WCAG 2.1 AA contrast", "no color-only meaning + semantic structure".
- `tests/reporters/contract-schema.test.ts` — "reporting contract schema — existing goldens", "manifestFramework (DR-1)", "P2.5 provenance and finding identity declarations".
- `tests/reporters/provenance.test.ts` — "finding identity — deterministic examples A–G (ADR-052)", "evidence identity, origin, and refs", "scrubCommand — secret-safe provenance command".
- `tests/reporters/provenance-integrity.test.ts` — "P2.6 provenance integrity — valid fixtures", "missing ≠ negative", "integrity negative fixtures — validator rejects", "privacy — secrets, scrubbed commands, no env leak".
- `tests/reporters/shared.test.ts`, `tests/reporters/finding-severity.test.ts` — shared helpers and per-finding severity serialization (JSON/SARIF, present-only).
- `tests/conformance/adapter-reporter.e2e.test.ts`, `tests/conformance/external-evidence.conformance.test.ts`, `tests/conformance/justified-differences.test.ts`, `tests/conformance/corpus.conformance.test.ts`, `tests/conformance/selfcheck.test.ts`.

Fixtures: `tests/reporters/fixtures/{case-24,case-25,case-26,k15-fail}.{json|sarif.json}`, `sarif-2.1.0.schema.json`; `tests/reporters/contract-fixtures/{legacy-subject-level,mutation-file-level,deprecated-rule}.json`; conformance sidecars `tests/fixtures/conformance/fixtures/CF-*/{*.expected.json, external-report.json}`.

### Area 7 — Baseline creation/comparison/update

Evidence files and symbols:

- `tests/baseline/cli.test.ts` — "baseline create (explicit --baseline path, --json payload, --repository-id)", "refuses to overwrite an existing target (exit 2)", "baseline validate (valid/missing/malformed/unsupported-version/schema-invalid → exit 2)", "baseline compare (identical run → COMPARABLE; different --repository-id → NOT_COMPARABLE)", "baseline update (atomic replace; refuses missing/invalid target)", "no .gitignore edits and no run-log side effects".
- `tests/baseline/project.test.ts` — "normalizeRepoPath / normalizeEvidenceId", "baselineFromReport — projection and determinism (byte-identical, §3.1 key order, LF serialization)", "explicit projection errors (never fabricated defaults)".
- `tests/baseline/report.test.ts` — "comparison report — JSON payload / human output matches JSON", "§3.6 example shape (FAIL -> INDETERMINATE newly indeterminate, never resolved)", "explicit incomparability (NOT_COMPARABLE)".
- `tests/baseline/storage.test.ts` — "writeBaselineAtomic — create (exclusive) / update (replace)", "read helpers — read-only, explicit missing/invalid errors".
- `tests/baseline/validate.test.ts` — "baseline.schema.json — valid documents", "validator — rejection cases (enum violations, non-portable paths, secrets, half-range location)".
- `tests/baseline/comparability.test.ts` — "comparability gate — all inputs compatible / each input (8 inputs) / gating behavior / edge cases".
- `tests/baseline/compare.test.ts` — "comparison categories (nine documented categories)", "determinism", "incomparable runs".
- `tests/baseline/migration-regression.test.ts` — "P3.6 — roadmap §3.8 fixture-driven regression suite (§3.8-1 … §3.8-13)".

Fixtures: `tests/baseline/fixtures/{baseline-corrupt,baseline-v0-legacy,baseline-v0-source-report,baseline-v1-file-scope}.json`.

### Area 8 — Provenance/run log

Evidence files and symbols:

- `tests/runlog.test.ts` — "buildRunFileName — scheme + collision safety", "buildIndexLine — one shape, both write paths (v2 linkage: run_identity, source_revision, config_fingerprint)", "writeRunLog — artifacts + index line / failure semantics (never throws into the caller)", "resolveLogRoot — env override + cwd default", "readLogStatus — index line count + last ts", ".gitignore via the T1 helper".
- `tests/cli-runlog.test.ts` — "T3 run-log wiring — verdict path (writes runs/*.json == stdout + one index line, gitignores .checktest/)", "--no-log writes no .checktest, leaves .gitignore byte-identical".
- `tests/cli-provenance.test.ts` — "CLI --provenance (manifest with all 11 top-level fields; sha256 matches test file)", "--provenance manifestFramework (nearest manifest wins)".
- `tests/ea4-provenance.test.ts` — "EA-4 Provenance identity-field validation (determinism, tamper-detectability hashFile, missing-field honesty, manifest round-trip, config capture, CLI flags wired into manifest config, privacy: env vars never recorded)", "EA-4 manifest run_identity matches the JSON wire".
- `tests/cli-source-revision.test.ts` — "source-revision flag (TDD RED): matching revision → KNOWN+COMPLETE numeric verdict; absent --source-revision stays UNKNOWN/INDETERMINATE; declared revision mismatch → UNAVAILABLE".
- `tests/core/config-source-revision.test.ts` — "config top-level sourceRevision (TDD RED)".
- `tests/reporters/provenance.test.ts`, `tests/reporters/provenance-integrity.test.ts` — finding identity A–G, evidence refs, scrubCommand, P2.6 integrity/privacy (see Area 6).

Fixtures: `tests/fixtures/em-*/{sample.expected.json, external-report.json}`; `tests/reporters/fixtures/{case-24,case-25,case-26}.{json|sarif.json}` (integrity fixtures); `tests/reporters/contract-fixtures/*.json`.

### Area 9 — CLI errors/exit codes

Evidence files and symbols:

- `tests/core/exit-code.test.ts` — "computeExitCode via main(): case-01 PASS -> exit 0; case-17/18/11 -> exit 2; unknown rule -> exit 1 UsageError".
- `tests/cli.test.ts` — "CLI exit codes (case-01 PASS→0, case-02 FAIL→0, case-10 UNSUPPORTED→0, case-11 FAILED→2, case-09 SUCCESS+INCOMPLETE→0, case-16 per-test mixed→0)", "usage error (missing --test / unknown flag / invalid --type) -> exit 1", "--version/--help/-h -> exit 0", "no args -> exit 1", "CLI --format sarif (WP4.3)", "CLI --mutation-report (exit 0 / MAX_MUTATION_REPORT_BYTES exit 1 / boundary > not >=)", "CLI --config (SP4.1: missing file/unknown key/unknown rule id/non-JSON -> exit 1)", "CLI adapter dispatch (.rs -> exit 2 UNSUPPORTED envelope)", "CLI --rule lifecycle (D6/D7 DRAFT opt-in / DEPRECATED default)", "CLI doctor (Phase 2a) / explain (Phase 2b) / discoverability (Phase 2c)", "exit-code contract (doctor dispatch unresolvable→2 / resolved→0; explain unknown→1 / registered→0; check FAIL→0; unknown flag→1; no-tests→2)", "default check stdout byte-stability (WP11 task 24)".
- `tests/cli-doctor.test.ts` — "doctor --json logDir status (T8, Amendment B)", "doctor agentSkill probe (WS2)", "doctor creates nothing: no .checktest dir, .gitignore byte-identical (read-only)".
- `tests/cli-log-limits.test.ts` — "writeRunLog limits — unit (retention keeps newest N; maxBytes stubs oversized reports)", "CLI — §46 flags (--log-retention/--log-max end-to-end; invalid values usage errors exit 1)".
- `tests/integration/failure-paths.test.ts` — "failure paths — malformed coverage report (bad JSON exits without crash, exit 2, no verdict)", "unsupported syntax fixture (no FAIL verdict via main)", "sandbox init idempotency".
- `tests/cli-plan.test.ts`, `tests/cli-plan-d1-identifiers.test.ts`, `tests/cli-plan-d-proof.test.ts` — plan JSON shape/exit codes, Plan D.1 identifier-loop DIRECT establishment (TS + python), CF-PROOF CLI execution-proof.
- `tests/cli-multi-rule.test.ts` — "multi-rule report shape (--rule repeated)", "multi-rule exit code (decided = any rule decided)".
- `tests/cli-framework-override.test.ts` — "framework override (§10, P2-12): --framework beats config; unknown declared framework fails closed".
- `tests/cli-source-revision.test.ts` — "source-revision flag" (see Area 8).

Fixtures: `tests/fixtures/jest-{clean-pass,it-each,all-fail,null-report,malformed-entries,duplicate-rows,retry-then-pass,skipped,missing-invocations,ambiguous-basename,unknown-status,array-report,test-file-path,malformed}.json`; `tests/fixtures/int003-probes/{probe-custom-helper,probe-nested,probe-callback,probe-mixed}.test.ts`; `tests/fixtures/em-malformed/external-report.json`.

### Gap analysis

No gaps. All nine areas are COVERED. Task 5 is a no-op ("no gaps — skipped"). The only documented limitations are the mutation run failure (above) and the known limitation that CheckTest does not analyze `node:test` files (see Limitations). The latter is a documented product limitation, not a missing test area.

## Compatibility

- Released version: `v2.14.0` (npm, OIDC provenance, released 2026-12-29). `package.json` reports `"version": "2.14.0"`.
- WP-09 changed no source code. Behavior is preserved: no changes to `AnalysisOutput`, `EvidenceRecord`, vocabulary, PASS/WARN/COMPLETE/INCOMPLETE semantics, rule result semantics, provenance, availability/completeness/evidence-strength distinctions, CLI flags/defaults/exit codes, JSON/SARIF/HTML/Markdown, baseline schema/comparability, adapter behavior, or package contents.
- The only change is this documentation file. No public contract, CLI flag, exit code, or output shape changed.
- Baseline comparability: unchanged. The baseline schema, comparability gate, and atomic writes are untouched.

---

## Limitations

1. **Mutation testing failed.** `npx stryker run` exited 1 in the initial dry run with `ConfigError: There were failed tests in the initial test run.` Root cause: 10 real-CLI probe cases in `tests/rules/ct-int-003.test.ts` spawn `dist/src/cli/index.js` inside the Stryker sandbox, but `dist/**` is in `stryker.config.json` `ignorePatterns`, so `dist/` is absent there. No mutation score was produced. No score is claimed. This is not a product regression and does not block qualification.

**Owner ruling (2026-12-30): accepted as a permanent documented limitation — close item.** Mutation testing is a permanent documented limitation per release playbook pitfall #6 (`docs/release-playbook.md`, "Pitfalls (learned the hard way)", item 6: "Stryker cannot dry-run on this repo. Instrumentation breaks line/byte-pinned tests; `validation/dogfood-self.sh` treats it as non-fatal. Don't add Stryker to CI."). Stryker cannot dry-run on this repo: instrumentation breaks line/byte-pinned tests. The WP-09 run failure recorded above (stryker 10.1.1, `dist/**` in `stryker.config.json` `ignorePatterns`, `tests/rules/ct-int-003.test.ts` real-CLI probes spawning `dist/src/cli/index.js`) is the recorded evidence. No remediation planned; no config change (`stryker.config.json` untouched); no Stryker addition to CI. Item closed.

2. **CheckChange gate is `NOT_EVALUATED`.** Because the diff against `origin/master` has zero changed files, CheckChange reports `gate: "NOT_EVALUATED"`, `gateReason: "no-changed-lines"`. This is expected for a verification-only package and is recorded honestly, not as a pass.

3. **Node engine has no test coverage.** No test asserts `package.json` `"engines"` or the Node >=18 requirement. This is a documented coverage gap from `docs/architecture/protected-contracts.md`, unchanged by WP-09.

4. **Package contents: partial coverage.** No test asserts that the `package.json` `"files"` allowlist matches shipped contents. Documented gap, unchanged.

5. **Optional parser dependencies: partial coverage.** No test asserts `"optionalDependencies"` contents directly. Documented gap, unchanged.

6. **CheckTest does not analyze `node:test` files.** Known limitation (memory: "CheckTest does not analyze node:test files"). Applies to the TypeScript adapter. Documented, not a gap in the test suite.

7. **SARIF product-version correction.** The only approved intentional output difference across the WP series is the SARIF product-version field (WP-04). WP-09 introduces no further output difference.

---

## Reviewer findings

- Plan review (task-level, pre-execution): **CONDITIONAL PASS**, with one Medium finding in the plan frontmatter. That finding was fixed before execution. The plan is at `docs/superpowers/plans/2026-12-30-wp09-final-qualification.md`.
- Unit reviewer gate (task 7): **pending** at the time this document was authored. The reviewer will verify all §17 areas have evidence pointers, that verbatim results match the scratch files (tasks 1–3), that no unexecuted check is claimed as passed, that the external CheckChange dependency is recorded (version + source + exact result), that citation anchors use file + symbol, and that mutation results are reported separately from the gate.
- Critic audit (task 8): trigger-gated. It runs only if the reviewer reports a High/Critical finding or a verdict other than clean PASS. Otherwise it is skipped with the reviewer verdict pasted.

No reviewer findings are available yet to record. This section will be updated by the orchestrator after task 7.

---

## Recommendation

**Approve WP-09 as Complete.**

Basis:

- Typecheck: PASS (exit 0).
- Tests: PASS (135 suites, 2999 tests, exit 0).
- Build: PASS (exit 0, `dist/` produced).
- Architecture fitness: PASS (246 edges, 0 violations, 2 excepted, exit 0).
- Full gate: PASS (exit 0).
- All nine §17 functional-regression areas: COVERED, no gaps.
- No source code changed; behavior preserved; `v2.14.0` compatibility intact.

Documented, non-blocking limitations: mutation run failure (pre-existing harness limitation), CheckChange `NOT_EVALUATED` on an empty diff, and three pre-existing coverage gaps (Node engine, package contents, optional parser dependencies) plus the known `node:test` limitation.

No remediation is required for qualification. If the owner wants mutation coverage, schedule a separate work package to fix the Stryker probe harness (see Limitations item 1).

---

## Glossary

| Term                       | Meaning                                                                                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §17 area                   | One of the nine functional-regression areas named in roadmap §17 (WP-09).                                                                                                                    |
| Architecture fitness check | The script `scripts/architecture-fitness-check.ts`, which calls `checkArchitectureBoundaries()` in `src/architecture/dependency-rules.ts` and reports edges, violations, and excepted edges. |
| CheckChange                | An external dependency (`checkchange@0.8.0`) resolved via `gh`. It evaluates changed functions against coverage and CRAP thresholds.                                                         |
| E-04 / E-05                | The two remaining exception-register entries: `src/core/config.ts` depending on `src/policy/types.ts` and `src/policy/config.ts`.                                                            |
| NOT_EVALUATED              | A CheckChange gate verdict meaning no rule could be evaluated (here, because there were no changed lines).                                                                                   |
| WP                         | Work package, as numbered in the roadmap (WP-00 … WP-09).                                                                                                                                    |

---

## Related documents

- `.opencode/scratch/wp09-final-qualification/prerequisite-results.md` — task 1 verification results.
- `.opencode/scratch/wp09-final-qualification/gate-results.md` — task 2 gate results.
- `.opencode/scratch/wp09-final-qualification/mutation-results.md` — task 3 mutation results.
- `.opencode/scratch/wp09-final-qualification/regression-evidence-map.md` — task 4 evidence map.
- `docs/architecture/dependency-rules.md` — layer model, rules, exception register (E-04/E-05).
- `docs/architecture/protected-contracts.md` — 19 protected contract areas.
- `docs/architecture/CheckTest_Architecture_Roadmap_and_Execution_Plan.md` — roadmap §17 (WP-09) and §21 (status table).
- `docs/superpowers/plans/2026-12-30-wp09-final-qualification.md` — approved plan for WP-09.

---

## How to respond

Reply with one of:

- **"Approved"** — WP-09 is complete; orchestrator proceeds to task 9 bookkeeping and commit.
- **"Approved with comments"** — agree, with suggestions to consider.
- **"Not approved — need discussion"** — concerns; state what to discuss.
