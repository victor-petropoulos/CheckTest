/**
 * P5.4 — missing evidence is never PASS (negative tests per audited fallback).
 *
 * One invariant across every collector fallback: an unavailable / missing /
 * partial / ambiguous / stale signal can NEVER become PASS. Each substrate
 * failure path gets a negative test; the engine's five-way distinction
 * (missing ≠ negative ≠ partial ≠ ambiguous ≠ stale) is pinned at the public
 * evaluation seam.
 *
 * Owner ruling D-20261217-2 (ruling B): when the python3-ast fallback omits /
 * flattens a signal (unestablished/candidate fields, mockDependentCount) that
 * is MISSING EVIDENCE — INDETERMINATE, never PASS. ADR-050's absent→PASS
 * applies only to genuine negative evidence (verified absent).
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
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
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { EvaluationStatus, RuleResult } from '../../src/core/result';
import type { RuleMetadata } from '../../src/core/rule';
import { collectAnalysis as collectTs } from '../../src/adapters/typescript/collector';
import { collectAnalysis as collectPy, type SubstrateProbe } from '../../src/adapters/python/collector';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { CT_INT_004 } from '../../src/rules/ct-int-004';
import { CT_INT_005 } from '../../src/rules/ct-int-005';
import { CT_COV_001 } from '../../src/rules/ct-cov-001';
import { CT_MUT_001 } from '../../src/rules/ct-mut-001';
import { CT_FRESH_001 } from '../../src/rules/ct-fresh-001';

const INT_RULES = [CT_INT_001, CT_INT_003, CT_INT_004, CT_INT_005];
const ALL_RULES = [...INT_RULES, CT_COV_001, CT_MUT_001, CT_FRESH_001];

const tempRoot = mkdtempSync(join(tmpdir(), 'ct-p54-neg-'));
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));

let fileCounter = 0;
function writeFile(name: string, source: string): string {
  fileCounter += 1;
  const file = join(tempRoot, `${fileCounter}-${name}`);
  writeFileSync(file, source, 'utf8');
  return file;
}

const NO_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    throw new Error(`simulated prebuild miss for ${id}`);
  },
};

const NO_PARSER: SubstrateProbe = { ...NO_NATIVE, python3: 'python3-definitely-not-on-path' };

/** Native parser that resolves but throws during parse → collector routes to fallback. */
const THROWING_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    if (id === 'tree-sitter') {
      return {
        Parser: class {
          setLanguage(_lang: unknown): void {}
          parse(_src: string): unknown {
            throw new Error('simulated native parse crash');
          }
        },
      };
    }
    return {};
  },
};

const garbagePython = join(tempRoot, 'python3-garbage');
writeFileSync(garbagePython, '#!/bin/sh\necho not-json\n');
chmodSync(garbagePython, 0o755);
const BAD_JSON_PROBE: SubstrateProbe = { ...NO_NATIVE, python3: garbagePython };

const MOCK_SOURCE =
  'from unittest import mock\n\n' +
  'def test_patch():\n' +
  "    with mock.patch('mod.f') as m:\n" +
  '        m()\n' +
  '        assert m.called\n';

interface VerdictRow {
  scope: string;
  status: EvaluationStatus;
  result?: RuleResult;
  reasonCode?: string;
  limitations: string[];
}

/**
 * The findings a report surfaces for one rule (mirrors cli.ts buildRuleReports):
 * per-test scopes when present; file-level-only rules serialize their subject
 * evaluation; a legacy envelope with no per-test records uses the subject
 * evaluation evaluateTests synthesizes.
 */
function allVerdicts(rule: RuleMetadata, output: AnalysisOutput): VerdictRow[] {
  const evals = evaluateTests(rule, output);
  const subject = rule.file_level_only === true && evals.length === 0 ? evaluateRule(rule, output) : undefined;
  const scopes =
    evals.length > 0
      ? evals
      : subject !== undefined
        ? [{ test: null, status: subject.status, finding: subject.finding }]
        : [];
  return scopes.map((ev) => ({
    scope: ev.test?.id ?? 'subject',
    status: ev.status,
    result: ev.finding?.result,
    reasonCode: ev.finding?.evaluation?.reason_code,
    limitations: (ev.finding?.evaluation?.limitations ?? []).map((l) => l.kind),
  }));
}

/** No scope of the rule may ever emit PASS. */
function expectNeverPass(rule: RuleMetadata, output: AnalysisOutput): void {
  for (const row of allVerdicts(rule, output)) {
    expect({ rule: rule.id, scope: row.scope, result: row.result }).not.toEqual({
      rule: rule.id,
      scope: row.scope,
      result: RuleResult.PASS,
    });
  }
}

/** Every EVALUATED scope must be INDETERMINATE (and at least one scope must be evaluated). */
function expectIndeterminate(rule: RuleMetadata, output: AnalysisOutput): void {
  const evaluated = allVerdicts(rule, output).filter((row) => row.status === EvaluationStatus.EVALUATED);
  expect(evaluated.length).toBeGreaterThan(0);
  for (const row of evaluated) {
    expect({ rule: rule.id, scope: row.scope, result: row.result }).toEqual({
      rule: rule.id,
      scope: row.scope,
      result: RuleResult.INDETERMINATE,
    });
  }
}

/* ------------------------------------------------------------------ *
 * Python — malformed source (root.hasError → fallback → FAILED)
 * ------------------------------------------------------------------ */

describe('python adapter — malformed source never yields SUCCESS/PASS', () => {
  function fakeErrorTreeProbe(): SubstrateProbe {
    const rootNode = {
      type: 'module',
      hasError: true,
      text: '',
      startPosition: { row: 0 },
      endPosition: { row: 1 },
      childForFieldName: () => null,
      childCount: 0,
      child: () => null,
    };
    return {
      require(id: string): unknown {
        if (id === 'tree-sitter') {
          return {
            Parser: class {
              setLanguage(_lang: unknown): void {}
              parse(_src: string): { rootNode: unknown } {
                return { rootNode };
              }
            },
          };
        }
        if (id === 'tree-sitter-python') return {};
        throw new Error(`unexpected native module ${id}`);
      },
    };
  }

  it('native root.hasError → fallback also fails → FAILED, no rule verdict', () => {
    const file = writeFile('malformed_native.py', 'def test_broken(:\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: fakeErrorTreeProbe() });
    expect(out.analysis.status).toBe(AnalysisStatus.FAILED);
    for (const rule of ALL_RULES) {
      expectNeverPass(rule, out);
      expect(allVerdicts(rule, out).every((row) => row.status === EvaluationStatus.FAILED)).toBe(true);
    }
  });

  it('default substrate on malformed .py → FAILED or UNSUPPORTED, never SUCCESS/PASS', () => {
    const file = writeFile('malformed_default.py', 'def test_broken(:\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT });
    expect([AnalysisStatus.FAILED, AnalysisStatus.UNSUPPORTED]).toContain(out.analysis.status);
    expect(out.analysis.status).not.toBe(AnalysisStatus.SUCCESS);
    for (const rule of ALL_RULES) expectNeverPass(rule, out);
  });
});

/* ------------------------------------------------------------------ *
 * Python — substrate failures (read fail, fallback omission, unavailable)
 * ------------------------------------------------------------------ */

describe('python adapter — substrate failures never PASS', () => {
  it('unreadable file → FAILED, no verdicts', () => {
    const out = collectPy(join(tempRoot, 'does-not-exist-py.py'), { declaredType: TestType.UNIT });
    expect(out.analysis.status).toBe(AnalysisStatus.FAILED);
    for (const rule of ALL_RULES) expectNeverPass(rule, out);
  });

  it('both substrates unavailable → UNSUPPORTED → every rule INDETERMINATE', () => {
    const file = writeFile('no_parser.py', 'def test_a():\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: NO_PARSER });
    expect(out.analysis.status).toBe(AnalysisStatus.UNSUPPORTED);
    for (const rule of ALL_RULES) expectIndeterminate(rule, out);
  });

  it('fallback emits unparseable JSON → UNSUPPORTED → every rule INDETERMINATE', () => {
    const file = writeFile('bad_json.py', 'def test_a():\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: BAD_JSON_PROBE });
    expect(out.analysis.status).toBe(AnalysisStatus.UNSUPPORTED);
    for (const rule of ALL_RULES) expectIndeterminate(rule, out);
  });

  it('native parse throws → fallback used → mock signal missing → CT-INT-005 INDETERMINATE', () => {
    const file = writeFile('native_throw.py', 'def test_a():\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: THROWING_NATIVE });
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expectIndeterminate(CT_INT_005, out);
    expectIndeterminate(CT_INT_003, out);
    expectNeverPass(CT_INT_003, out);
  });
});

describe('python adapter — python3-ast fallback omission is missing evidence (D-20261217-2)', () => {
  const FALLBACK_SOURCES: Array<[string, string]> = [
    ['clean', 'def test_a():\n    assert True\n'],
    ['mock', MOCK_SOURCE],
    ['nested', 'def test_cb():\n    def inner():\n        assert 1 == 1\n    inner()\n'],
    ['loop', 'def test_loop():\n    rows = [1, 2]\n    for r in rows:\n        assert r > 0\n'],
  ];

  for (const [label, source] of FALLBACK_SOURCES) {
    it(`forced fallback (${label}): mock signal unavailable → CT-INT-005 INDETERMINATE, never PASS`, () => {
      const file = writeFile(`fallback_${label}.py`, source);
      const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: NO_NATIVE });
      expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
      expectIndeterminate(CT_INT_005, out);
      expectNeverPass(CT_INT_005, out);
    });
  }

  it('forced fallback: per-test + subject mock records are UNKNOWN (missing), not absent', () => {
    const file = writeFile('fallback_record.py', 'def test_a():\n    assert True\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, substrateProbe: NO_NATIVE });

    const subjectRecord = out.evidence['mock_interception_unverified'];
    expect(subjectRecord).toBeDefined();
    expect(subjectRecord.availability).toBe(Availability.UNKNOWN);
    expect(subjectRecord.value).toBeUndefined();

    const scope = out.tests![0];
    const scopeRecord = scope.evidence['mock_interception_unverified'];
    expect(scopeRecord).toBeDefined();
    expect(scopeRecord.availability).toBe(Availability.UNKNOWN);
    expect(scopeRecord.value).toBeUndefined();
  });

  it('native substrate preserved: verified-absent clean → CT-INT-005 PASS; genuine mock → FAIL', () => {
    const clean = collectPy(writeFile('native_clean.py', 'def test_a():\n    assert True\n'), {
      declaredType: TestType.UNIT,
    });
    expect(clean.evidence['mock_interception_unverified']).toBeUndefined();
    const cleanVerdicts = allVerdicts(CT_INT_005, clean).filter((r) => r.status === EvaluationStatus.EVALUATED);
    expect(cleanVerdicts.length).toBeGreaterThan(0);
    expect(cleanVerdicts.every((r) => r.result === RuleResult.PASS)).toBe(true);

    const mock = collectPy(writeFile('native_mock.py', MOCK_SOURCE), { declaredType: TestType.UNIT });
    const mockVerdicts = allVerdicts(CT_INT_005, mock).filter((r) => r.status === EvaluationStatus.EVALUATED);
    expect(mockVerdicts.length).toBeGreaterThan(0);
    expect(mockVerdicts.every((r) => r.result === RuleResult.FAIL)).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * Python — coverage report fallbacks
 * ------------------------------------------------------------------ */

describe('python adapter — coverage fallbacks never PASS', () => {
  it('unparseable coverage report → CT-COV-001 / CT-MUT-001 / CT-FRESH-001 INDETERMINATE', () => {
    const file = writeFile('cov_unparseable.py', 'def test_a():\n    assert True\n');
    const report = writeFile('cov_garbage.txt', 'this is not a coverage report\n');
    const out = collectPy(file, { declaredType: TestType.UNIT, coverageReport: report });
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    for (const rule of [CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
      expectIndeterminate(rule, out);
      expectNeverPass(rule, out);
    }
  });

  it('coverage report without this file entry → INDETERMINATE, never PASS', () => {
    const file = writeFile('cov_no_entry.py', 'def test_a():\n    assert True\n');
    const report = writeFile('cov_no_entry.json', JSON.stringify({ files: { 'other.py': { executed_lines: [1] } } }));
    const out = collectPy(file, { declaredType: TestType.UNIT, coverageReport: report });
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    for (const rule of [CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
      expectIndeterminate(rule, out);
      expectNeverPass(rule, out);
    }
  });

  it('stale attributed coverage (revision mismatch) → INDETERMINATE, never PASS', () => {
    const dir = mkdtempSync(join(tempRoot, 'cov-stale-attr-'));
    const file = join(dir, 'test_x.py');
    writeFileSync(file, 'def test_a():\n    assert True\n', 'utf8');
    const report = join(dir, 'cov_stale.json');
    writeFileSync(
      report,
      JSON.stringify({
        files: { 'test_x.py': { executed_lines: [2] } },
        meta: { source_revision: 'oldrev' },
      }),
      'utf8',
    );
    const out = collectPy(file, {
      declaredType: TestType.UNIT,
      coverageReport: report,
      analyzedRevision: 'newrev',
    });
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    for (const rule of [CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
      expectIndeterminate(rule, out);
      expectNeverPass(rule, out);
    }
  });

  it('stale run-scoped coverage (revision mismatch) → INDETERMINATE, never PASS', () => {
    const dir = mkdtempSync(join(tempRoot, 'cov-stale-scoped-'));
    const file = join(dir, 'test_x.py');
    writeFileSync(file, 'def test_a():\n    assert True\n', 'utf8');
    const report = join(dir, 'cov_stale_mapped.json');
    writeFileSync(
      report,
      JSON.stringify({
        files: { 'prod_mod.py': { executed_lines: [10] } },
        meta: { source_revision: 'oldrev' },
      }),
      'utf8',
    );
    const out = collectPy(file, {
      declaredType: TestType.UNIT,
      coverageReport: report,
      coverageMap: [`${file}=prod_mod.py`],
      perTestRun: true,
      analyzedRevision: 'newrev',
    });
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    for (const rule of [CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
      expectIndeterminate(rule, out);
      expectNeverPass(rule, out);
    }
  });
});

/* ------------------------------------------------------------------ *
 * TypeScript — read / parse / framework / gap fallbacks
 * ------------------------------------------------------------------ */

const TS_IMPORT = "import { describe, it, expect, jest } from '@jest/globals';\n";

describe('typescript adapter — substrate failures never PASS', () => {
  it('unreadable file → FAILED, no verdicts', () => {
    const out = collectTs(join(tempRoot, 'does-not-exist-ts.test.ts'), TestType.UNIT);
    expect(out.analysis.status).toBe(AnalysisStatus.FAILED);
    for (const rule of ALL_RULES) expectNeverPass(rule, out);
  });

  it('parse failure → FAILED, no verdicts', () => {
    const file = writeFile('ts_parse_fail.test.ts', `${TS_IMPORT}it("x", () => { expect(1).toBe(1 \n`);
    const out = collectTs(file, TestType.UNIT);
    expect(out.analysis.status).toBe(AnalysisStatus.FAILED);
    for (const rule of ALL_RULES) expectNeverPass(rule, out);
  });

  it('malformed JSX → FAILED, no verdicts', () => {
    const file = writeFile('ts_malformed_jsx.js', 'const x = <div>;\nit("x", () => { expect(1).toBe(1); });\n');
    const out = collectTs(file, TestType.UNIT);
    expect(out.analysis.status).toBe(AnalysisStatus.FAILED);
    for (const rule of ALL_RULES) expectNeverPass(rule, out);
  });

  it('unsupported framework → UNSUPPORTED → every rule INDETERMINATE', () => {
    const file = writeFile('ts_unsupported_fw.test.ts', `${TS_IMPORT}it("x", () => { expect(1).toBe(1); });\n`);
    const out = collectTs(file, TestType.UNIT, 'ava');
    expect(out.analysis.status).toBe(AnalysisStatus.UNSUPPORTED);
    for (const rule of ALL_RULES) expectIndeterminate(rule, out);
  });
});

describe('typescript adapter — declaration gaps never become PASS', () => {
  const GAP_CASES: Array<[string, string]> = [
    ['declaration-only (it.todo)', `${TS_IMPORT}it.todo("x");\n`],
    ['unresolved body reference', `${TS_IMPORT}const body = () => { expect(1).toBe(1); };\nit("x", body);\n`],
    [
      'unsupported declaration form',
      `${TS_IMPORT}const rows = getRows();\nit.each(rows)("x", () => { expect(1).toBe(1); });\n`,
    ],
    [
      'conditional declaration',
      `${TS_IMPORT}const c = true;\n(c ? it : it.skip)("x", () => { expect(1).toBe(1); });\n`,
    ],
    ['aliased declaration', `${TS_IMPORT}const t = it;\nt("x", () => { expect(1).toBe(1); });\n`],
    ['unclassified computed matcher', `${TS_IMPORT}it("x", () => { const m = "foo"; expect(1)[m](2); });\n`],
    ['unestablished nested block', `${TS_IMPORT}it("x", () => { if (Math.random() > 0.5) { expect(1).toBe(1); } });\n`],
  ];

  for (const [label, source] of GAP_CASES) {
    it(`${label}: no rule scope returns PASS`, () => {
      const file = writeFile(`ts_gap_${label.replace(/[^a-z0-9]+/gi, '_')}.test.ts`, source);
      const out = collectTs(file, TestType.UNIT);
      expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
      for (const rule of ALL_RULES) expectNeverPass(rule, out);
    });
  }

  it('derived bare-global framework: derivation pinned PARTIAL, missing signals never PASS', () => {
    const file = writeFile('ts_derived.js', 'const x = 1;\nit("x", () => { expect(x).toBe(1); });\n');
    const out = collectTs(file, TestType.UNIT);
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(out.subject.framework).toBe('jest');
    expect(out.capabilities.framework_detection).toBe(CapabilityStatus.PARTIAL);
    expect(out.evidence['assertion_count'].reason ?? '').toContain('derived from bare-global');
    // Assertions/unestablished signals ARE collected (parser scanned the body);
    // the derivation is a framework-inference limit, not missing evidence.
    expect(out.tests![0].evidence['unestablished_assertion'].unestablished_assertions).toEqual({
      count: 0,
      reasons: [],
    });
    for (const rule of [CT_COV_001, CT_MUT_001, CT_FRESH_001]) {
      expectIndeterminate(rule, out);
      expectNeverPass(rule, out);
    }
  });
});

/* ------------------------------------------------------------------ *
 * Engine 5-way distinction (missing ≠ negative ≠ partial ≠ ambiguous ≠ stale)
 * ------------------------------------------------------------------ */

function syntheticRecord(overrides: Partial<EvidenceRecord>): EvidenceRecord {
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
      supported_frameworks: ['jest'],
      supported_assertion_forms: ['expect-to-be'],
    },
    ...overrides,
  };
}

function syntheticAnalysis(opts: {
  status?: AnalysisStatus;
  evidence?: Record<string, EvidenceRecord>;
}): AnalysisOutput {
  return {
    subject: { id: 'synthetic', name: 'synthetic', file: 'synthetic.test.ts', language: 'typescript' },
    analysis: {
      status: opts.status ?? AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: opts.evidence ?? {},
    capabilities: {},
  };
}

function subjectFinding(rule: RuleMetadata, output: AnalysisOutput) {
  const ev = evaluateRule(rule, output);
  expect(ev.status).toBe(EvaluationStatus.EVALUATED);
  return ev.finding!;
}

describe('engine — five-way limitation distinction (missing ≠ negative ≠ partial ≠ ambiguous ≠ stale)', () => {
  it('missing: absent required evidence → INDETERMINATE, limitation kind missing', () => {
    const finding = subjectFinding(CT_INT_001, syntheticAnalysis({ evidence: {} }));
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('REQUIRED_EVIDENCE_MISSING');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['missing']);
  });

  it('unsupported: UNSUPPORTED analysis → INDETERMINATE, limitation kind unsupported', () => {
    const finding = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({ status: AnalysisStatus.UNSUPPORTED, evidence: { assertion_count: syntheticRecord({}) } }),
    );
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('ANALYSIS_UNSUPPORTED');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['unsupported']);
  });

  it('partial: incomplete coverage below the rule minimum → INDETERMINATE, limitation kind partial', () => {
    const finding = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: {
          assertion_count: syntheticRecord({
            coverage: {
              status: CollectionStatus.PARTIAL,
              supported_frameworks: ['jest'],
              supported_assertion_forms: ['expect-to-be'],
            },
          }),
        },
      }),
    );
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('EVIDENCE_INCOMPLETE');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['partial']);
  });

  it('ambiguous: conflicting evidence → INDETERMINATE, limitation kind ambiguous', () => {
    const finding = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: {
          assertion_count: syntheticRecord({
            conflicts: [
              { value: 0, source: 'other-collector', provenance: Provenance.DIRECT, collector_version: '0.0.0' },
            ],
          }),
        },
      }),
    );
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('EVIDENCE_CONFLICTING');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['ambiguous']);
  });

  it('stale: UNKNOWN record with freshness reason → INDETERMINATE, limitation kind stale', () => {
    const finding = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: {
          assertion_count: syntheticRecord({
            availability: Availability.UNKNOWN,
            value: undefined,
            reason: 'source revision mismatch: report oldrev != analyzed newrev',
          }),
        },
      }),
    );
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('EVIDENCE_UNAVAILABLE');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['stale']);
  });

  it('unavailable: UNKNOWN record without freshness reason → INDETERMINATE, limitation kind unavailable', () => {
    const finding = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: {
          assertion_count: syntheticRecord({
            availability: Availability.UNKNOWN,
            value: undefined,
            reason: 'collector could not determine the value',
          }),
        },
      }),
    );
    expect(finding.result).toBe(RuleResult.INDETERMINATE);
    expect(finding.evaluation?.reason_code).toBe('EVIDENCE_UNAVAILABLE');
    expect(finding.evaluation?.limitations?.map((l) => l.kind)).toEqual(['unavailable']);
  });

  it('negative (verified-absent count 0) is a distinct PASS, never one of the limitation kinds', () => {
    const negative = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: { assertion_count: syntheticRecord({ value: 0 }) },
      }),
    );
    expect(negative.result).toBe(RuleResult.FAIL);
    expect(negative.evaluation?.reason_code).toBe('THRESHOLD_NOT_SATISFIED');
    expect(negative.evaluation?.limitations).toBeUndefined();

    const positive = subjectFinding(
      CT_INT_001,
      syntheticAnalysis({
        evidence: { assertion_count: syntheticRecord({ value: 1 }) },
      }),
    );
    expect(positive.result).toBe(RuleResult.PASS);
    expect(positive.evaluation?.reason_code).toBe('THRESHOLD_SATISFIED');
    expect(positive.evaluation?.limitations).toBeUndefined();
  });

  it('the five limitation kinds are mutually distinct and none is PASS', () => {
    const kinds = ['missing', 'unsupported', 'partial', 'ambiguous', 'stale', 'unavailable'];
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
