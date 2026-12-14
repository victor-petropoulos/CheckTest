/**
 * §25 lcov coverage input (P1-25) — the TS provider's lcov shape parser,
 * mirroring the Python adapter (`parseCoverageReport` in
 * src/adapters/python/collector.ts: `.lcov`/`SF:` detection, `end_of_record`
 * records, `DA:<line>,<hits>` entries with hits > 0 as covered lines). Pins:
 *
 *   a. happy path: SF records parse into per-file covered line numbers
 *      (provider 'lcov', EXTERNAL, KNOWN/COMPLETE);
 *   b. measured zero vs fabricated zero: DA lines present with 0 hits is a
 *      KNOWN measured zero; missing/malformed line data is UNKNOWN /
 *      UNAVAILABLE with an explicit reason — never a zero (negative control);
 *   c. last precedence: JSON shapes win over lcov detection;
 *   d. freshness: revision mismatch -> UNKNOWN/UNAVAILABLE + the shared
 *      freshness reason (Python-adapter wording);
 *   e. unknown non-lcov text still fails closed on the unchanged JSON path.
 */

import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';

import { parseCoverageReport, applyCoverageReport } from '../../src/providers/coverage';
import { Availability, CollectionStatus, Provenance } from '../../src/core/evidence';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { evaluateRule } from '../../src/core/evaluation';
import { RuleResult } from '../../src/core/result';
import { CT_COV_001 } from '../../src/rules/ct-cov-001';

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-coverage-lcov');

function tmpFile(name: string, content: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

function analysisWith(file: string, declLines: number[] = []): AnalysisOutput {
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
    tests: declLines.map((line) => ({
      test: { id: `${file}#it@${line}`, name: `test_${line}`, line, declaration: 'it' },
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

function activeRule() {
  return { ...CT_COV_001, status: 'active' as const };
}

describe('lcov coverage input (§25 / P1-25)', () => {
  it('parses SF records into per-file covered line numbers (provider lcov, EXTERNAL, KNOWN/COMPLETE)', () => {
    const p = tmpFile(
      'ok.lcov',
      [
        'TN:',
        'SF:/abs/a.ts',
        'DA:1,1',
        'DA:2,0',
        'DA:3,1',
        'LF:3',
        'LH:2',
        'end_of_record',
        'SF:/abs/b.ts',
        'DA:4,2',
        'end_of_record',
      ].join('\n'),
    );
    const r = parseCoverageReport(p);
    expect(r.provider).toBe('lcov');
    expect(r.records.size).toBe(2);
    const a = r.records.get('/abs/a.ts')!;
    expect(a.provenance).toBe(Provenance.EXTERNAL);
    expect(a.availability).toBe(Availability.KNOWN);
    expect(a.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect(a.value).toEqual([1, 3]);
    const b = r.records.get('/abs/b.ts')!;
    expect(b.availability).toBe(Availability.KNOWN);
    expect(b.value).toEqual([4]);
  });

  it('DA lines present with 0 hits are a KNOWN measured zero, not a gap', () => {
    const p = tmpFile(
      'measured-zero.lcov',
      ['SF:/abs/z.ts', 'DA:1,0', 'DA:2,0', 'LF:2', 'LH:0', 'end_of_record'].join('\n'),
    );
    const r = parseCoverageReport(p);
    const rec = r.records.get('/abs/z.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect(rec.value).toEqual([]);
  });

  it('NEGATIVE CONTROL: malformed DA line fails closed — UNKNOWN/UNAVAILABLE, never a zero', () => {
    const p = tmpFile('bad-da.lcov', ['SF:/abs/a.ts', 'DA:1,1', 'DA:oops,2', 'end_of_record'].join('\n'));
    const r = parseCoverageReport(p);
    const rec = r.records.get('/abs/a.ts')!;
    expect(rec.availability).not.toBe(Availability.KNOWN);
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toContain('malformed lcov DA: line');
    // Joined through applyCoverageReport (exact path match) the subject stays
    // UNKNOWN too — the never-FAIL core sees no numeric value to appraise as a
    // measured zero.
    const out = applyCoverageReport(analysisWith('/abs/a.ts', [1]), p);
    expect(out.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.line_coverage.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(out.evidence.line_coverage.reason).toContain('malformed lcov DA: line');
    expect(evaluateRule(activeRule(), out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('NEGATIVE CONTROL: SF record with no DA line data fails closed — UNKNOWN/UNAVAILABLE, never a zero', () => {
    const p = tmpFile('no-da.lcov', ['SF:/abs/a.ts', 'LF:3', 'end_of_record'].join('\n'));
    const r = parseCoverageReport(p);
    const rec = r.records.get('/abs/a.ts')!;
    expect(rec.availability).not.toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toContain('lcov record carries no DA: line data');
  });

  it('NEGATIVE CONTROL: lcov-detected text without SF records fails closed at report level', () => {
    const garbage = tmpFile('garbage.lcov', 'NOT LCOV ***\n');
    const r = parseCoverageReport(garbage);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('malformed lcov report: no SF: source file records found');

    // `SF:` as a substring but never at line start: detection fires, parse finds
    // no record, fail closed — never a fabricated entry.
    const substring = tmpFile('substring.lcov', 'blah SF: not-a-record\n');
    const r2 = parseCoverageReport(substring);
    expect(r2.records.size).toBe(0);
    expect(r2.reason).toContain('malformed lcov report');

    // Joined: subject evidence is UNKNOWN with the canonical missing-data reason.
    const out = applyCoverageReport(analysisWith('s.test.ts', [1]), garbage);
    expect(out.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.line_coverage.reason).toContain('no coverage data for s.test.ts');
    expect(evaluateRule(activeRule(), out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('unknown non-lcov text still fails closed on the unchanged JSON path', () => {
    const p = tmpFile('not-lcov.txt', 'hello world\n');
    const r = parseCoverageReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('malformed coverage report JSON');
  });

  it('JSON shapes keep precedence over lcov detection (last-precedence, additive)', () => {
    // A JSON report whose key CONTAINS the substring `SF:` still parses as
    // istanbul — lcov detection only runs after JSON.parse fails.
    const p = tmpFile('precedence.json', JSON.stringify({ covered: { '/x/SF:y': [null, 1] } }));
    const r = parseCoverageReport(p);
    expect(r.provider).toBe('istanbul');
    expect(r.records.size).toBe(1);
    expect(r.records.get('/x/SF:y')!.availability).toBe(Availability.KNOWN);
  });

  it('revision mismatch -> UNKNOWN/UNAVAILABLE + shared freshness reason (Python-adapter wording)', () => {
    const p = tmpFile('mismatch.lcov', ['SF:/abs/a.ts', 'DA:1,1', 'end_of_record'].join('\n'));
    const r = parseCoverageReport(p, { source_revision: 'rev-old', analyzedRevision: 'rev-new' });
    expect(r.mismatch).toBe(true);
    const rec = r.records.get('/abs/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toBe('source revision mismatch: report rev-old != analyzed rev-new');
    expect(
      evaluateRule(
        activeRule(),
        applyCoverageReport(analysisWith('/abs/a.ts', [1]), p, {
          source_revision: 'rev-old',
          analyzedRevision: 'rev-new',
        }),
      ).finding?.result,
    ).toBe(RuleResult.INDETERMINATE);
  });

  it('lcov join policy matches the other shapes: exact path match, no basename fallback', () => {
    const p = tmpFile('join.lcov', ['SF:/abs/a.ts', 'DA:1,1', 'DA:3,1', 'end_of_record'].join('\n'));
    const hit = applyCoverageReport(analysisWith('/abs/a.ts', [1]), p);
    expect(hit.evidence.line_coverage.availability).toBe(Availability.KNOWN);
    expect(hit.evidence.line_coverage.value).toEqual([1, 3]);

    const miss = applyCoverageReport(analysisWith('/abs/other.ts', [1]), p);
    expect(miss.evidence.line_coverage.availability).toBe(Availability.UNKNOWN);
    expect(miss.evidence.line_coverage.reason).toContain('no coverage data for /abs/other.ts');
    expect(miss.evidence.line_coverage.reason).not.toContain('ambiguous basename');
  });
});
