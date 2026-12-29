/**
 * WP-02 task 2 — composition module factory tests.
 *
 * The composition module is the only place in src/ that imports concrete
 * adapters/rules, so its factories are what the application service and CLI
 * consume. These tests pin that each factory returns a POPULATED registry and
 * a FRESH instance per call (no shared module-global state).
 */

import { AdapterRegistry } from '../../src/adapters/registry';
import { RuleRegistry } from '../../src/rules/registry';
import { createBuiltInAdapterRegistry, createBuiltInRuleRegistry } from '../../src/application/composition';

/** The 10 built-in rule ids, in the registration order mirrored from src/cli.ts main(). */
const BUILT_IN_RULE_IDS = [
  'CT-INT-001',
  'CT-INT-003',
  'CT-INT-004',
  'CT-INT-005',
  'CT-COV-001',
  'CT-MUT-001',
  'CT-FRESH-001',
  'CT-INT-006',
  'CT-DET-001',
  'CT-EXC-001',
];

describe('composition — createBuiltInAdapterRegistry', () => {
  it('returns an AdapterRegistry with the TypeScript and Python adapters registered', () => {
    const registry = createBuiltInAdapterRegistry();
    expect(registry).toBeInstanceOf(AdapterRegistry);
    expect(registry.list().map((adapter) => adapter.id)).toEqual(['typescript-jest-adapter', 'python-pytest-adapter']);
  });

  it('returns a fresh instance per call (no shared global state)', () => {
    const a = createBuiltInAdapterRegistry();
    const b = createBuiltInAdapterRegistry();
    expect(a).not.toBe(b);
    const ts = a.get('typescript-jest-adapter');
    expect(ts).toBeDefined();
    a.register({ ...ts!, id: 'test-only-adapter' });
    expect(a.has('test-only-adapter')).toBe(true);
    expect(b.has('test-only-adapter')).toBe(false);
  });
});

describe('composition — createBuiltInRuleRegistry', () => {
  it('returns a RuleRegistry with all 10 built-in rules registered', () => {
    const registry = createBuiltInRuleRegistry();
    expect(registry).toBeInstanceOf(RuleRegistry);
    expect(registry.allRules().map((rule) => rule.id)).toEqual(BUILT_IN_RULE_IDS);
  });

  it('returns a fresh instance per call (no shared global state)', () => {
    const a = createBuiltInRuleRegistry();
    const b = createBuiltInRuleRegistry();
    expect(a).not.toBe(b);
    const rule = a.getRule('CT-INT-001');
    expect(rule).toBeDefined();
    a.registerRule({ ...rule!, id: 'CT-TST-001' });
    expect(a.getRule('CT-TST-001')).toBeDefined();
    expect(b.getRule('CT-TST-001')).toBeUndefined();
  });
});
