/**
 * P5.5 — external report ingestion validation (roadmap §5.7, §5.9).
 *
 * Versioned fixtures per supported report shape live in
 * tests/providers/fixtures/external-reports/. Negative controls pin the
 * integrity spine: malformed required fields are rejected, unknown optional
 * fields are safe, unknown shapes degrade to explicit UNKNOWN/INDETERMINATE
 * (never a reassuring PASS), ambiguous matches stay ambiguous, and report
 * version support is explicit (no superficial-similarity acceptance).
 */

import { join } from 'path';
import { mkdirSync, writeFileSync } from 'fs';

import {
  applyCoverageReport,
  parseCoverageReport,
  toCoverageMappings,
  CoverageReportOptions,
} from '../../src/providers/coverage';
import { applyMutationReport, parseMutationReport } from '../../src/providers/mutation';
import { applyJestReport, JEST_FLAKY_SIGNAL } from '../../src/providers/jest';
import { Availability, CollectionStatus } from '../../src/core/evidence';
import { evaluateRule } from '../../src/core/evaluation';
import { RuleResult } from '../../src/core/result';
import { CT_COV_001 } from '../../src/rules/ct-cov-001';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-external-report-ingestion');
const FIXTURES = join(__dirname, 'fixtures', 'external-reports');

function fixture(name: string): string {
  return join(FIXTURES, name);
}

function tmpFile(name: string, content: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

function analysisWith(
  file: string,
  decls: Array<{ name: string; line: number; declaration?: string }> = [{ name: 'test_1', line: 1 }],
): AnalysisOutput {
  return {
    subject: {
      id: `${file}#file`,
      name: file,
      file,
      language: 'typescript',
      framework: 'jest',
      type: TestType.UNIT,
    },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: {},
    capabilities: { typescript: CapabilityStatus.AVAILABLE },
    tests: decls.map((d) => ({
      test: {
        id: `${file}#${d.declaration ?? 'it'}@${d.line}:0`,
        name: d.name,
        line: d.line,
        declaration: d.declaration ?? 'it',
      },
      analysis: {
        status: AnalysisStatus.SUCCESS,
        completeness: Completeness.COMPLETE,
        scope: 'test-body',
        test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
      },
      evidence: {},
      declaration_gap: null,
    })),
  };
}

function activeCovRule() {
  return { ...CT_COV_001, status: 'active' as const };
}

describe('external report ingestion — coverage versioned fixtures', () => {
  it('istanbul covered-map v1 fixture parses (unknown optional fields ignored)', () => {
    const r = parseCoverageReport(fixture('coverage-istanbul-v1.json'));
    expect(r.provider).toBe('istanbul');
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    // Istanbul null entries (non-statement lines) mark collection PARTIAL.
    expect(rec.coverage.status).toBe(CollectionStatus.PARTIAL);
    expect(rec.value).toEqual([null, 1, 0, 1]);
  });

  it('c8 coveredLines v1 fixture parses (unknown optional fields ignored)', () => {
    const r = parseCoverageReport(fixture('coverage-c8-v1.json'));
    expect(r.provider).toBe('c8');
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect(rec.value).toEqual([1, 4]);
  });

  it('vitest shape-A v1 fixture parses (unknown optional fields ignored)', () => {
    const r = parseCoverageReport(fixture('coverage-vitest-shape-a-v1.json'));
    expect(r.provider).toBe('vitest');
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect(rec.value).toEqual([2]);
  });

  it('lcov v1 fixture parses (FN/BRDA optional records ignored)', () => {
    const r = parseCoverageReport(fixture('coverage-lcov-v1.lcov'));
    expect(r.provider).toBe('lcov');
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect(rec.value).toEqual([1]);
  });

  it('NEGATIVE: array-valued `covered` is not inferred as an Istanbul report', () => {
    const p = tmpFile('array-covered.json', JSON.stringify({ covered: [[1, 1]] }));
    const r = parseCoverageReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('unsupported coverage report format');
  });

  it('NEGATIVE: array-valued `files` is not inferred as a c8 report', () => {
    const p = tmpFile('array-files.json', JSON.stringify({ files: [{ coveredLines: [1] }] }));
    const r = parseCoverageReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('unsupported coverage report format');
  });

  it('NEGATIVE: top-level array is not inferred as a Vitest shape-A report', () => {
    const p = tmpFile(
      'array-root.json',
      JSON.stringify([{ statementMap: { '0': { start: { line: 1 } } }, s: { '0': 1 } }]),
    );
    const r = parseCoverageReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('unsupported coverage report format');
  });

  it('NEGATIVE: istanbul lines array with a non-numeric element fails closed UNKNOWN/INDETERMINATE', () => {
    const p = tmpFile('istanbul-bad-elem.json', JSON.stringify({ covered: { '/virtual/a.ts': [1, 'x'] } }));
    const r = parseCoverageReport(p);
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toContain('missing or invalid coverage lines array');
    const out = applyCoverageReport(analysisWith('/virtual/a.ts'), p);
    expect(out.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(evaluateRule(activeCovRule(), out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('NEGATIVE: c8 coveredLines containing non-numbers fails closed UNKNOWN/INDETERMINATE', () => {
    const p = tmpFile('c8-bad-elem.json', JSON.stringify({ files: { '/virtual/a.ts': { coveredLines: ['1', '2'] } } }));
    const r = parseCoverageReport(p);
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toBe('missing or invalid coveredLines array');
    const out = applyCoverageReport(analysisWith('/virtual/a.ts'), p);
    expect(out.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(evaluateRule(activeCovRule(), out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('revision mismatch degrades a versioned fixture to UNKNOWN (never a stale KNOWN)', () => {
    const opts: CoverageReportOptions = { source_revision: 'rev-old', analyzedRevision: 'rev-new' };
    const r = parseCoverageReport(fixture('coverage-istanbul-v1.json'), opts);
    expect(r.mismatch).toBe(true);
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toContain('mismatch');
  });

  it('ambiguous basename match stays ambiguous on the versioned fixture', () => {
    const p = tmpFile('ambiguous-basename.json', JSON.stringify({ covered: { '/one/a.ts': [1], '/two/a.ts': [1] } }));
    const out = applyCoverageReport(analysisWith('a.ts'), p);
    expect(out.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.line_coverage.reason).toContain('ambiguous basename match');
  });

  it('malformed coverage-map entries are ignored safely; valid entries survive', () => {
    const mappings = toCoverageMappings([
      42,
      null,
      { from: 'a', to: 1 },
      'no-equals-sign',
      { from: 'x', to: 'y' },
    ] as unknown);
    expect(mappings).toEqual([{ from: 'x', to: 'y' }]);
  });
});

describe('external report ingestion — mutation versioned fixtures', () => {
  it('Stryker schema v1 fixture parses to a KNOWN score (unknown optional fields safe)', () => {
    const r = parseMutationReport(fixture('stryker-schema-v1.json'));
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect((rec.value as { score: number }).score).toBe(0.5);
  });

  it('Stryker schema v2 fixture parses to a KNOWN score (unknown optional fields safe)', () => {
    const r = parseMutationReport(fixture('stryker-schema-v2.json'));
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect((rec.value as { score: number }).score).toBe(0.5);
  });

  it('NEGATIVE: array-valued `files` is rejected as malformed (not parsed as file entries)', () => {
    const p = tmpFile('mut-array-files.json', JSON.stringify({ schemaVersion: '2', files: [] }));
    const r = parseMutationReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toBe('malformed mutation report: missing or invalid files object');
    const out = applyMutationReport(analysisWith('/virtual/a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.mutation_score.value).toBeUndefined();
  });

  it('NEGATIVE: top-level array is rejected as malformed root, not a schema version error', () => {
    const p = tmpFile('mut-array-root.json', JSON.stringify([]));
    const r = parseMutationReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toBe('malformed mutation report: root is not an object');
    const out = applyMutationReport(analysisWith('/virtual/a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
  });

  it('NEGATIVE: file entry with missing or non-array mutants is rejected UNKNOWN with explicit reason', () => {
    const missing = tmpFile(
      'mut-missing-mutants.json',
      JSON.stringify({ schemaVersion: '2', files: { '/virtual/a.ts': { language: 'typescript' } } }),
    );
    const nonArray = tmpFile(
      'mut-nonarray-mutants.json',
      JSON.stringify({ schemaVersion: '2', files: { '/virtual/a.ts': { mutants: 'nope' } } }),
    );
    for (const p of [missing, nonArray]) {
      const rec = parseMutationReport(p).records.get('/virtual/a.ts')!;
      expect(rec.availability).toBe(Availability.UNKNOWN);
      expect(rec.value).toBeUndefined();
      expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
      expect(rec.reason).toContain('missing or invalid mutants array');
    }
  });

  it('NEGATIVE: untested schema versions are unsupported (no superficial version acceptance)', () => {
    for (const version of ['2.1', '1.5', '3']) {
      const p = tmpFile(
        `mut-schema-${version}.json`,
        JSON.stringify({
          schemaVersion: version,
          files: { '/virtual/a.ts': { mutants: [{ id: '0', status: 'Killed' }] } },
        }),
      );
      const r = parseMutationReport(p);
      expect(r.records.size).toBe(0);
      expect(r.reason).toContain(`unsupported mutation report schema version: ${version}`);
    }
  });

  it('revision mismatch degrades a versioned fixture to UNKNOWN (never a stale score)', () => {
    const r = parseMutationReport(fixture('stryker-schema-v2.json'), {
      mutationSourceRevision: 'rev-old',
      analyzedRevision: 'rev-new',
    });
    expect(r.mismatch).toBe(true);
    const rec = r.records.get('/virtual/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('does not match analyzed revision');
  });

  it('duplicate basenames stay unmatched (exact-match only, no wrong-file pick)', () => {
    const p = tmpFile(
      'mut-dup-basename.json',
      JSON.stringify({
        schemaVersion: '2',
        files: {
          '/one/a.ts': { mutants: [{ id: '0', status: 'Killed' }] },
          '/two/a.ts': { mutants: [{ id: '0', status: 'Survived' }] },
        },
      }),
    );
    const out = applyMutationReport(analysisWith('a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.mutation_score.value).toBeUndefined();
    expect(out.evidence.mutation_score.reason).toContain('no mutation data for a.ts');
  });
});

describe('external report ingestion — jest external --json (advisory, ADR-049)', () => {
  it('jest 29.7.0 fixture derives KNOWN flaky signal (unknown optional fields ignored)', () => {
    const out = applyJestReport(
      analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2 }]),
      fixture('jest-json-29.7.0.json'),
    );
    const rec = out.tests![0].evidence[JEST_FLAKY_SIGNAL];
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.value).toBe(true);
  });

  it('matching revision keeps KNOWN; mismatched revision degrades to UNKNOWN', () => {
    const base = analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2 }]);
    const matched = applyJestReport(base, fixture('jest-json-29.7.0.json'), {
      sourceRevision: 'rev1',
      analyzedRevision: 'rev1',
    });
    expect(matched.tests![0].evidence[JEST_FLAKY_SIGNAL].availability).toBe(Availability.KNOWN);
    const mismatched = applyJestReport(base, fixture('jest-json-29.7.0.json'), {
      sourceRevision: 'rev1',
      analyzedRevision: 'rev2',
    });
    const rec = mismatched.tests![0].evidence[JEST_FLAKY_SIGNAL];
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('mismatch');
  });

  it('NEGATIVE: non-integer invocations is a malformed field → INDETERMINATE, never a derived signal', () => {
    const p = tmpFile(
      'jest-fractional-invocations.json',
      JSON.stringify({
        testResults: [
          {
            name: 'jest-sample.test.ts',
            assertionResults: [
              { title: 'adds two numbers', status: 'passed', invocations: 2.5, location: { line: 2 } },
            ],
          },
        ],
      }),
    );
    const out = applyJestReport(analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2 }]), p);
    const rec = out.tests![0].evidence[JEST_FLAKY_SIGNAL];
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('NEGATIVE: string invocations is a malformed field → INDETERMINATE', () => {
    const p = tmpFile(
      'jest-string-invocations.json',
      JSON.stringify({
        testResults: [
          {
            name: 'jest-sample.test.ts',
            assertionResults: [{ title: 'adds two numbers', status: 'passed', invocations: '2' }],
          },
        ],
      }),
    );
    const out = applyJestReport(analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2 }]), p);
    const rec = out.tests![0].evidence[JEST_FLAKY_SIGNAL];
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('unknown report shape (changed field names) fabricates no signal and leaves analysis status untouched', () => {
    const p = tmpFile(
      'jest-changed-shape.json',
      JSON.stringify({
        results: [
          {
            file: 'jest-sample.test.ts',
            assertions: [{ title: 'adds two numbers', status: 'passed', invocations: 2 }],
          },
        ],
      }),
    );
    const out = applyJestReport(analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2 }]), p);
    expect(out.tests![0].evidence[JEST_FLAKY_SIGNAL]).toBeUndefined();
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
  });

  it('ambiguous test identity (duplicate titles / duplicate rows / it.each) stays INDETERMINATE', () => {
    const duplicateDecls = applyJestReport(
      analysisWith('jest-sample.test.ts', [
        { name: 'adds two numbers', line: 2 },
        { name: 'adds two numbers', line: 5 },
      ]),
      fixture('jest-json-29.7.0.json'),
    );
    for (const scope of duplicateDecls.tests!) {
      expect(scope.evidence[JEST_FLAKY_SIGNAL].value).toBe(RuleResult.INDETERMINATE);
      expect(scope.evidence[JEST_FLAKY_SIGNAL].availability).toBe(Availability.UNKNOWN);
    }
    const each = applyJestReport(
      analysisWith('jest-sample.test.ts', [{ name: 'adds two numbers', line: 2, declaration: 'it.each' }]),
      fixture('jest-json-29.7.0.json'),
    );
    expect(each.tests![0].evidence[JEST_FLAKY_SIGNAL].value).toBe(RuleResult.INDETERMINATE);
  });
});
