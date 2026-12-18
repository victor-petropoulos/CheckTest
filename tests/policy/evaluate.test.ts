/**
 * Policy evaluation boundary unit tests (P4.2; docs/policy-contract.md §3-§4, §7).
 *
 * Matrix: all six conditions × all three actions, disposition + exit code.
 * Invariants: outcomes are never rewritten; ignore on INDETERMINATE leaves it
 * INDETERMINATE; no baseline/comparison never fabricates new_failures;
 * incomplete analysis is disclosed regardless of action.
 */

import {
  DEFAULT_POLICY_CONDITIONS,
  POLICY_ACTIONS,
  POLICY_CONDITIONS,
  evaluatePolicy,
  formatPolicyDisclosure,
  type PolicyAction,
  type PolicyCondition,
  type PolicyConfig,
  type PolicyInput,
  type PolicyRunInput,
} from '../../src/policy';
import { makeConfig } from './helpers';

const OK_RUN: PolicyRunInput = { completeness: 'COMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true };

function inputFor(condition: PolicyCondition): PolicyInput {
  switch (condition) {
    case 'new_failures':
      return {
        findings: [{ ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'new' }],
        run: OK_RUN,
      };
    case 'existing_failures':
      return { findings: [{ ruleId: 'CT-INT-001', outcome: 'FAIL' }], run: OK_RUN };
    case 'indeterminate':
      return { findings: [{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE' }], run: OK_RUN };
    case 'unsupported_capability':
      return {
        findings: [{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE', unsupportedCapability: true }],
        run: OK_RUN,
      };
    case 'not_applicable':
      return { findings: [{ ruleId: 'CT-INT-001', outcome: 'N/A' }], run: OK_RUN };
    case 'incomplete_analysis':
      return {
        findings: [],
        run: { completeness: 'INCOMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true },
      };
  }
}

const EXPECTED_DISPOSITION: Record<PolicyAction, 'BLOCKED' | 'WARNED' | 'CLEAR'> = {
  block: 'BLOCKED',
  warn: 'WARNED',
  ignore: 'CLEAR',
};

describe('policy evaluation — condition × action matrix', () => {
  // 6 conditions × 3 actions = 18 combinations.
  for (const condition of POLICY_CONDITIONS) {
    for (const action of POLICY_ACTIONS) {
      it(`${condition} with ${action} → ${EXPECTED_DISPOSITION[action]} + exit ${action === 'block' ? 1 : 0}`, () => {
        const input = inputFor(condition);
        const snapshot = JSON.parse(JSON.stringify(input));
        const evaluation = evaluatePolicy(makeConfig({ [condition]: action }), input);

        expect(evaluation.conditions).toHaveLength(1);
        expect(evaluation.conditions[0]).toMatchObject({
          condition,
          action,
          configuredAction: action,
          count: 1,
          appliedExceptions: [],
        });
        expect(evaluation.disposition).toBe(EXPECTED_DISPOSITION[action]);
        expect(evaluation.exitCode).toBe(action === 'block' ? 1 : 0);
        expect(evaluation.incompleteAnalysis).toBe(condition === 'incomplete_analysis');
        // Underlying input (outcomes/run state) is unchanged — policy never rewrites it.
        expect(input).toEqual(snapshot);
      });
    }
  }

  it('ignore on INDETERMINATE keeps the outcome INDETERMINATE (never PASS)', () => {
    const input: PolicyInput = {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE' }],
      run: OK_RUN,
    };
    const evaluation = evaluatePolicy(makeConfig({ indeterminate: 'ignore' }), input);
    expect(evaluation.disposition).toBe('CLEAR');
    expect(evaluation.conditions[0]).toMatchObject({ condition: 'indeterminate', action: 'ignore', count: 1 });
    expect(input.findings[0].outcome).toBe('INDETERMINATE');
  });

  it('warn on FAIL keeps the outcome FAIL', () => {
    const input: PolicyInput = { findings: [{ ruleId: 'CT-INT-001', outcome: 'FAIL' }], run: OK_RUN };
    evaluatePolicy(makeConfig({ existing_failures: 'warn' }), input);
    expect(input.findings[0].outcome).toBe('FAIL');
  });
});

describe('policy evaluation — open question: underlying run already exit 2 (no verdict)', () => {
  // With a policy configured, the policy disposition owns the exit code:
  // BLOCKED → 1, WARNED/CLEAR → 0. The no-verdict state stays in the report
  // (report bytes unchanged, tested in cli.test.ts); incomplete_analysis is
  // the condition that captures it.
  for (const action of POLICY_ACTIONS) {
    it(`no-verdict run (producedVerdict=false) with incomplete_analysis=${action} → exit ${action === 'block' ? 1 : 0}`, () => {
      const input: PolicyInput = {
        findings: [],
        run: { completeness: 'COMPLETE', analysisStatus: 'SUCCESS', producedVerdict: false },
      };
      const evaluation = evaluatePolicy(makeConfig({ incomplete_analysis: action }), input);
      expect(evaluation.incompleteAnalysis).toBe(true);
      expect(evaluation.conditions).toEqual([
        {
          condition: 'incomplete_analysis',
          action,
          configuredAction: action,
          count: 1,
          rules: [],
          appliedExceptions: [],
        },
      ]);
      expect(evaluation.exitCode).toBe(action === 'block' ? 1 : 0);
    });
  }
});

describe('policy evaluation — classification (§3)', () => {
  it('PASS matches no condition → CLEAR with no condition records', () => {
    const evaluation = evaluatePolicy(makeConfig({}, [], true), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'PASS' }],
      run: OK_RUN,
    });
    expect(evaluation.disposition).toBe('CLEAR');
    expect(evaluation.conditions).toEqual([]);
    expect(evaluation.exitCode).toBe(0);
  });

  it('new_failures matches category new, and changed where baseline was not FAIL', () => {
    const input: PolicyInput = {
      findings: [
        { ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'new' },
        { ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'changed', baselineOutcome: 'PASS' },
        { ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'changed', baselineOutcome: 'INDETERMINATE' },
        { ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'changed', baselineOutcome: 'N/A' },
      ],
      run: OK_RUN,
    };
    const evaluation = evaluatePolicy(makeConfig({ new_failures: 'block' }), input);
    expect(evaluation.conditions).toEqual([
      {
        condition: 'new_failures',
        action: 'block',
        configuredAction: 'block',
        count: 4,
        rules: ['CT-INT-001'],
        appliedExceptions: [],
      },
    ]);
  });

  it('existing_failures catches persistent, changed-from-FAIL, and every unknown comparison state', () => {
    const categories = [
      undefined,
      'persistent',
      'unmatched_ambiguous',
      'not_comparable',
      'newly_applicable',
      'resolved',
      'no_longer_applicable',
    ] as const;
    const input: PolicyInput = {
      findings: [
        ...categories.map((comparisonCategory) => ({
          ruleId: 'CT-INT-001',
          outcome: 'FAIL' as const,
          ...(comparisonCategory !== undefined ? { comparisonCategory } : {}),
        })),
        {
          ruleId: 'CT-INT-001',
          outcome: 'FAIL' as const,
          comparisonCategory: 'changed' as const,
          baselineOutcome: 'FAIL' as const,
        },
      ],
      run: OK_RUN,
    };
    const evaluation = evaluatePolicy(makeConfig({ new_failures: 'block', existing_failures: 'warn' }), input);
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['existing_failures']);
    expect(evaluation.conditions[0].count).toBe(categories.length + 1);
  });

  it('no comparable baseline never fabricates new_failures (existing default)', () => {
    const evaluation = evaluatePolicy(makeConfig({ new_failures: 'block', existing_failures: 'warn' }, [], true), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'FAIL' }],
      run: OK_RUN,
    });
    expect(evaluation.disposition).toBe('WARNED');
    expect(evaluation.conditions[0].condition).toBe('existing_failures');
    expect(evaluation.conditions[0].action).toBe('warn');
  });

  it('changed FAIL whose baseline outcome is missing stays existing (conservative)', () => {
    const evaluation = evaluatePolicy(makeConfig({ new_failures: 'block', existing_failures: 'warn' }), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'FAIL', comparisonCategory: 'changed' }],
      run: OK_RUN,
    });
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['existing_failures']);
    expect(evaluation.disposition).toBe('WARNED');
  });

  it('newly_indeterminate classifies as indeterminate (not fail, not new_failures)', () => {
    const evaluation = evaluatePolicy(
      makeConfig({ indeterminate: 'warn', new_failures: 'block', existing_failures: 'block' }),
      {
        findings: [{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE', comparisonCategory: 'newly_indeterminate' }],
        run: OK_RUN,
      },
    );
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['indeterminate']);
    expect(evaluation.disposition).toBe('WARNED');
  });

  it('INDETERMINATE splits: unsupported_capability only when marked, otherwise indeterminate', () => {
    const input: PolicyInput = {
      findings: [
        { ruleId: 'CT-INT-001', outcome: 'INDETERMINATE', unsupportedCapability: true },
        { ruleId: 'CT-INT-003', outcome: 'INDETERMINATE' },
      ],
      run: OK_RUN,
    };
    const evaluation = evaluatePolicy(makeConfig({ unsupported_capability: 'warn', indeterminate: 'block' }), input);
    expect(evaluation.conditions).toEqual([
      {
        condition: 'indeterminate',
        action: 'block',
        configuredAction: 'block',
        count: 1,
        rules: ['CT-INT-003'],
        appliedExceptions: [],
      },
      {
        condition: 'unsupported_capability',
        action: 'warn',
        configuredAction: 'warn',
        count: 1,
        rules: ['CT-INT-001'],
        appliedExceptions: [],
      },
    ]);
    expect(evaluation.disposition).toBe('BLOCKED');
  });

  it('N/A classifies only under not_applicable', () => {
    const evaluation = evaluatePolicy(makeConfig({ not_applicable: 'warn' }), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'N/A' }],
      run: OK_RUN,
    });
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['not_applicable']);
    expect(evaluation.disposition).toBe('WARNED');
  });
});

describe('policy evaluation — run-level incomplete_analysis (§3 rule 3)', () => {
  const triggers: Array<[string, PolicyRunInput]> = [
    ['completeness INCOMPLETE', { completeness: 'INCOMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true }],
    ['analysisStatus FAILED', { completeness: 'COMPLETE', analysisStatus: 'FAILED', producedVerdict: true }],
    ['no scope reached a verdict', { completeness: 'COMPLETE', analysisStatus: 'SUCCESS', producedVerdict: false }],
  ];

  for (const [label, run] of triggers) {
    it(`matches on ${label}`, () => {
      const evaluation = evaluatePolicy(makeConfig({ incomplete_analysis: 'warn' }), { findings: [], run });
      expect(evaluation.incompleteAnalysis).toBe(true);
      expect(evaluation.conditions.map((c) => c.condition)).toEqual(['incomplete_analysis']);
      expect(evaluation.disposition).toBe('WARNED');
    });
  }

  it('does not match a complete, successful, verdict-producing run', () => {
    const evaluation = evaluatePolicy(makeConfig({ incomplete_analysis: 'block' }, [], true), {
      findings: [],
      run: OK_RUN,
    });
    expect(evaluation.incompleteAnalysis).toBe(false);
    expect(evaluation.conditions).toEqual([]);
    expect(evaluation.disposition).toBe('CLEAR');
  });

  it('co-occurs independently with a finding condition', () => {
    const evaluation = evaluatePolicy(makeConfig({ incomplete_analysis: 'warn', indeterminate: 'block' }), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'INDETERMINATE' }],
      run: { completeness: 'INCOMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true },
    });
    expect(evaluation.conditions.map((c) => c.condition)).toEqual(['indeterminate', 'incomplete_analysis']);
    expect(evaluation.disposition).toBe('BLOCKED');
  });

  it('ignore on incomplete_analysis still reports incompleteAnalysis=true (cannot silently pass)', () => {
    const evaluation = evaluatePolicy(makeConfig({ incomplete_analysis: 'ignore' }, [], true), {
      findings: [],
      run: { completeness: 'INCOMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true },
    });
    expect(evaluation.disposition).toBe('CLEAR');
    expect(evaluation.incompleteAnalysis).toBe(true);
    expect(evaluation.conditions).toEqual([
      {
        condition: 'incomplete_analysis',
        action: 'ignore',
        configuredAction: 'ignore',
        count: 1,
        rules: [],
        appliedExceptions: [],
      },
    ]);
  });
});

describe('policy evaluation — aggregate precedence', () => {
  it('any BLOCK → BLOCKED; else any WARN → WARNED; else CLEAR', () => {
    const findings = [
      { ruleId: 'CT-INT-001', outcome: 'FAIL' as const },
      { ruleId: 'CT-INT-003', outcome: 'INDETERMINATE' as const },
      { ruleId: 'CT-INT-001', outcome: 'N/A' as const },
    ];
    expect(
      evaluatePolicy(makeConfig({ existing_failures: 'warn', indeterminate: 'block', not_applicable: 'ignore' }), {
        findings,
        run: OK_RUN,
      }).disposition,
    ).toBe('BLOCKED');
    expect(
      evaluatePolicy(makeConfig({ existing_failures: 'warn', indeterminate: 'ignore', not_applicable: 'ignore' }), {
        findings,
        run: OK_RUN,
      }).disposition,
    ).toBe('WARNED');
    expect(
      evaluatePolicy(makeConfig({ existing_failures: 'ignore', indeterminate: 'ignore', not_applicable: 'ignore' }), {
        findings,
        run: OK_RUN,
      }).disposition,
    ).toBe('CLEAR');
  });

  it('default policy table matches docs/policy-contract.md §6', () => {
    expect(DEFAULT_POLICY_CONDITIONS).toEqual({
      new_failures: 'block',
      existing_failures: 'warn',
      indeterminate: 'warn',
      incomplete_analysis: 'warn',
      unsupported_capability: 'warn',
      not_applicable: 'ignore',
    });
  });
});

describe('policy exceptions (§7)', () => {
  it('(rule, condition) exception overrides the configured action and is disclosed', () => {
    const config: PolicyConfig = makeConfig({ existing_failures: 'block' }, [
      { rule: 'CT-INT-001', condition: 'existing_failures', action: 'warn', reason: 'tracked' },
    ]);
    const evaluation = evaluatePolicy(config, { findings: [FAIL_ITEM('CT-INT-001')], run: OK_RUN });
    expect(evaluation.disposition).toBe('WARNED');
    expect(evaluation.exitCode).toBe(0);
    expect(evaluation.conditions[0]).toMatchObject({ action: 'warn', configuredAction: 'block', count: 1 });
    expect(evaluation.conditions[0].appliedExceptions).toEqual([
      { rule: 'CT-INT-001', condition: 'existing_failures', action: 'warn', reason: 'tracked' },
    ]);
  });

  it('rule-only exception applies to all conditions and is beaten by a condition-specific one', () => {
    const ruleOnly = makeConfig({ existing_failures: 'block', indeterminate: 'block' }, [
      { rule: 'CT-INT-001', action: 'warn', reason: 'rule-wide' },
    ]);
    const both: PolicyInput = {
      findings: [FAIL_ITEM('CT-INT-001'), { ruleId: 'CT-INT-001', outcome: 'INDETERMINATE' }],
      run: OK_RUN,
    };
    const ruleWide = evaluatePolicy(ruleOnly, both);
    expect(ruleWide.disposition).toBe('WARNED');
    expect(ruleWide.conditions.map((c) => c.action)).toEqual(['warn', 'warn']);

    const specific = makeConfig({ existing_failures: 'block', indeterminate: 'block' }, [
      { rule: 'CT-INT-001', action: 'warn', reason: 'rule-wide' },
      { rule: 'CT-INT-001', condition: 'indeterminate', action: 'ignore', reason: 'specific' },
    ]);
    const evalSpecific = evaluatePolicy(specific, both);
    expect(evalSpecific.conditions.find((c) => c.condition === 'indeterminate')?.action).toBe('ignore');
    expect(evalSpecific.conditions.find((c) => c.condition === 'existing_failures')?.action).toBe('warn');
    expect(evalSpecific.disposition).toBe('WARNED');
  });

  it('an exception for one rule never affects another rule (strongest action still wins)', () => {
    const config = makeConfig({ existing_failures: 'block' }, [
      { rule: 'CT-INT-001', condition: 'existing_failures', action: 'ignore', reason: 'scoped' },
    ]);
    const evaluation = evaluatePolicy(config, {
      findings: [FAIL_ITEM('CT-INT-001'), FAIL_ITEM('CT-INT-003')],
      run: OK_RUN,
    });
    expect(evaluation.disposition).toBe('BLOCKED');
    expect(evaluation.conditions[0].action).toBe('block');
    expect(evaluation.conditions[0].count).toBe(2);
    expect(evaluation.conditions[0].rules).toEqual(['CT-INT-001', 'CT-INT-003']);
    expect(evaluation.conditions[0].appliedExceptions).toHaveLength(1);
  });

  it('an exception never rewrites the outcome', () => {
    const input: PolicyInput = { findings: [FAIL_ITEM('CT-INT-001')], run: OK_RUN };
    const before = JSON.parse(JSON.stringify(input));
    evaluatePolicy(
      makeConfig({ existing_failures: 'block' }, [
        { rule: 'CT-INT-001', condition: 'existing_failures', action: 'ignore', reason: 'x' },
      ]),
      input,
    );
    expect(input).toEqual(before);
    expect(input.findings[0].outcome).toBe('FAIL');
  });

  it('rule-scoped exceptions do not alter the run-level incomplete_analysis action', () => {
    const config = makeConfig({ incomplete_analysis: 'block' }, [
      { rule: 'CT-INT-001', condition: 'incomplete_analysis', action: 'ignore', reason: 'does not apply' },
    ]);
    const evaluation = evaluatePolicy(config, {
      findings: [],
      run: { completeness: 'INCOMPLETE', analysisStatus: 'SUCCESS', producedVerdict: true },
    });
    expect(evaluation.conditions[0]).toMatchObject({
      condition: 'incomplete_analysis',
      action: 'block',
      appliedExceptions: [],
    });
    expect(evaluation.disposition).toBe('BLOCKED');
  });

  it('an exception can escalate warn → block', () => {
    const config = makeConfig({ existing_failures: 'warn' }, [
      { rule: 'CT-INT-001', condition: 'existing_failures', action: 'block', reason: 'must block' },
    ]);
    const evaluation = evaluatePolicy(config, { findings: [FAIL_ITEM('CT-INT-001')], run: OK_RUN });
    expect(evaluation.disposition).toBe('BLOCKED');
    expect(evaluation.exitCode).toBe(1);
  });
});

describe('formatPolicyDisclosure', () => {
  it('names disposition, condition action and count, and applied exceptions deterministically', () => {
    const config = makeConfig({ existing_failures: 'block', indeterminate: 'ignore' }, [
      { rule: 'CT-INT-001', condition: 'existing_failures', action: 'warn', reason: 'tracked' },
    ]);
    const evaluation = evaluatePolicy(config, {
      findings: [FAIL_ITEM('CT-INT-001'), { ruleId: 'CT-INT-003', outcome: 'INDETERMINATE' }],
      run: OK_RUN,
    });
    expect(formatPolicyDisclosure(evaluation)).toBe(
      'checktest: policy: WARNED (existing_failures=warn:1[exception CT-INT-001/existing_failures→warn], indeterminate=ignore:1)',
    );
  });

  it('clean evaluation with no matched condition has no detail', () => {
    const evaluation = evaluatePolicy(makeConfig({}, [], true), {
      findings: [{ ruleId: 'CT-INT-001', outcome: 'PASS' }],
      run: OK_RUN,
    });
    expect(formatPolicyDisclosure(evaluation)).toBe('checktest: policy: CLEAR');
  });
});

function FAIL_ITEM(ruleId: string) {
  return { ruleId, outcome: 'FAIL' as const };
}
