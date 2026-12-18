/**
 * Read-only baseline validation (docs/baseline-contract.md §6.2).
 *
 * Rejects malformed JSON, schema-invalid content, missing/non-integer/unsupported
 * baselineFormatVersion, finding-identity inconsistencies, forbidden report-only
 * fields, non-portable paths, secrets, and obvious machine-specific paths. Never
 * reads or writes the filesystem (the storage layer supplies the text).
 */

import { BASELINE_FORMAT_VERSION, BaselineError, type Baseline } from './types';

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SCHEMA_VERSION_PATTERN = /^\d+\.\d+$/;
const FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;
const RULE_VERSION_PATTERN = /^\d+\.\d+$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

const RULE_STATUS_VALUES = new Set(['active', 'draft', 'deprecated']);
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

const SECRET_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  {
    name: 'provider token',
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/,
  },
  { name: 'Bearer credential', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/ },
  {
    name: 'secret-like assignment',
    re: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|authorization|token)\s*[:=]\s*["']?(\[REDACTED\]|[^\s"',}\]]+)/i,
  },
  {
    name: 'secret-like flag',
    re: /(?:^|\s)--?[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[-_]?key|credential|authorization|auth|private[-_]?key)[A-Za-z0-9_-]*(?:=|\s+)(?!\[REDACTED\])([^\s"']+)/i,
  },
];

const MACHINE_PATH_PATTERN = /(?:^|[\s"'=(\[])(?:\/(?:Users|home|private|var\/folders|tmp|root)\/|[A-Za-z]:[\\/])/;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: UnknownRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function describe(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    const rendered = JSON.stringify(value);
    return rendered === undefined ? String(value) : rendered;
  } catch {
    return String(value);
  }
}

function requireObject(value: unknown, path: string, errors: string[]): UnknownRecord | undefined {
  if (!isRecord(value)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  return value;
}

function requireStringField(
  record: UnknownRecord,
  key: string,
  path: string,
  errors: string[],
  options: { pattern?: RegExp; nonEmpty?: boolean } = {},
): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') {
    errors.push(`${path}.${key} must be a string`);
    return undefined;
  }
  if (options.nonEmpty === true && value === '') {
    errors.push(`${path}.${key} must not be empty`);
    return undefined;
  }
  if (options.pattern !== undefined && !options.pattern.test(value)) {
    errors.push(`${path}.${key} has invalid format: ${describe(value)}`);
    return undefined;
  }
  return value;
}

function optionalStringField(
  record: UnknownRecord,
  key: string,
  path: string,
  errors: string[],
  options: { pattern?: RegExp } = {},
): void {
  if (!hasOwn(record, key)) return;
  requireStringField(record, key, path, errors, options);
}

function requireEnumField(
  record: UnknownRecord,
  key: string,
  path: string,
  allowed: ReadonlySet<string>,
  errors: string[],
): void {
  const value = record[key];
  if (typeof value !== 'string' || !allowed.has(value)) {
    errors.push(`${path}.${key} must be one of ${[...allowed].join(', ')} (got ${describe(value)})`);
  }
}

function optionalEnumField(
  record: UnknownRecord,
  key: string,
  path: string,
  allowed: ReadonlySet<string>,
  errors: string[],
): void {
  if (!hasOwn(record, key)) return;
  requireEnumField(record, key, path, allowed, errors);
}

function requireStringArrayField(
  record: UnknownRecord,
  key: string,
  path: string,
  errors: string[],
): string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    errors.push(`${path}.${key} must be an array`);
    return undefined;
  }
  const out: string[] = [];
  let ok = true;
  value.forEach((item, index) => {
    if (typeof item !== 'string') {
      errors.push(`${path}.${key}[${index}] must be a string`);
      ok = false;
    } else {
      out.push(item);
    }
  });
  return ok ? out : undefined;
}

function rejectKeys(record: UnknownRecord, keys: readonly string[], path: string, errors: string[]): void {
  for (const key of keys) {
    if (hasOwn(record, key)) errors.push(`${path}.${key} is not stored in a baseline`);
  }
}

function validatePortableRepoPath(value: string, path: string, errors: string[]): void {
  if (value === '') {
    errors.push(`${path} must not be empty`);
    return;
  }
  if (value.includes('\\')) {
    errors.push(`${path} must use POSIX '/' separators (got ${describe(value)})`);
    return;
  }
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    errors.push(`${path} must be repo-relative, not absolute (got ${describe(value)})`);
    return;
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '..')) {
    errors.push(`${path} must not contain '..' segments (got ${describe(value)})`);
    return;
  }
  if (segments.some((segment) => segment === '')) {
    errors.push(`${path} must be a normalized path without empty segments (got ${describe(value)})`);
  }
}

function validateConfigSummary(summary: UnknownRecord, path: string, errors: string[]): void {
  requireStringArrayField(summary, 'rules', path, errors);
  if (hasOwn(summary, 'overrides') && !isRecord(summary.overrides)) {
    errors.push(`${path}.overrides must be an object`);
  }
  if (hasOwn(summary, 'flags')) {
    const flags = requireObject(summary.flags, `${path}.flags`, errors);
    if (flags !== undefined) {
      for (const key of Object.keys(flags)) {
        if (typeof flags[key] !== 'boolean') errors.push(`${path}.flags.${key} must be a boolean`);
      }
    }
  }
  optionalStringField(summary, 'type', path, errors);
  optionalStringField(summary, 'adapter', path, errors);
  optionalStringField(summary, 'framework', path, errors);
}

function validateLimitation(item: unknown, path: string, errors: string[]): void {
  const record = requireObject(item, path, errors);
  if (record === undefined) return;
  requireEnumField(record, 'kind', path, LIMITATION_KINDS, errors);
  optionalStringField(record, 'reason_code', path, errors);
  optionalStringField(record, 'detail', path, errors);
  rejectKeys(record, ['evidence_ref'], path, errors);
}

function validateLimitations(value: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return;
  }
  value.forEach((item, index) => validateLimitation(item, `${path}[${index}]`, errors));
}

function validateRepository(root: UnknownRecord, errors: string[]): void {
  if (!hasOwn(root, 'repository')) {
    errors.push('repository is required');
    return;
  }
  const repository = requireObject(root.repository, 'repository', errors);
  if (repository === undefined) return;
  optionalStringField(repository, 'id', 'repository', errors);
  optionalStringField(repository, 'revision', 'repository', errors);
}

function validateConfig(root: UnknownRecord, errors: string[]): void {
  if (!hasOwn(root, 'config')) {
    errors.push('config is required');
    return;
  }
  const config = requireObject(root.config, 'config', errors);
  if (config === undefined) return;
  requireStringField(config, 'fingerprint', 'config', errors, { pattern: FINGERPRINT_PATTERN });
  if (hasOwn(config, 'summary')) {
    const summary = requireObject(config.summary, 'config.summary', errors);
    if (summary !== undefined) validateConfigSummary(summary, 'config.summary', errors);
  }
}

function validateRules(root: UnknownRecord, errors: string[]): void {
  if (!Array.isArray(root.rules)) {
    errors.push('rules must be an array');
    return;
  }
  root.rules.forEach((item, index) => {
    const path = `rules[${index}]`;
    const rule = requireObject(item, path, errors);
    if (rule === undefined) return;
    requireStringField(rule, 'id', path, errors, { nonEmpty: true });
    requireStringField(rule, 'version', path, errors, { pattern: RULE_VERSION_PATTERN });
    requireEnumField(rule, 'status', path, RULE_STATUS_VALUES, errors);
  });
}

function validateAdapters(root: UnknownRecord, errors: string[]): void {
  if (!Array.isArray(root.adapters)) {
    errors.push('adapters must be an array');
    return;
  }
  root.adapters.forEach((item, index) => {
    const path = `adapters[${index}]`;
    const adapter = requireObject(item, path, errors);
    if (adapter === undefined) return;
    requireStringField(adapter, 'id', path, errors, { nonEmpty: true });
    optionalStringField(adapter, 'version', path, errors);
    requireStringArrayField(adapter, 'collectors', path, errors);
  });
}

function validateScope(root: UnknownRecord, errors: string[]): void {
  if (!hasOwn(root, 'scope')) {
    errors.push('scope is required');
    return;
  }
  const scope = requireObject(root.scope, 'scope', errors);
  if (scope === undefined) return;
  const files = requireStringArrayField(scope, 'files', 'scope', errors);
  if (files !== undefined) {
    files.forEach((file, index) => validatePortableRepoPath(file, `scope.files[${index}]`, errors));
  }
  if (!hasOwn(scope, 'test_type')) {
    errors.push('scope.test_type is required');
  } else {
    const testType = requireObject(scope.test_type, 'scope.test_type', errors);
    if (testType !== undefined) {
      requireStringField(testType, 'value', 'scope.test_type', errors, { nonEmpty: true });
      requireEnumField(testType, 'source', 'scope.test_type', CLASSIFICATION_SOURCE_VALUES, errors);
    }
  }
  requireStringField(scope, 'construct', 'scope', errors, { nonEmpty: true });
  if (!hasOwn(scope, 'capabilities')) {
    errors.push('scope.capabilities is required');
  } else {
    const capabilities = requireObject(scope.capabilities, 'scope.capabilities', errors);
    if (capabilities !== undefined) {
      for (const key of Object.keys(capabilities)) {
        requireEnumField(capabilities, key, 'scope.capabilities', CAPABILITY_VALUES, errors);
      }
    }
  }
}

function validateFindingIdentity(value: unknown, path: string, errors: string[]): void {
  const identity = requireObject(value, path, errors);
  if (identity === undefined) return;
  requireEnumField(identity, 'status', path, IDENTITY_STATUS_VALUES, errors);
  requireEnumField(identity, 'basis', path, IDENTITY_BASIS_VALUES, errors);
  requireEnumField(identity, 'confidence', path, IDENTITY_CONFIDENCE_VALUES, errors);
  const status = identity.status;
  const hasFindingId = hasOwn(identity, 'finding_id');
  if (status === 'resolved') {
    if (!hasFindingId) {
      errors.push(`${path}.finding_id is required when status is 'resolved'`);
    } else {
      requireStringField(identity, 'finding_id', path, errors, { nonEmpty: true });
    }
  } else if (status === 'ambiguous' && hasFindingId) {
    errors.push(`${path}.finding_id must be absent when status is 'ambiguous'`);
  }
  optionalStringField(identity, 'body_hash', path, errors, { pattern: FINGERPRINT_PATTERN });
  if (!hasOwn(identity, 'subject')) {
    errors.push(`${path}.subject is required`);
  } else {
    const subject = requireObject(identity.subject, `${path}.subject`, errors);
    if (subject === undefined) return;
    if (!hasOwn(subject, 'file')) {
      errors.push(`${path}.subject.file is required`);
    } else {
      const file = requireStringField(subject, 'file', `${path}.subject`, errors);
      if (file !== undefined) validatePortableRepoPath(file, `${path}.subject.file`, errors);
    }
    optionalStringField(subject, 'framework', `${path}.subject`, errors);
    optionalStringField(subject, 'kind', `${path}.subject`, errors);
    optionalStringField(subject, 'name', `${path}.subject`, errors);
    optionalStringField(subject, 'test_case', `${path}.subject`, errors);
    if (hasOwn(subject, 'suite')) {
      requireStringArrayField(subject, 'suite', `${path}.subject`, errors);
    }
  }
}

function validateEvaluation(value: unknown, path: string, errors: string[]): void {
  const evaluation = requireObject(value, path, errors);
  if (evaluation === undefined) return;
  requireEnumField(evaluation, 'applicability', path, APPLICABILITY_VALUES, errors);
  requireEnumField(evaluation, 'sufficiency', path, SUFFICIENCY_VALUES, errors);
  requireStringField(evaluation, 'reason_code', path, errors, { pattern: REASON_CODE_PATTERN });
  if (hasOwn(evaluation, 'limitations')) {
    validateLimitations(evaluation.limitations, `${path}.limitations`, errors);
  }
}

function validateEvidenceRecord(item: unknown, path: string, errors: string[]): void {
  const record = requireObject(item, path, errors);
  if (record === undefined) return;
  rejectKeys(record, ['value', 'source', 'coverage', 'conflicts', 'location', 'reason'], path, errors);
  if (!hasOwn(record, 'evidence_id')) {
    errors.push(`${path}.evidence_id is required`);
  } else {
    const evidenceId = requireStringField(record, 'evidence_id', path, errors, { nonEmpty: true });
    if (evidenceId !== undefined && !evidenceId.startsWith('file:')) {
      const lastColon = evidenceId.lastIndexOf(':');
      if (lastColon > 0) {
        const scopeKey = evidenceId.slice(0, lastColon);
        const hash = scopeKey.indexOf('#');
        const filePart = hash > 0 ? scopeKey.slice(0, hash) : scopeKey;
        if (filePart !== '' && filePart !== 'file') {
          validatePortableRepoPath(filePart, `${path}.evidence_id`, errors);
        }
      }
    }
  }
  requireStringField(record, 'type', path, errors, { nonEmpty: true });
  requireEnumField(record, 'availability', path, AVAILABILITY_VALUES, errors);
  requireEnumField(record, 'provenance', path, PROVENANCE_VALUES, errors);
  optionalEnumField(record, 'origin', path, ORIGIN_VALUES, errors);
  optionalStringField(record, 'collector_version', path, errors);
  optionalEnumField(record, 'evidence_strength', path, STRENGTH_VALUES, errors);
}

function validateFinding(item: unknown, index: number, errors: string[]): void {
  const path = `findings[${index}]`;
  const finding = requireObject(item, path, errors);
  if (finding === undefined) return;
  rejectKeys(finding, ['test_id', 'location', 'line', 'reason'], path, errors);
  requireStringField(finding, 'rule_id', path, errors, { nonEmpty: true });
  requireStringField(finding, 'rule_version', path, errors, { pattern: RULE_VERSION_PATTERN });
  requireEnumField(finding, 'outcome', path, OUTCOME_VALUES, errors);
  if (!hasOwn(finding, 'finding_identity')) {
    errors.push(`${path}.finding_identity is required`);
  } else {
    validateFindingIdentity(finding.finding_identity, `${path}.finding_identity`, errors);
  }
  optionalEnumField(finding, 'completeness', path, COMPLETENESS_VALUES, errors);
  if (!hasOwn(finding, 'evaluation')) {
    errors.push(`${path}.evaluation is required`);
  } else {
    validateEvaluation(finding.evaluation, `${path}.evaluation`, errors);
  }
  if (!hasOwn(finding, 'evidence')) {
    errors.push(`${path}.evidence is required`);
  } else if (!Array.isArray(finding.evidence)) {
    errors.push(`${path}.evidence must be an array`);
  } else {
    finding.evidence.forEach((record, recordIndex) =>
      validateEvidenceRecord(record, `${path}.evidence[${recordIndex}]`, errors),
    );
  }
}

function scanString(text: string, path: string, errors: string[]): void {
  for (const { name, re } of SECRET_PATTERNS) {
    const match = re.exec(text);
    if (match === null) continue;
    const captured = match[1];
    if (captured !== undefined && captured === '[REDACTED]') continue;
    errors.push(`${path}: secret-like content (${name}) is not allowed in a baseline`);
  }
  if (MACHINE_PATH_PATTERN.test(text)) {
    errors.push(`${path}: machine-specific absolute path is not allowed in a baseline`);
  }
}

function scanPortableAndSecrets(value: unknown, path: string, errors: string[]): void {
  if (typeof value === 'string') {
    scanString(value, path === '' ? 'baseline' : path, errors);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      scanPortableAndSecrets(item, path === '' ? `[${index}]` : `${path}[${index}]`, errors),
    );
    return;
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      scanPortableAndSecrets(value[key], path === '' ? key : `${path}.${key}`, errors);
    }
  }
}

/**
 * Validate an already-parsed baseline v1 document. Returns human-readable
 * errors; an empty array means valid. Unknown extra keys are ignored, except
 * known report-only fields the contract forbids storing.
 */
export function validateBaselineDocument(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['baseline must be a JSON object'];
  }

  if (!hasOwn(value, 'baselineFormatVersion')) {
    return ["'baselineFormatVersion' is required"];
  }
  const formatVersion = value.baselineFormatVersion;
  if (
    typeof formatVersion !== 'number' ||
    !Number.isInteger(formatVersion) ||
    formatVersion !== BASELINE_FORMAT_VERSION
  ) {
    return [
      `unsupported baselineFormatVersion ${describe(formatVersion)}; supported format versions: ${BASELINE_FORMAT_VERSION}`,
    ];
  }

  requireStringField(value, 'checktestVersion', 'baseline', errors, { pattern: SEMVER_PATTERN });
  requireStringField(value, 'schemaVersion', 'baseline', errors, { pattern: SCHEMA_VERSION_PATTERN });
  validateRepository(value, errors);
  if (!hasOwn(value, 'timestamp')) {
    errors.push('timestamp is required');
  } else {
    const timestamp = requireStringField(value, 'timestamp', 'baseline', errors, { pattern: TIMESTAMP_PATTERN });
    if (timestamp !== undefined && !Number.isFinite(Date.parse(timestamp))) {
      errors.push(`timestamp is not a valid date: ${describe(timestamp)}`);
    }
  }
  validateConfig(value, errors);
  validateRules(value, errors);
  validateAdapters(value, errors);
  validateScope(value, errors);
  requireEnumField(value, 'completeness', 'baseline', COMPLETENESS_VALUES, errors);
  if (!hasOwn(value, 'limitations')) {
    errors.push('limitations is required');
  } else {
    validateLimitations(value.limitations, 'limitations', errors);
  }
  if (!hasOwn(value, 'findings')) {
    errors.push('findings is required');
  } else if (!Array.isArray(value.findings)) {
    errors.push('findings must be an array');
  } else {
    value.findings.forEach((finding, index) => validateFinding(finding, index, errors));
  }

  scanPortableAndSecrets(value, '', errors);
  return errors;
}

/** Parse and validate baseline text; malformed JSON is an explicit error. */
export function validateBaselineText(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return [`malformed JSON: ${(error as Error).message}`];
  }
  return validateBaselineDocument(parsed);
}

/** Throw BaselineError when the text is not a valid baseline v1 document. */
export function assertValidBaselineText(text: string): Baseline {
  const errors = validateBaselineText(text);
  if (errors.length > 0) throw new BaselineError(`invalid baseline: ${errors.join('; ')}`);
  return JSON.parse(text) as Baseline;
}

/** Throw BaselineError when the parsed document is not a valid baseline v1 document. */
export function assertValidBaselineDocument(value: unknown): Baseline {
  const errors = validateBaselineDocument(value);
  if (errors.length > 0) throw new BaselineError(`invalid baseline: ${errors.join('; ')}`);
  return value as Baseline;
}
