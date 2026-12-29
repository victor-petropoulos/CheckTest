/**
 * GREEN (Unit 1, plan task 1 / tester T1): rule `version` field on RuleMetadata.
 *
 * Pinned decisions (plan 20261130T210000Z task 1; jev/record/ctmut001-payload-2026-11-30.md):
 * - `version: string` required on RuleMetadata, scheme MAJOR.MINOR ('1.0' for all shipped rules).
 * - validateRule must reject a missing version and a non-string version.
 * - Every shipped (ACTIVE) rule reports version '1.0'.
 *
 * These tests are written against the contract; they compile and pass today
 * (GREEN): validateRule has a version guard and shipped rules carry version 1.0.
 */

import { TestType } from '../../src/core/analysis';
import { CollectionStatus, EVIDENCE_TYPES } from '../../src/core/evidence';
import { RuleMetadata } from '../../src/core/rule';
import { CT_COV_001 } from '../../src/rules/ct-cov-001';
import { CT_FRESH_001 } from '../../src/rules/ct-fresh-001';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { CT_INT_004 } from '../../src/rules/ct-int-004';
import { CT_MUT_001 } from '../../src/rules/ct-mut-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

// Registration is an explicit composition step, never an import side effect
// (src/rules/registry.ts:4-6); this mirrors the production list in src/cli.ts.
const registry = createDefaultRuleRegistry();
for (const rule of [CT_INT_001, CT_INT_003, CT_INT_004, CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
  registry.registerRule(rule);
}

function minimalValidRule(overrides: Partial<RuleMetadata> = {}): RuleMetadata {
  return {
    id: 'CT-TEST-001',
    name: 'Test Rule',
    category: 'test',
    description: 'A minimal valid rule for validation tests.',
    applies_to: [TestType.UNIT],
    required_evidence: ['mutation_score'],
    analysis_scope: 'test-body',
    minimum_evidence_completeness: CollectionStatus.COMPLETE,
    unknown_evidence_policy: 'indeterminate' as unknown as RuleMetadata['unknown_evidence_policy'],
    conflicting_evidence_policy: 'indeterminate' as unknown as RuleMetadata['conflicting_evidence_policy'],
    evaluation: {
      metric: 'mutation_score',
      pass_at_least: 0.8,
      fail_at_most: 0.2,
    } as unknown as RuleMetadata['evaluation'],
    severity: 'warning' as unknown as RuleMetadata['severity'],
    status: 'active' as unknown as RuleMetadata['status'],
    ...overrides,
  };
}

describe('rule version field — registry validation (GREEN: version guard present)', () => {
  it('validateRule rejects a rule without a version field', () => {
    const errors = registry.validateRule(minimalValidRule());
    expect(errors).toContain('version must be a non-empty string');
  });

  it('validateRule rejects a non-string version', () => {
    const rule = { ...minimalValidRule(), version: 123 } as unknown as RuleMetadata;
    const errors = registry.validateRule(rule);
    expect(errors.some((e) => e.includes('version'))).toBe(true);
  });

  it('validateRule accepts a well-formed MAJOR.MINOR version', () => {
    const errors = registry.validateRule({ ...minimalValidRule(), version: '1.0' } as unknown as RuleMetadata);
    expect(errors.filter((e) => e.includes('version'))).toEqual([]);
  });
});

describe('shipped rules carry version (GREEN: version field present)', () => {
  it.each(registry.allRules().map((rule) => [rule.id, rule] as const))('%s reports version 1.0', (_id, rule) => {
    expect((rule as RuleMetadata & { version?: string }).version).toBe('1.0');
  });
});

describe('sibling evidence type ids registered (GREEN)', () => {
  it('EVIDENCE_TYPES includes uncovered_critical and coverage_range', () => {
    expect(EVIDENCE_TYPES).toContain('uncovered_critical');
    expect(EVIDENCE_TYPES).toContain('coverage_range');
  });
});
