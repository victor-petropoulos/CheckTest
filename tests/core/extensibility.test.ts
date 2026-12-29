import { join } from 'path';
import { mkdirSync, writeFileSync } from 'fs';
import { CollectionStatus } from '../../src/core/evidence';
import { createDefaultRuleRegistry } from '../../src/rules/registry';
import { RuleMetadata, RuleStatus } from '../../src/core/rule';
import { TestType } from '../../src/core/analysis';
import { AnalysisOutput, Completeness } from '../../src/core/analysis';
import { Availability, Provenance } from '../../src/core/evidence';
import { applyCoverageReport } from '../../src/providers/coverage';
import { applyMutationReport } from '../../src/providers/mutation';

const TRIVIAL_RULE: RuleMetadata = {
  id: 'CT-TST-900',
  name: 'Trivial extensibility probe',
  description: 'Test-only rule registered via registerRule.',
  category: 'integrity',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  required_evidence: ['assertion_count'],
  analysis_scope: 'PER_TEST',
  minimum_evidence_completeness: 'COMPLETE' as any,
  unknown_evidence_policy: 'INDETERMINATE' as any,
  conflicting_evidence_policy: 'INDETERMINATE' as any,
  severity: 'info',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  evaluation: {
    metric: 'assertion_count',
    pass_at_least: 1,
    fail_at_most: 0,
  },
};

function tmpFile(name: string, content: string): string {
  // Per-pid unique dir: no fixed-name collision across parallel runs on shared CI.
  const TMP = join(process.env.TMPDIR || '/tmp', `checktest-ext-${process.pid}`);
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

describe('CAM-5 extensibility', () => {
  it('registers a trivial rule', () => {
    createDefaultRuleRegistry().registerRule(TRIVIAL_RULE);
    expect(TRIVIAL_RULE.id).toBe('CT-TST-900');
  });

  // ── coverage provider exercise ──────────────────────────────────────────
  it('coverage provider: applyCoverageReport lands line_coverage evidence on envelope', () => {
    // Minimal Istanbul-style report with line coverage data
    const reportPath = tmpFile('ext-cov-report.json', JSON.stringify({ covered: { 'src/test.ts': [1, 1] } }));

    const analysis: AnalysisOutput = {
      subject: {
        id: 'src/test.ts#file',
        name: 'src/test.ts',
        file: 'src/test.ts',
        language: 'typescript',
        framework: 'jest',
        type: TestType.UNIT,
      },
      analysis: {
        status: 'success' as any,
        completeness: Completeness.COMPLETE,
        scope: 'test-body',
        test_type: { value: TestType.UNIT, source: 'explicit' as any },
      },
      evidence: {},
      capabilities: { typescript: 'available' as any },
    };

    const out = applyCoverageReport(analysis, reportPath);

    // line_coverage evidence is present on the envelope
    const lc = out.evidence.line_coverage;
    expect(lc).toBeDefined();
    expect(lc.value).toEqual([1, 1]);
    expect(lc.availability).toBe(Availability.KNOWN);
    // provenance should be EXTERNAL since it comes from a report file
    expect(lc.provenance).toBe(Provenance.EXTERNAL);
    // coverage status should be COMPLETE for a full array
    expect(lc.coverage.status).toBe(CollectionStatus.COMPLETE);
  });

  // ── mutation provider exercise ──────────────────────────────────────────
  it('mutation provider: applyMutationReport emits uncovered_critical + coverage_range siblings', () => {
    // Minimal schema-v2 mutation report with one Survived mutant (covered) + one Killed mutant
    const reportPath = tmpFile(
      'ext-mut-report.json',
      JSON.stringify({
        schemaVersion: '2',
        files: {
          'src/a.ts': {
            language: 'typescript',
            source: 'function a() { return true; }',
            mutants: [
              {
                id: '0',
                mutatorName: 'X',
                status: 'Survived',
                coveredBy: ['T1'],
                location: { start: { line: 2, column: 0 }, end: { line: 2, column: 1 } },
              },
              {
                id: '1',
                mutatorName: 'Y',
                status: 'Killed',
                coveredBy: ['T1'],
                location: { start: { line: 3, column: 0 }, end: { line: 3, column: 1 } },
              },
            ],
          },
        },
        testFiles: {
          'a.test.ts': {
            tests: [
              { id: 'T1', name: 'checks a', location: { start: { line: 1, column: 0 }, end: { line: 1, column: 8 } } },
            ],
          },
        },
      }),
    );

    const analysis: AnalysisOutput = {
      subject: {
        id: 'src/a.ts#file',
        name: 'src/a.ts',
        file: 'src/a.ts',
        language: 'typescript',
        framework: 'jest',
        type: TestType.UNIT,
      },
      analysis: {
        status: 'success' as any,
        completeness: Completeness.COMPLETE,
        scope: 'test-body',
        test_type: { value: TestType.UNIT, source: 'explicit' as any },
      },
      evidence: {},
      capabilities: { typescript: 'available' as any },
    };

    const out = applyMutationReport(analysis, reportPath);

    // Sibling evidence records should be present alongside mutation_score
    const unc = out.evidence['uncovered_critical'];
    const rng = out.evidence['coverage_range'];
    expect(unc).toBeDefined();
    expect(rng).toBeDefined();

    // uncovered_critical: 0 NoCoverage mutants in this report
    expect(unc.availability).toBe(Availability.KNOWN);
    expect(unc.value).toBe(0);
    expect(unc.provenance).toBe(Provenance.EXTERNAL);
    expect(unc.scope).toBe('test-body' as any);

    // coverage_range: covered mutants at lines 2-3, merged into [2, 3]
    expect(rng.availability).toBe(Availability.KNOWN);
    expect(rng.value).toEqual([[2, 3]]);
    expect(rng.provenance).toBe(Provenance.EXTERNAL);
    expect(rng.scope).toBe('test-body' as any);

    // mutation_score value is a number (score) — unchanged
    const ms = out.evidence.mutation_score;
    expect(ms).toBeDefined();
    expect((ms.value as { score: number }).score).toBe(0.5);
  });
});
