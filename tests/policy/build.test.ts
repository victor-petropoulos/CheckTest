/**
 * buildPolicyInput tests (P4.2): reads engine outputs (analysis + rule runs)
 * into the policy input shape without mutating them. No comparison is attached
 * by the CLI in P4.2 → FAIL classifies existing_failures (no fabricated new).
 */

import { buildPolicyInput, evaluatePolicy } from '../../src/policy';
import type { PolicyAnalysisLike, PolicyRuleRunLike } from '../../src/policy';
import { makeConfig } from './helpers';

const COMPLETE_ANALYSIS: PolicyAnalysisLike = {
  analysis: { status: 'SUCCESS', completeness: 'COMPLETE' },
};

function run(overrides: Partial<PolicyRuleRunLike> = {}): PolicyRuleRunLike {
  return {
    rule: { id: 'CT-INT-001' },
    evaluation: { status: 'EVALUATED', finding: { result: 'FAIL' } },
    scopes: [{ status: 'EVALUATED', finding: { result: 'FAIL' }, test: { id: 't1' } }],
    ...overrides,
  };
}

describe('buildPolicyInput', () => {
  it('maps per-scope findings and marks producedVerdict from evaluated scopes', () => {
    const analysis: PolicyAnalysisLike = {
      ...COMPLETE_ANALYSIS,
      tests: [{ test: { id: 't1' }, analysis: { status: 'SUCCESS' } }],
    };
    const input = buildPolicyInput(analysis, [run()]);
    expect(input.findings).toEqual([{ ruleId: 'CT-INT-001', outcome: 'FAIL' }]);
    expect(input.run).toEqual({ completeness: 'COMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true });
  });

  it('skips FAILED scopes (no verdict) and reports producedVerdict=false when none evaluated', () => {
    const input = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({ scopes: [{ status: 'FAILED', finding: null, test: { id: 't1' } }] }),
    ]);
    expect(input.findings).toEqual([]);
    expect(input.run.producedVerdict).toBe(false);
  });

  it('legacy subject scope (test: null) is read like any scope', () => {
    const input = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({ scopes: [{ status: 'EVALUATED', finding: { result: 'INDETERMINATE' }, test: null }] }),
    ]);
    expect(input.findings).toEqual([{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE' }]);
    expect(input.run.producedVerdict).toBe(true);
  });

  it('file-level-only rules read the subject evaluation and produce no phantom items for empty scopes', () => {
    const evaluated = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({
        rule: { id: 'CT-MUT-001', file_level_only: true },
        evaluation: { status: 'EVALUATED', finding: { result: 'FAIL' } },
        scopes: [],
      }),
    ]);
    expect(evaluated.findings).toEqual([{ ruleId: 'CT-MUT-001', outcome: 'FAIL' }]);
    expect(evaluated.run.producedVerdict).toBe(true);

    const failed = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({
        rule: { id: 'CT-MUT-001', file_level_only: true },
        evaluation: { status: 'FAILED', finding: null },
        scopes: [],
      }),
    ]);
    expect(failed.findings).toEqual([]);
    expect(failed.run.producedVerdict).toBe(false);
  });

  it('non-file-level rule with no scopes yields no items and no verdict', () => {
    const input = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({ scopes: [], evaluation: { status: 'EVALUATED', finding: { result: 'FAIL' } } }),
    ]);
    expect(input.findings).toEqual([]);
    expect(input.run.producedVerdict).toBe(false);
  });

  it('marks unsupported capability from file UNSUPPORTED status', () => {
    const analysis: PolicyAnalysisLike = {
      analysis: { status: 'UNSUPPORTED', completeness: 'NOT_APPLICABLE' },
    };
    const input = buildPolicyInput(analysis, [
      run({ scopes: [{ status: 'EVALUATED', finding: { result: 'INDETERMINATE' }, test: { id: 't1' } }] }),
    ]);
    expect(input.findings).toEqual([{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE', unsupportedCapability: true }]);
    const evaluation = evaluatePolicy(makeConfig({ indeterminate: 'block', unsupported_capability: 'ignore' }), input);
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['unsupported_capability']);
    expect(evaluation.disposition).toBe('CLEAR');
  });

  it('marks unsupported capability from the per-scope analysis status', () => {
    const analysis: PolicyAnalysisLike = {
      ...COMPLETE_ANALYSIS,
      tests: [{ test: { id: 't1' }, analysis: { status: 'UNSUPPORTED' } }],
    };
    const input = buildPolicyInput(analysis, [
      run({ scopes: [{ status: 'EVALUATED', finding: { result: 'INDETERMINATE' }, test: { id: 't1' } }] }),
    ]);
    expect(input.findings[0].unsupportedCapability).toBe(true);
  });

  it('marks unsupported capability from an unsupported limitation on the finding evaluation', () => {
    const input = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({
        scopes: [
          {
            status: 'EVALUATED',
            test: { id: 't1' },
            finding: {
              result: 'INDETERMINATE',
              evaluation: { limitations: [{ kind: 'missing' }, { kind: 'unsupported' }] },
            },
          },
        ],
      }),
    ]);
    expect(input.findings[0]).toEqual({
      ruleId: 'CT-INT-001',
      outcome: 'INDETERMINATE',
      unsupportedCapability: true,
    });
  });

  it('classifies N/A and PASS outcomes without fabricating failures', () => {
    const input = buildPolicyInput(COMPLETE_ANALYSIS, [
      run({
        scopes: [
          { status: 'EVALUATED', finding: { result: 'N/A' }, test: { id: 't1' } },
          { status: 'EVALUATED', finding: { result: 'PASS' }, test: { id: 't2' } },
        ],
      }),
    ]);
    expect(input.findings).toEqual([
      { ruleId: 'CT-INT-001', outcome: 'N/A' },
      { ruleId: 'CT-INT-001', outcome: 'PASS' },
    ]);
    const evaluation = evaluatePolicy(makeConfig({ not_applicable: 'warn' }, [], true), input);
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['not_applicable']);
  });

  it('does not mutate the analysis or runs objects', () => {
    const analysis: PolicyAnalysisLike = {
      ...COMPLETE_ANALYSIS,
      tests: [{ test: { id: 't1' }, analysis: { status: 'SUCCESS' } }],
    };
    const runs = [run()];
    const before = JSON.stringify({ analysis, runs });
    buildPolicyInput(analysis, runs);
    expect(JSON.stringify({ analysis, runs })).toBe(before);
  });
});
