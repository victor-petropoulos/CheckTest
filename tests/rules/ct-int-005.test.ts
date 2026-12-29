/**
 * CT-INT-005 — mock-interception-unverified reporting.
 *
 * ADR-050: verdict at count > 0 is FAIL with severity warning; the reason text
 * carries the non-claim + remedy text. Kill-switch `mock_dependency_flag: false`
 * disables the rule locally.
 */

import { join } from 'path';

import { collectAnalysis } from '../../src/adapters/typescript/collector';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceConflict, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { applyConfigToRule, parseConfig } from '../../src/core/config';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import { RuleMetadata } from '../../src/core/rule';
import { CT_INT_005 } from '../../src/rules/ct-int-005';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

const MOCK_REASON = 'assertion depends on a mock; interception effectiveness cannot be verified statically';

interface MockIntercept {
  count: number;
  reasons: string[];
}

interface Overrides {
  status?: AnalysisStatus;
  testType?: TestType;
  coverage?: CollectionStatus;
  availability?: Availability;
  value?: unknown;
  mockIntercept?: MockIntercept;
  conflicts?: EvidenceConflict[];
}

function analysis(o: Overrides = {}): AnalysisOutput {
  const coverage = o.coverage ?? CollectionStatus.COMPLETE;
  const record: EvidenceRecord = {
    type: 'assertion_count',
    value: o.value ?? 1,
    availability: o.availability ?? Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: coverage,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-be'],
    },
    conflicts: o.conflicts,
  };
  if (o.mockIntercept !== undefined) {
    record.mock_interception_unverified = o.mockIntercept;
  }
  const signal: EvidenceRecord = {
    ...record,
    type: 'mock_interception_unverified',
    value: o.mockIntercept?.count ?? 0,
    mock_interception_unverified: o.mockIntercept ?? { count: 0, reasons: [] },
  };
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: {
      status: o.status ?? AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: o.testType ?? TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record, mock_interception_unverified: signal },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

function evaluationOf(overrides: Overrides) {
  return evaluateRule(CT_INT_005, analysis(overrides));
}

function resultOf(overrides: Overrides): RuleResult | null {
  const { finding } = evaluationOf(overrides);
  return finding === null ? null : finding.result;
}

describe('CT-INT-005 metadata', () => {
  it('applies to all five concrete test types and never to UNKNOWN', () => {
    expect([...CT_INT_005.applies_to].sort()).toEqual(
      [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E].sort(),
    );
    expect(CT_INT_005.applies_to).not.toContain(TestType.UNKNOWN);
  });

  it('requires assertion_count and mock_interception_unverified, test-body scope, COMPLETE minimum', () => {
    expect(CT_INT_005.required_evidence).toEqual(['assertion_count', 'mock_interception_unverified']);
    expect(CT_INT_005.analysis_scope).toBe('test-body');
    expect(CT_INT_005.minimum_evidence_completeness).toBe(CollectionStatus.COMPLETE);
    expect(CT_INT_005.unknown_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_INT_005.conflicting_evidence_policy).toBe(RuleResult.INDETERMINATE);
  });

  it('is the warning/active mock-interception-unverified rule', () => {
    expect(CT_INT_005.id).toBe('CT-INT-005');
    expect(CT_INT_005.name).toBe('mock-interception-unverified');
    expect(CT_INT_005.category).toBe('integrity');
    expect(CT_INT_005.severity).toBe('warning');
    expect(CT_INT_005.status).toBe('active');
  });

  it('passes validateRule with a local decision hook present', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_INT_005)).toEqual([]);
  });

  it('is deterministic: identical input → identical finding', () => {
    const input = analysis({ mockIntercept: { count: 1, reasons: [MOCK_REASON] } });
    expect(evaluateRule(CT_INT_005, input)).toEqual(evaluateRule(CT_INT_005, input));
  });
});

describe('CT-INT-005 verdicts — the local decision matrix', () => {
  it('PASS: field absent (no mock_interception_unverified) → reason cites count 0', () => {
    const { finding } = evaluationOf({});
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('mock_interception_unverified=0');
  });

  it('PASS: field present with count 0 — reason cites count 0', () => {
    const { finding } = evaluationOf({ mockIntercept: { count: 0, reasons: [] } });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('mock_interception_unverified=0');
  });

  it('FAIL: count > 0 with COMPLETE coverage — reason contains non-claim + remedy text', () => {
    const { finding } = evaluationOf({
      mockIntercept: { count: 1, reasons: [MOCK_REASON] },
    });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('mock_interception_unverified=1');
    expect(finding?.reason).toContain(MOCK_REASON);
    expect(finding?.reason).toContain('This flag does not prove the patch fails');
    expect(finding?.reason).toContain('introduce a DI seam or add an interception self-test');
  });

  it('FAIL: a positive count without a reasons list still fails with non-claim + remedy text', () => {
    const { finding } = evaluationOf({ mockIntercept: { count: 1, reasons: [] } });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('mock_interception_unverified=1');
    expect(finding?.reason).toContain('no collector reason recorded');
    expect(finding?.reason).toContain('This flag does not prove the patch fails');
  });

  it('INDETERMINATE: UNAVAILABLE availability on the signal record routes through unknown_evidence_policy', () => {
    const { finding } = evaluationOf({
      coverage: CollectionStatus.UNAVAILABLE,
      availability: Availability.UNKNOWN,
      mockIntercept: { count: 1, reasons: [MOCK_REASON] },
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('availability is UNKNOWN');
  });

  it('INDETERMINATE: unknown availability routes through unknown_evidence_policy', () => {
    const { finding } = evaluationOf({
      availability: Availability.UNKNOWN,
      mockIntercept: { count: 1, reasons: [MOCK_REASON] },
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('availability is UNKNOWN');
  });

  it('INDETERMINATE: absent signal on an unknown scope cites the supplied assertion_count record (F3)', () => {
    const envelope = analysis({ availability: Availability.UNKNOWN });
    delete envelope.evidence.mock_interception_unverified;
    const { finding } = evaluateRule(CT_INT_005, envelope);
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain("availability is UNKNOWN for 'assertion_count'");
    expect(finding?.reason).not.toContain("for 'mock_interception_unverified'");
  });

  it('INDETERMINATE: conflicting evidence routes through conflicting_evidence_policy', () => {
    const conflicts: EvidenceConflict[] = [
      { value: 2, source: 'regex-stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' },
    ];
    const { finding } = evaluationOf({ conflicts, mockIntercept: { count: 1, reasons: [MOCK_REASON] } });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('conflicting evidence');
  });

  it('INDETERMINATE: UNKNOWN test type — applicability cannot be decided', () => {
    expect(resultOf({ testType: TestType.UNKNOWN })).toBe(RuleResult.INDETERMINATE);
  });

  it("N/A: a concrete type outside a derived rule's applies_to", () => {
    const unitOnly: RuleMetadata = { ...CT_INT_005, applies_to: [TestType.UNIT] };
    const { finding } = evaluateRule(unitOnly, analysis({ testType: TestType.COMPONENT }));
    expect(finding?.result).toBe(RuleResult.N_A);
    expect(finding?.reason).toContain('applicability');
  });

  it('FAILED analysis: no verdict at all — status FAILED, finding null', () => {
    const evaluation = evaluationOf({ status: AnalysisStatus.FAILED });
    expect(evaluation.status).toBe(EvaluationStatus.FAILED);
    expect(evaluation.finding).toBeNull();
  });

  it('applies — not N/A — to every concrete test type', () => {
    for (const testType of [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E]) {
      expect(resultOf({ testType, mockIntercept: { count: 0, reasons: [] } })).toBe(RuleResult.PASS);
    }
  });
});

describe('CT-INT-005 kill-switch — mock_dependency_flag: false disables', () => {
  const failing: Overrides = { mockIntercept: { count: 1, reasons: [MOCK_REASON] } };

  it('default (flag ON): count > 0 → FAIL', () => {
    expect(resultOf(failing)).toBe(RuleResult.FAIL);
  });

  it('config mock_dependency_flag: false → signal ignored, PASS with count 0', () => {
    const cfg = parseConfig(JSON.stringify({ rules: { 'CT-INT-005': { mock_dependency_flag: false } } }), [
      'CT-INT-005',
    ]);
    const configured = applyConfigToRule(CT_INT_005, cfg.rules['CT-INT-005']);
    const { finding } = evaluateRule(configured, analysis(failing));
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('mock_interception_unverified=0');
  });
});

describe('CT-INT-005 real fixture — standard assertion through collectAnalysis', () => {
  const fixture = join(__dirname, '..', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');

  it('count 0 → PASS (no mocks in standard assertion)', () => {
    const collected = collectAnalysis(fixture, TestType.UNIT);
    const { finding } = evaluateRule(CT_INT_005, collected);
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('mock_interception_unverified=0');
  });
});
