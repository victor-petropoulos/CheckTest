/**
 * Policy config parse tests (P4.2; docs/policy-contract.md §5, §7).
 * Unknown keys/actions/exceptions fail closed with UsageError at parse time.
 */

import { UsageError, parseConfig } from '../../src/core/config';
import { DEFAULT_POLICY_CONDITIONS } from '../../src/policy';

const KNOWN = ['CT-INT-001', 'CT-INT-003', 'CT-INT-004', 'CT-COV-001', 'CT-MUT-001', 'CT-FRESH-001'];

function parse(policy: unknown) {
  return parseConfig(JSON.stringify({ policy }), KNOWN);
}

describe('policy config section', () => {
  it('absent policy → no policy layer (cfg.policy undefined)', () => {
    const cfg = parseConfig(JSON.stringify({ rules: {} }), KNOWN);
    expect(cfg.policy).toBeUndefined();
  });

  it('present empty policy object → every condition takes the documented default', () => {
    const cfg = parse({});
    expect(cfg.policy).toEqual({ conditions: DEFAULT_POLICY_CONDITIONS, exceptions: [] });
  });

  it('partial policy fills omitted conditions from the defaults', () => {
    const cfg = parse({ new_failures: 'block', not_applicable: 'warn' });
    expect(cfg.policy?.conditions).toEqual({
      ...DEFAULT_POLICY_CONDITIONS,
      new_failures: 'block',
      not_applicable: 'warn',
    });
    expect(cfg.policy?.exceptions).toEqual([]);
  });

  it('accepts all six conditions with all three actions', () => {
    const cfg = parse({
      new_failures: 'block',
      existing_failures: 'warn',
      indeterminate: 'ignore',
      incomplete_analysis: 'block',
      unsupported_capability: 'warn',
      not_applicable: 'ignore',
    });
    expect(cfg.policy?.conditions).toEqual({
      new_failures: 'block',
      existing_failures: 'warn',
      indeterminate: 'ignore',
      incomplete_analysis: 'block',
      unsupported_capability: 'warn',
      not_applicable: 'ignore',
    });
  });

  it('policy composes with the existing rules/sourceRevision/frameworkOverride keys', () => {
    const cfg = parseConfig(
      JSON.stringify({
        sourceRevision: 'abc1234',
        frameworkOverride: 'vitest',
        rules: { 'CT-INT-001': { enabled: true } },
        policy: { new_failures: 'warn' },
      }),
      KNOWN,
    );
    expect(cfg.sourceRevision).toBe('abc1234');
    expect(cfg.frameworkOverride).toBe('vitest');
    expect(cfg.rules['CT-INT-001']).toEqual({ enabled: true });
    expect(cfg.policy?.conditions.new_failures).toBe('warn');
  });

  describe('rejections (UsageError, fail closed)', () => {
    it('unknown top-level key still rejected', () => {
      expect(() => parseConfig(JSON.stringify({ nope: {} }), KNOWN)).toThrow(UsageError);
    });

    it.each([[[]], ['block'], [true], [null], [42]])('non-object policy %p rejected', (value) => {
      expect(() => parse(value)).toThrow(UsageError);
      expect(() => parse(value)).toThrow('invalid --config: "policy" must be an object');
    });

    it('unknown policy key rejected', () => {
      expect(() => parse({ new_failure: 'block' })).toThrow("invalid --config: unknown policy key 'new_failure'");
    });

    it.each([['Block'], ['BLOCK'], ['bogus'], [1], [null], [true]])(
      'invalid action %p rejected (case-sensitive block|warn|ignore)',
      (value) => {
        expect(() => parse({ new_failures: value })).toThrow(
          "invalid --config: policy 'new_failures' must be block|warn|ignore",
        );
      },
    );

    it('non-array exceptions rejected', () => {
      expect(() => parse({ exceptions: {} })).toThrow('invalid --config: "policy.exceptions" must be an array');
    });

    it('non-object exception entry rejected', () => {
      expect(() => parse({ exceptions: ['x'] })).toThrow('invalid --config: policy exception must be an object');
    });

    it('unknown exception key rejected', () => {
      const parsed = () => parse({ exceptions: [{ rule: 'CT-INT-001', action: 'warn', reason: 'r', scope: 'all' }] });
      expect(parsed).toThrow("invalid --config: unknown policy exception key 'scope'");
    });

    it('exception rule must be a known registered rule id', () => {
      expect(() => parse({ exceptions: [{ rule: 'CT-NOPE-001', action: 'warn', reason: 'r' }] })).toThrow(
        "invalid --config: policy exception rule 'CT-NOPE-001' is not a registered rule id",
      );
      expect(() => parse({ exceptions: [{ action: 'warn', reason: 'r' }] })).toThrow(
        'invalid --config: policy exception rule',
      );
    });

    it('exception condition must be a policy condition when present', () => {
      expect(() =>
        parse({ exceptions: [{ rule: 'CT-INT-001', condition: 'bogus', action: 'warn', reason: 'r' }] }),
      ).toThrow("invalid --config: policy exception condition 'bogus' is not a policy condition");
      expect(() =>
        parse({ exceptions: [{ rule: 'CT-INT-001', condition: null, action: 'warn', reason: 'r' }] }),
      ).toThrow("invalid --config: policy exception condition 'null' is not a policy condition");
    });

    it('exception action must be block|warn|ignore', () => {
      expect(() =>
        parse({ exceptions: [{ rule: 'CT-INT-001', condition: 'new_failures', action: 'fail', reason: 'r' }] }),
      ).toThrow("invalid --config: policy exception 'action' must be block|warn|ignore");
    });

    it('exception reason is required and non-empty', () => {
      for (const reason of [undefined, '', '   ', 42]) {
        expect(() =>
          parse({
            exceptions: [{ rule: 'CT-INT-001', condition: 'new_failures', action: 'warn', reason }],
          }),
        ).toThrow("invalid --config: policy exception 'reason' must be a non-empty string");
      }
    });

    it('duplicate (rule, condition) pairs rejected (no first-match ambiguity)', () => {
      const exception = { rule: 'CT-INT-001', condition: 'new_failures', action: 'warn', reason: 'r' };
      expect(() => parse({ exceptions: [exception, exception] })).toThrow(
        "invalid --config: duplicate policy exception for rule 'CT-INT-001' condition 'new_failures'",
      );
    });

    it('duplicate rule-only exceptions rejected; rule-only + condition-specific is allowed', () => {
      const ruleOnly = { rule: 'CT-INT-001', action: 'warn', reason: 'r' };
      expect(() => parse({ exceptions: [ruleOnly, ruleOnly] })).toThrow(
        "invalid --config: duplicate policy exception for rule 'CT-INT-001'",
      );
      const cfg = parse({
        exceptions: [
          ruleOnly,
          { rule: 'CT-INT-001', condition: 'new_failures', action: 'ignore', reason: 'more specific' },
        ],
      });
      expect(cfg.policy?.exceptions).toHaveLength(2);
    });
  });

  it('parses valid exceptions (with and without condition)', () => {
    const cfg = parse({
      exceptions: [
        { rule: 'CT-INT-001', condition: 'new_failures', action: 'warn', reason: 'tracked in issue #1' },
        { rule: 'CT-INT-003', action: 'ignore', reason: 'rule-wide waiver' },
      ],
    });
    expect(cfg.policy?.exceptions).toEqual([
      { rule: 'CT-INT-001', condition: 'new_failures', action: 'warn', reason: 'tracked in issue #1' },
      { rule: 'CT-INT-003', action: 'ignore', reason: 'rule-wide waiver' },
    ]);
  });
});
