# Reporting contract — schemaVersion 0.6

Authoritative wire contract for `checktest check` output. The implementation is
the source of truth (`src/reporters/json.ts`, `src/reporters/sarif.ts`,
`src/cli/index.ts`); the machine-readable companion is
[`schemas/checktest-report.schema.json`](../schemas/checktest-report.schema.json)
(JSON Schema Draft 2020-12), validated by
[`tests/reporters/contract-schema.test.ts`](../tests/reporters/contract-schema.test.ts)
against the golden fixtures.

Stability policy: the wire version stays `0.6` (0.5 lineage, ADR-049)
(ADR-042 (lines 19-25), product contract §3). Version 0.6 is
**additive only**: optional keys append after fixed keys, nothing is removed,
renamed or reshaped, every pre-existing key keeps its relative order and bytes
(additive fields append, so a report carrying them is longer than its pre-P2.4
form; SARIF 2.1.0 stays byte-identical), and the version is bumped only when the
report shape changes meaningfully — never per run. Exit codes carry no fourth
value. See [exit-codes.md](./exit-codes.md) for the standalone matrix.

## 4.1 JSON envelope

The report object is assembled literally, in this key order, so the same input
serializes byte-identically (`src/reporters/json.ts:369-432`).

| Key                | Presence | Type                                              | Meaning                                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | -------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test`             | required | object `{id,name,file,language,framework?,type?}` | Identity of the analyzed file (`json.ts:370-380`).                                                                                                                                                                                                                                                                                                      |
| `analysisStatus`   | required | `SUCCESS` \| `UNSUPPORTED` \| `FAILED`            | Whether the collector could analyze the input at all (`src/core/analysis.ts:11-18`).                                                                                                                                                                                                                                                                    |
| `evaluationStatus` | required | `EVALUATED` \| `FAILED`                           | Whether the engine reached a verdict (`src/core/result.ts:36-41`); `FAILED` means **no verdict was produced**.                                                                                                                                                                                                                                          |
| `completeness`     | required | `COMPLETE` \| `INCOMPLETE` \| `NOT_APPLICABLE`    | Evidence completeness (`analysis.ts:20-25`), independent of verdicts.                                                                                                                                                                                                                                                                                   |
| `scope`            | required | string                                            | Analysis construct scanned (e.g. `test-body`), not the subject.                                                                                                                                                                                                                                                                                         |
| `test_type`        | required | object `{value,source}`                           | Declared/classified type; `source` is `EXPLICIT`, `INFERRED` or `DEFAULT` (`analysis.ts:27-47`).                                                                                                                                                                                                                                                        |
| `capabilities`     | required | object `id -> AVAILABLE\|PARTIAL\|UNAVAILABLE`    | Named collector capabilities (`analysis.ts:67-71`).                                                                                                                                                                                                                                                                                                     |
| `evidence`         | required | object `type -> evidence record`                  | File-level aggregate evidence (`json.ts:391-393`); see §4.3.                                                                                                                                                                                                                                                                                            |
| `ruleResults`      | required | array of findings                                 | Flattened authoritative findings list in scope order (`json.ts:397-408`); see §4.5.                                                                                                                                                                                                                                                                     |
| `schemaVersion`    | required | `"0.6"`                                           | Wire version (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`, emitted in `toJson`).                                                                                                                                                                                                                                                                 |
| `run_identity`     | required | object `{id, revPinned}`                          | Deterministic input identity (`runIdentity` in `json.ts`): sha256 prefix over the declared inputs (cwd-relative scope files, sorted rule ids, declared source revision). `revPinned` is true iff a revision was supplied. Not a unique execution id; undeclared in the schema (ADR-047; Binding Decision §3).                                           |
| `testResults`      | required | array of per-test records                         | One record per evaluated declaration (`json.ts:361`); see §4.2.                                                                                                                                                                                                                                                                                         |
| `summary`          | required | object of counters                                | Verdict counts across scopes (`json.ts:234-259`, `:430`); see §4.7.                                                                                                                                                                                                                                                                                     |
| `rules`            | optional | array of per-rule sub-reports                     | Multi-rule sub-reports (`toJson` in `json.ts`, built by `buildRuleReports` in `cli.ts`); see below.                                                                                                                                                                                                                                                     |
| `adapter`          | optional | string                                            | Id of the adapter that produced the analysis (`json.ts:422`, ADR-035).                                                                                                                                                                                                                                                                                  |
| `decidedBy`        | optional | `flag` \| `manifest` \| `extension`               | Dispatch layer that selected the adapter (`json.ts:423`, `analysis.ts:126`).                                                                                                                                                                                                                                                                            |
| `deprecatedSince`  | optional | string                                            | Version in which the evaluated rule was deprecated (`json.ts:428`); present-only.                                                                                                                                                                                                                                                                       |
| `repository`       | optional | object `{id?, revision?}`                         | Provenance contract §2.1 repository context (`serializeRepositoryContext` in `json.ts`): caller-declared `id`/`revision` (revision = `--source-revision`). Present-only; empty parts are omitted and an empty object is dropped. No secrets.                                                                                                            |
| `config`           | optional | object `{fingerprint, summary?}`                  | Provenance contract §2.7 configuration context (`buildConfigContext` / `configFingerprint` in `json.ts`): `sha256:<64 hex>` over the canonical effective-config projection, plus a non-secret summary (`rules`, optional `overrides`, `flags`, `type`, `adapter`, `framework`). No environment, credentials, raw argv, or absolute paths. Present-only. |
| `kind`             | optional | string                                            | Present only on the no-adapter envelope variant, value `"check"`; a normal check report omits it.                                                                                                                                                                                                                                                       |
| `reasonCode`       | optional | string                                            | Present only on the no-adapter envelope, value `"NO_ADAPTER_MATCHED"`.                                                                                                                                                                                                                                                                                  |
| `reason`           | optional | string                                            | Human-readable no-adapter explanation; findings carry their own reasons.                                                                                                                                                                                                                                                                                |

`rules[]` is present only when more than one rule was evaluated (`toJson` in
`src/reporters/json.ts`, entries built by `buildRuleReports` in `src/cli/index.ts`).
Each entry pins its own rule — `{rule, ruleResults, summary}` — plus a
present-only per-rule `deprecatedSince` (the rule's deprecation version, omitted
when the rule declares none, never an empty string). Top-level `deprecatedSince`
is omitted on multi-rule runs because no single evaluated rule exists.

Optional keys are **present-only**: the key is omitted when the underlying value
is absent — never `null`, never an empty string, never a default. Unknown keys
are tolerated: consumers check `schemaVersion` first and ignore keys they do not
know (ADR-042:29), which is why the schema sets `additionalProperties: true` at
every level.

### No-adapter envelope variant

When no adapter matches the test file, `check` writes a stable JSON envelope to
stdout on the default format (`src/cli/index.ts:686-701`) and returns exit 2
(`:703`). It is JSON-only: with `--format sarif` stdout stays empty and the
diagnostic rides stderr, unchanged (ADR-042:25).

| Field                         | Value                  | Note                                                            |
| ----------------------------- | ---------------------- | --------------------------------------------------------------- |
| `kind`                        | `"check"`              | Follows the doctor/explain machine-payload convention.          |
| `schemaVersion`               | `"0.6"`                | No bump: the path previously emitted no stdout (ADR-042:21).    |
| `analysisStatus`              | `"UNSUPPORTED"`        | No analysis ran.                                                |
| `evaluationStatus`            | `"FAILED"`             | "No verdict produced" — never a rule FAIL.                      |
| `completeness`                | `"NOT_APPLICABLE"`     | Nothing was analyzed.                                           |
| `reasonCode`                  | `"NO_ADAPTER_MATCHED"` | Machine-readable discriminant.                                  |
| `reason`                      | string                 | Suggests `checktest doctor --test <path>` and `--adapter <id>`. |
| `test`                        | `{file}`               | No subject identity fields: no adapter ran.                     |
| `ruleResults` / `testResults` | `[]`                   | No invented verdicts.                                           |
| `summary`                     | all six counters `0`   | Absence is explicit.                                            |

The envelope has no `test_type`, `capabilities`, `evidence` or `scope` keys.
Schema: `$defs.noAdapterEnvelope`.

## 4.2 Test-level results (`testResults`)

`testResults[]` carries one record per declaration the engine evaluated, in
declaration order (`src/reporters/json.ts:196-225`, `:361-367`). Each record has
its own identity, analysis status, evidence and findings; nothing is derived
from a sibling scope.

| Field              | Presence | Type                                               | Meaning                                                                                                                                                                                                     |
| ------------------ | -------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test`             | required | `{id,name,line,declaration,framework?,test_case?}` | Declaration identity (`analysis.ts:82-93`). `id` is `<file>#<declaration>@<line>:<index>`. `test_case` is the optional provenance/finding-identity per-case key (present-only; no producer emits it today). |
| `analysisStatus`   | required | enum                                               | This declaration's collector status.                                                                                                                                                                        |
| `evaluationStatus` | required | enum                                               | This scope's engine reach.                                                                                                                                                                                  |
| `completeness`     | required | enum                                               | This scope's evidence completeness.                                                                                                                                                                         |
| `evidence`         | required | object `type -> evidence record`                   | This declaration's evidence only.                                                                                                                                                                           |
| `ruleResults`      | required | array of findings                                  | This scope's findings; empty when aborted, never a stand-in.                                                                                                                                                |
| `deprecatedSince`  | optional | string                                             | Present-only rule deprecation version.                                                                                                                                                                      |

Absent and empty are different states. An envelope that supplied `tests: []`
yields **zero scopes**: `testResults` is empty, `evaluationStatus` is `FAILED`
(no verdict), and the CLI exits 2 (`src/cli/index.ts:838-856`). A legacy envelope
with no per-test collection keeps the single subject-level fallback; that
fallback verdict is never copied onto a declaration
(`src/reporters/json.ts:363-366`).

## 4.3 Evidence records

`evidence` and each `testResults[].evidence` are maps keyed by evidence type
(`assertion_count`, `line_coverage`, `mutation_score`, `unestablished_assertion`).
The key names the type, so the serialized record deliberately omits `type`
(`src/reporters/json.ts:77-83`).

| Field                                                 | Presence           | Meaning                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `value`                                               | required, nullable | `null` when the producer had no value — never a vanished key, so the field set never depends on what the collector knew.                                                                                                                                                                                              |
| `availability`                                        | required           | `KNOWN` \| `UNKNOWN` \| `NOT_APPLICABLE`; whether the value could be decided.                                                                                                                                                                                                                                         |
| `provenance`                                          | required           | `DIRECT` \| `DERIVED` \| `EXTERNAL`; where it came from, not confidence.                                                                                                                                                                                                                                              |
| `evidence_id`                                         | required           | Deterministic scope+type evidence id (`evidenceIdFor` in `json.ts`, provenance contract §2.3): `file:<type>` in the envelope `evidence` map, `<test.id>:<type>` in a per-declaration map. Do not renumber across runs.                                                                                                |
| `origin`                                              | required           | `static_collector` \| `coverage_report` \| `mutation_report` (provenance contract §2.4; `evidenceOrigin` in `json.ts`): non-`EXTERNAL` → `static_collector`; `EXTERNAL` mutation evidence types (`mutation_score`, `uncovered_critical`, `coverage_range`) → `mutation_report`; other `EXTERNAL` → `coverage_report`. |
| `source`                                              | required           | Collector/provider id.                                                                                                                                                                                                                                                                                                |
| `collector_version`                                   | required           | Constant version string; no timestamps by design.                                                                                                                                                                                                                                                                     |
| `scope`                                               | required           | Analysis construct scanned (e.g. `test-body`). It never says which test or file the value belongs to.                                                                                                                                                                                                                 |
| `coverage`                                            | required           | `{status, supported_frameworks[], supported_assertion_forms[]}`.                                                                                                                                                                                                                                                      |
| `reason`                                              | optional           | Required whenever the value is unknown/partial/unavailable.                                                                                                                                                                                                                                                           |
| `location`                                            | optional           | `{file,line,column?,end_line?,end_column?}`; never fabricated. A range end is emitted only as a complete `end_line`+`end_column` pair when the producer knows the span (provenance contract §2.2); a half-range is never emitted.                                                                                     |     |
| `conflicts`                                           | optional           | Populated only when providers disagree; each entry `{value,source,provenance,collector_version}`. An empty array is dropped.                                                                                                                                                                                          |
| `provider`, `provider_version`, `source_revision`     | optional           | External provenance; only meaningful with `provenance: EXTERNAL`.                                                                                                                                                                                                                                                     |
| `unestablished_assertions`, `unclassified_constructs` | optional           | `{count,reasons[]}` on per-declaration records.                                                                                                                                                                                                                                                                       |
| `property_based`                                      | optional           | Present-only when property-based cases were detected.                                                                                                                                                                                                                                                                 |
| `evidenceStrength`                                    | optional           | `SYNTAX_OBSERVED` \| `EXECUTION_ESTABLISHED` \| `UNSUPPORTED`; never a substitute for `availability`.                                                                                                                                                                                                                 |

`evidence_id` and `origin` are appended after the pre-existing record keys
(`serializeEvidence` in `json.ts`), preserving the relative order of the older
keys. Findings reference these ids via `evidence_refs` (§4.5); a reference must
resolve to exactly one record within the same scope (the envelope `evidence`
map for a subject-level finding, that declaration's `evidence` map for a
per-test finding).

**Attribution and mutation.** Subject attribution is structural: a file-level
record sits in the envelope `evidence` map, a per-declaration record sits in
`testResults[].evidence`. There is no test-attribution field on a record; adding
one would require a schema-version bump (`src/core/evidence.ts:141-164`).
Mutation evidence is **file-level only** (`src/cli/index.ts:799`): `mutation_score`
is attached to the subject envelope, its CT-MUT-001 finding carries no
`test_id`, and the contract must never be read as individual-test attribution
(`src/reporters/common.ts:39-54`). Absence of `test_id` is the non-attribution
marker.

## 4.4 Analysis status, evaluation status and components

Four independent dimensions travel separately; none is collapsed into another
(`src/core/analysis.ts:4-6`, `src/core/result.ts:17-41`).

| Dimension               | Values                                     | Meaning                                                                                                                                                                      |
| ----------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `analysisStatus`        | `SUCCESS`, `UNSUPPORTED`, `FAILED`         | Could the collector analyze the input? `UNSUPPORTED` is outside supported scope; `FAILED` is a failed/uninterpretable required step.                                         |
| `evaluationStatus`      | `EVALUATED`, `FAILED`                      | Did the engine reach a verdict? `FAILED` = the rule was never asked; no `RuleResult` exists and none is invented. It is **not** a rule FAIL and **not** an analysis failure. |
| `completeness`          | `COMPLETE`, `INCOMPLETE`, `NOT_APPLICABLE` | How complete the evidence is.                                                                                                                                                |
| `result` (on a finding) | `PASS`, `FAIL`, `INDETERMINATE`, `N/A`     | The rule's verdict, present only when `EVALUATED`.                                                                                                                           |

Diagnostics travel with the object they qualify — there is no `diagnostics[]`
array. Placement map:

- envelope: `analysisStatus`, `evaluationStatus`, `completeness`;
- per-test record: the same three keys;
- per-finding: `completeness`;
- evidence record: `availability`, `coverage.status`, `reason`, `conflicts`;
- no-adapter envelope: `reasonCode` + `reason`.

## 4.5 Findings (`ruleResults`)

One finding is one rule's verdict for one scope (`src/reporters/json.ts:125-178`).

| Field                                                | Presence | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rule_id`                                            | required | Rule identity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `result`                                             | required | `PASS` \| `FAIL` \| `INDETERMINATE` \| `N/A`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `reason`                                             | required | Why. Always present — no silent verdicts (`src/core/result.ts:77`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `evidence`                                           | required | Evidence **type ids** consulted, in evaluation order — not records.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ruleStatus`                                         | required | `active` \| `draft` \| `deprecated` — the rule's lifecycle state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `description`, `rationale`, `limitations`, `docsUrl` | optional | Copies of the rule's metadata; present-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `evidenceStrength`                                   | optional | Strength of the evidence the verdict rests on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `provenance`, `availability`                         | optional | Derived from the referenced evidence records only when every resolved record agrees on both values; omitted when none resolves or on disagreement — never first-record-wins (provenance contract §2.8).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `test_id`                                            | optional | Present only for a per-test scope; absent on subject-level and mutation findings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `completeness`                                       | optional | Completeness of the scope that produced the verdict.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `location`                                           | optional | `{file,line,column?,end_line?,end_column?}`; copied when known, never fabricated. A range end is emitted only as a complete pair.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `evaluation`                                         | optional | Structured evaluation context from the deciding guard (provenance contract §2.8–§2.9; `serializeEvaluation` in `json.ts`): `{applicability, sufficiency, reason_code, limitations?}`. `applicability`: `APPLICABLE` \| `NOT_APPLICABLE` \| `UNDETERMINED`; `sufficiency`: `SUFFICIENT` \| `INSUFFICIENT` \| `NOT_EVALUATED`; `reason_code`: shared UPPER_SNAKE namespace; `limitations[]`: `{kind, reason_code?, detail?, evidence_ref?}` with `kind` in `missing` \| `unsupported` \| `partial` \| `stale` \| `ambiguous` \| `unavailable`. Omitted on hand-built findings that predate P2.4; the engine always fills it.                             |
| `evidence_refs`                                      | optional | `evidence_id`s in the same scope, in finding `evidence` order, duplicates collapsed. Omitted when no referenced record resolves — absent evidence yields no synthetic ref. A dangling, cross-scope, or duplicate ref is an integrity error (provenance contract §3).                                                                                                                                                                                                                                                                                                                                                                                   |
| `finding_identity`                                   | optional | Finding identity contract v1 (ADR-052; `serializeFindingIdentity` in `json.ts`): `{finding_id?, status, basis, confidence, subject}`. `status`: `resolved` \| `ambiguous`; `finding_id` present iff `resolved` (canonical `v1\|…` declaration basis or `v1f\|…` fallback basis); `basis`: `declaration` \| `fallback`; `confidence`: `high` \| `medium` \| `low`; `subject`: `{file, framework?, kind?, suite?, name?, test_case?}`. Duplicate indistinguishable declarations stay `ambiguous` with no `finding_id` and gain an `ambiguous` limitation on `evaluation.limitations`; fallback adds `missing` limitations naming the missing qualifiers. |

## 4.6 SARIF mapping (SARIF 2.1.0)

SARIF is serialized from the same scopes and the same `evaluationStatus`
expression as JSON (`src/reporters/sarif.ts:205-241`); no format re-evaluates a
rule. SARIF states less than JSON by design.

| JSON fact                                                                | SARIF home                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `rule_id`                                                                | `results[].ruleId` (`sarif.ts:150`).                                                  |
| `result`                                                                 | `results[].properties.result` — raw value, not conflated with `level` (`:137`).       |
| `reason`                                                                 | `results[].message.text` (`:152`).                                                    |
| `ruleStatus`                                                             | rule descriptor `properties.status` (`:180`).                                         |
| rule `description`/`rationale`/`limitations`/`docsUrl`/`deprecatedSince` | rule descriptor properties (`:167-190`).                                              |
| `analysisStatus` / `evaluationStatus` / `completeness`                   | `runs[0].properties` (`:232-236`) — diagnostics on the run, never a synthetic result. |
| `test_id`                                                                | `results[].properties.testId` (`:141`).                                               |
| finding `location` / test identity                                       | `results[].locations[]` (`:155-162`); a position is never fabricated.                 |
| `evidenceStrength`                                                       | `results[].properties.evidenceStrength` (`:146-148`).                                 |

`level` is derived from the rule result alone (`SARIF_LEVEL_BY_RESULT`,
`sarif.ts:79-84`): `FAIL -> warning`, `INDETERMINATE -> note`,
`PASS -> none`, `N/A -> none`. The rule's declared severity stays on the rule
descriptor; severity is never mapped to `level`.

**Not representable in SARIF** (JSON-only): `schemaVersion` (SARIF carries its
own `$schema`/`version`), `run_identity`, the subject `test` block, `scope`,
`test_type`, `capabilities`, the full evidence maps, per-test `testResults[]`,
`summary` counters, `adapter`/`decidedBy`, envelope `deprecatedSince`, the
no-adapter envelope, and every evidence field except `evidenceStrength`. The
P2.4 provenance additions are also JSON-only (SARIF 2.1.0 is unchanged):
envelope `repository`/`config`, evidence `evidence_id`/`origin`, location range
ends, finding `evaluation`/`evidence_refs`/`finding_identity`, and
`test.test_case`. Consumers needing full provenance must read JSON.

## 4.7 Summary counters and CLI scope

`summary` is the machine-readable summary (`src/reporters/json.ts:234-259`);
`check` emits no separate human count summary — the report is the only stdout
payload.

| Counter          | Meaning                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `total`          | Number of evaluation scopes.                                                                                                                                                  |
| `pass`           | Scopes whose verdict is `PASS`.                                                                                                                                               |
| `fail`           | Scopes whose verdict is `FAIL`.                                                                                                                                               |
| `indeterminate`  | Scopes whose verdict is `INDETERMINATE`.                                                                                                                                      |
| `not_applicable` | Scopes whose verdict is `N/A`.                                                                                                                                                |
| `failed`         | Scopes that did **not** end in a clean PASS: `FAIL` verdicts **plus** aborted scopes (`evaluationStatus: FAILED`), which have no verdict and appear in no per-result counter. |

`summary.failed` therefore has dual meaning by design; it is documented here and
in the schema, with no new wire key at 0.5. `total` need not equal
`pass + fail + indeterminate + not_applicable` when aborted scopes exist.

**CLI scope modes.** `--test <path>` is a required scalar: each occurrence
overwrites the previous one (`src/cli/index.ts:130`, `:192-194`), and one check
invocation analyzes exactly one test file (`:260-262`). `--coverage-map` is the
only repeatable flag (`:227-233`). There is no per-test selector and no
repo-wide scan mode.

**Closed.** The open item above is
settled: `check` never emits a separate human count summary. Rejected
alternatives, one reason each: a stderr-only summary (a second output surface
with no demonstrated need); an opt-in stdout summary flag (two documented
stdout shapes when the envelope already carries the counters); an always-on
stdout summary (changes the default report bytes); a new envelope key
(ADR-042 freezes the envelope). The machine-readable `summary` object above
stays the only summary, and stdout stays report-only. The default
`check` stdout is pinned byte-for-byte by a test (`tests/cli.test.ts`).

See also docs/evaluation-model.md §8 (EA-3) for execution-evidence field classification.

## 4.8 Exit codes

Exit 0 = at least one scope reached `EVALUATED` (any result, including `FAIL`);
exit 2 = the single no-verdict bucket (all scopes aborted, zero scopes, or no
adapter matched); exit 1 = usage error or crash (`src/cli/index.ts:15-27`,
`:856`). A rule FAIL and an UNSUPPORTED analysis keep exit 0. Full matrix with
source anchors: [exit-codes.md](./exit-codes.md).

## 4.9 Compatibility policy

- `schemaVersion` stays `"0.6"` (0.5 lineage, ADR-049) for this contract. No field is removed, renamed
  or reshaped; new fields are optional and appended (ADR-042:19-25).
- Consumers that check `schemaVersion` first and ignore unknown keys need no
  migration when later additive fields appear (ADR-042:29).
- Additive fields append after fixed keys: existing keys keep their relative
  order and bytes, SARIF 2.1.0 remains byte-identical, and JSON goldens are
  regenerated only for the appended optional keys (P2.4 provenance and finding
  identity, §4.16); the no-adapter envelope fills a path that previously emitted
  no stdout.
- Validation: the published schema describes the shipped shape, including
  unknown-key tolerance and the optional P2.4/P2.5 provenance/identity keys
  (§4.16). Consumers may validate a report against it, but should treat
  validation as a compatibility check, not a gate on the producer's version.
- SARIF remains 2.1.0 with its own stability contract; the JSON-only no-adapter
  asymmetry is intentional and permanent under 0.6 (0.5 lineage, ADR-049).

## 4.10 Revision representation (DR-6)

Manifest and provider use two distinct freshness markers and they are not
interchangeable: `ProvenanceManifest.external_evidence.*.source_revision`
defaults to `''` (flag-absence — no revision declared), while coverage/mutation
providers default to `'unknown'` (freshness-unestablishable) and mismatch
logic special-cases `'unknown'`. Consumers must not treat `''` as a revision
value; an empty string means "no revision declared", never "matches".

## 4.11 Provenance manifest presence and absence semantics

`ProvenanceManifest` is a sidecar, not the report wire (`src/provenance.ts:9-26`).
Presence here is about declared inputs, not the freshness markers in §4.10.

- `run_identity` is always present as `{ id, revPinned }`
  (`src/provenance.ts:24`, `:149-153`). On the CLI path the builder receives the
  report's wire revision (`analysis.evidence.coverage?.source_revision ?? null`,
  `src/cli/index.ts:1074-1079`) and recomputes through the same `runIdentity` used by
  `toJson` (`src/reporters/json.ts:288-307`, `:355-359`); sidecar and report
  identities match byte-for-byte for one invocation. Wire `null` means absent
  revision, so `revPinned: false` — not a null identity. A direct
  `buildProvenanceManifest` caller that omits `runIdentityRevision` keeps the
  legacy `coverageSourceRevision` fallback (`src/provenance.ts:152`).
- `config` is a present-only object. `buildConfigCapture` returns `undefined`
  unless at least one explicit setting survives the per-field rules
  (`src/provenance.ts:92-109`, `:154`). Whole-object absence means "no explicit
  non-default settings", never "defaults were passed explicitly"; it is not
  either §4.10 marker (`''` = no revision declared, `'unknown'` =
  freshness-unestablishable). Config overrides are not dumped
  (`src/provenance.ts:42`).
- Per-field `config` omissions (`src/provenance.ts:95-106`): `type` omitted when
  `UNKNOWN`; `format` omitted when the `json` default; `rules_explicit`,
  `per_test_run` and `per_declaration_coverage` emitted only when `true`;
  `adapter_requested`, `coverage_map` (non-empty), `config_path` and
  `config_source_revision` emitted only when set. `config_source_revision` is
  recorded only when the flag revision is absent — the flag value already sits
  in `external_evidence`.
- `external_evidence.coverage_report` / `mutation_report` are `null` when no
  report path was supplied; when present, `source_revision` defaults to `''`
  under §4.10 (`src/provenance.ts:115-131`, `:144`).

## 4.12 CLI contract (CAM-2)

Commands and exit codes are defined in `src/cli/index.ts` (USAGE block) and
`docs/exit-codes.md`. Exit codes carry no fourth value (ADR-019/029/042).

Commands:

- `checktest` (default) / `checktest check` — run analysis on `--test <path>`.
- `checktest doctor [--json] [--test <path>] [--adapter <id>] [--config <path>]` — read-only diagnostics.
- `checktest explain --rule <id> [--json]` — explain a registered rule.
- `checktest mutation-sandbox init [--dir <path>] [--json]` — prepare a sandbox.

Exit codes: `0` = at least one scope reached EVALUATED (any verdict, including FAIL); `2` = the single no-verdict bucket (all scopes aborted, zero scopes, no adapter matched); `1` = usage error or crash. See §4.8 and `docs/exit-codes.md`.

Doctor env mode (`checktest doctor --json` without `--test`) carries an additive
`agentSkill` key (`probeAgentSkill` in `src/cli/index.ts`): `{ "status": "present",
"path": "<absolute path to .agents/skills/using-checktest/SKILL.md>" }`, or
`{ "status": "absent", "path": null, "remediation": "..." }` when the bundled
skill file is missing. Env mode only — dispatch mode (`doctor --test`) is
unchanged. Additive key; `schemaVersion` stays 0.6.

Report-field disambiguation (analysisStatus / evaluationStatus / exit code):
findings present vs clean evaluation vs incomplete analysis vs operational error
are distinguished by the combination of `analysisStatus` (SUCCESS/UNSUPPORTED/FAILED),
`evaluationStatus` (EVALUATED/FAILED) and the exit code. `analysisStatus` FAILED
means no verdict was produced (exit 2); an UNSUPPORTED analysis still exits 0;
a rule FAIL exits 0. Usage errors and crashes exit 1 with no report on stdout.

Config overlay (`--config <path>`): per-invocation overlay, not a versioned artifact.
`CheckTestConfig` therefore has NO `version` field — the config is supplied
fresh each invocation and validated against the registered rule ids, so a version
marker would add no discriminating information (not needed, documented).
Config validation rejects unknown top-level keys, unknown rule ids, and unknown
override keys (`enabled`, `thresholds`, `severity` only); `rules[].status` and
`deprecatedSince` are OPERATIONAL `RuleMetadata` fields validated by
`validateRule` in `src/rules/registry.ts` (R-i) and cannot be set via config —
a config that tries to set them is rejected as an unknown key with a clear
UsageError.

CAM-2 test inventory (pins, all pre-existing except noted):

- exit 0 (findings-PASS): `tests/cli.test.ts` "case-01 PASS -> exit 0" (pre-existing).
- exit 2 (no-verdict): `tests/cli.test.ts` "case-11 FAILED -> exit 2" (pre-existing).
- exit 1 (usage error): `tests/cli.test.ts` "usage error (missing --test) -> exit 1" (pre-existing).
- CAM-4 doctor effective settings: `tests/cli-doctor.test.ts` test 1 + test 2 extended (this unit).
- WS2 doctor agentSkill probe: `tests/cli-doctor.test.ts` "doctor agentSkill probe (WS2)" (env JSON + text path, absent/remediation, src vs dist/src root derivation, dispatch unchanged).

## 4.13 Rule version on findings (Unit 3)

`ruleResults[].ruleVersion` carries the evaluated rule's `RuleMetadata.version`
(MAJOR.MINOR), copied onto the finding. Present-only: omitted when the rule
declares none. Additive; `schemaVersion` stays 0.6 (0.5 lineage, ADR-049). SARIF surfaces the same value
on the rule descriptor `properties.version`.

## 4.14 Sibling evidence records (Unit 3)

`uncovered_critical` and `coverage_range` are first-class evidence type ids in
the closed set (`src/core/evidence.ts`). They surface in the JSON `evidence` map
generically (no special-casing in `json.ts`); consumers read them like any other
evidence record. SARIF does not re-emit evidence records.

## 4.15 Disambiguation (Unit 3)

`analysisStatus` / `evaluationStatus` / exit-code combinations distinguish:
findings vs clean evaluation vs incomplete analysis vs operational error (see
`docs/exit-codes.md`). A finding-less report with `evaluationStatus: FAILED`
means the engine reached no verdict, not a clean pass.

## 4.16 Provenance and finding identity (P2.4 implemented, P2.5 schema declared, ADR-051/ADR-052)

A versioned provenance specification lives in `docs/provenance-contract.md`
(contract v1; ADR-051) and the finding identity contract in
`docs/finding-identity-contract.md` (contract v1; ADR-052). P2.4 implements the
result-level fields on the wire at `0.6` additive (`schemaVersion` stays `0.6`,
0.5 lineage, ADR-049; existing keys keep their relative order): `evidence_id`,
`origin`, location range ends, finding `evidence_refs`, `evaluation`, and
`finding_identity`, test `test_case`, envelope `repository` and `config`, the
run-log index `logSchemaVersion: 2` linkage fields (`run_identity`,
`source_revision`, `config_fingerprint`; local artifact, not the wire), and the
sidecar command scrub. Behavior-changing items: finding-level
`provenance`/`availability` are now omitted when referenced records disagree,
and the provenance manifest `command` is secret-scrubbed (`scrubCommand` in
`src/provenance.ts`). Integrity/privacy tests (P2.6) live in
`tests/reporters/provenance-integrity.test.ts` (cross-artifact validator,
negative fixtures, secret scan) and `tests/ea4-provenance.test.ts` (env-leak
guard).

**Schema declaration (P2.5).** `schemas/checktest-report.schema.json` now
declares every P2.4/P2.5 key as an **optional additive** key (never added to
`required`, so pre-P2.4 0.6 reports still validate):

- top-level envelope: `repository` (`$defs.repositoryContext`), `config`
  (`$defs.configContext` with `fingerprint` pattern `^sha256:[0-9a-f]{64}$` and
  `$defs.configSummary`);
- evidence record: `evidence_id`, `origin` (`$defs.evidenceOrigin`, closed v1
  enum including the reserved `test_runner`/`other` values); location
  `end_line`/`end_column` with `dependentRequired` enforcing the complete pair;
- finding: `evaluation` (`$defs.findingEvaluation` + `$defs.findingLimitation`),
  `evidence_refs`, `finding_identity` (`$defs.findingIdentity` +
  `$defs.findingIdentitySubject`; reserved `body_hash` declared optional);
- test identity: `test_case`.

The schema stays descriptive and version `0.6`: both schema consts, the
reporter constant (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`) and the
sandbox emitter all remain `0.6` together. The ADR-047 envelope-field condition
for the top-level additions (`repository`, `config`) is discharged by ADR-051
(the owner ADR) at the existing 0.6 envelope point (plan Binding Decision §2);
no 0.6→0.7 bump is taken because no existing key changes meaning. `run_identity`
remains **undeclared** in the schema (ADR-047; Binding Decision §3) and is
tolerated through `additionalProperties: true`. Unknown-key tolerance holds at
every level (ADR-042); `tests/reporters/contract-schema.test.ts` pins the
declaration, the valid/invalid cases (malformed fingerprint, half-range, bad
enums), and old-consumer reports without the new keys. Worked examples are in
§4.17.

Contract summary (semantics in `docs/provenance-contract.md`):

- Ten dimensions: subject identity (adds optional `repository {id?, revision?}`;
  test-case identity named by P2.3 as `test_case`), source location (adds optional
  `end_line`/`end_column`), evidence identity (`evidence_id`), evidence origin
  (`origin` enum; `Provenance` `DIRECT`/`DERIVED`/`EXTERNAL` frozen), collector
  identity (`collector_version: ""` is the unknown-version sentinel;
  `adapter` required when an adapter ran), rule identity (unchanged),
  configuration context (optional envelope `config {fingerprint, summary?}`;
  no secrets/env/absolute paths/raw argv; sidecar `command` scrubbed),
  evaluation context (optional finding `evaluation {applicability,
sufficiency, reason_code, limitations?}`), structured limitations
  (`evaluation.limitations[]`; rule-metadata `limitations` string frozen and
  distinct), and run identity (existing deterministic `run_identity {id,
revPinned}`; undeclared in schema per ADR-047 and Binding Decision §3;
  execution-unique identity stays outside the report body).
- Evidence references: findings add optional `evidence_refs: string[]`
  resolving to `evidence_id`s in the same scope; dangling, duplicate, or
  cross-scope refs are integrity errors. The frozen `evidence` type-id list is
  retained.
- Reason codes: one namespace shared with `NO_ADAPTER_MATCHED`; finding codes
  at `ruleResults[].evaluation.reason_code`; one documented meaning per code;
  missing evidence never maps to a negative verdict.
- Seven concepts stay separate: analysis execution status, scope completeness,
  evidence collection status, rule applicability, rule evaluation status, rule
  outcome, and workflow/policy disposition (not in the report).
- Compatibility classifications per proposed change, valid/invalid fixture
  plans, and complete/incomplete/no-adapter example plans are in
  `docs/provenance-contract.md` §7. Top-level envelope additions (`config`,
  `repository`) trigger the ADR-047 envelope-field condition; nested optional
  additions are additive at 0.6; behavior-changing items are marked as such
  and never called additive-only. SARIF provenance additions are JSON-only
  (SARIF 2.1.0 unchanged).

## 4.17 Worked provenance examples (P2.5)

Three worked examples produced by the real serializer (`toJson` in
`src/reporters/json.ts`) through the CLI. Long repeated fields (`capabilities`,
evidence `coverage` arrays, `rules[]`) are omitted from the excerpts; every
shown key and value is verbatim output. The complete/incomplete excerpts show
the flattened `ruleResults[]` finding; the same finding appears under
`testResults[]`, and its `evidence_refs` resolve in that declaration's
`evidence` map (the per-declaration `evidence_id` is
`<test.id>:<type>`).

### Complete report (PASS, all provenance dimensions present)

Produced by:

```
npx tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-24-vitest-standard/sample.test.ts --rule CT-INT-001 --type UNIT --source-revision 4f2c9a1
```

```json
{
  "schemaVersion": "0.6",
  "repository": { "revision": "4f2c9a1" },
  "config": {
    "fingerprint": "sha256:a6340ec47702caadb17eba414a7b7c83888daf46e621789d64db2743c0862d4f",
    "summary": {
      "rules": ["CT-INT-001"],
      "type": "UNIT",
      "adapter": "typescript-jest-adapter"
    }
  },
  "evidence": {
    "assertion_count": {
      "value": 1,
      "availability": "KNOWN",
      "provenance": "DIRECT",
      "source": "typescript-jest-adapter",
      "collector_version": "0.1.0",
      "scope": "test-body",
      "location": { "file": "tests/fixtures/ct-int-001/case-24-vitest-standard/sample.test.ts", "line": 5 },
      "evidenceStrength": "EXECUTION_ESTABLISHED",
      "evidence_id": "file:assertion_count",
      "origin": "static_collector"
    }
  },
  "ruleResults": [
    {
      "rule_id": "CT-INT-001",
      "result": "PASS",
      "evidence": ["assertion_count"],
      "ruleStatus": "active",
      "provenance": "DIRECT",
      "availability": "KNOWN",
      "test_id": "tests/fixtures/ct-int-001/case-24-vitest-standard/sample.test.ts#it@4:0",
      "completeness": "COMPLETE",
      "evaluation": {
        "applicability": "APPLICABLE",
        "sufficiency": "SUFFICIENT",
        "reason_code": "THRESHOLD_SATISFIED"
      },
      "evidence_refs": ["tests/fixtures/ct-int-001/case-24-vitest-standard/sample.test.ts#it@4:0:assertion_count"],
      "finding_identity": {
        "finding_id": "v1|CT-INT-001|tests%2Ffixtures%2Fct-int-001%2Fcase-24-vitest-standard%2Fsample.test.ts|vitest|it||adds%20two%20numbers|",
        "status": "resolved",
        "basis": "declaration",
        "confidence": "medium",
        "subject": {
          "file": "tests/fixtures/ct-int-001/case-24-vitest-standard/sample.test.ts",
          "framework": "vitest",
          "kind": "it",
          "name": "adds two numbers"
        }
      },
      "ruleVersion": "1.0"
    }
  ]
}
```

### Incomplete report (INDETERMINATE — missing evidence is never negative)

Produced by:

```
npx tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts --rule CT-INT-001 --type UNIT
```

The evidence value is `0` but `availability` is `UNKNOWN` and the collection is
`PARTIAL`: the finding is `INDETERMINATE` with `sufficiency: "INSUFFICIENT"`
and a structured `limitations` entry — never a rule `FAIL`.

```json
{
  "schemaVersion": "0.6",
  "completeness": "INCOMPLETE",
  "evidence": {
    "assertion_count": {
      "value": 0,
      "availability": "UNKNOWN",
      "provenance": "DIRECT",
      "source": "typescript-jest-adapter",
      "collector_version": "0.1.0",
      "scope": "test-body",
      "reason": "1 assertion-like construct(s) could not be classified: expect(1 + 1)[matcher](2) — computed matcher cannot be resolved statically",
      "location": {
        "file": "tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts",
        "line": 11
      },
      "evidenceStrength": "UNSUPPORTED",
      "evidence_id": "file:assertion_count",
      "origin": "static_collector"
    }
  },
  "ruleResults": [
    {
      "rule_id": "CT-INT-001",
      "result": "INDETERMINATE",
      "evidence": ["assertion_count"],
      "ruleStatus": "active",
      "provenance": "DIRECT",
      "availability": "UNKNOWN",
      "test_id": "tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts#it@9:0",
      "completeness": "INCOMPLETE",
      "evaluation": {
        "applicability": "APPLICABLE",
        "sufficiency": "INSUFFICIENT",
        "reason_code": "EVIDENCE_INCOMPLETE",
        "limitations": [
          {
            "kind": "partial",
            "reason_code": "EVIDENCE_INCOMPLETE",
            "detail": "coverage.status PARTIAL below required COMPLETE"
          }
        ]
      },
      "evidence_refs": ["tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts#it@9:0:assertion_count"],
      "finding_identity": {
        "finding_id": "v1|CT-INT-001|tests%2Ffixtures%2Fct-int-001%2Fcase-09-partial-collection%2Fsample.test.ts|jest|it||uses%20a%20computed%20matcher|",
        "status": "resolved",
        "basis": "declaration",
        "confidence": "medium",
        "subject": {
          "file": "tests/fixtures/ct-int-001/case-09-partial-collection/sample.test.ts",
          "framework": "jest",
          "kind": "it",
          "name": "uses a computed matcher"
        }
      },
      "ruleVersion": "1.0"
    }
  ]
}
```

### No-adapter envelope (nothing analyzed — no fabricated provenance)

Produced by `checktest check --test sample.test.xyz` (exit 2). Provenance
fields are absent because nothing was analyzed; `$defs.noAdapterEnvelope`
stays unchanged.

```json
{
  "kind": "check",
  "schemaVersion": "0.6",
  "analysisStatus": "UNSUPPORTED",
  "evaluationStatus": "FAILED",
  "completeness": "NOT_APPLICABLE",
  "reasonCode": "NO_ADAPTER_MATCHED",
  "reason": "no adapter matched for sample.test.xyz; run 'checktest doctor --test sample.test.xyz' to inspect dispatch, or force an adapter with --adapter <id>",
  "test": {
    "file": "sample.test.xyz"
  },
  "ruleResults": [],
  "testResults": [],
  "summary": {
    "total": 0,
    "pass": 0,
    "fail": 0,
    "indeterminate": 0,
    "not_applicable": 0,
    "failed": 0
  }
}
```

## 4.18 Baseline artifact (P3.1 design; P3.2 create/validate/atomic implemented — not report wire)

The baseline contract is specified in
[docs/baseline-contract.md](./baseline-contract.md) (contract v1,
`baselineFormatVersion: 1`; ADR-053, implemented 2026-12-17). A baseline is
a **separate local JSON artifact** (default `.checktest/baseline.json`,
explicit path override), not a `check` report variant: this contract adds no
report envelope field, no report key, and no wire-version change
(`schemaVersion` stays `0.6`; existing report bytes are unchanged). The
baseline embeds the report's existing `finding_identity` object shape
(ADR-052), the `repository` and `config` envelope shapes (ADR-051), and
compact evidence provenance fields; it is created, validated, compared, and
updated only by the explicit `baseline` operations defined by the contract
(P3.2 implements `create`, `validate`, `compare`, and `update`; P3.3/P3.4 add
the nine comparison categories and the eight-input comparability gate, so
`compare` reports `COMPARABLE` / `PARTIAL` / `NOT_COMPARABLE` with counts and
per-finding entries). P3.5 adds the dedicated comparison reporter
(`src/baseline/report.ts`): JSON and a human-readable summary rendered from
the same `ComparisonResult` (they agree on counts and entries; the JSON
envelope keeps `schemaVersion` at `0.6`); its shape is not part of the `check`
report wire defined here.
