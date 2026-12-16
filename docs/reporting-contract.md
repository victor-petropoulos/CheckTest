# Reporting contract — schemaVersion 0.6

Authoritative wire contract for `checktest check` output. The implementation is
the source of truth (`src/reporters/json.ts`, `src/reporters/sarif.ts`,
`src/cli.ts`); the machine-readable companion is
[`schemas/checktest-report.schema.json`](../schemas/checktest-report.schema.json)
(JSON Schema Draft 2020-12), validated by
[`tests/reporters/contract-schema.test.ts`](../tests/reporters/contract-schema.test.ts)
against the golden fixtures.

Stability policy: the wire version stays `0.6` (0.5 lineage, ADR-049)
(ADR-042 (lines 19-25), product contract §3). Version 0.6 is
**additive only**: optional keys append after fixed keys, nothing is removed,
renamed or reshaped, existing JSON and SARIF reports stay byte-identical, and the
version is bumped only when the report shape changes meaningfully — never per
run. Exit codes carry no fourth value. See
[exit-codes.md](./exit-codes.md) for the standalone matrix.

## 4.1 JSON envelope

The report object is assembled literally, in this key order, so the same input
serializes byte-identically (`src/reporters/json.ts:369-432`).

| Key                | Presence | Type                                              | Meaning                                                                                                        |
| ------------------ | -------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `test`             | required | object `{id,name,file,language,framework?,type?}` | Identity of the analyzed file (`json.ts:370-380`).                                                             |
| `analysisStatus`   | required | `SUCCESS` \| `UNSUPPORTED` \| `FAILED`            | Whether the collector could analyze the input at all (`src/core/analysis.ts:11-18`).                           |
| `evaluationStatus` | required | `EVALUATED` \| `FAILED`                           | Whether the engine reached a verdict (`src/core/result.ts:36-41`); `FAILED` means **no verdict was produced**. |
| `completeness`     | required | `COMPLETE` \| `INCOMPLETE` \| `NOT_APPLICABLE`    | Evidence completeness (`analysis.ts:20-25`), independent of verdicts.                                          |
| `scope`            | required | string                                            | Analysis construct scanned (e.g. `test-body`), not the subject.                                                |
| `test_type`        | required | object `{value,source}`                           | Declared/classified type; `source` is `EXPLICIT`, `INFERRED` or `DEFAULT` (`analysis.ts:27-47`).               |
| `capabilities`     | required | object `id -> AVAILABLE\|PARTIAL\|UNAVAILABLE`    | Named collector capabilities (`analysis.ts:67-71`).                                                            |
| `evidence`         | required | object `type -> evidence record`                  | File-level aggregate evidence (`json.ts:391-393`); see §4.3.                                                   |
| `ruleResults`      | required | array of findings                                 | Flattened authoritative findings list in scope order (`json.ts:397-408`); see §4.5.                            |
| `schemaVersion`    | required | `"0.6"`                                           | Wire version (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`, emitted in `toJson`).                        |
| `testResults`      | required | array of per-test records                         | One record per evaluated declaration (`json.ts:361`); see §4.2.                                                |
| `summary`          | required | object of counters                                | Verdict counts across scopes (`json.ts:234-259`, `:430`); see §4.7.                                            |
| `rules`            | optional | array of per-rule sub-reports                     | Multi-rule sub-reports (`toJson` in `json.ts`, built by `buildRuleReports` in `cli.ts`); see below.             |
| `adapter`          | optional | string                                            | Id of the adapter that produced the analysis (`json.ts:422`, ADR-035).                                         |
| `decidedBy`        | optional | `flag` \| `manifest` \| `extension`               | Dispatch layer that selected the adapter (`json.ts:423`, `analysis.ts:126`).                                   |
| `deprecatedSince`  | optional | string                                            | Version in which the evaluated rule was deprecated (`json.ts:428`); present-only.                              |
| `kind`             | optional | string                                            | Present only on the no-adapter envelope variant, value `"check"`; a normal check report omits it.              |
| `reasonCode`       | optional | string                                            | Present only on the no-adapter envelope, value `"NO_ADAPTER_MATCHED"`.                                         |
| `reason`           | optional | string                                            | Human-readable no-adapter explanation; findings carry their own reasons.                                       |

`rules[]` is present only when more than one rule was evaluated (`toJson` in
`src/reporters/json.ts`, entries built by `buildRuleReports` in `src/cli.ts`).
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
stdout on the default format (`src/cli.ts:686-701`) and returns exit 2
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

| Field              | Presence | Type                                    | Meaning                                                                                    |
| ------------------ | -------- | --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `test`             | required | `{id,name,line,declaration,framework?}` | Declaration identity (`analysis.ts:82-93`). `id` is `<file>#<declaration>@<line>:<index>`. |
| `analysisStatus`   | required | enum                                    | This declaration's collector status.                                                       |
| `evaluationStatus` | required | enum                                    | This scope's engine reach.                                                                 |
| `completeness`     | required | enum                                    | This scope's evidence completeness.                                                        |
| `evidence`         | required | object `type -> evidence record`        | This declaration's evidence only.                                                          |
| `ruleResults`      | required | array of findings                       | This scope's findings; empty when aborted, never a stand-in.                               |
| `deprecatedSince`  | optional | string                                  | Present-only rule deprecation version.                                                     |

Absent and empty are different states. An envelope that supplied `tests: []`
yields **zero scopes**: `testResults` is empty, `evaluationStatus` is `FAILED`
(no verdict), and the CLI exits 2 (`src/cli.ts:838-856`). A legacy envelope
with no per-test collection keeps the single subject-level fallback; that
fallback verdict is never copied onto a declaration
(`src/reporters/json.ts:363-366`).

## 4.3 Evidence records

`evidence` and each `testResults[].evidence` are maps keyed by evidence type
(`assertion_count`, `line_coverage`, `mutation_score`, `unestablished_assertion`).
The key names the type, so the serialized record deliberately omits `type`
(`src/reporters/json.ts:77-83`).

| Field                                                 | Presence           | Meaning                                                                                                                      |
| ----------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `value`                                               | required, nullable | `null` when the producer had no value — never a vanished key, so the field set never depends on what the collector knew.     |
| `availability`                                        | required           | `KNOWN` \| `UNKNOWN` \| `NOT_APPLICABLE`; whether the value could be decided.                                                |
| `provenance`                                          | required           | `DIRECT` \| `DERIVED` \| `EXTERNAL`; where it came from, not confidence.                                                     |
| `source`                                              | required           | Collector/provider id.                                                                                                       |
| `collector_version`                                   | required           | Constant version string; no timestamps by design.                                                                            |
| `scope`                                               | required           | Analysis construct scanned (e.g. `test-body`). It never says which test or file the value belongs to.                        |
| `coverage`                                            | required           | `{status, supported_frameworks[], supported_assertion_forms[]}`.                                                             |
| `reason`                                              | optional           | Required whenever the value is unknown/partial/unavailable.                                                                  |
| `location`                                            | optional           | `{file,line,column?}`; never fabricated.                                                                                     |
| `conflicts`                                           | optional           | Populated only when providers disagree; each entry `{value,source,provenance,collector_version}`. An empty array is dropped. |
| `provider`, `provider_version`, `source_revision`     | optional           | External provenance; only meaningful with `provenance: EXTERNAL`.                                                            |
| `unestablished_assertions`, `unclassified_constructs` | optional           | `{count,reasons[]}` on per-declaration records.                                                                              |
| `property_based`                                      | optional           | Present-only when property-based cases were detected.                                                                        |
| `evidenceStrength`                                    | optional           | `SYNTAX_OBSERVED` \| `EXECUTION_ESTABLISHED` \| `UNSUPPORTED`; never a substitute for `availability`.                        |

**Attribution and mutation.** Subject attribution is structural: a file-level
record sits in the envelope `evidence` map, a per-declaration record sits in
`testResults[].evidence`. There is no test-attribution field on a record; adding
one would require a schema-version bump (`src/core/evidence.ts:141-164`).
Mutation evidence is **file-level only** (`src/cli.ts:799`): `mutation_score`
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

| Field                                                | Presence | Meaning                                                                           |
| ---------------------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| `rule_id`                                            | required | Rule identity.                                                                    |
| `result`                                             | required | `PASS` \| `FAIL` \| `INDETERMINATE` \| `N/A`.                                     |
| `reason`                                             | required | Why. Always present — no silent verdicts (`src/core/result.ts:77`).               |
| `evidence`                                           | required | Evidence **type ids** consulted, in evaluation order — not records.               |
| `ruleStatus`                                         | required | `active` \| `draft` \| `deprecated` — the rule's lifecycle state.                 |
| `description`, `rationale`, `limitations`, `docsUrl` | optional | Copies of the rule's metadata; present-only.                                      |
| `evidenceStrength`                                   | optional | Strength of the evidence the verdict rests on.                                    |
| `provenance`, `availability`                         | optional | Derived from the referenced evidence record; omitted when none exists.            |
| `test_id`                                            | optional | Present only for a per-test scope; absent on subject-level and mutation findings. |
| `completeness`                                       | optional | Completeness of the scope that produced the verdict.                              |
| `location`                                           | optional | `{file,line,column?}`; copied when known, never fabricated.                       |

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
own `$schema`/`version`), the subject `test` block, `scope`, `test_type`,
`capabilities`, the full evidence maps, per-test `testResults[]`, `summary`
counters, `adapter`/`decidedBy`, envelope `deprecatedSince`, the no-adapter
envelope, and every evidence field except `evidenceStrength`. Consumers needing
full evidence must read JSON.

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
overwrites the previous one (`src/cli.ts:130`, `:192-194`), and one check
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
adapter matched); exit 1 = usage error or crash (`src/cli.ts:15-27`,
`:856`). A rule FAIL and an UNSUPPORTED analysis keep exit 0. Full matrix with
source anchors: [exit-codes.md](./exit-codes.md).

## 4.9 Compatibility policy

- `schemaVersion` stays `"0.6"` (0.5 lineage, ADR-049) for this contract. No field is removed, renamed
  or reshaped; new fields are optional and appended (ADR-042:19-25).
- Consumers that check `schemaVersion` first and ignore unknown keys need no
  migration when later additive fields appear (ADR-042:29).
- Existing JSON and SARIF golden reports remain byte-identical; the no-adapter
  envelope fills a path that previously emitted no stdout.
- Validation: the published schema describes the shipped shape, including
  unknown-key tolerance. Consumers may validate a report against it, but should
  treat validation as a compatibility check, not a gate on the producer's
  version.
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
  `src/cli.ts:1074-1079`) and recomputes through the same `runIdentity` used by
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

Commands and exit codes are defined in `src/cli.ts` (USAGE block) and
`docs/exit-codes.md`. Exit codes carry no fourth value (ADR-019/029/042).

Commands:

- `checktest` (default) / `checktest check` — run analysis on `--test <path>`.
- `checktest doctor [--json] [--test <path>] [--adapter <id>] [--config <path>]` — read-only diagnostics.
- `checktest explain --rule <id> [--json]` — explain a registered rule.
- `checktest mutation-sandbox init [--dir <path>] [--json]` — prepare a sandbox.

Exit codes: `0` = at least one scope reached EVALUATED (any verdict, including FAIL); `2` = the single no-verdict bucket (all scopes aborted, zero scopes, no adapter matched); `1` = usage error or crash. See §4.8 and `docs/exit-codes.md`.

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
