/**
 * SARIF 2.1.0 reporter (WP4.3, roadmap:1157-1184).
 *
 * Serialization ONLY, exactly like `json.ts`: this module turns the engine's
 * findings into a SARIF log string. It never evaluates a rule, never reads a
 * file and never decides anything — the composition point (`src/cli.ts`) owns
 * all wiring. Like `json.ts` it imports nothing from `src/core/evaluation`.
 *
 * Decisions this reporter encodes (each is a roadmap acceptance criterion):
 *
 *   severity ≠ result. Each result's `level` is derived from the RULE RESULT
 *   alone, through the documented, total table `SARIF_LEVEL_BY_RESULT`. The
 *   rule's own declared severity is recorded SEPARATELY at
 *   `runs[0].tool.driver.rules[].properties.severity`, and the raw result is
 *   preserved at `results[].properties.result`. Nothing is conflated, so a rule
 *   of severity 'error' that FAILs still maps to level 'warning'.
 *
 *   levels are valid SARIF. The 2.1.0 schema (fetched from
 *   https://json.schemastore.org/sarif-2.1.0.json) constrains `result.level` to
 *   ["none","note","warning","error"]. There is no "info" level, so an
 *   INDETERMINATE verdict maps to 'note' rather than a level a strict validator
 *   would reject.
 *
 *   diagnostics are not findings (roadmap task 5). An UNSUPPORTED or FAILED
 *   analysis is a property of the RUN, never a synthetic rule result: the
 *   analysis/evaluation status and completeness live at `runs[0].properties`,
 *   and `results[]` carries exactly the engine's rule findings (empty when the
 *   engine reached no verdict). No diagnostic is ever emitted as a result.
 *
 *   locations are honest AND carry the test identity. A result that belongs to
 *   a test declares that test in `results[].properties.testId` and reports the
 *   location the TEST ID encodes (`<file>#<declaration>@<line>:<index>` ->
 *   `artifactLocation.uri` = file, `region.startLine` = line), so a consumer can
 *   attribute the verdict to the exact declaration. A subject-level result (no
 *   test) keeps the finding's own source location — copied from the evidence
 *   record that produced the verdict (B7 prerequisite, commit 347a04f). A
 *   position is never fabricated: no location means no `locations` key.
 *
 * Determinism (plan §1, D9): no clock, no timestamps, no environment reads.
 * `JSON.stringify` preserves the literal construction order below, so the same
 * input always serializes byte-identically.
 */

import { AnalysisOutput, TestIdentity } from '../core/analysis';
import { EvidenceLocation } from '../core/evidence';
import { EvaluationResult, EvaluationStatus, RuleFinding, RuleResult, TestEvaluation } from '../core/result';
import { RuleMetadata } from '../core/rule';
import { evaluationScopes } from './common';
// shortcut: the collector's version IS the tool version — one source of truth
// (support.ts:40), not a second constant to keep in sync. This is a constant-only
// import; `support.ts` also imports `typescript`, which the CLI already loads.
import { COLLECTOR_VERSION } from '../adapters/typescript/support';

/** The SARIF format version this reporter emits. */
export const SARIF_VERSION = '2.1.0';

/** The canonical 2.1.0 schema URI (json.schemastore.org; checkchange 0.5.1+ accepts it). */
export const SARIF_SCHEMA_URI = 'https://json.schemastore.org/sarif-2.1.0.json';

/** The producer name recorded on the driver. */
export const SARIF_TOOL_NAME = 'CheckTest';

/** Free-form JSON object; every level is assembled explicitly, in order. */
type Json = Record<string, unknown>;

/** The four levels SARIF 2.1.0 permits for a result. */
export type SarifLevel = 'none' | 'note' | 'warning' | 'error';

/**
 * The documented result → level table (THE non-conflation boundary). `level` is
 * a property of the RESULT, never of the rule's declared `severity`. Total over
 * `RuleResult`, and every value is in the SARIF 2.1.0 enum.
 *
 *   FAIL          → warning  (a decided failure the CLI does not gate on)
 *   INDETERMINATE → note     (not "info": SARIF has no such level)
 *   PASS          → none
 *   N/A           → none
 */
export const SARIF_LEVEL_BY_RESULT: Readonly<Record<RuleResult, SarifLevel>> = {
  [RuleResult.FAIL]: 'warning',
  [RuleResult.INDETERMINATE]: 'note',
  [RuleResult.PASS]: 'none',
  [RuleResult.N_A]: 'none',
};

/** A SARIF physicalLocation: the file uri plus a line-only (or line+column) region. */
function physicalLocation(location: EvidenceLocation): Json {
  // Column is absent on every shipped record (WP4.3 audit: line-only producers);
  // it is emitted only when actually known, so a region never carries a null column.
  const region: Json =
    location.column === undefined
      ? { startLine: location.line }
      : { startLine: location.line, startColumn: location.column };
  return {
    physicalLocation: {
      artifactLocation: { uri: location.file },
      region,
    },
  };
}

/**
 * The test-id contract (docs/limitations.md §26): `<file>#<declaration>@<line>:<index>`.
 *
 * A SARIF result's location is the id's OWN file:line — the DECLARATION the
 * result belongs to — so the standard `locations` field identifies the test,
 * not merely the assertion the evidence happened to point at. The file is
 * everything before the first '#'; the line is the number the trailing
 * `@<line>:<index>` carries (the LAST such pair, so a test name containing '@'
 * still parses). An id that does not match yields undefined: the caller then
 * falls back to the finding's own location, and no position is ever fabricated.
 */
const TEST_ID_LOCATION = /^([^#]*)#.*@(\d+):\d+$/;

/** The id's own file:line as a SARIF physicalLocation; undefined when unparsable. */
function identityLocation(id: string): Json | undefined {
  const match = TEST_ID_LOCATION.exec(id);
  if (match === null) {
    return undefined;
  }
  return {
    physicalLocation: {
      artifactLocation: { uri: match[1] },
      region: { startLine: Number(match[2]) },
    },
  };
}

/**
 * One finding → one SARIF result.
 *
 * @param finding the engine's verdict for this scope
 * @param test the scope's test identity; null for the subject-level fallback
 */
function serializeResult(finding: RuleFinding, test: TestIdentity | null): Json {
  // The raw RuleResult, preserved un-conflated with `level`.
  const properties: Json = { result: finding.result };
  // The test identity travels WITH the result (F8): a SARIF consumer can
  // attribute the verdict to the exact declaration it belongs to.
  if (test !== null) {
    properties.testId = test.id;
  }
  // Task 5 (c): surface the finding's evidence strength (already on
  // RuleFinding) in the SARIF result properties bag, mirroring JSON findings.
  // Present-when-present; omitted, never null, when the record carried none.
  if (finding.evidenceStrength !== undefined) {
    properties.evidenceStrength = finding.evidenceStrength;
  }
  // WP3 task 4 (R10): per-finding severity on the RESULT (present-only). The
  // rule's declared severity stays where it belongs — on the rule descriptor
  // below — so one rule can carry two per-finding severities without touching
  // rule-level metadata or `level` (which is verdict-derived, never severity).
  if (finding.severity !== undefined) {
    properties.severity = finding.severity;
  }
  const result: Json = {
    ruleId: finding.rule_id,
    level: SARIF_LEVEL_BY_RESULT[finding.result],
    message: { text: finding.reason },
    properties,
  };
  // Appended LAST: the test's own position when its id carries one, else the
  // finding's evidence location. A position is never fabricated.
  const identity = test !== null ? identityLocation(test.id) : undefined;
  if (identity !== undefined) {
    result.locations = [identity];
  } else if (finding.location !== undefined) {
    result.locations = [physicalLocation(finding.location)];
  }
  return result;
}

/** The driver's rule descriptor: id, short description, and the rule's own metadata. */
function serializeRule(rule: RuleMetadata): Json {
  return {
    id: rule.id,
    shortDescription: { text: rule.name },
    // 6.3: the rule's own description becomes the SARIF-native fullDescription.
    fullDescription: { text: rule.description },
    // Rule-severity lives HERE, separate from every result's `level`.
    properties: {
      severity: rule.severity,
      category: rule.category,
      // 5.6: the rule's lifecycle status rides on the RULE DESCRIPTOR — the
      // SARIF-native home for rule-level metadata. A consumer reading the
      // descriptor alone can tell an active rule from a deprecated one.
      status: rule.status,
      // D7: a DEPRECATED rule names the version it was deprecated in, so a
      // consumer can see how long it has been on its way out. Present only
      // when the rule declares one.
      ...(rule.deprecatedSince !== undefined ? { deprecatedSince: rule.deprecatedSince } : {}),
      // 6.3: self-contained rule metadata (6.1) rides on the descriptor's
      // properties, present-when-present (D11) — never an empty string.
      ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
      ...(rule.limitations !== undefined ? { limitations: rule.limitations } : {}),
      ...(rule.docsUrl !== undefined ? { docsUrl: rule.docsUrl } : {}),
      ...(rule.version !== undefined ? { version: rule.version } : {}),
    },
  };
}

/** One evaluated rule's inputs for a SARIF run (additive multi-rule shape). */
export interface SarifRunInput {
  rule: RuleMetadata;
  evaluation: EvaluationResult;
  evaluations?: readonly TestEvaluation[];
}

/** One evaluated rule → one SARIF run (driver descriptor + diagnostics + results). */
function serializeRun(analysis: AnalysisOutput, input: SarifRunInput): Json {
  const scopes = evaluationScopes(analysis, input.evaluation, input.evaluations ?? []);
  const results = scopes.flatMap((scope) =>
    scope.finding === null ? [] : [serializeResult(scope.finding, scope.test)],
  );
  const evaluationStatus = scopes.some((scope) => scope.status === EvaluationStatus.EVALUATED)
    ? EvaluationStatus.EVALUATED
    : EvaluationStatus.FAILED;
  return {
    tool: {
      driver: {
        name: SARIF_TOOL_NAME,
        version: COLLECTOR_VERSION,
        rules: [serializeRule(input.rule)],
      },
    },
    // Diagnostics live on the RUN, never as a rule result (roadmap task 5).
    properties: {
      analysisStatus: analysis.analysis.status,
      evaluationStatus,
      completeness: analysis.analysis.completeness,
    },
    // Exactly the engine's findings: empty when it reached no verdict.
    results,
  };
}

/**
 * Serialize one subject's analysis plus one or more evaluated rules as a SARIF
 * 2.1.0 log. One run per rule, in named order: a single-rule call emits the
 * exact same one-run log as before (byte-identical); a multi-rule call appends
 * one run per rule in `runs[]` (additive — the JSON envelope is unchanged).
 */
export function toSarifRuns(analysis: AnalysisOutput, runs: readonly SarifRunInput[]): string {
  const log: Json = {
    $schema: SARIF_SCHEMA_URI,
    version: SARIF_VERSION,
    runs: runs.map((run) => serializeRun(analysis, run)),
  };
  return JSON.stringify(log, null, 2);
}

/**
 * Serialize one subject's analysis plus the engine's evaluation as a SARIF 2.1.0
 * log.
 *
 * @param analysis envelope produced by the collector
 * @param evaluation the subject-level evaluation (fallback scope)
 * @param rule the evaluated rule, for the driver's rule descriptor
 * @param evaluations one entry per `analysis.tests[]` declaration, in
 *   declaration order; falls back to the single subject-level scope exactly as
 *   `toJson` does, via the shared `evaluationScopes`.
 */
export function toSarif(
  analysis: AnalysisOutput,
  evaluation: EvaluationResult,
  rule: RuleMetadata,
  evaluations: readonly TestEvaluation[] = [],
): string {
  return toSarifRuns(analysis, [{ rule, evaluation, evaluations }]);
}
