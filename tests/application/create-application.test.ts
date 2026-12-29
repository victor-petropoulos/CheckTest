/**
 * WP-02 task 5 — top-level composition factory createApplication().
 *
 * Pins that the single composition root wires a populated AdapterRegistry, a
 * populated RuleRegistry, and a CheckApplication service bound to those same
 * registry instances. Includes the §10 "new generic-app test with test
 * adapter": a test adapter registered on the composed registry is dispatchable
 * through the composed service.
 */

import type { Adapter } from '../../src/adapters/adapter';
import { AdapterRegistry } from '../../src/adapters/registry';
import { createApplication } from '../../src/application/composition';
import { CheckApplication } from '../../src/application/services';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { RuleRegistry } from '../../src/rules/registry';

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

const TEST_ADAPTER_ID = 'test-adapter';

function fixedAnalysis(): AnalysisOutput {
  return {
    subject: { id: 'subject-1', name: 'sample', file: 'sample.test.ts', language: 'test' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: {},
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

function testAdapter(collectAnalysis: Adapter['collectAnalysis']): Adapter {
  return {
    id: TEST_ADAPTER_ID,
    version: '0.0.0',
    language: 'test',
    extensions: ['.test.ts'],
    manifestSignatures: [],
    capabilities: { frameworks: ['test-framework'], assertionForms: ['expect-to-be'] },
    providerHints: [],
    collectAnalysis,
  };
}

describe('composition — createApplication (WP-02 task 5)', () => {
  it('wires an AdapterRegistry with typescriptAdapter + pythonAdapter, a RuleRegistry with all 10 built-in rules, and a CheckApplication', () => {
    const application = createApplication();

    expect(application.adapters).toBeInstanceOf(AdapterRegistry);
    expect(application.adapters.list().map((adapter) => adapter.id)).toEqual([
      'typescript-jest-adapter',
      'python-pytest-adapter',
    ]);

    expect(application.rules).toBeInstanceOf(RuleRegistry);
    expect(application.rules.allRules().map((rule) => rule.id)).toEqual(BUILT_IN_RULE_IDS);

    expect(application.service).toBeInstanceOf(CheckApplication);
  });

  it('returns fresh registries and a fresh service per call (no shared module-global state)', () => {
    const a = createApplication();
    const b = createApplication();
    expect(a.adapters).not.toBe(b.adapters);
    expect(a.rules).not.toBe(b.rules);
    expect(a.service).not.toBe(b.service);
  });

  it('wires the service to the composed registries: a test adapter registered on .adapters is dispatchable', async () => {
    const analysis = fixedAnalysis();
    const collect = jest.fn(() => analysis);
    const application = createApplication();
    application.adapters.register(testAdapter(collect));

    const response = await application.service.execute({
      testPath: 'sample.test.ts',
      adapterId: TEST_ADAPTER_ID,
      ruleIds: [],
    });

    expect(collect).toHaveBeenCalledWith('sample.test.ts', undefined);
    expect(response.analysis).toEqual(analysis);
    expect(response.report).toBe(JSON.stringify(analysis));
  });
});
