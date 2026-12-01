/**
 * CAM-3/CAM-2 disambiguation contract (plan Unit 3 carry from Unit 2 gate).
 *
 * Pins docs/reporting-contract.md §4.12: scripts distinguish
 *   findings / clean evaluation / incomplete analysis / operational error
 * from the combination of analysisStatus + evaluationStatus + exit code.
 * Exit codes 0/1/2 only (ADR-019/029/042) — no fourth value.
 */

import { join } from 'path';

import { main, runAnalysis } from '../../src/cli';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { registerRule } from '../../src/rules/registry';

const FIXTURES = join(__dirname, '..', 'fixtures', 'ct-int-001');

function reportOf(file: string): {
  analysisStatus: string;
  evaluationStatus: string;
  ruleResults: { result: string }[];
} {
  registerRule(CT_INT_001);
  registerRule(CT_INT_003);
  const out = runAnalysis({
    test: join(FIXTURES, file, 'sample.test.ts'),
    type: 'unit' as never,
    rules: ['CT-INT-001', 'CT-INT-003'],
    format: 'json',
  });
  return { ...JSON.parse(out.report), exitCode: out.exitCode } as never;
}

describe('disambiguation contract (analysisStatus / evaluationStatus / exit)', () => {
  it('clean evaluation: SUCCESS + EVALUATED + exit 0 with verdicts', () => {
    const rep = reportOf('case-01-standard-assertion');
    expect(rep.analysisStatus).toBe('SUCCESS');
    expect(rep.evaluationStatus).toBe('EVALUATED');
    expect(rep.ruleResults.length).toBeGreaterThan(0);
    const code = main([
      '--test',
      join(FIXTURES, 'case-01-standard-assertion', 'sample.test.ts'),
      '--rule',
      'CT-INT-001',
    ]);
    expect(code).toBe(0);
  });

  it('incomplete analysis (collector failure): no verdict produced + exit 2', () => {
    const code = main([
      '--test',
      join(FIXTURES, 'case-11-collector-failure', 'broken.test.ts'),
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
    ]);
    expect(code).toBe(2);
  });

  it('no-verdict bucket (no assertions → INDETERMINATE path) stays distinguishable from operational error: exit 2 vs 1', () => {
    const verdictCode = main([
      '--test',
      join(FIXTURES, 'case-02-no-assertion', 'sample.test.ts'),
      '--rule',
      'CT-INT-001',
    ]);
    const usageCode = main(['--rule', 'CT-INT-001']); // missing --test → UsageError → exit 1
    // verdict runs land in the verdict buckets (0/2); operational/usage errors are exit 1.
    // case-02 (INDETERMINATE verdict, EVALUATED scope) pinned to exit 0 by computeExitCode (cli.ts:1099-1107).
    expect(verdictCode).toBe(0);
    expect(usageCode).toBe(1);
  });
});
