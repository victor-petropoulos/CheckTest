/**
 * CT-INT-005 known-noise pin (ADR-050 D-20261216-3).
 *
 * ADR-050 claims known-noise cases (e.g. DI-injected mocks) are "pinned by
 * fixture and absorbed by severity `warning` + the non-claim text". This suite
 * makes that claim true through the REAL pipeline (collectAnalysis →
 * evaluateRule) on a dedicated fixture, and pins the kill-switch absorption
 * path plus the non-blocking warning posture.
 */

import { join } from 'path';

import { collectAnalysis } from '../../src/adapters/typescript/collector';
import { TestType } from '../../src/core/analysis';
import { applyConfigToRule, parseConfig } from '../../src/core/config';
import { evaluateRule } from '../../src/core/evaluation';
import { RuleResult } from '../../src/core/result';
import { CT_INT_005 } from '../../src/rules/ct-int-005';

const FIXTURE = join(__dirname, '..', 'fixtures', 'ct-int-005', 'case-01-di-injected-mock', 'sample.test.ts');

const NON_CLAIM = 'This flag does not prove the patch fails';
const REMEDY = 'introduce a DI seam or add an interception self-test';

describe('CT-INT-005 known-noise: DI-injected mock fixture', () => {
  it('(a) collector fires mock_interception_unverified (present, count > 0)', () => {
    const collected = collectAnalysis(FIXTURE, TestType.UNIT);
    const record = collected.evidence['mock_interception_unverified'];
    expect(record).toBeDefined();
    const signal = record.mock_interception_unverified;
    expect(signal).toBeDefined();
    expect(signal!.count).toBeGreaterThan(0);
    expect(signal!.reasons.length).toBeGreaterThan(0);
  });

  it('(b) CT-INT-005 → FAIL with warning posture, non-claim and remedy text', () => {
    const collected = collectAnalysis(FIXTURE, TestType.UNIT);
    const { finding } = evaluateRule(CT_INT_005, collected);
    expect(finding).not.toBeNull();
    expect(finding!.result).toBe(RuleResult.FAIL);
    expect(finding!.reason).toContain(NON_CLAIM);
    expect(finding!.reason).toContain(REMEDY);
    expect(finding!.reason).toContain('mock_interception_unverified=');
  });

  it('(c) kill-switch config mock_dependency_flag: false absorbs the known-noise case → PASS', () => {
    const cfg = parseConfig(JSON.stringify({ rules: { 'CT-INT-005': { mock_dependency_flag: false } } }), [
      'CT-INT-005',
    ]);
    const configured = applyConfigToRule(CT_INT_005, cfg.rules['CT-INT-005']);
    const collected = collectAnalysis(FIXTURE, TestType.UNIT);
    const { finding } = evaluateRule(configured, collected);
    expect(finding).not.toBeNull();
    expect(finding!.result).toBe(RuleResult.PASS);
    expect(finding!.reason).toContain('mock_interception_unverified=0');
  });

  it('(d) warning severity metadata = non-blocking posture', () => {
    expect(CT_INT_005.severity).toBe('warning');
  });
});
