/**
 * WP-02 task 4 — generic CheckApplication service exercised with a TEST ADAPTER
 * and a TEST RULE (no concrete built-ins): proves execute() dispatches through
 * the injected AdapterRegistry and evaluates through the injected RuleRegistry
 * (D13 exercised-path — a no-op stub fails).
 */

import type { Adapter } from '../../src/adapters/adapter';
import { AdapterRegistry } from '../../src/adapters/registry';
import { CheckApplication, createCheckApplication } from '../../src/application/services';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { UsageError } from '../../src/core/config';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { RuleMetadata, RuleStatus } from '../../src/core/rule';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import { RuleRegistry } from '../../src/rules/registry';

const TEST_ADAPTER_ID = 'test-adapter';

function fixedAnalysis(): AnalysisOutput {
  const record: EvidenceRecord = {
    type: 'assertion_count',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: CollectionStatus.COMPLETE,
      supported_frameworks: ['test-framework'],
      supported_assertion_forms: ['expect-to-be'],
    },
  };
  return {
    subject: { id: 'subject-1', name: 'sample', file: 'sample.test.ts', language: 'test' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

function testAdapter(id: string, collectAnalysis: Adapter['collectAnalysis']): Adapter {
  return {
    id,
    version: '0.0.0',
    language: 'test',
    extensions: ['.test.ts'],
    manifestSignatures: [],
    capabilities: { frameworks: ['test-framework'], assertionForms: ['expect-to-be'] },
    providerHints: [],
    collectAnalysis,
  };
}

function testRule(overrides: Partial<RuleMetadata> = {}): RuleMetadata {
  return {
    id: 'CT-TEST-001',
    name: 'test-rule',
    category: 'integrity',
    description: 'Test-only rule for the CheckApplication service test.',
    applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
    required_evidence: ['assertion_count'],
    analysis_scope: 'test-body',
    minimum_evidence_completeness: CollectionStatus.COMPLETE,
    unknown_evidence_policy: RuleResult.INDETERMINATE,
    conflicting_evidence_policy: RuleResult.INDETERMINATE,
    evaluation: { metric: 'assertion_count', pass_at_least: 1, fail_at_most: 0 },
    severity: 'error',
    status: RuleStatus.ACTIVE,
    version: '1.0',
    ...overrides,
  };
}

describe('CheckApplication (WP-02 task 4)', () => {
  it('execute() with a test adapter returns a CheckResponse whose report string is the JSON-serialized AnalysisOutput', async () => {
    const analysis = fixedAnalysis();
    const collect = jest.fn(() => analysis);
    const rule = testRule();
    const adapters = new AdapterRegistry();
    adapters.register(testAdapter(TEST_ADAPTER_ID, collect));
    const rules = new RuleRegistry();
    rules.registerRule(rule);
    const service = createCheckApplication({ adapters, rules });

    expect(service).toBeInstanceOf(CheckApplication);
    const response = await service.execute({
      testPath: 'sample.test.ts',
      adapterId: TEST_ADAPTER_ID,
      ruleIds: ['CT-TEST-001'],
    });

    expect(collect).toHaveBeenCalledWith('sample.test.ts', undefined);
    expect(response.analysis).toEqual(analysis);
    expect(response.report).toBe(JSON.stringify(analysis));
    expect(response.ruleEvaluations).toHaveLength(1);
    expect(response.ruleEvaluations[0].rule).toBe(rule);
    expect(response.ruleEvaluations[0].evaluation.status).toBe(EvaluationStatus.EVALUATED);
    expect(response.ruleEvaluations[0].evaluation.finding?.result).toBe(RuleResult.PASS);
    expect(response.ruleEvaluations[0].scopes).toHaveLength(1);
  });

  it('dispatches to the adapter registered under request.adapterId and forwards adapterOptions', async () => {
    const analysis = fixedAnalysis();
    const otherCollect = jest.fn(() => fixedAnalysis());
    const targetCollect = jest.fn(() => analysis);
    const adapters = new AdapterRegistry();
    adapters.register(testAdapter('other-adapter', otherCollect));
    adapters.register(testAdapter(TEST_ADAPTER_ID, targetCollect));
    const rules = new RuleRegistry();
    rules.registerRule(testRule());
    const service = new CheckApplication({ adapters, rules });
    const adapterOptions = { declaredType: TestType.UNIT };

    const response = await service.execute({
      testPath: 'sample.test.ts',
      adapterId: TEST_ADAPTER_ID,
      ruleIds: ['CT-TEST-001'],
      adapterOptions,
    });

    expect(otherCollect).not.toHaveBeenCalled();
    expect(targetCollect).toHaveBeenCalledWith('sample.test.ts', adapterOptions);
    expect(response.analysis).toEqual(analysis);
  });

  it('forwards explicitRuleIds so a DRAFT rule is evaluated only when named explicitly (D6)', async () => {
    const adapters = new AdapterRegistry();
    adapters.register(testAdapter(TEST_ADAPTER_ID, () => fixedAnalysis()));
    const rules = new RuleRegistry();
    rules.registerRule(testRule({ id: 'CT-TEST-002', status: RuleStatus.DRAFT }));
    const service = new CheckApplication({ adapters, rules });
    const request = { testPath: 'sample.test.ts', adapterId: TEST_ADAPTER_ID, ruleIds: ['CT-TEST-002'] };

    const notExplicit = await service.execute(request);
    expect(notExplicit.ruleEvaluations[0].evaluation.status).toBe(EvaluationStatus.FAILED);
    expect(notExplicit.ruleEvaluations[0].evaluation.finding).toBeNull();

    const explicit = await service.execute({ ...request, explicitRuleIds: ['CT-TEST-002'] });
    expect(explicit.ruleEvaluations[0].evaluation.status).toBe(EvaluationStatus.EVALUATED);
    expect(explicit.ruleEvaluations[0].evaluation.finding?.result).toBe(RuleResult.PASS);
  });

  it('throws when the requested adapter is not registered', () => {
    const service = new CheckApplication({ adapters: new AdapterRegistry(), rules: new RuleRegistry() });

    // execute() is synchronous (plan Revision 3 ruling #1).
    expect(() => service.execute({ testPath: 'sample.test.ts', adapterId: 'missing', ruleIds: [] })).toThrow(
      'Unsupported adapter: missing',
    );
  });

  it('throws UsageError with the CLI message when a requested rule is not registered', () => {
    const adapters = new AdapterRegistry();
    adapters.register(testAdapter(TEST_ADAPTER_ID, () => fixedAnalysis()));
    const service = new CheckApplication({ adapters, rules: new RuleRegistry() });

    expect(() =>
      service.execute({ testPath: 'sample.test.ts', adapterId: TEST_ADAPTER_ID, ruleIds: ['CT-NOPE-001'] }),
    ).toThrow(UsageError);
    expect(() =>
      service.execute({ testPath: 'sample.test.ts', adapterId: TEST_ADAPTER_ID, ruleIds: ['CT-NOPE-001'] }),
    ).toThrow("unknown --rule 'CT-NOPE-001'");
  });
});
