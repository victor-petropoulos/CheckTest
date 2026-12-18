/**
 * Pre-comparison comparability gate (docs/baseline-contract.md §5; roadmap §3.5).
 *
 * Evaluates the eight comparability inputs BEFORE any delta is calculated.
 * Each input has a state: `compatible`, `incompatible`, or `unknown`.
 * `unknown` is NOT compatibility: it never produces a resolution and yields an
 * explicit PARTIAL classification; any `incompatible` input yields
 * NOT_COMPARABLE and no finding delta is forced.
 *
 * Pure and deterministic: no clock, filesystem, environment, or randomness.
 */

import type { Baseline, BaselineAdapter, BaselineRule } from './types';

export type ComparabilityState = 'compatible' | 'incompatible' | 'unknown';

export type ComparabilityStatus = 'COMPARABLE' | 'PARTIAL' | 'NOT_COMPARABLE';

export type ComparabilityInputId =
  | 'repository_identity'
  | 'scope'
  | 'format_schema'
  | 'rule_set'
  | 'adapter_capabilities'
  | 'configuration'
  | 'test_identity'
  | 'completeness';

export interface ComparabilityInputResult {
  input: ComparabilityInputId;
  state: ComparabilityState;
  code: string;
  reason: string;
  details: string[];
}

export interface RuleVersionChange {
  ruleId: string;
  before: string;
  after: string;
}

export interface RuleStatusChange {
  ruleId: string;
  before: string;
  after: string;
}

export interface RuleSetChanges {
  added: string[];
  removed: string[];
  versionChanged: RuleVersionChange[];
  statusChanged: RuleStatusChange[];
}

export interface AdapterChange {
  adapterId: string;
  kind: 'added' | 'removed' | 'version_changed' | 'collectors_changed';
  before?: string;
  after?: string;
}

export interface CapabilityChange {
  capability: string;
  before: string;
  after: string;
}

export interface ComparisonContext {
  baselineChecktestVersion: string;
  currentChecktestVersion: string;
  checktestVersionChanged: boolean;
  baselineSchemaVersion: string;
  currentSchemaVersion: string;
  baselineRevision?: string;
  currentRevision?: string;
  revisionChanged: boolean;
  scopeAddedFiles: string[];
  scopeRemovedFiles: string[];
  ruleChanges: RuleSetChanges;
  configChanged: boolean;
  configSummaryChanges: string[];
  adapterChanges: AdapterChange[];
  capabilityChanges: CapabilityChange[];
}

export interface ComparabilityResult {
  status: ComparabilityStatus;
  inputs: ComparabilityInputResult[];
  context: ComparisonContext;
  blockingReasons: string[];
  partialReasons: string[];
}

const CAPABILITY_RANK: Record<string, number> = { AVAILABLE: 2, PARTIAL: 1, UNAVAILABLE: 0 };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function input(
  id: ComparabilityInputId,
  state: ComparabilityState,
  code: string,
  reason: string,
  details: string[] = [],
): ComparabilityInputResult {
  return { input: id, state, code, reason, details: [...details].sort(compareStrings) };
}

function describeRepositoryIdentity(baseline: Baseline, current: Baseline): ComparabilityInputResult {
  const before = baseline.repository.id;
  const after = current.repository.id;
  if (before !== undefined && before !== '' && after !== undefined && after !== '') {
    if (before === after) {
      return input(
        'repository_identity',
        'compatible',
        'REPOSITORY_IDENTITY_MATCH',
        `repository.id matches ('${before}')`,
      );
    }
    return input(
      'repository_identity',
      'incompatible',
      'REPOSITORY_IDENTITY_MISMATCH',
      `repository.id differs: baseline '${before}' vs current '${after}'`,
    );
  }
  const missing = [
    ...(before === undefined || before === '' ? ['baseline'] : []),
    ...(after === undefined || after === '' ? ['current'] : []),
  ].join(' and ');
  return input(
    'repository_identity',
    'unknown',
    'REPOSITORY_IDENTITY_UNKNOWN',
    `repository.id is absent on the ${missing} side; repository identity is unknown (never assumed the same)`,
  );
}

function describeScope(baseline: Baseline, current: Baseline): ComparabilityInputResult {
  const beforeType = baseline.scope.test_type;
  const afterType = current.scope.test_type;
  const details: string[] = [];
  if (beforeType.value !== afterType.value) {
    return input(
      'scope',
      'incompatible',
      'SCOPE_INCOMPATIBLE',
      `scope.test_type.value differs: baseline '${beforeType.value}' vs current '${afterType.value}'`,
    );
  }
  if (baseline.scope.construct !== current.scope.construct) {
    return input(
      'scope',
      'incompatible',
      'SCOPE_INCOMPATIBLE',
      `scope.construct differs: baseline '${baseline.scope.construct}' vs current '${current.scope.construct}'`,
    );
  }
  const baselineFiles = uniqueSorted(baseline.scope.files);
  const currentFiles = uniqueSorted(current.scope.files);
  const baselineSet = new Set(baselineFiles);
  const currentSet = new Set(currentFiles);
  const added = currentFiles.filter((file) => !baselineSet.has(file));
  const removed = baselineFiles.filter((file) => !currentSet.has(file));
  if (beforeType.source !== afterType.source) {
    details.push(`scope.test_type.source: ${beforeType.source} -> ${afterType.source}`);
  }
  if (added.length > 0 && removed.length === 0) {
    return input(
      'scope',
      'compatible',
      'SCOPE_EXPANDED',
      `current scope adds ${added.length} file(s); compatible containment with explicit surfacing`,
      [...details, ...added.map((file) => `added: ${file}`)],
    );
  }
  if (removed.length > 0 && added.length === 0) {
    return input(
      'scope',
      'unknown',
      'SCOPE_REDUCED',
      `current scope removes ${removed.length} file(s); removed files are excluded from resolution`,
      [...details, ...removed.map((file) => `removed: ${file}`)],
    );
  }
  if (added.length > 0 || removed.length > 0) {
    return input(
      'scope',
      'unknown',
      'SCOPE_CHANGED',
      `scope files differ: ${added.length} added, ${removed.length} removed`,
      [...details, ...added.map((file) => `added: ${file}`), ...removed.map((file) => `removed: ${file}`)],
    );
  }
  if (details.length > 0) {
    return input(
      'scope',
      'unknown',
      'SCOPE_CLASSIFICATION_SOURCE_CHANGED',
      `scope.test_type.source differs while test_type.value matches; classification source change surfaced`,
      details,
    );
  }
  return input('scope', 'compatible', 'SCOPE_COMPATIBLE', 'scope files, test type and construct match');
}

function describeFormatSchema(baseline: Baseline, current: Baseline): ComparabilityInputResult {
  if (baseline.baselineFormatVersion !== current.baselineFormatVersion) {
    return input(
      'format_schema',
      'incompatible',
      'BASELINE_FORMAT_VERSION_MISMATCH',
      `baseline format version differs: baseline ${baseline.baselineFormatVersion} vs current ${current.baselineFormatVersion}`,
    );
  }
  if (baseline.schemaVersion !== current.schemaVersion) {
    return input(
      'format_schema',
      'incompatible',
      'SCHEMA_VERSION_MISMATCH',
      `report schemaVersion differs: baseline '${baseline.schemaVersion}' vs current '${current.schemaVersion}'`,
    );
  }
  return input(
    'format_schema',
    'compatible',
    'SCHEMA_COMPATIBLE',
    `baseline format v${baseline.baselineFormatVersion} and report schema '${baseline.schemaVersion}' are compatible`,
  );
}

function diffRules(baseline: Baseline, current: Baseline): RuleSetChanges {
  const before = new Map<string, BaselineRule>(baseline.rules.map((rule) => [rule.id, rule]));
  const after = new Map<string, BaselineRule>(current.rules.map((rule) => [rule.id, rule]));
  const added = [...after.keys()].filter((id) => !before.has(id)).sort(compareStrings);
  const removed = [...before.keys()].filter((id) => !after.has(id)).sort(compareStrings);
  const versionChanged: RuleVersionChange[] = [];
  const statusChanged: RuleStatusChange[] = [];
  for (const id of [...before.keys()].filter((key) => after.has(key)).sort(compareStrings)) {
    const b = before.get(id) as BaselineRule;
    const c = after.get(id) as BaselineRule;
    if (b.version !== c.version) versionChanged.push({ ruleId: id, before: b.version, after: c.version });
    if (b.status !== c.status) statusChanged.push({ ruleId: id, before: b.status, after: c.status });
  }
  return { added, removed, versionChanged, statusChanged };
}

function findingRuleVersions(findings: Baseline['findings']): Map<string, string[]> {
  const versions = new Map<string, Set<string>>();
  for (const finding of findings) {
    const set = versions.get(finding.rule_id) ?? new Set<string>();
    set.add(finding.rule_version);
    versions.set(finding.rule_id, set);
  }
  return new Map([...versions.entries()].map(([ruleId, set]) => [ruleId, [...set].sort(compareStrings)]));
}

function findingRuleVersionChanges(baseline: Baseline, current: Baseline): string[] {
  const before = findingRuleVersions(baseline.findings);
  const after = findingRuleVersions(current.findings);
  const details: string[] = [];
  for (const ruleId of uniqueSorted([...before.keys(), ...after.keys()])) {
    const b = before.get(ruleId) ?? [];
    const c = after.get(ruleId) ?? [];
    // Rule addition/removal is already surfaced; only per-finding version drift for a shared rule.
    if (b.length === 0 || c.length === 0) continue;
    if (JSON.stringify(b) !== JSON.stringify(c)) {
      details.push(`finding rule version changed: ${ruleId} ${b.join(', ')} -> ${c.join(', ')}`);
    }
  }
  return details;
}

function describeRuleSet(baseline: Baseline, current: Baseline, changes: RuleSetChanges): ComparabilityInputResult {
  const details = [
    ...changes.added.map((id) => `rule added: ${id}`),
    ...changes.removed.map((id) => `rule removed: ${id}`),
    ...changes.versionChanged.map((c) => `rule version changed: ${c.ruleId} ${c.before} -> ${c.after}`),
    ...changes.statusChanged.map((c) => `rule status changed: ${c.ruleId} ${c.before} -> ${c.after}`),
    ...findingRuleVersionChanges(baseline, current),
  ];
  if (details.length === 0) {
    return input('rule_set', 'compatible', 'RULE_SET_COMPATIBLE', 'rule ids, versions and statuses match');
  }
  return input(
    'rule_set',
    'unknown',
    'RULE_SET_CHANGED',
    `rule set changed (${details.length} difference(s)); affected findings are not resolved across the change`,
    details,
  );
}

function diffAdapters(baseline: Baseline, current: Baseline): AdapterChange[] {
  const before = new Map<string, BaselineAdapter>(baseline.adapters.map((adapter) => [adapter.id, adapter]));
  const after = new Map<string, BaselineAdapter>(current.adapters.map((adapter) => [adapter.id, adapter]));
  const changes: AdapterChange[] = [];
  for (const id of [...after.keys()].filter((key) => !before.has(key)).sort(compareStrings)) {
    changes.push({ adapterId: id, kind: 'added', after: after.get(id)?.version ?? '' });
  }
  for (const id of [...before.keys()].filter((key) => !after.has(key)).sort(compareStrings)) {
    changes.push({ adapterId: id, kind: 'removed', before: before.get(id)?.version ?? '' });
  }
  for (const id of [...before.keys()].filter((key) => after.has(key)).sort(compareStrings)) {
    const b = before.get(id) as BaselineAdapter;
    const c = after.get(id) as BaselineAdapter;
    if (b.version !== c.version) {
      changes.push({ adapterId: id, kind: 'version_changed', before: b.version, after: c.version });
    }
    if (JSON.stringify(uniqueSorted(b.collectors)) !== JSON.stringify(uniqueSorted(c.collectors))) {
      changes.push({
        adapterId: id,
        kind: 'collectors_changed',
        before: uniqueSorted(b.collectors).join(','),
        after: uniqueSorted(c.collectors).join(','),
      });
    }
  }
  return changes;
}

function diffCapabilities(baseline: Baseline, current: Baseline): CapabilityChange[] {
  const keys = uniqueSorted([...Object.keys(baseline.scope.capabilities), ...Object.keys(current.scope.capabilities)]);
  const changes: CapabilityChange[] = [];
  for (const capability of keys) {
    const before = baseline.scope.capabilities[capability] ?? 'ABSENT';
    const after = current.scope.capabilities[capability] ?? 'ABSENT';
    if (before !== after) changes.push({ capability, before, after });
  }
  return changes;
}

function describeAdapterCapabilities(
  baseline: Baseline,
  current: Baseline,
  adapterChanges: AdapterChange[],
  capabilityChanges: CapabilityChange[],
): ComparabilityInputResult {
  const details = [
    ...adapterChanges.map((c) => {
      if (c.kind === 'added') return `adapter added: ${c.adapterId}${c.after ? ` (${c.after})` : ''}`;
      if (c.kind === 'removed') return `adapter removed: ${c.adapterId}${c.before ? ` (${c.before})` : ''}`;
      return `adapter ${c.adapterId} ${c.kind.replace('_', ' ')}: ${c.before ?? ''} -> ${c.after ?? ''}`;
    }),
    ...capabilityChanges.map((c) => {
      const beforeRank = CAPABILITY_RANK[c.before] ?? -1;
      const afterRank = CAPABILITY_RANK[c.after] ?? -1;
      const direction = afterRank < beforeRank ? 'downgraded' : afterRank > beforeRank ? 'upgraded' : 'changed';
      return `capability ${c.capability} ${direction}: ${c.before} -> ${c.after}`;
    }),
  ];
  if (details.length === 0) {
    return input(
      'adapter_capabilities',
      'compatible',
      'ADAPTER_CAPABILITIES_COMPATIBLE',
      'adapter ids, versions, collectors and capabilities match',
    );
  }
  return input(
    'adapter_capabilities',
    'unknown',
    'ADAPTER_CAPABILITIES_CHANGED',
    `adapter/capability differences surfaced (${details.length}); capability loss never yields a resolution`,
    details,
  );
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort(compareStrings)
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function configSummaryChanges(baseline: Baseline, current: Baseline): string[] {
  const before = baseline.config.summary;
  const after = current.config.summary;
  if (before === undefined && after === undefined) return [];
  const keys = uniqueSorted([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]).filter(
    (key) =>
      key !== 'rules' &&
      key !== 'overrides' &&
      key !== 'flags' &&
      key !== 'type' &&
      key !== 'adapter' &&
      key !== 'framework',
  );
  const tracked = ['rules', 'overrides', 'flags', 'type', 'adapter', 'framework'];
  const changes: string[] = [];
  for (const key of [...tracked, ...keys]) {
    const b = (before as Record<string, unknown> | undefined)?.[key];
    const c = (after as Record<string, unknown> | undefined)?.[key];
    if (stableStringify(b) !== stableStringify(c)) {
      changes.push(`config.summary.${key}: ${stableStringify(b)} -> ${stableStringify(c)}`);
    }
  }
  return changes.sort(compareStrings);
}

function describeConfiguration(
  baseline: Baseline,
  current: Baseline,
  summaryChanges: string[],
): ComparabilityInputResult {
  if (baseline.config.fingerprint === current.config.fingerprint) {
    return input('configuration', 'compatible', 'CONFIGURATION_COMPATIBLE', 'configuration fingerprint matches');
  }
  return input(
    'configuration',
    'unknown',
    'CONFIGURATION_CHANGED',
    'configuration fingerprint differs; configuration change surfaced and resolutions are withheld',
    summaryChanges,
  );
}

function identityCounts(findings: Baseline['findings']): {
  resolved: number;
  ambiguous: number;
  fallback: number;
  duplicateIds: string[];
} {
  let resolved = 0;
  let ambiguous = 0;
  let fallback = 0;
  const seen = new Map<string, number>();
  for (const finding of findings) {
    const identity = finding.finding_identity;
    if (identity.status === 'resolved' && identity.finding_id !== undefined && identity.finding_id !== '') {
      resolved += 1;
      seen.set(identity.finding_id, (seen.get(identity.finding_id) ?? 0) + 1);
    } else {
      ambiguous += 1;
    }
    if (identity.basis === 'fallback') fallback += 1;
  }
  const duplicateIds = [...seen.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort(compareStrings);
  return { resolved, ambiguous, fallback, duplicateIds };
}

function describeTestIdentity(baseline: Baseline, current: Baseline): ComparabilityInputResult {
  const before = identityCounts(baseline.findings);
  const after = identityCounts(current.findings);
  const malformed: string[] = [];
  const check = (side: string, findings: Baseline['findings']): void => {
    for (const finding of findings) {
      const identity = finding.finding_identity;
      if (identity.status === 'resolved' && (!identity.finding_id || identity.finding_id === '')) {
        malformed.push(`${side}: resolved identity without finding_id`);
      }
      if (identity.status === 'ambiguous' && identity.finding_id !== undefined) {
        malformed.push(`${side}: ambiguous identity carries finding_id`);
      }
    }
  };
  check('baseline', baseline.findings);
  check('current', current.findings);
  if (malformed.length > 0) {
    return input(
      'test_identity',
      'incompatible',
      'TEST_IDENTITY_MALFORMED',
      'finding identity data violates the identity contract; no reliable matching is possible',
      malformed,
    );
  }
  const details = [
    `baseline: resolved=${before.resolved}, ambiguous=${before.ambiguous}, fallback=${before.fallback}`,
    `current: resolved=${after.resolved}, ambiguous=${after.ambiguous}, fallback=${after.fallback}`,
    ...before.duplicateIds.map((id) => `baseline duplicate finding_id treated as unmatched: ${id}`),
    ...after.duplicateIds.map((id) => `current duplicate finding_id treated as unmatched: ${id}`),
  ];
  return input(
    'test_identity',
    'compatible',
    'TEST_IDENTITY_COMPARABLE',
    'identity matching is whole-string finding_id equality for resolved identities; ambiguous/fallback identities are never forced into a match',
    details,
  );
}

function describeCompleteness(baseline: Baseline, current: Baseline): ComparabilityInputResult {
  const before = baseline.completeness;
  const after = current.completeness;
  const details = [
    `baseline completeness: ${before}`,
    `current completeness: ${after}`,
    `baseline limitations: ${baseline.limitations.length}`,
    `current limitations: ${current.limitations.length}`,
  ];
  if (before === 'INCOMPLETE' || after === 'INCOMPLETE') {
    return input(
      'completeness',
      'unknown',
      'ANALYSIS_INCOMPLETE',
      `analysis incomplete (baseline ${before}, current ${after}); missing evidence never becomes a resolution`,
      details,
    );
  }
  if (before !== after) {
    return input(
      'completeness',
      'unknown',
      'ANALYSIS_COMPLETENESS_DIFFERS',
      `run completeness differs: baseline ${before} vs current ${after}`,
      details,
    );
  }
  return input(
    'completeness',
    'compatible',
    'ANALYSIS_COMPLETE',
    `both runs are complete enough for comparison (${before})`,
    details,
  );
}

/**
 * Evaluate the eight comparability inputs before any delta is computed.
 * Deterministic output: input order is fixed and every list is sorted.
 */
export function evaluateComparability(baseline: Baseline, current: Baseline): ComparabilityResult {
  const ruleChanges = diffRules(baseline, current);
  const adapterChanges = diffAdapters(baseline, current);
  const capabilityChanges = diffCapabilities(baseline, current);
  const summaryChanges = configSummaryChanges(baseline, current);
  const scopeDetails = { added: [] as string[], removed: [] as string[] };
  const baselineFiles = new Set(baseline.scope.files);
  const currentFiles = new Set(current.scope.files);
  scopeDetails.added = uniqueSorted(current.scope.files.filter((file) => !baselineFiles.has(file)));
  scopeDetails.removed = uniqueSorted(baseline.scope.files.filter((file) => !currentFiles.has(file)));

  const inputs: ComparabilityInputResult[] = [
    describeRepositoryIdentity(baseline, current),
    describeScope(baseline, current),
    describeFormatSchema(baseline, current),
    describeRuleSet(baseline, current, ruleChanges),
    describeAdapterCapabilities(baseline, current, adapterChanges, capabilityChanges),
    describeConfiguration(baseline, current, summaryChanges),
    describeTestIdentity(baseline, current),
    describeCompleteness(baseline, current),
  ];

  const blockingReasons = inputs.filter((entry) => entry.state === 'incompatible').map((entry) => entry.code);
  const partialReasons = inputs.filter((entry) => entry.state === 'unknown').map((entry) => entry.code);
  const status: ComparabilityStatus =
    blockingReasons.length > 0 ? 'NOT_COMPARABLE' : partialReasons.length > 0 ? 'PARTIAL' : 'COMPARABLE';

  const context: ComparisonContext = {
    baselineChecktestVersion: baseline.checktestVersion,
    currentChecktestVersion: current.checktestVersion,
    checktestVersionChanged: baseline.checktestVersion !== current.checktestVersion,
    baselineSchemaVersion: baseline.schemaVersion,
    currentSchemaVersion: current.schemaVersion,
    ...(baseline.repository.revision !== undefined ? { baselineRevision: baseline.repository.revision } : {}),
    ...(current.repository.revision !== undefined ? { currentRevision: current.repository.revision } : {}),
    revisionChanged: baseline.repository.revision !== current.repository.revision,
    scopeAddedFiles: scopeDetails.added,
    scopeRemovedFiles: scopeDetails.removed,
    ruleChanges,
    configChanged: baseline.config.fingerprint !== current.config.fingerprint,
    configSummaryChanges: summaryChanges,
    adapterChanges,
    capabilityChanges,
  };

  return { status, inputs, context, blockingReasons, partialReasons };
}
