/**
 * Baseline contract v1 types (docs/baseline-contract.md §3; ADR-053).
 *
 * The baseline is a separate local artifact, not a report variant. These types
 * are the owning-layer shapes used by projection, validation, and atomic
 * storage; the report wire (schemaVersion 0.6) is untouched.
 */

export const BASELINE_FORMAT_VERSION = 1 as const;

/** Owner-decided default path (plan §4); every operation accepts an explicit override. */
export const DEFAULT_BASELINE_PATH = '.checktest/baseline.json';

export type BaselineCompleteness = 'COMPLETE' | 'INCOMPLETE' | 'NOT_APPLICABLE';

export type BaselineRuleStatus = 'active' | 'draft' | 'deprecated';

export type BaselineOutcome = 'PASS' | 'FAIL' | 'INDETERMINATE' | 'N/A';

export type BaselineAvailability = 'KNOWN' | 'UNKNOWN' | 'NOT_APPLICABLE';

export type BaselineProvenance = 'DIRECT' | 'DERIVED' | 'EXTERNAL';

export type BaselineEvidenceOrigin =
  'static_collector' | 'test_runner' | 'coverage_report' | 'mutation_report' | 'other';

export type BaselineEvidenceStrength = 'SYNTAX_OBSERVED' | 'EXECUTION_ESTABLISHED' | 'UNSUPPORTED';

export type BaselineLimitationKind = 'missing' | 'unsupported' | 'partial' | 'stale' | 'ambiguous' | 'unavailable';

export type BaselineApplicability = 'APPLICABLE' | 'NOT_APPLICABLE' | 'UNDETERMINED';

export type BaselineSufficiency = 'SUFFICIENT' | 'INSUFFICIENT' | 'NOT_EVALUATED';

export type BaselineIdentityStatus = 'resolved' | 'ambiguous';

export type BaselineIdentityBasis = 'declaration' | 'fallback';

export type BaselineIdentityConfidence = 'high' | 'medium' | 'low';

export type BaselineClassificationSource = 'EXPLICIT' | 'INFERRED' | 'DEFAULT';

export type BaselineCapabilityStatus = 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';

export interface BaselineLimitation {
  kind: BaselineLimitationKind;
  reason_code?: string;
  detail?: string;
}

export interface BaselineRepository {
  id?: string;
  revision?: string;
}

export interface BaselineConfigSummary {
  rules: string[];
  overrides?: Record<string, unknown>;
  flags?: Record<string, boolean>;
  type?: string;
  adapter?: string;
  framework?: string;
}

export interface BaselineConfig {
  fingerprint: string;
  summary?: BaselineConfigSummary;
}

export interface BaselineRule {
  id: string;
  version: string;
  status: BaselineRuleStatus;
}

export interface BaselineAdapter {
  id: string;
  version?: string;
  collectors: string[];
}

export interface BaselineTestType {
  value: string;
  source: BaselineClassificationSource;
}

export interface BaselineScope {
  files: string[];
  test_type: BaselineTestType;
  construct: string;
  capabilities: Record<string, BaselineCapabilityStatus>;
}

export interface BaselineFindingIdentitySubject {
  file: string;
  framework?: string;
  kind?: string;
  suite?: string[];
  name?: string;
  test_case?: string;
}

export interface BaselineFindingIdentity {
  finding_id?: string;
  status: BaselineIdentityStatus;
  basis: BaselineIdentityBasis;
  confidence: BaselineIdentityConfidence;
  subject: BaselineFindingIdentitySubject;
  body_hash?: string;
}

export interface BaselineFindingEvaluation {
  applicability: BaselineApplicability;
  sufficiency: BaselineSufficiency;
  reason_code: string;
  limitations?: BaselineLimitation[];
}

export interface BaselineEvidenceRecord {
  evidence_id: string;
  type: string;
  availability: BaselineAvailability;
  provenance: BaselineProvenance;
  origin?: BaselineEvidenceOrigin;
  collector_version?: string;
  evidence_strength?: BaselineEvidenceStrength;
}

export interface BaselineFinding {
  rule_id: string;
  rule_version: string;
  outcome: BaselineOutcome;
  finding_identity: BaselineFindingIdentity;
  completeness?: BaselineCompleteness;
  evaluation: BaselineFindingEvaluation;
  evidence: BaselineEvidenceRecord[];
}

export interface Baseline {
  baselineFormatVersion: typeof BASELINE_FORMAT_VERSION;
  checktestVersion: string;
  schemaVersion: string;
  repository: BaselineRepository;
  timestamp: string;
  config: BaselineConfig;
  rules: BaselineRule[];
  adapters: BaselineAdapter[];
  scope: BaselineScope;
  completeness: BaselineCompleteness;
  limitations: BaselineLimitation[];
  findings: BaselineFinding[];
}

/** Explicit baseline operation failure (missing/invalid baseline, refusal, write error). */
export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BaselineError';
  }
}
