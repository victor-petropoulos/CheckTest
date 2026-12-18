/**
 * Comparison engine tests (docs/baseline-contract.md §4–§6; roadmap §3.4,
 * §3.6, §3.8). Pure `compareBaselines` calls on projected baselines — no
 * filesystem, no clock.
 */

import {
  baselineFromReport,
  compareBaselines,
  COMPARISON_CATEGORIES,
  type Baseline,
  type BaselineFinding,
  type BaselineRule,
} from '../../src/baseline';
import {
  CART_EVIDENCE_ID,
  CART_FILE,
  CART_FINDING_ID,
  DEFAULT_RULES,
  FIXED_TIMESTAMP,
  clone,
  minimalReport,
  reportFinding,
} from './helpers';

const SECOND_FINDING_ID = 'v1|CT-INT-001|tests%2Funit%2Fcart.test.ts|jest|it||adds%20second|';
const SECOND_FILE = 'tests/unit/other.test.ts';
const SECOND_EVIDENCE_ID = 'tests/unit/cart.test.ts#it@20:0:assertion_count';

interface BuildOptions {
  repositoryId?: string;
  timestamp?: string;
  selectedRules?: readonly BaselineRule[];
  adapterVersion?: string;
}

function build(report: Record<string, unknown>, options: BuildOptions = {}): Baseline {
  return baselineFromReport(report, {
    checktestVersion: '2.8.0',
    timestamp: options.timestamp ?? FIXED_TIMESTAMP,
    selectedRules: options.selectedRules ?? DEFAULT_RULES,
    repositoryId: options.repositoryId ?? 'example/repo',
    adapterVersion: options.adapterVersion ?? '0.1.0',
  });
}

function baselineReport(): Record<string, unknown> {
  return minimalReport();
}

function reportWithFindings(findings: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  const base = baselineReport();
  return {
    ...base,
    ...overrides,
    ruleResults: findings,
  };
}

function entriesOf(result: ReturnType<typeof compareBaselines>, category: string) {
  return result.entries.filter((entry) => entry.category === category);
}

/** A file-scoped finding (no per-declaration subject) — the resolvable scope shape. */
function fileScopedFinding(findingId: string, evidenceRefs: string[] = [CART_EVIDENCE_ID]) {
  const finding = reportFinding({ findingId, evidenceRefs });
  const identity = finding.finding_identity as { subject: Record<string, unknown> };
  delete identity.subject.framework;
  delete identity.subject.kind;
  delete identity.subject.name;
  return finding;
}

function findingById(baseline: Baseline, findingId: string): BaselineFinding {
  const found = baseline.findings.find((finding) => finding.finding_identity.finding_id === findingId);
  if (found === undefined) throw new Error(`fixture finding not found: ${findingId}`);
  return found;
}

describe('comparison categories', () => {
  it('exposes exactly the nine documented categories in fixed order', () => {
    expect(COMPARISON_CATEGORIES).toEqual([
      'new',
      'resolved',
      'persistent',
      'changed',
      'newly_indeterminate',
      'newly_applicable',
      'no_longer_applicable',
      'unmatched_ambiguous',
      'not_comparable',
    ]);
  });

  it('identical runs → COMPARABLE with one persistent finding and no changes', () => {
    const baseline = build(baselineReport());
    const current = build(baselineReport());
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('COMPARABLE');
    expect(result.counts).toEqual({
      new: 0,
      resolved: 0,
      persistent: 1,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 0,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      category: 'persistent',
      ruleId: 'CT-INT-001',
      findingId: CART_FINDING_ID,
      file: CART_FILE,
      outcomeBefore: 'FAIL',
      outcomeAfter: 'FAIL',
      reasonCode: 'EQUIVALENT_OUTCOME',
    });
  });

  it('new finding is identified correctly', () => {
    const baseline = build(baselineReport());
    const current = build(
      reportWithFindings([
        reportFinding(),
        reportFinding({ findingId: SECOND_FINDING_ID, evidenceRefs: [SECOND_EVIDENCE_ID] }),
      ]),
    );
    const result = compareBaselines(baseline, current);

    expect(result.counts.persistent).toBe(1);
    expect(result.counts.new).toBe(1);
    const newEntries = entriesOf(result, 'new');
    expect(newEntries).toHaveLength(1);
    expect(newEntries[0]).toMatchObject({
      findingId: SECOND_FINDING_ID,
      outcomeAfter: 'FAIL',
      reasonCode: 'NO_BASELINE_MATCH',
    });
  });

  it('resolved finding is identified only under comparable conditions', () => {
    const twoFindings = [
      fileScopedFinding(CART_FINDING_ID),
      fileScopedFinding(SECOND_FINDING_ID, [SECOND_EVIDENCE_ID]),
    ];
    const baseline = build(reportWithFindings(twoFindings));
    const current = build(reportWithFindings([fileScopedFinding(CART_FINDING_ID)]));
    const comparable = compareBaselines(baseline, current);

    expect(comparable.status).toBe('COMPARABLE');
    expect(comparable.counts.resolved).toBe(1);
    expect(comparable.counts.persistent).toBe(1);
    const resolved = entriesOf(comparable, 'resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      findingId: SECOND_FINDING_ID,
      outcomeBefore: 'FAIL',
      reasonCode: 'NO_CURRENT_MATCH',
    });

    // Unknown repository identity (no repository.id on either side) is NOT
    // compatibility: the same disappearance is never resolved.
    const unknownBaseline = build(reportWithFindings(twoFindings));
    const unknownCurrent = build(reportWithFindings([fileScopedFinding(CART_FINDING_ID)]));
    delete (unknownBaseline.repository as { id?: string }).id;
    delete (unknownCurrent.repository as { id?: string }).id;
    const partial = compareBaselines(unknownBaseline, unknownCurrent);
    expect(partial.status).toBe('PARTIAL');
    expect(partial.counts.resolved).toBe(0);
    expect(partial.counts.unmatched_ambiguous).toBe(1);
    expect(entriesOf(partial, 'unmatched_ambiguous')[0]).toMatchObject({
      findingId: SECOND_FINDING_ID,
      reasonCode: 'RESOLUTION_BLOCKED',
    });
  });

  it('changed outcome is identified as changed with before → after', () => {
    const baseline = build(baselineReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const result = compareBaselines(baseline, current);

    expect(result.counts.changed).toBe(1);
    const changed = entriesOf(result, 'changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({
      category: 'changed',
      outcomeBefore: 'FAIL',
      outcomeAfter: 'PASS',
      reasonCode: 'OUTCOME_CHANGED',
    });
    expect(changed[0].reason).toContain('FAIL -> PASS');
  });

  it('§3.6 example: FAIL → INDETERMINATE is newly indeterminate, never resolved', () => {
    const baseline = build(baselineReport());
    const current = build(
      reportWithFindings([
        reportFinding({
          result: 'INDETERMINATE',
          reasonCode: 'REQUIRED_EVIDENCE_MISSING',
          evidenceRefs: [],
        }),
      ]),
    );
    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    expect(result.counts.newly_indeterminate).toBe(1);
    expect(result.counts.changed).toBe(0);
    const entries = entriesOf(result, 'newly_indeterminate');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      findingId: CART_FINDING_ID,
      outcomeBefore: 'FAIL',
      outcomeAfter: 'INDETERMINATE',
      reasonCode: 'OUTCOME_BECAME_INDETERMINATE',
    });
    expect(entries[0].reason).toContain('FAIL -> INDETERMINATE');
    expect(entries[0].reason).toContain('not a resolution');
    expect(entries[0].reason).toContain('missing evidence: assertion_count');
    expect(result.entries.some((entry) => entry.category === 'resolved')).toBe(false);
  });

  it('missing evidence becomes newly indeterminate, not resolved', () => {
    const baseline = build(baselineReport());
    const currentReport = reportWithFindings([reportFinding({ result: 'FAIL' })], {
      evidence: {
        assertion_count: {
          evidence_id: CART_EVIDENCE_ID,
          availability: 'UNKNOWN',
          provenance: 'DIRECT',
          origin: 'static_collector',
          collector_version: '0.1.0',
          evidenceStrength: 'UNSUPPORTED',
        },
      },
    });
    const current = build(currentReport);
    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    expect(result.counts.newly_indeterminate).toBe(1);
    expect(entriesOf(result, 'newly_indeterminate')[0]).toMatchObject({
      findingId: CART_FINDING_ID,
      reasonCode: 'EVIDENCE_LOST',
    });
    expect(entriesOf(result, 'newly_indeterminate')[0].reason).toContain('missing evidence: assertion_count');
  });

  it('scope reduction does not create false resolutions', () => {
    const baseline = build(
      reportWithFindings([
        reportFinding(),
        reportFinding({ findingId: SECOND_FINDING_ID, file: SECOND_FILE, evidenceRefs: [SECOND_EVIDENCE_ID] }),
      ]),
    );
    const current = build(
      reportWithFindings([reportFinding()], {
        test: { file: CART_FILE },
        scopeFiles: [CART_FILE],
      }),
    );
    // Simulate a reduced scope: baseline analyzed two files, current only one.
    baseline.scope.files = [CART_FILE, SECOND_FILE];
    current.scope.files = [CART_FILE];
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.counts.resolved).toBe(0);
    expect(result.comparability.partialReasons).toContain('SCOPE_REDUCED');
    expect(result.comparability.context.scopeRemovedFiles).toEqual([SECOND_FILE]);
    const excluded = result.entries.find((entry) => entry.findingId === SECOND_FINDING_ID);
    expect(excluded).toMatchObject({
      category: 'no_longer_applicable',
      reasonCode: 'SCOPE_EXCLUDED',
      outcomeBefore: 'FAIL',
    });
  });

  it('rule-version change is surfaced and blocks silent resolution', () => {
    const baseline = build(baselineReport());
    const baselineClone = clone(baseline);
    baselineClone.findings.push({
      ...clone(baseline.findings[0]),
      finding_identity: {
        ...clone(baseline.findings[0].finding_identity),
        finding_id: SECOND_FINDING_ID,
        subject: { ...clone(baseline.findings[0].finding_identity.subject), name: 'second' },
      },
    });
    const current = build(reportWithFindings([reportFinding({ ruleVersion: '2.0' })]), {
      selectedRules: [{ id: 'CT-INT-001', version: '2.0', status: 'active' }],
    });
    const result = compareBaselines(baselineClone, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.comparability.partialReasons).toContain('RULE_SET_CHANGED');
    expect(result.comparability.context.ruleChanges.versionChanged).toEqual([
      { ruleId: 'CT-INT-001', before: '1.0', after: '2.0' },
    ]);
    expect(result.counts.resolved).toBe(0);
    const vanished = result.entries.find((entry) => entry.findingId === SECOND_FINDING_ID);
    expect(vanished).toMatchObject({
      category: 'unmatched_ambiguous',
      ruleVersionBefore: '1.0',
      ruleVersionAfter: '2.0',
      reasonCode: 'RULE_VERSION_CHANGED',
    });
    // The matched finding still carries before/after rule versions.
    const matched = result.entries.find((entry) => entry.findingId === CART_FINDING_ID);
    expect(matched).toMatchObject({ ruleVersionBefore: '1.0', ruleVersionAfter: '2.0' });
  });

  it('configuration change is surfaced and blocks resolution', () => {
    const twoFindings = [
      fileScopedFinding(CART_FINDING_ID),
      fileScopedFinding(SECOND_FINDING_ID, [SECOND_EVIDENCE_ID]),
    ];
    const baseline = build(reportWithFindings(twoFindings));
    const current = build(
      reportWithFindings([fileScopedFinding(CART_FINDING_ID)], {
        config: {
          fingerprint: `sha256:${'1'.repeat(64)}`,
          summary: {
            rules: ['CT-INT-001'],
            type: 'UNIT',
            adapter: 'typescript-jest-adapter',
            flags: { per_test_run: true },
          },
        },
      }),
    );
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.comparability.partialReasons).toContain('CONFIGURATION_CHANGED');
    expect(result.comparability.context.configChanged).toBe(true);
    expect(result.comparability.context.configSummaryChanges).toEqual(
      expect.arrayContaining([expect.stringContaining('config.summary.flags')]),
    );
    expect(result.counts.resolved).toBe(0);
    expect(result.entries.find((entry) => entry.findingId === SECOND_FINDING_ID)).toMatchObject({
      category: 'unmatched_ambiguous',
      reasonCode: 'RESOLUTION_BLOCKED',
    });
  });

  it('ambiguous identity is never forced into a match', () => {
    const baselineReportWithAmbiguous = reportWithFindings([reportFinding({ identityStatus: 'ambiguous' })]);
    const baseline = build(baselineReportWithAmbiguous);
    const current = build(reportWithFindings([reportFinding()]));
    const result = compareBaselines(baseline, current);

    expect(result.counts.persistent).toBe(0);
    expect(result.counts.new).toBe(1);
    const ambiguous = entriesOf(result, 'unmatched_ambiguous');
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]).toMatchObject({
      identityStatus: 'ambiguous',
      reasonCode: 'AMBIGUOUS_IDENTITY',
    });
    expect(entriesOf(result, 'new')[0]).toMatchObject({ findingId: CART_FINDING_ID });
  });

  it('deleted or renamed tests are handled explicitly, never resolved', () => {
    const baseline = build(baselineReport());
    const current = build(
      reportWithFindings([
        reportFinding({
          findingId: SECOND_FINDING_ID,
          evidenceRefs: [SECOND_EVIDENCE_ID],
        }),
      ]),
    );
    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    const unmatched = entriesOf(result, 'unmatched_ambiguous');
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]).toMatchObject({
      findingId: CART_FINDING_ID,
      reasonCode: 'CANDIDATE_RENAME',
    });
    expect(entriesOf(result, 'new')).toHaveLength(1);
  });

  it('deleted per-declaration finding with no candidate is unmatched/ambiguous, not resolved', () => {
    const baseline = build(
      reportWithFindings([
        reportFinding(),
        reportFinding({ findingId: SECOND_FINDING_ID, evidenceRefs: [SECOND_EVIDENCE_ID] }),
      ]),
    );
    const secondBaseline = clone(baseline);
    secondBaseline.findings = [findingById(secondBaseline, SECOND_FINDING_ID)];
    secondBaseline.findings[0].finding_identity.subject.name = 'deleted test';
    const emptyCurrent = build(reportWithFindings([]));
    const result = compareBaselines(secondBaseline, emptyCurrent);

    expect(result.counts.resolved).toBe(0);
    const unmatched = entriesOf(result, 'unmatched_ambiguous');
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]).toMatchObject({
      findingId: SECOND_FINDING_ID,
      reasonCode: 'DECLARATION_MISSING',
    });
  });

  it('fallback low-confidence identity is unmatched/ambiguous, not resolved', () => {
    const baseline = clone(build(baselineReport()));
    baseline.findings[0].finding_identity.basis = 'fallback';
    baseline.findings[0].finding_identity.confidence = 'low';
    const current = build(reportWithFindings([]));
    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    expect(entriesOf(result, 'unmatched_ambiguous')[0]).toMatchObject({
      reasonCode: 'FALLBACK_IDENTITY',
      identityBasis: 'fallback',
      confidence: 'low',
    });
  });

  it('newly applicable and no longer applicable come from applicability transitions', () => {
    const baselineFinding = reportFinding();
    const currentApplicable = clone(baselineFinding);
    const currentNotApplicable = clone(baselineFinding);
    const baselineReportObj = reportWithFindings([baselineFinding]);
    const baseline = build(baselineReportObj);

    (baseline.findings[0].evaluation as { applicability: string }).applicability = 'NOT_APPLICABLE';
    const nowApplicable = build(reportWithFindings([currentApplicable]));
    const resultNewly = compareBaselines(baseline, nowApplicable);
    expect(resultNewly.counts.newly_applicable).toBe(1);
    expect(entriesOf(resultNewly, 'newly_applicable')[0]).toMatchObject({
      reasonCode: 'APPLICABILITY_APPLICABLE',
    });

    const applicableBaseline = build(baselineReportObj);
    const nowNotApplicable = build(reportWithFindings([currentNotApplicable]));
    (nowNotApplicable.findings[0].evaluation as { applicability: string }).applicability = 'NOT_APPLICABLE';
    const resultNoLonger = compareBaselines(applicableBaseline, nowNotApplicable);
    expect(resultNoLonger.counts.no_longer_applicable).toBe(1);
    expect(resultNoLonger.counts.resolved).toBe(0);
    expect(entriesOf(resultNoLonger, 'no_longer_applicable')[0]).toMatchObject({
      reasonCode: 'APPLICABILITY_NOT_APPLICABLE',
    });
  });

  it('current finding in an added scope file is newly applicable, not new', () => {
    const baseline = build(baselineReport());
    baseline.scope.files = [CART_FILE];
    const current = build(
      reportWithFindings([
        reportFinding(),
        reportFinding({ findingId: SECOND_FINDING_ID, file: SECOND_FILE, evidenceRefs: [SECOND_EVIDENCE_ID] }),
      ]),
    );
    current.scope.files = [CART_FILE, SECOND_FILE];
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('COMPARABLE');
    expect(result.counts.newly_applicable).toBe(1);
    expect(result.counts.new).toBe(0);
    expect(entriesOf(result, 'newly_applicable')[0]).toMatchObject({
      findingId: SECOND_FINDING_ID,
      reasonCode: 'SCOPE_ADDED',
    });
  });

  it('duplicate finding_id is ambiguous and never matched', () => {
    const duplicateReport = reportWithFindings([
      reportFinding(),
      reportFinding({ evidenceRefs: [SECOND_EVIDENCE_ID] }),
    ]);
    const baseline = build(duplicateReport);
    const current = build(baselineReport());
    const result = compareBaselines(baseline, current);

    expect(result.counts.persistent).toBe(0);
    expect(result.counts.unmatched_ambiguous).toBe(2);
    expect(result.counts.new).toBe(1);
    const ambiguous = entriesOf(result, 'unmatched_ambiguous');
    expect(ambiguous.every((entry) => entry.reasonCode === 'DUPLICATE_IDENTITY')).toBe(true);
  });
});

describe('determinism', () => {
  it('two runs on identical inputs produce byte-identical JSON', () => {
    const baseline = build(
      reportWithFindings([
        reportFinding(),
        reportFinding({ findingId: SECOND_FINDING_ID, evidenceRefs: [SECOND_EVIDENCE_ID] }),
      ]),
    );
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));

    const first = JSON.stringify(compareBaselines(clone(baseline), clone(current)));
    const second = JSON.stringify(compareBaselines(clone(baseline), clone(current)));
    expect(first).toBe(second);
    expect(first).not.toContain('timestamp'); // no wall-clock in comparison output
  });

  it('timestamp and repository.revision do not affect categories or counts', () => {
    const baseline = build(baselineReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const baselineAlt = clone(baseline);
    const currentAlt = clone(current);
    baselineAlt.timestamp = '2020-01-01T00:00:00.000Z';
    currentAlt.timestamp = '2030-01-01T00:00:00.000Z';
    baselineAlt.repository.revision = 'abc123';
    currentAlt.repository.revision = 'def456';

    const first = compareBaselines(baseline, current);
    const second = compareBaselines(baselineAlt, currentAlt);
    expect(second.counts).toEqual(first.counts);
    expect(second.entries).toEqual(first.entries);
    expect(second.comparability.context.revisionChanged).toBe(true);
    expect(second.comparability.context.baselineRevision).toBe('abc123');
    expect(second.comparability.context.currentRevision).toBe('def456');
  });

  it('does not mutate either input', () => {
    const baseline = build(baselineReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const baselineBefore = JSON.stringify(baseline);
    const currentBefore = JSON.stringify(current);
    compareBaselines(baseline, current);
    expect(JSON.stringify(baseline)).toBe(baselineBefore);
    expect(JSON.stringify(current)).toBe(currentBefore);
  });
});

describe('incomparable runs', () => {
  it('incompatible inputs yield NOT_COMPARABLE with no forced delta', () => {
    const baseline = build(baselineReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    current.repository.id = 'example/other';
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('NOT_COMPARABLE');
    expect(result.counts).toEqual({
      new: 0,
      resolved: 0,
      persistent: 0,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 1,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      category: 'not_comparable',
      reasonCode: 'REPOSITORY_IDENTITY_MISMATCH',
    });
  });
});
