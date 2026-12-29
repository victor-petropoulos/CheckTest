/**
 * CT-DET-001 — nondeterminism source signals (contract §2/§3.2/§5,
 * docs/rules/ct-det-001-contract.md; rulings R4/R5/R10).
 *
 * Decision matrix pinned AFTER the shared engine guards (steps 0-6 unchanged —
 * rejected: editing evaluation.ts):
 *   - PASS   = no signal, only exempt records, or informational-only
 *              observations (R5: informational never FAIL).
 *   - FAIL   = at least one HIGH-CONFIDENCE signal that is present, not exempt
 *              and decidable (R4). The reason carries the non-claim verbatim:
 *              a source signal is never proof of flakiness.
 *   - INDETERMINATE = an exemption that could not be decided statically, or any
 *              centralized guard (coverage below COMPLETE, availability not
 *              KNOWN, record conflict, absent metric, UNKNOWN test type).
 *   - N/A    = gap (b): UNREACHABLE — applies_to is all five concrete types so
 *              engine step 2 never mismatches, and a supplied-empty tests
 *              collection yields ZERO evaluations (evaluation.ts:348-353), so
 *              no "no declaration" scope reaches the rule.
 *
 * Collector probes write temp fixtures outside the repo (pattern of
 * tests/adapters/declaration-state.test.ts).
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
  EvidenceConflict,
  EvidenceRecord,
  NondeterminismSignal,
  Provenance,
} from '../../src/core/evidence';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import { hasLocalDecisionHook, RuleMetadata } from '../../src/core/rule';
import { CT_DET_001 } from '../../src/rules/ct-det-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

interface Overrides {
  status?: AnalysisStatus;
  testType?: TestType;
  coverage?: CollectionStatus;
  availability?: Availability;
  conflicts?: EvidenceConflict[];
  /** null = absent field (present-only); undefined = default (absent). */
  signals?: NondeterminismSignal[] | null;
}

function highSignal(overrides: Partial<NondeterminismSignal> = {}): NondeterminismSignal {
  return {
    tier: 'high-confidence',
    signal_kind: 'unseeded_randomness',
    api: 'Math.random',
    exempt: false,
    exemption_decidable: true,
    ...overrides,
  };
}

function infoSignal(overrides: Partial<NondeterminismSignal> = {}): NondeterminismSignal {
  return {
    tier: 'informational',
    signal_kind: 'timing_wait',
    api: 'setTimeout',
    exempt: false,
    exemption_decidable: true,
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
  // present-only: nondeterminism_signal is set only when a case passes one.
  if (o.signals !== undefined && o.signals !== null) {
    rec.nondeterminism_signal = o.signals;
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
  return evaluateRule(CT_DET_001, analysis(o)).finding;
}

function resultOf(o: Overrides = {}): RuleResult | null {
  return findingOf(o)?.result ?? null;
}

/** A per-declaration scope carrying one nondeterminism_signal (evaluateTests). */
function perDeclaration(signals?: NondeterminismSignal[] | null) {
  const out = analysis({ signals });
  out.tests = [
    {
      test: { id: 'sample.test.ts#it@1:0', name: 'case', line: 1, declaration: 'it' },
      analysis: out.analysis,
      declaration_gap: null,
      evidence: { assertion_count: record({ signals }) },
    },
  ];
  return evaluateTests(CT_DET_001, out);
}

describe('CT-DET-001 metadata (contract §4)', () => {
  it('passes validateRule with no errors', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_DET_001)).toEqual([]);
  });

  it('is the nondeterminism-source-signals rule with the proposed identity', () => {
    expect(CT_DET_001.id).toBe('CT-DET-001');
    expect(CT_DET_001.name).toBe('nondeterminism-source-signals');
    expect(CT_DET_001.category).toBe('integrity');
    expect(CT_DET_001.severity).toBe('warning');
    expect(CT_DET_001.status).toBe('active');
    expect(CT_DET_001.version).toBe('1.0');
    expect(CT_DET_001.analysis_scope).toBe('test-body');
  });

  it('applies to all five concrete test types (derived integrity set)', () => {
    expect([...CT_DET_001.applies_to].sort()).toEqual(['COMPONENT', 'CONTRACT', 'E2E', 'INTEGRATION', 'UNIT'].sort());
  });

  it('requires only assertion_count; nondeterminism_signal rides on that record (R9)', () => {
    expect(CT_DET_001.required_evidence).toEqual(['assertion_count']);
    expect(CT_DET_001.evaluation.metric).toBe('assertion_count');
  });

  it('declares COMPLETE minimum, INDETERMINATE policies, and inert thresholds with a local hook', () => {
    expect(CT_DET_001.minimum_evidence_completeness).toBe(CollectionStatus.COMPLETE);
    expect(CT_DET_001.unknown_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_DET_001.conflicting_evidence_policy).toBe(RuleResult.INDETERMINATE);
    expect(CT_DET_001.thresholds_inert).toBe(true);
    expect(hasLocalDecisionHook(CT_DET_001)).toBe(true);
    expect(CT_DET_001.local_decision).toBeDefined();
  });

  it('carries rationale, limitations and a docs reference', () => {
    expect(CT_DET_001.rationale).toBeTruthy();
    expect(CT_DET_001.limitations).toBeTruthy();
    expect(CT_DET_001.docsUrl).toContain('ct-det-001-contract');
  });
});

describe('CT-DET-001 gap (b) — "no declaration → N/A" disposition (unreachable, pinned)', () => {
  it('a SUPPLIED-empty tests collection yields ZERO evaluations — no scope reaches the rule', () => {
    const out = analysis();
    out.tests = [];
    expect(evaluateTests(CT_DET_001, out)).toEqual([]);
  });

  it('N/A is unreachable for every concrete type — engine step 2 never mismatches (§3.2)', () => {
    for (const testType of [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E]) {
      expect(resultOf({ testType, signals: [highSignal()] })).not.toBe(RuleResult.N_A);
    }
  });

  it('an UNKNOWN test type is INDETERMINATE (step 1), never N/A', () => {
    const finding = findingOf({ testType: TestType.UNKNOWN, signals: [highSignal()] });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.evaluation?.reason_code).toBe('TEST_TYPE_UNKNOWN');
  });
});

describe('CT-DET-001 §5 tier semantics (R4 high-confidence vs R5 informational)', () => {
  it('a non-exempt decidable high-confidence signal → FAIL with the non-claim in the reason', () => {
    const finding = findingOf({ signals: [highSignal()] });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.reason).toContain('unseeded_randomness');
    expect(finding?.reason).toContain('Math.random');
    // Non-claim, verbatim per contract §1/§6 (roadmap WP-RULE-002 acceptance).
    expect(finding?.reason).toContain('a source signal is never proof of flakiness');
    expect(finding?.evaluation?.reason_code).toBe('NONDET_HIGH_CONFIDENCE_SIGNAL');
  });

  it('wall-clock read is high-confidence too → FAIL', () => {
    expect(resultOf({ signals: [highSignal({ signal_kind: 'wall_clock_read', api: 'Date.now' })] })).toBe(
      RuleResult.FAIL,
    );
  });

  it('informational-only observations → PASS, never FAIL (R5)', () => {
    const finding = findingOf({ signals: [infoSignal()] });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('no high-confidence nondeterminism signal');
    expect(finding?.evaluation?.reason_code).toBe('NONDET_INFORMATIONAL_ONLY');
  });

  it('an environment dependency observation → PASS, never FAIL (R5)', () => {
    expect(resultOf({ signals: [infoSignal({ signal_kind: 'environment_dependency', api: 'process.env.CI' })] })).toBe(
      RuleResult.PASS,
    );
  });

  it('an exempt high-confidence signal → PASS citing the exemption_reason (R4)', () => {
    const finding = findingOf({
      signals: [highSignal({ exempt: true, exemption_reason: 'constant seed statically visible in the same test' })],
    });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('exempt');
    expect(finding?.reason).toContain('constant seed statically visible in the same test');
    expect(finding?.evaluation?.reason_code).toBe('NONDET_EXEMPT');
  });

  it('high-confidence + informational in one declaration → FAIL driven by the high signal (§2.1)', () => {
    const signals = [highSignal({ signal_kind: 'wall_clock_read', api: 'Date.now' }), infoSignal()];
    expect(resultOf({ signals })).toBe(RuleResult.FAIL);
  });

  it('an absent field (present-only) → PASS with no signal recorded', () => {
    const finding = findingOf({ signals: null });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.reason).toContain('no high-confidence nondeterminism signal');
    expect(finding?.evaluation?.reason_code).toBe('NONDET_NO_SIGNAL');
  });
});

describe('CT-DET-001 uncertain exemption → INDETERMINATE (§2.2/§3.2)', () => {
  it('a high-confidence signal whose exemption could not be decided → INDETERMINATE, never FAIL', () => {
    const finding = findingOf({
      signals: [
        highSignal({
          exempt: false,
          exemption_decidable: false,
          exemption_reason: 'fake-timer setup referenced but its scope could not be decided statically',
        }),
      ],
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('undecidable');
    expect(finding?.evaluation?.reason_code).toBe('NONDET_EXEMPTION_UNDECIDABLE');
  });

  it('uncertainty dominates a sibling clean FAIL signal (never silently dropped)', () => {
    const signals = [
      highSignal({ exempt: false, exemption_decidable: false, exemption_reason: 'scope undecided' }),
      highSignal({ api: 'Date.now', signal_kind: 'wall_clock_read' }),
    ];
    expect(resultOf({ signals })).toBe(RuleResult.INDETERMINATE);
  });
});

describe('CT-DET-001 centralized guards stay engine-owned (evaluation.ts steps 0-6 unchanged)', () => {
  it('coverage below COMPLETE is rejected at guard 4 before the hook', () => {
    const finding = findingOf({ coverage: CollectionStatus.PARTIAL, signals: [highSignal()] });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('coverage.status PARTIAL');
    expect(finding?.reason).toContain('below required COMPLETE');
    expect(finding?.result).not.toBe(RuleResult.FAIL);
  });

  it('availability UNKNOWN is rejected at guard 5 before the hook', () => {
    const finding = findingOf({ availability: Availability.UNKNOWN, signals: [highSignal()] });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('availability is UNKNOWN');
  });

  it('a record conflict resolves via conflicting_evidence_policy (step 6 → INDETERMINATE)', () => {
    const finding = findingOf({
      conflicts: [{ value: 0, source: 'stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' }],
      signals: [highSignal()],
    });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.reason).toContain('conflicting evidence');
  });

  it('an absent metric record → INDETERMINATE (REQUIRED_EVIDENCE_MISSING path)', () => {
    const out = analysis({ signals: [highSignal()] });
    out.evidence = {};
    expect(evaluateRule(CT_DET_001, out).finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('a FAILED analysis aborts at step 0 with no finding', () => {
    const out = analysis({ status: AnalysisStatus.FAILED, signals: [highSignal()] });
    expect(evaluateRule(CT_DET_001, out).finding).toBeNull();
  });
});

describe('CT-DET-001 per-declaration scope (evaluateTests)', () => {
  it('emits one EVALUATED row per declaration with the §5 verdict', () => {
    const rows = perDeclaration([highSignal({ api: 'Date.now', signal_kind: 'wall_clock_read' })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe(EvaluationStatus.EVALUATED);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
    expect(rows[0].test?.id).toBe('sample.test.ts#it@1:0');
  });

  it('an informational-only per-declaration scope PASSes', () => {
    const rows = perDeclaration([infoSignal()]);
    expect(rows[0].finding?.result).toBe(RuleResult.PASS);
  });
});

describe('CT-DET-001 real collector probes (temp fixtures, contract §7)', () => {
  const tempDirs: string[] = [];
  const JEST_IMPORT = "import { expect, it } from '@jest/globals';\n";

  function writeFixture(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'checktest-ct001-'));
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

  function declRecord(out: AnalysisOutput): EvidenceRecord {
    return (out.tests ?? [])[0].evidence.assertion_count;
  }

  it('unseeded Math.random() in a test body → FAIL, high-confidence, located at the call site', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('random', () => {\n  const r = Math.random();\n});\n`),
      TestType.UNIT,
    );
    const rows = evaluateTests(CT_DET_001, out);
    expect(rows[0].finding?.result).toBe(RuleResult.FAIL);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      tier: 'high-confidence',
      signal_kind: 'unseeded_randomness',
      api: 'Math.random',
      exempt: false,
    });
    expect(signals[0].location?.line).toBe(3);
  });

  it('direct Date.now() in a test body → FAIL, wall_clock_read', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('clock', () => {\n  const t = Date.now();\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.FAIL);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0]).toMatchObject({ signal_kind: 'wall_clock_read', api: 'Date.now' });
  });

  it('a constant seed visible in the same test → exempt record, PASS (R4 seeded exemption)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('seeded', () => {\n  faker.seed(42);\n  const r = Math.random();\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0].exempt).toBe(true);
    expect(signals[0].exemption_reason).toContain('seed');
  });

  it('jest.useFakeTimers() in the same test → wall-clock record exempt, PASS (R4 fake-timer exemption)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('fake timers', () => {\n  jest.useFakeTimers();\n  const t = Date.now();\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0]).toMatchObject({ signal_kind: 'wall_clock_read', exempt: true });
    expect(signals[0].exemption_reason).toContain('useFakeTimers');
  });

  it('an unresolvable useFakeTimers() reference → uncertain exemption → INDETERMINATE, never FAIL', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('uncertain', () => {\n  useFakeTimers();\n  const t = Date.now();\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.INDETERMINATE);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0].exemption_decidable).toBe(false);
  });

  it('a computed seed is treated as unseeded (decidable, reported) — contract §2.2', () => {
    const out = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it('computed seed', () => {\n  const someSeed = pickSeed();\n  faker.seed(someSeed);\n  const r = Math.random();\n});\n`,
      ),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.FAIL);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0].exempt).toBe(false);
    expect(signals[0].exemption_decidable).toBe(true);
  });

  it('setTimeout wait → informational record, PASS at rule level (R5)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('wait', () => {\n  setTimeout(() => {}, 10);\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0]).toMatchObject({ tier: 'informational', signal_kind: 'timing_wait', api: 'setTimeout' });
  });

  it('an explicit process.env read → informational record, PASS (R5)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('env', () => {\n  const ci = process.env.CI;\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals[0]).toMatchObject({
      tier: 'informational',
      signal_kind: 'environment_dependency',
      api: 'process.env.CI',
    });
  });

  it('dynamic access produces NO signal (contract §2 not-classified row)', () => {
    const out = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it('dynamic', () => {\n  const a = globalThis['Date']['now']();\n  const b = eval('Date.now()');\n});\n`,
      ),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    expect(declRecord(out).nondeterminism_signal).toBeUndefined();
  });

  it('high-confidence + informational in one declaration → both recorded, verdict FAIL (§2.1)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('both', () => {\n  const r = Math.random();\n  setTimeout(() => {}, 5);\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.FAIL);
    const signals = declRecord(out).nondeterminism_signal ?? [];
    expect(signals).toHaveLength(2);
    expect(signals.map((s) => s.tier).sort()).toEqual(['high-confidence', 'informational']);
  });

  it('the file-level aggregate record carries no nondeterminism_signal (present-only, per-declaration)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('random', () => {\n  const r = Math.random();\n});\n`),
      TestType.UNIT,
    );
    expect(out.evidence.assertion_count.nondeterminism_signal).toBeUndefined();
  });

  it('an ordinary declaration → PASS with the field absent (present-only)', () => {
    const out = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('clean', () => {\n  expect(1).toBe(1);\n});\n`),
      TestType.UNIT,
    );
    expect(evaluateTests(CT_DET_001, out)[0].finding?.result).toBe(RuleResult.PASS);
    expect(declRecord(out).nondeterminism_signal).toBeUndefined();
  });
});

describe('CT-DET-001 registration in the production CLI (explicit, no import side effect)', () => {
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

  it('--all-rules (the registered ACTIVE fleet) includes CT-DET-001 in ruleResults', () => {
    const { code, report } = runInCli(['--all-rules']);
    expect(code).toBe(0);
    expect(report.ruleResults.some((r) => r.rule_id === 'CT-DET-001')).toBe(true);
  });

  it('--rule CT-DET-001 resolves on the production CLI (registered, not import side effect)', () => {
    const { code, report } = runInCli(['--rule', 'CT-DET-001']);
    expect(code).toBe(0);
    expect(report.ruleResults[0].rule_id).toBe('CT-DET-001');
  });
});

describe('CT-DET-001 determinism (identical input → identical verdict)', () => {
  it('two evaluations of the same envelope are byte-identical', () => {
    const out = analysis({ signals: [highSignal({ api: 'Date.now', signal_kind: 'wall_clock_read' })] });
    expect(evaluateRule(CT_DET_001, out)).toEqual(evaluateRule(CT_DET_001, out));
  });
});

describe('CT-DET-001 per-finding severity (WP3 task 4 — R10 one rule, two severities; contract §3.3 gap (c))', () => {
  it('an informational-tier PASS finding carries severity info (R5)', () => {
    const finding = findingOf({ signals: [infoSignal()] });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.severity).toBe('info');
  });

  it('a high-confidence FAIL finding carries the rule severity warning (R4/R10)', () => {
    const finding = findingOf({ signals: [highSignal()] });
    expect(finding?.result).toBe(RuleResult.FAIL);
    expect(finding?.severity).toBe('warning');
    // The carrier is the RULE's own declared severity, never a re-typed copy.
    expect(finding?.severity).toBe(CT_DET_001.severity);
  });

  it('verdicts with no tier claim carry NO severity field (present-only)', () => {
    // Ordinary declaration: no signal at all.
    expect(findingOf({ signals: null })?.severity).toBeUndefined();
    // Exempt high-confidence record: reports an exemption, claims no tier.
    expect(
      findingOf({
        signals: [highSignal({ exempt: true, exemption_reason: 'constant seed statically visible in the same test' })],
      })?.severity,
    ).toBeUndefined();
    // Undecidable exemption settles INDETERMINATE — uncertainty claims no tier.
    expect(
      findingOf({
        signals: [highSignal({ exempt: false, exemption_decidable: false, exemption_reason: 'scope undecided' })],
      })?.severity,
    ).toBeUndefined();
  });
});

// Type-level assertion: the exported metadata satisfies RuleMetadata.
const _typed: RuleMetadata = CT_DET_001;
void _typed;
