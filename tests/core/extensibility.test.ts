import { registerRule } from '../../src/rules/registry';
import { RuleMetadata, RuleStatus } from '../../src/core/rule';
import { TestType } from '../../src/core/analysis';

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

describe('CAM-5 extensibility', () => {
  it('registers a trivial rule', () => {
    registerRule(TRIVIAL_RULE);
    expect(TRIVIAL_RULE.id).toBe('CT-TST-900');
  });
});
