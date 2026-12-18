/**
 * P3.6 — fixture-driven baseline migration/regression suite.
 *
 * Pins the 13 roadmap §3.8 cases against checked-in fixtures and the public
 * `src/baseline` API, independent of the P3.2–P3.5 inline suites. All fixtures
 * live in `tests/baseline/fixtures/`; no production code is touched here.
 *
 * Migration limitation: no `migrate` operation exists in src/baseline (the
 * contract says migration is a separate, explicit operation). The v0→v1 test
 * therefore pins (a) v0 rejection with no silent rewrite and (b) the explicit
 * projection/write path that a future migration command must use.
 */

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import {
  assertValidBaselineText,
  baselineFromReport,
  compareBaselines,
  COMPARISON_CATEGORIES,
  COMPARISON_CATEGORY_LABELS,
  evaluateComparability,
  renderComparisonReport,
  serializeBaseline,
  serializeComparisonReportJson,
  validateBaselineDocument,
  validateBaselineText,
  writeBaselineAtomic,
  type Baseline,
  type BaselineFinding,
  type ComparabilityInputId,
} from '../../src/baseline';
import { cleanupTmpDirs, tmpDir } from './helpers';

const FIXTURES = join(__dirname, 'fixtures');
const V1_FILE = 'baseline-v1-file-scope.json';
const V0_FILE = 'baseline-v0-legacy.json';
const V0_REPORT_FILE = 'baseline-v0-source-report.json';
const CORRUPT_FILE = 'baseline-corrupt.json';
const TIMESTAMP = '2026-12-17T12:00:00.000Z';
const FINDING_ID = 'v1|CT-INT-001|tests%2Funit%2Fcart.test.ts|jest|file|cart.test.ts|';
const FILE = 'tests/unit/cart.test.ts';

function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

function v1Baseline(name = V1_FILE): Baseline {
  return assertValidBaselineText(fixtureText(name));
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function mutate(baseline: Baseline, change: (copy: Baseline) => void): Baseline {
  const copy = clone(baseline);
  change(copy);
  return copy;
}

function withoutFindings(baseline: Baseline): Baseline {
  return mutate(baseline, (copy) => {
    copy.findings = [];
  });
}

function findEntry(result: ReturnType<typeof compareBaselines>, ruleId: string) {
  return result.entries.find((entry) => entry.ruleId === ruleId);
}

afterAll(() => cleanupTmpDirs());

describe('P3.6 — roadmap §3.8 fixture-driven regression suite', () => {
  it('§3.8-1 identical runs produce no changes', () => {
    const baseline = v1Baseline();
    const result = compareBaselines(baseline, clone(baseline));

    expect(result.status).toBe('COMPARABLE');
    expect(result.counts).toMatchObject({
      new: 0,
      resolved: 0,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 0,
      persistent: 1,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      category: 'persistent',
      findingId: FINDING_ID,
      outcomeBefore: 'FAIL',
      outcomeAfter: 'FAIL',
    });
  });

  it('§3.8-2 a new finding is identified correctly', () => {
    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      const extra = clone(copy.findings[0] as BaselineFinding);
      extra.finding_identity.finding_id = `${FINDING_ID}-second`;
      copy.findings.push(extra);
    });

    const result = compareBaselines(baseline, current);

    expect(result.counts.new).toBe(1);
    expect(result.counts.persistent).toBe(1);
    expect(result.entries.find((entry) => entry.findingId === `${FINDING_ID}-second`)).toMatchObject({
      category: 'new',
      outcomeAfter: 'FAIL',
    });
  });

  it('§3.8-3 a resolved finding is identified only under comparable conditions', () => {
    const baseline = v1Baseline();
    const comparable = compareBaselines(baseline, withoutFindings(baseline));
    expect(comparable.status).toBe('COMPARABLE');
    expect(comparable.counts.resolved).toBe(1);
    expect(findEntry(comparable, 'CT-INT-001')).toMatchObject({
      category: 'resolved',
      reasonCode: 'NO_CURRENT_MATCH',
    });

    const changedConfig = mutate(withoutFindings(baseline), (copy) => {
      copy.config.fingerprint = `sha256:${'1'.repeat(64)}`;
    });
    const blocked = compareBaselines(baseline, changedConfig);
    expect(blocked.status).toBe('PARTIAL');
    expect(blocked.counts.resolved).toBe(0);
    expect(findEntry(blocked, 'CT-INT-001')).toMatchObject({
      category: 'unmatched_ambiguous',
      reasonCode: 'RESOLUTION_BLOCKED',
    });
  });

  it('§3.8-4 a changed outcome is identified as changed with before → after', () => {
    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      copy.findings[0].outcome = 'PASS';
    });

    const entry = findEntry(compareBaselines(baseline, current), 'CT-INT-001');

    expect(entry).toMatchObject({
      category: 'changed',
      reasonCode: 'OUTCOME_CHANGED',
      outcomeBefore: 'FAIL',
      outcomeAfter: 'PASS',
    });
    expect(entry?.reason).toContain('outcome FAIL -> PASS');
  });

  it('§3.8-5 missing evidence becomes newly indeterminate, not resolved', () => {
    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      copy.findings[0].outcome = 'INDETERMINATE';
      copy.findings[0].evaluation.sufficiency = 'NOT_EVALUATED';
      copy.findings[0].evidence = [];
    });

    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    expect(result.counts.newly_indeterminate).toBe(1);
    expect(findEntry(result, 'CT-INT-001')).toMatchObject({
      category: 'newly_indeterminate',
      reasonCode: 'OUTCOME_BECAME_INDETERMINATE',
      outcomeBefore: 'FAIL',
      outcomeAfter: 'INDETERMINATE',
    });
  });

  it('§3.8-6 scope reduction does not create false resolutions', () => {
    const baseline = mutate(v1Baseline(), (copy) => {
      const extra = clone(copy.findings[0] as BaselineFinding);
      extra.finding_identity.finding_id = `${FINDING_ID}-removed`;
      copy.findings.push(extra);
      copy.scope.files.push('tests/unit/other.test.ts');
      copy.findings[1].finding_identity.subject.file = 'tests/unit/other.test.ts';
      copy.findings[1].evidence[0].evidence_id = 'tests/unit/other.test.ts#file@0:0:assertion_count';
    });
    const current = mutate(baseline, (copy) => {
      copy.scope.files = [FILE];
      copy.findings = copy.findings.filter((finding) => finding.finding_identity.subject.file === FILE);
    });

    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.counts.resolved).toBe(0);
    expect(result.comparability.partialReasons).toContain('SCOPE_REDUCED');
    expect(findEntry(result, 'CT-INT-001')).toMatchObject({ category: 'persistent' });
    const removed = result.entries.find((entry) => entry.findingId === `${FINDING_ID}-removed`);
    expect(removed).toMatchObject({ category: 'no_longer_applicable', reasonCode: 'SCOPE_EXCLUDED' });
  });

  it('§3.8-7 rule-version changes are surfaced and block silent resolution', () => {
    const baseline = v1Baseline();
    const current = mutate(withoutFindings(baseline), (copy) => {
      copy.rules[0].version = '1.1';
    });

    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.comparability.partialReasons).toContain('RULE_SET_CHANGED');
    expect(result.comparability.context.ruleChanges.versionChanged).toEqual([
      { ruleId: 'CT-INT-001', before: '1.0', after: '1.1' },
    ]);
    expect(result.counts.resolved).toBe(0);
    expect(findEntry(result, 'CT-INT-001')).toMatchObject({
      category: 'unmatched_ambiguous',
      reasonCode: 'RULE_VERSION_CHANGED',
      ruleVersionBefore: '1.0',
      ruleVersionAfter: '1.1',
    });
  });

  it('§3.8-8 configuration changes are surfaced and block silent resolution', () => {
    const baseline = v1Baseline();
    const current = mutate(withoutFindings(baseline), (copy) => {
      copy.config.fingerprint = `sha256:${'2'.repeat(64)}`;
      copy.config.summary = { rules: ['CT-INT-001'], flags: { per_test_run: true } };
    });

    const result = compareBaselines(baseline, current);

    expect(result.status).toBe('PARTIAL');
    expect(result.comparability.partialReasons).toContain('CONFIGURATION_CHANGED');
    expect(result.comparability.context.configChanged).toBe(true);
    expect(result.comparability.context.configSummaryChanges).toEqual(
      expect.arrayContaining([expect.stringContaining('config.summary.flags')]),
    );
    expect(result.counts.resolved).toBe(0);
    expect(findEntry(result, 'CT-INT-001')).toMatchObject({
      category: 'unmatched_ambiguous',
      reasonCode: 'RESOLUTION_BLOCKED',
    });
  });

  it('§3.8-9 an ambiguous identity is not forced into a match', () => {
    const baseline = mutate(v1Baseline(), (copy) => {
      const identity = copy.findings[0].finding_identity;
      identity.status = 'ambiguous';
      delete identity.finding_id;
    });
    const current = v1Baseline();

    const result = compareBaselines(baseline, current);

    expect(result.counts.persistent).toBe(0);
    expect(result.counts.new).toBe(1);
    const unmatched = result.entries.find((entry) => entry.category === 'unmatched_ambiguous');
    expect(unmatched).toMatchObject({ identityStatus: 'ambiguous', reasonCode: 'AMBIGUOUS_IDENTITY' });
    expect(result.entries.find((entry) => entry.category === 'new')).toMatchObject({ findingId: FINDING_ID });
  });

  it('§3.8-10 deleted or renamed tests are handled explicitly, never resolved', () => {
    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      copy.findings[0].finding_identity.finding_id = `${FINDING_ID}-renamed`;
    });

    const result = compareBaselines(baseline, current);

    expect(result.counts.resolved).toBe(0);
    expect(result.counts.new).toBe(1);
    const unmatched = result.entries.find((entry) => entry.category === 'unmatched_ambiguous');
    expect(unmatched).toMatchObject({ findingId: FINDING_ID, reasonCode: 'CANDIDATE_RENAME' });

    const deleted = compareBaselines(baseline, withoutFindings(baseline));
    expect(deleted.counts.resolved).toBe(1); // file-scoped finding: comparable deletion is a real resolution
    const declaration = mutate(v1Baseline(), (copy) => {
      copy.findings[0].finding_identity.subject.name = 'adds item';
    });
    const declarationResult = compareBaselines(declaration, withoutFindings(declaration));
    expect(declarationResult.counts.resolved).toBe(0);
    expect(findEntry(declarationResult, 'CT-INT-001')).toMatchObject({
      category: 'unmatched_ambiguous',
      reasonCode: 'DECLARATION_MISSING',
    });
  });

  it('§3.8-11 invalid or corrupted baseline is rejected without overwrite', () => {
    const validText = fixtureText(V1_FILE);
    const corruptText = fixtureText(CORRUPT_FILE);
    const target = join(tmpDir('ct-p36-'), 'baseline.json');

    expect(validateBaselineText(corruptText)).toEqual(
      expect.arrayContaining([expect.stringContaining('malformed JSON')]),
    );
    expect(() => writeBaselineAtomic(target, corruptText, 'exclusive')).toThrow(/invalid baseline/);

    writeBaselineAtomic(target, validText, 'exclusive');
    const before = readFileSync(target, 'utf8');
    expect(() => writeBaselineAtomic(target, corruptText, 'replace')).toThrow(/invalid baseline/);
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(() => writeBaselineAtomic(target, validText, 'exclusive')).toThrow(/already exists/);
  });

  it('§3.8-12 v0 baseline is rejected; explicit projection produces a valid comparable v1 baseline', () => {
    const legacyText = fixtureText(V0_FILE);
    expect(validateBaselineText(legacyText)).toEqual(
      expect.arrayContaining([expect.stringContaining('baselineFormatVersion')]),
    );
    expect(() => assertValidBaselineText(legacyText)).toThrow(/baselineFormatVersion/);

    // Explicit migration path: legacy report content → public projection → validated v1 write.
    const sourceReport = JSON.parse(fixtureText(V0_REPORT_FILE)) as Record<string, unknown>;
    const migrated = baselineFromReport(sourceReport, {
      checktestVersion: '2.8.0',
      timestamp: TIMESTAMP,
      selectedRules: [{ id: 'CT-INT-001', version: '1.0', status: 'active' }],
      adapterVersion: '0.1.0',
    });
    expect(migrated.baselineFormatVersion).toBe(1);
    expect(validateBaselineDocument(migrated)).toEqual([]);
    expect(migrated).toEqual(v1Baseline());
    expect(serializeBaseline(migrated)).toBe(fixtureText(V1_FILE));

    const target = join(tmpDir('ct-p36-migrate-'), 'migrated.json');
    writeBaselineAtomic(target, serializeBaseline(migrated), 'exclusive');
    const written = assertValidBaselineText(readFileSync(target, 'utf8'));
    const result = compareBaselines(v1Baseline(), written);
    expect(result.status).toBe('COMPARABLE');
    expect(result.counts.persistent).toBe(1);
    expect(result.counts.resolved).toBe(0);
  });

  it('§3.8-13 comparison output is deterministic', () => {
    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      copy.findings[0].outcome = 'INDETERMINATE';
    });
    const input = { baselinePath: '.checktest/baseline.json', baseline, current };
    const first = compareBaselines(baseline, current);
    const second = compareBaselines(clone(baseline), clone(current));

    expect(second).toEqual(first);
    expect(serializeComparisonReportJson({ ...input, result: first })).toBe(
      serializeComparisonReportJson({ ...input, result: second }),
    );
    expect(renderComparisonReport({ ...input, result: first })).toBe(
      renderComparisonReport({ ...input, result: second }),
    );
    expect(serializeBaseline(baseline)).toBe(fixtureText(V1_FILE));
  });

  it('pins all nine comparison categories and their labels', () => {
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
    for (const category of COMPARISON_CATEGORIES) {
      expect(COMPARISON_CATEGORY_LABELS[category]).toEqual(expect.any(String));
    }

    const baseline = v1Baseline();
    const current = mutate(baseline, (copy) => {
      copy.repository.id = 'example/other-service';
    });
    const result = compareBaselines(baseline, current);
    expect(result.status).toBe('NOT_COMPARABLE');
    expect(result.counts.not_comparable).toBeGreaterThan(0);
    expect(result.entries.every((entry) => entry.category === 'not_comparable')).toBe(true);
  });

  it('pins all eight comparability inputs from the fixture baseline', () => {
    const baseline = v1Baseline();
    const current = clone(baseline);
    const comparability = evaluateComparability(baseline, current);
    const expectedIds: ComparabilityInputId[] = [
      'repository_identity',
      'scope',
      'format_schema',
      'rule_set',
      'adapter_capabilities',
      'configuration',
      'test_identity',
      'completeness',
    ];
    expect(comparability.status).toBe('COMPARABLE');
    expect(comparability.inputs.map((entry) => entry.input)).toEqual(expectedIds);
    expect(comparability.inputs.every((entry) => entry.state === 'compatible')).toBe(true);

    const cases: Array<{
      input: ComparabilityInputId;
      change: (copy: Baseline) => void;
      state: 'compatible' | 'incompatible' | 'unknown';
      code: string;
    }> = [
      {
        input: 'repository_identity',
        change: (copy) => {
          copy.repository.id = 'example/other-service';
        },
        state: 'incompatible',
        code: 'REPOSITORY_IDENTITY_MISMATCH',
      },
      {
        input: 'scope',
        change: (copy) => {
          copy.scope.files = [];
        },
        state: 'unknown',
        code: 'SCOPE_REDUCED',
      },
      {
        input: 'format_schema',
        change: (copy) => {
          copy.baselineFormatVersion = 2 as Baseline['baselineFormatVersion'];
        },
        state: 'incompatible',
        code: 'BASELINE_FORMAT_VERSION_MISMATCH',
      },
      {
        input: 'rule_set',
        change: (copy) => {
          copy.rules[0].version = '1.1';
        },
        state: 'unknown',
        code: 'RULE_SET_CHANGED',
      },
      {
        input: 'adapter_capabilities',
        change: (copy) => {
          copy.adapters[0].version = '0.2.0';
        },
        state: 'unknown',
        code: 'ADAPTER_CAPABILITIES_CHANGED',
      },
      {
        input: 'configuration',
        change: (copy) => {
          copy.config.fingerprint = `sha256:${'3'.repeat(64)}`;
        },
        state: 'unknown',
        code: 'CONFIGURATION_CHANGED',
      },
      {
        input: 'test_identity',
        change: (copy) => {
          const identity = copy.findings[0].finding_identity;
          identity.status = 'ambiguous';
        },
        state: 'incompatible',
        code: 'TEST_IDENTITY_MALFORMED',
      },
      {
        input: 'completeness',
        change: (copy) => {
          copy.completeness = 'INCOMPLETE';
        },
        state: 'unknown',
        code: 'ANALYSIS_INCOMPLETE',
      },
    ];

    for (const testCase of cases) {
      const mutated = mutate(baseline, testCase.change);
      const result = evaluateComparability(baseline, mutated);
      const actual = result.inputs.find((entry) => entry.input === testCase.input);
      expect(actual).toMatchObject({ state: testCase.state, code: testCase.code });
    }
  });
});
