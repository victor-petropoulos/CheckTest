/**
 * Deterministic baseline comparison engine (docs/baseline-contract.md §4–§5,
 * §6.1; roadmap §3.4, §3.6, §3.8, §3.9).
 *
 * Pure: no clock, filesystem, environment, or randomness. The comparability
 * gate runs BEFORE any delta is calculated; an incompatible input yields
 * NOT_COMPARABLE with no finding delta, and an unknown input yields an explicit
 * PARTIAL classification that never produces a `resolved` entry.
 *
 * Identity matching follows ADR-052 §9 / finding-identity contract §7:
 * whole-string `finding_id` equality when both sides have `status: "resolved"`.
 * Ambiguous, duplicate, fallback-only, renamed, moved, or missing identities
 * are never forced into a match and never silently resolved.
 */

import { evaluateComparability, type ComparabilityResult, type ComparabilityStatus } from './comparability';
import type {
  Baseline,
  BaselineEvidenceRecord,
  BaselineFinding,
  BaselineFindingEvaluation,
  BaselineFindingIdentity,
  BaselineIdentityConfidence,
  BaselineOutcome,
  BaselineRule,
} from './types';

export type ComparisonCategory =
  | 'new'
  | 'resolved'
  | 'persistent'
  | 'changed'
  | 'newly_indeterminate'
  | 'newly_applicable'
  | 'no_longer_applicable'
  | 'unmatched_ambiguous'
  | 'not_comparable';

/** The nine comparison categories, in the fixed deterministic output order. */
export const COMPARISON_CATEGORIES: readonly ComparisonCategory[] = [
  'new',
  'resolved',
  'persistent',
  'changed',
  'newly_indeterminate',
  'newly_applicable',
  'no_longer_applicable',
  'unmatched_ambiguous',
  'not_comparable',
];

/** Human-readable labels matching the contract §4 / roadmap §3.4 names. */
export const COMPARISON_CATEGORY_LABELS: Readonly<Record<ComparisonCategory, string>> = {
  new: 'New',
  resolved: 'Resolved',
  persistent: 'Persistent',
  changed: 'Changed',
  newly_indeterminate: 'Newly indeterminate',
  newly_applicable: 'Newly applicable',
  no_longer_applicable: 'No longer applicable',
  unmatched_ambiguous: 'Unmatched/ambiguous',
  not_comparable: 'Not comparable',
};

export interface ComparisonEntry {
  category: ComparisonCategory;
  ruleId?: string;
  ruleVersionBefore?: string;
  ruleVersionAfter?: string;
  findingId?: string;
  identityStatus?: 'resolved' | 'ambiguous' | 'missing';
  identityBasis?: BaselineFindingIdentity['basis'];
  confidence?: BaselineIdentityConfidence;
  file?: string;
  outcomeBefore?: BaselineOutcome;
  outcomeAfter?: BaselineOutcome;
  evidenceBefore?: string[];
  evidenceAfter?: string[];
  bodyChanged?: boolean;
  reasonCode: string;
  reason: string;
  details?: string[];
}

export type ComparisonCounts = Record<ComparisonCategory, number>;

export interface ComparisonResult {
  status: ComparabilityStatus;
  comparability: ComparabilityResult;
  counts: ComparisonCounts;
  entries: ComparisonEntry[];
}

interface IdentityInfo {
  findingId?: string;
  matchable: boolean;
  duplicate: boolean;
}

interface LookupContext {
  baselineInfo: Map<BaselineFinding, IdentityInfo>;
  currentInfo: Map<BaselineFinding, IdentityInfo>;
  baselineRules: Map<string, BaselineRule>;
  currentRules: Map<string, BaselineRule>;
  baselineScopeFiles: Set<string>;
  currentScopeFiles: Set<string>;
  currentOnlyMatchable: Array<{ finding: BaselineFinding; findingId: string }>;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function emptyCounts(): ComparisonCounts {
  const counts = {} as ComparisonCounts;
  for (const category of COMPARISON_CATEGORIES) counts[category] = 0;
  return counts;
}

function countEntries(entries: readonly ComparisonEntry[]): ComparisonCounts {
  const counts = emptyCounts();
  for (const entry of entries) counts[entry.category] += 1;
  return counts;
}

function categoryOrder(category: ComparisonCategory): number {
  return COMPARISON_CATEGORIES.indexOf(category);
}

function sortEntries(entries: readonly ComparisonEntry[]): ComparisonEntry[] {
  return [...entries].sort((a, b) => {
    const byCategory = categoryOrder(a.category) - categoryOrder(b.category);
    if (byCategory !== 0) return byCategory;
    const keysA = [a.ruleId ?? '', a.file ?? '', a.findingId ?? '', a.reasonCode, a.reason];
    const keysB = [b.ruleId ?? '', b.file ?? '', b.findingId ?? '', b.reasonCode, b.reason];
    for (let i = 0; i < keysA.length; i += 1) {
      const byKey = compareStrings(keysA[i], keysB[i]);
      if (byKey !== 0) return byKey;
    }
    return 0;
  });
}

function identityInfoFor(findings: readonly BaselineFinding[]): Map<BaselineFinding, IdentityInfo> {
  const idCounts = new Map<string, number>();
  for (const finding of findings) {
    const identity = finding.finding_identity;
    if (identity.status === 'resolved' && identity.finding_id !== undefined && identity.finding_id !== '') {
      idCounts.set(identity.finding_id, (idCounts.get(identity.finding_id) ?? 0) + 1);
    }
  }
  const info = new Map<BaselineFinding, IdentityInfo>();
  for (const finding of findings) {
    const identity = finding.finding_identity;
    const resolvedId =
      identity.status === 'resolved' && identity.finding_id !== undefined && identity.finding_id !== ''
        ? identity.finding_id
        : undefined;
    const duplicate = resolvedId !== undefined && (idCounts.get(resolvedId) ?? 0) > 1;
    info.set(finding, {
      ...(resolvedId !== undefined ? { findingId: resolvedId } : {}),
      matchable: resolvedId !== undefined && !duplicate,
      duplicate,
    });
  }
  return info;
}

function evidenceByIds(finding: BaselineFinding): string[] {
  return finding.evidence.map((record) => record.evidence_id).sort(compareStrings);
}

function evidenceByType(records: readonly BaselineEvidenceRecord[]): Map<string, string[]> {
  const byType = new Map<string, string[]>();
  for (const record of records) {
    const list = byType.get(record.type) ?? [];
    list.push(
      [
        record.availability,
        record.provenance,
        record.origin ?? '',
        record.collector_version ?? '',
        record.evidence_strength ?? '',
      ].join('|'),
    );
    byType.set(record.type, list);
  }
  for (const [type, list] of byType) byType.set(type, [...list].sort(compareStrings));
  return byType;
}

function evidenceLost(
  baseline: readonly BaselineEvidenceRecord[],
  current: readonly BaselineEvidenceRecord[],
): string[] {
  const currentKnown = new Set(
    current.filter((record) => record.availability === 'KNOWN').map((record) => record.type),
  );
  const lost = new Set<string>();
  for (const record of baseline) {
    if (record.availability === 'KNOWN' && !currentKnown.has(record.type)) lost.add(record.type);
  }
  return [...lost].sort(compareStrings);
}

function describeEvidenceChanges(
  baseline: readonly BaselineEvidenceRecord[],
  current: readonly BaselineEvidenceRecord[],
): string[] {
  const before = evidenceByType(baseline);
  const after = evidenceByType(current);
  const types = uniqueSorted([...before.keys(), ...after.keys()]);
  const changes: string[] = [];
  for (const type of types) {
    const b = before.get(type) ?? [];
    const c = after.get(type) ?? [];
    if (JSON.stringify(b) !== JSON.stringify(c)) {
      changes.push(`evidence ${type}: [${b.join(', ')}] -> [${c.join(', ')}]`);
    }
  }
  return changes;
}

function lowestConfidence(a: BaselineIdentityConfidence, b: BaselineIdentityConfidence): BaselineIdentityConfidence {
  const rank: Record<BaselineIdentityConfidence, number> = { high: 2, medium: 1, low: 0 };
  return rank[a] <= rank[b] ? a : b;
}

function describeEvaluation(evaluation: BaselineFindingEvaluation): string {
  return `${evaluation.applicability}/${evaluation.sufficiency}/${evaluation.reason_code}`;
}

function entryBaseFromFinding(finding: BaselineFinding, side: 'baseline' | 'current'): ComparisonEntry {
  const identity = finding.finding_identity;
  const resolvedId =
    identity.status === 'resolved' && identity.finding_id !== undefined && identity.finding_id !== ''
      ? identity.finding_id
      : undefined;
  return {
    category: 'new',
    ruleId: finding.rule_id,
    ...(side === 'baseline' ? { ruleVersionBefore: finding.rule_version } : { ruleVersionAfter: finding.rule_version }),
    ...(resolvedId !== undefined ? { findingId: resolvedId } : {}),
    identityStatus: resolvedId !== undefined ? 'resolved' : 'ambiguous',
    identityBasis: identity.basis,
    confidence: identity.confidence,
    file: identity.subject.file,
    ...(side === 'baseline'
      ? { outcomeBefore: finding.outcome, evidenceBefore: evidenceByIds(finding) }
      : { outcomeAfter: finding.outcome, evidenceAfter: evidenceByIds(finding) }),
    bodyChanged: false,
    reasonCode: '',
    reason: '',
  };
}

function matchedEntryBase(baseline: BaselineFinding, current: BaselineFinding): ComparisonEntry {
  const identity = current.finding_identity;
  const bodyChanged =
    baseline.finding_identity.body_hash !== undefined &&
    current.finding_identity.body_hash !== undefined &&
    baseline.finding_identity.body_hash !== current.finding_identity.body_hash;
  return {
    category: 'persistent',
    ruleId: current.rule_id,
    ruleVersionBefore: baseline.rule_version,
    ruleVersionAfter: current.rule_version,
    ...(identity.finding_id !== undefined ? { findingId: identity.finding_id } : {}),
    identityStatus: 'resolved',
    identityBasis: identity.basis,
    confidence: lowestConfidence(baseline.finding_identity.confidence, identity.confidence),
    file: identity.subject.file,
    outcomeBefore: baseline.outcome,
    outcomeAfter: current.outcome,
    evidenceBefore: evidenceByIds(baseline),
    evidenceAfter: evidenceByIds(current),
    bodyChanged,
    reasonCode: '',
    reason: '',
  };
}

function classifyMatched(baseline: BaselineFinding, current: BaselineFinding): ComparisonEntry {
  const base = matchedEntryBase(baseline, current);
  const beforeApplicability = baseline.evaluation.applicability;
  const afterApplicability = current.evaluation.applicability;
  if (beforeApplicability !== afterApplicability) {
    if (afterApplicability === 'NOT_APPLICABLE') {
      return {
        ...base,
        category: 'no_longer_applicable',
        reasonCode: 'APPLICABILITY_NOT_APPLICABLE',
        reason: `applicability ${beforeApplicability} -> ${afterApplicability}; not a resolution of a defect`,
      };
    }
    if (beforeApplicability === 'NOT_APPLICABLE') {
      return {
        ...base,
        category: 'newly_applicable',
        reasonCode: 'APPLICABILITY_APPLICABLE',
        reason: `applicability ${beforeApplicability} -> ${afterApplicability}`,
      };
    }
    if (afterApplicability === 'APPLICABLE') {
      return {
        ...base,
        category: 'newly_applicable',
        reasonCode: 'APPLICABILITY_APPLICABLE',
        reason: `applicability ${beforeApplicability} -> ${afterApplicability}`,
      };
    }
    return {
      ...base,
      category: 'newly_indeterminate',
      reasonCode: 'APPLICABILITY_UNDETERMINED',
      reason: `applicability ${beforeApplicability} -> ${afterApplicability}; evaluability lost`,
    };
  }

  const baselineIndeterminate = baseline.outcome === 'INDETERMINATE';
  const currentIndeterminate = current.outcome === 'INDETERMINATE';
  const sufficiencyLost =
    baseline.evaluation.sufficiency === 'SUFFICIENT' && current.evaluation.sufficiency !== 'SUFFICIENT';
  const lostEvidence = evidenceLost(baseline.evidence, current.evidence);
  if (!baselineIndeterminate && (currentIndeterminate || sufficiencyLost || lostEvidence.length > 0)) {
    const parts: string[] = [];
    if (currentIndeterminate) {
      parts.push(`outcome ${baseline.outcome} -> INDETERMINATE (loss of evaluability, not a resolution)`);
    }
    if (sufficiencyLost) {
      parts.push(`evaluation sufficiency ${baseline.evaluation.sufficiency} -> ${current.evaluation.sufficiency}`);
    }
    if (lostEvidence.length > 0) parts.push(`missing evidence: ${lostEvidence.join(', ')}`);
    if (currentIndeterminate) parts.push(`current reason: ${current.evaluation.reason_code}`);
    const reasonCode = currentIndeterminate
      ? 'OUTCOME_BECAME_INDETERMINATE'
      : sufficiencyLost
        ? 'EVALUATION_SUFFICIENCY_LOST'
        : 'EVIDENCE_LOST';
    return { ...base, category: 'newly_indeterminate', reasonCode, reason: parts.join('; ') };
  }

  const outcomeChanged = baseline.outcome !== current.outcome;
  const evidenceChanges = describeEvidenceChanges(baseline.evidence, current.evidence);
  const evaluationChanged =
    baseline.evaluation.reason_code !== current.evaluation.reason_code ||
    baseline.evaluation.sufficiency !== current.evaluation.sufficiency;
  const completenessChanged = baseline.completeness !== current.completeness;
  if (outcomeChanged || evidenceChanges.length > 0 || evaluationChanged || completenessChanged) {
    const parts: string[] = [];
    if (outcomeChanged) parts.push(`outcome ${baseline.outcome} -> ${current.outcome}`);
    if (evaluationChanged) {
      parts.push(`evaluation ${describeEvaluation(baseline.evaluation)} -> ${describeEvaluation(current.evaluation)}`);
    }
    if (completenessChanged) {
      parts.push(`completeness ${baseline.completeness ?? 'UNKNOWN'} -> ${current.completeness ?? 'UNKNOWN'}`);
    }
    parts.push(...evidenceChanges);
    const reasonCode = outcomeChanged
      ? 'OUTCOME_CHANGED'
      : evidenceChanges.length > 0
        ? 'EVIDENCE_CHANGED'
        : 'EVALUATION_CHANGED';
    return { ...base, category: 'changed', reasonCode, reason: parts.join('; ') };
  }

  return {
    ...base,
    category: 'persistent',
    reasonCode: 'EQUIVALENT_OUTCOME',
    reason: `matched finding with materially equivalent outcome (${current.outcome})`,
  };
}

function isFileScope(subject: BaselineFindingIdentity['subject']): boolean {
  return (
    subject.kind === 'file' ||
    (subject.kind === undefined &&
      subject.name === undefined &&
      (subject.suite === undefined || subject.suite.length === 0))
  );
}

function classifyBaselineOnly(
  finding: BaselineFinding,
  info: IdentityInfo,
  comparability: ComparabilityResult,
  lookup: LookupContext,
): ComparisonEntry {
  const base = entryBaseFromFinding(finding, 'baseline');
  if (!info.matchable) {
    if (info.duplicate) {
      return {
        ...base,
        category: 'unmatched_ambiguous',
        reasonCode: 'DUPLICATE_IDENTITY',
        reason: 'duplicate resolved finding_id on the baseline side; identity is ambiguous and never matched',
      };
    }
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'AMBIGUOUS_IDENTITY',
      reason: 'baseline finding has no resolved finding_id; never forced into a match',
    };
  }
  if (finding.finding_identity.basis === 'fallback') {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'FALLBACK_IDENTITY',
      reason:
        'fallback low-confidence identity has no reliable counterpart; not treated as equal to a declaration match',
    };
  }
  const subject = finding.finding_identity.subject;
  const currentRule = lookup.currentRules.get(finding.rule_id);
  if (currentRule === undefined) {
    return {
      ...base,
      category: 'no_longer_applicable',
      reasonCode: 'RULE_REMOVED',
      reason: `rule '${finding.rule_id}' is not in the current rule set; no longer applicable`,
    };
  }
  if (currentRule.version !== finding.rule_version) {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      ruleVersionAfter: currentRule.version,
      reasonCode: 'RULE_VERSION_CHANGED',
      reason: `rule '${finding.rule_id}' version changed ${finding.rule_version} -> ${currentRule.version}; resolution is not claimed across a rule-version change`,
    };
  }
  if (!lookup.currentScopeFiles.has(subject.file)) {
    return {
      ...base,
      category: 'no_longer_applicable',
      reasonCode: 'SCOPE_EXCLUDED',
      reason: `file '${subject.file}' is not in the current analysis scope; no longer applicable`,
    };
  }
  const renameCandidate = lookup.currentOnlyMatchable.some(
    (candidate) =>
      candidate.finding.rule_id === finding.rule_id &&
      candidate.finding.finding_identity.subject.file === subject.file &&
      candidate.findingId !== info.findingId,
  );
  if (renameCandidate) {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'CANDIDATE_RENAME',
      reason:
        'a current finding for the same rule and file has a different identity; treated as renamed/unmatched, never resolved',
    };
  }
  if (subject.name !== undefined) {
    const moveCandidate = lookup.currentOnlyMatchable.some(
      (candidate) =>
        candidate.finding.rule_id === finding.rule_id &&
        candidate.finding.finding_identity.subject.name === subject.name &&
        candidate.finding.finding_identity.subject.file !== subject.file,
    );
    if (moveCandidate) {
      return {
        ...base,
        category: 'unmatched_ambiguous',
        reasonCode: 'CANDIDATE_MOVE',
        reason:
          'a current finding for the same rule and declaration moved to another file; moved files are not assumed to be the same test',
      };
    }
  }
  if (!isFileScope(subject)) {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'DECLARATION_MISSING',
      reason:
        'per-declaration finding has no current counterpart; treated as deleted/renamed/unmatched, never resolved',
    };
  }
  if (comparability.status !== 'COMPARABLE') {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'RESOLUTION_BLOCKED',
      reason: `no current match, but comparison is ${comparability.status} (${comparability.partialReasons.join(', ')}); resolution is not claimed`,
    };
  }
  return {
    ...base,
    category: 'resolved',
    reasonCode: 'NO_CURRENT_MATCH',
    reason: `no reliable current match under comparable analysis conditions (baseline outcome ${finding.outcome})`,
  };
}

function classifyCurrentOnly(finding: BaselineFinding, info: IdentityInfo, lookup: LookupContext): ComparisonEntry {
  const base = entryBaseFromFinding(finding, 'current');
  if (!info.matchable) {
    if (info.duplicate) {
      return {
        ...base,
        category: 'unmatched_ambiguous',
        reasonCode: 'DUPLICATE_IDENTITY',
        reason: 'duplicate resolved finding_id on the current side; identity is ambiguous and never matched',
      };
    }
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'AMBIGUOUS_IDENTITY',
      reason: 'current finding has no resolved finding_id; never forced into a match',
    };
  }
  if (finding.finding_identity.basis === 'fallback') {
    return {
      ...base,
      category: 'unmatched_ambiguous',
      reasonCode: 'FALLBACK_IDENTITY',
      reason:
        'fallback low-confidence identity has no reliable counterpart; not treated as equal to a declaration match',
    };
  }
  const file = finding.finding_identity.subject.file;
  if (!lookup.baselineRules.has(finding.rule_id)) {
    return {
      ...base,
      category: 'newly_applicable',
      reasonCode: 'RULE_ADDED',
      reason: `rule '${finding.rule_id}' is not in the baseline rule set; rule now applies`,
    };
  }
  if (!lookup.baselineScopeFiles.has(file)) {
    return {
      ...base,
      category: 'newly_applicable',
      reasonCode: 'SCOPE_ADDED',
      reason: `file '${file}' is not in the baseline analysis scope; finding now applies to an added scope`,
    };
  }
  return {
    ...base,
    category: 'new',
    reasonCode: 'NO_BASELINE_MATCH',
    reason: `no reliable baseline match for current finding (${finding.outcome})`,
  };
}

function notComparableEntry(input: ComparabilityResult['inputs'][number]): ComparisonEntry {
  return {
    category: 'not_comparable',
    reasonCode: input.code,
    reason: input.reason,
    ...(input.details.length > 0 ? { details: input.details } : {}),
  };
}

function buildLookup(baseline: Baseline, current: Baseline): LookupContext {
  return {
    baselineInfo: identityInfoFor(baseline.findings),
    currentInfo: identityInfoFor(current.findings),
    baselineRules: new Map(baseline.rules.map((rule) => [rule.id, rule])),
    currentRules: new Map(current.rules.map((rule) => [rule.id, rule])),
    baselineScopeFiles: new Set(baseline.scope.files),
    currentScopeFiles: new Set(current.scope.files),
    currentOnlyMatchable: [],
  };
}

function pairFindings(
  baseline: Baseline,
  current: Baseline,
  lookup: LookupContext,
): {
  entries: ComparisonEntry[];
  pairedBaseline: Set<BaselineFinding>;
  pairedCurrent: Set<BaselineFinding>;
} {
  const entries: ComparisonEntry[] = [];
  const pairedBaseline = new Set<BaselineFinding>();
  const pairedCurrent = new Set<BaselineFinding>();
  const currentById = new Map<string, BaselineFinding>();
  for (const finding of current.findings) {
    const info = lookup.currentInfo.get(finding);
    if (info?.matchable && info.findingId !== undefined) currentById.set(info.findingId, finding);
  }
  for (const finding of baseline.findings) {
    const info = lookup.baselineInfo.get(finding);
    if (info?.matchable && info.findingId !== undefined) {
      const match = currentById.get(info.findingId);
      if (match !== undefined && !pairedCurrent.has(match)) {
        pairedBaseline.add(finding);
        pairedCurrent.add(match);
        entries.push(classifyMatched(finding, match));
      }
    }
  }
  return { entries, pairedBaseline, pairedCurrent };
}

function buildFindingEntries(
  baseline: Baseline,
  current: Baseline,
  comparability: ComparabilityResult,
): ComparisonEntry[] {
  const lookup = buildLookup(baseline, current);
  const { entries, pairedBaseline, pairedCurrent } = pairFindings(baseline, current, lookup);
  const baselineOnly = baseline.findings.filter((finding) => !pairedBaseline.has(finding));
  const currentOnly = current.findings.filter((finding) => !pairedCurrent.has(finding));
  lookup.currentOnlyMatchable = currentOnly
    .map((finding) => ({ finding, info: lookup.currentInfo.get(finding) }))
    .filter(
      (item): item is { finding: BaselineFinding; info: IdentityInfo & { findingId: string } } =>
        item.info?.matchable === true && item.info.findingId !== undefined,
    )
    .map((item) => ({ finding: item.finding, findingId: item.info.findingId }));
  for (const finding of baselineOnly) {
    const info = lookup.baselineInfo.get(finding) as IdentityInfo;
    entries.push(classifyBaselineOnly(finding, info, comparability, lookup));
  }
  for (const finding of currentOnly) {
    const info = lookup.currentInfo.get(finding) as IdentityInfo;
    entries.push(classifyCurrentOnly(finding, info, lookup));
  }
  return entries;
}

/**
 * Compare a current analysis baseline against a baseline reference.
 *
 * Deterministic for identical inputs. Does not mutate either input.
 */
export function compareBaselines(baseline: Baseline, current: Baseline): ComparisonResult {
  const comparability = evaluateComparability(baseline, current);
  if (comparability.status === 'NOT_COMPARABLE') {
    const entries = comparability.inputs.filter((entry) => entry.state === 'incompatible').map(notComparableEntry);
    const sorted = sortEntries(entries);
    return { status: 'NOT_COMPARABLE', comparability, counts: countEntries(sorted), entries: sorted };
  }
  const entries = sortEntries(buildFindingEntries(baseline, current, comparability));
  return { status: comparability.status, comparability, counts: countEntries(entries), entries };
}
