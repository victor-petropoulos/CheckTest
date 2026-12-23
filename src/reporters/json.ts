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
import { AnalysisOutput, CapabilityStatus, Completeness, TestIdentity, TestScopeResult } from '../core/analysis';
import { evaluationScopes } from './common';
import { Availability, EvidenceConflict, EvidenceLocation, EvidenceRecord, Provenance } from '../core/evidence';
import {
  EvaluationResult,
  EvaluationStatus,
  FindingEvaluation,
  FindingLimitation,
  RuleFinding,
  RuleResult,
  TestEvaluation,
} from '../core/result';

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

/** RFC 3986 unreserved bytes are kept; every other UTF-8 byte is %XX uppercase. */
export function encodeFindingIdentityComponent(value: string): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const unreserved =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x5f ||
      byte === 0x7e;
    out += unreserved ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * Normalize a report file path for the finding-identity key: repo/cwd-relative
 * POSIX path, the `runIdentity` normalization precedent (ADR-052 §3 step 3).
 * No symlink resolution, no case folding, no basename reduction.
 */
export function normalizeFindingIdentityFile(file: string): string {
  const rel = relative(process.cwd(), file).split('\\').join('/');
  return rel.startsWith('./') ? rel.slice(2) : rel;
}

const UNQUALIFIED_FRAMEWORKS = new Set(['', 'unknown', 'mixed']);

function qualifiedFramework(framework: string | undefined): string | undefined {
  return framework === undefined || UNQUALIFIED_FRAMEWORKS.has(framework) ? undefined : framework;
}

export interface FindingIdentitySubject {
  file: string;
  framework?: string;
  kind?: string;
  suite?: string[];
  name?: string;
  test_case?: string;
}

export interface FindingIdentityCandidateInput {
  ruleId: string;
  /** Report file value (as serialized in test.file). */
  file: string;
  framework?: string;
  kind?: string;
  suite?: readonly string[];
  name?: string;
  testCase?: string;
  /** Declaration is parameterized (it.each / pytest parametrize). */
  parameterized?: boolean;
  /** Framework was derived from bare globals (not explicit). */
  frameworkDerived?: boolean;
}

export interface FindingIdentityCandidate {
  candidate: string;
  basis: 'declaration' | 'fallback';
  confidence: 'high' | 'medium' | 'low';
  subject: FindingIdentitySubject;
  missingQualifiers: string[];
}

interface FindingIdentityQualifiers {
  framework?: string;
  kind?: string;
  name?: string;
  testCase?: string;
  suite?: string[];
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined;
}

function identityQualifiers(input: FindingIdentityCandidateInput): FindingIdentityQualifiers {
  return {
    framework: qualifiedFramework(input.framework),
    kind: nonEmpty(input.kind),
    name: nonEmpty(input.name),
    testCase: nonEmpty(input.testCase),
    suite: input.suite !== undefined && input.suite.length > 0 ? [...input.suite] : undefined,
  };
}

function missingIdentityQualifiers(fileScope: boolean, file: string, qualifiers: FindingIdentityQualifiers): string[] {
  if (fileScope) return file === '' ? ['file'] : [];
  const missing: string[] = [];
  if (qualifiers.framework === undefined) missing.push('framework');
  if (qualifiers.kind === undefined) missing.push('kind');
  if (qualifiers.name === undefined) missing.push('name');
  return missing;
}

function identityConfidence(
  basis: 'declaration' | 'fallback',
  fileScope: boolean,
  qualifiers: FindingIdentityQualifiers,
  frameworkDerived: boolean,
  parameterized: boolean,
): 'high' | 'medium' | 'low' {
  if (basis === 'fallback') return 'low';
  if (fileScope) return qualifiers.framework !== undefined && !frameworkDerived ? 'high' : 'medium';
  if (frameworkDerived || (parameterized && qualifiers.testCase === undefined) || qualifiers.suite === undefined) {
    return 'medium';
  }
  return 'high';
}

function findingIdentityCandidateString(
  basis: 'declaration' | 'fallback',
  input: FindingIdentityCandidateInput,
  qualifiers: FindingIdentityQualifiers,
): string {
  const prefix = basis === 'declaration' ? 'v1' : 'v1f';
  const suiteToken =
    qualifiers.suite === undefined ? '' : qualifiers.suite.map(encodeFindingIdentityComponent).join('/');
  return [
    prefix,
    encodeFindingIdentityComponent(input.ruleId),
    encodeFindingIdentityComponent(normalizeFindingIdentityFile(input.file)),
    encodeFindingIdentityComponent(qualifiers.framework ?? ''),
    encodeFindingIdentityComponent(qualifiers.kind ?? ''),
    suiteToken,
    encodeFindingIdentityComponent(qualifiers.name ?? ''),
    encodeFindingIdentityComponent(qualifiers.testCase ?? ''),
  ].join('|');
}

function findingIdentitySubject(file: string, qualifiers: FindingIdentityQualifiers): FindingIdentitySubject {
  return {
    file,
    ...(qualifiers.framework !== undefined ? { framework: qualifiers.framework } : {}),
    ...(qualifiers.kind !== undefined ? { kind: qualifiers.kind } : {}),
    ...(qualifiers.suite !== undefined ? { suite: qualifiers.suite } : {}),
    ...(qualifiers.name !== undefined ? { name: qualifiers.name } : {}),
    ...(qualifiers.testCase !== undefined ? { test_case: qualifiers.testCase } : {}),
  };
}

/**
 * Build the canonical finding-identity candidate string (ADR-052 §3–§4, §8.1).
 * Pure: no clock, randomness, environment, or filesystem reads beyond the
 * cwd-relative path normalization the runIdentity precedent uses.
 */
export function buildFindingIdentityCandidate(input: FindingIdentityCandidateInput): FindingIdentityCandidate {
  const qualifiers = identityQualifiers(input);
  const fileScope = qualifiers.kind === 'file';
  const missing = missingIdentityQualifiers(fileScope, input.file, qualifiers);
  const basis: 'declaration' | 'fallback' = missing.length === 0 ? 'declaration' : 'fallback';
  const confidence = identityConfidence(
    basis,
    fileScope,
    qualifiers,
    input.frameworkDerived === true,
    input.parameterized === true,
  );
  return {
    candidate: findingIdentityCandidateString(basis, input, qualifiers),
    basis,
    confidence,
    subject: findingIdentitySubject(input.file, qualifiers),
    missingQualifiers: missing,
  };
}

export interface ReportRepositoryContext {
  id?: string;
  revision?: string;
}

export interface ReportConfigSummary {
  rules: string[];
  overrides?: Record<string, unknown>;
  flags?: Record<string, boolean>;
  type?: string;
  adapter?: string;
  framework?: string;
}

export interface ReportConfigContext {
  fingerprint: string;
  summary?: ReportConfigSummary;
}

export interface ConfigContextInput {
  rules: readonly string[];
  type?: string;
  adapter?: string;
  framework?: string;
  overrides?: Record<string, unknown>;
  flags?: Record<string, boolean>;
  coverageMap?: readonly string[];
  sourceRevision?: string;
  mutationSourceRevision?: string;
  jestSourceRevision?: string;
}

export interface ReportExtras {
  repository?: ReportRepositoryContext;
  config?: ReportConfigContext;
}

/** Result of grouping a finding's declaration candidate across one report (ADR-052 §3). */
export interface FindingIdentityOutcome {
  finding_id?: string;
  status: 'resolved' | 'ambiguous';
  basis: 'declaration' | 'fallback';
  confidence: 'high' | 'medium' | 'low';
  subject: FindingIdentitySubject;
  missingQualifiers: string[];
}

function serializeIdentitySubject(subject: FindingIdentitySubject): Json {
  return {
    file: subject.file,
    ...(subject.framework !== undefined ? { framework: subject.framework } : {}),
    ...(subject.kind !== undefined ? { kind: subject.kind } : {}),
    ...(subject.suite !== undefined ? { suite: [...subject.suite] } : {}),
    ...(subject.name !== undefined ? { name: subject.name } : {}),
    ...(subject.test_case !== undefined ? { test_case: subject.test_case } : {}),
  };
}

function serializeFindingIdentity(identity: FindingIdentityOutcome): Json {
  return {
    ...(identity.finding_id !== undefined ? { finding_id: identity.finding_id } : {}),
    status: identity.status,
    basis: identity.basis,
    confidence: identity.confidence,
    subject: serializeIdentitySubject(identity.subject),
  };
}

function isParameterizedKind(kind: string): boolean {
  return kind === 'each' || kind.includes('.each');
}

function hasParametrizeEvidence(evidence: Readonly<Record<string, EvidenceRecord>> | undefined): boolean {
  if (evidence === undefined) return false;
  const assertionCount = evidence['assertion_count'] as unknown as Record<string, unknown> | undefined;
  return (
    assertionCount !== undefined &&
    (assertionCount.parametrize_cases !== undefined || assertionCount.parametrize_case_count !== undefined)
  );
}

/**
 * Build one identity outcome per finding in the report (ADR-052 §3 step 6):
 * duplicate candidate strings are marked `ambiguous` with no `finding_id`.
 * Grouping covers the distinct decision scopes (never serialized copies of the
 * same finding in `ruleResults` and `testResults`).
 */
function buildFindingIdentityMap(
  scopes: readonly { test: TestIdentity | null; finding: RuleFinding | null }[],
  analysis: AnalysisOutput,
  tests: readonly TestScopeResult[],
): Map<RuleFinding, FindingIdentityOutcome> {
  const entries: Array<{ finding: RuleFinding; candidate: FindingIdentityCandidate }> = [];
  for (const scope of scopes) {
    if (scope.finding === null) continue;
    const testScope = scope.test === null ? undefined : tests.find((t) => t.test.id === scope.test?.id);
    const testIdentity = testScope?.test ?? scope.test;
    const kind = testIdentity === null || testIdentity === undefined ? 'file' : testIdentity.declaration;
    const framework = testIdentity?.framework ?? analysis.subject.framework;
    const evidenceMap = scope.test === null ? analysis.evidence : (testScope?.evidence ?? analysis.evidence);
    const candidate = buildFindingIdentityCandidate({
      ruleId: scope.finding.rule_id,
      file: analysis.subject.file,
      framework,
      kind,
      ...(testIdentity !== null && testIdentity !== undefined ? { name: testIdentity.name } : {}),
      ...(testIdentity?.test_case !== undefined ? { testCase: testIdentity.test_case } : {}),
      parameterized: kind !== 'file' && (isParameterizedKind(kind) || hasParametrizeEvidence(evidenceMap)),
    });
    entries.push({ finding: scope.finding, candidate });
  }
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.candidate.candidate, (counts.get(entry.candidate.candidate) ?? 0) + 1);
  }
  const outcomes = new Map<RuleFinding, FindingIdentityOutcome>();
  for (const entry of entries) {
    const duplicate = (counts.get(entry.candidate.candidate) ?? 0) > 1;
    outcomes.set(entry.finding, {
      ...(duplicate ? {} : { finding_id: entry.candidate.candidate }),
      status: duplicate ? 'ambiguous' : 'resolved',
      basis: entry.candidate.basis,
      confidence: entry.candidate.confidence,
      subject: entry.candidate.subject,
      missingQualifiers: entry.candidate.missingQualifiers,
    });
  }
  return outcomes;
}

/**
 * Identity restrictions travel through the existing evaluation limitation
 * channel (ADR-052 §2.4, §4): ambiguous duplicates and fallback identities.
 */
function identityLimitations(identity: FindingIdentityOutcome): FindingLimitation[] {
  if (identity.status === 'ambiguous') {
    return [{ kind: 'ambiguous', detail: 'indistinguishable declarations in this report' }];
  }
  if (identity.basis === 'fallback' && identity.missingQualifiers.length > 0) {
    return [{ kind: 'missing', detail: `missing identity qualification: ${identity.missingQualifiers.join(', ')}` }];
  }
  return [];
}

function serializeLimitation(entry: FindingLimitation): Json {
  return {
    kind: entry.kind,
    ...(entry.reason_code !== undefined ? { reason_code: entry.reason_code } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    ...(entry.evidence_ref !== undefined ? { evidence_ref: entry.evidence_ref } : {}),
  };
}

function serializeEvaluation(evaluation: FindingEvaluation, extraLimitations: FindingLimitation[]): Json {
  const limitations = [...(evaluation.limitations ?? []), ...extraLimitations];
  return {
    applicability: evaluation.applicability,
    sufficiency: evaluation.sufficiency,
    reason_code: evaluation.reason_code,
    ...(limitations.length > 0 ? { limitations: limitations.map(serializeLimitation) } : {}),
  };
}

function serializeRepositoryContext(repository: ReportRepositoryContext): Json | undefined {
  const json: Json = {
    ...(repository.id !== undefined && repository.id !== '' ? { id: repository.id } : {}),
    ...(repository.revision !== undefined && repository.revision !== '' ? { revision: repository.revision } : {}),
  };
  return Object.keys(json).length > 0 ? json : undefined;
}

function serializeConfigSummary(summary: ReportConfigSummary): Json {
  return {
    rules: [...summary.rules],
    ...(summary.overrides !== undefined ? { overrides: summary.overrides } : {}),
    ...(summary.flags !== undefined ? { flags: { ...summary.flags } } : {}),
    ...(summary.type !== undefined ? { type: summary.type } : {}),
    ...(summary.adapter !== undefined ? { adapter: summary.adapter } : {}),
    ...(summary.framework !== undefined ? { framework: summary.framework } : {}),
  };
}

function serializeConfigContext(config: ReportConfigContext): Json {
  const json: Json = { fingerprint: config.fingerprint };
  if (config.summary !== undefined) {
    const summary = serializeConfigSummary(config.summary);
    if (Object.keys(summary).length > 0) json.summary = summary;
  }
  return json;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) out[key] = canonicalize(source[key]);
    }
    return out;
  }
  return value;
}

/** Stable JSON: sorted object keys and arrays (provenance contract §2.7). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** Deterministic SHA-256 over the canonical effective-config projection. */
export function configFingerprint(projection: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(projection)).digest('hex')}`;
}

/**
 * Config context for the report envelope (provenance contract §2.7): a
 * deterministic fingerprint over the effective configuration + a non-secret
 * summary. No environment, credentials, raw argv, timestamps or cwd; paths are
 * cwd-relative (runIdentity precedent).
 */
export function buildConfigContext(input: ConfigContextInput): ReportConfigContext {
  const rules = [...new Set(input.rules)].sort();
  const overrides =
    input.overrides !== undefined && Object.keys(input.overrides).length > 0 ? input.overrides : undefined;
  const flags: Record<string, boolean> = {};
  if (input.flags !== undefined) {
    for (const key of Object.keys(input.flags).sort()) flags[key] = input.flags[key];
  }
  const coverageMap =
    input.coverageMap !== undefined
      ? [...new Set(input.coverageMap.map((path) => normalizeFindingIdentityFile(path)))].sort()
      : undefined;
  const projection: Record<string, unknown> = {
    rules,
    ...(overrides !== undefined ? { rules_overrides: overrides } : {}),
    ...(input.type !== undefined ? { type: input.type } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.framework !== undefined ? { framework: input.framework } : {}),
    flags,
    ...(coverageMap !== undefined && coverageMap.length > 0 ? { coverage_map: coverageMap } : {}),
    ...(input.sourceRevision !== undefined ? { source_revision: input.sourceRevision } : {}),
    ...(input.mutationSourceRevision !== undefined ? { mutation_source_revision: input.mutationSourceRevision } : {}),
    ...(input.jestSourceRevision !== undefined ? { jest_source_revision: input.jestSourceRevision } : {}),
  };
  const enabledFlags: Record<string, boolean> = {};
  for (const key of Object.keys(flags)) {
    if (flags[key]) enabledFlags[key] = true;
  }
  const summary: ReportConfigSummary = {
    rules,
    ...(overrides !== undefined ? { overrides } : {}),
    ...(Object.keys(enabledFlags).length > 0 ? { flags: enabledFlags } : {}),
    ...(input.type !== undefined ? { type: input.type } : {}),
    ...(input.adapter !== undefined ? { adapter: input.adapter } : {}),
    ...(input.framework !== undefined ? { framework: input.framework } : {}),
  };
  return { fingerprint: configFingerprint(projection), summary };
}

function locationJson(location: EvidenceLocation): Json {
  const json: Json = {
    file: location.file,
    line: location.line,
    column: location.column,
  };
  // Provenance contract §2.2: a range is emitted only when the producer knows
  // the full span; both keys travel together (a half-range is never emitted).
  if (location.end_line !== undefined && location.end_column !== undefined) {
    json.end_line = location.end_line;
    json.end_column = location.end_column;
  }
  return json;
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

const MUTATION_EVIDENCE_TYPES = new Set(['mutation_score', 'uncovered_critical', 'coverage_range']);

/** Evidence origin taxonomy (provenance contract §2.4), consistent with provenance. */
export function evidenceOrigin(record: EvidenceRecord): 'static_collector' | 'coverage_report' | 'mutation_report' {
  if (record.provenance !== Provenance.EXTERNAL) return 'static_collector';
  return MUTATION_EVIDENCE_TYPES.has(record.type) ? 'mutation_report' : 'coverage_report';
}

/** Deterministic scope+type evidence id (provenance contract §2.3). */
export function evidenceIdFor(scopeKey: string, type: string): string {
  return `${scopeKey}:${type}`;
}

function serializeEvidence(record: EvidenceRecord, evidenceId: string): Json {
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
  // Provenance contract §2.3/§2.4: identity and origin, appended after the
  // fixed fields so existing record bytes are unchanged.
  json.evidence_id = evidenceId;
  json.origin = evidenceOrigin(record);
  return json;
}

/**
 * Finding-level derived provenance/availability (provenance §2.8): emit both
 * keys only when every resolved referenced record agrees on both values (or a
 * single record exists). Any disagreement omits both — never first-match wins.
 */
function deriveFindingProvenance(
  finding: RuleFinding,
  evidence: Readonly<Record<string, EvidenceRecord>>,
): { provenance: Provenance; availability: Availability } | undefined {
  const records = finding.evidence
    .map((type) => evidence[type])
    .filter((record): record is EvidenceRecord => record !== undefined);
  if (records.length === 0) return undefined;
  const first = records[0];
  const agree = records.every(
    (record) => record.provenance === first.provenance && record.availability === first.availability,
  );
  return agree ? { provenance: first.provenance, availability: first.availability } : undefined;
}

/** Finding evidence references within its own scope (provenance §3), order kept, duplicates collapsed. */
function findingEvidenceRefs(
  finding: RuleFinding,
  evidence: Readonly<Record<string, EvidenceRecord>> | undefined,
  scopeKey: string,
): string[] {
  if (evidence === undefined) return [];
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const type of finding.evidence) {
    if (evidence[type] === undefined) continue;
    const id = evidenceIdFor(scopeKey, type);
    if (!seen.has(id)) {
      seen.add(id);
      refs.push(id);
    }
  }
  return refs;
}

function serializeFinding(
  finding: RuleFinding,
  testId: string | null,
  evidence: Readonly<Record<string, EvidenceRecord>> | undefined,
  completeness: Completeness | undefined,
  scopeKey: string,
  identity: FindingIdentityOutcome | undefined,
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
  // WP3 task 4 (R10): per-finding severity, present-when-present — omitted,
  // never null, when the producing rule claimed no tier for this verdict.
  setIfPresent(json, 'severity', finding.severity);
  // 6.2 / provenance §2.8: provenance/availability derived from the referenced
  // records ONLY when they agree (or a single record resolves); disagreement
  // omits both keys — never "first record wins".
  if (evidence !== undefined) {
    const derived = deriveFindingProvenance(finding, evidence);
    if (derived !== undefined) {
      json.provenance = derived.provenance;
      json.availability = derived.availability;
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
  // Provenance/identity additions are appended after all pre-existing keys so
  // every older key keeps its exact relative order and bytes.
  if (finding.evaluation !== undefined) {
    json.evaluation = serializeEvaluation(
      finding.evaluation,
      identity === undefined ? [] : identityLimitations(identity),
    );
  }
  const refs = findingEvidenceRefs(finding, evidence, scopeKey);
  if (refs.length > 0) {
    json.evidence_refs = refs;
  }
  if (identity !== undefined) {
    json.finding_identity = serializeFindingIdentity(identity);
  }
  return json;
}

/** One finding, or none — an aborted scope carries no verdict, never a stand-in. */
function serializeFindings(
  finding: RuleFinding | null,
  testId: string | null,
  evidence: Readonly<Record<string, EvidenceRecord>> | undefined,
  completeness: Completeness | undefined,
  scopeKey: string,
  identityMap: ReadonlyMap<RuleFinding, FindingIdentityOutcome>,
): Json[] {
  return finding === null
    ? []
    : [serializeFinding(finding, testId, evidence, completeness, scopeKey, identityMap.get(finding))];
}

/**
 * One declaration's slice of the report (plan task 7): its OWN identity, own
 * analysis status, own evidence and own findings. Nothing here is derived from
 * a sibling, so a per-test FAIL can never be masked by a file-level PASS and a
 * file-level FAIL can never be attributed to a test that did not earn it.
 */
function serializeTestResult(
  scope: TestScopeResult,
  evaluations: readonly TestEvaluation[],
  identityMap: ReadonlyMap<RuleFinding, FindingIdentityOutcome>,
): Json {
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
      ...(scope.test.test_case !== undefined && scope.test.test_case !== '' ? { test_case: scope.test.test_case } : {}),
    },
    analysisStatus: scope.analysis.status,
    // Same rule as the top-level envelope: EVALUATED wins if ANY rule's scope
    // produced a verdict.
    evaluationStatus: evaluations.some((e) => e.status === EvaluationStatus.EVALUATED)
      ? EvaluationStatus.EVALUATED
      : EvaluationStatus.FAILED,
    completeness: scope.analysis.completeness,
    evidence: Object.fromEntries(
      Object.entries(scope.evidence).map(([type, record]) => [
        type,
        serializeEvidence(record, evidenceIdFor(scope.test.id, type)),
      ]),
    ),
    ruleResults: evaluations.flatMap((evaluation) =>
      serializeFindings(
        evaluation.finding,
        evaluation.test?.id ?? null,
        scope.evidence,
        scope.analysis.completeness,
        scope.test.id,
        identityMap,
      ),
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
  extras?: ReportExtras,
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
  const identityMap = buildFindingIdentityMap(scopes, analysis, tests);
  const testResults = tests.flatMap((scope) => {
    const perTest = evaluationsByTestId.get(scope.test.id);
    return perTest !== undefined && perTest.length > 0 ? [serializeTestResult(scope, perTest, identityMap)] : [];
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
      Object.entries(analysis.evidence).map(([type, record]) => [
        type,
        serializeEvidence(record, evidenceIdFor('file', type)),
      ]),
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
      return serializeFindings(
        scope.finding,
        scope.test?.id ?? null,
        evidence,
        completenessValue,
        scope.test === null ? 'file' : scope.test.id,
        identityMap,
      );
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
    // Provenance contract §2.1/§2.7: optional envelope provenance context,
    // present only when the caller supplied it (absence = not captured).
    ...(() => {
      const repository = extras?.repository === undefined ? undefined : serializeRepositoryContext(extras.repository);
      return repository !== undefined ? { repository } : {};
    })(),
    ...(extras?.config !== undefined ? { config: serializeConfigContext(extras.config) } : {}),
    testResults,
    summary: summarize(scopes),
    ...(rules !== undefined && rules.length > 1 ? { rules } : {}),
  };
  return JSON.stringify(report, null, 2);
}
