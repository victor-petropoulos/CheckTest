# CheckTest Evaluation Model

**Type:** Reference (Diátaxis). **Audience:** contributors, reviewers, and agent
consumers who need one citable statement of what CheckTest evaluates, what its
verdicts mean, and what its evidence model guarantees.

**Baseline:** historical audit at v1.15.0 (`checktest-cli@1.15.0`) (verified 2026-11-20 at HEAD `1fef191`). Current product baseline: v1.15.3 / HEAD `0387d73` (2026-11-26); file:line citations below were audited at the historical baseline and may drift at current HEAD — verify before relying.

This document is the WP1 product-model definition. It authors no new policy: the
authoritative verdict semantics, outcome meanings, and evidence guarantees live in
docs/product-contract.md §4-§5, and this document points to
them and consolidates them — it deliberately does **not** restate their citations
as a second source (initiative WP1 §1.3: "Do not create a second competing verdict
system"). The stage→component map of the same model is in
[docs/architecture.md](architecture.md). Domain vocabulary is defined in
CONTEXT.md.

---

## 1. Product definition (what CheckTest evaluates)

CheckTest is a deterministic, evidence-based evaluation tool for automated
software tests. It evaluates an individual test, statically, against explicit and
configurable rules, and reports findings supported by collected evidence. It never
executes the test it analyzes.

| Concept                           | What it means in this product                                                                                                                                                                             | Implementation anchor                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Individual test                   | One `it`/`test` declaration (TypeScript) or test function/method (Python) in the single `--test` file, identified as `<file>#<declaration>@<line>:<index>` — deterministic, per-analysis, NOT edit-stable | `src/core/analysis.ts:73-95` (`TestIdentity`)                                          |
| Rule                              | Data, not code: `RuleMetadata` declaring applicability, required evidence, thresholds, and policies; no rule ships its own evaluator, so precedence cannot drift between rules                            | `src/core/rule.ts:138-225`; `src/core/evaluation.ts:4`                                 |
| Evidence                          | A normalized `EvidenceRecord`: type, value, availability, provenance, source, scope, coverage status — the only input a verdict may rest on                                                               | `src/core/evidence.ts:131`+; type vocabulary closed at `:47-53`                        |
| Normalization                     | Framework-specific findings are mapped into the closed evidence-type vocabulary by adapters and providers; the core evaluates only normalized evidence                                                    | `src/core/evidence.ts:47-53`; core imports no adapter (`src/core/evaluation.ts:43-44`) |
| Applicability                     | A mismatch between the rule's declared `applies_to` and the concrete declared `TestType` → N/A; a UNKNOWN test type is NOT a mismatch → INDETERMINATE                                                     | `src/core/evaluation.ts` step 2 (header `:10`), step 1 (`:9`)                          |
| Verdict generation                | One ordered evaluator, steps 0-7, guards before thresholds                                                                                                                                                | `src/core/evaluation.ts:8-15`                                                          |
| Diagnostics                       | Adapter capabilities and analysis status ride the envelope separately from verdicts                                                                                                                       | `src/core/analysis.ts:67-71`, `:112-138`                                               |
| What CheckTest does NOT determine | See §7 non-goals: application correctness, functional coverage completeness, defect detection, whether a developer must change a test, universal quality scores                                           | —                                                                                      |

Determinism of inputs — no clock, no timestamps, no environment reads, no git
revision — is contractual; see `docs/product-contract.md` §1 and its SPEC anchors.
The declared test type comes from `--type` and is never guessed
(`src/adapters/adapter.ts:90-95` "Never inferred by the adapter").

---

## 2. Verdict semantics (primary rule verdicts)

The authoritative definitions, each with its implementation citation, are
`docs/product-contract.md` §5.1 (PASS/FAIL/INDETERMINATE/N-A) and §5.2
(EVALUATED/FAILED). Summary, not a competing definition:

| Verdict (`RuleResult`, `src/core/result.ts:17-24`) | Meaning (authority: product-contract §5.1)                                                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASS`                                             | Sufficient evidence was evaluated and the configured rule condition was satisfied (threshold met on evidence that passed the completeness/availability guards).                                                                        |
| `FAIL`                                             | Sufficient evidence was evaluated and the configured rule condition was not satisfied; FAIL requires COMPLETE coverage — a sub-threshold count from an incomplete scan is a floor, not a measurement (`src/core/evaluation.ts:29-36`). |
| `INDETERMINATE`                                    | The rule applies, but the available evidence is insufficient, incomplete, or ambiguous — a conclusive PASS or FAIL is prevented.                                                                                                       |
| `N/A`                                              | The rule does not apply to the test being evaluated — a mismatch between two concrete test types.                                                                                                                                      |

Analysis conditions are **not** verdicts and are represented by separate model
dimensions:

| Analysis condition                                                | Where it lives in the actual model                                                                                                                                                                                                    | Reporting representation                                                                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNSUPPORTED`                                                     | `AnalysisStatus.UNSUPPORTED` (`src/core/analysis.ts:11`, member `:14-15`); engine step 3 converts it into an INDETERMINATE _rule result_ (`src/core/evaluation.ts:11`) while the envelope keeps the analysis status                   | Top-level envelope fields, never an invented finding (`docs/product-contract.md` §5.3, §5.4; SARIF diagnostics: `docs/limitations.md:286-316`)        |
| `FAILED` (aborted analysis)                                       | `AnalysisStatus.FAILED` → step-0 abort → null decision → `EvaluationStatus.FAILED`, `ruleResults` empty — **no verdict at all** (`src/core/evaluation.ts:320-326`, mapping `:247`; `src/core/result.ts:30` "FAILED is not a verdict") | Envelope `evaluationStatus: 'FAILED'` + exit 2 (`main() exit-code contract in src/cli.ts`); never a synthetic verdict (`docs/product-contract.md` §3) |
| `INCOMPLETE` (analysis could not complete for the declared scope) | `Completeness.INCOMPLETE` (`src/core/analysis.ts:20`, `:20-25`), orthogonal to analysis status and to evidence collection status                                                                                                      | Envelope `completeness`, separate from verdicts (`docs/product-contract.md` §5.3)                                                                     |

Every outcome dimension is distinct and never collapsed: rule verdict,
evaluation status, analysis status, completeness (`src/core/result.ts:2-5`,
`src/core/analysis.ts:4-7`, `docs/product-contract.md` §5).

**CT-DEMO-001 note (WP0 gap 10).** `src/rules/ct-demo-001.ts` exists and exports
`CT_DEMO_001` (`:17`) but is registered nowhere in `src/` — the six registered
rules are `src/cli.ts:970-975` (observed 2026-12-12; CT-INT-001, CT-INT-003, CT-INT-004, CT-COV-001,
CT-MUT-001, CT-FRESH-001). The unregistered demo rule is the engine's N/A-path witness
(fixture `case-14-not-applicable`); it stays unregistered per owner decision
(`docs/decisions.md`, A2). This is the model working as specified, not a gap.

---

## 3. Applicability versus evidence availability

Rule applicability (does the rule concern this kind of test?) and evidence
availability (could the collector decide the value?) are independent dimensions:

| Situation                                                                                                          | Model path                                                                                                                                            | Outcome                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rule does not concern this concrete test type                                                                      | Engine step 2 (`src/core/evaluation.ts:347-354`)                                                                                                      | `N/A` verdict — unreachable for registered rules: `registerRule` rejects declared/derived `applies_to` mismatch after `validateRule()` (`src/rules/registry.ts:176-201`) |
| Test type UNKNOWN — applicability itself undecidable                                                               | Engine step 1 (`src/core/evaluation.ts:337-344`)                                                                                                      | `INDETERMINATE`, never `N/A`                                                                                                                                             |
| Rule applies; required evidence missing, UNKNOWN, below the rule's `minimum_evidence_completeness`, or in conflict | Engine steps 4-6 (`src/core/evaluation.ts:12-14`) → the rule's `unknown_evidence_policy` / `conflicting_evidence_policy` (`src/core/rule.ts:169-170`) | `INDETERMINATE` (or the rule's declared policy) — never a favorable result                                                                                               |
| Adapter cannot parse the construct at all                                                                          | `AnalysisStatus.UNSUPPORTED` (e.g. Python no-substrate path, `src/adapters/python/collector.ts:878`)                                                  | Envelope reports the condition; engine step 3 yields `INDETERMINATE`, never a zero                                                                                       |
| Required analysis step failed                                                                                      | `AnalysisStatus.FAILED` → step 0 (`src/core/evaluation.ts:8`)                                                                                         | NO verdict at all; `EvaluationStatus.FAILED`                                                                                                                             |

Declared/validated `applies_to` contract: each rule declares `applies_to` on its
`RuleMetadata` (`src/core/rule.ts:144`), and the engine compares the declared test
type against it (`src/core/evaluation.ts:337-354`). `registerRule` rejects any declared/derived mismatch after the `validateRule()` structural pass (`src/rules/registry.ts:176-201`), so the allowed set is category-derived at
registration:

| Category          | Allowed concrete types                      |
| ----------------- | ------------------------------------------- |
| integrity         | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| coverage          | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| mutation          | UNIT, COMPONENT                             |
| unknown / default | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |

Shipped reality today: integrity and coverage rules declare all five concrete types
(CT-INT-001 `src/rules/ct-int-001.ts:59`, CT-INT-003 `:35`, CT-INT-004 `:43`,
CT-COV-001 `src/rules/ct-cov-001.ts:21`); CT-MUT-001 declares `UNIT` + `COMPONENT`
only (`src/rules/ct-mut-001.ts:37`), so an INTEGRATION/CONTRACT/E2E invocation of
CT-MUT-001 evaluates N/A while UNIT/COMPONENT evaluate normally.

The distinction is structural: applicability compares declared types
(`RuleMetadata.applies_to`, `src/core/rule.ts:144`), while availability is a
property of a single evidence record (`Availability`, `src/core/evidence.ts:33-37`)
and of the scan (`CollectionStatus`, `:95-99`). They must never be treated as
equivalent (`docs/product-contract.md` §5).

---

## 4. Rule model

The shipped rule contract is `RuleMetadata` (`src/core/rule.ts:138-225`). Against
initiative §1.5's candidate fields:

| Initiative field      | Required?                                      | Where it lives                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stable rule ID        | required                                       | `id` `:139`                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Name                  | required                                       | `name` `:140`                                                                                                                                                                                                                                                                                                                                                                                                               |
| Description           | required                                       | `description` `:141`                                                                                                                                                                                                                                                                                                                                                                                                        |
| Category              | required                                       | `category` `:142`                                                                                                                                                                                                                                                                                                                                                                                                           |
| Applicability         | required                                       | `applies_to` `:144`                                                                                                                                                                                                                                                                                                                                                                                                         |
| Evidence requirements | required                                       | `required_evidence` `:145`, per-type semantics `evidence_completeness` `:155`, `analysis_scope` `:156`, `minimum_evidence_completeness` `:168`                                                                                                                                                                                                                                                                              |
| Evaluation logic      | required                                       | the shared engine (`src/core/evaluation.ts`); optional rule-local hook `local_decision` `:178`                                                                                                                                                                                                                                                                                                                              |
| Thresholds            | required for threshold rules                   | `evaluation: RuleEvaluation` `:171` (`pass_at_least` `:100`, `fail_at_most` `:102`, higher-is-better); honesty marker `thresholds_inert` `:224` for hook-only rules                                                                                                                                                                                                                                                         |
| Configuration         | supported                                      | per-rule config overrides applied at `src/cli.ts` (config seam `src/core/config.ts`); config can change thresholds/severity/enabled, never evidence semantics                                                                                                                                                                                                                                                               |
| Result explanation    | required                                       | `reason` on every `RuleFinding`, "no silent verdicts" (`src/core/result.ts:77` comment, `RuleFinding` `:78`)                                                                                                                                                                                                                                                                                                                |
| Severity or priority  | severity required, priority absent             | `severity: 'error' \| 'warning' \| 'info'` `:181`; no priority field exists and severity never drives verdicts or exit codes (`docs/limitations.md:441`)                                                                                                                                                                                                                                                                    |
| Remediation guidance  | **not a field**                                | Guidance rides `rationale` `:214` / `limitations` `:216` / `docsUrl` `:218` and the rule catalog; a dedicated remediation field was rejected as unnecessary metadata (initiative §1.5 "Do not add unnecessary metadata"; decision recorded in the WP1 checkpoint)                                                                                                                                                           |
| Known limitations     | documented per rule                            | `limitations` `:216` plus `docs/limitations.md` and `docs/rules/catalog.md`                                                                                                                                                                                                                                                                                                                                                 |
| Rule version          | required at registration, optional in the type | `version?: string` (`RuleMetadata.version` in `src/core/rule.ts`), scheme `MAJOR.MINOR` (`'1.0'` for every shipped rule). `validateRule` rejects a missing/empty/malformed value (`guardIdentity`, `src/rules/registry.ts`), so every registered rule carries one. Bump trigger: a change to the rule's REPORT-IMPACT (report-visible behaviour for the same id); a refactor whose report bytes are identical does not bump |     |

Rule lifecycle (`active` / `draft` / `deprecated`) and what each status means
operationally are the `statusBehavior` contract at `src/core/rule.ts:39-76`:
drafts are excluded from a default run unless explicitly named via `--rule`;
deprecated rules run by default and carry `deprecatedSince`.

---

## 5. Evidence model

The normalized record is `EvidenceRecord` (`src/core/evidence.ts:131`+), built
only through the single construction seam `makeEvidenceRecord`
(`src/core/evidence.ts:280` `makeEvidenceRecord`). Field-by-field against initiative §1.6:

| Initiative property                       | Model realization                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evidence identity                         | `type` (`:133`) — id from the closed `EVIDENCE_TYPES` vocabulary (`:47-53`); per-record identity is structural: which scope's evidence map holds it                                                                                                                                                                                                                                                                                                                                                                           |
| Evidence type                             | closed set: `assertion_count`, `line_coverage`, `mutation_score`, `uncovered_critical`, `coverage_range`, `unestablished_assertion` (`EVIDENCE_TYPES` in `src/core/evidence.ts`); no type exists that a producer may invent. `uncovered_critical` and `coverage_range` are SIBLING file-level records emitted by the mutation provider next to `mutation_score` (Phase 4 Unit 1, backlog #2), derived from the same per-file `mutants[]`: a `NoCoverage` mutant count and the merged inclusive line ranges of covered mutants |
| Value                                     | `value: unknown` (`:134-135`); a record that produced no value serializes `value: null` rather than vanishing (`src/reporters/json.ts:81-83`, cited by `docs/product-contract.md` §3)                                                                                                                                                                                                                                                                                                                                         |
| Source                                    | `source` = collector/provider id (`:138`); external records add `provider`, `provider_version`, `source_revision` (`:192-198`)                                                                                                                                                                                                                                                                                                                                                                                                |
| Scope                                     | `scope` (`:161`) — the analysis scope scanned (`test-body`), explicitly NOT the record's subject (comment `:142-160`)                                                                                                                                                                                                                                                                                                                                                                                                         |
| Location                                  | `location?: EvidenceLocation` (`:169`; interface `:109-113`: file/line/column)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Attribution                               | **structural, not a field** (`:151-160`): file-level aggregates in `AnalysisOutput.evidence`, per-declaration records in `TestScopeResult.evidence` (`src/core/analysis.ts:100-112`); the engine reads exactly one evidence map per scope, so a sibling declaration's evidence has no path to a verdict                                                                                                                                                                                                                       |
| Collection status                         | `coverage: EvidenceCoverage` with `CollectionStatus` `COMPLETE/PARTIAL/UNAVAILABLE` (`:95-99`, `:101`+)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Timestamp / freshness                     | **deliberately absent**: `collector_version` is a constant string, no timestamps (`:139-140`); external freshness is expressed via `source_revision`, not a clock — timestamps would break byte stability (`docs/product-contract.md` §1, §3)                                                                                                                                                                                                                                                                                 |
| Confidence / completeness characteristics | three orthogonal dimensions, never subjective scores: `Availability` `KNOWN/UNKNOWN/NOT_APPLICABLE` (`:33-37`), `Provenance` `DIRECT/DERIVED/EXTERNAL` (`:26-30`, names the source, not certainty), `EvidenceStrength` `SYNTAX_OBSERVED/EXECUTION_ESTABLISHED/UNSUPPORTED` (`:85-92`)                                                                                                                                                                                                                                         |

The model preserves the six distinctions initiative §1.6 requires; each has a
distinct representation:

| Distinction                                     | Representation                                                                                                                                                                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No evidence collected (scan ran, found none)    | `value: 0` (or empty per-declaration record) with `availability: KNOWN`, `coverage: COMPLETE` — a decided fact, can support FAIL                                                                                                                     |
| Evidence collected with value zero              | same as above: zero is a measurement only when the scan completed (`src/core/evaluation.ts:29-36` guard)                                                                                                                                             |
| Evidence unavailable                            | `availability: UNKNOWN` + `reason` required (`:167-168`); rule policy decides INDETERMINATE — never a favorable default                                                                                                                              |
| Evidence unsupported                            | `EvidenceStrength.UNSUPPORTED` record / `AnalysisStatus.UNSUPPORTED` envelope — explicit condition, never a zero (`src/adapters/adapter.ts:64-69`)                                                                                                   |
| Evidence incomplete                             | `coverage: PARTIAL` / `Completeness.INCOMPLETE`; FAIL is blocked on PARTIAL counts (asymmetric guard, `src/core/evaluation.ts:29-36`)                                                                                                                |
| Evidence not attributable to an individual test | file-level records stay in `AnalysisOutput.evidence` and are presented as file-level; mutation evidence is FILE-LEVEL ONLY by contract (`src/providers/mutation.ts:13-16`, roadmap:1086 "Do not assume file-level evidence is test-level evidence.") |

No subjective confidence score exists in the model, and none may be introduced as
a substitute for missing evidence (initiative §1.6).

---

## 6. Individual-test centrality

The primary unit of evaluation is the individual test declaration: `evaluateTests`
produces one entry per `analysis.tests[]` declaration in source order
(`src/core/evaluation.ts:273`+), and each scope runs the same ordered guards —
evidence is never laundered across declarations. Aggregation (`summary`,
`ruleResults`) counts verdicts across scopes but preserves the per-scope results
(`docs/product-contract.md` §3). A supplied empty `tests: []` and an absent
`tests` field are different states and are never collapsed
(`src/core/evaluation.ts:255-266`). Suite- or file-level metrics (mutation score,
file-level aggregates) are reported as what they are and are never presented as
individual-test measurements unless the evidence actually supports that
attribution (`src/providers/mutation.ts:13-16`).

---

## 7. Product non-goals

CheckTest does not:

- Determine whether an application is correct.
- Determine whether a test provides complete functional coverage.
- Guarantee that a test detects every relevant defect.
- Decide that a developer must change a test — a `FAIL` means a configured rule
  condition was not satisfied on sufficient evidence; whether that matters, and
  what to do, is the developer's or reviewer's judgment (`docs/product-contract.md` §6: exit 0 ≠ PASS; severity does not drive exit codes, `docs/limitations.md:441`).
- Replace code review or engineering judgment.
- Produce a universal test-quality score — `summary` counts verdicts but no
  aggregate score exists, and none may conceal individual findings, applicability,
  missing evidence, or unsupported capabilities (`docs/product-contract.md` §3).
- Treat every test smell as an automatic defect.
- Infer favorable results from missing evidence — every missing/unsupported/
  incomplete path produces an explicit condition, never a zero or a PASS.
- Use an LLM to decide a deterministic rule verdict — the engine is deterministic
  code (`src/core/evaluation.ts:4`, `src/core/evaluation.ts:267`).
- Serve as a mandatory universal merge gate — exit codes describe analysis
  outcomes, not enforcement policy; CI gating is policy above this layer
  (`src/cli.ts:19-22` as cited by `docs/product-contract.md` §6).

These are product boundaries at this baseline, not roadmap ambitions; the
initiative (WP8) layers workflow dispositions above them without changing what
any verdict means.

## 8. Execution evidence semantics (EA-3)

Roadmap §5 EA-3: duration, retries, failures, skips/disabled, timeouts,
counts, environment, run identity, filtered/partial runs. CheckTest never
executes tests (no clock/timestamps/environment reads — contractual,
docs/product-contract.md §1), so runtime evidence is not collectible by design.

| Field                                                    | Class                     | Basis (file+symbol)                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| failures, counts, filtered/partial runs                  | collected                 | `src/reporters/json.ts` `summarize()` verdict buckets (`total`/`pass`/`fail`/`indeterminate`/`not_applicable`) plus the dual-meaning `failed` counter (FAIL verdicts + aborted scopes, `docs/reporting-contract.md` §4.7); `Completeness.INCOMPLETE` present-only (`src/core/analysis.ts`); single `--test` file scope (§4.7) |
| run identity                                             | collectable-not-collected | `AnalysisSubject` id/name/file + `--source-revision`; no stable run-id                                                                                                                                                                                                                                                        |
| duration, retries, skips/disabled, timeouts, environment | not collectible           | no clock/timestamps/execution/environment reads; no test-level skip/disable/timeout tracking                                                                                                                                                                                                                                  |

**Distinctness.** skipped/disabled/timed-out/not-discovered/not-executed are
not distinguished: verdicts are PASS/FAIL/INDETERMINATE/N/A; aborted scopes
(`evaluationStatus: FAILED`) sit in `summary.failed` only, no verdict bucket
(`docs/reporting-contract.md` §4.7). `Completeness` has no `PARTIAL` (the `PARTIAL`
members in `analysis.ts`/`evidence.ts` are `CapabilityStatus`/`CollectionStatus`
levels, not completeness states); `INCOMPLETE` covers partial. 'Not executed' is
not a status CheckTest reports — `EvaluationStatus` is {EVALUATED, FAILED}
(`src/core/result.ts`); non-execution is the design baseline of a static
analyzer, so it needs no bucket, but it must not be conflated with
skipped/disabled/timed-out, which are execution states CheckTest never observes.

**Attempts distinct.** retries/attempts = spec-only vocabulary; no enum/wire
change (additive-only, schema 0.5).

**Partial-runs rule.** scope must disclose, never appear complete. Today:
completeness present-only (never fabricated); single-file `--test` scope;
`--rule <id>` IS a repeatable filter (`src/cli.ts` usage: 'rule to evaluate
(repeatable; default …)') — filtered runs disclose scope because `ruleResults`
carries only the selected rule(s); no silently-complete case found with
evidence.

**Field decision table.** (a) collected fields adequate — failures, counts,
filtered/partial runs need no record. run identity → proposed record
`jev/record/checktest-p2-ea3-field-run-identity-2026-11-27.md` (additive run-id,
not created). (c) exclusion records not created:
`checktest-p2-ea3-field-{duration,retries,skips-disabled,timeouts,environment}-2026-11-27.md`.
