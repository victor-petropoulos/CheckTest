# ADR-049: Advisory flaky-signal ingestion from external Jest `--json` reports (wire 0.5 → 0.6)

- Status: accepted
- Date: 2026-12-11
- Decision maker: Victor Petropoulos (owner: "Approve plan", 2026-12-11 decision cards incl. council synthesis)
- Amends: none — ADR-035 disposition: inapplicable (see below)
- Relates to: ADR-047 (v2.0.0 contract freeze; §Consequences line 36 — the 0.6 envelope-field condition this ADR discharges), ADR-042 (0.5 additive-only lineage), ADR-048 (present-only advisory-record pattern precedent), ADR-045 (per-declaration attribution Tier-1 freshness-gate analog)

## Context

Producer-report ingestion for a flaky-signal question was deferred (D3 deferral) from the earlier scoping. Determination (2026-12-11 scoping cards, recorded `t0-planner-notes.md` §Owner rulings, verbatim):

1. Producer: "Jest-first descriptive"
2. Definition: "Within-report disagreement"
3. Evidence model: "Advisory field first"
4. UX: "Coverage-style flags + gate"
5. Positioning: "Advisory only"
6. Identity: "Title join + INDET duplicates"

Scoping resolved to Option B: CheckTest ingests an external Jest `--json` report (user-supplied producer output; jest is not a CheckTest dependency), Jest-first.

**A-verdict (planner T1, verified on installed jest 29.7.0 source + live `--json` runs):** default `--json` assertionResults carry `invocations` and `retryReasons`; jest-circus stop-on-pass (retries run only while failing, `jest-circus/build/run.js`) makes `status === 'passed' && invocations > 1` ⇒ at least one earlier invocation failed — i.e. the within-report disagreement. `retryReasons[]` is populated only with the `logErrorsBeforeRetry` opt-in (enrichment, not load-bearing); retries themselves are opt-in via in-file `jest.retryTimes(n)` only (CLI `--retryTimes`/`--retries`/config `retries` ineffective in jest 29.7.0). No `testResultsProcessor` fork required — default-JSON ingestion.

**Council verdict (plan §Council, 2026-12-11):** PROCEED as planned (3 Proceed / 2 Stop; peer confidence MEDIUM), with three guardrails: (1) ADR-049 prices external-consumer 0.5→0.6 migration explicitly; (2) derivation documented as stop-on-pass inference, Jest-29.7-verified shape only, unknown shape → INDETERMINATE; (3) same-revision title-join only, D8 instability disclosed in ADR limitations.

Per ADR-047 §Consequences ("Adding an envelope field WOULD require a wire bump to schemaVersion 0.6 plus a new owner ADR"), an advisory per-declaration field ships at 0.6 under this ADR.

## Decision

1. **Advisory per-declaration flaky-signal field.** The check report may carry an OPTIONAL, present-only advisory flaky-signal record on the per-declaration evidence structure (`testResults[].evidence`; the evidence-record `$defs` accepts unknown keys — `additionalProperties: true`, ADR-048 additive pattern). The field is **advisory only** (owner ruling 5): it never gates `evaluationStatus`, never changes exit codes, never feeds rule verdicts; UX is coverage-style flags + gate (owner ruling 4).
2. **Derivation (stop-on-pass inference, documented as such — council guardrail 2).** Provider seam `applyJestReport(analysis, reportPath, opts)` in `src/providers/jest.ts`, mirroring `applyCoverageReport` (`src/providers/coverage.ts`): parse-only, degrades to UNKNOWN/INDETERMINATE, never fabricates, never zeroes, never crashes. Within-report disagreement is DERIVED, not measured: `status === 'passed' && invocations > 1` ⇒ earlier failed attempt (stop-on-pass ⇒ a test would not re-run after a pass). `retryReasons[]` is enrichment-only when present. Precedent freshness gate: `--jest-source-revision` vs analyzed revision, mirroring the coverage provider's revision gate; mismatch → UNKNOWN (no stale signal).
3. **Identity — title join, same-revision only (council guardrail 3; owner ruling 6).** Join key is (normalized file path, assertion title) against `TestIdentity` (`src/core/analysis.ts`). Duplicate titles (>1 declaration with the same title in a file) → INDETERMINATE — the join is ambiguous. See "D8 instability disclosure" below.
4. **Wire bump 0.5 → 0.6, all emitters consistent.** `REPORT_SCHEMA_VERSION` (`src/reporters/json.ts`) → `'0.6'`; BOTH schema consts in `schemas/checktest-report.schema.json` (top-level `schemaVersion` const AND the no-verdict `"check"` envelope const) → `"0.6"`; the sandbox emitter `src/sandbox/cli.ts` (`kind: 'mutation-sandbox'` JSON, hardcoded `schemaVersion: '0.5'`) is **bumped to `'0.6'` with the wire — decision: single-version consistency, no separate-kind carve-out** (a coexisting 0.5/0.6 emitter pair would be version drift; the mutation-sandbox payload is additive under the same stability policy).
5. **ADR-035 disposition: inapplicable.** The advisory field does NOT extend the closed `EVIDENCE_TYPES` vocabulary (`EVIDENCE_TYPES` in `src/core/evidence.ts`): it is a per-declaration advisory record under the existing evidence-record structure (`additionalProperties: true`), not a new `EvidenceType` member. No member is added, removed, renamed or reshaped; the engine stays type-blind (no `switch` on `EvidenceType`, ADR-035 consequence-2 discipline). ADR-035's amendment gate ("no new member without an ADR naming it") is not triggered. If a future consumer wants to GATE a verdict on flaky-signal, that is a separate ADR-035 amendment admitting a new `EvidenceType` — out of scope here (ruling 5).
6. **Consumer-migration pricing (council guardrail 1).** 0.6 is additive-only over 0.5: nothing removed, renamed or reshaped; the flaky-signal record is present-only (absent when no `--jest-report` is supplied). Consequence: **consumers pinning 0.5 must accept 0.6** — parsers that check `schemaVersion` first extend their accepted set to 0.6 and ignore unknown keys (ADR-042 compat-note contract: "parsers reading only known keys continue to work"). 0.5 parsers that ignore unknown keys keep working unchanged on 0.6 payloads. No per-version parser is required; no 0.5 payload shape changes.
7. **Supported-shape statement (council guardrail 2; critic C4).** The ingested Jest `--json` shape is verified on **jest 29.7.0 only** (the installed version at verification time; jest is not a CheckTest dependency — reports are user-supplied). Verified fields: per-assertionResult `status`, `invocations`, `retryReasons` (conditional on `logErrorsBeforeRetry`), `title`, `location`. **Unknown-shape or other-major (e.g. jest 30+) reports → advisory INDETERMINATE**: the provider validates field shape before derivation and degrades (never crash, never fabricate, never zero); jest-30+ retry/JSON semantics are unassessed and out of the supported shape.

## D8 instability disclosure (council guardrail 3)

- **Same-revision only.** The join is meaningful only when `--jest-source-revision` matches the analyzed revision; the freshness gate (decision 2) forces UNKNOWN on mismatch. Cross-revision joins are NOT supported (ruling 2: within-report disagreement).
- **Duplicates → INDET.** (file, title) is not a unique declaration identity: `it.each` row titles and repeated titles collide; such declarations are INDETERMINATE, never guessed.
- **Line IDs are unstable.** Declaration line numbers (`TestIdentity.line`, the `@<line>` component of the id) drift on source edits; jest `location` is equally line-based. The join therefore rests on (path, title) within one revision only — consumers must not persist or join flaky-signal records across revisions by line id.

## Alternatives considered

- **Playwright-first / runner-agnostic ingestion** — rejected: no Playwright adapter recognition exists; owner ruling 1 scopes Jest-first; runner-agnostic ingestion needs per-runner shape verification (unsupported-shape → INDET would dominate).
- **Verdict-affecting flaky gate** — rejected per owner ruling 5 ("Advisory only"): an advisory field never gates verdicts or exit codes; a hard flaky gate would be a separate `EvidenceType` admission (ADR-035 gate).
- **Cross-report window (multi-run aggregation)** — rejected: no cross-revision disagreement criteria are adopted; ruling 2 fixes the definition to within-report disagreement (single supplied report).
- **Keep 0.5, additive field only** — rejected per ADR-047:36: any envelope-field addition at the 0.6 point requires the 0.6 wire bump plus a new owner ADR; owner ruling adopted the bump (this ADR is that ADR).

## Consequences

- **T3 (this unit, docs/const only):** ADR-049 + 0.5→0.6 on `REPORT_SCHEMA_VERSION` (`src/reporters/json.ts`), both schema consts (`schemas/checktest-report.schema.json` top-level + no-verdict `"check"` envelope), sandbox emitter (`src/sandbox/cli.ts`), and docs refresh. No behavior change yet: the const IS emitted output, so intermediate test red on hardcoded `'0.5'` literals is expected within this unit; full green only after T4 literal updates + T5 provider.
- **Golden inventory (recount 2026-12-11, `grep -rln '"schemaVersion": "0.5"' tests/` = 10 files):**
  - **7 wire-relevant, owned by T4 (edited to 0.6):** `tests/reporters/fixtures/{case-24,case-25,case-26,k15-fail}.json` + `tests/reporters/contract-fixtures/{deprecated-rule,legacy-subject-level,mutation-file-level}.json` — schema-validated goldens (contract-schema + byte-exact json tests).
  - **3 python-slice (EDITED to 0.6, schemaVersion line only):** `tests/fixtures/ct-int-001/python-slice-{click,packaging,pytest}/report.json` — sole consumer is the byte-for-byte golden test (`python-slice-corpus.test.ts` "golden report matches byte-for-byte", CLI stdout vs `report.json`) — a 0.5 golden fails byte-identity post-bump, so the single `"schemaVersion"` line moved with the wire; the manifest sha256 pins (`raw_json_sha256` / `raw_lcov_sha256`) cover the raw coverage inputs, NOT these `report.json` files, so no pin breaks on the line edit (corpus "raw artifacts integrity (sha256)" green post-edit, 2026-12-11 T4).
  - **ct-int-001 expected set:** 15 `tests/fixtures/conformance/fixtures/CF-*/CF-*.expected.json` sidecars carry `"schemaVersionExpectation": "0.5"` — inert (zero TS consumers; `schemaVersionExpectation` has no reader), stale-descriptive post-0.6; optional future hygiene, no task (plan F9).
- **Test literals (T4):** 9 test files / 18 hardcoded `'0.5'` assertions updated to `'0.6'` (or `REPORT_SCHEMA_VERSION` const import where already referenced): `tests/cli.test.ts`, `tests/cli-coverage.test.ts`, `tests/core/evidence.test.ts`, `tests/cli-multi-rule.test.ts`, `tests/integration/python-slice-corpus.test.ts`, `tests/integration/e2e-scenarios.test.ts`, `tests/cli-runlog.test.ts`, `tests/reporters/contract-schema.test.ts`, `tests/cli-mutation-sandbox.test.ts`.
- **Docs (T3, refreshed 0.5→0.6 current-version blocks):** `README.md`, `docs/CHECKTEST_SPEC_v0.3.md`, `docs/architecture.md`, `docs/adapter-capability-matrix.md`, `docs/adapter-conformance.md` (per-file enumeration in `t3-documenter-notes.md`). **Flagged, outside T3 file scope:** `docs/product-contract.md` §3 and `docs/reporting-contract.md` still carry current-version 0.5 claims.
- **Provenance (T5, plan F2):** `writeProvenanceIfRequested` (`src/cli.ts`) records `jestReportPath` / `jestSourceRevision` present-only.

## Rollback

Revert the three const sites (`REPORT_SCHEMA_VERSION`, both schema consts, sandbox emitter) to `'0.5'`/`"0.5"`; the advisory field is present-only with zero engine consumption, so dropping it reshapes nothing. No 0.5 consumer is affected — 0.6 added keys only (ADR-042 compat-note lineage).
