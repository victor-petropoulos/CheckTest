/**
 * WP3 task 8 — regression pins for the Phase 2 rule contracts and the Task 7
 * Python exception classifier edges.
 *
 * Every case runs the REAL adapters over real fixture files under
 * `tests/fixtures/wp3-task8/` (no mocks, no test-only backdoors): the collector
 * produces the normalized record and the shared engine (`evaluateTests`) turns
 * it into the per-declaration verdict, exactly as the CLI / integration suites
 * do.
 *
 * What is pinned here (contract semantics, not new behavior):
 *   - CT-INT-006 (`docs/rules/ct-int-006-contract.md` §3/§5): TS `it.skip` /
 *     `it.only` / `it.todo` and Python `pytest.mark.skip` / `skipif` / `xfail`
 *     plus `unittest.skip` / `skipIf` / `expectedFailure` carry the additive
 *     present-only `declaration_state`; an ordinary declaration carries none;
 *     a skip's existence is NEVER a FAIL (R3) — a TS modifier stays a
 *     declaration gap (INDETERMINATE at the completeness guard), while the
 *     Python unconditional-skip/xfail classifications are COMPLETE/KNOWN → PASS.
 *   - CT-DET-001 (`docs/rules/ct-det-001-contract.md` §2.1/§3.2): unseeded
 *     `Math.random()` → high-confidence signal → FAIL with the non-claim;
 *     a visible constant seed and `jest.useFakeTimers()` exempt the signal
 *     (R4) → PASS; a timing wait is informational-tier (R5) → PASS + info
 *     severity, never FAIL.
 *   - CT-EXC-001 (`docs/rules/ct-exc-001-contract.md` §5.1/§9, R6): omitted
 *     expectation and explicit base class → FAIL-eligible (EXC_BROAD);
 *     literal specific subclass → PASS (NO_BROAD_EXCEPTION); dynamic →
 *     INDETERMINATE (EXC_DYNAMIC, never FAIL and never a silent PASS).
 *   - Task 7 classifier edges (Python, both `pytest.raises` and `assertRaises`
 *     parity): `pytest.raises()` → omitted, `pytest.raises(ValueError)` →
 *     specific-subclass, `pytest.raises(Exception)` → base-class,
 *     `pytest.raises(get_exc())` / `pytest.raises(exc_type)` → dynamic.
 *
 * Ruling (cited, not re-litigated): `exception_specificity` is a
 * PER-DECLARATION field only — `docs/rules/ct-exc-001-contract.md:40`
 * ("additive field `exception_specificity` on the per-declaration
 * `assertion_count` record"). File-scope CT-EXC-001 PASS-by-design is
 * contract-conformant (§5 scope ladder: per-declaration verdicts come from
 * `evaluateTests`; the subject/file scope carries the aggregate only under the
 * F1 guard). The TS/Python file-level parity asymmetry is a T11 observation
 * and is NOT fixed here.
 */

import { join } from 'path';

import { collectAnalysis as collectAnalysisPy } from '../../src/adapters/python/collector';
import { collectAnalysis } from '../../src/adapters/typescript/collector';
import { EVIDENCE_ASSERTION_COUNT } from '../../src/adapters/typescript/support';
import { AnalysisOutput, TestType } from '../../src/core/analysis';
import {
  Availability,
  CollectionStatus,
  DeclarationState,
  EvidenceRecord,
  ExceptionSpecificity,
  NondeterminismSignal,
} from '../../src/core/evidence';
import { evaluateTests } from '../../src/core/evaluation';
import { RuleResult, TestEvaluation } from '../../src/core/result';
import { RuleMetadata } from '../../src/core/rule';
import { CT_DET_001 } from '../../src/rules/ct-det-001';
import { CT_EXC_001 } from '../../src/rules/ct-exc-001';
import { CT_INT_006 } from '../../src/rules/ct-int-006';

const FIXTURES = join(__dirname, '..', 'fixtures', 'wp3-task8');

function fixture(name: string): string {
  return join(FIXTURES, name);
}

/** Real TypeScript adapter over a real fixture file, declared UNIT. */
function collectTs(name: string): AnalysisOutput {
  return collectAnalysis(fixture(name), TestType.UNIT);
}

/** Real Python adapter over a real fixture file, declared UNIT. */
function collectPy(name: string): AnalysisOutput {
  return collectAnalysisPy(fixture(name), { declaredType: TestType.UNIT });
}

/** The per-declaration `assertion_count` record for one named declaration. */
function recordOf(output: AnalysisOutput, testName: string): EvidenceRecord {
  const scope = (output.tests ?? []).find((t) => t.test.name === testName);
  if (scope === undefined) throw new Error(`no declaration named ${testName}`);
  return scope.evidence[EVIDENCE_ASSERTION_COUNT];
}

/** The per-declaration evaluation row for one named declaration. */
function rowOf(rule: RuleMetadata, output: AnalysisOutput, testName: string): TestEvaluation {
  const row = evaluateTests(rule, output).find((r) => r.test?.name === testName);
  if (row === undefined) throw new Error(`no evaluation row for ${testName}`);
  return row;
}

/** The additive present-only fields, read structurally against the contract shape. */
function declarationStateOf(record: EvidenceRecord): DeclarationState | undefined {
  return (record as unknown as { declaration_state?: DeclarationState }).declaration_state;
}

function specificityOf(record: EvidenceRecord): ExceptionSpecificity[] | undefined {
  return (record as unknown as { exception_specificity?: ExceptionSpecificity[] }).exception_specificity;
}

function signalsOf(record: EvidenceRecord): NondeterminismSignal[] | undefined {
  return (record as unknown as { nondeterminism_signal?: NondeterminismSignal[] }).nondeterminism_signal;
}

describe('WP3 task 8 — CT-INT-006 declaration_state regression pins (contract §3/§5)', () => {
  const ts = collectTs('ts-declaration-states.test.ts');

  it('TS it.skip → declaration_state unconditional-skip (KNOWN) while the count record stays PARTIAL/UNKNOWN', () => {
    const record = recordOf(ts, 'skipped declaration');
    expect(declarationStateOf(record)).toEqual({
      classification: 'unconditional-skip',
      condition_evaluable: false,
      framework_form: 'it.skip',
      availability: Availability.KNOWN,
    });
    // Gap (a): the count itself is blocked by the executability gap.
    expect(record.value).toBeUndefined();
    expect(record.availability).toBe(Availability.UNKNOWN);
    expect(record.coverage.status).toBe(CollectionStatus.PARTIAL);
  });

  it('TS it.only → focused and it.todo → pending, each present-only with KNOWN state availability', () => {
    expect(declarationStateOf(recordOf(ts, 'focused declaration'))).toEqual({
      classification: 'focused',
      condition_evaluable: false,
      framework_form: 'it.only',
      availability: Availability.KNOWN,
    });
    expect(declarationStateOf(recordOf(ts, 'pending declaration'))).toEqual({
      classification: 'pending',
      condition_evaluable: false,
      framework_form: 'it.todo',
      availability: Availability.KNOWN,
    });
  });

  it('TS ordinary declaration carries NO declaration_state (present-only) → CT-INT-006 PASS as none', () => {
    const record = recordOf(ts, 'ordinary declaration');
    expect(declarationStateOf(record)).toBeUndefined();
    const row = rowOf(CT_INT_006, ts, 'ordinary declaration');
    expect(row.finding?.result).toBe(RuleResult.PASS);
    expect(row.finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_NONE');
  });

  it('TS modifier declarations stay INDETERMINATE at the completeness guard — never FAIL (R3)', () => {
    for (const name of ['skipped declaration', 'focused declaration', 'pending declaration']) {
      const row = rowOf(CT_INT_006, ts, name);
      expect(row.finding?.result).toBe(RuleResult.INDETERMINATE);
      expect(row.finding?.evaluation?.reason_code).toBe('EVIDENCE_INCOMPLETE');
    }
  });

  it('Python pytest.mark.skip / xfail / unittest.skip / unittest.expectedFailure → PASS classification (R3)', () => {
    const py = collectPy('py-declaration-states.py');
    const consistent: Array<[string, DeclarationState]> = [
      [
        'test_pytest_skip',
        {
          classification: 'unconditional-skip',
          condition_evaluable: false,
          framework_form: 'pytest.mark.skip',
          availability: Availability.KNOWN,
        },
      ],
      [
        'test_pytest_xfail',
        {
          classification: 'xfail',
          condition_evaluable: false,
          framework_form: 'pytest.mark.xfail',
          availability: Availability.KNOWN,
        },
      ],
      [
        'test_unit_skip',
        {
          classification: 'unconditional-skip',
          condition_evaluable: false,
          framework_form: 'unittest.skip',
          availability: Availability.KNOWN,
        },
      ],
      [
        'test_unit_expected_failure',
        {
          classification: 'xfail',
          condition_evaluable: false,
          framework_form: 'unittest.expectedFailure',
          availability: Availability.KNOWN,
        },
      ],
    ];
    for (const [name, state] of consistent) {
      expect(declarationStateOf(recordOf(py, name))).toEqual(state);
      const row = rowOf(CT_INT_006, py, name);
      expect(row.finding?.result).toBe(RuleResult.PASS);
      expect(row.finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_CONSISTENT');
    }
  });

  it('Python conditional skips (pytest.mark.skipif / unittest.skipIf) → conditional-uncertain INDETERMINATE with the verbatim condition', () => {
    const py = collectPy('py-declaration-states.py');
    for (const [name, form] of [
      ['test_pytest_skipif', 'pytest.mark.skipif'],
      ['test_unit_skipif', 'unittest.skipIf'],
    ] as const) {
      expect(declarationStateOf(recordOf(py, name))).toEqual({
        classification: 'conditional-uncertain',
        condition: '1 == 2',
        condition_evaluable: false,
        framework_form: form,
        availability: Availability.KNOWN,
      });
      const row = rowOf(CT_INT_006, py, name);
      expect(row.finding?.result).toBe(RuleResult.INDETERMINATE);
      expect(row.finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_CONDITIONAL_UNCERTAIN');
    }
  });

  it('Python ordinary declaration carries no declaration_state → CT-INT-006 PASS as none', () => {
    const py = collectPy('py-declaration-states.py');
    expect(declarationStateOf(recordOf(py, 'test_ordinary'))).toBeUndefined();
    expect(rowOf(CT_INT_006, py, 'test_ordinary').finding?.result).toBe(RuleResult.PASS);
  });

  it('a skip or modifier declaration is never a FAIL across both fixtures (R3 no manufactured negative)', () => {
    const tsVerdicts = evaluateTests(CT_INT_006, ts).map((r) => r.finding?.result);
    const pyVerdicts = evaluateTests(CT_INT_006, collectPy('py-declaration-states.py')).map((r) => r.finding?.result);
    for (const verdict of [...tsVerdicts, ...pyVerdicts]) {
      expect(verdict).not.toBe(RuleResult.FAIL);
    }
  });
});

describe('WP3 task 8 — CT-DET-001 nondeterminism tier regression pins (contract §2.1/§3.2)', () => {
  it('unseeded Math.random() → high-confidence signal → FAIL with the non-claim in the reason', () => {
    const out = collectTs('ts-unseeded-random.test.ts');
    const record = recordOf(out, 'reads unseeded randomness');
    expect(signalsOf(record)).toHaveLength(1);
    expect(signalsOf(record)![0]).toMatchObject({
      tier: 'high-confidence',
      signal_kind: 'unseeded_randomness',
      api: 'Math.random',
      exempt: false,
      exemption_decidable: true,
    });
    const row = rowOf(CT_DET_001, out, 'reads unseeded randomness');
    expect(row.finding?.result).toBe(RuleResult.FAIL);
    expect(row.finding?.evaluation?.reason_code).toBe('NONDET_HIGH_CONFIDENCE_SIGNAL');
    expect(row.finding?.severity).toBe('warning');
    // Contract §1 non-claim, in the rule's shipped wording (pinned by
    // tests/rules/ct-det-001.test.ts:209 and the rule's own description).
    expect(row.finding?.reason).toContain('a source signal is never proof of flakiness');
  });

  it('a visible constant seed exempts the randomness signal → PASS (R4)', () => {
    const out = collectTs('ts-seeded-random.test.ts');
    const record = recordOf(out, 'seeds the generator first');
    expect(signalsOf(record)).toHaveLength(1);
    expect(signalsOf(record)![0]).toMatchObject({
      tier: 'high-confidence',
      signal_kind: 'unseeded_randomness',
      exempt: true,
      exemption_decidable: true,
    });
    expect(signalsOf(record)![0].exemption_reason).toContain('seed');
    const row = rowOf(CT_DET_001, out, 'seeds the generator first');
    expect(row.finding?.result).toBe(RuleResult.PASS);
    expect(row.finding?.evaluation?.reason_code).toBe('NONDET_EXEMPT');
  });

  it('jest.useFakeTimers() exempts the wall-clock read → PASS (R4)', () => {
    const out = collectTs('ts-fake-timers.test.ts');
    const record = recordOf(out, 'uses fake timers before reading the clock');
    expect(signalsOf(record)).toHaveLength(1);
    expect(signalsOf(record)![0]).toMatchObject({
      tier: 'high-confidence',
      signal_kind: 'wall_clock_read',
      api: 'Date.now',
      exempt: true,
      exemption_decidable: true,
    });
    expect(signalsOf(record)![0].exemption_reason).toContain('useFakeTimers');
    const row = rowOf(CT_DET_001, out, 'uses fake timers before reading the clock');
    expect(row.finding?.result).toBe(RuleResult.PASS);
    expect(row.finding?.evaluation?.reason_code).toBe('NONDET_EXEMPT');
  });

  it('a timing wait is informational-tier → PASS with info severity, never FAIL (R5/R10)', () => {
    const out = collectTs('ts-informational-timing.test.ts');
    const record = recordOf(out, 'waits on a timer');
    expect(signalsOf(record)).toHaveLength(1);
    expect(signalsOf(record)![0]).toMatchObject({
      tier: 'informational',
      signal_kind: 'timing_wait',
      api: 'setTimeout',
    });
    const row = rowOf(CT_DET_001, out, 'waits on a timer');
    expect(row.finding?.result).toBe(RuleResult.PASS);
    expect(row.finding?.evaluation?.reason_code).toBe('NONDET_INFORMATIONAL_ONLY');
    // R10 one rule, two severities: the informational PASS carries the info tier.
    expect(row.finding?.severity).toBe('info');
  });

  it('the nondeterminism signal is per-declaration only — the file aggregate record carries none', () => {
    for (const name of ['ts-unseeded-random.test.ts', 'ts-informational-timing.test.ts']) {
      const out = collectTs(name);
      expect(signalsOf(out.evidence[EVIDENCE_ASSERTION_COUNT])).toBeUndefined();
    }
  });
});

describe('WP3 task 8 — CT-EXC-001 exception-specificity regression pins (contract §5.1/§9, R6)', () => {
  const ts = collectTs('ts-exception-edges.test.ts');

  it('TS omitted expectation → omitted (base-class default) → FAIL (EXC_BROAD)', () => {
    expect(specificityOf(recordOf(ts, 'omitted expectation'))).toEqual([
      expect.objectContaining({
        form: 'toThrow',
        expected: 'omitted',
        is_base_class: true,
        literal: false,
      }),
    ]);
    const row = rowOf(CT_EXC_001, ts, 'omitted expectation');
    expect(row.finding?.result).toBe(RuleResult.FAIL);
    expect(row.finding?.evaluation?.reason_code).toBe('EXC_BROAD');
    expect(row.finding?.severity).toBe('warning');
  });

  it('TS explicit base class → base-class → FAIL (EXC_BROAD)', () => {
    expect(specificityOf(recordOf(ts, 'explicit base class'))).toEqual([
      expect.objectContaining({
        form: 'toThrow',
        expected: 'base-class',
        expected_type: 'Error',
        is_base_class: true,
        literal: true,
      }),
    ]);
    const row = rowOf(CT_EXC_001, ts, 'explicit base class');
    expect(row.finding?.result).toBe(RuleResult.FAIL);
    expect(row.finding?.evaluation?.reason_code).toBe('EXC_BROAD');
  });

  it('TS specific subclass → narrow → PASS (NO_BROAD_EXCEPTION)', () => {
    expect(specificityOf(recordOf(ts, 'specific subclass'))).toEqual([
      expect.objectContaining({
        form: 'toThrow',
        expected: 'specific-subclass',
        expected_type: 'TypeError',
        is_base_class: false,
        literal: true,
      }),
    ]);
    const row = rowOf(CT_EXC_001, ts, 'specific subclass');
    expect(row.finding?.result).toBe(RuleResult.PASS);
    expect(row.finding?.evaluation?.reason_code).toBe('NO_BROAD_EXCEPTION');
  });

  it('TS dynamic expectation → dynamic → INDETERMINATE (EXC_DYNAMIC), never FAIL and never a silent PASS', () => {
    expect(specificityOf(recordOf(ts, 'dynamic expectation'))).toEqual([
      expect.objectContaining({
        form: 'toThrow',
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
      }),
    ]);
    const row = rowOf(CT_EXC_001, ts, 'dynamic expectation');
    expect(row.finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(row.finding?.evaluation?.reason_code).toBe('EXC_DYNAMIC');
  });

  it('file-scope verdicts are per-declaration-only: the aggregate record carries NO exception_specificity, so file-scope CT-EXC-001 PASSes by design', () => {
    // Ruling: contract line 40 — exception_specificity is an additive field on the
    // PER-DECLARATION assertion_count record. A file-scope PASS is therefore
    // contract-conformant and never overrides a per-declaration FAIL above.
    expect(specificityOf(ts.evidence[EVIDENCE_ASSERTION_COUNT])).toBeUndefined();
    // Every declaration's specificity lives on its own per-declaration record.
    for (const name of ['omitted expectation', 'explicit base class', 'specific subclass', 'dynamic expectation']) {
      expect(specificityOf(recordOf(ts, name))).toHaveLength(1);
    }
  });

  it('Python pytest.raises() classifications reach the same verdict matrix (omitted FAIL, specific PASS, base-class FAIL, dynamic INDETERMINATE)', () => {
    const py = collectPy('py-exception-edges.py');
    const expectations: Array<[string, string, RuleResult, string]> = [
      ['test_pytest_raises_omitted', 'omitted', RuleResult.FAIL, 'EXC_BROAD'],
      ['test_pytest_raises_specific', 'specific-subclass', RuleResult.PASS, 'NO_BROAD_EXCEPTION'],
      ['test_pytest_raises_base_class', 'base-class', RuleResult.FAIL, 'EXC_BROAD'],
      ['test_pytest_raises_dynamic_call', 'dynamic', RuleResult.INDETERMINATE, 'EXC_DYNAMIC'],
      ['test_pytest_raises_dynamic_var', 'dynamic', RuleResult.INDETERMINATE, 'EXC_DYNAMIC'],
    ];
    for (const [name, expected, verdict, reasonCode] of expectations) {
      expect(specificityOf(recordOf(py, name))?.[0]?.expected).toBe(expected);
      const row = rowOf(CT_EXC_001, py, name);
      expect(row.finding?.result).toBe(verdict);
      expect(row.finding?.evaluation?.reason_code).toBe(reasonCode);
    }
  });
});

describe('WP3 task 8 — Python exception classifier edges (Task 7): pytest.raises + assertRaises parity', () => {
  const py = collectPy('py-exception-edges.py');

  const classifierEdges: Array<
    [string, ExceptionSpecificity['form'], ExceptionSpecificity['expected'], string | undefined]
  > = [
    ['test_pytest_raises_omitted', 'pytest.raises', 'omitted', undefined],
    ['test_pytest_raises_specific', 'pytest.raises', 'specific-subclass', 'ValueError'],
    ['test_pytest_raises_base_class', 'pytest.raises', 'base-class', 'Exception'],
    ['test_pytest_raises_dynamic_call', 'pytest.raises', 'dynamic', undefined],
    ['test_pytest_raises_dynamic_var', 'pytest.raises', 'dynamic', undefined],
    ['test_assert_raises_omitted', 'assertRaises', 'omitted', undefined],
    ['test_assert_raises_specific', 'assertRaises', 'specific-subclass', 'ValueError'],
    ['test_assert_raises_base_class', 'assertRaises', 'base-class', 'Exception'],
    ['test_assert_raises_dynamic', 'assertRaises', 'dynamic', undefined],
  ];

  it.each(classifierEdges)('%s → form %s, expected %s', (name, form, expected, expectedType) => {
    const spec = specificityOf(recordOf(py, name))?.[0];
    expect(spec).toBeDefined();
    expect(spec!.form).toBe(form);
    expect(spec!.expected).toBe(expected);
    expect(spec!.expected_type).toBe(expectedType);
    // Derivations required by the R6 classifier: omitted is the framework
    // default broad base; an explicit base class is broad and literal; a
    // specific subclass is literal and narrow; dynamic is neither.
    expect(spec!.is_base_class).toBe(expected === 'omitted' || expected === 'base-class');
    expect(spec!.literal).toBe(expected === 'base-class' || expected === 'specific-subclass');
  });

  it('assertRaises verdicts mirror the pytest.raises verdicts for every R6 classification', () => {
    const parity: Array<[string, string]> = [
      ['test_pytest_raises_omitted', 'test_assert_raises_omitted'],
      ['test_pytest_raises_specific', 'test_assert_raises_specific'],
      ['test_pytest_raises_base_class', 'test_assert_raises_base_class'],
      ['test_pytest_raises_dynamic_call', 'test_assert_raises_dynamic'],
    ];
    for (const [pytestName, assertName] of parity) {
      const pytestVerdict = rowOf(CT_EXC_001, py, pytestName).finding?.result;
      const assertVerdict = rowOf(CT_EXC_001, py, assertName).finding?.result;
      expect(assertVerdict).toBe(pytestVerdict);
    }
  });
});
