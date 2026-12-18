/**
 * Projection from a `check` JSON report to a baseline v1 document
 * (docs/baseline-contract.md §3, §6.1).
 *
 * Pure: no filesystem writes, no clock read unless the caller omits `timestamp`.
 * The projection stores only the compact baseline fields — never line numbers,
 * `test_id`/`TestIdentity`, locations, free-form `reason` prose, raw evidence
 * payloads, or run-log fields — and normalizes every path to repo-relative POSIX.
 */

import { relative } from 'path';
import {
  BASELINE_FORMAT_VERSION,
  BaselineError,
  type Baseline,
  type BaselineAdapter,
  type BaselineCapabilityStatus,
  type BaselineClassificationSource,
  type BaselineCompleteness,
  type BaselineConfig,
  type BaselineConfigSummary,
  type BaselineEvidenceOrigin,
  type BaselineEvidenceRecord,
  type BaselineEvidenceStrength,
  type BaselineFinding,
  type BaselineFindingEvaluation,
  type BaselineFindingIdentity,
  type BaselineFindingIdentitySubject,
  type BaselineLimitation,
  type BaselineOutcome,
  type BaselineRule,
  type BaselineTestType,
} from './types';

export interface BaselineProjectionContext {
  /** CheckTest CLI version (package.json version). */
  checktestVersion: string;
  /** Wall-clock timestamp; omit only when the caller accepts the current time. */
  timestamp?: string;
  /** Selected/evaluated rules for the run; derived from findings when omitted. */
  selectedRules?: readonly BaselineRule[];
  /** Explicit caller-supplied repository.id; never inferred from git/fs. */
  repositoryId?: string;
  /** Adapter module version for `adapters[].version`, when known. */
  adapterVersion?: string;
}

const AVAILABILITY_VALUES = new Set(['KNOWN', 'UNKNOWN', 'NOT_APPLICABLE']);
const PROVENANCE_VALUES = new Set(['DIRECT', 'DERIVED', 'EXTERNAL']);
const ORIGIN_VALUES = new Set(['static_collector', 'test_runner', 'coverage_report', 'mutation_report', 'other']);
const STRENGTH_VALUES = new Set(['SYNTAX_OBSERVED', 'EXECUTION_ESTABLISHED', 'UNSUPPORTED']);
const LIMITATION_KINDS = new Set(['missing', 'unsupported', 'partial', 'stale', 'ambiguous', 'unavailable']);
const APPLICABILITY_VALUES = new Set(['APPLICABLE', 'NOT_APPLICABLE', 'UNDETERMINED']);
const SUFFICIENCY_VALUES = new Set(['SUFFICIENT', 'INSUFFICIENT', 'NOT_EVALUATED']);
const IDENTITY_STATUS_VALUES = new Set(['resolved', 'ambiguous']);
const IDENTITY_BASIS_VALUES = new Set(['declaration', 'fallback']);
const IDENTITY_CONFIDENCE_VALUES = new Set(['high', 'medium', 'low']);
const CLASSIFICATION_SOURCE_VALUES = new Set(['EXPLICIT', 'INFERRED', 'DEFAULT']);
const CAPABILITY_VALUES = new Set(['AVAILABLE', 'PARTIAL', 'UNAVAILABLE']);
const COMPLETENESS_VALUES = new Set(['COMPLETE', 'INCOMPLETE', 'NOT_APPLICABLE']);
const OUTCOME_VALUES = new Set(['PASS', 'FAIL', 'INDETERMINATE', 'N/A']);
const RULE_STATUS_VALUES = new Set(['active', 'draft', 'deprecated']);

type UnknownRecord = Record<string, unknown>;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown, path: string): UnknownRecord {
  if (!isRecord(value)) throw new BaselineError(`${path} must be an object`);
  return value;
}

function requireString(record: UnknownRecord, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new BaselineError(`${path}.${key} must be a string`);
  return value;
}

function optionalString(record: UnknownRecord, key: string, path: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BaselineError(`${path}.${key} must be a string when present`);
  return value;
}

function requireEnum<T extends string>(value: unknown, allowed: ReadonlySet<string>, path: string): T {
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new BaselineError(`${path} has unsupported value ${JSON.stringify(value)}`);
  }
  return value as T;
}

function optionalEnum<T extends string>(value: unknown, allowed: ReadonlySet<string>, path: string): T | undefined {
  if (value === undefined) return undefined;
  return requireEnum<T>(value, allowed, path);
}

function requireStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new BaselineError(`${path} must be an array of strings`);
  }
  return value as string[];
}

/** Strip path segments down to a normalized repo-relative POSIX path; reject escapes. */
export function normalizeRepoPath(raw: string): string {
  if (raw === '') throw new BaselineError('non-portable path: empty string');
  const rel = relative(process.cwd(), raw).split('\\').join('/');
  const normalized = rel.startsWith('./') ? rel.slice(2) : rel;
  if (normalized === '' || normalized === '.') {
    throw new BaselineError(`non-portable path '${raw}': resolves to the working directory`);
  }
  // `raw` may be absolute when it lives under the working directory: the
  // relative path above is the portable form. Anything outside the working
  // directory already carries a `..` segment and is rejected below.
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    throw new BaselineError(`non-portable path '${raw}': absolute paths are not allowed in a baseline`);
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new BaselineError(`non-portable path '${raw}': '..' segments are not allowed in a baseline`);
  }
  return normalized;
}

/**
 * Report evidence ids are `<scopeKey>:<type>` (report contract §2.3), where the
 * scope key carries the analyzed file path. Normalize the path prefix so a
 * report produced from an absolute `--test` path still yields a portable id.
 */
export function normalizeEvidenceId(rawId: string): string {
  if (rawId.startsWith('file:')) return rawId;
  const lastColon = rawId.lastIndexOf(':');
  if (lastColon <= 0) return rawId;
  const scopeKey = rawId.slice(0, lastColon);
  const type = rawId.slice(lastColon + 1);
  const hash = scopeKey.indexOf('#');
  if (hash > 0) {
    const file = normalizeRepoPath(scopeKey.slice(0, hash));
    return `${file}${scopeKey.slice(hash)}:${type}`;
  }
  return rawId;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (isRecord(value)) {
    const out: UnknownRecord = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (value[key] !== undefined) out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

function orderLimitation(entry: BaselineLimitation): BaselineLimitation {
  return {
    kind: entry.kind,
    ...(entry.reason_code !== undefined ? { reason_code: entry.reason_code } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
  };
}

function projectLimitations(raw: unknown, path: string): BaselineLimitation[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BaselineError(`${path} must be an array`);
  return raw.map((item, index) => {
    const record = asRecord(item, `${path}[${index}]`);
    const kind = requireEnum<BaselineLimitation['kind']>(record.kind, LIMITATION_KINDS, `${path}[${index}].kind`);
    const reason_code = optionalString(record, 'reason_code', `${path}[${index}]`);
    const detail = optionalString(record, 'detail', `${path}[${index}]`);
    return orderLimitation({
      kind,
      ...(reason_code !== undefined ? { reason_code } : {}),
      ...(detail !== undefined ? { detail } : {}),
    });
  });
}

interface EvidenceIndexEntry {
  type: string;
  record: UnknownRecord;
}

function indexEvidenceMap(index: Map<string, EvidenceIndexEntry>, map: unknown, path: string): void {
  const recordMap = asRecord(map, path);
  for (const type of Object.keys(recordMap).sort(compareStrings)) {
    const record = asRecord(recordMap[type], `${path}.${type}`);
    const evidenceId = requireString(record, 'evidence_id', `${path}.${type}`);
    index.set(evidenceId, { type, record });
  }
}

function compactEvidenceRecord(entry: EvidenceIndexEntry, evidenceId: string): BaselineEvidenceRecord {
  const record = entry.record;
  const availability = requireEnum<BaselineEvidenceRecord['availability']>(
    record.availability,
    AVAILABILITY_VALUES,
    `evidence '${evidenceId}'.availability`,
  );
  const provenance = requireEnum<BaselineEvidenceRecord['provenance']>(
    record.provenance,
    PROVENANCE_VALUES,
    `evidence '${evidenceId}'.provenance`,
  );
  const origin = optionalEnum<BaselineEvidenceOrigin>(record.origin, ORIGIN_VALUES, `evidence '${evidenceId}'.origin`);
  const collectorVersion = optionalString(record, 'collector_version', `evidence '${evidenceId}'`);
  const strength = optionalEnum<BaselineEvidenceStrength>(
    record.evidenceStrength,
    STRENGTH_VALUES,
    `evidence '${evidenceId}'.evidenceStrength`,
  );
  return {
    evidence_id: evidenceId,
    type: entry.type,
    availability,
    provenance,
    ...(origin !== undefined ? { origin } : {}),
    ...(collectorVersion !== undefined ? { collector_version: collectorVersion } : {}),
    ...(strength !== undefined ? { evidence_strength: strength } : {}),
  };
}

function projectFindingIdentity(raw: unknown, path: string): BaselineFindingIdentity {
  const identity = asRecord(raw, path);
  const status = requireEnum<BaselineFindingIdentity['status']>(
    identity.status,
    IDENTITY_STATUS_VALUES,
    `${path}.status`,
  );
  const basis = requireEnum<BaselineFindingIdentity['basis']>(identity.basis, IDENTITY_BASIS_VALUES, `${path}.basis`);
  const confidence = requireEnum<BaselineFindingIdentity['confidence']>(
    identity.confidence,
    IDENTITY_CONFIDENCE_VALUES,
    `${path}.confidence`,
  );
  const subjectRaw = asRecord(identity.subject, `${path}.subject`);
  const file = normalizeRepoPath(requireString(subjectRaw, 'file', `${path}.subject`));
  const framework = optionalString(subjectRaw, 'framework', `${path}.subject`);
  const kind = optionalString(subjectRaw, 'kind', `${path}.subject`);
  const suite =
    subjectRaw.suite === undefined ? undefined : requireStringArray(subjectRaw.suite, `${path}.subject.suite`);
  const name = optionalString(subjectRaw, 'name', `${path}.subject`);
  const testCase = optionalString(subjectRaw, 'test_case', `${path}.subject`);
  const subject: BaselineFindingIdentitySubject = {
    file,
    ...(framework !== undefined ? { framework } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(suite !== undefined ? { suite: [...suite] } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(testCase !== undefined ? { test_case: testCase } : {}),
  };
  const findingId = optionalString(identity, 'finding_id', path);
  if (status === 'resolved' && findingId === undefined) {
    throw new BaselineError(`${path}: a resolved finding_identity requires finding_id`);
  }
  if (status === 'ambiguous' && findingId !== undefined) {
    throw new BaselineError(`${path}: an ambiguous finding_identity must not carry finding_id`);
  }
  const bodyHash = optionalString(identity, 'body_hash', path);
  return {
    ...(findingId !== undefined ? { finding_id: findingId } : {}),
    status,
    basis,
    confidence,
    subject,
    ...(bodyHash !== undefined ? { body_hash: bodyHash } : {}),
  };
}

function projectEvaluation(raw: unknown, path: string): BaselineFindingEvaluation {
  const evaluation = asRecord(raw, path);
  const applicability = requireEnum<BaselineFindingEvaluation['applicability']>(
    evaluation.applicability,
    APPLICABILITY_VALUES,
    `${path}.applicability`,
  );
  const sufficiency = requireEnum<BaselineFindingEvaluation['sufficiency']>(
    evaluation.sufficiency,
    SUFFICIENCY_VALUES,
    `${path}.sufficiency`,
  );
  const reasonCode = requireString(evaluation, 'reason_code', path);
  const limitations = projectLimitations(evaluation.limitations, `${path}.limitations`);
  return {
    applicability,
    sufficiency,
    reason_code: reasonCode,
    ...(limitations.length > 0 ? { limitations } : {}),
  };
}

function projectConfigRaw(raw: unknown): BaselineConfig {
  const config = asRecord(raw, 'report.config');
  const fingerprint = requireString(config, 'fingerprint', 'report.config');
  if (config.summary === undefined) return { fingerprint };
  const summaryRaw = asRecord(config.summary, 'report.config.summary');
  const rules = [...new Set(requireStringArray(summaryRaw.rules, 'report.config.summary.rules'))].sort(compareStrings);
  const overrides =
    summaryRaw.overrides === undefined
      ? undefined
      : (sortKeysDeep(asRecord(summaryRaw.overrides, 'report.config.summary.overrides')) as Record<string, unknown>);
  let flags: Record<string, boolean> | undefined;
  if (summaryRaw.flags !== undefined) {
    const rawFlags = asRecord(summaryRaw.flags, 'report.config.summary.flags');
    flags = {};
    for (const key of Object.keys(rawFlags).sort(compareStrings)) {
      if (typeof rawFlags[key] !== 'boolean') {
        throw new BaselineError(`report.config.summary.flags.${key} must be a boolean`);
      }
      flags[key] = rawFlags[key] as boolean;
    }
  }
  const type = optionalString(summaryRaw, 'type', 'report.config.summary');
  const adapter = optionalString(summaryRaw, 'adapter', 'report.config.summary');
  const framework = optionalString(summaryRaw, 'framework', 'report.config.summary');
  const summary: BaselineConfigSummary = {
    rules,
    ...(overrides !== undefined ? { overrides } : {}),
    ...(flags !== undefined ? { flags } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(adapter !== undefined ? { adapter } : {}),
    ...(framework !== undefined ? { framework } : {}),
  };
  return { fingerprint, summary };
}

function deriveRules(
  rawFindings: readonly UnknownRecord[],
  selectedRules: readonly BaselineRule[] | undefined,
): BaselineRule[] {
  if (selectedRules !== undefined) {
    return [...selectedRules]
      .map((rule) => ({ id: rule.id, version: rule.version, status: rule.status }))
      .sort((a, b) => compareStrings(a.id, b.id));
  }
  const byId = new Map<string, BaselineRule>();
  for (const [index, finding] of rawFindings.entries()) {
    const ruleId = requireString(finding, 'rule_id', `report.ruleResults[${index}]`);
    if (byId.has(ruleId)) continue;
    const version = optionalString(finding, 'ruleVersion', `report.ruleResults[${index}]`);
    const statusRaw = finding.ruleStatus;
    if (version === undefined || statusRaw === undefined) {
      throw new BaselineError(
        `report finding for '${ruleId}' lacks ruleVersion/ruleStatus; pass selectedRules to project the baseline`,
      );
    }
    const status = requireEnum<BaselineRule['status']>(
      statusRaw,
      RULE_STATUS_VALUES,
      `report.ruleResults[${index}].ruleStatus`,
    );
    byId.set(ruleId, { id: ruleId, version, status });
  }
  return [...byId.values()].sort((a, b) => compareStrings(a.id, b.id));
}

function projectAdapters(
  rawReport: UnknownRecord,
  evidenceIndex: ReadonlyMap<string, EvidenceIndexEntry>,
  adapterVersion: string | undefined,
): BaselineAdapter[] {
  const adapterId = optionalString(rawReport, 'adapter', 'report');
  if (adapterId === undefined || adapterId === '') return [];
  const collectors = new Set<string>();
  for (const entry of evidenceIndex.values()) {
    const collectorVersion = entry.record.collector_version;
    if (typeof collectorVersion === 'string' && collectorVersion !== '') collectors.add(collectorVersion);
  }
  return [
    {
      id: adapterId,
      ...(adapterVersion !== undefined && adapterVersion !== '' ? { version: adapterVersion } : {}),
      collectors: [...collectors].sort(compareStrings),
    },
  ];
}

function projectScope(rawReport: UnknownRecord): Baseline['scope'] {
  const test = asRecord(rawReport.test, 'report.test');
  const file = normalizeRepoPath(requireString(test, 'file', 'report.test'));
  const testTypeRaw = asRecord(rawReport.test_type, 'report.test_type');
  const testType: BaselineTestType = {
    value: requireString(testTypeRaw, 'value', 'report.test_type'),
    source: requireEnum<BaselineClassificationSource>(
      testTypeRaw.source,
      CLASSIFICATION_SOURCE_VALUES,
      'report.test_type.source',
    ),
  };
  const construct = requireString(rawReport, 'scope', 'report');
  const capabilitiesRaw = asRecord(rawReport.capabilities, 'report.capabilities');
  const capabilities: Record<string, BaselineCapabilityStatus> = {};
  for (const key of Object.keys(capabilitiesRaw).sort(compareStrings)) {
    capabilities[key] = requireEnum<BaselineCapabilityStatus>(
      capabilitiesRaw[key],
      CAPABILITY_VALUES,
      `report.capabilities.${key}`,
    );
  }
  return { files: [file], test_type: testType, construct, capabilities };
}

function findingSortKey(finding: BaselineFinding): string {
  const subject = finding.finding_identity.subject;
  return [
    subject.file,
    finding.rule_id,
    finding.finding_identity.finding_id ?? JSON.stringify(subject),
    finding.outcome,
    finding.rule_version,
  ].join('\u0000');
}

function dedupeLimitations(limitations: readonly BaselineLimitation[]): BaselineLimitation[] {
  const seen = new Set<string>();
  const unique: BaselineLimitation[] = [];
  for (const limitation of limitations) {
    const key = JSON.stringify([limitation.kind, limitation.reason_code ?? null, limitation.detail ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(orderLimitation(limitation));
  }
  return unique.sort((a, b) => {
    const byKind = compareStrings(a.kind, b.kind);
    if (byKind !== 0) return byKind;
    const byReason = compareStrings(a.reason_code ?? '', b.reason_code ?? '');
    if (byReason !== 0) return byReason;
    return compareStrings(a.detail ?? '', b.detail ?? '');
  });
}

/**
 * Build a baseline v1 object from a check JSON report. The report is validated
 * structurally as it is read; missing required context is an explicit error,
 * never a fabricated default.
 */
export function baselineFromReport(report: unknown, context: BaselineProjectionContext): Baseline {
  const rawReport = asRecord(report, 'report');
  const rawFindings: UnknownRecord[] = (() => {
    const results = rawReport.ruleResults;
    if (!Array.isArray(results)) throw new BaselineError('report.ruleResults must be an array');
    return results.map((item, index) => asRecord(item, `report.ruleResults[${index}]`));
  })();

  const rules = deriveRules(rawFindings, context.selectedRules);
  const evidenceIndex = new Map<string, EvidenceIndexEntry>();
  indexEvidenceMap(evidenceIndex, rawReport.evidence, 'report.evidence');
  if (rawReport.testResults !== undefined) {
    if (!Array.isArray(rawReport.testResults)) throw new BaselineError('report.testResults must be an array');
    rawReport.testResults.forEach((testResult, index) => {
      const record = asRecord(testResult, `report.testResults[${index}]`);
      if (record.evidence !== undefined) {
        indexEvidenceMap(evidenceIndex, record.evidence, `report.testResults[${index}].evidence`);
      }
    });
  }

  const findings: BaselineFinding[] = rawFindings.map((raw, index) => {
    const path = `report.ruleResults[${index}]`;
    const ruleId = requireString(raw, 'rule_id', path);
    const ruleVersion = optionalString(raw, 'ruleVersion', path) ?? rules.find((rule) => rule.id === ruleId)?.version;
    if (ruleVersion === undefined) {
      throw new BaselineError(`${path}: missing ruleVersion for '${ruleId}'`);
    }
    const outcome = requireEnum<BaselineOutcome>(raw.result, OUTCOME_VALUES, `${path}.result`);
    const identity = projectFindingIdentity(raw.finding_identity, `${path}.finding_identity`);
    let completeness: BaselineCompleteness | undefined;
    if (raw.completeness !== undefined) {
      completeness = requireEnum<BaselineCompleteness>(raw.completeness, COMPLETENESS_VALUES, `${path}.completeness`);
    }
    const evaluation = projectEvaluation(raw.evaluation, `${path}.evaluation`);
    const refs = raw.evidence_refs === undefined ? [] : requireStringArray(raw.evidence_refs, `${path}.evidence_refs`);
    const evidenceById = new Map<string, BaselineEvidenceRecord>();
    for (const ref of refs) {
      const entry = evidenceIndex.get(ref);
      if (entry === undefined) continue;
      const normalizedId = normalizeEvidenceId(ref);
      if (!evidenceById.has(normalizedId)) {
        evidenceById.set(normalizedId, compactEvidenceRecord(entry, normalizedId));
      }
    }
    const evidence = [...evidenceById.values()].sort((a, b) => compareStrings(a.evidence_id, b.evidence_id));
    return {
      rule_id: ruleId,
      rule_version: ruleVersion,
      outcome,
      finding_identity: identity,
      ...(completeness !== undefined ? { completeness } : {}),
      evaluation,
      evidence,
    };
  });
  findings.sort((a, b) => compareStrings(findingSortKey(a), findingSortKey(b)));

  const runLimitations = dedupeLimitations(findings.flatMap((finding) => finding.evaluation.limitations ?? []));
  const completeness = requireEnum<BaselineCompleteness>(
    rawReport.completeness,
    COMPLETENESS_VALUES,
    'report.completeness',
  );
  const schemaVersion = requireString(rawReport, 'schemaVersion', 'report');
  const config = projectConfigRaw(rawReport.config);
  const adapters = projectAdapters(rawReport, evidenceIndex, context.adapterVersion);

  let repository: Baseline['repository'];
  const rawRepository = rawReport.repository === undefined ? {} : asRecord(rawReport.repository, 'report.repository');
  const repositoryId = context.repositoryId ?? optionalString(rawRepository, 'id', 'report.repository');
  const revision = optionalString(rawRepository, 'revision', 'report.repository');
  repository = {
    ...(repositoryId !== undefined ? { id: repositoryId } : {}),
    ...(revision !== undefined ? { revision } : {}),
  };

  return {
    baselineFormatVersion: BASELINE_FORMAT_VERSION,
    checktestVersion: context.checktestVersion,
    schemaVersion,
    repository,
    timestamp: context.timestamp ?? new Date().toISOString(),
    config,
    rules,
    adapters,
    scope: projectScope(rawReport),
    completeness,
    limitations: runLimitations,
    findings,
  };
}

function orderConfigSummary(summary: BaselineConfigSummary): BaselineConfigSummary {
  return {
    rules: [...summary.rules],
    ...(summary.overrides !== undefined
      ? { overrides: sortKeysDeep(summary.overrides) as Record<string, unknown> }
      : {}),
    ...(summary.flags !== undefined
      ? {
          flags: Object.fromEntries(
            Object.keys(summary.flags)
              .sort(compareStrings)
              .map((key) => [key, summary.flags?.[key] === true]),
          ),
        }
      : {}),
    ...(summary.type !== undefined ? { type: summary.type } : {}),
    ...(summary.adapter !== undefined ? { adapter: summary.adapter } : {}),
    ...(summary.framework !== undefined ? { framework: summary.framework } : {}),
  };
}

function orderIdentitySubject(subject: BaselineFindingIdentitySubject): BaselineFindingIdentitySubject {
  return {
    file: subject.file,
    ...(subject.framework !== undefined ? { framework: subject.framework } : {}),
    ...(subject.kind !== undefined ? { kind: subject.kind } : {}),
    ...(subject.suite !== undefined ? { suite: [...subject.suite] } : {}),
    ...(subject.name !== undefined ? { name: subject.name } : {}),
    ...(subject.test_case !== undefined ? { test_case: subject.test_case } : {}),
  };
}

function orderFindingIdentity(identity: BaselineFindingIdentity): BaselineFindingIdentity {
  return {
    ...(identity.finding_id !== undefined ? { finding_id: identity.finding_id } : {}),
    status: identity.status,
    basis: identity.basis,
    confidence: identity.confidence,
    subject: orderIdentitySubject(identity.subject),
    ...(identity.body_hash !== undefined ? { body_hash: identity.body_hash } : {}),
  };
}

function orderFindingEvaluation(evaluation: BaselineFindingEvaluation): BaselineFindingEvaluation {
  return {
    applicability: evaluation.applicability,
    sufficiency: evaluation.sufficiency,
    reason_code: evaluation.reason_code,
    ...(evaluation.limitations !== undefined && evaluation.limitations.length > 0
      ? { limitations: evaluation.limitations.map(orderLimitation) }
      : {}),
  };
}

function orderEvidence(record: BaselineEvidenceRecord): BaselineEvidenceRecord {
  return {
    evidence_id: record.evidence_id,
    type: record.type,
    availability: record.availability,
    provenance: record.provenance,
    ...(record.origin !== undefined ? { origin: record.origin } : {}),
    ...(record.collector_version !== undefined ? { collector_version: record.collector_version } : {}),
    ...(record.evidence_strength !== undefined ? { evidence_strength: record.evidence_strength } : {}),
  };
}

function orderFinding(finding: BaselineFinding): BaselineFinding {
  return {
    rule_id: finding.rule_id,
    rule_version: finding.rule_version,
    outcome: finding.outcome,
    finding_identity: orderFindingIdentity(finding.finding_identity),
    ...(finding.completeness !== undefined ? { completeness: finding.completeness } : {}),
    evaluation: orderFindingEvaluation(finding.evaluation),
    evidence: finding.evidence.map(orderEvidence),
  };
}

/**
 * Deterministic UTF-8/LF serialization with the fixed key order of contract
 * §3.1 and a trailing newline (contract §6.1).
 */
export function serializeBaseline(baseline: Baseline): string {
  const ordered = {
    baselineFormatVersion: baseline.baselineFormatVersion,
    checktestVersion: baseline.checktestVersion,
    schemaVersion: baseline.schemaVersion,
    repository: {
      ...(baseline.repository.id !== undefined ? { id: baseline.repository.id } : {}),
      ...(baseline.repository.revision !== undefined ? { revision: baseline.repository.revision } : {}),
    },
    timestamp: baseline.timestamp,
    config: {
      fingerprint: baseline.config.fingerprint,
      ...(baseline.config.summary !== undefined ? { summary: orderConfigSummary(baseline.config.summary) } : {}),
    },
    rules: baseline.rules.map((rule) => ({ id: rule.id, version: rule.version, status: rule.status })),
    adapters: baseline.adapters.map((adapter) => ({
      id: adapter.id,
      ...(adapter.version !== undefined ? { version: adapter.version } : {}),
      collectors: [...adapter.collectors],
    })),
    scope: {
      files: [...baseline.scope.files],
      test_type: { value: baseline.scope.test_type.value, source: baseline.scope.test_type.source },
      construct: baseline.scope.construct,
      capabilities: Object.fromEntries(
        Object.keys(baseline.scope.capabilities)
          .sort(compareStrings)
          .map((key) => [key, baseline.scope.capabilities[key]]),
      ),
    },
    completeness: baseline.completeness,
    limitations: baseline.limitations.map(orderLimitation),
    findings: baseline.findings.map(orderFinding),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
