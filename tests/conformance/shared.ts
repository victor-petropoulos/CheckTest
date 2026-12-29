/**
 * P5.3 — shared per-capability adapter conformance helpers (roadmap §5.5, §5.9, §5.3).
 *
 * One declaration-driven vocabulary for every registered adapter. Each adapter
 * declares, per capability, one of the five states
 * (`supported | partial | unsupported | not-applicable | unverified`) plus the
 * probe fixtures that back the claim. `shared.conformance.test.ts` runs the
 * shared checks over those declarations; `adapter-reporter.e2e.test.ts` drives
 * the same declarations through the real CLI collector→engine→reporter
 * pipeline. No per-adapter bespoke copies.
 *
 * Reuse: evidence-record invariants and evaluation helpers reuse the existing
 * `src/adapters/*` contract, `src/core/*` engine and `src/reporters/*`
 * serializers — nothing here re-implements collector or engine semantics.
 * Schema validators mirror tests/reporters/contract-schema.test.ts and
 * tests/reporters/sarif.test.ts (shared, lazy, no new dependency).
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020';

import type { Adapter, AdapterOptions } from '../../src/adapters/adapter';
import { resolveAdapter, type AdapterResolution } from '../../src/adapters/registry';
import { createBuiltInAdapterRegistry, createDefaultCheckRunner } from '../../src/application/composition';
import { createCheckApplication } from '../../src/application/services';
import type { Options as CliOptions } from '../../src/cli';
import { AnalysisStatus, Completeness, TestType } from '../../src/core/analysis';
import type { AnalysisOutput } from '../../src/core/analysis';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { Availability, CollectionStatus, Provenance } from '../../src/core/evidence';
import type { EvidenceRecord } from '../../src/core/evidence';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import type { EvaluationResult, RuleFinding, TestEvaluation } from '../../src/core/result';
import { createDefaultRuleRegistry, type RuleRegistry } from '../../src/rules/registry';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { CT_INT_004 } from '../../src/rules/ct-int-004';

/* ------------------------------------------------------------------ *
 * Capability vocabulary (five states, per roadmap §5.3 / P5.1 notes)
 * ------------------------------------------------------------------ */

export const CAPABILITY_STATES = ['supported', 'partial', 'unsupported', 'not-applicable', 'unverified'] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

export const CAPABILITIES = [
  'discovery',
  'identity',
  'assertion-collection',
  'mock-interception',
  'coverage-ingestion',
  'mutation-ingestion',
  'unsupported-syntax',
  'partial-failed-collection',
  'deterministic-output',
  'evidence-provenance',
  'error-reporting',
] as const;
export type CapabilityName = (typeof CAPABILITIES)[number];

export const UNIT_RULE_IDS = ['CT-INT-001', 'CT-INT-003', 'CT-INT-004'] as const;
const UNIT_RULES = [CT_INT_001, CT_INT_003, CT_INT_004] as const;
const CT_INT_001_ID = CT_INT_001.id;

/** Factory for a fresh RuleRegistry pre-populated with the three UNIT integrity rules. */
export function createConformanceRuleRegistry(): RuleRegistry {
  const registry = createDefaultRuleRegistry();
  for (const rule of UNIT_RULES) registry.registerRule(rule);
  return registry;
}

/* ------------------------------------------------------------------ *
 * Declaration / probe types
 * ------------------------------------------------------------------ */

export interface ProbeSpec {
  /** Human-readable probe label (jest test title). */
  readonly label: string;
  /** Source file the adapter analyzes (absolute path). */
  readonly source: string;
  /** Adapter options threaded into collectAnalysis / the CLI pipeline. */
  readonly options?: AdapterOptions;
  /** True for a deliberate missing-file probe (source MUST NOT exist). */
  readonly expectMissingSource?: boolean;
  readonly expectStatus?: AnalysisStatus;
  readonly expectCompleteness?: Completeness;
  /** Expected number of discovered test declarations. */
  readonly expectDeclarations?: number;
  /** Per-test assertion_count values, in declaration order. */
  readonly expectAssertionCounts?: readonly number[];
  /** Explicit gap / partial signal must be present (never a clean COMPLETE). */
  readonly expectExplicitGap?: boolean;
  /** Line coverage record expectation: known external evidence or explicit unknown. */
  readonly expectCoverage?: 'known' | 'unknown-explicit';
  /** A mock_interception_unverified signal with value > 0 must be present. */
  readonly expectMockSignal?: boolean;
  /** mutation_score must exist as explicit UNKNOWN/UNAVAILABLE (never 0). */
  readonly expectUnavailableMutation?: boolean;
  /** Evidence types that must be absent from file and per-test evidence. */
  readonly expectAbsentEvidence?: readonly string[];
}

export interface CapabilityDeclaration {
  readonly state: CapabilityState;
  /** Justification / limitation for this declaration (non-empty). */
  readonly note: string;
  readonly probes: readonly ProbeSpec[];
}

export interface AdapterDeclaration {
  readonly adapterId: string;
  readonly capabilities: Readonly<Record<CapabilityName, CapabilityDeclaration>>;
}

/* ------------------------------------------------------------------ *
 * Fixture paths
 * ------------------------------------------------------------------ */

const FIXTURES_DIR = join(__dirname, '..', 'fixtures');
const CONFORMANCE_DIR = join(FIXTURES_DIR, 'conformance', 'fixtures');
const CORPUS_DIR = join(FIXTURES_DIR, 'corpus');
const PY_ADAPTER_FIXTURES = join(__dirname, '..', 'adapters', 'python', 'fixtures');
const PROBES_DIR = join(FIXTURES_DIR, 'conformance', 'probes');

const cf = (id: string, ext: 'ts' | 'py'): string => join(CONFORMANCE_DIR, id, `sample.${ext}`);

/* ------------------------------------------------------------------ *
 * Per-adapter declarations
 * ------------------------------------------------------------------ */

const TS_DECLARATION: AdapterDeclaration = {
  adapterId: 'typescript-jest-adapter',
  capabilities: {
    discovery: {
      state: 'supported',
      note: 'TypeScript collector discovers jest/vitest test declarations in source order; mocha/bun are allowlisted only (deeper discovery unverified).',
      probes: [
        {
          label: 'CF-DISC-001 two declarations',
          source: cf('CF-DISC-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
        {
          label: 'CF-NEST-001 nested declarations',
          source: cf('CF-NEST-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    identity: {
      state: 'supported',
      note: 'Per-declaration identity `<file>#<declaration>@<line>:<index>` is stable and deterministic across repeat collections.',
      probes: [
        {
          label: 'CF-DISC-001 identity stability',
          source: cf('CF-DISC-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
        {
          label: 'CF-NEST-001 nested identity',
          source: cf('CF-NEST-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    'assertion-collection': {
      state: 'partial',
      note: 'Counts recognized assertion forms (46 declared forms); unsupported namespaces/helpers degrade to explicit gap signals (CF-UNSUP-001/CF-HELPER-001).',
      probes: [
        {
          label: 'CF-ASSERT-001 established assertion',
          source: cf('CF-ASSERT-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [1],
        },
        {
          label: 'CF-ASSERT-002 verified zero assertions',
          source: cf('CF-ASSERT-002', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [0],
        },
        {
          label: 'CF-ASSERT-003 multiple assertions',
          source: cf('CF-ASSERT-003', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [2],
        },
      ],
    },
    'mock-interception': {
      state: 'partial',
      note: 'ADR-050 recognizer emits mock_interception_unverified (present-only) for recognized mock bindings + assertions; not every mock API is recognized.',
      probes: [
        {
          label: 'CORPUS-TS-JEST-MOCK-001 jest.fn + toHaveBeenCalledWith',
          source: join(CORPUS_DIR, 'CORPUS-TS-JEST-MOCK-001', 'sample.test.ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [1],
          expectMockSignal: true,
        },
      ],
    },
    'coverage-ingestion': {
      state: 'unsupported',
      note: 'TS adapter ignores coverageReport/coverageMap/perTestRun (src/adapters/typescript/adapter.ts); coverage is applied by core providers post-analysis, outside the adapter contract.',
      probes: [
        {
          label: 'CF-ASSERT-001 ignores adapter coverageReport option',
          source: cf('CF-ASSERT-001', 'ts'),
          options: { coverageReport: join(PY_ADAPTER_FIXTURES, 'coverage.lcov') },
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAbsentEvidence: ['line_coverage'],
        },
      ],
    },
    'mutation-ingestion': {
      state: 'not-applicable',
      note: 'TS adapter neither accepts nor emits mutation evidence; mutation ingestion is provider-side (src/providers/mutation.ts) and outside the adapter contract.',
      probes: [
        {
          label: 'CF-ASSERT-001 emits no mutation_score',
          source: cf('CF-ASSERT-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectAbsentEvidence: ['mutation_score'],
        },
      ],
    },
    'unsupported-syntax': {
      state: 'partial',
      note: 'Unsupported forms record explicit gap reasons (e.g. unsupported namespace `assert`) and never yield PASS; TS-only config/api syntax not analyzed.',
      probes: [
        {
          label: 'CF-UNSUP-001 unsupported assert namespace',
          source: cf('CF-UNSUP-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.INCOMPLETE,
          expectExplicitGap: true,
        },
      ],
    },
    'partial-failed-collection': {
      state: 'partial',
      note: 'Partial collection surfaces unclassified-construct gaps + INCOMPLETE completeness; failed scans surface FAILED with no verdict.',
      probes: [
        {
          label: 'CF-HELPER-001 unresolvable helper partial collection',
          source: cf('CF-HELPER-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.INCOMPLETE,
          expectExplicitGap: true,
        },
      ],
    },
    'deterministic-output': {
      state: 'supported',
      note: 'Repeat collection of identical inputs yields byte-identical analysis; reporter-level determinism is pinned by the adapter→reporter E2E suite.',
      probes: [
        {
          label: 'CF-DISC-001 repeat collection',
          source: cf('CF-DISC-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    'evidence-provenance': {
      state: 'supported',
      note: 'Every evidence record carries source/collector_version/provenance/availability/coverage matching the adapter contract.',
      probes: [
        {
          label: 'CF-DISC-001 clean provenance',
          source: cf('CF-DISC-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
        },
        {
          label: 'CF-UNSUP-001 gap provenance',
          source: cf('CF-UNSUP-001', 'ts'),
          expectStatus: AnalysisStatus.SUCCESS,
        },
      ],
    },
    'error-reporting': {
      state: 'supported',
      note: 'Unreadable or syntactically invalid source reports FAILED + INCOMPLETE with an explicit reason and no verdict.',
      probes: [
        {
          label: 'missing file',
          source: join(PROBES_DIR, 'missing.ts'),
          expectMissingSource: true,
          expectStatus: AnalysisStatus.FAILED,
        },
        {
          label: 'malformed TypeScript source',
          source: join(PROBES_DIR, 'malformed.ts'),
          expectStatus: AnalysisStatus.FAILED,
        },
      ],
    },
  },
};

const PY_DECLARATION: AdapterDeclaration = {
  adapterId: 'python-pytest-adapter',
  capabilities: {
    discovery: {
      state: 'supported',
      note: 'Python collector discovers def test_* declarations (pytest) and class-based unittest methods in source order; conformance fixtures cover pytest discovery.',
      probes: [
        {
          label: 'CF-DISC-001 two declarations',
          source: cf('CF-DISC-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
        {
          label: 'CF-NEST-001 nested class declarations',
          source: cf('CF-NEST-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    identity: {
      state: 'supported',
      note: 'Per-declaration identity `<file>#<name>@<line>:<index>` is stable and deterministic across repeat collections.',
      probes: [
        {
          label: 'CF-DISC-001 identity stability',
          source: cf('CF-DISC-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
        {
          label: 'CF-NEST-001 nested identity',
          source: cf('CF-NEST-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    'assertion-collection': {
      state: 'partial',
      note: 'Counts the 9 declared forms (assert, pytest.raises, self.assert*); parametrize/helper/unresolved gaps emit explicit signals (CF-UNSUP-001/CF-HELPER-001).',
      probes: [
        {
          label: 'CF-ASSERT-001 established assertion',
          source: cf('CF-ASSERT-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [1],
        },
        {
          label: 'CF-ASSERT-002 verified zero assertions',
          source: cf('CF-ASSERT-002', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [0],
        },
        {
          label: 'CF-ASSERT-003 multiple assertions',
          source: cf('CF-ASSERT-003', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [2],
        },
      ],
    },
    'mock-interception': {
      state: 'partial',
      note: 'ADR-050 recognizer emits mock_interception_unverified for recognized mock.patch bindings; unittest.mock.Mock assert_called_with shapes are not recognized (CORPUS-PY-PYTEST-MOCK-001 stays 0 assertions).',
      probes: [
        {
          label: 'mock.patch context-manager binding probe',
          source: join(PROBES_DIR, 'py-mock.py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [1],
          expectMockSignal: true,
        },
      ],
    },
    'coverage-ingestion': {
      state: 'partial',
      note: 'Adapter forwards coverageReport/coverageMap/perTestRun/analyzedRevision into the collector; lcov + coverage.py JSON + mapped per-test coverage are supported, unreadable/unparseable reports yield an explicit UNKNOWN record (never zero).',
      probes: [
        {
          label: 'lcov coverage report',
          source: join(PY_ADAPTER_FIXTURES, 'pytest_sample.py'),
          options: { coverageReport: join(PY_ADAPTER_FIXTURES, 'coverage.lcov') },
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectAssertionCounts: [2, 1],
          expectCoverage: 'known',
        },
        {
          label: 'unparseable coverage report is explicit UNKNOWN',
          source: join(PY_ADAPTER_FIXTURES, 'pytest_sample.py'),
          options: { coverageReport: join(PY_ADAPTER_FIXTURES, 'coverage_garbage.lcov') },
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectCoverage: 'unknown-explicit',
        },
        {
          label: 'mapped per-test-run coverage',
          source: join(PY_ADAPTER_FIXTURES, 'pytest_sample.py'),
          options: {
            coverageReport: join(PY_ADAPTER_FIXTURES, 'mapped-production.json'),
            coverageMap: [`${join(PY_ADAPTER_FIXTURES, 'pytest_sample.py')}=/abs/production.py`],
            perTestRun: true,
          },
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectCoverage: 'known',
        },
      ],
    },
    'mutation-ingestion': {
      state: 'partial',
      note: 'No adapter-level mutation report input; the collector emits explicit UNKNOWN/UNAVAILABLE mutation_score ("no mutation report supplied") rather than a fabricated zero. Mutation report ingestion is provider-side.',
      probes: [
        {
          label: 'no mutation report supplied is explicit UNKNOWN',
          source: join(PY_ADAPTER_FIXTURES, 'pytest_sample.py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectUnavailableMutation: true,
        },
      ],
    },
    'unsupported-syntax': {
      state: 'partial',
      note: 'Unsupported forms (e.g. hypothesis @given property-based counts) record explicit gap reasons + PARTIAL coverage and never yield PASS.',
      probes: [
        {
          label: 'CF-UNSUP-001 hypothesis @given',
          source: cf('CF-UNSUP-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.INCOMPLETE,
          expectExplicitGap: true,
        },
      ],
    },
    'partial-failed-collection': {
      state: 'partial',
      note: 'Partial collection surfaces explicit gap signals + INCOMPLETE completeness; unreadable files yield FAILED with no verdict.',
      probes: [
        {
          label: 'hypothesis_given.py partial collection',
          source: join(PY_ADAPTER_FIXTURES, 'hypothesis_given.py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.INCOMPLETE,
          expectExplicitGap: true,
        },
      ],
    },
    'deterministic-output': {
      state: 'supported',
      note: 'Repeat collection of identical inputs yields byte-identical analysis; reporter-level determinism is pinned by the adapter→reporter E2E suite.',
      probes: [
        {
          label: 'CF-DISC-001 repeat collection',
          source: cf('CF-DISC-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
          expectCompleteness: Completeness.COMPLETE,
          expectDeclarations: 2,
        },
      ],
    },
    'evidence-provenance': {
      state: 'supported',
      note: 'Every evidence record carries source/collector_version/provenance/availability/coverage matching the adapter contract.',
      probes: [
        {
          label: 'CF-DISC-001 clean provenance',
          source: cf('CF-DISC-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
        },
        {
          label: 'CF-UNSUP-001 gap provenance',
          source: cf('CF-UNSUP-001', 'py'),
          expectStatus: AnalysisStatus.SUCCESS,
        },
      ],
    },
    'error-reporting': {
      state: 'supported',
      note: 'Unreadable source reports FAILED + INCOMPLETE with an explicit reason and no verdict; parser-unavailable substrate path is covered by tests/adapters/python/collector-unsupported.test.ts.',
      probes: [
        {
          label: 'missing file',
          source: join(PROBES_DIR, 'missing.py'),
          expectMissingSource: true,
          expectStatus: AnalysisStatus.FAILED,
        },
      ],
    },
  },
};

export const ADAPTER_DECLARATIONS: readonly AdapterDeclaration[] = [TS_DECLARATION, PY_DECLARATION];

/* ------------------------------------------------------------------ *
 * Collection + evaluation helpers
 * ------------------------------------------------------------------ */

export function probeSourceExists(source: string): boolean {
  return existsSync(source);
}

/** Collect one probe through the adapter contract (declaredType UNIT, like the conformance sidecars). */
export function collectProbe(adapter: Adapter, probe: ProbeSpec): AnalysisOutput {
  return adapter.collectAnalysis(probe.source, { declaredType: TestType.UNIT, ...probe.options });
}

export interface UnitRuleEvaluation {
  readonly ruleId: string;
  readonly subject: EvaluationResult;
  readonly tests: readonly TestEvaluation[];
}

/** Evaluate the three UNIT integrity rules (looked up in the passed registry) over one analysis. */
export function evaluateUnitRules(rules: RuleRegistry, analysis: AnalysisOutput): UnitRuleEvaluation[] {
  return UNIT_RULE_IDS.map((ruleId) => {
    const rule = rules.getRule(ruleId);
    if (rule === undefined) throw new Error(`unit rule not registered: ${ruleId}`);
    return {
      ruleId: rule.id,
      subject: evaluateRule(rule, analysis),
      tests: evaluateTests(rule, analysis),
    };
  });
}

/** Non-PASS signal descriptions present on an analysis (status, completeness, unknown/unclassified evidence). */
export function explicitNonPassSignals(analysis: AnalysisOutput): string[] {
  const signals: string[] = [];
  if (analysis.analysis.status !== AnalysisStatus.SUCCESS) {
    signals.push(`analysisStatus=${analysis.analysis.status}`);
  }
  if (analysis.analysis.completeness !== Completeness.COMPLETE) {
    signals.push(`completeness=${analysis.analysis.completeness}`);
  }
  const scopes: Array<{ label: string; evidence: Record<string, EvidenceRecord> }> = [
    { label: 'file', evidence: analysis.evidence },
    ...(analysis.tests ?? []).map((scope) => ({ label: scope.test.id, evidence: scope.evidence })),
  ];
  for (const { label, evidence } of scopes) {
    for (const [type, raw] of Object.entries(evidence)) {
      const record = raw as unknown as Record<string, unknown> | null;
      if (record === null || typeof record !== 'object') continue;
      if (record.availability === Availability.UNKNOWN) {
        signals.push(`${label}.${type}: availability UNKNOWN`);
      }
      const coverage = record.coverage as { status?: unknown } | undefined;
      if (coverage?.status === CollectionStatus.PARTIAL || coverage?.status === CollectionStatus.UNAVAILABLE) {
        signals.push(`${label}.${type}: coverage ${String(coverage.status)}`);
      }
      const unclassified = record.unclassified_constructs as { count?: unknown } | undefined;
      if (typeof unclassified?.count === 'number' && unclassified.count > 0) {
        signals.push(`${label}.${type}: unclassified_constructs=${unclassified.count}`);
      }
      const unestablished = record.unestablished_assertions as { count?: unknown } | undefined;
      if (typeof unestablished?.count === 'number' && unestablished.count > 0) {
        signals.push(`${label}.${type}: unestablished_assertions=${unestablished.count}`);
      }
    }
  }
  return signals;
}

/* ------------------------------------------------------------------ *
 * Probe audit + capability invariants
 * ------------------------------------------------------------------ */

export interface ProbeAudit {
  readonly probe: ProbeSpec;
  readonly analysis: AnalysisOutput;
  /** Generic evidence/provenance violations (empty = clean). */
  readonly violations: string[];
}

const VALID_AVAILABILITY = new Set<string>(Object.values(Availability));
const VALID_PROVENANCE = new Set<string>(Object.values(Provenance));
const VALID_COLLECTION_STATUS = new Set<string>(Object.values(CollectionStatus));

function sameStrings(actual: unknown, expected: readonly string[]): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

/** Generic evidence-record shape + provenance invariants shared by every adapter/probe. */
function auditEvidence(adapter: Adapter, analysis: AnalysisOutput): string[] {
  const violations: string[] = [];
  const scopes: Array<{ label: string; evidence: Record<string, EvidenceRecord> }> = [
    { label: 'file', evidence: analysis.evidence },
    ...(analysis.tests ?? []).map((scope) => ({ label: scope.test.id, evidence: scope.evidence })),
  ];
  if (scopes[0].evidence === undefined || Object.keys(scopes[0].evidence).length === 0) {
    violations.push('file evidence is empty');
  }
  for (const { label, evidence } of scopes) {
    for (const [type, record] of Object.entries(evidence)) {
      const at = `${label}.${type}`;
      if (record === null || typeof record !== 'object') {
        violations.push(`${at}: evidence record is not an object`);
        continue;
      }
      const rec = record as unknown as Record<string, unknown>;
      if (!('value' in rec)) violations.push(`${at}: missing value key`);
      if (typeof rec.type !== 'string' || rec.type.length === 0) violations.push(`${at}: missing type`);
      if (typeof rec.availability !== 'string' || !VALID_AVAILABILITY.has(rec.availability)) {
        violations.push(`${at}: invalid availability ${String(rec.availability)}`);
      }
      if (typeof rec.provenance !== 'string' || !VALID_PROVENANCE.has(rec.provenance)) {
        violations.push(`${at}: invalid provenance ${String(rec.provenance)}`);
      }
      if (rec.source !== adapter.id) {
        violations.push(`${at}: source ${String(rec.source)} != adapter ${adapter.id}`);
      }
      if (rec.collector_version !== adapter.version) {
        violations.push(`${at}: collector_version ${String(rec.collector_version)} != ${adapter.version}`);
      }
      if (typeof rec.scope !== 'string' || rec.scope.length === 0) {
        violations.push(`${at}: missing scope`);
      }
      const coverage = rec.coverage as Record<string, unknown> | undefined;
      if (coverage === undefined || typeof coverage !== 'object' || coverage === null) {
        violations.push(`${at}: missing coverage`);
      } else {
        if (typeof coverage.status !== 'string' || !VALID_COLLECTION_STATUS.has(coverage.status)) {
          violations.push(`${at}: invalid coverage.status ${String(coverage.status)}`);
        }
        if (!sameStrings(coverage.supported_frameworks, adapter.capabilities.frameworks)) {
          violations.push(`${at}: coverage.supported_frameworks does not match adapter capabilities`);
        }
        if (!sameStrings(coverage.supported_assertion_forms, adapter.capabilities.assertionForms)) {
          violations.push(`${at}: coverage.supported_assertion_forms does not match adapter capabilities`);
        }
      }
    }
  }
  for (const scope of analysis.tests ?? []) {
    if (typeof scope.test.id !== 'string' || scope.test.id.length === 0) {
      violations.push('test identity: missing id');
    }
    if (typeof scope.test.line !== 'number' || scope.test.line < 1) {
      violations.push(`${scope.test.id}: invalid line ${String(scope.test.line)}`);
    }
    if (typeof scope.test.name !== 'string' || scope.test.name.length === 0) {
      violations.push(`${scope.test.id}: missing name`);
    }
  }
  return violations;
}

/** Run one probe once and audit its generic evidence/provenance invariants. */
export function auditProbe(adapter: Adapter, probe: ProbeSpec): ProbeAudit {
  const analysis = collectProbe(adapter, probe);
  return { probe, analysis, violations: auditEvidence(adapter, analysis) };
}

function assertionCountRecords(analysis: AnalysisOutput): EvidenceRecord[] {
  const records: EvidenceRecord[] = [];
  if (analysis.evidence.assertion_count !== undefined) records.push(analysis.evidence.assertion_count);
  for (const scope of analysis.tests ?? []) {
    if (scope.evidence.assertion_count !== undefined) records.push(scope.evidence.assertion_count);
  }
  return records;
}

function ctInt001Findings(analysis: AnalysisOutput): RuleFinding[] {
  const subject = evaluateRule(CT_INT_001, analysis).finding;
  const tests = evaluateTests(CT_INT_001, analysis).map((evaluation) => evaluation.finding);
  return [subject, ...tests].filter((finding): finding is RuleFinding => finding !== null && finding !== undefined);
}

/**
 * Evaluate every declaration-backed invariant for one (adapter, capability, probe).
 * Returns a list of human-readable violations (empty = the probe passes).
 */
export function capabilityViolations(
  adapter: Adapter,
  capability: CapabilityName,
  entry: CapabilityDeclaration,
  audit: ProbeAudit,
): string[] {
  const { probe, analysis } = audit;
  const violations = [...audit.violations];
  const check = (condition: boolean, message: string): void => {
    if (!condition) violations.push(message);
  };

  if (probe.expectStatus !== undefined) {
    check(
      analysis.analysis.status === probe.expectStatus,
      `expected analysisStatus ${probe.expectStatus}, got ${analysis.analysis.status}`,
    );
  }
  if (probe.expectCompleteness !== undefined) {
    check(
      analysis.analysis.completeness === probe.expectCompleteness,
      `expected completeness ${probe.expectCompleteness}, got ${analysis.analysis.completeness}`,
    );
  }
  if (probe.expectDeclarations !== undefined) {
    const actual = (analysis.tests ?? []).length;
    check(actual === probe.expectDeclarations, `expected ${probe.expectDeclarations} declarations, got ${actual}`);
  }
  if (probe.expectAssertionCounts !== undefined) {
    const tests = analysis.tests ?? [];
    check(
      tests.length === probe.expectAssertionCounts.length,
      `expected ${probe.expectAssertionCounts.length} test scopes, got ${tests.length}`,
    );
    probe.expectAssertionCounts.forEach((expected, index) => {
      const record = tests[index]?.evidence.assertion_count;
      check(record !== undefined, `test[${index}]: missing assertion_count record`);
      if (record === undefined) return;
      check(
        record.value === expected,
        `test[${index}]: expected assertion_count ${expected}, got ${String(record.value)}`,
      );
      if (expected === 0) {
        // Zero must be a verified absence, never a defaulted value.
        check(
          record.availability === Availability.KNOWN && record.coverage?.status === CollectionStatus.COMPLETE,
          `test[${index}]: zero assertion_count must be KNOWN/COMPLETE (verified absent)`,
        );
      }
    });
  }
  if (probe.expectExplicitGap === true) {
    check(
      explicitNonPassSignals(analysis).length > 0,
      'expected an explicit non-pass gap/unavailable signal, found none',
    );
  }
  if (probe.expectCoverage !== undefined) {
    const record = analysis.evidence.line_coverage;
    check(record !== undefined, 'expected file-level line_coverage record');
    if (record !== undefined) {
      if (probe.expectCoverage === 'known') {
        check(record.availability === Availability.KNOWN, 'line_coverage expected KNOWN availability');
        check(record.provenance === Provenance.EXTERNAL, 'line_coverage expected EXTERNAL provenance');
        check(record.value !== undefined && record.value !== null, 'line_coverage expected a value');
        check(
          typeof (record as { provider?: unknown }).provider === 'string' &&
            ((record as { provider?: string }).provider ?? '').length > 0,
          'line_coverage expected a provider identifier',
        );
        for (const scope of analysis.tests ?? []) {
          const scoped = scope.evidence.line_coverage;
          check(scoped !== undefined, `${scope.test.id}: expected per-test line_coverage`);
          check(scoped?.availability === Availability.KNOWN, `${scope.test.id}: expected per-test line_coverage KNOWN`);
        }
      } else {
        check(record.availability === Availability.UNKNOWN, 'unknown coverage expected UNKNOWN availability');
        check(record.coverage?.status === CollectionStatus.UNAVAILABLE, 'unknown coverage expected UNAVAILABLE status');
        check(
          typeof record.reason === 'string' && record.reason.trim().length > 0,
          'unknown coverage expected a non-empty reason',
        );
        check(
          record.value === undefined || record.value === null,
          `unknown coverage must not fabricate a value (got ${String(record.value)})`,
        );
        check((record.value as unknown) !== 0, 'unknown coverage must not default to zero');
      }
    }
  }
  if (probe.expectMockSignal === true) {
    const records: EvidenceRecord[] = [
      ...(analysis.evidence.mock_interception_unverified !== undefined
        ? [analysis.evidence.mock_interception_unverified]
        : []),
      ...(analysis.tests ?? [])
        .map((scope) => scope.evidence.mock_interception_unverified)
        .filter((record): record is EvidenceRecord => record !== undefined),
    ];
    check(records.length > 0, 'expected a mock_interception_unverified record');
    check(
      records.some((record) => typeof record.value === 'number' && record.value > 0),
      'expected mock_interception_unverified value > 0',
    );
  }
  if (probe.expectUnavailableMutation === true) {
    const record = analysis.evidence.mutation_score;
    check(record !== undefined, 'expected file-level mutation_score record');
    if (record !== undefined) {
      check(record.availability === Availability.UNKNOWN, 'mutation_score expected UNKNOWN availability');
      check(record.coverage?.status === CollectionStatus.UNAVAILABLE, 'mutation_score expected UNAVAILABLE status');
      check(
        typeof record.reason === 'string' && record.reason.trim().length > 0,
        'mutation_score expected a non-empty reason',
      );
      check(
        record.value === undefined || record.value === null,
        `unavailable mutation_score must not fabricate a value (got ${String(record.value)})`,
      );
    }
  }
  for (const key of probe.expectAbsentEvidence ?? []) {
    check(!(key in analysis.evidence), `file evidence must not contain ${key}`);
    for (const scope of analysis.tests ?? []) {
      check(!(key in scope.evidence), `${scope.test.id}: evidence must not contain ${key}`);
    }
  }

  switch (capability) {
    case 'discovery': {
      const tests = analysis.tests ?? [];
      check(tests.length > 0, 'discovery produced no declarations');
      const ids = tests.map((scope) => scope.test.id);
      check(new Set(ids).size === ids.length, 'discovery produced duplicate declaration ids');
      const lines = tests.map((scope) => scope.test.line);
      check(
        lines.every((line, index) => index === 0 || line >= lines[index - 1]),
        `discovery order is not source order: ${lines.join(',')}`,
      );
      break;
    }
    case 'identity': {
      const tests = analysis.tests ?? [];
      check(tests.length > 0, 'identity check needs declarations');
      const ids = tests.map((scope) => scope.test.id);
      check(new Set(ids).size === ids.length, 'identity ids are not unique');
      for (const scope of tests) {
        const id = scope.test.id;
        const match = /#([^#]+)@(\d+):(\d+)$/.exec(id);
        check(match !== null, `identity id does not match <file>#<decl>@<line>:<index>: ${id}`);
        check(id.startsWith(`${probe.source}#`), `identity id does not reference probe source: ${id}`);
        if (match !== null) {
          check(Number(match[2]) === scope.test.line, `identity id line disagrees with test.line for ${id}`);
        }
      }
      const repeat = collectProbe(adapter, probe);
      const repeatIds = (repeat.tests ?? []).map((scope) => scope.test.id);
      check(
        JSON.stringify(repeatIds) === JSON.stringify(ids),
        `identity ids are not stable across repeat collection: ${JSON.stringify(ids)} vs ${JSON.stringify(repeatIds)}`,
      );
      break;
    }
    case 'assertion-collection': {
      const tests = analysis.tests ?? [];
      check(tests.length > 0, 'assertion-collection produced no declarations');
      for (const scope of tests) {
        check(scope.evidence.assertion_count !== undefined, `${scope.test.id}: missing assertion_count`);
        if (probe.expectExplicitGap !== true) {
          const record = scope.evidence.assertion_count;
          check(
            record?.availability === Availability.KNOWN && record.coverage?.status === CollectionStatus.COMPLETE,
            `${scope.test.id}: clean assertion collection expected KNOWN/COMPLETE`,
          );
        }
      }
      check(analysis.evidence.assertion_count !== undefined, 'file-level assertion_count missing');
      break;
    }
    case 'mock-interception': {
      check(probe.expectMockSignal === true, 'mock-interception probe must assert expectMockSignal');
      const records = assertionCountRecords(analysis);
      check(records.length > 0, 'mock probe missing assertion_count records');
      check(
        records.every((record) => typeof record.value === 'number' && record.value > 0),
        'mock probe should still count the recognized assertion',
      );
      break;
    }
    case 'coverage-ingestion': {
      if (entry.state === 'supported' || entry.state === 'partial') {
        check(probe.expectCoverage !== undefined, 'supported/partial coverage probe must declare expectCoverage');
      } else {
        check(
          (probe.expectAbsentEvidence ?? []).includes('line_coverage'),
          'unsupported coverage probe must assert line_coverage absence',
        );
      }
      break;
    }
    case 'mutation-ingestion': {
      if (entry.state === 'supported' || entry.state === 'partial') {
        check(probe.expectUnavailableMutation === true, 'mutation probe must declare expectUnavailableMutation');
      } else {
        check(
          (probe.expectAbsentEvidence ?? []).includes('mutation_score'),
          'non-applicable mutation probe must assert mutation_score absence',
        );
      }
      break;
    }
    case 'unsupported-syntax': {
      check(probe.expectExplicitGap === true, 'unsupported-syntax probe must assert expectExplicitGap');
      check(
        analysis.analysis.completeness !== Completeness.COMPLETE,
        'unsupported syntax must not be reported COMPLETE',
      );
      const findings = ctInt001Findings(analysis);
      check(findings.length > 0, 'unsupported syntax produced no CT-INT-001 finding to inspect');
      check(
        findings.every((finding) => finding.result !== RuleResult.PASS),
        'unsupported syntax must never yield a reassuring CT-INT-001 PASS',
      );
      break;
    }
    case 'partial-failed-collection': {
      if (probe.expectStatus === AnalysisStatus.FAILED) {
        check(analysis.analysis.completeness === Completeness.INCOMPLETE, 'failed collection must be INCOMPLETE');
        check((analysis.tests ?? []).length === 0, 'failed collection must not emit test scopes');
        const ac = analysis.evidence.assertion_count;
        check(ac?.availability === Availability.UNKNOWN, 'failed collection assertion_count must be UNKNOWN');
        check(
          typeof ac?.reason === 'string' && ac.reason.trim().length > 0,
          'failed collection must carry a non-empty reason',
        );
        const subject = evaluateRule(CT_INT_001, analysis);
        check(subject.status === EvaluationStatus.FAILED, 'failed collection must yield evaluationStatus FAILED');
        check(
          evaluateTests(CT_INT_001, analysis).every((evaluation) => evaluation.finding === null),
          'failed collection must produce no per-test verdict',
        );
      } else {
        check(analysis.analysis.completeness === Completeness.INCOMPLETE, 'partial collection must be INCOMPLETE');
        check(
          explicitNonPassSignals(analysis).length > 0,
          'partial collection must emit an explicit non-pass gap signal',
        );
        const findings = ctInt001Findings(analysis);
        check(findings.length > 0, 'partial collection produced no CT-INT-001 finding');
        check(
          findings.every((finding) => finding.result !== RuleResult.PASS),
          'partial collection must never yield a reassuring CT-INT-001 PASS',
        );
      }
      break;
    }
    case 'deterministic-output': {
      const first = JSON.stringify(analysis);
      const second = JSON.stringify(collectProbe(adapter, probe));
      check(second === first, 'repeat collection is not byte-deterministic');
      break;
    }
    case 'evidence-provenance': {
      // audit.violations already carries every record-level provenance invariant.
      check(Object.keys(analysis.evidence).length > 0, 'no evidence records to provenance-check');
      break;
    }
    case 'error-reporting': {
      check(probe.expectStatus === AnalysisStatus.FAILED, 'error-reporting probe must expect FAILED');
      check(analysis.analysis.status === AnalysisStatus.FAILED, 'error probe must report analysisStatus FAILED');
      check(analysis.analysis.completeness === Completeness.INCOMPLETE, 'error probe must be INCOMPLETE');
      check((analysis.tests ?? []).length === 0, 'error probe must not emit test scopes');
      const ac = analysis.evidence.assertion_count;
      check(ac?.availability === Availability.UNKNOWN, 'error probe assertion_count must be UNKNOWN');
      check(typeof ac?.reason === 'string' && ac.reason.trim().length > 0, 'error probe must carry a non-empty reason');
      check(explicitNonPassSignals(analysis).length > 0, 'error probe must produce an explicit non-pass signal');
      const subject = evaluateRule(CT_INT_001, analysis);
      check(
        subject.status === EvaluationStatus.FAILED && subject.finding === null,
        'error probe must yield no subject verdict',
      );
      check(
        evaluateTests(CT_INT_001, analysis).every((evaluation) => evaluation.finding === null),
        'error probe must yield no per-test verdict',
      );
      check(
        ctInt001Findings(analysis).every((finding) => finding.result !== RuleResult.PASS),
        'error probe must never produce PASS',
      );
      break;
    }
    default: {
      // Exhaustiveness guard — a new capability must be handled explicitly.
      const never: never = capability;
      violations.push(`unhandled capability ${String(never)}`);
    }
  }
  return violations;
}

/* ------------------------------------------------------------------ *
 * Adapter→reporter pipeline (real CLI collect→engine→serialize path)
 * ------------------------------------------------------------------ */

export type SchemaValidator = ((data: unknown) => boolean) & {
  errors?: Array<{ instancePath?: string; message?: string }> | null;
};

const REPORT_SCHEMA_ID = 'https://checktest.dev/schemas/checktest-report.schema.json';
let reportValidator: SchemaValidator | undefined;
let sarifValidator: SchemaValidator | undefined;

function getReportValidator(): SchemaValidator {
  if (reportValidator === undefined) {
    const schema = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'schemas', 'checktest-report.schema.json'), 'utf8'),
    ) as { $id?: string };
    const ajv = new Ajv2020({ allErrors: true, strict: false, logger: false });
    ajv.addSchema(schema as object);
    const validate = ajv.getSchema(REPORT_SCHEMA_ID) ?? ajv.getSchema(schema.$id ?? '');
    if (validate === undefined) throw new Error(`report schema not found: ${REPORT_SCHEMA_ID}`);
    reportValidator = validate as unknown as SchemaValidator;
  }
  return reportValidator;
}

function getSarifValidator(): SchemaValidator {
  if (sarifValidator === undefined) {
    const schema = JSON.parse(
      readFileSync(join(__dirname, '..', 'reporters', 'fixtures', 'sarif-2.1.0.schema.json'), 'utf8'),
    ) as object;
    const ajv = new Ajv({ allErrors: true, strict: false, logger: false });
    sarifValidator = ajv.compile(schema) as unknown as SchemaValidator;
  }
  return sarifValidator;
}

function validationErrors(validator: SchemaValidator, value: unknown): string[] {
  if (validator(value)) return [];
  return (validator.errors ?? []).map((error) =>
    `${error.instancePath ?? ''} ${error.message ?? 'validation error'}`.trim(),
  );
}

/** Validate a parsed JSON report against schemaVersion 0.6 (returns [] when valid). */
export function validateReportSchema(report: unknown): string[] {
  return validationErrors(getReportValidator(), report);
}

/** Validate a parsed SARIF log against the vendored SARIF 2.1.0 schema (returns [] when valid). */
export function validateSarifSchema(sarif: unknown): string[] {
  return validationErrors(getSarifValidator(), sarif);
}

/** The shipped built-in adapters, composed explicitly (no module-global default). */
const adapterRegistry = createBuiltInAdapterRegistry();

/** Fixture-scoped dispatch (manifest state scoped to the fixture dir, mirroring harness.ts). */
export function resolveFixtureAdapter(source: string): AdapterResolution {
  return resolveAdapter(
    source,
    {},
    { manifestExists: (name) => existsSync(join(dirname(source), name)) },
    adapterRegistry,
  );
}

/** Real CLI dispatch (manifest checks relative to cwd, mirroring src/cli.ts resolveAnalysisAdapter). */
export function resolveCliDispatch(source: string): AdapterResolution {
  return resolveAdapter(source, {}, { manifestExists: (name) => existsSync(name) }, adapterRegistry);
}

function pipelineOptions(probe: ProbeSpec): Partial<CliOptions> {
  const options = probe.options ?? {};
  return {
    ...(options.coverageReport !== undefined ? { coverageReport: options.coverageReport } : {}),
    ...(options.coverageMap !== undefined ? { coverageMap: [...options.coverageMap] } : {}),
    ...(options.perTestRun !== undefined ? { perTestRun: options.perTestRun } : {}),
    ...(options.analyzedRevision !== undefined ? { sourceRevision: options.analyzedRevision } : {}),
  };
}

export interface PipelineResult {
  readonly report: Record<string, any>;
  readonly sarifReport: Record<string, any>;
  readonly json: string;
  readonly sarif: string;
  readonly exitCodeJson: number;
  readonly exitCodeSarif: number;
}

/**
 * Real collector→reporter E2E: check runner (registry dispatch → adapter →
 * shared engine → JSON/SARIF reporter) with the three UNIT integrity rules
 * resolved from the passed registry. `noLog: true` keeps the run side-effect
 * free; probe options ride the same CLI flags an operator would pass.
 */
export function reportPipeline(probe: ProbeSpec, rules: RuleRegistry): PipelineResult {
  const runAnalysis = createDefaultCheckRunner({
    application: {
      adapters: adapterRegistry,
      rules,
      service: createCheckApplication({ adapters: adapterRegistry, rules }),
    },
  });
  const base: CliOptions = {
    test: probe.source,
    type: TestType.UNIT,
    rules: [...UNIT_RULE_IDS],
    format: 'json',
    noLog: true,
    ...pipelineOptions(probe),
  };
  const jsonRun = runAnalysis({ ...base, format: 'json' });
  const sarifRun = runAnalysis({ ...base, format: 'sarif' });
  return {
    json: jsonRun.report,
    sarif: sarifRun.report,
    report: JSON.parse(jsonRun.report) as Record<string, any>,
    sarifReport: JSON.parse(sarifRun.report) as Record<string, any>,
    exitCodeJson: jsonRun.exitCode,
    exitCodeSarif: sarifRun.exitCode,
  };
}
