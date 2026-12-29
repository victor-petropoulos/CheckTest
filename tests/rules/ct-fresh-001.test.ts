/**
 * CT-FRESH-001 — external-artifact-freshness (RULE-4 / CT-INV-10).
 *
 * Advisory transparency matrix (Jev 2026-11-30, Q1 advisory_pass_indeterminate):
 *   every PRESENT external record KNOWN   → PASS (freshness decidable)
 *   any PRESENT record UNKNOWN/mismatched → INDETERMINATE, provider reasons verbatim
 *   no external evidence at all           → INDETERMINATE (required evidence absent)
 *   FAIL                                  → unreachable by construction
 *
 * Engine interaction pinned here: the step-4/5 gates apply only to the rule's
 * metric type (evaluation.ts:379-421), so a UNKNOWN line_coverage record is
 * stopped by the engine with its reason embedded verbatim, while a UNKNOWN
 * mutation_score record reaches the local hook.
 */

import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';

import { applyCoverageReport } from '../../src/providers/coverage';
import { applyMutationReport } from '../../src/providers/mutation';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { evaluateRule } from '../../src/core/evaluation';
import { RuleResult } from '../../src/core/result';
import { RuleLocalDecisionContext } from '../../src/core/rule';
import { CT_FRESH_001 } from '../../src/rules/ct-fresh-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-fresh-fixtures');

function tmpFile(name: string, content: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

const COVERAGE_MISMATCH_REASON = 'source revision mismatch: report rev-old != analyzed rev-new';
const COVERAGE_UNKNOWN_REASON = 'report revision unknown; freshness cannot be established';
const MUTATION_MISMATCH_REASON = 'mutation report revision rev1 does not match analyzed revision rev2';

function record(type: string, availability: Availability, reason?: string): EvidenceRecord {
  const known = availability === Availability.KNOWN;
  const rec: EvidenceRecord = {
    type: type as EvidenceRecord['type'],
    value: known ? (type === 'line_coverage' ? [1, 1] : { score: 1, detected: 1, valid: 1 }) : undefined,
    availability,
    provenance: Provenance.EXTERNAL,
    source: 'fixture-provider',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: known ? CollectionStatus.COMPLETE : CollectionStatus.UNAVAILABLE,
      supported_frameworks: [],
      supported_assertion_forms: [],
    },
  };
  if (reason !== undefined) rec.reason = reason;
  return rec;
}

function analysis(evidence: Record<string, EvidenceRecord>, testType: TestType = TestType.UNIT): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 's.test.ts', language: 'typescript' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: testType, source: ClassificationSource.EXPLICIT },
    },
    evidence,
    capabilities: { line_coverage: CapabilityStatus.AVAILABLE, mutation_score: CapabilityStatus.AVAILABLE },
  };
}

function analysisWith(file: string, testType: TestType = TestType.UNIT): AnalysisOutput {
  return {
    subject: { id: `${file}#file`, name: file, file, language: 'typescript', framework: 'jest', type: testType },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: testType, source: ClassificationSource.EXPLICIT },
    },
    evidence: {},
    capabilities: { typescript: CapabilityStatus.AVAILABLE },
    tests: [],
  };
}

function resultOf(evidence: Record<string, EvidenceRecord>, testType?: TestType): RuleResult | null {
  const { finding } = evaluateRule(CT_FRESH_001, analysis(evidence, testType));
  return finding === null ? null : finding.result;
}

const REAL_MUTATION_SAMPLE =
  '{"schemaVersion":"2","files":{"src/a.ts":{"language":"typescript","source":"function a() { return true; }","mutants":[{"id":"0","mutatorName":"BooleanLiteral","replacement":"false","location":{"start":{"line":2,"column":0},"end":{"line":2,"column":1}},"status":"Killed","coveredBy":["T1"],"killedBy":["T1"],"testsCompleted":1}]}},"testFiles":{"a.test.ts":{"tests":[{"id":"T1","name":"checks a","location":{"start":{"line":1,"column":0},"end":{"line":1,"column":8}}}]}}}';

describe('CT-FRESH-001 metadata', () => {
  it('is the execution/info/active external-artifact-freshness rule', () => {
    expect(CT_FRESH_001.id).toBe('CT-FRESH-001');
    expect(CT_FRESH_001.name).toBe('external-artifact-freshness');
    expect(CT_FRESH_001.category).toBe('execution');
    expect(CT_FRESH_001.severity).toBe('info');
    expect(CT_FRESH_001.status).toBe('active');
  });

  it('requires both existing external-evidence types (Jev Q2) and is file-level only', () => {
    expect(CT_FRESH_001.required_evidence).toEqual(['line_coverage', 'mutation_score']);
    expect(CT_FRESH_001.evaluation.metric).toBe('line_coverage');
    expect(CT_FRESH_001.thresholds_inert).toBe(true);
    expect(CT_FRESH_001.file_level_only).toBe(true);
  });

  it('passes validateRule (execution category derives the all-five applicability)', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_FRESH_001)).toEqual([]);
    expect(CT_FRESH_001.applies_to).toEqual([
      TestType.UNIT,
      TestType.COMPONENT,
      TestType.INTEGRATION,
      TestType.CONTRACT,
      TestType.E2E,
    ]);
  });
});

describe('CT-FRESH-001 verdicts', () => {
  it('(a) PASS when both present records are KNOWN', () => {
    const { finding } = evaluateRule(
      CT_FRESH_001,
      analysis({
        line_coverage: record('line_coverage', Availability.KNOWN),
        mutation_score: record('mutation_score', Availability.KNOWN),
      }),
    );
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('freshness decidable');
  });

  it('(b) INDETERMINATE quoting a UNKNOWN line_coverage freshness reason verbatim (engine guard)', () => {
    const { finding } = evaluateRule(
      CT_FRESH_001,
      analysis({
        line_coverage: record('line_coverage', Availability.UNKNOWN, COVERAGE_UNKNOWN_REASON),
        mutation_score: record('mutation_score', Availability.KNOWN),
      }),
    );
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain(COVERAGE_UNKNOWN_REASON);
  });

  it('(c) INDETERMINATE quoting a UNKNOWN mutation freshness reason verbatim (local hook)', () => {
    const { finding } = evaluateRule(
      CT_FRESH_001,
      analysis({
        line_coverage: record('line_coverage', Availability.KNOWN),
        mutation_score: record('mutation_score', Availability.UNKNOWN, MUTATION_MISMATCH_REASON),
      }),
    );
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain(MUTATION_MISMATCH_REASON);
  });

  it('(d) INDETERMINATE — engine required-evidence-absent path when nothing external is supplied', () => {
    const { finding } = evaluateRule(CT_FRESH_001, analysis({}));
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toBe(
      "CT-FRESH-001: required evidence 'line_coverage' is absent from the analysis envelope",
    );
  });

  it('PARTIAL/KNOWN coverage is freshness-decidable and reaches the hook as PASS', () => {
    const partial = { ...record('line_coverage', Availability.KNOWN) };
    partial.coverage = { ...partial.coverage, status: CollectionStatus.PARTIAL };
    const { finding } = evaluateRule(
      CT_FRESH_001,
      analysis({ line_coverage: partial, mutation_score: record('mutation_score', Availability.KNOWN) }),
    );
    expect(finding?.result).toBe(RuleResult.PASS);
  });

  it('(g) applies — not N/A — to every concrete test type on a decidable input', () => {
    for (const testType of [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E]) {
      expect(
        resultOf(
          {
            line_coverage: record('line_coverage', Availability.KNOWN),
            mutation_score: record('mutation_score', Availability.KNOWN),
          },
          testType,
        ),
      ).toBe(RuleResult.PASS);
    }
  });

  it('(e) never FAILs — engine matrix', () => {
    const matrix: Array<Record<string, EvidenceRecord>> = [
      {},
      { line_coverage: record('line_coverage', Availability.KNOWN) },
      { line_coverage: record('line_coverage', Availability.UNKNOWN, COVERAGE_MISMATCH_REASON) },
      { line_coverage: record('line_coverage', Availability.UNKNOWN) },
      { line_coverage: record('line_coverage', Availability.KNOWN, 'stray reason') },
      {
        line_coverage: record('line_coverage', Availability.KNOWN),
        mutation_score: record('mutation_score', Availability.UNKNOWN),
      },
      {
        line_coverage: record('line_coverage', Availability.KNOWN),
        mutation_score: record('mutation_score', Availability.NOT_APPLICABLE),
      },
    ];
    for (const evidence of matrix) {
      expect(resultOf(evidence)).not.toBe(RuleResult.FAIL);
    }
  });

  it('(e) never FAILs — direct hook invocation on hostile input', () => {
    const hostile: EvidenceRecord[] = [
      record('line_coverage', Availability.UNKNOWN),
      record('mutation_score', Availability.NOT_APPLICABLE),
      { ...record('mutation_score', Availability.UNKNOWN), reason: undefined },
    ];
    for (const rec of hostile) {
      const decision = CT_FRESH_001.local_decision!(
        {
          ...rec,
          rule: CT_FRESH_001,
          record: rec,
          metricRecord: rec,
          evidence: { line_coverage: record('line_coverage', Availability.KNOWN), mutation_score: rec },
          summary: analysis({}).analysis,
        } as RuleLocalDecisionContext,
        rec,
        CT_FRESH_001,
      );
      expect((decision as { result: RuleResult }).result).not.toBe(RuleResult.FAIL);
    }
  });
});

describe('CT-FRESH-001 real provider fixtures', () => {
  it('stale coverage report (revision mismatch) → INDETERMINATE quoting the provider reason verbatim', () => {
    const p = tmpFile('fresh-stale-coverage.json', JSON.stringify({ covered: { 's.test.ts': [1] } }));
    const out = applyCoverageReport(analysisWith('s.test.ts'), p, {
      source_revision: 'rev-old',
      analyzedRevision: 'rev-new',
    });
    expect(out.evidence.line_coverage.reason).toBe(COVERAGE_MISMATCH_REASON);
    out.evidence.mutation_score = record('mutation_score', Availability.KNOWN);

    const { finding } = evaluateRule(CT_FRESH_001, out);
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain(COVERAGE_MISMATCH_REASON);
  });

  it('stale mutation report alongside fresh coverage → INDETERMINATE quoting the provider reason verbatim', () => {
    const p = tmpFile('fresh-stale-mutation.json', REAL_MUTATION_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p, {
      mutationSourceRevision: 'rev1',
      analyzedRevision: 'rev2',
    });
    expect(out.evidence.mutation_score.reason).toBe(MUTATION_MISMATCH_REASON);
    out.evidence.line_coverage = record('line_coverage', Availability.KNOWN);

    const { finding } = evaluateRule(CT_FRESH_001, out);
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    // The local hook ran (mutation_score is not the metric, so no engine gate).
    expect(finding?.reason).toContain('external-artifact freshness undecidable');
    expect(finding?.reason).toContain(MUTATION_MISMATCH_REASON);
  });

  it('fresh coverage report + fresh mutation report → PASS via the hook', () => {
    const cov = tmpFile('fresh-coverage.json', JSON.stringify({ covered: { 'src/a.ts': [1, 1] } }));
    const mut = tmpFile('fresh-mutation.json', REAL_MUTATION_SAMPLE);
    let out = applyCoverageReport(analysisWith('src/a.ts'), cov, {
      source_revision: 'rev1',
      analyzedRevision: 'rev1',
    });
    out = applyMutationReport(out, mut, { mutationSourceRevision: 'rev1', analyzedRevision: 'rev1' });
    const { finding } = evaluateRule(CT_FRESH_001, out);
    expect(finding?.result).toBe(RuleResult.PASS);
  });
});
