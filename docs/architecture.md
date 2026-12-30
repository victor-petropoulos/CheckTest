# CheckTest Architecture

**Type:** Reference (Diátaxis). **Audience:** contributors, reviewers, and agent
consumers who need to trace the evaluation flow from CLI invocation to report.

**Baseline:** reconciled 2026-12-29 against package version 2.14.0. Code citations
below use `file + symbol` anchors rather than raw line numbers. This document maps
responsibilities and stages; it authors no new policy. Where it restates a
guarantee that lives in [docs/product-contract.md](product-contract.md), the
contract is the authority and this document is the map.

Verdict, evidence, rule, and evidence-model semantics are specified in
[docs/evaluation-model.md](evaluation-model.md). Rule-by-rule data is specified in
[docs/rules/catalog.md](rules/catalog.md). Known limitations are enumerated in
[docs/limitations.md](limitations.md).

---

## 1. Layer map

| Layer                       | Directory / entry points                                                                                                           | Responsibility                                                                                                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Composition root            | `src/cli/index.ts`, `src/cli/arguments.ts` (CLI composition root); `bin/checktest.js` (bin entry)                                  | `src/cli/index.ts` + `src/cli/arguments.ts` form the composition root per ADR-015: `main()` subcommand dispatch, exit-code mapping and `process.exitCode` (`src/cli/index.ts`); `parseArgs()` flag parsing and `--config` loading (`src/cli/arguments.ts`) |
| Composition helpers         | `src/application/composition/create-application.ts`, `create-built-in-adapters.ts`, `create-built-in-rules.ts` (same directory)    | `createApplication()` (invoked by `src/cli/index.ts`) wires built-in adapter and rule registries (`createBuiltInRuleRegistry()` registers the ten built-in rules) and `CheckApplication`; the only `src/` module importing concrete rules (WP-02)          |
| Application services        | `src/application/services/check-run.ts`, `check-application.ts`; runner wiring `src/application/composition/check-runner.ts`       | check pipeline (`CheckRunner` / `createDefaultCheckRunner()`): collect → evaluate → serialize, exit-code computation (`computeExitCode`), optional policy disposition (`evaluatePolicy`)                                                                   |
| Core models                 | `src/core/analysis.ts`, `evidence.ts`, `result.ts`, `rule.ts`                                                                      | the language-agnostic enums and interfaces: analysis envelope, normalized evidence, verdicts, rule contract                                                                                                                                                |
| Evaluation engine           | `src/core/evaluation.ts`                                                                                                           | one ordered evaluator for every rule (`evaluateRule()`, `evaluateTests()`, `decide()`); rules are DATA, not code (header comment of `src/core/evaluation.ts`)                                                                                              |
| Config                      | `src/core/config.ts`                                                                                                               | explicit-path `--config` parsing (`parseConfig()`, `loadConfig()`), per-rule threshold overrides (`applyConfigToRule()`)                                                                                                                                   |
| Adapter dispatch            | `src/adapters/registry.ts`                                                                                                         | pure 3-layer adapter resolution (`resolveAdapter()`), recorded decision                                                                                                                                                                                    |
| Adapters                    | `src/adapters/typescript/`, `src/adapters/python/`, contract `src/adapters/adapter.ts`                                             | per-language discovery, test identity, evidence collection and normalization (`collectAnalysis()`)                                                                                                                                                         |
| Rules                       | `src/rules/`, registry `src/rules/registry.ts`                                                                                     | rule definitions (`RuleMetadata` in `src/core/rule.ts`) and registry (`RuleRegistry.registerRule()`, `allRules()`, `getRule()`)                                                                                                                            |
| External-evidence providers | `src/providers/coverage.ts`, `src/providers/mutation.ts` (provider orchestration `src/application/services/evidence-providers.ts`) | parse external coverage/mutation reports into normalized evidence records (`parseMutationReport()` etc.); parse-only                                                                                                                                       |
| Reporters                   | `src/reporters/json.ts`, `sarif.ts`, `html.ts`, `markdown.ts`, `common.ts`, `shared.ts`                                            | serialize the result model into JSON / SARIF / HTML / Markdown views (`toJson()`, `toSarifRuns()`); never re-evaluate verdicts                                                                                                                             |
| Baselines                   | `src/baseline/` (`cli.ts`, `compare.ts`, `storage.ts`, `validate.ts`)                                                              | `baseline` subcommand handling (`runBaseline()` in `src/baseline/cli.ts`), storage, validation and comparison (`BASELINE_FORMAT_VERSION` in `src/baseline/types.ts`); contract in [docs/baseline-contract.md](baseline-contract.md)                        |
| Generated-docs tooling      | `scripts/gen-rule-catalog.ts`, `scripts/check-doc-links.ts`                                                                        | rule-catalog generation (CI drift check), documentation link validation                                                                                                                                                                                    |

The core is language-agnostic by construction: `src/core/evaluation.ts` imports
core enums and shapes plus `src/core/rule.ts` (module imports of
`src/core/evaluation.ts`), never `typescript` and never an adapter.

---

## 2. Evaluation lifecycle

Conceptual flow, mapped to the implementation (module header comment of
`src/cli/index.ts` summarizes the check runtime as **collect → evaluate → serialize**,
driven by `CheckRunner` in `src/application/services/check-run.ts`):

```text
Test Discovery → Test Identification → Evidence Collection → Evidence Normalization
→ Rule Applicability → Rule Evaluation → Verdict and Explanation
→ Diagnostics and Analysis Status → Reporting
```

At the service seam, `CheckApplication.execute()` in
`src/application/services/check-application.ts` runs `collectAnalysis()` then
`evaluateRule()` + `evaluateTests()`; `CheckRunner` in
`src/application/services/check-run.ts` wraps collection, external-evidence
attachment, rule evaluation, policy evaluation (`evaluatePolicy()` in
`src/policy/evaluate.ts`, only when `config.policy` is set), `serializeReport()`
and exit-code computation (`computeExitCode()`), and `main()` in `src/cli/index.ts`
writes `result.report` to stdout.

The engine's internal order is fixed and documented in the header comment of
`src/core/evaluation.ts` and enforced by `decide()` in that file:
`0 FAILED abort → 1 UNKNOWN type → 2 applicability → 3 UNSUPPORTED analysis →
4 rule completeness → 5 availability → 6 conflicts → 7 numeric threshold`. Each
step short-circuits; the order cannot drift between rules because no rule ships
its own evaluator (rules may declare a `RuleLocalDecisionHook` in `src/core/rule.ts`, invoked at
step 7 by `thresholdOrHookFinding()` in `src/core/evaluation.ts` after shared guards).

### Stage-by-stage

| #   | Stage                           | Responsibility                                                                                                                                                                                                                                            | Inputs                                                                                               | Outputs                                                                                                                                                                                                                                                                                                                         | Error conditions                                                                                                                                                                                                                                                                                                                                                                                             | Incomplete conditions                                                                                                                                                                                                                                                                                | Implementation                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Entry / invocation              | parse args, pick command (`check` default/leading, `doctor`, `explain`, `plan`, `baseline`, `mutation-sandbox`, `--version`)                                                                                                                              | argv                                                                                                 | parsed options (`Options`) or usage error (exit 1)                                                                                                                                                                                                                                                                              | unknown flag, missing argument → `UsageError` → exit 1                                                                                                                                                                                                                                                                                                                                                       | —                                                                                                                                                                                                                                                                                                    | `main()` in `src/cli/index.ts`; `parseArgs()` in `src/cli/arguments.ts`; entry sets `process.exitCode` in `src/cli/index.ts` (`process.exitCode = main(...)`, not `process.exit()` — piped stdout)                                                                                                                                                                             |
| 2   | Configuration                   | load `--config <path>` (explicit path only; no implicit discovery; config values do not come from environment variables — `CHECKTEST_LOG_DIR` read by `resolveLogRoot()` in `src/runlog.ts` only chooses the run-log directory), apply per-rule overrides | config file path, flags                                                                              | `CheckTestConfig` applied to rules                                                                                                                                                                                                                                                                                              | usage error on malformed config → exit 1                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                                                                                                                                                                                                                    | `parseConfig()` and `loadConfig()` in `src/core/config.ts`; `--config` branch of `parseArgs()` and `finalizeOptions()` in `src/cli/arguments.ts`; `applyConfigToRule()` in `src/core/config.ts`                                                                                                                                                                                |
| 3   | Adapter selection               | resolve the active adapter deterministically                                                                                                                                                                                                              | file path, `--adapter` flag, filesystem manifest state                                               | `{ adapterId, decidedBy }`; no match → `decidedBy: 'unsupported'` with stated reason, never a guess                                                                                                                                                                                                                             | unregistered `--adapter` id falls through to structural layers (flag branch of `resolveAdapter()` in `src/adapters/registry.ts`); CLI `check` throws `UnsupportedDispatchError` → exit 2 no-verdict bucket                                                                                                                                                                                                   | multi-candidate manifest or extension → inconclusive → fall through (manifest and extension branches of `resolveAdapter()` in `src/adapters/registry.ts`)                                                                                                                                            | `resolveAdapter()` in `src/adapters/registry.ts` (pure: injected `fsState`, no clock/randomness); called by `resolveAnalysisAdapter()` in `src/application/services/check-run.ts` and `CheckApplication.collectAnalysis()` in `src/application/services/check-application.ts`                                                                                                  |
| 4   | Test discovery + identification | find test declarations in the single `--test` file; one test = one `it`/`test` declaration in source order                                                                                                                                                | source file, declared `--type`                                                                       | `TestIdentity` per declaration: `<file>#<declaration>@<line>:<index>`, deterministic, per-analysis, NOT edit-stable                                                                                                                                                                                                             | no recognized declarations → `tests: []` → zero evaluations → exit-2 no-verdict bucket (not an analysis failure: `analysisStatus` stays `SUCCESS` — `computeExitCode()` rationale in `src/application/services/check-run.ts` and ADR-029)                                                                                                                                                                    | modifier declarations (`each`/`skip`/`only`) detected but not analyzed ([docs/supported-syntax.md](supported-syntax.md) § Test Declarations (F)); `TestScopeResult.declaration_gap` names why a declaration was not fully scanned (`src/core/analysis.ts`)                                           | adapter `collectAnalysis()` collectors `src/adapters/typescript/collector.ts`, `src/adapters/python/collector.ts`; `TestIdentity` and `TestScopeResult` in `src/core/analysis.ts`                                                                                                                                                                                              |
| 5   | Evidence collection             | produce evidence records from source (static analysis, test file never executed) and consume supplied external reports                                                                                                                                    | analyzed source; `--coverage-report`, `--coverage-map`, `--per-test-run`, `--mutation-report` inputs | `EvidenceRecord`s: file-level in `AnalysisOutput.evidence`, per-declaration in `TestScopeResult.evidence`; the mutation provider ALSO emits sibling file-level records `uncovered_critical` + `coverage_range` next to `mutation_score`, from the same per-file `mutants[]` (`siblingRecords()` in `src/providers/mutation.ts`) | missing/malformed external report → explicit `UNKNOWN` record with reason — never a zero, never a crash (`parseMutationReport()` in `src/providers/mutation.ts`); no parse substrate at all (Python: native tree-sitter AND `python3` fallback both absent) → `PythonParseFailure('unsupported', …)` caught in `collectAnalysis()` and mapped by `unsupportedParser()` in `src/adapters/python/collector.ts` | unrecognized construct → `PARTIAL` coverage + `UNKNOWN` availability; `@given` property-based cases handled by `decoratedWithGiven()` and `computeCasesForTest()` in `src/adapters/python/collector.ts`                                                                                              | adapter `collectAnalysis()` (internal, `assertion_count` via `EVIDENCE_ASSERTION_COUNT`), `parseCoverageReport()`/`applyCoverageReport()` in `src/providers/coverage.ts`, `applyMutationReport()` in `src/providers/mutation.ts`; provider attachment orchestration in `src/application/services/evidence-providers.ts` and `src/application/services/check-run.ts`            |
| 6   | Evidence normalization          | map framework-specific findings into the closed evidence-type vocabulary                                                                                                                                                                                  | raw collector/provider findings                                                                      | normalized `EvidenceRecord` with type, value, availability, provenance, source, coverage status, evidence strength                                                                                                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                            | collection status `COMPLETE/PARTIAL/UNAVAILABLE` records what the scan established                                                                                                                                                                                                                   | all in `src/core/evidence.ts`: `Provenance`, `Availability`, `EVIDENCE_TYPES` closed set, `EvidenceStrength`, `CollectionStatus`, `EvidenceRecord`, built via `makeEvidenceRecord()`                                                                                                                                                                                           |
| 7   | Rule selection + applicability  | select registered rules (drafts excluded unless named via `--rule`); decide applicability per concrete test type                                                                                                                                          | `RuleMetadata.applies_to`, per-scope `TestType`                                                      | applicability decision → N/A, or continue                                                                                                                                                                                                                                                                                       | `--rule` naming an unregistered rule → `UsageError` from `validateNamedRules()` in `src/application/services/check-run.ts` (caught by `main()` in `src/cli/index.ts`, exit 1) plus early `baseRule === undefined` guard in `main()`                                                                                                                                                                          | UNKNOWN test type is NOT applicability: it yields INDETERMINATE (step 1 of `decide()` in `src/core/evaluation.ts`)                                                                                                                                                                                   | engine steps 1-2 in `decide()` (`src/core/evaluation.ts`); rule selection `expandAllRules()` / `parseArgs()` in `src/cli/arguments.ts`; built-in registration `createBuiltInRuleRegistry()` in `src/application/composition/create-built-in-rules.ts`; `RuleRegistry.allRules()`/`getRule()` in `src/rules/registry.ts`; `RuleStatus` and `RuleMetadata` in `src/core/rule.ts` |
| 8   | Rule evaluation                 | apply the rule's numeric threshold to normalized evidence after centralized guards                                                                                                                                                                        | evidence records, `RuleEvaluation` thresholds, evidence policies                                     | `RuleFinding` per rule per subject: `rule_id`, `result`, `reason` (required field — no silent verdicts, `RuleFinding` in `src/core/result.ts`), `evidence` list                                                                                                                                                                 | analysis `FAILED` → step-0 abort → NO verdict at all (`decide()` returns null in `src/core/evaluation.ts` → `EvaluationStatus.FAILED` via `evaluateRule()`)                                                                                                                                                                                                                                                  | evidence below `minimum_evidence_completeness`, not `KNOWN`, or in conflict → INDETERMINATE or the rule's declared policy (`decide()` steps 4-6 in `src/core/evaluation.ts`); asymmetric coverage guard: FAIL requires COMPLETE (`requiresCompleteForNegativeVerdict()` in `src/core/evaluation.ts`) | `evaluateRule()`, `evaluateTests()`, `decide()` in `src/core/evaluation.ts`                                                                                                                                                                                                                                                                                                    |
| 9   | Result aggregation              | assemble per-test scopes into one report envelope; `summary` counts verdicts across scopes                                                                                                                                                                | per-scope `TestEvaluation`s                                                                          | JSON envelope (`REPORT_SCHEMA_VERSION` = `'0.6'`), SARIF 2.1.0, HTML/Markdown view, or CLI output                                                                                                                                                                                                                               | a supplied empty `tests: []` is a decided fact (zero evaluations); only an ABSENT `tests` field triggers the subject-level fallback — the two are never collapsed (ABSENT-vs-EMPTY branch of `evaluateTests()` in `src/core/evaluation.ts` and comment on `AnalysisOutput.tests` in `src/core/analysis.ts`)                                                                                                  | analysis conditions (UNSUPPORTED / FAILED / INCOMPLETE) ride the envelope separately from verdicts                                                                                                                                                                                                   | `CheckRunner` and `serializeJsonEnvelope()` in `src/application/services/check-run.ts` (`runAnalysis` was decomposed into these units); envelope `AnalysisOutput` in `src/core/analysis.ts`                                                                                                                                                                                    |
| 10  | Reporting                       | serialize the result model — presentation only                                                                                                                                                                                                            | evaluated results, evidence maps, diagnostics                                                        | JSON report on stdout (default), `--format sarif` SARIF, or `--format html` / `markdown` views                                                                                                                                                                                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                            | reporters must not re-evaluate, alter verdicts, invent evidence, or hide analysis limitations (§4 below)                                                                                                                                                                                             | `serializeReport()` in `src/application/services/check-run.ts`; `toJson()` and `REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`; `toSarif()`/`toSarifRuns()` and `SARIF_VERSION` in `src/reporters/sarif.ts`; `toHtml()` in `src/reporters/html.ts` and `toMarkdown()` in `src/reporters/markdown.ts`                                                                        |
| 11  | Exit-code handling              | map analysis outcome to a process code, independent of any single verdict                                                                                                                                                                                 | scope statuses                                                                                       | base code: `0` ≥1 scope EVALUATED (a FAIL verdict still exits 0); `2` no scope reached a verdict (single no-verdict bucket, including unsupported dispatch); `1` usage error/crash. When `config.policy` is configured, `evaluatePolicy()` supplies the policy exit code                                                        | —                                                                                                                                                                                                                                                                                                                                                                                                            | base exit code is not a verdict: gating CI on FAIL requires an explicit policy above this layer                                                                                                                                                                                                      | `computeExitCode()` and base-vs-policy exit selection in `src/application/services/check-run.ts`; `evaluatePolicy()` in `src/policy/evaluate.ts`; `main()` return/exit handling in `src/cli/index.ts`; ADR-019, ADR-029                                                                                                                                                        |

Pipeline boundary: adapters and providers NORMALIZE; the evaluators consume only normalized
`EvidenceRecord`s (one map per scope, keyed by evidence type) and never adapter internals —
`src/core/evaluation.ts` holds the ordered evaluator and the core imports no adapter. Sibling
records follow the same rule: they are separate normalized records in the file-level evidence
map, so a consumer thresholds them by type like any other record.

---

## 3. Adapter responsibility specification

Adapter contract: `src/adapters/adapter.ts` (ADR-033 per-language adapter modules;
ADR-034 layered dispatch).

An adapter SHOULD (all enforced by shipped code paths):

1. Discover supported tests in one file and identify each test declaration with a
   deterministic identity (`TestIdentity` in `src/core/analysis.ts`).
2. Extract framework-specific constructs and normalize them into the closed
   evidence-type vocabulary (`EVIDENCE_TYPES` in `src/core/evidence.ts`).
3. Collect or consume supported evidence; external reports enter via the CLI
   options and providers, not via adapter guessing.
4. Preserve source locations on records (`EvidenceLocation` in
   `src/core/evidence.ts`; SARIF `physicalLocation()` in `src/reporters/sarif.ts`).
5. Associate evidence with individual tests where the evidence actually supports
   it — attribution is structural: per-declaration records in
   `TestScopeResult.evidence`, file-level aggregates in `AnalysisOutput.evidence`
   (attribution comment on `EvidenceRecord` in `src/core/evidence.ts` and field
   docs of `AnalysisOutput` in `src/core/analysis.ts`).
6. Report unsupported constructs as explicit records/status, never as a silent
   zero (`AdapterCapabilities.frameworks` allowlist in `src/adapters/adapter.ts`;
   Python `UNSUPPORTED` substrate handling via `PythonParseFailure` and
   `unsupportedParser()` in `src/adapters/python/collector.ts`).
7. Report incomplete collection (`CollectionStatus` `PARTIAL`/`UNAVAILABLE` in
   `src/core/evidence.ts`).
8. Provide diagnostics carried into the report envelope (`AnalysisOutput.capabilities`
   and `CapabilityStatus` in `src/core/analysis.ts`).

An adapter MUST NOT independently determine rule verdicts. Verified against this
baseline: verdict production (`RuleFinding` construction) lives in
`src/core/evaluation.ts` and the rule-local decision hooks (`RuleLocalDecisionHook`
in `src/core/rule.ts`) it invokes via `localDecisionHookFor()`; the
providers are declared PARSE-ONLY and never fabricate a score
(header comment of `src/providers/mutation.ts`); adapter collectors emit
`EvidenceRecord`s only. Dispatch itself never invents an adapter: an unmatched
file resolves `{ adapterId: null, decidedBy: 'unsupported', reason: 'no adapter matched' }`
(final return of `resolveAdapter()` in `src/adapters/registry.ts`).

Core owns shared rule evaluation: one ordered evaluator for every rule
(header comment of `src/core/evaluation.ts`), so precedence cannot drift between rules.

---

## 4. Reporting responsibility specification

Reporting is a representation of evaluation results. Reporters serialize the
upstream result model (`EvaluationResult` / `TestEvaluation` in
`src/core/result.ts`) and must not:

- re-evaluate rules,
- alter verdicts,
- invent evidence,
- hide analysis limitations,
- introduce conflicting interpretations between formats.

How this holds in the implementation:

- JSON: `toJson()` in `src/reporters/json.ts` is serialization only; the envelope keeps
  `analysisStatus`, `evaluationStatus` and `completeness` top-level and separate from
  `ruleResults` ([docs/product-contract.md](product-contract.md) §3, §5.3); every finding carries its
  `reason` (`RuleFinding.reason` in `src/core/result.ts`). Wire version
  `REPORT_SCHEMA_VERSION` (`'0.6'` in `src/reporters/json.ts`), additive-only changes.
- SARIF: version 2.1.0 (`SARIF_VERSION` in `src/reporters/sarif.ts`); the SARIF `level` is
  derived from the rule RESULT via `SARIF_LEVEL_BY_RESULT` in `src/reporters/sarif.ts`:
  FAIL→`warning`, INDETERMINATE→`note`, PASS/N-A→`none`. UNSUPPORTED/FAILED analyses
  surface as diagnostics, not as invented findings ([docs/limitations.md](limitations.md)
  §17 SARIF output, as cited by [docs/product-contract.md](product-contract.md) §5.4).
- CLI summary and exit codes are covered by the exit-code contract
  ([docs/product-contract.md](product-contract.md) §6): exit 0 ≠ PASS.

The report formats render the same underlying evaluation facts; presentation may
differ in detail but must not contradict the result model. The report shape
itself is owned by [docs/product-contract.md](product-contract.md) and the authoritative [reporting-contract document](reporting-contract.md); this document does not restate the schema.

---

## 5. Current versus intended

- **Current:** two adapters shipped (TypeScript: jest/vitest/mocha/bun; Python:
  pytest/unittest), ten registered rules (`createBuiltInRuleRegistry()` in
  `src/application/composition/create-built-in-rules.ts` registers ten rules and
  `RuleRegistry.allRules()` in `src/rules/registry.ts` returns them), one analysis scope
  (`EVIDENCE_SCOPE_TEST_BODY` = `'test-body'` in `src/core/evidence.ts`),
  single-file `--test` input. There is no repo-wide scan mode and no per-test
  selection beyond the single file.
- **Expectation-gap resolution status:** the expectation-gap clusters
  are resolved expectation-side — conformance sidecars
  pin adapter behavior, and the language-keyed `expectedEnvelopeByLanguage` /
  `expectedEvidenceByLanguage` branches record per-language actuals (harness
  adoption landed: the harness reads these branches, deep-merged over the shared
  blocks). Adapter-side scope was C-1 (canonical `unsupported-form`
  constant published verbatim) + C-2 (ordinary per-test `line_coverage` copy
  removed). 168 conformance tests green (144 + 24 harness-adoption suite); no `schemaVersion` change (ADR-042).
- **Intended (architectural objective, not a shipped capability):**
  language-agnostic core with per-language adapter modules (ADR-033) so new
  languages extend via adapters without touching the engine. Language
  agnosticism is a design constraint the code already honors (core imports no
  adapter — module imports of `src/core/evaluation.ts`) — it is not a claim that
  every language is supported today.
