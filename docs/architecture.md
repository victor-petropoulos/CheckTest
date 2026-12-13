# CheckTest Architecture

**Type:** Reference (Diátaxis). **Audience:** contributors, reviewers, and agent
consumers who need to trace the evaluation flow from CLI invocation to report.

**Baseline:** historical audit at v1.15.0 (`checktest-cli@1.15.0`) (re-audited line-by-line on 2026-11-20 at HEAD `1fef191`). Current product baseline: v1.15.3 / HEAD `0387d73` (2026-11-26); file:line citations below were audited at the historical baseline and may drift at current HEAD — verify before relying. This document maps
responsibilities and stages; it authors no new policy. Where it restates a
guarantee that lives in docs/product-contract.md, the
contract is the authority and this document is the map.

Verdict, evidence, rule, and evidence-model semantics are specified in
[docs/evaluation-model.md](evaluation-model.md). Rule-by-rule data is specified in
[docs/rules/catalog.md](rules/catalog.md). Known limitations are enumerated in
[docs/limitations.md](limitations.md).

---

## 1. Layer map

| Layer                       | Directory                                                                              | Responsibility                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| CLI entry + composition     | `src/cli.ts`, `bin/checktest.js`                                                       | argument parsing, adapter dispatch call, rule registration, scope aggregation, exit-code mapping — the sole composition point (ADR-015) |
| Core models                 | `src/core/analysis.ts`, `evidence.ts`, `result.ts`, `rule.ts`                          | the language-agnostic enums and interfaces: analysis envelope, normalized evidence, verdicts, rule contract                             |
| Evaluation engine           | `src/core/evaluation.ts`                                                               | one ordered evaluator for every rule; rules are DATA, not code (`src/core/evaluation.ts:4`)                                             |
| Config                      | `src/core/config.ts`                                                                   | explicit-path `--config` parsing, per-rule threshold overrides                                                                          |
| Adapter dispatch            | `src/adapters/registry.ts`                                                             | pure 3-layer adapter resolution, recorded decision                                                                                      |
| Adapters                    | `src/adapters/typescript/`, `src/adapters/python/`, contract `src/adapters/adapter.ts` | per-language discovery, test identity, evidence collection and normalization                                                            |
| Rules                       | `src/rules/`, registry `src/rules/registry.ts`                                         | rule definitions (`RuleMetadata`) and registry validation                                                                               |
| External-evidence providers | `src/providers/coverage.ts`, `src/providers/mutation.ts`                               | parse external coverage/mutation reports into normalized evidence records; parse-only                                                   |
| Reporters                   | `src/reporters/json.ts`, `sarif.ts`, `common.ts`                                       | serialize the result model into JSON / SARIF; never evaluate                                                                            |
| Generated-docs tooling      | `scripts/gen-rule-catalog.ts`, `scripts/check-doc-links.ts`                            | rule-catalog generation (CI drift check), documentation link validation                                                                 |

The core is language-agnostic by construction: `src/core/evaluation.ts` imports
enums and shapes only, never `typescript` and never an adapter
(`src/core/evaluation.ts:43-44`).

---

## 2. Evaluation lifecycle

Conceptual flow (initiative WP1 §1.2), mapped to the implementation:

```text
Test Discovery → Test Identification → Evidence Collection → Evidence Normalization
→ Rule Applicability → Rule Evaluation → Verdict and Explanation
→ Diagnostics and Analysis Status → Reporting
```

The engine's internal order is fixed and documented at `src/core/evaluation.ts:8-15`:
`0 FAILED abort → 1 UNKNOWN type → 2 applicability → 3 UNSUPPORTED analysis →
4 rule completeness → 5 availability → 6 conflicts → 7 numeric threshold`. Each
step short-circuits; the order cannot drift between rules because no rule ships
its own evaluator.

### Stage-by-stage

| #   | Stage                           | Responsibility                                                                                                                                                                                       | Inputs                                                                                               | Outputs                                                                                                                                                                                                                                                                                                   | Error conditions                                                                                                                                                                                                                                                                                                                                                                                      | Incomplete conditions                                                                                                                                                                                                       | Implementation                                                                                                                                                                                   |
| --- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Entry / invocation              | parse args, pick command (`check` / `doctor` / `explain` / `--version`)                                                                                                                              | argv                                                                                                 | parsed options or usage error (exit 1)                                                                                                                                                                                                                                                                    | unknown flag, missing argument → exit 1                                                                                                                                                                                                                                                                                                                                                               | —                                                                                                                                                                                                                           | `main()` in `src/cli.ts`; entry sets `process.exitCode` in `src/cli.ts` (`main()`, not `process.exit()` — piped stdout)                                                                          |
| 2   | Configuration                   | load `--config <path>` (explicit path only; no implicit discovery; no environment-variable inputs — verified 2026-11-20: `rg -n "process\.env" src/` → no matches, exit 1), apply per-rule overrides | config file path, flags                                                                              | `CheckTestConfig` applied to rules                                                                                                                                                                                                                                                                        | usage error on malformed config → exit 1                                                                                                                                                                                                                                                                                                                                                              | —                                                                                                                                                                                                                           | `src/core/config.ts:38` `parseConfig`, `:197` `loadConfig`; `src/cli.ts:211`, `:365`                                                                                                             |
| 3   | Adapter selection               | resolve the active adapter deterministically                                                                                                                                                         | file path, `--adapter` flag, filesystem manifest state                                               | `{ adapterId, decidedBy }`; no match → `decidedBy: 'unsupported'` with stated reason, never a guess                                                                                                                                                                                                       | unregistered `--adapter` id falls through to structural layers (`src/adapters/registry.ts:88-93`)                                                                                                                                                                                                                                                                                                     | multi-candidate manifest or extension → inconclusive → fall through (`registry.ts:99-113`)                                                                                                                                  | `src/adapters/registry.ts:81-116` `resolveAdapter` (pure: injected `fsState`, no clock/randomness, `registry.ts:10`); called at `src/cli.ts:733`                                                 |
| 4   | Test discovery + identification | find test declarations in the single `--test` file; one test = one `it`/`test` declaration in source order                                                                                           | source file, declared `--type`                                                                       | `TestIdentity` per declaration: `<file>#<declaration>@<line>:<index>`, deterministic, per-analysis, NOT edit-stable                                                                                                                                                                                       | no recognized declarations → `tests: []` → zero evaluations → exit-2 no-verdict bucket (not an analysis failure: `analysisStatus` stays `SUCCESS`, `src/cli.ts:851-853` and ADR-029)                                                                                                                                                                                                                  | modifier declarations (`each`/`skip`/`only`) detected but not analyzed (`docs/supported-syntax.md:190-198`); `declaration_gap` names why a declaration was not fully scanned (`src/core/analysis.ts:106`)                   | adapter collectors `src/adapters/typescript/collector.ts`, `src/adapters/python/collector.ts`; `TestIdentity` `src/core/analysis.ts:73-95`; `TestScopeResult` `src/core/analysis.ts:100-110`     |
| 5   | Evidence collection             | produce evidence records from source (static analysis, test file never executed) and consume supplied external reports                                                                               | analyzed source; `--coverage-report`, `--coverage-map`, `--per-test-run`, `--mutation-report` inputs | `EvidenceRecord`s: file-level in `AnalysisOutput.evidence`, per-declaration in `TestScopeResult.evidence`; the mutation provider ALSO emits sibling file-level records `uncovered_critical` + `coverage_range` next to `mutation_score`, from the same per-file `mutants[]` (`src/providers/mutation.ts`) | missing/malformed external report → explicit `UNKNOWN` record with reason — never a zero, never a crash (`src/providers/mutation.ts:10-11`); no parse substrate at all (Python: native tree-sitter AND `python3` fallback both absent) → `UNSUPPORTED` (`src/adapters/python/collector.ts:878` raise `PythonParseFailure('unsupported', …)`, mapped at `:1027` → `unsupportedParser` summary `:1124`) | unrecognized construct → `PARTIAL` coverage + `UNKNOWN` availability; `@given` property-based counts stay `PARTIAL`/`INCOMPLETE` (`src/adapters/python/collector.ts:732`, `:1090`)                                          | adapters (internal, `assertion_count`), `src/providers/coverage.ts`, `src/providers/mutation.ts` (external)                                                                                      |
| 6   | Evidence normalization          | map framework-specific findings into the closed evidence-type vocabulary                                                                                                                             | raw collector/provider findings                                                                      | normalized `EvidenceRecord` with type, value, availability, provenance, source, coverage status, evidence strength                                                                                                                                                                                        | —                                                                                                                                                                                                                                                                                                                                                                                                     | collection status `COMPLETE/PARTIAL/UNAVAILABLE` records what the scan established                                                                                                                                          | `src/core/evidence.ts`: `Provenance` `:26-30`, `Availability` `:33-37`, `EVIDENCE_TYPES` closed set `:47-53`, `EvidenceStrength` `:85-92`, `CollectionStatus` `:95-99`, `EvidenceRecord` `:131`+ |
| 7   | Rule selection + applicability  | select registered rules (drafts excluded unless named via `--rule`); decide applicability per concrete test type                                                                                     | `RuleMetadata.applies_to`, per-scope `TestType`                                                      | applicability decision → N/A, or continue                                                                                                                                                                                                                                                                 | `--rule` naming an unregistered rule → exit 1 (`src/cli.ts:202-204` `UsageError`, caught `:634-636`; defensive guard `:641-646`)                                                                                                                                                                                                                                                                      | UNKNOWN test type is NOT applicability: it yields INDETERMINATE (`src/core/evaluation.ts:329-334`)                                                                                                                          | engine steps 1-2 (`src/core/evaluation.ts` `decide`); registration `src/cli.ts:637-641`; lifecycle `src/core/rule.ts:39-76`                                                                      |
| 8   | Rule evaluation                 | apply the rule's numeric threshold to normalized evidence after centralized guards                                                                                                                   | evidence records, `RuleEvaluation` thresholds, evidence policies                                     | `RuleFinding` per rule per subject: `rule_id`, `result`, `reason` (always present — no silent verdicts, `src/core/result.ts:77` comment, `RuleFinding` `:78`), evidence list                                                                                                                              | analysis `FAILED` → step-0 abort → NO verdict at all (null → `EvaluationStatus.FAILED`, `src/core/evaluation.ts:320-326`, mapping `:247`)                                                                                                                                                                                                                                                             | evidence below `minimum_evidence_completeness`, not `KNOWN`, or in conflict → INDETERMINATE or the rule's declared policy (`evaluation.ts:8-15`); asymmetric coverage guard: FAIL requires COMPLETE (`evaluation.ts:29-36`) | `src/core/evaluation.ts`: `evaluateRule` `:240`, `evaluateTests` `:273`, `decide` steps 0-7                                                                                                      |
| 9   | Result aggregation              | assemble per-test scopes into one report envelope; `summary` counts verdicts across scopes                                                                                                           | per-scope `TestEvaluation`s                                                                          | JSON envelope (`schemaVersion 0.6`), SARIF 2.1.0, or CLI output                                                                                                                                                                                                                                           | a supplied empty `tests: []` is a decided fact (zero evaluations); only an ABSENT `tests` field triggers the subject-level fallback — the two are never collapsed (`src/core/evaluation.ts:260-269`), and the ABSENT-vs-EMPTY comment at `:255-266` is its rationale                                                                                                                                  | analysis conditions (UNSUPPORTED / FAILED / INCOMPLETE) ride the envelope separately from verdicts                                                                                                                          | `src/cli.ts:719` `runAnalysis`; envelope `src/core/analysis.ts:112-138`                                                                                                                          |
| 10  | Reporting                       | serialize the result model — presentation only                                                                                                                                                       | evaluated results, evidence maps, diagnostics                                                        | JSON report on stdout (`--format sarif` for SARIF)                                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                                                                                                                                                                                                     | reporters must not re-evaluate, alter verdicts, invent evidence, or hide analysis limitations (§4 below)                                                                                                                    | `src/reporters/json.ts:274` `toJson` (`REPORT_SCHEMA_VERSION` `:51`), `src/reporters/sarif.ts:205` `toSarif` (`SARIF_VERSION` `:55`)                                                             |
| 11  | Exit-code handling              | map analysis outcome to a process code, independent of any verdict                                                                                                                                   | scope statuses                                                                                       | `0` ≥1 scope EVALUATED (a FAIL verdict still exits 0); `2` no scope reached a verdict (single no-verdict bucket); `1` usage error/crash                                                                                                                                                                   | —                                                                                                                                                                                                                                                                                                                                                                                                     | exit code is not a verdict: gating CI on it is policy above this layer                                                                                                                                                      | mapping at `main() exit-code contract in src/cli.ts`; provider options assembly `src/cli.ts`; ADR-019, ADR-029                                                                                   |

Pipeline boundary: adapters and providers NORMALIZE; the evaluators consume only normalized
`EvidenceRecord`s (one map per scope, keyed by evidence type) and never adapter internals —
`src/core/evaluation.ts` holds the ordered evaluator and the core imports no adapter. Sibling
records follow the same rule: they are separate normalized records in the file-level evidence
map, so a consumer thresholds them by type like any other record (Phase 4 Unit 1).

---

## 3. Adapter responsibility specification

Adapter contract: `src/adapters/adapter.ts` (ADR-033 per-language adapter modules;
ADR-034 layered dispatch).

An adapter SHOULD (all enforced by shipped code paths):

1. Discover supported tests in one file and identify each test declaration with a
   deterministic identity (`src/core/analysis.ts:73-95`).
2. Extract framework-specific constructs and normalize them into the closed
   evidence-type vocabulary (`src/core/evidence.ts:47-53`).
3. Collect or consume supported evidence; external reports enter via the CLI
   options and providers, not via adapter guessing.
4. Preserve source locations on records (`EvidenceLocation`,
   `src/core/evidence.ts:109-113`; SARIF physicalLocation
   `src/reporters/sarif.ts:86-92`).
5. Associate evidence with individual tests where the evidence actually supports
   it — attribution is structural: per-declaration records in
   `TestScopeResult.evidence`, file-level aggregates in `AnalysisOutput.evidence`
   (`src/core/evidence.ts` attribution comment; `src/core/analysis.ts:100-112`).
6. Report unsupported constructs as explicit records/status, never as a silent
   zero (`src/adapters/adapter.ts:64-69` framework allowlist; Python substrate
   `UNSUPPORTED` `src/adapters/python/collector.ts:878`).
7. Report incomplete collection (`CollectionStatus.PARTIAL/UNAVAILABLE`).
8. Provide diagnostics carried into the report envelope (`capabilities`,
   `src/core/analysis.ts:67-71`, `:112-138`).

An adapter MUST NOT independently determine rule verdicts. Verified against this
baseline: verdict production (`RuleFinding` construction) exists only in
`src/core/evaluation.ts` and the rule-local decision hooks it invokes; the
providers are declared PARSE-ONLY and never fabricate a score
(`src/providers/mutation.ts:5-7`); adapter collectors emit `EvidenceRecord`s only.
Dispatch itself never invents an adapter: an unmatched file resolves
`{ adapterId: null, decidedBy: 'unsupported', reason: 'no adapter matched' }`
(`src/adapters/registry.ts:115-116`).

Core owns shared rule evaluation: one ordered evaluator for every rule
(`src/core/evaluation.ts:2-6`), so precedence cannot drift between rules.

---

## 4. Reporting responsibility specification

Reporting is a representation of evaluation results. Reporters serialize the
upstream result model (`EvaluationResult` / `TestEvaluation`,
`src/core/result.ts:44-76`) and must not:

- re-evaluate rules,
- alter verdicts,
- invent evidence,
- hide analysis limitations,
- introduce conflicting interpretations between formats.

How this holds in the implementation:

- JSON: `toJson` is serialization only; the envelope keeps `analysisStatus`,
  `evaluationStatus` and `completeness` top-level and separate from
  `ruleResults` (`docs/product-contract.md` §3, §5.3); every finding carries its
  `reason` (`src/core/result.ts:77` comment, `RuleFinding.reason` `:81`). Wire version
  `REPORT_SCHEMA_VERSION = '0.6'`, additive-only changes (`src/reporters/json.ts:43-52`,
  key emitted `:412`).
- SARIF: version 2.1.0 (`src/reporters/sarif.ts:55-58`); the SARIF `level` is
  derived from the rule RESULT, never from severity or analysis status:
  FAIL→`warning`, INDETERMINATE→`note`, PASS/N-A→`none`
  (`src/reporters/sarif.ts:79-84`). UNSUPPORTED/FAILED analyses surface as
  diagnostics, not as invented findings (`docs/limitations.md` §SARIF section,
  §286-316 as cited by `docs/product-contract.md` §5.4).
- CLI summary and exit codes are covered by the exit-code contract
  (`docs/product-contract.md` §6): exit 0 ≠ PASS.

The two formats render the same underlying evaluation facts; presentation may
differ in detail but must not contradict the result model. The report shape
itself is owned by docs/product-contract.md (and, from
WP4 onward, by the authoritative reporting contract documents the initiative
adds); this document does not restate the schema.

---

## 5. Current versus intended

- **Current:** two adapters shipped (TypeScript: jest/vitest/mocha/bun; Python:
  pytest/unittest), six registered rules, one analysis scope (`test-body`),
  single-file `--test` input. There is no repo-wide scan mode and no per-test
  selection beyond the single file (WP0 gap 5; verification tracked to WP3).
- **WP-C resolution status (2026-11-21):** the 22 WP6 expectation-gap clusters
  are resolved expectation-side per the owner ruling (WP11 plan ## Decisions #12;
  `jev/record/post-v1151-cluster-rulings-2026-11-21.md`) — conformance sidecars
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
  adapter, `src/core/evaluation.ts:43-44`) — it is not a claim that every
  language is supported today.
