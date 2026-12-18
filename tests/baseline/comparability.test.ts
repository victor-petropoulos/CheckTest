/**
 * Comparability gate tests (docs/baseline-contract.md §5; roadmap §3.5).
 *
 * Each of the eight comparability inputs is exercised in its compatible,
 * incompatible, and unknown states; unknown is never treated as compatibility.
 */

import {
  baselineFromReport,
  compareBaselines,
  evaluateComparability,
  type Baseline,
  type BaselineRule,
} from '../../src/baseline';
import {
  CART_FILE,
  CART_FINDING_ID,
  DEFAULT_RULES,
  FIXED_FINGERPRINT,
  FIXED_TIMESTAMP,
  clone,
  minimalReport,
  reportFinding,
} from './helpers';

interface BuildOptions {
  repositoryId?: string;
  selectedRules?: readonly BaselineRule[];
  adapterVersion?: string;
}

function build(report: Record<string, unknown>, options: BuildOptions = {}): Baseline {
  return baselineFromReport(report, {
    checktestVersion: '2.8.0',
    timestamp: FIXED_TIMESTAMP,
    selectedRules: options.selectedRules ?? DEFAULT_RULES,
    repositoryId: options.repositoryId ?? 'example/repo',
    adapterVersion: options.adapterVersion ?? '0.1.0',
  });
}

function stateOf(result: ReturnType<typeof evaluateComparability>, input: string) {
  return result.inputs.find((entry) => entry.input === input);
}

describe('comparability gate — all inputs compatible', () => {
  it('returns COMPARABLE with the eight inputs in fixed order', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());
    const result = evaluateComparability(baseline, current);

    expect(result.status).toBe('COMPARABLE');
    expect(result.blockingReasons).toEqual([]);
    expect(result.partialReasons).toEqual([]);
    expect(result.inputs.map((entry) => entry.input)).toEqual([
      'repository_identity',
      'scope',
      'format_schema',
      'rule_set',
      'adapter_capabilities',
      'configuration',
      'test_identity',
      'completeness',
    ]);
    expect(result.inputs.every((entry) => entry.state === 'compatible')).toBe(true);
  });

  it('CheckTest version differences and repository.revision differences are context only', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());
    current.checktestVersion = '3.0.0';
    baseline.repository.revision = 'abc123';
    current.repository.revision = 'def456';
    const result = evaluateComparability(baseline, current);

    expect(result.status).toBe('COMPARABLE');
    expect(result.context.checktestVersionChanged).toBe(true);
    expect(result.context.revisionChanged).toBe(true);
    expect(result.context.baselineRevision).toBe('abc123');
    expect(result.context.currentRevision).toBe('def456');
  });
});

describe('comparability gate — each input', () => {
  it('input 1: repository identity — mismatch is incompatible, absent is unknown', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());
    current.repository.id = 'example/other';

    const mismatch = evaluateComparability(baseline, current);
    expect(stateOf(mismatch, 'repository_identity')).toMatchObject({
      state: 'incompatible',
      code: 'REPOSITORY_IDENTITY_MISMATCH',
    });
    expect(mismatch.status).toBe('NOT_COMPARABLE');
    expect(mismatch.blockingReasons).toEqual(['REPOSITORY_IDENTITY_MISMATCH']);

    const absentBaseline = build(minimalReport());
    const absentCurrent = build(minimalReport());
    delete absentBaseline.repository.id;
    delete absentCurrent.repository.id;
    const absent = evaluateComparability(absentBaseline, absentCurrent);
    expect(stateOf(absent, 'repository_identity')).toMatchObject({
      state: 'unknown',
      code: 'REPOSITORY_IDENTITY_UNKNOWN',
    });
    expect(absent.status).toBe('PARTIAL');

    const oneSided = evaluateComparability(baseline, absentCurrent);
    expect(stateOf(oneSided, 'repository_identity')).toMatchObject({
      state: 'unknown',
      code: 'REPOSITORY_IDENTITY_UNKNOWN',
    });
  });

  it('input 2: scope — changed test_type/construct incompatible; expansion compatible; reduction unknown', () => {
    const baseline = build(minimalReport());

    const changedType = build(minimalReport({ test_type: { value: 'INTEGRATION', source: 'EXPLICIT' } }));
    expect(stateOf(evaluateComparability(baseline, changedType), 'scope')).toMatchObject({
      state: 'incompatible',
      code: 'SCOPE_INCOMPATIBLE',
    });

    const changedConstruct = build(minimalReport({ scope: 'file-body' }));
    expect(stateOf(evaluateComparability(baseline, changedConstruct), 'scope')).toMatchObject({
      state: 'incompatible',
      code: 'SCOPE_INCOMPATIBLE',
    });

    const expanded = clone(build(minimalReport()));
    expanded.scope.files = [CART_FILE, 'tests/unit/extra.test.ts'];
    const expandedResult = evaluateComparability(baseline, expanded);
    expect(stateOf(expandedResult, 'scope')).toMatchObject({ state: 'compatible', code: 'SCOPE_EXPANDED' });
    expect(expandedResult.context.scopeAddedFiles).toEqual(['tests/unit/extra.test.ts']);

    const reduced = clone(build(minimalReport()));
    reduced.scope.files = [];
    const reducedResult = evaluateComparability(baseline, reduced);
    expect(stateOf(reducedResult, 'scope')).toMatchObject({ state: 'unknown', code: 'SCOPE_REDUCED' });
    expect(reducedResult.status).toBe('PARTIAL');
    expect(reducedResult.context.scopeRemovedFiles).toEqual([CART_FILE]);

    const changedSource = build(minimalReport({ test_type: { value: 'UNIT', source: 'INFERRED' } }));
    expect(stateOf(evaluateComparability(baseline, changedSource), 'scope')).toMatchObject({
      state: 'unknown',
      code: 'SCOPE_CLASSIFICATION_SOURCE_CHANGED',
    });

    const mixed = clone(build(minimalReport()));
    mixed.scope.files = ['tests/unit/other.test.ts'];
    expect(stateOf(evaluateComparability(baseline, mixed), 'scope')).toMatchObject({
      state: 'unknown',
      code: 'SCOPE_CHANGED',
    });
  });

  it('input 3: format and schema incompatibilities are explicit', () => {
    const baseline = build(minimalReport());
    const wrongFormat = clone(build(minimalReport()));
    (wrongFormat as { baselineFormatVersion: number }).baselineFormatVersion = 2;
    expect(stateOf(evaluateComparability(baseline, wrongFormat), 'format_schema')).toMatchObject({
      state: 'incompatible',
      code: 'BASELINE_FORMAT_VERSION_MISMATCH',
    });

    const wrongSchema = build(minimalReport({ schemaVersion: '0.5' }));
    const result = evaluateComparability(baseline, wrongSchema);
    expect(stateOf(result, 'format_schema')).toMatchObject({
      state: 'incompatible',
      code: 'SCHEMA_VERSION_MISMATCH',
    });
    expect(result.status).toBe('NOT_COMPARABLE');
  });

  it('input 4: rule set changes (added/removed/version/status) are surfaced as unknown', () => {
    const baseline = build(minimalReport());

    const versionChanged = build(minimalReport(), {
      selectedRules: [{ id: 'CT-INT-001', version: '2.0', status: 'active' }],
    });
    const byVersion = evaluateComparability(baseline, versionChanged);
    expect(stateOf(byVersion, 'rule_set')).toMatchObject({ state: 'unknown', code: 'RULE_SET_CHANGED' });
    expect(byVersion.context.ruleChanges.versionChanged).toEqual([
      { ruleId: 'CT-INT-001', before: '1.0', after: '2.0' },
    ]);

    const added = build(minimalReport(), {
      selectedRules: [...DEFAULT_RULES, { id: 'CT-INT-003', version: '1.0', status: 'active' }],
    });
    const byAdded = evaluateComparability(baseline, added);
    expect(byAdded.context.ruleChanges.added).toEqual(['CT-INT-003']);

    const removed = build(minimalReport(), {
      selectedRules: [{ id: 'CT-INT-001', version: '1.0', status: 'deprecated' }],
    });
    const byStatus = evaluateComparability(baseline, removed);
    expect(byStatus.context.ruleChanges.statusChanged).toEqual([
      { ruleId: 'CT-INT-001', before: 'active', after: 'deprecated' },
    ]);
  });

  it('input 5: adapter and capability differences are surfaced as unknown', () => {
    const baseline = build(minimalReport());
    const capabilityLossReport = minimalReport({
      capabilities: { assertion_forms: 'AVAILABLE', runtime_execution: 'AVAILABLE' },
    });
    const upgraded = build(capabilityLossReport);
    const upgradedResult = evaluateComparability(baseline, upgraded);
    expect(stateOf(upgradedResult, 'adapter_capabilities')).toMatchObject({
      state: 'unknown',
      code: 'ADAPTER_CAPABILITIES_CHANGED',
    });
    expect(upgradedResult.context.capabilityChanges).toEqual([
      { capability: 'runtime_execution', before: 'UNAVAILABLE', after: 'AVAILABLE' },
    ]);

    const downgradedReport = minimalReport({
      capabilities: { assertion_forms: 'UNAVAILABLE', runtime_execution: 'UNAVAILABLE' },
    });
    const downgraded = build(downgradedReport);
    const downgradedResult = evaluateComparability(baseline, downgraded);
    expect(downgradedResult.status).toBe('PARTIAL');
    expect(stateOf(downgradedResult, 'adapter_capabilities')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('downgraded')]),
    );

    const adapterVersionChanged = build(minimalReport(), { adapterVersion: '0.2.0' });
    const byAdapter = evaluateComparability(baseline, adapterVersionChanged);
    expect(stateOf(byAdapter, 'adapter_capabilities')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('version changed: 0.1.0 -> 0.2.0')]),
    );

    const adapterAdded = build(minimalReport({ adapter: 'python-pytest-adapter' }));
    const byAdded = evaluateComparability(baseline, adapterAdded);
    expect(byAdded.context.adapterChanges).toEqual([
      { adapterId: 'python-pytest-adapter', kind: 'added', after: '0.1.0' },
      { adapterId: 'typescript-jest-adapter', kind: 'removed', before: '0.1.0' },
    ]);

    const collectorsChanged = build(minimalReport());
    collectorsChanged.adapters[0].collectors = ['9.9.9'];
    const byCollectors = evaluateComparability(baseline, collectorsChanged);
    expect(stateOf(byCollectors, 'adapter_capabilities')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('collectors changed')]),
    );
  });

  it('input 6: configuration fingerprint and summary changes are surfaced', () => {
    const baseline = build(minimalReport());
    const changed = build(
      minimalReport({
        config: {
          fingerprint: `sha256:${'2'.repeat(64)}`,
          summary: {
            rules: ['CT-INT-001', 'CT-INT-003'],
            overrides: { 'CT-INT-001': { level: 'warning' } },
            flags: { per_test_run: true },
            type: 'UNIT',
            adapter: 'typescript-jest-adapter',
          },
        },
      }),
    );
    const result = evaluateComparability(baseline, changed);

    expect(stateOf(result, 'configuration')).toMatchObject({
      state: 'unknown',
      code: 'CONFIGURATION_CHANGED',
    });
    expect(result.status).toBe('PARTIAL');
    expect(result.context.configChanged).toBe(true);
    expect(result.context.configSummaryChanges).toEqual(
      expect.arrayContaining([
        expect.stringContaining('config.summary.rules'),
        expect.stringContaining('config.summary.overrides'),
        expect.stringContaining('config.summary.flags'),
      ]),
    );
  });

  it('input 7: malformed identity data is incompatible; duplicate ids are surfaced', () => {
    const baseline = build(minimalReport());
    const malformed = clone(build(minimalReport()));
    delete malformed.findings[0].finding_identity.finding_id;
    const malformedResult = evaluateComparability(baseline, malformed);
    expect(stateOf(malformedResult, 'test_identity')).toMatchObject({
      state: 'incompatible',
      code: 'TEST_IDENTITY_MALFORMED',
    });
    expect(malformedResult.status).toBe('NOT_COMPARABLE');

    const ambiguousWithId = clone(build(minimalReport()));
    ambiguousWithId.findings[0].finding_identity.status = 'ambiguous';
    expect(stateOf(evaluateComparability(baseline, ambiguousWithId), 'test_identity')).toMatchObject({
      state: 'incompatible',
      code: 'TEST_IDENTITY_MALFORMED',
    });

    const duplicate = clone(build(minimalReport()));
    duplicate.findings.push(clone(duplicate.findings[0]));
    const duplicateResult = evaluateComparability(baseline, duplicate);
    expect(stateOf(duplicateResult, 'test_identity')).toMatchObject({
      state: 'compatible',
      code: 'TEST_IDENTITY_COMPARABLE',
    });
    expect(stateOf(duplicateResult, 'test_identity')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining(`current duplicate finding_id`)]),
    );
  });

  it('input 8: incomplete analysis is unknown and blocks resolution', () => {
    const baseline = build(minimalReport());
    const incompleteReport = minimalReport({ completeness: 'INCOMPLETE' });
    const incomplete = build(incompleteReport);
    const result = evaluateComparability(baseline, incomplete);

    expect(stateOf(result, 'completeness')).toMatchObject({
      state: 'unknown',
      code: 'ANALYSIS_INCOMPLETE',
    });
    expect(result.status).toBe('PARTIAL');

    const notApplicable = build(minimalReport({ completeness: 'NOT_APPLICABLE' }));
    expect(stateOf(evaluateComparability(baseline, notApplicable), 'completeness')).toMatchObject({
      state: 'unknown',
      code: 'ANALYSIS_COMPLETENESS_DIFFERS',
    });
  });
});

describe('comparability gate — gating behavior', () => {
  it('incompatible beats unknown: any incompatible input yields NOT_COMPARABLE', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport({ schemaVersion: '0.5', completeness: 'INCOMPLETE' }));
    current.repository.id = 'example/other';
    const result = evaluateComparability(baseline, current);

    expect(result.status).toBe('NOT_COMPARABLE');
    expect(result.blockingReasons).toEqual(
      expect.arrayContaining(['REPOSITORY_IDENTITY_MISMATCH', 'SCHEMA_VERSION_MISMATCH']),
    );
    expect(result.partialReasons).toContain('ANALYSIS_INCOMPLETE');
  });

  it('unknown inputs never produce a resolved finding through compareBaselines', () => {
    const baselineReport = minimalReport({
      ruleResults: [
        (() => {
          const finding = reportFinding();
          const identity = finding.finding_identity as { subject: Record<string, unknown> };
          delete identity.subject.framework;
          delete identity.subject.kind;
          delete identity.subject.name;
          return finding;
        })(),
      ],
    });
    const baseline = build(baselineReport);
    const emptyReport = minimalReport({ ruleResults: [] });
    const current = build(emptyReport, { adapterVersion: '0.2.0' });
    const currentWithoutFinding = build(emptyReport);
    // Compare baseline (one file-scoped finding) with an empty current run whose
    // adapter changed: would be "resolved" under comparable conditions, but the
    // adapter-capability input is unknown → PARTIAL → never resolved.
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.counts.resolved).toBe(0);
    expect(result.entries[0]).toMatchObject({ category: 'unmatched_ambiguous', reasonCode: 'RESOLUTION_BLOCKED' });

    // Control: under comparable conditions the same absence IS resolved.
    const control = compareBaselines(baseline, currentWithoutFinding);
    expect(control.status).toBe('COMPARABLE');
    expect(control.counts.resolved).toBe(1);
    expect(control.entries[0]).toMatchObject({
      category: 'resolved',
      findingId: CART_FINDING_ID,
      reasonCode: 'NO_CURRENT_MATCH',
    });
  });

  it('incomplete analysis never turns a vanished finding into resolved', () => {
    const baseline = build(minimalReport());
    const incompleteCurrent = build(minimalReport({ completeness: 'INCOMPLETE', ruleResults: [] }));
    const result = compareBaselines(baseline, incompleteCurrent);

    expect(result.status).toBe('PARTIAL');
    expect(result.counts.resolved).toBe(0);
    expect(result.counts.unmatched_ambiguous).toBe(1);
  });

  it('config fingerprint matches but summary differs is still compatible (fingerprint is the gate)', () => {
    const baseline = build(minimalReport());
    const current = build(
      minimalReport({
        config: {
          fingerprint: FIXED_FINGERPRINT,
          summary: { rules: ['CT-INT-001'], type: 'UNIT', adapter: 'typescript-jest-adapter', flags: { x: true } },
        },
      }),
    );
    expect(evaluateComparability(baseline, current).status).toBe('COMPARABLE');
  });
});

describe('comparability gate — edge cases and error conditions', () => {
  it('repository identity: empty/missing side is unknown, not a mismatch', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());

    const baselineMissing = clone(baseline);
    delete baselineMissing.repository.id;
    const oneSided = evaluateComparability(baselineMissing, current);
    expect(stateOf(oneSided, 'repository_identity')).toMatchObject({
      state: 'unknown',
      code: 'REPOSITORY_IDENTITY_UNKNOWN',
    });

    const emptyId = clone(current);
    emptyId.repository.id = '';
    const empty = evaluateComparability(baseline, emptyId);
    expect(stateOf(empty, 'repository_identity')).toMatchObject({
      state: 'unknown',
      code: 'REPOSITORY_IDENTITY_UNKNOWN',
    });
    expect(empty.status).toBe('PARTIAL');
  });

  it('scope: file order/duplicates normalize; expansion still surfaces test_type source change', () => {
    const baseline = build(minimalReport());
    const baselineOrdered = clone(baseline);
    baselineOrdered.scope.files = [CART_FILE, 'tests/unit/b.test.ts', 'tests/unit/a.test.ts'];
    const currentOrdered = clone(baseline);
    currentOrdered.scope.files = ['tests/unit/a.test.ts', CART_FILE, 'tests/unit/b.test.ts', CART_FILE];
    const ordered = evaluateComparability(baselineOrdered, currentOrdered);
    expect(stateOf(ordered, 'scope')).toMatchObject({ state: 'compatible', code: 'SCOPE_COMPATIBLE' });

    const expandedSource = build(minimalReport({ test_type: { value: 'UNIT', source: 'INFERRED' } }));
    expandedSource.scope.files = [CART_FILE, 'tests/unit/extra.test.ts'];
    const expanded = evaluateComparability(baseline, expandedSource);
    expect(stateOf(expanded, 'scope')).toMatchObject({ state: 'compatible', code: 'SCOPE_EXPANDED' });
    expect(stateOf(expanded, 'scope')?.details).toEqual(
      expect.arrayContaining([
        expect.stringContaining('scope.test_type.source: EXPLICIT -> INFERRED'),
        expect.stringContaining('added: tests/unit/extra.test.ts'),
      ]),
    );
  });

  it('format_schema: format-version mismatch takes precedence over schema mismatch', () => {
    const baseline = build(minimalReport());
    const bothWrong = clone(build(minimalReport({ schemaVersion: '0.5' })));
    (bothWrong as { baselineFormatVersion: number }).baselineFormatVersion = 2;
    const result = evaluateComparability(baseline, bothWrong);
    expect(stateOf(result, 'format_schema')).toMatchObject({
      state: 'incompatible',
      code: 'BASELINE_FORMAT_VERSION_MISMATCH',
    });
    expect(result.blockingReasons).toEqual(['BASELINE_FORMAT_VERSION_MISMATCH']);
  });

  it('rule_set: removed rules surfaced, reordered rules compatible, per-finding rule_version drift detected', () => {
    const baseline = build(minimalReport());
    const withExtraRule = build(minimalReport(), {
      selectedRules: [...DEFAULT_RULES, { id: 'CT-INT-002', version: '1.0', status: 'active' }],
    });
    const removed = evaluateComparability(withExtraRule, baseline);
    expect(stateOf(removed, 'rule_set')).toMatchObject({ state: 'unknown', code: 'RULE_SET_CHANGED' });
    expect(removed.context.ruleChanges.removed).toEqual(['CT-INT-002']);
    expect(stateOf(removed, 'rule_set')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('rule removed: CT-INT-002')]),
    );

    const reorderedBaseline = clone(baseline);
    const reorderedCurrent = clone(baseline);
    reorderedBaseline.rules = [
      { id: 'CT-INT-002', version: '1.0', status: 'active' },
      { id: 'CT-INT-001', version: '1.0', status: 'active' },
    ];
    reorderedCurrent.rules = [
      { id: 'CT-INT-001', version: '1.0', status: 'active' },
      { id: 'CT-INT-002', version: '1.0', status: 'active' },
    ];
    expect(stateOf(evaluateComparability(reorderedBaseline, reorderedCurrent), 'rule_set')).toMatchObject({
      state: 'compatible',
      code: 'RULE_SET_COMPATIBLE',
    });

    // rules[] identical (selectedRules both 1.0) but the current finding carries rule_version 2.0.
    const drifted = build(minimalReport({ ruleResults: [reportFinding({ ruleVersion: '2.0' })] }));
    const driftResult = evaluateComparability(baseline, drifted);
    expect(stateOf(driftResult, 'rule_set')).toMatchObject({ state: 'unknown', code: 'RULE_SET_CHANGED' });
    expect(driftResult.context.ruleChanges.versionChanged).toEqual([]);
    expect(stateOf(driftResult, 'rule_set')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('finding rule version changed: CT-INT-001 1.0 -> 2.0')]),
    );
  });

  it('adapter_capabilities: collector order/duplicates normalize; added/removed capabilities surface ABSENT', () => {
    const baseline = build(minimalReport());
    const baselineCollectors = clone(baseline);
    baselineCollectors.adapters[0].collectors = ['0.2.0', '0.1.0', '0.1.0'];
    const currentCollectors = clone(baseline);
    currentCollectors.adapters[0].collectors = ['0.1.0', '0.2.0'];
    expect(stateOf(evaluateComparability(baselineCollectors, currentCollectors), 'adapter_capabilities')).toMatchObject(
      {
        state: 'compatible',
        code: 'ADAPTER_CAPABILITIES_COMPATIBLE',
      },
    );

    const removedCapability = clone(baseline);
    delete removedCapability.scope.capabilities.runtime_execution;
    const removed = evaluateComparability(baseline, removedCapability);
    expect(stateOf(removed, 'adapter_capabilities')).toMatchObject({
      state: 'unknown',
      code: 'ADAPTER_CAPABILITIES_CHANGED',
    });
    expect(removed.context.capabilityChanges).toEqual([
      { capability: 'runtime_execution', before: 'UNAVAILABLE', after: 'ABSENT' },
    ]);
    expect(stateOf(removed, 'adapter_capabilities')?.details).toEqual(
      expect.arrayContaining([
        expect.stringContaining('capability runtime_execution downgraded: UNAVAILABLE -> ABSENT'),
      ]),
    );

    const addedCapability = clone(baseline);
    addedCapability.scope.capabilities.extra_capability = 'AVAILABLE';
    const added = evaluateComparability(baseline, addedCapability);
    expect(stateOf(added, 'adapter_capabilities')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('capability extra_capability upgraded: ABSENT -> AVAILABLE')]),
    );
  });

  it('configuration: missing summary surfaces tracked key changes; key order is normalized', () => {
    const baseline = build(minimalReport());
    const missingSummary = clone(baseline);
    delete missingSummary.config.summary;
    const absent = evaluateComparability(missingSummary, baseline);
    expect(absent.status).toBe('COMPARABLE');
    expect(absent.context.configSummaryChanges).toEqual(
      expect.arrayContaining([expect.stringContaining('config.summary.rules')]),
    );

    const reorderedSummary = clone(baseline);
    reorderedSummary.config.summary = {
      adapter: 'typescript-jest-adapter',
      type: 'UNIT',
      rules: ['CT-INT-001'],
    };
    const ordered = evaluateComparability(reorderedSummary, baseline);
    expect(ordered.context.configSummaryChanges).toEqual([]);
  });

  it('test_identity: current-side malformed identity is incompatible; ambiguous/fallback identities are surfaced', () => {
    const baseline = build(minimalReport());
    const malformedCurrent = clone(baseline);
    delete malformedCurrent.findings[0].finding_identity.finding_id;
    const malformedResult = evaluateComparability(baseline, malformedCurrent);
    expect(stateOf(malformedResult, 'test_identity')).toMatchObject({
      state: 'incompatible',
      code: 'TEST_IDENTITY_MALFORMED',
    });
    expect(stateOf(malformedResult, 'test_identity')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('current: resolved identity without finding_id')]),
    );

    const ambiguous = build(minimalReport({ ruleResults: [reportFinding({ identityStatus: 'ambiguous' })] }));
    const ambiguousResult = evaluateComparability(baseline, ambiguous);
    expect(stateOf(ambiguousResult, 'test_identity')).toMatchObject({
      state: 'compatible',
      code: 'TEST_IDENTITY_COMPARABLE',
    });
    expect(stateOf(ambiguousResult, 'test_identity')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('current: resolved=0, ambiguous=1, fallback=0')]),
    );

    const fallback = clone(baseline);
    fallback.findings[0].finding_identity.basis = 'fallback';
    const fallbackResult = evaluateComparability(baseline, fallback);
    expect(stateOf(fallbackResult, 'test_identity')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('current: resolved=1, ambiguous=0, fallback=1')]),
    );
  });

  it('completeness: baseline INCOMPLETE is unknown; both NOT_APPLICABLE compatible; limitation counts surfaced', () => {
    const baseline = build(minimalReport());
    const incompleteBaseline = build(minimalReport({ completeness: 'INCOMPLETE' }));
    const incomplete = evaluateComparability(incompleteBaseline, baseline);
    expect(stateOf(incomplete, 'completeness')).toMatchObject({
      state: 'unknown',
      code: 'ANALYSIS_INCOMPLETE',
    });
    expect(incomplete.status).toBe('PARTIAL');

    const notApplicable = build(minimalReport({ completeness: 'NOT_APPLICABLE' }));
    expect(stateOf(evaluateComparability(notApplicable, notApplicable), 'completeness')).toMatchObject({
      state: 'compatible',
      code: 'ANALYSIS_COMPLETE',
    });

    const withLimitation = clone(baseline);
    withLimitation.limitations = [{ kind: 'missing', detail: 'collector skipped' }];
    const limited = evaluateComparability(withLimitation, baseline);
    expect(stateOf(limited, 'completeness')?.details).toEqual(
      expect.arrayContaining([expect.stringContaining('baseline limitations: 1')]),
    );
  });

  it('result is deterministic, does not mutate inputs, and sorts detail lists', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport({ completeness: 'INCOMPLETE' }));
    current.repository.id = 'example/other';
    current.scope.files = ['tests/unit/z.test.ts', 'tests/unit/a.test.ts'];
    const baselineBefore = JSON.stringify(baseline);
    const currentBefore = JSON.stringify(current);

    const first = evaluateComparability(baseline, current);
    const second = evaluateComparability(baseline, current);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(baseline)).toBe(baselineBefore);
    expect(JSON.stringify(current)).toBe(currentBefore);
    for (const entry of first.inputs) {
      expect(entry.details).toEqual([...entry.details].sort());
    }
  });

  it('NOT_COMPARABLE path yields one not_comparable entry per incompatible input and no finding delta', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport({ schemaVersion: '0.5', completeness: 'INCOMPLETE' }));
    current.repository.id = 'example/other';
    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('NOT_COMPARABLE');
    expect(result.entries.map((entry) => entry.category)).toEqual(['not_comparable', 'not_comparable']);
    expect(result.entries.map((entry) => entry.reasonCode)).toEqual([
      'REPOSITORY_IDENTITY_MISMATCH',
      'SCHEMA_VERSION_MISMATCH',
    ]);
    expect(result.counts.not_comparable).toBe(2);
    expect(result.counts.persistent + result.counts.new + result.counts.resolved).toBe(0);
    expect(result.comparability.partialReasons).toEqual(['ANALYSIS_INCOMPLETE']);
  });
});
