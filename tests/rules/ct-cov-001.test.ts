import { evaluateRule } from '../../src/core/evaluation';
import { createDefaultRuleRegistry } from '../../src/rules/registry';
import { CT_COV_001 } from '../../src/rules/ct-cov-001';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { EvaluationStatus, RuleResult } from '../../src/core/result';

interface Overrides {
  status?: AnalysisStatus;
  testType?: TestType;
  coverage?: CollectionStatus;
  availability?: Availability;
  value?: unknown;
}

function analysis(o: Overrides = {}): AnalysisOutput {
  const coverage = o.coverage ?? CollectionStatus.COMPLETE;
  const record: EvidenceRecord = {
    type: 'line_coverage',
    value: o.value,
    availability: o.availability ?? (o.value === undefined ? Availability.UNKNOWN : Availability.KNOWN),
    provenance: Provenance.EXTERNAL,
    source: 'coverage',
    collector_version: '1.0.0',
    scope: 'test-body',
    coverage: {
      status: coverage,
      supported_frameworks: [],
      supported_assertion_forms: [],
    },
  };
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: {
      status: o.status ?? AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: o.testType ?? TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { line_coverage: record },
    capabilities: { line_coverage: CapabilityStatus.AVAILABLE },
  };
}

function resultOf(overrides: Overrides): RuleResult | null {
  const { finding } = evaluateRule(CT_COV_001, analysis(overrides));
  return finding === null ? null : finding.result;
}

describe('CT-COV-001 metadata', () => {
  it('requires line_coverage, test-body scope, COMPLETE minimum, INDETERMINATE policies', () => {
    expect(CT_COV_001.required_evidence).toEqual(['line_coverage']);
    expect(CT_COV_001.analysis_scope).toBe('test-body');
    expect(CT_COV_001.minimum_evidence_completeness).toBe(CollectionStatus.COMPLETE);
    expect(CT_COV_001.unknown_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_COV_001.conflicting_evidence_policy).toBe(RuleResult.INDETERMINATE);
  });

  it('uses thresholds pass >= 1 / fail <= 0', () => {
    expect(CT_COV_001.evaluation).toEqual({ metric: 'line_coverage', pass_at_least: 1, fail_at_most: 0 });
  });

  it('severity warning, status active', () => {
    expect(CT_COV_001.severity).toBe('warning');
    expect(CT_COV_001.status).toBe('active');
  });

  it('description names exact numeric per-declaration precondition', () => {
    expect(CT_COV_001.description).toContain('--per-test-run');
    expect(CT_COV_001.description).toContain('--coverage-map');
    expect(CT_COV_001.description).toContain('KNOWN + COMPLETE');
    expect(CT_COV_001.description).toContain('Never asserts that a specific test body executed.');
  });

  it('rationale names exact numeric per-declaration precondition', () => {
    expect(CT_COV_001.rationale).toContain('--per-test-run');
    expect(CT_COV_001.rationale).toContain('--coverage-map');
    expect(CT_COV_001.rationale).toContain('KNOWN + COMPLETE');
  });
});

describe('CT-COV-001 verdicts (active: file-level mapped coverage)', () => {
  it('active: line_coverage KNOWN 1 -> PASS', () => {
    expect(resultOf({ value: 1 })).toBe(RuleResult.PASS);
  });

  it('active: line_coverage KNOWN 0 + COMPLETE -> FAIL', () => {
    expect(resultOf({ value: 0 })).toBe(RuleResult.FAIL);
  });

  it('active: UNKNOWN availability -> INDETERMINATE', () => {
    expect(
      resultOf({ availability: Availability.UNKNOWN, value: undefined, coverage: CollectionStatus.UNAVAILABLE }),
    ).toBe(RuleResult.INDETERMINATE);
  });

  // F3 fail-closed C8 shape: a missing/malformed `coveredLines` array yields
  // availability UNKNOWN / status UNAVAILABLE / value [] — an empty value must
  // not be thresholded as a measured zero, so the verdict stays INDETERMINATE.
  it('active: UNKNOWN + UNAVAILABLE + value [] (fail-closed c8 record) -> INDETERMINATE, never FAIL', () => {
    const result = resultOf({ availability: Availability.UNKNOWN, value: [], coverage: CollectionStatus.UNAVAILABLE });
    expect(result).toBe(RuleResult.INDETERMINATE);
    expect(result).not.toBe(RuleResult.FAIL);
  });

  it('active: KNOWN + COMPLETE + raw non-numeric array -> INDETERMINATE (arrays are never thresholded)', () => {
    // Contrast row: even a KNOWN + COMPLETE array (the unmapped raw-array shape)
    // cannot reach the numeric step, so a fail-closed [] can never become FAIL.
    expect(resultOf({ availability: Availability.KNOWN, value: [], coverage: CollectionStatus.COMPLETE })).toBe(
      RuleResult.INDETERMINATE,
    );
  });

  it('active: PARTIAL coverage -> INDETERMINATE (step 4 blocks before numeric)', () => {
    expect(resultOf({ coverage: CollectionStatus.PARTIAL, value: 0 })).toBe(RuleResult.INDETERMINATE);
    expect(resultOf({ coverage: CollectionStatus.PARTIAL, value: 1 })).toBe(RuleResult.INDETERMINATE);
  });

  it('active: missing evidence record -> INDETERMINATE', () => {
    const a = analysis({});
    delete (a.evidence as any).line_coverage;
    const { finding } = evaluateRule(CT_COV_001, a);
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('active: FAILED abort -> no finding', () => {
    expect(resultOf({ status: AnalysisStatus.FAILED, value: 0 })).toBeNull();
  });

  it('active: complete FAIL-worthy coverage (line_coverage 0, COMPLETE) -> FAIL finding', () => {
    const evaluation = evaluateRule(CT_COV_001, analysis({ value: 0 }));
    expect(evaluation.status).toBe(EvaluationStatus.EVALUATED);
    expect(evaluation.finding?.result).toBe(RuleResult.FAIL);
  });
});

describe('registry', () => {
  it('registers and returns CT-COV-001', () => {
    const registry = createDefaultRuleRegistry();
    registry.registerRule(CT_COV_001);
    expect(registry.getRule(CT_COV_001.id)).toBe(CT_COV_001);
  });
});
