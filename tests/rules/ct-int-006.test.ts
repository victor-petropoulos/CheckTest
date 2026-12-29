/**
 * CT-INT-006 — declaration-state classification (contract §5 verdict matrix,
 * docs/rules/ct-int-006-contract.md; design spec §4.1.5).
 *
 * The decision matrix pins the rule-local verdict AFTER the shared engine
 * guards (steps 0-6 unchanged — rejected: editing evaluation.ts):
 *   - PASS   = an internally consistent, directly observed classification
 *              (unconditional-skip / conditional-skip with an evaluable
 *              condition / xfail / focused / pending / none). A skip's mere
 *              existence is NEVER a FAIL (R3).
 *   - FAIL   = a within-declaration classification contradiction ONLY — the
 *              framework form and the recorded classification cannot both hold
 *              (the `it.skip(...).only`-style impossible combo, §5).
 *   - INDETERMINATE = conditional-uncertain (condition not statically
 *              evaluable), a state whose own availability tier is not KNOWN,
 *              or any centralized guard (coverage below COMPLETE, availability
 *              not KNOWN, record conflict, absent metric, UNKNOWN test type).
 *   - N/A    = unreachable: applies_to is all five concrete types, so engine
 *              step 2 never mismatches (CT-DEMO-001 is the N/A witness).
 *
 * Fixture convention (facts report Fact 2): rule unit tests use inline
 * `AnalysisOutput` envelopes; the real-collector probes write temp fixtures
 * outside the repo (pattern of tests/adapters/declaration-state.test.ts).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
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
import {
  Availability,
  CollectionStatus,
  DeclarationState,
  EvidenceConflict,
  EvidenceRecord,
  Provenance,
} from '../../src/core/evidence';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import { hasLocalDecisionHook, RuleMetadata } from '../../src/core/rule';
import { CT_INT_006 } from '../../src/rules/ct-int-006';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

interface Overrides {
  status?: AnalysisStatus;
  testType?: TestType;
  coverage?: CollectionStatus;
  availability?: Availability;
  conflicts?: EvidenceConflict[];
  state?: DeclarationState | null;
}

function state(overrides: Partial<DeclarationState> = {}): DeclarationState {
  return {
    classification: 'unconditional-skip',
    condition_evaluable: false,
    framework_form: 'it.skip',
    availability: Availability.KNOWN,
    ...overrides,
  };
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
      supported_assertion_forms: ['expect-to-be'],
    },
    conflicts: o.conflicts,
  };
  // present-only: declaration_state is set only when a case passes one.
  if (o.state !== undefined && o.state !== null) {
    rec.declaration_state = o.state;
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
  return evaluateRule(CT_INT_006, analysis(o)).finding;
}

function resultOf(o: Overrides = {}): RuleResult | null {
  return findingOf(o)?.result ?? null;
}

/** A per-declaration scope carrying one declaration_state (evaluateTests). */
function perDeclaration(stateValue?: DeclarationState | null) {
  const out = analysis({ state: stateValue });
  out.tests = [
    {
      test: { id: 'sample.test.ts#it@1:0', name: 'case', line: 1, declaration: 'it' },
      analysis: out.analysis,
      declaration_gap: null,
      evidence: { assertion_count: record({ state: stateValue }) },
    },
  ];
  return evaluateTests(CT_INT_006, out);
}

describe('CT-INT-006 metadata (contract §3.2)', () => {
  it('passes validateRule with no errors', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_INT_006)).toEqual([]);
  });

  it('is the declaration-state rule with the proposed identity', () => {
    expect(CT_INT_006.id).toBe('CT-INT-006');
    expect(CT_INT_006.name).toBe('declaration-state-classification');
    expect(CT_INT_006.category).toBe('integrity');
    expect(CT_INT_006.severity).toBe('warning');
    expect(CT_INT_006.status).toBe('active');
    expect(CT_INT_006.version).toBe('1.0');
    expect(CT_INT_006.analysis_scope).toBe('test-body');
  });

  it('applies to all five concrete test types (derived integrity set)', () => {
    expect([...CT_INT_006.applies_to].sort()).toEqual(['COMPONENT', 'CONTRACT', 'E2E', 'INTEGRATION', 'UNIT'].sort());
  });

  it('requires only assertion_count; declaration_state rides on that record (R9)', () => {
    expect(CT_INT_006.required_evidence).toEqual(['assertion_count']);
    expect(CT_INT_006.evaluation.metric).toBe('assertion_count');
  });

  it('declares COMPLETE minimum, INDETERMINATE policies, and inert thresholds with a local hook', () => {
    expect(CT_INT_006.minimum_evidence_completeness).toBe(CollectionStatus.COMPLETE);
    expect(CT_INT_006.unknown_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_INT_006.conflicting_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_INT_006.thresholds_inert).toBe(true);
    expect(hasLocalDecisionHook(CT_INT_006)).toBe(true);
    expect(CT_INT_006.local_decision).toBeDefined();
  });

  it('carries rationale, limitations and a docs reference', () => {
    expect(CT_INT_006.rationale).toBeTruthy();
    expect(CT_INT_006.limitations).toBeTruthy();
    expect(CT_INT_006.docsUrl).toContain('ct-int-006-contract');
  });
});

describe('CT-INT-006 §5 PASS — consistent classifications (skip existence is never FAIL)', () => {
  const PASS_CASES: Array<[string, DeclarationState]> = [
    ['unconditional-skip', state({ classification: 'unconditional-skip', framework_form: 'it.skip' })],
    ['focused', state({ classification: 'focused', framework_form: 'it.only' })],
    ['pending', state({ classification: 'pending', framework_form: 'it.todo' })],
    ['xfail', state({ classification: 'xfail', framework_form: 'pytest.mark.xfail' })],
    [
      'conditional-skip with an evaluable condition',
      state({
        classification: 'conditional-skip',
        condition: 'true',
        condition_evaluable: true,
        framework_form: 'it.skipIf',
      }),
    ],
    ['none (ordinary declaration)', state({ classification: 'none', framework_form: 'it' })],
  ];

  it.each(PASS_CASES)('%s → PASS', (_label, declarationState) => {
    expect(resultOf({ state: declarationState })).toBe(RuleResult.PASS);
  });

  it('an absent declaration_state (ordinary record, present-only field) → PASS as none', () => {
    const finding = findingOf({ state: null });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('no declaration_state');
    expect(finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_NONE');
  });

  it('a PASS finding is EVALUATED and cites assertion_count', () => {
    const evaluation = evaluateRule(CT_INT_006, analysis({ state: state() }));
    expect(evaluation.status).toBe(EvaluationStatus.EVALUATED);
    expect(evaluation.finding?.evidence).toEqual(['assertion_count']);
  });
});

describe('CT-INT-006 §5 FAIL — within-declaration contradiction is the only FAIL path', () => {
  it('skip + focus on one declaration (it.skip.only-style impossible combo) → FAIL', () => {
    const finding = findingOf({
      state: state({ classification: 'unconditional-skip', framework_form: 'it.skip.only' }),
    });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('contradiction');
    expect(finding?.reason).toContain('it.skip.only');
    expect(finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_CONTRADICTION');
  });

  it('a focused classification recorded on an it.skip form → FAIL', () => {
    expect(resultOf({ state: state({ classification: 'focused', framework_form: 'it.skip' }) })).toBe(RuleResult.FAIL);
  });

  it('a none classification recorded on an it.skip form → FAIL', () => {
    expect(resultOf({ state: state({ classification: 'none', framework_form: 'it.skip' }) })).toBe(RuleResult.FAIL);
  });

  it('a consistent unconditional-skip is never FAIL (R3 no manufactured negative)', () => {
    expect(resultOf({ state: state({ classification: 'unconditional-skip', framework_form: 'it.skip' }) })).not.toBe(
      RuleResult.FAIL,
    );
  });
});

describe('CT-INT-006 §5 INDETERMINATE — conditional-uncertain and non-KNOWN state tier', () => {
  it('conditional-uncertain (condition_evaluable false) → INDETERMINATE, never FAIL', () => {
    const finding = findingOf({
      state: state({
        classification: 'conditional-uncertain',
        condition: 'process.env.CI',
        condition_evaluable: false,
        framework_form: 'it.skipIf',
      }),
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('process.env.CI');
    expect(finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_CONDITIONAL_UNCERTAIN');
  });

  it('conditional-skip whose condition is not evaluable → INDETERMINATE (uncertain defaults false)', () => {
    expect(
      resultOf({
        state: state({
          classification: 'conditional-skip',
          condition: 'shouldSkip()',
          condition_evaluable: false,
          framework_form: 'it.skipIf',
        }),
      }),
    ).toBe(RuleResult.INDETERMINATE);
  });

  it('a state whose own availability tier is not KNOWN → INDETERMINATE (tier-aware hook)', () => {
    const finding = findingOf({
      state: state({ availability: Availability.UNKNOWN }),
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('declaration_state availability is UNKNOWN');
    expect(finding?.evaluation?.reason_code).toBe('DECLARATION_STATE_NOT_OBSERVED');
  });
});

describe('CT-INT-006 centralized guards stay engine-owned (evaluation.ts steps 4/5/6 unchanged)', () => {
  it('coverage below COMPLETE is rejected at guard 4 before the hook', () => {
    const finding = findingOf({ coverage: CollectionStatus.PARTIAL, state: state() });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('coverage.status PARTIAL');
    expect(finding?.reason).toContain('below required COMPLETE');
    expect(finding?.reason).not.toContain('declaration_state');
  });

  it('availability UNKNOWN is rejected at guard 5 before the hook', () => {
    const finding = findingOf({ availability: Availability.UNKNOWN, state: state() });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('availability is UNKNOWN');
  });

  it('a record conflict resolves via conflicting_evidence_policy (step 6 → INDETERMINATE)', () => {
    const finding = findingOf({
      conflicts: [{ value: 0, source: 'stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' }],
      state: state(),
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('conflicting evidence');
  });

  it('an absent metric record → INDETERMINATE (REQUIRED_EVIDENCE_MISSING path)', () => {
    const out = analysis({ state: null });
    out.evidence = {};
    expect(evaluateRule(CT_INT_006, out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('UNKNOWN test type → INDETERMINATE, never a metric verdict (step 1)', () => {
    const finding = findingOf({ testType: TestType.UNKNOWN, state: state() });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.evaluation?.reason_code).toBe('TEST_TYPE_UNKNOWN');
  });

  it('N/A is unreachable for every concrete type — engine step 2 never mismatches (§5)', () => {
    for (const testType of [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E]) {
      expect(resultOf({ testType, state: state() })).not.toBe(RuleResult.N_A);
    }
  });

  it('a FAILED analysis aborts at step 0 with no finding', () => {
    const out = analysis({ status: AnalysisStatus.FAILED, state: state() });
    expect(evaluateRule(CT_INT_006, out).finding).toBeNull();
  });
});

describe('CT-INT-006 per-declaration scope (evaluateTests)', () => {
  it('emits one EVALUATED row per declaration with the §5 verdict', () => {
    const rows = perDeclaration(state({ classification: 'pending', framework_form: 'it.todo' }));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe(EvaluationStatus.EVALUATED);
    expect(rows[0].finding?.result).toBe(RuleResult.PASS);
    expect(rows[0].test?.id).toBe('sample.test.ts#it@1:0');
  });

  it('a contradictory per-declaration state FAILs at its own scope only', () => {
    const rows = perDeclaration(state({ classification: 'unconditional-skip', framework_form: 'it.skip.only' }));
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
  });
});

describe('CT-INT-006 real collector probes (temp fixtures, contract §6)', () => {
  const tempDirs: string[] = [];
  const JEST_IMPORT = "import { expect, it } from '@jest/globals';\n";

  function writeFixture(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'checktest-ct006-'));
    tempDirs.push(dir);
    const file = join(dir, 'sample.test.ts');
    writeFileSync(file, source, 'utf8');
    return file;
  }

  afterAll(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an ordinary declaration → PASS (no state field, present-only)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_INT_006, out);
    expect(rows[0].finding?.result).toBe(RuleResult.PASS);
    expect(rows[0].finding?.reason).toContain('no declaration_state');
  });

  it('a real it.todo is guard-blocked (record coverage UNAVAILABLE) — INDETERMINATE, never FAIL', () => {
    const out = collectAnalysis(writeFixture(`${JEST_IMPORT}it.todo('later');\n`), TestType.UNIT);
    const rows = evaluateTests(CT_INT_006, out);
    // The state itself is observed (pending, KNOWN) but the declaration-only
    // record carries coverage UNAVAILABLE / availability UNKNOWN, so engine
    // guard 4 rejects it before the hook (contract §5 INDETERMINATE row:
    // coverage below COMPLETE; §6 prerequisite — the blocked record is known
    // Phase-3 state). The classification itself is pinned as PASS on a
    // decidable record in the §5 PASS matrix above.
    expect(rows[0].finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(rows[0].finding?.reason).toContain('coverage.status UNAVAILABLE');
    expect(rows[0].finding?.result).not.toBe(RuleResult.FAIL);
  });

  it('a real it.skip stays INDETERMINATE (executability gap blocks the record) — never FAIL', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.skip('skipped', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_INT_006, out);
    expect(rows[0].finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(rows[0].finding?.result).not.toBe(RuleResult.FAIL);
    // Gap (a): the record's count coverage stays PARTIAL → guard 4 fires first.
    expect(rows[0].finding?.reason).toContain('coverage.status PARTIAL');
  });

  it('subject scope under a gapped declaration (allScanned false) → INDETERMINATE', () => {
    const out = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it.skip('skipped', () => { expect(1).toBe(1); });\nit('works', () => { expect(1).toBe(1); });\n`,
      ),
      TestType.UNIT,
    );
    expect(evaluateRule(CT_INT_006, out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('subject scope of a fully-scanned ordinary file → PASS', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('a', () => { expect(1).toBe(1); });\nit('b', () => { expect(2).toBe(2); });\n`),
      TestType.UNIT,
    );
    expect(evaluateRule(CT_INT_006, out).finding?.result).toBe(RuleResult.PASS);
  });
});

describe('CT-INT-006 registration in the production CLI (explicit, no import side effect)', () => {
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

  it('--all-rules (the registered ACTIVE fleet) includes CT-INT-006 in ruleResults', () => {
    const { code, report } = runInCli(['--all-rules']);
    expect(code).toBe(0);
    expect(report.ruleResults.some((r) => r.rule_id === 'CT-INT-006')).toBe(true);
  });

  it('--rule CT-INT-006 resolves on the production CLI (registered, not import side effect)', () => {
    const { code, report } = runInCli(['--rule', 'CT-INT-006']);
    expect(code).toBe(0);
    expect(report.ruleResults[0].rule_id).toBe('CT-INT-006');
  });
});

describe('CT-INT-006 determinism (identical input → identical verdict)', () => {
  it('two evaluations of the same envelope are byte-identical', () => {
    const out = analysis({ state: state({ classification: 'focused', framework_form: 'it.only' }) });
    expect(evaluateRule(CT_INT_006, out)).toEqual(evaluateRule(CT_INT_006, out));
  });
});

// Type-level assertion: the exported metadata satisfies RuleMetadata.
const _typed: RuleMetadata = CT_INT_006;
void _typed;
