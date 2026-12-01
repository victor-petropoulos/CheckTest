import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';

import { parseCoverageReport, applyCoverageReport } from '../src/providers/coverage';
import { Availability } from '../src/core/evidence';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../src/core/analysis';

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-ea1-fixtures');

function tmpFile(name: string, content: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

const REASON_A = 'coverage report contained no file entries';
const REASON_B = 'coverage report contained no mappable file entries';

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

describe('EA-1 report-level reason vocabulary split', () => {
  // Case 1 — istanbul (a): empty `covered` map, valid revision.
  it('istanbul (a): empty covered map -> exact (a) string', () => {
    const p = tmpFile('ea1-ist-a.json', JSON.stringify({ covered: {} }));
    const r = parseCoverageReport(p, { source_revision: 'rev1' });
    expect(r.provider).toBe('istanbul');
    expect(r.records.size).toBe(0);
    expect(r.reason).toBe(REASON_A);
  });

  // Case 2 — istanbul (b): non-empty `covered` whose entries are all non-arrays.
  // parseIstanbul SKIPS non-array entries (coverage.ts:209 `continue`), so
  // records.size===0 with non-empty source keys -> the (b) arm is reachable here.
  it('istanbul (b): non-empty covered, all entries skipped -> exact (b) string', () => {
    const p = tmpFile(
      'ea1-ist-b.json',
      JSON.stringify({ covered: { 'foreign/path.ts': { statementMap: {}, s: {} } } }),
    );
    const r = parseCoverageReport(p, { source_revision: 'rev1' });
    expect(r.provider).toBe('istanbul');
    expect(r.records.size).toBe(0);
    expect(r.reason).toBe(REASON_B);
  });

  // Case 3a — c8 (a): empty `files` map.
  it('c8 (a): empty files map -> exact (a) string', () => {
    const p = tmpFile('ea1-c8-a.json', JSON.stringify({ files: {} }));
    const r = parseCoverageReport(p);
    expect(r.provider).toBe('c8');
    expect(r.records.size).toBe(0);
    expect(r.reason).toBe(REASON_A);
  });

  // Case 3b — c8 (b): FINDING. parseC8 emits a record for EVERY key
  // (coverage.ts:278 `records.set(file, record)`), so a non-empty `files` map
  // always yields records.size>0 and the (b) report-level arm is UNREACHABLE for
  // c8. The (b) distinction for c8 surfaces only at applyCoverageReport as the
  // per-subject 'no coverage data for <subject>' reason. Pinned as documented
  // behavior (asymmetry vs istanbul), NOT the (b) report string.
  it('c8 (b): non-empty files (foreign key) builds a record; report-level reason NOT set', () => {
    const p = tmpFile('ea1-c8-b.json', JSON.stringify({ files: { 'foreign.ts': { coveredLines: [1] } } }));
    const r = parseCoverageReport(p, { source_revision: 'rev1' });
    expect(r.provider).toBe('c8');
    expect(r.records.size).toBe(1);
    expect(r.records.has('foreign.ts')).toBe(true);
    expect(r.reason).toBeUndefined();
  });

  // Case 4 — vitest-shapeA (b): FINDING. parseVitestShapeA emits a record for
  // EVERY key (coverage.ts:354/362/367), so a non-empty shape-A object always
  // yields records.size>0 and the (b) report-level arm is UNREACHABLE for
  // shape-A. Pinned as documented behavior.
  it('vitest-shapeA (b): one valid entry (foreign key) builds a record; report-level reason NOT set', () => {
    const p = tmpFile(
      'ea1-shapeA-b.json',
      JSON.stringify({
        'foreign.ts': {
          path: 'foreign.ts',
          statementMap: { '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } },
          s: { '0': 1 },
        },
      }),
    );
    const r = parseCoverageReport(p, { source_revision: 'rev1' });
    expect(r.provider).toBe('vitest');
    expect(r.records.size).toBe(1);
    expect(r.records.has('foreign.ts')).toBe(true);
    expect(r.reason).toBeUndefined();
  });

  // Case 4b — reviewer F1 pin: an empty object {} is NOT vitest-shapeA
  // (isVitestShapeA, coverage.ts:290-305, requires >=1 entry with both a
  // `statementMap` object and an `s` hit map; Object.values({}) is empty ->
  // .some(...) === false). It falls through every recognized branch to the
  // final 'unsupported coverage report format' arm. Documents the dead-true-arm
  // finding as intended behavior.
  it('vitest-shapeA F1: empty object {} is NOT shapeA -> unsupported format', () => {
    const p = tmpFile('ea1-shapeA-empty.json', JSON.stringify({}));
    const r = parseCoverageReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('unsupported coverage report format');
  });

  // Case 5 — negative control: a NORMAL mapped report sets NO report-level reason.
  it('negative control: normal mapped report -> report-level reason undefined', () => {
    const p = tmpFile('ea1-neg.json', JSON.stringify({ covered: { 'a.ts': [1, 0] } }));
    const r = parseCoverageReport(p, { source_revision: 'rev1' });
    expect(r.records.size).toBe(1);
    expect(r.reason).toBeUndefined();

    const out = applyCoverageReport(analysisWith('a.ts', [1]), p);
    expect(out.evidence.line_coverage.availability).toBe(Availability.KNOWN);
    expect(out.evidence.line_coverage.reason).toBeUndefined();
  });

  // Case 6 — tier-invariance smoke: mapped target with covered lines but
  // source_revision 'unknown' + analyzed declared. Per-record reason contains
  // the freshness string (unchanged); the parse-level report.reason is NOT set
  // (split only emits when records.size === 0).
  it('tier invariance: unknown revision + analyzed -> per-record reason w/ freshness, report-level not set', () => {
    const p = tmpFile('ea1-tier.json', JSON.stringify({ covered: { 'to.ts': [1, 1] } }));
    const parsed = parseCoverageReport(p, { analyzedRevision: 'rev-new' });
    expect(parsed.records.size).toBe(1);
    expect(parsed.reason).toBeUndefined();
    expect(parsed.records.get('to.ts')!.reason).toContain('freshness cannot be established');

    // Report-level reason from parseCoverageReport stays undefined because
    // records.size > 0 (the split only emits REASON_A or REASON_B when
    // records.size === 0). The per-record reason from applyCoverageReport
    // prepends the freshness wording onto the mapping reason.
    const out = applyCoverageReport(analysisWith('from.ts', [1]), p, {
      coverageMap: { 'from.ts': 'to.ts' },
      analyzedRevision: 'rev-new',
    });
    expect(out.evidence.line_coverage.reason).toContain('freshness cannot be established');
  });
});
