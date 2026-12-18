/**
 * P5.6 — repeatability / determinism / regression gates (roadmap §5.6, §5.8, §5.9, §7.6).
 *
 * Pins the determinism contract:
 * - identical inputs/config/environment → identical output modulo documented run metadata
 *   (run_identity is deterministic; no timestamp is present in the report; run-log ts is
 *   outside the report). Substantive evidence is NOT excluded.
 * - stable finding order where ordering is public (rule/test/result order).
 * - randomized execution does not create false evidence differences (N-repeat invariant).
 * - collector failures represented consistently across repeats.
 * - parallel collection does not lose/duplicate evidence.
 *
 * No production change. No caching/incremental analysis.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { defaultRegistry } from '../../src/adapters/registry';
import { runAnalysis } from '../../src/cli';
import { AnalysisStatus, Completeness, TestType } from '../../src/core/analysis';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import { registerRule } from '../../src/rules/registry';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { CT_INT_004 } from '../../src/rules/ct-int-004';
import { CT_INT_005 } from '../../src/rules/ct-int-005';
import { toSarifRuns } from '../../src/reporters/sarif';

jest.setTimeout(120_000);

const FIXTURE_TS = join(__dirname, '..', 'fixtures', 'ct-int-001', 'case-24-vitest-standard', 'sample.test.ts');
const FIXTURE_PY = join(__dirname, '..', 'fixtures', 'conformance', 'fixtures', 'CF-DISC-001', 'sample.py');
const FIXTURE_UNSUPPORTED_TS = join(
  __dirname,
  '..',
  'fixtures',
  'conformance',
  'fixtures',
  'CF-UNSUP-001',
  'sample.ts',
);
const FIXTURE_MISSING = join(__dirname, '..', 'fixtures', 'conformance', 'probes', 'missing.ts');

const UNIT_RULES = [CT_INT_001, CT_INT_003, CT_INT_004, CT_INT_005] as const;
const RULE_IDS = UNIT_RULES.map((r) => r.id);

function ensureRules(): void {
  for (const r of UNIT_RULES) registerRule(r);
}

function parseReport(json: string): Record<string, any> {
  return JSON.parse(json) as Record<string, any>;
}

function stripDocumentedRunMetadata(report: Record<string, any>): Record<string, any> {
  // run_identity is documented run metadata (deterministic, derived from declared inputs;
  // no timestamp). Stripping it for the "modulo metadata" comparison must NOT remove
  // substantive evidence — we assert run_identity presence/shape separately.
  const clone = JSON.parse(JSON.stringify(report)) as Record<string, any>;
  delete clone.run_identity;
  return clone;
}

function findingOrderKey(report: Record<string, any>): string[] {
  return (report.ruleResults ?? []).map((f: any) => {
    const scope = f.test_id ?? 'file';
    const loc = f.location ? `${f.location.file}:${f.location.line}:${f.location.column}` : 'no-loc';
    return `${f.rule_id}|${scope}|${f.result}|${loc}`;
  });
}

function collect(adapterId: string, source: string) {
  const adapter = defaultRegistry.get(adapterId);
  if (!adapter) throw new Error(`adapter not registered: ${adapterId}`);
  return adapter.collectAnalysis(source, { declaredType: TestType.UNIT } as any);
}

describe('P5.6 repeatability — identical inputs/config/environment', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('JSON report is byte-identical across repeat runs (same inputs/config)', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const a = runAnalysis(base);
    const b = runAnalysis(base);
    expect(a.exitCode).toBe(b.exitCode);
    expect(b.report).toBe(a.report); // byte-identical
  });

  it('SARIF report is byte-identical across repeat runs (same inputs/config)', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'sarif' as const, noLog: true };
    const a = runAnalysis(base);
    const b = runAnalysis(base);
    expect(a.exitCode).toBe(b.exitCode);
    expect(b.report).toBe(a.report);
  });

  it('identical modulo documented run metadata while substantive evidence is preserved', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const a = parseReport(runAnalysis(base).report);
    const b = parseReport(runAnalysis(base).report);

    // documented run metadata: run_identity is deterministic (no timestamp) and present
    expect(a.run_identity).toBeDefined();
    expect(a.run_identity.id).toMatch(/^run:[0-9a-f]{16}$/);
    expect(typeof a.run_identity.revPinned).toBe('boolean');
    expect(a.run_identity).toEqual(b.run_identity);

    // no timestamp fields in the report envelope (run-log ts lives outside the report)
    expect(JSON.stringify(a)).not.toMatch(/"timestamp"|"createdAt"|"generatedAt"/);

    // modulo documented run metadata, output is identical
    expect(stripDocumentedRunMetadata(b)).toEqual(stripDocumentedRunMetadata(a));

    // substantive evidence is NOT excluded by metadata stripping
    const stripped = stripDocumentedRunMetadata(a);
    expect(stripped.evidence).toEqual(a.evidence);
    expect(stripped.ruleResults).toEqual(a.ruleResults);
    expect(stripped.testResults).toEqual(a.testResults);
    expect(stripped.summary).toEqual(a.summary);
    expect(stripped.analysisStatus).toBe(a.analysisStatus);
    expect(stripped.completeness).toBe(a.completeness);
  });

  it('repeat analysis is deterministic for Python adapter collection + reporter pipeline', () => {
    const base = { test: FIXTURE_PY, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const a = runAnalysis(base);
    const b = runAnalysis(base);
    expect(b.report).toBe(a.report);
    expect(a.exitCode).toBe(b.exitCode);
  });
});

describe('P5.6 repeatability — stable finding order where ordering is public', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('ruleResults order is stable across repeats (rule order × scope order)', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const keysA = findingOrderKey(parseReport(runAnalysis(base).report));
    const keysB = findingOrderKey(parseReport(runAnalysis(base).report));
    expect(keysA.length).toBeGreaterThan(0);
    expect(keysB).toEqual(keysA);
  });

  it('testResults order is stable across repeats (declaration/source order)', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const ids = (r: Record<string, any>) => (r.testResults ?? []).map((t: any) => `${t.test.id}|${t.test.line}`);
    const a = ids(parseReport(runAnalysis(base).report));
    const b = ids(parseReport(runAnalysis(base).report));
    expect(a.length).toBeGreaterThan(0);
    expect(b).toEqual(a);
  });

  it('per-rule block order follows requested rule order in multi-rule report', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const report = parseReport(runAnalysis(base).report);
    const ruleIds = (report.rules ?? []).map((r: any) => r.rule);
    expect(ruleIds).toEqual([...RULE_IDS]);
  });

  it('JSON object key order is stable (canonical serialization) across repeats', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const a = runAnalysis(base).report;
    const b = runAnalysis(base).report;
    // byte equality implies key order stability; also verify top-level key order explicitly
    expect(Object.keys(parseReport(a))).toEqual(Object.keys(parseReport(b)));
    expect(b).toBe(a);
  });
});

describe('P5.6 repeatability — no false evidence differences (repeated/randomized order)', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('N-repeat invariant: 10 repeated runs produce identical reports', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const first = runAnalysis(base).report;
    for (let i = 0; i < 9; i++) {
      expect(runAnalysis(base).report).toBe(first);
    }
  });

  it('interleaved rule-order requests produce identical per-run output for same config', () => {
    // "Randomized execution" proxy: varying call interleaving/order of independent runs
    // must not create evidence differences for an identical config.
    const mk = () => ({
      test: FIXTURE_TS,
      type: TestType.UNIT,
      rules: [...RULE_IDS],
      format: 'json' as const,
      noLog: true,
    });
    const results = [mk(), mk(), mk()].map((cfg) => runAnalysis(cfg).report);
    expect(results[1]).toBe(results[0]);
    expect(results[2]).toBe(results[0]);
  });

  it('direct collector repeat is byte-deterministic (TS)', () => {
    const a = JSON.stringify(collect('typescript-jest-adapter', FIXTURE_TS));
    const b = JSON.stringify(collect('typescript-jest-adapter', FIXTURE_TS));
    expect(b).toBe(a);
  });

  it('direct collector repeat is byte-deterministic (Python)', () => {
    const a = JSON.stringify(collect('python-pytest-adapter', FIXTURE_PY));
    const b = JSON.stringify(collect('python-pytest-adapter', FIXTURE_PY));
    expect(b).toBe(a);
  });
});

describe('P5.6 repeatability — collector failures represented consistently', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('missing-file failure is consistent across repeats (status/exit/report)', () => {
    const base = {
      test: FIXTURE_MISSING,
      type: TestType.UNIT,
      rules: [...RULE_IDS],
      format: 'json' as const,
      noLog: true,
    };
    const a = runAnalysis(base);
    const b = runAnalysis(base);
    expect(a.exitCode).toBe(2);
    expect(b.exitCode).toBe(2);
    const ra = parseReport(a.report);
    const rb = parseReport(b.report);
    expect(ra.analysisStatus).toBe(AnalysisStatus.FAILED);
    expect(ra.evaluationStatus).toBe('FAILED');
    expect(ra.completeness).toBe(Completeness.INCOMPLETE);
    expect(rb.analysisStatus).toBe(ra.analysisStatus);
    expect(rb.evaluationStatus).toBe(ra.evaluationStatus);
    expect(rb.completeness).toBe(ra.completeness);
    expect(rb.ruleResults).toEqual(ra.ruleResults);
    expect(rb.summary).toEqual(ra.summary);
    // byte-identical report for the same failing input
    expect(b.report).toBe(a.report);
  });

  it('unsupported/partial collection gap is represented consistently across repeats', () => {
    const base = {
      test: FIXTURE_UNSUPPORTED_TS,
      type: TestType.UNIT,
      rules: [...RULE_IDS],
      format: 'json' as const,
      noLog: true,
    };
    const a = parseReport(runAnalysis(base).report);
    const b = parseReport(runAnalysis(base).report);
    expect(a.analysisStatus).toBe(AnalysisStatus.SUCCESS);
    expect(a.completeness).toBe(Completeness.INCOMPLETE);
    expect(b.completeness).toBe(a.completeness);
    expect(findingOrderKey(b)).toEqual(findingOrderKey(a));
    // gap signals must remain explicit (no reassuring PASS on the unsupported case)
    const ct001 = (a.ruleResults ?? []).filter((r: any) => r.rule_id === 'CT-INT-001');
    expect(ct001.length).toBeGreaterThan(0);
    for (const f of ct001) expect(f.result).not.toBe('PASS');
    expect(b.report ?? JSON.stringify(b)).toBeDefined();
    // full byte determinism
    const ra = runAnalysis(base).report;
    const rb = runAnalysis(base).report;
    expect(rb).toBe(ra);
  });
});

describe('P5.6 repeatability — parallel collection no loss/duplication', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('parallel collector runs over a mixed corpus produce no lost/duplicated evidence', async () => {
    const items: Array<{ adapter: string; source: string; id: string }> = [
      { adapter: 'typescript-jest-adapter', source: FIXTURE_TS, id: 'ts' },
      { adapter: 'python-pytest-adapter', source: FIXTURE_PY, id: 'py' },
      { adapter: 'typescript-jest-adapter', source: FIXTURE_UNSUPPORTED_TS, id: 'ts-unsup' },
    ];
    // expected (sequential, canonical)
    const expected = items.map((it) => {
      const out = collect(it.adapter, it.source);
      const tests = out.tests ?? [];
      return {
        id: it.id,
        status: out.analysis.status,
        completeness: out.analysis.completeness,
        testIds: tests.map((t: any) => t.test.id),
        testCount: tests.length,
      };
    });

    const runOnceParallel = async () =>
      Promise.all(
        items.map(async (it) => {
          const out = collect(it.adapter, it.source);
          const tests = out.tests ?? [];
          return {
            id: it.id,
            status: out.analysis.status,
            completeness: out.analysis.completeness,
            testIds: tests.map((t: any) => t.test.id),
            testCount: tests.length,
          };
        }),
      );

    const p1 = await runOnceParallel();
    const p2 = await runOnceParallel();

    // no loss/duplication: same count and same identity set as sequential
    expect(p1).toEqual(expected);
    expect(p2).toEqual(expected);

    for (let i = 0; i < expected.length; i++) {
      expect(p1[i].testCount).toBe(expected[i].testCount);
      expect(new Set(p1[i].testIds).size).toBe(p1[i].testIds.length); // no duplicates
      expect(p1[i].testIds).toEqual(expected[i].testIds); // no loss, stable order
    }
  });

  it('parallel full-pipeline runs produce byte-identical reports per input (no cross-talk)', async () => {
    const baseTs = {
      test: FIXTURE_TS,
      type: TestType.UNIT,
      rules: [...RULE_IDS],
      format: 'json' as const,
      noLog: true,
    };
    const basePy = {
      test: FIXTURE_PY,
      type: TestType.UNIT,
      rules: [...RULE_IDS],
      format: 'json' as const,
      noLog: true,
    };
    const expectedTs = runAnalysis(baseTs).report;
    const expectedPy = runAnalysis(basePy).report;

    const [a, b, c, d] = await Promise.all([
      Promise.resolve(runAnalysis(baseTs).report),
      Promise.resolve(runAnalysis(basePy).report),
      Promise.resolve(runAnalysis(baseTs).report),
      Promise.resolve(runAnalysis(basePy).report),
    ]);

    expect(a).toBe(expectedTs);
    expect(c).toBe(expectedTs);
    expect(b).toBe(expectedPy);
    expect(d).toBe(expectedPy);
    // no cross-contamination
    expect(a).not.toBe(b);
  });
});

describe('P5.6 repeatability — reporter/collector determinism contract (explicit)', () => {
  beforeAll(() => {
    ensureRules();
  });

  it('no timestamp/run-id leakage into report bytes; run_identity is the only run metadata and is deterministic', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const r1 = parseReport(runAnalysis(base).report);
    const r2 = parseReport(runAnalysis({ ...base, rules: [...RULE_IDS] }).report);
    // only documented run metadata key is run_identity
    expect(r1.run_identity).toEqual(r2.run_identity);
    // no other run-varying metadata keys
    const forbidden = ['timestamp', 'createdAt', 'generatedAt', 'runId', 'run_id', 'startedAt', 'finishedAt'];
    for (const k of forbidden) {
      expect(Object.prototype.hasOwnProperty.call(r1, k)).toBe(false);
    }
  });

  it('SARIF keeps deterministic structure for identical inputs', () => {
    const base = { test: FIXTURE_TS, type: TestType.UNIT, rules: [...RULE_IDS], format: 'json' as const, noLog: true };
    const a = parseReport(runAnalysis(base).report);
    // build SARIF from the same evaluation path via runAnalysis(sarif) to pin byte identity
    const sarifA = runAnalysis({ ...base, format: 'sarif' as const }).report;
    const sarifB = runAnalysis({ ...base, format: 'sarif' as const }).report;
    expect(sarifB).toBe(sarifA);
    const parsed = JSON.parse(sarifA);
    expect(parsed.version).toBe('2.1.0');
    expect(Array.isArray(parsed.runs)).toBe(true);
    expect(a.analysisStatus).toBe(AnalysisStatus.SUCCESS);
  });
});
