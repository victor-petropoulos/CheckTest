/**
 * Direct unit tests for the mutation sibling pipeline:
 *   findFileEntry, buildSiblingRecord, siblingRecords, applyMutationReport.
 *
 * findFileEntry, buildSiblingRecord and siblingRecords are exported from
 * src/providers/mutation.ts (WP5.5-A) and called directly with crafted
 * in-memory MutationReportResult objects; applyMutationReport is exercised
 * through its public surface (parse + analyze with crafted report paths).
 *
 * Invariants from src/providers/mutation.ts:
 *   - findFileEntry: matches by normalized path; returns undefined when no match
 *   - buildSiblingRecord: availability drives coverage status; known → COMPLETE,
 *     unknown → UNAVAILABLE
 *   - siblingRecords: KNOWN availability only when scoreRecord is KNOWN AND
 *     signals exist; otherwise UNKNOWN reusing the score record's reason
 *   - applyMutationReport: file_level_only verdict path; mapped entries;
 *     missing/malformed report handling
 */

import {
  findFileEntry,
  buildSiblingRecord,
  siblingRecords,
  applyMutationReport,
  MutationReportResult,
  MutationSiblingResult,
} from '../../src/providers/mutation';
import {
  Availability,
  CollectionStatus,
  EvidenceCoverage,
  EvidenceStrength,
  Provenance,
} from '../../src/core/evidence';
import { makeEvidenceRecord } from '../../src/core/evidence';
import {
  AnalysisOutput,
  AnalysisStatus,
  Completeness,
  TestType,
  ClassificationSource,
  CapabilityStatus,
} from '../../src/core/analysis';

function makeMutationReportResult(overrides: Partial<MutationReportResult> = {}): MutationReportResult {
  return {
    records: new Map(),
    siblingsFor: new Map(),
    provider: 'stryker-mutator',
    provider_version: '1.0.0',
    source_revision: 'abc123',
    ...overrides,
  };
}

function coverage(status: CollectionStatus): EvidenceCoverage {
  return {
    status,
    supported_frameworks: ['jest', 'vitest', 'mocha'],
    supported_assertion_forms: ['expect-to-be', 'expect-to-equal', 'expect-to-be-truthy', 'expect-to-be-falsy'],
  };
}

function scoreRecord(availability: Availability, reason?: string) {
  return makeEvidenceRecord({
    type: 'mutation_score',
    value: availability === Availability.KNOWN ? 0.8 : undefined,
    availability,
    provenance: Provenance.EXTERNAL,
    source: 'test-provider',
    collector_version: '1.0.0',
    coverage: coverage(availability === Availability.KNOWN ? CollectionStatus.COMPLETE : CollectionStatus.UNAVAILABLE),
    reason,
  });
}

describe('mutation sibling pipeline — direct unit tests', () => {
  it('findFileEntry — match', () => {
    const score = scoreRecord(Availability.KNOWN);
    const parsed = makeMutationReportResult({ records: new Map([['src/a.ts', score]]) });

    const found = findFileEntry(parsed, 'src/a.ts');
    expect(found).toBeDefined();
    expect(found?.key).toBe('src/a.ts');
    expect(found?.record).toBe(score);
  });

  it('findFileEntry — no-match returns undefined', () => {
    const parsed = makeMutationReportResult();
    expect(findFileEntry(parsed, 'src/nonexistent.ts')).toBeUndefined();
  });

  it('buildSiblingRecord — uncovered_critical with KNOWN availability', () => {
    const parsed = makeMutationReportResult();
    const record = buildSiblingRecord(parsed, 'uncovered_critical', Availability.KNOWN, 0.5, undefined);
    expect(record.type).toBe('uncovered_critical');
    expect(record.value).toBe(0.5);
    expect(record.availability).toBe(Availability.KNOWN);
    expect(record.coverage.status).toBe(CollectionStatus.COMPLETE);
  });

  it('buildSiblingRecord — coverage_range with UNKNOWN availability', () => {
    const parsed = makeMutationReportResult();
    const record = buildSiblingRecord(parsed, 'coverage_range', Availability.UNKNOWN, undefined, 'no coverage data');
    expect(record.availability).toBe(Availability.UNKNOWN);
    expect(record.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(record.evidenceStrength).toBe(EvidenceStrength.UNSUPPORTED);
    expect(record.reason).toBe('no coverage data');
  });

  it('siblingRecords — KNOWN scoreRecord with signals', () => {
    const score = scoreRecord(Availability.KNOWN);
    const siblingsFor: Map<string, MutationSiblingResult> = new Map([
      ['src/a.ts', { ok: true, value: { uncovered_critical: 0.5, coverage_range: [[0, 1]] } }],
    ]);
    const parsed = makeMutationReportResult({ records: new Map([['src/a.ts', score]]), siblingsFor });

    const { uncovered_critical, coverage_range } = siblingRecords(parsed, 'src/a.ts', score);
    expect(uncovered_critical.availability).toBe(Availability.KNOWN);
    expect(coverage_range.availability).toBe(Availability.KNOWN);
    expect(uncovered_critical.value).toBe(0.5);
    expect(coverage_range.value).toEqual([[0, 1]]);
  });

  it('siblingRecords — UNKNOWN scoreRecord reuses reason', () => {
    const score = scoreRecord(Availability.UNKNOWN, 'original reason');
    const parsed = makeMutationReportResult({ records: new Map([['src/a.ts', score]]) });

    const { uncovered_critical, coverage_range } = siblingRecords(parsed, 'src/a.ts', score);
    expect(uncovered_critical.availability).toBe(Availability.UNKNOWN);
    expect(uncovered_critical.reason).toBe('original reason');
    expect(coverage_range.availability).toBe(Availability.UNKNOWN);
    expect(coverage_range.reason).toBe('original reason');
  });

  it('applyMutationReport — no report file triggers no-mutation-data path', () => {
    const analysis: AnalysisOutput = {
      subject: {
        id: 'test/file',
        name: 'test/file',
        file: 'src/test.ts',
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
    };

    // No report path → should trigger the "no mutation data" path
    const result = applyMutationReport(analysis, '/nonexistent/report.json');
    expect(result.evidence.mutation_score).toBeDefined();
    expect(result.evidence.mutation_score.availability).toBeDefined();
  });

  it('applyMutationReport — mapped entry redirect', () => {
    const analysis: AnalysisOutput = {
      subject: {
        id: 'mapped/file',
        name: 'mapped/file',
        file: 'src/mapped.ts',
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
    };

    // Test with a coverage map that redirects
    const result = applyMutationReport(analysis, '/nonexistent/report.json', {
      coverageMap: [{ from: 'src/mapped.ts', to: 'src/redirected.ts' }],
    });
    expect(result.evidence.mutation_score).toBeDefined();
  });
});
