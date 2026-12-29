/**
 * CT-EXC-001 — broad exception assertion (contract §5 verdict matrix,
 * docs/rules/ct-exc-001-contract.md; design spec §4.3).
 *
 * The collector records, per declaration, the expected exception type for
 * exception-accepting assertions (`toThrow`, `rejects.toThrow`, `pytest.raises`,
 * `assertRaises`) as the additive, present-only `exception_specificity` field on
 * the `assertion_count` record. This rule is the reader that turns the field into
 * a verdict — and ONLY that: it never re-parses source.
 *
 * Verdict semantics (contract §5, ruling R6):
 *   PASS   — no broad assertion in the declaration (every exception assertion is
 *            `specific-subclass`, or the declaration has no recognized exception
 *            assertion) and the evidence is present, KNOWN, and complete.
 *   FAIL   — at least one broad assertion (`expected: 'omitted'` or
 *            `expected: 'base-class'`) is present AND decidable: `KNOWN`
 *            availability and a `COMPLETE` scan. Each finding names the assertion
 *            location and the expected type (or `omitted`). FAIL reports shape,
 *            not a defect claim.
 *   INDETERMINATE — a `dynamic`/non-literal expectation is present; required
 *            evidence is missing or `UNKNOWN`; coverage is below `COMPLETE`;
 *            evidence records conflict; a form is unsupported; or a declaration
 *            gap suppresses the subject-scope signal (F1 guard).
 *   N/A    — unreachable: applies_to is all five concrete test types, so
 *            engine step 2 never mismatches (CT-DEMO-001 is the N/A witness).
 *
 * R6 classifications:
 *   - `omitted` → broad → FAIL-eligible when KNOWN + COMPLETE
 *   - `base-class` → broad → FAIL-eligible when KNOWN + COMPLETE
 *   - `specific-subclass` → narrow → no FAIL contribution
 *   - `dynamic` → INDETERMINATE (forces INDETERMINATE for the declaration)
 *
 * R11: Per-assertion location — each broad or indeterminate assertion produces
 * its own finding whose `location` points at the assertion's call site.
 *
 * Precedence (§5.2): dynamic beats broad — a single dynamic assertion makes
 * the declaration INDETERMINATE even if another assertion in the same
 * declaration is broad.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { collectAnalysis } from '../../src/adapters/typescript/collector';
import { collectAnalysis as collectAnalysisPy } from '../../src/adapters/python/collector';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import {
  Availability,
  CollectionStatus,
  EvidenceConflict,
  EvidenceLocation,
  EvidenceRecord,
  ExceptionSpecificity,
  Provenance,
} from '../../src/core/evidence';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import { hasLocalDecisionHook, RuleMetadata } from '../../src/core/rule';
import { CT_EXC_001 } from '../../src/rules/ct-exc-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

interface Overrides {
  status?: AnalysisStatus;
  testType?: TestType;
  coverage?: CollectionStatus;
  availability?: Availability;
  conflicts?: EvidenceConflict[];
  exceptionSpecificity?: ExceptionSpecificity[] | null;
}

function record(o: Overrides = {}): EvidenceRecord {
  const rec: EvidenceRecord = {
    type: 'assertion_count',
    value: 1,
    availability: o.availability ?? Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: o.coverage ?? CollectionStatus.COMPLETE,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-throw'],
    },
    conflicts: o.conflicts,
  };
  // present-only: exception_specificity is set only when collector observed exception assertions
  if (o.exceptionSpecificity !== undefined && o.exceptionSpecificity !== null) {
    (rec as any).exception_specificity = o.exceptionSpecificity;
  }
  return rec;
}

function analysis(o: Overrides = {}): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: {
      status: o.status ?? AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: o.testType ?? TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record(o) },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

function findingOf(o: Overrides = {}) {
  return evaluateRule(CT_EXC_001, analysis(o)).finding;
}

function resultOf(o: Overrides = {}): RuleResult | null {
  return findingOf(o)?.result ?? null;
}

/** A per-declaration scope carrying exception_specificity (evaluateTests). */
function perDeclaration(spec: ExceptionSpecificity[] | null) {
  const out = analysis({ exceptionSpecificity: spec ?? undefined });
  out.tests = [
    {
      test: { id: 'sample.test.ts#it@1:0', name: 'case', line: 1, declaration: 'it' },
      analysis: out.analysis,
      declaration_gap: null,
      evidence: { assertion_count: record({ exceptionSpecificity: spec ?? undefined }) },
    },
  ];
  return evaluateTests(CT_EXC_001, out);
}

describe('CT-EXC-001 metadata (contract §3.2)', () => {
  it('passes validateRule with no errors', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_EXC_001)).toEqual([]);
  });

  it('has the proposed identity', () => {
    expect(CT_EXC_001.id).toBe('CT-EXC-001');
    expect(CT_EXC_001.name).toBe('broad-exception-assertion');
    expect(CT_EXC_001.category).toBe('integrity');
    expect(CT_EXC_001.severity).toBe('warning');
    expect(CT_EXC_001.status).toBe('active');
    expect(CT_EXC_001.version).toBe('1.0');
    expect(CT_EXC_001.analysis_scope).toBe('test-body');
  });

  it('applies to all five concrete test types', () => {
    expect([...CT_EXC_001.applies_to].sort()).toEqual(
      [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E].sort(),
    );
    expect(CT_EXC_001.applies_to).not.toContain(TestType.UNKNOWN);
  });

  it('requires only assertion_count; exception_specificity rides on that record (R9)', () => {
    expect(CT_EXC_001.required_evidence).toEqual(['assertion_count']);
    expect(CT_EXC_001.evaluation.metric).toBe('assertion_count');
  });

  it('declares COMPLETE minimum, INDETERMINATE policies, and inert thresholds with a local hook', () => {
    expect(CT_EXC_001.minimum_evidence_completeness).toBe(CollectionStatus.COMPLETE);
    expect(CT_EXC_001.unknown_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_EXC_001.conflicting_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_EXC_001.thresholds_inert).toBe(true);
    expect(hasLocalDecisionHook(CT_EXC_001)).toBe(true);
    expect(CT_EXC_001.local_decision).toBeDefined();
  });

  it('carries rationale, limitations and a docs reference', () => {
    expect(CT_EXC_001.rationale).toBeTruthy();
    expect(CT_EXC_001.limitations).toBeTruthy();
    expect(CT_EXC_001.docsUrl).toContain('ct-exc-001-contract');
  });
});

describe('CT-EXC-001 §5 PASS — no broad assertions', () => {
  it('PASS: declaration with no exception assertions (absent exception_specificity) → PASS', () => {
    const finding = findingOf({ exceptionSpecificity: null });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('no exception_specificity');
    expect(finding?.evaluation?.reason_code).toBe('EXC_NONE');
  });

  it('PASS: declaration with only specific-subclass assertions → PASS', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      },
    ];
    expect(resultOf({ exceptionSpecificity: spec })).toBe(RuleResult.PASS);
  });

  it('PASS: declaration with multiple specific-subclass assertions → PASS', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      },
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'ValueError',
        is_base_class: false,
        literal: true,
      },
    ];
    expect(resultOf({ exceptionSpecificity: spec })).toBe(RuleResult.PASS);
  });

  it('PASS: empty assertions list → PASS', () => {
    const spec: ExceptionSpecificity[] = [];
    expect(resultOf({ exceptionSpecificity: spec })).toBe(RuleResult.PASS);
  });
});

describe('CT-EXC-001 §5 FAIL — broad assertions (R6: omitted/base-class)', () => {
  it('FAIL: omitted expectation (toThrow() no arg) → FAIL with finding at assertion location', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = findingOf({ exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('broad');
    expect(finding?.reason).toContain('omitted');
    expect(finding?.evaluation?.reason_code).toBe('EXC_BROAD');
  });

  it('FAIL: explicit base-class (toThrow(Error)) → FAIL', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'base-class',
        expected_type: 'Error',
        is_base_class: true,
        literal: true,
      },
    ];
    const finding = findingOf({ exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('Error');
    expect(finding?.evaluation?.reason_code).toBe('EXC_BROAD');
  });

  it('FAIL: pytest.raises() no arg → FAIL', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'pytest.raises',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = findingOf({ exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.FAIL);
  });

  it('FAIL: pytest.raises(Exception) → FAIL', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'pytest.raises',
        expected: 'base-class',
        expected_type: 'Exception',
        is_base_class: true,
        literal: true,
      },
    ];
    const finding = findingOf({ exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.FAIL);
  });

  it('FAIL: two broad assertions → one declaration verdict (first broad wins)', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
      {
        form: 'toThrow',
        expected: 'base-class',
        expected_type: 'Error',
        is_base_class: true,
        literal: true,
      },
    ];
    const rows = perDeclaration(spec);
    expect(rows).toHaveLength(1); // one per declaration
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
  });

  it('FAIL finding has location at assertion call site (R11)', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
        location: { file: 'sample.test.ts', line: 1, column: 20 },
      },
    ];
    const finding = findingOf({ exceptionSpecificity: spec });
    // Location should be present when provided in the specificity
    expect(finding?.location).toBeDefined();
  });
});

describe('CT-EXC-001 §5 INDETERMINATE — dynamic and undecidable', () => {
  it('INDETERMINATE: dynamic expectation (toThrow(someVar)) → INDETERMINATE', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
      },
    ];
    expect(resultOf({ exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });

  it('INDETERMINATE: broad + dynamic in same declaration → INDETERMINATE (precedence §5.2)', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
      {
        form: 'toThrow',
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
      },
    ];
    expect(resultOf({ exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });

  it('INDETERMINATE: coverage below COMPLETE → INDETERMINATE (never FAIL on partial)', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    expect(resultOf({ coverage: CollectionStatus.PARTIAL, exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });

  it('INDETERMINATE: availability UNKNOWN → INDETERMINATE', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    expect(resultOf({ availability: Availability.UNKNOWN, exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });

  it('INDETERMINATE: conflicting evidence → INDETERMINATE', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const conflicts: EvidenceConflict[] = [
      { value: 0, source: 'stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' },
    ];
    expect(resultOf({ conflicts, exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });

  it('INDETERMINATE: UNKNOWN test type → INDETERMINATE', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    expect(resultOf({ testType: TestType.UNKNOWN, exceptionSpecificity: spec })).toBe(RuleResult.INDETERMINATE);
  });
});

describe('CT-EXC-001 centralized guards (evaluation.ts steps 4/5/6)', () => {
  it('coverage below COMPLETE is rejected at guard 4 before the hook', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = findingOf({ coverage: CollectionStatus.PARTIAL, exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('coverage.status PARTIAL');
    expect(finding?.reason).not.toContain('broad');
  });

  it('availability UNKNOWN is rejected at guard 5 before the hook', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = findingOf({ availability: Availability.UNKNOWN, exceptionSpecificity: spec });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('availability is UNKNOWN');
  });

  it('a record conflict resolves via conflicting_evidence_policy → INDETERMINATE', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = findingOf({
      conflicts: [{ value: 0, source: 'stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' }],
      exceptionSpecificity: spec,
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('conflicting evidence');
  });

  it('an absent metric record → INDETERMINATE (REQUIRED_EVIDENCE_MISSING path)', () => {
    const out = analysis({ exceptionSpecificity: null });
    out.evidence = {};
    expect(evaluateRule(CT_EXC_001, out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('FAILED analysis aborts at step 0 with no finding', () => {
    const out = analysis({
      exceptionSpecificity: [{ form: 'toThrow', expected: 'omitted', is_base_class: true, literal: false }],
    });
    out.analysis.status = AnalysisStatus.FAILED;
    expect(evaluateRule(CT_EXC_001, out).finding).toBeNull();
  });

  it('N/A is unreachable for every concrete type — engine step 2 never mismatches', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      },
    ];
    for (const testType of [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E]) {
      expect(resultOf({ testType, exceptionSpecificity: spec })).not.toBe(RuleResult.N_A);
    }
  });
});

describe('CT-EXC-001 per-declaration scope (evaluateTests)', () => {
  it('emits one EVALUATED row per declaration with the §5 verdict', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      },
    ];
    const rows = perDeclaration(spec);
    expect(rows).toHaveLength(1); // one per declaration
    expect(rows[0].status).toBe(EvaluationStatus.EVALUATED);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
    expect(rows[0].test?.id).toBe('sample.test.ts#it@1:0');
  });

  it('a dynamic assertion makes the declaration INDETERMINATE (precedence §5.2)', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
      {
        form: 'toThrow',
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
      },
    ];
    const rows = perDeclaration(spec);
    expect(rows).toHaveLength(1); // one per declaration
    expect(rows[0].finding?.result).toBe(RuleResult.INDETERMINATE);
  });
});

describe('CT-EXC-001 real collector probes (temp fixtures)', () => {
  const tempDirs: string[] = [];
  const JEST_IMPORT = "import { expect, it } from '@jest/globals';\n";

  function writeFixture(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'checktest-ct-exc-001-'));
    tempDirs.push(dir);
    const file = join(dir, 'sample.test.ts');
    writeFileSync(file, source, 'utf8');
    return file;
  }

  function writeFixturePy(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'checktest-ct-exc-001-py-'));
    tempDirs.push(dir);
    const file = join(dir, 'test_sample.py');
    writeFileSync(file, source, 'utf8');
    return file;
  }

  afterAll(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function declRecord(out: AnalysisOutput): EvidenceRecord {
    return (out.tests ?? [])[0].evidence.assertion_count;
  }

  // F1 guard test uses real fixture pattern (CT-INT-003 precedent: tests/rules/ct-int-003.test.ts:356-374)
  // The F1 guard operates via collector's allScanned gate → record availability/coverage → engine guards 4/5.
  // A gapped declaration suppresses subject-scope signal, yielding INDETERMINATE (no UNKNOWN laundering).
  it('subject scope under a gapped declaration → INDETERMINATE (never FAIL)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.skip('skipped', () => { expect(() => {}).toThrow(); });\n`),
      TestType.UNIT,
    );
    expect(evaluateRule(CT_EXC_001, out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('an ordinary declaration with toThrow() no arg → FAIL', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { expect(() => {}).toThrow(); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
    expect(rows[0].finding?.reason).toContain('omitted');
  });

  it('an ordinary declaration with toThrow(Error) → FAIL', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { expect(() => {}).toThrow(Error); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
    expect(rows[0].finding?.reason).toContain('base-class');
  });

  it('an ordinary declaration with toThrow(TypeError) → PASS', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { expect(() => {}).toThrow(TypeError); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.PASS);
  });

  it('an ordinary declaration with toThrow(someVar) → INDETERMINATE', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { const exc = TypeError; expect(() => {}).toThrow(exc); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('rejects.toThrow() no arg → FAIL', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', async () => { await expect(Promise.reject()).rejects.toThrow(); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
  });

  it('rejects.toThrow(Error) → FAIL', () => {
    const out = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it('works', async () => { await expect(Promise.reject()).rejects.toThrow(Error); });\n`,
      ),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
  });

  it('rejects.toThrow(TypeError) → PASS', () => {
    const out = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it('works', async () => { await expect(Promise.reject()).rejects.toThrow(TypeError); });\n`,
      ),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.PASS);
  });

  it('an ordinary declaration with no exception assertions → PASS', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('clean', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_EXC_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    expect(declRecord(out).exception_specificity).toBeUndefined();
  });

  it('Python pytest.raises(get_exc()) — call-expression arg is dynamic → INDETERMINATE (never FAIL)', () => {
    const out = collectAnalysisPy(
      writeFixturePy(
        'import pytest\n\n\ndef test_dynamic():\n    with pytest.raises(get_exc()):\n        raise ValueError("x")\n',
      ),
      { declaredType: TestType.UNIT },
    );
    const rows = evaluateTests(CT_EXC_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.INDETERMINATE);
    expect((out.tests ?? [])[0].evidence.assertion_count.exception_specificity?.[0]?.expected).toBe('dynamic');
  });
});

describe('CT-EXC-001 registration in the production CLI (explicit, no import side effect)', () => {
  const FIXTURE = join(__dirname, '..', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');

  function runInCli(argv: string[]): { code: number; report: { ruleResults: Array<{ rule_id: string }> } } {
    const chunks: string[] = [];
    const outSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
      return true;
    });
    const errSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      let code = -1;
      jest.isolateModules(() => {
        const cli = require('../../src/cli') as typeof import('../../src/cli');
        code = cli.main(['check', '--test', FIXTURE, '--type', 'UNIT', '--format', 'json', '--no-log', ...argv]);
      });
      return { code, report: JSON.parse(chunks.join('')) };
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  }

  it('--all-rules includes CT-EXC-001 in ruleResults', () => {
    const { code, report } = runInCli(['--all-rules']);
    expect(code).toBe(0);
    expect(report.ruleResults.some((r) => r.rule_id === 'CT-EXC-001')).toBe(true);
  });

  it('--rule CT-EXC-001 resolves on the production CLI', () => {
    const { code, report } = runInCli(['--rule', 'CT-EXC-001']);
    expect(code).toBe(0);
    expect(report.ruleResults[0].rule_id).toBe('CT-EXC-001');
  });
});

describe('CT-EXC-001 determinism', () => {
  it('two evaluations of the same envelope are byte-identical', () => {
    const spec: ExceptionSpecificity[] = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const out = analysis({ exceptionSpecificity: spec });
    expect(evaluateRule(CT_EXC_001, out)).toEqual(evaluateRule(CT_EXC_001, out));
  });
});

describe('CT-EXC-001 per-finding severity (WP3 task 4 — R10 one rule, two severities)', () => {
  it('a FAIL finding carries the rule severity warning (R4/R10)', () => {
    const out = analysis({ availability: Availability.KNOWN });
    out.evidence.assertion_count.exception_specificity = [
      {
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      },
    ];
    const finding = evaluateRule(CT_EXC_001, out).finding;
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.severity).toBe('warning');
    expect(finding?.severity).toBe(CT_EXC_001.severity);
  });

  it('verdicts with no tier claim carry NO severity field (present-only)', () => {
    // No broad assertion: PASS with no signal
    const out = analysis({ availability: Availability.KNOWN });
    out.evidence.assertion_count.exception_specificity = [
      {
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      },
    ];
    expect(evaluateRule(CT_EXC_001, out).finding?.severity).toBeUndefined();
  });
});

// Type-level assertion: the exported metadata satisfies RuleMetadata.
const _typed: RuleMetadata = CT_EXC_001;
void _typed;
