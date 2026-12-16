/**
 * JSON reporter (plan task 6; SPEC:226-279 + 386-401).
 *
 * Serialization ONLY. This module turns an `AnalysisOutput` and the engine's
 * findings into a string. It never evaluates a rule, never reads a file and
 * never decides anything — the composition point (`src/cli.ts`) owns all wiring
 * (plan task-6 seam: "zero evaluation logic; owning layers: collector/engine/
 * reporter").
 *
 * Shape: the SPEC's flat report envelope (SPEC:386-401) carrying the subject,
 * evidence and rule results produced upstream. `analysisStatus`,
 * `evaluationStatus` and `completeness` stay at the TOP level and separate from
 * `ruleResults` (SPEC:366) — an aborted evaluation reports
 * `evaluationStatus: FAILED` and an EMPTY `ruleResults` array, never a synthetic
 * verdict, and never a bare INDETERMINATE that a consumer could mistake for a
 * rule which ran (SPEC:405). The engine decides that status; this module only
 * serializes it.
 *
 * Per-test records (plan task 7): `testResults[]` carries one entry per
 * declaration the collector located, each with its own identity, analysis
 * status, evidence and findings, and `summary` counts the verdicts across the
 * scopes. Both are appended LAST, so a consumer reading the original keys sees
 * unchanged bytes. `ruleResults` is the flattened list — one authoritative
 * flattening, no file-level aggregate beside it.
 *
 * Determinism (plan §1, D9): no clock, no timestamps, no environment reads.
 * Key order is the literal construction order below, and `JSON.stringify`
 * preserves creation order for non-numeric keys, so the same input always
 * serializes byte-identically.
 */

import { createHash } from 'crypto';
import { relative } from 'path';
import { AnalysisOutput, Completeness, TestScopeResult } from '../core/analysis';
import { evaluationScopes } from './common';
import { EvidenceConflict, EvidenceLocation, EvidenceRecord } from '../core/evidence';
import { EvaluationResult, EvaluationStatus, RuleFinding, RuleResult, TestEvaluation } from '../core/result';

/** Free-form JSON object; every level is assembled explicitly, in order. */
type Json = Record<string, unknown>;

/**
 * Wire-contract version of the report envelope (plan task 7). A consumer that
 * reads `testResults`/`summary` can check this without guessing which keys
 * exist. Bumped only when the shape changes meaning — never per run, never with
 * a timestamp.
 *
 * 0.5 adds the OPTIONAL `adapter`/`decidedBy` envelope fields (ADR-035):
 * additive only — nothing removed, nothing renamed — so a consumer reading the
 * original keys sees unchanged bytes, and a consumer reading the new keys
 * checks `schemaVersion` first.
 */
export const REPORT_SCHEMA_VERSION = '0.6';

function locationJson(location: EvidenceLocation): Json {
  return {
    file: location.file,
    line: location.line,
    column: location.column,
  };
}

function setIfPresent(target: Json, key: string, value: unknown): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

function serializeConflict(conflict: EvidenceConflict): Json {
  return {
    // JSON has no `undefined`; absent and null are the same wire value.
    value: conflict.value === undefined ? null : conflict.value,
    source: conflict.source,
    provenance: conflict.provenance,
    collector_version: conflict.collector_version,
  };
}

function serializeEvidence(record: EvidenceRecord): Json {
  // `type` is omitted on purpose: the key this record sits under already names
  // it (SPEC:250), so repeating it would be the only field needing a rename.
  const json: Json = {
    // A record that produced no value reports null rather than vanishing, so the
    // field set of an evidence item never depends on what the collector knew.
    value: record.value === undefined ? null : record.value,
    availability: record.availability,
    provenance: record.provenance,
    source: record.source,
    collector_version: record.collector_version,
    scope: record.scope,
    coverage: {
      status: record.coverage.status,
      supported_frameworks: [...record.coverage.supported_frameworks],
      supported_assertion_forms: [...record.coverage.supported_assertion_forms],
    },
  };
  // Appended after the fixed fields and only when present, so key order stays
  // identical for every record regardless of which optionals it carries.
  setIfPresent(json, 'reason', record.reason);
  if (record.location !== undefined) {
    json.location = locationJson(record.location);
  }
  // An empty conflicts array carries no information and is dropped; a populated
  // one preserves BOTH disagreeing values with their provenance (plan A4).
  if (record.conflicts !== undefined && record.conflicts.length > 0) {
    json.conflicts = record.conflicts.map(serializeConflict);
  }
  // DPC-4 (WP4.1): external provenance fields — emitted only when present.
  setIfPresent(json, 'provider', record.provider);
  setIfPresent(json, 'provider_version', record.provider_version);
  setIfPresent(json, 'source_revision', record.source_revision);
  // ADR-048 (task 7): the execution-proof attestation marker is the record's own
  // admission criterion, so it is serialized ON THE PROOF RECORD. The
  // pre-existing subject-level `per_test_run` run-scope marker stays unserialized
  // (CT-COV-001 precedent, tests/cli-coverage.test.ts).
  if (record.type === 'execution_proof' && record.per_test_run !== undefined) {
    json.per_test_run = record.per_test_run;
  }
  // Phase 3 (Unit A): per-declaration additive evidence fields — emitted only
  // when present (never as `{count:0, reasons:[]}`), so consumers reading
  // older records see unchanged bytes.
  if (record.unestablished_assertions !== undefined) {
    json.unestablished_assertions = record.unestablished_assertions;
  }
  if (record.unclassified_constructs !== undefined) {
    json.unclassified_constructs = record.unclassified_constructs;
  }
  if (record.mock_interception_unverified !== undefined) {
    json.mock_interception_unverified = record.mock_interception_unverified;
  }
  setIfPresent(json, 'property_based', record.property_based);
  // D10 (task 5): evidence record strength — present-when-present, never null.
  setIfPresent(json, 'evidenceStrength', record.evidenceStrength);
  // ADR-048 (plan D task 7): execution-proof fields — present-only, so consumers
  // reading older records see unchanged bytes.
  if (record.covered_assertion_lines !== undefined) {
    json.covered_assertion_lines = [...record.covered_assertion_lines];
  }
  setIfPresent(json, 'source_tier', record.source_tier);
  return json;
}

function serializeFinding(
  finding: RuleFinding,
  testId: string | null,
  evidence?: Readonly<Record<string, EvidenceRecord>>,
  completeness?: Completeness,
): Json {
  const json: Json = {
    rule_id: finding.rule_id,
    result: finding.result,
    reason: finding.reason,
    evidence: [...finding.evidence],
    // 5.6: the rule's lifecycle status travels WITH the finding. The JSON
    // report carries no rule descriptor of its own, so this is where a consumer
    // learns whether the verdict came from an active, draft or deprecated rule.
    // Appended AFTER the four original keys, so their order — and the bytes a
    // consumer reading them sees — is unchanged.
    ruleStatus: finding.ruleStatus,
  };
  // 6.2: self-contained fields copied straight off the RuleFinding (6.1).
  // Present-when-present (D11): omitted, never an empty string, when the rule
  // declared no such metadata.
  setIfPresent(json, 'description', finding.description);
  setIfPresent(json, 'rationale', finding.rationale);
  setIfPresent(json, 'limitations', finding.limitations);
  setIfPresent(json, 'docsUrl', finding.docsUrl);
  setIfPresent(json, 'evidenceStrength', finding.evidenceStrength);
  setIfPresent(json, 'ruleVersion', finding.ruleVersion);
  // 6.2: provenance/availability derived from the evidence record the finding
  // references (finding.evidence types + the scope's evidence map). Absent →
  // omitted, never fabricated.
  if (evidence !== undefined) {
    const record = finding.evidence.map((type) => evidence[type]).find((r) => r !== undefined);
    if (record !== undefined) {
      json.provenance = record.provenance;
      json.availability = record.availability;
    }
  }
  // Appended LAST and ONLY for a per-test scope: a subject-level (synthetic)
  // envelope keeps its exact four-key finding, byte for byte.
  if (testId !== null) {
    json.test_id = testId;
  }
  // 6.2: completeness derived from the scope's analysis summary. Absent →
  // omitted, never fabricated.
  if (completeness !== undefined) {
    json.completeness = completeness;
  }
  // B7 prerequisite: copy the finding location (if any) LAST, so the existing
  // key order is preserved and no position is fabricated. Column is dropped by
  // JSON.stringify when undefined, matching serializeEvidence.
  if (finding.location !== undefined) {
    json.location = locationJson(finding.location);
  }
  return json;
}

/** One finding, or none — an aborted scope carries no verdict, never a stand-in. */
function serializeFindings(
  finding: RuleFinding | null,
  testId: string | null,
  evidence?: Readonly<Record<string, EvidenceRecord>>,
  completeness?: Completeness,
): Json[] {
  return finding === null ? [] : [serializeFinding(finding, testId, evidence, completeness)];
}

/**
 * One declaration's slice of the report (plan task 7): its OWN identity, own
 * analysis status, own evidence and own findings. Nothing here is derived from
 * a sibling, so a per-test FAIL can never be masked by a file-level PASS and a
 * file-level FAIL can never be attributed to a test that did not earn it.
 */
function serializeTestResult(scope: TestScopeResult, evaluations: readonly TestEvaluation[]): Json {
  // Multi-rule runs supply one evaluation per (test, rule); the schema's
  // testResult.ruleResults is "This scope's findings" — ALL rules' verdicts
  // for this declaration, in rule order. A single-rule run supplies exactly
  // one evaluation, so its bytes are unchanged.
  const deprecatedSince = evaluations.find((e) => e.deprecatedSince !== undefined)?.deprecatedSince;
  return {
    test: {
      id: scope.test.id,
      name: scope.test.name,
      line: scope.test.line,
      declaration: scope.test.declaration,
      // Present-only (D7 idiom): key omitted when the test carries no per-test
      // framework attribution — never an empty string. Python adapter carries
      // per-test framework; TS adapter does not.
      ...(scope.test.framework !== undefined ? { framework: scope.test.framework } : {}),
    },
    analysisStatus: scope.analysis.status,
    // Same rule as the top-level envelope: EVALUATED wins if ANY rule's scope
    // produced a verdict.
    evaluationStatus: evaluations.some((e) => e.status === EvaluationStatus.EVALUATED)
      ? EvaluationStatus.EVALUATED
      : EvaluationStatus.FAILED,
    completeness: scope.analysis.completeness,
    evidence: Object.fromEntries(
      Object.entries(scope.evidence).map(([type, record]) => [type, serializeEvidence(record)]),
    ),
    ruleResults: evaluations.flatMap((evaluation) =>
      serializeFindings(evaluation.finding, evaluation.test?.id ?? null, scope.evidence, scope.analysis.completeness),
    ),
    // D7 (reviewer C1): the scope envelope carries the rule's deprecation
    // version, so the JSON report states it too. Present ONLY when the rule
    // declares one — the key is omitted, never an empty string. In a
    // multi-rule group the first rule in order that declares one wins —
    // scope-level deprecation identity.
    ...(deprecatedSince !== undefined ? { deprecatedSince } : {}),
  };
}

/**
 * Verdict counts across the evaluation scopes. `failed` is the scopes that did
 * NOT end in a clean PASS: a FAIL verdict plus a scope the engine aborted
 * (EvaluationStatus.FAILED), which has no verdict at all and so never appears
 * in the per-result counts.
 */
function summarize(scopes: readonly TestEvaluation[]): Json {
  const summary = {
    total: scopes.length,
    pass: 0,
    fail: 0,
    indeterminate: 0,
    not_applicable: 0,
    failed: 0,
  };
  for (const scope of scopes) {
    const finding = scope.finding;
    if (finding === null) {
      summary.failed += 1;
      continue;
    }
    if (finding.result === RuleResult.PASS) {
      summary.pass += 1;
    } else if (finding.result === RuleResult.FAIL) {
      summary.fail += 1;
      summary.failed += 1;
    } else if (finding.result === RuleResult.INDETERMINATE) {
      summary.indeterminate += 1;
    } else {
      summary.not_applicable += 1;
    }
  }
  return summary;
}

/**
 * Serialize one subject's analysis plus the engine's evaluation as
 * pretty-printed JSON.
 *
 * @param analysis envelope produced by the collector
 * @param evaluation the subject-level evaluation — used only when no per-test
 *   evaluation set is supplied, so a synthetic subject-level envelope keeps its
 *   exact previous bytes
 * @param evaluations one entry per `analysis.tests[]` declaration, in
 *   declaration order (`evaluateTests`); falls back to the single subject-level
 *   scope ONLY when `analysis.tests` is absent (a legacy envelope)
 */
export interface RuleReport {
  rule: string;
  // D7 present-only: the rule this sub-report pins; omitted when the rule
  // declares none (never an empty string).
  deprecatedSince?: string;
  ruleResults: Json[];
  summary: Json;
}

/**
 * EA-3 run identity (decision record jev/record/checktest-p2-ea3-field-run-identity-2026-11-27.md).
 * Deterministic composite over the DECLARED inputs only: canonical JSON with
 * sorted scope file paths, sorted selected rule ids and the source revision
 * when supplied. No clock, no randomness.
 */
export function runIdentity(
  files: readonly string[],
  rules: readonly string[],
  sourceRevision: string | undefined,
): { id: string; revPinned: boolean } {
  // Machine-portable canonicalization: scope paths are relativized to cwd —
  // the same normalization the reporter applies to rendered paths
  // (`tests/fixtures/...` in goldens, not `/Users/...`), so the id reproduces
  // on CI where absolute checkout paths differ. Same invocation shape =>
  // same id on every machine; the id claims no path-portability beyond cwd.
  const canonical = JSON.stringify({
    files: [...new Set(files.map((f) => relative(process.cwd(), f)))].sort(),
    rules: [...new Set(rules)].sort(),
    ...(sourceRevision !== undefined ? { source_revision: sourceRevision } : {}),
  });
  return {
    id: `run:${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`,
    revPinned: sourceRevision !== undefined,
  };
}

export function toJson(
  analysis: AnalysisOutput,
  evaluation: EvaluationResult,
  evaluations: readonly TestEvaluation[] = [],
  rules?: RuleReport[],
  ruleIds?: readonly string[],
): string {
  // shortcut: one shape of scope list — the per-test set when the envelope
  // SUPPLIED one, otherwise the single subject-level entry a legacy caller means.
  //
  // WP1.1 — ABSENT is not EMPTY. A legacy envelope with no `tests` field keeps
  // the documented subject-level fallback. An envelope that supplied the field
  // holds the engine's set AS GIVEN: zero evaluations means "no test was
  // evaluated", and re-materializing the subject scope here would rebuild the
  // synthetic `test: null` finding the evaluator deliberately refused to produce.
  //
  // NO-TESTS, EXPLICITLY (user_decisions UD-8, resolving DPC-2 on 2026-10-16): an
  // envelope carrying `tests: []` is the EMPTY case, so `scopes` is `[]` — zero
  // scopes, not one subject-level scope. That is the SAME "no verdict" bucket an
  // aborted evaluation occupies, which is why the `evaluationStatus` expression
  // below reads FAILED here. Read that FAILED as "the engine reached no
  // verdict", NOT as an analysis failure: `analysisStatus` stays SUCCESS because
  // the analysis itself completed, and no rule FAIL is emitted (`ruleResults`
  // stays empty). The CLI maps the same zero-scope case to exit 2.
  const scopes = evaluationScopes(analysis, evaluation, evaluations);

  // ABSENT is not EMPTY here either — this loop only decides WHICH declarations
  // get a record, never whether a scope exists that had none.
  const tests = analysis.tests === undefined ? [] : analysis.tests;

  // EA-3: identity over the declared, evaluated inputs. `rules` is the multi-rule
  // report; `ruleIds` is the single-rule path (CLI passes the evaluated rule id).
  const identity = runIdentity(
    [analysis.subject.file, ...tests.map((scope) => scope.test.id.split('#', 1)[0])],
    rules !== undefined && rules.length > 0 ? rules.map((r) => r.rule) : (ruleIds ?? []),
    analysis.evidence.coverage?.source_revision,
  );

  // Pair each declaration with EVERY per-test evaluation that names it, by
  // test id — never positionally. A multi-rule run concatenates per-rule scope
  // lists (cli.ts serializeReport `allScopes`) and file-level-only rules
  // synthesize a subject scope (test: null), so index pairing shifted the
  // testResults base and dropped/mislabeled declarations (F1/F2). Subject
  // scopes match no declaration id and are excluded here by construction: the
  // subject-level fallback is never copied onto a declaration (plan D1).
  //
  // Triage debt U1: one-pass grouping is O(R·N) over the R·N evaluations,
  // replacing the per-declaration `evaluations.filter` (O(R·N²)). Output is
  // byte-identical: the Map's per-id lists are built in evaluation iteration
  // order — the original order, i.e. rule order — and declarations are still
  // visited in `tests` order. Null-test (subject) evaluations are skipped by
  // construction, same predicate as the old filter.
  const evaluationsByTestId = new Map<string, TestEvaluation[]>();
  for (const e of evaluations) {
    if (e.test === null) continue;
    const bucket = evaluationsByTestId.get(e.test.id);
    if (bucket !== undefined) bucket.push(e);
    else evaluationsByTestId.set(e.test.id, [e]);
  }
  const testResults = tests.flatMap((scope) => {
    const perTest = evaluationsByTestId.get(scope.test.id);
    return perTest !== undefined && perTest.length > 0 ? [serializeTestResult(scope, perTest)] : [];
  });

  const report: Json = {
    test: {
      id: analysis.subject.id,
      name: analysis.subject.name,
      file: analysis.subject.file,
      language: analysis.subject.language,
      framework: analysis.subject.framework,
      ...(analysis.subject.manifestFramework !== undefined
        ? { manifestFramework: analysis.subject.manifestFramework }
        : {}),
      type: analysis.subject.type,
    },
    analysisStatus: analysis.analysis.status,
    // The engine's own reach: a verdict was produced, or the evaluation aborted.
    // Over several scopes, EVALUATED wins if ANY scope produced a verdict.
    evaluationStatus: scopes.some((scope) => scope.status === EvaluationStatus.EVALUATED)
      ? EvaluationStatus.EVALUATED
      : EvaluationStatus.FAILED,
    completeness: analysis.analysis.completeness,
    scope: analysis.analysis.scope,
    test_type: analysis.analysis.test_type,
    capabilities: analysis.capabilities,
    evidence: Object.fromEntries(
      Object.entries(analysis.evidence).map(([type, record]) => [type, serializeEvidence(record)]),
    ),
    // Flattened, in scope order: one authoritative list. There is deliberately
    // NO separate file-level aggregate verdict beside it — an aggregate PASS
    // next to a per-test FAIL is the same leak (plan task 7, open question).
    ruleResults: scopes.flatMap((scope) => {
      const testScope =
        scope.test === null || analysis.tests === undefined
          ? undefined
          : analysis.tests.find((t) => t.test.id === scope.test?.id);
      const evidence =
        scope.test === null ? analysis.evidence : testScope !== undefined ? testScope.evidence : analysis.evidence;
      const completenessValue =
        scope.test === null
          ? analysis.analysis.completeness
          : testScope !== undefined
            ? testScope.analysis.completeness
            : analysis.analysis.completeness;
      return serializeFindings(scope.finding, scope.test?.id ?? null, evidence, completenessValue);
    }),
    // Everything below is appended LAST so a consumer reading only the original
    // keys above sees unchanged bytes. The two optional dispatch keys sit
    // inside that block, between `schemaVersion` and the per-test keys.
    schemaVersion: REPORT_SCHEMA_VERSION,
    // EA-3: deterministic run identity. Additive key, ALWAYS present on every
    // JSON report path through toJson (reviewer A1: 'optional' would be a
    // misnomer); tolerated by consumers via the schema's ignore-unknown-keys
    // contract (schemas/checktest-report.schema.json additionalProperties).
    run_identity: identity,
    // ADR-035: the dispatch decision travels with the envelope. Both keys are
    // OPTIONAL and additive — present only when the analysis carries them — and
    // they sit between `schemaVersion` and the per-test keys, so a consumer
    // reading the original keys still sees them in the same order.
    ...(analysis.adapter !== undefined ? { adapter: analysis.adapter } : {}),
    ...(analysis.decidedBy !== undefined ? { decidedBy: analysis.decidedBy } : {}),
    // D7 (reviewer C1): the SUBJECT envelope's deprecation version, on the
    // report envelope. JSON has no rule descriptor, so this is the JSON-native
    // home of the rule's deprecation version (SARIF puts the same fact on its
    // rule descriptor). Present ONLY when the evaluated rule declares one.
    ...(evaluation.deprecatedSince !== undefined ? { deprecatedSince: evaluation.deprecatedSince } : {}),
    testResults,
    summary: summarize(scopes),
    ...(rules !== undefined && rules.length > 1 ? { rules } : {}),
  };
  return JSON.stringify(report, null, 2);
}
