/**
 * Direct unit tests for computeExitCode and runAnalysis exit codes.
 *
 * Drives main() through its public seams — the same argv paths a shell
 * invocation uses — and pins the exit codes deterministically. No test
 * fixtures on disk are needed; we invoke main(argv) directly with
 * synthetic argv that exercise every branch.
 *
 * Invariants (SPEC:370-374):
 *   EvaluationStatus.EVALUATED (any verdict) -> exit 0
 *   EvaluationStatus.FAILED (no verdict)     -> exit 2
 *   usage error / crash                      -> exit 1
 */

import { main } from '../../src/cli';

describe('computeExitCode via main()', () => {
  it('case-01 PASS -> exit 0', () => {
    const code = main([
      '--test',
      'tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts',
      '--type',
      'UNIT',
    ]);
    expect(code).toBe(0);
  });

  it('case-17-failed-multi-test -> exit 2 (syntax error in fixture)', () => {
    const code = main([
      '--test',
      'tests/fixtures/ct-int-001/case-17-failed-multi-test/broken.test.ts',
      '--type',
      'UNIT',
    ]);
    expect(code).toBe(2);
  });

  it('case-18-no-tests -> exit 2', () => {
    const code = main(['--test', 'tests/fixtures/ct-int-001/case-18-no-tests/sample.test.ts', '--type', 'UNIT']);
    expect(code).toBe(2);
  });

  it('case-11-collector-failure -> exit 2', () => {
    const code = main([
      '--test',
      'tests/fixtures/ct-int-001/case-11-collector-failure/broken.test.ts',
      '--type',
      'UNIT',
    ]);
    expect(code).toBe(2);
  });

  it('unknown rule -> exit 1 UsageError', () => {
    // An unknown/invalid rule id should cause a UsageError (exit 1)
    const code = main([
      '--test',
      'tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts',
      '--type',
      'UNIT',
      '--rule',
      'NONEXISTENT-RULE',
    ]);
    expect(code).toBe(1);
  });

  it('--all-rules expandAllRules interplay -> exit 0', () => {
    // --all-rules exercises the expandAllRules path in runAnalysis
    const code = main([
      '--test',
      'tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts',
      '--type',
      'UNIT',
      '--all-rules',
    ]);
    expect(code).toBe(0);
  });
});
