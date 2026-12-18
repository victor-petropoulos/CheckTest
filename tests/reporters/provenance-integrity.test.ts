/**
 * P2.6 provenance integrity + privacy suite
 * (docs/provenance-contract.md §3, §7.5, §8, §11; roadmap §2.8–§2.9; ADR-051).
 *
 * Seam: the P2.4 serialization boundary (`toJson`, `buildProvenanceManifest`,
 * `scrubCommand`, `buildIndexLine`). Tests only — no production code changed;
 * negative cases mutate a copy of real serializer output and assert the
 * integrity validator / secret scan rejects it.
 *
 * `validateProvenanceIntegrity` is the test-local validator the contract
 * mandates (§3: "P2.6's validator/tests MUST fail on it"). It checks
 * cross-artifact invariants a JSON schema cannot express:
 *  - evidence_ref resolution inside the finding's own scope (dangling + cross-scope)
 *  - duplicate `evidence_id` within one report
 *  - `origin` / `provenance` consistency (§4)
 *  - aborted scope carries no findings (§7.5)
 *  - finding-level derived provenance/availability only when referenced records agree
 *  - missing ≠ negative (non-negative codes never yield FAIL; missing limitations
 *    carry no evidence_ref)
 *  - finding identity: resolved carries a finding_id, ambiguous never does
 *  - present-only hygiene: no `null`/`""` except the frozen exceptions
 *  - usage/auth context: every finding names its rule and evaluation context
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { buildConfigContext, buildFindingIdentityCandidate, toJson } from '../../src/reporters/json';
import { buildProvenanceManifest, scrubCommand } from '../../src/provenance';
import { buildIndexLine } from '../../src/runlog';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestIdentity,
  TestScopeResult,
  TestType,
} from '../../src/core/analysis';
import {
  Availability,
  CollectionStatus,
  EvidenceRecord,
  Provenance,
  makeEvidenceRecord,
} from '../../src/core/evidence';
import { RuleMetadata } from '../../src/core/rule';
import { RuleResult } from '../../src/core/result';

const RULE: RuleMetadata = {
  id: 'CT-TEST-500',
  name: 'provenance-integrity-rule',
  category: 'integrity',
  description: 'Synthetic rule used only to pin provenance integrity invariants.',
  applies_to: [TestType.UNIT],
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  evaluation: { metric: 'assertion_count', pass_at_least: 1, fail_at_most: 0 },
  severity: 'error',
  status: 'active',
};

/** Two-evidence rule for cross-record provenance and missing-ref cases. */
const RULE_TWO: RuleMetadata = {
  ...RULE,
  id: 'CT-TEST-501',
  required_evidence: ['assertion_count', 'unestablished_assertion'],
};

// ---------------------------------------------------------------------------
// Integrity validator (test-local, docs/provenance-contract.md §3 / §7.5)
// ---------------------------------------------------------------------------

const PROVENANCES = new Set(['DIRECT', 'DERIVED', 'EXTERNAL']);
const ORIGINS = new Set(['static_collector', 'test_runner', 'coverage_report', 'mutation_report', 'other']);
/** §4: origin refines provenance — `static_collector` ⇒ DIRECT/DERIVED; external reports ⇒ EXTERNAL. */
const ORIGIN_PROVENANCE: Readonly<Record<string, readonly string[]>> = {
  static_collector: ['DIRECT', 'DERIVED'],
  coverage_report: ['EXTERNAL'],
  mutation_report: ['EXTERNAL'],
  test_runner: ['EXTERNAL'],
};
const APPLICABILITIES = new Set(['APPLICABLE', 'NOT_APPLICABLE', 'UNDETERMINED']);
const SUFFICIENCIES = new Set(['SUFFICIENT', 'INSUFFICIENT', 'NOT_EVALUATED']);
const LIMITATION_KINDS = new Set(['missing', 'unsupported', 'partial', 'stale', 'ambiguous', 'unavailable']);
const IDENTITY_STATUSES = new Set(['resolved', 'ambiguous']);
const IDENTITY_BASES = new Set(['declaration', 'fallback']);
const CONFIDENCES = new Set(['high', 'medium', 'low']);

/**
 * §5.4 missing ≠ negative: these codes never produce FAIL.
 * `EVIDENCE_UNAVAILABLE` / `EVIDENCE_CONFLICTING` are excluded on purpose — they
 * carry the rule's configured policy outcome (§5.2).
 */
const NEVER_FAIL_CODES = new Set([
  'RULE_NOT_APPLICABLE',
  'TEST_TYPE_UNKNOWN',
  'ANALYSIS_UNSUPPORTED',
  'REQUIRED_EVIDENCE_MISSING',
  'EVIDENCE_INCOMPLETE',
  'INCOMPLETE_EVIDENCE_BLOCKS_NEGATIVE',
  'THRESHOLD_INCONCLUSIVE',
  'EXTERNAL_EVIDENCE_MISSING',
  'EXTERNAL_FRESHNESS_UNDECIDABLE',
  'MUTATION_SCORE_UNAVAILABLE',
  'EXECUTION_PROOF_NOT_ADMISSIBLE',
  'UNCLASSIFIED_CONSTRUCTS_PRESENT',
]);

type Json = Record<string, any>;

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

interface RecordEntry {
  type: string;
  where: string;
  record: Json;
}

function recordEntriesOf(evidence: unknown, where: string): RecordEntry[] {
  if (!isObject(evidence)) return [];
  return Object.entries(evidence)
    .filter(([, record]) => isObject(record))
    .map(([type, record]) => ({ type, where: `${where}.${type}`, record: record as Json }));
}

function findingsOf(scope: Json): Json[] {
  return Array.isArray(scope.ruleResults) ? scope.ruleResults.filter(isObject) : [];
}

/** Present-only hygiene (§7.5): `null`/`""` are invalid everywhere except the frozen exceptions. */
function checkValueHygiene(node: unknown, path: string, errors: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => checkValueHygiene(item, `${path}[${index}]`, errors));
    return;
  }
  if (!isObject(node)) return;
  for (const [key, child] of Object.entries(node)) {
    const childPath = path === '' ? key : `${path}.${key}`;
    if (child === null && key === 'value') continue; // frozen: evidence/conflict `value: null`
    if (child === '' && key === 'collector_version') continue; // frozen: unknown-version sentinel
    if (child === null || child === '') {
      errors.push(`${childPath}: present-only field must be omitted, never null/empty`);
      continue;
    }
    checkValueHygiene(child, childPath, errors);
  }
}

function validateLocation(location: unknown, where: string, errors: string[]): void {
  if (location === undefined) return;
  if (!isObject(location)) {
    errors.push(`${where}.location: must be an object`);
    return;
  }
  if (!isNonEmptyString(location.file)) errors.push(`${where}.location.file: must be a non-empty string`);
  if (!Number.isInteger(location.line) || location.line < 1) errors.push(`${where}.location.line: must be >= 1`);
  const hasEndLine = location.end_line !== undefined;
  const hasEndColumn = location.end_column !== undefined;
  if (hasEndLine !== hasEndColumn) {
    errors.push(`${where}.location: half-range location (end_line/end_column must travel together)`);
  }
  if (hasEndLine && (!Number.isInteger(location.end_line) || location.end_line < 1)) {
    errors.push(`${where}.location.end_line: must be an integer >= 1`);
  }
  if (hasEndColumn && (!Number.isInteger(location.end_column) || location.end_column < 1)) {
    errors.push(`${where}.location.end_column: must be an integer >= 1`);
  }
}

function validateEvidenceRecord(entry: RecordEntry, errors: string[]): void {
  const { record, where } = entry;
  if (record.evidence_id !== undefined && !isNonEmptyString(record.evidence_id)) {
    errors.push(`${where}.evidence_id: must be a non-empty string when present`);
  }
  if (!PROVENANCES.has(record.provenance)) {
    errors.push(`${where}.provenance: unknown value '${String(record.provenance)}'`);
  }
  if (record.origin !== undefined) {
    if (!ORIGINS.has(record.origin)) {
      errors.push(`${where}.origin: unknown origin '${String(record.origin)}'`);
    } else {
      const allowed = ORIGIN_PROVENANCE[record.origin as string];
      if (allowed !== undefined && !allowed.includes(record.provenance)) {
        errors.push(
          `${where}: origin '${record.origin}' inconsistent with provenance '${String(record.provenance)}' ` +
            `(§4: static_collector ⇒ DIRECT|DERIVED; external reports ⇒ EXTERNAL)`,
        );
      }
    }
  }
  validateLocation(record.location, where, errors);
}

function validateRefs(
  finding: Json,
  where: string,
  ownRecords: RecordEntry[],
  otherRecords: RecordEntry[],
  errors: string[],
): void {
  const refs = finding.evidence_refs;
  if (refs === undefined) return;
  if (!Array.isArray(refs)) {
    errors.push(`${where}.evidence_refs: must be an array of strings`);
    return;
  }
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!isNonEmptyString(ref)) {
      errors.push(`${where}.evidence_refs: entry must be a non-empty string`);
      continue;
    }
    if (seen.has(ref)) {
      errors.push(`${where}.evidence_refs: duplicate entry '${ref}' (contract §3: duplicates collapsed)`);
    }
    seen.add(ref);
    const ownHits = ownRecords.filter((entry) => entry.record.evidence_id === ref);
    if (ownHits.length === 1) continue;
    if (ownHits.length > 1) {
      errors.push(`${where}.evidence_refs: duplicate evidence_id '${ref}' inside scope`);
      continue;
    }
    const elsewhere = otherRecords.filter((entry) => entry.record.evidence_id === ref);
    if (elsewhere.length > 0) {
      errors.push(
        `${where}.evidence_refs: cross-scope reference '${ref}' resolves only in ${elsewhere[0].where} ` +
          `(contract §3: a reference must resolve in the finding's own scope)`,
      );
    } else {
      errors.push(`${where}.evidence_refs: dangling reference '${ref}' does not resolve in its scope (contract §3)`);
    }
  }
}

function validateLimitationResolution(finding: Json, where: string, ownRecords: RecordEntry[], errors: string[]): void {
  const evaluation = finding.evaluation;
  if (!isObject(evaluation) || !Array.isArray(evaluation.limitations)) return;
  evaluation.limitations.forEach((limitation: unknown, index: number) => {
    if (!isObject(limitation)) {
      errors.push(`${where}.evaluation.limitations[${index}]: must be an object`);
      return;
    }
    if (!LIMITATION_KINDS.has(limitation.kind)) {
      errors.push(`${where}.evaluation.limitations[${index}].kind: unknown kind '${String(limitation.kind)}'`);
    }
    if (limitation.kind === 'missing' && limitation.evidence_ref !== undefined) {
      errors.push(
        `${where}.evaluation.limitations[${index}]: a 'missing' limitation must not carry an evidence_ref ` +
          `(missing ≠ negative structural form, §2.9)`,
      );
    }
    if (limitation.evidence_ref !== undefined) {
      if (!isNonEmptyString(limitation.evidence_ref)) {
        errors.push(`${where}.evaluation.limitations[${index}].evidence_ref: must be a non-empty string`);
      } else {
        const hits = ownRecords.filter((entry) => entry.record.evidence_id === limitation.evidence_ref);
        if (hits.length !== 1) {
          errors.push(
            `${where}.evaluation.limitations[${index}].evidence_ref: '${limitation.evidence_ref}' does not resolve ` +
              `exactly once in its scope`,
          );
        }
      }
    }
  });
}

function validateEvaluation(finding: Json, where: string, errors: string[]): void {
  const evaluation = finding.evaluation;
  if (evaluation === undefined) return;
  if (!isObject(evaluation)) {
    errors.push(`${where}.evaluation: must be an object when present`);
    return;
  }
  if (!APPLICABILITIES.has(evaluation.applicability)) {
    errors.push(`${where}.evaluation.applicability: invalid '${String(evaluation.applicability)}'`);
  }
  if (!SUFFICIENCIES.has(evaluation.sufficiency)) {
    errors.push(`${where}.evaluation.sufficiency: invalid '${String(evaluation.sufficiency)}'`);
  }
  if (!isNonEmptyString(evaluation.reason_code)) {
    errors.push(`${where}.evaluation.reason_code: must be a non-empty string`);
    return;
  }
  if (evaluation.limitations !== undefined) {
    if (!Array.isArray(evaluation.limitations) || evaluation.limitations.length === 0) {
      errors.push(`${where}.evaluation.limitations: present only when non-empty`);
    }
  }
  const code = evaluation.reason_code as string;
  const result = finding.result;
  if (result === 'FAIL' && NEVER_FAIL_CODES.has(code)) {
    errors.push(
      `${where}: missing ≠ negative violation — reason_code '${code}' must never yield FAIL (result=${String(result)})`,
    );
  }
  if (code === 'RULE_NOT_APPLICABLE' && result !== 'N/A') {
    errors.push(`${where}: RULE_NOT_APPLICABLE must pair with result N/A, got ${String(result)}`);
  }
  if (code === 'TEST_TYPE_UNKNOWN' && result !== 'INDETERMINATE') {
    errors.push(`${where}: TEST_TYPE_UNKNOWN must pair with result INDETERMINATE, got ${String(result)}`);
  }
  if (evaluation.applicability === 'NOT_APPLICABLE' && result !== 'N/A') {
    errors.push(`${where}: applicability NOT_APPLICABLE must pair with result N/A, got ${String(result)}`);
  }
  if (evaluation.sufficiency === 'NOT_EVALUATED' && (result === 'PASS' || result === 'FAIL')) {
    errors.push(`${where}: sufficiency NOT_EVALUATED carries no verdict, got result ${String(result)}`);
  }
}

function validateFindingIdentity(finding: Json, where: string, errors: string[]): void {
  const identity = finding.finding_identity;
  if (identity === undefined) return;
  if (!isObject(identity)) {
    errors.push(`${where}.finding_identity: must be an object when present`);
    return;
  }
  if (!IDENTITY_STATUSES.has(identity.status)) {
    errors.push(`${where}.finding_identity.status: invalid '${String(identity.status)}'`);
  }
  if (!IDENTITY_BASES.has(identity.basis)) {
    errors.push(`${where}.finding_identity.basis: invalid '${String(identity.basis)}'`);
  }
  if (!CONFIDENCES.has(identity.confidence)) {
    errors.push(`${where}.finding_identity.confidence: invalid '${String(identity.confidence)}'`);
  }
  if (!isObject(identity.subject) || !isNonEmptyString(identity.subject.file)) {
    errors.push(`${where}.finding_identity.subject.file: must be a non-empty string`);
  }
  if (identity.status === 'resolved' && !isNonEmptyString(identity.finding_id)) {
    errors.push(`${where}.finding_identity: status 'resolved' requires a non-empty finding_id`);
  }
  if (identity.status === 'ambiguous') {
    if (identity.finding_id !== undefined) {
      errors.push(`${where}.finding_identity: status 'ambiguous' must not carry a finding_id`);
    }
    const evaluation = finding.evaluation;
    if (isObject(evaluation)) {
      const limitations = Array.isArray(evaluation.limitations) ? (evaluation.limitations as unknown[]) : [];
      if (!limitations.some((entry) => isObject(entry) && entry.kind === 'ambiguous')) {
        errors.push(`${where}.evaluation: ambiguous identity must surface an 'ambiguous' limitation`);
      }
    }
  }
}

function validateFinding(
  finding: Json,
  where: string,
  ownRecords: RecordEntry[],
  allRecords: RecordEntry[],
  provenanceEra: boolean,
  errors: string[],
): void {
  if (!isNonEmptyString(finding.rule_id)) {
    errors.push(`${where}.rule_id: every finding must identify its rule`);
  }
  if (provenanceEra && finding.evaluation === undefined) {
    errors.push(`${where}: every finding in a provenance-era report must identify its evaluation context`);
  }
  const otherRecords = allRecords.filter((entry) => !ownRecords.includes(entry));

  validateRefs(finding, where, ownRecords, otherRecords, errors);
  validateEvaluation(finding, where, errors);
  validateLimitationResolution(finding, where, ownRecords, errors);
  validateFindingIdentity(finding, where, errors);

  // Finding-level derived provenance/availability (§2.8): emitted only when the
  // referenced records agree — never "first record wins".
  if (Array.isArray(finding.evidence_refs)) {
    const resolved = (finding.evidence_refs as unknown[])
      .map((ref) => ownRecords.filter((entry) => entry.record.evidence_id === ref))
      .filter((hits) => hits.length === 1)
      .map((hits) => hits[0].record);
    if (resolved.length > 0 && resolved.length === finding.evidence_refs.length) {
      const provenances = new Set(resolved.map((record) => record.provenance));
      const availabilities = new Set(resolved.map((record) => record.availability));
      if (provenances.size > 1 && finding.provenance !== undefined) {
        errors.push(`${where}.provenance: must be omitted when referenced records disagree on provenance`);
      }
      if (availabilities.size > 1 && finding.availability !== undefined) {
        errors.push(`${where}.availability: must be omitted when referenced records disagree on availability`);
      }
    }
  }
}

interface ScopeInfo {
  where: string;
  testId?: string;
  recordEntries: RecordEntry[];
  findings: Json[];
  evaluationStatus: unknown;
}

export function validateProvenanceIntegrity(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ['report: must be a JSON object'];

  checkValueHygiene(value, '', errors);

  const envelopeFindings = findingsOf(value);
  const testResults = Array.isArray(value.testResults) ? value.testResults.filter(isObject) : [];
  const envelopeRecords = recordEntriesOf(value.evidence, 'evidence');
  const testScopes: ScopeInfo[] = testResults.map((testResult, index) => {
    const test = isObject(testResult.test) ? testResult.test : undefined;
    return {
      where: `testResults[${index}]`,
      testId: test !== undefined && typeof test.id === 'string' ? test.id : undefined,
      recordEntries: recordEntriesOf(testResult.evidence, `testResults[${index}].evidence`),
      findings: findingsOf(testResult),
      evaluationStatus: testResult.evaluationStatus,
    };
  });
  const allRecords = [...envelopeRecords, ...testScopes.flatMap((scope) => scope.recordEntries)];
  const allFindings = [...envelopeFindings, ...testScopes.flatMap((scope) => scope.findings)];

  // Duplicate evidence_id within one report (§2.3 / §3).
  const idCounts = new Map<string, number>();
  for (const { record } of allRecords) {
    if (isNonEmptyString(record.evidence_id)) {
      idCounts.set(record.evidence_id, (idCounts.get(record.evidence_id) ?? 0) + 1);
    }
  }
  for (const [id, count] of idCounts) {
    if (count > 1) {
      errors.push(`duplicate evidence_id '${id}' appears ${count} times (must be unique within one report)`);
    }
  }

  // A pre-P2.4 legacy report carries none of the new fields and stays valid
  // (transitional additive contract §7.4). When ANY P2.4 field is present, the
  // report is provenance-era and every finding must carry its evaluation context.
  const provenanceEra =
    allRecords.some(({ record }) => record.evidence_id !== undefined || record.origin !== undefined) ||
    allFindings.some((finding) => finding.evaluation !== undefined || finding.finding_identity !== undefined);

  for (const { where, record } of allRecords) {
    validateEvidenceRecord({ type: where, where, record }, errors);
  }

  // Aborted scope carries no findings (§7.5: any finding object is invalid).
  const checkAborted = (where: string, evaluationStatus: unknown, findings: Json[]): void => {
    if (evaluationStatus === 'FAILED' && findings.length > 0) {
      errors.push(`${where}: aborted scope (evaluationStatus FAILED) must carry no findings`);
    }
  };
  checkAborted('report', value.evaluationStatus, envelopeFindings);
  for (const scope of testScopes) checkAborted(scope.where, scope.evaluationStatus, scope.findings);

  // Envelope-level provenance context.
  if (value.repository !== undefined) {
    if (!isObject(value.repository)) {
      errors.push('repository: must be an object when present');
    } else {
      if (value.repository.id === undefined && value.repository.revision === undefined) {
        errors.push('repository: present object must carry id and/or revision');
      }
      if (typeof value.repository.id === 'string' && /^[\\/~]|^[A-Za-z]:[\\/]/.test(value.repository.id)) {
        errors.push('repository.id: must be a portable caller-supplied identifier, not an absolute path (§2.1/§8)');
      }
    }
  }
  if (value.config !== undefined) {
    if (!isObject(value.config)) {
      errors.push('config: must be an object when present');
    } else {
      if (typeof value.config.fingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.config.fingerprint)) {
        errors.push('config.fingerprint: must be sha256:<64 lowercase hex>');
      }
      if (value.config.summary !== undefined) {
        const summary = value.config.summary;
        if (
          !isObject(summary) ||
          !Array.isArray(summary.rules) ||
          summary.rules.some((r: unknown) => !isNonEmptyString(r))
        ) {
          errors.push('config.summary: must carry a rules string array');
        }
      }
    }
  }

  // Findings — resolve each finding's OWN scope: a per-declaration finding
  // resolves in its declaration's evidence map; a subject-level finding (no
  // test_id) resolves in the envelope evidence map (contract §3).
  const scopeByTestId = new Map<string, ScopeInfo>();
  for (const scope of testScopes) {
    if (scope.testId !== undefined) scopeByTestId.set(scope.testId, scope);
  }
  const ownRecordsOf = (finding: Json, where: string): RecordEntry[] => {
    if (finding.test_id === undefined) return envelopeRecords;
    const testScope = scopeByTestId.get(finding.test_id);
    if (testScope === undefined) {
      errors.push(`${where}.test_id: '${String(finding.test_id)}' names no testResults entry`);
      return [];
    }
    return testScope.recordEntries;
  };
  envelopeFindings.forEach((finding, index) => {
    const where = `ruleResults[${index}]`;
    validateFinding(finding, where, ownRecordsOf(finding, where), allRecords, provenanceEra, errors);
  });
  for (const scope of testScopes) {
    scope.findings.forEach((finding, index) => {
      const where = `${scope.where}.ruleResults[${index}]`;
      validateFinding(finding, where, ownRecordsOf(finding, where), allRecords, provenanceEra, errors);
    });
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Secret-like scan (contract §8 / §11)
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  {
    name: 'provider token',
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g,
  },
  { name: 'Bearer credential', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g },
  {
    name: 'secret-like assignment',
    re: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|authorization|token)\s*[:=]\s*["']?(\[REDACTED\]|[^\s"',}\]]+)/gi,
  },
  {
    name: 'secret-like flag',
    re: /(?:^|\s)--?[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[-_]?key|credential|authorization|auth|private[-_]?key)[A-Za-z0-9_-]*(?:=|\s+)(?!\[REDACTED\])([^\s"']+)/gi,
  },
];

/** Returns hits for secret-like values; `[REDACTED]` placeholders are the expected scrub output, not leaks. */
export function scanSecretLike(text: string): string[] {
  const hits: string[] = [];
  for (const { name, re } of SECRET_PATTERNS) {
    for (const match of text.matchAll(re)) {
      if (/\[REDACTED\]/.test(match[0])) continue;
      hits.push(`${name}: ${match[0].trim().slice(0, 80)}`);
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Synthetic report builders (mirror tests/reporters/provenance.test.ts)
// ---------------------------------------------------------------------------

function assertCount(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    type: 'assertion_count',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: CollectionStatus.COMPLETE,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-be'],
    },
    ...overrides,
  };
}

function analysis(overrides: Partial<AnalysisOutput> = {}): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript', framework: 'jest' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: assertCount() },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
    ...overrides,
  };
}

function testScope(name: string, line: number, overrides: Partial<TestIdentity> = {}): TestScopeResult {
  const base = analysis();
  return {
    test: {
      id: `sample.test.ts#it@${line}:0`,
      name,
      line,
      declaration: 'it',
      ...overrides,
    },
    analysis: base.analysis,
    evidence: { assertion_count: assertCount() },
    declaration_gap: null,
  };
}

function parse(report: string): Json {
  return JSON.parse(report) as Json;
}

/** Real serializer output with the full provenance envelope (two declarations). */
function buildReport(): string {
  const output = analysis({
    tests: [testScope('adds two numbers', 2), testScope('subtracts two numbers', 5)],
  });
  const config = buildConfigContext({ rules: [RULE.id], type: 'UNIT', flags: { per_test_run: true } });
  return toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output), undefined, [RULE.id], {
    repository: { id: 'acme/sample', revision: '4f2c9a1' },
    config,
  });
}

function expectRejected(report: unknown, pattern: RegExp): void {
  const errors = validateProvenanceIntegrity(report);
  expect(errors.length).toBeGreaterThan(0);
  expect(errors.join('\n')).toMatch(pattern);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const FIXTURE_ROOT = join(__dirname, '..', 'fixtures', 'ct-int-001');
const REPORT_FIXTURES = [
  join(__dirname, 'fixtures', 'case-24.json'),
  join(__dirname, 'fixtures', 'case-25.json'),
  join(__dirname, 'fixtures', 'case-26.json'),
  join(__dirname, 'fixtures', 'k15-fail.json'),
  join(FIXTURE_ROOT, 'python-slice-click', 'report.json'),
  join(FIXTURE_ROOT, 'python-slice-packaging', 'report.json'),
  join(FIXTURE_ROOT, 'python-slice-pytest', 'report.json'),
];
const LEGACY_FIXTURES = [
  join(__dirname, 'contract-fixtures', 'legacy-subject-level.json'),
  join(__dirname, 'contract-fixtures', 'deprecated-rule.json'),
  join(__dirname, 'contract-fixtures', 'mutation-file-level.json'),
];

describe('P2.6 provenance integrity — valid fixtures (§7.5)', () => {
  it('real serializer output carries all provenance fields and passes the integrity validator', () => {
    const report = parse(buildReport());
    expect(validateProvenanceIntegrity(report)).toEqual([]);
    expect(report.repository).toEqual({ id: 'acme/sample', revision: '4f2c9a1' });
    expect(report.config.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(report.evidence.assertion_count.evidence_id).toBe('file:assertion_count');
    expect(report.evidence.assertion_count.origin).toBe('static_collector');
    for (const entry of report.testResults as Json[]) {
      for (const finding of entry.ruleResults as Json[]) {
        expect(typeof finding.rule_id).toBe('string');
        expect(finding.evaluation).toBeDefined();
        expect(finding.evidence_refs).toHaveLength(1);
      }
    }
  });

  for (const path of REPORT_FIXTURES) {
    it(`report fixture ${path.slice(path.indexOf('tests/'))} passes integrity + secret scan`, () => {
      const raw = readFileSync(path, 'utf8');
      const report = JSON.parse(raw) as Json;
      expect(validateProvenanceIntegrity(report)).toEqual([]);
      expect(scanSecretLike(raw)).toEqual([]);
    });
  }

  for (const path of LEGACY_FIXTURES) {
    it(`legacy pre-P2.4 fixture ${path.slice(path.indexOf('tests/'))} stays valid`, () => {
      const report = JSON.parse(readFileSync(path, 'utf8')) as Json;
      expect(validateProvenanceIntegrity(report)).toEqual([]);
      // Transitional guarantee: no P2.4 fields were fabricated onto legacy bytes.
      const findings = [
        ...(report.ruleResults ?? []),
        ...((report.testResults ?? []) as Json[]).flatMap((t) => t.ruleResults ?? []),
      ];
      expect(findings.some((f: Json) => f.evaluation !== undefined || f.evidence_refs !== undefined)).toBe(false);
    });
  }

  it('no-adapter envelope carries no fabricated provenance fields and passes the validator', () => {
    const envelope = {
      kind: 'check',
      schemaVersion: '0.6',
      analysisStatus: 'UNSUPPORTED',
      evaluationStatus: 'FAILED',
      completeness: 'NOT_APPLICABLE',
      reasonCode: 'NO_ADAPTER_MATCHED',
      reason: 'no adapter matched for sample.test.xyz',
      test: { file: 'sample.test.xyz' },
      ruleResults: [],
      testResults: [],
      summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
    };
    expect(validateProvenanceIntegrity(envelope)).toEqual([]);
    for (const key of ['evidence', 'repository', 'config', 'run_identity']) {
      expect(Object.prototype.hasOwnProperty.call(envelope, key)).toBe(false);
    }
    expect(scanSecretLike(JSON.stringify(envelope))).toEqual([]);
  });

  it('every finding identifies its rule and evaluation context (roadmap §2.8)', () => {
    const report = parse(buildReport());
    const findings = [
      ...(report.ruleResults as Json[]),
      ...(report.testResults as Json[] as Json[]).flatMap((entry) => entry.ruleResults as Json[]),
    ];
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.rule_id).toBe(RULE.id);
      expect(['APPLICABLE', 'NOT_APPLICABLE', 'UNDETERMINED']).toContain(finding.evaluation.applicability);
      expect(['SUFFICIENT', 'INSUFFICIENT', 'NOT_EVALUATED']).toContain(finding.evaluation.sufficiency);
      expect(typeof finding.evaluation.reason_code).toBe('string');
    }
  });

  it('complete report determinism: identical inputs → byte-identical output', () => {
    const first = buildReport();
    const second = buildReport();
    expect(second).toBe(first);
    expect(validateProvenanceIntegrity(parse(second))).toEqual([]);
  });

  it('serialization/deserialization preserves every provenance field through the validator', () => {
    const report = buildReport();
    const parsed = parse(report);
    const roundTripped = JSON.parse(JSON.stringify(parsed, null, 2)) as Json;
    expect(roundTripped).toEqual(parsed);
    expect(validateProvenanceIntegrity(roundTripped)).toEqual([]);
    expect(roundTripped.ruleResults[0].finding_identity.status).toBe('resolved');
    expect(roundTripped.ruleResults[0].evidence_refs[0]).toMatch(/assertion_count$/);
  });
});

describe('P2.6 missing ≠ negative and evaluation-context integrity (roadmap §2.8)', () => {
  it('missing required evidence → INDETERMINATE + missing limitation, no synthetic ref, never FAIL', () => {
    const output = analysis({ evidence: {} });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    const finding = report.ruleResults[0] as Json;
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation.reason_code).toBe('REQUIRED_EVIDENCE_MISSING');
    expect(finding.evaluation.sufficiency).toBe('INSUFFICIENT');
    expect(finding.evaluation.limitations).toEqual([
      {
        kind: 'missing',
        reason_code: 'REQUIRED_EVIDENCE_MISSING',
        detail: "required evidence 'assertion_count' is absent",
      },
    ]);
    expect(finding.evidence_refs).toBeUndefined();
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });

  it('evidence of absence (a collected zero) is a different report from missing evidence', () => {
    const collectedZero = analysis({ evidence: { assertion_count: assertCount({ value: 0 }) } });
    const zeroReport = parse(toJson(collectedZero, evaluateRule(RULE, collectedZero)));
    const zeroFinding = zeroReport.ruleResults[0] as Json;
    expect(zeroFinding.result).toBe(RuleResult.FAIL);
    expect(zeroFinding.evaluation.reason_code).toBe('THRESHOLD_NOT_SATISFIED');
    expect(zeroFinding.evidence_refs).toEqual(['file:assertion_count']);

    const missing = analysis({ evidence: {} });
    const missingReport = parse(toJson(missing, evaluateRule(RULE, missing)));
    const missingFinding = missingReport.ruleResults[0] as Json;
    expect(missingFinding.result).toBe(RuleResult.INDETERMINATE);
    expect(missingFinding.evaluation.reason_code).not.toBe(zeroFinding.evaluation.reason_code);
    expect(missingFinding.evidence_refs).toBeUndefined();
    expect(validateProvenanceIntegrity(zeroReport)).toEqual([]);
    expect(validateProvenanceIntegrity(missingReport)).toEqual([]);
  });

  it('availability UNKNOWN → EVIDENCE_UNAVAILABLE, distinct from missing (never collapsed)', () => {
    const unavailable = analysis({
      evidence: { assertion_count: assertCount({ availability: Availability.UNKNOWN }) },
    });
    const report = parse(toJson(unavailable, evaluateRule(RULE, unavailable)));
    const finding = report.ruleResults[0] as Json;
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation.reason_code).toBe('EVIDENCE_UNAVAILABLE');
    expect(finding.evaluation.limitations).toEqual([{ kind: 'unavailable', reason_code: 'EVIDENCE_UNAVAILABLE' }]);
    expect(finding.evidence_refs).toEqual(['file:assertion_count']);
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });

  it('a mutated report that turns missing evidence into FAIL is rejected (negative)', () => {
    const output = analysis({ evidence: {} });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    report.ruleResults[0].result = 'FAIL';
    expectRejected(report, /missing ≠ negative violation/);
  });

  it('a missing limitation carrying an evidence_ref is rejected (negative)', () => {
    const output = analysis({ evidence: {} });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    report.ruleResults[0].evaluation.limitations[0].evidence_ref = 'file:assertion_count';
    expectRejected(report, /'missing' limitation must not carry an evidence_ref/);
  });
});

describe('P2.6 unknown collector version + stale evidence (roadmap §2.8)', () => {
  it('unknown collector version stays the "" sentinel — never a plausible version, never dropped', () => {
    const record = makeEvidenceRecord({
      type: 'assertion_count',
      value: 1,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: 'test-adapter',
      coverage: assertCount().coverage,
    });
    expect(record.collector_version).toBe('');
    const output = analysis({ evidence: { assertion_count: assertCount({ collector_version: '' }) } });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    expect(report.evidence.assertion_count.collector_version).toBe('');
    expect(report.evidence.assertion_count.collector_version).not.toBe('0.0.0');
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });

  it('empty string is allowed ONLY in the collector_version sentinel (negative)', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.source_revision = '';
    expectRejected(report, /present-only field must be omitted/);
  });

  it('stale external evidence is demoted (UNKNOWN + stale limitation), never treated as current', () => {
    const output = analysis({
      evidence: {
        assertion_count: assertCount({
          availability: Availability.UNKNOWN,
          reason: 'source revision mismatch: expected aaa got bbb',
        }),
      },
    });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    const finding = report.ruleResults[0] as Json;
    expect(report.evidence.assertion_count.availability).toBe('UNKNOWN');
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.result).not.toBe(RuleResult.PASS);
    expect(finding.evaluation.limitations).toEqual([
      {
        kind: 'stale',
        reason_code: 'EVIDENCE_UNAVAILABLE',
        detail: 'source revision mismatch: expected aaa got bbb',
      },
    ]);
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });
});

describe('P2.6 finding identity integrity (roadmap §2.8; ADR-052)', () => {
  it('ambiguous test identity remains ambiguous: no finding_id, explicit ambiguous limitation', () => {
    // Two indistinguishable declarations (same name/declaration) → duplicate
    // identity candidate → both marked ambiguous.
    const output = analysis({
      tests: [testScope('same name', 2), testScope('same name', 5)],
    });
    const report = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    for (const entry of report.testResults as Json[]) {
      const finding = entry.ruleResults[0] as Json;
      expect(finding.finding_identity.status).toBe('ambiguous');
      expect('finding_id' in finding.finding_identity).toBe(false);
      expect((finding.evaluation.limitations as Json[]).some((limitation) => limitation.kind === 'ambiguous')).toBe(
        true,
      );
    }
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });

  it('a fabricated finding_id on an ambiguous identity is rejected (negative)', () => {
    const output = analysis({
      tests: [testScope('same name', 2), testScope('same name', 5)],
    });
    const report = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    report.testResults[0].ruleResults[0].finding_identity.finding_id = 'v1|fake';
    expectRejected(report, /ambiguous' must not carry a finding_id/);
  });

  it('stable identity survives irrelevant line movement; material changes do not retain identity', () => {
    const base = {
      ruleId: 'CT-TEST-500',
      file: 'sample.test.ts',
      framework: 'jest',
      kind: 'it',
      name: 'adds two numbers',
    };
    const first = buildFindingIdentityCandidate(base).candidate;
    const moved = buildFindingIdentityCandidate({ ...base, file: './sample.test.ts' }).candidate;
    expect(moved).toBe(first);
    const renamed = buildFindingIdentityCandidate({ ...base, name: 'adds numbers' }).candidate;
    expect(renamed).not.toBe(first);
  });
});

describe('P2.6 integrity negative fixtures — validator rejects (§7.5 invalid fixtures)', () => {
  it('rejects a dangling evidence_ref (id not present in its scope map)', () => {
    const report = parse(buildReport());
    report.testResults[0].ruleResults[0].evidence_refs.push('sample.test.ts#it@2:0:missing_evidence');
    expectRejected(report, /dangling reference/);
  });

  it('rejects a dangling envelope-level evidence_ref', () => {
    const report = parse(buildReport());
    report.ruleResults[0].evidence_refs = ['sample.test.ts#it@2:0:not_collected'];
    expectRejected(report, /dangling reference/);
  });

  it('rejects a cross-scope ref: a per-declaration finding citing another declaration record', () => {
    const report = parse(buildReport());
    const otherTestId = report.testResults[1].test.id as string;
    report.testResults[0].ruleResults[0].evidence_refs = [`${otherTestId}:assertion_count`];
    expectRejected(report, /cross-scope reference/);
  });

  it('rejects a cross-scope ref: a subject-level finding citing a per-declaration record', () => {
    const report = parse(buildReport());
    const finding = report.ruleResults[0] as Json;
    delete finding.test_id; // subject-level finding resolves in the envelope map
    finding.evidence_refs = [report.testResults[0].ruleResults[0].evidence_refs[0]];
    expectRejected(report, /cross-scope reference/);
  });

  it('rejects a cross-scope ref: a per-declaration finding citing the envelope record', () => {
    const report = parse(buildReport());
    report.testResults[0].ruleResults[0].evidence_refs = ['file:assertion_count'];
    expectRejected(report, /cross-scope reference/);
  });

  it('rejects a finding whose test_id names no testResults entry (refs cannot resolve)', () => {
    const report = parse(buildReport());
    report.ruleResults[0].test_id = 'ghost.test.ts#it@1:0';
    expectRejected(report, /names no testResults entry/);
  });

  it('rejects duplicate evidence_id within one report', () => {
    const output = analysis({
      evidence: { assertion_count: assertCount(), line_coverage: assertCount({ type: 'line_coverage' }) },
    });
    const report = parse(toJson(output, evaluateRule(RULE, output)));
    report.evidence.line_coverage.evidence_id = report.evidence.assertion_count.evidence_id;
    expectRejected(report, /duplicate evidence_id/);
  });

  it('rejects duplicate evidence_id across scopes (envelope + per-declaration)', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.evidence_id = report.testResults[0].evidence.assertion_count.evidence_id;
    expectRejected(report, /duplicate evidence_id/);
  });

  it('rejects duplicate evidence_refs entries (contract §3: duplicates collapsed)', () => {
    const report = parse(buildReport());
    const ref = report.testResults[0].ruleResults[0].evidence_refs[0];
    report.testResults[0].ruleResults[0].evidence_refs = [ref, ref];
    expectRejected(report, /duplicate entry/);
  });

  it('rejects origin/provenance inconsistency (static_collector + EXTERNAL)', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.origin = 'static_collector';
    report.evidence.assertion_count.provenance = 'EXTERNAL';
    expectRejected(report, /origin 'static_collector' inconsistent with provenance 'EXTERNAL'/);
  });

  it('rejects origin/provenance inconsistency (coverage_report + DIRECT)', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.origin = 'coverage_report';
    report.evidence.assertion_count.provenance = 'DIRECT';
    expectRejected(report, /origin 'coverage_report' inconsistent with provenance 'DIRECT'/);
  });

  it('rejects an unknown origin value', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.origin = 'somewhere';
    expectRejected(report, /unknown origin/);
  });

  it('rejects evidence_refs on an aborted scope (evaluationStatus FAILED with findings)', () => {
    const report = parse(buildReport());
    report.testResults[0].evaluationStatus = 'FAILED';
    expectRejected(report, /aborted scope .* must carry no findings/);
  });

  it('rejects finding-level provenance/availability when referenced records disagree', () => {
    const output = analysis({
      evidence: {
        assertion_count: assertCount(),
        unestablished_assertion: assertCount({
          type: 'unestablished_assertion',
          availability: Availability.UNKNOWN,
          provenance: Provenance.EXTERNAL,
        }),
      },
    });
    const report = parse(toJson(output, evaluateRule(RULE_TWO, output)));
    const finding = report.ruleResults[0] as Json;
    // Producer already omitted both keys; the valid report passes.
    expect(finding.provenance).toBeUndefined();
    expect(finding.availability).toBeUndefined();
    expect(validateProvenanceIntegrity(report)).toEqual([]);
    // Injecting a first-record-wins provenance is an integrity error.
    finding.provenance = 'DIRECT';
    expectRejected(report, /must be omitted when referenced records disagree/);
  });

  it('rejects a malformed config.fingerprint', () => {
    const report = parse(buildReport());
    report.config.fingerprint = 'sha256:NOTHEX';
    expectRejected(report, /config\.fingerprint/);
  });

  it('rejects a repository.id that is an absolute machine path', () => {
    const report = parse(buildReport());
    report.repository.id = '/Users/maintainer/checkout';
    expectRejected(report, /repository\.id: must be a portable caller-supplied identifier/);
  });

  it('rejects null or empty strings in present-only fields (§7.5)', () => {
    const emptyRepository = parse(buildReport());
    emptyRepository.repository.id = '';
    expectRejected(emptyRepository, /repository\.id: present-only field must be omitted/);

    const nullTestCase = parse(buildReport());
    nullTestCase.testResults[0].test.test_case = null;
    expectRejected(nullTestCase, /test_case: present-only field must be omitted/);

    const emptyEvidenceId = parse(buildReport());
    emptyEvidenceId.evidence.assertion_count.evidence_id = '';
    expectRejected(emptyEvidenceId, /evidence_id: present-only field must be omitted/);

    const emptyEvaluation = parse(buildReport());
    emptyEvaluation.ruleResults[0].evaluation.reason_code = '';
    expectRejected(emptyEvaluation, /evaluation\.reason_code: present-only field must be omitted/);

    const nullEvaluation = parse(buildReport());
    nullEvaluation.ruleResults[0].evaluation.sufficiency = null;
    expectRejected(nullEvaluation, /evaluation\.sufficiency: present-only field must be omitted/);
  });

  it('rejects a half-range location (end_line without end_column)', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.location = { file: 'sample.test.ts', line: 3, end_line: 5 };
    expectRejected(report, /half-range location/);
  });

  it('accepts a complete location range pair', () => {
    const report = parse(buildReport());
    report.evidence.assertion_count.location = {
      file: 'sample.test.ts',
      line: 3,
      column: 1,
      end_line: 5,
      end_column: 12,
    };
    expect(validateProvenanceIntegrity(report)).toEqual([]);
  });

  it('rejects a finding without rule_id or without evaluation context', () => {
    const noRule = parse(buildReport());
    delete noRule.ruleResults[0].rule_id;
    expectRejected(noRule, /every finding must identify its rule/);

    const noEvaluation = parse(buildReport());
    delete noEvaluation.ruleResults[0].evaluation;
    expectRejected(noEvaluation, /must identify its evaluation context/);
  });
});

describe('P2.6 privacy — secrets, scrubbed commands, no env leak (contract §2.7/§8, roadmap §2.8)', () => {
  it('scrubCommand redacts secret-like flags and NAME=value tokens; preserves everything else', () => {
    expect(scrubCommand('checktest check --test a.test.ts --type UNIT --rule CT-INT-001')).toBe(
      'checktest check --test a.test.ts --type UNIT --rule CT-INT-001',
    );
    expect(scrubCommand('checktest --api-key secret123 --test a.test.ts')).toBe(
      'checktest --api-key [REDACTED] --test a.test.ts',
    );
    expect(scrubCommand('checktest --password=hunter2 --authorization Bearer-abc123')).toBe(
      'checktest --password=[REDACTED] --authorization [REDACTED]',
    );
    expect(scrubCommand('checktest --token abc --private-key key.pem')).toBe(
      'checktest --token [REDACTED] --private-key [REDACTED]',
    );
    expect(scrubCommand('API_KEY=xyz MY_SECRET=abc checktest --test a.test.ts')).toBe(
      'API_KEY=[REDACTED] MY_SECRET=[REDACTED] checktest --test a.test.ts',
    );
    expect(scrubCommand('checktest --coverage-map tests/a.ts=to.ts')).toBe('checktest --coverage-map tests/a.ts=to.ts');
    expect(scrubCommand('')).toBe('');
  });

  it('buildProvenanceManifest scrubs the command: no raw secret, no secret-like scan hit, no env values', () => {
    const testPath = join(FIXTURE_ROOT, 'case-01-standard-assertion', 'sample.test.ts');
    const marker = 'p26-manifest-secret-4a7c';
    const manifest = buildProvenanceManifest({
      testPath,
      rules: ['CT-INT-001'],
      adapter: 'typescript-jest-adapter',
      decidedBy: 'manifest',
      exitCode: 0,
      command: `checktest --test sample.test.ts --token=${marker} --api-key ${marker} --report out.json`,
    });
    expect(manifest.command).toContain('--token=[REDACTED]');
    expect(manifest.command).toContain('--api-key [REDACTED]');
    expect(manifest.command).toContain('--report out.json');
    const serialized = JSON.stringify(manifest, null, 2);
    expect(serialized).not.toContain(marker);
    expect(scanSecretLike(serialized)).toEqual([]);
    expect(JSON.stringify(manifest)).not.toMatch(/"env(ironment)?"/);
  });

  it('scanSecretLike flags secret-like values and allows scrubbed or hashed content', () => {
    expect(scanSecretLike('{"api_key":"sk-abcdefghijklmnop1234"}').length).toBeGreaterThan(0);
    expect(scanSecretLike('password=hunter2').length).toBeGreaterThan(0);
    expect(scanSecretLike('GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789').length).toBeGreaterThan(0);
    expect(scanSecretLike('checktest --token hunter2').length).toBeGreaterThan(0);
    expect(scanSecretLike('Authorization: Bearer abc123def456').length).toBeGreaterThan(0);
    expect(scanSecretLike('Bearer abc123def456').length).toBeGreaterThan(0);
    expect(scanSecretLike('checktest --token [REDACTED] --api-key=[REDACTED] GITHUB_TOKEN=[REDACTED]')).toEqual([]);
    expect(scanSecretLike(`sha256:${'a'.repeat(64)}`)).toEqual([]);
    expect(scanSecretLike('{"reason":"CT-INT-001: assertion_count=1 >= 1"}')).toEqual([]);
  });

  it('secret-like values are excluded from every provenance artifact the serializer emits', () => {
    const report = buildReport();
    const reportText = report;
    expect(scanSecretLike(reportText)).toEqual([]);
    const parsed = parse(reportText);
    // No raw command argv field in the report envelope at all.
    expect('command' in parsed).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain('--token');
  });

  it('environment variables are never leaked into report, manifest, or run-log index line', () => {
    const secretValue = 'p26-env-secret-value-9f3a';
    const tokenValue = 'p26-gh-token-value-2b9d';
    const previousSecret = process.env.CHECKTEST_P26_SECRET;
    const previousToken = process.env.GITHUB_TOKEN;
    process.env.CHECKTEST_P26_SECRET = secretValue;
    process.env.GITHUB_TOKEN = tokenValue;
    try {
      const testPath = join(FIXTURE_ROOT, 'case-01-standard-assertion', 'sample.test.ts');
      const manifest = buildProvenanceManifest({
        testPath,
        rules: ['CT-INT-001'],
        adapter: 'typescript-jest-adapter',
        decidedBy: 'manifest',
        exitCode: 0,
        command: 'checktest --test sample.test.ts --type UNIT',
      });
      const report = parse(buildReport());
      const indexLine = buildIndexLine({
        test: 'sample.test.ts',
        rules: [RULE.id],
        exitCode: 0,
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        adapter: 'typescript-jest-adapter',
        summary: report.summary,
        ts: '2026-12-17T00:00:00.000Z',
        reportPath: '.checktest/runs/x.json',
        runIdentity: report.run_identity,
        sourceRevision: report.repository.revision,
        configFingerprint: report.config.fingerprint,
      });
      const texts = [JSON.stringify(manifest), JSON.stringify(report), indexLine];
      for (const text of texts) {
        expect(text).not.toContain(secretValue);
        expect(text).not.toContain(tokenValue);
        expect(scanSecretLike(text)).toEqual([]);
      }
      const deepKeys = (node: unknown, keys: string[] = []): string[] => {
        if (Array.isArray(node)) {
          node.forEach((item) => deepKeys(item, keys));
        } else if (node !== null && typeof node === 'object') {
          for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
            keys.push(key);
            deepKeys(child, keys);
          }
        }
        return keys;
      };
      expect(deepKeys(manifest).some((key) => /^env(ironment)?$/i.test(key))).toBe(false);
      expect(deepKeys(report).some((key) => /^env(ironment)?$/i.test(key))).toBe(false);
    } finally {
      if (previousSecret === undefined) delete process.env.CHECKTEST_P26_SECRET;
      else process.env.CHECKTEST_P26_SECRET = previousSecret;
      if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousToken;
    }
  });
});
