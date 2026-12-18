/**
 * P2.4 provenance + finding-identity reporter tests
 * (docs/provenance-contract.md §2–§5, §2.7, §11; docs/finding-identity-contract.md
 * §3–§8; ADR-051/ADR-052).
 *
 * These pin the unit-level contract at the serialization boundary (`toJson`,
 * `buildFindingIdentityCandidate`, `buildConfigContext`, `scrubCommand`,
 * `buildIndexLine`) — never through the CLI only, so provenance semantics are
 * asserted at the seam that owns them.
 */

import { join } from 'path';

import {
  buildConfigContext,
  buildFindingIdentityCandidate,
  canonicalJson,
  configFingerprint,
  encodeFindingIdentityComponent,
  evidenceIdFor,
  evidenceOrigin,
  normalizeFindingIdentityFile,
  REPORT_SCHEMA_VERSION,
  toJson,
} from '../../src/reporters/json';
import { buildIndexLine } from '../../src/runlog';
import { buildProvenanceManifest, scrubCommand } from '../../src/provenance';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestIdentity,
  TestScopeResult,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { RuleMetadata } from '../../src/core/rule';
import { RuleResult } from '../../src/core/result';

const RULE: RuleMetadata = {
  id: 'CT-TEST-500',
  name: 'provenance-reporter-rule',
  category: 'integrity',
  description: 'Synthetic rule used only to pin provenance serialization.',
  applies_to: [TestType.UNIT],
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  evaluation: { metric: 'assertion_count', pass_at_least: 1, fail_at_most: 0 },
  severity: 'error',
  status: 'active',
};

/** Two-evidence rule for cross-record provenance/missing-ref cases. */
const RULE_TWO: RuleMetadata = {
  ...RULE,
  id: 'CT-TEST-501',
  required_evidence: ['assertion_count', 'unestablished_assertion'],
};

function assertCount(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    type: 'assertion_count',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: CollectionStatus.COMPLETE,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-be'],
    },
    ...overrides,
  };
}

function analysis(overrides: Partial<AnalysisOutput> = {}): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript', framework: 'jest' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: assertCount() },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
    ...overrides,
  };
}

function testScope(name: string, line: number, overrides: Partial<TestIdentity> = {}): TestScopeResult {
  const base = analysis();
  return {
    test: {
      id: `sample.test.ts#it@${line}:0`,
      name,
      line,
      declaration: 'it',
      ...overrides,
    },
    analysis: base.analysis,
    evidence: { assertion_count: assertCount() },
    declaration_gap: null,
  };
}

function parse(report: string): Record<string, any> {
  return JSON.parse(report) as Record<string, any>;
}

describe('finding identity — deterministic examples A–G (ADR-052 §8.1)', () => {
  const baseInput = {
    ruleId: 'CT-INT-001',
    file: 'tests/unit/math.test.ts',
    framework: 'jest',
    kind: 'it',
    name: 'adds two numbers',
  };

  it('A. declaration basis resolved — exact candidate, medium confidence without suite', () => {
    const result = buildFindingIdentityCandidate(baseInput);
    expect(result.candidate).toBe('v1|CT-INT-001|tests%2Funit%2Fmath.test.ts|jest|it||adds%20two%20numbers|');
    expect(result.basis).toBe('declaration');
    expect(result.confidence).toBe('medium'); // suite unavailable today
    expect(result.missingQualifiers).toEqual([]);
    expect(result.subject).toEqual({
      file: 'tests/unit/math.test.ts',
      framework: 'jest',
      kind: 'it',
      name: 'adds two numbers',
    });
  });

  it('B. irrelevant formatting/line movement — identity is stable (line is not an input)', () => {
    // The candidate input has no line field at all; the same declaration
    // attributes at a different position produce the identical candidate.
    const moved = buildFindingIdentityCandidate(baseInput);
    expect(moved.candidate).toBe(buildFindingIdentityCandidate(baseInput).candidate);
    // Leading `./` is normalized away before encoding (runIdentity precedent).
    const dotSlash = buildFindingIdentityCandidate({ ...baseInput, file: './tests/unit/math.test.ts' });
    expect(dotSlash.candidate).toBe(moved.candidate);
    expect(normalizeFindingIdentityFile('./tests/unit/math.test.ts')).toBe('tests/unit/math.test.ts');
  });

  it('C. material change (rename) — identity changes; never matched by anything else', () => {
    const renamed = buildFindingIdentityCandidate({ ...baseInput, name: 'adds numbers' });
    expect(renamed.candidate).toBe('v1|CT-INT-001|tests%2Funit%2Fmath.test.ts|jest|it||adds%20numbers|');
    expect(renamed.candidate).not.toBe(buildFindingIdentityCandidate(baseInput).candidate);
  });

  it('E. moved file — different file path = different identity', () => {
    const moved = buildFindingIdentityCandidate({ ...baseInput, file: 'tests/unit/other.test.ts' });
    expect(moved.candidate).toBe('v1|CT-INT-001|tests%2Funit%2Fother.test.ts|jest|it||adds%20two%20numbers|');
    expect(moved.candidate).not.toBe(buildFindingIdentityCandidate(baseInput).candidate);
  });

  it('F. insufficient framework identity — fallback basis, low confidence, missing qualifiers named', () => {
    const fallback = buildFindingIdentityCandidate({
      ruleId: 'CT-INT-001',
      file: 'tests/unit/legacy.test.ts',
      kind: 'it',
    });
    expect(fallback.candidate).toBe('v1f|CT-INT-001|tests%2Funit%2Flegacy.test.ts||it|||');
    expect(fallback.basis).toBe('fallback');
    expect(fallback.confidence).toBe('low');
    expect(fallback.missingQualifiers).toEqual(['framework', 'name']);
    expect(fallback.subject).toEqual({ file: 'tests/unit/legacy.test.ts', kind: 'it' });
  });

  it('G. parameterized declaration without reliable case identity — declaration basis, medium confidence', () => {
    const parameterized = buildFindingIdentityCandidate({
      ruleId: 'CT-INT-001',
      file: 'tests/unit/table.test.ts',
      framework: 'jest',
      kind: 'it.each',
      name: 'returns sum',
      parameterized: true,
    });
    expect(parameterized.candidate).toBe('v1|CT-INT-001|tests%2Funit%2Ftable.test.ts|jest|it.each||returns%20sum|');
    expect(parameterized.basis).toBe('declaration');
    expect(parameterized.confidence).toBe('medium');
  });

  it('confidence high requires explicit framework, non-parameterized, suite, and (if parameterized) test_case', () => {
    const withSuite = buildFindingIdentityCandidate({ ...baseInput, suite: ['math suite', 'inner/suite'] });
    expect(withSuite.confidence).toBe('high');
    // suite segments are percent-encoded and joined with `/` (literal / inside a segment escapes)
    expect(withSuite.candidate).toBe(
      'v1|CT-INT-001|tests%2Funit%2Fmath.test.ts|jest|it|math%20suite/inner%2Fsuite|adds%20two%20numbers|',
    );
    const derived = buildFindingIdentityCandidate({ ...baseInput, suite: ['math'], frameworkDerived: true });
    expect(derived.confidence).toBe('medium');
    const paramWithCase = buildFindingIdentityCandidate({
      ruleId: 'CT-INT-001',
      file: 'tests/unit/table.test.ts',
      framework: 'jest',
      kind: 'it.each',
      suite: ['table'],
      name: 'returns sum',
      parameterized: true,
      testCase: 'case one',
    });
    expect(paramWithCase.confidence).toBe('high');
    expect(paramWithCase.candidate).toBe(
      'v1|CT-INT-001|tests%2Funit%2Ftable.test.ts|jest|it.each|table|returns%20sum|case%20one',
    );
  });

  it('RFC 3986 component encoding keeps unreserved bytes and escapes everything else', () => {
    expect(encodeFindingIdentityComponent('AZaz09-._~')).toBe('AZaz09-._~');
    expect(encodeFindingIdentityComponent('a b/c|d:e%f')).toBe('a%20b%2Fc%7Cd%3Ae%25f');
  });

  it('D. duplicate indistinguishable declarations — both ambiguous, no finding_id, ambiguous limitation', () => {
    const output = analysis({ tests: [testScope('works', 2), testScope('works', 5)] });
    const json = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    const findings = json.ruleResults as Array<Record<string, any>>;
    expect(findings).toHaveLength(2);
    for (const finding of findings) {
      expect(finding.result).toBe(RuleResult.PASS);
      const identity = finding.finding_identity;
      expect(identity.status).toBe('ambiguous');
      expect('finding_id' in identity).toBe(false);
      expect(identity.finding_id).toBeUndefined();
      expect(identity.subject.name).toBe('works');
      expect(finding.evaluation.limitations).toEqual([
        { kind: 'ambiguous', detail: 'indistinguishable declarations in this report' },
      ]);
    }
    // Lines/order never break the tie: both remain ambiguous.
    expect(findings.map((f) => f.test_id)).toEqual(['sample.test.ts#it@2:0', 'sample.test.ts#it@5:0']);
  });

  it('fallback identity in a real finding is resolved, low confidence, and names the missing qualifier', () => {
    const output = analysis({ tests: [testScope('', 2)] });
    const json = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    const finding = json.ruleResults[0] as Record<string, any>;
    expect(finding.finding_identity).toEqual({
      finding_id: 'v1f|CT-TEST-500|sample.test.ts|jest|it|||',
      status: 'resolved',
      basis: 'fallback',
      confidence: 'low',
      subject: { file: 'sample.test.ts', framework: 'jest', kind: 'it' },
    });
    expect(finding.evaluation.limitations).toEqual([
      { kind: 'missing', detail: 'missing identity qualification: name' },
    ]);
  });
});

describe('evaluation context + limitations (provenance contract §2.8–§2.9)', () => {
  it('missing required evidence → REQUIRED_EVIDENCE_MISSING + missing limitation, no synthetic ref', () => {
    const output = analysis({ evidence: {} });
    const json = parse(toJson(output, evaluateRule(RULE, output)));
    const finding = json.ruleResults[0] as Record<string, any>;
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation).toEqual({
      applicability: 'APPLICABLE',
      sufficiency: 'INSUFFICIENT',
      reason_code: 'REQUIRED_EVIDENCE_MISSING',
      limitations: [
        {
          kind: 'missing',
          reason_code: 'REQUIRED_EVIDENCE_MISSING',
          detail: "required evidence 'assertion_count' is absent",
        },
      ],
    });
    expect(finding.availability).toBeUndefined();
    expect(finding.provenance).toBeUndefined();
    expect(finding.evidence_refs).toBeUndefined();
  });

  it('availability UNKNOWN → EVIDENCE_UNAVAILABLE; stale reasons map to kind stale, others unavailable', () => {
    const unavailable = parse(
      toJson(
        analysis({ evidence: { assertion_count: assertCount({ availability: Availability.UNKNOWN }) } }),
        evaluateRule(
          RULE,
          analysis({ evidence: { assertion_count: assertCount({ availability: Availability.UNKNOWN }) } }),
        ),
      ),
    );
    expect(unavailable.ruleResults[0].evaluation).toEqual({
      applicability: 'APPLICABLE',
      sufficiency: 'INSUFFICIENT',
      reason_code: 'EVIDENCE_UNAVAILABLE',
      limitations: [{ kind: 'unavailable', reason_code: 'EVIDENCE_UNAVAILABLE' }],
    });
    const staleOutput = analysis({
      evidence: {
        assertion_count: assertCount({
          availability: Availability.UNKNOWN,
          reason: 'source revision mismatch: expected aaa got bbb',
        }),
      },
    });
    const stale = parse(toJson(staleOutput, evaluateRule(RULE, staleOutput)));
    expect(stale.ruleResults[0].evaluation.limitations).toEqual([
      {
        kind: 'stale',
        reason_code: 'EVIDENCE_UNAVAILABLE',
        detail: 'source revision mismatch: expected aaa got bbb',
      },
    ]);
  });

  it('guards 1–3 → UNDETERMINED/NOT_APPLICABLE applicability and NOT_EVALUATED sufficiency', () => {
    const unknownType = analysis();
    unknownType.analysis.test_type = { value: TestType.UNKNOWN, source: ClassificationSource.EXPLICIT };
    const unknownJson = parse(toJson(unknownType, evaluateRule(RULE, unknownType)));
    expect(unknownJson.ruleResults[0].evaluation).toEqual({
      applicability: 'UNDETERMINED',
      sufficiency: 'NOT_EVALUATED',
      reason_code: 'TEST_TYPE_UNKNOWN',
    });
    expect('limitations' in unknownJson.ruleResults[0].evaluation).toBe(false);

    const mismatch = analysis();
    mismatch.analysis.test_type = { value: TestType.INTEGRATION, source: ClassificationSource.EXPLICIT };
    const mismatchJson = parse(toJson(mismatch, evaluateRule(RULE, mismatch)));
    expect(mismatchJson.ruleResults[0].result).toBe(RuleResult.N_A);
    expect(mismatchJson.ruleResults[0].evaluation).toEqual({
      applicability: 'NOT_APPLICABLE',
      sufficiency: 'NOT_EVALUATED',
      reason_code: 'RULE_NOT_APPLICABLE',
    });

    const unsupported = analysis();
    unsupported.analysis.status = AnalysisStatus.UNSUPPORTED;
    const unsupportedJson = parse(toJson(unsupported, evaluateRule(RULE, unsupported)));
    expect(unsupportedJson.ruleResults[0].result).toBe(RuleResult.INDETERMINATE);
    expect(unsupportedJson.ruleResults[0].evaluation).toEqual({
      applicability: 'APPLICABLE',
      sufficiency: 'NOT_EVALUATED',
      reason_code: 'ANALYSIS_UNSUPPORTED',
      limitations: [
        {
          kind: 'unsupported',
          reason_code: 'ANALYSIS_UNSUPPORTED',
          detail: expect.any(String),
        },
      ],
    });
  });

  it('conflicting evidence → EVIDENCE_CONFLICTING with ambiguous limitation', () => {
    const conflicts = [
      { value: 1, source: 'a', provenance: Provenance.DIRECT, collector_version: '0.0.0' },
      { value: 2, source: 'b', provenance: Provenance.DERIVED, collector_version: '0.0.0' },
    ];
    const output = analysis({ evidence: { assertion_count: assertCount({ conflicts }) } });
    const json = parse(toJson(output, evaluateRule(RULE, output)));
    const finding = json.ruleResults[0] as Record<string, any>;
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation).toEqual({
      applicability: 'APPLICABLE',
      sufficiency: 'INSUFFICIENT',
      reason_code: 'EVIDENCE_CONFLICTING',
      limitations: [{ kind: 'ambiguous', reason_code: 'EVIDENCE_CONFLICTING', detail: '2 recorded value(s)' }],
    });
  });
});

describe('evidence identity, origin, and refs (provenance contract §2.3–§2.4, §3)', () => {
  it('origin taxonomy is consistent with provenance and evidence type', () => {
    expect(evidenceOrigin(assertCount())).toBe('static_collector');
    expect(evidenceOrigin(assertCount({ provenance: Provenance.DERIVED }))).toBe('static_collector');
    expect(evidenceOrigin(assertCount({ type: 'line_coverage', provenance: Provenance.EXTERNAL }))).toBe(
      'coverage_report',
    );
    expect(evidenceOrigin(assertCount({ type: 'execution_proof', provenance: Provenance.EXTERNAL }))).toBe(
      'coverage_report',
    );
    expect(evidenceOrigin(assertCount({ type: 'mutation_score', provenance: Provenance.EXTERNAL }))).toBe(
      'mutation_report',
    );
    expect(evidenceOrigin(assertCount({ type: 'coverage_range', provenance: Provenance.EXTERNAL }))).toBe(
      'mutation_report',
    );
  });

  it('every evidence record carries a deterministic scope+type evidence_id and origin', () => {
    expect(evidenceIdFor('file', 'assertion_count')).toBe('file:assertion_count');
    expect(evidenceIdFor('sample.test.ts#it@2:0', 'assertion_count')).toBe('sample.test.ts#it@2:0:assertion_count');
    const json = parse(toJson(analysis(), evaluateRule(RULE, analysis())));
    expect(json.evidence.assertion_count.evidence_id).toBe('file:assertion_count');
    expect(json.evidence.assertion_count.origin).toBe('static_collector');
  });

  it('every finding evidence_ref resolves exactly once within its own scope', () => {
    const output = analysis({
      evidence: { assertion_count: assertCount(), line_coverage: assertCount({ type: 'line_coverage' }) },
      tests: [testScope('has an assertion', 2), testScope('has none', 5, { name: 'has none' })],
    });
    // each per-test scope carries its own evidence map
    output.tests = output.tests!.map((scope) => ({
      ...scope,
      evidence: {
        assertion_count: assertCount({ value: scope.test.name === 'has an assertion' ? 1 : 0 }),
      },
    }));
    const json = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    const envelopeRecords = Object.values(json.evidence) as Array<Record<string, any>>;
    const resolveIn = (records: Array<Record<string, any>>, id: string) =>
      records.filter((record) => record.evidence_id === id);

    // Flattened subject-level finding refs resolve in the envelope evidence map.
    for (const finding of json.ruleResults as Array<Record<string, any>>) {
      for (const ref of (finding.evidence_refs ?? []) as string[]) {
        const scopeRecords =
          finding.test_id === undefined
            ? envelopeRecords
            : (Object.values(
                (json.testResults as Array<{ test: { id: string }; evidence: Record<string, any> }>).find(
                  (entry) => entry.test.id === finding.test_id,
                )!.evidence,
              ) as Array<Record<string, any>>);
        expect(resolveIn(scopeRecords, ref)).toHaveLength(1);
        expect(resolveIn(envelopeRecords, ref)).toHaveLength(finding.test_id === undefined ? 1 : 0);
      }
    }
    // Per-test findings reference their own scope's ids (`<test.id>:<type>`).
    for (const entry of json.testResults as Array<any>) {
      for (const finding of entry.ruleResults as Array<Record<string, any>>) {
        expect(finding.evidence_refs).toEqual([`${entry.test.id}:assertion_count`]);
        const record = Object.values(entry.evidence as Record<string, Record<string, any>>).find(
          (candidate) => candidate.evidence_id === finding.evidence_refs[0],
        );
        expect(record).toBeDefined();
      }
    }
  });

  it('finding-level provenance/availability are omitted when referenced records disagree (never first-record-wins)', () => {
    const output = analysis({
      evidence: {
        assertion_count: assertCount(),
        unestablished_assertion: assertCount({
          type: 'unestablished_assertion',
          availability: Availability.UNKNOWN,
          provenance: Provenance.EXTERNAL,
        }),
      },
    });
    const json = parse(toJson(output, evaluateRule(RULE_TWO, output)));
    const finding = json.ruleResults[0] as Record<string, any>;
    expect(finding.result).toBe(RuleResult.PASS);
    expect(finding.provenance).toBeUndefined();
    expect(finding.availability).toBeUndefined();
    expect('provenance' in finding).toBe(false);
    expect('availability' in finding).toBe(false);
    expect(finding.evidence_refs).toEqual(['file:assertion_count', 'file:unestablished_assertion']);
    const records = finding.evidence_refs.map((id: string) =>
      (Object.values(json.evidence) as Array<Record<string, any>>).find((record) => record.evidence_id === id),
    );
    expect(records.map((record: Record<string, any>) => record.availability)).toEqual(['KNOWN', 'UNKNOWN']);
    expect(records.map((record: Record<string, any>) => record.provenance)).toEqual(['DIRECT', 'EXTERNAL']);
  });

  it('absent required evidence yields no synthetic evidence_ref', () => {
    const output = analysis({ evidence: { assertion_count: assertCount() } });
    const json = parse(toJson(output, evaluateRule(RULE_TWO, output)));
    const finding = json.ruleResults[0] as Record<string, any>;
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evidence).toEqual(['assertion_count', 'unestablished_assertion']);
    expect(finding.evidence_refs).toEqual(['file:assertion_count']);
  });
});

describe('config + repository envelope (provenance contract §2.1, §2.7)', () => {
  const configInput = {
    rules: ['CT-INT-003', 'CT-INT-001', 'CT-INT-001'],
    type: 'UNIT',
    adapter: 'typescript',
    framework: 'jest',
    flags: { per_test_run: true, per_declaration_coverage: false },
    coverageMap: [join(process.cwd(), 'tests/fixtures/b.ts'), 'tests/fixtures/a.ts'],
    sourceRevision: 'rev-one',
    overrides: { 'CT-INT-001': { severity: 'error' } },
  };

  it('buildConfigContext is deterministic, normalizes rules/paths, and pins a safe summary', () => {
    const ctx = buildConfigContext(configInput);
    expect(ctx.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ctx.summary).toEqual({
      rules: ['CT-INT-001', 'CT-INT-003'],
      overrides: { 'CT-INT-001': { severity: 'error' } },
      flags: { per_test_run: true },
      type: 'UNIT',
      adapter: 'typescript',
      framework: 'jest',
    });
    // No absolute cwd path enters the captured context.
    expect(JSON.stringify(ctx)).not.toContain(process.cwd());
    // Deterministic across identical input; sensitive to every projected input.
    expect(buildConfigContext(configInput).fingerprint).toBe(ctx.fingerprint);
    expect(buildConfigContext({ ...configInput, flags: { per_test_run: false } }).fingerprint).not.toBe(
      ctx.fingerprint,
    );
    expect(buildConfigContext({ ...configInput, sourceRevision: 'rev-two' }).fingerprint).not.toBe(ctx.fingerprint);
    expect(buildConfigContext({ ...configInput, rules: ['CT-INT-001'] }).fingerprint).not.toBe(ctx.fingerprint);
  });

  it('canonicalJson/configFingerprint are order-stable', () => {
    expect(canonicalJson({ b: 1, a: [2, 1] })).toBe('{"a":[1,2],"b":1}');
    expect(configFingerprint({ a: 1, b: 2 })).toBe(configFingerprint({ b: 2, a: 1 }));
  });

  it('toJson omits repository/config when extras are absent, and emits them present-only', () => {
    const output = analysis();
    const absent = parse(toJson(output, evaluateRule(RULE, output)));
    expect('repository' in absent).toBe(false);
    expect('config' in absent).toBe(false);

    const ctx = buildConfigContext(configInput);
    const withExtras = parse(
      toJson(output, evaluateRule(RULE, output), [], undefined, ['CT-INT-001'], {
        repository: { id: 'repo:example', revision: 'abc123' },
        config: ctx,
      }),
    );
    expect(withExtras.repository).toEqual({ id: 'repo:example', revision: 'abc123' });
    expect(withExtras.config).toEqual({
      fingerprint: ctx.fingerprint,
      summary: ctx.summary,
    });
    expect(withExtras.schemaVersion).toBe(REPORT_SCHEMA_VERSION);

    // Empty repository parts are omitted; an empty repository object disappears entirely.
    const emptyRepo = parse(
      toJson(output, evaluateRule(RULE, output), [], undefined, ['CT-INT-001'], {
        repository: { id: '', revision: '' },
      }),
    );
    expect('repository' in emptyRepo).toBe(false);
    const partialRepo = parse(
      toJson(output, evaluateRule(RULE, output), [], undefined, ['CT-INT-001'], {
        repository: { revision: 'abc123' },
      }),
    );
    expect(partialRepo.repository).toEqual({ revision: 'abc123' });
  });
});

describe('scrubCommand — secret-safe provenance command (provenance contract §2.7 C13)', () => {
  it('redacts secret-like flag values and NAME=value tokens; preserves everything else', () => {
    expect(scrubCommand('')).toBe('');
    expect(scrubCommand('checktest check --test a.test.ts --type UNIT --rule CT-INT-001')).toBe(
      'checktest check --test a.test.ts --type UNIT --rule CT-INT-001',
    );
    expect(scrubCommand('checktest --api-key secret123 --test a.test.ts')).toBe(
      'checktest --api-key [REDACTED] --test a.test.ts',
    );
    expect(scrubCommand('checktest --token=abc --password hunter2')).toBe(
      'checktest --token=[REDACTED] --password [REDACTED]',
    );
    expect(scrubCommand('checktest --api_key SECRET')).toBe('checktest --api_key [REDACTED]');
    expect(scrubCommand('GITHUB_TOKEN=abc123 CI=true checktest')).toBe(
      'GITHUB_TOKEN=[REDACTED] CI=[REDACTED] checktest',
    );
    expect(scrubCommand('checktest --coverage-map tests/a.ts=to.ts')).toBe('checktest --coverage-map tests/a.ts=to.ts');
  });

  it('buildProvenanceManifest scrubs command and never echoes a secret value', () => {
    const testPath = join(__dirname, '..', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
    const manifest = buildProvenanceManifest({
      testPath,
      rules: ['CT-INT-001'],
      adapter: 'typescript-jest-adapter',
      decidedBy: 'manifest',
      exitCode: 0,
      command: 'checktest --test sample.test.ts --token=supersecret --report out.json',
    });
    expect(manifest.command).toBe('checktest --test sample.test.ts --token=[REDACTED] --report out.json');
    expect(JSON.stringify(manifest)).not.toContain('supersecret');
  });
});

describe('round-trip parity (serialization preserves provenance)', () => {
  it('toJson → parse → stringify(2-space) is byte-identical and preserves every provenance field', () => {
    const output = analysis({
      tests: [testScope('returns sum', 2, { declaration: 'it.each', test_case: 'case-1' }), testScope('has none', 5)],
    });
    output.tests = output.tests!.map((scope) => ({
      ...scope,
      evidence: {
        assertion_count: assertCount({ value: scope.test.name === 'returns sum' ? 1 : 0 }),
      },
    }));
    const ctx = buildConfigContext({ rules: ['CT-TEST-500'], type: 'UNIT', flags: { per_test_run: true } });
    const report = toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output), undefined, ['CT-TEST-500'], {
      repository: { id: 'repo:roundtrip', revision: 'rev-rt' },
      config: ctx,
    });
    const parsed = parse(report);
    expect(JSON.stringify(parsed, null, 2)).toBe(report);
    expect(parse(JSON.stringify(parsed, null, 2))).toEqual(parsed);

    // Each P2.4 field survives the round trip with its value intact.
    expect(parsed.repository).toEqual({ id: 'repo:roundtrip', revision: 'rev-rt' });
    expect(parsed.config.fingerprint).toBe(ctx.fingerprint);
    expect(parsed.evidence.assertion_count.evidence_id).toBe('file:assertion_count');
    expect(parsed.evidence.assertion_count.origin).toBe('static_collector');
    const firstTest = parsed.testResults[0];
    expect(firstTest.test.test_case).toBe('case-1');
    expect(firstTest.evidence.assertion_count.evidence_id).toBe('sample.test.ts#it@2:0:assertion_count');
    const finding = firstTest.ruleResults[0];
    expect(finding.evaluation).toEqual({
      applicability: 'APPLICABLE',
      sufficiency: 'SUFFICIENT',
      reason_code: 'THRESHOLD_SATISFIED',
    });
    expect(finding.evidence_refs).toEqual(['sample.test.ts#it@2:0:assertion_count']);
    expect(finding.finding_identity).toEqual({
      finding_id: 'v1|CT-TEST-500|sample.test.ts|jest|it.each||returns%20sum|case-1',
      status: 'resolved',
      basis: 'declaration',
      confidence: 'medium',
      subject: {
        file: 'sample.test.ts',
        framework: 'jest',
        kind: 'it.each',
        name: 'returns sum',
        test_case: 'case-1',
      },
    });
  });
});

describe('reporters new cases', () => {
  it('test_case is present-only on the test identity and mirrored in finding_identity.subject', () => {
    const withCase = analysis({
      tests: [testScope('returns sum', 2, { declaration: 'it.each', test_case: 'case-1' })],
    });
    const jsonWith = parse(toJson(withCase, evaluateRule(RULE, withCase), evaluateTests(RULE, withCase)));
    expect(jsonWith.testResults[0].test.test_case).toBe('case-1');
    expect(jsonWith.ruleResults[0].finding_identity.subject.test_case).toBe('case-1');

    const withoutCase = analysis({ tests: [testScope('returns sum', 2, { declaration: 'it.each' })] });
    const jsonWithout = parse(toJson(withoutCase, evaluateRule(RULE, withoutCase), evaluateTests(RULE, withoutCase)));
    expect('test_case' in jsonWithout.testResults[0].test).toBe(false);
    expect('test_case' in jsonWithout.ruleResults[0].finding_identity.subject).toBe(false);
  });

  it('parameterized declaration without test_case lowers confidence to medium', () => {
    const output = analysis({ tests: [testScope('returns sum', 2, { declaration: 'it.each' })] });
    const json = parse(toJson(output, evaluateRule(RULE, output), evaluateTests(RULE, output)));
    expect(json.ruleResults[0].finding_identity.confidence).toBe('medium');
  });

  it('location ranges (end_line/end_column) are emitted only as a complete pair', () => {
    const full = analysis({
      evidence: {
        assertion_count: assertCount({
          location: { file: 'sample.test.ts', line: 7, column: 2, end_line: 10, end_column: 5 },
        }),
      },
    });
    const fullJson = parse(toJson(full, evaluateRule(RULE, full)));
    expect(fullJson.evidence.assertion_count.location).toEqual({
      file: 'sample.test.ts',
      line: 7,
      column: 2,
      end_line: 10,
      end_column: 5,
    });
    expect(fullJson.ruleResults[0].location).toEqual({
      file: 'sample.test.ts',
      line: 7,
      column: 2,
      end_line: 10,
      end_column: 5,
    });

    const half = analysis({
      evidence: {
        assertion_count: assertCount({ location: { file: 'sample.test.ts', line: 7, end_line: 10 } as any }),
      },
    });
    const halfJson = parse(toJson(half, evaluateRule(RULE, half)));
    const halfLocation = halfJson.evidence.assertion_count.location;
    expect('end_line' in halfLocation).toBe(false);
    expect('end_column' in halfLocation).toBe(false);
  });

  it('runlog index line v2 carries linkage fields from a report identity + config', () => {
    const output = analysis();
    const ctx = buildConfigContext({ rules: ['CT-TEST-500'], type: 'UNIT', flags: { per_test_run: true } });
    const report = parse(
      toJson(output, evaluateRule(RULE, output), [], undefined, ['CT-TEST-500'], {
        repository: { revision: 'rev-log' },
        config: ctx,
      }),
    );
    const line = JSON.parse(
      buildIndexLine({
        test: 'sample.test.ts',
        rules: ['CT-TEST-500'],
        exitCode: 0,
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        adapter: 'typescript-jest-adapter',
        summary: report.summary,
        ts: '2026-12-17T00:00:00.000Z',
        reportPath: '.checktest/runs/x.json',
        runIdentity: report.run_identity,
        sourceRevision: report.repository.revision,
        configFingerprint: report.config.fingerprint,
      }),
    );
    expect(line.logSchemaVersion).toBe(2);
    expect(line.run_identity).toEqual(report.run_identity);
    expect(line.source_revision).toBe('rev-log');
    expect(line.config_fingerprint).toBe(report.config.fingerprint);
  });
});
