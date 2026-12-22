# CheckTest Product Contract (Baseline)

Reference document. It aggregates the **existing** baseline contract; it authors no new
policy. Every claim cites a file:line that was read. Where a source contradicts a summary
elsewhere, the source wins and the discrepancy is recorded in [Source drift](#source-drift).

Diátaxis quadrant: reference (information-oriented). Audience: contributors, reviewers and
agent consumers needing one citable statement of what CheckTest guarantees.

---

## 1. Deterministic inputs

The determinism contract is stated in `docs/CHECKTEST_SPEC_v0.3.md:244-250`:

- No clock, no timestamps, no environment reads (`docs/CHECKTEST_SPEC_v0.3.md:246`).
- Key order equals literal construction order in `toJson()` (`docs/CHECKTEST_SPEC_v0.3.md:247`).
- Per-test keys (`testResults`, `summary`) append LAST; the subject-level envelope serializes
  byte-identically to v0.2 (`docs/CHECKTEST_SPEC_v0.3.md:248`).
- `ruleResults` is the single authoritative flattening; no file-level aggregate is emitted
  beside it (`docs/CHECKTEST_SPEC_v0.3.md:249`).
- `RuleFinding.test_id` appears only for per-test scope; the subject-level synthetic envelope
  keeps the four-key finding (`docs/CHECKTEST_SPEC_v0.3.md:250`).

The reporter restates the same mechanical guarantee: it never evaluates, reads a file or
decides anything (`src/reporters/json.ts:4-8`); it is serialization only. "Determinism (plan
§1, D9): no clock, no timestamps, no environment reads" — key order is literal construction
order and `JSON.stringify` preserves creation order for non-numeric keys, so identical input
serializes byte-identically (`src/reporters/json.ts:26-29`). Test identity is deterministic —
`<file>#<declaration>@<line>:<index>`, no clock or randomness (`src/core/analysis.ts:76-79`).
`evaluateTests` is likewise deterministic: no counters, no clock, no reordering
(`src/core/evaluation.ts:267`).

No git revision, environment variable, wall-clock value or filesystem metadata is an input to
report bytes under this baseline (`docs/CHECKTEST_SPEC_v0.3.md:246`, `src/reporters/json.ts:26-29`).
The declared test type comes from `--type` and is never guessed from the file
(`src/cli.ts:27-28`).

---

## 2. Supported analysis scope

Source of truth: `docs/supported-syntax.md` (spec pointer at
`docs/CHECKTEST_SPEC_v0.3.md:292-294`).

- **Frameworks (TypeScript).** Jest and Vitest supported. Runtime imports from `jest`, the 12
  `@jest/*` runtime subpaths, and `vitest`/`vitest/*` count; bare-global `vi.<name>(...)`
  is a Vitest signal; type-only imports prove nothing (`docs/supported-syntax.md:9-22`).
  No runtime framework evidence and no bare-global shape → `UNKNOWN_FRAMEWORK` → `UNSUPPORTED`;
  bare globals take a DERIVED fallback; two framework signals → `MIXED_FRAMEWORK` →
  `UNSUPPORTED` (`docs/supported-syntax.md:22`).
- **Assertion forms.** 11 recognized Jest forms, the verbatim elements of
  `SUPPORTED_ASSERTION_FORMS` (`docs/supported-syntax.md:28-46`); two supertest forms on
  non-expect chains (`docs/supported-syntax.md:46`). Unrecognized matchers and
  `assert`/`chai`/`should` namespaces are recorded as unsupported, not silently promoted
  (`docs/supported-syntax.md:53-59`, `docs/limitations.md:79-83`).
- **Executability (A7).** Only a straight-line test-body assertion is counted; assertions after
  `return`/`throw`, inside nested blocks, inside callbacks, or in unfully-supported
  declaration forms are unestablished — availability `UNKNOWN` (`docs/supported-syntax.md:63-78`).
  Recognition completeness is separate from executability (`:76`). Straight-line is a
  syntactic shape test, not dataflow (`docs/supported-syntax.md:122-124`).
- **Declared scope.** Milestone-1 analyzes only bodies of `it`/`test` calls in the single file
  passed to `--test`. Cross-file helper resolution and runtime execution are out of scope;
  `each`/`skip`/`only` bodies are detected but not analyzed (`docs/supported-syntax.md:190-198`).
- **Python.** pytest and unittest supported, statically collected, file never executed
  (`docs/supported-syntax.md:200-204`).
- **Known gaps** are enumerated in `docs/limitations.md:7-578` (sections 1-27): no control-flow
  analysis (`:7-18`), no cross-file helper resolution (`:22-30`), no runtime I/O (`:34-38`),
  non-literal computed matchers → partial coverage (§5); string-literal-resolvable computed matchers resolve since P3-22 (`classifyForm` in `src/adapters/typescript/support.ts`), modifier declarations (`:69-75`),
  no cross-test flow (`:95-106`), no per-test framework detection (`:110-119`),
  unestablishable declarations never FAIL (`:123-139`), pending/no-tests (`:413-421`),
  Python adapter details (`:453-469`).

"Supported" is a declared boundary, not a promise of certainty: an unsupported construct
yields an explicit `UNSUPPORTED`/`UNKNOWN`/`INDETERMINATE` path, never a fabricated zero
(`docs/limitations.md:50`, `docs/limitations.md:133`).

---

## 3. Report stability

- **Wire version.** `REPORT_SCHEMA_VERSION = '0.6'` (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`). Version 0.5
  adds OPTIONAL `adapter`/`decidedBy` envelope fields; additive only, nothing removed or
  renamed; consumers check `schemaVersion` first (`src/reporters/json.ts:41-50`). The constant
  is emitted as the envelope key `schemaVersion` (`src/reporters/json.ts:412`).
- **Bump policy.** Bumped only when report shape changes meaningfully, never per run
  (`docs/CHECKTEST_SPEC_v0.3.md:304-308`); never with a timestamp (`src/reporters/json.ts:45-46`).
- **Byte stability.** Same input → same bytes: no clock/timestamp/env reads and literal key
  order (`docs/CHECKTEST_SPEC_v0.3.md:246-247`, `src/reporters/json.ts:26-29`). Optional fields
  append after fixed fields so key order is identical regardless of which optionals appear
  (`src/reporters/json.ts:95-97`, `src/reporters/json.ts:409-411`). A record that produced no
  value serializes `value: null` rather than vanishing, so field sets never depend on what
  the collector knew (`src/reporters/json.ts:81-83`).
- **Envelope shape.** `analysisStatus`, `evaluationStatus` and `completeness` stay top-level
  and separate from `ruleResults`; an aborted evaluation emits `evaluationStatus: FAILED` with
  an empty `ruleResults` array — never a synthetic verdict (`src/reporters/json.ts:10-17`).
  `summary` counts verdicts across scopes (`docs/CHECKTEST_SPEC_v0.3.md:233-240`).

---

## 4. Evidence provenance and completeness

`src/core/evidence.ts` declares two independent dimensions: **provenance** = WHERE the value
came from (not a confidence score), and **availability** = WHETHER the collector could decide
the value at all (`src/core/evidence.ts:1-11`).

- **Provenance** enum: `DIRECT`, `DERIVED`, `EXTERNAL` (`src/core/evidence.ts:26-30`). It names
  the source, not certainty (`docs/supported-syntax.md:387-389`). Reachability: `DIRECT` in the
  AST collector, `DERIVED` in the test-only regex stub that builds fixture 13's conflict,
  `EXTERNAL` in the coverage and mutation providers (`docs/supported-syntax.md:391-397`).
  External records alone carry `provider`, `provider_version`, `source_revision`
  (`src/core/evidence.ts:183-192`, `src/core/evidence.ts:307-318`).
- **Availability** enum: `KNOWN`, `UNKNOWN`, `NOT_APPLICABLE` (`src/core/evidence.ts:33-37`).
  `COMPLETE` scan status means "scan ran to completion", NOT "every value known"; a completed
  scan of an unsupported construct still yields `UNKNOWN`, reported as `PARTIAL` — and
  `NOT_APPLICABLE` is never inferred from status, only from an explicit justification
  (`src/core/evidence.ts:322-346`).
- **Collection status/coverage**: `COMPLETE`, `PARTIAL`, `UNAVAILABLE`
  (`src/core/evidence.ts:90-94`); `EvidenceCoverage` records status, supported frameworks and
  supported assertion forms (`src/core/evidence.ts:96-101`).
- **EvidenceStrength** enum: `SYNTAX_OBSERVED`, `EXECUTION_ESTABLISHED`, `UNSUPPORTED`
  (`src/core/evidence.ts:80-87`). It is orthogonal to provenance and availability; an observed
  form is never upgraded to execution-established by inference, and strength never turns
  `UNKNOWN` into `KNOWN` (`src/core/evidence.ts:50-57`, `docs/limitations.md:510-512`).
  **Adapters DO populate it in this baseline**: TypeScript sets it on the failed-scan record
  (`src/adapters/typescript/collector.ts:260`), unsupported-framework record (`:289`), file-level
  aggregate via `classifyFormStrength` (`:331`) and per-declaration record (`:420`); Python sets
  it from `testStrength` (`:736`) and `aggregateSubjectStrength` (`:813`). The field is copied
  from the deciding record onto findings (`src/core/evaluation.ts:130-135`) and serialized on
  JSON findings (`src/reporters/json.ts:165`); it remains additive/optional
  (`src/core/evidence.ts:214-224`). See [Source drift](#source-drift) for stale comments/docs.
- **Completeness** dimension: `COMPLETE`, `INCOMPLETE`, `NOT_APPLICABLE`
  (`src/core/analysis.ts:20-25`). It is separate from analysis status and evidence — four
  separate dimensions, never collapsed (`src/core/analysis.ts:1-7`). Recognition completeness
  is separate from executability (`docs/supported-syntax.md:76`).
- **Construction seam.** `makeEvidenceRecord` is the single construction point; it defaults
  `collector_version` to `''` (never a plausible version) and attaches provider identity only
  for `EXTERNAL` (`src/core/evidence.ts:266-285`, `:307-318`). Subject attribution is
  structural, not a field: file-level records sit in `AnalysisOutput.evidence`, per-declaration
  records in that declaration's `TestScopeResult.evidence` (`src/core/evidence.ts:146-152`).

### 4.1 Provenance contract (P2.4 implemented, P2.5 schema declared, wire 0.6)

The provenance contract is specified in
`docs/provenance-contract.md` (contract v1; ADR-051).
P2.4 implements its result-level fields on the report wire and run-log index at schema
0.6 additive (`docs/reporting-contract.md` §4.16); P2.5 declares the optional additive
keys in `schemas/checktest-report.schema.json` and adds the worked examples
(`docs/reporting-contract.md` §4.17). Existing baseline hooks the contract builds on: the closed
`EVIDENCE_TYPES` vocabulary (`src/core/evidence.ts`), the
`Provenance`/`Availability`/`EvidenceStrength` dimensions, the `EvidenceLocation` point
record, `serializeEvidence`/`serializeFinding`/`serializeTestResult`/`toJson`/`runIdentity`
(`src/reporters/json.ts`), the `ProvenanceManifest` sidecar (`src/provenance.ts`), and the
run-log index (`buildIndexLine` in `src/runlog.ts`).

Contract decisions with baseline consequences:

- `collector_version: ""` is the **unknown-version sentinel** (documented meaning; the
  factory default at `makeEvidenceRecord` is unchanged) — never a version value or match.
- Finding-level derived `provenance`/`availability` are omitted when referenced records
  disagree (`deriveFindingProvenance` in `src/reporters/json.ts`; behavior-changing, no
  shape change) — never first-record-wins.
- `run_identity` stays a deterministic **input identity** (not a unique execution id) and
  stays undeclared in the schema (ADR-047; Binding Decision §3). Execution-unique identity
  stays outside report bytes (run-log filename, sidecar timestamp). The P2.4 run-log index
  `logSchemaVersion: 2` adds present-only `run_identity`, `source_revision`, and
  `config_fingerprint` linkage fields (local artifact, not the wire).
- Configuration context, repository identity, evidence identity/refs, structured origin,
  evaluation context/limitations, and reason codes are implemented as additive additions
  per the classification table in `docs/provenance-contract.md` §7; top-level envelope
  additions (`config`, `repository`) remain subject to the ADR-047 envelope-field
  condition, discharged by ADR-051 with the P2.5 schema declaration at the existing 0.6
  envelope point (both version constants stay 0.6 per ADR-049; `run_identity` stays
  undeclared in the schema per ADR-047 and Binding Decision §3).

### 4.2 Finding identity contract (P2.4 implemented, P2.5 schema declared, wire 0.6)

The finding identity contract is specified in
`docs/finding-identity-contract.md` (contract v1;
ADR-052, accepted 2026-12-17). P2.4 implements the optional nested finding object
`finding_identity` and the optional nested test key `test_case`
(`testResults[].test.test_case`) in `src/reporters/json.ts` (see
`docs/reporting-contract.md` §4.5); P2.5 declares both as optional additive keys in
`schemas/checktest-report.schema.json` (`docs/reporting-contract.md` §4.16).

- Identity is declaration-based and additive: optional nested finding object
  `finding_identity` (`finding_id`, `status`, `basis`, `confidence`, `subject`; optional
  `body_hash` is reserved by the contract and not emitted yet) plus optional nested test
  key `test_case` (`testResults[].test.test_case`) named for the P2.2 test-case
  dimension.
- Line numbers are navigation only (`test.line`, finding `location`); a normalized
  body hash is a secondary comparison signal only — never primary, never continuity.
- `TestIdentity` (`src/core/analysis.ts:84-95`; `<file>#<declaration>@<line>:<index>`,
  `docs/limitations.md` §26) is **unchanged**; finding identity is a separate,
  cross-run key built from declaration attributes, not from `test_id`/line.
- Duplicate declarations → ambiguous; renames/moved files → new/unmatched; insufficient
  framework identity → documented `fallback` basis with `low` confidence and limitations.
- P3.1/P3.3/P3.4 read `finding_identity.finding_id` (whole-string equality) plus
  `status`/`basis`/`confidence`/`subject`; baseline comparability (repository, revision,
  rule version, config) stays separate.

### 4.3 Baseline contract (P3.1 design; P3.2 create/validate/atomic implemented)

The baseline contract is specified in
`docs/baseline-contract.md` (contract v1,
`baselineFormatVersion: 1`; ADR-053, implemented 2026-12-17).
P3.2 implements the storage/validation/CLI surface (`src/baseline/`,
`schemas/baseline.schema.json`, `checktest baseline create|validate|compare|update`),
including atomic writes and prior-baseline preservation. P3.3 adds the
deterministic comparison engine (`src/baseline/compare.ts`, nine categories)
and P3.4 the eight-input comparability gate (`src/baseline/comparability.ts`);
`baseline compare` reports `COMPARABLE` / `PARTIAL` / `NOT_COMPARABLE` with
counts and per-finding entries and never forces a delta across incompatible
runs. P3.5 adds the comparison reporter (`src/baseline/report.ts`): JSON and
human output rendered from the same `ComparisonResult`, with comparability
status and reasons plus per-category entries. This adds no report wire field
and keeps `schemaVersion` at `0.6`.

- A baseline is a saved, versioned representation of a completed analysis run,
  stored as a separate local JSON artifact — not a run log and not a report
  variant. Default path `.checktest/baseline.json`; explicit path override
  supported; no implicit discovery.
- Explicit operations: `baseline create`, `baseline validate` (read-only),
  `baseline compare` (read-only), `baseline update` (the only operation that
  replaces an existing baseline). No automatic update after a run.
- Atomic writes: temp file → validate → atomic replace → preserve the prior
  baseline on failure. Malformed, schema-invalid, or unsupported-format
  baselines are rejected; a valid but incompatible baseline yields
  `NOT_COMPARABLE` or explicit partial comparability, never an empty baseline.
- Comparison categories (roadmap §3.4): `new`, `resolved`, `persistent`,
  `changed`, `newly indeterminate`, `newly applicable`,
  `no longer applicable`, `unmatched/ambiguous`, `not comparable`; a
  disappearance is not automatically resolution; `FAIL → INDETERMINATE` is
  never resolved.
- Comparability (roadmap §3.5) is evaluated before deltas over eight inputs:
  repository identity, scope, format/schema, rule set, adapter capabilities,
  configuration, test identity (`finding_identity.finding_id` whole-string
  equality), and complete-enough analysis in both runs.
- Portability/privacy: no secrets or unnecessary machine details;
  repo-relative POSIX paths; deterministic serialization; `timestamp` is the
  only wall-clock field. Note the run log auto-ignores `.checktest/`
  (`GITIGNORE_LINE` in `src/runlog.ts:26`, `.gitignore:18`), so committing a
  baseline at the default path needs an explicit `.gitignore` negation or a
  path override (baseline operations never edit `.gitignore`).
- View-only comparison: `check --baseline <path>` (explicit, no default path)
  loads and validates the baseline, runs the same in-process comparison engine,
  and embeds the result in the `--format html` / `--format markdown` view only;
  with `--format json` or `--format sarif` it is a usage error (exit 1), and the
  report envelope and exit codes are unchanged (P6.4, D-20261218-6).

### 4.4 Policy contract (P4.1 design; implementation P4.2)

The provider-neutral policy contract is specified in
`docs/policy-contract.md` (contract v1, design stage;
ADR-054). It is a docs/config-contract design only: no `src/`, schema, or
report wire change; the wire stays `0.6`. Decision summary:

- **Separate layer; policy does not rewrite outcomes.** Pipeline is
  analysis → rule outcomes → baseline comparison → policy disposition. An
  `INDETERMINATE` result stays `INDETERMINATE` under policy `ignore`; a
  `FAIL` stays `FAIL` under `warn`; `ignore` is not `PASS`; no verdict,
  completeness, comparison category, or report byte is changed.
- **Six conditions** (roadmap §4.3): `new_failures`, `existing_failures`,
  `indeterminate`, `incomplete_analysis`, `unsupported_capability`,
  `not_applicable`; each item classifies into at most one finding condition,
  and `incomplete_analysis` is an independent run-level condition. Without a
  comparable baseline, `new_failures` is not evaluated and current `FAIL`
  items classify as `existing_failures` — `NOT_COMPARABLE` never blocks.
- **Three actions:** `block` (CI fails), `warn` (CI succeeds, visible
  warning), `ignore` (no policy action; result remains in the report and
  counts). Aggregate disposition precedence: `BLOCKED` > `WARNED` > `CLEAR`.
- **Existing config surface only:** an optional top-level `policy` key in
  `checktest.config.json` loaded only by explicit `--config <path>` — no new
  config file, no implicit discovery, no new precedence. Absent `policy` =
  no policy layer (current behavior unchanged). Unknown keys/actions are
  rejected at parse time.
- **Non-disruptive baseline-aware default:** `new_failures: block`,
  `existing_failures: warn`, `indeterminate: warn`,
  `incomplete_analysis: warn`, `unsupported_capability: warn`,
  `not_applicable: ignore`. Historical findings do not fail adoption;
  incomplete analysis is never silently reported as complete.
- **Exceptions** live in the versioned config (`policy.exceptions`: exact
  rule id + condition + action + required `reason`), are scoped (no
  wildcards/paths), reviewable via config diff, disclosed in the disposition
  output, and never rewrite outcomes.
- **Provider-neutral:** policy vocabulary and evaluation layer (`src/policy/`,
  P4.2) carry no CI provider names, workflow syntax, annotations, or
  credentials; core evaluator holds no policy/provider logic; CI wrappers map
  the disposition (P4.3/P4.4). Exit-code mapping stays P4.2's open question
  under the preserved `0/1/2` contract.

---

## 5. Meanings of every outcome (distinct — never collapsed)

### 5.1 Rule verdicts — `RuleResult` (`src/core/result.ts:17-24`)

| Verdict         | Meaning (source)                                                                                                                                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASS`          | Numeric threshold satisfied (`>= pass_at_least`) on evidence that passed the completeness/availability guards (`src/core/evaluation.ts:15`, `:29-36`).                                                                                                                |
| `FAIL`          | Numeric threshold violated (`<= fail_at_most`); requires COMPLETE coverage — a sub-threshold count from an incomplete scan is a floor, not a measurement (`src/core/evaluation.ts:29-36`).                                                                            |
| `INDETERMINATE` | Rule applies, but evidence is insufficient, incomplete or conflicting (`src/core/result.ts:20-21`). Fires on UNKNOWN test type (`:8-9` of the ordered steps), UNSUPPORTED analysis, failed completeness/availability/conflict guards (`src/core/evaluation.ts:8-15`). |
| `N/A`           | Rule does not apply to this subject — a mismatch between two **concrete** test types (`src/core/result.ts:22-23`, `src/core/evaluation.ts:46-48`). UNKNOWN test type is NOT N/A; it is INDETERMINATE (`src/core/evaluation.ts:46-48`).                                |

### 5.2 Whether a verdict was reached — `EvaluationStatus` (`src/core/result.ts:26-41`)

| Status                      | Meaning (source)                                                                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EVALUATED`                 | Rule was decided; `finding` is non-null and carries a `RuleResult` (`src/core/result.ts:36-38`, `:44-47`).                                                                                                                                                                                      |
| `FAILED` (analysis-failure) | A required analysis step failed or its output could not be interpreted; rule never asked, no `RuleResult` exists, no bare INDETERMINATE stands in (`src/core/result.ts:29-41`; `src/core/analysis.ts:16-17`). `evaluateRule` maps a null decision to FAILED (`src/core/evaluation.ts:240-251`). |

`FAILED` is not a verdict (`src/core/result.ts:30-34`). Consumers read this field instead of
inferring "aborted" from an empty findings array (`src/core/result.ts:33-34`). The FAILED abort
precedes applicability so no UNKNOWN-type INDETERMINATE or applicability N/A may fire on an
aborted analysis (`src/core/evaluation.ts:17-23`).

### 5.3 Analysis status and completeness — `src/core/analysis.ts`

- `AnalysisStatus.SUCCESS`: required steps ran and returned interpretable output; some evidence
  may still be unavailable (`:11-13`).
- `AnalysisStatus.UNSUPPORTED`: source, language, framework or capability outside supported
  scope (`:14-15`). Engine step 3 turns it into INDETERMINATE (`src/core/evaluation.ts:11`);
  explicitly imported Mocha/Jasmine/Playwright or MIXED_FRAMEWORK files take this path
  (`docs/limitations.md:54-55`).
- `AnalysisStatus.FAILED`: required step failed (`:16-17`) — see 5.2.
- `Completeness` values: `COMPLETE`, `INCOMPLETE`, `NOT_APPLICABLE` (`:20-25`).

### 5.4 Other outcome paths (kept distinct)

- **no-tests** — file with zero recognized declarations (e.g. `case-18-no-tests`):
  `analysisStatus` stays `SUCCESS`, `evaluationStatus` is `FAILED`, `ruleResults`/`testResults`
  stay empty, CLI exits `2` (`docs/limitations.md:415-416`). A SUPPLIED empty `tests[]` is a
  decided fact and yields zero evaluations; only an ABSENT `tests` field triggers the
  subject-level fallback (`src/core/evaluation.ts:260-269`). A file whose only test-like code is
  an exported function body has zero recognized declarations but reports `assertion_count: 0`
  with `KNOWN`/`COMPLETE` → **FAIL**, not a no-tests case (`docs/limitations.md:417`).
- **unsupported form / matcher** — recorded as an unsupported-form record → `PARTIAL` →
  `UNKNOWN` → INDETERMINATE, never a fabricated zero (`docs/limitations.md:49`, `:61-65`,
  `:418-419`).
- **unestablishable declaration** — `declaration-only`, `unresolved-body`, `unsupported-form`,
  `conditional`, `aliased` each carry `availability: UNKNOWN` and can never produce FAIL
  (`docs/limitations.md:123-139`).
- **unknown test type** — `TestType.UNKNOWN` (`src/core/analysis.ts:27-35`) → INDETERMINATE,
  never silently inferred (`src/core/evaluation.ts:9`, `:46-48`).
- **draft rule** — excluded from a default run (no verdict); opt-in via explicit `--rule` yields
  a genuine verdict (`docs/limitations.md:565-571`). Deprecated rules run by default and report
  a verdict (`docs/limitations.md:572`).
- **SARIF diagnostics** — UNSUPPORTED/FAILED are diagnostics, not findings; UNSUPPORTED keeps its
  genuine INDETERMINATE rule result, and the SARIF level is derived from the RuleResult alone
  (`docs/limitations.md:286-316`).

Do **not** read an empty `ruleResults` array as PASS, or a `FAIL` as an exit-2 condition. The
outcomes above are separate dimensions (`src/core/result.ts:4-6`, `src/core/analysis.ts:4-7`).

---

## 6. Exit-code contract (0/1/2)

From `src/cli.ts:15-22` and the live mapping at `src/cli.ts:460-474`:

| Code | Meaning (source)                                                                                                                                                                                                           |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | At least one scope reached `EVALUATED` — for ANY `RuleResult` (PASS, FAIL, INDETERMINATE, N/A) and for UNSUPPORTED analysis where applicability was still decided (`src/cli.ts:15-19`; `docs/CHECKTEST_SPEC_v0.3.md:284`). |
| `1`  | Usage error or crash (`src/cli.ts:17`, `src/cli.ts:24-25`; `docs/CHECKTEST_SPEC_v0.3.md:286`).                                                                                                                             |
| `2`  | NO scope reached a verdict — every evaluation FAILED, or the file declares no tests; the single "no verdict" bucket (`src/cli.ts:15-16`, `:461-472`; `docs/CHECKTEST_SPEC_v0.3.md:285`).                                   |

Live mapping: `const exitCode = scopes.some((scope) => scope.status === EvaluationStatus.EVALUATED) ? 0 : 2;`
(`src/cli.ts:473`). The process sets `process.exitCode` (not `process.exit()`) so piped stdout
is not truncated (`src/cli.ts:477-480`). stderr is USAGE and CRASH only; a FAILED test is
reported in JSON, never on stderr (`src/cli.ts:24-25`).

**Explicit correction of the exit-code-as-verdict misreading:** exit `0` does **not** mean PASS.
Exit `0` means **at least one scope was EVALUATED even if the verdict is FAIL** — "whether a
FAILED test should gate CI is a policy decision above this layer" (`src/cli.ts:19-22`). Exit `2`
means no verdict was produced at all (`docs/adr/ADR-029-one-exit-2-no-verdict-bucket.md:3-5`).
Exit `1` means usage error or crash. A per-test FAIL is a decided verdict that does not change
the exit code (`docs/CHECKTEST_SPEC_v0.3.md:288`). Severity values do NOT drive exit codes
(`docs/limitations.md:431`). The Phase-4 policy disposition sits above this exit contract
(`docs/policy-contract.md`, §4.4 above): policy does not rewrite
outcomes and does not add a fourth exit code; the disposition-to-exit mapping is P4.2's
implementation detail under the preserved `0/1/2` contract.

Cross-reference: ADR-019 sets exit 2 on `EvaluationStatus.FAILED`, exit 0 for ANY RuleResult,
exit 1 for usage/crash (`docs/adr/ADR-019-cli-exit-codes.md:1-5`). ADR-029 refines the no-verdict
bucket to cover both abort and no-tests, with no fourth code and no SPEC version cut
(`docs/adr/ADR-029-one-exit-2-no-verdict-bucket.md:1-9`). Both decision records exist in
`docs/adr/`.

---

## 7. Baseline representative set

- **44 fixture directories** under `tests/fixtures/ct-int-001/`, verified by
  `ls -d tests/fixtures/ct-int-001/*/ | wc -l` → `44`.
- **CASES table**: 41 explicit, ordered entries (`case-01-standard-assertion` …
  `case-41-jsx-js`) at `tests/integration/fixtures.test.ts:39-84`; directory order must not
  reach test names (`:41`). Fixtures are inputs to `collectAnalysis`, never executed
  (`tests/integration/fixtures.test.ts:9-14`).
- **41 `*.expected.json` sidecars**, one per `case-*` dir, verified by
  `find tests/fixtures/ct-int-001 -name '*.expected.json' | wc -l` → `41`. Each sidecar is the
  oracle, asserting analysis status/completeness, normalized evidence and the rule result or
  its absence (`tests/integration/fixtures.test.ts:1-7`, `:16-22`); sample shape at
  `tests/fixtures/ct-int-001/case-01-standard-assertion/sample.expected.json:1-21`. The 3
  directories without a sidecar are `python-slice-click/`, `python-slice-packaging/` and
  `python-slice-pytest/` — the Python corpus slices, covered by
  `tests/integration/python-slice-corpus.test.ts` (`docs/limitations.md:465-469`).
- **6 byte-exact goldens** in `tests/reporters/fixtures/`, verified by `ls`:
  `case-24.json`, `case-24.sarif.json`, `case-25.json`, `case-25.sarif.json`, `k15-fail.json`,
  `k15-fail.sarif.json`. JSON and SARIF outputs are asserted by exact string equality
  (`docs/limitations.md:286`, `:337`).

This set is the representative baseline; it pins the invariant that incomplete or
unrecognized source never becomes a confident zero → unjustified FAIL
(`docs/limitations.md:133`, `docs/limitations.md:50`) and that incomplete evidence never
inflates PASS beyond the rule contract (`src/core/evaluation.ts:29-36`).

---

## 8. Test-type applicability contract

Test type is **declared, not inferred**: `--type` is caller-declared and CheckTest never guesses it from a file (`src/adapters/adapter.ts:90-95` "Never inferred by the adapter"; default `UNKNOWN`). The declared type is a contract input the engine evaluates against each rule's declared `applies_to`, in order (`src/core/evaluation.ts:337-354`):

- Step 1 — `UNKNOWN` test type: applicability itself is undecidable → `INDETERMINATE`, never `N/A`.
- Step 2 — a concrete type outside the rule's `applies_to` → `N/A` (mismatch between two concrete types).

The step-2 path is unreachable for registered rules: `registerRule` rejects any declared/derived mismatch after the `validateRule()` structural pass (`src/rules/registry.ts:176-201`), so a registered rule never ships with an `applies_to` its category does not allow.

Category-derived tiers (allowed set computed by a pure `derivedAppliesTo(category)` helper in the registry; `applies_to` stays declared on `RuleMetadata`):

| Category          | Allowed concrete types                      |
| ----------------- | ------------------------------------------- |
| integrity         | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| coverage          | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| mutation          | UNIT, COMPONENT                             |
| unknown / default | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |

Shipped reality today: integrity and coverage rules declare all five concrete types (CT-INT-001 `src/rules/ct-int-001.ts:59`, CT-INT-003 `:35`, CT-INT-004 `:43`, CT-COV-001 `src/rules/ct-cov-001.ts:21`); CT-MUT-001 declares `UNIT` + `COMPONENT` only (`src/rules/ct-mut-001.ts:37`), so an INTEGRATION/CONTRACT/E2E invocation of CT-MUT-001 evaluates N/A while UNIT/COMPONENT evaluate normally.

UNKNOWN ⇒ INDETERMINATE and concrete-mismatch ⇒ N/A semantics are unchanged and are enforced at engine steps 1 and 2 (`src/core/evaluation.ts:337-354`). CT-DEMO-001 stays the unregistered UNIT-only N/A witness (`src/rules/ct-demo-001.ts:1-31`, applies_to `:22`), referenced only as an unregistered N/A witness in tests (resolved directly at `tests/integration/fixtures.test.ts:262-264`; registerRule rejects it — proof: `tests/rules/gate-repro-ct-demo.test.ts` + `tests/rules/rule-contract.test.ts:548`); `registerRule` rejects `CT_DEMO_001` as derived-mismatch (`src/rules/registry.ts:176-201`), so it must never appear in `tests/fixtures` as a registered rule.

---

## Source drift

Recorded, not corrected here (owner tasks in `../.opencode/plans/2026-11-17-checktest-roadmap.md`):

- **Re-anchored, no policy drift.** SPEC commit `2d2eca8` inserted 30 lines after
  `docs/CHECKTEST_SPEC_v0.3.md:250`; SPEC citations in this contract now use live anchors
  (`:284-288`, `:292-294`, `:304-308`). The determinism block at `:244-250` did not move.
- **Resolved in commit `350afff`, no longer drift.** `src/core/evidence.ts:69-78` and
  `:214-224` now say both adapters populate `EvidenceStrength` on the records they produce;
  the old "Adapters do not populate it yet" / "every adapter today" comments are gone.
  `docs/limitations.md:514-528` (§24.4) now says `evidenceStrength` IS on JSON findings today
  and that evidence-record exposure lands in task 5. Section 4 above cites those corrected lines.
- **Newly found, still open.** `docs/limitations.md:326` says "Neither format serializes
  `evidenceStrength` today (§24.4)" — false for JSON findings (`src/reporters/json.ts:165`,
  `src/core/evaluation.ts:133-134`, `src/core/result.ts:128`; corrected §24.4 at
  `docs/limitations.md:514-520`). Roadmap task 4 owns this follow-up.
- `docs/limitations.md:576` says "Today's registry contains six rules"; roadmap task 2 records
  the correct registered count at `src/cli.ts:260-264` (five). `README.md:123,129` carries the
  same six-rules error. Out of scope for this task.
- ADR-019 and ADR-029 cite `src/cli.ts:192` as the exit mapping; the live mapping is
  `src/cli.ts:473` (ADR-029 also cites `cli.ts:166-191` for the now-relocated decision comment).
  `docs/limitations.md:416` cites `src/cli.ts:299` for the same mapping. Line numbers in this
  document use the live anchors.

## 11. Re-derivation and provenance (outputs terminal)

CheckTest reports are **terminal outputs**, not inputs. A report is the serialized
result of one deterministic analysis of one input file; feeding a report back as an
input (`--from-report`) is not supported and would break the determinism and
schema-stability contracts (ADR-042, ADR-035).

**Re-derivation recipe.** To reproduce a run, keep the inputs and re-run:

1. Preserve the test file analyzed (its path is `test.file` in the report).
2. Preserve every external evidence report attached via `--coverage-report` /
   `--mutation-report`. Their paths and sha256 are recorded in the provenance
   manifest's `external_evidence` block when `--provenance` was used.
3. Re-run the command recorded in the provenance manifest's `command` field with
   the same flags. The manifest's `input.sha256` must match the preserved test
   file; a mismatch means the input changed and the verdict may differ — that is
   correct, not a defect.
4. Outputs are byte-identical when inputs, flags, and CheckTest version match.

**Provenance.** When `--provenance <path>` is given, CheckTest writes a sidecar
manifest containing `checktest_version`, `timestamp`, `command`, `input` (file,
sha256, size_bytes), `adapter`, `decidedBy`, `rules`, `external_evidence`,
`exit_code`, and `report_file`. The manifest is metadata, not report output — it
is exempt from the determinism contract (timestamps are permitted). The report
itself never carries a timestamp.

**If inputs are lost.** The manifest records that they are gone (sha256 mismatch or
missing file) but cannot reconstruct the original verdict. Preserve inputs; this
is a documentation/UX contract, not an engine feature.

**Rejection semantics (council blind spot, 2026-11-24).** If a re-derived verdict
contradicts the original run's verdict (because inputs changed), the _current_ run's
verdict wins — CheckTest is deterministic given its inputs, so a different input
produces a different (equally valid) verdict. The manifest records both the
original sha256 and the re-run sha256; a mismatch is a _fact_ about the inputs,
not a defect in either run. There is no "which wins" ambiguity: the re-run is
authoritative for the inputs it analyzed. If the original inputs are lost, no
verdict can be reproduced — the manifest records the loss but cannot reconstruct
the original finding.
