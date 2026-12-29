/**
 * CT-DUP-001 — duplicate-assertion-candidate: TEST-ONLY HARNESS for the
 * UNREGISTERED prototype (docs/rules/ct-dup-001-contract.md; ADR-058; WP3
 * task 9). The rule is exported from src/rules/ct-dup-001.ts and registered
 * nowhere — the non-registration pin is tests/rules/gate-repro-ct-dup.test.ts.
 *
 * The collector does not produce `duplicate_assertion_candidate` evidence yet
 * (contract §2.2), so every envelope here is an INLINE `AnalysisOutput`
 * carrying the additive, present-only field on the per-declaration
 * `assertion_count` record — the rule-unit-test fixture convention.
 *
 * What is pinned (contract §3.2 reduced verdict matrix, ruling R7):
 *   - PASS (field absent) — no repeated assertion-expression fingerprint.
 *   - PASS + severity 'info' — a repeated fingerprint: an INFORMATIONAL
 *     finding (a textual repetition candidate, never a semantic-redundancy
 *     claim; the FindingSeverity carrier from WP3 task 4).
 *   - INDETERMINATE — malformed candidate evidence, or a shared engine guard
 *     (coverage below COMPLETE, availability not KNOWN).
 *   - NEVER FAIL — no branch of the rule returns FAIL (sweep below).
 *   - No declaration (tests: []) → zero evaluations, never FAIL.
 *   - DRAFT: a default run (rule id not named explicitly) yields no verdict.
 */

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { evaluateTests } from '../../src/core/evaluation';
import { FindingSeverity, RuleResult, TestEvaluation } from '../../src/core/result';
import { hasLocalDecisionHook, RuleStatus } from '../../src/core/rule';
import { CT_DUP_001, DuplicateAssertionCandidate } from '../../src/rules/ct-dup-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

const FIXTURES = join(__dirname, '..', 'fixtures', 'ct-dup-001');
/** Naming the rule explicitly is the DRAFT opt-in (contract §3.3). */
const EXPLICIT: ReadonlySet<string> = new Set([CT_DUP_001.id]);

/** The additive field read/written structurally — not on EvidenceRecord yet (contract §2.2). */
type Carrier = EvidenceRecord & { duplicate_assertion_candidate?: unknown };

interface HarnessCase {
  coverage?: CollectionStatus;
  availability?: Availability;
  /** Present-only additive field; any value (malformed cases included). */
  field?: unknown;
}

function candidate(overrides: Partial<DuplicateAssertionCandidate> = {}): DuplicateAssertionCandidate {
  return {
    fingerprint: 'expect(total).toBe(2)',
    occurrences: 2,
    locations: [
      { file: 'sample.test.ts', line: 3 },
      { file: 'sample.test.ts', line: 4 },
    ],
    ...overrides,
  };
}

function summary() {
  return {
    status: AnalysisStatus.SUCCESS,
    completeness: Completeness.COMPLETE,
    scope: 'test-body',
    test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
  };
}

function record(o: HarnessCase = {}): EvidenceRecord {
  const rec: EvidenceRecord = {
    type: 'assertion_count',
    value: 2,
    availability: o.availability ?? Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'ct-dup-001-harness',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: o.coverage ?? CollectionStatus.COMPLETE,
      supported_frameworks: ['jest'],
      supported_assertion_forms: ['expect-to-be'],
    },
  };
  // present-only: assigned only when a case supplies the field.
  if (o.field !== undefined) {
    (rec as Carrier).duplicate_assertion_candidate = o.field;
  }
  return rec;
}

function declaration(name: string, rec: EvidenceRecord, line = 1) {
  return {
    test: { id: `sample.test.ts#it@${line}:0`, name, line, declaration: 'it' },
    analysis: summary(),
    declaration_gap: null,
    evidence: { assertion_count: rec },
  };
}

function envelope(o: HarnessCase = {}): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: summary(),
    evidence: { assertion_count: record({ coverage: o.coverage, availability: o.availability }) },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
    tests: [declaration('case', record(o))],
  };
}

function rowsOf(o: HarnessCase = {}, explicit: ReadonlySet<string> = EXPLICIT): TestEvaluation[] {
  return evaluateTests(CT_DUP_001, envelope(o), explicit);
}

function findingOf(o: HarnessCase = {}, explicit: ReadonlySet<string> = EXPLICIT) {
  return rowsOf(o, explicit)[0]?.finding ?? null;
}

describe('CT-DUP-001 metadata (contract §4 — unregistered prototype shape)', () => {
  it('passes validateRule with no errors', () => {
    expect(createDefaultRuleRegistry().validateRule(CT_DUP_001)).toEqual([]);
  });

  it('declares the proposed identity with severity info and DRAFT lifecycle', () => {
    expect(CT_DUP_001.id).toBe('CT-DUP-001');
    expect(CT_DUP_001.name).toBe('duplicate-assertion-candidate');
    expect(CT_DUP_001.category).toBe('integrity');
    expect(CT_DUP_001.severity).toBe('info');
    expect(CT_DUP_001.status).toBe(RuleStatus.DRAFT);
    expect(CT_DUP_001.required_evidence).toEqual(['assertion_count']);
    expect(CT_DUP_001.analysis_scope).toBe('test-body');
    expect(CT_DUP_001.thresholds_inert).toBe(true);
    expect([...CT_DUP_001.applies_to].sort()).toEqual(
      [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E].sort(),
    );
    expect(hasLocalDecisionHook(CT_DUP_001)).toBe(true);
  });
});

describe('CT-DUP-001 verdict matrix (contract §3.2 — reduced, no FAIL path)', () => {
  it('absent additive field → PASS with no informational severity (present-only evidence)', () => {
    const finding = findingOf();
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.severity).toBeUndefined();
    expect(finding?.reason).toContain('textual repetition only');
  });

  it('a repeated fingerprint → PASS + severity info, listing fingerprint, count and every location (never FAIL)', () => {
    const finding = findingOf({ field: [candidate()] });
    expect(finding?.result).toBe(RuleResult.PASS);
    expect(finding?.severity).toBe('info');
    expect(finding?.reason).toContain('expect(total).toBe(2)');
    expect(finding?.reason).toContain('x2');
    expect(finding?.reason).toContain('sample.test.ts:3');
    expect(finding?.reason).toContain('sample.test.ts:4');
    // The non-claim (contract §1): repetition of text is not redundancy of meaning.
    expect(finding?.reason).toContain('not a semantic-redundancy claim');
  });

  it('a column-bearing location is listed as file:line:column', () => {
    const finding = findingOf({
      field: [
        candidate({
          locations: [
            { file: 'sample.test.ts', line: 3, column: 5 },
            { file: 'sample.test.ts', line: 4 },
          ],
        }),
      ],
    });
    expect(finding?.reason).toContain('sample.test.ts:3:5');
  });

  it.each([
    ['occurrences below 2', [candidate({ occurrences: 1 })]],
    ['locations count differs from occurrences', [candidate({ locations: [{ file: 'sample.test.ts', line: 3 }] })]],
    ['empty array present (contract: never an empty record)', []],
    ['field is not an array', 'expect(total).toBe(2)'],
    ['candidate entry is not an object', ['expect(total).toBe(2)']],
    ['empty fingerprint', [candidate({ fingerprint: '  ' })]],
  ])('malformed candidate evidence (%s) → INDETERMINATE, never a silent PASS and never FAIL', (_label, field) => {
    const finding = findingOf({ field });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
    expect(finding?.severity).toBeUndefined();
    expect(finding?.evaluation?.sufficiency).toBe('INSUFFICIENT');
  });

  it('evidence below COMPLETE coverage → INDETERMINATE at the shared engine guard, before the hook', () => {
    const finding = findingOf({ coverage: CollectionStatus.PARTIAL, field: [candidate()] });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('evidence availability not KNOWN → INDETERMINATE at the shared engine guard', () => {
    const finding = findingOf({ availability: Availability.UNKNOWN, field: [candidate()] });
    expect(finding?.result).toBe(RuleResult.INDETERMINATE);
  });

  it('no declaration at all (tests: []) → zero evaluations, never a FAIL', () => {
    const out = envelope();
    out.tests = [];
    expect(evaluateTests(CT_DUP_001, out, EXPLICIT)).toEqual([]);
  });

  it('a default run (rule id NOT named explicitly) yields no verdict — DRAFT suppression (contract §3.3)', () => {
    expect(findingOf({ field: [candidate()] }, new Set<string>())).toBeNull();
  });
});

describe('CT-DUP-001 never produces FAIL (contract §3.2)', () => {
  it('no input reaches a FAIL verdict', () => {
    const fields: unknown[] = [
      undefined,
      [candidate()],
      [candidate(), candidate({ fingerprint: 'expect(a).toBe(1)' })],
      [],
      'not-an-array',
    ];
    for (const field of fields) {
      for (const coverage of [CollectionStatus.COMPLETE, CollectionStatus.PARTIAL, CollectionStatus.UNAVAILABLE]) {
        for (const row of rowsOf({ field, coverage })) {
          expect(row.finding?.result).not.toBe(RuleResult.FAIL);
        }
      }
    }
  });
});

/* ------------------------------------------------------------------ *
 * Fixture challenge set — contract §7 design, now executable input.
 * ------------------------------------------------------------------ */

interface DesignedDeclaration {
  test: string;
  duplicate_assertion_candidate?: DuplicateAssertionCandidate[];
  expected_result: RuleResult;
  expected_severity?: FindingSeverity;
}

interface ChallengeCase {
  case: string;
  fixture: string;
  design: string;
  designed_evidence: DesignedDeclaration[];
}

const CHALLENGE_CASES = [
  'case-01-repeated-assertion',
  'case-02-syntactically-different',
  'case-03-sibling-declarations',
  'case-04-intervening-state-change',
  'case-05-loop-body',
];

function loadCase(name: string): ChallengeCase {
  return JSON.parse(readFileSync(join(FIXTURES, name, 'sample.expected.json'), 'utf8')) as ChallengeCase;
}

/** Inline envelope built from a fixture's designed evidence (the collector emits none yet). */
function challengeEnvelope(sidecar: ChallengeCase): AnalysisOutput {
  return {
    subject: { id: 's', name: sidecar.case, file: sidecar.fixture, language: 'typescript' },
    analysis: summary(),
    evidence: { assertion_count: record() },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
    tests: sidecar.designed_evidence.map((d, i) =>
      declaration(d.test, record({ field: d.duplicate_assertion_candidate }), i + 1),
    ),
  };
}

function sampleLines(name: string): string[] {
  return readFileSync(join(FIXTURES, name, 'sample.test.ts'), 'utf8').split('\n');
}

describe('CT-DUP-001 fixture challenge set (contract §7)', () => {
  it('ships exactly the five designed challenge cases', () => {
    expect(readdirSync(FIXTURES).sort()).toEqual([...CHALLENGE_CASES].sort());
  });

  it.each(CHALLENGE_CASES)('%s matches its designed expectation and never FAILs', (name) => {
    const sidecar = loadCase(name);
    expect(sidecar.case).toBe(name);
    expect(sidecar.design.trim()).not.toBe('');
    expect(sidecar.designed_evidence.length).toBeGreaterThan(0);

    const rows = evaluateTests(CT_DUP_001, challengeEnvelope(sidecar), EXPLICIT);
    expect(rows).toHaveLength(sidecar.designed_evidence.length);

    sidecar.designed_evidence.forEach((designed, i) => {
      const finding = rows[i].finding;
      expect(finding?.result).toBe(designed.expected_result);
      expect(finding?.result).not.toBe(RuleResult.FAIL);
      expect(finding?.severity).toBe(designed.expected_severity);
      expect(finding?.reason).not.toBe('');
    });
  });

  it('every designed occurrence location really holds the fingerprint in its sample source', () => {
    for (const name of CHALLENGE_CASES) {
      const sidecar = loadCase(name);
      const lines = sampleLines(name);
      for (const designed of sidecar.designed_evidence) {
        for (const candidateRecord of designed.duplicate_assertion_candidate ?? []) {
          expect(candidateRecord.locations).toHaveLength(candidateRecord.occurrences);
          for (const location of candidateRecord.locations) {
            expect(lines[location.line - 1]).toContain(candidateRecord.fingerprint);
          }
        }
      }
    }
  });
});
